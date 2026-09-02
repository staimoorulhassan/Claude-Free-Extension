import { describe, it, expect, afterEach, vi } from 'vitest';
import { buildTabContext, getEffectiveTabId, isUsableTabUrl } from './tabContext';

// T013 (spec 002 FR-006/FR-007, contracts/tabContext.md §3-§4). The module only
// touches chrome.tabs plus its injected deps, so a tiny tabs mock is the whole
// harness — no service worker, no extension runtime.

interface FakeTab {
  id?: number;
  url?: string;
  title?: string;
  groupId?: number;
  windowId: number;
  active?: boolean;
}

const UNGROUPED = -1;
const CLAUDE_GROUP = 5;

function tab(id: number, over: Partial<FakeTab> = {}): FakeTab {
  return {
    id,
    url: `https://example.com/${id}`,
    title: `Tab ${id}`,
    groupId: UNGROUPED,
    windowId: 1,
    active: false,
    ...over,
  };
}

function stubTabs(tabs: FakeTab[], lastFocusedWindowId = 1) {
  const get = vi.fn(async (tabId: number): Promise<FakeTab> => {
    const found = tabs.find(t => t.id === tabId);
    if (!found) throw new Error(`No tab with id: ${tabId}`);
    return found;
  });
  const query = vi.fn(async (info: chrome.tabs.QueryInfo): Promise<FakeTab[]> => {
    let out = tabs;
    if (info.windowId !== undefined) out = out.filter(t => t.windowId === info.windowId);
    else if (info.lastFocusedWindow || info.currentWindow) {
      out = out.filter(t => t.windowId === lastFocusedWindowId);
    }
    if (info.active !== undefined) out = out.filter(t => t.active === info.active);
    return out;
  });
  vi.stubGlobal('chrome', { tabs: { get, query } });
  return { get, query };
}

function fallbackTo(tabId: number) {
  return vi.fn(async (_windowId?: number) => tabId);
}

const tracked = (groupId: number) => groupId === CLAUDE_GROUP;

afterEach(() => {
  vi.unstubAllGlobals();
});

// ── getEffectiveTabId — tier 1 ───────────────────────────────────────────────────

describe('getEffectiveTabId — requested tab', () => {
  it('returns a valid requested tab with no note and no fallback', async () => {
    stubTabs([tab(1), tab(7)]);
    const fallback = fallbackTo(1);

    const result = await getEffectiveTabId(7, 1, { fallback });

    expect(result).toEqual({ tabId: 7 });
    expect(result.note).toBeUndefined();
    expect(fallback).not.toHaveBeenCalled();
  });

  it('falls back WITH a note when the requested tab no longer exists', async () => {
    stubTabs([tab(1, { active: true })]);
    const fallback = fallbackTo(1);

    const result = await getEffectiveTabId(99, 1, { fallback });

    expect(result.tabId).toBe(1);
    expect(result.note).toBe('Tab 99 no longer exists — used tab 1 instead.');
  });

  it('falls back WITH a note for a chrome:// tab', async () => {
    stubTabs([tab(1, { active: true }), tab(2, { url: 'chrome://settings' })]);
    const fallback = fallbackTo(1);

    const result = await getEffectiveTabId(2, 1, { fallback });

    expect(result.tabId).toBe(1);
    expect(result.note).toContain('Tab 2 is not a page the browser tool can control');
    expect(result.note).toContain('used tab 1 instead');
  });

  it.each([
    ['chrome-extension://abc/sidepanel.html'],
    ['https://chrome.google.com/webstore/detail/x'],
    ['https://chromewebstore.google.com/detail/x'],
  ])('falls back with a note for %s', async (url) => {
    stubTabs([tab(1, { active: true }), tab(2, { url })]);

    const result = await getEffectiveTabId(2, 1, { fallback: fallbackTo(1) });

    expect(result.tabId).toBe(1);
    expect(result.note).toBeTruthy();
  });
});

describe('getEffectiveTabId — group confinement', () => {
  it('falls back WITH a note when the requested tab is outside the group', async () => {
    stubTabs([tab(1, { groupId: CLAUDE_GROUP, active: true }), tab(2, { groupId: 9 })]);
    const fallback = fallbackTo(1);

    const result = await getEffectiveTabId(2, 1, {
      fallback,
      isTracked: tracked,
      groupConfinement: true,
    });

    expect(result.tabId).toBe(1);
    expect(result.note).toBe('Tab 2 is outside the Claude Free group — used tab 1 instead.');
  });

  it('falls back with a note when the requested tab is ungrouped', async () => {
    stubTabs([tab(1, { groupId: CLAUDE_GROUP, active: true }), tab(2)]);

    const result = await getEffectiveTabId(2, 1, {
      fallback: fallbackTo(1),
      isTracked: tracked,
      groupConfinement: true,
    });

    expect(result.tabId).toBe(1);
    expect(result.note).toContain('outside the Claude Free group');
  });

  it('accepts a requested tab inside the group', async () => {
    stubTabs([tab(1, { active: true }), tab(2, { groupId: CLAUDE_GROUP })]);
    const fallback = fallbackTo(1);

    const result = await getEffectiveTabId(2, 1, {
      fallback,
      isTracked: tracked,
      groupConfinement: true,
    });

    expect(result).toEqual({ tabId: 2 });
    expect(fallback).not.toHaveBeenCalled();
  });

  it('ignores the group entirely when confinement is off', async () => {
    stubTabs([tab(1, { active: true }), tab(2, { groupId: 9 })]);
    const isTracked = vi.fn(tracked);

    const result = await getEffectiveTabId(2, 1, {
      fallback: fallbackTo(1),
      isTracked,
      groupConfinement: false,
    });

    expect(result).toEqual({ tabId: 2 });
    expect(isTracked).not.toHaveBeenCalled();
  });
});

// ── getEffectiveTabId — tiers 2 and 3 ────────────────────────────────────────────

describe('getEffectiveTabId — window and fallback tiers', () => {
  it('resolves the window\'s active tab when only windowId is given', async () => {
    stubTabs([
      tab(1, { windowId: 1, active: true }),
      tab(2, { windowId: 2, active: true }),
      tab(3, { windowId: 2 }),
    ]);
    const fallback = fallbackTo(1);

    const result = await getEffectiveTabId(undefined, 2, { fallback });

    expect(result).toEqual({ tabId: 2 });
    expect(fallback).not.toHaveBeenCalled();
  });

  it('calls deps.fallback exactly once when nothing is given', async () => {
    stubTabs([tab(1, { active: true })]);
    const fallback = fallbackTo(1);

    const result = await getEffectiveTabId(undefined, undefined, { fallback });

    expect(result).toEqual({ tabId: 1 });
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(fallback).toHaveBeenCalledWith(undefined);
  });

  it('drops to deps.fallback when the window\'s active tab is unusable', async () => {
    stubTabs([tab(1, { windowId: 2, active: true, url: 'chrome://newtab' }), tab(9, { windowId: 3 })]);
    const fallback = fallbackTo(9);

    const result = await getEffectiveTabId(undefined, 2, { fallback });

    expect(result).toEqual({ tabId: 9 });
    expect(fallback).toHaveBeenCalledExactlyOnceWith(2);
  });

  it('keeps the note when tier 2 is unavailable and tier 3 answers', async () => {
    stubTabs([tab(9, { windowId: 3 })]);
    const fallback = fallbackTo(9);

    const result = await getEffectiveTabId(42, undefined, { fallback });

    expect(result.tabId).toBe(9);
    expect(result.note).toBe('Tab 42 no longer exists — used tab 9 instead.');
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it('propagates a fallback that cannot find any tab', async () => {
    stubTabs([]);
    const fallback = vi.fn(async () => { throw new Error('No browser tab found.'); });

    await expect(getEffectiveTabId(undefined, undefined, { fallback }))
      .rejects.toThrow('No browser tab found.');
  });
});

// ── buildTabContext ─────────────────────────────────────────────────────────────

const unconfined = { groupConfinement: false, isTracked: tracked };
const confined = { groupConfinement: true, isTracked: tracked };

describe('buildTabContext — scoping', () => {
  it('lists the usable tabs of the target window only', async () => {
    stubTabs([
      tab(1, { windowId: 1, active: true }),
      tab(2, { windowId: 1 }),
      tab(3, { windowId: 2 }),
    ]);

    const ctx = await buildTabContext({ executedOnTabId: 2, windowId: 1, ...unconfined });

    expect(ctx.availableTabs.map(t => t.id)).toEqual([1, 2]);
    expect(ctx.tabCount).toBe(2);
  });

  it('drops tabs the tool could not drive anyway', async () => {
    stubTabs([
      tab(1, { active: true }),
      tab(2, { url: 'chrome://settings' }),
      tab(3, { url: 'chrome-extension://abc/sidepanel.html' }),
      tab(4, { url: undefined }),
    ]);

    const ctx = await buildTabContext({ executedOnTabId: 1, windowId: 1, ...unconfined });

    expect(ctx.availableTabs.map(t => t.id)).toEqual([1]);
  });

  it('lists every tracked-group tab under confinement, in any window', async () => {
    stubTabs([
      tab(1, { windowId: 1, active: true, groupId: CLAUDE_GROUP }),
      tab(2, { windowId: 1, groupId: 9 }),
      tab(3, { windowId: 2, groupId: CLAUDE_GROUP }),
      tab(4, { windowId: 2 }),
    ]);

    const ctx = await buildTabContext({ executedOnTabId: 1, windowId: 1, ...confined });

    expect(ctx.availableTabs.map(t => t.id)).toEqual([1, 3]);
  });

  it('still filters unusable tabs inside a tracked group', async () => {
    stubTabs([
      tab(1, { active: true, groupId: CLAUDE_GROUP }),
      tab(2, { groupId: CLAUDE_GROUP, url: 'chrome://history' }),
    ]);

    const ctx = await buildTabContext({ executedOnTabId: 1, windowId: 1, ...confined });

    expect(ctx.availableTabs.map(t => t.id)).toEqual([1]);
  });

  it('uses the last focused window when no windowId is given', async () => {
    stubTabs([tab(1, { windowId: 1 }), tab(2, { windowId: 2, active: true })], 2);

    const ctx = await buildTabContext({ executedOnTabId: 2, ...unconfined });

    expect(ctx.availableTabs.map(t => t.id)).toEqual([2]);
    expect(ctx.currentTabId).toBe(2);
  });

  it('yields an empty tab list instead of throwing when the query fails', async () => {
    vi.stubGlobal('chrome', {
      tabs: {
        get: vi.fn(async () => { throw new Error('nope'); }),
        query: vi.fn(async () => { throw new Error('no window'); }),
      },
    });

    const ctx = await buildTabContext({ executedOnTabId: 7, windowId: 1, ...unconfined });

    expect(ctx).toEqual({
      currentTabId: null,
      executedOnTabId: 7,
      availableTabs: [],
      tabCount: 0,
    });
  });
});

describe('buildTabContext — envelope', () => {
  it('summarises each tab with id, title, url, groupId and active', async () => {
    stubTabs([tab(4, { active: true, groupId: CLAUDE_GROUP })]);

    const ctx = await buildTabContext({ executedOnTabId: 4, windowId: 1, ...unconfined });

    expect(ctx.availableTabs[0]).toEqual({
      id: 4,
      title: 'Tab 4',
      url: 'https://example.com/4',
      groupId: CLAUDE_GROUP,
      active: true,
    });
  });

  it('truncates title to 80 and url to 200 characters', async () => {
    const title = 'T'.repeat(100);
    const url = `https://example.com/${'a'.repeat(300)}`;
    stubTabs([tab(1, { active: true, title, url })]);

    const ctx = await buildTabContext({ executedOnTabId: 1, windowId: 1, ...unconfined });

    expect(ctx.availableTabs[0].title).toBe('T'.repeat(80));
    expect(ctx.availableTabs[0].url).toHaveLength(200);
    expect(ctx.availableTabs[0].url).toBe(url.slice(0, 200));
  });

  it('reports the user\'s current tab even when it is out of scope', async () => {
    stubTabs([
      tab(1, { active: true, groupId: 9 }),
      tab(2, { groupId: CLAUDE_GROUP }),
    ]);

    const ctx = await buildTabContext({ executedOnTabId: 2, windowId: 1, ...confined });

    expect(ctx.currentTabId).toBe(1);
    expect(ctx.executedOnTabId).toBe(2);
    expect(ctx.availableTabs.map(t => t.id)).toEqual([2]);
  });
});

describe('buildTabContext — note (FR-007)', () => {
  it('passes a getEffectiveTabId note through verbatim', async () => {
    stubTabs([tab(1, { active: true })]);
    const note = 'Tab 99 no longer exists — used tab 1 instead.';

    const ctx = await buildTabContext({
      requestedTabId: 99,
      executedOnTabId: 1,
      windowId: 1,
      note,
      ...unconfined,
    });

    expect(ctx.note).toBe(note);
  });

  it('omits the note key entirely when nothing was rejected', async () => {
    stubTabs([tab(1, { active: true })]);

    const ctx = await buildTabContext({
      requestedTabId: 1,
      executedOnTabId: 1,
      windowId: 1,
      ...unconfined,
    });

    expect('note' in ctx).toBe(false);
  });

  it('synthesises a note when the action ran on another tab and none was supplied', async () => {
    stubTabs([tab(1, { active: true }), tab(2)]);

    const ctx = await buildTabContext({
      requestedTabId: 2,
      executedOnTabId: 1,
      windowId: 1,
      ...unconfined,
    });

    expect(ctx.note).toBe('Tab 2 was requested — ran on tab 1 instead.');
  });
});

describe('isUsableTabUrl', () => {
  it.each([
    'https://example.com/',
    'http://localhost:3000/',
    'file:///C:/tmp/page.html',
  ])('accepts %s', (url) => {
    expect(isUsableTabUrl(url)).toBe(true);
  });

  it.each([
    undefined,
    '',
    'chrome://settings',
    'chrome-extension://abc/sidepanel.html',
    'devtools://devtools/bundled/inspector.html',
    'about:blank',
    'https://chrome.google.com/webstore/detail/x',
    'https://chromewebstore.google.com/detail/x',
  ])('rejects %s', (url) => {
    expect(isUsableTabUrl(url)).toBe(false);
  });
});
