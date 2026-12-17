import { useId, useState } from "react";
import { useMutation, useMutationState, useQueryClient } from "@tanstack/react-query";
import { EXTERNAL_PLATFORMS, FEED_MODES, FOR_YOU_DISCOVERY_PLATFORMS, FOR_YOU_MAX_MINUTES, FOR_YOU_MIN_MINUTES } from "@app/shared";
import type { FeedMode, FeedPreferences } from "@app/shared";
import { apiFetch } from "../lib/api.js";
import { useFeedPreferences } from "../lib/feedPreferences.js";
import AppDialog from "./AppDialog.js";
import FeedSourceSettings from "./FeedSourceSettings.js";
import PreferenceSwitch from "./PreferenceSwitch.js";
import { PLATFORM_META } from "../lib/platforms.js";

const MODES: Record<FeedMode, { title: string; description: string }> = {
  classic: { title: "Classic", description: "Text, photos and videos, newest first." },
  reading: { title: "Reading", description: "Larger type and smaller photos for longer reads." },
  entertainment: { title: "Entertainment", description: "Full photos and videos in their original shape." },
};

function LayoutIcon({ mode }: { mode: FeedMode }) {
  return (
    <svg aria-hidden="true" width="31" height="25" viewBox="0 0 32 26" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {mode === "classic" && <>
        <rect x="4" y="3" width="24" height="9" rx="3" />
        <path d="M5 17h22M5 22h15" />
      </>}
      {mode === "reading" && <path d="M4 4h15M4 10h24M4 16h24M4 22h15" />}
      {mode === "entertainment" && <>
        <rect x="3.5" y="3.5" width="25" height="19" rx="4.5" />
        <path fill="currentColor" stroke="none" d="M13.5 9.5c0-.9.7-1.18 1.4-.76l6 3.52c.67.4.67 1.08 0 1.48l-6 3.52c-.7.42-1.4.14-1.4-.76Z" />
      </>}
    </svg>
  );
}

type PreferencePatch = Partial<Pick<FeedPreferences, "feedMode" | "filterFeedByMode" | "showShorts" | "suggestionsEnabled" | "forYouDiscoveryPlatforms" | "forYouDailyMinutes">>;

export function FeedSettingsButton({ open, marked, onClick }: { open: boolean; marked?: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-label="Feed settings" title="Feed settings" aria-haspopup="dialog" aria-expanded={open}
      onClick={onClick} data-marked={marked} className="friends-quick-tool pressable">
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" width="22" height="22" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
        <path d="M3 7h3m6 0h9M3 17h9m6 0h3" />
        <circle cx="9" cy="7" r="2.8" /><circle cx="15" cy="17" r="2.8" />
      </svg>
    </button>
  );
}

function formatFilter(preferences: FeedPreferences) {
  return preferences.filterFeedByMode ? preferences.feedMode : "classic";
}

export default function FeedControls({ userId, hiddenCount, onFeedChanged }: { userId: string; hiddenCount?: number; onFeedChanged?: () => void }) {
  const client = useQueryClient();
  const preferences = useFeedPreferences(userId);
  const titleId = useId();
  const limitId = useId();
  const [resetOpen, setResetOpen] = useState(false);
  const preferenceKey = ["feed-preferences", userId];
  // Keep the control responsive while saving in click order, even when the
  // sheet is closed and reopened before a slower request completes.
  const mutationKey = ["save-feed-preferences", userId];
  const pending = useMutationState({
    filters: { mutationKey, status: "pending" },
    select: (mutation) => mutation.state.variables as PreferencePatch,
  });
  const save = useMutation({
    mutationKey,
    scope: { id: `feed-preferences-${userId}` },
    mutationFn: (patch: PreferencePatch) => apiFetch("/feed/preferences", { method: "PATCH", body: JSON.stringify(patch) }),
    onSuccess: async (_result, patch) => {
      await client.cancelQueries({ queryKey: preferenceKey });
      const previous = client.getQueryData<FeedPreferences>(preferenceKey);
      if (!previous) return;
      const next = { ...previous, ...patch };
      client.setQueryData(preferenceKey, next);
      if (patch.suggestionsEnabled === false) void client.invalidateQueries({ queryKey: preferenceKey });
      // A type-size change must keep loaded pages and the current scroll range.
      if (formatFilter(previous) !== formatFilter(next) || previous.showShorts !== next.showShorts) {
        onFeedChanged?.();
        void client.invalidateQueries({ queryKey: ["feed"] });
        void client.invalidateQueries({ queryKey: ["external-story-items"] });
      }
    },
    onError: () => { void client.invalidateQueries({ queryKey: preferenceKey }); },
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
  const draft = pending.reduce<FeedPreferences>((current, patch) => ({ ...current, ...patch }), values);
  const enabled = draft.forYouDiscoveryPlatforms ?? [];
  return (
    <>
      <div className="feed-preferences">
        <div role="group" aria-labelledby={titleId} className="feed-layout-options" data-mode={draft.feedMode}>
          <h3 id={titleId} className="sr-only">Feed layout</h3>
          {FEED_MODES.map((mode) => (
            <button type="button" key={mode} className="feed-mode-option pressable"
              aria-pressed={draft.feedMode === mode}
              onClick={() => { if (draft.feedMode !== mode) save.mutate({ feedMode: mode }); }}>
              <LayoutIcon mode={mode} />
              {MODES[mode].title}
            </button>
          ))}
        </div>
        <p className="feed-layout-note" aria-live="polite">
          {FEED_MODES.map((mode) => (
            <span key={mode} aria-hidden={mode !== draft.feedMode}>{MODES[mode].description}</span>
          ))}
        </p>
        <div className="feed-options">
          <div className="feed-format-row">
            {draft.feedMode === "classic"
              ? <div className="feed-time-row"><span>Show in Forum</span><span>All formats</span></div>
              : <PreferenceSwitch label={draft.feedMode === "reading" ? "Text posts only" : "Photos and videos only"}
                checked={draft.filterFeedByMode} onChange={(filterFeedByMode) => save.mutate({ filterFeedByMode })} />}
          </div>
          <details name="feed-platforms">
            <summary><span>Platforms in Forum</span>
              <span>{hiddenCount === undefined ? "" : hiddenCount ? `${EXTERNAL_PLATFORMS.length - hiddenCount} of ${EXTERNAL_PLATFORMS.length}` : "All"}</span>
            </summary>
            <FeedSourceSettings inSheet onChanged={onFeedChanged} />
          </details>
          <PreferenceSwitch label="YouTube Shorts" checked={draft.showShorts}
            onChange={(showShorts) => save.mutate({ showShorts })} />
        </div>
        <div className="feed-options">
          <PreferenceSwitch label="For You suggestions" checked={draft.suggestionsEnabled}
            onChange={(suggestionsEnabled) => save.mutate({ suggestionsEnabled })} />
          {draft.suggestionsEnabled && (
            <>
              <div className="feed-time-row">
                <label htmlFor={limitId}>Daily time limit</label>
                <select id={limitId} value={draft.forYouDailyMinutes ?? 10}
                  onChange={(event) => save.mutate({ forYouDailyMinutes: Number(event.target.value) })}>
                  {Array.from({ length: FOR_YOU_MAX_MINUTES - FOR_YOU_MIN_MINUTES + 1 }, (_, index) => {
                    const minutes = FOR_YOU_MIN_MINUTES + index;
                    return <option key={minutes} value={minutes}>{minutes} min</option>;
                  })}
                </select>
              </div>
              <details name="feed-platforms">
                <summary><span>Discover beyond Forum</span>
                  <span>{enabled.length === 0 ? "Off" : enabled.length === FOR_YOU_DISCOVERY_PLATFORMS.length ? "All" : enabled.length}</span>
                </summary>
                <div className="feed-source-list">
                  {FOR_YOU_DISCOVERY_PLATFORMS.map((platform) => (
                    <PreferenceSwitch key={platform} label={PLATFORM_META[platform].label}
                      checked={enabled.includes(platform)}
                      onChange={(checked) => save.mutate({ forYouDiscoveryPlatforms: checked
                        ? [...enabled, platform] : enabled.filter((candidate) => candidate !== platform) })} />
                  ))}
                </div>
              </details>
            </>
          )}
        </div>
        <p className="feed-choice-note">For You picks up to six posts from Forum. Choose extra sources to discover more.</p>
        {values.suggestionFeedback.length > 0 && (
          <button type="button" className="feed-card-action pressable" onClick={() => { reset.reset(); setResetOpen(true); }}>Reset suggestions</button>
        )}
        {save.isError && <p role="alert" className="text-sm text-red-600">Could not save the change.{" "}
          <button type="button" className="underline" onClick={() => save.mutate(save.variables)}>Try again</button>
        </p>}
      </div>
      <AppDialog open={resetOpen} title="Reset suggestions?" description={reset.isError
        ? "Could not reset suggestions. Try again." : "This clears all your More and Less feedback."}
        confirmLabel="Reset" danger pending={reset.isPending}
        onClose={() => setResetOpen(false)} onConfirm={() => reset.mutate()} />
    </>
  );
}
