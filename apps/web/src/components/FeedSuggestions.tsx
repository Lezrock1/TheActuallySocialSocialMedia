import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { selectSuggestions } from "@app/shared";
import type { FeedPreferences, SuggestionFeedback } from "@app/shared";
import { apiFetch } from "../lib/api.js";
import { fetchFriendsFeed } from "../lib/prefetch.js";
import { mediaPosterUrl, mediaUrl } from "../lib/upload.js";
import { PLATFORM_META } from "../lib/platforms.js";

export default function FeedSuggestions({ userId, preferences }: { userId: string; preferences: FeedPreferences }) {
  const client = useQueryClient();
  const preferenceKey = ["feed-preferences", userId];
  const candidates = useQuery({
    queryKey: ["feed", "suggestions", userId],
    queryFn: ({ signal }) => fetchFriendsFeed(null, signal, 48),
  });
  const vote = useMutation({
    mutationFn: (feedback: SuggestionFeedback) => apiFetch<Pick<FeedPreferences, "suggestionFeedback" | "suggestionRevision">>(
      "/feed/suggestions/feedback", {
        method: "PUT",
        body: JSON.stringify({ ...feedback, revision: preferences.suggestionRevision }),
      },
    ),
    onSuccess: (updated) => client.setQueryData<FeedPreferences>(preferenceKey, (existing) => {
      if (!existing || existing.suggestionRevision >= updated.suggestionRevision) return existing;
      return { ...existing, ...updated };
    }),
    onError: () => { void client.invalidateQueries({ queryKey: preferenceKey }); },
  });
  const suggestions = selectSuggestions(candidates.data?.items ?? [], preferences.suggestionFeedback, userId);

  if (candidates.isPending) return <p role="status" className="py-2 text-sm text-gray-500">Finding suggestions…</p>;
  if (candidates.isError) return <button type="button" className="feed-card-action" onClick={() => void candidates.refetch()}>Could not load suggestions. Retry</button>;
  return (
    <div>
      {suggestions.length === 0 && (
        <div className="py-4 text-sm text-gray-500">
          <p>No suggestions right now. Follow more accounts or adjust your feed filters.</p>
          <Link to="/people" className="feed-card-action pressable mt-1 underline underline-offset-2">Find accounts</Link>
        </div>
      )}
      {vote.isError && <p role="alert" className="mb-2 text-sm text-red-600">Could not save your feedback. Try again.</p>}
      <p className="sr-only" role="status">{vote.isSuccess ? "Feedback saved." : ""}</p>
      <ul className="divide-y divide-gray-100">
        {suggestions.map(({ item, key, context, vote: selected }) => {
          const native = item.type === "post" ? item.post : null;
          const external = item.type === "external" ? item.external : null;
          const name = native ? `@${native.author.username}` : external?.authorName ?? external?.authorHandle;
          const text = native?.text ?? external?.text;
          const image = native?.imageKey ? (native.mediaType === "video" ? mediaPosterUrl(native.imageKey) : mediaUrl(native.imageKey))
            : external?.thumbnailUrl ?? external?.mediaUrl;
          const content = (
            <>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-gray-900">{name}</p>
                <p className="mt-1 line-clamp-2 break-words text-sm text-gray-700">{text || (native?.mediaType === "video" ? "Video" : "Photo")}</p>
              </div>
              {image && <img src={image} alt="" loading="lazy" decoding="async" className="h-14 w-14 shrink-0 rounded-lg bg-gray-100 object-cover" />}
            </>
          );
          return (
            <li key={item.id} className="py-3">
              {native ? (
                <Link to={`/post/${native.id}`} className="flex items-center gap-3 rounded-xl">{content}</Link>
              ) : external && (
                <a href={external.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${name} on ${PLATFORM_META[external.platform].label}`}
                  className="flex items-center gap-3 rounded-xl">{content}</a>
              )}
              <p className="mt-2 truncate text-xs text-gray-500">{selected === "more" ? `More like ${context}, as requested` : "Recent from your follows"}</p>
              <div className="mt-0.5 flex flex-wrap items-center gap-1">
                <button type="button" className="feed-card-action pressable" aria-pressed={selected === "more"} disabled={vote.isPending}
                  onClick={() => { if (selected !== "more") vote.mutate({ key, vote: "more" }); }}>More like this</button>
                <button type="button" className="feed-card-action pressable" disabled={vote.isPending}
                  onClick={() => vote.mutate({ key, vote: "less" })}>Less like this</button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
