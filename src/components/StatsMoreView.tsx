import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Coins,
  Download,
  ExternalLink,
  FolderOpen,
  Gauge,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  Moon,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
  Upload,
} from 'lucide-react';
import { getCopy } from '../i18n';
import {
  changeMasterPassword,
  clearVaultMigrationWarnings,
  disableMasterPassword,
  enableMasterPassword,
  getVaultMode,
  getVaultStorageBackendLabel,
} from '../lib/cryptoVault';
import { isNativeWorkspace, type WorkspaceRootInfo } from '../lib/workspaceDb';
import type { AccentSeed, AppSettings, ProviderConfig, UsageRecord } from '../types';
import { About } from './About';
import { PWAInstallButton } from './PWAInstallButton';

interface StatsMoreViewProps {
  settings: AppSettings;
  usageLogs: UsageRecord[];
  providers: ProviderConfig[];
  vaultWarnings: string[];
  workspaceRootInfo: WorkspaceRootInfo;
  switchingWorkspaceRoot?: boolean;
  onChooseWorkspaceFolder: () => Promise<void>;
  onResetWorkspaceFolder: () => void;
  onUpdateSettings: (next: AppSettings) => void;
  onUpdateProviders: (next: ProviderConfig[]) => void;
  onClearLogs: () => void;
  onVaultWarningsChange: (warnings: string[]) => void;
  onLockVault: () => void;
}

type UsageTimeRange = 'today' | '7d' | '30d' | 'all';

const TIME_RANGE_OPTIONS: Array<{ id: UsageTimeRange; fa: string; en: string }> = [
  { id: 'today', fa: 'امروز', en: 'Today' },
  { id: '7d', fa: '۷ روز', en: '7d' },
  { id: '30d', fa: '۳۰ روز', en: '30d' },
  { id: 'all', fa: 'کل', en: 'All' },
];

const ACCENT_SEEDS: Array<{ id: AccentSeed; color: string; fa: string; en: string }> = [
  { id: 'teal', color: '#0f766e', fa: 'زمردی', en: 'Emerald' },
  { id: 'indigo', color: '#4338ca', fa: 'نیلی', en: 'Indigo' },
  { id: 'terracotta', color: '#b45309', fa: 'سفالی', en: 'Amber' },
  { id: 'slate', color: '#334155', fa: 'سربی', en: 'Slate' },
];

export const StatsMoreView: React.FC<StatsMoreViewProps> = ({
  settings,
  usageLogs,
  providers,
  vaultWarnings,
  workspaceRootInfo,
  switchingWorkspaceRoot = false,
  onChooseWorkspaceFolder,
  onResetWorkspaceFolder,
  onUpdateSettings,
  onUpdateProviders,
  onClearLogs,
  onVaultWarningsChange,
  onLockVault,
}) => {
  const t = getCopy(settings.language);
  const nativeMode = isNativeWorkspace();
  const [timeRange, setTimeRange] = useState<UsageTimeRange>('all');
  const [vaultFormMode, setVaultFormMode] = useState<'none' | 'enable' | 'change' | 'disable'>('none');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [vaultBusy, setVaultBusy] = useState(false);
  const [vaultFeedback, setVaultFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<{
    tag: string;
    name: string;
    apkUrl: string;
    releaseUrl: string;
    publishedAt?: string;
  } | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    setUpdateError(null);
    try {
      const res = await fetch(
        'https://api.github.com/repos/mohsen-niksirat/9router-android/releases/latest',
        { headers: { Accept: 'application/vnd.github+json' } }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        tag_name?: string;
        name?: string;
        html_url?: string;
        published_at?: string;
        assets?: Array<{ name?: string; browser_download_url?: string }>;
      };
      const apkAsset = data.assets?.find((a) => a.name?.toLowerCase().endsWith('.apk'));
      setUpdateInfo({
        tag: data.tag_name || 'latest',
        name: data.name || data.tag_name || 'Release',
        apkUrl: apkAsset?.browser_download_url || data.html_url || 'https://github.com/mohsen-niksirat/9router-android/releases/latest',
        releaseUrl: data.html_url || 'https://github.com/mohsen-niksirat/9router-android/releases/latest',
        publishedAt: data.published_at,
      });
    } catch (err) {
      setUpdateError(
        err instanceof Error
          ? err.message
          : settings.language === 'fa'
            ? 'خطا در بررسی نسخه جدید'
            : 'Failed to check for updates'
      );
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleExportBackup = () => {
    try {
      const payload = {
        format: '9router-backup-v1',
        exportedAt: new Date().toISOString(),
        settings,
        providers,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `9router-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setBackupNotice(
        settings.language === 'fa' ? 'فایل بکاپ دانلود شد.' : 'Backup JSON downloaded.'
      );
      setTimeout(() => setBackupNotice(null), 3000);
    } catch {
      setBackupNotice(settings.language === 'fa' ? 'خطا در خروجی بکاپ.' : 'Backup export failed.');
    }
  };

  const handleImportBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || '{}')) as {
          format?: string;
          settings?: AppSettings;
          providers?: ProviderConfig[];
        };
        if (parsed.format !== '9router-backup-v1') {
          throw new Error('Invalid backup format');
        }
        if (parsed.settings) onUpdateSettings({ ...settings, ...parsed.settings });
        if (Array.isArray(parsed.providers) && parsed.providers.length > 0) {
          onUpdateProviders(parsed.providers);
        }
        setBackupNotice(
          settings.language === 'fa'
            ? 'بکاپ با موفقیت بازیابی شد.'
            : 'Backup restored successfully.'
        );
        setTimeout(() => setBackupNotice(null), 3500);
      } catch {
        setBackupNotice(
          settings.language === 'fa'
            ? 'فایل بکاپ نامعتبر است.'
            : 'Invalid backup file.'
        );
      }
    };
    reader.readAsText(file);
  };

  const vaultMode = getVaultMode();
  const vaultBackend = getVaultStorageBackendLabel();

  const vaultModeLabel =
    vaultBackend === 'master-password'
      ? t.stats.vaultModeMaster
      : vaultBackend === 'android-keystore'
        ? t.stats.vaultModeKeystore
        : t.stats.vaultModeWebSeed;

  const resetVaultForm = () => {
    setVaultFormMode('none');
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
  };

  const handleVaultSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setVaultFeedback(null);

    if ((vaultFormMode === 'enable' || vaultFormMode === 'change') && newPassword !== confirmPassword) {
      setVaultFeedback({ ok: false, text: t.stats.vaultPasswordMismatch });
      return;
    }

    setVaultBusy(true);
    try {
      let res: { ok: boolean; error?: string };
      if (vaultFormMode === 'enable') {
        res = await enableMasterPassword(newPassword, providers, onUpdateProviders);
      } else if (vaultFormMode === 'change') {
        res = await changeMasterPassword(currentPassword, newPassword, providers, onUpdateProviders);
      } else if (vaultFormMode === 'disable') {
        res = await disableMasterPassword(currentPassword, providers, onUpdateProviders);
      } else {
        return;
      }

      if (!res.ok) {
        setVaultFeedback({ ok: false, text: res.error || t.common.failed });
        return;
      }

      onVaultWarningsChange([]);
      setVaultFeedback({ ok: true, text: t.stats.vaultUpdatedToast });
      resetVaultForm();
    } catch (err) {
      setVaultFeedback({
        ok: false,
        text: err instanceof Error ? err.message : t.common.failed,
      });
    } finally {
      setVaultBusy(false);
    }
  };

  const filteredLogs = useMemo(() => {
    if (timeRange === 'all') return usageLogs;
    const now = Date.now();
    if (timeRange === 'today') {
      const d = new Date(now);
      const startOfDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      return usageLogs.filter((r) => r.timestamp >= startOfDay);
    }
    const days = timeRange === '7d' ? 7 : 30;
    const cutoff = now - days * 24 * 60 * 60 * 1000;
    return usageLogs.filter((r) => r.timestamp >= cutoff);
  }, [usageLogs, timeRange]);

  const summary = useMemo(() => {
    const totalRequests = filteredLogs.length;
    const totalTokens = filteredLogs.reduce((acc, r) => acc + r.totalTokens, 0);
    const savedTokens = filteredLogs.reduce((acc, r) => acc + r.rtkSavedTokens, 0);
    const avgLatency =
      totalRequests > 0
        ? Math.round(filteredLogs.reduce((acc, r) => acc + r.latencyMs, 0) / totalRequests)
        : 0;

    const byProviderMap = new Map<
      string,
      { name: string; requests: number; successes: number; tokens: number; totalMs: number }
    >();
    for (const r of filteredLogs) {
      const existing = byProviderMap.get(r.providerId) ?? {
        name: r.providerName,
        requests: 0,
        successes: 0,
        tokens: 0,
        totalMs: 0,
      };
      existing.requests += 1;
      if (r.success) existing.successes += 1;
      existing.tokens += r.totalTokens;
      existing.totalMs += r.latencyMs;
      byProviderMap.set(r.providerId, existing);
    }

    return {
      totalRequests,
      totalTokens,
      savedTokens,
      avgLatency,
      providers: Array.from(byProviderMap.values()),
    };
  }, [filteredLogs]);

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-5xl mx-auto p-4 sm:p-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-bold text-[var(--text-primary)]">{t.stats.title}</h2>
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="radiogroup"
              aria-label={settings.language === 'fa' ? 'بازه زمانی آمار' : 'Usage time range'}
              className="inline-flex items-center p-1 rounded-2xl bg-[var(--bg-surface-tonal)] border border-[var(--border-hairline)]"
            >
              {TIME_RANGE_OPTIONS.map((opt) => {
                const active = timeRange === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setTimeRange(opt.id)}
                    className={`min-h-[44px] px-3.5 rounded-xl text-xs font-medium transition-all duration-150 tabular-nums whitespace-nowrap ${
                      active
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {settings.language === 'fa' ? opt.fa : opt.en}
                  </button>
                );
              })}
            </div>
            {usageLogs.length > 0 && (
              <button
                type="button"
                onClick={onClearLogs}
                className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-xl text-xs font-medium text-[var(--text-secondary)] hover:text-red-500 hover:bg-[var(--bg-surface-tonal)] transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{t.stats.clearLogs}</span>
              </button>
            )}
          </div>
        </div>

        {/* KPI Row (Real Logged Telemetry, Tabular Numerals) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="surface-card rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-4 flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--text-muted)]">{t.stats.totalRequests}</span>
              <span className="w-7 h-7 rounded-xl bg-[var(--bg-surface-tonal)] text-[var(--text-secondary)] flex items-center justify-center shrink-0">
                <Activity className="w-3.5 h-3.5" />
              </span>
            </div>
            <div className="text-2xl font-bold tracking-tight text-[var(--text-primary)] tabular-nums">
              {summary.totalRequests.toLocaleString()}
            </div>
          </div>
          <div className="surface-card rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-4 flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--text-muted)]">{t.stats.totalTokens}</span>
              <span className="w-7 h-7 rounded-xl bg-[var(--bg-surface-tonal)] text-[var(--text-secondary)] flex items-center justify-center shrink-0">
                <Coins className="w-3.5 h-3.5" />
              </span>
            </div>
            <div className="text-2xl font-bold tracking-tight text-[var(--text-primary)] tabular-nums">
              {summary.totalTokens.toLocaleString()}
            </div>
          </div>
          <div className="surface-card rounded-3xl bg-[var(--bg-surface)] border border-[var(--accent)]/25 p-4 flex flex-col justify-between gap-2 relative overflow-hidden">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--text-muted)]">{t.stats.savedTokens}</span>
              <span className="w-7 h-7 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
                <Sparkles className="w-3.5 h-3.5" />
              </span>
            </div>
            <div className="text-2xl font-bold tracking-tight text-[var(--accent)] tabular-nums">
              {summary.savedTokens.toLocaleString()}
            </div>
          </div>
          <div className="surface-card rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-4 flex flex-col justify-between gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--text-muted)]">{t.stats.avgLatency}</span>
              <span className="w-7 h-7 rounded-xl bg-[var(--bg-surface-tonal)] text-[var(--text-secondary)] flex items-center justify-center shrink-0">
                <Gauge className="w-3.5 h-3.5" />
              </span>
            </div>
            <div className="text-2xl font-bold tracking-tight text-[var(--text-primary)] tabular-nums">
              {summary.avgLatency}{' '}
              <span className="text-xs font-normal text-[var(--text-muted)]">{t.common.ms}</span>
            </div>
          </div>
        </div>

        {/* Settings + About 2-Column Responsive Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Appearance, Key Vault Security & App Controls */}
          <section className="surface-card lg:col-span-6 rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-5 sm:p-6 space-y-5">
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              {t.stats.settingsTitle}
            </h3>

            {/* Language Switch */}
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
                <Globe className="w-4 h-4 text-[var(--accent)]" />
                <span>{t.stats.language}</span>
              </div>
              <div className="flex items-center p-1 rounded-xl bg-[var(--bg-surface-tonal)]">
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ ...settings, language: 'fa' })}
                  className={`min-h-[38px] px-3 rounded-lg text-xs font-medium transition-colors ${
                    settings.language === 'fa'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  فارسی (RTL)
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ ...settings, language: 'en' })}
                  className={`min-h-[38px] px-3 rounded-lg text-xs font-medium transition-colors ${
                    settings.language === 'en'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  English (LTR)
                </button>
              </div>
            </div>

            {/* Dual Theme Switch */}
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
                {settings.theme === 'dark' ? (
                  <Moon className="w-4 h-4 text-[var(--accent)]" />
                ) : (
                  <Sun className="w-4 h-4 text-[var(--accent)]" />
                )}
                <span>{t.stats.theme}</span>
              </div>
              <div className="flex items-center p-1 rounded-xl bg-[var(--bg-surface-tonal)]">
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ ...settings, theme: 'dark' })}
                  className={`min-h-[38px] px-3 rounded-lg text-xs font-medium transition-colors ${
                    settings.theme === 'dark'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  {t.stats.themeDark}
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ ...settings, theme: 'light' })}
                  className={`min-h-[38px] px-3 rounded-lg text-xs font-medium transition-colors ${
                    settings.theme === 'light'
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                      : 'text-[var(--text-muted)]'
                  }`}
                >
                  {t.stats.themeLight}
                </button>
              </div>
            </div>

            {/* Material You Tonal Seed */}
            <div className="space-y-2.5">
              <div className="text-sm text-[var(--text-secondary)]">{t.stats.accentColor}</div>
              <div className="grid grid-cols-4 gap-2">
                {ACCENT_SEEDS.map((seed) => {
                  const selected = settings.accentSeed === seed.id;
                  return (
                    <button
                      key={seed.id}
                      type="button"
                      onClick={() => onUpdateSettings({ ...settings, accentSeed: seed.id })}
                      className={`min-h-[44px] px-2 rounded-xl border flex items-center justify-center gap-2 text-xs font-medium transition-colors ${
                        selected
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                          : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]'
                      }`}
                    >
                      <span
                        className="w-3.5 h-3.5 rounded-full shrink-0"
                        style={{ backgroundColor: seed.color }}
                      />
                      <span>{settings.language === 'fa' ? seed.fa : seed.en}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* RTK Token Compression Toggle */}
            <div className="flex items-center justify-between gap-3 pt-3 border-t border-[var(--border-hairline)]">
              <span className="text-sm text-[var(--text-secondary)]">{t.stats.rtkToggle}</span>
              <button
                type="button"
                role="switch"
                aria-checked={settings.rtkCompression}
                aria-label={t.stats.rtkToggle}
                onClick={() =>
                  onUpdateSettings({ ...settings, rtkCompression: !settings.rtkCompression })
                }
                className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full border p-0.5 transition-colors ${
                  settings.rtkCompression
                    ? 'bg-[var(--accent)] border-[var(--accent)]'
                    : 'bg-[var(--bg-surface-tonal)] border-[var(--border-strong)]'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200 ${
                    settings.rtkCompression
                      ? settings.language === 'fa'
                        ? '-translate-x-5'
                        : 'translate-x-5'
                      : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            {/* Change Approval Setting (Ask every time vs Accept all) */}
            <div className="pt-4 border-t border-[var(--border-hairline)] space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                  <ShieldCheck className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  <span>{t.stats.changeApprovalTitle}</span>
                </div>
                <div
                  role="radiogroup"
                  aria-label={t.stats.changeApprovalTitle}
                  className="flex items-center p-1 rounded-xl bg-[var(--bg-surface-tonal)]"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={settings.changeApprovalMode === 'ask'}
                    onClick={() =>
                      onUpdateSettings({ ...settings, changeApprovalMode: 'ask' })
                    }
                    className={`min-h-[36px] px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                      settings.changeApprovalMode === 'ask'
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                        : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {t.stats.changeApprovalAsk}
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={settings.changeApprovalMode === 'accept-all'}
                    onClick={() =>
                      onUpdateSettings({ ...settings, changeApprovalMode: 'accept-all' })
                    }
                    className={`min-h-[36px] px-3 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                      settings.changeApprovalMode === 'accept-all'
                        ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300 font-semibold shadow-xs'
                        : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {t.stats.changeApprovalAcceptAll}
                  </button>
                </div>
              </div>
              <p className="text-xs leading-5 text-[var(--text-secondary)]">
                {t.stats.changeApprovalDesc}
              </p>
            </div>

            {/* Key Vault Security & Optional Master Password */}
            <div className="pt-4 border-t border-[var(--border-hairline)] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                  <ShieldCheck className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  <span>{t.stats.vaultTitle}</span>
                </div>
                {vaultMode === 'master-password' && (
                  <button
                    type="button"
                    onClick={onLockVault}
                    className="inline-flex items-center gap-1.5 min-h-[34px] px-2.5 rounded-xl bg-[var(--bg-surface-tonal)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)]"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>{t.stats.vaultLockNow}</span>
                  </button>
                )}
              </div>

              <div className="text-xs text-[var(--text-secondary)] rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] px-3.5 py-2.5">
                {vaultModeLabel}
              </div>

              {/* Visible Migration Warning Banner (never silently drop keys) */}
              {vaultWarnings.length > 0 && (
                <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-600 dark:text-amber-400">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>{t.stats.vaultWarningsTitle}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        clearVaultMigrationWarnings();
                        onVaultWarningsChange([]);
                      }}
                      className="text-[11px] font-medium text-amber-700 dark:text-amber-300 underline"
                    >
                      {t.stats.vaultDismissWarnings}
                    </button>
                  </div>
                  <ul className="space-y-1 text-[11px] text-[var(--text-secondary)] list-disc ps-4">
                    {vaultWarnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}

              {vaultFeedback && (
                <div
                  className={`text-xs rounded-xl px-3 py-2 border ${
                    vaultFeedback.ok
                      ? 'bg-[var(--accent-soft)] border-[var(--accent)]/30 text-[var(--accent)]'
                      : 'bg-red-500/10 border-red-500/30 text-red-600 dark:text-red-400'
                  }`}
                >
                  {vaultFeedback.text}
                </div>
              )}

              {vaultFormMode === 'none' ? (
                <div className="flex flex-wrap items-center gap-2">
                  {vaultMode === 'device-seed' ? (
                    <button
                      type="button"
                      onClick={() => {
                        setVaultFeedback(null);
                        setVaultFormMode('enable');
                      }}
                      className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-xl bg-[var(--accent)] text-[var(--accent-on)] text-xs font-medium"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>{t.stats.vaultSetPassword}</span>
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setVaultFeedback(null);
                          setVaultFormMode('change');
                        }}
                        className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl bg-[var(--bg-surface-tonal)] text-xs font-medium text-[var(--text-primary)]"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        <span>{t.stats.vaultChangePassword}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setVaultFeedback(null);
                          setVaultFormMode('disable');
                        }}
                        className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-secondary)] hover:text-red-500"
                      >
                        <span>{t.stats.vaultRemovePassword}</span>
                      </button>
                    </>
                  )}
                </div>
              ) : (
                <form
                  onSubmit={handleVaultSubmit}
                  className="rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] p-3.5 space-y-2.5"
                >
                  {(vaultFormMode === 'change' || vaultFormMode === 'disable') && (
                    <input
                      type="password"
                      autoComplete="current-password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      placeholder={t.stats.vaultCurrentPassword}
                      required
                      className="w-full min-h-[40px] px-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                    />
                  )}
                  {(vaultFormMode === 'enable' || vaultFormMode === 'change') && (
                    <>
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        placeholder={t.stats.vaultNewPassword}
                        minLength={6}
                        required
                        className="w-full min-h-[40px] px-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                      />
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        placeholder={t.stats.vaultConfirmPassword}
                        minLength={6}
                        required
                        className="w-full min-h-[40px] px-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                      />
                    </>
                  )}
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={vaultBusy}
                      onClick={resetVaultForm}
                      className="min-h-[36px] px-3 rounded-xl text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-tonal)]"
                    >
                      {t.files.cancel}
                    </button>
                    <button
                      type="submit"
                      disabled={vaultBusy}
                      className="min-h-[36px] px-4 rounded-xl bg-[var(--accent)] text-[var(--accent-on)] text-xs font-medium disabled:opacity-60"
                    >
                      {vaultBusy
                        ? t.stats.vaultUnlocking
                        : vaultFormMode === 'disable'
                          ? t.stats.vaultRemovePassword
                          : t.files.save}
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* Workspace Folder Root (Android SAF + Documents/9Router default) */}
            <div className="pt-4 border-t border-[var(--border-hairline)] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                  <FolderOpen className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  <span>{t.stats.workspaceFolderTitle}</span>
                </div>
                <span
                  className="text-[11px] font-mono text-[var(--accent)] truncate max-w-[180px]"
                  dir="ltr"
                  title={workspaceRootInfo.label}
                >
                  {workspaceRootInfo.label}
                </span>
              </div>

              <p className="text-xs leading-5 text-[var(--text-secondary)]">
                {nativeMode ? t.files.workspaceScopeNote : t.files.safWebHint}
              </p>

              {workspaceRootInfo.grantStatus === 'needs-repick' && (
                <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-600 dark:text-amber-400">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>{t.files.safRepickTitle}</span>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)]">
                    {t.files.safRepickDesc}
                  </p>
                </div>
              )}

              {nativeMode && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={switchingWorkspaceRoot}
                    onClick={onChooseWorkspaceFolder}
                    className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-xl bg-[var(--accent)] text-[var(--accent-on)] text-xs font-medium disabled:opacity-60"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    <span>
                      {workspaceRootInfo.grantStatus === 'needs-repick'
                        ? t.files.safRepickBtn
                        : t.files.chooseFolder}
                    </span>
                  </button>
                  {(workspaceRootInfo.kind === 'saf' ||
                    workspaceRootInfo.grantStatus === 'needs-repick') && (
                    <button
                      type="button"
                      disabled={switchingWorkspaceRoot}
                      onClick={onResetWorkspaceFolder}
                      className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-tonal)] disabled:opacity-60"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>{t.files.resetDefaultFolder}</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* In-App GitHub Release Updater & Config Backup/Restore */}
            <div className="pt-4 border-t border-[var(--border-hairline)] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
                  <RefreshCw className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  <span>
                    {settings.language === 'fa'
                      ? 'بروزرسانی برنامه و بکاپ'
                      : 'App Updates & Backup'}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={checkingUpdate}
                  onClick={() => void handleCheckUpdate()}
                  className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-xl bg-[var(--bg-surface-tonal)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)] disabled:opacity-60"
                >
                  {checkingUpdate ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {settings.language === 'fa' ? 'بررسی نسخه جدید' : 'Check Updates'}
                  </span>
                </button>
              </div>

              {updateError && (
                <div className="text-xs text-red-500">{updateError}</div>
              )}

              {updateInfo && (
                <div className="rounded-2xl border border-[var(--accent)]/30 bg-[var(--accent-soft)] p-3 flex flex-wrap items-center justify-between gap-2.5">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[var(--text-primary)] font-mono" dir="ltr">
                      {updateInfo.tag}
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)] truncate">
                      {updateInfo.name}
                    </div>
                  </div>
                  <a
                    href={updateInfo.apkUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-xl bg-[var(--accent)] text-[var(--accent-on)] text-xs font-semibold"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{settings.language === 'fa' ? 'دانلود APK' : 'Download APK'}</span>
                    <ExternalLink className="w-3 h-3 opacity-80" />
                  </a>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportBackup}
                  className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent)]"
                >
                  <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>
                    {settings.language === 'fa' ? 'خروجی بکاپ (JSON)' : 'Export Backup (JSON)'}
                  </span>
                </button>
                <label className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent)] cursor-pointer">
                  <Upload className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>
                    {settings.language === 'fa' ? 'بازیابی بکاپ' : 'Restore Backup'}
                  </span>
                  <input
                    type="file"
                    accept="application/json,.json"
                    onChange={handleImportBackup}
                    className="hidden"
                  />
                </label>
              </div>

              {backupNotice && (
                <div className="text-xs text-[var(--accent)] font-medium">{backupNotice}</div>
              )}
            </div>

            {/* PWA Install Action */}
            <div className="pt-2 border-t border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-3">
              <span className="text-sm text-[var(--text-secondary)]">{t.stats.installPwa}</span>
              <PWAInstallButton language={settings.language} />
            </div>
          </section>

          {/* ABOUT & CREATOR SECTION (Mohsen Niksirat, GitHub & Telegram) */}
          <section className="lg:col-span-6">
            <About language={settings.language} variant="section" />
          </section>
        </div>

        {/* Provider Performance & Recent Routing Logs */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-5 space-y-3">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              {t.stats.providerBreakdown}
            </h3>
            {summary.providers.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">{t.stats.noLogs}</p>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)]">
                {summary.providers.map((p) => {
                  const rate = Math.round((p.successes / p.requests) * 100);
                  const avg = Math.round(p.totalMs / p.requests);
                  return (
                    <div
                      key={p.name}
                      className="py-2.5 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="font-medium text-[var(--text-primary)] truncate">
                        {p.name}
                      </div>
                      <div className="text-[var(--text-muted)] tabular-nums shrink-0">
                        {p.requests} req · {rate}% · {avg} ms · {p.tokens.toLocaleString()} tok
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="lg:col-span-7 rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-5 space-y-3">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              {t.stats.recentLogs}
            </h3>
            {filteredLogs.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">{t.stats.noLogs}</p>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)] max-h-72 overflow-y-auto">
                {filteredLogs.slice(0, 25).map((log) => (
                  <div
                    key={log.id}
                    className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-[var(--text-primary)]">
                        {log.providerName}
                      </span>
                      <span className="text-[var(--text-muted)] font-mono ms-1.5" dir="ltr">
                        {log.model}
                      </span>
                    </div>
                    <div className="text-[var(--text-muted)] tabular-nums">
                      <span
                        className={
                          log.success ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500'
                        }
                      >
                        {log.success ? t.common.success : t.common.failed}
                      </span>
                      {' · '}
                      {log.latencyMs} ms
                      {' · '}
                      {log.totalTokens} {t.common.tokens}
                      {log.fallbackTriggered ? ' · Fallback' : ''}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
