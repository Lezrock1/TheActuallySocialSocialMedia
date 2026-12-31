import SettingsPage from "../components/SettingsPage.js";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import type { PublicUser } from "@app/shared";
import { apiFetch } from "../lib/api.js";
import { clearPushSession, restorePushSubscription } from "../lib/push.js";
import { closeSessionSocket, renewSessionSocket } from "../lib/socket.js";
import { useAuth } from "../auth/AuthContext.js";
import { deleteDeviceEncryptionKeys, deleteVerifiedPeers } from "../lib/encryption.js";
import { clearSnapDrafts } from "../lib/snapDrafts.js";
import { clearSnapViews } from "../lib/snapViews.js";
import { forgetDeviceEncryptionKeyRegistration } from "../lib/encryptionRegistration.js";
import TranslationLanguageSettings from "../components/TranslationLanguageSettings.js";
import { SettingsSkeleton } from "../components/LoadingSkeleton.js";
import { ErrorState } from "../components/StateMessage.js";
import Sheet from "../components/Sheet.js";
import { btnPrimary, input } from "../lib/ui.js";

interface AccountDetails {
  email: string;
  username: string;
}

type UsernameStatus = "same" | "checking" | "available" | "taken" | "invalid" | "error";

async function fetchAccountDetails(): Promise<AccountDetails> {
  return apiFetch<AccountDetails>("/auth/account");
}

export default function AccountSettingsPage() {
  const { user, updateUser } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { hash } = useLocation();
  const accountQuery = useQuery({
    queryKey: ["account-settings"],
    queryFn: fetchAccountDetails,
  });
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [accountPassword, setAccountPassword] = useState("");
  const [usernameStatus, setUsernameStatus] = useState<UsernameStatus>("same");
  const [accountSaving, setAccountSaving] = useState(false);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [accountSaved, setAccountSaved] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordSaving, setPasswordSaving] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSaved, setPasswordSaved] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [deleteConfirmation, setDeleteConfirmation] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(hash === "#delete-account");
  const [exportPassword, setExportPassword] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportStarted, setExportStarted] = useState(false);
  const passwordForm = useRef<HTMLFormElement>(null);
  const accountLoaded = !!accountQuery.data;

  useEffect(() => {
    if (hash !== "#change-password" || !accountLoaded) return;
    passwordForm.current?.scrollIntoView({ block: "start" });
  }, [hash, accountLoaded]);

  useEffect(() => {
    if (!accountQuery.data) return;
    setEmail(accountQuery.data.email);
    setUsername(accountQuery.data.username);
  }, [accountQuery.data]);

  const currentUsername = accountQuery.data?.username ?? "";
  const usernameChanged = username.trim().toLowerCase() !== currentUsername.toLowerCase();
  const usernameValid = /^[a-zA-Z0-9_]{3,30}$/.test(username.trim());
  const accountChanged = !!accountQuery.data && (
    email.trim().toLowerCase() !== accountQuery.data.email.toLowerCase() ||
    usernameChanged
  );

  useEffect(() => {
    if (!accountQuery.data || !usernameChanged) {
      setUsernameStatus("same");
      return;
    }
    if (!usernameValid) {
      setUsernameStatus("invalid");
      return;
    }

    let cancelled = false;
    setUsernameStatus("checking");
    const timeout = window.setTimeout(() => {
      const params = new URLSearchParams({ username: username.trim() });
      void apiFetch<{ available: boolean }>(`/auth/username-availability?${params.toString()}`)
        .then((result) => {
          if (!cancelled) setUsernameStatus(result.available ? "available" : "taken");
        })
        .catch(() => {
          if (!cancelled) setUsernameStatus("error");
        });
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
  }, [accountQuery.data, username, usernameChanged, usernameValid]);

  const usernameStatusText = {
    same: "",
    checking: "Checking availability…",
    available: "Username is available.",
    taken: "That username is already taken.",
    invalid: "Use 3–30 letters, numbers, or underscores.",
    error: "Could not check availability. Try again shortly.",
  }[usernameStatus];
  const usernameStatusColor = usernameStatus === "available"
    ? "text-green-700"
    : usernameStatus === "taken" || usernameStatus === "invalid" || usernameStatus === "error"
      ? "text-red-600"
      : "text-gray-500";
  const canSaveAccount = accountChanged && !!accountPassword && usernameValid &&
    (!usernameChanged || usernameStatus === "available");

  async function saveAccount(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSaveAccount) return;
    setAccountSaving(true);
    setAccountError(null);
    setAccountSaved(false);
    try {
      const result = await apiFetch<{
        user: PublicUser;
        email: string;
      }>("/auth/account", {
        method: "PATCH",
        body: JSON.stringify({ email: email.trim(), username: username.trim(), currentPassword: accountPassword }),
      });
      updateUser(result.user);
      setEmail(result.email);
      setUsername(result.user.username);
      setAccountPassword("");
      setUsernameStatus("same");
      setAccountSaved(true);
      queryClient.setQueryData<AccountDetails>(["account-settings"], {
        email: result.email,
        username: result.user.username,
      });
    } catch (caught) {
      setAccountError(caught instanceof Error ? caught.message : "Could not save account details.");
    } finally {
      setAccountSaving(false);
    }
  }

  async function changePassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPasswordError(null);
    setPasswordSaved(false);
    if (newPassword !== confirmPassword) {
      setPasswordError("New passwords do not match.");
      return;
    }
    setPasswordSaving(true);
    try {
      await apiFetch("/auth/password", {
        method: "PATCH",
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      renewSessionSocket();
      void restorePushSubscription().catch(() => undefined);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPasswordSaved(true);
    } catch (caught) {
      setPasswordError(caught instanceof Error ? caught.message : "Could not change password.");
    } finally {
      setPasswordSaving(false);
    }
  }

  async function exportData(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!exportPassword) return;
    setExporting(true);
    setExportError(null);
    setExportStarted(false);
    try {
      await apiFetch<void>("/auth/account/export-token", {
        method: "POST",
        body: JSON.stringify({ currentPassword: exportPassword }),
      });
      const apiBase = import.meta.env.VITE_API_BASE ?? "http://localhost:4000";
      // A plain navigation lets the browser stream the ZIP straight to disk.
      window.location.assign(`${apiBase}/auth/account/export`);
      setExportPassword("");
      setExportStarted(true);
    } catch (caught) {
      setExportError(caught instanceof Error ? caught.message : "Could not start the export.");
    } finally {
      setExporting(false);
    }
  }

  async function deleteAccount(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || deleteConfirmation !== "DELETE") return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await apiFetch("/auth/account", {
        method: "DELETE",
        body: JSON.stringify({ currentPassword: deletePassword, confirmation: deleteConfirmation }),
      });

      closeSessionSocket();
      let localCleanupWarning = false;
      try {
        forgetDeviceEncryptionKeyRegistration(user.id);
        const cleanup = await Promise.allSettled([
          clearPushSession(), deleteDeviceEncryptionKeys(user.id), deleteVerifiedPeers(user.id), clearSnapDrafts(user.id),
        ]);
        localCleanupWarning = cleanup.some((result) => result.status === "rejected");
        clearSnapViews(user.id);
        if ("serviceWorker" in navigator) {
          const registration = await navigator.serviceWorker.getRegistration("/");
          const subscription = await registration?.pushManager.getSubscription();
          if (subscription) await subscription.unsubscribe();
        }
      } catch {
        localCleanupWarning = true;
      }

      queryClient.clear();
      updateUser(null);
      navigate("/login", {
        replace: true,
        state: { accountDeleted: true, localCleanupWarning },
      });
    } catch (caught) {
      setDeleteError(caught instanceof Error ? caught.message : "Could not delete this account.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <SettingsPage title="Account">

      {accountQuery.isLoading && <SettingsSkeleton sections={2} />}
      {accountQuery.isError && <ErrorState onRetry={() => void accountQuery.refetch()}>Could not load account settings.</ErrorState>}

      {accountQuery.data && (
        <>
          <form onSubmit={(event) => void saveAccount(event)} className="settings-section flex flex-col gap-4">
            <div>
              <h2 className="text-base font-semibold text-gray-900">Email and username</h2>
              <p className="mt-1 text-xs leading-5 text-gray-500">Confirm changes with your current password. Your new email takes effect immediately.</p>
            </div>

            <label className="flex flex-col gap-1.5 text-sm font-medium text-gray-800">
              Email address
              <input type="email" required autoComplete="email" value={email} onChange={(event) => { setEmail(event.target.value); setAccountSaved(false); }} className={input} />
            </label>

            <label className="flex flex-col gap-1.5 text-sm font-medium text-gray-800">
              Username
              <span className="flex items-center gap-1">
                <span className="text-gray-400">@</span>
                <input required autoComplete="username" minLength={3} maxLength={30} value={username} onChange={(event) => { setUsername(event.target.value); setAccountSaved(false); }} className={`${input} min-w-0 flex-1`} />
              </span>
              {usernameChanged && <span aria-live="polite" className={`text-xs font-normal ${usernameStatusColor}`}>{usernameStatusText}</span>}
            </label>

            <label className="flex flex-col gap-1.5 text-sm font-medium text-gray-800">
              Current password
              <input type="password" required autoComplete="current-password" value={accountPassword} onChange={(event) => setAccountPassword(event.target.value)} className={input} />
            </label>

            {accountError && <p role="alert" className="text-sm text-red-600">{accountError}</p>}
            {accountSaved && <p role="status" className="text-sm text-green-700">Account details saved.</p>}
            <button type="submit" disabled={!canSaveAccount || accountSaving} className={`${btnPrimary} min-h-11 w-full self-start sm:w-auto disabled:cursor-not-allowed`}>
              {accountSaving ? "Saving…" : "Save account details"}
            </button>
          </form>

          <form id="change-password" ref={passwordForm} onSubmit={(event) => void changePassword(event)} className="settings-section flex scroll-mt-24 flex-col gap-4">
            <div>
              <h2 className="text-base font-semibold text-gray-900">Change password</h2>
              <p className="mt-1 text-xs leading-5 text-gray-500">Use at least 8 characters. Changing it signs out your other devices.</p>
            </div>
            <label className="flex flex-col gap-1.5 text-sm font-medium text-gray-800">
              Current password
              <input type="password" required autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} className={input} />
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-medium text-gray-800">
              New password
              <input type="password" required minLength={8} autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} className={input} />
            </label>
            <label className="flex flex-col gap-1.5 text-sm font-medium text-gray-800">
              Confirm new password
              <input type="password" required minLength={8} autoComplete="new-password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} className={input} />
            </label>
            {passwordError && <p role="alert" className="text-sm text-red-600">{passwordError}</p>}
            {passwordSaved && <p role="status" className="text-sm text-green-700">Password changed.</p>}
            <button type="submit" disabled={passwordSaving || !currentPassword || newPassword.length < 8 || !confirmPassword} className={`${btnPrimary} min-h-11 w-full self-start sm:w-auto disabled:cursor-not-allowed`}>
              {passwordSaving ? "Updating…" : "Update password"}
            </button>
          </form>

          <TranslationLanguageSettings />
          <section aria-labelledby="export-title" className="settings-section">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-blue-50 text-blue-600">
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" className="h-5 w-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />
                </svg>
              </span>
              <div className="min-w-0 flex-1">
                <h2 id="export-title" className="text-base font-semibold text-gray-900">Download your data</h2>
                <p className="mt-1 text-xs leading-5 text-gray-500">
                  Get a ZIP with your profile, posts, comments, stories, circles, settings and the files you uploaded.
                  End-to-end encrypted chats are included as ciphertext, because only your devices can read them. Passwords and API keys are never included.
                </p>
              </div>
            </div>
            <form onSubmit={(event) => void exportData(event)} className="mt-4 flex flex-col gap-3 sm:flex-row">
              <input
                type="password"
                required
                autoComplete="current-password"
                placeholder="Current password"
                value={exportPassword}
                onChange={(event) => { setExportPassword(event.target.value); setExportStarted(false); }}
                className={`${input} min-w-0 flex-1`}
              />
              <button type="submit" disabled={exporting || !exportPassword} className={`${btnPrimary} min-h-11`}>
                {exporting ? "Preparing…" : "Download my data"}
              </button>
            </form>
            {exportError && <p role="alert" className="mt-2 text-sm text-red-600">{exportError}</p>}
            {exportStarted && <p role="status" className="mt-2 text-sm text-green-700">Your download is starting. Large archives can take a moment.</p>}
          </section>

          <section id="delete-account" className="settings-section">
            <h2 className="text-base font-semibold text-red-700">Delete account</h2>
            <p className="mt-1 text-sm leading-5 text-gray-600">
              Permanently removes your profile, posts, comments, messages, Snaps, follows, circles, settings and uploaded files. This cannot be undone, so download your data first.
            </p>
            <button
              type="button"
              onClick={() => { setDeleteOpen(true); setDeleteError(null); }}
              className="mt-4 min-h-11 w-full rounded-xl border border-red-300 bg-white px-4 text-sm font-semibold text-red-700 transition hover:bg-red-50"
            >
              Delete my account…
            </button>
          </section>

          <Sheet open={deleteOpen} onClose={() => !deleting && setDeleteOpen(false)} title="Delete your account?">
            <p className="text-sm leading-6 text-gray-600">
              One-to-one conversations with you are removed for both participants; group messages you sent are removed. Offline backups may keep copies until they expire, and content already delivered to other people cannot be recalled.
            </p>
            <form onSubmit={(event) => void deleteAccount(event)} className="mt-4 flex flex-col gap-3">
              <label className="flex flex-col gap-1.5 text-sm font-medium text-gray-800">
                Current password
                <input
                  type="password"
                  required
                  autoComplete="current-password"
                  value={deletePassword}
                  onChange={(event) => setDeletePassword(event.target.value)}
                  className={input}
                />
              </label>
              <label className="flex flex-col gap-1.5 text-sm font-medium text-gray-800">
                Type DELETE to confirm
                <input
                  required
                  autoComplete="off"
                  value={deleteConfirmation}
                  onChange={(event) => setDeleteConfirmation(event.target.value)}
                  className={input}
                />
              </label>
              {deleteError && <p role="alert" className="text-sm text-red-600">{deleteError}</p>}
              <button
                type="submit"
                disabled={deleting || !deletePassword || deleteConfirmation !== "DELETE"}
                className="min-h-11 w-full rounded-xl bg-red-700 px-4 py-2 text-sm font-semibold text-white transition hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {deleting ? "Deleting account…" : "Delete account permanently"}
              </button>
            </form>
          </Sheet>
        </>
      )}
    </SettingsPage>
  );
}
