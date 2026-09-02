import { describe, expect, it } from 'vitest';
import {
  ERROR_HEADROOM,
  IMAGE_TOKEN_COST,
  WARN_HEADROOM,
  estimateMessages,
  fromUsage,
  levelFor,
} from './contextMeter';
import type { ContentBlock, Message } from './types';

function msg(role: 'user' | 'assistant', content: ContentBlock[]): Message {
  return { id: `m-${role}-${content.length}`, role, content, timestamp: 0 };
}

describe('fromUsage', () => {
  it('adds cache tokens to the input total', () => {
    expect(
      fromUsage({
        input_tokens: 100,
        output_tokens: 20,
        cache_creation_input_tokens: 1000,
        cache_read_input_tokens: 5000,
      })
    ).toEqual({ inputTokens: 6100, outputTokens: 20 });
  });

  it('treats every missing counter as zero', () => {
    expect(fromUsage({})).toEqual({ inputTokens: 0, outputTokens: 0 });
    expect(fromUsage({ output_tokens: 7 })).toEqual({ inputTokens: 0, outputTokens: 7 });
  });

  it('reports a cache-only turn instead of zero', () => {
    // The streaming OpenAI-compat path sends input_tokens: 0; a fully cached
    // Anthropic prefix reports the whole prompt under cache_read.
    expect(fromUsage({ input_tokens: 0, cache_read_input_tokens: 42_000 }).inputTokens).toBe(42_000);
  });
});

describe('estimateMessages', () => {
  it('charges every image a flat IMAGE_TOKEN_COST', () => {
    const messages = [
      msg('user', [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'x'.repeat(50_000) } }]),
    ];
    expect(estimateMessages(messages)).toBe(IMAGE_TOKEN_COST);
  });

  it('charges text at ~4 chars per token', () => {
    expect(estimateMessages([msg('user', [{ type: 'text', text: 'a'.repeat(400) }])])).toBe(100);
  });

  it('counts thinking blocks', () => {
    expect(estimateMessages([msg('assistant', [{ type: 'thinking', thinking: 'b'.repeat(40) }])])).toBe(10);
  });

  it('counts tool_use name and input', () => {
    const used = estimateMessages([
      msg('assistant', [{ type: 'tool_use', id: 't1', name: 'computer', input: { action: 'screenshot' } }]),
    ]);
    // 'computer' = 8 chars → 2, JSON = {"action":"screenshot"} = 23 chars → 6
    expect(used).toBe(8);
  });

  it('walks nested tool_result content and bills its images', () => {
    const used = estimateMessages([
      msg('user', [
        {
          type: 'tool_result',
          tool_use_id: 't1',
          content: [
            { type: 'text', text: 'c'.repeat(40) },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'zz' } },
          ],
        },
      ]),
    ]);
    expect(used).toBe(10 + IMAGE_TOKEN_COST);
  });

  it('handles a string tool_result', () => {
    const used = estimateMessages([
      msg('user', [{ type: 'tool_result', tool_use_id: 't1', content: 'd'.repeat(80) }]),
    ]);
    expect(used).toBe(20);
  });

  it('is zero for an empty conversation', () => {
    expect(estimateMessages([])).toBe(0);
  });

  it('sums across messages', () => {
    const messages = [
      msg('user', [{ type: 'text', text: 'a'.repeat(400) }]),
      msg('assistant', [{ type: 'text', text: 'a'.repeat(800) }]),
    ];
    expect(estimateMessages(messages)).toBe(300);
  });
});

describe('levelFor', () => {
  const window = 128_000;

  it('is ok well below the window', () => {
    expect(levelFor(1000, window)).toBe('ok');
    expect(levelFor(window - WARN_HEADROOM - 1, window)).toBe('ok');
  });

  it('warns once inside WARN_HEADROOM', () => {
    expect(levelFor(window - WARN_HEADROOM, window)).toBe('warn');
    expect(levelFor(window - ERROR_HEADROOM - 1, window)).toBe('warn');
  });

  it('errors once inside ERROR_HEADROOM', () => {
    expect(levelFor(window - ERROR_HEADROOM, window)).toBe('error');
    expect(levelFor(window + 5000, window)).toBe('error');
  });

  it('stays ok when the window is unknown', () => {
    expect(levelFor(500_000, 0)).toBe('ok');
    expect(levelFor(500_000, -1)).toBe('ok');
  });
});
