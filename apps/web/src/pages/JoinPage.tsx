import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import type { InvitationPreview } from "@app/shared";
import { useAuth } from "../auth/AuthContext.js";
import { ApiError, apiFetch } from "../lib/api.js";
import { readJoinCode } from "../lib/joinLink.js";
import { btnPrimary, btnSecondary } from "../lib/ui.js";
import AuthFrame from "../components/AuthFrame.js";
import LegalLinks from "../components/LegalLinks.js";

type Loaded = { status: "loading" } | { status: "ready"; preview: InvitationPreview } | { status: "error"; message: string };

// Group invite links land here: the visitor sees who invited them and decides before anything happens.
export default function JoinPage() {
  const { user, loading } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const code = readJoinCode(location.hash);
  const [state, setState] = useState<Loaded>({ status: code ? "loading" : "error", message: "This link is incomplete." } as Loaded);
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  useEffect(() => {
    if (!code) {
      setState({ status: "error", message: "This link is incomplete." });
      return;
    }
    const controller = new AbortController();
    setState({ status: "loading" });
    apiFetch<InvitationPreview>("/invitations/preview", {
      method: "POST",
      body: JSON.stringify({ code }),
      signal: controller.signal,
    }).then((preview) => setState({ status: "ready", preview })).catch((err: unknown) => {
      if (controller.signal.aborted) return;
      setState({
        status: "error",
        message: err instanceof ApiError && err.status < 500 && err.status !== 429
          ? err.message
          : "Could not load this invitation. Check your connection and try again.",
      });
    });
    return () => controller.abort();
  }, [code]);

  async function join() {
    if (joining) return;
    setJoining(true);
    setJoinError(null);
    try {
      const result = await apiFetch<{ conversationId: string }>("/invitations/join", {
        method: "POST",
        body: JSON.stringify({ code }),
      });
      navigate(`/dms?conversation=${encodeURIComponent(result.conversationId)}`, { replace: true });
    } catch (err) {
      setJoinError(err instanceof Error ? err.message : "Could not join. Try again.");
      setJoining(false);
    }
  }

  const preview = state.status === "ready" ? state.preview : null;
  const group = preview?.group ?? null;
  const inviter = preview?.inviter ? preview.inviter.displayName || `@${preview.inviter.username}` : "A friend";
  const registerHash = `#${new URLSearchParams({ invite: code }).toString()}`;

  return (
    <AuthFrame title={group ? "Join group" : "Invitation"}>
      {state.status === "loading" || loading ? (
        <div aria-hidden="true" className="space-y-2">
          <div className="skeleton h-6 w-3/4 rounded-lg" />
          <div className="skeleton h-11 w-full rounded-xl" />
        </div>
      ) : state.status === "error" ? (
        <>
          <p role="alert" className="text-sm text-red-600">{state.message}</p>
          <Link to={user ? "/dms" : "/register"} className={`${btnSecondary} mt-4 flex items-center justify-center`}>
            {user ? "Back to chats" : "Sign up"}
          </Link>
        </>
      ) : !group ? (
        <>
          <p className="text-sm leading-6 text-gray-700">{inviter} invited you to InTouch.</p>
          <Link to={user ? "/" : `/register${registerHash}`} className={`${btnPrimary} mt-4 flex items-center justify-center`}>
            {user ? "Open InTouch" : "Create account"}
          </Link>
        </>
      ) : (
        <>
          <p className="text-sm leading-6 text-gray-700">
            {inviter} invited you to <strong className="font-semibold">{group.name ?? "a group chat"}</strong>.
          </p>
          <p className="mt-1 text-sm text-gray-500">
            {group.memberCount} {group.memberCount === 1 ? "member" : "members"} · end-to-end encrypted. You will only see messages sent after you join.
          </p>
          {group.full ? (
            <p role="alert" className="mt-4 text-sm text-red-600">This group is full.</p>
          ) : user ? (
            <button type="button" onClick={() => void join()} disabled={joining} className={`${btnPrimary} mt-4 w-full`}>
              {joining ? "Joining..." : "Join group"}
            </button>
          ) : (
            <div className="mt-4 grid gap-2">
              <Link to={`/register${registerHash}`} className={`${btnPrimary} flex items-center justify-center`}>
                Create account and join
              </Link>
              <Link to="/login" state={{ returnTo: `${location.pathname}${location.hash}` }}
                className={`${btnSecondary} flex items-center justify-center`}>
                I already have an account
              </Link>
            </div>
          )}
          {joinError && <p role="alert" className="mt-3 text-sm text-red-600">{joinError}</p>}
        </>
      )}
      <LegalLinks />
    </AuthFrame>
  );
}
