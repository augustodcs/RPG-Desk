import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type { UserProfile } from '@shared/etapa1-types.ts';
import type { ServiceStatus } from '@shared/types.ts';
import { apiFetch, getStoredAuthToken, setStoredAuthToken } from '../lib/api.ts';

interface AuthContextValue {
  loading: boolean;
  needsBootstrap: boolean;
  user: UserProfile | null;
  pendingInvitesCount: number;
  serviceStatus: ServiceStatus | null;
  socket: Socket | null;
  refreshAuth: () => Promise<void>;
  setSessionUser: (user: UserProfile, token?: string) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [pendingInvitesCount, setPendingInvitesCount] = useState(0);
  const [serviceStatus, setServiceStatus] = useState<ServiceStatus | null>(null);
  const [socket, setSocket] = useState<Socket | null>(null);

  const refreshAuth = useCallback(async () => {
    try {
      const [boot, st] = await Promise.all([
        apiFetch<{
          needsBootstrap: boolean;
          currentUser: UserProfile | null;
          pendingInvitesCount: number;
        }>('/api/auth/bootstrap-status'),
        apiFetch<ServiceStatus>('/api/service/status').catch(() => null),
      ]);
      setNeedsBootstrap(boot.needsBootstrap);
      setUser(boot.currentUser);
      setPendingInvitesCount(boot.pendingInvitesCount);
      if (st) setServiceStatus(st);
    } catch {
      // Ignore if running standalone file:// console while server paused
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  useEffect(() => {
    // Do not open web table socket when rendering Electron's standalone #/console file view
    if (window.location.hash.startsWith('#/console') && window.rpgDeskHost) return;

    const token = getStoredAuthToken();
    const s = io({
      auth: token ? { token } : undefined,
    });

    s.on('service:status', (next: ServiceStatus) => {
      setServiceStatus(next);
    });
    s.on('campaigns:changed', () => {
      void refreshAuth();
    });

    setSocket(s);
    return () => {
      s.disconnect();
      setSocket(null);
    };
  }, [user?.id, refreshAuth]);

  const setSessionUser = useCallback((nextUser: UserProfile, token?: string) => {
    if (token) setStoredAuthToken(token);
    setUser(nextUser);
    setNeedsBootstrap(false);
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore
    }
    setStoredAuthToken(null);
    setUser(null);
    await refreshAuth();
  }, [refreshAuth]);

  return (
    <AuthContext.Provider
      value={{
        loading,
        needsBootstrap,
        user,
        pendingInvitesCount,
        serviceStatus,
        socket,
        refreshAuth,
        setSessionUser,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth deve ser usado dentro de AuthProvider.');
  return ctx;
}
