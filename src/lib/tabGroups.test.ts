import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// T010 (spec 002, risk R3): tabGroups.ts owns module-level state and 11 exports
// that background.ts calls directly. These tests were written BEFORE the
// per-window refactor (T011) so the existing behaviour is pinned first; the
// "per-window" / "MCP group" blocks at the bottom were added afterwards.

interface FakeTab {
  id: number;
  url?: string;
  groupId: number;
  windowId: number;
}

const UNGROUPED = -1;

function webTab(id: number, over: Partial<FakeTab> = {}): FakeTab {
  return { id, url: `https://example.com/${id}`, groupId: UNGROUPED, windowId: 1, ...over };
}

interface GroupCall {
  groupId?: number;
  tabIds: number[];
  createProperties?: { windowId?: number };
}

function makeChrome(tabs: FakeTab[]) {
  const liveGroups = new Set<number>();
  const session = new Map<string, unknown>();
  const groupUpdates: Array<{ groupId: number; props: { title?: string; color?: string } }> = [];
  const groupCalls: GroupCall[] = [];
  const behaviour = { groupThrows: false, storageThrows: false };
  let nextGroupId = 100;

  const api = {
    tabs: {
      get: vi.fn(async (tabId: number): Promise<FakeTab> => {
        const tab = tabs.find(t => t.id === tabId);
        if (!tab) throw new Error(`No tab with id: ${tabId}`);
        return tab;
      }),
      group: vi.fn(async (opts: GroupCall): Promise<number> => {
        groupCalls.push(opts);
        if (behaviour.groupThrows) throw new Error('tabs.group failed');
        // Chrome rejects a groupId that no longer exists (user closed the group).
        if (opts.groupId !== undefined && !liveGroups.has(opts.groupId)) {
          throw new Error(`No group with id: ${opts.groupId}`);
        }
        const groupId = opts.groupId ?? nextGroupId++;
        liveGroups.add(groupId);
        for (const id of opts.tabIds) {
          const tab = tabs.find(t => t.id === id);
          if (tab) tab.groupId = groupId;
        }
        return groupId;
      }),
    },
    tabGroups: {
      update: vi.fn(async (groupId: number, props: { title?: string; color?: string }) => {
        if (!liveGroups.has(groupId)) throw new Error(`No group with id: ${groupId}`);
        groupUpdates.push({ groupId, props });
        return { id: groupId, ...props };
      }),
    },
    storage: {
      session: {
        get: vi.fn(async (keys: string | string[] | null): Promise<Record<string, unknown>> => {
          if (behaviour.storageThrows) throw new Error('session storage unavailable');
          const list = keys === null ? [...session.keys()] : Array.isArray(keys) ? keys : [keys];
          const out: Record<string, unknown> = {};
          for (const key of list) if (session.has(key)) out[key] = session.get(key);
          return out;
        }),
        set: vi.fn(async (items: Record<string, unknown>): Promise<void> => {
          if (behaviour.storageThrows) throw new Error('session storage unavailable');
          for (const [key, value] of Object.entries(items)) session.set(key, value);
        }),
        remove: vi.fn(async (key: string): Promise<void> => {
          if (behaviour.storageThrows) throw new Error('session storage unavailable');
          session.delete(key);
        }),
      },
    },
  };

  return {
    api,
    tabs,
    session,
    groupUpdates,
    groupCalls,
    behaviour,
    closeGroup: (groupId: number) => liveGroups.delete(groupId),
  };
}

type TabGroups = typeof import('./tabGroups');

/** Fresh module instance per test — tabGroups.ts keeps its state in module scope. */
async function load(): Promise<TabGroups> {
  vi.resetModules();
  return import('./tabGroups');
}

let h: ReturnType<typeof makeChrome>;

function setup(tabs: FakeTab[]): Promise<TabGroups> {
  h = makeChrome(tabs);
  vi.stubGlobal('chrome', h.api);
  return load();
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// ── Per-task groups ──────────────────────────────────────────────────────────────

describe('createOrJoinGroup', () => {
  it('creates a group for a new task, titled with the agent prefix and blue', async () => {
    const tg = await setup([webTab(1)]);

    const groupId = await tg.createOrJoinGroup('task-1', 'Research pricing', 1);

    expect(groupId).toBe(100);
    expect(h.groupUpdates).toEqual([
      { groupId: 100, props: { title: '🤖 Agent: Research pricing', color: 'blue' } },
    ]);
    expect(tg.getGroupId('task-1')).toBe(100);
  });

  it('joins the task group on the next call instead of creating a second one', async () => {
    const tg = await setup([webTab(1), webTab(2)]);

    const first = await tg.createOrJoinGroup('task-1', 'Research', 1);
    const second = await tg.createOrJoinGroup('task-1', 'Research', 2);

    expect(second).toBe(first);
    expect(h.groupCalls).toEqual([{ tabIds: [1] }, { groupId: 100, tabIds: [2] }]);
    expect(h.groupUpdates).toHaveLength(1); // title/color set once
  });

  it('creates a fresh group when the task group was closed by the user', async () => {
    const tg = await setup([webTab(1), webTab(2)]);
    const first = await tg.createOrJoinGroup('task-1', 'Research', 1);
    h.closeGroup(first);

    const second = await tg.createOrJoinGroup('task-1', 'Research', 2);

    expect(second).toBe(101);
    expect(tg.getGroupId('task-1')).toBe(101);
    expect(h.groupUpdates).toHaveLength(2);
  });

  it('truncates a long task name so the agent prefix always survives', async () => {
    const tg = await setup([webTab(1)]);

    await tg.createOrJoinGroup('task-1', 'x'.repeat(60), 1);

    const title = h.groupUpdates[0].props.title as string;
    expect(title.startsWith('🤖 Agent: ')).toBe(true);
    expect(title.endsWith('…')).toBe(true);
    expect(title).toBe(`🤖 Agent: ${'x'.repeat(39)}…`);
  });
});

describe('setGroupState', () => {
  it('does nothing for a task that has no group', async () => {
    const tg = await setup([webTab(1)]);

    await tg.setGroupState('ghost', 'done');

    expect(h.groupUpdates).toHaveLength(0);
  });

  it('turns the group green when done and blue again when active', async () => {
    const tg = await setup([webTab(1)]);
    await tg.createOrJoinGroup('task-1', 'Research', 1);

    await tg.setGroupState('task-1', 'done');
    await tg.setGroupState('task-1', 'active');

    expect(h.groupUpdates.slice(1)).toEqual([
      { groupId: 100, props: { color: 'green' } },
      { groupId: 100, props: { color: 'blue' } },
    ]);
  });

  it('swallows the error when the group is already gone', async () => {
    const tg = await setup([webTab(1)]);
    const groupId = await tg.createOrJoinGroup('task-1', 'Research', 1);
    h.closeGroup(groupId);

    await expect(tg.setGroupState('task-1', 'done')).resolves.toBeUndefined();
  });
});

describe('getGroupId / forgetGroup', () => {
  it('exposes the task group id and forgets it without touching tabs', async () => {
    const tg = await setup([webTab(1)]);
    expect(tg.getGroupId('task-1')).toBeUndefined();
    await tg.createOrJoinGroup('task-1', 'Research', 1);
    expect(tg.getGroupId('task-1')).toBe(100);

    tg.forgetGroup('task-1');

    expect(tg.getGroupId('task-1')).toBeUndefined();
    expect(h.tabs[0].groupId).toBe(100); // the tab itself is left alone
  });
});

// ── Extension group ──────────────────────────────────────────────────────────────

describe('ensureExtensionGroup', () => {
  it('groups an ungrouped web tab into a new "Claude Free" group', async () => {
    const tg = await setup([webTab(1)]);

    const groupId = await tg.ensureExtensionGroup(1);

    expect(groupId).toBe(100);
    expect(h.groupUpdates).toEqual([
      { groupId: 100, props: { title: 'Claude Free', color: 'blue' } },
    ]);
    expect(tg.getExtensionGroupId()).toBe(100);
  });

  it('returns the same group without regrouping when the tab is already in it', async () => {
    const tg = await setup([webTab(1)]);
    await tg.ensureExtensionGroup(1);

    const again = await tg.ensureExtensionGroup(1);

    expect(again).toBe(100);
    expect(h.groupCalls).toHaveLength(1);
    expect(h.groupUpdates).toHaveLength(1);
  });

  it('never adopts a group the extension did not create', async () => {
    const tg = await setup([webTab(1, { groupId: 7 })]);

    const groupId = await tg.ensureExtensionGroup(1);

    expect(groupId).toBe(100);
    expect(tg.isExtensionGroupId(7)).toBe(false);
  });

  it.each([
    ['chrome://settings'],
    ['chrome-extension://abc/sidepanel.html'],
  ])('returns undefined for %s', async (url) => {
    const tg = await setup([webTab(1, { url })]);

    expect(await tg.ensureExtensionGroup(1)).toBeUndefined();
    expect(h.groupCalls).toHaveLength(0);
  });

  it('returns undefined for a tab with no url at all', async () => {
    const tg = await setup([webTab(1, { url: undefined })]);

    expect(await tg.ensureExtensionGroup(1)).toBeUndefined();
  });

  it('returns undefined when the tab no longer exists', async () => {
    const tg = await setup([]);

    expect(await tg.ensureExtensionGroup(42)).toBeUndefined();
    expect(tg.getExtensionGroupId()).toBeUndefined();
  });

  it('returns undefined when grouping races with a user action', async () => {
    const tg = await setup([webTab(1)]);
    h.behaviour.groupThrows = true;

    expect(await tg.ensureExtensionGroup(1)).toBeUndefined();
    expect(tg.getExtensionGroupId()).toBeUndefined();
  });

  it('persists the group to chrome.storage.session', async () => {
    const tg = await setup([webTab(1)]);

    await tg.ensureExtensionGroup(1);

    expect(h.session.has('extensionGroupId')).toBe(true);
  });

  it('survives a session-storage failure, keeping the in-memory group', async () => {
    const tg = await setup([webTab(1)]);
    h.behaviour.storageThrows = true;

    expect(await tg.ensureExtensionGroup(1)).toBe(100);
    expect(tg.getExtensionGroupId()).toBe(100);
  });
});

describe('isExtensionGroupId / isExtensionTrackedGroup', () => {
  it('isExtensionGroupId matches only the extension group', async () => {
    const tg = await setup([webTab(1), webTab(2)]);
    await tg.ensureExtensionGroup(1);
    const taskGroup = await tg.createOrJoinGroup('task-1', 'Research', 2);

    expect(tg.isExtensionGroupId(100)).toBe(true);
    expect(tg.isExtensionGroupId(taskGroup)).toBe(false);
    expect(tg.isExtensionGroupId(999)).toBe(false);
  });

  it('isExtensionTrackedGroup covers the extension group and every task group', async () => {
    const tg = await setup([webTab(1), webTab(2)]);
    await tg.ensureExtensionGroup(1);
    const taskGroup = await tg.createOrJoinGroup('task-1', 'Research', 2);

    expect(tg.isExtensionTrackedGroup(100)).toBe(true);
    expect(tg.isExtensionTrackedGroup(taskGroup)).toBe(true);
    expect(tg.isExtensionTrackedGroup(7)).toBe(false);
  });
});

describe('isTabInExtensionGroup', () => {
  it('is false when no extension group exists this session', async () => {
    const tg = await setup([webTab(1, { groupId: 100 })]);

    expect(await tg.isTabInExtensionGroup(1)).toBe(false);
  });

  it('is true for a member tab and false for a tab in another group', async () => {
    const tg = await setup([webTab(1), webTab(2, { groupId: 7 })]);
    await tg.ensureExtensionGroup(1);

    expect(await tg.isTabInExtensionGroup(1)).toBe(true);
    expect(await tg.isTabInExtensionGroup(2)).toBe(false);
  });

  it('is false for an ungrouped tab', async () => {
    const tg = await setup([webTab(1), webTab(2)]);
    await tg.ensureExtensionGroup(1);

    expect(await tg.isTabInExtensionGroup(2)).toBe(false);
  });

  it('is false when the tab is gone', async () => {
    const tg = await setup([webTab(1)]);
    await tg.ensureExtensionGroup(1);

    expect(await tg.isTabInExtensionGroup(42)).toBe(false);
  });
});

describe('clearExtensionGroup', () => {
  it('clears the matching group and drops the session key', async () => {
    const tg = await setup([webTab(1)]);
    await tg.ensureExtensionGroup(1);

    tg.clearExtensionGroup(100);
    await Promise.resolve();

    expect(tg.getExtensionGroupId()).toBeUndefined();
    expect(h.session.has('extensionGroupId')).toBe(false);
  });

  it('keeps the group when a different group id is removed', async () => {
    const tg = await setup([webTab(1)]);
    await tg.ensureExtensionGroup(1);

    tg.clearExtensionGroup(7);

    expect(tg.getExtensionGroupId()).toBe(100);
  });

  it('clears unconditionally when called with no id', async () => {
    const tg = await setup([webTab(1)]);
    await tg.ensureExtensionGroup(1);

    tg.clearExtensionGroup();

    expect(tg.getExtensionGroupId()).toBeUndefined();
  });
});

describe('restoreExtensionGroup', () => {
  it('leaves the group undefined when session storage is empty', async () => {
    const tg = await setup([webTab(1)]);

    await tg.restoreExtensionGroup();

    expect(tg.getExtensionGroupId()).toBeUndefined();
  });

  it('survives a session-storage failure', async () => {
    const tg = await setup([webTab(1)]);
    h.behaviour.storageThrows = true;

    await expect(tg.restoreExtensionGroup()).resolves.toBeUndefined();
    expect(tg.getExtensionGroupId()).toBeUndefined();
  });
});

// ── T011: one group per window ───────────────────────────────────────────────────

describe('per-window extension groups (T011)', () => {
  it('keeps an independent group per window', async () => {
    const tg = await setup([webTab(1, { windowId: 1 }), webTab(2, { windowId: 2 })]);

    const first = await tg.ensureExtensionGroup(1);
    const second = await tg.ensureExtensionGroup(2);

    expect(first).toBe(100);
    expect(second).toBe(101);
    expect(tg.getExtensionGroupIdForWindow(1)).toBe(100);
    expect(tg.getExtensionGroupIdForWindow(2)).toBe(101);
    expect(tg.getExtensionGroupIdForWindow(3)).toBeUndefined();
  });

  it('reuses the window\'s own group rather than the newest one', async () => {
    const tg = await setup([webTab(1, { windowId: 1 }), webTab(2, { windowId: 2 })]);
    await tg.ensureExtensionGroup(1);
    await tg.ensureExtensionGroup(2);

    expect(await tg.ensureExtensionGroup(1)).toBe(100);
    expect(h.groupCalls).toHaveLength(2); // no third group created
  });

  it('getExtensionGroupId() returns the most recently created group', async () => {
    const tg = await setup([webTab(1, { windowId: 1 }), webTab(2, { windowId: 2 })]);
    await tg.ensureExtensionGroup(1);
    expect(tg.getExtensionGroupId()).toBe(100);

    await tg.ensureExtensionGroup(2);

    expect(tg.getExtensionGroupId()).toBe(101);
  });

  it('clearExtensionGroup(id) only clears the window that owned it', async () => {
    const tg = await setup([webTab(1, { windowId: 1 }), webTab(2, { windowId: 2 })]);
    await tg.ensureExtensionGroup(1);
    await tg.ensureExtensionGroup(2);

    tg.clearExtensionGroup(100);

    expect(tg.getExtensionGroupIdForWindow(1)).toBeUndefined();
    expect(tg.getExtensionGroupIdForWindow(2)).toBe(101);
    expect(tg.isExtensionGroupId(101)).toBe(true);
  });

  it('treats a tab in any window\'s group as inside the extension group', async () => {
    const tg = await setup([webTab(1, { windowId: 1 }), webTab(2, { windowId: 2 })]);
    await tg.ensureExtensionGroup(1);
    await tg.ensureExtensionGroup(2);

    expect(await tg.isTabInExtensionGroup(1)).toBe(true);
    expect(await tg.isTabInExtensionGroup(2)).toBe(true);
  });

  it('persists an array of [windowId, groupId] pairs and restores them', async () => {
    const tg = await setup([webTab(1, { windowId: 1 }), webTab(2, { windowId: 2 })]);
    await tg.ensureExtensionGroup(1);
    await tg.ensureExtensionGroup(2);

    expect(h.session.get('extensionGroupId')).toEqual([[1, 100], [2, 101]]);

    // Service-worker restart: fresh module state, same session storage.
    const restarted = await load();
    expect(restarted.getExtensionGroupId()).toBeUndefined();
    await restarted.restoreExtensionGroup();

    expect(restarted.getExtensionGroupIdForWindow(1)).toBe(100);
    expect(restarted.getExtensionGroupIdForWindow(2)).toBe(101);
    expect(restarted.getExtensionGroupId()).toBe(101);
  });

  it('discards a legacy numeric session value instead of migrating it (AD-6)', async () => {
    const tg = await setup([webTab(1)]);
    h.session.set('extensionGroupId', 55);

    await tg.restoreExtensionGroup();

    expect(tg.getExtensionGroupId()).toBeUndefined();
    expect(tg.isExtensionGroupId(55)).toBe(false);
    expect(await tg.isTabInExtensionGroup(1)).toBe(false);
  });

  it('ignores malformed pairs in the persisted array', async () => {
    const tg = await setup([webTab(1)]);
    h.session.set('extensionGroupId', [[1, 100], [2], 'nope', [null, 3], [4, 5]]);

    await tg.restoreExtensionGroup();

    expect(tg.getExtensionGroupIdForWindow(1)).toBe(100);
    expect(tg.getExtensionGroupIdForWindow(4)).toBe(5);
    expect(tg.getExtensionGroupIdForWindow(2)).toBeUndefined();
  });
});

// ── T011 / B7: the Claude (MCP) group ────────────────────────────────────────────

describe('ensureMcpGroup', () => {
  it('creates a purple "Claude (MCP)" group in the tab\'s window', async () => {
    const tg = await setup([webTab(1, { windowId: 3 })]);

    const groupId = await tg.ensureMcpGroup(1);

    expect(groupId).toBe(100);
    expect(h.groupCalls).toEqual([{ tabIds: [1], createProperties: { windowId: 3 } }]);
    expect(h.groupUpdates).toEqual([
      { groupId: 100, props: { title: 'Claude (MCP)', color: 'purple' } },
    ]);
    expect(tg.getMcpGroupId()).toBe(100);
  });

  it('honours an explicit windowId when creating the group', async () => {
    const tg = await setup([webTab(1, { windowId: 3 })]);

    await tg.ensureMcpGroup(1, 9);

    expect(h.groupCalls[0].createProperties).toEqual({ windowId: 9 });
  });

  it('reuses the group for later tabs instead of creating a second one', async () => {
    const tg = await setup([webTab(1), webTab(2)]);
    const first = await tg.ensureMcpGroup(1);

    const second = await tg.ensureMcpGroup(2);

    expect(second).toBe(first);
    expect(h.groupCalls[1]).toEqual({ groupId: 100, tabIds: [2] });
    expect(h.groupUpdates).toHaveLength(1);
  });

  it('is a no-op for a tab already in the group', async () => {
    const tg = await setup([webTab(1)]);
    await tg.ensureMcpGroup(1);

    expect(await tg.ensureMcpGroup(1)).toBe(100);
    expect(h.groupCalls).toHaveLength(1);
  });

  it('creates a fresh group when the MCP group was closed', async () => {
    const tg = await setup([webTab(1), webTab(2)]);
    expect(await tg.ensureMcpGroup(1)).toBe(100);
    h.closeGroup(100);

    const second = await tg.ensureMcpGroup(2);

    expect(second).toBe(101);
    expect(tg.getMcpGroupId()).toBe(101);
    expect(tg.isMcpGroupId(100)).toBe(false);
  });

  it('returns null (not undefined) for an unusable or missing tab', async () => {
    const tg = await setup([webTab(1, { url: 'chrome://settings' })]);

    expect(await tg.ensureMcpGroup(1)).toBeNull();
    expect(await tg.ensureMcpGroup(42)).toBeNull();
    expect(tg.getMcpGroupId()).toBeUndefined();
  });

  it('returns null when grouping fails', async () => {
    const tg = await setup([webTab(1)]);
    h.behaviour.groupThrows = true;

    expect(await tg.ensureMcpGroup(1)).toBeNull();
  });

  it('survives a service-worker restart via chrome.storage.session', async () => {
    const tg = await setup([webTab(1)]);
    await tg.ensureMcpGroup(1);
    expect(h.session.get('mcpGroupId')).toBe(100);

    const restarted = await load();
    await restarted.restoreExtensionGroup();

    expect(restarted.getMcpGroupId()).toBe(100);
    expect(restarted.isMcpGroupId(100)).toBe(true);
  });
});

describe('MCP group and confinement (B7)', () => {
  it('counts as a tracked group but not as an extension group', async () => {
    const tg = await setup([webTab(1, { windowId: 1 }), webTab(2, { windowId: 1 })]);
    await tg.ensureExtensionGroup(1);
    const mcp = await tg.ensureMcpGroup(2);

    expect(mcp).toBe(101);
    expect(tg.isMcpGroupId(101)).toBe(true);
    expect(tg.isExtensionGroupId(101)).toBe(false);
    expect(tg.isExtensionTrackedGroup(101)).toBe(true);
  });

  it('keeps an MCP tab inside the confinement boundary', async () => {
    const tg = await setup([webTab(1)]);
    await tg.ensureMcpGroup(1);

    // No extension group at all — the MCP group alone is enough.
    expect(tg.getExtensionGroupId()).toBeUndefined();
    expect(await tg.isTabInExtensionGroup(1)).toBe(true);
  });

  it('clearExtensionGroup(mcpGroupId) forgets just the MCP group', async () => {
    const tg = await setup([webTab(1, { windowId: 1 }), webTab(2, { windowId: 1 })]);
    await tg.ensureExtensionGroup(1);
    const mcp = await tg.ensureMcpGroup(2);

    tg.clearExtensionGroup(mcp as number);

    expect(tg.getMcpGroupId()).toBeUndefined();
    expect(tg.getExtensionGroupIdForWindow(1)).toBe(100);
  });

  it('clearExtensionGroup() with no id resets everything', async () => {
    const tg = await setup([webTab(1, { windowId: 1 }), webTab(2, { windowId: 2 })]);
    await tg.ensureExtensionGroup(1);
    await tg.ensureMcpGroup(2);

    tg.clearExtensionGroup();

    expect(tg.getExtensionGroupId()).toBeUndefined();
    expect(tg.getMcpGroupId()).toBeUndefined();
  });
});
