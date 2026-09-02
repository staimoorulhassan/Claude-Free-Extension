/**
 * chrome.tabGroups lifecycle helpers for task-scoped tab isolation (spec
 * 001-claude-free-extension, US2 / FR-006-008). Lives alongside the per-task tab
 * tracking already added to background.ts in T018 — this file owns the actual
 * chrome.tabGroups calls; background.ts wires them into manage_tabs.
 */

export interface AgentTabGroupHandle {
  groupId: number;
  taskId: string;
}

const GROUP_COLOR_ACTIVE: chrome.tabGroups.ColorEnum = 'blue';
const GROUP_COLOR_DONE: chrome.tabGroups.ColorEnum = 'green';

/** taskId → groupId, so repeated manage_tabs('open') calls for the same task reuse one group. */
const groupsByTask = new Map<string, number>();

function truncateTitle(taskName: string): string {
  // Chrome silently truncates tab group titles past a small cap; keep our own
  // budget so "🤖 Agent: " prefix always survives instead of getting cut off.
  const MAX = 40;
  const trimmed = taskName.length > MAX ? taskName.slice(0, MAX - 1) + '…' : taskName;
  return `🤖 Agent: ${trimmed}`;
}

/** Creates a group for tabId (if the task doesn't have one yet) or adds tabId to the
 * task's existing group. Returns the groupId either way. */
export async function createOrJoinGroup(taskId: string, taskName: string, tabId: number): Promise<number> {
  const existing = groupsByTask.get(taskId);
  if (existing !== undefined) {
    try {
      await chrome.tabs.group({ groupId: existing, tabIds: [tabId] });
      return existing;
    } catch {
      // Group may have been closed by the user — fall through and create a new one.
      groupsByTask.delete(taskId);
    }
  }

  const groupId = await chrome.tabs.group({ tabIds: [tabId] });
  await chrome.tabGroups.update(groupId, { title: truncateTitle(taskName), color: GROUP_COLOR_ACTIVE });
  groupsByTask.set(taskId, groupId);
  return groupId;
}

/** T027: blue while active, green once the task completes or is awaiting approval. */
export async function setGroupState(taskId: string, state: 'active' | 'done'): Promise<void> {
  const groupId = groupsByTask.get(taskId);
  if (groupId === undefined) return;
  try {
    await chrome.tabGroups.update(groupId, { color: state === 'active' ? GROUP_COLOR_ACTIVE : GROUP_COLOR_DONE });
  } catch { /* group may already be gone */ }
}

export function getGroupId(taskId: string): number | undefined {
  return groupsByTask.get(taskId);
}

/** Title of the group created when the side panel opens, so the user's current
 * tab and every tab the extension opens live in one place and stay visually
 * separated from unrelated browsing. */
const EXTENSION_GROUP_TITLE = 'Claude Free';

/** Tabs driven through the MCP bridge get their own group (spec 002 B7) so an
 * IDE-driven run stays visually separate from what the side panel is doing. */
const MCP_GROUP_TITLE = 'Claude (MCP)';
const GROUP_COLOR_MCP: chrome.tabGroups.ColorEnum = 'purple';

const WINDOW_ID_NONE = -1;

/**
 * windowId → that window's extension group. One group per window (spec 002 D10):
 * the pre-3.10 module singleton meant a second window either fought over the
 * first window's group or silently lost confinement. Insertion order is kept
 * meaningful — the most recently created group is last, which is what the
 * windowId-less `getExtensionGroupId()` returns for callers that predate
 * multi-window support.
 */
const groupsByWindow = new Map<number, number>();
let mcpGroupId: number | undefined;

const EXTENSION_GROUP_ID_KEY = 'extensionGroupId';
const MCP_GROUP_ID_KEY = 'mcpGroupId';

// MV3 service workers can be torn down and re-created mid-session; persist the
// group ids so a restart reuses the SAME groups. chrome.storage.session is
// cleared when the browser closes, so a fresh Chrome session always starts brand
// new groups — never latching onto a stale "Claude Free" group from a prior
// session (which is what caused "already opened in another tab").
export async function restoreExtensionGroup(): Promise<void> {
  groupsByWindow.clear();
  mcpGroupId = undefined;
  try {
    const saved = await chrome.storage.session.get([EXTENSION_GROUP_ID_KEY, MCP_GROUP_ID_KEY]);
    // Pre-3.10 wrote a bare number here. Session storage dies with the browser
    // session, so a legacy value is discarded rather than migrated (spec 002 AD-6).
    const pairs = saved[EXTENSION_GROUP_ID_KEY];
    if (Array.isArray(pairs)) {
      for (const pair of pairs) {
        if (!Array.isArray(pair) || pair.length !== 2) continue;
        const [windowId, groupId] = pair as unknown[];
        if (typeof windowId === 'number' && typeof groupId === 'number') {
          groupsByWindow.set(windowId, groupId);
        }
      }
    }
    const savedMcp = saved[MCP_GROUP_ID_KEY];
    if (typeof savedMcp === 'number') mcpGroupId = savedMcp;
  } catch {
    groupsByWindow.clear();
    mcpGroupId = undefined;
  }
}

async function persistExtensionGroup(): Promise<void> {
  try {
    if (groupsByWindow.size === 0) {
      await chrome.storage.session.remove(EXTENSION_GROUP_ID_KEY);
    } else {
      await chrome.storage.session.set({ [EXTENSION_GROUP_ID_KEY]: [...groupsByWindow] });
    }
  } catch { /* storage.session may be unavailable; the in-memory value still works */ }
}

async function persistMcpGroup(): Promise<void> {
  try {
    if (mcpGroupId === undefined) {
      await chrome.storage.session.remove(MCP_GROUP_ID_KEY);
    } else {
      await chrome.storage.session.set({ [MCP_GROUP_ID_KEY]: mcpGroupId });
    }
  } catch { /* see persistExtensionGroup */ }
}

/** Tabs the extension can never group: the browser's own UI and other extensions. */
function isGroupableTab(tab: chrome.tabs.Tab): boolean {
  if (!tab.url) return false;
  return !tab.url.startsWith('chrome-extension://') && !tab.url.startsWith('chrome://');
}

function windowIdOf(tab: chrome.tabs.Tab): number {
  return typeof tab.windowId === 'number' ? tab.windowId : WINDOW_ID_NONE;
}

/** Groups an ungrouped web tab into its window's extension group, or returns the
 * group the tab is already in (never hijacks a user's own group). Returns undefined
 * when the tab can't be grouped (extension/chrome:// pages, closed tab, races). */
export async function ensureExtensionGroup(tabId: number): Promise<number | undefined> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return undefined;
  }
  if (!isGroupableTab(tab)) return undefined;
  const windowId = windowIdOf(tab);
  // Always start a FRESH group on a new session. Only reuse a group we created
  // THIS session for THIS window; never adopt a stale "Claude Free" group from a
  // previous Chrome session or a user's own group — otherwise the extension
  // latches onto the old window, shows "already opened in another tab", and
  // confinement hides it instead of starting clean.
  const existing = groupsByWindow.get(windowId);
  if (existing !== undefined && typeof tab.groupId === 'number' && tab.groupId === existing) {
    return tab.groupId;
  }
  try {
    const groupId = await chrome.tabs.group({ tabIds: [tabId] });
    await chrome.tabGroups.update(groupId, { title: EXTENSION_GROUP_TITLE, color: GROUP_COLOR_ACTIVE });
    groupsByWindow.delete(windowId); // re-insert so "newest last" stays true
    groupsByWindow.set(windowId, groupId);
    await persistExtensionGroup();
    return groupId;
  } catch {
    return undefined; // raced with a user action or tab close
  }
}

/**
 * Adds a tab to the shared `Claude (MCP)` group, creating it on first use
 * (spec 002 B7). Returns null — not undefined — when the tab can't be grouped,
 * matching the MCP surface's `null`-for-unavailable convention. `windowId` only
 * matters when the group is created: it decides which window it lands in.
 */
export async function ensureMcpGroup(tabId: number, windowId?: number): Promise<number | null> {
  let tab: chrome.tabs.Tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    return null;
  }
  if (!isGroupableTab(tab)) return null;

  if (mcpGroupId !== undefined) {
    if (typeof tab.groupId === 'number' && tab.groupId === mcpGroupId) return mcpGroupId;
    try {
      await chrome.tabs.group({ groupId: mcpGroupId, tabIds: [tabId] });
      return mcpGroupId;
    } catch {
      mcpGroupId = undefined; // group was closed — fall through and create a new one
    }
  }

  try {
    const targetWindow = windowId ?? windowIdOf(tab);
    const groupId = targetWindow === WINDOW_ID_NONE
      ? await chrome.tabs.group({ tabIds: [tabId] })
      : await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId: targetWindow } });
    await chrome.tabGroups.update(groupId, { title: MCP_GROUP_TITLE, color: GROUP_COLOR_MCP });
    mcpGroupId = groupId;
    await persistMcpGroup();
    return groupId;
  } catch {
    return null;
  }
}

/** The most recently created extension group, if any exists this session
 * (undefined once every group is closed — callers fall back to task-scoped
 * grouping). Prefer `getExtensionGroupIdForWindow` when a window is known. */
export function getExtensionGroupId(): number | undefined {
  let latest: number | undefined;
  for (const groupId of groupsByWindow.values()) latest = groupId;
  return latest;
}

/** That window's extension group, if the extension created one there. */
export function getExtensionGroupIdForWindow(windowId: number): number | undefined {
  return groupsByWindow.get(windowId);
}

/** The shared `Claude (MCP)` group, if it exists this session. */
export function getMcpGroupId(): number | undefined {
  return mcpGroupId;
}

/** True when the given group id is one of the extension's per-window groups.
 * The MCP group is deliberately excluded — use `isMcpGroupId` for that. */
export function isExtensionGroupId(groupId: number): boolean {
  for (const gid of groupsByWindow.values()) if (gid === groupId) return true;
  return false;
}

/** True when the given group id is the `Claude (MCP)` group. */
export function isMcpGroupId(groupId: number): boolean {
  return mcpGroupId !== undefined && mcpGroupId === groupId;
}

/** True when the group belongs to the extension (any window's extension group,
 * the MCP group, or any task-scoped group created via manage_tabs). */
export function isExtensionTrackedGroup(groupId: number): boolean {
  if (isExtensionGroupId(groupId)) return true;
  if (isMcpGroupId(groupId)) return true;
  for (const gid of groupsByTask.values()) if (gid === groupId) return true;
  return false;
}

/** True when tabId is a member of an extension group — its own window's group,
 * another window's (a grouped tab keeps its group when dragged across windows),
 * or the MCP group. False when no such group exists this session or the tab
 * can't be read. */
export async function isTabInExtensionGroup(tabId: number): Promise<boolean> {
  if (groupsByWindow.size === 0 && mcpGroupId === undefined) return false;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (typeof tab.groupId !== 'number' || tab.groupId < 0) return false;
    return isExtensionGroupId(tab.groupId) || isMcpGroupId(tab.groupId);
  } catch {
    return false;
  }
}

/** Drops cached extension-group ids — call when a group is removed. With a
 * groupId it only clears the window that owned it (other windows keep theirs);
 * with none it clears every window plus the MCP group. */
export function clearExtensionGroup(groupId?: number): void {
  let changed = false;
  if (groupId === undefined) {
    changed = groupsByWindow.size > 0;
    groupsByWindow.clear();
  } else {
    for (const [windowId, gid] of groupsByWindow) {
      if (gid === groupId) {
        groupsByWindow.delete(windowId);
        changed = true;
      }
    }
  }
  if (mcpGroupId !== undefined && (groupId === undefined || mcpGroupId === groupId)) {
    mcpGroupId = undefined;
    persistMcpGroup().catch(() => {});
  }
  if (changed) persistExtensionGroup().catch(() => {});
}


/** Clears bookkeeping for a task without touching any tabs — call after the tabs
 * themselves have already been closed (see closeTaskTabs in background.ts). */
export function forgetGroup(taskId: string): void {
  groupsByTask.delete(taskId);
}
