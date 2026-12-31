import { useEffect, useState } from "react";
import { openDraft } from "../lib/snapDrafts.js";
import type { QueuedSnap } from "../lib/snapDrafts.js";
import { discardSnap, retrySnap, useOnline } from "../lib/snapQueue.js";
import { btnPrimary, formatActivityTime } from "../lib/ui.js";
import Sheet from "./Sheet.js";

export default function SnapOutboxSheet({ userId, item, onClose }: {
  userId: string;
  item: QueuedSnap;
  onClose: () => void;
}) {
  const online = useOnline();
  const [preview, setPreview] = useState<{ url: string; video: boolean; caption: string }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (!item.recipientIds) return;
    let active = true;
    let url: string | undefined;
    void openDraft(userId, item).then(({ file, caption }) => {
      if (!active) return;
      url = URL.createObjectURL(file);
      setPreview({ url, caption, video: file.type.startsWith("video/") });
    }, () => {
      if (active) setError("This device could not open the saved Snap.");
    });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [userId, item]);

  async function act(discard: boolean) {
    setBusy(true);
    setError("");
    try {
      if (discard) await discardSnap(userId, item.id);
      else await retrySnap(userId, item.id);
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update this Snap.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open title={item.failure ? "Snap not sent" : "Queued Snap"} onClose={onClose}
      footer={<div className="flex items-center justify-between gap-3">
        <button type="button" disabled={busy || (!item.failure && online)}
          className="min-h-11 px-2 text-sm font-semibold text-[color:var(--snap-unread)] disabled:opacity-50"
          onClick={() => confirming ? void act(true) : setConfirming(true)}>
          {confirming ? "Confirm discard" : "Discard"}
        </button>
        {confirming
          ? <button type="button" className={btnPrimary} disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
          : item.failure && <button type="button" className={btnPrimary} disabled={busy || (!!item.recipientIds && !preview)}
              onClick={() => void act(false)}>{online ? "Resend Snap" : "Queue Snap"}</button>}
      </div>}>
      <p className="mb-3 break-words text-sm font-medium">
        To {item.recipientUsernames.map((name) => `@${name}`).join(", ")} · {formatActivityTime(item.queuedAt)}
      </p>
      {preview ? (
        <>
          {preview.video
            ? <video src={preview.url} controls playsInline aria-label="Saved Snap" className="max-h-[35dvh] w-full rounded-2xl bg-black" />
            : <img src={preview.url} alt="Saved Snap" className="mx-auto max-h-[35dvh] rounded-2xl object-contain" />}
          {preview.caption && <p className="mt-2 whitespace-pre-wrap break-words text-sm">{preview.caption}</p>}
        </>
      ) : !item.recipientIds ? <p className="text-sm">No preview for this earlier upload.</p>
        : !error && <p role="status">Loading preview…</p>}
      <p className="mt-3 text-sm text-[color:var(--secondary-text)]">
        {item.failure?.reason ?? (online ? "Sending…" : "Sends when you reconnect.")}
      </p>
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
    </Sheet>
  );
}
