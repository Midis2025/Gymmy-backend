'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { getMeApi, loginApi, logoutAllApi, logoutApi } from '../api/admin';
import { ApiClientError, registerUnauthorizedHandler } from '../api/client';
import type { RuntimeContextDto, UserPublicDto } from '../api/types';

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated';

interface AuthContextValue {
  user: UserPublicDto | null;
  runtimeContext: RuntimeContextDto | null;
  status: AuthStatus;
  login: (email: string, password: string, rememberMe: boolean) => Promise<UserPublicDto>;
  setAuthenticatedUser: (user: UserPublicDto) => void;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
  refreshUser: () => Promise<UserPublicDto | null>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserPublicDto | null>(null);
  const [runtimeContext, setRuntimeContext] = useState<RuntimeContextDto | null>(null);
  const [status, setStatus] = useState<AuthStatus>('loading');

  const refreshUser = useCallback(async (signal?: AbortSignal): Promise<UserPublicDto | null> => {
    try {
      const data = await getMeApi(signal);
      setUser(data.user);
      setRuntimeContext(data.runtime ?? null);
      setStatus('authenticated');
      return data.user;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return null;
      }
      setUser(null);
      setRuntimeContext(null);
      setStatus('unauthenticated');
      return null;
    }
  }, []);

  useEffect(() => {
    registerUnauthorizedHandler(() => {
      setUser(null);
      setRuntimeContext(null);
      setStatus('unauthenticated');
    });
    const controller = new AbortController();
    void refreshUser(controller.signal);
    return () => {
      controller.abort();
      registerUnauthorizedHandler(null);
    };
  }, [refreshUser]);

  const setAuthenticatedUser = useCallback((nextUser: UserPublicDto) => {
    setUser(nextUser);
    setStatus('authenticated');
  }, []);

  const login = useCallback(
    async (email: string, password: string, rememberMe: boolean): Promise<UserPublicDto> => {
      const data = await loginApi({ email, password, rememberMe });
      if (data.user.role !== 'admin' && data.user.role !== 'super_admin') {
        await logoutApi().catch(() => undefined);
        setUser(null);
        setRuntimeContext(null);
        setStatus('unauthenticated');
        throw new ApiClientError(
          403,
          'FORBIDDEN',
          'Administrator or Super Admin role is required to access this console.',
        );
      }
      setUser(data.user);
      setRuntimeContext(data.runtime ?? null);
      setStatus('authenticated');
      return data.user;
    },
    [],
  );

  const logout = useCallback(async () => {
    await logoutApi();
    setUser(null);
    setRuntimeContext(null);
    setStatus('unauthenticated');
  }, []);

  const logoutAll = useCallback(async () => {
    await logoutAllApi();
    setUser(null);
    setRuntimeContext(null);
    setStatus('unauthenticated');
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        runtimeContext,
        status,
        login,
        setAuthenticatedUser,
        logout,
        logoutAll,
        refreshUser: () => refreshUser(),
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
