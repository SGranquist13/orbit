// The one trust question, asked after adding a project and from New chat, Settings and the palette.
import { useState } from "react";
import { useApp } from "../stores/app";
import { TRUST_EXPLANATION } from "../lib/trust";
import { Button, Dialog } from "./ui";

export const askToTrust = (repoId: string) => useApp.setState({ trustRepoId: repoId });

export function TrustDialog() {
  const repo = useApp((s) => s.repos.find((r) => r.id === s.trustRepoId));
  const [busy, setBusy] = useState(false);
  if (!repo) return null;
  const close = () => useApp.setState({ trustRepoId: null });
  const trust = async () => {
    setBusy(true);
    if (await useApp.getState().setRepoTrusted(repo.id, true)) close();
    setBusy(false);
  };
  return (
    <Dialog aria-label="Trust this project?" data-testid="trust-dialog" className="fixed inset-0 z-[90] grid place-items-center bg-overlay" onDismiss={close}>
      <section className="w-[440px] space-y-3 rounded-md border border-line-strong bg-raised p-5 text-[13px] shadow-pop">
        <h2 className="text-[15px] font-semibold">Trust this project?</h2>
        <div>
          <p className="font-medium">{repo.name}</p>
          <p className="selectable break-all font-mono text-[12px] text-mute">{repo.path}</p>
        </div>
        <p className="text-dim">{TRUST_EXPLANATION}</p>
        <div className="flex justify-end gap-2 pt-1">
          <Button onClick={close}>Not now</Button>
          <Button variant="primary" data-testid="trust-project" disabled={busy} onClick={() => void trust()}>Trust project</Button>
        </div>
      </section>
    </Dialog>
  );
}
