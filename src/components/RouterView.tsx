import React, { useState } from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Check,
  Cloud,
  KeyRound,
  Layers,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { getCopy } from '../i18n';
import { checkProviderHealth, discoverProviderModels } from '../lib/routerEngine';
import { decryptSecret, encryptSecret, maskApiKey } from '../lib/cryptoVault';
import { useBackOverlay } from '../lib/backNavigation';
import {
  BASE_URL_PLACEHOLDER,
  sanitizeBaseUrlInput,
  validateProviderForm,
  type ProviderFormErrors,
} from '../lib/providerFormValidation';
import { PROVIDER_PRESETS } from '../lib/storage';
import type {
  ActiveRouteSelection,
  AppLanguage,
  ComboConfig,
  ComboTier,
  ProviderConfig,
  ProviderKeyEntry,
} from '../types';
import { SearchableModelPickerButton } from './SearchableModelPicker';

interface RouterViewProps {
  language: AppLanguage;
  providers: ProviderConfig[];
  combos: ComboConfig[];
  activeRoute: ActiveRouteSelection;
  onUpdateProviders: (next: ProviderConfig[]) => void;
  onUpdateCombos: (next: ComboConfig[]) => void;
  onSelectActiveRoute: (route: ActiveRouteSelection) => void;
}

export const RouterView: React.FC<RouterViewProps> = ({
  language,
  providers,
  combos,
  activeRoute,
  onUpdateProviders,
  onUpdateCombos,
  onSelectActiveRoute,
}) => {
  const t = getCopy(language);
  const [subTab, setSubTab] = useState<'providers' | 'combos' | 'gateway'>('providers');

  // Add / Edit Provider modal state
  const [showAddProvider, setShowAddProvider] = useState(false);
  const [editingProviderId, setEditingProviderId] = useState<string | null>(null);
  const [provName, setProvName] = useState('');
  const [provBaseUrl, setProvBaseUrl] = useState('');
  const [provModels, setProvModels] = useState('');
  const [provHeaders, setProvHeaders] = useState('');
  const [provNotes, setProvNotes] = useState('');
  const [provInitialKey, setProvInitialKey] = useState('');
  const [provKind, setProvKind] = useState<ProviderConfig['kind']>('custom');
  const [provFormErrors, setProvFormErrors] = useState<ProviderFormErrors>({});
  const [provSaveError, setProvSaveError] = useState<string | null>(null);
  const [savingProvider, setSavingProvider] = useState(false);

  // Inline Add Key inputs keyed by providerId
  const [newKeyInput, setNewKeyInput] = useState<Record<string, { label: string; key: string }>>({});
  const [editingModelsProvId, setEditingModelsProvId] = useState<string | null>(null);
  const [modelsDraft, setModelsDraft] = useState('');
  const [testingKeyId, setTestingKeyId] = useState<string | null>(null);
  const [discoveringProvId, setDiscoveringProvId] = useState<string | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [providerStatus, setProviderStatus] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});

  // Cloudflare Worker / Personal 9Router quick connect form
  const [gwName, setGwName] = useState('My 9Router Cloudflare Worker');
  const [gwUrl, setGwUrl] = useState('');
  const [gwToken, setGwToken] = useState('');
  const [gwBusy, setGwBusy] = useState(false);

  // Combo creator modal
  const [showAddCombo, setShowAddCombo] = useState(false);
  const [comboName, setComboName] = useState('');
  const [comboDesc, setComboDesc] = useState('');
  const [comboStrategy, setComboStrategy] = useState<ComboConfig['strategy']>('fallback-chain');
  const [comboTiers, setComboTiers] = useState<ComboTier[]>([
    {
      id: `tier_${Date.now()}`,
      providerId: 'builtin-gemini',
      model: 'gemini-2.5-flash',
      tierLabel: 'Tier 1',
    },
  ]);

  useBackOverlay(showAddProvider, () => setShowAddProvider(false), 'router-add-provider');
  useBackOverlay(showAddCombo, () => setShowAddCombo(false), 'router-add-combo');

  const notify = (text: string, ok = true) => {
    setFeedbackMsg({ text, ok });
    setTimeout(() => setFeedbackMsg(null), 4200);
  };

  const applyPreset = (preset: (typeof PROVIDER_PRESETS)[number]) => {
    setEditingProviderId(null);
    setProvName(preset.name);
    setProvBaseUrl(preset.baseUrl);
    setProvModels(preset.models.join(', '));
    setProvKind(preset.kind);
    setProvHeaders('');
    setProvNotes(preset.notes || '');
    setProvInitialKey('');
    setProvFormErrors({});
    setProvSaveError(null);
    setShowAddProvider(true);
  };

  const openEditProviderModal = (provider: ProviderConfig) => {
    setEditingProviderId(provider.id);
    setProvName(provider.name);
    setProvBaseUrl(provider.baseUrl ?? '');
    setProvModels(provider.models.join(', '));
    setProvHeaders(
      provider.customHeaders && Object.keys(provider.customHeaders).length > 0
        ? JSON.stringify(provider.customHeaders, null, 2)
        : ''
    );
    setProvNotes(provider.notes ?? '');
    setProvKind(provider.kind);
    setProvInitialKey('');
    setProvFormErrors({});
    setProvSaveError(null);
    setShowAddProvider(true);
  };

  const handleSaveCustomProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    setProvSaveError(null);
    const isBuiltInGeminiEdit = editingProviderId !== null && provKind === 'built-in-gemini';
    const validation = validateProviderForm({
      name: provName,
      baseUrl: provBaseUrl,
      modelsInput: provModels,
      customHeadersInput: provHeaders,
      requireBaseUrl: !isBuiltInGeminiEdit,
    });
    if (!validation.valid || !validation.normalized) {
      setProvFormErrors(validation.errors);
      if (validation.errors.baseUrl) {
        notify(
          language === 'fa'
            ? 'آدرس Base URL معتبر نیست (مثال: https://miarouter.online/v1)'
            : validation.errors.baseUrl,
          false
        );
      } else if (validation.errors.customHeaders) {
        notify(
          language === 'fa' ? 'فرمت JSON هدرها معتبر نیست' : validation.errors.customHeaders,
          false
        );
      }
      return;
    }

    setProvFormErrors({});
    const { name, baseUrl, models, defaultModel, customHeaders } = validation.normalized;

    setSavingProvider(true);
    try {
      const extraKeys: ProviderKeyEntry[] = [];
      if (provInitialKey.trim()) {
        extraKeys.push({
          id: `key_${Date.now()}`,
          label: language === 'fa' ? 'کلید اصلی' : 'Primary Key',
          maskedPreview: maskApiKey(provInitialKey),
          encryptedKey: await encryptSecret(provInitialKey.trim()),
          enabled: true,
          healthStatus: 'untested',
          usageCount: 0,
        });
      }

      if (editingProviderId) {
        const existing = providers.find((p) => p.id === editingProviderId);
        if (!existing) {
          throw new Error(language === 'fa' ? 'ارائه‌دهنده پیدا نشد' : 'Provider not found');
        }
        const nextDefaultModel = models.includes(existing.defaultModel)
          ? existing.defaultModel
          : defaultModel;
        const nextProvider: ProviderConfig = {
          ...existing,
          name,
          baseUrl: isBuiltInGeminiEdit ? existing.baseUrl : baseUrl,
          models,
          defaultModel: nextDefaultModel,
          customHeaders,
          notes: provNotes.trim() || undefined,
          keys: extraKeys.length > 0 ? [...existing.keys, ...extraKeys] : existing.keys,
        };

        onUpdateProviders(
          providers.map((p) => (p.id === editingProviderId ? nextProvider : p))
        );

        if (
          activeRoute.type === 'provider' &&
          activeRoute.providerId === editingProviderId &&
          nextDefaultModel &&
          !models.includes(activeRoute.model)
        ) {
          onSelectActiveRoute({
            type: 'provider',
            providerId: editingProviderId,
            model: nextDefaultModel,
          });
        }

        setShowAddProvider(false);
        setEditingProviderId(null);
        setProvName('');
        setProvBaseUrl('');
        setProvModels('');
        setProvHeaders('');
        setProvNotes('');
        setProvInitialKey('');
        setProvFormErrors({});
        setProvSaveError(null);
        notify(
          language === 'fa'
            ? `ارائه‌دهنده ${nextProvider.name} بروزرسانی شد`
            : `Updated ${nextProvider.name}`
        );
      } else {
        const created: ProviderConfig = {
          id: `prov_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name,
          kind: provKind,
          baseUrl,
          models,
          defaultModel,
          keyStrategy: 'round-robin',
          roundRobinIndex: 0,
          customHeaders,
          notes: provNotes.trim() || undefined,
          keys: extraKeys,
          enabled: true,
        };

        onUpdateProviders([...providers, created]);
        setShowAddProvider(false);
        setEditingProviderId(null);
        setProvName('');
        setProvBaseUrl('');
        setProvModels('');
        setProvHeaders('');
        setProvNotes('');
        setProvInitialKey('');
        setProvFormErrors({});
        setProvSaveError(null);
        notify(language === 'fa' ? `ارائه‌دهنده ${created.name} اضافه شد` : `Added ${created.name}`);
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : language === 'fa'
            ? 'خطا در ذخیره ارائه‌دهنده'
            : 'Failed to save provider';
      setProvSaveError(msg);
      notify(msg, false);
    } finally {
      setSavingProvider(false);
    }
  };

  const handleAddKeyToProvider = async (providerId: string) => {
    const draft = newKeyInput[providerId];
    if (!draft || !draft.key.trim()) return;
    const encryptedKey = await encryptSecret(draft.key.trim());
    const entry: ProviderKeyEntry = {
      id: `key_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      label: draft.label.trim() || `Key #${Date.now().toString().slice(-3)}`,
      maskedPreview: maskApiKey(draft.key),
      encryptedKey,
      enabled: true,
      healthStatus: 'untested',
      usageCount: 0,
    };
    onUpdateProviders(
      providers.map((p) => (p.id === providerId ? { ...p, keys: [...p.keys, entry] } : p))
    );
    setNewKeyInput((prev) => ({ ...prev, [providerId]: { label: '', key: '' } }));
  };

  const handleRemoveKey = (providerId: string, keyId: string) => {
    onUpdateProviders(
      providers.map((p) =>
        p.id === providerId
          ? { ...p, keys: p.keys.filter((k) => k.id !== keyId) }
          : p
      )
    );
  };

  const handleMoveKey = (providerId: string, index: number, direction: -1 | 1) => {
    onUpdateProviders(
      providers.map((p) => {
        if (p.id !== providerId) return p;
        const targetIndex = index + direction;
        if (targetIndex < 0 || targetIndex >= p.keys.length) return p;
        const nextKeys = [...p.keys];
        const [moved] = nextKeys.splice(index, 1);
        nextKeys.splice(targetIndex, 0, moved);
        return { ...p, keys: nextKeys };
      })
    );
  };

  const handleToggleEditModels = (provider: ProviderConfig) => {
    if (editingModelsProvId === provider.id) {
      setEditingModelsProvId(null);
      return;
    }
    setEditingModelsProvId(provider.id);
    setModelsDraft(provider.models.join('\n'));
  };

  const handleSaveProviderModels = (provider: ProviderConfig) => {
    const parsed = Array.from(
      new Set(
        modelsDraft
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
      )
    );
    const nextDefaultModel = parsed.includes(provider.defaultModel)
      ? provider.defaultModel
      : parsed[0] || '';

    onUpdateProviders(
      providers.map((p) =>
        p.id === provider.id
          ? { ...p, models: parsed, defaultModel: nextDefaultModel }
          : p
      )
    );

    if (
      activeRoute.type === 'provider' &&
      activeRoute.providerId === provider.id &&
      nextDefaultModel &&
      !parsed.includes(activeRoute.model)
    ) {
      onSelectActiveRoute({
        type: 'provider',
        providerId: provider.id,
        model: nextDefaultModel,
      });
    }

    setEditingModelsProvId(null);
    notify(
      language === 'fa'
        ? `لیست مدل‌های ${provider.name} ذخیره شد (${parsed.length})`
        : `Saved ${parsed.length} models for ${provider.name}`,
      true
    );
  };

  const handlePingProviderOrKey = async (
    provider: ProviderConfig,
    keyEntry?: ProviderKeyEntry
  ) => {
    const pingId = keyEntry ? keyEntry.id : provider.id;
    const effectiveKey = keyEntry ?? provider.keys.find((k) => k.enabled);
    setTestingKeyId(pingId);
    try {
      const apiKey = effectiveKey ? await decryptSecret(effectiveKey.encryptedKey) : undefined;
      const data = await checkProviderHealth({
        kind: provider.kind,
        baseUrl: provider.baseUrl,
        apiKey,
        customHeaders: provider.customHeaders,
        model: provider.defaultModel,
      });

      onUpdateProviders(
        providers.map((p) => {
          if (p.id !== provider.id) return p;
          const mergedModels =
            data.models && data.models.length > 0
              ? Array.from(new Set([...data.models, ...p.models])).slice(0, 80)
              : p.models;
          const nextDefaultModel = p.defaultModel || mergedModels[0] || '';
          if (!effectiveKey) {
            return { ...p, models: mergedModels, defaultModel: nextDefaultModel };
          }
          return {
            ...p,
            models: mergedModels,
            defaultModel: nextDefaultModel,
            keys: p.keys.map((k) =>
              k.id === effectiveKey.id
                ? {
                    ...k,
                    healthStatus: data.ok
                      ? 'healthy'
                      : data.status === 429
                        ? 'degraded'
                        : 'error',
                    lastLatencyMs: data.latencyMs,
                    lastCheckedAt: Date.now(),
                    lastError: data.ok ? undefined : data.message,
                  }
                : k
            ),
          };
        })
      );
      if (
        data.models &&
        data.models.length > 0 &&
        activeRoute.type === 'provider' &&
        activeRoute.providerId === provider.id &&
        !activeRoute.model
      ) {
        onSelectActiveRoute({
          type: 'provider',
          providerId: provider.id,
          model: data.models[0],
        });
      }

      const summary = `${data.message}${data.latencyMs ? ` (${data.latencyMs}ms)` : ''}`;
      setProviderStatus((prev) => ({
        ...prev,
        [provider.id]: { ok: data.ok, text: summary },
      }));
      notify(`${provider.name}: ${summary}`, data.ok);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Ping failed';
      setProviderStatus((prev) => ({
        ...prev,
        [provider.id]: { ok: false, text: msg },
      }));
      notify(`${provider.name}: ${msg}`, false);
    } finally {
      setTestingKeyId(null);
    }
  };

  const handleDiscoverModels = async (provider: ProviderConfig) => {
    setDiscoveringProvId(provider.id);
    try {
      const firstKey = provider.keys.find((k) => k.enabled);
      const apiKey = firstKey ? await decryptSecret(firstKey.encryptedKey) : undefined;
      const data = await discoverProviderModels({
        kind: provider.kind,
        baseUrl: provider.baseUrl,
        apiKey,
        customHeaders: provider.customHeaders,
      });

      if (!data.ok || !data.models.length) {
        const errText =
          data.error || (language === 'fa' ? 'مدلی دریافت نشد' : 'No models returned');
        setProviderStatus((prev) => ({
          ...prev,
          [provider.id]: { ok: false, text: errText },
        }));
        notify(`${provider.name}: ${errText}`, false);
        return;
      }

      const nextDefaultModel = data.models.includes(provider.defaultModel)
        ? provider.defaultModel
        : data.models[0] || provider.defaultModel;

      onUpdateProviders(
        providers.map((p) =>
          p.id === provider.id
            ? {
                ...p,
                models: Array.from(new Set([...data.models, ...p.models])).slice(0, 100),
                defaultModel: nextDefaultModel,
              }
            : p
        )
      );
      if (
        activeRoute.type === 'provider' &&
        activeRoute.providerId === provider.id &&
        !activeRoute.model &&
        nextDefaultModel
      ) {
        onSelectActiveRoute({
          type: 'provider',
          providerId: provider.id,
          model: nextDefaultModel,
        });
      }
      const okMsg =
        language === 'fa'
          ? `${data.models.length} مدل از ${provider.name} کشف شد (${data.latencyMs}ms)`
          : `Discovered ${data.models.length} models from ${provider.name} (${data.latencyMs}ms)`;
      setProviderStatus((prev) => ({
        ...prev,
        [provider.id]: { ok: true, text: okMsg },
      }));
      notify(okMsg, true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Model discovery failed';
      setProviderStatus((prev) => ({
        ...prev,
        [provider.id]: { ok: false, text: msg },
      }));
      notify(`${provider.name}: ${msg}`, false);
    } finally {
      setDiscoveringProvId(null);
    }
  };

  const handleConnectGateway = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!gwUrl.trim()) return;
    setGwBusy(true);
    try {
      const cleanUrl = sanitizeBaseUrlInput(gwUrl).replace(/\/+$/, '');
      if (!cleanUrl) return;
      const data = await checkProviderHealth({
        kind: 'cloudflare-worker',
        baseUrl: cleanUrl,
        apiKey: gwToken.trim() || undefined,
      });

      const discoveredModels =
        data.models && data.models.length > 0 ? data.models : ['auto'];

      const keys: ProviderKeyEntry[] = gwToken.trim()
        ? [
            {
              id: `key_${Date.now()}`,
              label: 'Gateway Token',
              maskedPreview: maskApiKey(gwToken),
              encryptedKey: await encryptSecret(gwToken.trim()),
              enabled: true,
              healthStatus: data.ok ? 'healthy' : 'error',
              lastLatencyMs: data.latencyMs,
              lastCheckedAt: Date.now(),
              lastError: data.ok ? undefined : data.message,
              usageCount: 0,
            },
          ]
        : [];

      const created: ProviderConfig = {
        id: `gw_${Date.now()}`,
        name: gwName.trim() || 'Cloudflare 9Router',
        kind: 'cloudflare-worker',
        baseUrl: cleanUrl,
        models: discoveredModels,
        defaultModel: discoveredModels[0],
        keyStrategy: 'priority',
        roundRobinIndex: 0,
        keys,
        enabled: true,
      };

      onUpdateProviders([...providers, created]);
      onSelectActiveRoute({
        type: 'provider',
        providerId: created.id,
        model: created.defaultModel,
      });
      notify(`${created.name}: ${data.message} (${data.latencyMs}ms)`, data.ok);
      setGwUrl('');
      setGwToken('');
      setSubTab('providers');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Connection failed', false);
    } finally {
      setGwBusy(false);
    }
  };

  const handleSaveCombo = (e: React.FormEvent) => {
    e.preventDefault();
    if (!comboName.trim() || comboTiers.length === 0) return;
    const created: ComboConfig = {
      id: `combo_${Date.now()}`,
      name: comboName.trim(),
      description: comboDesc.trim(),
      strategy: comboStrategy,
      roundRobinIndex: 0,
      tiers: comboTiers,
    };
    onUpdateCombos([...combos, created]);
    onSelectActiveRoute({ type: 'combo', comboId: created.id });
    setShowAddCombo(false);
    setComboName('');
    setComboDesc('');
    notify(language === 'fa' ? `کمبو ${created.name} ساخته و فعال شد` : `Combo ${created.name} created`);
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-5xl mx-auto p-4 sm:p-6 space-y-6">
        {/* Header & Sub-tab Segmented Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-[var(--text-primary)]">{t.router.title}</h2>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-2xl bg-[var(--bg-surface-tonal)] self-start">
            <button
              type="button"
              onClick={() => setSubTab('providers')}
              className={`min-h-[40px] px-3.5 rounded-xl text-xs font-medium whitespace-nowrap transition-colors ${
                subTab === 'providers'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {t.router.tabProviders}
            </button>
            <button
              type="button"
              onClick={() => setSubTab('combos')}
              className={`min-h-[40px] px-3.5 rounded-xl text-xs font-medium whitespace-nowrap transition-colors ${
                subTab === 'combos'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {t.router.tabCombos}
            </button>
            <button
              type="button"
              onClick={() => setSubTab('gateway')}
              className={`min-h-[40px] px-3.5 rounded-xl text-xs font-medium whitespace-nowrap transition-colors ${
                subTab === 'gateway'
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {t.router.tabGateway}
            </button>
          </div>
        </div>

        {feedbackMsg && (
          <div
            role="status"
            className={`fixed bottom-20 lg:bottom-6 inset-x-4 sm:inset-x-auto sm:end-6 sm:max-w-md z-40 px-4 py-3 rounded-2xl border shadow-xl text-xs sm:text-sm font-medium flex items-center justify-between gap-3 ${
              feedbackMsg.ok
                ? 'bg-[var(--bg-surface)] border-[var(--accent)] text-[var(--text-primary)]'
                : 'bg-red-950/95 border-red-500/40 text-red-100'
            }`}
          >
            <span className="break-words">{feedbackMsg.text}</span>
            <button
              type="button"
              onClick={() => setFeedbackMsg(null)}
              aria-label={t.common.close}
              className="p-1 rounded-lg opacity-75 hover:opacity-100 shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* SUB-TAB 1: PROVIDERS & CUSTOM PROVIDERS */}
        {subTab === 'providers' && (
          <div className="space-y-6">
            {/* Quick Presets + Custom Provider CTA */}
            <div className="rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-sm font-semibold text-[var(--text-primary)]">
                  {t.router.presetsTitle}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setEditingProviderId(null);
                    setProvName('');
                    setProvBaseUrl('');
                    setProvModels('');
                    setProvHeaders('');
                    setProvNotes('');
                    setProvInitialKey('');
                    setProvKind('custom');
                    setProvFormErrors({});
                    setProvSaveError(null);
                    setShowAddProvider(true);
                  }}
                  className="inline-flex items-center gap-1.5 min-h-[42px] px-4 rounded-xl bg-[var(--accent)] text-[var(--accent-on)] text-xs font-semibold hover:opacity-90 transition-opacity whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  <span>{t.router.addCustomProvider}</span>
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                {PROVIDER_PRESETS.map((preset) => (
                  <button
                    key={preset.name}
                    type="button"
                    onClick={() => applyPreset(preset)}
                    className="min-h-[40px] px-3.5 rounded-xl bg-[var(--bg-surface-tonal)] text-[var(--text-primary)] text-xs font-medium hover:bg-[var(--bg-surface-elevated)] transition-colors"
                  >
                    + {preset.name}
                  </button>
                ))}
              </div>
            </div>

            {/* Provider List */}
            <div className="space-y-4">
              {providers.map((provider) => {
                const isBuiltIn = provider.kind === 'built-in-gemini';
                const hasConfiguredKey = provider.keys.some((k) => k.enabled);
                const isActive =
                  activeRoute.type === 'provider' && activeRoute.providerId === provider.id;
                const keyDraft = newKeyInput[provider.id] ?? { label: '', key: '' };

                return (
                  <div
                    key={provider.id}
                    className="rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-5 space-y-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2.5 flex-wrap">
                          <h3 className="text-base font-semibold text-[var(--text-primary)]">
                            {provider.name}
                          </h3>
                          <span
                            className={`text-xs ${
                              isBuiltIn && !hasConfiguredKey
                                ? 'text-amber-500 font-medium'
                                : 'text-[var(--text-muted)]'
                            }`}
                          >
                            {isBuiltIn
                              ? hasConfiguredKey
                                ? `· ${t.router.builtInBadge} · ${provider.models.length} ${t.router.modelsFound}`
                                : `· ${t.router.notConfigured}`
                              : provider.models.length > 0
                                ? `· ${provider.models.length} ${t.router.modelsFound}`
                                : `· ${t.router.noModelsYet}`}
                          </span>
                        </div>
                        {provider.baseUrl && (
                          <div className="text-xs font-mono text-[var(--text-muted)] truncate" dir="ltr">
                            {provider.baseUrl}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 flex-wrap">
                        <SearchableModelPickerButton
                          language={language}
                          provider={provider}
                          value={provider.defaultModel}
                          className="max-w-[220px]"
                          onChange={(nextModel) => {
                            onUpdateProviders(
                              providers.map((p) =>
                                p.id === provider.id ? { ...p, defaultModel: nextModel } : p
                              )
                            );
                            if (isActive) {
                              onSelectActiveRoute({
                                type: 'provider',
                                providerId: provider.id,
                                model: nextModel,
                              });
                            }
                          }}
                        />

                        <button
                          type="button"
                          onClick={() =>
                            onSelectActiveRoute({
                              type: 'provider',
                              providerId: provider.id,
                              model: provider.defaultModel,
                            })
                          }
                          className={`min-h-[40px] px-3.5 rounded-xl text-xs font-medium whitespace-nowrap transition-colors ${
                            isActive
                              ? 'bg-[var(--accent)] text-[var(--accent-on)]'
                              : 'bg-[var(--bg-surface-tonal)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)]'
                          }`}
                        >
                          {isActive ? <Check className="w-4 h-4 inline me-1" /> : null}
                          {t.router.useNow}
                        </button>

                        <button
                          type="button"
                          onClick={() => handlePingProviderOrKey(provider)}
                          disabled={testingKeyId === provider.id}
                          className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-xl border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-tonal)]"
                        >
                          <Activity className="w-3.5 h-3.5" />
                          <span>
                            {testingKeyId === provider.id ? t.router.testing : t.router.testHealth}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleDiscoverModels(provider)}
                          disabled={discoveringProvId === provider.id}
                          className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-xl border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-tonal)] transition-colors"
                        >
                          <RefreshCw
                            className={`w-3.5 h-3.5 ${
                              discoveringProvId === provider.id ? 'animate-spin' : ''
                            }`}
                          />
                          <span>{t.router.discoverModels}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleToggleEditModels(provider)}
                          aria-expanded={editingModelsProvId === provider.id}
                          className={`inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-xl border text-xs font-medium transition-colors ${
                            editingModelsProvId === provider.id
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--border-hairline)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-tonal)]'
                          }`}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>{language === 'fa' ? 'ویرایش مدل‌ها' : 'Edit Models'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => openEditProviderModal(provider)}
                          className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-xl border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-tonal)] transition-colors"
                        >
                          <SlidersHorizontal className="w-3.5 h-3.5" />
                          <span>{language === 'fa' ? 'ویرایش' : 'Edit'}</span>
                        </button>

                        {!isBuiltIn && (
                          <button
                            type="button"
                            onClick={() => {
                              onUpdateProviders(providers.filter((p) => p.id !== provider.id));
                              if (isActive) {
                                onSelectActiveRoute({
                                  type: 'combo',
                                  comboId: combos[0]?.id || 'combo-smart-auto',
                                });
                              }
                            }}
                            aria-label={t.router.deleteProvider}
                            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[var(--text-muted)] hover:text-red-500 hover:bg-[var(--bg-surface-tonal)]"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>

                    {providerStatus[provider.id] && (
                      <div
                        className={`px-3.5 py-2 rounded-xl text-xs font-medium break-words ${
                          providerStatus[provider.id].ok
                            ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20'
                            : 'bg-red-500/10 text-red-600 dark:text-red-400 border border-red-500/20'
                        }`}
                      >
                        {providerStatus[provider.id].text}
                      </div>
                    )}

                    {/* Inline Bulk Model Editor Drawer */}
                    {editingModelsProvId === provider.id && (
                      <div className="rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] p-4 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-[var(--text-primary)]">
                            {language === 'fa'
                              ? 'ویرایش لیست مدل‌ها (هر خط یک شناسه مدل)'
                              : 'Edit Models (one model ID per line)'}
                          </span>
                          <span className="text-[11px] font-medium text-[var(--text-muted)] tabular-nums">
                            {
                              modelsDraft
                                .split(/\r?\n/)
                                .map((l) => l.trim())
                                .filter(Boolean).length
                            }{' '}
                            {language === 'fa' ? 'مدل' : 'models'}
                          </span>
                        </div>
                        <textarea
                          dir="ltr"
                          rows={5}
                          value={modelsDraft}
                          onChange={(e) => setModelsDraft(e.target.value)}
                          placeholder="gpt-4o&#10;claude-3-7-sonnet&#10;deepseek-chat"
                          className="w-full p-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] font-mono text-xs leading-5 text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingModelsProvId(null)}
                            className="min-h-[44px] px-4 rounded-xl text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-tonal)] transition-colors"
                          >
                            {t.files.cancel}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSaveProviderModels(provider)}
                            className="min-h-[44px] px-4 rounded-xl bg-[var(--accent)] text-[var(--accent-on)] text-xs font-semibold hover:opacity-90 transition-opacity"
                          >
                            {t.files.save}
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Provider Key Pool (Honest BYOK for Gemini and all external/custom providers) */}
                    <div className="pt-3 border-t border-[var(--border-hairline)] space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-medium text-[var(--text-secondary)] flex items-center gap-1.5">
                            <KeyRound className="w-3.5 h-3.5 text-[var(--accent)]" />
                            {language === 'fa' ? 'استخر کلیدها (رمزنگاری محلی AES-GCM)' : 'Key Pool (Local AES-GCM)'}
                          </span>
                          <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-surface-tonal)]">
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateProviders(
                                  providers.map((p) =>
                                    p.id === provider.id
                                      ? { ...p, keyStrategy: 'round-robin' }
                                      : p
                                  )
                                )
                              }
                              className={`px-2.5 py-1 rounded-md text-[11px] font-medium ${
                                provider.keyStrategy === 'round-robin'
                                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)]'
                                  : 'text-[var(--text-muted)]'
                              }`}
                            >
                              {t.router.strategyRoundRobin}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateProviders(
                                  providers.map((p) =>
                                    p.id === provider.id
                                      ? { ...p, keyStrategy: 'priority' }
                                      : p
                                  )
                                )
                              }
                              className={`px-2.5 py-1 rounded-md text-[11px] font-medium ${
                                provider.keyStrategy === 'priority'
                                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)]'
                                  : 'text-[var(--text-muted)]'
                              }`}
                            >
                              {t.router.strategyPriority}
                            </button>
                          </div>
                        </div>

                        {provider.keys.length === 0 ? (
                          <p className="text-xs text-[var(--text-muted)]">{t.router.noKeysHint}</p>
                        ) : (
                          <div className="divide-y divide-[var(--border-hairline)] rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] overflow-hidden">
                            {provider.keys.map((k, keyIdx) => {
                              const cooling = Boolean(k.cooldownUntil && k.cooldownUntil > Date.now());
                              const statusText = cooling
                                ? t.router.cooldownActive
                                : k.healthStatus === 'healthy'
                                  ? t.router.healthy
                                  : k.healthStatus === 'degraded'
                                    ? t.router.degraded
                                    : k.healthStatus === 'error'
                                      ? t.router.error
                                      : t.router.untested;

                              return (
                                <div
                                  key={k.id}
                                  className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                                >
                                  <div className="min-w-0 space-y-0.5">
                                    <div className="flex items-center gap-2 font-medium text-[var(--text-primary)]">
                                      {provider.keys.length > 1 && (
                                        <span className="text-[11px] font-mono text-[var(--text-muted)] tabular-nums">
                                          #{keyIdx + 1}
                                        </span>
                                      )}
                                      <span>{k.label}</span>
                                      <span className="font-mono text-[var(--text-muted)]" dir="ltr">
                                        {k.maskedPreview}
                                      </span>
                                    </div>
                                    <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                                      <span
                                        className={
                                          k.healthStatus === 'healthy'
                                            ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                                            : k.healthStatus === 'error'
                                              ? 'text-red-500 font-medium'
                                              : ''
                                        }
                                      >
                                        {statusText}
                                      </span>
                                      {k.lastLatencyMs !== undefined && ` · ${k.lastLatencyMs} ms`}
                                      {` · ${k.usageCount} req`}
                                    </div>
                                    {k.lastError && (
                                      <div className="text-[11px] text-red-500 break-words" dir="ltr">
                                        {k.lastError}
                                      </div>
                                    )}
                                  </div>

                                  <div className="flex items-center gap-1">
                                    {provider.keys.length > 1 && (
                                      <>
                                        <button
                                          type="button"
                                          onClick={() => handleMoveKey(provider.id, keyIdx, -1)}
                                          disabled={keyIdx === 0}
                                          aria-label={language === 'fa' ? 'انتقال کلید به بالا' : 'Move key up'}
                                          title={language === 'fa' ? 'بالا' : 'Move up'}
                                          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-tonal)] disabled:opacity-30 disabled:pointer-events-none transition-colors"
                                        >
                                          <ArrowUp className="w-4 h-4" />
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => handleMoveKey(provider.id, keyIdx, 1)}
                                          disabled={keyIdx === provider.keys.length - 1}
                                          aria-label={language === 'fa' ? 'انتقال کلید به پایین' : 'Move key down'}
                                          title={language === 'fa' ? 'پایین' : 'Move down'}
                                          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-tonal)] disabled:opacity-30 disabled:pointer-events-none transition-colors"
                                        >
                                          <ArrowDown className="w-4 h-4" />
                                        </button>
                                      </>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => handlePingProviderOrKey(provider, k)}
                                      disabled={testingKeyId === k.id}
                                      className="min-h-[44px] px-3 rounded-xl bg-[var(--bg-surface-tonal)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)] transition-colors"
                                    >
                                      {testingKeyId === k.id ? t.router.testing : t.router.testHealth}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleRemoveKey(provider.id, k.id)}
                                      aria-label={language === 'fa' ? 'حذف کلید' : 'Remove key'}
                                      className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[var(--text-muted)] hover:text-red-500 hover:bg-[var(--bg-surface-tonal)] transition-colors"
                                    >
                                      <Trash2 className="w-4 h-4" />
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {/* Inline Add Key Row */}
                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                          <input
                            type="text"
                            value={keyDraft.label}
                            onChange={(e) =>
                              setNewKeyInput((prev) => ({
                                ...prev,
                                [provider.id]: { ...keyDraft, label: e.target.value },
                              }))
                            }
                            placeholder={t.router.keyLabelPlaceholder}
                            className="sm:col-span-3 min-h-[42px] px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                          />
                          <input
                            type="password"
                            dir="ltr"
                            value={keyDraft.key}
                            onChange={(e) =>
                              setNewKeyInput((prev) => ({
                                ...prev,
                                [provider.id]: { ...keyDraft, key: e.target.value },
                              }))
                            }
                            placeholder={t.router.keyPlaceholder}
                            className="sm:col-span-7 min-h-[42px] px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs font-mono text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                          />
                          <button
                            type="button"
                            onClick={() => handleAddKeyToProvider(provider.id)}
                            className="sm:col-span-2 min-h-[42px] px-3 rounded-xl bg-[var(--bg-surface-tonal)] text-[var(--text-primary)] text-xs font-semibold hover:bg-[var(--accent)] hover:text-[var(--accent-on)] transition-colors"
                          >
                            {t.router.addKey}
                          </button>
                        </div>
                      </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* SUB-TAB 2: COMBOS & AUTO-FALLBACK */}
        {subTab === 'combos' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <p className="text-sm text-[var(--text-secondary)]">
                {language === 'fa'
                  ? 'چند مدل و ارائه‌دهنده را در یک زنجیره هوشمند ترکیب کنید تا در خطای 429 یا قطعی، روتر خودکار به لایه بعدی سوئیچ کند.'
                  : 'Chain multiple providers and models so 429 rate limits or errors fail over automatically.'}
              </p>
              <button
                type="button"
                onClick={() => setShowAddCombo(true)}
                className="inline-flex items-center gap-1.5 min-h-[42px] px-4 rounded-xl bg-[var(--accent)] text-[var(--accent-on)] text-xs font-semibold whitespace-nowrap shrink-0"
              >
                <Plus className="w-4 h-4" />
                <span>{t.router.addCombo}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {combos.map((combo) => {
                const isActive =
                  activeRoute.type === 'combo' && activeRoute.comboId === combo.id;
                return (
                  <div
                    key={combo.id}
                    className="rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-5 flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="text-base font-semibold text-[var(--text-primary)] flex items-center gap-2">
                            <Layers className="w-4 h-4 text-[var(--accent)]" />
                            <span>{combo.name}</span>
                          </h3>
                          {combo.description && (
                            <p className="text-xs text-[var(--text-muted)] mt-1">
                              {combo.description}
                            </p>
                          )}
                        </div>
                        {combo.id !== 'combo-smart-auto' && (
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateCombos(combos.filter((c) => c.id !== combo.id))
                            }
                            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl text-[var(--text-muted)] hover:text-red-500"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>

                      <div className="text-xs text-[var(--text-secondary)]">
                        {combo.strategy === 'fallback-chain'
                          ? t.router.stratFallback
                          : combo.strategy === 'round-robin'
                            ? t.router.stratRoundRobin
                            : t.router.stratFastest}
                      </div>

                      <div className="space-y-1.5">
                        {combo.tiers.map((tier, idx) => {
                          const prov = providers.find((p) => p.id === tier.providerId);
                          return (
                            <div
                              key={tier.id}
                              className="px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] flex items-center justify-between gap-2 text-xs"
                            >
                              <span className="font-medium text-[var(--text-primary)] truncate">
                                {idx + 1}. {prov?.name || tier.providerId}
                              </span>
                              <span className="font-mono text-[var(--text-muted)] truncate" dir="ltr">
                                {tier.model}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onSelectActiveRoute({ type: 'combo', comboId: combo.id })}
                      className={`w-full min-h-[42px] rounded-xl text-xs font-semibold transition-colors ${
                        isActive
                          ? 'bg-[var(--accent)] text-[var(--accent-on)]'
                          : 'bg-[var(--bg-surface-tonal)] text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)]'
                      }`}
                    >
                      {isActive ? <Check className="w-4 h-4 inline me-1" /> : null}
                      {t.router.useNow}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* SUB-TAB 3: CLOUDFLARE WORKER / PERSONAL 9ROUTER GATEWAY */}
        {subTab === 'gateway' && (
          <form
            noValidate
            onSubmit={handleConnectGateway}
            className="rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-6 space-y-5 max-w-2xl"
          >
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
                <Cloud className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-semibold text-[var(--text-primary)]">
                  {t.router.gatewayTitle}
                </h3>
                <p className="text-sm text-[var(--text-secondary)] leading-6">
                  {t.router.gatewayDesc}
                </p>
              </div>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                  {t.router.providerName}
                </label>
                <input
                  type="text"
                  value={gwName}
                  onChange={(e) => setGwName(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                  {t.router.baseUrl}
                </label>
                <input
                  type="text"
                  inputMode="url"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  dir="ltr"
                  value={gwUrl}
                  onChange={(e) => setGwUrl(e.target.value)}
                  placeholder={t.router.gatewayUrlPlaceholder}
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-sm text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                  {t.router.gatewayTokenPlaceholder}
                </label>
                <input
                  type="password"
                  dir="ltr"
                  value={gwToken}
                  onChange={(e) => setGwToken(e.target.value)}
                  placeholder="Bearer token / API key"
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-sm text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={gwBusy}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 min-h-[46px] px-6 rounded-xl bg-[var(--accent)] text-[var(--accent-on)] text-sm font-semibold hover:opacity-90 disabled:opacity-50"
            >
              <Server className="w-4 h-4" />
              <span>{gwBusy ? t.router.testing : t.router.connectAndDiscover}</span>
            </button>
          </form>
        )}
      </div>

      {/* ADD / EDIT PROVIDER MODAL */}
      {showAddProvider && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-sm p-4">
          <form
            noValidate
            onSubmit={handleSaveCustomProvider}
            className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-[var(--text-primary)]">
                {editingProviderId
                  ? language === 'fa'
                    ? 'ویرایش ارائه‌دهنده'
                    : 'Edit Provider'
                  : t.router.addCustomProvider}
              </h3>
              <button
                type="button"
                onClick={() => setShowAddProvider(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[var(--text-muted)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  {t.router.providerName}
                </label>
                <input
                  type="text"
                  value={provName}
                  onChange={(e) => {
                    setProvName(e.target.value);
                    if (provFormErrors.name) setProvFormErrors((p) => ({ ...p, name: undefined }));
                  }}
                  placeholder="e.g. DeepSeek, OpenRouter, My Custom Gateway"
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                />
                {provFormErrors.name && (
                  <p className="mt-1 text-xs text-red-500">{provFormErrors.name}</p>
                )}
              </div>

              {!(editingProviderId !== null && provKind === 'built-in-gemini') && (
                <div>
                  <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                    {t.router.baseUrl}
                  </label>
                  <input
                    type="text"
                    inputMode="url"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    dir="ltr"
                    value={provBaseUrl}
                    onChange={(e) => {
                      setProvBaseUrl(e.target.value);
                      if (provFormErrors.baseUrl)
                        setProvFormErrors((p) => ({ ...p, baseUrl: undefined }));
                    }}
                    placeholder={BASE_URL_PLACEHOLDER}
                    className="w-full min-h-[44px] px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  <p className="mt-1 text-[11px] text-[var(--text-muted)]" dir="ltr">
                    {language === 'fa'
                      ? 'مثال: https://miarouter.online/v1 (با / یا بدون /)'
                      : 'e.g. https://miarouter.online/v1 (trailing slash optional)'}
                  </p>
                  {provFormErrors.baseUrl && (
                    <p className="mt-1 text-xs text-red-500">{provFormErrors.baseUrl}</p>
                  )}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  {t.router.modelsList}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={provModels}
                  onChange={(e) => setProvModels(e.target.value)}
                  placeholder="deepseek-chat, llama-3.3-70b-versatile"
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  {editingProviderId
                    ? language === 'fa'
                      ? 'افزودن کلید جدید (اختیاری)'
                      : 'Add New API Key (optional)'
                    : t.router.keyPlaceholder}
                </label>
                <input
                  type="password"
                  dir="ltr"
                  value={provInitialKey}
                  onChange={(e) => setProvInitialKey(e.target.value)}
                  placeholder="sk-..."
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  {t.router.customHeaders}
                </label>
                <textarea
                  dir="ltr"
                  rows={2}
                  value={provHeaders}
                  onChange={(e) => {
                    setProvHeaders(e.target.value);
                    if (provFormErrors.customHeaders)
                      setProvFormErrors((p) => ({ ...p, customHeaders: undefined }));
                  }}
                  placeholder='{"HTTP-Referer": "https://9router.app"}'
                  className="w-full p-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                />
                {provFormErrors.customHeaders && (
                  <p className="mt-1 text-xs text-red-500">{provFormErrors.customHeaders}</p>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">
                  {language === 'fa' ? 'توضیحات (اختیاری)' : 'Notes (optional)'}
                </label>
                <input
                  type="text"
                  value={provNotes}
                  onChange={(e) => setProvNotes(e.target.value)}
                  placeholder={language === 'fa' ? 'یادداشت کوتاه درباره ارائه‌دهنده...' : 'Short note about this provider...'}
                  className="w-full min-h-[44px] px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                />
              </div>
            </div>

            {provSaveError && (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500">
                {provSaveError}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={savingProvider}
                onClick={() => setShowAddProvider(false)}
                className="min-h-[44px] px-4 rounded-xl text-sm text-[var(--text-secondary)] disabled:opacity-50"
              >
                {t.files.cancel}
              </button>
              <button
                type="submit"
                disabled={savingProvider}
                className="min-h-[44px] px-5 rounded-xl bg-[var(--accent)] text-[var(--accent-on)] text-sm font-semibold disabled:opacity-50"
              >
                {savingProvider
                  ? language === 'fa'
                    ? 'در حال ذخیره...'
                    : 'Saving...'
                  : editingProviderId
                    ? t.files.save
                    : t.router.saveProvider}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ADD COMBO MODAL */}
      {showAddCombo && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-sm p-4">
          <form
            onSubmit={handleSaveCombo}
            className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-[var(--text-primary)]">
                {t.router.addCombo}
              </h3>
              <button
                type="button"
                onClick={() => setShowAddCombo(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[var(--text-muted)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <input
                type="text"
                required
                value={comboName}
                onChange={(e) => setComboName(e.target.value)}
                placeholder={t.router.comboName}
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
              />
              <input
                type="text"
                value={comboDesc}
                onChange={(e) => setComboDesc(e.target.value)}
                placeholder={t.router.comboDesc}
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
              />
              <select
                value={comboStrategy}
                onChange={(e) => setComboStrategy(e.target.value as ComboConfig['strategy'])}
                className="w-full min-h-[44px] px-3.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
              >
                <option value="fallback-chain">{t.router.stratFallback}</option>
                <option value="round-robin">{t.router.stratRoundRobin}</option>
                <option value="fastest-healthy">{t.router.stratFastest}</option>
              </select>

              <div className="space-y-2">
                {comboTiers.map((tier, idx) => {
                  const selectedProv = providers.find((p) => p.id === tier.providerId) || providers[0];
                  return (
                    <div
                      key={tier.id}
                      className="p-3 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] grid grid-cols-1 sm:grid-cols-12 gap-2 items-center"
                    >
                      <select
                        value={tier.providerId}
                        onChange={(e) => {
                          const nextProv = providers.find((p) => p.id === e.target.value);
                          setComboTiers((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? {
                                    ...item,
                                    providerId: e.target.value,
                                    model: nextProv?.defaultModel || '',
                                  }
                                : item
                            )
                          );
                        }}
                        className="sm:col-span-5 min-h-[40px] px-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)]"
                      >
                        {providers.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>

                      {selectedProv && (
                        <SearchableModelPickerButton
                          language={language}
                          provider={selectedProv}
                          value={tier.model}
                          className="sm:col-span-6 w-full bg-[var(--bg-surface)]"
                          onChange={(nextModel) =>
                            setComboTiers((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, model: nextModel } : item
                              )
                            )
                          }
                        />
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          setComboTiers((prev) => prev.filter((_, i) => i !== idx))
                        }
                        disabled={comboTiers.length <= 1}
                        className="sm:col-span-1 min-h-[36px] flex items-center justify-center text-[var(--text-muted)] hover:text-red-500 disabled:opacity-30"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  );
                })}

                <button
                  type="button"
                  onClick={() =>
                    setComboTiers((prev) => [
                      ...prev,
                      {
                        id: `tier_${Date.now()}`,
                        providerId: providers[0].id,
                        model: providers[0].defaultModel,
                        tierLabel: `Tier ${prev.length + 1}`,
                      },
                    ])
                  }
                  className="w-full min-h-[40px] rounded-xl border border-dashed border-[var(--border-strong)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  + {t.router.addTier}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowAddCombo(false)}
                className="min-h-[44px] px-4 rounded-xl text-sm text-[var(--text-secondary)]"
              >
                {t.files.cancel}
              </button>
              <button
                type="submit"
                className="min-h-[44px] px-5 rounded-xl bg-[var(--accent)] text-[var(--accent-on)] text-sm font-semibold"
              >
                {t.router.saveCombo}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
