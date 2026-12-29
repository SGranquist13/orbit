// "Report a problem": the user reads exactly what the report holds, then copies or saves it. Orbit sends nothing.
import { useCallback, useEffect, useState } from "react";
import pkg from "../../package.json";
import { errorDetail } from "../lib/actionErrors";
import { api } from "../lib/ipc";
import { openLink } from "../lib/openExternal";
import { issueUrl, useReportProblem } from "../lib/reportProblem";
import { resolvedTheme } from "../lib/theme";
import { useApp } from "../stores/app";
import { saveText } from "./toolbox/shared";
import { Button, Dialog, ErrorState } from "./ui";

export function ReportProblem() {
  return useReportProblem((s) => s.open) ? <ReportDialog /> : null;
}

const field = "selectable mt-1 w-full resize-none rounded-[4px] border border-line bg-bg px-2.5 py-1.5 text-[13px] placeholder:text-mute";

function ReportDialog() {
  const happened = useReportProblem((s) => s.happened);
  const expected = useReportProblem((s) => s.expected);
  const [details, setDetails] = useState<string | null>(null);
  // The report, and the text of the boxes it was built from: nothing is copied while the two differ.
  const [report, setReport] = useState({ from: "", text: "" });
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  const close = () => useReportProblem.setState({ open: false });

  const gather = useCallback(() => {
    const { view, previousView, newWorkspaceOpen, selectedId } = useApp.getState();
    const screen = newWorkspaceOpen || (view === "workspace" && !selectedId) ? "new chat" : view;
    setError("");
    api.problemReportDetails(screen, screen === "settings" ? previousView : null, resolvedTheme())
      .then(setDetails, (e) => setError(`Couldn’t build the report. ${errorDetail(e)}`));
  }, []);
  useEffect(gather, [gather]);

  const from = JSON.stringify([happened, expected, details]);
  useEffect(() => {
    if (details === null) return;
    let current = true;
    const timer = window.setTimeout(() => {
      api.problemReport(happened, expected, details).then(
        (text) => { if (current) setReport({ from, text }); },
        (e) => { if (current) setError(`Couldn’t build the report. ${errorDetail(e)}`); },
      );
    }, 200);
    return () => { current = false; window.clearTimeout(timer); };
  }, [from]);
  const ready = report.from === from;

  const copy = async () => {
    setError("");
    try {
      await navigator.clipboard.writeText(report.text);
      setCopied(report.text);
    } catch (e) {
      setError(`Couldn’t copy. Select the text below and copy it. ${errorDetail(e)}`);
    }
  };

  return (
    <Dialog aria-label="Report a problem" className="fixed inset-0 z-[110] grid place-items-center bg-overlay p-4" onDismiss={close}>
      <section className="flex max-h-[calc(100vh-32px)] w-full max-w-[640px] flex-col gap-3 overflow-y-auto rounded-md border border-line-strong bg-raised p-5 text-[13px] shadow-pop">
        <div>
          <h2 className="text-[15px] font-semibold">Report a problem</h2>
          <p className="mt-1 text-dim">Orbit sends nothing. Read the report, then copy or save it and give it to the maintainer.</p>
        </div>
        <label className="block">
          What happened?
          <textarea autoFocus rows={3} maxLength={5000} className={field} value={happened} onChange={(e) => useReportProblem.setState({ happened: e.target.value })} />
        </label>
        <label className="block">
          What did you expect? <span className="text-mute">(optional)</span>
          <textarea rows={2} maxLength={5000} className={field} value={expected} onChange={(e) => useReportProblem.setState({ expected: e.target.value })} />
        </label>
        <div className="flex min-h-[140px] flex-1 flex-col">
          <span id="report-preview">What the report holds</span>
          <pre tabIndex={0} aria-labelledby="report-preview" className="selectable mt-1 h-[240px] min-h-0 shrink overflow-auto whitespace-pre-wrap break-words rounded-[4px] bg-bg p-2.5 font-mono text-[11.5px] text-dim">
            {report.text || "Gathering details…"}
          </pre>
        </div>
        {error && <ErrorState>{error}{details === null && <Button variant="outline" className="ml-2" onClick={gather}>Retry</Button>}</ErrorState>}
        <p className="text-[12px] text-mute">GitHub issues are public. Anyone can read what you paste there.</p>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button className="mr-auto" onClick={close}>Close</Button>
          <Button variant="outline" onClick={() => void openLink(issueUrl(pkg.homepage, pkg.version))}>Open a GitHub issue</Button>
          <Button variant="outline" disabled={!ready} onClick={() => void saveText("orbit-report.md", report.text).catch((e) => setError(`Couldn’t save the report. Choose another folder. ${errorDetail(e)}`))}>Save as file</Button>
          <Button variant="primary" disabled={!ready} onClick={() => void copy()}>{ready && copied === report.text ? "Copied" : "Copy report"}</Button>
        </div>
      </section>
    </Dialog>
  );
}
