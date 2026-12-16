import { useState } from "react";
import { MusicTastePanel, NowPlayingFeed, NowPlayingProfile } from "./MusicProfile.js";
import { MusicMixFeed, MusicMixesProfile } from "./Mixes.js";

export { default as MusicIcon } from "./MusicIcon.js";

export default function MusicControls({ username, isOwnProfile, canViewStatus = true, showFriendActivity = false }: {
  username: string;
  isOwnProfile: boolean;
  canViewStatus?: boolean;
  showFriendActivity?: boolean;
}) {
  const [tab, setTab] = useState<"playing" | "taste" | "mixes">("playing");
  return (
    <div className="min-w-0">
      <div role="tablist" aria-label="Music features" className="segmented-control mb-3">
        {([["playing", "Now playing"], ["taste", "Music taste"], ["mixes", "Mixes & sets"]] as const).map(([value, label]) => (
          <button key={value} id={`music-tab-${value}`} type="button" role="tab" aria-selected={tab === value} aria-controls={`music-panel-${value}`} onClick={() => setTab(value)} className="segmented-option">{label}</button>
        ))}
      </div>
      <div id="music-panel-playing" role="tabpanel" aria-labelledby="music-tab-playing" hidden={tab !== "playing"}>
        <NowPlayingProfile username={username} isOwnProfile={isOwnProfile} canViewStatus={canViewStatus} />
        {showFriendActivity && tab === "playing" && <div className="mt-4"><NowPlayingFeed /></div>}
      </div>
      <div id="music-panel-taste" role="tabpanel" aria-labelledby="music-tab-taste" hidden={tab !== "taste"}>
        <MusicTastePanel username={username} isOwnProfile={isOwnProfile} />
      </div>
      <div id="music-panel-mixes" role="tabpanel" aria-labelledby="music-tab-mixes" hidden={tab !== "mixes"}>
        <MusicMixesProfile username={username} isOwnProfile={isOwnProfile} />
        {showFriendActivity && tab === "mixes" && <div className="mt-4"><MusicMixFeed /></div>}
      </div>
    </div>
  );
}
