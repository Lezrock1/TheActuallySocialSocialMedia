import type { ReactNode } from "react";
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
  return (
    <main className="app-content app-page">
      <PageHeader title={title} />
      <NavBar />
      <nav aria-label="Settings sections" className="list-filters settings-sections">
        {sections.map(([path, label]) => (
          <NavLink key={path} to={`/settings/${path}`} end className="list-filter pressable">
            {label}
          </NavLink>
        ))}
      </nav>
      <div className="settings-stack">{children}</div>
    </main>
  );
}
