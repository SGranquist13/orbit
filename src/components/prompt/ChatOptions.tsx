// The options button above the prompt box: the chat's role, access, context and packs.
import { useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { activeProfile, type Workspace } from "../../lib/ipc";
import { useApp } from "../../stores/app";
import { ContextMeter } from "../ContextMeter";
import { Popover } from "../ui";
import { RoundIcon } from "./HeaderChip";
import { RoleList } from "./ProfileMenu";

const row = "flex h-9 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[13px] hover:bg-hover";

export function ChatOptions({ ws, running, access }: { ws: Workspace; running: boolean; access: string }) {
  const [open, setOpen] = useState(false);
  const none = useApp((s) => !activeProfile(s.profiles, ws));
  const go = (then: () => void) => () => { setOpen(false); then(); };
  return (
    <span className="relative flex">
      <RoundIcon data-chat-options label="Session settings" aria-expanded={open} onClick={() => setOpen(!open)}><SlidersHorizontal className="size-4" /></RoundIcon>
      {open && <>
        <div className="fixed inset-0 z-20" onMouseDown={() => setOpen(false)} />
        <Popover aria-label="Chat options" onDismiss={() => setOpen(false)} className="absolute bottom-full right-0 z-30 mb-2 max-h-[70vh] w-[320px] overflow-y-auto rounded-[14px] bg-raised p-2 shadow-pop">
          <div className="px-2.5 pb-1 pt-1 text-[12px] text-mute">Role{none && ": none"}</div>
          <RoleList ws={ws} running={running} onPick={() => setOpen(false)} />
          <div className="mt-2 border-t border-line pt-2">
            <ContextMeter ws={ws} running={running} inline />
            <button type="button" className={row} onClick={go(() => useApp.getState().openSettingsAt("agents"))}><span className="flex-1">Access settings</span><span className="text-[12px] text-mute">{access}</span></button>
            <button type="button" className={row} onClick={go(() => useApp.getState().openPlugins("Installed packs"))}>Installed packs</button>
          </div>
        </Popover>
      </>}
    </span>
  );
}
