import { useId, useState } from "react";
import { audienceToValue, useCircles, valueToAudience } from "../lib/circles.js";
import type { Audience } from "../lib/circles.js";
import CircleMemberManagerSheet from "./CircleMemberManagerSheet.js";

export default function AudiencePicker({
  value,
  onChange,
  className = "",
  tone = "light",
  showManageLink = true,
  showHint = true,
  compact = false,
  stacked = false,
}: {
  value: Audience;
  onChange: (audience: Audience) => void;
  className?: string;
  tone?: "light" | "dark";
  showManageLink?: boolean;
  showHint?: boolean;
  compact?: boolean;
  stacked?: boolean;
}) {
  const pickerId = useId();
  const { data } = useCircles();
  const [manageOpen, setManageOpen] = useState(false);
  const circles = data?.circles ?? [];
  const selected = audienceToValue(value);
  const selectedCircle = value.visibility === "circle"
    ? circles.find((circle) => circle.id === value.circleId)
    : undefined;
  const known = selected === "public" || selected === "close_friends" || circles.some((circle) => `circle:${circle.id}` === selected);

  return (
    <div className={`flex min-w-0 ${stacked ? "relative flex-col items-start" : "flex-wrap items-center gap-2"} ${className}`}>
      <label className="sr-only" htmlFor={pickerId}>Who can see this</label>
      {compact && <span className="audience-value" aria-hidden="true">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
          {selected === "public" ? <>
            <circle cx="12" cy="12" r="9.5" /><ellipse cx="12" cy="12" rx="4" ry="9.5" />
            <path d="M2.5 12h19" />
          </> : <>
            <circle cx="9" cy="8" r="3.7" /><path d="M2 20a7 6 0 0 1 14 0M16 5a3.5 3.5 0 0 1 0 6.7M17.5 14.4A6 6 0 0 1 22 20" />
          </>}
        </svg>
        <span className="truncate">{selected === "public" ? "Public" : selected === "close_friends" ? "Close friends" : selectedCircle?.name ?? "Circle"}</span>
        <svg width="14" height="14" fill="none" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.8"
          strokeLinecap="round" strokeLinejoin="round"><path d="m3.5 6 4.5 4.5L12.5 6" /></svg>
      </span>}
      <select
        id={pickerId}
        value={known ? selected : "public"}
        onChange={(event) => {
          if (event.target.value === "manage") {
            setManageOpen(true);
            return;
          }
          onChange(valueToAudience(event.target.value));
        }}
        className={`min-w-0 max-w-full rounded-xl border px-3 py-1.5 text-sm font-medium focus:outline-none focus:ring-4 ${
          tone === "dark"
            ? "border-white/30 bg-black/40 text-white focus:ring-white/20"
            : "border-gray-200 bg-white text-gray-800 focus:border-[#007AFF] focus:ring-[#007AFF]/10"
        }`}
      >
        <option value="public">Public</option>
        <option value="close_friends">Close friends</option>
        {circles.length > 0 && (
          <optgroup label="Your circles">
            {circles.map((circle) => (
              <option key={circle.id} value={`circle:${circle.id}`}>
                {circle.name} ({circle.memberCount})
              </option>
            ))}
          </optgroup>
        )}
        {compact && showManageLink && <option value="manage">Manage circles…</option>}
      </select>
      {showManageLink && !compact && (
          <button
            type="button"
            onClick={() => setManageOpen(true)}
            className={`shrink-0 text-xs font-medium hover:underline ${stacked ? "absolute left-1 top-full mt-1 leading-4" : ""} ${tone === "dark" ? "text-white/80" : "text-blue-600"}`}
          >
            Manage
          </button>
      )}
        <CircleMemberManagerSheet open={manageOpen} onClose={() => setManageOpen(false)} />
        {showHint && <span className={`w-full text-[10px] leading-4 ${tone === "dark" ? "text-white/55" : "text-gray-500"}`} aria-live="polite">
          {selectedCircle
            ? `${selectedCircle.memberCount} members + you can see this.`
            : value.visibility === "close_friends"
              ? "Only your Close Friends can see this share."
              : "Anyone can see this share."}
        </span>}
    </div>
  );
}
