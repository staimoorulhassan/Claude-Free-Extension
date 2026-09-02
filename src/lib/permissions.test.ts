import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Grant, GrantStore } from './permissions';
import {
  clearTurnApprovedDomains,
  decide,
  decideWithSettings,
  domainOf,
  getTurnApprovedDomains,
  listGrants,
  loadGrants,
  permissionRequired,
  recordDecision,
  revoke,
  setTurnApprovedDomains,
} from './permissions';

// ── Fake chrome.storage ──────────────────────────────────────────────────────
// Same globalThis.chrome mocking pattern as store.test.ts, with a session area:
// the FR-037 test asserts on the durable map directly.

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
    remove: vi.fn(async (key: string) => { data.delete(key); }),
  };
}

let local: ReturnType<typeof makeArea>;
let session: ReturnType<typeof makeArea>;

beforeEach(() => {
  local = makeArea();
  session = makeArea();
  Object.assign(globalThis, { chrome: { storage: { local, session } } });
  clearTurnApprovedDomains();
});

afterEach(() => {
  delete (globalThis as { chrome?: unknown }).chrome;
  clearTurnApprovedDomains();
  vi.restoreAllMocks();
});

const allChatsGrant = (domain: string): Grant => ({ domain, scope: 'all_chats', grantedAt: 1 });
const sessionGrant = (domain: string): Grant => ({ domain, scope: 'session', grantedAt: 2 });
const siteGrant = (domain: string, conversationId: string): Grant =>
  ({ domain, scope: 'site', conversationId, grantedAt: 3 });

const emptyStore: GrantStore = { durable: [], session: [] };
const ctx = (over: Partial<Parameters<typeof decide>[1]> = {}) => ({
  domain: 'example.com',
  conversationId: 'c1',
  turnApprovedDomains: [] as string[],
  ...over,
});

describe('decide', () => {
  it('asks when nothing has been granted', () => {
    expect(decide(emptyStore, ctx())).toBe('ask');
  });

  it('allows a domain the current turn approved (plan mode)', () => {
    expect(decide(emptyStore, ctx({ turnApprovedDomains: ['example.com'] }))).toBe('allow');
  });

  it('allows a durable all_chats grant', () => {
    expect(decide({ ...emptyStore, durable: [allChatsGrant('example.com')] }, ctx())).toBe('allow');
  });

  it('allows a session-wide grant', () => {
    expect(decide({ ...emptyStore, session: [sessionGrant('example.com')] }, ctx())).toBe('allow');
  });

  it('allows a site grant only in the conversation that made it', () => {
    const store = { ...emptyStore, session: [siteGrant('example.com', 'c1')] };
    expect(decide(store, ctx({ conversationId: 'c1' }))).toBe('allow');
    expect(decide(store, ctx({ conversationId: 'c2' }))).toBe('ask');
  });

  it('treats a subdomain as a different domain', () => {
    const store = { ...emptyStore, durable: [allChatsGrant('example.com')] };
    expect(decide(store, ctx({ domain: 'app.example.com' }))).toBe('ask');
    expect(decide(store, ctx({ domain: 'example.com' }))).toBe('allow');
  });

  it('never allows an unparseable page', () => {
    expect(decide(emptyStore, ctx({ domain: '', turnApprovedDomains: [''] }))).toBe('ask');
    expect(domainOf('about:blank')).toBe('');
    expect(domainOf('https://app.example.com/x?y=1')).toBe('app.example.com');
  });
});

describe('decideWithSettings', () => {
  it('needs no per-domain grant when the legacy approval switch is off (FR-039)', () => {
    expect(decideWithSettings(emptyStore, { ...ctx(), requireApproval: false, planMode: 'ask' })).toBe('allow');
  });

  it('bypasses the gate in skip_all_permission_checks', () => {
    const gate = { ...ctx(), requireApproval: true, planMode: 'skip_all_permission_checks' as const };
    expect(decideWithSettings(emptyStore, gate)).toBe('allow');
  });

  it('falls through to decide when approvals are on', () => {
    const gate = { ...ctx(), requireApproval: true, planMode: 'ask' as const };
    expect(decideWithSettings(emptyStore, gate)).toBe('ask');
    expect(decideWithSettings({ ...emptyStore, durable: [allChatsGrant('example.com')] }, gate)).toBe('allow');
  });
});

describe('recordDecision', () => {
  it('does not ask twice after allow_site in the same conversation', async () => {
    await recordDecision('allow_site', { domain: 'example.com', conversationId: 'c1' });

    expect(decide(await loadGrants(), ctx({ conversationId: 'c1' }))).toBe('allow');
    expect(decide(await loadGrants(), ctx({ conversationId: 'c2' }))).toBe('ask');
  });

  it('applies allow_all_chats in a different conversation', async () => {
    await recordDecision('allow_all_chats', { domain: 'example.com', conversationId: 'c1' });

    expect(decide(await loadGrants(), ctx({ conversationId: 'c9' }))).toBe('allow');
    expect(local.data.has('permissionGrants')).toBe(true);
  });

  it('never writes a session_only grant to durable storage (FR-037)', async () => {
    await recordDecision('session_only', { domain: 'example.com', conversationId: 'c1' });

    expect(local.set).not.toHaveBeenCalled();
    expect(local.data.size).toBe(0);
    expect(session.data.get('permissionGrants')).toEqual([
      { domain: 'example.com', scope: 'session', grantedAt: expect.any(Number) },
    ]);
    expect(decide(await loadGrants(), ctx({ conversationId: 'c2' }))).toBe('allow');
  });

  it('keeps allow_site out of durable storage too', async () => {
    await recordDecision('allow_site', { domain: 'example.com', conversationId: 'c1' });

    expect(local.set).not.toHaveBeenCalled();
    expect(session.data.has('permissionGrants')).toBe(true);
  });

  it('persists nothing for allow_once or reject', async () => {
    await recordDecision('allow_once', { domain: 'example.com', conversationId: 'c1' });
    await recordDecision('reject', { domain: 'example.com', conversationId: 'c1' });

    expect(local.set).not.toHaveBeenCalled();
    expect(session.set).not.toHaveBeenCalled();
    expect(await listGrants()).toEqual([]);
  });

  it('keeps subdomain grants separate', async () => {
    await recordDecision('allow_all_chats', { domain: 'app.example.com', conversationId: 'c1' });

    const grants = await loadGrants();
    expect(decide(grants, ctx({ domain: 'app.example.com' }))).toBe('allow');
    expect(decide(grants, ctx({ domain: 'example.com' }))).toBe('ask');
    expect(decide(grants, ctx({ domain: 'other.example.com' }))).toBe('ask');
  });

  it('replaces rather than duplicates a repeated decision', async () => {
    await recordDecision('allow_all_chats', { domain: 'example.com', conversationId: 'c1' });
    await recordDecision('allow_all_chats', { domain: 'example.com', conversationId: 'c1' });

    expect((await loadGrants()).durable).toHaveLength(1);
  });
});

describe('revoke', () => {
  it('removes a durable grant so the domain asks again', async () => {
    await recordDecision('allow_all_chats', { domain: 'example.com', conversationId: 'c1' });
    await recordDecision('allow_all_chats', { domain: 'other.com', conversationId: 'c1' });

    await revoke('example.com', 'all_chats');

    const grants = await loadGrants();
    expect(decide(grants, ctx({ domain: 'example.com' }))).toBe('ask');
    expect(decide(grants, ctx({ domain: 'other.com' }))).toBe('allow');
  });

  it('removes a session grant', async () => {
    await recordDecision('session_only', { domain: 'example.com', conversationId: 'c1' });

    await revoke('example.com', 'session');

    expect(await listGrants()).toEqual([]);
  });
});

describe('loadGrants / listGrants', () => {
  it('ignores a session-scoped grant that somehow sits in durable storage (FR-037)', async () => {
    local.data.set('permissionGrants', [sessionGrant('example.com'), siteGrant('example.com', 'c1')]);

    const grants = await loadGrants();
    expect(grants.durable).toEqual([]);
    expect(decide(grants, ctx())).toBe('ask');
  });

  it('lists both areas newest-first', async () => {
    local.data.set('permissionGrants', [{ ...allChatsGrant('old.com'), grantedAt: 10 }]);
    session.data.set('permissionGrants', [{ ...sessionGrant('new.com'), grantedAt: 20 }]);

    expect((await listGrants()).map(g => g.domain)).toEqual(['new.com', 'old.com']);
  });

  it('survives a storage failure', async () => {
    local.get.mockRejectedValueOnce(new Error('boom'));
    expect(await loadGrants()).toEqual(emptyStore);
  });
});

describe('turn-scoped grants', () => {
  it('dedupes, drops blanks and clears without persisting anything', () => {
    setTurnApprovedDomains(['example.com', 'example.com', '']);

    expect(getTurnApprovedDomains()).toEqual(['example.com']);
    expect(local.set).not.toHaveBeenCalled();
    expect(session.set).not.toHaveBeenCalled();

    clearTurnApprovedDomains();
    expect(getTurnApprovedDomains()).toEqual([]);
  });

  it('hands back a copy so callers cannot mutate the turn state', () => {
    setTurnApprovedDomains(['example.com']);
    getTurnApprovedDomains().push('evil.com');

    expect(getTurnApprovedDomains()).toEqual(['example.com']);
  });
});

describe('permissionRequired', () => {
  it('is a data value, not a thrown error (FR-036)', () => {
    expect(permissionRequired('computer', 'https://example.com/a', 'tu_1')).toEqual({
      type: 'permission_required',
      tool: 'computer',
      url: 'https://example.com/a',
      toolUseId: 'tu_1',
    });
  });
});
