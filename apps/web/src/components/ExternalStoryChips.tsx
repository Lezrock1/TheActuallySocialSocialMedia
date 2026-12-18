import { useQuery } from "@tanstack/react-query";
import type { ExternalStoryItem } from "@app/shared";
import { apiFetch } from "../lib/api.js";
import ReadyImage from "./ReadyImage.js";

/**
 * Story-bar chips for external content: live Twitch streamers (purple, LIVE)
 * and fresh YouTube Shorts (red) from followed channels.
 */
export default function ExternalStoryChips({ showShorts = true }: { showShorts?: boolean }) {
  const { data: items = [] } = useQuery({
    queryKey: ["external-story-items"],
    queryFn: async () => (await apiFetch<{ items: ExternalStoryItem[] }>("/external/story-items")).items,
    staleTime: 5 * 60 * 1000,
  });
  const visible = showShorts ? items : items.filter((item) => item.platform !== "youtube");
  if (visible.length === 0) return null;
  return (
    <>
      {visible.map((item) => {
        const image = item.platform === "twitch"
          ? item.authorAvatarUrl
          : item.thumbnailUrl ?? item.authorAvatarUrl;
        return (
          <a
            key={item.id}
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={item.live ? `${item.authorName} is live on Twitch: ${item.title}` : `${item.authorName} on YouTube: ${item.title}`}
            title={item.title}
            className="pressable flex shrink-0 flex-col items-center gap-1"
          >
            <span className="friends-story-tile">
              <span className="friends-story-thumb block">
                {image ? (
                  <ReadyImage src={image} alt="" loading="lazy" referrerPolicy="no-referrer" fade={false} className="h-full w-full object-cover" />
                ) : (
                  <span className="flex h-full w-full items-center justify-center text-lg font-semibold text-gray-400">
                    {item.authorName.slice(0, 1).toUpperCase()}
                  </span>
                )}
              </span>
              <span className="story-source-tag">{item.live ? "Live" : "Short"}</span>
            </span>
            <span className="friends-story-name truncate font-medium">{item.authorName}</span>
          </a>
        );
      })}
    </>
  );
}
