import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { EXTERNAL_PLATFORMS } from "@app/shared";
import type { ExternalPlatform } from "@app/shared";
import { apiFetch } from "../lib/api.js";
import { PLATFORM_META } from "../lib/platforms.js";
import PreferenceSwitch from "./PreferenceSwitch.js";

interface FeedSources { hiddenPlatforms: ExternalPlatform[] }

export function useFeedSourcePreferences() {
  return useQuery({
    queryKey: ["feed-source-preferences"],
    queryFn: () => apiFetch<FeedSources>("/external/preferences"),
  });
}

export default function FeedSourceSettings({ inSheet = false, onChanged }: { inSheet?: boolean; onChanged?: () => void }) {
  const client = useQueryClient();
  const preferences = useFeedSourcePreferences();
  const save = useMutation({
    mutationFn: (hiddenPlatforms: ExternalPlatform[]) => apiFetch<FeedSources>("/external/preferences", {
      method: "PATCH", body: JSON.stringify({ hiddenPlatforms }),
    }),
    onMutate: async (hiddenPlatforms) => {
      await client.cancelQueries({ queryKey: ["feed-source-preferences"] });
      const previous = client.getQueryData<FeedSources>(["feed-source-preferences"]);
      client.setQueryData<FeedSources>(["feed-source-preferences"], { hiddenPlatforms });
      return { previous };
    },
    onError: (_error, _hiddenPlatforms, context) => {
      if (context?.previous) client.setQueryData(["feed-source-preferences"], context.previous);
    },
    onSuccess: async (value) => {
      client.setQueryData(["feed-source-preferences"], value);
      onChanged?.();
      await Promise.all([
        client.invalidateQueries({ queryKey: ["feed"] }),
        client.invalidateQueries({ queryKey: ["external-story-items"] }),
      ]);
    },
  });
  return (
    <section aria-labelledby={inSheet ? undefined : "feed-sources-heading"} className={inSheet ? "divide-y divide-gray-100 border-t border-gray-200" : "mb-4 border-y border-gray-200 py-3"}>
      {!inSheet && <h2 id="feed-sources-heading" className="mb-2 text-sm font-semibold text-gray-900">Friends sources</h2>}
      <div className="flex min-h-11 items-center justify-between text-sm text-gray-700">
        <span>InTouch</span><span className="text-xs font-medium text-emerald-700">Always on</span>
      </div>
      {preferences.isPending ? <p role="status" className="py-2 text-xs text-gray-500">Loading preferences...</p>
        : preferences.isError ? <button type="button" onClick={() => void preferences.refetch()} className="py-2 text-xs text-red-600">Could not load preferences. Retry</button>
        : EXTERNAL_PLATFORMS.map((platform) => <PreferenceSwitch key={platform} label={PLATFORM_META[platform].label}
          checked={!preferences.data.hiddenPlatforms.includes(platform)} disabled={save.isPending}
          onChange={(enabled) => save.mutate(enabled ? preferences.data.hiddenPlatforms.filter((value) => value !== platform)
            : [...preferences.data.hiddenPlatforms, platform])} />)}
      {save.isError && <p role="alert" className="mt-2 text-xs text-red-600">Could not save Friends sources. Try again.</p>}
    </section>
  );
}
