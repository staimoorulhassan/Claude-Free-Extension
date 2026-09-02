import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DEFAULT_SETTINGS } from './types';
import type { BridgeCommand } from './bridgeProtocol';
import { describeError, handleBridgeCommand, isBridgeCommand, readSafeConfig } from './bridgeProtocol';

// Same globalThis.chrome mocking pattern as permissions.test.ts.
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

let local: ReturnType<typeof makeArea>;

beforeEach(() => {
  local = makeArea();
  Object.assign(globalThis, { chrome: { storage: { local } } });
});

const cmd = (over: Partial<BridgeCommand> = {}): BridgeCommand => ({ t: 'cmd', id: 'c1', kind: 'ping', ...over });

describe('isBridgeCommand', () => {
  it('accepts a framed command', () => {
    expect(isBridgeCommand({ t: 'cmd', id: 'x' })).toBe(true);
  });

  it('rejects anything that is not a command frame', () => {
    expect(isBridgeCommand(null)).toBe(false);
    expect(isBridgeCommand('cmd')).toBe(false);
    expect(isBridgeCommand({ t: 'res', id: 'x' })).toBe(false);
    expect(isBridgeCommand({ t: 'cmd' })).toBe(false);
    expect(isBridgeCommand({ t: 'cmd', id: 7 })).toBe(false);
  });
});

describe('describeError', () => {
  it('prefers the message, falls back to the name', () => {
    expect(describeError(new Error('boom'))).toBe('boom');
    const nameless = new Error('');
    nameless.name = 'TimeoutError';
    expect(describeError(nameless)).toBe('TimeoutError');
  });

  it('serializes a bare object instead of printing [object Object]', () => {
    expect(describeError({ code: 42 })).toBe('{"code":42}');
    expect(describeError('plain')).toBe('plain');
  });
});

describe('readSafeConfig', () => {
  it('reports that a key exists without ever returning it', async () => {
    local.data.set('settings', {
      ...DEFAULT_SETTINGS,
      provider: { ...DEFAULT_SETTINGS.provider, apiKey: 'sk-do-not-leak' },
    });
    const config = await readSafeConfig();
    expect(config.hasApiKey).toBe(true);
    expect(JSON.stringify(config)).not.toContain('sk-do-not-leak');
  });

  it('falls back to the defaults when nothing is stored', async () => {
    const config = await readSafeConfig();
    expect(config.hasApiKey).toBe(false);
    expect(config.steel).toBeNull();
  });
});

describe('handleBridgeCommand', () => {
  it('answers a ping', async () => {
    const send = vi.fn();
    await handleBridgeCommand(cmd(), { executor: null, send });
    expect(send).toHaveBeenCalledExactlyOnceWith({ t: 'res', id: 'c1', ok: true, result: { pong: true } });
  });

  it('answers config with the stripped snapshot', async () => {
    const send = vi.fn();
    await handleBridgeCommand(cmd({ kind: 'config' }), { executor: null, send });
    const payload = send.mock.calls[0]![0] as { ok: boolean; result: Record<string, unknown> };
    expect(payload.ok).toBe(true);
    expect(payload.result).toHaveProperty('hasApiKey');
  });

  it('refuses to execute before an executor is attached', async () => {
    const send = vi.fn();
    await handleBridgeCommand(cmd({ kind: 'execute', action: { action: 'screenshot' } }), { executor: null, send });
    expect(send).toHaveBeenCalledExactlyOnceWith({
      t: 'res',
      id: 'c1',
      ok: false,
      error: 'Extension executor not ready',
    });
  });

  it('rejects an execute frame with no action', async () => {
    const send = vi.fn();
    const executor = vi.fn();
    await handleBridgeCommand(cmd({ kind: 'execute' }), { executor, send });
    expect(executor).not.toHaveBeenCalled();
    expect((send.mock.calls[0]![0] as { error: string }).error).toContain('"action" field');
  });

  it('returns the executor result and counts the command', async () => {
    const send = vi.fn();
    const onHandled = vi.fn();
    const executor = vi.fn(async () => [{ type: 'text' as const, text: 'ok' }]);
    await handleBridgeCommand(cmd({ kind: 'execute', action: { action: 'screenshot' } }), { executor, send, onHandled });
    const payload = send.mock.calls[0]![0] as { ok: boolean; result: unknown; durationMs: number };
    expect(payload.ok).toBe(true);
    expect(payload.result).toEqual([{ type: 'text', text: 'ok' }]);
    expect(typeof payload.durationMs).toBe('number');
    expect(onHandled).toHaveBeenCalledOnce();
  });

  it('turns an executor throw into ok:false and still counts it', async () => {
    const send = vi.fn();
    const onHandled = vi.fn();
    const executor = vi.fn(async () => {
      throw new Error('tab gone');
    });
    await handleBridgeCommand(cmd({ kind: 'execute', action: { action: 'screenshot' } }), { executor, send, onHandled });
    expect(send.mock.calls[0]![0]).toMatchObject({ ok: false, error: 'tab gone' });
    expect(onHandled).toHaveBeenCalledOnce();
  });

  it('names an unknown kind in the error', async () => {
    const send = vi.fn();
    await handleBridgeCommand(cmd({ kind: 'launch' as unknown as BridgeCommand['kind'] }), { executor: null, send });
    expect((send.mock.calls[0]![0] as { error: string }).error).toContain('launch');
  });
});
