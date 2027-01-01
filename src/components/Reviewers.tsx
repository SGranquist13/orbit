/** Who reviews a pull request: the Ship panel's Reviewers section, and the parts it shares with the Review view. */
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { reviewApi, type PrReviewer, type PrStatus } from "../lib/ipc";
import { prRepo } from "../lib/shipState";
import { useApp } from "../stores/app";
import { Button, cn } from "./ui";

const STANDING: Record<PrReviewer["state"], [label: string, tone: string]> = {
  waiting: ["Waiting", "text-mute"],
  approved: ["Approved", "text-ok"],
  changes: ["Changes requested", "text-fg"],
  commented: ["Commented", "text-mute"],
};

export function ReviewersSection({ wsId, pr, primary }: { wsId: string; pr: PrStatus; primary: boolean }) {
  const [asking, setAsking] = useState(false);
  const [suggested, setSuggested] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const repo = prRepo(pr.url);
  const open = pr.state === "OPEN";

  // Suggestions are a help, not a need: without them you type a name.
  useEffect(() => {
    if (!asking || !repo) return;
    let live = true;
    reviewApi.detail(repo, pr.number).then((d) => { if (live) setSuggested(d.suggestedReviewers); }, () => {});
    return () => { live = false; };
  }, [asking, repo, pr.number]);

  const request = async (login: string) => {
    if (!repo) return;
    setBusy(true);
    try {
      await reviewApi.requestReviewers(repo, pr.number, [login], []);
      setAsking(false);
      await useApp.getState().refreshPr(wsId, true);
    } catch (e) {
      useApp.getState().setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  if (!open && pr.reviewers.length === 0) return null;
  return (
    <section data-testid="ship-reviewers" aria-label="Reviewers" className="space-y-1 border-t border-line pt-3 text-[12px]">
      <div className="flex items-center gap-2">
        <h4 className="flex-1 text-[13px] font-semibold text-fg">Reviewers</h4>
        {open && repo && (
          <Button variant={primary && !asking ? "primary" : "outline"} aria-expanded={asking} disabled={busy} onClick={() => setAsking(!asking)}>
            {asking ? "Cancel" : "Request"}
          </Button>
        )}
      </div>
      {pr.reviewers.length === 0 && !asking && (
        <p className="text-mute">{pr.reviewDecision === "REVIEW_REQUIRED" ? "GitHub needs an approval before this can merge." : "Nobody asked yet."}</p>
      )}
      {pr.reviewers.map((r) => (
        <div key={r.login} className="flex h-7 items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-fg" title={r.login}>{r.login}</span>
          <span className={cn("shrink-0", STANDING[r.state][1])}>{STANDING[r.state][0]}</span>
        </div>
      ))}
      {asking && <div className="space-y-2 pt-1"><RequestReviewer busy={busy} suggested={suggested.filter((s) => !pr.reviewers.some((r) => r.login === s))} onRequest={(login) => void request(login)} /></div>}
    </section>
  );
}

/** Suggested people, and a box for anyone else. */
export function RequestReviewer({ suggested, busy, onRequest }: { suggested: string[]; busy?: boolean; onRequest: (login: string) => void }) {
  const [login, setLogin] = useState("");
  return (
    <>
      {suggested.length > 0 && (
        <Group title="Suggested">
          {suggested.map((r) => (
            <Person key={r} login={r}>
              <IconBtn title={`Request ${r}`} disabled={busy} onClick={() => onRequest(r)}><Plus className="size-3.5" /></IconBtn>
            </Person>
          ))}
        </Group>
      )}
      <form
        className="flex gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          const v = login.trim().replace(/^@/, "");
          if (v && !busy) onRequest(v), setLogin("");
        }}
      >
        <input
          value={login}
          onChange={(e) => setLogin(e.target.value)}
          onKeyDown={(e) => { if (e.key !== "Escape" && e.key !== "Tab") e.stopPropagation(); }}
          placeholder="username or org/team"
          aria-label="Reviewer to request"
          className="h-8 min-w-0 flex-1 rounded-lg bg-bg px-2 text-[13px] placeholder:text-mute"
        />
        <Button variant="outline" type="submit" disabled={busy || !login.trim()}>Request</Button>
      </form>
    </>
  );
}

export function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-mute">{title}</div>
      <div className="space-y-0.5">{children}</div>
    </div>
  );
}

export function Person({ login, children }: { login: string; children: React.ReactNode }) {
  return (
    <div className="flex h-7 items-center gap-2 rounded-lg px-1.5 hover:bg-hover">
      <span className="min-w-0 flex-1 truncate">{login}</span>
      {children}
    </div>
  );
}

export function IconBtn({ title, disabled, onClick, children }: { title: string; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button disabled={disabled} onClick={onClick} title={title} aria-label={title} className="grid size-6 place-items-center rounded-md text-mute hover:bg-raised hover:text-fg">
      {children}
    </button>
  );
}
