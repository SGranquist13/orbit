import { useState } from "react";
import { CalendarClock, LoaderCircle } from "lucide-react";
import { api, type Schedule, type Workspace } from "../../lib/ipc";
import { defaultSchedule, describeShort, textToAction } from "../../lib/routines";
import { isToolboxCommand } from "../../lib/toolbox/slash";
import { useApp } from "../../stores/app";
import { SchedulePreview, WhenControl } from "../ScheduleControls";
import { Button, Popover, cn } from "../ui";

/** Clock button + popover: turns the composer text into a routine bound to this workspace. */
export function ScheduleButton({ ws, text, onScheduled }: { ws: Workspace; text: string; onScheduled: (when: string) => void }) {
  const open = useApp((s) => s.scheduleOpen);
  const skills = useApp((s) => s.skills);
  const [schedule, setSchedule] = useState<Schedule>(() => defaultSchedule("once"));
  const [busy, setBusy] = useState(false);
  const close = () => useApp.getState().setScheduleOpen(false);

  const confirm = async () => {
    if (!text.trim() || busy || isToolboxCommand(text)) return;
    setBusy(true);
    try {
      await api.saveRoutine({
        repoId: ws.repoId,
        name: "",
        schedule,
        action: textToAction(text, skills),
        agent: ws.agent,
        model: ws.model,
        profile: ws.profile,
        mode: "standing",
        standingWorkspaceId: ws.id,
        enabled: true,
      });
      void useApp.getState().refreshRoutines();
      close();
      onScheduled(describeShort(schedule));
    } catch (e) {
      useApp.getState().setError(String(e).replace(/^Error:\s*/, ""));
    }
    setBusy(false);
  };

  return (
    <div className="relative">
      <button
        onClick={() => useApp.getState().setScheduleOpen(!open)}
        title="Schedule this message"
        aria-label="Schedule this message"
        aria-expanded={open}
        className={cn(
          "grid size-8 place-items-center rounded-full text-dim transition-colors hover:bg-hover hover:text-fg",
          open && "bg-hover text-fg",
        )}
      >
        <CalendarClock className="size-4" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onMouseDown={close} />
          <Popover onDismiss={() => close()}
            className="absolute bottom-full left-0 z-20 mb-2 w-[420px] space-y-3 rounded-[10px] border-[1.5px] border-line-strong bg-raised p-3.5 shadow-hard"
            onKeyDown={(e) => e.key === "Escape" && close()}
          >
            <div className="text-[12.5px] font-medium">Send this message later</div>
            <WhenControl schedule={schedule} onChange={setSchedule} />
            <SchedulePreview schedule={schedule} />
            <p className="text-[11.5px] leading-relaxed text-mute">
              {isToolboxCommand(text) ? "Toolbox commands can’t be scheduled. Send it now instead." : text.trim() ? "It will run in this workspace." : "Write the message in the box first."}
            </p>
            <div className="flex items-center gap-2">
              <Button variant="primary" disabled={!text.trim() || busy || isToolboxCommand(text)} onClick={() => void confirm()}>
                {busy ? <LoaderCircle className="size-3.5 animate-spin" /> : <CalendarClock className="size-3.5" />} Schedule
              </Button>
              <Button variant="ghost" onClick={close}>
                Cancel
              </Button>
            </div>
          </Popover>
        </>
      )}
    </div>
  );
}

