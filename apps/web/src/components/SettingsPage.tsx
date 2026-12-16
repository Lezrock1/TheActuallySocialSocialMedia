import { useLayoutEffect, useRef, type ReactNode } from "react";
import { NavLink } from "react-router-dom";
import NavBar from "./NavBar.js";
import PageHeader from "./PageHeader.js";

const sections = [
  ["account", "Account"],
  ["appearance", "Appearance"],
  ["notifications", "Notifications"],
  ["security", "Security"],
  ["ai", "AI Tools"],
  ["reports", "Reports"],
] as const;

export default function SettingsPage({ title, children }: { title: string; children: ReactNode }) {
  const sectionsRef = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const row = sectionsRef.current;
    const active = row?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!row || !active) return;
    function centerSelection() {
      if (row && active) row.scrollLeft = active.offsetLeft - (row.clientWidth - active.offsetWidth) / 2;
    }
    const updateEdges = () => {
      row.parentElement?.toggleAttribute("data-before", row.scrollLeft > 1);
      row.parentElement?.toggleAttribute("data-after", row.scrollWidth > row.scrollLeft + row.clientWidth + 1);
    };
    const observer = new ResizeObserver(() => {
      centerSelection();
      updateEdges();
    });
    observer.observe(row);
    observer.observe(active);
    centerSelection();
    updateEdges();
    row.addEventListener("scroll", updateEdges, { passive: true });
    return () => {
      row.removeEventListener("scroll", updateEdges);
      observer.disconnect();
    };
  }, [title]);

  function revealSections(direction: number) {
    const row = sectionsRef.current;
    if (row) row.scrollBy({ left: direction * row.clientWidth * 0.65,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }

  return (
    <main className="app-content app-page">
      <PageHeader title={title} />
      <NavBar />
      <div className="settings-navigation">
        <nav ref={sectionsRef} aria-label="Settings sections" className="settings-sections">
          {sections.map(([path, label]) => (
            <NavLink key={path} to={`/settings/${path}`} end className="pressable">
              {label}
            </NavLink>
          ))}
        </nav>
        {([-1, 1] as const).map((direction) => (
          <button type="button" key={direction} aria-label={direction === 1 ? "Show more settings" : "Show previous settings"}
            onClick={() => revealSections(direction)}>
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              width="19" height="19" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2">
              <path d="m9 5 7 7-7 7" />
            </svg>
          </button>
        ))}
      </div>
      <div className="settings-stack">{children}</div>
    </main>
  );
}
