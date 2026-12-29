// Settings > About > updates. A build without an update key shows one sentence and no controls.
import { useEffect, useState } from "react";
import { errorDetail } from "../../lib/actionErrors";
import { confirmAction } from "../../lib/confirm";
import { api, events, type UpdateStatus } from "../../lib/ipc";
import { openLink } from "../../lib/openExternal";
import { isDirty } from "../../lib/toolbox/draft";
import { unsavedMessage, unsavedWork } from "../../lib/updates";
import { useApp } from "../../stores/app";
import { useCode } from "../../stores/code";
import { useToolbox } from "../../stores/toolbox";
import { Button, ErrorState } from "../ui";
import { Row, Toggle, save, useSettings } from "./controls";

export function Updates() {
  const enabled = useSettings()?.updateChecks ?? false;
  // Shared with the sidebar's mark, so a check made here shows there too.
  const status = useApp((s) => s.updateStatus);
  const setStatus = (updateStatus: UpdateStatus) => useApp.setState({ updateStatus });
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState<"check" | "install" | null>(null);
  const [error, setError] = useState("");
  const [upToDate, setUpToDate] = useState(false);

  const load = () =>
    api.updateStatus().then(
      (next) => { setStatus(next); setLoadError(""); },
      (e) => setLoadError(errorDetail(e)),
    );

  useEffect(() => {
    setError("");
    setUpToDate(false);
    void load();
  }, [enabled]);
  useEffect(() => {
    const unlisten = events.onUpdateFound(() => void load());
    return () => void unlisten.then((stop) => stop());
  }, []);

  async function check() {
    setBusy("check");
    setError("");
    setUpToDate(false);
    try {
      const next = await api.updateCheck();
      setStatus(next);
      setUpToDate(!next.found);
    } catch (e) {
      setError(errorDetail(e));
    } finally {
      setBusy(null);
    }
  }

  async function install(version: string) {
    setError("");
    const unsaved = () => {
      const editor = useToolbox.getState().editor;
      return unsavedWork(useCode.getState().buffers, editor && isDirty(editor) ? editor.name : null);
    };
    if (unsaved().length) return setError(unsavedMessage(unsaved()));
    const message = `Install Orbit ${version} and restart?\n\nThe update downloads first, then Orbit closes. Open terminals and run scripts stop. Save any edits you make while it downloads.`;
    if (!(await confirmAction(message, "Install and restart"))) return;
    if (unsaved().length) return setError(unsavedMessage(unsaved()));
    setBusy("install");
    try {
      await api.updateInstall(version);
    } catch (e) {
      setError(errorDetail(e));
    } finally {
      setBusy(null);
    }
  }

  if (!status) {
    if (!loadError) return null;
    return (
      <Row label="Updates" description={<ErrorState>Couldn’t read the update status. {loadError}</ErrorState>}>
        <Button variant="outline" onClick={() => void load()}>Retry</Button>
      </Row>
    );
  }

  if (!status.available) {
    return (
      <Row
        label="Updates"
        description={
          <>
            This build has no in-app updates. New versions are on the{" "}
            <button type="button" className="underline underline-offset-2 hover:text-fg" onClick={() => void openLink(status.releasesUrl)}>
              Releases page
            </button>
            .
          </>
        }
      />
    );
  }

  const found = enabled ? status.found : null;
  return (
    <>
      <Row label="Check for updates" field="updateChecks" description="Orbit contacts GitHub at startup and once a day. Nothing installs without you.">
        <Toggle label="Check for updates" checked={enabled} disabled={busy !== null} onChange={(v) => void save({ updateChecks: v })} />
      </Row>
      {enabled && (
        <Row
          label={found ? `Orbit ${found.version} is available` : "Latest version"}
          stacked
          description={
            found?.date ? `Released ${new Date(found.date).toLocaleDateString()}` : undefined
          }
        >
          {found?.notes && (
            <div className="selectable max-h-60 w-full overflow-y-auto whitespace-pre-wrap break-words rounded bg-raised p-2.5 text-[12px] leading-relaxed text-dim">
              {found.notes}
            </div>
          )}
          {found && (
            <Button variant="primary" disabled={busy !== null} onClick={() => void install(found.version)}>
              {busy === "install" ? "Downloading…" : "Install and restart"}
            </Button>
          )}
          <Button variant="outline" disabled={busy !== null} onClick={() => void check()}>
            {busy === "check" ? "Checking…" : "Check now"}
          </Button>
          <span role="status" className="text-[12px] text-dim">
            {busy === "install" ? "Orbit restarts when the download finishes." : upToDate ? "Orbit is up to date." : ""}
          </span>
          {error && <div className="w-full"><ErrorState><span className="whitespace-pre-wrap">{error}</span></ErrorState></div>}
        </Row>
      )}
    </>
  );
}
