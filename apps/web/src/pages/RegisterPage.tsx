import LegalLinks from "../components/LegalLinks.js";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useLocation, useNavigate, Link } from "react-router-dom";
import type { InvitationPreview } from "@app/shared";
import { useAuth, ApiError } from "../auth/AuthContext.js";
import { apiFetch } from "../lib/api.js";
import { input, btnPrimary } from "../lib/ui.js";
import AuthFrame from "../components/AuthFrame.js";
import PasswordField from "../components/PasswordField.js";

export default function RegisterPage() {
  const { register, bootError } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [inviteCode, setInviteCode] = useState(
    () => new URLSearchParams(location.hash.slice(1)).get("invite") || new URLSearchParams(location.search).get("invite") || undefined
  );
  const submitting = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [inviteProblem, setInviteProblem] = useState<string | null>(null);

  useEffect(() => {
    setPreview(null);
    setInviteProblem(null);
    if (!inviteCode) return;
    const controller = new AbortController();
    apiFetch<InvitationPreview>("/invitations/preview", {
      method: "POST",
      body: JSON.stringify({ code: inviteCode }),
      signal: controller.signal,
    }).then(setPreview).catch((err: unknown) => {
      if (controller.signal.aborted) return;
      if (err instanceof ApiError && err.status < 500 && err.status !== 429) setInviteProblem(err.message);
    });
    return () => controller.abort();
  }, [inviteCode]);

  const inviterName = preview?.inviter ? preview.inviter.displayName || `@${preview.inviter.username}` : null;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setError(null);
    try {
      await register(email, username, password, inviteCode);
      navigate(preview?.group ? "/dms" : "/");
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Could not create your account. Try again."
      );
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return (
    <AuthFrame title="Sign up">
      {bootError && (
        <p role="alert" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          Server connection issue detected. You can still try signing up, or retry shortly.
        </p>
      )}
      <form onSubmit={onSubmit} aria-busy={pending} className="auth-form">
        <label className="auth-field">
          <span>Email</span>
          <input
            type="email"
            autoComplete="email" name="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={input}
            required
          />
        </label>
        <label className="auth-field">
          <span>Username</span>
          <input
            type="text"
            autoComplete="username" name="username" autoCapitalize="none" spellCheck={false}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className={input}
            required
          />
        </label>
        <div className="auth-field">
          <label htmlFor="signup-password">Password</label>
          <PasswordField
            id="signup-password"
            autoComplete="new-password" name="password" minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            aria-describedby="signup-password-hint"
          />
          <span id="signup-password-hint" className="text-xs font-normal text-gray-500">At least 8 characters</span>
        </div>
        {inviteCode && (
          <div className="flex flex-wrap items-center justify-between gap-x-2 text-sm text-gray-600">
            <span role="status" className={inviteProblem ? "text-red-600" : undefined}>
              {inviteProblem
                ? inviteProblem
                : preview?.group
                  ? preview.group.full
                    ? "This group is full."
                    : `${inviterName ?? "A friend"} invited you to “${preview.group.name ?? "a group chat"}”`
                  : inviterName
                    ? `${inviterName} invited you`
                    : "Signing up with an invitation"}
            </span>
            <button type="button" disabled={pending} className="min-h-11 font-medium underline disabled:opacity-50" onClick={() => {
              setInviteCode(undefined);
              setError(null);
              const nextSearch = new URLSearchParams(location.search);
              nextSearch.delete("invite");
              navigate({ pathname: location.pathname, search: nextSearch.toString() }, { replace: true });
            }}>Continue without it</button>
          </div>
        )}
        <label className="flex items-start gap-2 text-sm text-gray-700">
          <input type="checkbox" required className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent-action)]" />
          <span>I am at least 16 years old and accept the <Link className="underline" to="/community" target="_blank" rel="noopener">community rules</Link>.</span>
        </label>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <button type="submit" disabled={pending} className={btnPrimary}>
          {pending ? "Creating account…" : error ? "Try again" : "Create account"}
        </button>
      </form>
      <p className="auth-switch">
        Already have an account?{" "}
        <Link to="/login" className="font-semibold text-[color:var(--glass-accent-text)] hover:underline">
          Log in
        </Link>
      </p>
      <LegalLinks />
    </AuthFrame>
  );
}
