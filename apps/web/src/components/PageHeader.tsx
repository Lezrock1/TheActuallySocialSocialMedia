import { useSystemClose } from "../lib/useSystemClose.js";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../auth/AuthContext.js";
import Avatar from "./Avatar.js";
import BrandMark from "./BrandMark.js";
import MusicIcon from "./music/MusicIcon.js";

const menuGroups = [
  [
    ["/circles", "Circles", "M15 12a6 6 0 1 1-12 0 6 6 0 1 1 12 0M21 12a6 6 0 1 1-12 0 6 6 0 1 1 12 0"],
    ["/invitations", "Invites", "M13 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M2 20a7 6 0 0 1 14 0m3-13v6m-3-3h6"],
  ],
  [
    ["/settings/account", "Account settings", "M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 20a8 6 0 0 1 16 0"],
    ["/settings/appearance", "Appearance", "M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0M12 2.5v19M15 4v16M18 5v14"],
    ["/settings/notifications", "Notifications", "M5 10a7 7 0 0 1 14 0c0 3 1 5 2 7H3c1-2 2-4 2-7m5 10q2 2 4 0"],
    ["/settings/security", "Security", "M12 2l8 3v6c0 5-4 9-8 11-4-2-8-6-8-11V5Zm-3 9 2 2 4-4"],
    ["/settings/ai", "AI Tools", "M5 7h15M5 17h15M8 4v6m8 4v6"],
    ["/settings/reports", "Reports", "M5 21V4c5-4 9 4 15 0v10c-6 4-10-4-15 0"],
    ["/privacy", "Privacy and contact", "M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0M12 16v-5m0-3.5v.1"],
  ],
] as const;

function MenuIcon({ path }: { path: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" width="21" height="21" stroke="currentColor"
      strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d={path} />
    </svg>
  );
}

export function HeaderMenu({ onMusic, rail = false }: { onMusic?: () => void; rail?: boolean }) {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  useSystemClose(open, () => setOpen(false));
  const menuRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    if (!open || rail) return;
    const toggle = toggleRef.current;
    const panel = menuRef.current?.querySelector<HTMLElement>('[role="menu"]');
    if (!toggle || !panel) return;
    const fitMenu = () => {
      const room = window.innerHeight - toggle.getBoundingClientRect().bottom;
      panel.style.maxHeight = `max(6rem, calc(${room}px - 6rem - env(safe-area-inset-bottom)))`;
    };
    fitMenu();
    window.addEventListener("resize", fitMenu);
    window.addEventListener("scroll", fitMenu, { passive: true });
    return () => {
      window.removeEventListener("resize", fitMenu);
      window.removeEventListener("scroll", fitMenu);
    };
  }, [open, rail]);

  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    const items = [...(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    items[0]?.focus({ preventScroll: true });
    function closeOutside(event: Event) {
      if (!menu?.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        toggleRef.current?.focus({ preventScroll: true });
      }
      const current = items.indexOf(document.activeElement as HTMLElement);
      const next = event.key === "ArrowDown" ? (current + 1) % items.length
        : event.key === "ArrowUp" ? (current - 1 + items.length) % items.length
          : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : null;
      if (next !== null) {
        event.preventDefault();
        items[next]?.focus();
      }
    }
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("focusin", closeOutside);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("focusin", closeOutside);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={menuRef} className="relative">
      <button ref={toggleRef} type="button" aria-label="Open settings menu" title="Menu"
        aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} className={rail ? "rail-menu-action pressable" : "app-header-action pressable"}>
        <svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M3.5 8.5h17M3.5 15.5h17" />
        </svg>
        {rail && <span>More</span>}
      </button>
      {open && (
        <div role="menu" aria-label="InTouch" className={`app-header-menu glass-surface menu-enter absolute ${rail ? "bottom-full left-0 mb-1 origin-bottom-left" : "right-0 top-full mt-1 origin-top-right"}`}>
          {onMusic && (
            <button type="button" role="menuitem" onClick={() => { setOpen(false); onMusic(); }}>
              <MusicIcon />
              Music
            </button>
          )}
          {menuGroups.map((group) => (
            <div key={group[0][0]} role="group">
              {group.map(([to, label, icon]) => (
                <Link key={to} to={to} role="menuitem" onClick={() => setOpen(false)}>
                  <MenuIcon path={icon} />
                  {label}
                </Link>
              ))}
            </div>
          ))}
          <button type="button" role="menuitem" onClick={() => { setOpen(false); void logout().then(() => navigate("/login", { replace: true })); }} className="text-red-600">
            <MenuIcon path="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M15 8l4 4-4 4M19 12H9" />
            Log out
          </button>
        </div>
      )}
    </div>
  );
}

export default function PageHeader({
  title,
  titleAction,
  showSearch = true,
  leading,
  tools,
  onMusic,
}: {
  title: string;
  titleAction?: ReactNode;
  showSearch?: boolean;
  leading?: ReactNode;
  tools?: ReactNode;
  onMusic?: () => void;
}) {
  const { user } = useAuth();

  return (
    <header className="app-page-header relative z-50 min-w-0" data-feed={leading ? "" : undefined}>
      {leading ? <span className="page-brand"><BrandMark /></span> : (
        <div className="page-heading-group">
          <h1 className="page-title">{title}</h1>
          {titleAction}
        </div>
      )}
      <div className="app-header-actions">
        {showSearch && (
          <Link to="/people" aria-label="Search friends" title="Search friends" className="app-header-action pressable">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" width="24" height="24" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <circle cx="10.6" cy="10.6" r="7.3" />
              <path d="m16.1 16.1 4.7 4.7" />
            </svg>
          </Link>
        )}
        {user && (
          <Link to={`/u/${user.username}`} aria-label={`Your profile: @${user.username}`} title={`Your profile: @${user.username}`}
            className="app-header-action pressable">
            <Avatar avatarKey={user.avatarKey} username={user.username} size={29} />
          </Link>
        )}
        <HeaderMenu onMusic={onMusic} />
      </div>
      {leading && <div className="feed-masthead">{leading}{tools}</div>}
    </header>
  );
}
