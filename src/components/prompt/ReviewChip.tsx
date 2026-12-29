import { discardReview, sendReview, useReviewComments } from "../../stores/review";

/** Drafted diff comments waiting to be sent, shown next to the context meter. */
export function ReviewChip({ wsId }: { wsId: string }) {
  const drafts = useReviewComments(wsId);
  if (!drafts.length) return null;
  return (
    <span data-review-chip className="flex items-center gap-1.5 text-[11px] text-mute">
      <span className="font-medium text-dim">Review ({drafts.length})</span>
      <button type="button" onClick={() => void sendReview(wsId)} className="rounded-[3px] border border-line px-1.5 py-0.5 text-fg hover:bg-hover">
        Send
      </button>
      <button type="button" onClick={() => void discardReview(wsId)} className="rounded-[3px] border border-line px-1.5 py-0.5 hover:bg-hover hover:text-fg">
        Discard
      </button>
    </span>
  );
}

