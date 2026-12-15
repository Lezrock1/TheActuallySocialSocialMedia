import { useQuery } from "@tanstack/react-query";
import type { FeedPreferences } from "@app/shared";
import { apiFetch } from "./api.js";

export function useFeedPreferences(userId: string | undefined) {
  return useQuery({
    queryKey: ["feed-preferences", userId],
    queryFn: ({ signal }) => apiFetch<FeedPreferences>("/feed/preferences", { signal }),
    staleTime: 30_000,
    enabled: !!userId,
  });
}
