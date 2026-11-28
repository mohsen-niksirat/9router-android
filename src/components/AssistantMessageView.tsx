import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Gauge,
  Square,
} from 'lucide-react';
import { getCopy } from '../i18n';
import {
  groupAttemptsIntoModelSections,
  type ModelAttemptSection,
  type ModelSectionStatus,
} from '../lib/chatMessageFormat';
import type { AppLanguage, ChatMessage } from '../types';
import { MarkdownRenderer } from './MarkdownRenderer';

interface AssistantMessageViewProps {
  message: ChatMessage;
  language: AppLanguage;
}

const ThinkingBlock: React.FC<{
  thinking: string;
  hasAnswer: boolean;
  isStreaming: boolean;
  language: AppLanguage;
}> = ({ thinking, hasAnswer, isStreaming, language }) => {
  const t = getCopy(language);
  // Track manual user toggle; until toggled, open while streaming thinking with no answer yet,
  // and collapse by default once the answer starts.
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const [copied, setCopied] = useState(false);

  const isExpanded = userExpanded !== null ? userExpanded : isStreaming && !hasAnswer;

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(thinking);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <div className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface-tonal)]/55 overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          onClick={() => setUserExpanded(!isExpanded)}
          aria-expanded={isExpanded}
          className="flex items-center gap-2 min-w-0 flex-1 text-start text-xs text-[var(--text-muted)] hover:text-[var(--text-secondary)] transition-colors"
        >
          <Brain className={`w-3.5 h-3.5 shrink-0 ${isStreaming ? 'animate-pulse text-[var(--accent)]' : ''}`} />
          <span className="font-medium truncate">
            {isStreaming && !hasAnswer ? t.agent.thinkingStreaming : t.agent.thinkingLabel}
          </span>
          {isExpanded ? (
            <ChevronUp className="w-3.5 h-3.5 shrink-0 opacity-75" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-75" />
          )}
        </button>

        <button
          type="button"
          onClick={handleCopy}
          aria-label={t.agent.copySection}
          title={t.agent.copySection}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)] transition-colors shrink-0"
        >
          {copied ? <Check className="w-3 h-3 text-[var(--accent)]" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? t.agent.copied : t.agent.copySection}</span>
        </button>
      </div>

      {isExpanded && (
        <div className="px-3.5 pb-3 pt-1 border-t border-[var(--border-hairline)] text-xs leading-5 text-[var(--text-muted)] whitespace-pre-wrap break-words max-h-64 overflow-y-auto">
          {thinking}
        </div>
      )}
    </div>
  );
};

function getStatusBadge(status: ModelSectionStatus, language: AppLanguage) {
  const t = getCopy(language);
  if (status === 'answered') {
    return {
      label: t.agent.statusAnswered,
      className: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400',
      icon: <Check className="w-3 h-3 shrink-0" />,
    };
  }
  if (status === 'stopped') {
    return {
      label: t.agent.statusStopped,
      className: 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
      icon: <Square className="w-2.5 h-2.5 fill-current shrink-0" />,
    };
  }
  return {
    label: t.agent.statusFailed,
    className: 'bg-red-500/12 text-red-600 dark:text-red-400',
    icon: <AlertCircle className="w-3 h-3 shrink-0" />,
  };
}

const ModelSectionHeader: React.FC<{
  section: ModelAttemptSection;
  language: AppLanguage;
  copyText?: string;
}> = ({ section, language, copyText }) => {
  const t = getCopy(language);
  const [copied, setCopied] = useState(false);
  const badge = getStatusBadge(section.status, language);

  const handleCopy = async () => {
    if (!copyText) return;
    try {
      await navigator.clipboard.writeText(copyText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
      <div
        dir="ltr"
        className="flex flex-wrap items-center gap-1.5 text-[11px] min-w-0 max-w-full"
      >
        {section.providerName && (
          <span className="px-2 py-0.5 rounded-lg bg-[var(--bg-surface-tonal)] text-[var(--text-primary)] font-medium truncate max-w-[160px]">
            {section.providerName}
          </span>
        )}
        {section.model && (
          <span className="px-2 py-0.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-secondary)] font-mono truncate max-w-[210px]">
            {section.model}
          </span>
        )}
        <span
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg font-medium ${badge.className}`}
        >
          {badge.icon}
          <span>{badge.label}</span>
        </span>
        {section.latencyMs > 0 && (
          <span className="text-[var(--text-muted)] font-mono tabular-nums">
            {section.latencyMs}ms
          </span>
        )}
        {section.tokens !== undefined && section.tokens > 0 && (
          <span className="text-[var(--text-muted)] font-mono tabular-nums">
            · {section.tokens} tok
          </span>
        )}
      </div>

      {copyText ? (
        <button
          type="button"
          onClick={handleCopy}
          aria-label={t.agent.copySection}
          title={t.agent.copySection}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-tonal)] transition-colors shrink-0"
        >
          {copied ? (
            <Check className="w-3.5 h-3.5 text-[var(--accent)]" />
          ) : (
            <Copy className="w-3.5 h-3.5" />
          )}
          <span>{copied ? t.agent.copied : t.agent.copySection}</span>
        </button>
      ) : null}
    </div>
  );
};

function formatLatency(ms: number): string {
  if (ms >= 1000) {
    return `${(ms / 1000).toFixed(1)}s`;
  }
  return `${Math.round(ms)}ms`;
}

function formatTokens(tokens: number): string {
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(1)}k`;
  }
  return `${Math.round(tokens)}`;
}

const TelemetryPill: React.FC<{
  providerName?: string;
  model?: string;
  latencyMs?: number;
  completionTokens?: number;
  totalTokens?: number;
}> = ({ providerName, model, latencyMs = 0, completionTokens = 0, totalTokens = 0 }) => {
  const tokPerSec =
    completionTokens > 0 && latencyMs > 0
      ? completionTokens / (latencyMs / 1000)
      : 0;

  const hasAny =
    Boolean(providerName || model) || latencyMs > 0 || tokPerSec > 0 || totalTokens > 0;
  if (!hasAny) return null;

  const formattedTps =
    tokPerSec >= 10 ? Math.round(tokPerSec).toString() : tokPerSec.toFixed(1);

  return (
    <div className="px-1 pt-0.5">
      <div
        dir="ltr"
        className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 max-w-full px-3 py-1.5 rounded-full bg-[var(--bg-surface-tonal)]/75 border border-[var(--border-hairline)] text-[11px] leading-none text-[var(--text-muted)] font-mono tabular-nums"
      >
        <Gauge className="w-3 h-3 text-[var(--accent)] shrink-0" />
        {(providerName || model) && (
          <span className="text-[var(--text-secondary)] font-medium truncate max-w-[200px]">
            {[providerName, model].filter(Boolean).join(' · ')}
          </span>
        )}
        {latencyMs > 0 && (
          <>
            {(providerName || model) && <span className="opacity-45">·</span>}
            <span>{formatLatency(latencyMs)}</span>
          </>
        )}
        {tokPerSec > 0 && (
          <>
            <span className="opacity-45">·</span>
            <span className="text-[var(--text-primary)] font-medium">
              {formattedTps} tok/s
            </span>
          </>
        )}
        {totalTokens > 0 && (
          <>
            <span className="opacity-45">·</span>
            <span>{formatTokens(totalTokens)} tok</span>
          </>
        )}
      </div>
    </div>
  );
};

export const AssistantMessageView: React.FC<AssistantMessageViewProps> = ({
  message,
  language,
}) => {
  const t = getCopy(language);

  const grouped = useMemo(
    () =>
      groupAttemptsIntoModelSections({
        attempts: message.routing?.attempts,
        content: message.content,
        thinking: message.thinking,
        rawModelParts: message.rawModelParts,
        stopped: message.stopped,
        error: message.error,
        routingMeta: message.routing
          ? {
              providerName: message.routing.providerName,
              model: message.routing.model,
              latencyMs: message.routing.latencyMs,
              totalTokens: message.routing.totalTokens,
            }
          : undefined,
      }),
    [message]
  );

  if (grouped.sections.length === 0) {
    return null;
  }

  // Single-attempt clean layout (preserves today's simple look + model chip + thinking block + copy)
  if (!grouped.isMultiAttempt) {
    const section = grouped.sections[0];
    const hasMeta = Boolean(section.providerName || section.model || section.status === 'stopped');
    const copyPayload = section.content || section.error || '';

    return (
      <div className="space-y-2.5 min-w-0">
        {hasMeta && (
          <div className="px-1">
            <ModelSectionHeader
              section={section}
              language={language}
              copyText={copyPayload}
            />
          </div>
        )}

        {section.thinking && (
          <ThinkingBlock
            thinking={section.thinking}
            hasAnswer={Boolean(section.content)}
            isStreaming={section.isThinkingStreaming}
            language={language}
          />
        )}

        {section.content && (
          <div className="px-1 min-w-0 max-w-full overflow-x-hidden">
            <MarkdownRenderer content={section.content} />
          </div>
        )}

        {section.error && (
          <div className="p-3.5 rounded-2xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400 break-words">
            {section.error}
          </div>
        )}

        <TelemetryPill
          providerName={message.routing?.providerName || section.providerName}
          model={message.routing?.model || section.model}
          latencyMs={message.routing?.latencyMs ?? section.latencyMs}
          completionTokens={message.routing?.completionTokens}
          totalTokens={message.routing?.totalTokens ?? section.tokens}
        />
      </div>
    );
  }

  // Multi-attempt fallback layout: one clearly separated section per model attempt
  return (
    <div className="space-y-2.5 min-w-0">
      <div className="px-1 flex items-center gap-1.5 text-[11px] font-medium text-[var(--accent)]">
        <span>{t.agent.fallbackNotice}</span>
        <span className="text-[var(--text-muted)] tabular-nums">
          ({grouped.sections.length} {t.agent.fallbackAttemptsCount})
        </span>
      </div>

      {grouped.sections.map((section) => {
        const copyPayload = section.content || section.error || '';
        const isPrimarySuccess = section.isPrimary && section.status !== 'failed';

        if (!isPrimarySuccess) {
          return (
            <div
              key={section.id}
              className="rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface)]/75 px-3.5 py-2.5 space-y-2 min-w-0"
            >
              <ModelSectionHeader
                section={section}
                language={language}
                copyText={copyPayload}
              />

              {section.thinking && (
                <ThinkingBlock
                  thinking={section.thinking}
                  hasAnswer={Boolean(section.content)}
                  isStreaming={section.isThinkingStreaming}
                  language={language}
                />
              )}

              {section.content && (
                <div className="min-w-0 max-w-full overflow-x-hidden opacity-90">
                  <MarkdownRenderer content={section.content} />
                </div>
              )}

              {section.error && (
                <p
                  dir="ltr"
                  className="text-xs text-red-600 dark:text-red-400 leading-5 break-words line-clamp-3"
                >
                  {section.error}
                </p>
              )}
            </div>
          );
        }

        // Primary winning model section
        return (
          <div
            key={section.id}
            className="rounded-2xl border border-[var(--border-strong)] border-s-2 border-s-[var(--accent)] bg-[var(--bg-surface)] p-3.5 sm:p-4 space-y-3 shadow-xs min-w-0"
          >
            <ModelSectionHeader
              section={section}
              language={language}
              copyText={copyPayload}
            />

            {section.thinking && (
              <ThinkingBlock
                thinking={section.thinking}
                hasAnswer={Boolean(section.content)}
                isStreaming={section.isThinkingStreaming}
                language={language}
              />
            )}

            {section.content && (
              <div className="min-w-0 max-w-full overflow-x-hidden">
                <MarkdownRenderer content={section.content} />
              </div>
            )}
          </div>
        );
      })}

      {message.routing && (
        <TelemetryPill
          providerName={message.routing.providerName}
          model={message.routing.model}
          latencyMs={message.routing.latencyMs}
          completionTokens={message.routing.completionTokens}
          totalTokens={message.routing.totalTokens}
        />
      )}
    </div>
  );
};
