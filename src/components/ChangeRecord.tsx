// "Change record": what Orbit itself stored about a chat's change, and what it cannot show. Nothing is sent.
import { useCallback, useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { Check, Minus, X } from "lucide-react";
import { create } from "zustand";
import { errorDetail } from "../lib/actionErrors";
import { isTauri } from "../lib/env";
import { api, type ChangeRecord as RecordData } from "../lib/ipc";
import { Button, Dialog, ErrorState, Skeleton } from "./ui";

const useChangeRecord = create<{ workspaceId: string | null }>(() => ({ workspaceId: null }));
export const showChangeRecord = (workspaceId: string) => useChangeRecord.setState({ workspaceId });

export function ChangeRecord() {
  const id = useChangeRecord((s) => s.workspaceId);
  return id ? <RecordDialog key={id} id={id} /> : null;
}

const labels = { plan: "Plan", tested: "Tested", reviewed: "Reviewed", decisions: "Decisions", approved: "Approved" };
const marks = {
  check: { Icon: Check, color: "text-ok", name: "Yes" },
  none: { Icon: Minus, color: "text-mute", name: "Not shown" },
  bad: { Icon: X, color: "text-bad", name: "Problem" },
};
const FIRST = 4;

function RecordDialog({ id }: { id: string }) {
  const [record, setRecord] = useState<RecordData | null>(null);
  const [error, setError] = useState("");
  const [all, setAll] = useState(false);
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState("");
  const close = () => useChangeRecord.setState({ workspaceId: null });

  const load = useCallback(() => {
    setError("");
    api.changeRecord(id).then(setRecord, (e) => setError(`Couldn’t read the record. ${errorDetail(e)}`));
  }, [id]);
  useEffect(load, [load]);

  const copy = async () => {
    if (!record) return;
    setError("");
    try {
      await navigator.clipboard.writeText(record.prText);
      setCopied(true);
    } catch (e) {
      setError(`Couldn’t copy. Save the record instead. ${errorDetail(e)}`);
    }
  };

  const saveFile = async () => {
    setError("");
    try {
      const destination = isTauri()
        ? await save({ title: "Save change record", defaultPath: "change-record.md", filters: [{ name: "Markdown", extensions: ["md"] }] })
        : "change-record.md";
      if (destination !== null) setSaved(await api.saveChangeRecord(id, destination));
    } catch (e) {
      setError(`Couldn’t save the record. Choose a writable folder and try again. ${errorDetail(e)}`);
    }
  };

  const open = record ? (all ? record.open : record.open.slice(0, FIRST)) : [];
  return (
    <Dialog aria-label="Change record" className="fixed inset-0 z-[110] grid place-items-center bg-overlay p-4" onDismiss={close}>
      <section className="flex max-h-[calc(100vh-32px)] w-full max-w-[560px] flex-col gap-4 rounded-2xl bg-raised p-5 text-[13px] shadow-pop">
        <div>
          <h2 className="text-[15px] font-semibold">Change record</h2>
          <p className="mt-1 text-dim">What Orbit stored about this change. It stays on this PC.</p>
        </div>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto">
          {!record && !error && <Skeleton label="Reading the record" />}
          {record?.empty && <p>Nothing to record yet. Send this chat a task, then open the record again.</p>}
          {record && !record.empty && <>
            <ul className="flex flex-col">
              {record.rows.map((row) => {
                const { Icon, color, name } = marks[row.state];
                return (
                  <li key={row.key} data-state={row.state} className="flex gap-3 py-1.5">
                    <Icon role="img" aria-label={name} className={`mt-0.5 size-4 shrink-0 ${color}`} />
                    <span className="w-[76px] shrink-0 font-medium">{labels[row.key]}</span>
                    <span className="min-w-0 break-words text-dim">{row.text}</span>
                  </li>
                );
              })}
            </ul>
            <div>
              <h3 className="font-semibold">Still open</h3>
              <ul className="mt-1 flex list-disc flex-col gap-1 pl-4 text-dim">
                {open.map((line) => <li key={line} className="break-words">{line}</li>)}
              </ul>
              {record.open.length > FIRST && <Button className="-ml-3 mt-1" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show less" : "Show all"}</Button>}
            </div>
          </>}
          {saved && <p role="status" className="selectable break-all text-mute">Saved to {saved}</p>}
        </div>
        {error && <ErrorState>{error}{!record && <Button variant="outline" className="ml-2" onClick={load}>Retry</Button>}</ErrorState>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button onClick={close}>Close</Button>
          {record && !record.empty && <>
            <Button variant="outline" onClick={() => void saveFile()}>Save</Button>
            <Button variant="primary" className="min-w-[10rem] justify-center" onClick={() => void copy()}>{copied ? "Copied" : "Copy for pull request"}</Button>
          </>}
        </div>
      </section>
    </Dialog>
  );
}
