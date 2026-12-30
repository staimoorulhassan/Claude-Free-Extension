/**
 * TypeScript port of openai-compat-fetch.js.
 * Intercepts Anthropic /v1/messages calls and routes to any OpenAI-compatible provider.
 */

import type { ProviderConfig, AnthropicTool } from './types';
import { buildTier2SystemPromptAddendum, parseTier2Response } from './toolCallPolyfill';

// ─── Provider presets ──────────────────────────────────────────────────────────

interface ProviderPreset {
  baseURL: string;
  /** Anthropic-native base (no trailing /v1) for providers that expose a real
   * /v1/messages surface alongside their OpenAI one. When set, Claude-family
   * models are passed through untranslated to `${anthropicBaseURL}/v1/messages`
   * instead of being converted to OpenAI /chat/completions — the store already
   * speaks Anthropic, so this is a straight passthrough. e.g. AgentRouter. */
  anthropicBaseURL?: string;
  /** When true (together with anthropicBaseURL), EVERY request — not just
   * Claude-family models — is sent untranslated to `${anthropicBaseURL}/v1/messages`.
   * Leave false/undefined for dual-surface providers so the adapter auto-routes:
   * Claude-family → Anthropic-native, everything else → OpenAI-translated. */
  anthropicNative?: boolean;
  defaultModel: string;
  supportsVision: boolean;
  supportsTools: boolean;
  modelMap: Record<string, string>;
  /** T045: approximate published context window for the preset's defaultModel.
   * Used by contextWindow-aware sliding-window pruning (store.ts compressForApi)
   * when the user hasn't overridden it. Conservative estimates, not exact per
   * research.md §9 — precision here matters far less than "not silently infinite". */
  contextWindow: number;
  /** Hard cap on output tokens this provider/model accepts. When set, the adapter
   * clamps incoming max_tokens so a request never exceeds the model's max_output —
   * otherwise the provider 400s mid-task and the agent loop stops. */
  maxOutput?: number;
}

/** T009 fallback for providers with no matching preset (custom/unknown baseURL). */
export const DEFAULT_CONTEXT_WINDOW = 8192;

export const PROVIDERS: Record<string, ProviderPreset> = {
  gemini: {
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.0-flash',
    supportsVision: true,
    supportsTools: true,
    modelMap: {
      'claude-opus-4-7': 'gemini-2.5-pro',
      'claude-opus-4-5': 'gemini-2.5-pro',
      'claude-sonnet-4-6': 'gemini-2.0-flash',
      'claude-sonnet-4-5': 'gemini-2.0-flash',
      'claude-haiku-4-5': 'gemini-2.0-flash-lite',
      'claude-3-5-sonnet-20241022': 'gemini-2.0-flash',
      'claude-3-5-haiku-20241022': 'gemini-2.0-flash-lite',
      'claude-3-opus-20240229': 'gemini-2.5-pro',
    },
    contextWindow: 1_000_000,
  },
  deepseek: {
    baseURL: 'https://api.deepseek.com',
    defaultModel: 'deepseek-chat',
    supportsVision: false,
    supportsTools: true,
    modelMap: {
      'claude-opus-4-7': 'deepseek-reasoner',
      'claude-opus-4-5': 'deepseek-reasoner',
      'claude-sonnet-4-6': 'deepseek-chat',
      'claude-sonnet-4-5': 'deepseek-chat',
      'claude-haiku-4-5': 'deepseek-chat',
    },
    contextWindow: 64_000,
  },
  qwen: {
    baseURL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-max',
    supportsVision: true,
    supportsTools: true,
    modelMap: {
      'claude-opus-4-7': 'qwen-max',
      'claude-sonnet-4-6': 'qwen-plus',
      'claude-haiku-4-5': 'qwen-turbo',
    },
    contextWindow: 32_768,
  },
  minimax: {
    baseURL: 'https://api.minimax.chat/v1',
    defaultModel: 'MiniMax-Text-01',
    supportsVision: true,
    supportsTools: true,
    modelMap: {
      'claude-opus-4-7': 'MiniMax-Text-01',
      'claude-sonnet-4-6': 'abab6.5s-chat',
      'claude-haiku-4-5': 'abab5.5s-chat',
    },
    contextWindow: 245_760,
  },
  glm: {
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4',
    supportsVision: true,
    supportsTools: true,
    modelMap: {
      'claude-opus-4-7': 'glm-4-plus',
      'claude-sonnet-4-6': 'glm-4',
      'claude-haiku-4-5': 'glm-4-flash',
    },
    contextWindow: 128_000,
  },
  openai: {
    baseURL: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o',
    supportsVision: true,
    supportsTools: true,
    modelMap: {
      'claude-opus-4-7': 'gpt-4o',
      'claude-sonnet-4-6': 'gpt-4o',
      'claude-haiku-4-5': 'gpt-4o-mini',
    },
    contextWindow: 128_000,
  },
  groq: {
    baseURL: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    supportsVision: false,
    supportsTools: true,
    modelMap: {
      'claude-opus-4-7': 'llama-3.3-70b-versatile',
      'claude-haiku-4-5': 'llama-3.1-8b-instant',
    },
    contextWindow: 128_000,
  },
  mistral: {
    baseURL: 'https://api.mistral.ai/v1',
    defaultModel: 'mistral-large-latest',
    supportsVision: true,
    supportsTools: true,
    modelMap: {
      'claude-opus-4-7': 'mistral-large-latest',
      'claude-haiku-4-5': 'mistral-small-latest',
    },
    contextWindow: 128_000,
  },
  ollama: {
    baseURL: 'http://localhost:11434/v1',
    defaultModel: 'llama3.2',
    supportsVision: true,
    supportsTools: true,
    modelMap: {},
    contextWindow: DEFAULT_CONTEXT_WINDOW, // model-dependent; local models vary widely, stay conservative
  },
  lmstudio: {
    baseURL: 'http://localhost:1234/v1',
    defaultModel: 'local-model',
    supportsVision: false,
    supportsTools: true,
    modelMap: {},
    contextWindow: DEFAULT_CONTEXT_WINDOW,
  },
  pollinations: {
    baseURL: 'https://gen.pollinations.ai/v1',
    defaultModel: 'openai-large',
    supportsVision: true,
    supportsTools: true,
    modelMap: {
      'claude-opus-4-7': 'openai-large',
      'claude-opus-4-5': 'openai-large',
      'claude-sonnet-4-6': 'openai-large',
      'claude-sonnet-4-5': 'openai-large',
      'claude-haiku-4-5': 'openai-large',
      'claude-3-5-sonnet-20241022': 'openai-large',
      'claude-3-5-haiku-20241022': 'openai-large',
      'claude-3-opus-20240229': 'openai-large',
    },
    contextWindow: 32_768,
  },
  openrouter: {
    baseURL: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o',
    supportsVision: true,
    supportsTools: true,
    modelMap: {
      'claude-opus-4-7': 'anthropic/claude-opus-4',
      'claude-opus-4-5': 'anthropic/claude-opus-4-5',
      'claude-sonnet-4-6': 'anthropic/claude-sonnet-4-5',
      'claude-sonnet-4-5': 'anthropic/claude-sonnet-4-5',
      'claude-haiku-4-5': 'anthropic/claude-haiku-4-5',
      'claude-3-5-sonnet-20241022': 'anthropic/claude-3.5-sonnet',
      'claude-3-5-haiku-20241022': 'anthropic/claude-3.5-haiku',
      'claude-3-opus-20240229': 'anthropic/claude-3-opus',
    },
    contextWindow: 128_000, // default model is gpt-4o-shaped; per-model override recommended for other picks
  },
  agentrouter: {
    // ── AgentRouter — dual-surface (Anthropic-native + OpenAI-compatible) ───
    // Auto-routes by model family (anthropicNative left false so the adapter
    // decides): Claude-family models pass through UNTRANSLATED to the Anthropic
    // surface at https://agentrouter.org/v1/messages; any other model (GPT/gemini
    // /etc.) is translated to OpenAI /chat/completions on the /v1 surface.
    // baseURL stays on /v1 so model listing (fetchProviderModels → /v1/models)
    // and quota probes keep working.
    // Docs: https://agentrouter.org/docs/claude-code.html (Anthropic, no /v1)
    //       https://agentrouter.org/docs/codex.html      (OpenAI, /v1)
    baseURL: 'https://agentrouter.org/v1',
    anthropicBaseURL: 'https://agentrouter.org',
    // Model IDs per https://agentrouter.org/docs/claude-code.html:
    // claude-opus-4-6 (their default), claude-opus-4-7, claude-opus-4-8.
    defaultModel: 'claude-opus-4-6',
    supportsVision: true,
    supportsTools: true,
    modelMap: {
      'claude-opus-4-7': 'claude-opus-4-7',
      'claude-opus-4-5': 'claude-opus-4-6',
      'claude-sonnet-4-6': 'claude-opus-4-6',
      'claude-sonnet-4-5': 'claude-opus-4-6',
      'claude-haiku-4-5': 'claude-opus-4-6',
      'claude-3-5-sonnet-20241022': 'claude-opus-4-6',
      'claude-3-5-haiku-20241022': 'claude-opus-4-6',
      'claude-3-opus-20240229': 'claude-opus-4-8',
    },
    contextWindow: 200_000,
    maxOutput: 128_000,
  },
  'agentrouter-openai': {
    // ── AgentRouter — OpenAI-compatible endpoint (Codex surface) ─────────────
    // Endpoint URL is PRE-CONFIGURED to https://agentrouter.org/v1. Messages are
    // translated Anthropic→OpenAI by this adapter and POSTed to /chat/completions.
    // Docs: https://agentrouter.org/docs/codex.html
    baseURL: 'https://agentrouter.org/v1',
    defaultModel: 'gpt-5.6',
    supportsVision: true,
    supportsTools: true,
    // Claude-family requests are remapped to AgentRouter's OpenAI models on this
    // surface (Claude itself belongs on the Anthropic endpoint profile above).
    modelMap: {
      'claude-opus-4-7': 'gpt-5.6',
      'claude-opus-4-5': 'gpt-5.6',
      'claude-sonnet-4-6': 'gpt-5.6',
      'claude-sonnet-4-5': 'gpt-5.6',
      'claude-haiku-4-5': 'glm-5.2',
      'claude-3-5-sonnet-20241022': 'gpt-5.6',
      'claude-3-5-haiku-20241022': 'glm-5.2',
      'claude-3-opus-20240229': 'gpt-5.6',
    },
    contextWindow: 200_000,
    maxOutput: 128_000,
  },
  fireworks: {
    baseURL: 'https://api.fireworks.ai/inference/v1',
    defaultModel: 'accounts/fireworks/models/llama-v3p3-70b-instruct',
    supportsVision: true,
    supportsTools: true,
    modelMap: {
      'claude-opus-4-7': 'accounts/fireworks/models/llama-v3p1-405b-instruct',
      'claude-sonnet-4-6': 'accounts/fireworks/models/llama-v3p3-70b-instruct',
      'claude-haiku-4-5': 'accounts/fireworks/models/llama-v3p1-8b-instruct',
    },
    contextWindow: 128_000,
  },
  tabi: {
    // ── Tabi Router — OpenAI-compatible Claude surface ──────────────────────
    // Serves Claude models directly (verified: claude-opus-4-8 answers on
    // https://tabitoken.com/v1/chat/completions with a Bearer key). Messages
    // are translated Anthropic→OpenAI by this adapter and POSTed to
    // /chat/completions, like the agentrouter-openai surface. Claude-family
    // requests map to tabi's own Claude model ids.
    // Wallet: https://tabitoken.com/wallet (account + API keys)
    baseURL: 'https://tabitoken.com/v1',
    defaultModel: 'claude-opus-4-8',
    supportsVision: true,
    supportsTools: true,
    modelMap: {
      'claude-opus-4-8': 'claude-opus-4-8',
      'claude-opus-4-7': 'claude-opus-4-8',
      'claude-opus-4-5': 'claude-opus-4-8',
      'claude-sonnet-4-6': 'claude-opus-4-8',
      'claude-sonnet-4-5': 'claude-opus-4-8',
      'claude-haiku-4-5': 'claude-opus-4-8',
      'claude-3-5-sonnet-20241022': 'claude-opus-4-8',
      'claude-3-5-haiku-20241022': 'claude-opus-4-8',
      'claude-3-opus-20240229': 'claude-opus-4-8',
    },
    contextWindow: 200_000,
  },
  novarouter: {
    // ── Novarouter — OpenAI-compatible Claude surface, free Fable 5 ─────────
    // Serves Claude models on https://novarouter.site/v1/chat/completions
    // (verified live: /v1/models lists claude-fable-5 with billed:false — free
    // lifetime, no subscription). Auth is a Bearer key from the provider, like
    // any keyed preset. Messages are translated Anthropic→OpenAI by this
    // adapter (same surface as agentrouter-openai / tabi). Claude-family
    // requests map to the free Fable 5 model.
    baseURL: 'https://novarouter.site/v1',
    defaultModel: 'claude-fable-5',
    supportsVision: true,
    supportsTools: true,
    modelMap: {
      'claude-opus-4-8': 'claude-fable-5',
      'claude-opus-4-7': 'claude-fable-5',
      'claude-opus-4-5': 'claude-fable-5',
      'claude-sonnet-4-6': 'claude-fable-5',
      'claude-sonnet-4-5': 'claude-fable-5',
      'claude-haiku-4-5': 'claude-fable-5',
      'claude-3-5-sonnet-20241022': 'claude-fable-5',
      'claude-3-5-haiku-20241022': 'claude-fable-5',
      'claude-3-opus-20240229': 'claude-fable-5',
    },
    contextWindow: 1_000_000,
    maxOutput: 128_000, // claude-fable-5 max_output from live /v1/models
  },
};

export const TABI_NAME = 'tabi';
/** Account + API-key page for the Tabi Router (https://tabitoken.com/wallet). */
export const TABI_WALLET_URL = 'https://tabitoken.com/wallet';

/**
 * Parses a user-typed JSON object of extra HTTP headers (from the settings
 * "Extra headers" field). Accepts only an object with plain-string values and
 * returns a clear error message otherwise, so the UI can surface the problem
 * without ever sending malformed headers.
 */
export function parseExtraHeaders(text: string): { headers: Record<string, string>; error?: string } {
  const trimmed = text.trim();
  if (!trimmed) return { headers: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { headers: {}, error: 'Extra headers must be valid JSON, e.g. {"Comet-Workspace":"my-workspace"}' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { headers: {}, error: 'Extra headers must be a JSON object of string values' };
  }
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v !== 'string') {
      return { headers: {}, error: `Header "${k}" must have a string value` };
    }
    headers[k] = v;
  }
  return { headers };
}

// ─── Format translators — Anthropic → OpenAI ──────────────────────────────────

interface OAIContentPart {
  type: 'text' | 'image_url';
  text?: string;
  image_url?: { url: string; detail: string };
}

interface OAIMessage {
  role: string;
  content: string | null | OAIContentPart[];
  tool_calls?: OAIToolCall[];
  tool_call_id?: string;
}

interface OAIToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

function blockToOAI(block: unknown, vision: boolean): OAIContentPart | null {
  const b = block as Record<string, unknown>;
  if (typeof b === 'string') return { type: 'text', text: b as string };
  switch (b.type) {
    case 'text': return { type: 'text', text: b.text as string };
    case 'thinking': return { type: 'text', text: `<thinking>${b.thinking}</thinking>` };
    case 'image': {
      if (!vision) return { type: 'text', text: '[Image omitted — provider does not support vision]' };
      const src = b.source as Record<string, unknown>;
      if (src.type === 'base64')
        return { type: 'image_url', image_url: { url: `data:${src.media_type};base64,${src.data}`, detail: 'auto' } };
      if (src.type === 'url')
        return { type: 'image_url', image_url: { url: src.url as string, detail: 'auto' } };
      return { type: 'text', text: '[Unsupported image source]' };
    }
    case 'tool_use':
    case 'tool_result':
      return null;
    default:
      return { type: 'text', text: `[${b.type}]` };
  }
}

function contentToOAI(content: unknown, vision: boolean): string | OAIContentPart[] {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return String(content);
  const parts = (content as unknown[]).map(b => blockToOAI(b, vision)).filter(Boolean) as OAIContentPart[];
  return parts.every(p => p.type === 'text') ? parts.map(p => p.text!).join('') : parts;
}

function messageToOAI(msg: { role: string; content: unknown }, vision: boolean): OAIMessage[] {
  const { role, content } = msg;
  if (role === 'assistant') {
    const blocks = Array.isArray(content) ? content : [{ type: 'text', text: content }];
    const texts = (blocks as Record<string, unknown>[]).filter(b => b.type === 'text' || b.type === 'thinking');
    const toolBlocks = (blocks as Record<string, unknown>[]).filter(b => b.type === 'tool_use');
    const m: OAIMessage = { role: 'assistant', content: null };
    const txt = texts.map(b => b.type === 'thinking' ? `<thinking>${b.thinking}</thinking>` : b.text as string).join('');
    if (txt) m.content = txt;
    if (toolBlocks.length) {
      m.tool_calls = toolBlocks.map(b => ({
        id: b.id as string,
        type: 'function' as const,
        function: { name: b.name as string, arguments: typeof b.input === 'string' ? b.input : JSON.stringify(b.input ?? {}) },
      }));
      // Issue 9: some providers (Groq, Mistral) reject content:null — use empty string
      if (!m.content) m.content = '';
    }
    return [m];
  }
  if (role === 'user') {
    const blocks = Array.isArray(content) ? content as Record<string, unknown>[] : [{ type: 'text', text: content }];
    const toolResults = blocks.filter(b => b.type === 'tool_result');
    const others = blocks.filter(b => b.type !== 'tool_result');
    const msgs: OAIMessage[] = [];
    if (others.length) {
      const c = contentToOAI(others, vision);
      if (c && (typeof c !== 'string' || c.trim())) msgs.push({ role: 'user', content: c });
    }
    for (const tr of toolResults) {
      let c: string;
      if (Array.isArray(tr.content)) {
        const r = contentToOAI(tr.content as unknown[], vision);
        c = typeof r === 'string' ? r : JSON.stringify(r);
      } else {
        c = String(tr.content ?? '');
      }
      msgs.push({ role: 'tool', content: c, tool_call_id: tr.tool_use_id as string });
    }
    return msgs.length ? msgs : [{ role: 'user', content: '' }];
  }
  return [{ role, content: contentToOAI(content, vision) }];
}

function mapFinishReason(r: string | null | undefined): string {
  switch (r) {
    case 'stop': return 'end_turn';
    case 'length': return 'max_tokens';
    case 'tool_calls': return 'tool_use';
    default: return r ?? 'end_turn';
  }
}

// ─── Assistant prefill ────────────────────────────────────────────────────────
// Anthropic lets a request end on an assistant turn and continues that text
// rather than starting a new one; background.ts leans on it to get a bare tab
// group title out of the model instead of a sentence about one. /chat/completions
// has no equivalent — a provider either continues the turn, in which case the
// prefill's tail comes back echoed at the head of the reply, or ignores it and
// answers from scratch. Sending the turn as an ordinary assistant message and
// stripping the echo on the way back gives callers Anthropic's semantics either
// way. Without this the model's answer arrives glued to the tag it was primed
// with, which is how a literal "<title>" ends up as a tab group's name.

/** The trailing assistant turn's text, or '' when the request doesn't end on one. */
export function assistantPrefill(messages: unknown): string {
  const list = Array.isArray(messages) ? messages : [];
  const last = list[list.length - 1] as { role?: string; content?: unknown } | undefined;
  if (!last || last.role !== 'assistant') return '';
  const c = last.content;
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  // An assistant turn carrying anything but text is not a prefill — it is a real
  // turn waiting on a tool result, and its text must not be stripped from the reply.
  if (c.some(b => b && (b as { type?: string }).type !== 'text')) return '';
  return c.map(b => {
    const t = (b as { text?: unknown } | null)?.text;
    return typeof t === 'string' ? t : '';
  }).join('');
}

/** Shortest echo worth trusting — a single character collides far too often. */
const MIN_ECHO = 2;

/**
 * Drops a leading repeat of the prefill's tail, longest match first.
 *
 * Providers echo a varying amount: all of it, the last line, the last few
 * characters. Matching the longest suffix first keeps the strip greedy without
 * cutting into text the model actually wrote.
 */
export function stripEchoedPrefill(text: string, prefill: string): string {
  if (!text || !prefill) return text;
  const max = Math.min(prefill.length, text.length);
  for (let n = max; n >= MIN_ECHO; n--) {
    if (text.startsWith(prefill.slice(prefill.length - n))) return text.slice(n);
  }
  return text;
}

// ─── SSE stream translator — OpenAI → Anthropic ───────────────────────────────

function buildAnthropicStream(openaiStream: ReadableStream<Uint8Array>, anthropicModel: string, msgId: string, prefill = ''): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  function sse(event: string, data: unknown) {
    return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  }

  return new ReadableStream({
    async start(ctrl) {
      const enq = (s: string) => ctrl.enqueue(enc.encode(s));
      try {
        enq(sse('message_start', { type: 'message_start', message: { id: msgId, type: 'message', role: 'assistant', content: [], model: anthropicModel, stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } }));
        enq(sse('ping', { type: 'ping' }));

        const reader = openaiStream.getReader();
        let buf = '', blockIdx = 0, textOpen = false, anyBlock = false;
        // F6: reasoning models (DeepSeek R1, Qwen QwQ, o-series via OpenRouter) put
        // their chain of thought in a separate delta field. It is streamed as its own
        // `thinking` content block so showThinking works on every provider, not just
        // an Anthropic passthrough — the alternative is dumping raw reasoning into the
        // visible answer text.
        let thinkingOpen = false;
        // A5/D8: the streaming path used to report input_tokens: 0 forever, which left
        // the context meter with nothing to read. stream_options.include_usage is
        // already requested below, so prompt_tokens is available.
        let inTokens = 0, outTokens = 0, stopReason = 'end_turn';
        const toolMap: Record<number, number> = {};

        /** Closes whichever block is currently open so a new one can start. */
        const closeOpenBlock = () => {
          if (!textOpen && !thinkingOpen) return;
          enq(sse('content_block_stop', { type: 'content_block_stop', index: blockIdx }));
          blockIdx++;
          textOpen = false;
          thinkingOpen = false;
        };

        // Prefill echo: text is held back until there is enough of it to tell
        // whether the provider repeated the primed turn — see stripEchoedPrefill.
        // Only the emit is deferred; nothing is dropped, and the text block is
        // opened lazily so a reply that is pure echo leaves no empty block behind.
        let held = '';
        let echoPending = prefill.length > 0;

        const emitText = (text: string) => {
          if (!text) return;
          if (thinkingOpen) closeOpenBlock();
          if (!textOpen) {
            textOpen = true; anyBlock = true;
            enq(sse('content_block_start', { type: 'content_block_start', index: blockIdx, content_block: { type: 'text', text: '' } }));
          }
          enq(sse('content_block_delta', { type: 'content_block_delta', index: blockIdx, delta: { type: 'text_delta', text } }));
        };

        const flushHeld = () => {
          if (!echoPending) return;
          echoPending = false;
          const out = stripEchoedPrefill(held, prefill);
          held = '';
          emitText(out);
        };

        const pushText = (text: string) => {
          if (!echoPending) { emitText(text); return; }
          held += text;
          // Wait for at least as much text as the prefill; a shorter stream is
          // resolved by flushHeld at the end.
          if (held.length < prefill.length) return;
          flushHeld();
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() ?? '';
          for (const line of lines) {
            const t = line.trim();
            if (!t.startsWith('data:')) continue;
            const raw = t.slice(5).trim();
            if (raw === '[DONE]') continue;
            let chunk: Record<string, unknown>;
            try { chunk = JSON.parse(raw); } catch { continue; }

            if (chunk['usage'] && !chunk['choices']) {
              inTokens = (chunk['usage'] as Record<string, number>)['prompt_tokens'] ?? inTokens;
              outTokens = (chunk['usage'] as Record<string, number>)['completion_tokens'] ?? outTokens;
              continue;
            }
            const choice = (chunk['choices'] as Record<string, unknown>[])?.[0];
            if (!choice) continue;
            const delta = (choice['delta'] ?? {}) as Record<string, unknown>;
            if (chunk['usage']) {
              inTokens = (chunk['usage'] as Record<string, number>)['prompt_tokens'] ?? inTokens;
              outTokens = (chunk['usage'] as Record<string, number>)['completion_tokens'] ?? outTokens;
            }

            // `reasoning_content` (DeepSeek, Qwen) / `reasoning` (OpenRouter) always
            // arrives before the visible answer, so it opens its own block first.
            const reasoning = delta['reasoning_content'] ?? delta['reasoning'];
            if (typeof reasoning === 'string' && reasoning) {
              if (!thinkingOpen) {
                closeOpenBlock();
                thinkingOpen = true; anyBlock = true;
                enq(sse('content_block_start', { type: 'content_block_start', index: blockIdx, content_block: { type: 'thinking', thinking: '' } }));
              }
              enq(sse('content_block_delta', { type: 'content_block_delta', index: blockIdx, delta: { type: 'text_delta', text: reasoning } }));
            }

            if (delta['content']) pushText(String(delta['content']));

            if (Array.isArray(delta['tool_calls'])) {
              flushHeld();
              if (textOpen || thinkingOpen) closeOpenBlock();
              for (const tc of delta['tool_calls'] as Record<string, unknown>[]) {
                const ti = (tc['index'] as number) ?? 0;
                if (!(ti in toolMap)) {
                  const bi = blockIdx++;
                  toolMap[ti] = bi; anyBlock = true;
                  enq(sse('content_block_start', { type: 'content_block_start', index: bi, content_block: { type: 'tool_use', id: tc['id'] ?? `toolu_${Date.now()}_${ti}`, name: (tc['function'] as Record<string, unknown>)?.['name'] ?? '', input: {} } }));
                }
                const fn = tc['function'] as Record<string, unknown> | undefined;
                if (fn?.['arguments'] != null)
                  enq(sse('content_block_delta', { type: 'content_block_delta', index: toolMap[ti], delta: { type: 'input_json_delta', partial_json: fn['arguments'] } }));
              }
            }
            if (choice['finish_reason']) stopReason = mapFinishReason(choice['finish_reason'] as string);
          }
        }

        flushHeld();
        if (textOpen || thinkingOpen) enq(sse('content_block_stop', { type: 'content_block_stop', index: blockIdx }));
        if (!anyBlock) {
          enq(sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }));
          enq(sse('content_block_stop', { type: 'content_block_stop', index: 0 }));
        }
        for (const bi of Object.values(toolMap)) enq(sse('content_block_stop', { type: 'content_block_stop', index: bi }));
        enq(sse('message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { input_tokens: inTokens, output_tokens: outTokens } }));
        enq(sse('message_stop', { type: 'message_stop' }));
      } catch (e) {
        enq(sse('error', { type: 'error', error: { type: 'api_error', message: String((e as Error)?.message ?? e) } }));
      } finally {
        ctrl.close();
      }
    },
  });
}

// ─── Tier-2 (XML tool-call polyfill) SSE translator ────────────────────────────
// T044: unlike buildAnthropicStream (which re-emits native OpenAI tool_calls
// deltas incrementally), a Tier-2 response's tool call is embedded in plain text
// we can't safely tag-strip mid-stream — so this accumulates the full OpenAI
// response first, parses it in one shot, then emits it as a single Anthropic
// content block plus any tool_use blocks. This is non-streaming from the user's
// perspective (a UX regression vs. native providers) but that's the honest
// trade-off for a text-embedded tool-call protocol; see research.md §8.

async function buildTier2AnthropicStream(openaiStream: ReadableStream<Uint8Array>, anthropicModel: string, msgId: string, prefill = ''): Promise<ReadableStream<Uint8Array>> {
  const dec = new TextDecoder();
  const reader = openaiStream.getReader();
  let buf = '', fullText = '', inTokens = 0, outTokens = 0, finishReason = 'stop';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      const t = line.trim();
      if (!t.startsWith('data:')) continue;
      const raw = t.slice(5).trim();
      if (raw === '[DONE]') continue;
      let chunk: Record<string, unknown>;
      try { chunk = JSON.parse(raw); } catch { continue; }
      if (chunk['usage']) {
        inTokens = (chunk['usage'] as Record<string, number>)['prompt_tokens'] ?? inTokens;
        outTokens = (chunk['usage'] as Record<string, number>)['completion_tokens'] ?? outTokens;
      }
      const choice = (chunk['choices'] as Record<string, unknown>[])?.[0];
      if (!choice) continue;
      const delta = (choice['delta'] ?? {}) as Record<string, unknown>;
      if (typeof delta['content'] === 'string') fullText += delta['content'];
      if (choice['finish_reason']) finishReason = choice['finish_reason'] as string;
    }
  }

  // This path already has the whole reply in hand, so the echo needs no hold-back.
  const { visibleText, toolCalls, parseErrors } = parseTier2Response(stripEchoedPrefill(fullText, prefill));
  const stopReason = toolCalls.length > 0 ? 'tool_use' : mapFinishReason(finishReason);

  const enc = new TextEncoder();
  function sse(event: string, data: unknown) {
    return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  }

  return new ReadableStream({
    start(ctrl) {
      const enq = (s: string) => ctrl.enqueue(enc.encode(s));
      enq(sse('message_start', { type: 'message_start', message: { id: msgId, type: 'message', role: 'assistant', content: [], model: anthropicModel, stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } }));

      let idx = 0;
      const text = parseErrors.length
        ? `${visibleText}\n\n[Tool-call parse error: ${parseErrors.join('; ')}]`
        : visibleText;
      if (text) {
        enq(sse('content_block_start', { type: 'content_block_start', index: idx, content_block: { type: 'text', text: '' } }));
        enq(sse('content_block_delta', { type: 'content_block_delta', index: idx, delta: { type: 'text_delta', text } }));
        enq(sse('content_block_stop', { type: 'content_block_stop', index: idx }));
        idx++;
      }
      for (const call of toolCalls) {
        enq(sse('content_block_start', { type: 'content_block_start', index: idx, content_block: { type: 'tool_use', id: `toolu_${Date.now()}_${idx}`, name: call.name, input: {} } }));
        enq(sse('content_block_delta', { type: 'content_block_delta', index: idx, delta: { type: 'input_json_delta', partial_json: JSON.stringify(call.arguments) } }));
        enq(sse('content_block_stop', { type: 'content_block_stop', index: idx }));
        idx++;
      }
      if (idx === 0) {
        enq(sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }));
        enq(sse('content_block_stop', { type: 'content_block_stop', index: 0 }));
      }

      enq(sse('message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { input_tokens: inTokens, output_tokens: outTokens } }));
      enq(sse('message_stop', { type: 'message_stop' }));
      ctrl.close();
    },
  });
}

// ─── Base URL resolution ──────────────────────────────────────────────────────

/**
 * Resolves the effective OpenAI-compatible base URL for a provider config and
 * normalizes common user-input mistakes:
 *
 * 1. Scheme — remote hosts are forced to https. The extension_pages CSP only
 *    permits https for remote providers, so a user-typed `http://host` base
 *    would be blocked on every request (localhost/IP bases keep http).
 * 2. Anthropic-surface mapping — AgentRouter's Claude Code docs advertise the
 *    bare `https://agentrouter.org` (no /v1) as ANTHROPIC_BASE_URL. If the user
 *    copied that into Settings as the OpenAI base, remap to the preset's OpenAI
 *    surface (`.../v1`) so the model list and /chat/completions keep working;
 *    the Claude passthrough already uses anthropicBaseURL independently.
 */
export function resolveBaseURL(config: ProviderConfig): string {
  const preset = PROVIDERS[config.provider];
  let base = (config.baseURL ?? preset?.baseURL ?? '').replace(/\/$/, '');
  if (!base) return '';

  try {
    const u = new URL(base);
    const isLocal = u.hostname === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(u.hostname);
    if (!isLocal && u.protocol === 'http:') u.protocol = 'https:';
    base = u.toString().replace(/\/$/, '');

    // Map the Anthropic-surface URL (no /v1) to the OpenAI surface when the
    // preset defines one.
    if (preset?.anthropicBaseURL && preset.baseURL && base === preset.anthropicBaseURL) {
      base = preset.baseURL;
    }
  } catch {
    // Malformed URL — leave as-is; callers guard against bogus bases.
  }

  return base;
}

// ─── Main factory ──────────────────────────────────────────────────────────────

export function createOpenAICompatibleFetch(config: ProviderConfig): typeof fetch {
  const preset = PROVIDERS[config.provider] ?? {};
  const baseURL = resolveBaseURL(config);
  // Anthropic-native base for the passthrough. When the user overrides baseURL
  // (e.g. AgentRouter's backup domain), derive the native surface from THEIR
  // host by stripping the trailing /v1 — otherwise the request would go to the
  // preset's hardcoded domain while carrying a key issued for the custom one,
  // which fails auth with a 401.
  const anthropicBaseURL = preset.anthropicBaseURL
    ? (config.baseURL
        ? config.baseURL.replace(/\/$/, '').replace(/\/v1$/, '')
        : preset.anthropicBaseURL.replace(/\/$/, ''))
    : '';
  const apiKey = (config.apiKey ?? '').trim(); // pasted keys often carry spaces/newlines -> spurious 401 (#66)
  const defaultModel = config.defaultModel ?? preset.defaultModel ?? 'gpt-4o';
  // Hard cap on output tokens: clamp so we never exceed the model's max_output,
  // which otherwise 400s mid-task and stops the agent loop mid-way.
  const maxOutput = config.maxOutput ?? preset.maxOutput;
  const modelMap = { ...(preset.modelMap ?? {}), ...(config.modelMap ?? {}) };
  const supportsVision = config.supportsVision ?? preset.supportsVision ?? true;
  const supportsTools = config.supportsTools ?? preset.supportsTools ?? true;
  const debug = config.debug ?? false;
  const extraHeaders = config.extraHeaders ?? {};

  if (!baseURL) throw new Error('[openai-compat] No baseURL configured.');

  return async function customFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;

    // Count tokens stub
    if (url.includes('/v1/messages/count_tokens')) {
      let body: unknown;
      try { body = JSON.parse((init?.body as string) ?? '{}'); } catch { body = {}; }
      return new Response(JSON.stringify({ input_tokens: Math.round(JSON.stringify(body).length / 4) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    if (!url.includes('/v1/messages')) return fetch(input, init);

    let ab: Record<string, unknown>;
    try { ab = JSON.parse((init?.body as string) ?? '{}'); } catch { return fetch(input, init); }

    const streaming = ab['stream'] === true;
    const anthropicModel = (ab['model'] as string) ?? defaultModel;
    // Only substitute when the map holds an explicit alias for the requested id.
    // Falling back to defaultModel for ANY unmapped id silently sent a different
    // model than the user picked (and made the Claude passthrough gate below
    // misfire), which surfaced as repeated 404/400 "API request failed".
    const resolvedModel = modelMap[anthropicModel] ?? anthropicModel ?? defaultModel;
    const msgId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    // Anthropic-native passthrough: providers that expose a real /v1/messages
    // surface (e.g. AgentRouter) must receive Claude-family models UNtranslated.
    // The store already sends Anthropic format and parses Anthropic SSE, so we
    // just rewrite the model to the resolved id and point at the native base.
    // Auth: send BOTH schemes — AgentRouter's docs say it reads a Bearer token
    // (ANTHROPIC_AUTH_TOKEN), but the genuine Anthropic /v1/messages surface
    // authenticates via x-api-key. Sending both satisfies whichever the proxy
    // actually enforces; the unused one is ignored.
    // anthropicNative presets (e.g. the agentrouter "Anthropic endpoint" profile)
    // send EVERY model through the native surface; otherwise only Claude-family
    // model IDs are passed through untranslated.
    if (anthropicBaseURL && (preset.anthropicNative || /^claude/i.test(resolvedModel))) {
      const passBody: Record<string, unknown> = { ...ab, model: resolvedModel };
      // Clamp max_tokens to the provider/model's output cap (prevents a 400
      // "max_tokens exceeds max_output" that would stop the task mid-way).
      if (maxOutput && typeof passBody.max_tokens === 'number') {
        passBody.max_tokens = Math.min(passBody.max_tokens, maxOutput);
      }
      if (debug) console.log('[openai-compat] → (anthropic passthrough)', { provider: config.provider, model: resolvedModel });
      // Omit auth headers entirely when no key is configured — sending
      // `Authorization: Bearer ` or `x-api-key: ` with empty values can
      // produce spurious 401s on strict proxies.
      const authHeaders: Record<string, string> = apiKey
        ? { 'Authorization': `Bearer ${apiKey}`, 'x-api-key': apiKey }
        : {};
      const passResp = await fetch(`${anthropicBaseURL}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders,
          ...extraHeaders,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify(passBody),
        signal: init?.signal ?? undefined,
      });
      // Normalize proxy failures to the same shape as the OpenAI path so the
      // caller's retry classifier sees "Provider <status>" instead of raw HTML.
      if (!passResp.ok) {
        const err = await passResp.text();
        if (debug) console.error('[openai-compat] ✗ (anthropic passthrough)', passResp.status, err);
        return new Response(
          JSON.stringify({ error: { type: 'api_error', message: `Provider ${passResp.status}: ${err.slice(0, 600)}` } }),
          { status: passResp.status, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return passResp;
    }

    // T043: providers that don't support native function calling get the Tier-2
    // <thinking>/<tool_call> system-prompt protocol instead of the `tools` param.
    const requestedTools = Array.isArray(ab['tools']) ? (ab['tools'] as unknown as AnthropicTool[]) : [];
    const useTier2 = !supportsTools && requestedTools.length > 0;

    // Build OpenAI messages
    const oaiMessages: OAIMessage[] = [];
    {
      let sys = typeof ab['system'] === 'string' ? (ab['system'] as string) : (Array.isArray(ab['system']) ? (ab['system'] as Record<string, unknown>[]).filter(b => b.type === 'text').map(b => b.text as string).join('\n\n') : '');
      if (useTier2) {
        const addendum = buildTier2SystemPromptAddendum(requestedTools);
        sys = sys ? `${sys}\n\n${addendum}` : addendum;
      }
      if (sys) oaiMessages.push({ role: 'system', content: sys });
    }
    for (const msg of (ab['messages'] as Record<string, unknown>[]) ?? []) {
      oaiMessages.push(...messageToOAI(msg as { role: string; content: unknown }, supportsVision));
    }
    const prefill = assistantPrefill(ab['messages']);

    const oaiBody: Record<string, unknown> = {
      model: resolvedModel,
      messages: oaiMessages,
      stream: streaming,
    };
    // Clamp max_tokens to the provider/model's output cap (prevents a 400
    // "max_tokens exceeds max_output" that would stop the task mid-way).
    const rawMaxTokens = ab['max_tokens'];
    let maxTokens: number | undefined = typeof rawMaxTokens === 'number' ? rawMaxTokens : undefined;
    if (maxOutput && maxTokens != null) maxTokens = Math.min(maxTokens, maxOutput);
    if (maxTokens != null) oaiBody['max_tokens'] = maxTokens;
    if (ab['temperature'] != null) oaiBody['temperature'] = ab['temperature'];
    if (ab['top_p'] != null) oaiBody['top_p'] = ab['top_p'];
    if (Array.isArray(ab['stop_sequences']) && ab['stop_sequences'].length) oaiBody['stop'] = ab['stop_sequences'];
    if (supportsTools && requestedTools.length > 0) {
      oaiBody['tools'] = (ab['tools'] as Record<string, unknown>[]).map(t => ({
        type: 'function',
        function: { name: t['name'], description: t['description'] ?? '', parameters: t['input_schema'] ?? { type: 'object', properties: {}, required: [] } },
      }));
      const tc = ab['tool_choice'] as Record<string, unknown> | undefined;
      if (tc) oaiBody['tool_choice'] = tc['type'] === 'auto' ? 'auto' : tc['type'] === 'any' ? 'required' : tc['type'] === 'tool' ? { type: 'function', function: { name: tc['name'] } } : 'auto';
    }
    // Tier-2 never sends a native `tools` param — the addendum above is the whole mechanism.
    if (streaming) oaiBody['stream_options'] = { include_usage: true };

    if (debug) console.log('[openai-compat] →', { provider: config.provider, model: resolvedModel });

    const resp = await fetch(`${baseURL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        // Key-free providers (Pollinations, Ollama, LM Studio) reject a bare
        // `Bearer ` with 401/403 — omit the header entirely when there's no key.
        ...(apiKey ? { 'Authorization': `Bearer ${apiKey}` } : {}),
        ...extraHeaders,
      },
      body: JSON.stringify(oaiBody),
      signal: init?.signal ?? undefined,
    });

    if (!resp.ok) {
      const err = await resp.text();
      if (debug) console.error('[openai-compat] ✗', resp.status, err);
      return new Response(JSON.stringify({ error: { type: 'api_error', message: `Provider ${resp.status}: ${err}` } }), { status: resp.status, headers: { 'Content-Type': 'application/json' } });
    }

    if (streaming) {
      const anthropicStream = useTier2
        ? await buildTier2AnthropicStream(resp.body!, anthropicModel, msgId, prefill)
        : buildAnthropicStream(resp.body!, anthropicModel, msgId, prefill);
      return new Response(anthropicStream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
      });
    }

    const json = await resp.json() as Record<string, unknown>;
    const choice = ((json['choices'] as Record<string, unknown>[])?.[0] ?? {}) as Record<string, unknown>;
    const msg = (choice['message'] ?? {}) as Record<string, unknown>;
    const usage = (json['usage'] ?? {}) as Record<string, number>;
    const content: unknown[] = [];
    let stopReason = mapFinishReason(choice['finish_reason'] as string);

    if (useTier2) {
      // T044 (non-streaming path): parse the same <tool_call> protocol out of the
      // one-shot response text.
      const { visibleText, toolCalls, parseErrors } = parseTier2Response(stripEchoedPrefill((msg['content'] as string) ?? '', prefill));
      const text = parseErrors.length ? `${visibleText}\n\n[Tool-call parse error: ${parseErrors.join('; ')}]` : visibleText;
      if (text) content.push({ type: 'text', text });
      for (const call of toolCalls) {
        content.push({ type: 'tool_use', id: `toolu_${Date.now()}_${content.length}`, name: call.name, input: call.arguments });
      }
      if (toolCalls.length > 0) stopReason = 'tool_use';
    } else {
      if (msg['content']) {
        const text = stripEchoedPrefill(msg['content'] as string, prefill);
        if (text) content.push({ type: 'text', text });
      }
      if (Array.isArray(msg['tool_calls'])) {
        for (const tc of msg['tool_calls'] as Record<string, unknown>[]) {
          const fn = tc['function'] as Record<string, unknown>;
          let inp: unknown;
          try { inp = JSON.parse(fn['arguments'] as string || '{}'); } catch { inp = { _raw: fn['arguments'] }; }
          content.push({ type: 'tool_use', id: tc['id'], name: fn['name'], input: inp });
        }
        if (msg['tool_calls'].length > 0) stopReason = 'tool_use';
      }
    }
    return new Response(JSON.stringify({ id: msgId, type: 'message', role: 'assistant', content, model: anthropicModel, stop_reason: stopReason, stop_sequence: null, usage: { input_tokens: usage['prompt_tokens'] ?? 0, output_tokens: usage['completion_tokens'] ?? 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
}

/** T045/T046: resolves the effective contextWindow for a provider config, falling
 * back to the preset's value, then DEFAULT_CONTEXT_WINDOW for unknown/custom providers. */
export function resolveContextWindow(config: ProviderConfig): number {
  if (config.contextWindow) return config.contextWindow;
  const preset = PROVIDERS[config.provider];
  return preset?.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
}
