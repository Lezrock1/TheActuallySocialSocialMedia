import { useEffect, useRef, useState } from "react";
import type { PointerEvent } from "react";
import { trainingExample, trainingKey } from "@app/shared";
import type { FeedItem, SuggestionFeedback } from "@app/shared";
import { mediaPosterUrl, mediaUrl } from "../lib/upload.js";
import { PLATFORM_META } from "../lib/platforms.js";
import ResetSuggestions from "./ResetSuggestions.js";
import Avatar from "./Avatar.js";
import ReadyImage from "./ReadyImage.js";
import Sheet from "./Sheet.js";

type Card = Exclude<FeedItem, { type: "follow" }>;
type Vote = SuggestionFeedback["vote"];
export type PreferenceChange = SuggestionFeedback | { key: string; vote: "clear" };

function preview(item: Card) {
  if (item.type === "external") return item.external.thumbnailUrl ?? item.external.mediaUrl;
  const { imageKey, mediaType } = item.post;
  if (!imageKey) return null;
  return mediaType === "video" ? mediaPosterUrl(imageKey) : mediaUrl(imageKey);
}

function CardContent({ item, queued }: { item: Card; queued?: boolean }) {
  const author = item.type === "post" ? item.post.author : null;
  const external = item.type === "external" ? item.external : null;
  const name = author ? author.displayName || author.username : external?.authorName || external?.authorHandle || "";
  const text = item.type === "post" ? item.post.text : item.external.text;
  const avatar = external?.authorAvatarUrl;
  const [missingAvatar, setMissingAvatar] = useState(false);
  const [failed, setFailed] = useState(false);
  const media = preview(item);
  const hasMedia = media && !failed;
  return <div className="train-content" data-media={hasMedia || undefined}>
    <div className="train-byline">
      {author ? <Avatar avatarKey={author.avatarKey} username={author.username} size={32} />
        : avatar && !missingAvatar
        ? <ReadyImage src={avatar} alt="" referrerPolicy="no-referrer" onError={() => setMissingAvatar(true)} />
        : <span aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>}
      <strong className="truncate">{name}</strong>
      {external && !queued ? <a href={external.url} target="_blank" rel="noopener noreferrer" draggable={false}>
        {PLATFORM_META[external.platform].label} ↗</a> : <span>{external ? PLATFORM_META[external.platform].label + " ↗" : "Forum"}</span>}
    </div>
    {text?.trim() && <p>{text}</p>}
    {hasMedia && <img className="train-media" alt={item.type === "post" && item.post.mediaType === "video" ? "Video preview" : "Post preview"}
      src={media} referrerPolicy="no-referrer" draggable={false} decoding="async" onError={() => setFailed(true)} />}
    {!hasMedia && !text?.trim() && <p>Preview unavailable. Skip to the next post.</p>}
  </div>;
}

function Arrow({ right = false }: { right?: boolean }) {
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor"
    strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
    <path d={right ? "M3 10h14m-6-6 6 6-6 6" : "M17 10H3m6 6-6-6 6-6"} />
  </svg>;
}

export default function TrainSuggestions({
  userId, items, loading, failed, canLoad, loadMore, hasFeedback, onSave, onClose, onSources, minutes,
}: {
  userId: string;
  items: Card[];
  loading: boolean;
  failed: boolean;
  canLoad: boolean;
  loadMore: () => void;
  hasFeedback: boolean;
  onSave: (change: PreferenceChange) => Promise<unknown>;
  onClose: () => void;
  onSources: () => void;
  minutes: number;
}) {
  const [deck, setDeck] = useState(items);
  const seen = useRef(new Set<string>());
  const [previous, setPrevious] = useState<{ item: Card; vote?: Vote } | null>(null);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const card = useRef<HTMLElement>(null);
  const locked = useRef(false);
  const gesture = useRef<{ id: number; x: number; y: number; time: number; width: number } | null>(null);
  const current = deck[0];
  const next = deck[1];

  // New pages join the back of the deck. A late server response must never
  // replace the card underneath the user's finger.
  useEffect(() => {
    setDeck(existing => {
      const known = new Set(existing.map(trainingKey));
      const extra = items.filter(item => !seen.current.has(trainingKey(item)) && !known.has(trainingKey(item)));
      return extra.length ? [...existing, ...extra] : existing;
    });
  }, [items]);

  useEffect(() => {
    if (deck.length < 5 && canLoad && !loading && !failed && !working) loadMore();
  }, [deck.length, canLoad, loading, failed, loadMore, working]);

  function release() {
    gesture.current = null;
    const element = card.current;
    if (!element) return;
    delete element.dataset.drag;
    delete element.dataset.exiting;
    element.style.removeProperty("--dx");
    element.style.removeProperty("--tilt");
    element.parentElement?.style.removeProperty("--more");
    element.parentElement?.style.removeProperty("--less");
  }

  async function choose(vote?: Vote) {
    if (locked.current || !current) return;
    locked.current = true;
    setWorking(true);
    setMessage("");
    release();
    if (card.current) card.current.dataset.exiting = vote ?? "skip";
    const delay = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 155;
    try {
      await Promise.all([
        vote && onSave(trainingExample(current, vote)),
        new Promise(resolve => window.setTimeout(resolve, delay)),
      ]);
      seen.current.add(trainingKey(current));
      setPrevious({ item: current, vote });
      setDeck(existing => existing.slice(1));
    } catch {
      release();
      setMessage("Couldn’t save. Swipe again to retry.");
    } finally {
      locked.current = false;
      setWorking(false);
    }
  }

  async function undo() {
    if (!previous || locked.current) return;
    locked.current = true;
    setWorking(true);
    setMessage("");
    const key = trainingKey(previous.item);
    try {
      if (previous.vote) await onSave({ key, vote: "clear" });
      seen.current.delete(key);
      setDeck(existing => [previous.item, ...existing.filter(item => trainingKey(item) !== key)]);
      setPrevious(null);
    } catch {
      setMessage("Couldn’t undo. Try again.");
    } finally {
      locked.current = false;
      setWorking(false);
    }
  }

  useEffect(() => {
    function keyboard(event: KeyboardEvent) {
      if (event.repeat || event.altKey || event.metaKey || event.ctrlKey ||
        !card.current?.closest("[role=dialog]")?.contains(document.activeElement)) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      event.stopPropagation();
      void choose(event.key === "ArrowRight" ? "more" : "less");
    }
    document.addEventListener("keydown", keyboard);
    return () => document.removeEventListener("keydown", keyboard);
  });

  function start(event: PointerEvent<HTMLElement>) {
    if (!event.isPrimary && gesture.current) return release();
    if (locked.current || !event.isPrimary || event.button !== 0 || (event.target as Element).closest("a")) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, time: performance.now(), width: event.currentTarget.offsetWidth };
  }

  function move(event: PointerEvent<HTMLElement>) {
    const drag = gesture.current;
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) < 6 && !event.currentTarget.dataset.drag) return;
    if (Math.abs(dy) > Math.abs(dx) && !event.currentTarget.dataset.drag) return release();
    const progress = Math.max(-1, Math.min(1, dx / (drag.width * 0.25)));
    const el = event.currentTarget;
    el.dataset.drag = "true";
    el.style.setProperty("--dx", dx * 0.84 + "px");
    el.style.setProperty("--tilt", 5 * progress + "deg");
    el.parentElement?.style.setProperty("--more", String(Math.max(0, progress)));
    el.parentElement?.style.setProperty("--less", String(Math.max(0, -progress)));
  }

  function finish(event: PointerEvent<HTMLElement>) {
    const drag = gesture.current;
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    const speed = Math.abs(dx) / Math.max(1, performance.now() - drag.time);
    if (Math.abs(dx) > Math.abs(dy) * 1.3 &&
      (Math.abs(dx) >= drag.width * 0.24 || (Math.abs(dx) > 40 && speed > 0.65))) {
      void choose(dx > 0 ? "more" : "less");
    } else release();
  }

  function restart() {
    release();
    seen.current.clear();
    setPrevious(null);
    setMessage("");
    setDeck([]);
  }

  return <Sheet open tall onClose={onClose} title="Train For You" className="train-sheet"
    header={<>
      <h2 className="min-w-0 flex-1 truncate text-lg font-semibold tracking-tight">Train For You</h2>
      <span className="text-sm text-gray-500">{minutes} min left</span>
    </>}
    footer={<>
      {message && <p role="alert" className="text-center text-sm text-red-600">{message}</p>}
      <div className="train-choices">
        <button type="button" className="pressable" disabled={!current || working} onClick={() => void choose("less")}>
          <Arrow /> Less like this
        </button>
        <button type="button" className="pressable" disabled={!current || working} onClick={() => void choose("more")}>
          More like this <Arrow right />
        </button>
      </div>
      <div className="train-options">
        <button type="button" className="feed-card-action pressable" disabled={working || !previous} onClick={undo}>Undo</button>
        <button type="button" className="feed-card-action pressable" disabled={working || !current} onClick={() => void choose()}>Skip</button>
        <ResetSuggestions userId={userId} short disabled={working || !hasFeedback} onReset={restart} />
      </div>
    </>}>
    <p className="train-hint">Swipe right for more, left for less.</p>
    <div className="train-stage" aria-live="polite" aria-busy={working} data-working={working || undefined}>
      {current ? <>
        {next && <div aria-hidden="true" key={"next-" + trainingKey(next)} className="train-queued"><CardContent item={next} queued /></div>}
        <article ref={card} key={trainingKey(current)} className="train-card" aria-label="Training post"
          onPointerDown={start} onPointerMove={move} onPointerUp={finish}
          onPointerCancel={release} onLostPointerCapture={() => { if (gesture.current) release(); }}>
          <CardContent item={current} />
        </article>
        <span aria-hidden="true" className="train-cue train-more">More</span>
        <span aria-hidden="true" className="train-cue train-less">Less</span>
        {working && <span className="train-saving" role="status">Saving…</span>}
      </> : <div className="train-empty">
        {failed ? <button className="feed-card-action" onClick={loadMore}>Couldn’t load posts. Retry</button>
          : loading || canLoad ? <span role="status">Finding more posts…</span>
          : <>
            <h3>{seen.current.size || hasFeedback ? "You’re caught up" : "No posts to rate yet"}</h3>
            <p>Try more sources or come back when there’s something new.</p>
            <button type="button" className="feed-card-action" onClick={onSources}>Choose sources</button>
          </>}
      </div>}
    </div>
  </Sheet>;
}
