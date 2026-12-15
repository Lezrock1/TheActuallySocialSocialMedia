import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FEED_MODES, FOR_YOU_DISCOVERY_PLATFORMS, FOR_YOU_MAX_MINUTES, FOR_YOU_MIN_MINUTES } from "@app/shared";
import type { FeedMode, FeedPreferences } from "@app/shared";
import { apiFetch } from "../lib/api.js";
import { useFeedPreferences } from "../lib/feedPreferences.js";
import AppDialog from "./AppDialog.js";
import FeedSourceSettings from "./FeedSourceSettings.js";
import PreferenceSwitch from "./PreferenceSwitch.js";
import { PLATFORM_META } from "../lib/platforms.js";

const MODES: Record<FeedMode, { title: string; description: string }> = {
  classic: { title: "Classic", description: "All formats" },
  reading: { title: "Reading", description: "Text & links" },
  entertainment: { title: "Entertainment", description: "Photos & video" },
};

type PreferencePatch = Partial<Pick<FeedPreferences, "feedMode" | "filterFeedByMode" | "showShorts" | "suggestionsEnabled" | "forYouDiscoveryPlatforms" | "forYouDailyMinutes">>;

export default function FeedControls({ userId, onFeedChanged }: { userId: string; onFeedChanged: () => void }) {
  const client = useQueryClient();
  const preferences = useFeedPreferences(userId);
  const titleId = useId();
  const limitId = useId();
  const [resetOpen, setResetOpen] = useState(false);
  const preferenceKey = ["feed-preferences", userId];
  const save = useMutation({
    mutationFn: (patch: PreferencePatch) => apiFetch("/feed/preferences", { method: "PATCH", body: JSON.stringify(patch) }),
    onSuccess: async (_result, patch) => {
      await client.invalidateQueries({ queryKey: preferenceKey });
      if (patch.feedMode !== undefined || patch.filterFeedByMode !== undefined || patch.showShorts !== undefined) {
        onFeedChanged();
        await Promise.all([
          client.invalidateQueries({ queryKey: ["feed"] }),
          client.invalidateQueries({ queryKey: ["external-story-items"] }),
        ]);
      }
    },
  });
  const reset = useMutation({
    mutationFn: () => apiFetch("/feed/suggestions/feedback", { method: "DELETE" }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: preferenceKey });
      setResetOpen(false);
    },
  });
  const values = preferences.data;
  if (!values && preferences.isPending) return <p role="status" className="py-2 text-sm text-gray-500">Loading feed preferences…</p>;
  if (!values) return <button type="button" className="feed-card-action" onClick={() => void preferences.refetch()}>Could not load preferences. Retry</button>;
  const draft = save.isPending ? { ...values, ...save.variables } : values;
  return (
    <>
      <section aria-labelledby={titleId}>
        <h3 id={titleId} className="mb-2 text-sm font-semibold text-gray-900">Look and feel</h3>
        <div role="group" aria-labelledby={titleId} className="grid gap-1.5 min-[375px]:grid-cols-3">
          {FEED_MODES.map((mode) => (
            <button type="button" key={mode} className="feed-mode-option pressable" aria-pressed={draft.feedMode === mode}
              disabled={save.isPending} onClick={() => { if (draft.feedMode !== mode) save.mutate({ feedMode: mode }); }}>
              <span className="block font-semibold">{MODES[mode].title}</span>
              <span className="block text-xs text-gray-500">{MODES[mode].description}</span>
            </button>
          ))}
        </div>
      </section>
      <div className="mt-3 divide-y divide-gray-100 border-y border-gray-200">
        {draft.feedMode !== "classic" && <PreferenceSwitch label="Filter posts to match this view" checked={draft.filterFeedByMode}
          disabled={save.isPending} onChange={(filterFeedByMode) => save.mutate({ filterFeedByMode })} />}
        <PreferenceSwitch label="YouTube Shorts" checked={draft.showShorts} disabled={save.isPending}
          onChange={(showShorts) => save.mutate({ showShorts })} />
        <PreferenceSwitch label="For You suggestions" checked={draft.suggestionsEnabled} disabled={save.isPending}
          onChange={(suggestionsEnabled) => save.mutate({ suggestionsEnabled })} />
      </div>
      {draft.suggestionsEnabled && (
        <section className="mt-4">
          <h3 className="text-sm font-semibold">For You</h3>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <label htmlFor={limitId} className="text-sm">Daily time limit</label>
            <select id={limitId} className="min-h-11 rounded-xl border border-gray-200 bg-white px-3 text-sm text-gray-900"
              value={draft.forYouDailyMinutes ?? 10} disabled={save.isPending}
              onChange={(event) => save.mutate({ forYouDailyMinutes: Number(event.target.value) })}>
              {Array.from({ length: FOR_YOU_MAX_MINUTES - FOR_YOU_MIN_MINUTES + 1 }, (_, index) => {
                const minutes = FOR_YOU_MIN_MINUTES + index;
                return <option key={minutes} value={minutes}>{minutes} min</option>;
              })}
            </select>
          </div>
          <details className="mt-2 rounded-xl border border-gray-200 px-3">
            <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">Discover beyond Friends</summary>
            {FOR_YOU_DISCOVERY_PLATFORMS.map((platform) => {
              const enabled = draft.forYouDiscoveryPlatforms ?? [];
              return <PreferenceSwitch key={platform} label={PLATFORM_META[platform].label}
                checked={enabled.includes(platform)} disabled={save.isPending}
                onChange={(checked) => save.mutate({ forYouDiscoveryPlatforms: checked
                  ? [...enabled, platform] : enabled.filter((candidate) => candidate !== platform) })} />;
            })}
          </details>
        </section>
      )}
      <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3">
        <p className="py-1 text-xs text-gray-500">Suggestions learn from the feedback you give.</p>
        {values.suggestionFeedback.length > 0 && (
          <button type="button" className="feed-card-action pressable" onClick={() => { reset.reset(); setResetOpen(true); }}>Reset suggestions</button>
        )}
      </div>
      {save.isError && <p role="alert" className="text-sm text-red-600">Could not save your changes. Try again.</p>}
      <details className="mt-2">
        <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-gray-900">Platforms in Friends</summary>
        <FeedSourceSettings inSheet onChanged={onFeedChanged} />
      </details>
      <AppDialog open={resetOpen} title="Reset suggestions?" description={reset.isError
        ? "Could not reset suggestions. Try again." : "This clears all your More and Less feedback."}
        confirmLabel="Reset" danger pending={reset.isPending}
        onClose={() => setResetOpen(false)} onConfirm={() => reset.mutate()} />
    </>
  );
}
