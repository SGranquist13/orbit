// The one prompt box, used by a chat and by New chat: a header bar above, a large soft box with the
// text and a row of actions, and, while the agent works, a tray whose lower edge says what it is doing.
import { cn } from "../ui";

export function PromptBox({ left, right, menu, above, field, corner, actions, submit, tray, className }: {
  /** Header bar: chips on the left, icon buttons on the right. */
  left: React.ReactNode;
  right: React.ReactNode;
  /** A list that opens over the header, such as `/` skills. */
  menu?: React.ReactNode;
  /** Inside the box, above the text: attachments, goal fields, warnings. */
  above?: React.ReactNode;
  field: React.ReactNode;
  /** The top right corner: Improve. */
  corner?: React.ReactNode;
  /** The row inside the box: actions on the left, voice and send on the right. */
  actions: React.ReactNode;
  submit: React.ReactNode;
  tray?: React.ReactNode;
  className?: string;
}) {
  return (
    <div data-prompt-box className={cn("@container relative mx-auto w-full max-w-[760px]", className)}>
      {menu}
      <div className="mb-1.5 flex min-w-0 items-center gap-2 px-[5px]">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">{left}</div>
        <div className="flex shrink-0 items-center gap-0.5">{right}</div>
      </div>
      {/* The outer 5px is the ring; while working it grows into the tray. */}
      <div className="prompt-ring rounded-[26px] p-[5px]">
        <div className="relative rounded-[20px] border border-line-strong bg-raised">
          {above}
          <div className="relative">
            {field}
            {corner && <div className="absolute right-3 top-3 z-10 flex items-center gap-1">{corner}</div>}
          </div>
          <div className="flex min-w-0 items-center gap-1 px-3 pb-3 pt-1">
            {actions}
            <span className="flex-1" />
            {submit}
          </div>
        </div>
        {tray}
      </div>
    </div>
  );
}

/** A thin upright rule between groups in the header bar and the action row. */
export function Divider() {
  return <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-line-strong" />;
}
