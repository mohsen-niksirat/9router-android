import type { AgentMode } from '../types';
import {
  createGeminiSseStreamAccumulator,
  createOpenAISseStreamAccumulator,
} from './sseParser';

export interface IncomingAttachment {
  name: string;
  mimeType: string;
  dataBase64: string;
}

export interface NormalizedToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface IncomingMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  attachments?: IncomingAttachment[];
  toolCalls?: NormalizedToolCall[];
  toolCallId?: string;
  toolName?: string;
  /** Preserved raw Gemini model content parts when continuing tool loops */
  rawModelParts?: unknown[];
}

export interface RouteTarget {
  providerId: string;
  providerName: string;
  kind: 'built-in-gemini' | 'openai-compat' | 'cloudflare-worker' | 'custom';
  baseUrl?: string;
  model: string;
  customHeaders?: Record<string, string>;
  keys: Array<{ id: string; apiKey: string; label?: string }>;
}

export interface RouterChatRequest {
  targets: RouteTarget[];
  messages: IncomingMessage[];
  systemInstruction: string;
  agentMode: AgentMode;
}

export interface RouterChatStreamRequest extends RouterChatRequest {
  onToken: (textChunk: string) => void;
  onThinkingDelta?: (thinkingChunk: string) => void;
  signal?: AbortSignal;
  /** Initial connection timeout in ms (defaults to 15s when fallbacks exist, 25s otherwise). */
  connectTimeoutMs?: number;
  /** Per-chunk idle timeout in ms while streaming (defaults to 45s; no total wall-clock cap). */
  idleTimeoutMs?: number;
}

export class StreamAbortedError extends Error {
  readonly partialText: string;
  readonly attempts: RouteAttemptLog[];

  constructor(partialText: string, attempts: RouteAttemptLog[]) {
    super('Stream aborted by user');
    this.name = 'AbortError';
    this.partialText = partialText;
    this.attempts = attempts;
  }
}

export interface RouteAttemptLog {
  providerId: string;
  providerName: string;
  model: string;
  keyId?: string;
  status: 'success' | 'failed' | 'rate_limited';
  httpStatus?: number;
  latencyMs: number;
  error?: string;
}

export interface RouterChatResponse {
  text: string;
  thinking?: string;
  partial?: boolean;
  toolCalls: NormalizedToolCall[];
  rawModelParts?: unknown[];
  providerId: string;
  providerName: string;
  model: string;
  usedKeyId?: string;
  latencyMs: number;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  attempts: RouteAttemptLog[];
}

export interface HealthCheckResult {
  ok: boolean;
  latencyMs: number;
  status: number;
  message: string;
  models?: string[];
}

export interface DiscoverModelsResult {
  ok: boolean;
  models: string[];
  latencyMs: number;
  error?: string;
}

export interface TranscribeAudioRequest {
  baseUrl: string;
  apiKey?: string;
  customHeaders?: Record<string, string>;
  audioBlob: Blob;
  mimeType: string;
  languageHint?: 'fa' | 'en';
  model?: string;
}

export interface TranscribeAudioResult {
  text: string;
}

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';

const FORBIDDEN_CLIENT_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'origin',
  'referer',
]);

/**
 * Client-side URL validation: ONLY requires a valid URL with http: or https: protocol.
 * Intentionally allows localhost and LAN/private IPs so local Ollama / LM Studio instances work.
 */
export function validateClientBaseUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid Base URL format. Must be a valid http:// or https:// URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported protocol "${parsed.protocol}". Only http: and https: are allowed.`);
  }
  return parsed;
}

function sanitizeClientHeaders(headers?: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  for (const [k, v] of Object.entries(headers)) {
    const cleanKey = k.trim();
    if (!cleanKey || FORBIDDEN_CLIENT_HEADERS.has(cleanKey.toLowerCase())) continue;
    if (typeof v === 'string' && v.trim()) {
      out[cleanKey] = v.trim();
    }
  }
  return out;
}

function normalizeEndpoint(
  baseUrl: string,
  suffix: '/models' | '/chat/completions' | '/audio/transcriptions'
): string {
  const validated = validateClientBaseUrl(baseUrl);
  const clean = validated.toString().replace(/\/+$/, '');
  if (clean.endsWith(suffix)) return clean;

  const knownSuffixes = ['/models', '/chat/completions', '/audio/transcriptions'];
  for (const existing of knownSuffixes) {
    if (clean.endsWith(existing)) {
      return clean.slice(0, -existing.length) + suffix;
    }
  }
  return `${clean}${suffix}`;
}

async function parseJsonSafely<T>(res: Response): Promise<{
  parsed: T | null;
  rawText: string;
  isHtml: boolean;
}> {
  const rawText = await res.text();
  const trimmed = rawText.trim().toLowerCase();
  const isHtml =
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<!--');
  if (isHtml || !trimmed) {
    return { parsed: null, rawText, isHtml };
  }
  try {
    return { parsed: JSON.parse(rawText) as T, rawText, isHtml: false };
  } catch {
    return { parsed: null, rawText, isHtml: false };
  }
}

function extractModelIds(payload: unknown): string[] {
  const ids: string[] = [];
  const collect = (arr: unknown[]) => {
    for (const item of arr) {
      if (typeof item === 'string' && item.trim()) {
        ids.push(item.trim());
      } else if (item && typeof item === 'object') {
        const obj = item as { id?: unknown; name?: unknown };
        if (typeof obj.id === 'string' && obj.id.trim()) {
          ids.push(obj.id.trim());
        } else if (typeof obj.name === 'string' && obj.name.trim()) {
          ids.push(obj.name.replace(/^models\//, '').trim());
        }
      }
    }
  };

  if (Array.isArray(payload)) {
    collect(payload);
  } else if (payload && typeof payload === 'object') {
    const obj = payload as { data?: unknown; models?: unknown };
    if (Array.isArray(obj.data)) collect(obj.data);
    if (Array.isArray(obj.models)) collect(obj.models);
  }

  return Array.from(new Set(ids)).slice(0, 100);
}

function getAgentToolDefinitions(agentMode: AgentMode) {
  if (agentMode === 'off') return [];

  const readOnlyTools = [
    {
      name: 'list_files',
      description:
        'List files and folders inside the user workspace directory. Use path "/" for root.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Directory path to list, e.g. "/" or "/notes". Defaults to "/".',
          },
        },
        required: [] as string[],
      },
    },
    {
      name: 'read_file',
      description: 'Read the full text content of a file in the user workspace.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Exact workspace path of the file, e.g. "/notes/ideas.md".',
          },
        },
        required: ['path'],
      },
    },
    {
      name: 'search_files',
      description: 'Search across all text files in the workspace for a keyword or phrase.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'Case-insensitive search text or pattern.',
          },
        },
        required: ['query'],
      },
    },
  ];

  if (agentMode === 'plan') {
    return readOnlyTools;
  }

  const writeTools = [
    {
      name: 'write_file',
      description:
        'Create a new file or completely overwrite an existing file in the workspace. Requires user approval before writing.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Workspace file path, e.g. "/scripts/helper.ts".',
          },
          content: {
            type: 'string',
            description: 'Full new content to write to the file.',
          },
          summary: {
            type: 'string',
            description: 'Brief human-readable explanation of what this file change does.',
          },
        },
        required: ['path', 'content'],
      },
    },
    {
      name: 'patch_file',
      description:
        'Replace a specific exact snippet inside an existing file with updated text. Prefer this over write_file for targeted edits. Requires user approval.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Workspace file path to edit.',
          },
          search: {
            type: 'string',
            description: 'Exact existing text block in the file to replace.',
          },
          replace: {
            type: 'string',
            description: 'Replacement text block.',
          },
          summary: {
            type: 'string',
            description: 'Brief explanation of the edit.',
          },
        },
        required: ['path', 'search', 'replace'],
      },
    },
    {
      name: 'delete_file',
      description: 'Delete a file from the workspace. Requires user approval.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Workspace file path to delete.',
          },
          reason: {
            type: 'string',
            description: 'Why this file should be deleted.',
          },
        },
        required: ['path'],
      },
    },
    {
      name: 'create_folder',
      description: 'Create a new folder in the workspace.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Folder path to create, e.g. "/src/utils".',
          },
        },
        required: ['path'],
      },
    },
  ];

  return [...readOnlyTools, ...writeTools];
}

function toGeminiFunctionDeclarations(agentMode: AgentMode) {
  const defs = getAgentToolDefinitions(agentMode);
  return defs.map((def) => {
    const props: Record<string, { type: string; description: string }> = {};
    for (const [key, val] of Object.entries(def.parameters.properties)) {
      props[key] = {
        type: 'STRING',
        description: val.description,
      };
    }
    return {
      name: def.name,
      description: def.description,
      parameters: {
        type: 'OBJECT',
        properties: props,
        required: def.parameters.required,
      },
    };
  });
}

function toOpenAITools(agentMode: AgentMode) {
  const defs = getAgentToolDefinitions(agentMode);
  return defs.map((def) => ({
    type: 'function',
    function: {
      name: def.name,
      description: def.description,
      parameters: def.parameters,
    },
  }));
}

async function callGeminiDirect(
  target: RouteTarget,
  apiKey: string,
  keyId: string | undefined,
  messages: IncomingMessage[],
  systemInstruction: string,
  agentMode: AgentMode
): Promise<Omit<RouterChatResponse, 'attempts'>> {
  const start = Date.now();
  const modelName = (target.model || 'gemini-2.5-flash').replace(/^models\//, '');
  const endpoint = `${GEMINI_API_BASE}/models/${encodeURIComponent(modelName)}:generateContent`;

  type GeminiPart = Record<string, unknown>;
  const contents: Array<{ role: 'user' | 'model'; parts: GeminiPart[] }> = [];

  for (const msg of messages) {
    if (msg.role === 'user') {
      const parts: GeminiPart[] = [];
      if (msg.attachments && msg.attachments.length > 0) {
        for (const att of msg.attachments) {
          if (att.mimeType.startsWith('image/') || att.mimeType.startsWith('audio/')) {
            parts.push({
              inlineData: {
                mimeType: att.mimeType,
                data: att.dataBase64,
              },
            });
          }
        }
      }
      if (msg.content) {
        parts.push({ text: msg.content });
      }
      if (parts.length > 0) {
        contents.push({ role: 'user', parts });
      }
    } else if (msg.role === 'assistant') {
      if (msg.rawModelParts && Array.isArray(msg.rawModelParts) && msg.rawModelParts.length > 0) {
        contents.push({ role: 'model', parts: msg.rawModelParts as GeminiPart[] });
      } else {
        const parts: GeminiPart[] = [];
        if (msg.content) parts.push({ text: msg.content });
        if (msg.toolCalls && msg.toolCalls.length > 0) {
          for (const tc of msg.toolCalls) {
            parts.push({
              functionCall: {
                name: tc.name,
                args: tc.args,
              },
            });
          }
        }
        if (parts.length > 0) {
          contents.push({ role: 'model', parts });
        }
      }
    } else if (msg.role === 'tool') {
      const fnPart: GeminiPart = {
        functionResponse: {
          name: msg.toolName || 'tool',
          response: { output: msg.content },
        },
      };
      const prev = contents[contents.length - 1];
      if (prev && prev.role === 'user' && prev.parts.every((p) => 'functionResponse' in p)) {
        prev.parts.push(fnPart);
      } else {
        contents.push({ role: 'user', parts: [fnPart] });
      }
    }
  }

  const fnDeclarations = toGeminiFunctionDeclarations(agentMode);
  const body: Record<string, unknown> = {
    contents,
    ...(systemInstruction
      ? { systemInstruction: { parts: [{ text: systemInstruction }] } }
      : {}),
    ...(fnDeclarations.length > 0
      ? { tools: [{ functionDeclarations: fnDeclarations }] }
      : {}),
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 55_000);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-goog-api-key': apiKey,
        ...sanitizeClientHeaders(target.customHeaders),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const { parsed, rawText, isHtml } = await parseJsonSafely<{
      candidates?: Array<{
        content?: {
          parts?: Array<{
            text?: string;
            functionCall?: {
              id?: string;
              name?: string;
              args?: Record<string, unknown>;
            };
          }>;
        };
      }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        totalTokenCount?: number;
      };
      error?: { message?: string; status?: string };
    }>(res);

    if (!res.ok) {
      const apiErr = parsed?.error?.message || rawText.slice(0, 260) || res.statusText;
      const errObj = new Error(`HTTP ${res.status}: ${apiErr}`) as Error & { httpStatus?: number };
      errObj.httpStatus = res.status;
      throw errObj;
    }

    if (isHtml || !parsed) {
      throw new Error('Gemini API returned a non-JSON response.');
    }

    const candidateParts = parsed.candidates?.[0]?.content?.parts ?? [];
    const textChunks: string[] = [];
    const toolCalls: NormalizedToolCall[] = [];

    candidateParts.forEach((part, idx) => {
      if (typeof part.text === 'string' && part.text.length > 0) {
        textChunks.push(part.text);
      }
      if (part.functionCall && part.functionCall.name) {
        toolCalls.push({
          id: part.functionCall.id || `call_${Date.now()}_${idx}`,
          name: part.functionCall.name,
          args:
            part.functionCall.args && typeof part.functionCall.args === 'object'
              ? part.functionCall.args
              : {},
        });
      }
    });

    const promptTokens = parsed.usageMetadata?.promptTokenCount ?? 0;
    const completionTokens = parsed.usageMetadata?.candidatesTokenCount ?? 0;
    const totalTokens = parsed.usageMetadata?.totalTokenCount ?? promptTokens + completionTokens;

    return {
      text: textChunks.join(''),
      toolCalls,
      rawModelParts: candidateParts,
      providerId: target.providerId,
      providerName: target.providerName,
      model: modelName,
      usedKeyId: keyId,
      latencyMs: Date.now() - start,
      usage: { promptTokens, completionTokens, totalTokens },
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function callOpenAICompatibleDirect(
  target: RouteTarget,
  apiKey: string,
  keyId: string | undefined,
  messages: IncomingMessage[],
  systemInstruction: string,
  agentMode: AgentMode,
  includeTools: boolean
): Promise<Omit<RouterChatResponse, 'attempts'>> {
  const start = Date.now();
  if (!target.baseUrl) {
    throw new Error('Base URL is required for custom/external provider');
  }

  const endpointUrl = normalizeEndpoint(target.baseUrl, '/chat/completions');
  const customHeaders = sanitizeClientHeaders(target.customHeaders);

  const openAIMessages: Array<Record<string, unknown>> = [
    { role: 'system', content: systemInstruction },
  ];

  for (const msg of messages) {
    if (msg.role === 'user') {
      const imageAttachments = (msg.attachments ?? []).filter((a) =>
        a.mimeType.startsWith('image/')
      );
      if (imageAttachments.length > 0) {
        const contentParts: Array<Record<string, unknown>> = [];
        if (msg.content) {
          contentParts.push({ type: 'text', text: msg.content });
        }
        for (const img of imageAttachments) {
          contentParts.push({
            type: 'image_url',
            image_url: { url: `data:${img.mimeType};base64,${img.dataBase64}` },
          });
        }
        openAIMessages.push({ role: 'user', content: contentParts });
      } else {
        openAIMessages.push({ role: 'user', content: msg.content });
      }
    } else if (msg.role === 'assistant') {
      const entry: Record<string, unknown> = {
        role: 'assistant',
        content: msg.content || null,
      };
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        entry.tool_calls = msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.args ?? {}),
          },
        }));
      }
      openAIMessages.push(entry);
    } else if (msg.role === 'tool') {
      openAIMessages.push({
        role: 'tool',
        tool_call_id: msg.toolCallId || 'call_tool',
        name: msg.toolName || 'tool',
        content: msg.content,
      });
    }
  }

  const tools = includeTools ? toOpenAITools(agentMode) : [];
  const body: Record<string, unknown> = {
    model: target.model,
    messages: openAIMessages,
    ...(tools.length > 0 ? { tools, tool_choice: 'auto' } : {}),
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 55_000);

  try {
    const res = await fetch(endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        ...customHeaders,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const { parsed, rawText, isHtml } = await parseJsonSafely<{
      choices?: Array<{
        message?: {
          content?: string | null;
          reasoning_content?: string | null;
          reasoning?: string | null;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
      error?: { message?: string } | string;
    }>(res);

    if (!res.ok) {
      const apiErr =
        typeof parsed?.error === 'string'
          ? parsed.error
          : parsed?.error?.message || rawText.slice(0, 260) || res.statusText;
      const errObj = new Error(`HTTP ${res.status}: ${apiErr}`) as Error & { httpStatus?: number };
      errObj.httpStatus = res.status;
      throw errObj;
    }

    if (isHtml || !parsed) {
      throw new Error(
        `Endpoint returned non-JSON response (${endpointUrl}). Verify the Base URL.`
      );
    }

    const choiceMsg = parsed.choices?.[0]?.message;
    const text = typeof choiceMsg?.content === 'string' ? choiceMsg.content : '';
    const thinkingRaw = choiceMsg?.reasoning_content ?? choiceMsg?.reasoning;
    const thinking = typeof thinkingRaw === 'string' && thinkingRaw.length > 0 ? thinkingRaw : undefined;
    const toolCalls: NormalizedToolCall[] = (choiceMsg?.tool_calls ?? []).map((tc, idx) => {
      let parsedArgs: Record<string, unknown> = {};
      try {
        if (tc.function?.arguments) {
          const obj = JSON.parse(tc.function.arguments);
          if (obj && typeof obj === 'object') parsedArgs = obj as Record<string, unknown>;
        }
      } catch {
        parsedArgs = {};
      }
      return {
        id: tc.id || `call_${Date.now()}_${idx}`,
        name: tc.function?.name || 'unknown',
        args: parsedArgs,
      };
    });

    const promptTokens = parsed.usage?.prompt_tokens ?? 0;
    const completionTokens = parsed.usage?.completion_tokens ?? 0;
    const totalTokens = parsed.usage?.total_tokens ?? promptTokens + completionTokens;

    return {
      text,
      ...(thinking ? { thinking } : {}),
      toolCalls,
      providerId: target.providerId,
      providerName: target.providerName,
      model: target.model,
      usedKeyId: keyId,
      latencyMs: Date.now() - start,
      usage: { promptTokens, completionTokens, totalTokens },
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function routeChatRequest(req: RouterChatRequest): Promise<RouterChatResponse> {
  const attempts: RouteAttemptLog[] = [];
  let lastError = 'No configured provider targets available. Add an API key in Router settings.';

  for (const target of req.targets) {
    if (target.kind === 'built-in-gemini') {
      const validKeys = (target.keys ?? []).filter((k) => Boolean(k.apiKey?.trim()));
      if (validKeys.length === 0) {
        const msg =
          'Gemini provider is not configured. Add your own Gemini API key in Router settings.';
        attempts.push({
          providerId: target.providerId,
          providerName: target.providerName,
          model: target.model,
          status: 'failed',
          httpStatus: 401,
          latencyMs: 0,
          error: msg,
        });
        lastError = msg;
        continue;
      }

      for (const keyEntry of validKeys) {
        const start = Date.now();
        try {
          const result = await callGeminiDirect(
            target,
            keyEntry.apiKey.trim(),
            keyEntry.id,
            req.messages,
            req.systemInstruction,
            req.agentMode
          );
          attempts.push({
            providerId: target.providerId,
            providerName: target.providerName,
            model: result.model,
            keyId: keyEntry.id,
            status: 'success',
            httpStatus: 200,
            latencyMs: result.latencyMs,
          });
          return { ...result, attempts };
        } catch (err) {
          const httpStatus =
            typeof err === 'object' && err !== null && 'httpStatus' in err
              ? Number((err as { httpStatus?: number }).httpStatus)
              : undefined;
          const msg = err instanceof Error ? err.message : 'Gemini request failed';
          const is429 =
            httpStatus === 429 || msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED');
          attempts.push({
            providerId: target.providerId,
            providerName: target.providerName,
            model: target.model,
            keyId: keyEntry.id,
            status: is429 ? 'rate_limited' : 'failed',
            httpStatus,
            latencyMs: Date.now() - start,
            error: msg.slice(0, 220),
          });
          lastError = msg;
        }
      }
      continue;
    }

    // OpenAI-compatible / Cloudflare Worker / Custom provider (direct client call)
    const keyEntries =
      target.keys && target.keys.length > 0 ? target.keys : [{ id: 'no-key', apiKey: '' }];

    for (const keyEntry of keyEntries) {
      const start = Date.now();
      try {
        let result: Omit<RouterChatResponse, 'attempts'>;
        try {
          result = await callOpenAICompatibleDirect(
            target,
            keyEntry.apiKey,
            keyEntry.id === 'no-key' ? undefined : keyEntry.id,
            req.messages,
            req.systemInstruction,
            req.agentMode,
            req.agentMode !== 'off'
          );
        } catch (firstErr) {
          const firstMsg = firstErr instanceof Error ? firstErr.message : '';
          const status =
            typeof firstErr === 'object' && firstErr !== null && 'httpStatus' in firstErr
              ? Number((firstErr as { httpStatus?: number }).httpStatus)
              : 0;
          // Auto-retry once without tools if a model rejects function-calling schemas
          if (
            req.agentMode !== 'off' &&
            (status === 400 || status === 404 || status === 422) &&
            /tool|function|support|schema/i.test(firstMsg)
          ) {
            result = await callOpenAICompatibleDirect(
              target,
              keyEntry.apiKey,
              keyEntry.id === 'no-key' ? undefined : keyEntry.id,
              req.messages,
              req.systemInstruction,
              req.agentMode,
              false
            );
          } else {
            throw firstErr;
          }
        }

        attempts.push({
          providerId: target.providerId,
          providerName: target.providerName,
          model: target.model,
          keyId: keyEntry.id === 'no-key' ? undefined : keyEntry.id,
          status: 'success',
          httpStatus: 200,
          latencyMs: result.latencyMs,
        });
        return { ...result, attempts };
      } catch (err) {
        const httpStatus =
          typeof err === 'object' && err !== null && 'httpStatus' in err
            ? Number((err as { httpStatus?: number }).httpStatus)
            : undefined;
        const msg = err instanceof Error ? err.message : 'Upstream provider request failed';
        const isRateLimited = httpStatus === 429 || msg.includes('429');
        attempts.push({
          providerId: target.providerId,
          providerName: target.providerName,
          model: target.model,
          keyId: keyEntry.id === 'no-key' ? undefined : keyEntry.id,
          status: isRateLimited ? 'rate_limited' : 'failed',
          httpStatus,
          latencyMs: Date.now() - start,
          error: msg.slice(0, 220),
        });
        lastError = msg;
      }
    }
  }

  const finalErr = new Error(lastError) as Error & { attempts?: RouteAttemptLog[] };
  finalErr.attempts = attempts;
  throw finalErr;
}

const DEFAULT_CONNECT_TIMEOUT_FALLBACK_MS = 15_000;
const DEFAULT_CONNECT_TIMEOUT_SINGLE_MS = 25_000;
const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 45_000;

class StreamIdleTimeoutError extends Error {
  readonly isIdleTimeout = true;

  constructor(idleMs: number) {
    super(`Stream idle timeout after ${idleMs}ms`);
    this.name = 'StreamIdleTimeoutError';
  }
}

function createConnectAbortController(
  externalSignal?: AbortSignal,
  connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_SINGLE_MS
): {
  controller: AbortController;
  clearConnectTimeout: () => void;
  cleanup: () => void;
  isExternallyAborted: () => boolean;
  didConnectTimeout: () => boolean;
} {
  const controller = new AbortController();
  let connectTimedOut = false;
  let connectTimer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    connectTimedOut = true;
    controller.abort();
  }, connectTimeoutMs);

  const clearConnectTimeout = () => {
    if (connectTimer !== null) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
  };

  const onExternalAbort = () => {
    clearConnectTimeout();
    controller.abort();
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      clearConnectTimeout();
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    controller,
    clearConnectTimeout,
    cleanup: () => {
      clearConnectTimeout();
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
    isExternallyAborted: () => Boolean(externalSignal?.aborted),
    didConnectTimeout: () => connectTimedOut,
  };
}

async function readChunkWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleTimeoutMs: number
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new StreamIdleTimeoutError(idleTimeoutMs));
        }, idleTimeoutMs);
      }),
    ]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

function buildGeminiContents(messages: IncomingMessage[]) {
  type GeminiPart = Record<string, unknown>;
  const contents: Array<{ role: 'user' | 'model'; parts: GeminiPart[] }> = [];

  for (const msg of messages) {
    if (msg.role === 'user') {
      const parts: GeminiPart[] = [];
      if (msg.attachments && msg.attachments.length > 0) {
        for (const att of msg.attachments) {
          if (att.mimeType.startsWith('image/') || att.mimeType.startsWith('audio/')) {
            parts.push({
              inlineData: {
                mimeType: att.mimeType,
                data: att.dataBase64,
              },
            });
          }
        }
      }
      if (msg.content) {
        parts.push({ text: msg.content });
      }
      if (parts.length > 0) {
        contents.push({ role: 'user', parts });
      }
    } else if (msg.role === 'assistant') {
      const parts: GeminiPart[] = [];
      if (msg.content) parts.push({ text: msg.content });
      if (parts.length > 0) {
        contents.push({ role: 'model', parts });
      }
    }
  }

  return contents;
}

function buildOpenAIMessages(messages: IncomingMessage[], systemInstruction: string) {
  const openAIMessages: Array<Record<string, unknown>> = [
    { role: 'system', content: systemInstruction },
  ];

  for (const msg of messages) {
    if (msg.role === 'user') {
      const imageAttachments = (msg.attachments ?? []).filter((a) =>
        a.mimeType.startsWith('image/')
      );
      if (imageAttachments.length > 0) {
        const contentParts: Array<Record<string, unknown>> = [];
        if (msg.content) {
          contentParts.push({ type: 'text', text: msg.content });
        }
        for (const img of imageAttachments) {
          contentParts.push({
            type: 'image_url',
            image_url: { url: `data:${img.mimeType};base64,${img.dataBase64}` },
          });
        }
        openAIMessages.push({ role: 'user', content: contentParts });
      } else {
        openAIMessages.push({ role: 'user', content: msg.content });
      }
    } else if (msg.role === 'assistant') {
      openAIMessages.push({
        role: 'assistant',
        content: msg.content || '',
      });
    }
  }

  return openAIMessages;
}

async function callGeminiStreamDirect(
  target: RouteTarget,
  apiKey: string,
  keyId: string | undefined,
  messages: IncomingMessage[],
  systemInstruction: string,
  onToken: (textChunk: string) => void,
  externalSignal?: AbortSignal,
  connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_SINGLE_MS,
  idleTimeoutMs = DEFAULT_STREAM_IDLE_TIMEOUT_MS
): Promise<Omit<RouterChatResponse, 'attempts'>> {
  const start = Date.now();
  const modelName = (target.model || 'gemini-2.5-flash').replace(/^models\//, '');
  const endpoint = `${GEMINI_API_BASE}/models/${encodeURIComponent(modelName)}:streamGenerateContent?alt=sse`;

  const body: Record<string, unknown> = {
    contents: buildGeminiContents(messages),
    ...(systemInstruction
      ? { systemInstruction: { parts: [{ text: systemInstruction }] } }
      : {}),
  };

  const { controller, clearConnectTimeout, cleanup, isExternallyAborted, didConnectTimeout } =
    createConnectAbortController(externalSignal, connectTimeoutMs);
  let emittedAnyToken = false;
  let partialText = '';

  const wrappedOnToken = (chunk: string) => {
    emittedAnyToken = true;
    partialText += chunk;
    onToken(chunk);
  };

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
        'x-goog-api-key': apiKey,
        ...sanitizeClientHeaders(target.customHeaders),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    clearConnectTimeout();

    if (!res.ok) {
      const { parsed, rawText } = await parseJsonSafely<{ error?: { message?: string } }>(res);
      const apiErr = parsed?.error?.message || rawText.slice(0, 260) || res.statusText;
      const errObj = new Error(`HTTP ${res.status}: ${apiErr}`) as Error & { httpStatus?: number };
      errObj.httpStatus = res.status;
      throw errObj;
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.body || contentType.includes('application/json')) {
      const { parsed, isHtml } = await parseJsonSafely<{
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          totalTokenCount?: number;
        };
      }>(res);
      if (isHtml || !parsed) {
        throw new Error('Gemini API returned a non-JSON response.');
      }
      const text = (parsed.candidates?.[0]?.content?.parts ?? [])
        .map((p) => (typeof p.text === 'string' ? p.text : ''))
        .join('');
      if (text) wrappedOnToken(text);
      const promptTokens = parsed.usageMetadata?.promptTokenCount ?? 0;
      const completionTokens = parsed.usageMetadata?.candidatesTokenCount ?? 0;
      const totalTokens = parsed.usageMetadata?.totalTokenCount ?? promptTokens + completionTokens;
      return {
        text,
        toolCalls: [],
        providerId: target.providerId,
        providerName: target.providerName,
        model: modelName,
        usedKeyId: keyId,
        latencyMs: Date.now() - start,
        usage: { promptTokens, completionTokens, totalTokens },
      };
    }

    const acc = createGeminiSseStreamAccumulator(wrappedOnToken);
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let idleTimedOut = false;

    try {
      while (true) {
        const { done, value } = await readChunkWithIdleTimeout(reader, idleTimeoutMs);
        if (done) break;
        acc.push(decoder.decode(value, { stream: true }));
      }
      acc.push(decoder.decode());
    } catch (streamErr) {
      if (streamErr instanceof StreamIdleTimeoutError) {
        idleTimedOut = true;
        reader.cancel().catch(() => {});
        if (!emittedAnyToken) {
          throw streamErr;
        }
      } else {
        throw streamErr;
      }
    } finally {
      reader.releaseLock();
    }

    const final = acc.finish();
    return {
      text: final.text,
      ...(idleTimedOut ? { partial: true } : {}),
      toolCalls: [],
      providerId: target.providerId,
      providerName: target.providerName,
      model: modelName,
      usedKeyId: keyId,
      latencyMs: Date.now() - start,
      usage: final.usage,
    };
  } catch (err) {
    if (isExternallyAborted()) {
      throw new StreamAbortedError(partialText, []);
    }
    const baseErr = didConnectTimeout()
      ? new Error(`Connect timeout after ${connectTimeoutMs}ms`)
      : err instanceof Error
        ? err
        : new Error('Gemini stream request failed');
    const wrapped = baseErr as Error & { emittedTokens?: boolean; partialText?: string };
    wrapped.emittedTokens = emittedAnyToken;
    wrapped.partialText = partialText;
    throw wrapped;
  } finally {
    cleanup();
  }
}

async function callOpenAICompatibleStreamDirect(
  target: RouteTarget,
  apiKey: string,
  keyId: string | undefined,
  messages: IncomingMessage[],
  systemInstruction: string,
  includeUsageOption: boolean,
  onToken: (textChunk: string) => void,
  onThinkingDelta?: (thinkingChunk: string) => void,
  externalSignal?: AbortSignal,
  connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_SINGLE_MS,
  idleTimeoutMs = DEFAULT_STREAM_IDLE_TIMEOUT_MS
): Promise<Omit<RouterChatResponse, 'attempts'>> {
  const start = Date.now();
  if (!target.baseUrl) {
    throw new Error('Base URL is required for custom/external provider');
  }

  const endpointUrl = normalizeEndpoint(target.baseUrl, '/chat/completions');
  const customHeaders = sanitizeClientHeaders(target.customHeaders);
  const body: Record<string, unknown> = {
    model: target.model,
    messages: buildOpenAIMessages(messages, systemInstruction),
    stream: true,
    ...(includeUsageOption ? { stream_options: { include_usage: true } } : {}),
  };

  const { controller, clearConnectTimeout, cleanup, isExternallyAborted, didConnectTimeout } =
    createConnectAbortController(externalSignal, connectTimeoutMs);
  let emittedAnyToken = false;
  let partialText = '';

  const wrappedOnToken = (chunk: string) => {
    emittedAnyToken = true;
    partialText += chunk;
    onToken(chunk);
  };

  const wrappedOnThinkingDelta = (chunk: string) => {
    emittedAnyToken = true;
    onThinkingDelta?.(chunk);
  };

  try {
    const res = await fetch(endpointUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        ...customHeaders,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    clearConnectTimeout();

    if (!res.ok) {
      const { parsed, rawText } = await parseJsonSafely<{
        error?: { message?: string } | string;
      }>(res);
      const apiErr =
        typeof parsed?.error === 'string'
          ? parsed.error
          : parsed?.error?.message || rawText.slice(0, 260) || res.statusText;
      const errObj = new Error(`HTTP ${res.status}: ${apiErr}`) as Error & { httpStatus?: number };
      errObj.httpStatus = res.status;
      throw errObj;
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.body || contentType.includes('application/json')) {
      const { parsed, isHtml } = await parseJsonSafely<{
        choices?: Array<{
          message?: {
            content?: string | null;
            reasoning_content?: string | null;
            reasoning?: string | null;
          };
        }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
        };
      }>(res);
      if (isHtml || !parsed) {
        throw new Error(
          `Endpoint returned non-JSON response (${endpointUrl}). Verify the Base URL.`
        );
      }
      const choiceMsg = parsed.choices?.[0]?.message;
      const thinkingRaw = choiceMsg?.reasoning_content ?? choiceMsg?.reasoning;
      const thinking =
        typeof thinkingRaw === 'string' && thinkingRaw.length > 0 ? thinkingRaw : undefined;
      if (thinking) wrappedOnThinkingDelta(thinking);
      const text = typeof choiceMsg?.content === 'string' ? choiceMsg.content : '';
      if (text) wrappedOnToken(text);
      const promptTokens = parsed.usage?.prompt_tokens ?? 0;
      const completionTokens = parsed.usage?.completion_tokens ?? 0;
      const totalTokens = parsed.usage?.total_tokens ?? promptTokens + completionTokens;
      return {
        text,
        ...(thinking ? { thinking } : {}),
        toolCalls: [],
        providerId: target.providerId,
        providerName: target.providerName,
        model: target.model,
        usedKeyId: keyId,
        latencyMs: Date.now() - start,
        usage: { promptTokens, completionTokens, totalTokens },
      };
    }

    const acc = createOpenAISseStreamAccumulator(wrappedOnToken, wrappedOnThinkingDelta);
    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let idleTimedOut = false;

    try {
      while (true) {
        const { done, value } = await readChunkWithIdleTimeout(reader, idleTimeoutMs);
        if (done) break;
        acc.push(decoder.decode(value, { stream: true }));
      }
      acc.push(decoder.decode());
    } catch (streamErr) {
      if (streamErr instanceof StreamIdleTimeoutError) {
        idleTimedOut = true;
        reader.cancel().catch(() => {});
        if (!emittedAnyToken) {
          throw streamErr;
        }
      } else {
        throw streamErr;
      }
    } finally {
      reader.releaseLock();
    }

    const final = acc.finish();
    return {
      text: final.text,
      ...(final.thinking ? { thinking: final.thinking } : {}),
      ...(idleTimedOut ? { partial: true } : {}),
      toolCalls: [],
      providerId: target.providerId,
      providerName: target.providerName,
      model: target.model,
      usedKeyId: keyId,
      latencyMs: Date.now() - start,
      usage: final.usage,
    };
  } catch (err) {
    if (isExternallyAborted()) {
      throw new StreamAbortedError(partialText, []);
    }
    const baseErr = didConnectTimeout()
      ? new Error(`Connect timeout after ${connectTimeoutMs}ms`)
      : err instanceof Error
        ? err
        : new Error('Upstream stream request failed');
    const wrapped = baseErr as Error & { emittedTokens?: boolean; partialText?: string };
    wrapped.emittedTokens = emittedAnyToken;
    wrapped.partialText = partialText;
    throw wrapped;
  } finally {
    cleanup();
  }
}

/**
 * Streaming variant of `routeChatRequest` for plain chat mode (`agentMode === 'off'`).
 * - Falls back to subsequent keys/targets ONLY if a target fails before any token is emitted.
 * - Once tokens have been emitted to the UI, never silently restarts with another provider;
 *   surfaces the error on the partial message instead.
 * - Agent modes (`plan` / `build`) delegate directly to non-streaming `routeChatRequest`.
 */
export async function routeChatStreamRequest(
  req: RouterChatStreamRequest
): Promise<RouterChatResponse> {
  if (req.agentMode !== 'off') {
    return routeChatRequest(req);
  }

  const attempts: RouteAttemptLog[] = [];
  let lastError = 'No configured provider targets available. Add an API key in Router settings.';

  const totalEndpoints = req.targets.reduce(
    (sum, t) => sum + Math.max(1, (t.keys ?? []).length),
    0
  );
  const connectTimeoutMs =
    req.connectTimeoutMs ??
    (totalEndpoints > 1 ? DEFAULT_CONNECT_TIMEOUT_FALLBACK_MS : DEFAULT_CONNECT_TIMEOUT_SINGLE_MS);
  const idleTimeoutMs = req.idleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS;

  for (const target of req.targets) {
    if (req.signal?.aborted) {
      throw new StreamAbortedError('', attempts);
    }

    if (target.kind === 'built-in-gemini') {
      const validKeys = (target.keys ?? []).filter((k) => Boolean(k.apiKey?.trim()));
      if (validKeys.length === 0) {
        const msg =
          'Gemini provider is not configured. Add your own Gemini API key in Router settings.';
        attempts.push({
          providerId: target.providerId,
          providerName: target.providerName,
          model: target.model,
          status: 'failed',
          httpStatus: 401,
          latencyMs: 0,
          error: msg,
        });
        lastError = msg;
        continue;
      }

      for (const keyEntry of validKeys) {
        if (req.signal?.aborted) {
          throw new StreamAbortedError('', attempts);
        }
        const start = Date.now();
        try {
          const result = await callGeminiStreamDirect(
            target,
            keyEntry.apiKey.trim(),
            keyEntry.id,
            req.messages,
            req.systemInstruction,
            req.onToken,
            req.signal,
            connectTimeoutMs,
            idleTimeoutMs
          );
          attempts.push({
            providerId: target.providerId,
            providerName: target.providerName,
            model: result.model,
            keyId: keyEntry.id,
            status: 'success',
            httpStatus: 200,
            latencyMs: result.latencyMs,
          });
          return { ...result, attempts };
        } catch (err) {
          if (err instanceof StreamAbortedError || req.signal?.aborted) {
            const partial = err instanceof StreamAbortedError ? err.partialText : '';
            throw new StreamAbortedError(partial, attempts);
          }

          const httpStatus =
            typeof err === 'object' && err !== null && 'httpStatus' in err
              ? Number((err as { httpStatus?: number }).httpStatus)
              : undefined;
          const emittedTokens =
            typeof err === 'object' && err !== null && 'emittedTokens' in err
              ? Boolean((err as { emittedTokens?: boolean }).emittedTokens)
              : false;
          const msg = err instanceof Error ? err.message : 'Gemini stream failed';
          const is429 =
            httpStatus === 429 || msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED');

          attempts.push({
            providerId: target.providerId,
            providerName: target.providerName,
            model: target.model,
            keyId: keyEntry.id,
            status: is429 ? 'rate_limited' : 'failed',
            httpStatus,
            latencyMs: Date.now() - start,
            error: msg.slice(0, 220),
          });
          lastError = msg;

          // Never silently restart mid-answer once tokens reached the UI
          if (emittedTokens) {
            const partialErr = new Error(msg) as Error & {
              attempts?: RouteAttemptLog[];
              emittedTokens?: boolean;
            };
            partialErr.attempts = attempts;
            partialErr.emittedTokens = true;
            throw partialErr;
          }
        }
      }
      continue;
    }

    // OpenAI-compatible / Cloudflare Worker / Custom provider streaming
    const keyEntries =
      target.keys && target.keys.length > 0 ? target.keys : [{ id: 'no-key', apiKey: '' }];

    for (const keyEntry of keyEntries) {
      if (req.signal?.aborted) {
        throw new StreamAbortedError('', attempts);
      }
      const start = Date.now();
      try {
        let result: Omit<RouterChatResponse, 'attempts'>;
        try {
          result = await callOpenAICompatibleStreamDirect(
            target,
            keyEntry.apiKey,
            keyEntry.id === 'no-key' ? undefined : keyEntry.id,
            req.messages,
            req.systemInstruction,
            true,
            req.onToken,
            req.onThinkingDelta,
            req.signal,
            connectTimeoutMs,
            idleTimeoutMs
          );
        } catch (firstErr) {
          if (firstErr instanceof StreamAbortedError || req.signal?.aborted) {
            throw firstErr;
          }
          const emitted =
            typeof firstErr === 'object' && firstErr !== null && 'emittedTokens' in firstErr
              ? Boolean((firstErr as { emittedTokens?: boolean }).emittedTokens)
              : false;
          const status =
            typeof firstErr === 'object' && firstErr !== null && 'httpStatus' in firstErr
              ? Number((firstErr as { httpStatus?: number }).httpStatus)
              : 0;
          const firstMsg = firstErr instanceof Error ? firstErr.message : '';
          // Retry once without stream_options if gateway rejects stream_options before emitting any token
          if (
            !emitted &&
            (status === 400 || status === 422) &&
            /stream_options|include_usage|unknown|unrecognized|extra_forbidden/i.test(firstMsg)
          ) {
            result = await callOpenAICompatibleStreamDirect(
              target,
              keyEntry.apiKey,
              keyEntry.id === 'no-key' ? undefined : keyEntry.id,
              req.messages,
              req.systemInstruction,
              false,
              req.onToken,
              req.onThinkingDelta,
              req.signal,
              connectTimeoutMs,
              idleTimeoutMs
            );
          } else {
            throw firstErr;
          }
        }

        attempts.push({
          providerId: target.providerId,
          providerName: target.providerName,
          model: target.model,
          keyId: keyEntry.id === 'no-key' ? undefined : keyEntry.id,
          status: 'success',
          httpStatus: 200,
          latencyMs: result.latencyMs,
        });
        return { ...result, attempts };
      } catch (err) {
        if (err instanceof StreamAbortedError || req.signal?.aborted) {
          const partial = err instanceof StreamAbortedError ? err.partialText : '';
          throw new StreamAbortedError(partial, attempts);
        }

        const httpStatus =
          typeof err === 'object' && err !== null && 'httpStatus' in err
            ? Number((err as { httpStatus?: number }).httpStatus)
            : undefined;
        const emittedTokens =
          typeof err === 'object' && err !== null && 'emittedTokens' in err
            ? Boolean((err as { emittedTokens?: boolean }).emittedTokens)
            : false;
        const msg = err instanceof Error ? err.message : 'Upstream stream request failed';
        const isRateLimited = httpStatus === 429 || msg.includes('429');

        attempts.push({
          providerId: target.providerId,
          providerName: target.providerName,
          model: target.model,
          keyId: keyEntry.id === 'no-key' ? undefined : keyEntry.id,
          status: isRateLimited ? 'rate_limited' : 'failed',
          httpStatus,
          latencyMs: Date.now() - start,
          error: msg.slice(0, 220),
        });
        lastError = msg;

        // Never silently restart mid-answer once tokens reached the UI
        if (emittedTokens) {
          const partialErr = new Error(msg) as Error & {
            attempts?: RouteAttemptLog[];
            emittedTokens?: boolean;
          };
          partialErr.attempts = attempts;
          partialErr.emittedTokens = true;
          throw partialErr;
        }
      }
    }
  }

  const finalErr = new Error(lastError) as Error & { attempts?: RouteAttemptLog[] };
  finalErr.attempts = attempts;
  throw finalErr;
}

export async function checkProviderHealth(params: {
  kind: RouteTarget['kind'];
  baseUrl?: string;
  apiKey?: string;
  customHeaders?: Record<string, string>;
  model?: string;
}): Promise<HealthCheckResult> {
  const start = Date.now();

  if (params.kind === 'built-in-gemini') {
    const key = params.apiKey?.trim();
    if (!key) {
      return {
        ok: false,
        latencyMs: 0,
        status: 401,
        message: 'Not configured — add a Gemini API key first.',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14_000);
    try {
      const res = await fetch(`${GEMINI_API_BASE}/models`, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'x-goog-api-key': key,
          ...sanitizeClientHeaders(params.customHeaders),
        },
        signal: controller.signal,
      });
      const latencyMs = Date.now() - start;
      const { parsed, rawText, isHtml } = await parseJsonSafely<{
        models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
        error?: { message?: string };
      }>(res);

      if (!res.ok || isHtml || !parsed) {
        return {
          ok: false,
          latencyMs,
          status: res.status,
          message: `HTTP ${res.status}: ${parsed?.error?.message || rawText.slice(0, 140) || res.statusText}`,
        };
      }

      const discovered = (parsed.models ?? [])
        .filter(
          (m) =>
            !m.supportedGenerationMethods ||
            m.supportedGenerationMethods.includes('generateContent')
        )
        .map((m) => (m.name || '').replace(/^models\//, '').trim())
        .filter((id) => id.startsWith('gemini'))
        .slice(0, 80);

      return {
        ok: true,
        latencyMs,
        status: res.status,
        message:
          discovered.length > 0
            ? `Connected (${discovered.length} Gemini models)`
            : 'Connected to Gemini API',
        models: discovered,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        status: 0,
        message: err instanceof Error ? err.message.slice(0, 180) : 'Connection failed',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  if (!params.baseUrl) {
    return { ok: false, latencyMs: 0, status: 400, message: 'Missing Base URL' };
  }

  let modelsUrl: string;
  try {
    modelsUrl = normalizeEndpoint(params.baseUrl, '/models');
  } catch (err) {
    return {
      ok: false,
      latencyMs: 0,
      status: 400,
      message: err instanceof Error ? err.message : 'Invalid Base URL',
    };
  }

  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(params.apiKey ? { Authorization: `Bearer ${params.apiKey}` } : {}),
    ...sanitizeClientHeaders(params.customHeaders),
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 14_000);
  try {
    const res = await fetch(modelsUrl, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    const latencyMs = Date.now() - start;
    const { parsed, rawText, isHtml } = await parseJsonSafely<unknown>(res);

    if (res.ok && !isHtml) {
      const discovered = extractModelIds(parsed);
      return {
        ok: true,
        latencyMs,
        status: res.status,
        message:
          discovered.length > 0
            ? `Connected (${discovered.length} models)`
            : 'Connected successfully',
        models: discovered,
      };
    }

    // Fallback ping via /chat/completions if gateway does not expose /models
    if ((res.status === 404 || res.status === 405) && params.model) {
      const chatUrl = normalizeEndpoint(params.baseUrl, '/chat/completions');
      const pingRes = await fetch(chatUrl, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: params.model,
          messages: [{ role: 'user', content: 'ping' }],
          max_tokens: 1,
        }),
        signal: controller.signal,
      });
      const pingLatency = Date.now() - start;
      if (pingRes.ok) {
        return {
          ok: true,
          latencyMs: pingLatency,
          status: pingRes.status,
          message: 'Connected successfully',
        };
      }
      const errText = await pingRes.text();
      return {
        ok: false,
        latencyMs: pingLatency,
        status: pingRes.status,
        message: `HTTP ${pingRes.status}: ${errText.slice(0, 140) || pingRes.statusText}`,
      };
    }

    return {
      ok: false,
      latencyMs,
      status: res.status,
      message: isHtml
        ? `HTTP ${res.status}: Non-JSON HTML returned from ${modelsUrl}`
        : `HTTP ${res.status}: ${rawText.slice(0, 140) || res.statusText}`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      status: 0,
      message: err instanceof Error ? err.message.slice(0, 180) : 'Connection failed',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function discoverProviderModels(params: {
  kind: RouteTarget['kind'];
  baseUrl?: string;
  apiKey?: string;
  customHeaders?: Record<string, string>;
}): Promise<DiscoverModelsResult> {
  const health = await checkProviderHealth(params);
  if (!health.ok) {
    return {
      ok: false,
      models: [],
      latencyMs: health.latencyMs,
      error: health.message,
    };
  }
  const models = health.models ?? [];
  return {
    ok: models.length > 0,
    models,
    latencyMs: health.latencyMs,
    error: models.length > 0 ? undefined : 'No models returned from provider',
  };
}

export async function transcribeAudioWithProvider(
  params: TranscribeAudioRequest
): Promise<TranscribeAudioResult> {
  const endpoint = normalizeEndpoint(params.baseUrl, '/audio/transcriptions');
  const ext = params.mimeType.includes('mp4')
    ? 'm4a'
    : params.mimeType.includes('ogg')
      ? 'ogg'
      : 'webm';

  const formData = new FormData();
  formData.append('file', params.audioBlob, `recording.${ext}`);
  formData.append('model', params.model || 'whisper-1');
  if (params.languageHint) {
    formData.append('language', params.languageHint);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        ...(params.apiKey ? { Authorization: `Bearer ${params.apiKey}` } : {}),
        ...sanitizeClientHeaders(params.customHeaders),
      },
      body: formData,
      signal: controller.signal,
    });

    const { parsed, rawText, isHtml } = await parseJsonSafely<{
      text?: string;
      error?: { message?: string } | string;
    }>(res);

    if (!res.ok) {
      const apiErr =
        typeof parsed?.error === 'string'
          ? parsed.error
          : parsed?.error?.message || rawText.slice(0, 200) || res.statusText;
      throw new Error(`HTTP ${res.status}: ${apiErr}`);
    }

    if (parsed && typeof parsed.text === 'string') {
      return { text: parsed.text.trim() };
    }

    if (!isHtml && rawText.trim()) {
      return { text: rawText.trim() };
    }

    throw new Error('Transcription endpoint did not return text.');
  } finally {
    clearTimeout(timer);
  }
}
