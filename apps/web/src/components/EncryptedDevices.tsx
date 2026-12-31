import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "../auth/AuthContext.js";
import { ApiError, apiFetch } from "../lib/api.js";
import { forgetDeviceEncryptionKeyRegistration, registerDeviceEncryptionKey } from "../lib/encryptionRegistration.js";
import { btnSecondary } from "../lib/ui.js";
import { ErrorState } from "./StateMessage.js";
import { ListRowsSkeleton } from "./LoadingSkeleton.js";

interface DeviceKey {
  fingerprint: string;
  createdAt: string;
  lastSeenAt?: string;
}

interface DeviceList {
  keys: DeviceKey[];
  limit: number;
  current: string | null;
}

const queryKey = ["encryption-devices"] as const;

async function loadDevices(userId: string): Promise<DeviceList> {
  const register = () => registerDeviceEncryptionKey(userId).then((key) => key.fingerprint, () => null);
  let current = await register();
  let list = await apiFetch<Omit<DeviceList, "current">>("/users/me/encryption-keys");
  if (current && !list.keys.some((key) => key.fingerprint === current)) {
    // Another device removed this one; a signed-in device adds itself again.
    forgetDeviceEncryptionKeyRegistration(userId);
    current = await register();
    list = await apiFetch<Omit<DeviceList, "current">>("/users/me/encryption-keys");
  }
  return { ...list, current: current && list.keys.some((key) => key.fingerprint === current) ? current : null };
}

function shortCode(fingerprint: string): string {
  return `${fingerprint.slice(0, 4)} ${fingerprint.slice(4, 8)}`.toUpperCase();
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

export default function EncryptedDevices() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const devices = useQuery({
    queryKey,
    queryFn: () => loadDevices(user!.id),
    enabled: !!user,
  });
  const [confirming, setConfirming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function remove(fingerprint: string) {
    setRemoving(fingerprint);
    setError(null);
    try {
      await apiFetch(`/users/me/encryption-keys/${fingerprint}`, { method: "DELETE" });
    } catch (caught) {
      if (!(caught instanceof ApiError && caught.status === 404)) {
        setError(caught instanceof Error ? caught.message : "Could not remove this device.");
        setRemoving(null);
        return;
      }
    }
    queryClient.setQueryData<DeviceList>(queryKey, (data) => data && { ...data, keys: data.keys.filter((key) => key.fingerprint !== fingerprint) });
    setConfirming(null);
    setRemoving(null);
    // Refetching also registers this device when it was waiting for a free slot.
    await queryClient.invalidateQueries({ queryKey });
  }

  const data = devices.data;
  const full = !!data && data.keys.length >= data.limit;

  return (
    <section className="settings-section" aria-labelledby="encrypted-devices-title">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="encrypted-devices-title">Encrypted devices</h2>
        {data && <span className="shrink-0 text-xs tabular-nums text-gray-500">{data.keys.length} of {data.limit}</span>}
      </div>
      <p className="mt-1 text-sm leading-5 text-gray-500">
        New messages and Snaps are encrypted for each of these devices. Remove the ones you no longer use.
      </p>

      {devices.isPending && <div className="mt-3"><ListRowsSkeleton rows={2} /></div>}
      {devices.isError && <ErrorState onRetry={() => void devices.refetch()}>Could not load your devices.</ErrorState>}

      {data && !data.current && (
        <div role="status" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm leading-5 text-amber-900">
          <p className="min-w-0 flex-1">
            {full
              ? "This device can't receive encrypted messages yet. Remove a device you no longer use to add it."
              : "This device isn't set up for encrypted messages yet."}
          </p>
          {!full && (
            <button type="button" className={btnSecondary} disabled={devices.isFetching} onClick={() => void devices.refetch()}>
              Try again
            </button>
          )}
        </div>
      )}

      {data && data.keys.length > 0 && (
        <ul className="mt-2" aria-label="Encrypted devices">
          {data.keys.map((key) => {
            const isCurrent = key.fingerprint === data.current;
            const label = isCurrent ? "This device" : "Other device";
            return (
              <li key={key.fingerprint} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-gray-100 py-3 last:border-b-0">
                <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gray-100 text-gray-600">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-[1.15rem] w-[1.15rem]">
                    <rect x="6" y="2.5" width="12" height="19" rx="2.5" />
                    <rect x="9.25" y="11" width="5.5" height="4.5" rx="1" />
                    <path d="M10.5 11V9.75a1.5 1.5 0 0 1 3 0V11" />
                  </svg>
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-gray-900">{label}</p>
                  <p className="truncate text-xs text-gray-500">
                    <span className="font-medium tabular-nums text-gray-600">{shortCode(key.fingerprint)}</span> · {isCurrent || !key.lastSeenAt ? `Added ${dateFormat.format(new Date(key.createdAt))}` : `Last active ${dateFormat.format(new Date(key.lastSeenAt))}`}
                  </p>
                </div>
                {!isCurrent && confirming !== key.fingerprint && (
                  <button type="button" className={`${btnSecondary} min-h-9`} aria-label={`Remove ${label.toLowerCase()} ${shortCode(key.fingerprint)}`}
                    onClick={() => { setConfirming(key.fingerprint); setError(null); }}>
                    Remove
                  </button>
                )}
                {confirming === key.fingerprint && (
                  <div className="flex basis-full items-center justify-end gap-2">
                    <span className="mr-auto text-xs text-gray-600">Stop encrypting for this device?</span>
                    <button type="button" className={`${btnSecondary} min-h-9`} disabled={removing === key.fingerprint} onClick={() => setConfirming(null)}>
                      Cancel
                    </button>
                    <button type="button" disabled={removing === key.fingerprint} onClick={() => void remove(key.fingerprint)}
                      className="pressable min-h-9 rounded-[0.875rem] bg-red-700 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-50">
                      {removing === key.fingerprint ? "Removing…" : "Remove"}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
      {data && (
        <p className="mt-2 text-xs leading-5 text-gray-500">
          A device that is still signed in adds itself again. To lock out a lost device,{" "}
          <Link to="/settings/account#change-password" className="font-medium text-gray-700 underline underline-offset-2">change your password</Link>, then remove it here.
        </p>
      )}
    </section>
  );
}
