/**
 * Tab targeting and the `tabContext` envelope (spec 002 FR-001…FR-008,
 * contracts/tabContext.md). Everything in here depends on `chrome.tabs` plus the
 * injected seams (`fallback`, `isTracked`) and nothing else, so background.ts can
 * wire it into handleComputerUse while vitest drives it without a browser (AD-2).
 */

import type { TabContext, TabSummary } from './types';

/** `availableTabs` budget — a full title/url per tab would add ~3 KB of noise to
 * every single tool result (contracts/tabContext.md §3). */
const MAX_TITLE_CHARS = 80;
const MAX_URL_CHARS = 200;

const UNGROUPED = -1;

/**
 * Pages the computer tool can never drive: the browser's own UI, other
 * extensions' pages, and the Web Store (Chrome blocks script injection there).
 * Used for tier-1 validation and for scoping `availableTabs` — a tab the model
 * cannot act on is not a tab worth offering it.
 */
export function isUsableTabUrl(url: string | undefined): boolean {
  if (!url) return false;
  if (url.startsWith('chrome://') || url.startsWith('chrome-extension://')) return false;
  if (url.startsWith('devtools://') || url.startsWith('about:')) return false;
  if (url.startsWith('https://chrome.google.com/webstore')) return false;
  if (url.startsWith('https://chromewebstore.google.com')) return false;
  return true;
}

export interface EffectiveTabDeps {
  /** Tier 3 — the existing `getWebTabId`, wrapped rather than replaced so the
   * pre-3.10 fallback behaviour stays bit-for-bit identical (AD-2). May throw
   * when there is no usable tab at all; the rejection propagates to the caller. */
  fallback: (windowId?: number) => Promise<number>;
  /** `isExtensionTrackedGroup` from tabGroups.ts. Only consulted when
   * `groupConfinement` is true. */
  isTracked?: (groupId: number) => boolean;
  groupConfinement?: boolean;
}

async function getTab(tabId: number): Promise<chrome.tabs.Tab | null> {
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    return null;
  }
}

/** Tier 2 — the given window's active tab, when it is one we can drive. */
async function activeUsableTabInWindow(windowId: number): Promise<number | undefined> {
  try {
    const tabs = await chrome.tabs.query({ active: true, windowId });
    for (const tab of tabs) {
      if (typeof tab.id === 'number' && isUsableTabUrl(tab.url)) return tab.id;
    }
  } catch { /* window closed mid-flight */ }
  return undefined;
}

async function resolveWithoutRequest(
  windowId: number | undefined,
  deps: EffectiveTabDeps,
): Promise<number> {
  if (windowId !== undefined) {
    const active = await activeUsableTabInWindow(windowId);
    if (active !== undefined) return active;
  }
  return deps.fallback(windowId);
}

/**
 * Resolves the tab an action runs on, in the three tiers of
 * contracts/tabContext.md §4: a validated `requested` id, else the window's
 * active usable tab, else `deps.fallback`.
 *
 * Every tier-1 rejection returns a `note` naming both the requested and the
 * resolved tab — silently acting on a different tab than the model asked for is
 * forbidden (FR-007).
 */
export async function getEffectiveTabId(
  requested: number | undefined,
  windowId: number | undefined,
  deps: EffectiveTabDeps,
): Promise<{ tabId: number; note?: string }> {
  if (requested === undefined) {
    return { tabId: await resolveWithoutRequest(windowId, deps) };
  }

  const rejection = await rejectionReason(requested, deps);
  if (rejection === null) return { tabId: requested };

  const tabId = await resolveWithoutRequest(windowId, deps);
  return { tabId, note: rejection(tabId) };
}

/** null = the requested tab is usable as-is; otherwise a note factory that needs
 * the id we fell back to. */
async function rejectionReason(
  requested: number,
  deps: EffectiveTabDeps,
): Promise<((resolved: number) => string) | null> {
  const tab = await getTab(requested);
  if (!tab) {
    return resolved => `Tab ${requested} no longer exists — used tab ${resolved} instead.`;
  }
  if (!isUsableTabUrl(tab.url)) {
    return resolved =>
      `Tab ${requested} is not a page the browser tool can control — used tab ${resolved} instead.`;
  }
  if (deps.groupConfinement && deps.isTracked) {
    const groupId = typeof tab.groupId === 'number' ? tab.groupId : UNGROUPED;
    if (groupId < 0 || !deps.isTracked(groupId)) {
      return resolved =>
        `Tab ${requested} is outside the Claude Free group — used tab ${resolved} instead.`;
    }
  }
  return null;
}

export interface TabContextInput {
  /** What the model asked for, if anything — used as the FR-007 backstop when the
   * caller forgot to thread `note` through. */
  requestedTabId?: number;
  executedOnTabId: number | null;
  windowId?: number;
  /** `note` from getEffectiveTabId. */
  note?: string;
  groupConfinement: boolean;
  /** `isExtensionTrackedGroup` from tabGroups.ts. */
  isTracked: (groupId: number) => boolean;
}

function toSummary(tab: chrome.tabs.Tab, id: number): TabSummary {
  return {
    id,
    title: (tab.title ?? '').slice(0, MAX_TITLE_CHARS),
    url: (tab.url ?? '').slice(0, MAX_URL_CHARS),
    groupId: typeof tab.groupId === 'number' ? tab.groupId : UNGROUPED,
    active: tab.active === true,
  };
}

/**
 * The tabs the model is allowed to see (contracts/tabContext.md §3): under
 * confinement only tabs in extension-tracked groups — in any window, since a
 * group can be dragged out — otherwise every tab of the target window. Tabs the
 * tool could not drive anyway are filtered out either way.
 */
async function scopedTabs(ctx: TabContextInput): Promise<chrome.tabs.Tab[]> {
  try {
    if (ctx.groupConfinement) {
      const all = await chrome.tabs.query({});
      return all.filter(tab => {
        const groupId = typeof tab.groupId === 'number' ? tab.groupId : UNGROUPED;
        return groupId >= 0 && ctx.isTracked(groupId);
      });
    }
    return ctx.windowId !== undefined
      ? await chrome.tabs.query({ windowId: ctx.windowId })
      : await chrome.tabs.query({ lastFocusedWindow: true });
  } catch {
    return [];
  }
}

/** The user's current tab, which under confinement may well not be in scope. */
async function currentTabId(windowId: number | undefined): Promise<number | null> {
  try {
    const tabs = windowId !== undefined
      ? await chrome.tabs.query({ active: true, windowId })
      : await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    for (const tab of tabs) if (typeof tab.id === 'number') return tab.id;
  } catch { /* no window */ }
  return null;
}

/**
 * Builds the envelope background.ts appends to every non-research tool result
 * (AD-1). Never throws: a failed query yields an empty tab list rather than
 * breaking the action that just succeeded.
 */
export async function buildTabContext(ctx: TabContextInput): Promise<TabContext> {
  const tabs = await scopedTabs(ctx);
  const availableTabs: TabSummary[] = [];
  for (const tab of tabs) {
    if (typeof tab.id !== 'number' || !isUsableTabUrl(tab.url)) continue;
    availableTabs.push(toSummary(tab, tab.id));
  }

  // FR-007 backstop: if the action ran somewhere other than the requested tab and
  // no note was supplied, say so anyway rather than letting it pass silently.
  const note = ctx.note
    ?? (ctx.requestedTabId !== undefined
      && ctx.executedOnTabId !== null
      && ctx.requestedTabId !== ctx.executedOnTabId
      ? `Tab ${ctx.requestedTabId} was requested — ran on tab ${ctx.executedOnTabId} instead.`
      : undefined);

  return {
    currentTabId: await currentTabId(ctx.windowId),
    executedOnTabId: ctx.executedOnTabId,
    availableTabs,
    tabCount: availableTabs.length,
    ...(note ? { note } : {}),
  };
}

