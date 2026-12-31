import LegalLinks from "../components/LegalLinks.js";
import { useState } from "react";
import type { FormEvent } from "react";
import { useLocation, useNavigate, Link } from "react-router-dom";
import { useAuth, ApiError } from "../auth/AuthContext.js";
import { input, btnPrimary } from "../lib/ui.js";
import AuthFrame from "../components/AuthFrame.js";
import PasswordField from "../components/PasswordField.js";

export default function LoginPage() {
  const { login, bootError } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const accountDeletionState = location.state as {
    accountDeleted?: boolean;
    localCleanupWarning?: boolean;
    returnTo?: unknown;
  } | null;
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    const trimmedIdentifier = identifier.trim();
    if (!trimmedIdentifier || !password) {
      setError("Enter your email or username and password.");
      return;
    }
    setSubmitting(true);
    try {
      await login(trimmedIdentifier, password);
      const next = new URLSearchParams(location.search).get("next");
      const returnTo = typeof accountDeletionState?.returnTo === "string" && accountDeletionState.returnTo.startsWith("/join#")
        ? accountDeletionState.returnTo
        : null;
      navigate(returnTo ?? (next === "delete-account" ? "/settings/account#delete-account" : "/"), { replace: true });
    } catch (err) {
      setError(err instanceof ApiError
        ? err.message
        : "Could not reach the server. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthFrame title="Log in">
      {bootError && (
        <p role="alert" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
          Server connection issue detected. You can still try signing in, or retry shortly.
        </p>
      )}
      {accountDeletionState?.accountDeleted && (
        <div role="status" className="mb-4 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">
          <p>Your account and its server data have been deleted.</p>
          {accountDeletionState.localCleanupWarning && (
            <p className="mt-1 text-xs">This browser could not remove its local encryption key. Clear this site’s data in your browser settings to remove it.</p>
          )}
        </div>
      )}
      <form onSubmit={onSubmit} noValidate className="auth-form">
        <label className="auth-field">
          <span>Email or username</span>
          <input
            type="text"
            name="identifier"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            className={input}
          />
        </label>
        <div className="auth-field">
          <label htmlFor="login-password">Password</label>
          <PasswordField id="login-password" name="password" autoComplete="current-password"
            value={password} onChange={(event) => setPassword(event.target.value)} />
        </div>
        <Link to="/reset-password" className="auth-recovery">Forgot password?</Link>
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <button type="submit" disabled={submitting} className={`${btnPrimary} disabled:opacity-60`}>
          {submitting ? "Logging in…" : "Log in"}
        </button>
      </form>
      <p className="auth-switch">
        Don't have an account?{" "}
        <Link to="/register" className="font-semibold text-[color:var(--glass-accent-text)] hover:underline">
          Sign up
        </Link>
      </p>
      <LegalLinks />
    </AuthFrame>
  );
}
