import { Dialog } from "./ui";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, ExternalLink, LoaderCircle, Sparkles, X } from "lucide-react";
import { useState } from "react";
import { api } from "../lib/ipc";
import type { ReleaseInfo, ReleaseOptions } from "../lib/ipc";
import { baseline, bumpVersion, levelOf, releaseProblem } from "../lib/release";
import { useApp } from "../stores/app";
import { useRelease } from "../stores/release";
import { Button, cn } from "./ui";

const SOURCE: Record<ReleaseInfo["source"], string> = {
  prs: "Drafted from the merged pull requests since the last release.",
  commits: "Drafted from the commit subjects since the last release.",
  unreleased: "Taken from the Unreleased section of CHANGELOG.md, which this release replaces.",
  none: "Nothing to draft from. Write the notes below.",
};

/** Cuts a release of a repository: version, notes and the optional outward steps, confirmed once at the end. */
export function ReleasePanel() {
  const repoId = useRelease((s) => s.repoId);
  const info = useRelease((s) => s.info);
  const loading = useRelease((s) => s.loading);
  const busy = useRelease((s) => s.busy);
  if (!repoId) return null;
  return (
    <Dialog aria-label="Release" className="fixed inset-0 z-50 grid place-items-center bg-overlay " onDismiss={() => useRelease.getState().close()}>
      <div
        data-release
        className="flex w-[640px] flex-col rounded-md border border-line-strong bg-raised shadow-pop [overflow-wrap:anywhere]"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-4 py-3">
          <h2 className="text-[15px] font-semibold">Release{info ? ` ${info.repoName}` : ""}</h2>
          <span className="flex-1" />
          <button className="text-mute hover:text-fg disabled:opacity-30" title="Close" disabled={busy} onClick={() => useRelease.getState().close()}>
            <X className="size-4" />
          </button>
        </div>
        {loading || !info ? (
          <p role="status" className="flex items-center gap-2 px-4 py-8 text-[12px] text-mute">
            <LoaderCircle className="size-3.5 animate-spin" /> Reading tags, commits and pull requests...
          </p>
        ) : (
          <ReleaseForm key={info.repoId} info={info} />
        )}
      </div>
    </Dialog>
  );
}

function ReleaseForm({ info }: { info: ReleaseInfo }) {
  const busy = useRelease((s) => s.busy);
  const step = useRelease((s) => s.step);
  const result = useRelease((s) => s.result);
  const polishOn = useApp((s) => (s.settings?.modelReleaseNotes ?? "off") !== "off");
  const [version, setVersion] = useState(info.version);
  const [notes, setNotes] = useState(info.notes);
  const [options, setOptions] = useState<ReleaseOptions>({ push: false, githubRelease: false, draft: true });
  const [polishing, setPolishing] = useState(false);
  const level = levelOf(info, version);
  const from = baseline(info);
  const problem = releaseProblem(info, version, options);
  const locked = busy || polishing || !!result;
  const setOpt = (patch: Partial<ReleaseOptions>) => setOptions((o) => ({ ...o, ...patch }));

  const polish = async () => {
    setPolishing(true);
    try {
      setNotes(await api.releasePolish(version, notes));
    } catch (e) {
      useApp.getState().setError(String(e));
    } finally {
      setPolishing(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-[12px]">
          <dt className="text-mute">Last release</dt>
          <dd data-release-last className="text-fg">{info.lastTag ?? "none yet"}</dd>
          <dt className="text-mute">Since then</dt>
          <dd className="tabular-nums text-fg">
            {info.commits} commit{info.commits === 1 ? "" : "s"}
            {info.prs > 0 && `, ${info.prs} merged PR${info.prs === 1 ? "" : "s"}`} on {info.base}
          </dd>
          <dt className="text-mute">Version files</dt>
          <dd className="text-fg">
            {info.files.length === 0 ? (
              <span className="text-mute">None found: this is a tag-only release.</span>
            ) : (
              info.files.map((f) => (
                <span key={f.path} className="mr-3 inline-block">
                  <span className="font-mono text-[11.5px]">{f.path}</span> <span className="tabular-nums text-mute">{f.version}</span>
                </span>
              ))
            )}
          </dd>
        </dl>

        {!info.clean && <p className="rounded-[4px] border-[1.5px] border-warn px-3 py-2 text-[12px] text-warn">The base checkout has uncommitted changes. Commit or stash them before releasing.</p>}

        <section className="space-y-1.5">
          <span className="label text-fg">Version</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {(["patch", "minor", "major"] as const).map((l) => (
              <button
                key={l}
                disabled={locked}
                aria-pressed={level === l}
                data-release-bump={l}
                onClick={() => setVersion(bumpVersion(from, l))}
                className={cn(
                  "h-7 rounded-[4px] border-[1.5px] px-2.5 text-[12px] font-medium tabular-nums disabled:opacity-50",
                  level === l ? "border-line-strong bg-accent text-accent-fg" : "border-line-strong text-dim hover:bg-hover hover:text-fg",
                )}
              >
                {l} <span>{bumpVersion(from, l)}</span>
              </button>
            ))}
            <span className={cn("ml-1 text-[12px]", level === "custom" ? "text-fg" : "text-mute")}>custom</span>
            <input
              aria-label="Version"
              data-release-version
              disabled={locked}
              value={version}
              onChange={(e) => setVersion(e.target.value.trim())}
              className="h-7 w-28 rounded-[4px] border-[1.5px] border-line-strong bg-bg px-2 text-[12px] tabular-nums focus:outline-none"
            />
          </div>
          <p className="text-[11.5px] text-mute">
            Suggested {info.version} ({info.bump}) from commits since {info.lastTag ?? "the first commit"}. Tag v{version}.
          </p>
        </section>

        <section className="space-y-1.5">
          <div className="flex items-center gap-2">
            <span className="label text-fg">Release notes</span>
            <span className="flex-1" />
            {polishOn && (
              <Button variant="outline" className="px-2 text-[11.5px]" disabled={locked || !notes.trim()} onClick={() => void polish()}>
                {polishing ? <LoaderCircle className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />} Polish with model
              </Button>
            )}
          </div>
          <textarea
            aria-label="Release notes"
            data-release-notes
            disabled={locked}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={7}
            spellCheck={false}
            className="w-full resize-y rounded-[4px] border-[1.5px] border-line-strong bg-bg p-2.5 font-mono text-[11.5px] leading-relaxed focus:outline-none disabled:opacity-60"
          />
          <p className="text-[11.5px] text-mute">{SOURCE[info.source]} Added to CHANGELOG.md under "## {version} - date".</p>
        </section>

        <section className="space-y-1.5">
          <span className="label text-fg">After tagging</span>
          <Check1 label={info.hasRemote ? "Push the commit and tag to origin" : "Push the commit and tag (no remote configured)"} checked={options.push} disabled={locked || !info.hasRemote} onChange={(v) => setOpt(v ? { push: true } : { push: false, githubRelease: false })} dataKey="push" />
          <Check1 label="Create a GitHub release (needs the push)" checked={options.githubRelease} disabled={locked || !info.hasRemote} onChange={(v) => setOpt(v ? { githubRelease: true, push: true } : { githubRelease: false })} dataKey="github" />
          <div className="pl-5">
            <Check1 label="Keep it a draft until you publish it" checked={options.draft} disabled={locked || !options.githubRelease} onChange={(v) => setOpt({ draft: v })} dataKey="draft" />
          </div>
          <p className="text-[11.5px] text-mute">Nothing leaves this computer unless a box above is ticked, and you confirm the full list before it starts.</p>
        </section>

        {result && <Done result={result} />}
        {busy && (
          <p role="status" data-release-step className="flex items-center gap-2 text-[12px] text-mute">
            <LoaderCircle className="size-3.5 animate-spin" /> {step}...
          </p>
        )}

      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line px-4 py-3">
        {problem && !result && <span role="alert" className="min-w-0 flex-1 text-[12px] text-warn">{problem}</span>}
        <span className="flex-1" />
        {result ? (
          <Button variant="primary" onClick={() => useRelease.getState().close()}>Close</Button>
        ) : (
          <>
            <Button variant="ghost" disabled={busy} onClick={() => useRelease.getState().close()}>Cancel</Button>
            <Button variant="primary" data-release-apply disabled={locked || !!problem} title={problem ?? undefined} onClick={() => void useRelease.getState().apply(version, notes, options)}>
              {busy && <LoaderCircle className="size-3.5 animate-spin" />} Release v{version}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function Check1({ label, checked, disabled, onChange, dataKey }: { label: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void; dataKey: string }) {
  return (
    <label className={cn("flex items-center gap-2 text-[12px]", disabled ? "text-mute" : "text-dim")}>
      <input type="checkbox" data-release-option={dataKey} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="size-3.5 accent-accent" />
      {label}
    </label>
  );
}

function Done({ result }: { result: NonNullable<ReturnType<typeof useRelease.getState>["result"]> }) {
  return (
    <div data-release-done className="space-y-1 rounded-[4px] border-[1.5px] border-line-strong bg-bg p-3 text-[12px]">
      <p className="flex items-center gap-1.5 font-medium text-ok">
        <Check className="size-3.5" /> Tagged <span data-release-tag>{result.tag}</span> at {result.commit.slice(0, 8)}
      </p>
      <p className="text-mute">{result.pushed ? "Pushed the commit and tag to origin." : "Not pushed: the release is local only."}</p>
      {result.releaseUrl && (
        <button className="inline-flex items-center gap-1 text-fg underline-offset-2 hover:underline" onClick={() => void openUrl(result.releaseUrl!).catch((e) => useApp.getState().setError(`Couldn’t open the release. Open ${result.releaseUrl} in a browser. ${e}`))}>
          <ExternalLink className="size-3.5" /> {result.draft ? "Draft release" : "Release"} on GitHub
        </button>
      )}
      {result.error && <p role="alert" className="text-bad">{result.error}</p>}
    </div>
  );
}
