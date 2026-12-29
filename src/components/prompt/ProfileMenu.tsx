import { useState } from "react";
import { ChevronDown, CircleUserRound, Lock } from "lucide-react";
import { activeProfile, workspacePackItems, type Workspace } from "../../lib/ipc";
import { useApp } from "../../stores/app";
import { Popover, cn } from "../ui";
import { chip, chipChevron } from "./HeaderChip";

/** The roles this chat can take; used by the role chip and the chat options. */
export function RoleList({ ws, running, onPick }: { ws: Workspace; running: boolean; onPick: () => void }) {
  const profiles = useApp((s) => s.profiles);
  const current = activeProfile(profiles, ws);
  return (
    <ul>
          {current && (
            <li>
              <button
                data-profile=""
                disabled={running}
                onClick={() => {
                  onPick();
                  void useApp.getState().setProfile(ws.id, null);
                }}
                className="flex w-full flex-col rounded-lg px-2.5 py-1.5 text-left hover:bg-hover disabled:opacity-40"
              >
                <span className="text-[13px] font-medium text-fg">No role</span>
                <span className="truncate text-[12px] font-normal text-mute">Remove the role instructions</span>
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
                  onPick();
                  if (p.id !== current?.id) void useApp.getState().setProfile(ws.id, p.id);
                }}
                className={cn(
                  "flex w-full flex-col rounded-md px-2.5 py-1.5 text-left hover:bg-hover disabled:opacity-40",
                  p.id === current?.id && "bg-hover",
                )}
              >
                <span className="flex items-center gap-1.5 text-[13px] font-medium text-fg">
                  {p.name}
                  {p.readonly && <Lock className="size-3 text-mute" />}
                </span>
                <span className="line-clamp-2 text-[12px] font-normal text-mute">{p.description}</span>
              </button>
            </li>
          ))}
    </ul>
  );
}

/** The role chip, shown only while a role is set; click to switch it. */
export function ProfileMenu({ ws, running }: { ws: Workspace; running: boolean }) {
  const profiles = useApp((s) => s.profiles);
  const [open, setOpen] = useState(false);
  const current = activeProfile(profiles, ws);
  if (!current) return null;
  return (
    <span className="relative flex min-w-0">
      <button data-profile-trigger onClick={() => setOpen((o) => !o)} aria-expanded={open} title={`${current.description}\n\nSwitch role`} className={cn(chip, "hover:bg-hover")}>
        {current.readonly ? <Lock className="size-3.5 shrink-0 text-mute" /> : <CircleUserRound className="size-3.5 shrink-0 text-mute" />}
        <span className="min-w-0 truncate">{current.name}</span>
        <ChevronDown className={chipChevron} />
      </button>
      {open && <>
        <div className="fixed inset-0 z-20" onMouseDown={() => setOpen(false)} />
        <Popover aria-label="Role" onDismiss={() => setOpen(false)} className="absolute bottom-full left-0 z-30 mb-2 max-h-[50vh] w-[320px] overflow-y-auto rounded-[14px] bg-raised p-2 shadow-pop">
          <RoleList ws={ws} running={running} onPick={() => setOpen(false)} />
        </Popover>
      </>}
    </span>
  );
}
