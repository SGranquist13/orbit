// Stand-in for `ssh` and `docker` (Orbit runs `node remote.mjs ssh|docker <args...>` when ORBIT_TEST_REMOTE_SHIM
// points here). It parses the argv src-tauri/src/agent/transport.rs and targets.rs build and runs the remote
// command locally inside a fake root folder (ORBIT_TEST_REMOTE_DIR), so remote workspaces run for real
// (git, and the local `claude` for the agent) without a host or Docker.
//
//   ssh:    `ssh -T -o K=V ... [-p N] HOST CMD`. The CMD runs in `sh`; $HOME is <root>/ssh/<host>/home.
//   docker: version / image inspect / run (probe or `-d --name`) / exec -i [-w CWD] NAME PROG ARGS / start /
//           stop / rm -f / volume rm -f. A container is the folder <root>/docker/<name>; its mounts (the
//           read-only /src bind and the work volume) are recorded in meta.json and absolute container paths
//           in commands are rewritten to the matching folders on this PC.
//
// ORBIT_TEST_CLAUDE_DIR (optional): a folder with the claude binary, prepended to PATH for remote commands.
// ASCII only.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [kind, ...args] = process.argv.slice(2);
const root = path.resolve(process.env.ORBIT_TEST_REMOTE_DIR ?? path.join(os.tmpdir(), "orbit-fake-remote"));
fs.mkdirSync(root, { recursive: true });

const posix = (p) => String(p).replace(/\\/g, "/");
const die = (message, code = 1) => { process.stderr.write(`${message}\n`); process.exit(code); };

function findSh() {
  if (process.env.ORBIT_TEST_SH && fs.existsSync(process.env.ORBIT_TEST_SH)) return process.env.ORBIT_TEST_SH;
  const dirs = (process.env.PATH ?? "").split(path.delimiter);
  const names = process.platform === "win32" ? ["sh.exe"] : ["sh"];
  for (const d of dirs) for (const n of names) if (d && fs.existsSync(path.join(d, n))) return path.join(d, n);
  for (const p of ["C:/Program Files/Git/bin/sh.exe", "C:/Program Files/Git/usr/bin/sh.exe", "C:/Program Files (x86)/Git/bin/sh.exe", "/bin/sh"]) if (fs.existsSync(p)) return p;
  return die("fake remote: no sh found (install Git for Windows or set ORBIT_TEST_SH)", 127);
}

function childEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  if (process.env.ORBIT_TEST_CLAUDE_DIR) env.PATH = `${process.env.ORBIT_TEST_CLAUDE_DIR}${path.delimiter}${env.PATH ?? ""}`;
  return env;
}

/** A git identity and safe.directory for the fake machine, so commits and cross-owner clones just work. */
function gitConfigFor(dir) {
  const file = path.join(dir, ".gitconfig");
  if (!fs.existsSync(file)) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, "[user]\n\tname = fake-remote\n\temail = fake-remote@example.com\n[safe]\n\tdirectory = *\n[init]\n\tdefaultBranch = main\n");
  }
  return file;
}

function run(program, programArgs, { cwd, env, inheritStdin = true } = {}) {
  const child = spawn(program, programArgs, { cwd, env, stdio: [inheritStdin ? "inherit" : "ignore", "inherit", "inherit"], windowsHide: true });
  child.on("error", (e) => die(`fake remote: could not run ${program}: ${e.message}`, 127));
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 143 : 1)));
  for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => child.kill());
}

/** Runs a shell script (several commands) with `sh <file>`; the file avoids every command-line quoting trap. */
function runScript(script, { cwd, env }) {
  const tmp = path.join(root, "tmp");
  fs.mkdirSync(tmp, { recursive: true });
  const file = path.join(tmp, `s-${process.pid}-${Date.now()}.sh`);
  fs.writeFileSync(file, script.replace(/\r\n/g, "\n"));
  const exit = () => { try { fs.unlinkSync(file); } catch { /* best effort */ } };
  process.on("exit", exit);
  run(findSh(), [posix(file)], { cwd, env });
}

// ---------------------------------------------------------------- ssh

function ssh() {
  let i = 0;
  while (i < args.length) {
    const a = args[i];
    if (a === "-T" || a === "-t" || a === "-q") i += 1;
    else if (a === "-o" || a === "-p" || a === "-i" || a === "-l") i += 2;
    else break;
  }
  const host = args[i];
  const command = args.slice(i + 1).join(" ");
  if (!host || !command) die("ssh: usage: ssh [options] host command", 255);
  const hostDir = path.join(root, "ssh", host.replace(/[^A-Za-z0-9._-]/g, "_"));
  const home = path.join(hostDir, "home");
  fs.mkdirSync(home, { recursive: true });
  const gitconfig = gitConfigFor(hostDir);
  // The user-level bin PATH line points at folders that do not exist here; the real PATH already has the tools.
  let script = command.replace(/^export PATH="\$HOME[^"]*";\s*/, "");
  script = script.replace(/\$HOME/g, posix(home));
  runScript(script, { cwd: home, env: childEnv({ GIT_CONFIG_GLOBAL: gitconfig }) });
}

// ---------------------------------------------------------------- docker

const containerDir = (name) => path.join(root, "docker", name);
const metaFile = (name) => path.join(containerDir(name), "meta.json");

function readMeta(name) {
  try { return JSON.parse(fs.readFileSync(metaFile(name), "utf8")); } catch { return null; }
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Rewrites absolute container paths (mount targets) in text to their folders on this PC. */
function mapPaths(text, meta) {
  let out = text;
  const mounts = [...meta.mounts].sort((a, b) => b.target.length - a.target.length);
  for (const m of mounts) {
    out = out.replace(new RegExp(`(?<![\\w./:-])${escapeRe(m.target)}(?=$|[/\\s'"])`, "g"), () => posix(m.host));
  }
  return out;
}

function mountOf(spec) {
  const kv = Object.fromEntries(spec.split(",").map((p) => p.split("=")).filter((p) => p.length === 2));
  return { type: kv.type, source: kv.source, target: kv.target };
}

function docker() {
  const [cmd, ...rest] = args;
  if (cmd === "version") { console.log("24.0.0-fake"); return process.exit(0); }
  if (cmd === "image" && rest[0] === "inspect") { console.log("sha256:fake"); return process.exit(0); }
  if (cmd === "stop") return process.exit(0);
  if (cmd === "volume") return process.exit(0);
  if (cmd === "rm") {
    const name = rest.filter((a) => !a.startsWith("-"))[0];
    if (name) fs.rmSync(containerDir(name), { recursive: true, force: true });
    return process.exit(0);
  }
  if (cmd === "start") {
    if (!readMeta(rest[0])) die(`Error response from daemon: No such container: ${rest[0]}`);
    return process.exit(0);
  }
  if (cmd === "run") return dockerRun(rest);
  if (cmd === "exec") return dockerExec(rest);
  die(`docker: unsupported command in the fake: ${cmd}`);
}

function dockerRun(rest) {
  let detached = false;
  let name = null;
  let entrypoint = null;
  const mounts = [];
  let i = 0;
  for (; i < rest.length; i++) {
    const a = rest[i];
    if (a === "-d") detached = true;
    else if (a === "--rm") continue;
    else if (a === "--name") name = rest[++i];
    else if (a === "--entrypoint") entrypoint = rest[++i];
    else if (a === "--mount") mounts.push(mountOf(rest[++i]));
    else if (a.startsWith("-")) continue;
    else break;
  }
  const image = rest[i];
  const tail = rest.slice(i + 1);
  if (!detached) {
    // The probe: `run --rm --entrypoint sh IMAGE -c SCRIPT`.
    if (entrypoint === "sh" && tail[0] === "-c") {
      const gitconfig = gitConfigFor(path.join(root, "docker", "_probe"));
      return runScript(tail[1], { cwd: root, env: childEnv({ GIT_CONFIG_GLOBAL: gitconfig }) });
    }
    return die(`docker: unsupported run in the fake: ${rest.join(" ")}`);
  }
  if (!name) die("docker run: the fake needs --name");
  const dir = containerDir(name);
  fs.mkdirSync(dir, { recursive: true });
  const resolved = mounts.map((m) => {
    if (m.type === "bind") return { target: m.target, host: m.source };
    const vol = path.join(dir, "vol", m.source);
    fs.mkdirSync(vol, { recursive: true });
    return { target: m.target, host: vol };
  });
  fs.writeFileSync(metaFile(name), JSON.stringify({ image, mounts: resolved }, null, 2));
  gitConfigFor(dir);
  console.log(name);
  process.exit(0);
}

function dockerExec(rest) {
  let cwd = null;
  let i = 0;
  for (; i < rest.length; i++) {
    const a = rest[i];
    if (a === "-i" || a === "-t" || a === "-it") continue;
    if (a === "-w") { cwd = rest[++i]; continue; }
    break;
  }
  const name = rest[i];
  const program = rest[i + 1];
  const programArgs = rest.slice(i + 2);
  const meta = readMeta(name);
  if (!meta) die(`Error response from daemon: No such container: ${name}`);
  const env = childEnv({ GIT_CONFIG_GLOBAL: path.join(containerDir(name), ".gitconfig") });
  const hostCwd = cwd ? mapPaths(cwd, meta) : containerDir(name);
  fs.mkdirSync(hostCwd, { recursive: true });
  if (program === "sh" && programArgs[0] === "-c") return runScript(mapPaths(programArgs[1], meta), { cwd: hostCwd, env });
  run(program, programArgs.map((a) => mapPaths(a, meta)), { cwd: hostCwd, env });
}

if (kind === "ssh") ssh();
else if (kind === "docker") docker();
else die(`fake remote: unknown program ${kind}`, 2);
