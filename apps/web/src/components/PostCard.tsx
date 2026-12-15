import { recordQualityRetry } from "../lib/quality.js";
import { memo, useEffect, useRef, useState } from "react";
import { getTimeZone } from "../lib/theme.js";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { TRANSLATION_LANGUAGES } from "@app/shared";
import type { FeedPost } from "@app/shared";
import { apiFetch } from "../lib/api.js";
import { mediaPosterUrl, mediaUrl } from "../lib/upload.js";
import ProgressiveImage from "./ProgressiveImage.js";
import { card, btnDanger } from "../lib/ui.js";
import Avatar from "./Avatar.js";
import InvitationBadge from "./InvitationBadge.js";
import AiChatPanel from "./AiChatPanel.js";
import FactCheckTransparency from "./FactCheckTransparency.js";
import CommentsSection from "./CommentsSection.js";
import FeedPostComments from "./FeedPostComments.js";
import SelfieReaction from "./SelfieReaction.js";
import PollCard from "./PollCard.js";
import LinkedMentions from "./LinkedMentions.js";
import { detectPostLanguage } from "../lib/translationLanguage.js";
import type { TranslationLanguage } from "@app/shared";
import ReportButton from "./ReportButton.js";
import AppDialog from "./AppDialog.js";
import ImageLightbox from "./ImageLightbox.js";
import { warmProfile } from "../lib/prefetch.js";

const languageCodes: Record<string, string> = {
  de: "deu",
  en: "eng",
  es: "spa",
  fr: "fra",
  it: "ita",
  pt: "por",
  nl: "nld",
  pl: "pol",
};

function PostCard({
  post,
  seen,
  currentUserId,
  onDeleted,
  mediaPriority = false,
  compact = false,
}: {
  post: FeedPost;
  seen?: boolean;
  currentUserId?: string;
  onDeleted?: (postId: string) => void;
  mediaPriority?: boolean;
  compact?: boolean;
}) {
  const [commentCount, setCommentCount] = useState(post.commentCount);
  const [translation, setTranslation] = useState<string | null>(null);
  const [translationVisible, setTranslationVisible] = useState(false);
  const [translationLoading, setTranslationLoading] = useState(false);
  const [translationError, setTranslationError] = useState<string | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [photoOpen, setPhotoOpen] = useState(false);
  const [selfieOpen, setSelfieOpen] = useState(false);
  const queryClient = useQueryClient();
  const { data: translationPreferences } = useQuery({
    queryKey: ["user-preferences"],
    queryFn: () => apiFetch<{ translationLanguage: TranslationLanguage }>("/users/me/preferences"),
  });
  const translationLanguage = translationPreferences?.translationLanguage ?? "de";
  const [sourceLanguage, setSourceLanguage] = useState("und");
  const canTranslate = !!post.text && sourceLanguage !== "und" && sourceLanguage !== languageCodes[translationLanguage];
  const languageLabel = TRANSLATION_LANGUAGES.find((language) => language.code === translationLanguage)?.label ?? "Deutsch";
  const isOwn = currentUserId && post.author.id === currentUserId;

  useEffect(() => {
    setCommentCount(post.commentCount);
  }, [post.commentCount]);

  useEffect(() => {
    let active = true;
    if (!post.text) {
      setSourceLanguage("und");
      return () => { active = false; };
    }
    void detectPostLanguage(post.text)
      .then((language) => { if (active) setSourceLanguage(language); })
      .catch(() => { if (active) setSourceLanguage("und"); });
    return () => { active = false; };
  }, [post.text]);

  async function onDelete() {
    setDeleting(true);
    setDeleteError(null);
    try {
      await apiFetch(`/posts/${post.id}`, { method: "DELETE" });
      setDeleteDialogOpen(false);
      onDeleted?.(post.id);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "Could not delete this post.");
    } finally {
      setDeleting(false);
    }
  }

  async function onTranslate() {
    if (translation) {
      setTranslationVisible((visible) => !visible);
      return;
    }
    setTranslationLoading(true);
    setTranslationError(null);
    try {
      const result = await apiFetch<{ translation: string }>("/ai/translate", {
        method: "POST",
        body: JSON.stringify({ postId: post.id }),
      });
      setTranslation(result.translation);
      setTranslationVisible(true);
    } catch (error) {
      setTranslationError(error instanceof Error ? error.message : "Could not translate this post.");
    } finally {
      setTranslationLoading(false);
    }
  }

  const publishedAt = (
    <time dateTime={post.createdAt} className={compact ? "block text-xs text-gray-500" : "shrink-0 text-[11px] text-gray-400"}>
      {new Date(post.createdAt).toLocaleString("en-US", {
        timeZone: getTimeZone(),
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })}
    </time>
  );
  const translationLabel = translationLoading ? "Translating…" : translationVisible ? "Hide translation" : `Translate to ${languageLabel}`;
  const translationToggle = canTranslate && (
    <button
      type="button"
      onClick={() => void onTranslate()}
      disabled={translationLoading}
      aria-expanded={translationVisible}
      aria-label={translationLabel}
      className={compact ? "feed-card-action pressable disabled:opacity-50" : "text-xs font-medium text-blue-700 hover:text-blue-900 disabled:opacity-50"}
    >
      {compact && !translationVisible && !translationLoading ? "Translate" : translationLabel}
    </button>
  );
  const commentProps = { postId: post.id, commentCount, onCommentAdded: () => setCommentCount((count) => count + 1) };
  const report = !isOwn && currentUserId && (
    <ReportButton type="post" id={post.id} iconOnly={compact} className={compact ? "feed-card-action pressable shrink-0" : "pressable min-h-9 rounded-full px-3 text-xs font-medium text-gray-500 hover:bg-gray-100"} />
  );

  const caption = post.text && (
    <div className={compact ? "feed-caption" : undefined}>
      <p className={`whitespace-pre-wrap ${compact ? "feed-card-text" : "text-[15px] leading-snug"}`}><LinkedMentions text={post.text} /></p>
      {canTranslate && (!compact || translationError || (translation && translationVisible)) && (
        <div className="mt-2">
          {!compact && translationToggle}
          {translationError && (
            <p role="alert" className="mt-1 text-xs text-red-600">
              {translationError} <Link to="/settings/ai" className="font-medium underline">AI Tools</Link>
            </p>
          )}
          {translation && translationVisible && (
            <div className="mt-2 border-l-2 border-[color:var(--surface-border)] pl-3">
              <p className="mb-1 text-[10px] font-semibold uppercase text-gray-400">{languageLabel}</p>
              <p className={`whitespace-pre-wrap ${compact ? "feed-card-text" : "text-[15px] leading-snug"}`}>{translation}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );

  return (
    <article className={compact ? "feed-entry" : `${card} ${seen ? "opacity-60" : ""}`}
      data-post-format={compact && !post.imageKey && !post.pollId ? "text" : undefined}>
      <div className={compact ? "feed-entry-header gap-2" : "mb-2 flex items-center justify-between"}>
        <div className="flex min-w-0 items-center gap-2">
          <Avatar avatarKey={post.author.avatarKey} username={post.author.username} size={compact ? 40 : undefined} />
          <div className="min-w-0">
            <div className="flex items-center gap-1 text-sm">
              <Link
                to={`/u/${post.author.username}`}
                onPointerDown={() => warmProfile(queryClient, post.author.username)}
                onMouseEnter={() => warmProfile(queryClient, post.author.username)}
                className={`truncate hover:underline ${compact ? "feed-byline" : "font-semibold"}`}
                title={`@${post.author.username}`}
              >
                {compact ? post.author.displayName || `@${post.author.username}` : `@${post.author.username}`}
              </Link>
              {post.author.joinedByInvitation && <InvitationBadge />}
            </div>
            {compact && publishedAt}
          </div>
          {post.visibility === "close_friends" && (
            <span className="rounded-full bg-green-100 px-2 py-0.5 text-[10px] font-medium text-green-800">
              Close friends
            </span>
          )}
          {post.visibility === "circle" && (
            <span className="max-w-[9rem] truncate rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-medium text-indigo-800">
              {post.circle?.name ?? "Private"}
            </span>
          )}
        </div>
        {isOwn ? (
          <button onClick={() => setDeleteDialogOpen(true)} className={compact ? `${btnDanger} pressable min-h-11 shrink-0 px-2` : btnDanger}>
            Delete
          </button>
        ) : !compact && report}
      </div>
      {(!compact || !post.imageKey) && caption}
      {post.pollId && <PollCard pollId={post.pollId} />}
      {post.imageKey && post.mediaType === "video" ? (
        <PostVideo key={`${post.id}:${post.imageKey}`} mediaKey={post.imageKey} priority={mediaPriority} framed={compact} />
      ) : post.imageKey && (
        <button type="button" aria-label={`Enlarge photo by @${post.author.username}`} onClick={() => setPhotoOpen(true)} className="feed-card-media mt-2 block w-full cursor-zoom-in rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600">
          <ProgressiveImage mediaKey={post.imageKey} className="rounded-lg" priority={mediaPriority} framed={compact} />
        </button>
      )}
      {compact && post.imageKey && caption}
      {photoOpen && post.imageKey && <ImageLightbox mediaKey={post.imageKey} onClose={() => setPhotoOpen(false)} />}
      <AiChatPanel
        postId={post.id}
        compact={compact}
        leading={compact ? <div className="flex items-center gap-0.5">
          <FeedPostComments {...commentProps} />
          {translationToggle}
        </div> : publishedAt}
        actions={
          <>
            <button
              type="button"
              onClick={() => setSelfieOpen(true)}
              aria-label="React with a selfie"
              title="React with a selfie"
              className={compact ? "feed-card-action pressable" : "flex h-9 w-9 items-center justify-center rounded-full border border-gray-200 text-gray-500 transition-[background-color,transform] hover:bg-gray-50 active:scale-90"}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-[18px] w-[18px]" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="8.5" />
                <circle cx="9" cy="10" r="0.4" fill="currentColor" />
                <circle cx="15" cy="10" r="0.4" fill="currentColor" />
                <path d="M8.5 14.5c.9 1.2 2.1 1.8 3.5 1.8s2.6-.6 3.5-1.8" />
              </svg>
            </button>
            {compact && report}
          </>
        }
      />
      {selfieOpen && (
        <SelfieReaction
          postId={post.id}
          onClose={() => setSelfieOpen(false)}
          onPosted={() => {
            setCommentCount((count) => count + 1);
            void queryClient.invalidateQueries({ queryKey: ["comments", post.id] });
          }}
        />
      )}
      {!compact && <CommentsSection {...commentProps} />}
      <FactCheckTransparency postId={post.id} />
      <AppDialog
        open={deleteDialogOpen}
        title="Delete this post?"
        description={deleteError ?? "This cannot be undone."}
        confirmLabel="Delete"
        danger
        pending={deleting}
        onClose={() => setDeleteDialogOpen(false)}
        onConfirm={() => void onDelete()}
      />
    </article>
  );
}

function PostVideo({ mediaKey, priority, framed }: { mediaKey: string; priority: boolean; framed: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const poster = mediaPosterUrl(mediaKey);
  return (
    <div className={`relative mt-2 overflow-hidden rounded-lg ${framed ? "feed-card-media feed-video-frame" : ready || failed ? "mx-auto w-fit max-w-full" : "mx-auto flex min-h-48 w-full items-center justify-center"}`}>
      <img
        src={poster}
        alt=""
        aria-hidden="true"
        loading={priority ? "eager" : "lazy"}
        fetchPriority={priority ? "high" : "low"}
        decoding="async"
        className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${ready ? "opacity-0" : "opacity-100"}`}
      />
      <video
        ref={videoRef}
        src={`${mediaUrl(mediaKey)}#t=0.1`}
        poster={poster}
        aria-label="Post video"
        controls
        playsInline
        preload="metadata"
        onLoadedData={() => { setReady(true); setFailed(false); }}
        onError={() => setFailed(true)}
        className={`block transition-opacity duration-300 ${framed ? "absolute inset-0 h-full w-full object-contain" : "relative h-auto max-h-[32rem] w-auto max-w-full"} ${ready && !failed ? "opacity-100" : "pointer-events-none opacity-0"}`}
      />
      {!ready && !failed && (
        <span role="status" aria-label="Loading post video" className="absolute inset-0 flex items-center justify-center">
          <span aria-hidden="true" className="h-10 w-10 animate-spin rounded-full border-[3px] border-gray-900/15 border-t-gray-900/60 shadow-lg motion-reduce:animate-none" />
        </span>
      )}
      {failed && (
        <button type="button" onClick={() => { recordQualityRetry("media"); setFailed(false); videoRef.current?.load(); }} className="absolute z-10 rounded bg-black/70 px-4 py-2 text-sm text-white">
          Retry video
        </button>
      )}
    </div>
  );
}

export default memo(PostCard);
