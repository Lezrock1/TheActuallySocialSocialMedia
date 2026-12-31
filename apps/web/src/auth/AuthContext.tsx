import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { COMMUNITY_RULES_VERSION } from "@app/shared";
import type { PublicUser } from "@app/shared";
import { useQueryClient } from "@tanstack/react-query";
import { apiFetch, ApiError } from "../lib/api.js";
import { closeSessionSocket } from "../lib/socket.js";
import { clearPushSession } from "../lib/push.js";
import { registerDeviceEncryptionKey } from "../lib/encryptionRegistration.js";
import { clearPreloadHistory } from "../lib/mediaPreload.js";

interface AuthContextValue {
  user: PublicUser | null;
  loading: boolean;
  bootError: string | null;
  login: (identifier: string, password: string) => Promise<void>;
  register: (
    email: string,
    username: string,
    password: string,
    inviteCode?: string
  ) => Promise<void>;
  updateUser: (user: PublicUser | null) => void;
  logout: () => Promise<void>;
  retryBootstrap: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

// Holds no account data. It only tells the home route whether to wait for the session check
// or to show the public landing page right away.
const MEMBER_HINT_KEY = "intouch:member";

export function looksLikeMember(): boolean {
  try {
    return localStorage.getItem(MEMBER_HINT_KEY) === "1";
  } catch {
    return false;
  }
}

function rememberMember(isMember: boolean): void {
  try {
    if (isMember) localStorage.setItem(MEMBER_HINT_KEY, "1");
    else localStorage.removeItem(MEMBER_HINT_KEY);
  } catch {
    // Storage can be blocked; the landing page then simply waits for the session check.
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<PublicUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);

  const bootstrapSession = useCallback(async (): Promise<void> => {
    setLoading(true);
    setBootError(null);
    try {
      const res = await apiFetch<{ user: PublicUser }>("/auth/me");
      setUser(res.user);
    } catch (error) {
      setUser(null);
      if (error instanceof ApiError && error.status === 401) {
        rememberMember(false);
        closeSessionSocket();
        await clearPushSession().catch(() => undefined);
      } else {
        setBootError("InTouch cannot reach the server right now.");
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void bootstrapSession();
  }, [bootstrapSession]);

  useEffect(() => {
    if (user) {
      rememberMember(true);
      void registerDeviceEncryptionKey(user.id).catch(() => undefined);
    }
  }, [user]);

  const login = useCallback(async (identifier: string, password: string) => {
    const res = await apiFetch<{ user: PublicUser }>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ identifier, password }),
    });
    queryClient.clear();
    setUser(res.user);
  }, [queryClient]);

  const register = useCallback(async (
    email: string,
    username: string,
    password: string,
    inviteCode?: string
  ) => {
    const res = await apiFetch<{ user: PublicUser }>("/auth/register", {
      method: "POST",
      body: JSON.stringify({ email, username, password, inviteCode, communityRulesVersion: COMMUNITY_RULES_VERSION }),
    });
    queryClient.clear();
    setUser(res.user);
  }, [queryClient]);

  const logout = useCallback(async () => {
    await apiFetch("/auth/logout", { method: "POST" });
    closeSessionSocket();
    await clearPushSession().catch(() => undefined);
    clearPreloadHistory();
    rememberMember(false);
    queryClient.clear();
    setUser(null);
  }, [queryClient]);

  const value = useMemo<AuthContextValue>(() => ({
    user,
    loading,
    bootError,
    login,
    register,
    updateUser: setUser,
    logout,
    retryBootstrap: bootstrapSession,
  }), [bootError, bootstrapSession, loading, login, logout, register, user]);

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

export { ApiError };
