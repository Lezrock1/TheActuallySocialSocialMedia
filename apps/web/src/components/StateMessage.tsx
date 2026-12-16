import type { ReactNode } from "react";
import { btnSecondary } from "../lib/ui.js";

const illustrations = {
  alerts: "M32 17a6 6 0 0 1 12 0c0 3 1 4 2 6H30c1-2 2-3 2-6m4 9q2 2 4 0M28 13l-2-2m24 0-2 2",
  people: "M33 15a4 4 0 1 0 8 0 4 4 0 1 0-8 0m-4 12a8 6 0 0 1 16 0M45 12a4 4 0 0 1 0 7m2 3q4 1 4 5",
  circles: "M28 19a7 7 0 1 0 14 0 7 7 0 1 0-14 0m9 0a7 7 0 1 0 14 0 7 7 0 1 0-14 0",
  search: "M29 17.5a7.5 7.5 0 1 0 15 0 7.5 7.5 0 1 0-15 0M42 23l6 6",
  tag: "M36 10l-4 18m13-18-4 18M30 16h18m-20 6h18",
  posts: "M30 12h16v16H30Zm4 5h8m-8 5h5",
  messages: "M28 19c0-5 4-9 10-9s10 4 10 9-4 9-10 9q-3 0-5-1l-5 2 1.5-5Q28 22 28 19Zm6 0h.1m3.9 0h.1m3.9 0h.1",
  snaps: "M28 15h5l2-4h7l2 4h5v12H28Zm6 5a4.5 4.5 0 1 0 9 0 4.5 4.5 0 1 0-9 0",
};

export function EmptyState({ icon, children, hint, action }: {
  icon?: keyof typeof illustrations;
  children: ReactNode;
  hint?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state content-enter">
      {icon && (
        <svg aria-hidden="true" viewBox="0 0 76 40" width="76" height="40" fill="none" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round">
          <path stroke="var(--story-unseen)" d="M22 30a12.5 12.5 0 1 1 0-21" />
          <path stroke="var(--story-link)" d="M54 10a12.5 12.5 0 1 1 0 21" />
          <path stroke="currentColor" d={illustrations[icon]} />
        </svg>
      )}
      <p className="empty-title">{children}</p>
      {hint && <p className="empty-hint">{hint}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ children, onRetry }: { children: ReactNode; onRetry?: () => void }) {
  return (
    <div role="alert" className="content-enter flex flex-col items-center gap-3 px-4 py-8 text-center">
      <p className="text-sm text-red-600">{children}</p>
      {onRetry && <button type="button" onClick={onRetry} className={btnSecondary}>Retry</button>}
    </div>
  );
}
