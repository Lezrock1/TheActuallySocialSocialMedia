import { useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { FeedPost } from "@app/shared";
import { useAuth } from "../auth/AuthContext.js";
import { apiFetch } from "../lib/api.js";
import { audienceBody, PUBLIC_AUDIENCE } from "../lib/circles.js";
import type { Audience } from "../lib/circles.js";
import { mediaUrl, uploadMediaWithInfo } from "../lib/upload.js";
import AudiencePicker from "./AudiencePicker.js";
import Avatar from "./Avatar.js";
import MentionTextarea from "./MentionTextarea.js";
import MusicIcon from "./music/MusicIcon.js";
import Sheet from "./Sheet.js";

const MAX_VIDEO_UPLOAD_BYTES = 50 * 1024 * 1024;

function formatMegabytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Keep the draft in this component while the sheet is closed. Typing does not re-render the feed.
export default function PostComposer({ onPublished, onMusic, musicOpen, prompt }: {
  prompt?: string;
  onPublished: (post: FeedPost) => void;
  onMusic?: () => void;
  musicOpen?: boolean;
}) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [imageKey, setImageKey] = useState<string | null>(null);
  const [mediaType, setMediaType] = useState<"image" | "video">("image");
  const [mediaUploading, setMediaUploading] = useState(false);
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);
  const [audience, setAudience] = useState<Audience>(PUBLIC_AUDIENCE);
  const [posting, setPosting] = useState(false);
  const [pollEnabled, setPollEnabled] = useState(false);
  const [pollQuestion, setPollQuestion] = useState("");
  const [pollOptions, setPollOptions] = useState(["", ""]);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [postSendError, setPostSendError] = useState<string | null>(null);
  const formId = useId();
  const questionRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const canPost = !!text.trim() || !!imageKey || pollEnabled;

  useLayoutEffect(() => {
    const field = textareaRef.current;
    if (!open || !field) return;
    field.style.height = "";
    if (text) field.style.height = Math.min(field.scrollHeight, 200) + "px";
  }, [open, text, pollEnabled, imageKey]);

  // A landscape keyboard can leave less space than the byline and the text field.
  // Keep the focused control visible without scrolling the page behind the editor.
  useLayoutEffect(() => {
    const body = textareaRef.current?.closest<HTMLElement>(".sheet-body");
    if (!open || !body) return;
    function revealInput() {
      const field = document.activeElement;
      if (!body || !(field instanceof HTMLElement) || !body.contains(field)) return;
      const area = body.getBoundingClientRect();
      const bounds = field.getBoundingClientRect();
      if (bounds.bottom > area.bottom) body.scrollTop += bounds.bottom - area.bottom;
      else if (bounds.top < area.top) body.scrollTop -= area.top - bounds.top;
    }
    const observer = new ResizeObserver(revealInput);
    observer.observe(body);
    body.addEventListener("focusin", revealInput);
    return () => {
      observer.disconnect();
      body.removeEventListener("focusin", revealInput);
    };
  }, [open]);

  async function submitPostDraft() {
    if (!canPost || mediaUploading || submitting.current) return;
    const normalizedOptions = pollOptions.map((option) => option.trim()).filter(Boolean);
    if (pollEnabled && (!pollQuestion.trim() || normalizedOptions.length < 2)) {
      setComposerError("Add a poll question and at least two answers.");
      return;
    }
    if (pollEnabled && new Set(normalizedOptions.map((option) => option.toLocaleLowerCase())).size !== normalizedOptions.length) {
      setComposerError("Poll answers must be different.");
      return;
    }
    setComposerError(null);
    setPostSendError(null);
    submitting.current = true;
    setPosting(true);
    try {
      const created = await apiFetch<{ post: FeedPost }>("/posts", {
        method: "POST",
        body: JSON.stringify({
          text: text || undefined,
          imageKey: imageKey ?? undefined,
          mediaType: imageKey ? mediaType : undefined,
          ...audienceBody(audience),
          poll: pollEnabled ? { question: pollQuestion.trim(), options: normalizedOptions } : undefined,
        }),
      });
      onPublished(created.post);
      setOpen(false);
      setText("");
      setImageKey(null);
      setMediaType("image");
      setMediaNotice(null);
      setAudience(PUBLIC_AUDIENCE);
      setPollEnabled(false);
      setPollQuestion("");
      setPollOptions(["", ""]);
      setPostSendError(null);
    } catch (error) {
      setPostSendError(error instanceof Error ? error.message : "Could not publish your post.");
    } finally {
      submitting.current = false;
      setPosting(false);
    }
  }

  async function onSelectImage(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setComposerError(null);
    setMediaUploading(true);
    setMediaNotice(file.type.startsWith("video/") && file.size > MAX_VIDEO_UPLOAD_BYTES
      ? `Compressing ${formatMegabytes(file.size)} video for upload…`
      : null);
    try {
      const upload = await uploadMediaWithInfo(file);
      setImageKey(upload.key);
      setMediaType(file.type.startsWith("video/") ? "video" : "image");
      setMediaNotice(upload.compressed
        ? `Video reduced from ${formatMegabytes(upload.originalSize)} to ${formatMegabytes(upload.storedSize)} to fit the 50 MB limit.`
        : null);
    } catch (error) {
      setComposerError(error instanceof Error ? error.message : "Media upload failed.");
      setMediaNotice(null);
    } finally {
      setMediaUploading(false);
    }
  }

  return (
    <>
      <button type="button" aria-label={prompt || "Write a post"} title={canPost ? "Continue draft" : "Write a post"}
        className={prompt ? "empty-action pressable" : "friends-quick-tool pressable"} aria-expanded={open} aria-haspopup="dialog"
        data-marked={canPost || mediaUploading} onClick={() => {
          // Keep the focus inside the initiating tap on iOS so the keyboard opens with the sheet.
          flushSync(() => setOpen(true));
        }}>
        {prompt || <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" width="23" height="23" stroke="currentColor"
          strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
          <rect x="2.75" y="2.75" width="18.5" height="18.5" rx="5.4" />
          <path d="M12 7.8v8.4m-4.2-4.2h8.4" />
        </svg>}
        {canPost && <span className="sr-only">Draft available</span>}
      </button>
      <Sheet open={open} title="New post" onClose={() => setOpen(false)} initialFocus={textareaRef}
        tall className="new-post-sheet"
        footer={(
          <fieldset disabled={posting} className="composer-tools">
            <button type="button" aria-pressed={pollEnabled} aria-label={pollEnabled ? "Remove poll" : "Add poll"}
              title={pollEnabled ? "Remove poll" : "Add poll"} className="friends-quick-tool pressable"
              onClick={() => {
                flushSync(() => { setPollEnabled(!pollEnabled); setComposerError(null); });
                const next = pollEnabled ? textareaRef.current : questionRef.current;
                next?.focus({ preventScroll: true });
                next?.scrollIntoView({ block: "nearest" });
              }}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" width="22" height="22" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M4 5h.2M4 12h.2M4 19h.2" strokeWidth="3" />
                <path d="M9 5h9M9 12h12M9 19h6" />
              </svg>
            </button>
            <button type="button" onClick={() => fileInputRef.current?.click()} disabled={mediaUploading}
              aria-label={imageKey ? "Change photo or video" : "Add photo or video"}
              title={imageKey ? "Change photo or video" : "Add photo or video"} className="friends-quick-tool pressable">
              {mediaUploading ? (
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
              ) : (
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-[22px] w-[22px]" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3.5" y="4.5" width="17" height="15" rx="3.5" />
                  <circle cx="9" cy="10" r="1.6" />
                  <path d="m4 17 5-4.5 3.5 3L15.5 13 20 17" />
                </svg>
              )}
            </button>
            {onMusic && <button type="button" aria-label="Open music" title="Music" aria-haspopup="dialog" aria-expanded={musicOpen}
              onClick={onMusic} className="friends-quick-tool pressable">
              <MusicIcon />
            </button>}
            <button type="submit" form={formId} disabled={posting || mediaUploading || !canPost} className="publish-post pressable">
              {posting ? "Posting…" : postSendError ? "Retry" : "Post"}
            </button>
          </fieldset>
        )}
      >
        <form id={formId} onSubmit={(event) => { event.preventDefault(); void submitPostDraft(); }} aria-busy={posting}>
          <fieldset className="grid min-w-0 gap-3" disabled={posting}>
            <div className="composer-byline">
              {user && <Avatar username={user.username} avatarKey={user.avatarKey} size={40} />}
              <span className="min-w-0 flex-1">
                <strong className="block truncate">{user?.displayName || user?.username}</strong>
                <span className="block truncate text-[13px] text-gray-500">@{user?.username}</span>
              </span>
              <AudiencePicker value={audience} onChange={setAudience} showHint={false} compact className="post-audience" />
            </div>
            <MentionTextarea
              ref={textareaRef}
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="What’s on your mind?"
              aria-label="Write a post"
              className="friends-compose-input w-full resize-none border-0 bg-transparent py-1 text-[17px] leading-6 focus:outline-none"
              rows={imageKey || pollEnabled ? 2 : 4}
            />
            {imageKey && (
              <div className="relative">
                {mediaType === "video"
                  ? <video src={mediaUrl(imageKey)} controls playsInline preload="metadata" className="max-h-64 w-full rounded-xl bg-black" />
                  : <img src={mediaUrl(imageKey)} alt="Post preview" className="max-h-60 w-full rounded-xl object-contain" />}
                <button type="button" aria-label="Remove attachment" disabled={mediaUploading}
                  onClick={() => { setImageKey(null); setMediaNotice(null); }}
                  className="glass-media-control pressable absolute right-2 top-2 h-11 w-11 rounded-full text-xl">×</button>
              </div>
            )}
            {mediaNotice && <p role="status" className="text-sm text-blue-700">{mediaNotice}</p>}
            {pollEnabled && (
              <div className="post-poll">
                <input
                  ref={questionRef}
                  aria-label="Poll question"
                  value={pollQuestion}
                  onChange={(event) => setPollQuestion(event.target.value)}
                  placeholder="Ask a question..."
                  maxLength={180}
                  className="post-poll-question"
                />
                {pollOptions.map((option, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <input
                      value={option}
                      onChange={(event) => setPollOptions((current) => current.map((value, optionIndex) => optionIndex === index ? event.target.value : value))}
                      placeholder={`Answer ${index + 1}`}
                      maxLength={80}
                      aria-label={`Answer ${index + 1}`}
                      className="min-w-0 flex-1"
                    />
                    {pollOptions.length > 2 && (
                      <button
                        type="button"
                        onClick={() => setPollOptions((current) => current.filter((_, optionIndex) => optionIndex !== index))}
                        aria-label={`Remove answer ${index + 1}`}
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg text-gray-500 hover:bg-gray-100"
                      >
                        ×
                      </button>
                    )}
                  </div>
                ))}
                {pollOptions.length < 4 && (
                  <button
                    type="button"
                    onClick={() => setPollOptions((current) => [...current, ""])}
                    className="post-poll-add pressable"
                  >
                    + Add answer
                  </button>
                )}
              </div>
            )}
            {composerError && <p role="alert" className="text-sm text-red-600">{composerError}</p>}
            {postSendError && <p role="alert" className="text-sm text-red-600">{postSendError}</p>}
            <input ref={fileInputRef} type="file" accept="image/*,video/mp4,video/webm,video/quicktime"
              disabled={mediaUploading} className="hidden" onChange={(event) => void onSelectImage(event)} />
          </fieldset>
        </form>
      </Sheet>
    </>
  );
}
