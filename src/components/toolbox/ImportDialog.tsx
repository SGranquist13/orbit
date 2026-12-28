// Import a toolbox from pasted YAML or a chosen file, read by the user before it is saved.
import { useState } from "react";
import { toolboxApi, type Toolbox } from "../../lib/ipc";
import { hasHidden } from "../../lib/toolbox/visible";
import { cn, Button } from "../ui";
import { ActionButton, Modal, Problem, input, useAction } from "./shared";

export function ImportDialog({ onClose, onImported }: { onClose: () => void; onImported: (toolbox: Toolbox) => void }) {
  const [yaml, setYaml] = useState("");
  const [done, setDone] = useState<{ toolbox: Toolbox; warnings: string[] } | null>(null);
  const action = useAction();
  const submit = () => void action.run("import", async () => {
    const { warnings, ...toolbox } = await toolboxApi.import(yaml);
    await onImported(toolbox);
    if (warnings.length) setDone({ toolbox, warnings });
    else onClose();
  });
  // A chosen file only fills the box: nothing is saved until Import.
  const choose = () => void action.run("open", async () => {
    const text = await toolboxApi.openText();
    if (text !== null) setYaml(text);
  });
  if (done) {
    return (
      <Modal title="Imported with warnings" onClose={onClose} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
        <p className="text-dim">“{done.toolbox.name}” was saved. These parts of the file were not used:</p>
        <Problem tone="warn">{done.warnings.join("\n")}</Problem>
      </Modal>
    );
  }
  return (
    <Modal wide title="Import toolbox" onClose={onClose} footer={
      <>
        <Button onClick={onClose}>Cancel</Button>
        <ActionButton variant="primary" busy={action.busy === "import"} busyLabel="Importing…" disabled={!yaml.trim()} onClick={submit}>Import</ActionButton>
      </>
    }>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 flex-1 text-dim">Paste the YAML of a toolbox, or choose a file. Read its commands before you run it.</p>
        <ActionButton variant="outline" busy={action.busy === "open"} busyLabel="Opening…" disabled={!!action.busy} onClick={choose}>Choose file…</ActionButton>
      </div>
      <textarea aria-label="Toolbox YAML" autoFocus rows={14} spellCheck={false} className={cn(input, "font-mono text-[12px]")} value={yaml} onChange={(e) => setYaml(e.target.value)} />
      {hasHidden(yaml) && <Problem tone="warn">This text has characters that draw nothing or reorder what is around them.</Problem>}
      {action.error && <Problem>{action.error}</Problem>}
    </Modal>
  );
}
