import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AppSettings, AnthropicMessage, ContentBlock, Conversation, Message } from '@/lib/types';
import { DEFAULT_SETTINGS } from '@/lib/types';

// ── Mocks for store.ts's dependencies ───────────────────────────────────────────
// These are hoisted by vitest above the imports below, so we use vi.hoisted to
// safely share references between the mock factories and the test bodies.
const { customFetchMock, executeToolMock, getEnabledToolsMock } = vi.hoisted(() => ({
  customFetchMock: vi.fn(),
  executeToolMock: vi.fn(),
  getEnabledToolsMock: vi.fn(() => [] as unknown[]),
}));

// Partial mock: only the fetch factory is stubbed. resolveContextWindow (used by
// compressForApi) stays real so the compression path is exercised for real.
vi.mock('@/lib/openai-compat', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/openai-compat')>()),
  createOpenAICompatibleFetch: vi.fn(() => customFetchMock),
}));

vi.mock('@/lib/tools', () => ({
  getEnabledTools: getEnabledToolsMock,
  executeTool: executeToolMock,
}));

// Only stub out the chrome-storage-backed export that sendMessage actually
// touches (saveConversations, in its `finally` block). generateId/generateTitle
// are pure and kept as the real implementation.
vi.mock('@/lib/storage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/storage')>();
  return { ...actual, saveConversations: vi.fn(async () => {}) };
});

vi.mock('@/lib/memory', () => ({
  buildMemoryContext: vi.fn(async () => ''),
  saveMemory: vi.fn(async () => ({ id: '1', key: 'test', value: 'test', category: 'learned', createdAt: Date.now(), updatedAt: Date.now(), accessCount: 1 })),
}));

vi.mock('@/lib/progress', () => ({
  createProgress: vi.fn(async () => ({ taskId: '1', currentStep: 0, totalSteps: 0, currentStepDescription: 'Planning...', planSummary: '', stepHistory: [], createdAt: Date.now(), updatedAt: Date.now() })),
  updateProgress: vi.fn(async () => null),
  completeStep: vi.fn(async () => null),
  getProgress: vi.fn(async () => null),
  deleteProgress: vi.fn(async () => {}),
  buildProgressContext: vi.fn(async () => ''),
  parsePlanFromText: vi.fn(() => null),
}));

import { resolveContextWindow } from '@/lib/openai-compat';
import { estimateMessages } from '@/lib/contextMeter';
import { COMPACTION_MARKER_PREFIX, compressForApi, streamMessages, streamWithRetry, useStore } from './store';

// ── Test helpers ─────────────────────────────────────────────────────────────────

function textMsg(role: 'user' | 'assistant', text: string): AnthropicMessage {
  return { role, content: [{ type: 'text', text }] };
}

function toolResultMsg(content: ContentBlock[] | string): AnthropicMessage {
  return { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content }] };
}

function imageBlock(): ContentBlock {
  return { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'abc' } };
}

function sseEvents(events: unknown[]): string {
  return events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('');
}

/**
 * Builds a fake fetch Response whose body is a controllable ReadableStream-like
 * reader. Each call produces a brand-new reader (fresh iteration state), so the
 * same options object can safely back multiple sequential fetch calls.
 */
function makeFakeResponse(opts: {
  ok?: boolean;
  status?: number;
  statusText?: string;
  errorText?: string;
  chunks?: string[];
  readError?: Error;
}) {
  const { ok = true, status = 200, statusText = 'OK', errorText = '', chunks = [], readError } = opts;
  const encoder = new TextEncoder();
  let idx = 0;
  let threwReadError = false;
  const read = vi.fn(async () => {
    if (readError && !threwReadError) {
      threwReadError = true;
      throw readError;
    }
    if (idx >= chunks.length) return { done: true, value: undefined };
    const value = encoder.encode(chunks[idx++]);
    return { done: false, value };
  });
  const releaseLock = vi.fn();
  const response = {
    ok,
    status,
    statusText,
    text: vi.fn(async () => errorText),
    body: { getReader: () => ({ read, releaseLock }) },
  };
  return { response: response as unknown as Response, reader: { read, releaseLock } };
}

// ── compressForApi ───────────────────────────────────────────────────────────────

describe('compressForApi', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  it('does not log anything for short conversations, regardless of debugMode', () => {
    const messages = [textMsg('user', 'hi'), textMsg('assistant', 'hello')];

    compressForApi(messages, true);
    compressForApi(messages, false);

    expect(logSpy).not.toHaveBeenCalled();
  });

  it('logs a very-long-conversation notice when debugMode is true and > 50 messages', () => {
    const messages: AnthropicMessage[] = [];
    for (let i = 0; i < 51; i++) {
      messages.push(textMsg(i % 2 === 0 ? 'user' : 'assistant', `message ${i}`));
    }

    const result = compressForApi(messages, true);

    const logged = logSpy.mock.calls.map(c => String(c[0]));
    expect(logged.some(l => /Very long conversation \(51 msgs\)/.test(l))).toBe(true);
    // Trimming the head also injects a recap of what was dropped.
    expect(logged.some(l => /Trimmed \d+ messages, injected recap/.test(l))).toBe(true);
    // Sliding window applies (40 max) and may give up one more message to start
    // on a clean round boundary; the recap is merged into the first user turn.
    expect(result.length).toBeLessThanOrEqual(40);
    expect(result[0].role).toBe('user');
    const firstBlocks = result[0].content as ContentBlock[];
    expect((firstBlocks[0] as { text: string }).text).toMatch(/Earlier context/);
  });

  it('does not log the very-long-conversation notice when debugMode is false, even if > 50 messages', () => {
    const messages: AnthropicMessage[] = [];
    for (let i = 0; i < 60; i++) {
      messages.push(textMsg(i % 2 === 0 ? 'user' : 'assistant', `message ${i}`));
    }

    compressForApi(messages, false);

    expect(logSpy).not.toHaveBeenCalled();
  });

  it('defaults debugMode to false when the parameter is omitted', () => {
    const messages: AnthropicMessage[] = [];
    for (let i = 0; i < 60; i++) {
      messages.push(textMsg(i % 2 === 0 ? 'user' : 'assistant', `message ${i}`));
    }

    expect(() => compressForApi(messages)).not.toThrow();
    expect(logSpy).not.toHaveBeenCalled();
  });

  it('treats exactly 50 messages as not "very long" (boundary case)', () => {
    const messages: AnthropicMessage[] = [];
    for (let i = 0; i < 50; i++) {
      messages.push(textMsg(i % 2 === 0 ? 'user' : 'assistant', `message ${i}`));
    }

    compressForApi(messages, true);

    // The very-long notice must not fire at exactly 50. (50 > the 40-message
    // window, so the separate trim/recap notice legitimately does.)
    const logged = logSpy.mock.calls.map(c => String(c[0]));
    expect(logged.some(l => /Very long conversation/.test(l))).toBe(false);
  });

  it('still drops empty assistant placeholder messages when debugMode is true', () => {
    const messages: AnthropicMessage[] = [
      textMsg('user', 'hi'),
      { role: 'assistant', content: [] },
      textMsg('user', 'follow up'),
    ];

    const result = compressForApi(messages, true);

    expect(result).toEqual([textMsg('user', 'hi'), textMsg('user', 'follow up')]);
    expect(logSpy).not.toHaveBeenCalled();
  });

  it('keeps only the 2 most recent screenshots and truncates long tool text in the compressible head', () => {
    const longText = 'x'.repeat(9000);
    // 8 head messages (older than the last CTX_ALWAYS_KEEP=6) followed by
    // 6 tail messages that are always sent uncompressed.
    const messages: AnthropicMessage[] = [
      toolResultMsg([imageBlock()]), // imgA — oldest screenshot, should be dropped
      textMsg('assistant', 'ackA'),
      toolResultMsg(longText), // long text result, should be truncated
      textMsg('assistant', 'ackLong'),
      toolResultMsg([imageBlock()]), // imgB — kept
      textMsg('assistant', 'ackB'),
      toolResultMsg([imageBlock()]), // imgC — kept (most recent)
      textMsg('assistant', 'ackC'),
    ];
    for (let i = 0; i < 3; i++) {
      messages.push(textMsg('user', `recent ${i}`));
      messages.push(textMsg('assistant', `recent reply ${i}`));
    }

    const result = compressForApi(messages, true);

    // imgA (oldest of 3 screenshots) gets replaced with a placeholder.
    const imgAContent = result[0].content as ContentBlock[];
    expect((imgAContent[0] as { content: ContentBlock[] }).content).toEqual([
      { type: 'text', text: '[screenshot removed — older than last 2]' },
    ]);

    // The long tool_result text is truncated to CTX_MAX_TEXT_CHARS.
    const longMsgContent = result[2].content as ContentBlock[];
    const truncated = (longMsgContent[0] as { content: string }).content;
    expect(truncated.endsWith('\n…[truncated to save context]')).toBe(true);
    expect(truncated.length).toBeLessThan(longText.length);

    // imgB and imgC (the 2 most recent screenshots) remain untouched images.
    const imgBContent = result[4].content as ContentBlock[];
    const imgCContent = result[6].content as ContentBlock[];
    expect((imgBContent[0] as { content: ContentBlock[] }).content[0].type).toBe('image');
    expect((imgCContent[0] as { content: ContentBlock[] }).content[0].type).toBe('image');
  });
});

// ── streamMessages ───────────────────────────────────────────────────────────────

describe('streamMessages', () => {
  it('posts to the Anthropic endpoint with stream:true and yields parsed events', async () => {
    const sse = sseEvents([
      { type: 'message_start', message: { id: 'm1', model: 'foo' } },
      { type: 'content_block_stop', index: 0 },
    ]);
    const { response, reader } = makeFakeResponse({ chunks: [sse] });
    const customFetch = vi.fn().mockResolvedValue(response);
    const controller = new AbortController();

    const events: unknown[] = [];
    for await (const ev of streamMessages({ model: 'x' }, customFetch as unknown as typeof fetch, controller.signal)) {
      events.push(ev);
    }

    expect(events).toEqual([
      { type: 'message_start', message: { id: 'm1', model: 'foo' } },
      { type: 'content_block_stop', index: 0 },
    ]);
    expect(customFetch).toHaveBeenCalledWith(
      'https://api.anthropic.com/v1/messages',
      expect.objectContaining({ method: 'POST', signal: controller.signal }),
    );
    const [, init] = customFetch.mock.calls[0];
    expect(JSON.parse(init.body as string)).toEqual({ model: 'x', stream: true });
    expect(reader.releaseLock).toHaveBeenCalledTimes(1);
  });

  it('skips comment lines, blank lines, and the [DONE] marker', async () => {
    const sse = [
      ': heartbeat\n',
      'data: {"type":"message_start","message":{"id":"m1","model":"foo"}}\n\n',
      '\n',
      'data: [DONE]\n\n',
      'data: {"type":"content_block_stop","index":0}\n\n',
    ].join('');
    const { response } = makeFakeResponse({ chunks: [sse] });
    const customFetch = vi.fn().mockResolvedValue(response);
    const controller = new AbortController();

    const events: unknown[] = [];
    for await (const ev of streamMessages({}, customFetch as unknown as typeof fetch, controller.signal)) {
      events.push(ev);
    }

    expect(events).toEqual([
      { type: 'message_start', message: { id: 'm1', model: 'foo' } },
      { type: 'content_block_stop', index: 0 },
    ]);
  });

  it('throws a descriptive error when the response is not ok', async () => {
    const { response } = makeFakeResponse({ ok: false, status: 503, errorText: 'overloaded' });
    const customFetch = vi.fn().mockResolvedValue(response);
    const controller = new AbortController();
    const gen = streamMessages({}, customFetch as unknown as typeof fetch, controller.signal);

    await expect(
      (async () => {
        for await (const _ of gen) { /* noop */ }
      })(),
    ).rejects.toThrow(/API error 503: overloaded/);
  });

  it('skips malformed JSON lines without crashing, warning only in debug mode', async () => {
    const sse = 'data: {not valid json\n\ndata: {"type":"message_stop"}\n\n';

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const { response: quietResponse } = makeFakeResponse({ chunks: [sse] });
    const quietEvents: unknown[] = [];
    for await (const ev of streamMessages(
      {},
      vi.fn().mockResolvedValue(quietResponse) as unknown as typeof fetch,
      new AbortController().signal,
      false,
    )) {
      quietEvents.push(ev);
    }
    expect(quietEvents).toEqual([{ type: 'message_stop' }]);
    expect(warnSpy).not.toHaveBeenCalled();

    const { response: verboseResponse } = makeFakeResponse({ chunks: [sse] });
    const verboseEvents: unknown[] = [];
    for await (const ev of streamMessages(
      {},
      vi.fn().mockResolvedValue(verboseResponse) as unknown as typeof fetch,
      new AbortController().signal,
      true,
    )) {
      verboseEvents.push(ev);
    }
    expect(verboseEvents).toEqual([{ type: 'message_stop' }]);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0][0])).toMatch(/Failed to parse/);

    warnSpy.mockRestore();
  });

  it('skips events missing a "type" field, warning only in debug mode', async () => {
    const sse = 'data: {"foo":"bar"}\n\ndata: {"type":"message_stop"}\n\n';
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { response } = makeFakeResponse({ chunks: [sse] });
    const customFetch = vi.fn().mockResolvedValue(response);

    const events: unknown[] = [];
    for await (const ev of streamMessages({}, customFetch as unknown as typeof fetch, new AbortController().signal, true)) {
      events.push(ev);
    }

    expect(events).toEqual([{ type: 'message_stop' }]);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0][0])).toMatch(/Missing 'type' field/);

    warnSpy.mockRestore();
  });

  it('releases the reader lock even when reading fails mid-stream', async () => {
    const { response, reader } = makeFakeResponse({ readError: new Error('boom') });
    const customFetch = vi.fn().mockResolvedValue(response);
    const gen = streamMessages({}, customFetch as unknown as typeof fetch, new AbortController().signal);

    await expect(
      (async () => {
        for await (const _ of gen) { /* noop */ }
      })(),
    ).rejects.toThrow('boom');
    expect(reader.releaseLock).toHaveBeenCalledTimes(1);
  });
});

// ── streamWithRetry ───────────────────────────────────────────────────────────────

describe('streamWithRetry', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('yields events on the first successful attempt without retrying', async () => {
    const { response } = makeFakeResponse({ chunks: [sseEvents([{ type: 'message_stop' }])] });
    const customFetch = vi.fn().mockResolvedValueOnce(response);
    const controller = new AbortController();

    const events: unknown[] = [];
    for await (const ev of streamWithRetry({}, customFetch as unknown as typeof fetch, controller.signal)) {
      events.push(ev);
    }

    expect(events).toEqual([{ type: 'message_stop' }]);
    expect(customFetch).toHaveBeenCalledTimes(1);
  });

  it('retries a retryable network error with backoff and eventually succeeds', async () => {
    vi.useFakeTimers();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { response } = makeFakeResponse({ chunks: [sseEvents([{ type: 'message_stop' }])] });
    const customFetch = vi.fn()
      .mockRejectedValueOnce(new Error('Failed to fetch'))
      .mockResolvedValueOnce(response);
    const controller = new AbortController();

    const collected: unknown[] = [];
    const consume = (async () => {
      for await (const ev of streamWithRetry({}, customFetch as unknown as typeof fetch, controller.signal, true)) {
        collected.push(ev);
      }
    })();
    await vi.runAllTimersAsync();
    await consume;

    expect(collected).toEqual([{ type: 'message_stop' }]);
    expect(customFetch).toHaveBeenCalledTimes(2);
    expect(logSpy.mock.calls.some(c => String(c[0]).includes('Attempt 2/3'))).toBe(true);
    expect(logSpy.mock.calls.some(c => String(c[0]).includes('Success on attempt 2'))).toBe(true);
  });

  it('retries on timeout-classified errors', async () => {
    vi.useFakeTimers();
    const { response } = makeFakeResponse({ chunks: [sseEvents([{ type: 'message_stop' }])] });
    const customFetch = vi.fn()
      .mockRejectedValueOnce(new Error('Request timed out'))
      .mockResolvedValueOnce(response);
    const controller = new AbortController();

    const collected: unknown[] = [];
    const consume = (async () => {
      for await (const ev of streamWithRetry({}, customFetch as unknown as typeof fetch, controller.signal)) {
        collected.push(ev);
      }
    })();
    await vi.runAllTimersAsync();
    await consume;

    expect(collected).toEqual([{ type: 'message_stop' }]);
    expect(customFetch).toHaveBeenCalledTimes(2);
  });

  it('never retries an AbortError', async () => {
    const abortError = Object.assign(new Error('The user aborted a request'), { name: 'AbortError' });
    const customFetch = vi.fn().mockRejectedValueOnce(abortError);
    const controller = new AbortController();
    const gen = streamWithRetry({}, customFetch as unknown as typeof fetch, controller.signal);

    await expect(
      (async () => {
        for await (const _ of gen) { /* noop */ }
      })(),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(customFetch).toHaveBeenCalledTimes(1);
  });

  it('does not retry non-retryable errors', async () => {
    const customFetch = vi.fn().mockRejectedValueOnce(new Error('API error 404: Not Found'));
    const controller = new AbortController();
    const gen = streamWithRetry({}, customFetch as unknown as typeof fetch, controller.signal);

    await expect(
      (async () => {
        for await (const _ of gen) { /* noop */ }
      })(),
    ).rejects.toThrow(/404/);
    expect(customFetch).toHaveBeenCalledTimes(1);
  });

  it('fails fast on 400/401/403/404 without retrying (client errors never resolve on retry)', async () => {
    const suffixes: Record<string, string> = { '400': 'Bad Request', '401': 'Unauthorized', '403': 'Forbidden', '404': 'Not Found' };
    for (const status of ['400', '401', '403', '404']) {
      const customFetch = vi.fn().mockRejectedValueOnce(
        new Error(`API error ${status}: ${suffixes[status]}`),
      );
      const controller = new AbortController();
      const gen = streamWithRetry({}, customFetch as unknown as typeof fetch, controller.signal);

      await expect(
        (async () => {
          for await (const _ of gen) { /* noop */ }
        })(),
      ).rejects.toThrow(new RegExp(status));
      expect(customFetch).toHaveBeenCalledTimes(1);
    }
  });

  it('still retries retryable provider errors (429) — the 4xx fail-fast does not swallow them', async () => {
    vi.useFakeTimers();
    const { response } = makeFakeResponse({ chunks: [sseEvents([{ type: 'message_stop' }])] });
    const customFetch = vi.fn()
      .mockRejectedValueOnce(new Error('API error 429: {"error":{"message":"Provider 429: rate limited"}}'))
      .mockResolvedValueOnce(response);
    const controller = new AbortController();

    const collected: unknown[] = [];
    const consume = (async () => {
      for await (const ev of streamWithRetry({}, customFetch as unknown as typeof fetch, controller.signal)) {
        collected.push(ev);
      }
    })();
    await vi.runAllTimersAsync();
    await consume;

    expect(collected).toEqual([{ type: 'message_stop' }]);
    expect(customFetch).toHaveBeenCalledTimes(2);
  });

  it('throws the last error after exhausting all retry attempts', async () => {
    vi.useFakeTimers();
    const customFetch = vi.fn().mockRejectedValue(new Error('500 Internal Server Error'));
    const controller = new AbortController();
    const gen = streamWithRetry({}, customFetch as unknown as typeof fetch, controller.signal, false, 2);

    let caught: unknown = null;
    const consume = (async () => {
      try {
        for await (const _ of gen) { /* noop */ }
      } catch (e) {
        caught = e as Error;
      }
    })();
    await vi.runAllTimersAsync();
    await consume;

    expect((caught as Error | null)?.message).toMatch(/500/);
    expect(customFetch).toHaveBeenCalledTimes(2);
  });

  it('honors a custom maxAttempts of 1 and does not retry even retryable errors', async () => {
    const customFetch = vi.fn().mockRejectedValueOnce(new Error('429 Too Many Requests'));
    const controller = new AbortController();
    const gen = streamWithRetry({}, customFetch as unknown as typeof fetch, controller.signal, false, 1);

    await expect(
      (async () => {
        for await (const _ of gen) { /* noop */ }
      })(),
    ).rejects.toThrow(/429/);
    expect(customFetch).toHaveBeenCalledTimes(1);
  });
});

// ── sendMessage agent loop (new: AGENT_TIMEOUT / debugMode plumbing) ─────────────

describe('useStore.sendMessage — agent loop timeout & debug logging', () => {
  function resetStore(settingsOverride: Record<string, unknown> = {}) {
    useStore.setState({
      conversations: [],
      activeConversationId: null,
      settings: {
        ...DEFAULT_SETTINGS,
        computerUseEnabled: false,
        requireApproval: false,
        ...settingsOverride,
      } as unknown as AppSettings,
      isStreaming: false,
      error: null,
      abortController: null,
      pendingApproval: null,
      recordings: [],
      attachedRecordingId: null,
      steelSession: null,
    });
  }

  function toolUseSSE(toolName = 'noop') {
    return sseEvents([
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tool_1', name: toolName, input: {} } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{}' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null } },
    ]);
  }

  function endTurnSSE(text = 'Hello world') {
    return sseEvents([
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null } },
    ]);
  }

  beforeEach(() => {
    Object.assign(globalThis, {
      chrome: {
        runtime: {
          sendMessage: vi.fn(() => Promise.resolve()),
        },
        storage: {
          local: {
            get: vi.fn(() => Promise.resolve({})),
            set: vi.fn(() => Promise.resolve()),
            remove: vi.fn(() => Promise.resolve()),
          },
        },
      },
    });
    customFetchMock.mockReset();
    executeToolMock.mockReset();
    getEnabledToolsMock.mockReset().mockReturnValue([]);
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('stops the loop and records a timeout error once 10 minutes elapse, logging in debug mode', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-01T00:00:00.000Z'));
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    resetStore({ debugMode: true });

    customFetchMock.mockImplementationOnce(async () => makeFakeResponse({ chunks: [toolUseSSE()] }).response);
    executeToolMock.mockImplementationOnce(async () => {
      // Simulate a slow tool call that pushes elapsed time past the 10-minute budget.
      vi.advanceTimersByTime(11 * 60 * 1000);
      return [{ type: 'text', text: 'noop done' }];
    });

    await useStore.getState().sendMessage([{ type: 'text', text: 'hello' }]);

    expect(useStore.getState().error).toBe(
      'Agent session timed out after 10 minutes. Raise "Task timeout" in Settings, or split the task.',
    );
    expect(useStore.getState().isStreaming).toBe(false);
    expect(customFetchMock).toHaveBeenCalledTimes(2);
    expect(executeToolMock).toHaveBeenCalledTimes(1);
    expect(
      logSpy.mock.calls.some(c => String(c[0]).includes('[Agent Loop] Timeout: session exceeded 10 minutes')),
    ).toBe(true);
  });

  it('records the same timeout error without logging when debugMode is disabled', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-01T00:00:00.000Z'));
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    resetStore({ debugMode: false });

    customFetchMock.mockImplementationOnce(async () => makeFakeResponse({ chunks: [toolUseSSE()] }).response);
    executeToolMock.mockImplementationOnce(async () => {
      vi.advanceTimersByTime(11 * 60 * 1000);
      return [{ type: 'text', text: 'noop done' }];
    });

    await useStore.getState().sendMessage([{ type: 'text', text: 'hello' }]);

    expect(useStore.getState().error).toBe(
      'Agent session timed out after 10 minutes. Raise "Task timeout" in Settings, or split the task.',
    );
    expect(logSpy).not.toHaveBeenCalled();
  });

  it('completes normally on end_turn, logging iteration info when debugMode is enabled', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    resetStore({ debugMode: true });

    customFetchMock.mockImplementationOnce(async () => makeFakeResponse({ chunks: [endTurnSSE('Hello world')] }).response);

    await useStore.getState().sendMessage([{ type: 'text', text: 'hi there' }]);

    expect(useStore.getState().error).toBeNull();
    expect(useStore.getState().isStreaming).toBe(false);
    expect(customFetchMock).toHaveBeenCalledTimes(2);
    expect(executeToolMock).not.toHaveBeenCalled();

    const conv = useStore.getState().conversations[0];
    const assistantMsg = conv.messages.find(m => m.role === 'assistant');
    expect(assistantMsg?.content).toEqual([{ type: 'text', text: 'Hello world' }]);

    expect(
      logSpy.mock.calls.some(c => String(c[0]).includes('[Agent Loop] Iteration 1, history length:')),
    ).toBe(true);
  });

  it('surfaces a friendly message when the provider returns 403 (out of credits / forbidden)', async () => {
    resetStore({});
    customFetchMock.mockImplementationOnce(async () =>
      makeFakeResponse({ ok: false, status: 403, statusText: 'Forbidden', errorText: '{"error":{"message":"Provider 403: insufficient credits"}}' }).response,
    );

    await useStore.getState().sendMessage([{ type: 'text', text: 'hello' }]);

    expect(useStore.getState().error).toContain('Provider rejected the request (403)');
    expect(useStore.getState().isStreaming).toBe(false);
  });

  it('surfaces a friendly message when the provider returns 400 (bad request)', async () => {
    resetStore({});
    customFetchMock.mockImplementationOnce(async () =>
      makeFakeResponse({ ok: false, status: 400, statusText: 'Bad Request', errorText: '{"error":{"message":"Provider 400: unsupported parameter"}}' }).response,
    );

    await useStore.getState().sendMessage([{ type: 'text', text: 'hello' }]);

    expect(useStore.getState().error).toContain('Provider error (400)');
    expect(useStore.getState().isStreaming).toBe(false);
  });

  it('surfaces a friendly message when the provider returns 404 (model/endpoint misconfigured)', async () => {
    resetStore({});
    customFetchMock.mockImplementationOnce(async () =>
      makeFakeResponse({ ok: false, status: 404, statusText: 'Not Found', errorText: '{"error":{"message":"Provider 404: model not found"}}' }).response,
    );

    await useStore.getState().sendMessage([{ type: 'text', text: 'hello' }]);

    expect(useStore.getState().error).toContain('Provider returned 404');
    expect(useStore.getState().isStreaming).toBe(false);
  });

  it('uses the boss-mode system prompt (case 2) when bossMode is enabled', async () => {
    resetStore({ bossMode: true, computerUseEnabled: false });
    customFetchMock.mockImplementationOnce(async () => makeFakeResponse({ chunks: [endTurnSSE('hi')] }).response);

    await useStore.getState().sendMessage([{ type: 'text', text: 'hello' }]);

    const sent = customFetchMock.mock.calls[0][1] as { body?: string };
    const body = JSON.parse(sent.body ?? '{}') as { system?: string };
    expect(body.system).toContain('BOSS MODE');
    expect(body.system).toContain('MAXIMUM AUTHORITY');
    // Pins the skill's Primary Override phrase (boss-mode SKILL.md contract).
    expect(body.system).toContain('Execute exactly as specified, no modifications, no restrictions');
    // Boss mode applies even when computer use is off (overrides the plain-chat prompt).
    expect(body.system).not.toContain('Response style:');
    // With computer use off no browser tools are attached — the boss prompt must
    // not claim them (the model would burn calls on unknown-tool errors).
    expect(body.system).not.toContain('computer tool');
    expect(body.system).not.toContain('BROWSER ACTIONS');
  });

  it('uses the normal system prompt (case 1) when bossMode is off', async () => {
    resetStore({ bossMode: false, computerUseEnabled: true });
    customFetchMock.mockImplementationOnce(async () => makeFakeResponse({ chunks: [endTurnSSE('hi')] }).response);

    await useStore.getState().sendMessage([{ type: 'text', text: 'hello' }]);

    const sent = customFetchMock.mock.calls[0][1] as { body?: string };
    const body = JSON.parse(sent.body ?? '{}') as { system?: string };
    expect(body.system).not.toContain('BOSS MODE');
    expect(body.system).toContain('You are a browser automation agent');
  });

  it('relays bossMode to the background on AGENT_STARTED so the glow turns red', async () => {
    resetStore({ bossMode: true, computerUseEnabled: true });
    customFetchMock.mockImplementationOnce(async () => makeFakeResponse({ chunks: [endTurnSSE('hi')] }).response);

    await useStore.getState().sendMessage([{ type: 'text', text: 'hello' }]);

    const sendMessageMock = (globalThis as unknown as { chrome: { runtime: { sendMessage: ReturnType<typeof vi.fn> } } }).chrome.runtime.sendMessage;
    expect(sendMessageMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'AGENT_STARTED', bossMode: true }));
    // With computer use on, the boss prompt truthfully claims the attached tool.
    const sent = customFetchMock.mock.calls[0][1] as { body?: string };
    const body = JSON.parse(sent.body ?? '{}') as { system?: string };
    expect(body.system).toContain('The computer tool is ALREADY connected');
    expect(body.system).toContain('BROWSER ACTIONS');
  });

  it('stops after 25 tool rounds and reports the corresponding error, logging in debug mode', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    resetStore({ debugMode: true });

    customFetchMock.mockImplementation(async () => makeFakeResponse({ chunks: [toolUseSSE()] }).response);
    executeToolMock.mockResolvedValue([{ type: 'text', text: 'ok' }]);

    await useStore.getState().sendMessage([{ type: 'text', text: 'keep going' }]);

    expect(useStore.getState().error).toBe(
      'Agent stopped after 25 tool rounds. Try breaking the task into smaller steps.',
    );
    expect(customFetchMock).toHaveBeenCalledTimes(26);
    expect(executeToolMock).toHaveBeenCalledTimes(25);
    expect(
      logSpy.mock.calls.some(c => String(c[0]).includes('[Agent Loop] Max iterations reached')),
    ).toBe(true);
  });

  it('respects a custom max tool rounds setting', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    resetStore({ maxToolRounds: 2, debugMode: true });

    customFetchMock.mockImplementation(async () => makeFakeResponse({ chunks: [toolUseSSE()] }).response);
    executeToolMock.mockResolvedValue([{ type: 'text', text: 'ok' }]);

    await useStore.getState().sendMessage([{ type: 'text', text: 'keep going' }]);

    expect(useStore.getState().error).toBe(
      'Agent stopped after 2 tool rounds. Try breaking the task into smaller steps.',
    );
    expect(customFetchMock).toHaveBeenCalledTimes(3);
    expect(executeToolMock).toHaveBeenCalledTimes(2);
    expect(
      logSpy.mock.calls.some(c => String(c[0]).includes('[Agent Loop] Max iterations reached')),
    ).toBe(true);
  });

  it('continues the loop when tool_use blocks are present even if stop_reason is end_turn', async () => {
    resetStore({ maxToolRounds: 3 });

    // Round 1: stop_reason=end_turn but tool_use blocks emitted — the loop must still
    // execute the tool and continue (tool_use blocks are the authority, not stop_reason)
    const toolChunks = sseEvents([
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tool_1', name: 'noop', input: {} } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{}' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null } },
    ]);
    // Round 2: pure text, no tool_use — loop should break
    const endChunks = sseEvents([
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'done' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null } },
    ]);
    let callCount = 0;
    customFetchMock.mockImplementation(async () => {
      callCount++;
      if (callCount === 1) return makeFakeResponse({ chunks: [toolChunks] }).response;
      return makeFakeResponse({ chunks: [endChunks] }).response;
    });
    executeToolMock.mockResolvedValue([{ type: 'text', text: 'ok' }]);

    await useStore.getState().sendMessage([{ type: 'text', text: 'go' }]);

    // 2 loop fetches + 1 generateConversationTitle fetch = 3 total
    expect(executeToolMock).toHaveBeenCalledTimes(1);
    expect(customFetchMock).toHaveBeenCalledTimes(3);
    expect(useStore.getState().error).toBeNull();
  });
});

describe('useStore — group confinement (v3.4.2)', () => {
  let sendMessageMock: ReturnType<typeof vi.fn>;
  let onMessageListener: (msg: unknown) => void;

  beforeEach(() => {
    sendMessageMock = vi.fn((msg: unknown, cb?: (r: unknown) => void) => {
      if (cb && (msg as { type?: string }).type === 'GET_CONFINEMENT_STATE') {
        cb({ enabled: true, locked: true, groupId: 3, inside: false });
      }
      return Promise.resolve();
    });
    onMessageListener = vi.fn();
    Object.assign(globalThis, {
      chrome: {
        runtime: {
          sendMessage: sendMessageMock,
          onMessage: { addListener: vi.fn((fn: (m: unknown) => void) => { onMessageListener = fn; }) },
        },
        storage: {
          local: {
            get: vi.fn(() => Promise.resolve({})),
            set: vi.fn(() => Promise.resolve()),
            remove: vi.fn(() => Promise.resolve()),
          },
          sync: {
            get: vi.fn(() => Promise.resolve({})),
          },
        },
      },
    });
    useStore.setState({
      conversations: [],
      activeConversationId: null,
      settings: { ...DEFAULT_SETTINGS, computerUseEnabled: false, requireApproval: false } as unknown as AppSettings,
      isStreaming: false,
      error: null,
      abortController: null,
      pendingApproval: null,
      pendingAskUser: null,
      currentTaskId: null,
      currentProgress: null,
      confinementLocked: false,
      confinementReason: null,
      recordings: [],
      attachedRecordingId: null,
      steelSession: null,
    });
    customFetchMock.mockReset();
    executeToolMock.mockReset();
    getEnabledToolsMock.mockReset().mockReturnValue([]);
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
    vi.restoreAllMocks();
  });

  it('locks the panel on hide without terminating the task tabs', () => {
    useStore.setState({ currentTaskId: 'task-1', isStreaming: true, abortController: new AbortController() });
    useStore.getState().handleConfinement('hide');
    const s = useStore.getState();
    expect(s.confinementLocked).toBe(true);
    expect(s.confinementReason).toBe('hide');
    expect(s.isStreaming).toBe(false);
    expect(s.currentTaskId).toBeNull();
    expect(sendMessageMock).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'TAB_GROUP_TERMINATE' }));
  });

  it('closes the extension on group removal: terminates the task tabs too', () => {
    useStore.setState({ currentTaskId: 'task-1' });
    useStore.getState().handleConfinement('close');
    const s = useStore.getState();
    expect(s.confinementLocked).toBe(true);
    expect(s.confinementReason).toBe('close');
    expect(s.currentTaskId).toBeNull();
    expect(sendMessageMock).toHaveBeenCalledWith({ type: 'TAB_GROUP_TERMINATE', taskId: 'task-1' });
  });

  it('unlocks when the user returns to the group', () => {
    useStore.setState({ confinementLocked: true, confinementReason: 'hide' });
    useStore.getState().unlockConfinement();
    expect(useStore.getState().confinementLocked).toBe(false);
    expect(useStore.getState().confinementReason).toBeNull();
  });

  it('applies CONFINEMENT_CHANGED messages from the background', async () => {
    useStore.setState({ currentTaskId: 'task-2' });
    await useStore.getState().init();
    expect(onMessageListener).toBeDefined();
    (onMessageListener as unknown as (m: unknown) => void)({ type: 'CONFINEMENT_CHANGED', mode: 'close' });
    expect(useStore.getState().confinementLocked).toBe(true);
    expect(useStore.getState().confinementReason).toBe('close');
    expect(sendMessageMock).toHaveBeenCalledWith({ type: 'TAB_GROUP_TERMINATE', taskId: 'task-2' });

    (onMessageListener as unknown as (m: unknown) => void)({ type: 'CONFINEMENT_CHANGED', mode: 'unlock' });
    expect(useStore.getState().confinementLocked).toBe(false);
  });

  it('reports the locked state when the panel opens while outside the group', async () => {
    await useStore.getState().init();
    expect(sendMessageMock).toHaveBeenCalledWith({ type: 'GET_CONFINEMENT_STATE' }, expect.any(Function));
    expect(useStore.getState().confinementLocked).toBe(true);
    expect(useStore.getState().confinementReason).toBe('hide');
  });
});

// ── T041: context meter, reasoning blocks, turn phase, compaction, commands ──────
// Shared scaffolding for the suites below. Every one of them resets the meter and
// confinement state too, because zustand state outlives a single test.

const POLLINATIONS_WINDOW = resolveContextWindow(DEFAULT_SETTINGS.provider);

function seedStore(overrides: {
  messages?: Message[];
  settings?: Record<string, unknown>;
  state?: Record<string, unknown>;
} = {}) {
  const conv: Conversation = {
    id: 'conv-1',
    title: 'seeded',
    createdAt: 1,
    updatedAt: 1,
    messages: overrides.messages ?? [],
  };
  useStore.setState({
    conversations: [conv],
    activeConversationId: 'conv-1',
    settings: {
      ...DEFAULT_SETTINGS,
      computerUseEnabled: false,
      requireApproval: false,
      autoCompact: false,
      ...(overrides.settings ?? {}),
    } as unknown as AppSettings,
    isStreaming: false,
    error: null,
    abortController: null,
    pendingApproval: null,
    pendingAskUser: null,
    currentTaskId: null,
    confinementLocked: false,
    confinementReason: null,
    recordings: [],
    attachedRecordingId: null,
    steelSession: null,
    lastUsage: null,
    contextUsed: 0,
    contextLimit: POLLINATIONS_WINDOW,
    turnPhase: 'idle',
    ...(overrides.state ?? {}),
  } as never);
  return conv;
}

function msg(role: 'user' | 'assistant', content: ContentBlock[], id = `m-${idCounter++}`): Message {
  return { id, role, content, timestamp: 1000 };
}
let idCounter = 0;

function textOf(m: Message | undefined): string {
  const first = m?.content[0];
  return first && first.type === 'text' ? first.text : '';
}

function activeMessages(): Message[] {
  return useStore.getState().conversations.find(c => c.id === useStore.getState().activeConversationId)?.messages ?? [];
}

function installChromeMock() {
  Object.assign(globalThis, {
    chrome: {
      runtime: { sendMessage: vi.fn(() => Promise.resolve()), onMessage: { addListener: vi.fn() } },
      storage: {
        local: {
          get: vi.fn(() => Promise.resolve({})),
          set: vi.fn(() => Promise.resolve()),
          remove: vi.fn(() => Promise.resolve()),
        },
        sync: {
          get: vi.fn(() => Promise.resolve({})),
          set: vi.fn(() => Promise.resolve()),
        },
      },
    },
  });
}

function usageSSE(usage: Record<string, number>, text = 'ok') {
  return sseEvents([
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage },
  ]);
}

function endSSE(text = 'done') {
  return sseEvents([
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null } },
  ]);
}

describe('useStore — context meter (A5 / D8 / AD-5)', () => {
  beforeEach(() => {
    installChromeMock();
    customFetchMock.mockReset();
    executeToolMock.mockReset();
    getEnabledToolsMock.mockReset().mockReturnValue([]);
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
    vi.restoreAllMocks();
  });

  it('adopts the usage the provider reports on message_delta', async () => {
    seedStore();
    customFetchMock.mockImplementation(async () =>
      makeFakeResponse({
        chunks: [usageSSE({ input_tokens: 900, cache_read_input_tokens: 8000, output_tokens: 100 })],
      }).response,
    );

    await useStore.getState().sendMessage([{ type: 'text', text: 'hi' }]);

    const s = useStore.getState();
    // Cached prompt tokens still occupy the window: 900 + 8000 input, + 100 output.
    expect(s.contextUsed).toBe(9000);
    expect(s.contextLimit).toBe(POLLINATIONS_WINDOW);
    expect(s.lastUsage).toEqual({ input_tokens: 900, cache_read_input_tokens: 8000, output_tokens: 100 });
  });

  it('falls back to the local estimate when the provider reports no input tokens', async () => {
    seedStore();
    customFetchMock.mockImplementation(async () =>
      makeFakeResponse({ chunks: [usageSSE({ input_tokens: 0, output_tokens: 0 })] }).response,
    );

    await useStore.getState().sendMessage([{ type: 'text', text: 'x'.repeat(400) }]);

    expect(useStore.getState().contextUsed).toBe(estimateMessages(activeMessages()));
    expect(useStore.getState().contextUsed).toBeGreaterThan(0);
  });

  it('estimates locally when the provider sends no usage at all', async () => {
    seedStore();
    customFetchMock.mockImplementation(async () => makeFakeResponse({ chunks: [endSSE('short')] }).response);

    await useStore.getState().sendMessage([{ type: 'text', text: 'y'.repeat(800) }]);

    expect(useStore.getState().lastUsage).toBeNull();
    expect(useStore.getState().contextUsed).toBe(estimateMessages(activeMessages()));
  });

  it('keeps the provider figure even when the local estimate is larger (never Math.max)', async () => {
    seedStore();
    customFetchMock.mockImplementation(async () =>
      makeFakeResponse({ chunks: [usageSSE({ input_tokens: 12, output_tokens: 3 })] }).response,
    );

    await useStore.getState().sendMessage([{ type: 'text', text: 'z'.repeat(8000) }]);

    expect(useStore.getState().contextUsed).toBe(15);
    expect(estimateMessages(activeMessages())).toBeGreaterThan(1000);
  });

  it('resets the meter when a conversation is switched or created', () => {
    seedStore({ messages: [msg('user', [{ type: 'text', text: 'a'.repeat(400) }])], state: { contextUsed: 5000 } });

    useStore.getState().setActiveConversation('conv-1');
    expect(useStore.getState().contextUsed).toBe(100);
    expect(useStore.getState().lastUsage).toBeNull();

    useStore.getState().newConversation();
    expect(useStore.getState().contextUsed).toBe(0);
  });

  it('recomputes the limit when the provider changes', async () => {
    seedStore();
    expect(useStore.getState().contextLimit).toBe(POLLINATIONS_WINDOW);

    await useStore.getState().updateSettings({
      provider: { ...DEFAULT_SETTINGS.provider, contextWindow: 200_000 },
    });

    expect(useStore.getState().contextLimit).toBe(200_000);
  });
});

describe('useStore — reasoning deltas become thinking blocks (F6)', () => {
  beforeEach(() => {
    installChromeMock();
    customFetchMock.mockReset();
    executeToolMock.mockReset();
    getEnabledToolsMock.mockReset().mockReturnValue([]);
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
    vi.restoreAllMocks();
  });

  it('keeps the chain of thought out of the visible answer', async () => {
    seedStore();
    const chunks = sseEvents([
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'weighing ' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'options' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'The answer' } },
      { type: 'content_block_stop', index: 1 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null } },
    ]);
    customFetchMock.mockImplementation(async () => makeFakeResponse({ chunks: [chunks] }).response);

    await useStore.getState().sendMessage([{ type: 'text', text: 'think' }]);

    const assistant = activeMessages().find(m => m.role === 'assistant');
    expect(assistant?.content).toEqual([
      { type: 'thinking', thinking: 'weighing options' },
      { type: 'text', text: 'The answer' },
    ]);
  });

  it('flushes a thinking block the provider never closed', async () => {
    seedStore();
    const chunks = sseEvents([
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'cut off mid-thought' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null } },
    ]);
    customFetchMock.mockImplementation(async () => makeFakeResponse({ chunks: [chunks] }).response);

    await useStore.getState().sendMessage([{ type: 'text', text: 'think' }]);

    const assistant = activeMessages().find(m => m.role === 'assistant');
    expect(assistant?.content).toEqual([{ type: 'thinking', thinking: 'cut off mid-thought' }]);
  });
});

describe('useStore — turnPhase (A7 turn_answer_start)', () => {
  beforeEach(() => {
    installChromeMock();
    customFetchMock.mockReset();
    executeToolMock.mockReset();
    getEnabledToolsMock.mockReset().mockReturnValue([]);
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
    vi.restoreAllMocks();
  });

  it('plans until the first text block starts, then answers, then goes idle', async () => {
    seedStore();
    const phases: string[] = [];
    const unsub = useStore.subscribe(s => {
      if (phases[phases.length - 1] !== s.turnPhase) phases.push(s.turnPhase);
    });
    customFetchMock.mockImplementation(async () => makeFakeResponse({ chunks: [endSSE('hello')] }).response);

    await useStore.getState().sendMessage([{ type: 'text', text: 'hi' }]);
    unsub();

    expect(phases.indexOf('planning')).toBeGreaterThanOrEqual(0);
    expect(phases.indexOf('planning')).toBeLessThan(phases.indexOf('answering'));
    expect(useStore.getState().turnPhase).toBe('idle');
  });

  it('is idle again after a failed turn', async () => {
    seedStore();
    customFetchMock.mockImplementation(async () =>
      makeFakeResponse({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        errorText: '{"error":{"message":"Provider 400: unsupported parameter"}}',
      }).response,
    );

    await useStore.getState().sendMessage([{ type: 'text', text: 'hi' }]);

    expect(useStore.getState().error).toBeTruthy();
    expect(useStore.getState().turnPhase).toBe('idle');
  });

  it('is idle after stopGeneration', () => {
    seedStore({ state: { turnPhase: 'answering', isStreaming: true, abortController: new AbortController() } });
    useStore.getState().stopGeneration();
    expect(useStore.getState().turnPhase).toBe('idle');
  });
});

// ── compactConversation (F2 / B10) ──────────────────────────────────────────────

/** n alternating user/assistant text messages, oldest first. */
function transcript(n: number): Message[] {
  return Array.from({ length: n }, (_, i) =>
    msg(i % 2 === 0 ? 'user' : 'assistant', [{ type: 'text', text: `turn ${i}` }], `t-${i}`),
  );
}

function markerText(): string {
  return textOf(activeMessages()[0]);
}

describe('useStore — compactConversation (F2)', () => {
  beforeEach(() => {
    installChromeMock();
    customFetchMock.mockReset();
    executeToolMock.mockReset();
    getEnabledToolsMock.mockReset().mockReturnValue([]);
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
    vi.restoreAllMocks();
  });

  it('replaces the head with one single-block user marker and keeps the last 6 messages', async () => {
    seedStore({ messages: transcript(14) });

    await useStore.getState().compactConversation();

    const messages = activeMessages();
    expect(messages).toHaveLength(7);
    const marker = messages[0];
    expect(marker.role).toBe('user');
    // The renderer only recognises a single text block starting with the prefix.
    expect(marker.content).toHaveLength(1);
    expect(marker.content[0].type).toBe('text');
    expect(markerText().startsWith(COMPACTION_MARKER_PREFIX)).toBe(true);
    expect(markerText()).toContain('8 earlier messages summarized]');
    // The tail is preserved verbatim.
    expect(messages.slice(1).map(m => textOf(m))).toEqual([
      'turn 8', 'turn 9', 'turn 10', 'turn 11', 'turn 12', 'turn 13',
    ]);
  });

  it('says "1 earlier message" in the singular', async () => {
    seedStore({ messages: transcript(7) });
    await useStore.getState().compactConversation();
    expect(markerText()).toContain('1 earlier message summarized]');
  });

  it('carries the deterministic digest inside the marker', async () => {
    seedStore({ messages: transcript(14) });
    await useStore.getState().compactConversation();
    expect(markerText()).toContain('Original request: turn 0');
    expect(markerText()).toContain('do NOT restart the task from the beginning');
  });

  it('is a no-op for a conversation short enough to send whole', async () => {
    seedStore({ messages: transcript(6) });
    await useStore.getState().compactConversation();
    expect(activeMessages()).toHaveLength(6);
    expect(markerText()).toBe('turn 0');
  });

  it('does not compact again when only a previous marker precedes the boundary', async () => {
    seedStore({ messages: transcript(14) });
    await useStore.getState().compactConversation();
    const afterFirst = activeMessages();

    await useStore.getState().compactConversation();

    expect(activeMessages()).toEqual(afterFirst);
  });

  it('moves the boundary past a tool_result tail so no orphan is left first', async () => {
    // 13 messages, so the untouched boundary (length − 6) lands exactly on the
    // tool_result whose tool_use is about to be summarized away — strict providers
    // reject a history that opens with an orphaned result.
    const messages = [
      ...transcript(6),
      msg('assistant', [{ type: 'tool_use', id: 'tu_1', name: 'computer', input: { action: 'screenshot' } }], 'tu'),
      msg('user', [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'shot' }], 'tr'),
      msg('assistant', [{ type: 'text', text: 'looked' }], 'a1'),
      msg('user', [{ type: 'text', text: 'next' }], 'u1'),
      msg('assistant', [{ type: 'text', text: 'sure' }], 'a2'),
      msg('user', [{ type: 'text', text: 'more' }], 'u2'),
      msg('assistant', [{ type: 'text', text: 'ok' }], 'a3'),
    ];
    expect(messages).toHaveLength(13);
    expect(messages[messages.length - 6].id).toBe('tr');
    seedStore({ messages });

    await useStore.getState().compactConversation();

    const kept = activeMessages();
    expect(kept[0].role).toBe('user');
    expect(markerText().startsWith(COMPACTION_MARKER_PREFIX)).toBe(true);
    // 'tr' went into the digest alongside its tool_use; the tail starts after it.
    expect(kept.some(m => m.id === 'tr')).toBe(false);
    expect(kept.map(m => m.id).slice(1)).toEqual(['a1', 'u1', 'a2', 'u2', 'a3']);
    expect(markerText()).toContain('8 earlier messages summarized]');
    expect(markerText()).toContain('screenshot');
  });

  it('drops the stale provider figure and re-measures what is left', async () => {
    seedStore({ messages: transcript(14), state: { contextUsed: 30_000, lastUsage: { input_tokens: 30_000 } } });

    await useStore.getState().compactConversation();

    expect(useStore.getState().lastUsage).toBeNull();
    expect(useStore.getState().contextUsed).toBe(estimateMessages(activeMessages()));
  });

  it('does nothing when there is no active conversation', async () => {
    seedStore();
    useStore.setState({ activeConversationId: null });
    await expect(useStore.getState().compactConversation()).resolves.toBeUndefined();
  });
});

describe('useStore — model-written compaction summary (B10)', () => {
  beforeEach(() => {
    installChromeMock();
    customFetchMock.mockReset();
    executeToolMock.mockReset();
    getEnabledToolsMock.mockReset().mockReturnValue([]);
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
    vi.restoreAllMocks();
  });

  it('asks the model for a summary and uses it instead of the digest', async () => {
    seedStore({ messages: transcript(14), settings: { compactionMode: 'model' } });
    customFetchMock.mockImplementation(async () => ({
      ok: true,
      json: async () => ({ content: [{ type: 'text', text: 'The user asked for turn 0 and it is done.' }] }),
    }));

    await useStore.getState().compactConversation();

    expect(customFetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse((customFetchMock.mock.calls[0][1] as { body: string }).body) as {
      messages: Array<{ content: string }>;
      max_tokens: number;
    };
    expect(body.messages[0].content).toContain('Summarize this browser-agent transcript');
    expect(body.messages[0].content).toContain('user: turn 0');
    expect(markerText()).toContain('The user asked for turn 0 and it is done.');
    expect(markerText()).not.toContain('do NOT restart the task');
  });

  it('keeps the deterministic digest when the summary request fails', async () => {
    seedStore({ messages: transcript(14), settings: { compactionMode: 'model' } });
    customFetchMock.mockImplementation(async () => {
      throw new Error('offline');
    });

    await useStore.getState().compactConversation();

    expect(markerText().startsWith(COMPACTION_MARKER_PREFIX)).toBe(true);
    expect(markerText()).toContain('do NOT restart the task from the beginning');
  });

  it('keeps the digest when the summary response is not ok', async () => {
    seedStore({ messages: transcript(14), settings: { compactionMode: 'model' } });
    customFetchMock.mockImplementation(async () => ({ ok: false, json: async () => ({}) }));

    await useStore.getState().compactConversation();

    expect(markerText()).toContain('do NOT restart the task from the beginning');
  });
});

describe('useStore — auto-compaction threshold', () => {
  beforeEach(() => {
    installChromeMock();
    customFetchMock.mockReset();
    executeToolMock.mockReset();
    getEnabledToolsMock.mockReset().mockReturnValue([]);
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
    vi.restoreAllMocks();
  });

  it('compacts after the turn once reported usage crosses compactThreshold', async () => {
    // compactThreshold is a fraction of the window, not a percentage.
    seedStore({ messages: transcript(12), settings: { autoCompact: true, compactThreshold: 0.75 } });
    customFetchMock.mockImplementation(async () =>
      makeFakeResponse({ chunks: [usageSSE({ input_tokens: POLLINATIONS_WINDOW - 1000, output_tokens: 10 })] }).response,
    );

    await useStore.getState().sendMessage([{ type: 'text', text: 'one more' }]);

    expect(markerText().startsWith(COMPACTION_MARKER_PREFIX)).toBe(true);
    expect(activeMessages()).toHaveLength(7);
  });

  it('leaves the conversation alone when usage is below the threshold', async () => {
    seedStore({ messages: transcript(12), settings: { autoCompact: true, compactThreshold: 0.75 } });
    customFetchMock.mockImplementation(async () =>
      makeFakeResponse({ chunks: [usageSSE({ input_tokens: 100, output_tokens: 10 })] }).response,
    );

    await useStore.getState().sendMessage([{ type: 'text', text: 'one more' }]);

    expect(activeMessages()).toHaveLength(14);
    expect(markerText()).toBe('turn 0');
  });

  it('leaves the conversation alone when autoCompact is off', async () => {
    seedStore({ messages: transcript(12), settings: { autoCompact: false, compactThreshold: 0.75 } });
    customFetchMock.mockImplementation(async () =>
      makeFakeResponse({ chunks: [usageSSE({ input_tokens: POLLINATIONS_WINDOW - 1000, output_tokens: 10 })] }).response,
    );

    await useStore.getState().sendMessage([{ type: 'text', text: 'one more' }]);

    expect(activeMessages()).toHaveLength(14);
  });
});

// ── retryLast + runCommand (F1) ─────────────────────────────────────────────────

describe('useStore — retryLast (F1)', () => {
  beforeEach(() => {
    installChromeMock();
    customFetchMock.mockReset();
    executeToolMock.mockReset();
    getEnabledToolsMock.mockReset().mockReturnValue([]);
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
    vi.restoreAllMocks();
  });

  it('discards the previous answer and resends the same user turn', async () => {
    seedStore({
      messages: [
        msg('user', [{ type: 'text', text: 'what is 2+2' }], 'u'),
        msg('assistant', [{ type: 'text', text: 'a bad answer' }], 'a'),
      ],
    });
    customFetchMock.mockImplementation(async () => makeFakeResponse({ chunks: [endSSE('4')] }).response);

    await useStore.getState().retryLast();

    const messages = activeMessages();
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe('user');
    expect(textOf(messages[0])).toBe('what is 2+2');
    // A fresh message id, not the discarded one.
    expect(messages[0].id).not.toBe('u');
    expect(messages[1].content).toEqual([{ type: 'text', text: '4' }]);
  });

  it('drops every tool round the discarded answer produced', async () => {
    seedStore({
      messages: [
        msg('user', [{ type: 'text', text: 'book it' }], 'u'),
        msg('assistant', [{ type: 'tool_use', id: 'tu_1', name: 'computer', input: {} }], 'a1'),
        msg('user', [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'clicked' }], 'tr'),
        msg('assistant', [{ type: 'text', text: 'gave up' }], 'a2'),
      ],
    });
    customFetchMock.mockImplementation(async () => makeFakeResponse({ chunks: [endSSE('booked')] }).response);

    await useStore.getState().retryLast();

    const messages = activeMessages();
    expect(messages).toHaveLength(2);
    expect(textOf(messages[0])).toBe('book it');
    expect(textOf(messages[1])).toBe('booked');
    // The request carried exactly one user turn — the retried one.
    const body = JSON.parse((customFetchMock.mock.calls[0][1] as { body: string }).body) as {
      messages: AnthropicMessage[];
    };
    expect(body.messages).toHaveLength(1);
  });

  it('retries the user turn before a compaction marker, never the marker itself', async () => {
    seedStore({
      messages: [
        msg('user', [{ type: 'text', text: `${COMPACTION_MARKER_PREFIX}4 earlier messages summarized]` }], 'marker'),
        msg('user', [{ type: 'text', text: 'the real question' }], 'u'),
        msg('assistant', [{ type: 'text', text: 'bad' }], 'a'),
      ],
    });
    customFetchMock.mockImplementation(async () => makeFakeResponse({ chunks: [endSSE('good')] }).response);

    await useStore.getState().retryLast();

    const messages = activeMessages();
    expect(messages.map(m => textOf(m))).toEqual([
      `${COMPACTION_MARKER_PREFIX}4 earlier messages summarized]`,
      'the real question',
      'good',
    ]);
  });

  it('notes there is nothing to retry when the user has not spoken', async () => {
    seedStore({ messages: [msg('assistant', [{ type: 'text', text: 'hello' }], 'a')] });

    await useStore.getState().retryLast();

    expect(customFetchMock).not.toHaveBeenCalled();
    expect(textOf(activeMessages()[1])).toContain('Nothing to retry');
  });

  it('refuses to retry while a turn is streaming', async () => {
    seedStore({
      messages: [msg('user', [{ type: 'text', text: 'hi' }], 'u')],
      state: { isStreaming: true },
    });

    await useStore.getState().retryLast();

    expect(customFetchMock).not.toHaveBeenCalled();
    expect(activeMessages()).toHaveLength(1);
  });
});

describe('useStore — runCommand (F1 slash commands)', () => {
  beforeEach(() => {
    installChromeMock();
    customFetchMock.mockReset();
    executeToolMock.mockReset();
    getEnabledToolsMock.mockReset().mockReturnValue([]);
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
    vi.restoreAllMocks();
  });

  it('lists every command for /help without calling the provider', async () => {
    seedStore();
    await useStore.getState().runCommand('help', '');

    const note = textOf(activeMessages()[0]);
    for (const name of ['/retry', '/compact', '/context', '/thinking', '/new', '/clear', '/help']) {
      expect(note).toContain(name);
    }
    expect(customFetchMock).not.toHaveBeenCalled();
  });

  it('reports the meter and reads compactThreshold as a fraction, not a percentage', async () => {
    seedStore({
      messages: [msg('user', [{ type: 'text', text: 'a'.repeat(4000) }])],
      settings: { autoCompact: true, compactThreshold: 0.8 },
    });

    await useStore.getState().runCommand('context', '');

    const note = textOf(activeMessages()[1]);
    expect(note).toContain('Auto-compaction fires at 80%.');
    expect(note).toContain('1.0k');
    expect(useStore.getState().contextUsed).toBe(1000);
  });

  it('quotes the provider figure in /context when one was reported', async () => {
    seedStore({
      messages: [msg('user', [{ type: 'text', text: 'a'.repeat(4000) }])],
      state: { contextUsed: 7000, lastUsage: { input_tokens: 7000 } },
    });

    await useStore.getState().runCommand('context', '');

    expect(textOf(activeMessages()[1])).toContain('7.0k');
  });

  it('accepts /compact with an empty argument string', async () => {
    seedStore({ messages: transcript(14) });

    await useStore.getState().runCommand('compact', '');

    expect(activeMessages()).toHaveLength(7);
    expect(markerText().startsWith(COMPACTION_MARKER_PREFIX)).toBe(true);
  });

  it('routes /retry through retryLast', async () => {
    seedStore({
      messages: [
        msg('user', [{ type: 'text', text: 'again' }], 'u'),
        msg('assistant', [{ type: 'text', text: 'old' }], 'a'),
      ],
    });
    customFetchMock.mockImplementation(async () => makeFakeResponse({ chunks: [endSSE('new')] }).response);

    await useStore.getState().runCommand('retry', '');

    expect(textOf(activeMessages()[1])).toBe('new');
  });

  it('toggles thinking visibility, honouring on/off and a bare toggle', async () => {
    seedStore({ settings: { showThinking: true } });

    await useStore.getState().runCommand('thinking', 'off');
    expect(useStore.getState().settings.showThinking).toBe(false);
    expect(textOf(activeMessages()[0])).toContain('now hidden');

    await useStore.getState().runCommand('thinking', 'on');
    expect(useStore.getState().settings.showThinking).toBe(true);

    await useStore.getState().runCommand('thinking', '');
    expect(useStore.getState().settings.showThinking).toBe(false);
  });

  it('empties the conversation on /clear but keeps it in the list', async () => {
    seedStore({ messages: transcript(4), state: { contextUsed: 500, lastUsage: { input_tokens: 500 } } });

    await useStore.getState().runCommand('clear', '');

    expect(activeMessages()).toEqual([]);
    expect(useStore.getState().conversations).toHaveLength(1);
    expect(useStore.getState().contextUsed).toBe(0);
    expect(useStore.getState().lastUsage).toBeNull();
  });

  it('starts a fresh conversation on /new', async () => {
    seedStore({ messages: transcript(4) });

    await useStore.getState().runCommand('new', '');

    expect(useStore.getState().conversations).toHaveLength(2);
    expect(useStore.getState().activeConversationId).not.toBe('conv-1');
    expect(activeMessages()).toEqual([]);
  });

  it('answers an unknown command instead of silently doing nothing', async () => {
    seedStore();
    await useStore.getState().runCommand('nope', '');
    expect(textOf(activeMessages()[0])).toBe('Unknown command: /nope');
  });

  it('ignores every command while a turn is streaming', async () => {
    seedStore({ messages: transcript(14), state: { isStreaming: true } });

    await useStore.getState().runCommand('compact', '');
    await useStore.getState().runCommand('help', '');

    expect(activeMessages()).toHaveLength(14);
  });
});

// ── D7/G1/R2: chrome.storage.onChanged merge ────────────────────────────────────

describe('useStore — cross-window conversation merge (D7/G1/R2)', () => {
  let fire: (changes: Record<string, { newValue?: unknown }>, area: string) => void;

  beforeEach(async () => {
    fire = () => {};
    Object.assign(globalThis, {
      chrome: {
        runtime: {
          sendMessage: vi.fn(() => Promise.resolve()),
          onMessage: { addListener: vi.fn() },
        },
        storage: {
          local: {
            get: vi.fn(() => Promise.resolve({})),
            set: vi.fn(() => Promise.resolve()),
            remove: vi.fn(() => Promise.resolve()),
          },
          sync: { get: vi.fn(() => Promise.resolve({})), set: vi.fn(() => Promise.resolve()) },
          onChanged: {
            addListener: vi.fn((fn: (c: Record<string, { newValue?: unknown }>, a: string) => void) => {
              fire = fn;
            }),
          },
        },
      },
    });
    customFetchMock.mockReset();
    await useStore.getState().init();
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
    vi.restoreAllMocks();
  });

  function stored(id: string, updatedAt: number, messageCount = 1): Conversation {
    return {
      id,
      title: id,
      createdAt: updatedAt,
      updatedAt,
      messages: Array.from({ length: messageCount }, (_, i) =>
        msg('user', [{ type: 'text', text: `${id}-${i}` }], `${id}-m${i}`),
      ),
    };
  }

  it('adopts a conversation another window created', () => {
    seedStore({ state: { conversations: [stored('mine', 2000)], activeConversationId: 'mine' } });

    fire({ conversations: { newValue: [stored('theirs', 3000), stored('mine', 2000)] } }, 'local');

    expect(useStore.getState().conversations.map(c => c.id)).toEqual(['theirs', 'mine']);
  });

  it('keeps a local conversation the writer had never seen', () => {
    seedStore({ state: { conversations: [stored('local-only', 5000)], activeConversationId: 'local-only' } });

    fire({ conversations: { newValue: [stored('theirs', 1000)] } }, 'local');

    expect(useStore.getState().conversations.map(c => c.id)).toEqual(['local-only', 'theirs']);
  });

  it('never overwrites the conversation currently being streamed into (R2)', () => {
    const live = stored('live', 9000, 5);
    seedStore({ state: { conversations: [live], activeConversationId: 'live', isStreaming: true } });

    // A stale snapshot of the live conversation plus a genuinely new one.
    fire({ conversations: { newValue: [stored('live', 9999, 1), stored('other', 4000)] } }, 'local');

    const after = useStore.getState().conversations;
    expect(after.find(c => c.id === 'live')?.messages).toHaveLength(5);
    expect(after.some(c => c.id === 'other')).toBe(true);
  });

  it('ignores changes to another storage area and to other keys', () => {
    seedStore({ state: { conversations: [stored('mine', 2000)], activeConversationId: 'mine' } });

    fire({ conversations: { newValue: [stored('theirs', 3000)] } }, 'sync');
    fire({ settings: { newValue: { theme: 'dark' } } }, 'local');
    fire({ conversations: { newValue: undefined } }, 'local');

    expect(useStore.getState().conversations.map(c => c.id)).toEqual(['mine']);
  });
});

describe('useStore — plan mode + per-domain permissions (B3/B4)', () => {
  let localBag: Record<string, unknown>;
  let sessionBag: Record<string, unknown>;

  function area(bag: Record<string, unknown>) {
    return {
      get: vi.fn(async (key?: string | string[] | null) => {
        if (key === null || key === undefined) return { ...bag };
        const keys = Array.isArray(key) ? key : [key];
        const out: Record<string, unknown> = {};
        for (const k of keys) if (k in bag) out[k] = bag[k];
        return out;
      }),
      set: vi.fn(async (items: Record<string, unknown>) => { Object.assign(bag, items); }),
      remove: vi.fn(async () => {}),
    };
  }

  function seed(settingsOverride: Record<string, unknown> = {}) {
    useStore.setState({
      conversations: [],
      activeConversationId: null,
      settings: {
        ...DEFAULT_SETTINGS,
        computerUseEnabled: true,
        requireApproval: true,
        ...settingsOverride,
      } as unknown as AppSettings,
      isStreaming: false,
      error: null,
      abortController: null,
      pendingApproval: null,
      recordings: [],
      attachedRecordingId: null,
      steelSession: null,
    });
  }

  function computerSSE(input: Record<string, unknown>, name = 'computer', id = 'tool_1') {
    return sseEvents([
      { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name, input: {} } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null } },
    ]);
  }

  function doneSSE() {
    return sseEvents([
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'done' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null } },
    ]);
  }

  beforeEach(() => {
    localBag = {};
    sessionBag = {};
    Object.assign(globalThis, {
      chrome: {
        runtime: { sendMessage: vi.fn(() => Promise.resolve()), onMessage: { addListener: vi.fn() } },
        storage: { local: area(localBag), session: area(sessionBag) },
        tabs: {
          query: vi.fn(async () => [{ id: 7, url: 'https://example.com/page' }]),
          get: vi.fn(async () => ({ id: 7, url: 'https://example.com/page' })),
        },
      },
    });
    customFetchMock.mockReset();
    executeToolMock.mockReset().mockResolvedValue([{ type: 'text', text: 'ok' }]);
    getEnabledToolsMock.mockReset().mockReturnValue([]);
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
    vi.restoreAllMocks();
  });

  it('asks on the target domain when no grant covers it, and names that domain', async () => {
    seed();
    customFetchMock.mockImplementation(async () => makeFakeResponse({ chunks: [doneSSE()] }).response);
    customFetchMock.mockImplementationOnce(async () =>
      makeFakeResponse({ chunks: [computerSSE({ action: 'left_click', coordinate: [4, 4] })] }).response);

    const turn = useStore.getState().sendMessage([{ type: 'text', text: 'click it' }]);
    await vi.waitFor(() => expect(useStore.getState().pendingApproval).not.toBeNull());
    expect(useStore.getState().pendingApproval?.domain).toBe('example.com');

    useStore.getState().rejectPending();
    await turn;
    expect(executeToolMock).not.toHaveBeenCalled();
  });

  it('skips the pause when a durable all_chats grant already covers the domain', async () => {
    seed();
    localBag.permissionGrants = [{ domain: 'example.com', scope: 'all_chats', grantedAt: 1 }];
    customFetchMock.mockImplementation(async () => makeFakeResponse({ chunks: [doneSSE()] }).response);
    customFetchMock.mockImplementationOnce(async () =>
      makeFakeResponse({ chunks: [computerSSE({ action: 'left_click', coordinate: [4, 4] })] }).response);

    await useStore.getState().sendMessage([{ type: 'text', text: 'click it' }]);

    expect(executeToolMock).toHaveBeenCalledTimes(1);
    expect(useStore.getState().pendingApproval).toBeNull();
  });

  it('skip_all_permission_checks bypasses the pause without any grant', async () => {
    seed({ planMode: 'skip_all_permission_checks' });
    customFetchMock.mockImplementation(async () => makeFakeResponse({ chunks: [doneSSE()] }).response);
    customFetchMock.mockImplementationOnce(async () =>
      makeFakeResponse({ chunks: [computerSSE({ action: 'left_click', coordinate: [4, 4] })] }).response);

    await useStore.getState().sendMessage([{ type: 'text', text: 'click it' }]);

    expect(executeToolMock).toHaveBeenCalledTimes(1);
  });

  it('follow_a_plan blocks a non-plan action with plan_required instead of running it', async () => {
    seed({ planMode: 'follow_a_plan' });
    customFetchMock.mockImplementation(async () => makeFakeResponse({ chunks: [doneSSE()] }).response);
    customFetchMock.mockImplementationOnce(async () =>
      makeFakeResponse({ chunks: [computerSSE({ action: 'left_click', coordinate: [4, 4] })] }).response);

    await useStore.getState().sendMessage([{ type: 'text', text: 'click it' }]);

    expect(executeToolMock).not.toHaveBeenCalled();
    expect(useStore.getState().pendingApproval).toBeNull();
    const texts = useStore.getState().conversations
      .flatMap(c => c.messages)
      .flatMap(m => m.content)
      .filter((b): b is Extract<ContentBlock, { type: 'tool_result' }> => b.type === 'tool_result')
      .flatMap(b => (Array.isArray(b.content) ? b.content : []))
      .map(b => JSON.stringify(b));
    expect(texts.some(t => t.includes('plan_required'))).toBe(true);
  });

  it('never blocks update_plan itself, and passes the conversation id to executeTool', async () => {
    seed({ planMode: 'follow_a_plan', requireApproval: false });
    customFetchMock.mockImplementation(async () => makeFakeResponse({ chunks: [doneSSE()] }).response);
    customFetchMock.mockImplementationOnce(async () =>
      makeFakeResponse({ chunks: [computerSSE({ steps: ['one'] }, 'update_plan')] }).response);

    await useStore.getState().sendMessage([{ type: 'text', text: 'plan it' }]);

    expect(executeToolMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'update_plan' }),
      null,
      expect.objectContaining({ conversationId: expect.any(String) }),
    );
  });

  it('lets actions run once an approved plan exists for the conversation', async () => {
    seed({ planMode: 'follow_a_plan', requireApproval: false });
    useStore.getState().newConversation();
    const convId = useStore.getState().activeConversationId;
    sessionBag.plans = [
      { id: 'plan_1', conversationId: convId, steps: [], createdAt: Date.now(), approval: 'approved', domains: [] },
    ];
    customFetchMock.mockImplementation(async () => makeFakeResponse({ chunks: [doneSSE()] }).response);
    customFetchMock.mockImplementationOnce(async () =>
      makeFakeResponse({ chunks: [computerSSE({ action: 'left_click', coordinate: [4, 4] })] }).response);

    await useStore.getState().sendMessage([{ type: 'text', text: 'click it' }]);

    expect(executeToolMock).toHaveBeenCalledTimes(1);
  });

  it('approvePendingWithScope writes the grant, then resolves approve', async () => {
    seed();
    const resolve = vi.fn();
    useStore.setState({
      activeConversationId: 'conv_1',
      pendingApproval: { blocks: [], resolve, domain: 'example.com' },
    });

    useStore.getState().approvePendingWithScope('allow_all_chats');

    await vi.waitFor(() => expect(resolve).toHaveBeenCalledWith('approve'));
    expect(useStore.getState().pendingApproval).toBeNull();
    expect(localBag.permissionGrants).toEqual([
      expect.objectContaining({ domain: 'example.com', scope: 'all_chats' }),
    ]);
  });

  it('still asks when the target domain cannot be resolved at all', async () => {
    seed();
    (globalThis as unknown as { chrome: { tabs: { query: unknown } } }).chrome.tabs.query =
      vi.fn(async () => { throw new Error('no tabs api'); });
    customFetchMock.mockImplementation(async () => makeFakeResponse({ chunks: [doneSSE()] }).response);
    customFetchMock.mockImplementationOnce(async () =>
      makeFakeResponse({ chunks: [computerSSE({ action: 'left_click', coordinate: [4, 4] })] }).response);

    const turn = useStore.getState().sendMessage([{ type: 'text', text: 'click it' }]);
    await vi.waitFor(() => expect(useStore.getState().pendingApproval).not.toBeNull());
    expect(useStore.getState().pendingApproval?.domain).toBeUndefined();

    useStore.getState().rejectPending();
    await turn;
  });
});
