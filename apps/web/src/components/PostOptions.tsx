import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import Sheet from "./Sheet.js";

export default function PostOptions({ postId, expanded, onToggleTools, options }: {
  postId?: string;
  expanded: boolean;
  onToggleTools: () => void;
  options?: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" aria-label="Post options" title="Post options" className="feed-card-action pressable"
        aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
          <circle cx="4.5" cy="12" r="1.85" /><circle cx="12" cy="12" r="1.85" /><circle cx="19.5" cy="12" r="1.85" />
        </svg>
      </button>
      <Sheet open={open} title="Post options" onClose={() => setOpen(false)}>
        <div className="post-options">
          {postId && <Link to={`/post/${postId}`} onClick={() => setOpen(false)}>
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M14 4h6v6m0-6L9 15M9 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" /></svg>
            Open post
          </Link>}
          <button type="button" onClick={() => { setOpen(false); onToggleTools(); }}>
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 6h16M4 12h10M4 18h6m4 0h6m-3-3v6" /></svg>
            {expanded ? "Hide AI Tools" : "AI Tools"}
          </button>
          {options?.(() => setOpen(false))}
        </div>
      </Sheet>
    </>
  );
}
