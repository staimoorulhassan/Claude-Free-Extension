import { describe, it, expect, afterEach, vi } from 'vitest';
import { assistantPrefill, createOpenAICompatibleFetch, stripEchoedPrefill } from './openai-compat';

// ── Provider stub ────────────────────────────────────────────────────────────
// createOpenAICompatibleFetch talks to the provider through globalThis.fetch and
// touches no chrome APIs, so a stubbed global is the whole harness.

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function sseStream(chunks: unknown[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(ctrl) {
      for (const c of chunks) ctrl.enqueue(enc.encode(`data: ${JSON.stringify(c)}\n\n`));
      ctrl.enqueue(enc.encode('data: [DONE]\n\n'));
      ctrl.close();
    },
  });
}

const textDelta = (content: string) => ({ choices: [{ delta: { content }, finish_reason: null }] });

function stubProvider(body: BodyInit) {
  globalThis.fetch = vi.fn(async () => new Response(body, { status: 200 })) as unknown as typeof fetch;
}

const adapter = () => createOpenAICompatibleFetch({
  provider: 'openai',
  apiKey: 'k',
  baseURL: 'https://provider.test/v1',
});

function ask(messages: unknown[], stream = true) {
  return adapter()('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    body: JSON.stringify({ model: 'claude-3-5-sonnet-latest', max_tokens: 64, stream, messages }),
  });
}

async function events(resp: Response): Promise<Record<string, any>[]> {
  const raw = await resp.text();
  return raw.split('\n\n').filter(Boolean).map(block => {
    const line = block.split('\n').find(l => l.startsWith('data:'))!;
    return JSON.parse(line.slice(5).trim());
  });
}

const streamedText = (evs: Record<string, any>[]) =>
  evs.filter(e => e.type === 'content_block_delta' && e.delta?.type === 'text_delta')
    .map(e => e.delta.text)
    .join('');

// ── assistantPrefill ─────────────────────────────────────────────────────────

describe('assistantPrefill', () => {
  it('reads a trailing assistant turn, string or blocks', () => {
    expect(assistantPrefill([{ role: 'user', content: 'hi' }, { role: 'assistant', content: '<title>' }])).toBe('<title>');
    expect(assistantPrefill([{ role: 'assistant', content: [{ type: 'text', text: '<ti' }, { type: 'text', text: 'tle>' }] }])).toBe('<title>');
  });

  it('is empty when the request does not end on an assistant turn', () => {
    expect(assistantPrefill([{ role: 'assistant', content: 'x' }, { role: 'user', content: 'hi' }])).toBe('');
    expect(assistantPrefill([])).toBe('');
    expect(assistantPrefill(undefined)).toBe('');
  });

  it('refuses a turn carrying a tool_use block', () => {
    // That is a real turn waiting on its tool result, not a prefill — stripping
    // its text off the next reply would delete the model's own words.
    expect(assistantPrefill([
      { role: 'assistant', content: [{ type: 'text', text: 'Checking' }, { type: 'tool_use', id: 't1', name: 'read', input: {} }] },
    ])).toBe('');
  });
});

// ── stripEchoedPrefill ───────────────────────────────────────────────────────

describe('stripEchoedPrefill', () => {
  it('drops a full echo', () => {
    expect(stripEchoedPrefill('<title>Weather</title>', '<title>')).toBe('Weather</title>');
  });

  it('drops a partial echo, longest suffix first', () => {
    expect(stripEchoedPrefill('le>Weather', '<title>')).toBe('Weather');
  });

  it('leaves text a provider continued cleanly', () => {
    expect(stripEchoedPrefill('Weather</title>', '<title>')).toBe('Weather</title>');
  });

  it('ignores a one-character coincidence', () => {
    // A single matching char is far more often the answer's first letter than
    // an echo, so MIN_ECHO refuses it.
    expect(stripEchoedPrefill('>rain', '<title>')).toBe('>rain');
  });

  it('is a no-op without a prefill', () => {
    expect(stripEchoedPrefill('Weather', '')).toBe('Weather');
  });
});

// ── Round trip through the adapter ───────────────────────────────────────────

describe('prefill over the OpenAI protocol', () => {
  const primed = [
    { role: 'user', content: 'Name this task' },
    { role: 'assistant', content: '<title>' },
  ];

  it('strips an echo that arrives split across stream chunks', async () => {
    stubProvider(sseStream([textDelta('<tit'), textDelta('le>Weather'), textDelta(' forecast</title>')]));
    expect(streamedText(await events(await ask(primed)))).toBe('Weather forecast</title>');
  });

  it('keeps a stream shorter than the prefill', async () => {
    // The hold-back defers the emit; it must never swallow it.
    stubProvider(sseStream([textDelta('Hi')]));
    expect(streamedText(await events(await ask(primed)))).toBe('Hi');
  });

  it('leaves an unprimed stream untouched', async () => {
    stubProvider(sseStream([textDelta('<title>Weather</title>')]));
    const evs = await events(await ask([{ role: 'user', content: 'Name this task' }]));
    expect(streamedText(evs)).toBe('<title>Weather</title>');
  });

  it('opens no text block when the reply is pure echo', async () => {
    stubProvider(sseStream([textDelta('<title>')]));
    const evs = await events(await ask(primed));
    expect(evs.filter(e => e.type === 'content_block_delta')).toHaveLength(0);
    expect(evs.at(-1)?.type).toBe('message_stop');
  });

  it('flushes held text before a tool block opens', async () => {
    stubProvider(sseStream([
      textDelta('<title>Ope'),
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'manage_tabs', arguments: '{}' } } ] }, finish_reason: 'tool_calls' }] },
    ]));
    const evs = await events(await ask(primed));
    const types = evs.filter(e => e.type?.startsWith('content_block')).map(e => e.type);
    expect(streamedText(evs)).toBe('Ope');
    // text block opens, closes, then the tool block — indices must not interleave.
    expect(types).toEqual(['content_block_start', 'content_block_delta', 'content_block_stop', 'content_block_start', 'content_block_delta', 'content_block_stop']);
  });

  it('strips the echo on the non-streaming path', async () => {
    stubProvider(JSON.stringify({
      choices: [{ message: { content: '<title>Weather</title>' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 4 },
    }));
    const json = await (await ask(primed, false)).json() as Record<string, any>;
    expect(json.content).toEqual([{ type: 'text', text: 'Weather</title>' }]);
  });
});
