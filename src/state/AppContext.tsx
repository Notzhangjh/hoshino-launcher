import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from '../api';
import type { AccountInfo, AccountList, LocalVersion, Settings, SystemInfo } from '@shared/types';

interface AppContextValue {
  settings: Settings | null;
  system: SystemInfo | null;
  account: AccountInfo | null;
  accounts: AccountInfo[];
  activeAccountId: string | null;
  switchAccount: (id: string) => Promise<void>;
  versions: LocalVersion[];
  loadingVersions: boolean;
  versionsError: string | null;
  refreshVersions: () => Promise<void>;
  refreshSystem: () => Promise<void>;
  refreshAccount: () => Promise<void>;
  saveSettings: (patch: Partial<Settings>) => Promise<Settings>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const [account, setAccount] = useState<AccountInfo | null>(null);
  const [accounts, setAccounts] = useState<AccountInfo[]>([]);
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null);
  const [versions, setVersions] = useState<LocalVersion[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(true);
  const [versionsError, setVersionsError] = useState<string | null>(null);

  const refreshSystem = useCallback(async () => {
    try {
      setSystem(await api.get<SystemInfo>('/system/info'));
    } catch {
      /* ignore */
    }
  }, []);

  const refreshAccount = useCallback(async () => {
    try {
      const data = await api.get<AccountList>('/auth/accounts');
      setAccounts(data.accounts ?? []);
      setActiveAccountId(data.activeId ?? null);
      setAccount(data.accounts?.find((item) => item.id === data.activeId) ?? data.accounts?.[0] ?? null);
    } catch {
      /* keep the previous account if the backend is temporarily unreachable */
    }
  }, []);

  const switchAccount = useCallback(
    async (id: string) => {
      await api.post<{ account: AccountInfo }>(`/auth/accounts/${encodeURIComponent(id)}/switch`, {});
      await refreshAccount();
    },
    [refreshAccount]
  );

  const refreshVersions = useCallback(async () => {
    try {
      setVersions(await api.get<LocalVersion[]>('/versions/local'));
      setVersionsError(null);
    } catch (e) {
      setVersions([]);
      setVersionsError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingVersions(false);
    }
  }, []);

  useEffect(() => {
    api.get<Settings>('/settings').then(setSettings).catch(() => {});
    void refreshSystem();
    void refreshAccount();
    void refreshVersions();
  }, [refreshSystem, refreshAccount, refreshVersions]);

  useEffect(() => {
    if (!settings) return;
    document.documentElement.dataset.theme = settings.themeMode;
    document.documentElement.style.setProperty('--accent', settings.themeColor || '#c2547c');
  }, [settings]);

  const saveSettings = useCallback(async (patch: Partial<Settings>) => {
    const next = await api.put<Settings>('/settings', patch);
    setSettings(next);
    return next;
  }, []);

  const value = useMemo(
    () => ({
      settings,
      system,
      account,
      accounts,
      activeAccountId,
      switchAccount,
      versions,
      loadingVersions,
      versionsError,
      refreshVersions,
      refreshSystem,
      refreshAccount,
      saveSettings,
    }),
    [
      settings,
      system,
      account,
      accounts,
      activeAccountId,
      switchAccount,
      versions,
      loadingVersions,
      versionsError,
      refreshVersions,
      refreshSystem,
      refreshAccount,
      saveSettings,
    ]
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
