import { Dialog, IconButton } from "../ui";
import { useEffect, useRef, useState } from "react";
import { Pencil, Plus, RotateCcw, X } from "lucide-react";
import { commands, formerTitle, bindings, conflicts, displayBinding, normalizeEvent, type Command } from "../../lib/keybindings";
import { setRecordingKeys } from "../../lib/keybindingRuntime";
import { confirmAction } from "../../lib/confirm";
import { Button, Kbd } from "../ui";
import { SubHeading, save, useSettings } from "./controls";

const groups = ["General", "Views", "Code", "Editor", "Terminal", "Agent"];
const chatKeys = [
  ["Enter", "Send message"],
  ["Shift Enter", "New line"],
  ["Esc", "Stop the running turn"],
  ["/", "Open skill menu"],
  ["↑ / ↓", "Navigate menus"],
  ["Tab", "Accept highlighted skill"],
];

function Chips({ binding }: { binding: string }) {
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-1">
      {binding.split(" ").map((part, i) => (
        <span key={i} className="inline-flex flex-wrap gap-0.5">
          {displayBinding(part)
            .split(" ")
            .map((key, j) => (
              <Kbd key={j}>{key}</Kbd>
            ))}
        </span>
      ))}
    </span>
  );
}

export function Shortcuts() {
  const settings = useSettings();
  const [search, setSearch] = useState("");
  const [record, setRecord] = useState<{ command: Command; add: boolean } | null>(null);
  const [value, setValue] = useState("");
  const started = useRef(0),
    recorded = useRef("");
  const overrides = settings?.keybindings ?? {};
  const change = (command: Command, add = false) => {
    recorded.current = "";
    started.current = 0;
    setValue("");
    setRecordingKeys(true);
    setRecord({ command, add });
  };
  const closeRecorder = () => {
    setRecordingKeys(false);
    setRecord(null);
  };
  useEffect(() => {
    if (!record) return;
    const capture = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      if (e.key === "Escape") {
        closeRecorder();
        return;
      }
      if (e.key === "Enter" && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && recorded.current) {
        const key = recorded.current;
        const next = record.add ? [...new Set([...bindings(record.command.id, overrides), key])] : [key];
        void save({ keybindings: { ...overrides, [record.command.id]: next } });
        closeRecorder();
        return;
      }
      const key = normalizeEvent(e);
      if (!key) return;
      if (recorded.current && !recorded.current.includes(" ") && Date.now() - started.current < 1000) {
        recorded.current += " " + key;
      } else {
        recorded.current = key;
        started.current = Date.now();
      }
      setValue(recorded.current);
    };
    window.addEventListener("keydown", capture, true);
    return () => {
      window.removeEventListener("keydown", capture, true);
      setRecordingKeys(false);
    };
  }, [record, overrides]);
  const reset = (id: string) => {
    const next = { ...overrides };
    delete next[id];
    void save({ keybindings: next });
  };
  const resetAll = () => {
    void confirmAction("Reset all keyboard shortcuts to defaults?", "Reset all").then((ok) => {
      if (ok) return save({ keybindings: {} });
    });
  };
  const matches = commands.filter((c) => {
    const keys = bindings(c.id, overrides);
    return `${c.title} ${formerTitle(c.id)} ${c.id} ${keys.join(" ")} ${keys.map(displayBinding).join(" ")}`
      .toLowerCase()
      .includes(search.toLowerCase());
  });
  const others = record && value ? conflicts(record.command.id, value, overrides) : [];

  return (
    <>
      <div className="flex items-center gap-3">
        <input
          aria-label="Search keyboard shortcuts"
          placeholder="Search shortcuts"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-9 min-w-0 flex-1 rounded-lg bg-raised px-3 text-[13px]"
        />
        <Button onClick={resetAll}>Reset all</Button>
      </div>
      {groups.map((group) => {
        const rows = matches.filter((c) => c.group === group);
        if (!rows.length) return null;
        return (
          <div key={group}>
            <SubHeading>{group}</SubHeading>
            <ul>
              {rows.map((c) => {
                const changed = Object.hasOwn(overrides, c.id);
                return (
                  <li key={c.id} data-command={c.id} onDoubleClick={() => change(c)} className="group/key flex min-h-10 flex-wrap items-center gap-x-3 rounded-lg px-2 -mx-2 hover:bg-hover focus-within:bg-hover">
                    <span className="min-w-0 flex-1 text-[13px]" title={c.id}>
                      {c.title}
                      {changed && <span className="ml-2 text-[12px] text-mute">Changed</span>}
                    </span>
                    <span className="flex gap-0.5 opacity-0 group-hover/key:opacity-100 group-focus-within/key:opacity-100">
                      <IconButton label={`Change ${c.title}`} onClick={() => change(c)}><Pencil className="size-3.5" /></IconButton>
                      <IconButton label={`Add another key for ${c.title}`} onClick={() => change(c, true)}><Plus className="size-3.5" /></IconButton>
                      {bindings(c.id, overrides).length > 0 && (
                        <IconButton label={`Remove keys for ${c.title}`} onClick={() => void save({ keybindings: { ...overrides, [c.id]: [] } })}><X className="size-3.5" /></IconButton>
                      )}
                      {changed && <IconButton label={`Reset ${c.title} to default`} onClick={() => reset(c.id)}><RotateCcw className="size-3.5" /></IconButton>}
                    </span>
                    <span className="flex min-w-24 flex-wrap justify-end gap-2">
                      {bindings(c.id, overrides).length ? bindings(c.id, overrides).map((key) => <Chips key={key} binding={key} />) : <span className="text-[12px] text-mute">None</span>}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
      {!matches.length && <p className="py-6 text-[13px] text-mute">No matching shortcuts.</p>}
      <SubHeading>Chat (fixed)</SubHeading>
      <ul>
        {chatKeys
          .filter(([key, title]) => `${key} ${title}`.toLowerCase().includes(search.toLowerCase()))
          .map(([key, title]) => (
            <li key={title} className="flex min-h-10 items-center justify-between gap-3 text-[13px]">
              {title}
              <Kbd>{key}</Kbd>
            </li>
          ))}
      </ul>
      {record && (
        <Dialog aria-label="Record keybinding" className="fixed inset-0 z-[80] grid place-items-center bg-overlay" onDismiss={closeRecorder}>
          <div
            onMouseDown={(e) => e.stopPropagation()}
            className="max-h-[90vh] w-[480px] max-w-[90vw] overflow-y-auto rounded-2xl bg-raised p-5 shadow-pop"
          >
            <h3 className="text-[15px] font-semibold">Press a shortcut, then Enter to save</h3>
            <p className="mt-2 text-[12px] text-mute">{record.command.title} · Escape to cancel</p>
            <div aria-live="polite" className="my-5 min-h-6">
              {value && <Chips binding={value} />}
            </div>
            <p className="text-[12px] text-mute">
              {others.length} other commands have this keybinding
              {others.length ? `: ${others.map((c) => c.title).join(", ")}` : "."}
            </p>
            <Button className="mt-4" onClick={closeRecorder}>
              Cancel
            </Button>
          </div>
        </Dialog>
      )}
    </>
  );
}
