import { useState } from "react";
import type { ComponentProps } from "react";
import CommentsSection from "./CommentsSection.js";
import Sheet from "./Sheet.js";

export default function FeedPostComments(props: Omit<ComponentProps<typeof CommentsSection>, "inSheet">) {
  const [open, setOpen] = useState(false);
  const { commentCount } = props;
  return (
    <>
      <button
        type="button"
        className="feed-card-action pressable"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={commentCount > 0 ? `Comments, ${commentCount}` : "Comments"}
        onClick={() => setOpen(true)}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-[18px] w-[18px] shrink-0">
          <path d="M20.5 11.6a8.5 8.5 0 0 1-8.5 8.5 9.2 9.2 0 0 1-3.9-.9l-4.6 1.3 1.3-4.4a8.5 8.5 0 1 1 15.7-4.5Z" />
        </svg>
        {commentCount > 0 ? commentCount : <span className="feed-comment-label">Comment</span>}
      </button>
      <Sheet open={open} title="Comments" onClose={() => setOpen(false)}>
        <CommentsSection {...props} inSheet />
      </Sheet>
    </>
  );
}
