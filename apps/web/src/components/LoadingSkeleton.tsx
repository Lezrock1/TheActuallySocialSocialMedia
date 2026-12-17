import type { CSSProperties } from "react";
import { useLocation } from "react-router-dom";

function Bone({ className = "", style }: { className?: string; style?: CSSProperties }) {
  return <span aria-hidden="true" className={`skeleton ${className.includes("inline-block") ? "" : "block"} ${className}`} style={style} />;
}

// Deterministic widths so placeholders look organic without flickering between renders.
function width(index: number, min: number, spread: number): CSSProperties {
  return { width: `${min + ((index * 17) % spread)}%` };
}

function PostCardSkeleton({ media = false, lines = 2, compact = false }: { media?: boolean; lines?: number; compact?: boolean }) {
  const copy = Array.from({ length: lines }, (_, line) => (
    <Bone key={line} className="h-3" style={line === lines - 1 ? { width: "62%" } : undefined} />
  ));
  return (
    <div className={compact ? "feed-entry" : "skeleton-card p-4"} data-post-format={compact && media ? "media" : undefined}>
      {media && compact && <Bone className="feed-card-media feed-image-frame" />}
      {compact ? <div className="feed-entry-details">
        <span className="feed-author-avatar"><Bone className="skeleton-round h-9 w-9" /></span>
        <div className="feed-entry-header"><Bone className="h-3 w-32" /><Bone className="h-2.5 w-12" /></div>
        <div className="mt-1.5 space-y-2.5">{copy}</div>
      </div> : <>
        <div className="mb-3 flex items-center gap-3">
          <Bone className="skeleton-round h-10 w-10 shrink-0" />
          <div className="flex-1 space-y-2">
            <Bone className="h-3 w-28" />
            <Bone className="h-2.5 w-20" />
          </div>
        </div>
        <div className="space-y-2">{copy}</div>
      </>}
      {media && !compact && <Bone className="mt-3 h-44 w-full rounded-lg sm:h-56" />}
      <div className={compact ? "feed-actions flex min-h-11 items-center gap-5" : "mt-3 flex gap-5"}>
        <Bone className="h-4 w-10" />
        <Bone className="h-4 w-10" />
        <Bone className="h-4 w-10" />
      </div>
    </div>
  );
}

export function CardListSkeleton({ rows = 3, compact = false }: { rows?: number; compact?: boolean }) {
  return (
    <div className={compact ? "feed-skeleton" : "space-y-3"} aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => <PostCardSkeleton key={index} compact={compact} media={index % 2 === 0} lines={index % 2 === 0 ? 2 : 3} />)}
    </div>
  );
}

export function PersonRowsSkeleton({ rows = 5, action = true }: { rows?: number; action?: boolean }) {
  return (
    <div aria-hidden="true" className="skeleton-card overflow-hidden">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-3 border-b border-gray-100 px-4 py-3 last:border-b-0">
          <Bone className="skeleton-round h-[42px] w-[42px] shrink-0" />
          <div className="min-w-0 flex-1 space-y-2">
            <Bone className="h-3" style={width(index, 34, 28)} />
            <Bone className="h-2.5" style={width(index + 2, 22, 20)} />
          </div>
          {action && <Bone className="skeleton-round h-8 w-16 shrink-0" />}
        </div>
      ))}
    </div>
  );
}

export function NewsEditionSkeleton() {
  return (
    <div aria-hidden="true" className="news-edition">
      <div className="flex items-end justify-between border-b border-[color:var(--surface-border)] pb-3">
        <Bone className="my-1 h-5 w-1/2" />
        <Bone className="my-1 h-3 w-12" />
      </div>
      <ul className="news-edition-items">
        {[0, 1, 2].map((row) => (
          <li key={row} className="news-story">
            <Bone className="my-1.5 h-3.5" style={width(row, 26, 18)} />
            <div className="space-y-3 pb-1.5 pt-1.5">
              <Bone className="h-3 w-11/12" />
              <Bone className="h-3 w-full" />
              <Bone className="h-3" style={width(row, 38, 29)} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function NotificationRowsSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div aria-hidden="true" className="skeleton-card overflow-hidden">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-start gap-3 border-b border-gray-100 px-4 py-3 last:border-b-0">
          <Bone className="skeleton-round h-10 w-10 shrink-0" />
          <div className="min-w-0 flex-1 space-y-2 pt-0.5">
            <Bone className="h-3" style={width(index, 62, 30)} />
            {index % 3 === 0 && <Bone className="h-2.5" style={width(index + 1, 38, 24)} />}
            <Bone className="h-2 w-12" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ListRowsSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div aria-hidden="true" className="skeleton-card overflow-hidden">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-3 border-b border-gray-100 px-4 py-3 last:border-b-0">
          <Bone className="skeleton-round h-11 w-11 shrink-0" />
          <div className="min-w-0 flex-1 space-y-2">
            <Bone className="h-3" style={width(index, 30, 26)} />
            <Bone className="h-2.5" style={width(index + 3, 18, 16)} />
          </div>
        </div>
      ))}
    </div>
  );
}

// Chat-style rows (large avatar, name and preview on the left, time on the right).
export function ConversationRowsSkeleton({ rows = 6, snaps = false }: { rows?: number; snaps?: boolean }) {
  return (
    <div aria-hidden="true">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="conversation-row gap-3">
          <Bone className={snaps ? "skeleton-round h-[52px] w-[52px] shrink-0" : "skeleton-round h-12 w-12 shrink-0"} />
          <div className="min-w-0 flex-1 space-y-2">
            <Bone className="h-3.5" style={width(index, 40, 30)} />
            <Bone className="h-3" style={width(index + 2, 56, 30)} />
          </div>
          <Bone className="h-2.5 w-8 shrink-0" />
          {snaps && <Bone className="skeleton-round h-11 w-11 shrink-0" />}
        </div>
      ))}
    </div>
  );
}

export function StoriesRowSkeleton() {
  return (
    <div aria-hidden="true" className="friends-story-rail flex overflow-hidden">
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="flex shrink-0 flex-col items-center gap-1">
          <Bone className="friends-story-tile" />
          <Bone className="h-[1.03125rem] w-10" />
        </div>
      ))}
    </div>
  );
}

export function ProfileHeaderSkeleton() {
  return (
    <div aria-hidden="true" className="profile-intro">
      <div className="profile-identity">
        <Bone className="skeleton-round h-20 w-20 shrink-0" />
        <div className="min-w-0 flex-1 space-y-2.5">
          <Bone className="h-5 w-36" />
          <Bone className="h-3 w-24" />
          <div className="profile-stats grid grid-cols-3">
            {["posts", "followers", "following"].map((item) => <Bone key={item} className="h-10 w-12" />)}
          </div>
        </div>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <Bone className="h-11 rounded-lg" />
        <Bone className="h-11 rounded-lg" />
      </div>
    </div>
  );
}

export function ProfileSkeleton() {
  return (
    <>
      <ProfileHeaderSkeleton />
      <div aria-hidden="true" className="mb-4 space-y-3">
        <Bone className="h-12 w-full rounded-lg" />
        <div className="list-filters">
          {[44, 91, 98, 109, 101].map((width) => <Bone key={width} className="h-11 rounded-lg" style={{ width }} />)}
        </div>
      </div>
      <CardListSkeleton rows={2} />
    </>
  );
}

export function ThreadSkeleton() {
  return (
    <div aria-hidden="true" className="flex flex-col gap-3">
      <div className="border-l-2 border-gray-200 pl-3"><PostCardSkeleton media lines={3} /></div>
      <div className="skeleton-card space-y-3 p-4">
        <Bone className="h-14 w-full rounded-xl" />
        <Bone className="ml-auto h-9 w-20 rounded-xl" />
      </div>
      <Bone className="mt-1 h-3 w-20" />
      <PostCardSkeleton lines={2} />
      <PostCardSkeleton lines={1} />
    </div>
  );
}

export function SettingsSkeleton({ sections = 2 }: { sections?: number }) {
  return (
    <div aria-hidden="true" className="space-y-4">
      {Array.from({ length: sections }, (_, section) => (
        <div key={section} className="skeleton-card p-4">
          <Bone className="mb-4 h-4 w-32" />
          <div className="space-y-4">
            {Array.from({ length: 3 }, (_, row) => (
              <div key={row} className="flex items-center gap-3">
                <div className="min-w-0 flex-1 space-y-2">
                  <Bone className="h-3" style={width(row + section, 36, 26)} />
                  <Bone className="h-2.5" style={width(row + 2, 52, 30)} />
                </div>
                <Bone className="skeleton-round h-6 w-11 shrink-0" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function InlineSkeletonText({ width: widthClass = "w-32" }: { width?: string }) {
  return <Bone className={`inline-block h-3 align-middle ${widthClass}`} />;
}

function HeaderSkeleton({ feed = false }: { feed?: boolean }) {
  return (
    <div aria-hidden="true" className="app-page-header" data-feed={feed ? "" : undefined}>
      <Bone className={feed ? "page-brand h-7 w-32" : "h-7 w-24"} />
      <div className="app-header-actions">
        {["search", "profile", "menu"].map((item) => <span key={item} className="grid h-11 w-11 place-items-center"><Bone className="skeleton-round h-6 w-6" /></span>)}
      </div>
      {feed && <div className="feed-masthead min-h-11">
        <Bone className="h-5 w-32" />
        <Bone className="h-5 w-16" />
      </div>}
    </div>
  );
}

function SearchBarSkeleton() {
  return <Bone className="skeleton-round mb-3 h-11 w-full" />;
}

function routeBody(pathname: string) {
  if (pathname === "/") {
    return (
      <>
        <StoriesRowSkeleton />
        <CardListSkeleton rows={3} compact />
      </>
    );
  }
  if (pathname === "/news") return <NewsEditionSkeleton />;
  if (pathname.startsWith("/snaps") || pathname.startsWith("/dms")) {
    const chats = pathname.startsWith("/dms");
    return (
      <>
        <div className="inbox-tools">
          <div className="flex gap-2">
            <Bone className="h-11 min-w-0 flex-1 rounded-xl" />
            {chats && <Bone className="skeleton-round h-11 w-11" />}
          </div>
          <div className="list-filters min-h-11 items-center">
            {(chats ? [32, 52, 48, 46] : [32, 82, 54]).map((width) => <Bone key={width} className="h-4" style={{ width }} />)}
          </div>
        </div>
        <ConversationRowsSkeleton snaps={!chats} />
      </>
    );
  }
  if (pathname.startsWith("/notifications")) {
    return (
      <>
        <div className="alerts-controls mb-4 space-y-3" aria-hidden="true">
          <Bone className="h-[50px] w-full rounded-xl" />
          <div className="flex min-h-11 items-center justify-between">
            <Bone className="h-3 w-20" />
            <Bone className="skeleton-round h-7 w-12" />
          </div>
        </div>
        <NotificationRowsSkeleton rows={6} />
      </>
    );
  }
  if (pathname.startsWith("/people")) {
    return (
      <>
        <SearchBarSkeleton />
        <Bone className="mb-3 h-3.5 w-32" />
        <PersonRowsSkeleton rows={5} />
      </>
    );
  }
  if (pathname.startsWith("/circles")) {
    return (
      <>
        <Bone className="mb-4 h-3 w-full" />
        <Bone className="mb-4 h-3 w-2/3" />
        <ListRowsSkeleton rows={3} />
      </>
    );
  }
  if (pathname.startsWith("/u/")) return <ProfileSkeleton />;
  if (pathname.startsWith("/post/")) return <ThreadSkeleton />;
  if (pathname.startsWith("/tags/")) return <CardListSkeleton rows={3} />;
  if (pathname.startsWith("/settings")) {
    return (
      <>
        <div className="settings-sections">
          {[68, 87, 94, 66, 64, 65].map((width) => <Bone key={width} className="h-11 rounded-lg" style={{ width }} />)}
        </div>
        <SettingsSkeleton sections={2} />
      </>
    );
  }
  if (pathname.startsWith("/invitations") || pathname.startsWith("/dashboard")) return <SettingsSkeleton sections={2} />;
  return <ListRowsSkeleton rows={4} />;
}

// Shown while the app boots or a page chunk loads; mirrors the shape of the page that is about to appear.
export function RouteSkeleton() {
  const { pathname } = useLocation();
  return (
    <div aria-busy="true" className="app-content app-page" data-feed-mode={pathname === "/" ? "classic" : undefined}>
      <HeaderSkeleton feed={pathname === "/" || pathname === "/news" || pathname === "/for-you"} />
      {routeBody(pathname)}
    </div>
  );
}

export const AppBootSkeleton = RouteSkeleton;
