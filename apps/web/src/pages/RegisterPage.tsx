import LegalLinks from "../components/LegalLinks.js";
import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { useLocation, useNavigate, Link } from "react-router-dom";
import { useAuth, ApiError } from "../auth/AuthContext.js";
import { card, input, btnPrimary } from "../lib/ui.js";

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

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setError(null);
    try {
      await register(email, username, password, inviteCode);
      navigate("/");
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
    <div className="flex min-h-screen items-center justify-center px-4">
      <div className={`${card} w-full max-w-sm`}>
        <h1 className="mb-6 text-xl font-semibold">Sign up</h1>
        {bootError && (
          <p role="alert" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
            Server connection issue detected. You can still try signing up, or retry shortly.
          </p>
        )}
        <form onSubmit={onSubmit} aria-busy={pending} className="flex flex-col gap-3">
          <input
            type="email"
            placeholder="Email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={input}
            required
          />
          <input
            type="text"
            placeholder="Username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className={input}
            required
          />
          <input
            type="password"
            placeholder="Password (at least 8 characters)"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className={input}
            required
          />
          {inviteCode && (
            <div className="flex flex-wrap items-center justify-between gap-x-2 text-sm text-gray-600">
              <span>Signing up with an invitation</span>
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
            <input type="checkbox" required className="mt-1 h-4 w-4 shrink-0" />
            <span>I accept the <Link className="underline" to="/community" target="_blank" rel="noopener">community rules</Link>.</span>
          </label>
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
          <button type="submit" disabled={pending} className={btnPrimary}>
            {pending ? "Creating account…" : error ? "Try again" : "Create account"}
          </button>
        </form>
        <p className="mt-4 text-sm text-gray-500">
          Already have an account?{" "}
          <Link to="/login" className="font-medium text-black hover:underline">
            Log in
          </Link>
        </p>
        <LegalLinks />
      </div>
    </div>
  );
}
