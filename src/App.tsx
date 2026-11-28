/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapacitorApp } from '@capacitor/app';
import {
  AlertTriangle,
  BarChart3,
  FolderCode,
  FolderOpen,
  Globe,
  Info,
  Loader2,
  Lock,
  Moon,
  Network,
  Sun,
  Terminal,
} from 'lucide-react';
import { AgentView } from './components/AgentView';
import { AppErrorBoundary } from './components/AppErrorBoundary';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PWAInstallButton } from './components/PWAInstallButton';
import {
  closeTopmostOverlay,
  getOpenOverlayCount,
  resolveBackAction,
  stepUpFilesDirectory,
  useBackOverlay,
} from './lib/backNavigation';

const FilesView = lazy(() =>
  import('./components/FilesView').then((m) => ({ default: m.FilesView }))
);
const RouterView = lazy(() =>
  import('./components/RouterView').then((m) => ({ default: m.RouterView }))
);
const StatsMoreView = lazy(() =>
  import('./components/StatsMoreView').then((m) => ({ default: m.StatsMoreView }))
);
const About = lazy(() =>
  import('./components/About').then((m) => ({ default: m.About }))
);
import { getCopy } from './i18n';
import {
  getVaultMigrationWarnings,
  isVaultLocked,
  lockVault,
  migrateVaultOnStartup,
  unlockVaultWithPassword,
} from './lib/cryptoVault';
import {
  createNewSession,
  loadActiveRoute,
  loadCombos,
  loadProviders,
  loadSessions,
  loadSettings,
  loadUsageLogs,
  saveActiveRoute,
  saveCombos,
  saveProviders,
  saveSessions,
  saveSettings,
  saveUsageLogs,
} from './lib/storage';
import {
  activateSafWorkspaceRoot,
  checkPendingNativeMigration,
  dismissNativeWorkspaceMigration,
  ensureStarterWorkspace,
  getWorkspaceRootInfo,
  listAllWorkspaceNodes,
  listCheckpoints,
  pickSafWorkspaceFolder,
  resetToDefaultWorkspaceRoot,
  runNativeWorkspaceMigration,
  verifySafWorkspaceGrant,
  type NativeMigrationStatus,
  type WorkspaceRootInfo,
} from './lib/workspaceDb';
import type {
  ActiveRouteSelection,
  AppSettings,
  AppTab,
  ChatSession,
  ComboConfig,
  FileCheckpoint,
  ProviderConfig,
  UsageRecord,
  WorkspaceNode,
} from './types';

function AppContent() {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [activeTab, setActiveTab] = useState<AppTab>('agent');
  // Stage 5: Keep-alive tabs — once visited, views stay mounted so tab switches never kill streams/agent loops
  const [visitedTabs, setVisitedTabs] = useState<Set<AppTab>>(() => new Set(['agent']));
  const [agentRunning, setAgentRunning] = useState(false);
  const [providers, setProviders] = useState<ProviderConfig[]>(() => loadProviders());
  const [combos, setCombos] = useState<ComboConfig[]>(() => loadCombos());
  const [activeRoute, setActiveRoute] = useState<ActiveRouteSelection>(() =>
    loadActiveRoute()
  );
  const [sessions, setSessions] = useState<ChatSession[]>(() =>
    loadSessions(loadSettings().language)
  );
  const [activeSessionId, setActiveSessionId] = useState<string>(
    () => loadSessions(loadSettings().language)[0]?.id ?? ''
  );
  const [usageLogs, setUsageLogs] = useState<UsageRecord[]>(() => loadUsageLogs());
  const [workspaceNodes, setWorkspaceNodes] = useState<WorkspaceNode[]>([]);
  const [checkpoints, setCheckpoints] = useState<FileCheckpoint[]>([]);
  const [draftInjection, setDraftInjection] = useState<string | null>(null);
  const [showAboutModal, setShowAboutModal] = useState(false);

  // Stage 2: Hardened key vault cold-start unlock & migration warning state
  const [vaultLocked, setVaultLocked] = useState<boolean>(() => isVaultLocked());
  const [unlockInput, setUnlockInput] = useState('');
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [vaultWarnings, setVaultWarnings] = useState<string[]>(() =>
    getVaultMigrationWarnings()
  );

  // Stage 2: One-time non-destructive native IndexedDB -> Documents/9Router migration prompt
  const [pendingMigration, setPendingMigration] = useState<NativeMigrationStatus | null>(null);
  const [migratingWorkspace, setMigratingWorkspace] = useState(false);

  // Stage 5: Active SAF/default workspace root state + non-destructive root switch dialog
  const [workspaceRootInfo, setWorkspaceRootInfo] = useState<WorkspaceRootInfo>(() =>
    getWorkspaceRootInfo()
  );
  const [pendingRootSwitch, setPendingRootSwitch] = useState<
    | { kind: 'saf'; folder: { id: string; name: string } }
    | { kind: 'default' }
    | null
  >(null);
  const [switchingWorkspaceRoot, setSwitchingWorkspaceRoot] = useState(false);
  const [workspaceSwitchNotice, setWorkspaceSwitchNotice] = useState<string | null>(null);
  const [backToast, setBackToast] = useState<string | null>(null);

  const t = getCopy(settings.language);

  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const agentRunningRef = useRef(agentRunning);
  agentRunningRef.current = agentRunning;
  const languageRef = useRef(settings.language);
  languageRef.current = settings.language;
  const lastBackPressRef = useRef<number>(0);
  const backToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const selectTab = useCallback((tab: AppTab) => {
    setVisitedTabs((prev) => {
      if (prev.has(tab)) return prev;
      const next = new Set(prev);
      next.add(tab);
      return next;
    });
    setActiveTab(tab);
  }, []);

  // Register App-level overlays on the global Android Back LIFO stack
  useBackOverlay(
    pendingRootSwitch !== null,
    () => {
      if (!switchingWorkspaceRoot) setPendingRootSwitch(null);
    },
    'app-root-switch'
  );
  useBackOverlay(showAboutModal, () => setShowAboutModal(false), 'app-about-modal');

  // Single global Android hardware/gesture Back handler (no-op on web)
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    const showBackToastMessage = (msg: string) => {
      setBackToast(msg);
      if (backToastTimerRef.current) {
        clearTimeout(backToastTimerRef.current);
      }
      backToastTimerRef.current = setTimeout(() => {
        setBackToast(null);
      }, 2100);
    };

    const listenerPromise = CapacitorApp.addListener('backButton', () => {
      const hasOpenOverlay = getOpenOverlayCount() > 0;
      if (hasOpenOverlay && closeTopmostOverlay()) {
        return;
      }

      const currentTab = activeTabRef.current;
      if (currentTab === 'files' && stepUpFilesDirectory()) {
        return;
      }

      const now = Date.now();
      const decision = resolveBackAction({
        hasOpenOverlay: false,
        activeTab: currentTab,
        canFilesGoUp: false,
        agentRunning: agentRunningRef.current,
        now,
        lastBackPressAt: lastBackPressRef.current,
        exitWindowMs: 2000,
      });

      const copy = getCopy(languageRef.current);

      if (decision === 'switch_to_agent') {
        lastBackPressRef.current = 0;
        selectTab('agent');
        return;
      }

      if (decision === 'blocked_running') {
        lastBackPressRef.current = 0;
        showBackToastMessage(copy.common.backBlockedWhileRunning);
        return;
      }

      if (decision === 'exit_app') {
        lastBackPressRef.current = 0;
        setBackToast(null);
        void CapacitorApp.exitApp();
        return;
      }

      // prompt_exit
      lastBackPressRef.current = now;
      showBackToastMessage(copy.common.pressBackAgainToExit);
    });

    return () => {
      if (backToastTimerRef.current) {
        clearTimeout(backToastTimerRef.current);
      }
      void listenerPromise.then((handle) => handle.remove());
    };
  }, [selectTab]);

  // Sync HTML dir, lang, dark class, Material You seed, and mobile theme-color meta
  useEffect(() => {
    const html = document.documentElement;
    html.lang = settings.language;
    html.dir = settings.language === 'fa' ? 'rtl' : 'ltr';
    html.classList.toggle('dark', settings.theme === 'dark');
    html.setAttribute('data-seed', settings.accentSeed);

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute(
        'content',
        settings.theme === 'dark' ? '#0e1312' : '#f6f8f7'
      );
    }
    saveSettings(settings);
  }, [settings]);

  const handleUpdateProviders = useCallback((next: ProviderConfig[]) => {
    setProviders(next);
    saveProviders(next);
  }, []);

  // Run one-time vault Keystore migration on native startup (lossless; warns on error)
  useEffect(() => {
    if (vaultLocked) return;
    let cancelled = false;
    migrateVaultOnStartup(loadProviders(), handleUpdateProviders)
      .then((res) => {
        if (!cancelled && res.warnings.length > 0) {
          setVaultWarnings(res.warnings);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [vaultLocked, handleUpdateProviders]);

  const refreshWorkspace = useCallback(async () => {
    const [nodes, cps] = await Promise.all([
      listAllWorkspaceNodes(),
      listCheckpoints(),
    ]);
    setWorkspaceNodes(nodes);
    setCheckpoints(cps);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const verified = await verifySafWorkspaceGrant();
        if (!cancelled) {
          setWorkspaceRootInfo(verified);
        }
        await ensureStarterWorkspace();
        await refreshWorkspace();
        if (!cancelled) {
          setWorkspaceRootInfo(getWorkspaceRootInfo());
        }
        const mig = await checkPendingNativeMigration();
        if (!cancelled && mig.pending) {
          setPendingMigration(mig);
        }
      } catch {
        // Ignore startup filesystem probe errors
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshWorkspace]);

  const handleChooseWorkspaceFolder = useCallback(async () => {
    try {
      const picked = await pickSafWorkspaceFolder();
      if (!picked) return;
      setPendingRootSwitch({ kind: 'saf', folder: picked });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!msg.toLowerCase().includes('cancel')) {
        setWorkspaceSwitchNotice(msg);
        setTimeout(() => setWorkspaceSwitchNotice(null), 4200);
      }
    }
  }, []);

  const handleResetWorkspaceFolder = useCallback(() => {
    setPendingRootSwitch({ kind: 'default' });
  }, []);

  const handleConfirmRootSwitch = async (copyExistingFiles: boolean) => {
    if (!pendingRootSwitch || switchingWorkspaceRoot) return;
    setSwitchingWorkspaceRoot(true);
    try {
      const result =
        pendingRootSwitch.kind === 'saf'
          ? await activateSafWorkspaceRoot(pendingRootSwitch.folder, {
              copyExisting: copyExistingFiles,
            })
          : await resetToDefaultWorkspaceRoot({ copyExisting: copyExistingFiles });

      setWorkspaceRootInfo(result.info);

      if (copyExistingFiles && result.failed > 0) {
        setWorkspaceSwitchNotice(
          settings.language === 'fa'
            ? `${result.copied} فایل کپی شد (${result.failed} مورد با خطا مواجه شد).`
            : `Copied ${result.copied} file(s) (${result.failed} failed).`
        );
        setTimeout(() => setWorkspaceSwitchNotice(null), 4500);
      } else if (!copyExistingFiles && pendingRootSwitch.kind === 'default') {
        await ensureStarterWorkspace();
      }

      await refreshWorkspace();
      setPendingRootSwitch(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setWorkspaceSwitchNotice(msg);
      setTimeout(() => setWorkspaceSwitchNotice(null), 4500);
    } finally {
      setSwitchingWorkspaceRoot(false);
    }
  };

  const handleRunNativeMigration = async () => {
    setMigratingWorkspace(true);
    try {
      const res = await runNativeWorkspaceMigration();
      await refreshWorkspace();
      if (res.failed === 0) {
        setPendingMigration(null);
      }
    } finally {
      setMigratingWorkspace(false);
    }
  };

  const handleDismissNativeMigration = () => {
    dismissNativeWorkspaceMigration();
    setPendingMigration(null);
  };

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!unlockInput) return;
    setUnlockBusy(true);
    setUnlockError(null);
    try {
      const ok = await unlockVaultWithPassword(unlockInput);
      if (ok) {
        setUnlockInput('');
        setVaultLocked(false);
      } else {
        setUnlockError(t.stats.vaultWrongPassword);
      }
    } catch (err) {
      setUnlockError(err instanceof Error ? err.message : t.stats.vaultWrongPassword);
    } finally {
      setUnlockBusy(false);
    }
  };

  const handleLockVault = () => {
    lockVault();
    setUnlockInput('');
    setUnlockError(null);
    setVaultLocked(true);
  };

  const handleUpdateCombos = (next: ComboConfig[]) => {
    setCombos(next);
    saveCombos(next);
  };

  const handleSelectActiveRoute = (route: ActiveRouteSelection) => {
    setActiveRoute(route);
    saveActiveRoute(route);
  };

  const handleUpdateSession = (updated: ChatSession) => {
    setSessions((prev) => {
      const next = prev.map((s) => (s.id === updated.id ? updated : s));
      saveSessions(next);
      return next;
    });
  };

  const handleCreateSession = () => {
    const created = createNewSession(settings.language);
    setSessions((prev) => {
      const next = [created, ...prev];
      saveSessions(next);
      return next;
    });
    setActiveSessionId(created.id);
  };

  const handleDeleteSession = (id: string) => {
    setSessions((prev) => {
      const filtered = prev.filter((s) => s.id !== id);
      const next = filtered.length ? filtered : [createNewSession(settings.language)];
      saveSessions(next);
      if (activeSessionId === id) {
        setActiveSessionId(next[0].id);
      }
      return next;
    });
  };

  const handleLogUsage = (record: UsageRecord) => {
    setUsageLogs((prev) => {
      const next = [record, ...prev].slice(0, 150);
      saveUsageLogs(next);
      return next;
    });
  };

  const handleClearLogs = () => {
    setUsageLogs([]);
    saveUsageLogs([]);
  };

  const handleSendFileToAgent = (path: string) => {
    setDraftInjection(path);
    selectTab('agent');
  };

  const navItems: Array<{ id: AppTab; label: string; icon: typeof Terminal }> = [
    { id: 'agent', label: t.nav.agent, icon: Terminal },
    { id: 'files', label: t.nav.files, icon: FolderCode },
    { id: 'router', label: t.nav.router, icon: Network },
    { id: 'stats', label: t.nav.stats, icon: BarChart3 },
  ];

  // Cold-start Master Password Unlock Gate (never crashes, never clears keys on wrong attempt)
  if (vaultLocked) {
    return (
      <div className="h-dvh w-screen flex items-center justify-center p-4 bg-[var(--bg-canvas)] text-[var(--text-primary)]">
        <form
          onSubmit={handleUnlockSubmit}
          className="w-full max-w-md rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-6 sm:p-7 space-y-5 shadow-xl"
        >
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-base font-bold text-[var(--text-primary)] truncate">
                {t.stats.vaultUnlockTitle}
              </h1>
              <p className="text-xs text-[var(--text-muted)]">{t.appName}</p>
            </div>
          </div>

          <p className="text-xs leading-5 text-[var(--text-secondary)]">
            {t.stats.vaultUnlockDesc}
          </p>

          <input
            type="password"
            autoFocus
            autoComplete="current-password"
            value={unlockInput}
            onChange={(e) => {
              setUnlockInput(e.target.value);
              if (unlockError) setUnlockError(null);
            }}
            placeholder={t.stats.vaultCurrentPassword}
            className="w-full min-h-[46px] px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-strong)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
          />

          {unlockError && (
            <div className="rounded-xl bg-red-500/10 border border-red-500/30 px-3.5 py-2.5 text-xs text-red-600 dark:text-red-400">
              {unlockError}
            </div>
          )}

          <button
            type="submit"
            disabled={unlockBusy || !unlockInput}
            className="w-full min-h-[46px] rounded-xl bg-[var(--accent)] text-[var(--accent-on)] text-sm font-semibold disabled:opacity-60 transition-opacity"
          >
            {unlockBusy ? t.stats.vaultUnlocking : t.stats.vaultUnlockBtn}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="h-dvh w-screen overflow-hidden flex flex-col lg:flex-row bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Desktop Navigation Rail (Material 3 Rail on lg+) */}
      <aside className="hidden lg:flex w-60 shrink-0 flex-col justify-between border-e border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4">
        <div className="space-y-6">
          <div className="px-2 pt-1 flex items-center gap-3">
            <img
              src="/icon.svg"
              alt="9Router Android"
              className="w-9 h-9 rounded-xl shrink-0"
            />
            <span className="text-base font-bold tracking-tight text-[var(--text-primary)] whitespace-nowrap">
              {t.appName}
            </span>
          </div>

          <nav className="space-y-1.5">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              const showRunningDot = item.id === 'agent' && agentRunning;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectTab(item.id)}
                  className={`w-full min-h-[46px] px-3.5 rounded-2xl flex items-center gap-3 text-sm font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-surface-tonal)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Icon className="w-5 h-5 shrink-0" />
                  <span>{item.label}</span>
                  {showRunningDot && (
                    <span
                      title={t.agent.runningInBackground}
                      aria-label={t.agent.runningInBackground}
                      className="ms-auto relative flex h-2.5 w-2.5 shrink-0"
                    >
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--accent)] opacity-75" />
                      <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[var(--accent)]" />
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="space-y-2.5 pt-4 border-t border-[var(--border-hairline)]">
          <PWAInstallButton language={settings.language} />
          <button
            type="button"
            onClick={() => setShowAboutModal(true)}
            className="w-full min-h-[42px] px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--accent)] flex items-center justify-center gap-2 transition-colors"
          >
            <Info className="w-4 h-4 text-[var(--accent)]" />
            <span>{t.stats.aboutTitle}</span>
          </button>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() =>
                setSettings((s) => ({
                  ...s,
                  theme: s.theme === 'dark' ? 'light' : 'dark',
                }))
              }
              className="min-h-[42px] rounded-xl bg-[var(--bg-surface-tonal)] text-xs font-medium text-[var(--text-primary)] flex items-center justify-center gap-1.5 hover:bg-[var(--bg-surface-elevated)]"
            >
              {settings.theme === 'dark' ? (
                <Sun className="w-4 h-4" />
              ) : (
                <Moon className="w-4 h-4" />
              )}
              <span>{settings.theme === 'dark' ? 'Light' : 'Dark'}</span>
            </button>

            <button
              type="button"
              onClick={() =>
                setSettings((s) => ({
                  ...s,
                  language: s.language === 'fa' ? 'en' : 'fa',
                }))
              }
              className="min-h-[42px] rounded-xl bg-[var(--bg-surface-tonal)] text-xs font-medium text-[var(--text-primary)] flex items-center justify-center gap-1.5 hover:bg-[var(--bg-surface-elevated)]"
            >
              <Globe className="w-4 h-4" />
              <span>{settings.language === 'fa' ? 'EN' : 'فارسی'}</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Compact Top App Bar (52px, keeps combined sticky height <= 15%) */}
      <header className="lg:hidden h-[54px] shrink-0 px-3.5 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)]/85 backdrop-blur-xl flex items-center justify-between gap-2 z-30 shadow-[0_1px_0_rgba(255,255,255,0.03)]">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-[var(--accent-soft)] p-0.5 ring-1 ring-[var(--accent)]/20 flex items-center justify-center shrink-0">
            <img
              src="/icon.svg"
              alt="9Router"
              className="w-full h-full rounded-[10px]"
            />
          </div>
          <span className="text-[15px] font-bold tracking-tight text-[var(--text-primary)] whitespace-nowrap truncate">
            {t.appName}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <PWAInstallButton language={settings.language} compact />
          <button
            type="button"
            onClick={() => setShowAboutModal(true)}
            aria-label={t.stats.aboutTitle}
            className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:text-[var(--accent)] hover:bg-[var(--bg-surface-tonal)]"
          >
            <Info className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() =>
              setSettings((s) => ({
                ...s,
                language: s.language === 'fa' ? 'en' : 'fa',
              }))
            }
            aria-label={t.stats.language}
            className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-tonal)]"
          >
            {settings.language === 'fa' ? 'EN' : 'فا'}
          </button>
          <button
            type="button"
            onClick={() =>
              setSettings((s) => ({
                ...s,
                theme: s.theme === 'dark' ? 'light' : 'dark',
              }))
            }
            aria-label={t.stats.theme}
            className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-tonal)]"
          >
            {settings.theme === 'dark' ? (
              <Sun className="w-4 h-4" />
            ) : (
              <Moon className="w-4 h-4" />
            )}
          </button>
        </div>
      </header>

      {/* Main Active Workspace */}
      <div className="flex-1 min-h-0 min-w-0 flex flex-col overflow-hidden">
        {/* First-launch native non-destructive migration prompt (visible on any tab if pending) */}
        {pendingMigration?.pending && activeTab !== 'files' && (
          <div className="px-4 py-2.5 bg-[var(--accent-soft)] border-b border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-2.5 shrink-0">
            <div className="text-xs text-[var(--text-primary)] min-w-0 flex-1">
              <span className="font-semibold">
                {t.files.migrationTitle} ({pendingMigration.fileCount}):{' '}
              </span>
              <span className="text-[var(--text-secondary)]">{t.files.migrationDesc}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={migratingWorkspace}
                onClick={handleRunNativeMigration}
                className="min-h-[34px] px-3 rounded-xl bg-[var(--accent)] text-[var(--accent-on)] text-xs font-medium disabled:opacity-60"
              >
                {migratingWorkspace ? t.files.migrating : t.files.migrateNow}
              </button>
              <button
                type="button"
                disabled={migratingWorkspace}
                onClick={handleDismissNativeMigration}
                className="min-h-[34px] px-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-secondary)]"
              >
                {t.files.migrateLater}
              </button>
            </div>
          </div>
        )}

        {workspaceSwitchNotice && (
          <div className="px-4 py-2 bg-amber-500/15 border-b border-amber-500/30 text-xs text-amber-700 dark:text-amber-300 flex items-center gap-2 shrink-0">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{workspaceSwitchNotice}</span>
          </div>
        )}

        <main className="flex-1 min-h-0 min-w-0 overflow-hidden relative">
          {/* Keep-alive tab containers: once mounted, views remain mounted and hidden via CSS */}
          <div
            className={activeTab === 'agent' ? 'h-full w-full' : 'hidden'}
            aria-hidden={activeTab !== 'agent'}
          >
            <AgentView
              language={settings.language}
              rtkCompression={settings.rtkCompression}
              changeApprovalMode={settings.changeApprovalMode}
              providers={providers}
              combos={combos}
              activeRoute={activeRoute}
              sessions={sessions}
              activeSessionId={activeSessionId}
              workspaceNodes={workspaceNodes}
              checkpoints={checkpoints}
              draftInjection={draftInjection}
              onConsumeDraftInjection={() => setDraftInjection(null)}
              onSelectActiveRoute={handleSelectActiveRoute}
              onSelectSession={setActiveSessionId}
              onCreateSession={handleCreateSession}
              onDeleteSession={handleDeleteSession}
              onUpdateSession={handleUpdateSession}
              onUpdateProviders={handleUpdateProviders}
              onLogUsage={handleLogUsage}
              onRefreshWorkspace={refreshWorkspace}
              onNavigateFiles={() => selectTab('files')}
              onBusyChange={setAgentRunning}
            />
          </div>

          {visitedTabs.has('files') && (
            <div
              className={activeTab === 'files' ? 'h-full w-full' : 'hidden'}
              aria-hidden={activeTab !== 'files'}
            >
              <Suspense
                fallback={
                  <div className="h-full w-full flex items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-muted)]">
                    <Loader2 className="w-5 h-5 animate-spin" />
                  </div>
                }
              >
                <FilesView
                  language={settings.language}
                  nodes={workspaceNodes}
                  checkpoints={checkpoints}
                  workspaceRootInfo={workspaceRootInfo}
                  switchingWorkspaceRoot={switchingWorkspaceRoot}
                  onChooseWorkspaceFolder={handleChooseWorkspaceFolder}
                  onResetWorkspaceFolder={handleResetWorkspaceFolder}
                  onRefreshWorkspace={refreshWorkspace}
                  onSendFileToAgent={handleSendFileToAgent}
                  pendingMigration={pendingMigration}
                  migratingWorkspace={migratingWorkspace}
                  onRunMigration={handleRunNativeMigration}
                  onDismissMigration={handleDismissNativeMigration}
                />
              </Suspense>
            </div>
          )}

          {visitedTabs.has('router') && (
            <div
              className={activeTab === 'router' ? 'h-full w-full' : 'hidden'}
              aria-hidden={activeTab !== 'router'}
            >
              <Suspense
                fallback={
                  <div className="h-full w-full flex items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-muted)]">
                    <Loader2 className="w-5 h-5 animate-spin" />
                  </div>
                }
              >
                <RouterView
                  language={settings.language}
                  providers={providers}
                  combos={combos}
                  activeRoute={activeRoute}
                  onUpdateProviders={handleUpdateProviders}
                  onUpdateCombos={handleUpdateCombos}
                  onSelectActiveRoute={handleSelectActiveRoute}
                />
              </Suspense>
            </div>
          )}

          {visitedTabs.has('stats') && (
            <div
              className={activeTab === 'stats' ? 'h-full w-full' : 'hidden'}
              aria-hidden={activeTab !== 'stats'}
            >
              <Suspense
                fallback={
                  <div className="h-full w-full flex items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-muted)]">
                    <Loader2 className="w-5 h-5 animate-spin" />
                  </div>
                }
              >
                <StatsMoreView
                  settings={settings}
                  usageLogs={usageLogs}
                  providers={providers}
                  vaultWarnings={vaultWarnings}
                  workspaceRootInfo={workspaceRootInfo}
                  switchingWorkspaceRoot={switchingWorkspaceRoot}
                  onChooseWorkspaceFolder={handleChooseWorkspaceFolder}
                  onResetWorkspaceFolder={handleResetWorkspaceFolder}
                  onUpdateSettings={setSettings}
                  onUpdateProviders={handleUpdateProviders}
                  onClearLogs={handleClearLogs}
                  onVaultWarningsChange={setVaultWarnings}
                  onLockVault={handleLockVault}
                />
              </Suspense>
            </div>
          )}
        </main>
      </div>

      {/* Mobile Android Thumb-Zone Bottom Navigation Bar (Material 3 4-Tab) */}
      <nav className="lg:hidden shrink-0 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)]/90 backdrop-blur-xl grid grid-cols-4 items-center pb-safe z-30 shadow-[0_-4px_20px_rgba(0,0,0,0.12)]">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          const showRunningDot = item.id === 'agent' && agentRunning;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => selectTab(item.id)}
              className={`min-h-[60px] flex flex-col items-center justify-center gap-1 ${
                active ? 'text-[var(--accent)]' : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              }`}
            >
              <span
                className={`relative px-4 py-1.5 rounded-full transition-[background-color,transform] duration-200 ${
                  active ? 'bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/20' : ''
                }`}
              >
                <Icon className="w-5 h-5" />
                {showRunningDot && (
                  <span
                    title={t.agent.runningInBackground}
                    aria-label={t.agent.runningInBackground}
                    className="absolute top-0.5 end-2 flex h-2 w-2"
                  >
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--accent)] opacity-75" />
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-[var(--accent)]" />
                  </span>
                )}
              </span>
              <span
                className={`text-[11px] leading-none whitespace-nowrap ${
                  active ? 'font-semibold' : 'font-medium'
                }`}
              >
                {item.label}
              </span>
            </button>
          );
        })}
      </nav>

      <OfflineIndicator
        language={settings.language}
        onWorkspaceSynced={refreshWorkspace}
      />

      {/* Non-Destructive Workspace Root Switch Confirmation Dialog */}
      {pendingRootSwitch && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t.files.safSwitchTitle}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-sm p-4"
        >
          <div className="w-full max-w-md rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-6 space-y-4 shadow-2xl">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
                <FolderOpen className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-semibold text-[var(--text-primary)]">
                  {t.files.safSwitchTitle}
                </h3>
                <div className="text-xs font-mono text-[var(--accent)] truncate" dir="ltr">
                  {pendingRootSwitch.kind === 'saf'
                    ? `SAF · ${pendingRootSwitch.folder.name}`
                    : 'Documents/9Router'}
                </div>
              </div>
            </div>

            <p className="text-xs leading-5 text-[var(--text-secondary)]">
              {t.files.safSwitchDesc}
            </p>
            <p className="text-[11px] leading-4 text-[var(--text-muted)]">
              {t.files.workspaceScopeNote}
            </p>

            <div className="flex flex-col sm:flex-row sm:justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={switchingWorkspaceRoot}
                onClick={() => setPendingRootSwitch(null)}
                className="min-h-[42px] px-4 rounded-xl text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-tonal)]"
              >
                {t.files.cancel}
              </button>
              <button
                type="button"
                disabled={switchingWorkspaceRoot}
                onClick={() => handleConfirmRootSwitch(false)}
                className="min-h-[42px] px-4 rounded-xl bg-[var(--bg-surface-tonal)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)] disabled:opacity-50"
              >
                {t.files.safSwitchOnly}
              </button>
              <button
                type="button"
                disabled={switchingWorkspaceRoot}
                onClick={() => handleConfirmRootSwitch(true)}
                className="min-h-[42px] px-4 rounded-xl bg-[var(--accent)] text-[var(--accent-on)] text-xs font-semibold disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
              >
                {switchingWorkspaceRoot && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{t.files.safSwitchAndCopy}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {backToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-20 lg:bottom-8 left-1/2 -translate-x-1/2 z-[60] px-4 py-2.5 rounded-2xl bg-[var(--text-primary)] text-[var(--bg-canvas)] text-xs font-medium shadow-xl whitespace-nowrap pointer-events-none"
        >
          {backToast}
        </div>
      )}

      {showAboutModal && (
        <Suspense fallback={null}>
          <About
            language={settings.language}
            variant="modal"
            onClose={() => setShowAboutModal(false)}
          />
        </Suspense>
      )}
    </div>
  );
}

export default function App() {
  return (
    <AppErrorBoundary>
      <AppContent />
    </AppErrorBoundary>
  );
}
