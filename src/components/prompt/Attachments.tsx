// What is attached to the next message: stored as soon as it is added, shown inside the box.
import { useEffect, useRef, useState } from "react";
import { LoaderCircle, X } from "lucide-react";
import { api, type FileRef, type ImageRef } from "../../lib/ipc";
import { errorDetail } from "../../lib/actionErrors";
import { MAX_FILE_BYTES, formatSize, isImageFile, prepareImage, toDataUrl } from "../../lib/images";
import { FileChip } from "../ChatImage";
import { cn } from "../ui";

export interface Pending {
  id: number;
  name: string;
  size: number;
  preview?: string; // object URL for images
  image?: ImageRef;
  file?: FileRef;
  error?: string;
}
let pendingId = 0;

/** The attachments of one workspace's next message. */
export function useAttachments(wsId: string) {
  const [pending, setPending] = useState<Pending[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);

  const addFiles = (files: File[]) => {
    for (const f of files) {
      const id = ++pendingId;
      const isImg = isImageFile(f);
      const item: Pending = { id, name: f.name || "image", size: f.size, preview: isImg ? URL.createObjectURL(f) : undefined };
      if (!isImg && f.size > MAX_FILE_BYTES) {
        setPending((p) => [...p, { ...item, error: `Over ${formatSize(MAX_FILE_BYTES)}` }]);
        continue;
      }
      setPending((p) => [...p, item]);
      void (async () => {
        try {
          if (isImg) {
            const { data, mediaType } = await prepareImage(f);
            const image = await api.saveImage(wsId, data, mediaType);
            setPending((p) => p.map((x) => (x.id === id ? { ...x, image } : x)));
          } else {
            const data = (await toDataUrl(f)).replace(/^data:[^,]*,/, "");
            const file = await api.saveFile(wsId, f.name, data, f.type || "application/octet-stream");
            setPending((p) => p.map((x) => (x.id === id ? { ...x, file } : x)));
          }
        } catch (e) {
          setPending((p) => p.map((x) => (x.id === id ? { ...x, error: errorDetail(e) } : x)));
        }
      })();
    }
  };
  const removePending = (id: number) =>
    setPending((p) => {
      const gone = p.find((x) => x.id === id);
      if (gone?.preview) URL.revokeObjectURL(gone.preview);
      return p.filter((x) => x.id !== id);
    });
  const addRef = useRef(addFiles);
  addRef.current = addFiles;

  // Drops on the chat, and the palette's "Attach file…".
  useEffect(() => {
    const onFiles = (e: Event) => {
      const d = (e as CustomEvent<{ workspaceId: string; files: File[] }>).detail;
      if (d.workspaceId === wsId) addRef.current(d.files);
    };
    const onPick = () => fileInput.current?.click();
    window.addEventListener("orbit-attach-files", onFiles);
    window.addEventListener("orbit-attach-image", onPick);
    return () => {
      window.removeEventListener("orbit-attach-files", onFiles);
      window.removeEventListener("orbit-attach-image", onPick);
    };
  }, [wsId]);

  // Attachments belong to a workspace; switching away drops unsent ones.
  useEffect(() => () => setPending([]), [wsId]);

  return { pending, setPending, fileInput, addFiles, removePending };
}

/** Images as thumbnails, other files as chips; progress and errors show on the item. */
export function PendingStrip({ items, onRemove }: { items: Pending[]; onRemove: (id: number) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2.5 pl-4 pr-14 pt-4" data-pending-strip>
      {items.map((p) =>
        p.preview ? (
          <span key={p.id} className="relative inline-flex" data-pending-image>
            <img
              src={p.preview}
              alt={p.name}
              title={p.error ?? p.name}
              className={cn("size-14 rounded-[12px] border border-line-strong object-cover", !p.image && !p.error && "opacity-50", p.error && "border-2 border-bad")}
            />
            {!p.image && !p.error && <LoaderCircle className="absolute inset-0 m-auto size-4 animate-spin text-fg" />}
            <button type="button" onClick={() => onRemove(p.id)} aria-label={`Remove ${p.name}`} title={`Remove ${p.name}`}
              className="absolute -right-2 -top-2 grid size-5 place-items-center rounded-full border border-line-strong bg-raised text-dim hover:text-fg">
              <X className="size-3" />
            </button>
          </span>
        ) : (
          <FileChip key={p.id} file={p} uploading={!p.file && !p.error} error={p.error?.slice(0, 60)} onRemove={() => onRemove(p.id)} />
        ),
      )}
    </div>
  );
}
