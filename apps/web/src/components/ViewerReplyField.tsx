import type { Ref } from "react";

export default function ViewerReplyField({
  label, placeholder = label, value, busy, inputRef, onChange, onFocusChange,
}: {
  label: string;
  placeholder?: string;
  value: string;
  busy: boolean;
  inputRef?: Ref<HTMLInputElement>;
  onChange: (text: string) => void;
  onFocusChange: (focused: boolean) => void;
}) {
  return (
    <div className="viewer-reply-field">
      <input
        ref={inputRef}
        value={value}
        readOnly={busy}
        onFocus={() => onFocusChange(true)}
        onBlur={() => onFocusChange(false)}
        onChange={(event) => onChange(event.target.value)}
        aria-label={label}
        enterKeyHint="send"
        placeholder={placeholder}
        maxLength={4000}
      />
      {(value.trim() || busy) && (
        <button type="submit" className="pressable" aria-label="Reply" disabled={busy} aria-busy={busy}>
          <span>{busy ? "…" : "Reply"}</span>
        </button>
      )}
    </div>
  );
}
