import { describe, it, expect, vi, beforeEach } from 'vitest';
import { dispatchPrompt, queuePrompt, readQueue, takeQueuedPrompts } from './promptDispatch';

function makeArea() {
  const data = new Map<string, unknown>();
  return {
    data,
    get: vi.fn(async (keys?: string | string[] | null) => {
      if (keys === null || keys === undefined) return Object.fromEntries(data);
      const list = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const key of list) if (data.has(key)) out[key] = data.get(key);
      return out;
    }),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(items)) data.set(key, value);
    }),
  };
}

let session: ReturnType<typeof makeArea>;
let sendMessage: ReturnType<typeof vi.fn>;

beforeEach(() => {
  session = makeArea();
  sendMessage = vi.fn(async () => ({ ok: true }));
  Object.assign(globalThis, { chrome: { storage: { session }, runtime: { sendMessage } } });
});

const req = (label: string, prompt = 'do the thing') => ({ prompt, source: 'schedule' as const, label });

describe('queuePrompt', () => {
  it('keeps one entry per source+label — the newest', async () => {
    await queuePrompt(req('Daily digest', 'run 1'));
    await queuePrompt(req('Daily digest', 'run 2'));
    await queuePrompt(req('Other task'));

    const queue = await readQueue();
    expect(queue).toHaveLength(2);
    expect(queue.find(q => q.label === 'Daily digest')?.prompt).toBe('run 2');
  });

  it('treats the same label from a different source as its own entry', async () => {
    await queuePrompt({ prompt: 'a', source: 'schedule', label: 'Summarize' });
    await queuePrompt({ prompt: 'b', source: 'shortcut', label: 'Summarize' });
    expect(await readQueue()).toHaveLength(2);
  });

  it('caps the queue at 10, dropping the oldest', async () => {
    for (let i = 0; i < 12; i++) await queuePrompt(req(`task ${i}`));
    const queue = await readQueue();
    expect(queue).toHaveLength(10);
    expect(queue[0]!.label).toBe('task 2');
  });
});

describe('readQueue / takeQueuedPrompts', () => {
  it('returns [] for a missing or non-array value instead of throwing', async () => {
    expect(await readQueue()).toEqual([]);
    session.data.set('promptQueue', 'not an array');
    expect(await readQueue()).toEqual([]);
  });

  it('drains the queue so the next reader gets nothing', async () => {
    await queuePrompt(req('Daily digest'));
    expect(await takeQueuedPrompts()).toHaveLength(1);
    expect(await takeQueuedPrompts()).toEqual([]);
  });

  it('does not write when the queue is already empty', async () => {
    await takeQueuedPrompts();
    expect(session.set).not.toHaveBeenCalled();
  });
});

describe('dispatchPrompt', () => {
  it('delivers to a listening panel and queues nothing', async () => {
    await expect(dispatchPrompt(req('Daily digest'))).resolves.toBe('delivered');
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'RUN_PROMPT', label: 'Daily digest', source: 'schedule' }),
    );
    expect(await readQueue()).toEqual([]);
  });

  it('queues when no panel is listening', async () => {
    sendMessage.mockRejectedValue(new Error('Could not establish connection'));
    await expect(dispatchPrompt(req('Daily digest'))).resolves.toBe('queued');
    expect(await readQueue()).toHaveLength(1);
  });

  it('queues when the panel answers busy', async () => {
    sendMessage.mockResolvedValue({ ok: false });
    await expect(dispatchPrompt(req('Daily digest'))).resolves.toBe('queued');
    expect((await readQueue())[0]!.prompt).toBe('do the thing');
  });
});
