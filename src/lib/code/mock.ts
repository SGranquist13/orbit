import { emit } from "@tauri-apps/api/event";
import type { AgentEvent, CodeFsEvent, DirEntry, SearchMatch, SearchOptions } from "../ipc";

interface MockFile {
  text: string;
  dir: boolean;
  binary: boolean;
  mtime: number;
}
const revisions = new Map<string, Map<string, string>>();
const shells = new Map<string, { root: string; line: string }>();
const trees = new Map<string, Map<string, MockFile>>();
let clock = Date.now(),
  terminal = 0;
const tick = () => (clock = Math.max(Date.now(), clock + 1));
const ignored = (rel: string) => rel === "dist" || rel.startsWith("dist/");
const beneath = (p: string, parent: string) => p === parent || p.startsWith(`${parent}/`);
function safe(rel: string) {
  if (rel.startsWith("/") || rel.includes("\\") || rel.includes(":") || rel.split("/").some((s) => s === ".." || s === "."))
    throw new Error("Invalid relative path");
  return rel.replace(/\/$/, "");
}
function tree(root: string) {
  let files = trees.get(root);
  if (files) return files;
  files = new Map();
  trees.set(root, files);
  const seed: Record<string, string> = {
    "package.json":
      JSON.stringify(
        {
          name: "relay",
          private: true,
          scripts: { dev: "vite", build: "tsc && vite build", test: "bun test", typecheck: "tsc --noEmit", "test:e2e": "playwright test" },
          dependencies: { react: "^19.1.0", "react-dom": "^19.1.0" },
          devDependencies: { typescript: "^5.6.0", vite: "^6.0.0" },
        },
        null,
        2,
      ) + "\n",
    "README.md":
      "# Relay\n\nShared inbox and support desk for small teams.\n\n## Development\n\nRun `bun install`, then `bun run dev`. Tests: `bun test`.\n\n## Onboarding\n\nNew organizations are created at `/signup`. The slug in the URL is derived from the organization name.\n",
    "src/main.tsx":
      'import { createRoot } from "react-dom/client";\nimport { OrgForm } from "./onboarding/OrgForm";\nimport "./styles.css";\n\ncreateRoot(document.getElementById("root")!).render(<OrgForm />);\n',
    "src/api/org.ts":
      'export interface NewOrganization {\n  name: string;\n  email: string;\n  slug: string;\n}\n\nexport async function createOrganization(org: NewOrganization) {\n  const res = await fetch("/api/orgs", {\n    method: "POST",\n    headers: { "content-type": "application/json" },\n    body: JSON.stringify(org),\n  });\n  if (!res.ok) throw new Error(`Could not create the organization (${res.status})`);\n  return (await res.json()) as { id: string; slug: string };\n}\n',
    "src/lib/slug.ts":
      '/** Lowercase, hyphen-separated slug. Returns "" when nothing usable is left. */\nexport function slugify(name: string): string {\n  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");\n}\n',
    "src/onboarding/submit.ts":
      'import { createOrganization } from "../api/org";\nimport { slugify } from "../lib/slug";\n\nexport interface OrgInput {\n  name: string;\n  email: string;\n}\n\n/** Create the organization from the signup form. */\nexport async function submitOrganization(org: OrgInput) {\n  const slug = slugify(org.name);\n  return createOrganization({ name: org.name, email: org.email, slug });\n}\n',
    "src/onboarding/OrgForm.tsx":
      'import { useState } from "react";\nimport { submitOrganization } from "./submit";\n\nexport function OrgForm() {\n  const [name, setName] = useState("");\n  const [email, setEmail] = useState("");\n  const [error, setError] = useState<string | null>(null);\n\n  async function onSubmit(event: React.FormEvent) {\n    event.preventDefault();\n    try {\n      await submitOrganization({ name, email });\n    } catch (e) {\n      setError(e instanceof Error ? e.message : "Something went wrong");\n    }\n  }\n\n  return (\n    <form onSubmit={onSubmit}>\n      <label htmlFor="name">Organization name</label>\n      <input id="name" value={name} onChange={(e) => setName(e.target.value)} />\n      <label htmlFor="email">Work email</label>\n      <input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />\n      {error && <p role="alert">{error}</p>}\n      <button type="submit">Create organization</button>\n    </form>\n  );\n}\n',
    "src/auth/session.ts":
      'export interface Session {\n  token: string;\n  user: { id: string; name: string };\n  expiresAt: number;\n}\n\nconst SESSION_KEY = "relay.session";\n\n/** Restore a session only while its token remains valid. */\nexport async function restoreSession(): Promise<Session | null> {\n  const raw = localStorage.getItem(SESSION_KEY);\n  if (!raw) return null;\n  const session: Session = JSON.parse(raw);\n  if (session.expiresAt < Date.now()) {\n    localStorage.removeItem(SESSION_KEY);\n    return null;\n  }\n  return session;\n}\n\nexport function signOut() {\n  localStorage.removeItem(SESSION_KEY);\n}\n',
    "src/styles.css":
      ":root {\n  font-family: Inter, sans-serif;\n  color-scheme: light dark;\n}\n\nbody { margin: 0; }\nbutton { cursor: pointer; }\n",
    ".gitignore": "node_modules/\ndist/\n.env\n",
    "dist/bundle.js": '(()=>{console.log("production bundle")})();\n',
    "logo.png": "\u0089PNG\u0000\u0001",
    "tsconfig.json": '{\n  "compilerOptions": { "strict": true, "target": "ES2022", "jsx": "react-jsx" }\n}\n',
    "config/app.toml": '[app]\nname = "Relay"\nport = 1420\n',
  };
  for (const [rel, text] of Object.entries(seed)) {
    const segments = rel.split("/");
    for (let i = 1; i < segments.length; i++)
      files.set(segments.slice(0, i).join("/"), { text: "", dir: true, binary: false, mtime: tick() });
    files.set(rel, { text, dir: false, binary: rel.endsWith(".png"), mtime: tick() });
  }
  // HEAD is what is on disk before the agent starts, so every live edit shows as a change.
  revisions.set(root, new Map(Object.entries(seed)));
  return files;
}
function fs(root: string, paths: string[], kind: CodeFsEvent["kind"]) {
  setTimeout(() => void emit("code-fs", { root, paths, kind }), 0);
}

/** Exercise the same event/filesystem path as the desktop agents: the agent fixes the empty-org-name crash. */
export async function simulateCodeTurn(root: string, send: (event: AgentEvent) => void, stopped: () => boolean = () => false) {
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const files = tree(root);
  send({ type: "turnStarted" });
  const started = Date.now();
  const submitText = files.get("src/onboarding/submit.ts")!.text;
  const submitOld = submitText.slice(submitText.indexOf('import { slugify }'));
  const submitNew = [
    'import { generatedSlug, slugify } from "../lib/slug";',
    "",
    "export interface OrgInput {",
    "  name: string;",
    "  email: string;",
    "}",
    "",
    "export class OrgValidationError extends Error {}",
    "",
    "/** Create the organization from the signup form. */",
    "export async function submitOrganization(org: Partial<OrgInput>) {",
    "  const name = org.name?.trim();",
    '  if (!name) throw new OrgValidationError("Enter a name for your organization.");',
    '  if (!org.email?.includes("@")) throw new OrgValidationError("Enter a valid work email.");',
    "",
    '  // Names like "!!!" slugify to nothing, so fall back to a generated slug.',
    "  const slug = slugify(name) || generatedSlug();",
    "  return createOrganization({ name, email: org.email, slug });",
    "}",
    "",
  ].join("\n");
  const testText = [
    'import { describe, expect, mock, test } from "bun:test";',
    "",
    'mock.module("../api/org", () => ({',
    '  createOrganization: async (org: { slug: string }) => ({ id: "org_1", slug: org.slug }),',
    "}));",
    "",
    'const { submitOrganization, OrgValidationError } = await import("./submit");',
    "",
    'describe("submitOrganization", () => {',
    '  test("rejects an empty organization name", async () => {',
    '    await expect(submitOrganization({ name: "", email: "maya@northwind.dev" })).rejects.toBeInstanceOf(OrgValidationError);',
    "  });",
    "",
    '  test("rejects a missing name instead of crashing on trim()", async () => {',
    '    await expect(submitOrganization({ email: "maya@northwind.dev" })).rejects.toThrow("Enter a name");',
    "  });",
    "",
    '  test("slugs a normal name", async () => {',
    '    const org = await submitOrganization({ name: "Northwind Traders", email: "maya@northwind.dev" });',
    '    expect(org.slug).toBe("northwind-traders");',
    "  });",
    "",
    '  test("falls back to a generated slug when the name has no letters", async () => {',
    '    const org = await submitOrganization({ name: "!!!", email: "maya@northwind.dev" });',
    "    expect(org.slug).toMatch(/^org-[0-9a-f]{4}$/);",
    "  });",
    "});",
    "",
  ].join("\n");
  const bunOutput = [
    "src/onboarding/submit.test.ts:",
    "(pass) submitOrganization > rejects an empty organization name",
    "(pass) submitOrganization > rejects a missing name instead of crashing on trim()",
    "(pass) submitOrganization > slugs a normal name",
    "(pass) submitOrganization > falls back to a generated slug when the name has no letters",
    "",
    " 4 pass",
    " 0 fail",
  ].join("\n");
  const tasks: { rel: string; name: string; stream: string; text: string; input: Record<string, unknown>; output?: string }[] = [
    {
      rel: "src/onboarding/submit.ts", name: "Edit", stream: "new_string", text: "",
      input: { file_path: `${root}/src/onboarding/submit.ts`, old_string: submitOld, new_string: submitNew },
    },
    {
      rel: "src/lib/slug.ts", name: "Edit", stream: "new_string", text: "",
      input: {
        file_path: `${root}/src/lib/slug.ts`,
        old_string: '.replace(/^-+|-+$/g, "");\n}\n',
        new_string:
          '.replace(/^-+|-+$/g, "");\n}\n\n/** A short unique fallback such as "org-3f9a" for names that slugify to nothing. */\nexport function generatedSlug(): string {\n  return `org-${Math.random().toString(16).slice(2, 6)}`;\n}\n',
      },
    },
    {
      rel: "src/onboarding/submit.test.ts", name: "Write", stream: "content", text: testText,
      input: { file_path: `${root}/src/onboarding/submit.test.ts`, content: testText },
    },
    { rel: "", name: "Bash", stream: "", text: "", input: { command: "bun test src/onboarding" }, output: bunOutput },
  ];
  for (const [index, task] of tasks.entries()) {
    if (stopped()) return;
    const id = `live-${started}-${index}`,
      { rel, name, input } = task;
    if (task.stream) {
      const value = input[task.stream] as string;
      const step = Math.max(10, Math.ceil(value.length / 50));
      for (let at = 0; at <= value.length; at += step) {
        if (stopped()) return;
        send({ type: "toolDraft", id, name, input: { ...input, [task.stream]: value.slice(0, at) } });
        await pause(45);
      }
      send({ type: "toolDraft", id, name, input });
      await pause(40);
    }
    send({ type: "toolCall", id, name, input });
    await pause(100);
    if (stopped()) return;
    if (rel) {
      const old = files.get(rel);
      const text = name === "Write" ? task.text : old!.text.replace(input.old_string as string, input.new_string as string);
      files.set(rel, { text, dir: false, binary: false, mtime: tick() });
      await emit("code-fs", { root, paths: [rel], kind: old ? "modify" : "create" });
    }
    await pause(100);
    send({ type: "toolResult", id, output: task.output ?? "Updated file", isError: false });
    await pause(1500);
  }
  send({
    type: "message",
    text: "Fixed the signup crash. An empty organization name now fails validation with a clear message instead of reaching `trim()`, and a name that slugifies to nothing falls back to a generated slug. Added `submit.test.ts`; all 4 tests pass.",
  });
  send({ type: "turnCompleted", durationMs: Date.now() - started, costUsd: null, isError: false, error: null });
}
function glob(patterns: string, rel: string) {
  return patterns
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .some((pattern) => {
      const source = pattern
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*\*/g, "\u0000")
        .replace(/\*/g, "[^/]*")
        .replace(/\?/g, ".")
        .replace(/\u0000/g, ".*");
      return (
        new RegExp(`^${source}$`).test(rel) || (!pattern.includes("/") && new RegExp(`^${source}$`).test(rel.split("/").pop()!))
      );
    });
}
/** Saved onboarding revisions for the demo scrubber; the live filesystem story stays intact. */
export function mockHistoricalFile(root: string, rel: string, sha: string): string | null {
  const turn = Math.min(9, Math.max(1, Number(sha[0]) || 1));
  if (rel === "src/onboarding/submit.test.ts") return turn < 4 ? null : [
    'import { expect, mock, test } from "bun:test";',
    'mock.module("../api/org", () => ({ createOrganization: async (org: { slug: string }) => org }));',
    'const { submitOrganization } = await import("./submit");',
    'test("rejects an empty organization name", async () => {',
    '  await expect(submitOrganization({ name: "", email: "maya@northwind.studio" })).rejects.toThrow("Enter a name");',
    '});',
    ...(turn >= 8 ? ['test("generates a slug for punctuation-only names", async () => {', '  const org = await submitOrganization({ name: "!!!", email: "maya@northwind.studio" });', '  expect(org.slug).toMatch(/^org-[0-9a-f]{4}$/);', '});'] : []), "",
  ].join("\n");
  if (rel === "src/lib/slug.ts" && turn >= 7) return `${tree(root).get(rel)!.text}\n/** Fallback for names without usable slug characters. */\nexport function generatedSlug(): string {\n  return \`org-\${Math.random().toString(16).slice(2, 6)}\`;\n}\n`;
  if (rel !== "src/onboarding/submit.ts") return tree(root).get(rel)?.text ?? null;
  return [
    'import { createOrganization } from "../api/org";',
    `import { ${turn >= 7 ? "generatedSlug, " : ""}slugify } from "../lib/slug";`,
    "",
    "export interface OrgInput { name: string; email: string }",
    "export class OrgValidationError extends Error {}",
    "",
    "export async function submitOrganization(org: Partial<OrgInput>) {",
    turn >= 5 ? "  const name = org.name?.trim();" : "  const name = org.name;",
    ...(turn >= 3 ? ['  if (!name) throw new OrgValidationError("Enter a name for your organization.");'] : ['  if (!name) return null;']),
    ...(turn >= 6 ? ['  if (!org.email?.includes("@")) throw new OrgValidationError("Enter a valid work email.");'] : []),
    `  const slug = slugify(name)${turn >= 7 ? " || generatedSlug()" : ""};`,
    '  return createOrganization({ name, email: org.email ?? "", slug });',
    "}", "",
  ].join("\n");
}

export async function mockCodeCommand(cmd: string, args: unknown): Promise<unknown> {
  const a = (args ?? {}) as {
    root: string;
    cwd: string;
    rev: string;
    rel: string;
    from: string;
    to: string;
    dir: boolean;
    text: string;
    expectedMtime: number | null;
    query: string;
    options: SearchOptions;
    generation: number;
    id: string;
    data: string;
  };
  if (cmd === "code_pick_folder") return "C:/code/relay";
  if (cmd === "pty_open") {
    const id = `mock-pty-${++terminal}`;
    shells.set(id, { root: a.cwd, line: "" });
    setTimeout(() => {
      if (shells.has(id)) void emit("pty-data", { id, data: `PS ${a.cwd.replace(/\//g, "\\")}> ` });
    }, 20);
    return id;
  }
  if (cmd === "pty_write") {
    const shell = shells.get(a.id);
    if (!shell) return null;
    let output = "";
    for (const char of a.data) {
      if (char === "\r" || char === "\n") {
        const command = shell.line.trim();
        shell.line = "";
        output += "\r\n";
        if (command.toLowerCase() === "exit") {
          if (output) await emit("pty-data", { id: a.id, data: output });
          shells.delete(a.id);
          await emit("pty-exit", { id: a.id, code: 0 });
          return null;
        }
        if (/^echo(?: |$)/i.test(command)) output += command.slice(5) + "\r\n";
        else if (/^(ls|dir)$/i.test(command))
          output += [...tree(shell.root).keys()].filter((p) => !p.includes("/")).join("  ") + "\r\n";
        else if (/^pwd$/i.test(command)) output += shell.root.replace(/\//g, "\\") + "\r\n";
        else if (command) output += `(mock shell) ${command}\r\n`;
        output += `PS ${shell.root.replace(/\//g, "\\")}> `;
      } else if (char === "\x7f" || char === "\b") {
        if (shell.line) {
          shell.line = Array.from(shell.line).slice(0, -1).join("");
          output += "\b \b";
        }
      } else if (char === "\x03") {
        shell.line = "";
        output += `^C\r\nPS ${shell.root.replace(/\//g, "\\")}> `;
      } else if (char >= " ") {
        shell.line += char;
        output += char;
      }
    }
    if (output) await emit("pty-data", { id: a.id, data: output });
    return null;
  }
  if (cmd === "pty_close") {
    shells.delete(a.id);
    return null;
  }
  if (cmd === "pty_resize" || cmd === "code_watch" || cmd === "code_unwatch") return null;
  const files = tree(a.root),
    rel = safe(a.rel ?? "");
  const file = () => {
    const f = files.get(rel);
    if (!f || f.dir) throw new Error(`File not found: ${rel}`);
    return f;
  };
  const parentExists = (p: string) => {
    const parent = p.split("/").slice(0, -1).join("/");
    if (parent && !files.get(parent)?.dir) throw new Error(`Folder not found: ${parent}`);
  };
  switch (cmd) {
    case "code_list_dir": {
      if (rel && !files.get(rel)?.dir) throw new Error(`Folder not found: ${rel}`);
      const prefix = rel ? `${rel}/` : "";
      return [...files]
        .filter(([p]) => p.startsWith(prefix) && !p.slice(prefix.length).includes("/"))
        .map(
          ([p, f]): DirEntry => ({ rel: p, name: p.slice(prefix.length), dir: f.dir, ignored: ignored(p), size: f.text.length }),
        )
        .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    }
    case "code_read_file": {
      const f = file(),
        size = new TextEncoder().encode(f.text).length,
        tooLarge = size > 5 * 1024 * 1024;
      return { text: f.binary || tooLarge ? null : f.text, mtime: f.mtime, size, binary: f.binary, tooLarge };
    }
    case "code_write_file": {
      const f = file();
      if (a.expectedMtime != null && a.expectedMtime !== f.mtime) throw `conflict: ${rel} changed on disk`;
      f.text = a.text;
      f.mtime = tick();
      fs(a.root, [rel], "modify");
      return f.mtime;
    }
    case "code_create": {
      if (!rel || files.has(rel)) throw new Error("Entry already exists");
      parentExists(rel);
      files.set(rel, { text: "", dir: a.dir, binary: false, mtime: tick() });
      fs(a.root, [rel], "create");
      return null;
    }
    case "code_rename": {
      const from = safe(a.from),
        to = safe(a.to);
      if (!from || !to || !files.has(from) || files.has(to) || beneath(to, from)) throw new Error("Invalid rename destination");
      parentExists(to);
      for (const [p, f] of [...files])
        if (beneath(p, from)) {
          files.delete(p);
          files.set(to + p.slice(from.length), f);
        }
      fs(a.root, [from, to], "rename");
      return null;
    }
    case "code_delete": {
      if (!rel || !files.has(rel)) throw new Error("Entry not found");
      for (const p of files.keys()) if (beneath(p, rel)) files.delete(p);
      fs(a.root, [rel], "remove");
      return null;
    }
    case "code_list_files":
      return [...files]
        .filter(([p, f]) => !f.dir && !ignored(p))
        .map(([p]) => p)
        .sort();
    case "code_file_at": {
      const text = revisions.get(a.root)?.get(rel) ?? null;
      return text === null ? null : text;
    }
    case "code_search": {
      const matches: SearchMatch[] = [],
        o = a.options;
      if (!a.query) return { matches, truncated: false, generation: a.generation };
      let source = o.regex ? a.query : a.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (o.wholeWord) source = `\\b(?:${source})\\b`;
      const regex = new RegExp(source, o.caseSensitive ? "g" : "gi");
      for (const [p, f] of files) {
        if (f.dir || f.binary || ignored(p) || (o.include && !glob(o.include, p)) || (o.exclude && glob(o.exclude, p))) continue;
        for (const [index, line] of f.text.split("\n").entries()) {
          for (const match of line.matchAll(regex)) {
            if (matches.length === 2000) return { matches, truncated: true, generation: a.generation };
            matches.push({
              rel: p,
              line: index + 1,
              start: match.index,
              end: match.index + match[0].length,
              text: line.slice(0, 300),
            });
          }
        }
      }
      return { matches, truncated: false, generation: a.generation };
    }
    default:
      throw new Error(`Unknown Code command: ${cmd}`);
  }
}
