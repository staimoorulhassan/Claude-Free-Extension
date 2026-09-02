// ── Context meter (spec 002-official-parity A5 / AD-5) ────────────────────────
// Two independent sources of "how full is the context window":
//
//   fromUsage(usage)        — what the provider actually billed. Authoritative.
//   estimateMessages(msgs)  — a local guess, used only when the provider sent
//                             nothing usable (the OpenAI-compat streaming path
//                             reports input_tokens: 0 on message_start).
//
// Callers must NOT take Math.max of the two: a provider value, when present, is
// the truth and the estimate is a fallback (AD-5). Mixing them makes the meter
// jump around between rounds for no reason the user can see.

import type { AnthropicUsage, ContentBlock, Message } from './types';
import { estimateTokens } from './tokenOptimizer';

/** Flat per-image cost. Anthropic bills an image at roughly (w × h) / 750
 * tokens; ~1600 is what a 1568 px-budgeted screenshot — the only kind the
 * computer tool produces — actually costs, so a flat charge is close enough and
 * avoids decoding the base64 just to measure it. */
export const IMAGE_TOKEN_COST = 1600;

/** Headroom below the context window at which the meter turns amber, then red. */
export const WARN_HEADROOM = 20_000;
export const ERROR_HEADROOM = 10_000;

export type ContextLevel = 'ok' | 'warn' | 'error';

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
}

/** Collapses a provider usage report into two numbers. The three input counters
 * are additive — cached prompt tokens still occupy the window, they are just
 * cheaper — so a meter that reads only `input_tokens` under-reports a cached
 * conversation by the whole cached prefix (FR-021). */
export function fromUsage(usage: AnthropicUsage): UsageTotals {
  return {
    inputTokens:
      (usage.input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0),
    outputTokens: usage.output_tokens ?? 0,
  };
}

function estimateBlock(block: ContentBlock): number {
  switch (block.type) {
    case 'text':
      return estimateTokens(block.text);
    case 'thinking':
      return estimateTokens(block.thinking);
    case 'image':
      return IMAGE_TOKEN_COST;
    case 'tool_use':
      return estimateTokens(block.name) + estimateTokens(JSON.stringify(block.input ?? {}));
    case 'tool_result':
      return typeof block.content === 'string'
        ? estimateTokens(block.content)
        : block.content.reduce((sum, b) => sum + estimateBlock(b), 0);
  }
}

/** Local fallback estimate for a stored conversation. Text is charged at the
 * shared ~4-chars-per-token heuristic (tokenOptimizer.estimateTokens) and every
 * image at IMAGE_TOKEN_COST. */
export function estimateMessages(messages: Message[]): number {
  let total = 0;
  for (const msg of messages) {
    for (const block of msg.content) total += estimateBlock(block);
  }
  return total;
}

/** `warn` from `window − WARN_HEADROOM`, `error` from `window − ERROR_HEADROOM`.
 * An unknown window (0 or negative) is never alarming — the meter simply has
 * nothing to compare against. */
export function levelFor(used: number, window: number): ContextLevel {
  if (window <= 0) return 'ok';
  if (used >= window - ERROR_HEADROOM) return 'error';
  if (used >= window - WARN_HEADROOM) return 'warn';
  return 'ok';
}
