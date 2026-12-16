import { useState, type ComponentPropsWithoutRef } from "react";
import { input } from "../lib/ui.js";

export default function PasswordField(props: Omit<ComponentPropsWithoutRef<"input">, "type">) {
  const [visible, setVisible] = useState(false);
  return (
    <span className="password-field">
      <input {...props} type={visible ? "text" : "password"} className={input}
        spellCheck={false} autoCorrect="off" autoCapitalize="none" />
      <button type="button" className="pressable" aria-label={visible ? "Hide password" : "Show password"}
        aria-controls={props.id} onMouseDown={(event) => event.preventDefault()} onClick={() => setVisible(!visible)}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" width="21" height="21" stroke="currentColor"
          strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
          {visible && <path d="M3 3l18 18" />}
        </svg>
      </button>
    </span>
  );
}
