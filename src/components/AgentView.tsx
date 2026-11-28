import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  CornerDownLeft,
  FileCode2,
  FolderTree,
  History,
  ImagePlus,
  Layers,
  Loader2,
  MessageSquarePlus,
  Mic,
  MicOff,
  Paperclip,
  Play,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { getCopy } from '../i18n';
import {
  commitPreparedMutation,
  executeReadOnlyTool,
  MUTATING_TOOLS,
  prepareMutatingTool,
  READ_ONLY_TOOLS,
  type PreparedMutation,
} from '../lib/agentTools';
import {
  routeChatRequest,
  routeChatStreamRequest,
  StreamAbortedError,
  transcribeAudioWithProvider,
  type IncomingMessage,
  type RouteAttemptLog,
} from '../lib/routerEngine';
import { applyHistoryTokenBudget } from '../lib/historyBudget';
import { decryptSecret } from '../lib/cryptoVault';
import {
  exportWorkspaceAsZip,
  getWorkspaceNode,
  restoreCheckpoint,
} from '../lib/workspaceDb';
import { decideChangeApproval } from '../lib/changeApproval';
import type {
  ActiveRouteSelection,
  AgentMode,
  AgentToolStep,
  AppLanguage,
  ChangeApprovalMode,
  ChatAttachment,
  ChatMessage,
  ChatSession,
  ComboConfig,
  FileCheckpoint,
  ProviderConfig,
  RouteAttemptSummary,
  UsageRecord,
  WorkspaceNode,
} from '../types';
import { useSpeechToText } from '../hooks/useSpeechToText';
import { useBackOverlay } from '../lib/backNavigation';
import { addRecentModelUsage } from '../lib/modelPickerState';
import { AssistantMessageView } from './AssistantMessageView';
import { DiffViewer } from './DiffViewer';
import { SearchableModelPickerList } from './SearchableModelPicker';

interface AgentViewProps {
  language: AppLanguage;
  rtkCompression: boolean;
  changeApprovalMode: ChangeApprovalMode;
  providers: ProviderConfig[];
  combos: ComboConfig[];
  activeRoute: ActiveRouteSelection;
  sessions: ChatSession[];
  activeSessionId: string;
  workspaceNodes: WorkspaceNode[];
  checkpoints: FileCheckpoint[];
  draftInjection: string | null;
  onConsumeDraftInjection: () => void;
  onSelectActiveRoute: (route: ActiveRouteSelection) => void;
  onSelectSession: (id: string) => void;
  onCreateSession: () => void;
  onDeleteSession: (id: string) => void;
  onUpdateSession: (session: ChatSession) => void;
  onUpdateProviders: (next: ProviderConfig[]) => void;
  onLogUsage: (record: UsageRecord) => void;
  onRefreshWorkspace: () => Promise<void>;
  onNavigateFiles: () => void;
  onBusyChange?: (busy: boolean) => void;
}

interface ServerToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

interface PendingApprovalState {
  messageId: string;
  stepId: string;
  toolCall: ServerToolCall;
  prepared: PreparedMutation;
  resolve: (decision: 'approve' | 'reject') => void;
}

interface PromptHistoryItem {
  id: string;
  text: string;
  timestamp: number;
  mode: AgentMode;
  mentionedFiles?: string[];
}

const PROMPT_HISTORY_KEY = '9router_prompt_history_v1';

function loadPromptHistory(): PromptHistoryItem[] {
  try {
    const raw = localStorage.getItem(PROMPT_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as PromptHistoryItem[];
    return Array.isArray(parsed) ? parsed.slice(0, 40) : [];
  } catch {
    return [];
  }
}

function savePromptHistory(items: PromptHistoryItem[]): void {
  try {
    localStorage.setItem(PROMPT_HISTORY_KEY, JSON.stringify(items.slice(0, 40)));
  } catch {
    // Ignore storage quota issues
  }
}

const SLASH_COMMANDS = [
  { cmd: '/plan', fa: 'تغییر به حالت برنامه‌ریزی (فقط خواندن)', en: 'Switch to Plan mode (read-only)' },
  { cmd: '/build', fa: 'تغییر به حالت ساخت و ویرایش فایل', en: 'Switch to Build mode (read/write)' },
  { cmd: '/chat', fa: 'حالت چت ساده بدون ابزار فایل', en: 'Plain chat mode (no tools)' },
  { cmd: '/imagine', fa: 'تولید تصویر رایگان با هوش مصنوعی (/imagine <توضیح>)', en: 'Generate free AI image (/imagine <prompt>)' },
  { cmd: '/tree', fa: 'نمایش لیست فایل‌های فضای کاری', en: 'List workspace files' },
  { cmd: '/export', fa: 'دانلود ZIP کل فضای کاری', en: 'Export workspace as ZIP' },
  { cmd: '/clear', fa: 'پاکسازی پیام‌های نشست فعلی', en: 'Clear current session messages' },
];

const STARTER_PROMPT_CARDS = [
  {
    id: 'inspect',
    titleFa: 'بررسی فضای کاری',
    titleEn: 'Inspect Workspace',
    descFa: 'ساختار فایل‌ها را تحلیل کن و نقشه تغییرات بده',
    descEn: 'Analyze project files and outline next steps',
    promptFa: 'فایل‌های فضای کاری را بررسی کن و یک خلاصه دقیق از ساختار پروژه و پیشنهادهای بهبود بده.',
    promptEn: 'Inspect the workspace files and give me a concise architecture summary with improvement suggestions.',
  },
  {
    id: 'build',
    titleFa: 'ساخت صفحه وب واکنش‌گرا',
    titleEn: 'Build Responsive UI',
    descFa: 'یک صفحه مدرن و آماده پیش‌نمایش موبایل بساز',
    descEn: 'Scaffold a clean, mobile-ready HTML/CSS page',
    promptFa: 'یک صفحه وب مدرن، مینیمال و واکنش‌گرا برای معرفی یک محصول فناوری با HTML/CSS/JS بساز.',
    promptEn: 'Build a clean, minimal, mobile-responsive landing page in HTML/CSS/JS ready for in-app preview.',
  },
  {
    id: 'refactor',
    titleFa: 'دیباگ و بازنویسی کد',
    titleEn: 'Debug & Refactor',
    descFa: 'اشکالات کد را پیدا کن و با Diff اصلاح کن',
    descEn: 'Find edge-case bugs and propose clean patches',
    promptFa: 'کدهای موجود در فضای کاری را از نظر باگ، کارایی و خوانایی بررسی کن و اصلاحات لازم را با Diff پیشنهاد بده.',
    promptEn: 'Review the workspace code for bugs, performance issues, and readability, then propose targeted patches.',
  },
  {
    id: 'imagine',
    titleFa: 'تولید تصویر با /imagine',
    titleEn: 'Generate Image (/imagine)',
    descFa: 'ساخت سریع تصویر باکیفیت بدون نیاز به API',
    descEn: 'Create a 1024×1024 AI image instantly for free',
    promptFa: '/imagine minimal architectural workspace on a misty morning, soft natural light, studio photography',
    promptEn: '/imagine minimal architectural workspace on a misty morning, soft natural light, studio photography',
  },
] as const;

export const AgentView: React.FC<AgentViewProps> = ({
  language,
  rtkCompression,
  changeApprovalMode,
  providers,
  combos,
  activeRoute,
  sessions,
  activeSessionId,
  workspaceNodes,
  checkpoints,
  draftInjection,
  onConsumeDraftInjection,
  onSelectActiveRoute,
  onSelectSession,
  onCreateSession,
  onDeleteSession,
  onUpdateSession,
  onUpdateProviders,
  onLogUsage,
  onRefreshWorkspace,
  onNavigateFiles,
  onBusyChange,
}) => {
  const t = getCopy(language);
  const changeApprovalModeRef = useRef<ChangeApprovalMode>(changeApprovalMode);
  changeApprovalModeRef.current = changeApprovalMode;
  const activeSession =
    sessions.find((s) => s.id === activeSessionId) ?? sessions[0];

  const [input, setInput] = useState('');
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [isBusy, setIsBusy] = useState(false);
  const [runningSessionId, setRunningSessionId] = useState<string | null>(null);

  useEffect(() => {
    onBusyChange?.(isBusy);
  }, [isBusy, onBusyChange]);

  const isCurrentSessionBusy = isBusy && runningSessionId === activeSession.id;
  const runningSession = useMemo(
    () => (runningSessionId ? sessions.find((s) => s.id === runningSessionId) ?? null : null),
    [runningSessionId, sessions]
  );

  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [showRouteSheet, setShowRouteSheet] = useState(false);
  const [showSessionsSheet, setShowSessionsSheet] = useState(false);
  const [showCheckpointsSheet, setShowCheckpointsSheet] = useState(false);
  const [showHistorySheet, setShowHistorySheet] = useState(false);
  const [historySearch, setHistorySearch] = useState('');
  const [promptHistory, setPromptHistory] = useState<PromptHistoryItem[]>(() => loadPromptHistory());
  const [pendingApproval, setPendingApproval] = useState<PendingApprovalState | null>(null);
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<string | null>(null);

  // Register overlays on global Android Back LIFO stack
  useBackOverlay(showRouteSheet, () => setShowRouteSheet(false), 'agent-route-sheet');
  useBackOverlay(showSessionsSheet, () => setShowSessionsSheet(false), 'agent-sessions-sheet');
  useBackOverlay(
    showCheckpointsSheet,
    () => setShowCheckpointsSheet(false),
    'agent-checkpoints-sheet'
  );
  useBackOverlay(showHistorySheet, () => setShowHistorySheet(false), 'agent-history-sheet');
  useBackOverlay(
    Boolean(pendingApproval),
    () => pendingApproval?.resolve('reject'),
    'agent-approval-dialog'
  );

  const recordPromptHistory = (
    promptText: string,
    mode: AgentMode,
    mentionedFiles?: string[]
  ) => {
    const clean = promptText.trim();
    if (!clean) return;
    setPromptHistory((prev) => {
      const filtered = prev.filter((item) => item.text !== clean);
      const next: PromptHistoryItem[] = [
        {
          id: `ph_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          text: clean,
          timestamp: Date.now(),
          mode,
          mentionedFiles: mentionedFiles && mentionedFiles.length > 0 ? mentionedFiles : undefined,
        },
        ...filtered,
      ].slice(0, 40);
      savePromptHistory(next);
      return next;
    });
  };

  const deleteHistoryItem = (id: string) => {
    setPromptHistory((prev) => {
      const next = prev.filter((item) => item.id !== id);
      savePromptHistory(next);
      return next;
    });
  };

  const clearAllHistory = () => {
    setPromptHistory([]);
    savePromptHistory([]);
  };

  const filteredPromptHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    if (!q) return promptHistory;
    return promptHistory.filter(
      (item) =>
        item.text.toLowerCase().includes(q) ||
        item.mode.toLowerCase().includes(q) ||
        (item.mentionedFiles ?? []).some((f) => f.toLowerCase().includes(q))
    );
  }, [promptHistory, historySearch]);

  const abortRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const sessionRef = useRef(activeSession);
  sessionRef.current = activeSession;
  const providersRef = useRef(providers);
  providersRef.current = providers;

  // Bridge helper: request mandatory human confirmation before any local workspace mutation
  const requestMandatoryFileConfirmation = (
    messageId: string,
    stepId: string,
    toolCall: ServerToolCall,
    prepared: PreparedMutation
  ): Promise<'approve' | 'reject'> =>
    new Promise((resolve) => {
      setPendingApproval({
        messageId,
        stepId,
        toolCall,
        prepared,
        resolve,
      });
    });

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const composerTextareaRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const textFileInputRef = useRef<HTMLInputElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  // Auto-grow composer textarea up to a sane max height, then scroll internally (LTR & RTL)
  useEffect(() => {
    const el = composerTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxHeight = 168;
    const nextHeight = Math.min(el.scrollHeight, maxHeight);
    el.style.height = `${Math.max(40, nextHeight)}px`;
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden';
  }, [input]);

  useEffect(() => {
    if (draftInjection) {
      setInput((prev) => (prev ? `${prev} @${draftInjection} ` : `@${draftInjection} `));
      onConsumeDraftInjection();
    }
  }, [draftInjection, onConsumeDraftInjection]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeSession.messages.length, pendingApproval]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2600);
  };

  const handleNewChat = () => {
    // Reuse existing session-creation logic; any active stream/agent run keeps running in its own session
    onCreateSession();
    if (isBusy) {
      showToast(t.agent.backgroundRunActive);
    }
    setTimeout(() => {
      composerTextareaRef.current?.focus();
    }, 0);
  };

  // Browser Web Speech API voice-to-text for prompt entry
  const speech = useSpeechToText({
    language,
    onFinalTranscript: (transcript) => {
      setInput((prev) => (prev.trim() ? `${prev.trimEnd()} ${transcript}` : transcript));
    },
    onError: (msg) => showToast(msg),
  });

  const activeRouteLabel = useMemo(() => {
    if (activeRoute.type === 'combo') {
      const c = combos.find((x) => x.id === activeRoute.comboId);
      return c ? c.name : 'Smart Auto Fallback';
    }
    const p = providers.find((x) => x.id === activeRoute.providerId);
    const modelLabel = activeRoute.model || p?.defaultModel || t.router.noModelsYet;
    return p ? `${p.name} · ${modelLabel}` : modelLabel;
  }, [activeRoute, combos, providers, t.router.noModelsYet]);

  // @file mention and /slash autocomplete detection
  const workspaceFiles = useMemo(
    () => workspaceNodes.filter((n) => n.kind === 'file'),
    [workspaceNodes]
  );

  const mentionMatch = useMemo(() => {
    const m = input.match(/(?:^|\s)@([^\s@]*)$/);
    if (!m) return null;
    const query = m[1].toLowerCase();
    return workspaceFiles
      .filter((f) => f.path.toLowerCase().includes(query) || f.name.toLowerCase().includes(query))
      .slice(0, 6);
  }, [input, workspaceFiles]);

  const slashMatch = useMemo(() => {
    if (!input.startsWith('/')) return null;
    const q = input.trim().toLowerCase();
    if (q.includes(' ')) return null;
    return SLASH_COMMANDS.filter((c) => c.cmd.startsWith(q));
  }, [input]);

  const insertMention = (path: string) => {
    setInput((prev) => prev.replace(/@[^\s@]*$/, `@${path} `));
  };

  // Resolve active OpenAI-compatible provider for direct client-side /audio/transcriptions
  const activeTranscriptionProvider = useMemo(() => {
    const isOpenAICompatWithUrl = (p: ProviderConfig | undefined) =>
      Boolean(p && p.enabled && p.kind !== 'built-in-gemini' && p.baseUrl?.trim());

    if (activeRoute.type === 'provider') {
      const p = providers.find((x) => x.id === activeRoute.providerId);
      return isOpenAICompatWithUrl(p) ? p! : null;
    }
    const combo = combos.find((c) => c.id === activeRoute.comboId) ?? combos[0];
    if (!combo) return null;
    for (const tier of combo.tiers) {
      const p = providers.find((x) => x.id === tier.providerId);
      if (isOpenAICompatWithUrl(p)) return p!;
    }
    return null;
  }, [activeRoute, combos, providers]);

  const canTranscribe = Boolean(activeTranscriptionProvider);

  const buildTargetsForRequest = async () => {
    const now = Date.now();
    const list = providersRef.current;
    const skippedAttempts: RouteAttemptLog[] = [];

    const resolveProviderTarget = async (providerId: string, model: string) => {
      const prov = list.find((p) => p.id === providerId && p.enabled);
      if (!prov) return null;

      const effectiveModel = (model || prov.defaultModel || '').trim();
      if (!effectiveModel) {
        skippedAttempts.push({
          providerId: prov.id,
          providerName: prov.name,
          model: t.router.noModelsYet,
          status: 'failed',
          latencyMs: 0,
          error: t.agent.noModelsForTarget,
        });
        return null;
      }

      // Order keys according to provider strategy (Round-Robin vs Priority) and skip active cooldowns
      // Applies uniformly to built-in-gemini (honest BYOK) and all external/custom providers
      const enabledKeys = prov.keys.filter((k) => k.enabled);
      const healthy = enabledKeys.filter((k) => !k.cooldownUntil || k.cooldownUntil <= now);
      const ordered = healthy.length > 0 ? healthy : enabledKeys;

      let rotated = ordered;
      if (prov.keyStrategy === 'round-robin' && ordered.length > 1) {
        const offset = prov.roundRobinIndex % ordered.length;
        rotated = [...ordered.slice(offset), ...ordered.slice(0, offset)];
      }

      const decryptedKeys = await Promise.all(
        rotated.map(async (k) => ({
          id: k.id,
          label: k.label,
          apiKey: await decryptSecret(k.encryptedKey),
        }))
      );

      return {
        providerId: prov.id,
        providerName: prov.name,
        kind: prov.kind,
        baseUrl: prov.baseUrl,
        model: effectiveModel,
        customHeaders: prov.customHeaders,
        keys: decryptedKeys,
      };
    };

    const targets = [];
    if (activeRoute.type === 'combo') {
      const combo = combos.find((c) => c.id === activeRoute.comboId) ?? combos[0];
      if (combo) {
        let tiers = [...combo.tiers];
        if (combo.strategy === 'round-robin' && tiers.length > 1) {
          const offset = combo.roundRobinIndex % tiers.length;
          tiers = [...tiers.slice(offset), ...tiers.slice(0, offset)];
        } else if (combo.strategy === 'fastest-healthy') {
          tiers.sort((a, b) => {
            const pa = list.find((p) => p.id === a.providerId);
            const pb = list.find((p) => p.id === b.providerId);
            const la = pa?.keys[0]?.lastLatencyMs ?? 9999;
            const lb = pb?.keys[0]?.lastLatencyMs ?? 9999;
            return la - lb;
          });
        }
        for (const tier of tiers) {
          const resolved = await resolveProviderTarget(tier.providerId, tier.model);
          if (resolved) targets.push(resolved);
        }
      }
    } else {
      const resolved = await resolveProviderTarget(
        activeRoute.providerId,
        activeRoute.model
      );
      if (resolved) targets.push(resolved);
    }

    return { targets, skippedAttempts };
  };

  const applyAttemptTelemetryToProviders = (attempts: RouteAttemptSummary[]) => {
    if (!attempts.length) return;
    const now = Date.now();
    const updated = providersRef.current.map((p) => {
      const related = attempts.filter((a) => a.providerId === p.id);
      if (!related.length) return p;
      const nextRr = p.keyStrategy === 'round-robin' ? p.roundRobinIndex + 1 : p.roundRobinIndex;
      return {
        ...p,
        roundRobinIndex: nextRr,
        keys: p.keys.map((k) => {
          const att = related.find((a) => a.keyId === k.id);
          if (!att) return k;
          if (att.status === 'success') {
            return {
              ...k,
              healthStatus: 'healthy' as const,
              lastLatencyMs: att.latencyMs,
              lastCheckedAt: now,
              cooldownUntil: undefined,
              usageCount: k.usageCount + 1,
            };
          }
          if (att.status === 'rate_limited') {
            return {
              ...k,
              healthStatus: 'degraded' as const,
              lastLatencyMs: att.latencyMs,
              lastCheckedAt: now,
              lastError: att.error,
              cooldownUntil: now + 60_000,
            };
          }
          return {
            ...k,
            healthStatus: 'error' as const,
            lastLatencyMs: att.latencyMs,
            lastCheckedAt: now,
            lastError: att.error,
          };
        }),
      };
    });
    onUpdateProviders(updated);
  };

  const buildSystemInstruction = (mode: AgentMode) => {
    const fileList = workspaceFiles
      .slice(0, 35)
      .map((f) => `- ${f.path}`)
      .join('\n');
    const langHint =
      language === 'fa'
        ? 'Respond in Persian (Farsi) unless the user writes in English or asks for code/English output.'
        : 'Respond in English unless the user writes in another language.';
    const phonePreviewGuidance =
      'You are running inside 9Router Android on the user\'s phone (not a desktop terminal). After creating or editing a static site (HTML/CSS/JS), tell the user to open it with the in-app "Preview site" button in the Files tab (on the .html file or its folder). NEVER instruct the user to run desktop commands like `python3 -m http.server`, `npm run dev`, `npx serve`, or visit `localhost:<port>` to view a site on the phone.';

    if (mode === 'off') {
      return `You are 9Router Android, a concise, accurate AI assistant. ${phonePreviewGuidance} ${langHint}`;
    }

    if (mode === 'plan') {
      return `You are 9Router Android Agent in PLAN MODE (inspired by OpenCode & Antigravity).
You can inspect the user's phone workspace using read-only tools (list_files, read_file, search_files).
Do NOT claim to modify files in Plan mode—instead inspect relevant files and present a crisp step-by-step plan.
${phonePreviewGuidance}
Current workspace files:\n${fileList || '(empty)'}\n${langHint}`;
    }

    const approvalLine =
      changeApprovalModeRef.current === 'accept-all'
        ? 'The user has enabled Auto-accept in Settings: mutating tools apply immediately with an Undo checkpoint.'
        : 'Every mutating tool shows a live Diff to the user for approval before writing.';

    return `You are 9Router Android Agent in BUILD MODE (inspired by OpenCode & Antigravity).
You have full file workspace tools: list_files, read_file, search_files, write_file, patch_file, delete_file, create_folder.
Always read existing files before patching or modifying them. Prefer patch_file for targeted edits and write_file for new files.
${approvalLine}
${phonePreviewGuidance}
Current workspace files:\n${fileList || '(empty)'}\n${langHint}`;
  };

  const handleSlashCommand = async (raw: string): Promise<boolean> => {
    const trimmed = raw.trim();
    const cmd = trimmed.toLowerCase();
    if (cmd === '/imagine' || cmd.startsWith('/imagine ')) {
      const prompt = trimmed.slice('/imagine'.length).trim();
      if (!prompt) {
        setInput('/imagine ');
        showToast(
          language === 'fa'
            ? 'توضیح تصویر را بعد از /imagine بنویسید'
            : 'Type an image description after /imagine'
        );
        setTimeout(() => composerTextareaRef.current?.focus(), 0);
        return true;
      }
      const encoded = encodeURIComponent(prompt);
      const imageUrl = `https://image.pollinations.ai/prompt/${encoded}?width=1024&height=1024&nologo=true`;
      const safeAlt = prompt.replace(/[\[\]]/g, '');
      const now = Date.now();
      const userMsg: ChatMessage = {
        id: `u_${now}`,
        role: 'user',
        content: trimmed,
        createdAt: now,
      };
      const assistantMsg: ChatMessage = {
        id: `a_${now + 1}`,
        role: 'assistant',
        content: `![${safeAlt}](${imageUrl})`,
        createdAt: now + 1,
        routing: {
          providerName: 'Pollinations AI',
          model: 'flux',
          latencyMs: 0,
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          fallbackUsed: false,
          attempts: [],
        },
      };
      const nextTitle =
        activeSession.messages.length === 0
          ? prompt.slice(0, 38)
          : activeSession.title;
      recordPromptHistory(trimmed, activeSession.agentMode);
      onUpdateSession({
        ...activeSession,
        title: nextTitle,
        messages: [...activeSession.messages, userMsg, assistantMsg],
        updatedAt: now + 1,
      });
      setInput('');
      return true;
    }
    if (cmd === '/plan') {
      onUpdateSession({ ...activeSession, agentMode: 'plan' });
      showToast(t.agent.planHint);
      setInput('');
      return true;
    }
    if (cmd === '/build') {
      onUpdateSession({ ...activeSession, agentMode: 'build' });
      showToast(t.agent.buildHint);
      setInput('');
      return true;
    }
    if (cmd === '/chat') {
      onUpdateSession({ ...activeSession, agentMode: 'off' });
      setInput('');
      return true;
    }
    if (cmd === '/clear') {
      onUpdateSession({ ...activeSession, messages: [], updatedAt: Date.now() });
      setInput('');
      return true;
    }
    if (cmd === '/export') {
      const blob = await exportWorkspaceAsZip();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `9router-workspace-${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      setInput('');
      return true;
    }
    if (cmd === '/tree') {
      const treeLines = workspaceNodes
        .map((n) => (n.kind === 'folder' ? `📁 ${n.path}` : `📄 ${n.path}`))
        .join('\n');
      const sysMsg: ChatMessage = {
        id: `msg_${Date.now()}`,
        role: 'assistant',
        content: `\`\`\`text\n${treeLines || '(empty workspace)'}\n\`\`\``,
        createdAt: Date.now(),
      };
      onUpdateSession({
        ...activeSession,
        messages: [...activeSession.messages, sysMsg],
        updatedAt: Date.now(),
      });
      setInput('');
      return true;
    }
    return false;
  };

  const handleSend = async (overrideText?: string) => {
    if (speech.isListening) {
      speech.stop();
    }
    const text = (overrideText ?? input).trim();
    if ((!text && attachments.length === 0) || isBusy) return;

    if (text.startsWith('/')) {
      const handled = await handleSlashCommand(text);
      if (handled) return;
    }

    abortRef.current = false;
    setIsBusy(true);
    setRunningSessionId(activeSession.id);
    setInput('');

    // Extract @file mentions and load their content into context
    const mentionedPaths = Array.from(
      new Set(
        Array.from(text.matchAll(/@(\/[^\s]+|[a-zA-Z0-9._/-]+\.[a-zA-Z0-9]+)/g)).map(
          (m) => (m[1].startsWith('/') ? m[1] : `/${m[1]}`)
        )
      )
    );

    if (text) {
      recordPromptHistory(text, activeSession.agentMode, mentionedPaths);
    }

    let enrichedUserText = text;
    if (mentionedPaths.length > 0) {
      const loadedSnippets: string[] = [];
      for (const mp of mentionedPaths.slice(0, 5)) {
        const node = await getWorkspaceNode(mp);
        if (node && node.kind === 'file') {
          loadedSnippets.push(
            `[Referenced file ${node.path}]:\n\`\`\`\n${node.content.slice(0, 6000)}\n\`\`\``
          );
        }
      }
      if (loadedSnippets.length > 0) {
        enrichedUserText = `${text}\n\n${loadedSnippets.join('\n\n')}`;
      }
    }

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: text,
      createdAt: Date.now(),
      attachments: attachments.length ? [...attachments] : undefined,
      mentionedFiles: mentionedPaths.length ? mentionedPaths : undefined,
    };

    const assistantMsgId = `a_${Date.now() + 1}`;
    const assistantMsg: ChatMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      createdAt: Date.now() + 1,
      toolSteps: [],
    };

    const nextTitle =
      activeSession.messages.length === 0 && text
        ? text.slice(0, 38)
        : activeSession.title;

    let currentSession: ChatSession = {
      ...activeSession,
      title: nextTitle,
      updatedAt: Date.now(),
      messages: [...activeSession.messages, userMsg, assistantMsg],
    };
    onUpdateSession(currentSession);
    const currentAttachments = [...attachments];
    setAttachments([]);

    const updateAssistantMessage = (updater: (m: ChatMessage) => ChatMessage) => {
      currentSession = {
        ...currentSession,
        title: nextTitle,
        updatedAt: Date.now(),
        messages: currentSession.messages.map((m) =>
          m.id === assistantMsgId ? updater(m) : m
        ),
      };
      onUpdateSession(currentSession);
    };

    // Build full conversation history; trimmed per-step via token-budget helper (24k est. tokens)
    const apiMessages: IncomingMessage[] = activeSession.messages.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    // Include inline text files attached by user
    const textFilesPrompt = currentAttachments
      .filter((a) => !a.mimeType.startsWith('image/'))
      .map((a) => {
        try {
          const decoded = decodeURIComponent(escape(atob(a.dataBase64)));
          return `[Attached file ${a.name}]:\n\`\`\`\n${decoded.slice(0, 6000)}\n\`\`\``;
        } catch {
          return `[Attached file ${a.name}]`;
        }
      })
      .join('\n\n');

    apiMessages.push({
      role: 'user',
      content: [enrichedUserText, textFilesPrompt].filter(Boolean).join('\n\n'),
      attachments: currentAttachments
        .filter((a) => a.mimeType.startsWith('image/'))
        .map((a) => ({
          name: a.name,
          mimeType: a.mimeType,
          dataBase64: a.dataBase64,
        })),
    });

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      let totalRtkSaved = 0;
      const isPlainChatStream = currentSession.agentMode === 'off';
      const maxSteps = isPlainChatStream ? 1 : 7;

      for (let stepIdx = 0; stepIdx < maxSteps; stepIdx++) {
        if (abortRef.current || controller.signal.aborted) break;

        const { targets, skippedAttempts } = await buildTargetsForRequest();
        if (targets.length === 0) {
          const skipReason =
            skippedAttempts.length > 0
              ? t.agent.noModelsForTarget
              : 'No configured provider targets available. Add an API key in Router settings.';
          updateAssistantMessage((m) => ({
            ...m,
            error: skipReason,
            routing:
              skippedAttempts.length > 0
                ? {
                    providerName: skippedAttempts[0].providerName,
                    model: skippedAttempts[0].model,
                    latencyMs: 0,
                    promptTokens: 0,
                    completionTokens: 0,
                    totalTokens: 0,
                    fallbackUsed: skippedAttempts.length > 1,
                    attempts: skippedAttempts,
                  }
                : m.routing,
          }));
          break;
        }

        const systemInstruction = buildSystemInstruction(currentSession.agentMode);
        const budgeted = applyHistoryTokenBudget(apiMessages, systemInstruction);

        let data;
        try {
          if (isPlainChatStream) {
            data = await routeChatStreamRequest({
              targets,
              messages: budgeted.messages,
              systemInstruction,
              agentMode: 'off',
              signal: controller.signal,
              onToken: (chunk) => {
                if (!chunk) return;
                updateAssistantMessage((m) => ({
                  ...m,
                  content: m.content + chunk,
                }));
              },
            });
          } else {
            data = await routeChatRequest({
              targets,
              messages: budgeted.messages,
              systemInstruction,
              agentMode: currentSession.agentMode,
            });
          }
        } catch (routeErr) {
          const errAttempts =
            typeof routeErr === 'object' && routeErr !== null && 'attempts' in routeErr
              ? ((routeErr as { attempts?: RouteAttemptLog[] }).attempts ?? [])
              : [];
          const combinedAttempts = [...skippedAttempts, ...errAttempts];
          if (errAttempts.length > 0) {
            applyAttemptTelemetryToProviders(errAttempts);
          }

          // User clicked Stop: preserve already-streamed partial text without showing an error
          if (
            controller.signal.aborted ||
            routeErr instanceof StreamAbortedError ||
            (routeErr instanceof Error && routeErr.name === 'AbortError')
          ) {
            updateAssistantMessage((m) => ({
              ...m,
              stopped: true,
              routing:
                m.routing ?? {
                  providerName: targets[0]?.providerName ?? '',
                  model: targets[0]?.model ?? '',
                  latencyMs: 0,
                  promptTokens: 0,
                  completionTokens: 0,
                  totalTokens: 0,
                  fallbackUsed: combinedAttempts.length > 1,
                  attempts: combinedAttempts,
                },
            }));
            break;
          }

          const errText =
            routeErr instanceof Error ? routeErr.message : 'Routing request failed';
          const lastAttempt = combinedAttempts[combinedAttempts.length - 1];
          updateAssistantMessage((m) => ({
            ...m,
            error: errText,
            routing:
              combinedAttempts.length > 0
                ? {
                    providerName: lastAttempt?.providerName ?? targets[0]?.providerName ?? 'Router',
                    model: lastAttempt?.model ?? targets[0]?.model ?? '',
                    latencyMs: lastAttempt?.latencyMs ?? 0,
                    promptTokens: m.routing?.promptTokens ?? 0,
                    completionTokens: m.routing?.completionTokens ?? 0,
                    totalTokens: m.routing?.totalTokens ?? 0,
                    fallbackUsed: combinedAttempts.length > 1,
                    attempts: combinedAttempts,
                  }
                : m.routing,
          }));
          onLogUsage({
            id: `log_${Date.now()}`,
            timestamp: Date.now(),
            providerId: targets[0]?.providerId ?? 'unknown',
            providerName: targets[0]?.providerName ?? 'Router',
            model: targets[0]?.model ?? 'unknown',
            success: false,
            fallbackTriggered: combinedAttempts.length > 1,
            latencyMs: 0,
            promptTokens: 0,
            completionTokens: 0,
            totalTokens: 0,
            rtkSavedTokens: totalRtkSaved,
          });
          break;
        }

        if (data.attempts) {
          applyAttemptTelemetryToProviders(data.attempts);
        }

        const attempts = [...skippedAttempts, ...(data.attempts ?? [])];
        const fallbackUsed = attempts.length > 1;
        const usage = data.usage ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

        addRecentModelUsage(data.providerId, data.model);
        onLogUsage({
          id: `log_${Date.now()}_${stepIdx}`,
          timestamp: Date.now(),
          providerId: data.providerId,
          providerName: data.providerName,
          model: data.model,
          success: true,
          fallbackTriggered: fallbackUsed,
          latencyMs: data.latencyMs ?? 0,
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
          totalTokens: usage.totalTokens,
          rtkSavedTokens: totalRtkSaved,
        });

        const toolCalls = data.toolCalls ?? [];
        updateAssistantMessage((m) => ({
          ...m,
          content: isPlainChatStream
            ? data.text || m.content
            : data.text
              ? m.content
                ? `${m.content}\n\n${data.text}`
                : data.text
              : m.content,
          rawModelParts: data.rawModelParts ?? m.rawModelParts,
          routing: {
            providerName: data.providerName,
            model: data.model,
            latencyMs: data.latencyMs ?? 0,
            promptTokens: (m.routing?.promptTokens ?? 0) + usage.promptTokens,
            completionTokens: (m.routing?.completionTokens ?? 0) + usage.completionTokens,
            totalTokens: (m.routing?.totalTokens ?? 0) + usage.totalTokens,
            fallbackUsed: Boolean(m.routing?.fallbackUsed || fallbackUsed),
            attempts,
          },
        }));

        if (toolCalls.length === 0) {
          break;
        }

        // Push assistant tool-call turn into history
        apiMessages.push({
          role: 'assistant',
          content: data.text || '',
          toolCalls,
          rawModelParts: data.rawModelParts,
        });

        // Execute each requested tool sequentially (pause for user Diff approval on mutations!)
        for (const tc of toolCalls) {
          if (abortRef.current) break;
          const stepId = `step_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

          if (READ_ONLY_TOOLS.has(tc.name)) {
            const newStep: AgentToolStep = {
              id: stepId,
              name: tc.name,
              args: tc.args,
              status: 'running',
            };
            updateAssistantMessage((m) => ({
              ...m,
              toolSteps: [...(m.toolSteps ?? []), newStep],
            }));

            const result = await executeReadOnlyTool(tc.name, tc.args, rtkCompression);
            totalRtkSaved += result.savedTokens;

            updateAssistantMessage((m) => ({
              ...m,
              toolSteps: (m.toolSteps ?? []).map((s) =>
                s.id === stepId
                  ? {
                      ...s,
                      status: 'completed',
                      output: result.output,
                      savedTokens: result.savedTokens,
                    }
                  : s
              ),
            }));

            apiMessages.push({
              role: 'tool',
              toolCallId: tc.id,
              toolName: tc.name,
              content: result.output,
            });
          } else if (MUTATING_TOOLS.has(tc.name)) {
            const approvalDecision = decideChangeApproval({
              agentMode: currentSession.agentMode,
              approvalMode: changeApprovalModeRef.current,
              mutationKind: tc.name,
            });

            if (approvalDecision === 'deny') {
              const denied = 'Mutation tools are disabled in Plan mode.';
              apiMessages.push({
                role: 'tool',
                toolCallId: tc.id,
                toolName: tc.name,
                content: denied,
              });
              continue;
            }

            const prepared = await prepareMutatingTool(tc.name, tc.args);
            if (prepared.error) {
              const errStep: AgentToolStep = {
                id: stepId,
                name: tc.name,
                args: tc.args,
                status: 'error',
                output: prepared.error,
                summary: prepared.summary,
              };
              updateAssistantMessage((m) => ({
                ...m,
                toolSteps: [...(m.toolSteps ?? []), errStep],
              }));
              apiMessages.push({
                role: 'tool',
                toolCallId: tc.id,
                toolName: tc.name,
                content: `ERROR: ${prepared.error}`,
              });
              continue;
            }

            if (approvalDecision === 'apply') {
              // Auto-accept mode: commit immediately while still creating an Undo checkpoint
              const committed = await commitPreparedMutation(prepared);
              await onRefreshWorkspace();
              const appliedStep: AgentToolStep = {
                id: stepId,
                name: tc.name,
                args: tc.args,
                status: 'approved',
                summary: prepared.summary,
                diff: prepared.diff,
                output: committed.output,
                checkpointId: committed.checkpointId,
              };
              updateAssistantMessage((m) => ({
                ...m,
                toolSteps: [...(m.toolSteps ?? []), appliedStep],
              }));
              apiMessages.push({
                role: 'tool',
                toolCallId: tc.id,
                toolName: tc.name,
                content: committed.output,
              });
              continue;
            }

            // Ask-every-time human-in-the-loop gate for write/patch/delete/folder operations
            const awaitingStep: AgentToolStep = {
              id: stepId,
              name: tc.name,
              args: tc.args,
              status: 'awaiting_approval',
              summary: prepared.summary,
              diff: prepared.diff,
            };
            updateAssistantMessage((m) => ({
              ...m,
              toolSteps: [...(m.toolSteps ?? []), awaitingStep],
            }));

            const decision = await requestMandatoryFileConfirmation(
              assistantMsgId,
              stepId,
              tc,
              prepared
            );
            setPendingApproval(null);

            if (decision === 'reject') {
              updateAssistantMessage((m) => ({
                ...m,
                toolSteps: (m.toolSteps ?? []).map((s) =>
                  s.id === stepId
                    ? { ...s, status: 'rejected', output: 'Rejected by user.' }
                    : s
                ),
              }));
              apiMessages.push({
                role: 'tool',
                toolCallId: tc.id,
                toolName: tc.name,
                content:
                  'User rejected this file operation. Do not repeat the same write/delete without asking.',
              });
            } else {
              const committed = await commitPreparedMutation(prepared);
              await onRefreshWorkspace();
              updateAssistantMessage((m) => ({
                ...m,
                toolSteps: (m.toolSteps ?? []).map((s) =>
                  s.id === stepId
                    ? {
                        ...s,
                        status: 'approved',
                        output: committed.output,
                        checkpointId: committed.checkpointId,
                      }
                    : s
                ),
              }));
              apiMessages.push({
                role: 'tool',
                toolCallId: tc.id,
                toolName: tc.name,
                content: committed.output,
              });
            }
          }
        }
      }
    } catch (err) {
      updateAssistantMessage((m) => ({
        ...m,
        error: err instanceof Error ? err.message : 'Unexpected agent error',
      }));
    } finally {
      abortControllerRef.current = null;
      setIsBusy(false);
      setRunningSessionId(null);
      setPendingApproval(null);
    }
  };

  const handleAttachImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;
    for (const file of Array.from(files)) {
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.readAsDataURL(file);
      });
      const base64 = dataUrl.split(',')[1] || '';
      setAttachments((prev) => [
        ...prev,
        {
          id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          name: file.name,
          mimeType: file.type || 'image/jpeg',
          dataBase64: base64,
          previewUrl: dataUrl,
          size: file.size,
        },
      ]);
    }
    e.target.value = '';
  };

  const handleAttachTextFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;
    for (const file of Array.from(files)) {
      const text = await file.text();
      const base64 = btoa(unescape(encodeURIComponent(text)));
      setAttachments((prev) => [
        ...prev,
        {
          id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          name: file.name,
          mimeType: file.type || 'text/plain',
          dataBase64: base64,
          size: file.size,
        },
      ]);
    }
    e.target.value = '';
  };

  const handleToggleVoiceRecord = async () => {
    // Primary path: browser Web Speech API voice-to-text for instant prompt entry
    if (speech.isSupported) {
      speech.toggle();
      return;
    }

    if (isRecording && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      return;
    }

    if (!activeTranscriptionProvider || !activeTranscriptionProvider.baseUrl) {
      showToast(t.agent.micUnavailable);
      return;
    }

    const transcribeProv = activeTranscriptionProvider;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : 'audio/mp4';
      const recorder = new MediaRecorder(stream, { mimeType });
      audioChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((tr) => tr.stop());
        const blob = new Blob(audioChunksRef.current, { type: mimeType });
        setIsTranscribing(true);
        try {
          const enabledKey = transcribeProv.keys.find((k) => k.enabled);
          const apiKey = enabledKey ? await decryptSecret(enabledKey.encryptedKey) : undefined;
          const result = await transcribeAudioWithProvider({
            baseUrl: transcribeProv.baseUrl!,
            apiKey,
            customHeaders: transcribeProv.customHeaders,
            audioBlob: blob,
            mimeType,
            languageHint: language,
          });
          if (result.text) {
            setInput((prev) => (prev ? `${prev} ${result.text}` : result.text));
          } else {
            showToast(
              language === 'fa'
                ? 'متنی از فایل صوتی استخراج نشد'
                : 'No transcription text returned'
            );
          }
        } catch (err) {
          showToast(
            err instanceof Error ? err.message : 'Voice transcription failed'
          );
        } finally {
          setIsTranscribing(false);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);
    } catch {
      showToast(
        language === 'fa'
          ? 'دسترسی میکروفون توسط مرورگر مجاز نشد'
          : 'Microphone access was denied'
      );
    }
  };

  const handleUndoCheckpointById = async (checkpointId: string) => {
    const cp = checkpoints.find((c) => c.id === checkpointId);
    if (!cp) return;
    await restoreCheckpoint(cp);
    await onRefreshWorkspace();
    showToast(t.agent.restoredToast);
  };

  return (
    <div className="flex h-full min-h-0">
      {/* Hidden multimodal inputs */}
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={handleAttachImage}
        className="hidden"
      />
      <input
        ref={textFileInputRef}
        type="file"
        accept=".txt,.md,.json,.ts,.tsx,.js,.jsx,.py,.css,.html,.yaml,.yml,.csv,.log"
        multiple
        onChange={handleAttachTextFile}
        className="hidden"
      />

      {/* Main Agent Column */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0">
        {/* Compact Agent Control Bar (Model/Combo Selector + Plan/Build Mode + History + Checkpoints) */}
        <div className="px-3 sm:px-5 py-2.5 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <button
              type="button"
              onClick={handleNewChat}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl bg-[var(--accent)] text-[var(--accent-on)] text-xs font-semibold hover:opacity-90 transition-opacity whitespace-nowrap shrink-0"
            >
              <MessageSquarePlus className="w-4 h-4 shrink-0" />
              <span>{t.agent.newChat}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowSessionsSheet(true)}
              className="min-h-[38px] px-2.5 sm:px-3 rounded-xl bg-[var(--bg-surface-tonal)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)] whitespace-nowrap shrink-0"
            >
              {t.agent.sessions} ({sessions.length})
            </button>

            <button
              type="button"
              onClick={() => setShowRouteSheet(true)}
              className="inline-flex items-center gap-1.5 min-h-[38px] max-w-[180px] sm:max-w-[260px] px-2.5 sm:px-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent)] transition-colors min-w-0"
            >
              <Layers className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span className="truncate">{activeRouteLabel}</span>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
            </button>
          </div>

          {/* OpenCode / Antigravity Plan vs Build Mode Switch */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <div className="flex items-center p-0.5 rounded-xl bg-[var(--bg-surface-tonal)]">
              {(['plan', 'build', 'off'] as AgentMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => onUpdateSession({ ...activeSession, agentMode: mode })}
                  className={`min-h-[34px] px-2.5 sm:px-3 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                    activeSession.agentMode === mode
                      ? 'bg-[var(--accent)] text-[var(--accent-on)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {mode === 'plan'
                    ? t.agent.modePlan
                    : mode === 'build'
                      ? t.agent.modeBuild
                      : t.agent.modeOff}
                </button>
              ))}
            </div>

            {changeApprovalMode === 'accept-all' && (
              <span
                title={t.agent.autoAcceptOnHint}
                aria-label={t.agent.autoAcceptOnHint}
                className="inline-flex items-center gap-1 min-h-[34px] px-2.5 rounded-xl bg-amber-500/15 border border-amber-500/35 text-amber-700 dark:text-amber-300 text-[11px] font-semibold whitespace-nowrap shrink-0"
              >
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                <span>{t.agent.autoAcceptOnChip}</span>
              </span>
            )}

            {activeSession.agentMode !== 'off' && (
              <button
                type="button"
                onClick={onNavigateFiles}
                className="hidden sm:inline-flex items-center gap-1.5 min-h-[38px] px-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap transition-colors tabular-nums"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>
                  {workspaceFiles.length} {t.nav.files}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowHistorySheet(true)}
              aria-label={t.agent.promptHistory}
              title={t.agent.promptHistory}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--accent)] whitespace-nowrap transition-colors tabular-nums"
            >
              <Clock className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span className="hidden md:inline">{t.agent.promptHistory}</span>
              <span>{promptHistory.length}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowCheckpointsSheet(true)}
              aria-label={t.agent.checkpoints}
              className="xl:hidden inline-flex items-center gap-1 min-h-[38px] px-2.5 rounded-xl border border-[var(--border-hairline)] text-xs font-medium text-[var(--text-secondary)] tabular-nums"
            >
              <History className="w-3.5 h-3.5" />
              <span>{checkpoints.length}</span>
            </button>
          </div>
        </div>

        {toast && (
          <div className="px-4 py-2 bg-[var(--accent-soft)] text-[var(--accent)] text-xs font-medium border-b border-[var(--border-hairline)]">
            {toast}
          </div>
        )}

        {isBusy && !isCurrentSessionBusy && runningSession && (
          <div className="px-4 py-2 bg-[var(--accent-soft)] border-b border-[var(--border-hairline)] flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0 text-[var(--accent)] font-medium">
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span className="truncate">
                {t.agent.backgroundRunActive}: {runningSession.title}
              </span>
            </div>
            <button
              type="button"
              onClick={() => onSelectSession(runningSession.id)}
              className="min-h-[30px] px-2.5 rounded-lg bg-[var(--accent)] text-[var(--accent-on)] text-[11px] font-semibold shrink-0"
            >
              {t.agent.viewRunningSession}
            </button>
          </div>
        )}

        {/* Messages Stream */}
        <div className="flex-1 overflow-y-auto px-3 sm:px-6 py-5">
          <div className="max-w-3xl mx-auto space-y-6 min-w-0">
            {activeSession.messages.length === 0 ? (
              <div className="py-8 sm:py-12 space-y-7">
                <div className="space-y-3 max-w-xl">
                  <div className="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
                    <Terminal className="w-6 h-6" />
                  </div>
                  <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--text-primary)] text-balance">
                    {t.agent.emptyTitle}
                  </h1>
                  <p className="text-sm sm:text-[15px] leading-7 text-[var(--text-secondary)]">
                    {t.agent.emptyDesc}
                  </p>
                  <p className="text-xs text-[var(--text-muted)]">
                    {activeSession.agentMode === 'plan' ? t.agent.planHint : t.agent.buildHint}
                  </p>
                  <div className="pt-1 flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      onClick={handleNewChat}
                      className="inline-flex items-center gap-2 min-h-[44px] px-5 rounded-2xl bg-[var(--accent)] text-[var(--accent-on)] text-sm font-semibold hover:opacity-90 transition-opacity"
                    >
                      <MessageSquarePlus className="w-4 h-4 shrink-0" />
                      <span>{t.agent.newChat}</span>
                    </button>
                  </div>
                </div>

                {/* Starter Agent Prompts (2x2 Grid) */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {STARTER_PROMPT_CARDS.map((card) => {
                    const cardTitle = language === 'fa' ? card.titleFa : card.titleEn;
                    const cardDesc = language === 'fa' ? card.descFa : card.descEn;
                    const cardPrompt = language === 'fa' ? card.promptFa : card.promptEn;
                    const CardIcon =
                      card.id === 'inspect'
                        ? FolderTree
                        : card.id === 'build'
                          ? FileCode2
                          : card.id === 'refactor'
                            ? ShieldCheck
                            : ImagePlus;
                    return (
                      <button
                        key={card.id}
                        type="button"
                        onClick={() => handleSend(cardPrompt)}
                        className="group min-h-[76px] p-4 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-start hover:border-[var(--accent)] hover:bg-[var(--bg-surface-tonal)]/45 active:scale-[0.985] transition-all duration-150 flex items-start gap-3"
                      >
                        <span className="w-9 h-9 rounded-xl bg-[var(--bg-surface-tonal)] text-[var(--accent)] flex items-center justify-center shrink-0 group-hover:bg-[var(--accent-soft)] transition-colors">
                          <CardIcon className="w-4 h-4" />
                        </span>
                        <span className="min-w-0 space-y-1">
                          <span className="block text-sm font-semibold text-[var(--text-primary)] leading-5">
                            {cardTitle}
                          </span>
                          <span className="block text-xs text-[var(--text-secondary)] leading-5 line-clamp-2">
                            {cardDesc}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Existing Sessions List */}
                {sessions.length > 0 && (
                  <div className="space-y-2.5 pt-1">
                    <div className="flex items-center justify-between px-1">
                      <h2 className="text-xs font-semibold text-[var(--text-muted)]">
                        {t.agent.recentChats} ({sessions.length})
                      </h2>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {sessions.slice(0, 8).map((s) => {
                        const isSelected = s.id === activeSession.id;
                        const isSessionRunning = runningSessionId === s.id && isBusy;
                        return (
                          <div
                            key={s.id}
                            onClick={() => onSelectSession(s.id)}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                onSelectSession(s.id);
                              }
                            }}
                            className={`p-3.5 rounded-2xl border flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                              isSelected
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                                : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-tonal)]'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2 min-w-0">
                                {isSessionRunning && (
                                  <span className="h-2 w-2 rounded-full bg-[var(--accent)] animate-pulse shrink-0" />
                                )}
                                <span className="text-sm font-medium text-[var(--text-primary)] truncate">
                                  {s.title}
                                </span>
                              </div>
                              <div className="text-[11px] text-[var(--text-muted)] tabular-nums mt-0.5">
                                {s.messages.length} msg · {s.agentMode}
                              </div>
                            </div>
                            {sessions.length > 1 && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onDeleteSession(s.id);
                                }}
                                aria-label={t.files.delete}
                                className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-xl text-[var(--text-muted)] hover:text-red-500 shrink-0"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              activeSession.messages.map((msg) => (
                <div
                  key={msg.id}
                  className={
                    msg.role === 'user'
                      ? 'flex justify-end'
                      : 'space-y-3'
                  }
                >
                  {msg.role === 'user' ? (
                    <div className="max-w-[88%] sm:max-w-[78%] rounded-3xl bg-[var(--bg-surface-tonal)] border border-[var(--border-hairline)] px-4 py-3 space-y-2.5">
                      {msg.attachments && msg.attachments.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {msg.attachments.map((att) =>
                            att.previewUrl ? (
                              <img
                                key={att.id}
                                src={att.previewUrl}
                                alt={att.name}
                                className="w-24 h-24 object-cover rounded-xl border border-[var(--border-hairline)]"
                              />
                            ) : (
                              <div
                                key={att.id}
                                className="text-xs font-mono text-[var(--text-secondary)] bg-[var(--bg-surface)] px-2.5 py-1.5 rounded-lg"
                              >
                                {att.name}
                              </div>
                            )
                          )}
                        </div>
                      )}
                      {msg.content && (
                        <p className="text-[15px] leading-7 text-[var(--text-primary)] whitespace-pre-wrap break-words">
                          {msg.content}
                        </p>
                      )}
                      {msg.mentionedFiles && msg.mentionedFiles.length > 0 && (
                        <div className="text-[11px] font-mono text-[var(--accent)]" dir="ltr">
                          {msg.mentionedFiles.join(' · ')}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {/* Tool Execution Timeline (OpenCode / Antigravity style) */}
                      {msg.toolSteps && msg.toolSteps.length > 0 && (
                        <div className="space-y-2.5">
                          {msg.toolSteps.map((step) => {
                            const isExpanded = Boolean(expandedSteps[step.id]);
                            const isPendingThis =
                              pendingApproval?.stepId === step.id &&
                              step.status === 'awaiting_approval';

                            return (
                              <div
                                key={step.id}
                                className="rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] overflow-hidden"
                              >
                                <div className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                                  <div className="flex items-center gap-2 min-w-0">
                                    {step.status === 'running' ? (
                                      <Loader2 className="w-3.5 h-3.5 text-[var(--accent)] animate-spin shrink-0" />
                                    ) : step.status === 'approved' || step.status === 'completed' ? (
                                      <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                                    ) : (
                                      <FileCode2 className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                                    )}
                                    <span className="font-mono font-semibold text-[var(--text-primary)]" dir="ltr">
                                      {step.name}
                                    </span>
                                    {typeof step.args.path === 'string' && (
                                      <span className="font-mono text-[var(--text-muted)] truncate" dir="ltr">
                                        {step.args.path}
                                      </span>
                                    )}
                                    {typeof step.args.query === 'string' && (
                                      <span className="font-mono text-[var(--text-muted)] truncate" dir="ltr">
                                        "{step.args.query}"
                                      </span>
                                    )}
                                  </div>

                                  <div className="flex items-center gap-2 shrink-0 text-[11px] text-[var(--text-muted)]">
                                    {step.savedTokens ? (
                                      <span className="tabular-nums text-[var(--accent)]">
                                        -{step.savedTokens} {t.common.tokens}
                                      </span>
                                    ) : null}

                                    {step.checkpointId && (
                                      <button
                                        type="button"
                                        onClick={() => handleUndoCheckpointById(step.checkpointId!)}
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--bg-surface-tonal)] text-[var(--text-primary)] hover:bg-[var(--accent)] hover:text-[var(--accent-on)] transition-colors"
                                      >
                                        <RotateCcw className="w-3 h-3" />
                                        <span>{t.files.restore}</span>
                                      </button>
                                    )}

                                    {step.output && !isPendingThis && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setExpandedSteps((prev) => ({
                                            ...prev,
                                            [step.id]: !prev[step.id],
                                          }))
                                        }
                                        className="p-1 rounded-lg hover:bg-[var(--bg-surface-tonal)]"
                                      >
                                        {isExpanded ? (
                                          <ChevronUp className="w-3.5 h-3.5" />
                                        ) : (
                                          <ChevronDown className="w-3.5 h-3.5" />
                                        )}
                                      </button>
                                    )}
                                  </div>
                                </div>

                                {/* Diff Preview & Human-in-the-Loop Approval Controls */}
                                {step.diff && (isPendingThis || isExpanded) && (
                                  <div className="px-3.5 pb-3.5 space-y-3">
                                    {step.summary && (
                                      <p className="text-xs text-[var(--text-secondary)]">
                                        {step.summary}
                                      </p>
                                    )}
                                    <DiffViewer diff={step.diff} />
                                  </div>
                                )}

                                {isPendingThis && pendingApproval && (
                                  <div className="px-3.5 py-3 border-t border-[var(--border-hairline)] bg-[var(--bg-surface-tonal)] flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-xs font-medium text-[var(--text-primary)]">
                                      {t.agent.awaitingApproval}
                                    </span>
                                    <div className="flex flex-wrap items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() => pendingApproval.resolve('reject')}
                                        className="min-h-[40px] px-3.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-medium text-[var(--text-primary)] hover:text-red-500"
                                      >
                                        {t.agent.rejectChange}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => pendingApproval.resolve('approve')}
                                        className={`min-h-[40px] px-4 rounded-xl text-xs font-semibold ${
                                          pendingApproval.prepared.action === 'delete'
                                            ? 'bg-red-600 text-white hover:bg-red-700'
                                            : 'bg-[var(--accent)] text-[var(--accent-on)]'
                                        }`}
                                      >
                                        {pendingApproval.prepared.action === 'delete'
                                          ? language === 'fa'
                                            ? 'تایید حذف فایل'
                                            : 'Confirm Delete'
                                          : t.agent.approveChange}
                                      </button>
                                    </div>
                                  </div>
                                )}

                                {!isPendingThis && isExpanded && step.output && (
                                  <pre
                                    dir="ltr"
                                    className="px-3.5 pb-3.5 pt-1 text-[11px] font-mono text-[var(--text-secondary)] max-h-56 overflow-auto whitespace-pre-wrap break-all border-t border-[var(--border-hairline)]"
                                  >
                                    {step.output}
                                  </pre>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {/* Structured Assistant Output: Thinking Block + Per-Model Sections */}
                      <AssistantMessageView message={msg} language={language} />
                    </div>
                  )}
                </div>
              ))
            )}

            {isCurrentSessionBusy && !pendingApproval && (
              <div className="flex items-center gap-2 text-xs text-[var(--text-muted)] px-1">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                <span>{t.agent.runningTool}</span>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>
        </div>

        {/* Smart Composer Bar (with @mention & /slash popovers, Voice, Image & File) */}
        <div className="px-3 sm:px-5 pt-2 pb-3 bg-[var(--bg-canvas)] border-t border-[var(--border-hairline)]">
          <div className="max-w-3xl mx-auto relative">
            {/* @file Mention Popover */}
            {mentionMatch && mentionMatch.length > 0 && (
              <div className="absolute bottom-full mb-2 inset-x-0 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-xl overflow-hidden z-30">
                <div className="px-3.5 py-2 text-[11px] font-medium text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
                  {t.agent.mentionFiles}
                </div>
                <div className="divide-y divide-[var(--border-hairline)] max-h-48 overflow-y-auto">
                  {mentionMatch.map((f) => (
                    <button
                      key={f.path}
                      type="button"
                      onClick={() => insertMention(f.path)}
                      className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs hover:bg-[var(--bg-surface-tonal)] text-start"
                    >
                      <span className="font-mono text-[var(--text-primary)]" dir="ltr">
                        {f.path}
                      </span>
                      <span className="text-[var(--text-muted)] tabular-nums">
                        {f.size} B
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* /slash Command Popover */}
            {slashMatch && slashMatch.length > 0 && (
              <div className="absolute bottom-full mb-2 inset-x-0 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-xl overflow-hidden z-30">
                <div className="px-3.5 py-2 text-[11px] font-medium text-[var(--text-muted)] border-b border-[var(--border-hairline)]">
                  {t.agent.slashCommands}
                </div>
                <div className="divide-y divide-[var(--border-hairline)]">
                  {slashMatch.map((item) => (
                    <button
                      key={item.cmd}
                      type="button"
                      onClick={() => handleSlashCommand(item.cmd)}
                      className="w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs hover:bg-[var(--bg-surface-tonal)]"
                    >
                      <span className="font-mono font-semibold text-[var(--accent)]" dir="ltr">
                        {item.cmd}
                      </span>
                      <span className="text-[var(--text-secondary)] truncate">
                        {language === 'fa' ? item.fa : item.en}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Pending Attachments Strip */}
            {attachments.length > 0 && (
              <div className="flex items-center gap-2 mb-2 overflow-x-auto pb-1">
                {attachments.map((att) => (
                  <div
                    key={att.id}
                    className="relative flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-xs shrink-0"
                  >
                    {att.previewUrl ? (
                      <img
                        src={att.previewUrl}
                        alt={att.name}
                        className="w-8 h-8 rounded-lg object-cover"
                      />
                    ) : (
                      <FileCode2 className="w-4 h-4 text-[var(--accent)]" />
                    )}
                    <span className="max-w-[120px] truncate">{att.name}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setAttachments((prev) => prev.filter((x) => x.id !== att.id))
                      }
                      className="p-0.5 text-[var(--text-muted)] hover:text-red-500"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {(speech.isListening || isRecording || isTranscribing) && (
              <div className="mb-2 px-3.5 py-2 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] text-xs font-medium flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {(speech.isListening || isRecording) && (
                    <span className="h-2 w-2 rounded-full bg-red-500 animate-pulse shrink-0" />
                  )}
                  <span className="truncate">
                    {speech.isListening
                      ? speech.interimTranscript
                        ? `${t.agent.voiceListening}: ${speech.interimTranscript}`
                        : t.agent.voiceListening
                      : isRecording
                        ? t.agent.recording
                        : t.agent.transcribing}
                  </span>
                </div>
                {isTranscribing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : speech.isListening ? (
                  <button
                    type="button"
                    onClick={speech.stop}
                    className="px-2 py-0.5 rounded-lg bg-red-500 text-white text-[11px] font-semibold shrink-0"
                  >
                    {t.agent.stop}
                  </button>
                ) : null}
              </div>
            )}

            <div className="rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-strong)] focus-within:border-[var(--accent)] transition-colors p-2">
              <textarea
                ref={composerTextareaRef}
                rows={1}
                enterKeyHint="enter"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={t.agent.placeholder}
                className="w-full px-3 pt-2 pb-1 bg-transparent text-[15px] leading-6 text-[var(--text-primary)] placeholder:text-[var(--text-muted)] resize-none focus:outline-none max-h-[168px] overflow-x-hidden break-words"
              />

              <div className="flex items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => imageInputRef.current?.click()}
                    aria-label={t.agent.attachImage}
                    className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-tonal)] transition-colors"
                  >
                    <ImagePlus className="w-5 h-5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => textFileInputRef.current?.click()}
                    aria-label={t.agent.attachFile}
                    className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-tonal)] transition-colors"
                  >
                    <Paperclip className="w-5 h-5" />
                  </button>
                  <button
                    type="button"
                    onClick={handleToggleVoiceRecord}
                    disabled={!speech.isSupported && !canTranscribe && !isRecording}
                    aria-pressed={speech.isListening || isRecording}
                    aria-label={
                      speech.isListening || isRecording
                        ? t.agent.voiceStop
                        : speech.isSupported || canTranscribe
                          ? t.agent.recordVoice
                          : t.agent.micUnavailable
                    }
                    title={
                      speech.isListening || isRecording
                        ? t.agent.voiceStop
                        : speech.isSupported || canTranscribe
                          ? t.agent.recordVoice
                          : t.agent.micUnavailable
                    }
                    className={`min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${
                      speech.isListening || isRecording
                        ? 'bg-red-500 text-white'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-tonal)]'
                    }`}
                  >
                    {speech.isListening || isRecording ? (
                      <MicOff className="w-5 h-5" />
                    ) : (
                      <Mic className="w-5 h-5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowHistorySheet(true)}
                    aria-label={t.agent.promptHistory}
                    title={t.agent.promptHistory}
                    className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-tonal)] transition-colors"
                  >
                    <Clock className="w-5 h-5" />
                  </button>
                </div>

                {isCurrentSessionBusy ? (
                  <button
                    type="button"
                    onClick={() => {
                      abortRef.current = true;
                      abortControllerRef.current?.abort();
                      if (pendingApproval) pendingApproval.resolve('reject');
                    }}
                    className="min-h-[42px] px-4 rounded-2xl bg-red-500/15 text-red-500 text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Square className="w-3.5 h-3.5 fill-current" />
                    <span>{t.agent.stop}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleSend()}
                    disabled={isBusy || (!input.trim() && attachments.length === 0)}
                    aria-label={t.agent.send}
                    className="min-h-[42px] min-w-[42px] px-3.5 rounded-2xl bg-[var(--accent)] text-[var(--accent-on)] disabled:opacity-35 inline-flex items-center justify-center gap-1.5 text-xs font-semibold transition-opacity"
                  >
                    <ArrowUp className="w-4 h-4" />
                    <span className="hidden sm:inline">{t.agent.send}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Desktop XL Live Files & Checkpoints Inspector (OpenCode / Antigravity Multi-Column Presence) */}
      <aside className="hidden xl:flex w-80 shrink-0 border-s border-[var(--border-hairline)] bg-[var(--bg-surface)] flex-col min-h-0">
        <div className="px-4 py-3 border-b border-[var(--border-hairline)] flex items-center justify-between">
          <span className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-2">
            <FolderTree className="w-4 h-4 text-[var(--accent)]" />
            <span>{t.agent.inspectorTitle}</span>
          </span>
          <button
            type="button"
            onClick={onNavigateFiles}
            className="text-xs text-[var(--accent)] hover:underline"
          >
            {t.nav.files}
          </button>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-hairline)]">
          {workspaceFiles.map((file) => (
            <button
              key={file.path}
              type="button"
              onClick={() => setInput((prev) => `${prev}${prev ? ' ' : ''}@${file.path} `)}
              className="w-full px-4 py-2.5 text-start hover:bg-[var(--bg-surface-tonal)] transition-colors"
            >
              <div className="text-xs font-mono text-[var(--text-primary)] truncate" dir="ltr">
                {file.path}
              </div>
              <div className="text-[11px] text-[var(--text-muted)] tabular-nums mt-0.5">
                {file.size} B {file.modifiedByAgent ? `· ${t.files.agentEdited}` : ''}
              </div>
            </button>
          ))}
        </div>

        <div className="border-t border-[var(--border-hairline)] p-4 space-y-2.5 max-h-64 overflow-y-auto">
          <div className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-2">
            <History className="w-4 h-4 text-[var(--accent)]" />
            <span>{t.agent.checkpoints}</span>
          </div>
          {checkpoints.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)]">{t.agent.noCheckpoints}</p>
          ) : (
            checkpoints.slice(0, 6).map((cp) => (
              <div
                key={cp.id}
                className="p-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="text-[11px] font-mono text-[var(--text-primary)] truncate" dir="ltr">
                    {cp.path}
                  </div>
                  <div className="text-[10px] text-[var(--text-muted)] truncate">
                    {cp.summary}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handleUndoCheckpointById(cp.id)}
                  className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:bg-[var(--accent)] hover:text-[var(--accent-on)]"
                  title={t.agent.undoFile}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
      </aside>

      {/* Route / Model / Combo Picker Bottom Sheet */}
      {showRouteSheet && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-sm p-3 sm:p-4">
          <div className="w-full max-w-md max-h-[82vh] overflow-y-auto rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-5 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-[var(--text-primary)]">
                {t.agent.selectRoute}
              </h3>
              <button
                type="button"
                onClick={() => setShowRouteSheet(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[var(--text-muted)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-semibold text-[var(--text-muted)]">
                {t.router.tabCombos}
              </div>
              {combos.map((combo) => {
                const selected =
                  activeRoute.type === 'combo' && activeRoute.comboId === combo.id;
                return (
                  <button
                    key={combo.id}
                    type="button"
                    onClick={() => {
                      onSelectActiveRoute({ type: 'combo', comboId: combo.id });
                      setShowRouteSheet(false);
                    }}
                    className={`w-full p-3.5 rounded-2xl border text-start transition-colors ${
                      selected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-tonal)]'
                    }`}
                  >
                    <div className="text-sm font-semibold text-[var(--text-primary)]">
                      {combo.name}
                    </div>
                    <div className="text-xs text-[var(--text-muted)] mt-0.5">
                      {combo.tiers.map((tier) => tier.model).join(' → ')}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="space-y-2">
              <div className="text-xs font-semibold text-[var(--text-muted)]">
                {t.router.tabProviders}
              </div>
              <SearchableModelPickerList
                language={language}
                providers={providers}
                selectedProviderId={
                  activeRoute.type === 'provider' ? activeRoute.providerId : undefined
                }
                selectedModelId={
                  activeRoute.type === 'provider' ? activeRoute.model : undefined
                }
                maxHeightClass="max-h-[42vh]"
                onSelect={(providerId, model) => {
                  onSelectActiveRoute({
                    type: 'provider',
                    providerId,
                    model,
                  });
                  setShowRouteSheet(false);
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Sessions Drawer Sheet */}
      {showSessionsSheet && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-sm p-3 sm:p-4">
          <div className="w-full max-w-md max-h-[80vh] overflow-y-auto rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-[var(--text-primary)]">
                {t.agent.sessions}
              </h3>
              <button
                type="button"
                onClick={() => {
                  handleNewChat();
                  setShowSessionsSheet(false);
                }}
                className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-xl bg-[var(--accent)] text-[var(--accent-on)] text-xs font-semibold"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t.agent.newSession}</span>
              </button>
            </div>

            <div className="divide-y divide-[var(--border-hairline)] border border-[var(--border-hairline)] rounded-2xl overflow-hidden">
              {sessions.map((s) => (
                <div
                  key={s.id}
                  onClick={() => {
                    onSelectSession(s.id);
                    setShowSessionsSheet(false);
                  }}
                  className={`p-3.5 flex items-center justify-between gap-2 cursor-pointer ${
                    s.id === activeSession.id
                      ? 'bg-[var(--accent-soft)]'
                      : 'bg-[var(--bg-canvas)] hover:bg-[var(--bg-surface-tonal)]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-sm font-medium text-[var(--text-primary)] truncate">
                      {runningSessionId === s.id && isBusy && (
                        <span className="h-2 w-2 rounded-full bg-[var(--accent)] animate-pulse shrink-0" />
                      )}
                      <span className="truncate">{s.title}</span>
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                      {s.messages.length} msg · {s.agentMode}
                    </div>
                  </div>
                  {sessions.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteSession(s.id);
                      }}
                      className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl text-[var(--text-muted)] hover:text-red-500"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setShowSessionsSheet(false)}
              className="w-full min-h-[42px] rounded-xl bg-[var(--bg-surface-tonal)] text-xs font-medium text-[var(--text-primary)]"
            >
              {t.common.close}
            </button>
          </div>
        </div>
      )}

      {/* Mobile Checkpoints Sheet */}
      {showCheckpointsSheet && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-sm p-3 sm:p-4">
          <div className="w-full max-w-md max-h-[80vh] overflow-y-auto rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-[var(--text-primary)]">
                {t.agent.checkpoints}
              </h3>
              <button
                type="button"
                onClick={() => setShowCheckpointsSheet(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[var(--text-muted)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {checkpoints.length === 0 ? (
              <p className="text-sm text-[var(--text-muted)]">{t.agent.noCheckpoints}</p>
            ) : (
              <div className="space-y-2">
                {checkpoints.map((cp) => (
                  <div
                    key={cp.id}
                    className="p-3 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-mono text-[var(--text-primary)] truncate" dir="ltr">
                        {cp.path}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] truncate">
                        {cp.summary}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleUndoCheckpointById(cp.id)}
                      className="min-h-[38px] px-3 rounded-xl bg-[var(--bg-surface-tonal)] text-xs font-medium text-[var(--text-primary)]"
                    >
                      {t.files.restore}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Searchable Prompt & File Query History Sheet */}
      {showHistorySheet && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-sm p-3 sm:p-4">
          <div className="w-full max-w-lg max-h-[82vh] flex flex-col rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Clock className="w-4 h-4 text-[var(--accent)] shrink-0" />
                <h3 className="text-base font-semibold text-[var(--text-primary)] truncate">
                  {t.agent.promptHistory}
                </h3>
                <span className="text-xs text-[var(--text-muted)] tabular-nums">
                  ({promptHistory.length})
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {promptHistory.length > 0 && (
                  <button
                    type="button"
                    onClick={clearAllHistory}
                    className="min-h-[36px] px-2.5 rounded-xl text-xs font-medium text-red-500 hover:bg-red-500/10 transition-colors"
                  >
                    {t.agent.clearHistory}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowHistorySheet(false)}
                  aria-label={t.common.close}
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="px-5 pt-3 pb-2 border-b border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
              <div className="relative">
                <Search className="w-4 h-4 text-[var(--text-muted)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
                <input
                  type="search"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder={t.agent.searchHistoryPlaceholder}
                  aria-label={t.agent.searchHistoryPlaceholder}
                  className="w-full min-h-[42px] ps-9 pe-9 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
                />
                {historySearch && (
                  <button
                    type="button"
                    onClick={() => setHistorySearch('')}
                    aria-label={t.common.close}
                    className="absolute top-1/2 -translate-y-1/2 end-1.5 min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
              {filteredPromptHistory.length === 0 ? (
                <p className="py-8 text-center text-sm text-[var(--text-muted)]">
                  {t.agent.noHistory}
                </p>
              ) : (
                filteredPromptHistory.map((item) => (
                  <div
                    key={item.id}
                    className="p-3.5 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] space-y-2.5"
                  >
                    <p className="text-sm leading-6 text-[var(--text-primary)] whitespace-pre-wrap break-words line-clamp-3">
                      {item.text}
                    </p>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)] tabular-nums">
                      <span>
                        {item.mode === 'plan'
                          ? t.agent.modePlan
                          : item.mode === 'build'
                            ? t.agent.modeBuild
                            : t.agent.modeOff}
                      </span>
                      <span>·</span>
                      <span>{new Date(item.timestamp).toLocaleString()}</span>
                      {item.mentionedFiles && item.mentionedFiles.length > 0 && (
                        <>
                          <span>·</span>
                          <span className="font-mono text-[var(--accent)]" dir="ltr">
                            {item.mentionedFiles.join(', ')}
                          </span>
                        </>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--border-hairline)]">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setInput(item.text);
                            setShowHistorySheet(false);
                          }}
                          className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-xl bg-[var(--bg-surface-tonal)] text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)] transition-colors"
                        >
                          <CornerDownLeft className="w-3.5 h-3.5 text-[var(--accent)]" />
                          <span>{t.agent.reusePrompt}</span>
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            setShowHistorySheet(false);
                            handleSend(item.text);
                          }}
                          className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-xl bg-[var(--accent)] text-[var(--accent-on)] disabled:opacity-40 text-xs font-semibold hover:opacity-90 transition-opacity"
                        >
                          <Play className="w-3.5 h-3.5" />
                          <span>{t.agent.sendAgain}</span>
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => deleteHistoryItem(item.id)}
                        aria-label={t.files.delete}
                        className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl text-[var(--text-muted)] hover:text-red-500 transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Mandatory File Operation Confirmation Dialog (OpenCode / Antigravity Gate) */}
      {pendingApproval && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t.agent.awaitingApproval}
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm p-3 sm:p-4"
        >
          <div className="w-full max-w-2xl max-h-[86vh] flex flex-col rounded-3xl bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[var(--border-hairline)] flex items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2 text-xs font-medium text-[var(--accent)]">
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  <span>{t.agent.awaitingApproval}</span>
                </div>
                <h3
                  className="text-sm sm:text-base font-mono font-semibold text-[var(--text-primary)] truncate"
                  dir="ltr"
                >
                  {pendingApproval.toolCall.name} · {pendingApproval.prepared.path}
                </h3>
                {pendingApproval.prepared.summary && (
                  <p className="text-xs text-[var(--text-secondary)]">
                    {pendingApproval.prepared.summary}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => pendingApproval.resolve('reject')}
                aria-label={t.agent.rejectChange}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 sm:p-5 overflow-y-auto flex-1">
              {pendingApproval.prepared.diff ? (
                <DiffViewer
                  diff={pendingApproval.prepared.diff}
                  maxHeightClass="max-h-[48vh]"
                />
              ) : (
                <div
                  dir="ltr"
                  className="p-4 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-xs text-[var(--text-primary)]"
                >
                  {pendingApproval.prepared.action === 'folder'
                    ? `mkdir -p ${pendingApproval.prepared.path}`
                    : pendingApproval.prepared.path}
                </div>
              )}
            </div>

            <div className="px-5 py-4 border-t border-[var(--border-hairline)] bg-[var(--bg-surface-tonal)] flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => pendingApproval.resolve('reject')}
                className="min-h-[44px] px-4 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm font-medium text-[var(--text-primary)] hover:text-red-500 transition-colors"
              >
                {t.agent.rejectChange}
              </button>
              <button
                type="button"
                onClick={() => pendingApproval.resolve('approve')}
                className={`min-h-[44px] px-5 rounded-xl text-sm font-semibold transition-opacity hover:opacity-90 ${
                  pendingApproval.prepared.action === 'delete'
                    ? 'bg-red-600 text-white'
                    : 'bg-[var(--accent)] text-[var(--accent-on)]'
                }`}
              >
                {pendingApproval.prepared.action === 'delete'
                  ? language === 'fa'
                    ? 'تایید حذف فایل'
                    : 'Confirm Delete'
                  : t.agent.approveChange}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
