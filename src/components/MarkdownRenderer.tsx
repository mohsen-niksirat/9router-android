import React, { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy } from 'lucide-react';

interface MarkdownRendererProps {
  content: string;
}

function isSafeHref(href?: string): boolean {
  if (!href) return false;
  try {
    const parsed = new URL(href, window.location.origin);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

const CodeBlock: React.FC<{ className?: string; children?: React.ReactNode }> = ({
  className,
  children,
}) => {
  const [copied, setCopied] = useState(false);
  const rawCode = String(children ?? '').replace(/\n$/, '');
  const langMatch = /language-([\w-]+)/.exec(className || '');
  const isInline = !className && !rawCode.includes('\n');

  if (isInline) {
    return (
      <code
        dir="ltr"
        className="inline-block [unicode-bidi:isolate] px-1.5 py-0.5 mx-0.5 rounded-md bg-[var(--bg-surface-tonal)] text-[var(--text-primary)] font-mono text-[0.86em]"
      >
        {children}
      </code>
    );
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(rawCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard blocked in some iframe contexts
    }
  };

  return (
    <div
      dir="ltr"
      className="my-3 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] overflow-hidden text-left"
    >
      <div className="flex items-center justify-between px-3.5 py-1.5 bg-[var(--bg-surface-tonal)] border-b border-[var(--border-hairline)] text-xs">
        <span className="font-mono text-[var(--text-muted)]">
          {langMatch ? langMatch[1] : 'code'}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)] transition-colors"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-[var(--accent)]" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="p-3.5 overflow-x-auto text-[13px] leading-6 font-mono text-[var(--text-primary)]">
        <code>{rawCode}</code>
      </pre>
    </div>
  );
};

export const MarkdownRenderer: React.FC<MarkdownRendererProps> = ({ content }) => {
  return (
    <div className="space-y-2.5 text-[15px] leading-7 text-[var(--text-primary)] break-words [overflow-wrap:anywhere] min-w-0 max-w-full">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          code: ({ className, children }) => (
            <CodeBlock className={className}>{children}</CodeBlock>
          ),
          a: ({ href, children }) =>
            isSafeHref(href) ? (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--accent)] underline underline-offset-4 hover:opacity-85"
              >
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
          p: ({ children }) => (
            <p dir="auto" className="leading-7 [unicode-bidi:plaintext]">
              {children}
            </p>
          ),
          ul: ({ children }) => <ul className="list-disc ps-5 space-y-1">{children}</ul>,
          ol: ({ children }) => <ol className="list-decimal ps-5 space-y-1">{children}</ol>,
          li: ({ children }) => (
            <li dir="auto" className="[unicode-bidi:plaintext]">
              {children}
            </li>
          ),
          h1: ({ children }) => (
            <h1 dir="auto" className="text-lg font-bold mt-3 mb-1 [unicode-bidi:plaintext]">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 dir="auto" className="text-base font-bold mt-3 mb-1 [unicode-bidi:plaintext]">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 dir="auto" className="text-[15px] font-semibold mt-2 mb-1 [unicode-bidi:plaintext]">
              {children}
            </h3>
          ),
          table: ({ children }) => (
            <div className="overflow-x-auto my-2 rounded-xl border border-[var(--border-hairline)]">
              <table className="w-full text-sm border-collapse">{children}</table>
            </div>
          ),
          th: ({ children }) => (
            <th className="px-3 py-2 text-start font-semibold bg-[var(--bg-surface-tonal)] border-b border-[var(--border-hairline)]">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="px-3 py-2 border-b border-[var(--border-hairline)] text-[var(--text-secondary)]">
              {children}
            </td>
          ),
          blockquote: ({ children }) => (
            <blockquote className="my-2 px-4 py-2.5 rounded-xl bg-[var(--bg-surface-tonal)] text-[var(--text-secondary)]">
              {children}
            </blockquote>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
};
