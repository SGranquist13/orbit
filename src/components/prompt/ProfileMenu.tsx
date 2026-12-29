import { useEffect, useRef, useState } from "react";
import { ChevronDown, CircleUserRound, Lock } from "lucide-react";
import { activeProfile, workspacePackItems, type Workspace } from "../../lib/ipc";
import { useApp } from "../../stores/app";
import { Button, Popover, cn } from "../ui";
import { chip, chipChevron } from "./HeaderChip";

/** The header's role chip; click to switch it. */
export function ProfileMenu({ ws, running }: { ws: Workspace; running: boolean }) {
  const profiles = useApp((s) => s.profiles);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const current = activeProfile(profiles, ws);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const settings = useApp(s => s.settings);
  return (
    <span ref={ref} className="relative flex min-w-0">
      <button
        data-profile-trigger
        onClick={() => setOpen((o) => !o)}
        title={`${current?.description ?? "No role set"}\n\nSwitch profile`}
        className={cn(chip, "hover:bg-hover")}
      >
        {current?.readonly ? <Lock className="size-3.5 shrink-0 text-mute" /> : <CircleUserRound className="size-3.5 shrink-0 text-mute" />}
        <span className="min-w-0 truncate">{current?.name ?? "No role"}</span>
        <ChevronDown className={chipChevron} />
      </button>
      {open && (
        <Popover onDismiss={() => setOpen(false)} className="absolute bottom-full left-0 z-30 mb-2 max-h-[50vh] w-[320px] overflow-y-auto rounded-[6px] border-[1.5px] border-line-strong bg-raised p-1 shadow-hard">
          <Button className="w-full justify-between" onClick={() => {setOpen(false);useApp.getState().openSettingsAt("agents");}}>
            Access settings <span className="text-[12px] text-mute">{current?.readonly ? "Read-only" : settings?.approvalsMode === "rules" ? "Ask before risky actions" : "Agents"}</span>
          </Button>
          {current && (
            <li>
              <button
                data-profile=""
                disabled={running}
                onClick={() => {
                  setOpen(false);
                  void useApp.getState().setProfile(ws.id, null);
                }}
                className="flex w-full flex-col rounded-[3px] px-2.5 py-1.5 text-left hover:bg-hover disabled:opacity-40"
              >
                <span className="text-[12px] font-medium text-fg">No role</span>
                <span className="truncate text-[11px] font-normal text-mute">Remove the role instructions</span>
              </button>
            </li>
          )}
          {workspacePackItems(profiles, ws).map((p) => (
            <li key={p.id}>
              <button
                data-profile={p.id}
                disabled={running}
                title={running ? "Wait for the current turn to finish" : `${p.name}\n${p.description}`}
                onClick={() => {
                  setOpen(false);
                  if (p.id !== current?.id) void useApp.getState().setProfile(ws.id, p.id);
                }}
                className={cn(
                  "flex w-full flex-col rounded-[3px] px-2.5 py-1.5 text-left hover:bg-hover disabled:opacity-40",
                  p.id === current?.id && "bg-hover",
                )}
              >
                <span className="flex items-center gap-1.5 text-[12px] font-medium text-fg">
                  {p.name}
                  {p.readonly && <Lock className="size-3 text-mute" />}
                </span>
                <span className="truncate text-[11px] font-normal text-mute">{p.description}</span>
              </button>
            </li>
          ))}
        </Popover>
      )}
    </span>
  );
}

