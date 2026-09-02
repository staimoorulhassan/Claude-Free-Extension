import { useState, useCallback } from 'react';
import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import 'highlight.js/styles/atom-one-dark.min.css';
import 'katex/dist/katex.min.css';
import type { Message as MsgType, ContentBlock } from '@/lib/types';
import { useStore } from '../store';
import { ToolUseDisplay, ToolResultDisplay } from './ToolCall';

/** Auto-compaction inserts a user message whose text starts with this prefix; it is
 * a conversation boundary, not something the user said, so it renders as a divider. */
const COMPACTION_PREFIX = '[Context compacted — ';

function CopyIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} width={12} height={12}>
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
    </svg>
  );
}

function RetryIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} width={12} height={12}>
      <path d="M21 12a9 9 0 1 1-3.5-7.14"/>
      <polyline points="21 3 21 9 15 9"/>
    </svg>
  );
}

function formatTime(ts: number) {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

// Issue 13: blinking cursor during stream
function StreamingCursor() {
  return <span className="streaming-cursor" aria-hidden />;
}

// Issue 18: HTML/SVG preview wrapper around a pre block
function PreviewableCode({ lang, code, children }: { lang: string; code: string; children: React.ReactNode }) {
  const [showPreview, setShowPreview] = useState(false);
  return (
    <div className="code-preview-block">
      <div className="code-preview-header">
        <span className="code-lang-tag">{lang}</span>
        <button className="code-preview-btn" onClick={() => setShowPreview(p => !p)}>
          {showPreview ? '‹ Code' : '▶ Preview'}
        </button>
      </div>
      {showPreview
        ? <iframe srcDoc={code} sandbox="allow-scripts" className="code-preview-iframe" title="HTML preview" />
        : <>{children}</>
      }
    </div>
  );
}

function flattenChildText(node: React.ReactNode): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(flattenChildText).join('');
  if (React.isValidElement(node)) {
    return flattenChildText((node.props as { children?: React.ReactNode }).children);
  }
  return '';
}

// Issue 14+18: markdown component overrides
const remarkPlugins = [remarkGfm, remarkMath];
const rehypePlugins = [rehypeHighlight, rehypeKatex] as Parameters<typeof ReactMarkdown>[0]['rehypePlugins'];

const markdownComponents = {
  pre({ children, ...props }: { children?: React.ReactNode; [k: string]: unknown }) {
    const kids = React.Children.toArray(children);
    const codeEl = kids.find((c): c is React.ReactElement => React.isValidElement(c) && c.type === 'code');
    const className = (codeEl?.props as { className?: string })?.className ?? '';
    const lang = /language-(\w+)/.exec(className)?.[1] ?? '';
    if (lang === 'html' || lang === 'svg' || lang === 'htm') {
      const code = flattenChildText((codeEl?.props as { children?: React.ReactNode })?.children);
      return (
        <PreviewableCode lang={lang} code={code}>
          <pre {...(props as React.HTMLAttributes<HTMLPreElement>)}>{children}</pre>
        </PreviewableCode>
      );
    }
    return <pre {...(props as React.HTMLAttributes<HTMLPreElement>)}>{children}</pre>;
  },
} as Parameters<typeof ReactMarkdown>[0]['components'];

interface BlockProps {
  block: ContentBlock;
  isStreaming?: boolean;
  showThinking: boolean;
  thinkingExpanded: boolean;
}

function BlockRenderer({ block, isStreaming, showThinking, thinkingExpanded }: BlockProps) {
  if (block.type === 'text') {
    return (
      <div className="prose">
        {isStreaming ? (
          // Plain text while streaming — avoids markdown-parse flicker on incomplete content
          <span className="streaming-text">
            {block.text}
            <StreamingCursor />
          </span>
        ) : (
          <ReactMarkdown
            remarkPlugins={remarkPlugins}
            rehypePlugins={rehypePlugins}
            components={markdownComponents}
          >
            {block.text}
          </ReactMarkdown>
        )}
      </div>
    );
  }
  if (block.type === 'image') {
    const src =
      block.source.type === 'base64'
        ? `data:${block.source.media_type};base64,${block.source.data}`
        : block.source.url;
    return <img src={src} alt="attachment" className="msg-image" />;
  }
  if (block.type === 'tool_use') {
    return <ToolUseDisplay block={block} />;
  }
  if (block.type === 'tool_result') {
    return <ToolResultDisplay block={block} />;
  }
  if (block.type === 'thinking') {
    if (!showThinking) return null;
    return (
      <details className="thinking-block" open={thinkingExpanded}>
        <summary>Thinking…</summary>
        <div className="prose thinking-body">{block.thinking}</div>
      </details>
    );
  }
  return null;
}

export function Message({ message, isStreaming, isLast }: { message: MsgType; isStreaming?: boolean; isLast?: boolean }) {
  const [copied, setCopied] = useState(false);
  const showThinking = useStore(s => s.settings.showThinking);
  const thinkingExpanded = useStore(s => s.settings.thinkingExpanded);
  const retryLast = useStore(s => s.retryLast);

  const copy = useCallback(() => {
    const text = message.content
      .filter(b => b.type === 'text')
      .map(b => ('text' in b ? b.text : ''))
      .join('\n');
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  }, [message.content]);

  const only = message.content.length === 1 ? message.content[0] : undefined;
  const compaction =
    message.role === 'user' && only?.type === 'text' && only.text.startsWith(COMPACTION_PREFIX) ? only.text : null;

  if (compaction !== null) {
    return (
      <div className="msg-compaction" role="separator">
        <span className="msg-compaction-text">{compaction}</span>
      </div>
    );
  }

  const isUser = message.role === 'user';
  const isEmpty = message.content.length === 0;
  const lastIdx = message.content.length - 1;

  return (
    <div className={`msg msg--${message.role}`}>
      {!isUser && <div className="msg-avatar">C</div>}
      <div className="msg-content">
        <div className="msg-bubble">
          {isEmpty && isStreaming ? (
            <div className="typing-dots">
              <span /><span /><span />
            </div>
          ) : (
            message.content.map((block, i) => (
              <BlockRenderer
                key={i}
                block={block}
                isStreaming={isStreaming && i === lastIdx}
                showThinking={showThinking}
                thinkingExpanded={thinkingExpanded}
              />
            ))
          )}
        </div>
        {!isUser && !isEmpty && (
          <div className="msg-meta">
            <span className="msg-time">{formatTime(message.timestamp)}</span>
            <button className="msg-copy" onClick={copy} title="Copy">
              <CopyIcon />
              {copied ? 'Copied' : 'Copy'}
            </button>
            {isLast && (
              <button
                className="msg-copy"
                onClick={() => void retryLast()}
                disabled={isStreaming}
                title="Retry this response"
                aria-label="Retry this response"
              >
                <RetryIcon />
                Retry
              </button>
            )}
          </div>
        )}
        {isUser && (
          <div className="msg-meta">
            <span className="msg-time">{formatTime(message.timestamp)}</span>
          </div>
        )}
      </div>
    </div>
  );
}
