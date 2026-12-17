import type { ExternalFeedPost } from "@app/shared";
import PostTime from "./PostTime.js";
import { useEffect, useState, type ReactNode } from "react";
import ExternalPhoto, { externalPhotoUrl } from "./ExternalPhoto.js";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { apiFetch } from "../lib/api.js";
import { card } from "../lib/ui.js";
import { PLATFORM_META } from "../lib/platforms.js";
import AiChatPanel from "./AiChatPanel.js";
import InvitationBadge from "./InvitationBadge.js";
import PostTranslation from "./PostTranslation.js";
import CommentsSection from "./CommentsSection.js";
import FeedPostComments from "./FeedPostComments.js";
import LinkedMentions from "./LinkedMentions.js";

/** Feed card for a post from a followed Bluesky/Mastodon/YouTube profile. */
export default function ExternalPostCard({ item, onRepostChanged, compact = false, mediaPriority = false, discovery = false }: {
  item: ExternalFeedPost;
  onRepostChanged?: () => void;
  compact?: boolean;
  discovery?: boolean;
  mediaPriority?: boolean;
}) {
  const meta = PLATFORM_META[item.platform];
  const image = item.mediaUrl ?? item.thumbnailUrl;
  const queryClient = useQueryClient();
  const [reposted, setReposted] = useState(!!item.repostedByMe);
  useEffect(() => { setReposted(!!item.repostedByMe); }, [item.repostedByMe]);
  const repost = useMutation({
    mutationFn: (shouldRepost: boolean) => apiFetch("/external/reposts", {
      method: shouldRepost ? "POST" : "DELETE",
      body: JSON.stringify({ platform: item.platform, externalId: item.externalId, url: item.url }),
    }),
    // The button flips right away and flips back if the request fails.
    onMutate: (shouldRepost) => setReposted(shouldRepost),
    onError: (_error, shouldRepost) => setReposted(!shouldRepost),
    onSuccess: async () => {
      onRepostChanged?.();
      await queryClient.invalidateQueries({ queryKey: ["feed"] });
    },
  });
  const publishedAt = <PostTime value={item.publishedAt} compact={compact} />;
  const repostControl = !discovery && item.platform !== "twitch" && (
    <button
      type="button"
      title={reposted ? "Undo repost" : "Repost to your followers"}
      aria-label={reposted ? "Undo repost" : "Repost"}
      aria-pressed={reposted}
      disabled={repost.isPending}
      onClick={() => repost.mutate(!reposted)}
      className={compact
        ? "feed-card-action pressable disabled:opacity-50"
        : `flex min-h-9 items-center gap-1.5 rounded-full px-2 text-xs font-semibold transition-[background-color,color,transform] active:scale-95 disabled:opacity-50 ${reposted ? "bg-emerald-50 text-emerald-700" : "text-gray-500 hover:bg-gray-50"}`}
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-[18px] w-[18px] shrink-0"><path d="m4 8 3-3 3 3M7 5v12h9m4-1-3 3-3-3m3 3V7H8" /></svg>
      <span className="feed-repost-label">{reposted ? "Reposted" : "Repost"}</span>
    </button>
  );
  const commentProps = {
    repostId: item.repostId,
    commentCount: item.commentCount ?? 0,
    onCommentAdded: () => { void queryClient.invalidateQueries({ queryKey: ["feed"] }); },
  };
  const name = item.authorName || item.authorHandle;
  const avatar = item.authorAvatarUrl ? (
    <img referrerPolicy="no-referrer" draggable={false} loading="lazy" src={item.authorAvatarUrl} alt=""
      className="h-9 w-9 shrink-0 rounded-full object-cover" />
  ) : (
    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gray-100 text-sm font-semibold text-gray-500">
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
  const photo = externalPhotoUrl(item);
  const mediaClass = "feed-card-media mt-2 block w-full overflow-hidden rounded-lg";
  const media = photo ? (
    <ExternalPhoto key={photo} priority={mediaPriority} src={photo} thumbnail={item.thumbnailUrl} author={item.authorHandle}
      className={mediaClass} imageClassName={compact ? "feed-image-frame w-full object-cover" : "max-h-96 w-full object-cover"} />
  ) : image && (
    <a href={item.url} target="_blank" rel="noopener noreferrer" aria-label={`Watch on ${meta.label}`} className={mediaClass}>
      <img referrerPolicy="no-referrer" loading={mediaPriority ? "eager" : "lazy"} draggable={false}
        fetchPriority={mediaPriority ? "high" : "auto"} decoding="async" src={image} alt=""
        className="aspect-video w-full object-cover" />
    </a>
  );
  const tools = (translate?: ReactNode) => (
    <AiChatPanel externalPost={item} compact={compact} leading={compact ? (
      <div className="flex min-w-0 flex-wrap items-center gap-0.5">
        {item.repostId && <FeedPostComments {...commentProps} />}
        {repostControl}
        {translate}
      </div>
    ) : publishedAt} />
  );
  const canTranslate = item.text && item.platform !== "twitch";
  const translationKey = `${item.platform}:${item.externalId}:${item.text}`;

  return (
    <article className={compact ? "feed-entry" : `${card} min-w-0`}
      data-post-format={compact ? media ? "media" : "text" : undefined}>
      {item.repostedBy && <p className="feed-repost-note mb-2 flex items-center gap-1.5 text-xs text-gray-500">
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-4 w-4 shrink-0"><path d="m4 8 3-3 3 3M7 5v12h9m4-1-3 3-3-3m3 3V7H8" /></svg>
        <Link to={`/u/${item.repostedBy.username}`} className="truncate font-semibold hover:underline">@{item.repostedBy.username}</Link>
        {item.repostedBy.joinedByInvitation && <InvitationBadge />} reposted
      </p>}
      {compact && media}
      <div className={compact ? "feed-entry-details" : "contents"}>
        {compact ? (
          <div className="feed-entry-header gap-2">
            <a href={item.url} target="_blank" rel="noopener noreferrer" aria-label={`Open on ${meta.label} · ${name} (@${item.authorHandle})`}
              title={`@${item.authorHandle} on ${meta.label}`} className="feed-author">
              <span className="feed-author-avatar">{avatar}</span>
              <span className="feed-byline truncate">{name}</span>
              <span className="feed-source">{meta.label}<span aria-hidden="true">↗</span></span>
            </a>
            {publishedAt}
          </div>
        ) : (
          <div className="flex items-center gap-2.5">
            {avatar}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-gray-900">{name}</p>
              <p className="truncate text-xs text-gray-500">@{item.authorHandle}</p>
            </div>
            <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${meta.badgeClass}`}>{meta.label}</span>
          </div>
        )}
        {item.text && (
          <p className={`whitespace-pre-wrap ${compact ? "feed-card-text" : "mt-2 text-[15px] leading-snug text-gray-800 [overflow-wrap:anywhere]"}`}>
            <LinkedMentions text={item.text} linksOnly />
          </p>
        )}
      </div>
      {!compact && canTranslate && <PostTranslation key={translationKey} post={item} />}
      {!compact && media}
      {compact && canTranslate ? <PostTranslation key={translationKey} post={item}>{tools}</PostTranslation> : tools()}
      {repost.isError && <p role="alert" className="mt-2 text-xs text-red-600">Could not update your repost. Try again.</p>}
      {!compact && <div className="mt-2 flex items-center justify-between gap-2">
        {repostControl}
        <a
          href={item.url}
          target="_blank"
          rel="noopener noreferrer"
          className={`text-xs font-semibold hover:underline ${meta.textClass}`}
        >
          Open on {meta.label} ↗
        </a>
      </div>}
      {!compact && item.repostId && <CommentsSection {...commentProps} />}
    </article>
  );
}
