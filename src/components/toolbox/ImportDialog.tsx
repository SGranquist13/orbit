// Import a toolbox by pasting its YAML.
import { useState } from "react";
import { toolboxApi, type Toolbox } from "../../lib/ipc";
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
        <ActionButton variant="primary" busy={!!action.busy} busyLabel="Importing…" disabled={!yaml.trim()} onClick={submit}>Import</ActionButton>
      </>
    }>
      <p className="text-dim">Paste the YAML of a toolbox. Read its commands before you run it.</p>
      <textarea aria-label="Toolbox YAML" autoFocus rows={14} spellCheck={false} className={cn(input, "font-mono text-[12px]")} value={yaml} onChange={(e) => setYaml(e.target.value)} />
      {action.error && <Problem>{action.error}</Problem>}
    </Modal>
  );
}
