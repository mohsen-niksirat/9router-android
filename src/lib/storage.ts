import type {
  ActiveRouteSelection,
  AppSettings,
  ChatSession,
  ComboConfig,
  ProviderConfig,
  UsageRecord,
} from '../types';

const KEYS = {
  providers: '9router_providers_v1',
  combos: '9router_combos_v1',
  activeRoute: '9router_active_route_v1',
  sessions: '9router_sessions_v1',
  usage: '9router_usage_v1',
  settings: '9router_settings_v1',
};

export const PROVIDER_PRESETS: Array<{
  name: string;
  kind: ProviderConfig['kind'];
  baseUrl: string;
  models: string[];
  notes: string;
}> = [
  {
    name: 'APIsFreeLLM (Free)',
    kind: 'openai-compat',
    baseUrl: 'https://api.apisfreellm.com/v1',
    models: ['free-ai'],
    notes: 'Free keyless OpenAI-compatible endpoint (no API key required)',
  },
  {
    name: 'OpenRouter',
    kind: 'openai-compat',
    baseUrl: 'https://openrouter.ai/api/v1',
    models: [
      'google/gemini-2.5-flash',
      'deepseek/deepseek-chat-v3-0324:free',
      'anthropic/claude-sonnet-4',
      'openai/gpt-4.1-mini',
    ],
    notes: 'Multi-model aggregator with free & paid tiers',
  },
  {
    name: 'Groq',
    kind: 'openai-compat',
    baseUrl: 'https://api.groq.com/openai/v1',
    models: [
      'llama-3.3-70b-versatile',
      'llama-3.1-8b-instant',
      'qwen-qwq-32b',
    ],
    notes: 'Ultra-low latency LPU inference',
  },
  {
    name: 'DeepSeek',
    kind: 'openai-compat',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    notes: 'High-efficiency coding & reasoning models',
  },
  {
    name: 'OpenAI',
    kind: 'openai-compat',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4.1-mini', 'gpt-4.1', 'o4-mini'],
    notes: 'Official OpenAI API endpoint',
  },
  {
    name: 'Google Gemini (API Key)',
    kind: 'openai-compat',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
    notes: 'Direct Google Gemini OpenAI-compatible endpoint (works standalone in APK)',
  },
  {
    name: 'Cloudflare Worker (9router-cf-bot)',
    kind: 'cloudflare-worker',
    baseUrl: 'https://your-worker.workers.dev/v1',
    models: ['auto', 'gpt-4o-mini', 'gemini-2.5-flash'],
    notes: 'Personal 9router Cloudflare Worker gateway',
  },
];

export function getDefaultProviders(): ProviderConfig[] {
  return [
    {
      id: 'builtin-apisfreellm',
      name: 'APIsFreeLLM (Free)',
      kind: 'openai-compat',
      baseUrl: 'https://api.apisfreellm.com/v1',
      models: ['free-ai'],
      defaultModel: 'free-ai',
      keyStrategy: 'round-robin',
      roundRobinIndex: 0,
      keys: [],
      enabled: true,
      notes: 'Free keyless OpenAI-compatible provider — works out of the box without an API key.',
    },
    {
      id: 'builtin-gemini',
      name: 'Google Gemini (BYOK)',
      kind: 'built-in-gemini',
      models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'],
      defaultModel: 'gemini-2.5-flash',
      keyStrategy: 'round-robin',
      roundRobinIndex: 0,
      keys: [],
      enabled: true,
      notes: 'Direct Google Gemini API (BYOK — add your own Gemini API key to activate).',
    },
  ];
}

export function getDefaultCombos(): ComboConfig[] {
  return [
    {
      id: 'combo-smart-auto',
      name: 'Smart Auto Fallback',
      description: 'Primary Gemini 2.5 Flash with automatic failover to Gemini 2.0 Flash.',
      strategy: 'fallback-chain',
      roundRobinIndex: 0,
      tiers: [
        {
          id: 'tier-1',
          providerId: 'builtin-gemini',
          model: 'gemini-2.5-flash',
          tierLabel: 'Tier 1 · Primary',
        },
        {
          id: 'tier-2',
          providerId: 'builtin-gemini',
          model: 'gemini-2.0-flash',
          tierLabel: 'Tier 2 · Fast Fallback',
        },
      ],
    },
  ];
}

export function getDefaultSettings(): AppSettings {
  return {
    language: 'fa',
    theme: 'dark',
    accentSeed: 'teal',
    rtkCompression: true,
    changeApprovalMode: 'ask',
  };
}

export function createNewSession(language: 'fa' | 'en'): ChatSession {
  return {
    id: `sess_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: language === 'fa' ? 'نشست جدید ایجنت' : 'New Agent Session',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    agentMode: 'build',
    autoApproveBuild: false,
    messages: [],
  };
}

function safeParse<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function loadProviders(): ProviderConfig[] {
  const list = safeParse<ProviderConfig[]>(KEYS.providers, []);
  const defaults = getDefaultProviders();
  if (!list.length) {
    return defaults;
  }

  const defaultFreeLlm = defaults.find((p) => p.id === 'builtin-apisfreellm')!;
  const defaultGemini = defaults.find((p) => p.id === 'builtin-gemini')!;

  const merged = [...list];
  if (!merged.some((p) => p.id === 'builtin-gemini')) {
    merged.unshift(defaultGemini);
  }
  if (
    !merged.some(
      (p) =>
        p.id === 'builtin-apisfreellm' ||
        p.baseUrl?.replace(/\/+$/, '').toLowerCase() === 'https://api.apisfreellm.com/v1'
    )
  ) {
    merged.unshift(defaultFreeLlm);
  }

  return merged.map((p) => {
    if (p.id !== 'builtin-gemini') return p;
    const cleanedModels = p.models.filter((m) => m !== 'gemini-4-hydrogen');
    const models = cleanedModels.length > 0 ? cleanedModels : defaultGemini.models;
    const defaultModel =
      !p.defaultModel || p.defaultModel === 'gemini-4-hydrogen'
        ? models[0] || defaultGemini.defaultModel
        : p.defaultModel;
    return {
      ...p,
      name: p.name === '9Router Gemini (Built-in)' ? defaultGemini.name : p.name,
      models,
      defaultModel,
    };
  });
}

export function saveProviders(providers: ProviderConfig[]): void {
  localStorage.setItem(KEYS.providers, JSON.stringify(providers));
}

export function loadCombos(): ComboConfig[] {
  const list = safeParse<ComboConfig[]>(KEYS.combos, []);
  if (!list.length) return getDefaultCombos();
  return list.map((combo) => ({
    ...combo,
    tiers: combo.tiers.map((tier) =>
      tier.model === 'gemini-4-hydrogen' ? { ...tier, model: 'gemini-2.5-flash' } : tier
    ),
  }));
}

export function saveCombos(combos: ComboConfig[]): void {
  localStorage.setItem(KEYS.combos, JSON.stringify(combos));
}

export function loadActiveRoute(): ActiveRouteSelection {
  return safeParse<ActiveRouteSelection>(KEYS.activeRoute, {
    type: 'combo',
    comboId: 'combo-smart-auto',
  });
}

export function saveActiveRoute(route: ActiveRouteSelection): void {
  localStorage.setItem(KEYS.activeRoute, JSON.stringify(route));
}

export function loadSessions(language: 'fa' | 'en'): ChatSession[] {
  const list = safeParse<ChatSession[]>(KEYS.sessions, []);
  return list.length ? list : [createNewSession(language)];
}

export function saveSessions(sessions: ChatSession[]): void {
  // Trim inline base64 payloads from very old messages if storage grows large
  try {
    localStorage.setItem(KEYS.sessions, JSON.stringify(sessions.slice(0, 25)));
  } catch {
    const lightweight = sessions.slice(0, 12).map((s) => ({
      ...s,
      messages: s.messages.map((m) => ({
        ...m,
        attachments: m.attachments?.map((a) => ({ ...a, dataBase64: '', previewUrl: undefined })),
      })),
    }));
    localStorage.setItem(KEYS.sessions, JSON.stringify(lightweight));
  }
}

export function loadUsageLogs(): UsageRecord[] {
  return safeParse<UsageRecord[]>(KEYS.usage, []);
}

export function saveUsageLogs(logs: UsageRecord[]): void {
  localStorage.setItem(KEYS.usage, JSON.stringify(logs.slice(0, 150)));
}

export function loadSettings(): AppSettings {
  return { ...getDefaultSettings(), ...safeParse<Partial<AppSettings>>(KEYS.settings, {}) };
}

export function saveSettings(settings: AppSettings): void {
  localStorage.setItem(KEYS.settings, JSON.stringify(settings));
}
