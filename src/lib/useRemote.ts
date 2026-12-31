import { useEffect, useState } from "react";
import { api } from "./ipc";

/** `host/owner/repo` the workspace pushes to; null while unknown or without a hosted origin. */
export function useRemote(workspaceId: string, ask = true) {
  const [remote, setRemote] = useState<{ id: string; slug: string | null } | null>(null);
  useEffect(() => {
    if (!ask) return;
    let live = true;
    // A label, not an action: without it the chat simply names no remote.
    api.repoRemote(workspaceId).then((slug) => { if (live) setRemote({ id: workspaceId, slug }); }, () => {});
    return () => { live = false; };
  }, [workspaceId, ask]);
  return remote?.id === workspaceId ? remote.slug : null;
}
