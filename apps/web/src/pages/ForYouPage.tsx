import { useState } from "react";
import { useAuth } from "../auth/AuthContext.js";
import FeedControls, { FeedSettingsButton } from "../components/FeedControls.js";
import { useFeedSourcePreferences } from "../components/FeedSourceSettings.js";
import FeedSuggestions from "../components/FeedSuggestions.js";
import FeedViews, { useFeedSwipe } from "../components/FeedViews.js";
import PageHeader from "../components/PageHeader.js";
import Sheet from "../components/Sheet.js";
import { useFeedPreferences } from "../lib/feedPreferences.js";

export default function ForYouPage() {
  const userId = useAuth().user!.id;
  const { data: sources } = useFeedSourcePreferences();
  const { data, isPending, isError, refetch } = useFeedPreferences(userId);
  const [settings, setSettings] = useState(false);
  const swipe = useFeedSwipe();
  const openSettings = () => setSettings(true);

  return (
    <main {...swipe} className="app-content app-page min-w-0" aria-label="For You" data-feed-mode={data?.feedMode} data-picks="">
      <PageHeader title="For You" leading={<FeedViews />} tools={(
        <div className="feed-tools">
          <FeedSettingsButton open={settings} onClick={openSettings} />
        </div>
      )} />
      <Sheet open={settings} title="Feed settings" className="feed-settings-sheet" tall onClose={() => setSettings(false)}>
        <FeedControls userId={userId} hiddenCount={sources?.hiddenPlatforms.length} />
      </Sheet>
      {isPending && <p role="status" className="py-4 text-sm">Opening For You…</p>}
      {isError && !data && <button type="button" className="feed-card-action" onClick={() => void refetch()}>Could not load preferences. Retry</button>}
      {data && (data.suggestionsEnabled
        ? <FeedSuggestions userId={userId} preferences={data} onOpenSettings={openSettings} paused={settings} />
        : <div className="py-4 text-sm">
          <p>For You is turned off.</p>
          <button type="button" className="feed-card-action" onClick={openSettings}>Manage suggestions</button>
        </div>)}
    </main>
  );
}
