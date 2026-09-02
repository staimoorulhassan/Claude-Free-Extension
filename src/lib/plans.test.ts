import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { clearTurnApprovedDomains, getTurnApprovedDomains } from './permissions';
import {
  approvePlan,
  deletePlan,
  getPendingPlan,
  getPlan,
  listPlans,
  newPlan,
  planRejectedResult,
  rejectPlan,
  savePlan,
  toSteps,
} from './plans';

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

describe('toSteps', () => {
  it('accepts plain strings and step objects, and drops blanks', () => {
    expect(toSteps(['Open the dashboard', { text: ' Export CSV ', status: 'done' }, '  ', { text: '' }])).toEqual([
      { id: 'step_1', text: 'Open the dashboard', status: 'pending' },
      { id: 'step_2', text: 'Export CSV', status: 'done' },
    ]);
  });
});

describe('newPlan', () => {
  it('starts pending with deduped domains', () => {
    const plan = newPlan('c1', ['step one'], ['example.com', 'example.com', '']);

    expect(plan.approval).toBe('pending');
    expect(plan.conversationId).toBe('c1');
    expect(plan.domains).toEqual(['example.com']);
    expect(plan.steps).toHaveLength(1);
    expect(plan.id.startsWith('plan_')).toBe(true);
  });
});

describe('plan storage', () => {
  it('round-trips through chrome.storage.session and never touches local', async () => {
    const plan = await savePlan(newPlan('c1', ['a', 'b'], ['example.com']));

    expect(await getPlan(plan.id)).toEqual(plan);
    expect(await getPendingPlan('c1')).toEqual(plan);
    expect(await getPendingPlan('c2')).toBeNull();
    expect(session.data.has('plans')).toBe(true);
    expect(local.set).not.toHaveBeenCalled();
  });

  it('replaces a plan on re-save instead of duplicating it', async () => {
    const plan = await savePlan(newPlan('c1', ['a']));
    await savePlan({ ...plan, steps: toSteps(['a', 'b']) });

    const plans = await listPlans();
    expect(plans).toHaveLength(1);
    expect(plans[0]!.steps).toHaveLength(2);
  });

  it('deletes a plan', async () => {
    const plan = await savePlan(newPlan('c1', ['a']));
    await deletePlan(plan.id);

    expect(await getPlan(plan.id)).toBeNull();
  });
});

describe('approvePlan', () => {
  it('marks the plan approved and installs the turn-scoped domain grant (FR-032)', async () => {
    const plan = await savePlan(newPlan('c1', ['a'], ['example.com', 'docs.example.com']));

    const approved = await approvePlan(plan.id);

    expect(approved?.approval).toBe('approved');
    expect((await getPlan(plan.id))?.approval).toBe('approved');
    expect(getTurnApprovedDomains()).toEqual(['example.com', 'docs.example.com']);
    expect(await getPendingPlan('c1')).toBeNull();
  });

  it('returns null for an unknown id without granting anything', async () => {
    expect(await approvePlan('plan_missing')).toBeNull();
    expect(getTurnApprovedDomains()).toEqual([]);
  });
});

describe('rejectPlan', () => {
  it('returns structured feedback instead of throwing (FR-033)', async () => {
    const plan = await savePlan(newPlan('c1', ['a'], ['example.com']));

    const result = await rejectPlan(plan.id, 'too broad');

    expect(result).toEqual({ type: 'text', text: '{"plan_rejected":true,"reason":"too broad"}' });
    expect((await getPlan(plan.id))?.approval).toBe('rejected');
    expect(getTurnApprovedDomains()).toEqual([]);
  });

  it('still produces a tool result for an unknown id', async () => {
    await expect(rejectPlan('plan_missing', 'stale click')).resolves.toEqual(
      planRejectedResult('stale click'),
    );
  });
});
