import { useRef, useState } from "react";
import type { FeedPost } from "@app/shared";
import { useAuth } from "../auth/AuthContext.js";
import { apiFetch } from "../lib/api.js";
import { audienceBody, PUBLIC_AUDIENCE } from "../lib/circles.js";
import type { Audience } from "../lib/circles.js";
import { input, btnPrimary } from "../lib/ui.js";
import { mediaUrl, uploadMediaWithInfo } from "../lib/upload.js";
import AudiencePicker from "./AudiencePicker.js";
import Avatar from "./Avatar.js";
import MentionTextarea from "./MentionTextarea.js";
import { MusicIcon } from "./music/MusicControls.js";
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
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const canPost = !!text.trim() || !!imageKey || pollEnabled;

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
        data-marked={canPost || mediaUploading} onClick={() => setOpen(true)}>
        {prompt || <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" width="23" height="23" stroke="currentColor"
          strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
          <rect x="2.75" y="2.75" width="18.5" height="18.5" rx="5.4" />
          <path d="M12 7.8v8.4m-4.2-4.2h8.4" />
        </svg>}
        {canPost && <span className="sr-only">Draft available</span>}
      </button>
      <Sheet open={open} title="New post" onClose={() => setOpen(false)} initialFocus={textareaRef}>
        <form onSubmit={(event) => { event.preventDefault(); void submitPostDraft(); }} aria-busy={posting}>
          <fieldset className="grid min-w-0 gap-3" disabled={posting}>
            <div className="composer-byline flex min-w-0 items-center gap-2">
              {user && <Avatar username={user.username} avatarKey={user.avatarKey} size={36} />}
              <span className="min-w-0 flex-1 truncate text-sm font-semibold" title={`@${user?.username}`}>@{user?.username}</span>
              <AudiencePicker value={audience} onChange={setAudience} showHint={false} className="composer-audience" />
            </div>
            <MentionTextarea
              ref={textareaRef}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                event.target.style.height = "auto";
                event.target.style.height = `${Math.min(event.target.scrollHeight, 200)}px`;
              }}
              placeholder="What’s on your mind?"
              aria-label="Write a post"
              className="friends-compose-input w-full resize-none border-0 bg-transparent py-1 text-[17px] leading-6 focus:outline-none"
              rows={4}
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
              <div className="flex flex-col gap-2 rounded-lg border border-gray-200 p-3">
                <input
                  value={pollQuestion}
                  onChange={(event) => setPollQuestion(event.target.value)}
                  placeholder="Ask a question..."
                  maxLength={180}
                  className={input}
                />
                {pollOptions.map((option, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <input
                      value={option}
                      onChange={(event) => setPollOptions((current) => current.map((value, optionIndex) => optionIndex === index ? event.target.value : value))}
                      placeholder={`Answer ${index + 1}`}
                      maxLength={80}
                      className={`${input} min-w-0 flex-1`}
                    />
                    {pollOptions.length > 2 && (
                      <button
                        type="button"
                        onClick={() => setPollOptions((current) => current.filter((_, optionIndex) => optionIndex !== index))}
                        aria-label={`Remove answer ${index + 1}`}
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-lg text-gray-500 hover:bg-gray-100"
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
                    className="self-start text-xs font-semibold text-blue-700 hover:underline"
                  >
                    + Add answer
                  </button>
                )}
              </div>
            )}
            {composerError && <p role="alert" className="text-sm text-red-600">{composerError}</p>}
            {postSendError && <p role="alert" className="text-sm text-red-600">{postSendError}</p>}
            <div className="composer-tools flex min-w-0 items-center gap-1 pt-2">
              <button type="button" aria-pressed={pollEnabled} aria-label={pollEnabled ? "Remove poll" : "Add poll"}
                title={pollEnabled ? "Remove poll" : "Add poll"} className="friends-quick-tool pressable"
                onClick={() => { setPollEnabled(!pollEnabled); setComposerError(null); }}>
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" width="22" height="22" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M5 20V10M12 20V4M19 20v-7" />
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
              <button type="submit" disabled={posting || mediaUploading || !canPost} className={`${btnPrimary} ml-auto min-w-20`}>
                {posting ? "Posting…" : postSendError ? "Retry" : "Post"}
              </button>
            </div>
            <input ref={fileInputRef} type="file" accept="image/*,video/mp4,video/webm,video/quicktime"
              disabled={mediaUploading} className="hidden" onChange={(event) => void onSelectImage(event)} />
          </fieldset>
        </form>
      </Sheet>
    </>
  );
}
