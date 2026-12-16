import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { FeedItem, PublicUser, UserProfile } from "@app/shared";
import { apiFetch, ApiError } from "../lib/api.js";
import { mediaUrl, uploadMedia } from "../lib/upload.js";
import { useAuth } from "../auth/AuthContext.js";
import NavBar from "../components/NavBar.js";
import PageHeader from "../components/PageHeader.js";
import PullToRefresh from "../components/PullToRefresh.js";
import PostCard from "../components/PostCard.js";
import ExternalPostCard from "../components/ExternalPostCard.js";
import FilterChips from "../components/FilterChips.js";
import type { FilterChip } from "../components/FilterChips.js";
import Avatar from "../components/Avatar.js";
import CameraIcon from "../components/CameraIcon.js";
import PostComposer from "../components/PostComposer.js";
import InvitationBadge from "../components/InvitationBadge.js";
import ReportButton from "../components/ReportButton.js";
import AppDialog from "../components/AppDialog.js";
import Sheet from "../components/Sheet.js";
import SecurityCodeSheet from "../components/SecurityCodeSheet.js";
import CloseFriendsSheet from "../components/CloseFriendsSheet.js";
import { useCircles } from "../lib/circles.js";
import type { PublicEncryptionKey } from "../lib/encryption.js";
import { CardListSkeleton, PersonRowsSkeleton, ProfileSkeleton } from "../components/LoadingSkeleton.js";
import { EmptyState, ErrorState } from "../components/StateMessage.js";
import { input, btnPrimary, btnSecondary } from "../lib/ui.js";
import MusicControls, { MusicIcon } from "../components/music/MusicControls.js";

async function fetchProfile(username: string): Promise<UserProfile> {
  const res = await apiFetch<{ profile: UserProfile }>(`/users/${username}`);
  return res.profile;
}

type ProfileFilter = "all" | "intouch" | "bluesky" | "mastodon" | "youtube";

const PROFILE_FILTERS: FilterChip<ProfileFilter>[] = [
  { value: "all", label: "All" },
  { value: "intouch", label: "InTouch posts", shortLabel: "Posts" },
  { value: "bluesky", label: "Bluesky reposts", shortLabel: "Bluesky" },
  { value: "mastodon", label: "Mastodon reposts", shortLabel: "Mastodon" },
  { value: "youtube", label: "YouTube reposts", shortLabel: "YouTube" },
];

async function fetchUserTimeline(
  username: string,
  filter: ProfileFilter,
  cursor: string | null
): Promise<{ items: FeedItem[]; nextCursor: string | null }> {
  const params = new URLSearchParams({ filter });
  if (cursor) params.set("cursor", cursor);
  return apiFetch(`/users/${username}/timeline?${params.toString()}`);
}

const profileButtonLayout = "inline-flex min-h-11 items-center justify-center gap-2";
const profileButton = `${btnSecondary} ${profileButtonLayout}`;

export default function ProfilePage() {
  const { username = "" } = useParams();
  const { user: currentUser, updateUser } = useAuth();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState(false);
  const [picture, setPicture] = useState<{ file: File; preview: string } | null>(null);
  const [timelineError, setTimelineError] = useState(false);
  useEffect(() => () => { if (picture) URL.revokeObjectURL(picture.preview); }, [picture]);
  const [displayName, setDisplayName] = useState("");
  const [bio, setBio] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<FeedItem[]>([]);
  const [filter, setFilter] = useState<ProfileFilter>("all");
  const [reloadKey, setReloadKey] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [isBlocked, setIsBlocked] = useState(false);
  const [postsLoaded, setPostsLoaded] = useState(false);
  const [connectionList, setConnectionList] = useState<"followers" | "following" | null>(null);
  const [blockDialogOpen, setBlockDialogOpen] = useState(false);
  const [blockPending, setBlockPending] = useState(false);
  const following = useRef(false);
  const [followPending, setFollowPending] = useState(false);
  const [profileActionError, setProfileActionError] = useState<string | null>(null);
  const [circlesOpen, setCirclesOpen] = useState(false);
  const [ownCirclesOpen, setOwnCirclesOpen] = useState(false);
  const [securityOpen, setSecurityOpen] = useState(false);
  const circlesQuery = useCircles();
  const containingQuery = useQuery({
    queryKey: ["circles-containing", username],
    queryFn: async () => (await apiFetch<{ circleIds: string[] }>(`/circles/containing/${encodeURIComponent(username)}`)).circleIds,
    enabled: circlesOpen,
  });
  const keysQuery = useQuery({
    queryKey: ["profile-encryption-keys", username],
    queryFn: async () => {
      const [mine, theirs] = await Promise.all([
        apiFetch<{ keys: PublicEncryptionKey[] }>("/users/me/encryption-keys"),
        apiFetch<{ keys: PublicEncryptionKey[] }>(`/users/${encodeURIComponent(username)}/encryption-keys`),
      ]);
      return [...mine.keys, ...theirs.keys];
    },
    enabled: securityOpen,
  });

  async function toggleCircleMember(circleId: string, isMember: boolean) {
    setProfileActionError(null);
    try {
      if (isMember) {
        await apiFetch(`/circles/${circleId}/members/${encodeURIComponent(username)}`, { method: "DELETE" });
      } else {
        await apiFetch(`/circles/${circleId}/members`, { method: "POST", body: JSON.stringify({ username }) });
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["circles-containing", username] }),
        queryClient.invalidateQueries({ queryKey: ["circles"] }),
        queryClient.invalidateQueries({ queryKey: ["circle", circleId] }),
      ]);
    } catch (caught) {
      setProfileActionError(caught instanceof Error ? caught.message : "Could not update the circle.");
    }
  }

  const profileQuery = useQuery({
    queryKey: ["profile", username],
    queryFn: () => fetchProfile(username),
  });
  const connectionQuery = useQuery({
    queryKey: ["profile-connections", username, connectionList],
    queryFn: () => {
      if (!connectionList) throw new Error("No connection list selected");
      return apiFetch<{ users: PublicUser[] }>(`/users/${username}/${connectionList}`);
    },
    enabled: !!connectionList,
  });

  useEffect(() => {
    setItems([]);
    setNextCursor(null);
    setPostsLoaded(false);
    setFilter("all");
    setEditing(false);
    setPicture(null);
  }, [username]);

  const profileReady = !!profileQuery.data;
  const followedByMe = profileQuery.data?.isFollowedByMe;
  useEffect(() => {
    if (!profileReady) return;
    let cancelled = false;
    setPostsLoaded(false);
    setTimelineError(false);
    fetchUserTimeline(username, filter, null)
      .then((res) => {
        if (cancelled) return;
        setItems(res.items);
        setNextCursor(res.nextCursor);
      })
      .catch(() => { if (!cancelled) setTimelineError(true); })
      .finally(() => { if (!cancelled) setPostsLoaded(true); });
    return () => { cancelled = true; };
  }, [profileReady, followedByMe, username, filter, reloadKey]);

  async function loadMorePosts() {
    if (!nextCursor) return;
    const res = await fetchUserTimeline(username, filter, nextCursor);
    setItems((current) => [...current, ...res.items]);
    setNextCursor(res.nextCursor);
  }

  function startEditing() {
    if (!profileQuery.data) return;
    setDisplayName(profileQuery.data.displayName ?? "");
    setBio(profileQuery.data.bio ?? "");
    setError(null);
    setPicture(null);
    setEditing(true);
  }

  async function saveProfile() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const avatarKey = picture ? await uploadMedia(picture.file) : undefined;
      const { user } = await apiFetch<{ user: PublicUser }>("/users/me", {
        method: "PATCH",
        body: JSON.stringify({ displayName, bio, avatarKey }),
      });
      updateUser(user);
      setEditing(false);
      setPicture(null);
      void queryClient.invalidateQueries({ queryKey: ["profile", username] });
      void queryClient.invalidateQueries({ queryKey: ["feed"] });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save your profile. Try again.");
    } finally {
      setSaving(false);
    }
  }

  async function toggleFollow() {
    const profile = profileQuery.data;
    if (!profile || following.current) return;
    following.current = true;
    setFollowPending(true);
    setProfileActionError(null);
    const wasFollowing = profile.isFollowedByMe;
    // Flip the button right away; restore the old state if the request fails.
    queryClient.setQueryData<UserProfile>(["profile", username], (current) => current && {
      ...current,
      isFollowedByMe: !wasFollowing,
      followerCount: Math.max(0, current.followerCount + (wasFollowing ? -1 : 1)),
    });
    try {
      await apiFetch(`/users/${username}/follow`, { method: wasFollowing ? "DELETE" : "POST" });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["profile", username] }),
        queryClient.invalidateQueries({ queryKey: ["people-suggestions"] }),
      ]);
    } catch (caught) {
      queryClient.setQueryData(["profile", username], profile);
      setProfileActionError(caught instanceof Error ? caught.message : "Could not update following. Try again.");
    } finally {
      following.current = false;
      setFollowPending(false);
    }
  }

  const closeFriendsQuery = useQuery({
    queryKey: ["close-friends"],
    queryFn: () =>
      apiFetch<{ users: { username: string }[] }>("/users/me/close-friends").then(
        (r) => r.users
      ),
  });
  const isCloseFriend = !!closeFriendsQuery.data?.some((u) => u.username === username);

  async function toggleCloseFriend() {
    const method = isCloseFriend ? "DELETE" : "POST";
    const previous = queryClient.getQueryData<{ username: string }[]>(["close-friends"]);
    queryClient.setQueryData<{ username: string }[]>(["close-friends"], (current = []) =>
      isCloseFriend ? current.filter((entry) => entry.username !== username) : [...current, { username }]);
    try {
      await apiFetch(`/users/${username}/close-friend`, { method });
      await queryClient.invalidateQueries({ queryKey: ["close-friends"] });
    } catch (caught) {
      queryClient.setQueryData(["close-friends"], previous);
      setProfileActionError(caught instanceof Error ? caught.message : "Could not update close friends.");
    }
  }

  async function toggleBlock() {
    setBlockPending(true);
    setProfileActionError(null);
    const method = isBlocked ? "DELETE" : "POST";
    try {
      await apiFetch(`/users/${username}/block`, { method });
      setIsBlocked(!isBlocked);
      setBlockDialogOpen(false);
      await queryClient.invalidateQueries({ queryKey: ["profile", username] });
    } catch (error) {
      setProfileActionError(error instanceof Error ? error.message : "Could not update the block status.");
    } finally {
      setBlockPending(false);
    }
  }

  function onPostDeleted(postId: string) {
    setItems((current) => current.filter((item) => !(item.type === "post" && item.id === postId)));
  }

  const profile = profileQuery.data;

  return (
    <main className="app-content app-page">
      <PullToRefresh onRefresh={async () => { setReloadKey((key) => key + 1); await profileQuery.refetch(); }} />
      <PageHeader title="Profile" />
      <NavBar />
      {profileQuery.isLoading && <ProfileSkeleton />}
      {profileQuery.isError && <ErrorState onRetry={() => void profileQuery.refetch()}>Could not load this profile.</ErrorState>}
      {profile && (
        <>
          <div className="profile-intro content-enter">
            <div className="profile-identity">
              <Avatar avatarKey={profile.avatarKey} username={profile.username} size={86} />
              <div className="min-w-0">
                <div className="flex min-w-0 items-center gap-1">
                  {profile.displayName && <p className="profile-display-name min-w-0">{profile.displayName}</p>}
                  {profile.displayName && profile.joinedByInvitation && <InvitationBadge />}
                </div>
                <div className="flex min-w-0 items-center gap-1">
                  <h2 className={profile.displayName ? "profile-handle" : "profile-display-name"}>@{profile.username}</h2>
                  {!profile.displayName && profile.joinedByInvitation && <InvitationBadge />}
                </div>
                <div className="profile-stats grid grid-cols-3">
                  <div className="flex flex-col justify-center">
                    <span className="block text-lg font-semibold leading-6 tabular-nums text-gray-900">{profile.postCount}</span>
                    <span className="block text-xs text-gray-500">Posts</span>
                  </div>
                  {(["followers", "following"] as const).map((kind) => {
                    const count = kind === "followers" ? profile.followerCount : profile.followingCount;
                    return (
                      <button key={kind} type="button" onClick={() => setConnectionList(kind)} className="pressable min-h-11 rounded-lg text-left">
                        <span className="block text-lg font-semibold leading-6 tabular-nums text-gray-900">{count}</span>
                        <span className="block text-xs text-gray-500">{kind === "followers" ? "Followers" : "Following"}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
            {profile.bio && <p className="profile-bio">{profile.bio}</p>}

            <div className="profile-actions mt-4 grid grid-cols-2 gap-2">
              {profile.isMe ? (
                <>
                  <button type="button" onClick={startEditing} className={profileButton}>
                    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-[18px] w-[18px]" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4ZM13.5 6.5l4 4" /></svg>
                    Edit profile
                  </button>
                  <button type="button" onClick={() => setOwnCirclesOpen(true)} className={profileButton}>
                    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-[18px] w-[18px]" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="9" cy="12" r="6" /><circle cx="15" cy="12" r="6" /></svg>
                    Circles
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void toggleFollow()}
                    disabled={followPending}
                    aria-busy={followPending}
                    className={profile.isFollowedByMe ? profileButton : `${btnPrimary} ${profileButtonLayout}`}
                  >
                    {followPending ? (profile.isFollowedByMe ? "Following…" : "Unfollowing…") : profile.isFollowedByMe ? "Unfollow" : "Follow"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void toggleCloseFriend()}
                    aria-pressed={isCloseFriend}
                    aria-label={isCloseFriend ? "Remove from close friends" : "Add to close friends"}
                    className={`${profileButton} profile-close-friend`}
                  >
                    {isCloseFriend ? "\u2713 Close friend" : "+ Close friend"}
                  </button>
                  <button type="button" onClick={() => setCirclesOpen(true)} className={profileButton}>
                    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-[18px] w-[18px]" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="9" cy="12" r="6" /><circle cx="15" cy="12" r="6" /></svg>
                    Circles
                  </button>
                  <button type="button" onClick={() => setSecurityOpen(true)} className={profileButton}>
                    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-[18px] w-[18px]" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6l7-3Z" /><path d="m9 12 2 2 4-4" /></svg>
                    Security code
                  </button>
                </>
              )}
            </div>

            {!profile.isMe && (
              <div className="mt-1 flex justify-end gap-4 text-xs text-gray-500">
                <button type="button" onClick={() => setBlockDialogOpen(true)} className="min-h-11 hover:underline">
                  {isBlocked ? "Unblock" : "Block"}
                </button>
                <ReportButton type="user" id={profile.id} className="min-h-11 hover:underline" />
              </div>
            )}
          </div>

          <details className="music-disclosure group mb-2">
            <summary>
              <span className="music-disclosure-icon"><MusicIcon /></span>
              <span className="flex-1 text-[15px] font-semibold">Music</span>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-4 w-4 text-gray-400 transition-transform group-open:rotate-90 motion-reduce:transition-none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 5 7 7-7 7" /></svg>
            </summary>
            <div className="pt-3">
              <MusicControls key={profile.username} username={profile.username} isOwnProfile={profile.isMe} canViewStatus={profile.isFollowedByMe} />
            </div>
          </details>

          {profileActionError && <p role="alert" className="mb-3 text-sm text-red-600">{profileActionError}</p>}

          {profile.isMe && (
            <Sheet open={editing} title="Edit profile" onClose={() => {
              if (!saving) { setEditing(false); setPicture(null); }
            }}>
              <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); void saveProfile(); }}>
                <button type="button" className="profile-photo-edit pressable" disabled={saving}
                  aria-label="Change profile picture" onClick={() => fileInputRef.current?.click()}>
                  {picture ? <img src={picture.preview} alt="" className="h-24 w-24 rounded-full object-cover" />
                    : <Avatar avatarKey={profile.avatarKey} username={profile.username} size={96} />}
                  <span><CameraIcon /></span>
                </button>
                <input ref={fileInputRef} type="file" accept="image/*" className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) setPicture({ file, preview: URL.createObjectURL(file) });
                  }} />
                <label className="auth-field">Display name
                  <input value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="Display name" className={input} />
                </label>
                <label className="auth-field">Bio
                  <textarea value={bio} onChange={(event) => setBio(event.target.value)} placeholder="Bio" className={`${input} font-normal`} rows={3} />
                </label>
                {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
                <button type="submit" disabled={saving} className={btnPrimary}>{saving ? "Saving…" : "Save"}</button>
              </form>
            </Sheet>
          )}

          <div className="profile-sources">
            <FilterChips label="Show on this profile" chips={PROFILE_FILTERS}
              isActive={(value) => value === filter} onSelect={setFilter} />
          </div>
          <div className={`flex flex-col gap-3 transition-opacity duration-200 ${postsLoaded || items.length === 0 ? "opacity-100" : "opacity-50"}`}>
            {items.map((item) => item.type === "post" ? (
              <PostCard
                key={item.id}
                post={item.post}
                currentUserId={currentUser?.id}
                compact
                onDeleted={onPostDeleted}
              />
            ) : item.type === "external" ? (
              <ExternalPostCard key={item.id} item={item.external} onRepostChanged={() => setReloadKey((key) => key + 1)} />
            ) : null)}
            {items.length === 0 && !postsLoaded && <CardListSkeleton rows={2} />}
            {timelineError && <ErrorState onRetry={() => setReloadKey((key) => key + 1)}>Could not load posts.</ErrorState>}
            {!timelineError && items.length === 0 && postsLoaded && (
              <EmptyState icon="posts" action={profile.isMe && (filter === "all" || filter === "intouch") && (
                <PostComposer prompt="Write a post" onPublished={() => {
                  setReloadKey((key) => key + 1);
                  void profileQuery.refetch();
                  void queryClient.invalidateQueries({ queryKey: ["feed", "first"] });
                }} />
              )}>
                {filter === "all" || filter === "intouch" ? "No posts yet." : "No reposts yet."}
              </EmptyState>
            )}
          </div>

          {nextCursor && (
            <button
              onClick={() => void loadMorePosts()}
              className="mt-4 w-full rounded border py-2 text-sm"
            >
              Load more posts
            </button>
          )}
        </>
      )}
      {profile && profile.isMe && (
        <CloseFriendsSheet open={ownCirclesOpen} onClose={() => setOwnCirclesOpen(false)} />
      )}
      {profile && !profile.isMe && (
        <>
          <Sheet open={circlesOpen} onClose={() => setCirclesOpen(false)} title={`Circles for @${profile.username}`}>
            {circlesQuery.data && circlesQuery.data.circles.length === 0 ? (
              <div className="py-2 text-sm text-gray-600">
                <p>You have no circles yet.</p>
                <Link to="/circles" className="mt-2 inline-block font-medium text-blue-600 hover:underline">Create one</Link>
              </div>
            ) : (
              <ul className="divide-y divide-gray-100">
                {(circlesQuery.data?.circles ?? []).map((circle) => {
                  const isMember = !!containingQuery.data?.includes(circle.id);
                  return (
                    <li key={circle.id}>
                      <label className="flex cursor-pointer items-center gap-3 py-3">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-gray-900">{circle.name}</span>
                          <span className="block text-xs text-gray-500">{circle.memberCount} members</span>
                        </span>
                        <input
                          type="checkbox"
                          checked={isMember}
                          disabled={containingQuery.isLoading}
                          onChange={() => void toggleCircleMember(circle.id, isMember)}
                          className="h-5 w-5 accent-[#1D9BF0]"
                        />
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
            <p className="mt-3 text-xs leading-5 text-gray-500">
              Members are notified and can see what you share with that circle.
            </p>
            {profileActionError && <p role="alert" className="mt-2 text-xs text-red-600">{profileActionError}</p>}
          </Sheet>
          {currentUser && securityOpen && keysQuery.data && (
            <SecurityCodeSheet
              open
              onClose={() => setSecurityOpen(false)}
              meId={currentUser.id}
              peers={[{ id: profile.id, username: profile.username, avatarKey: profile.avatarKey }]}
              keys={keysQuery.data}
            />
          )}
        </>
      )}
      {connectionList && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 px-4"
          onClick={() => setConnectionList(null)}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="connection-list-title"
            className="w-full max-w-sm overflow-hidden rounded-xl bg-white shadow-xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3">
              <h2 id="connection-list-title" className="text-sm font-semibold">
                {connectionList === "followers" ? "Followers" : "Following"}
              </h2>
              <button
                type="button"
                aria-label="Close list"
                onClick={() => setConnectionList(null)}
                className="flex h-8 w-8 items-center justify-center rounded-full text-xl text-gray-500 hover:bg-gray-100"
              >
                ×
              </button>
            </div>
            <div className="max-h-[60vh] overflow-y-auto px-4">
              {connectionQuery.isLoading ? (
                <div aria-hidden="true" className="py-4">
                  <PersonRowsSkeleton rows={4} action={false} />
                </div>
              ) : connectionQuery.isError ? (
                <p role="alert" className="py-5 text-sm text-red-600">Could not load this list.</p>
              ) : connectionQuery.data?.users.length ? (
                <div className="divide-y divide-gray-100">
                  {connectionQuery.data.users.map((person) => (
                    <Link
                      key={person.id}
                      to={`/u/${person.username}`}
                      onClick={() => setConnectionList(null)}
                      className="flex items-center gap-3 py-3 hover:bg-gray-50"
                    >
                      <Avatar avatarKey={person.avatarKey} username={person.username} size={38} />
                      <span className="min-w-0">
                        <span className="flex items-center gap-1 text-sm font-semibold">
                          <span className="truncate">{person.displayName || `@${person.username}`}</span>
                          {person.joinedByInvitation && <InvitationBadge />}
                        </span>
                        {person.displayName && <span className="block truncate text-xs text-gray-500">@{person.username}</span>}
                      </span>
                    </Link>
                  ))}
                </div>
              ) : (
                <p className="py-5 text-sm text-gray-500">No {connectionList} yet.</p>
              )}
            </div>
          </section>
        </div>
      )}

      <AppDialog
        open={blockDialogOpen}
        title={isBlocked ? "Unblock this user?" : "Block this user?"}
        description={isBlocked ? "You will be able to interact again." : "You and this user will no longer interact with each other."}
        confirmLabel={isBlocked ? "Unblock" : "Block"}
        danger={!isBlocked}
        pending={blockPending}
        onClose={() => setBlockDialogOpen(false)}
        onConfirm={() => void toggleBlock()}
      />


    </main>
  );
}
