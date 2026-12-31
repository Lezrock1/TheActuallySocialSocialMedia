import { useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { MAX_GROUP_MEMBERS } from "@app/shared";
import type { GroupInviteLink, PublicUser } from "@app/shared";
import { apiFetch } from "../lib/api.js";
import { buildJoinUrl } from "../lib/joinLink.js";
import { btnPrimary, btnSecondary, input } from "../lib/ui.js";
import AppDialog from "./AppDialog.js";
import Avatar from "./Avatar.js";
import Sheet from "./Sheet.js";

export default function GroupSheet({
  open,
  conversationId,
  name,
  members,
  adminIds,
  waitingIds = [],
  currentUserId,
  onClose,
  onLeft,
}: {
  open: boolean;
  conversationId: string;
  name: string | null;
  members: PublicUser[];
  adminIds: string[];
  waitingIds?: string[];
  currentUserId: string;
  onClose: () => void;
  onLeft: () => void;
}) {
  const queryClient = useQueryClient();
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const [busy, setBusy] = useState<"create" | "reset" | "leave" | "remove" | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [removing, setRemoving] = useState<PublicUser | null>(null);
  const full = members.length >= MAX_GROUP_MEMBERS;
  const isAdmin = adminIds.includes(currentUserId);

  async function removeMember(member: PublicUser) {
    setBusy("remove");
    setError(null);
    try {
      await apiFetch<void>(`/conversations/${conversationId}/members/${member.id}`, { method: "DELETE" });
      setLink(null);
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove the member");
    } finally {
      setRemoving(null);
      setBusy(null);
    }
  }

  async function createLink() {
    setBusy("create");
    setError(null);
    setCopied(false);
    try {
      const created = await apiFetch<GroupInviteLink>(`/conversations/${conversationId}/invite-links`, { method: "POST" });
      setLink({ url: buildJoinUrl(created.code), expiresAt: created.expiresAt });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the link");
    } finally {
      setBusy(null);
    }
  }

  async function resetLinks() {
    setBusy("reset");
    setError(null);
    try {
      await apiFetch<void>(`/conversations/${conversationId}/invite-links`, { method: "DELETE" });
      setLink(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not turn off the links");
    } finally {
      setBusy(null);
    }
  }

  async function leave() {
    setBusy("leave");
    setError(null);
    try {
      await apiFetch<void>(`/conversations/${conversationId}/membership`, { method: "DELETE" });
      setConfirmLeave(false);
      onLeft();
    } catch (err) {
      setConfirmLeave(false);
      setError(err instanceof Error ? err.message : "Could not leave the group");
    } finally {
      setBusy(null);
    }
  }

  async function shareLink() {
    if (!link) return;
    setError(null);
    try {
      if (navigator.share) {
        await navigator.share({ title: name ?? "InTouch group", url: link.url });
        return;
      }
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setError("Could not share. Select the link and copy it manually.");
    }
  }

  return (
    <>
      <Sheet open={open} onClose={onClose} title={name ?? "Group"} tall>
        <section aria-labelledby="group-members-title">
          <h3 id="group-members-title" className="mb-1 text-xs font-semibold uppercase tracking-wide text-gray-500">
            {members.length} members
          </h3>
          <ul className="divide-y divide-gray-100">
            {members.map((member) => (
              <li key={member.id} className="flex min-h-12 items-center gap-2">
                <Link to={`/u/${member.username}`} onClick={onClose} className="flex min-h-12 min-w-0 flex-1 items-center gap-3 py-1.5">
                  <Avatar avatarKey={member.avatarKey} username={member.username} size={36} />
                  <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-gray-900">
                    {member.displayName || `@${member.username}`}
                  </span>
                  {adminIds.includes(member.id) && <span className="text-xs font-medium text-gray-600">Admin</span>}
                  {member.id === currentUserId && <span className="text-xs text-gray-500">You</span>}
                  {waitingIds.includes(member.id) && <span className="text-xs text-amber-700">Needs to open InTouch</span>}
                </Link>
                {isAdmin && member.id !== currentUserId && !adminIds.includes(member.id) && (
                  <button type="button" onClick={() => setRemoving(member)} disabled={busy !== null}
                    aria-label={`Remove @${member.username}`}
                    className="min-h-11 shrink-0 px-2 text-xs font-medium text-red-600 disabled:opacity-50">
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>

        {isAdmin ? (
          <section className="mt-4 flex flex-col gap-2 border-t border-gray-100 pt-4" aria-labelledby="group-link-title">
            <h3 id="group-link-title" className="text-xs font-semibold uppercase tracking-wide text-gray-500">Invite link</h3>
            {link ? (
              <>
                <input
                  aria-label="Group invite link"
                  readOnly
                  value={link.url}
                  onFocus={(event) => event.currentTarget.select()}
                  className={input}
                />
                <button type="button" onClick={() => void shareLink()} className={btnPrimary}>
                  {copied ? "Copied" : typeof navigator.share === "function" ? "Share link" : "Copy link"}
                </button>
              </>
            ) : (
              <button type="button" onClick={() => void createLink()} disabled={busy !== null || full} className={btnPrimary}>
                {busy === "create" ? "Creating..." : full ? "Group is full" : "Create invite link"}
              </button>
            )}
            <p className="text-xs leading-5 text-gray-500">
              Anyone with the link can join for 7 days. New members only see messages sent after they join. Share it only with people you trust.
            </p>
            <button type="button" onClick={() => void resetLinks()} disabled={busy !== null}
              className="self-start text-xs font-medium text-gray-600 underline underline-offset-2 disabled:opacity-50">
              {busy === "reset" ? "Turning off..." : "Turn off all links"}
            </button>
          </section>
        ) : (
          <p className="mt-4 border-t border-gray-100 pt-4 text-xs leading-5 text-gray-500">
            Only group admins can invite people with a link.
          </p>
        )}

        {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}

        <button type="button" onClick={() => setConfirmLeave(true)} disabled={busy !== null}
          className={`${btnSecondary} mt-4 w-full !text-red-600`}>
          Leave group
        </button>
      </Sheet>
      <AppDialog
        open={confirmLeave}
        title="Leave this group?"
        description={isAdmin && members.length > 1
          ? "You will stop receiving messages. The longest-standing member becomes admin."
          : "You will stop receiving messages and can only rejoin with a new invite link."}
        confirmLabel="Leave group"
        danger
        pending={busy === "leave"}
        onClose={() => setConfirmLeave(false)}
        onConfirm={() => void leave()}
      />
      <AppDialog
        open={!!removing}
        title={removing ? `Remove @${removing.username}?` : "Remove member?"}
        description="They lose access to this chat. All invite links are turned off so they cannot rejoin with one."
        confirmLabel="Remove"
        danger
        pending={busy === "remove"}
        onClose={() => setRemoving(null)}
        onConfirm={() => removing && void removeMember(removing)}
      />
    </>
  );
}
