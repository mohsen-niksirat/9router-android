import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, CornerDownLeft, Terminal, Trash2, X } from 'lucide-react';
import { getCopy } from '../i18n';
import { enqueueFileOperation, isDeviceOnline } from '../lib/offlineFileQueue';
import { executeShellCommand } from '../lib/shellCommands';
import { getWorkspaceBackend } from '../lib/workspaceDb';
import type { AppLanguage } from '../types';

interface ConsoleEntry {
  id: string;
  cwd: string;
  command: string;
  output: string;
  ok: boolean;
}

interface FilesConsoleSheetProps {
  language: AppLanguage;
  open: boolean;
  cwd: string;
  rootLabel: string;
  onCwdChange: (nextCwd: string) => void;
  onWorkspaceMutated: () => Promise<void>;
  onClose: () => void;
}

const QUICK_COMMANDS = ['ls', 'pwd', 'help', 'clear'] as const;

const EXTRA_KEYS: Array<{ label: string; insert?: string; run?: string; action?: 'up' | 'down' }> = [
  { label: '↑', action: 'up' },
  { label: '↓', action: 'down' },
  { label: 'ls', run: 'ls' },
  { label: 'cd ..', run: 'cd ..' },
  { label: 'pwd', run: 'pwd' },
  { label: 'cat', insert: 'cat ' },
  { label: 'grep', insert: 'grep ' },
  { label: '/', insert: '/' },
  { label: './', insert: './' },
  { label: 'help', run: 'help' },
];

export const FilesConsoleSheet: React.FC<FilesConsoleSheetProps> = ({
  language,
  open,
  cwd,
  rootLabel,
  onCwdChange,
  onWorkspaceMutated,
  onClose,
}) => {
  const t = getCopy(language);
  const [entries, setEntries] = useState<ConsoleEntry[]>([
    {
      id: 'welcome',
      cwd: '/',
      command: '',
      output: '9Router Workspace CLI ready. Type "help" to list commands.',
      ok: true,
    },
  ]);
  const [commandInput, setCommandInput] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState<number>(-1);
  const [running, setRunning] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [fontSize, setFontSize] = useState<number>(12);

  const outputEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      outputEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [entries.length, open]);

  if (!open) return null;

  const runCommand = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed || running) return;

    setRunning(true);
    setCommandInput('');
    setHistory((prev) => {
      const next = prev[prev.length - 1] === trimmed ? prev : [...prev.slice(-49), trimmed];
      return next;
    });
    setHistoryIdx(-1);

    try {
      const activeBackend = getWorkspaceBackend();
      const cliBackend = isDeviceOnline()
        ? activeBackend
        : {
            mode: activeBackend.mode,
            rootLabel: activeBackend.rootLabel,
            ensureStarterWorkspace: () => activeBackend.ensureStarterWorkspace(),
            listAllNodes: () => activeBackend.listAllNodes(),
            getNode: (p: string) => activeBackend.getNode(p),
            saveCheckpoint: (cp: Parameters<typeof activeBackend.saveCheckpoint>[0]) =>
              activeBackend.saveCheckpoint(cp),
            listCheckpoints: () => activeBackend.listCheckpoints(),
            restoreCheckpoint: (cp: Parameters<typeof activeBackend.restoreCheckpoint>[0]) =>
              activeBackend.restoreCheckpoint(cp),
            async putNode(node: Parameters<typeof activeBackend.putNode>[0]) {
              const saved = await activeBackend.putNode(node);
              enqueueFileOperation({
                kind: saved.kind === 'folder' ? 'mkdir' : 'write',
                path: saved.path,
                content: saved.kind === 'file' ? saved.content : undefined,
                mimeType: saved.mimeType,
              });
              return saved;
            },
            async deleteNode(rawPath: string) {
              await activeBackend.deleteNode(rawPath);
              enqueueFileOperation({
                kind: 'delete',
                path: rawPath,
              });
            },
          };

      const result = await executeShellCommand(trimmed, cwd, cliBackend);

      if (result.cwd !== cwd) {
        onCwdChange(result.cwd);
      }

      if (result.clearOutput) {
        setEntries([]);
      } else {
        setEntries((prev) => [
          ...prev.slice(-80),
          {
            id: `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            cwd,
            command: trimmed,
            output: result.output,
            ok: result.ok,
          },
        ]);
      }

      if (result.mutated) {
        await onWorkspaceMutated();
      }
    } catch (err) {
      setEntries((prev) => [
        ...prev.slice(-80),
        {
          id: `err_${Date.now()}`,
          cwd,
          command: trimmed,
          output: err instanceof Error ? err.message : String(err),
          ok: false,
        },
      ]);
    } finally {
      setRunning(false);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (history.length === 0) return;
      const nextIdx = historyIdx === -1 ? history.length - 1 : Math.max(0, historyIdx - 1);
      setHistoryIdx(nextIdx);
      setCommandInput(history[nextIdx] ?? '');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (history.length === 0 || historyIdx === -1) return;
      if (historyIdx >= history.length - 1) {
        setHistoryIdx(-1);
        setCommandInput('');
      } else {
        const nextIdx = historyIdx + 1;
        setHistoryIdx(nextIdx);
        setCommandInput(history[nextIdx] ?? '');
      }
    }
  };

  return (
    <section
      aria-label={t.files.console}
      className={`shrink-0 border-t border-[var(--border-strong)] bg-[var(--bg-surface)] flex flex-col transition-all ${
        expanded ? 'h-[62vh] max-h-[540px]' : 'h-[36vh] min-h-[220px] max-h-[320px]'
      }`}
    >
      {/* Bottom-Sheet Drag Handle + Header */}
      <div className="px-3.5 py-2 border-b border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Terminal className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <span className="text-xs font-semibold text-[var(--text-primary)] whitespace-nowrap">
            {t.files.console}
          </span>
          <span className="text-[11px] font-mono text-[var(--text-muted)] truncate" dir="ltr">
            {rootLabel} · {cwd}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <div className="hidden sm:flex items-center gap-1 me-1">
            {QUICK_COMMANDS.map((cmd) => (
              <button
                key={cmd}
                type="button"
                onClick={() => runCommand(cmd)}
                className="min-h-[30px] px-2 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--accent)]"
              >
                {cmd}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setFontSize((s) => Math.max(10, s - 1))}
            aria-label="Decrease terminal font size"
            title="A-"
            className="min-h-[34px] px-2 flex items-center justify-center rounded-lg font-mono text-[11px] font-semibold text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-tonal)]"
          >
            A-
          </button>
          <button
            type="button"
            onClick={() => setFontSize((s) => Math.min(18, s + 1))}
            aria-label="Increase terminal font size"
            title="A+"
            className="min-h-[34px] px-2 flex items-center justify-center rounded-lg font-mono text-[11px] font-semibold text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-tonal)]"
          >
            A+
          </button>
          <button
            type="button"
            onClick={() => setEntries([])}
            aria-label="Clear console"
            title="clear"
            className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-tonal)]"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-label={expanded ? 'Collapse console' : 'Expand console'}
            className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-tonal)]"
          >
            {expanded ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.common.close}
            className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-tonal)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Monospace Output Pane */}
      <div
        dir="ltr"
        style={{ fontSize: `${fontSize}px`, lineHeight: `${Math.round(fontSize * 1.55)}px` }}
        className="flex-1 min-h-0 overflow-y-auto p-3 bg-[var(--bg-canvas)] font-mono space-y-2.5 select-text"
      >
        {entries.map((entry) => (
          <div key={entry.id} className="space-y-1">
            {entry.command && (
              <div className="flex items-baseline gap-1.5 text-[var(--text-primary)]">
                <span className="text-[var(--accent)] font-semibold shrink-0">
                  {entry.cwd} $
                </span>
                <span className="break-all">{entry.command}</span>
              </div>
            )}
            {entry.output && (
              <pre
                className={`m-0 whitespace-pre-wrap break-words ps-3 ${
                  entry.ok
                    ? 'text-[var(--text-secondary)]'
                    : 'text-red-600 dark:text-red-400'
                }`}
              >
                {entry.output}
              </pre>
            )}
          </div>
        ))}
        <div ref={outputEndRef} />
      </div>

      {/* Mobile Extra-Keys Strip (Termux / Antigravity-style) */}
      <div
        dir="ltr"
        className="px-2.5 py-1.5 border-t border-[var(--border-hairline)] bg-[var(--bg-surface-elevated)] flex items-center gap-1.5 overflow-x-auto no-scrollbar"
      >
        {EXTRA_KEYS.map((item) => (
          <button
            key={item.label}
            type="button"
            onClick={() => {
              if (item.action === 'up') {
                if (history.length === 0) return;
                const nextIdx = historyIdx === -1 ? history.length - 1 : Math.max(0, historyIdx - 1);
                setHistoryIdx(nextIdx);
                setCommandInput(history[nextIdx] ?? '');
                inputRef.current?.focus();
              } else if (item.action === 'down') {
                if (historyIdx === -1) return;
                if (historyIdx >= history.length - 1) {
                  setHistoryIdx(-1);
                  setCommandInput('');
                } else {
                  const nextIdx = historyIdx + 1;
                  setHistoryIdx(nextIdx);
                  setCommandInput(history[nextIdx] ?? '');
                }
                inputRef.current?.focus();
              } else if (item.run) {
                void runCommand(item.run);
              } else if (item.insert) {
                setCommandInput((prev) => `${prev}${item.insert}`);
                inputRef.current?.focus();
              }
            }}
            className="shrink-0 min-h-[32px] min-w-[34px] px-2.5 rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--accent)]"
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Command Input Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          runCommand(commandInput);
        }}
        dir="ltr"
        className="px-3 py-2 border-t border-[var(--border-hairline)] bg-[var(--bg-surface)] flex items-center gap-2"
      >
        <span className="font-mono text-xs font-semibold text-[var(--accent)] shrink-0 max-w-[110px] truncate">
          {cwd} $
        </span>
        <input
          ref={inputRef}
          type="text"
          value={commandInput}
          onChange={(e) => setCommandInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={t.files.consolePlaceholder}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          className="flex-1 min-w-0 min-h-[38px] px-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
        />
        <button
          type="submit"
          disabled={running || !commandInput.trim()}
          aria-label="Run command"
          className="min-h-[38px] min-w-[38px] px-3 rounded-xl bg-[var(--accent)] text-[var(--accent-on)] disabled:opacity-40 inline-flex items-center justify-center"
        >
          <CornerDownLeft className="w-4 h-4" />
        </button>
      </form>
    </section>
  );
};
