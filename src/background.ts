/**
 * Service worker — side panel lifecycle, keyboard commands,
 * and CDP-based computer use execution.
 */

import {
  createOrJoinGroup, setGroupState, getGroupId, forgetGroup, ensureExtensionGroup,
  getExtensionGroupId, getExtensionGroupIdForWindow, isExtensionGroupId, isExtensionTrackedGroup,
  isTabInExtensionGroup, clearExtensionGroup, restoreExtensionGroup, ensureMcpGroup,
} from './lib/tabGroups';
import {
  newJournal, writeJournal, readJournal, completeJournal, abortJournal,
  addTaskTab, removeTaskTab, getTaskTabs,
  findInProgressJournals, resolveJournalOnStartup,
} from './lib/journal';
import {
  searchWeb, discoverSite, formatDiscoveredSite, summarizeDiscoveredSite,
  fetchPageAsText, fetchSitemapUrls,
} from './lib/webResearch';
import type { ExecutionJournal, AppSettings, ComputerAction, ComputerToolResult } from './lib/types';
import { getEffectiveTabId, buildTabContext } from './lib/tabContext';
import { captureBudgeted, toChromeQuality, MIN_USABLE_BASE64_CHARS } from './lib/screenshot';
import type { BudgetedCapture } from './lib/screenshot';
import { startMcpBridge, stopMcpBridge, getMcpBridgeStatus } from './mcpBridge';
import { startNativeBridge, stopNativeBridge, getNativeBridgeStatus } from './lib/nativeBridge';
import { describeError } from './lib/bridgeProtocol';
import { alarmName, taskIdFromAlarm, listTasks, getTask, advanceTask, logRun } from './lib/scheduler';
import type { ScheduledTask } from './lib/scheduler';
import { listShortcuts, resolveShortcut } from './lib/shortcuts';
import { dispatchPrompt } from './lib/promptDispatch';

// ── Offscreen keepalive lifecycle (T033/T034) ────────────────────────────────────
// Created lazily on the first active task, closed once no journal is in_progress —
// not held open at all times, so an idle extension has zero extra background cost.

// ── Offscreen heartbeat port ──────────────────────────────────────────────────
// offscreen.ts opens a long-lived port named 'offscreen-heartbeat' and pings it
// every 20s. Without a listener here the connect fails with "Unchecked
// runtime.lastError: Could not establish connection. Receiving end does not
// exist." and the keepalive silently does nothing. Accepting the port is what
// lets each ping reset the MV3 service-worker idle timer.

const offscreenHeartbeatPorts = new Set<chrome.runtime.Port>();

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'offscreen-heartbeat') return;
  offscreenHeartbeatPorts.add(port);
  port.onMessage.addListener(() => { /* receipt wakes the SW and resets the idle timer */ });
  port.onDisconnect.addListener(() => {
    offscreenHeartbeatPorts.delete(port);
  });
});

let offscreenReady: Promise<void> | null = null;

async function ensureOffscreenDocument(): Promise<void> {
  if (offscreenReady) return offscreenReady;
  offscreenReady = (async () => {
    const existing = await chrome.runtime.getContexts?.({ contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT] }).catch(() => []) ?? [];
    if (existing.length > 0) return;
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: [chrome.offscreen.Reason.BLOBS], // closest available justification for a long-lived keepalive port
      justification: 'Keep the service worker alive during a long-running agent task (spec 001-claude-free-extension US3).',
    });
  })();
  try {
    await offscreenReady;
  } catch {
    offscreenReady = null; // allow retry on the next task if creation failed
  }
}

async function closeOffscreenDocumentIfIdle(): Promise<void> {
  const stillActive = await findInProgressJournals();
  if (stillActive.length > 0) return;
  try {
    await chrome.offscreen.closeDocument();
  } catch { /* already closed, or never opened */ }
  offscreenReady = null;
}

// ── Resume-on-startup (T036/T037) ─────────────────────────────────────────────────
// Service workers re-run their top-level module code on every wake, including after
// an MV3 idle-termination restart — this IS the "auto-hydration on restart" hook.

async function resumeInProgressTasksOnStartup(): Promise<void> {
  const journals = await findInProgressJournals();
  for (const journal of journals) {
    const { journal: resolved, resumed } = await resolveJournalOnStartup(journal, verifyJournalTabExists);
    if (resumed) {
      chrome.runtime.sendMessage({ type: 'TASK_RESUMED', taskId: resolved.taskId, fromRound: resolved.roundCount }).catch(() => {});
      // No sidepanel may be listening yet — the conversation history is safely on
      // disk regardless, so a later-opened sidepanel can still recover it via
      // readJournal(taskId). Fully autonomous, sidepanel-less continuation of the
      // LLM loop itself is out of scope for this pass (see tasks.md T035 note).
    } else {
      chrome.runtime.sendMessage({ type: 'TASK_ORPHANED', taskId: resolved.taskId, reason: 'tab_closed' }).catch(() => {});
    }
  }
  if (journals.length > 0) await ensureOffscreenDocument();
}

async function verifyJournalTabExists(journal: ExecutionJournal): Promise<boolean> {
  // Verify against the persisted opened-tab set — the durable owner of tab
  // assignments. At least one tab must still exist for the task to be resumable.
  // activeTabId is hard-nulled by the store's round snapshot, so it was never a
  // real verification target. No persisted tabs = nothing to verify = resume.
  const tabIds = journal.openedTabIds ?? [];
  if (tabIds.length === 0) return true;
  for (const id of tabIds) {
    try {
      await chrome.tabs.get(id);
      return true;
    } catch { /* keep looking */ }
  }
  return false;
}

resumeInProgressTasksOnStartup().catch(() => {});
// Re-hydrate the extension group id so an MV3 service-worker restart mid-session
// reuses the SAME group, while a fresh browser session (storage.session cleared)
// always gets a brand-new group.
restoreExtensionGroup().catch(() => {});

chrome.commands.onCommand.addListener((command) => {
  if (command === 'toggle-side-panel') {
    // sidePanel.open() MUST be called synchronously to preserve the user gesture.
    // openPanelOnActionClick handles the action-icon click; this handles Ctrl+E.
    chrome.tabs.query({ active: true, lastFocusedWindow: true }, ([tab]) => {
      if (tab?.windowId) chrome.sidePanel.open({ windowId: tab.windowId });
    });
  }
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

// ── Group confinement (v3.4.2) ────────────────────────────────────────────────
// When enabled, the extension only works inside its "Claude Free" tab group:
// selecting a tab outside the group hides the extension (panel closes, the
// agent stops) and closing the group shuts the extension down. The computer
// tool refuses to touch any tab outside the group, so the agent never sees
// what happens outside it.

let groupConfinementEnabled = true;
const confinementLockedByWindow = new Map<number, boolean>();

async function loadConfinementSetting(): Promise<void> {
  try {
    const { settings } = await chrome.storage.local.get('settings');
    groupConfinementEnabled = (settings as AppSettings | undefined)?.groupConfinement ?? true;
  } catch {
    groupConfinementEnabled = true;
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) {
    groupConfinementEnabled = (changes.settings.newValue as AppSettings | undefined)?.groupConfinement ?? true;
  }
});

async function closeSidePanel(): Promise<void> {
  try {
    const sidePanelApi = chrome.sidePanel as unknown as { close?: () => Promise<void> };
    if (typeof sidePanelApi.close === 'function') await sidePanelApi.close();
  } catch { /* already closed or unsupported */ }
}

/** Tells the side panel (if open) that confinement kicked in or cleared. */
function notifyConfinement(mode: 'hide' | 'close' | 'unlock'): void {
  chrome.runtime.sendMessage({ type: 'CONFINEMENT_CHANGED', mode }).catch(() => {});
}

/** True when the tab sits in any group the extension tracks — its own per-window
 * group, a task group, or the separate `Claude (MCP)` group (B7). */
async function isTabInTrackedGroup(tabId: number): Promise<boolean> {
  if (await isTabInExtensionGroup(tabId)) return true;
  try {
    const tab = await chrome.tabs.get(tabId);
    return typeof tab.groupId === 'number' && tab.groupId >= 0 && isExtensionTrackedGroup(tab.groupId);
  } catch {
    return false;
  }
}

/** Re-checks the active tab against the extension group and hides the extension
 * when the user stepped outside it (or unlocks when they came back). Scoped to
 * `windowId` when the event that triggered it carried one — querying
 * `lastFocusedWindow` for a non-focused window's event closed the panel on the
 * wrong window (D2/G3). */
async function evaluateConfinement(windowId?: number): Promise<void> {
  if (!groupConfinementEnabled) return;
  const groupId = getExtensionGroupId();
  if (groupId === undefined) return; // no group yet — nothing to confine against
  const [active] = await chrome.tabs.query(
    windowId === undefined ? { active: true, lastFocusedWindow: true } : { active: true, windowId },
  );
  if (!active?.id) return;
  const lockedWindowId = active.windowId;
  const inside = await isTabInTrackedGroup(active.id);
  if (!inside && !confinementLockedByWindow.get(lockedWindowId)) {
    confinementLockedByWindow.set(lockedWindowId, true);
    await closeSidePanel();
    notifyConfinement('hide');
  } else if (inside && confinementLockedByWindow.get(lockedWindowId)) {
    confinementLockedByWindow.delete(lockedWindowId);
    notifyConfinement('unlock');
  }
}

/** Full shutdown path: the extension's group (or a task group, under
 * confinement) is gone — stop the agent, close its tabs, close the panel. */
function confinementClose(windowId: number): void {
  if (confinementLockedByWindow.get(windowId)) return;
  confinementLockedByWindow.set(windowId, true);
  notifyConfinement('close');
  closeSidePanel();
}

chrome.tabs.onActivated.addListener((activeInfo) => { evaluateConfinement(activeInfo.windowId).catch(() => {}); });
// Tab dragged out of the group / ungrouped while active — re-check.
chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (changeInfo.groupId !== undefined) evaluateConfinement(tab.windowId).catch(() => {});
});
chrome.tabGroups.onRemoved.addListener((removedGroup) => {
  if (!groupConfinementEnabled) return;
  const groupId = removedGroup.id;
  const windowId = removedGroup.windowId;
  if (isExtensionGroupId(groupId)) {
    clearExtensionGroup(groupId);
    confinementClose(windowId);
  } else if (isExtensionTrackedGroup(groupId)) {
    confinementClose(windowId);
  }
});

loadConfinementSetting().catch(() => {});

// ── Recording state ───────────────────────────────────────────────────────────

interface RecordedStep {
  action: string;
  url?: string;
  x?: number; y?: number;
  elementTag?: string; elementText?: string; elementHref?: string;
  text?: string; inputName?: string;
}

let recordingActive = false;
let recordingTabId: number | null = null;
let recordingSteps: RecordedStep[] = [];
const RECORDING_SESSION_KEY = 'recordingSession';

interface RecordingSession {
  active: boolean;
  tabId: number | null;
  steps: RecordedStep[];
}

async function readRecordingSession(): Promise<RecordingSession> {
  const { [RECORDING_SESSION_KEY]: session } = await chrome.storage.local.get(RECORDING_SESSION_KEY);
  const saved = session as Partial<RecordingSession> | undefined;
  return {
    active: saved?.active === true,
    tabId: typeof saved?.tabId === 'number' ? saved.tabId : null,
    steps: Array.isArray(saved?.steps) ? saved.steps : [],
  };
}

async function saveRecordingSession(): Promise<void> {
  await chrome.storage.local.set({
    [RECORDING_SESSION_KEY]: {
      active: recordingActive,
      tabId: recordingTabId,
      steps: recordingSteps,
    } satisfies RecordingSession,
  });
}

async function restoreRecordingSession(): Promise<void> {
  if (recordingActive) return;
  const session = await readRecordingSession();
  recordingActive = session.active;
  recordingTabId = session.tabId;
  recordingSteps = session.steps;
}

// Track navigations that happen while recording
function maybeRecordNavigation(tabId: number, url: string) {
  if (recordingActive && recordingTabId === tabId && url) {
    recordingSteps.push({ action: 'navigate', url });
    saveRecordingSession().catch(() => {});
  }
}

// ── CDP debugger state ────────────────────────────────────────────────────────
//
// One debugger session per tab (not a single global) so a task can drive more than
// one tab at once — required for multi-tab tool execution (spec 001-claude-free-extension
// FR-005) and tab-grouped parallel extraction (FR-006-008). Each attached tab keeps its
// own Page/Log/Network domain state; sessions are torn down on tab close/navigate-away/
// external detach, same lifecycle the old single-global version had, just per-tab now.

interface DebuggerSession {
  attachedAt: number;
  logNetworkEnabled: boolean;
}

const debuggerSessions = new Map<number, DebuggerSession>();

function isAttached(tabId: number): boolean {
  return debuggerSessions.has(tabId);
}

async function detachDebugger(tabId: number): Promise<void> {
  if (!debuggerSessions.has(tabId)) return;
  debuggerSessions.delete(tabId);
  try { await chrome.debugger.detach({ tabId }); } catch { /* ignore */ }
}

async function getWebTabId(windowId?: number): Promise<number> {
  // Only exclude the extension's own pages; allow chrome://newtab and other chrome:// tabs
  const isUsable = (t: chrome.tabs.Tab) =>
    !!t.id && !!t.url && !t.url.startsWith('chrome-extension://');

  if (windowId) {
    // 1. Active tab in the specific side-panel window
    const [active] = await chrome.tabs.query({ active: true, windowId });
    if (active && isUsable(active)) return active.id!;
    // 2. Any usable tab in that window (covers chrome://newtab as active tab)
    const all = await chrome.tabs.query({ windowId });
    const any = all.find(isUsable);
    if (any?.id) return any.id;
  }

  // 3. Global fallback: last focused window's active tab
  const [fallback] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (fallback && isUsable(fallback)) return fallback.id!;

  throw new Error('No browser tab found. Please open a webpage first.');
}

// Issue 5+8: enable Page domain after attach; retry on transient detach errors.
// No longer detaches other tabs first — each tab keeps its own session (T005).
// Log/Network domain enabling is layered on in T016 (enableLogNetworkDomains, below).
async function ensureDebugger(tabId: number): Promise<void> {
  if (debuggerSessions.has(tabId)) return;
  // Issue 8: retry attach — handles pages that detach mid-sequence (redirects etc.)
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await chrome.debugger.attach({ tabId }, '1.3');
      break;
    } catch (e) {
      if ((e as Error).message?.toLowerCase().includes('already attached')) break;
      if (attempt === 2) throw e;
      await new Promise(r => setTimeout(r, 500));
    }
  }
  debuggerSessions.set(tabId, { attachedAt: Date.now(), logNetworkEnabled: false });
  // Issue 5: enable Page domain so Page.captureScreenshot and Page.loadEventFired work
  try { await chrome.debugger.sendCommand({ tabId }, 'Page.enable'); } catch { /* ignore */ }
}

// Issue 8: retry CDP commands on transient detach/attach errors
async function cdp(tabId: number, method: string, params?: Record<string, unknown>): Promise<unknown> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await ensureDebugger(tabId);
      return await chrome.debugger.sendCommand({ tabId }, method, params);
    } catch (e) {
      const msg = (e as Error).message ?? '';
      const isDetach = msg.includes('detach') || msg.includes('no such') || msg.includes('No target');
      if (attempt === 1 || !isDetach) throw e;
      debuggerSessions.delete(tabId); // force re-attach next attempt
      await new Promise(r => setTimeout(r, 400));
    }
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  debuggerSessions.delete(tabId);
  consoleErrorsByTab.delete(tabId);
  networkErrorsByTab.delete(tabId);
  currentTaskOpenedTabs.delete(tabId);
  // Mirror the removal into the persisted set (no-op unless this task owned it).
  if (currentTaskId) removeTaskTab(currentTaskId, tabId).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (debuggerSessions.has(tabId) && changeInfo.status === 'loading') debuggerSessions.delete(tabId);
  if (changeInfo.url) maybeRecordNavigation(tabId, changeInfo.url);
});

chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId !== undefined) debuggerSessions.delete(source.tabId);
});

// ── Console/network error capture (T016) ────────────────────────────────────────
// Accumulated per tab since the last read_page_state call, via CDP Log/Network
// domains — not visible to a content script (cross-origin iframes, SW-initiated
// requests). Cleared each time read_page_state drains them.

interface ConsoleErrorEntry { level: 'error' | 'warning'; text: string; timestamp: number }
interface NetworkErrorEntry { url: string; status: number; method: string; timestamp: number }

const consoleErrorsByTab = new Map<number, ConsoleErrorEntry[]>();
const networkErrorsByTab = new Map<number, NetworkErrorEntry[]>();
const inflightRequests = new Map<string, { url: string; method: string }>(); // requestId → info, per debugger event stream

async function enableLogNetworkDomains(tabId: number): Promise<void> {
  const session = debuggerSessions.get(tabId);
  if (!session || session.logNetworkEnabled) return;
  try { await chrome.debugger.sendCommand({ tabId }, 'Log.enable'); } catch { /* ignore */ }
  try { await chrome.debugger.sendCommand({ tabId }, 'Network.enable'); } catch { /* ignore */ }
  session.logNetworkEnabled = true;
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source.tabId;
  if (tabId === undefined) return;

  if (method === 'Log.entryAdded') {
    const entry = (params as { entry?: { level?: string; text?: string; timestamp?: number } })?.entry;
    if (entry && (entry.level === 'error' || entry.level === 'warning')) {
      const list = consoleErrorsByTab.get(tabId) ?? [];
      list.push({ level: entry.level, text: entry.text ?? '', timestamp: entry.timestamp ?? Date.now() });
      consoleErrorsByTab.set(tabId, list.slice(-50)); // cap per-tab backlog
    }
    return;
  }

  if (method === 'Network.requestWillBeSent') {
    const p = params as { requestId?: string; request?: { url?: string; method?: string } };
    if (p.requestId) inflightRequests.set(p.requestId, { url: p.request?.url ?? '', method: p.request?.method ?? 'GET' });
    return;
  }

  if (method === 'Network.responseReceived') {
    const p = params as { requestId?: string; response?: { url?: string; status?: number } };
    const status = p.response?.status ?? 0;
    if (status >= 400) {
      const info = p.requestId ? inflightRequests.get(p.requestId) : undefined;
      const list = networkErrorsByTab.get(tabId) ?? [];
      list.push({
        url: p.response?.url ?? info?.url ?? '',
        status,
        method: info?.method ?? 'GET',
        timestamp: Date.now(),
      });
      networkErrorsByTab.set(tabId, list.slice(-50));
    }
    return;
  }

  if (method === 'Network.loadingFailed') {
    const p = params as { requestId?: string; errorText?: string };
    const info = p.requestId ? inflightRequests.get(p.requestId) : undefined;
    if (info) {
      const list = networkErrorsByTab.get(tabId) ?? [];
      list.push({ url: info.url, status: 0, method: info.method, timestamp: Date.now() });
      networkErrorsByTab.set(tabId, list.slice(-50));
    }
  }
});

function drainErrors(tabId: number): { consoleErrors: ConsoleErrorEntry[]; networkErrors: NetworkErrorEntry[] } {
  const consoleErrors = consoleErrorsByTab.get(tabId) ?? [];
  const networkErrors = networkErrorsByTab.get(tabId) ?? [];
  consoleErrorsByTab.delete(tabId);
  networkErrorsByTab.delete(tabId);
  return { consoleErrors, networkErrors };
}

/**
 * Non-destructive read of the same buffers (A6/FR-040). Filters apply to a copy,
 * so polling for a specific error never consumes the backlog the way drainErrors
 * does for read_page_state — the caller clears explicitly instead.
 */
function peekErrors(
  tabId: number,
  opts: { limit?: number; pattern?: string; onlyErrors?: boolean; urlPattern?: string } = {},
): { consoleErrors: ConsoleErrorEntry[]; networkErrors: NetworkErrorEntry[] } {
  const limit = Math.max(1, opts.limit ?? 50);
  let consoleErrors = consoleErrorsByTab.get(tabId) ?? [];
  let networkErrors = networkErrorsByTab.get(tabId) ?? [];
  if (opts.onlyErrors) {
    consoleErrors = consoleErrors.filter(e => e.level === 'error');
    networkErrors = networkErrors.filter(e => e.status === 0 || e.status >= 400);
  }
  const textPattern = opts.pattern ? compilePattern(opts.pattern) : null;
  if (textPattern) consoleErrors = consoleErrors.filter(e => textPattern.test(e.text));
  const urlPattern = opts.urlPattern ? compilePattern(opts.urlPattern) : null;
  if (urlPattern) networkErrors = networkErrors.filter(e => urlPattern.test(e.url));
  return { consoleErrors: consoleErrors.slice(-limit), networkErrors: networkErrors.slice(-limit) };
}

/** `null` for an unparseable pattern — the action branch rejects it up front, so
 * a typo'd regex is an actionable error and never a silently unfiltered list. */
function compilePattern(pattern: string): RegExp | null {
  try { return new RegExp(pattern, 'i'); } catch { return null; }
}

/** CDP hands timestamps over as epoch ms; a garbage value must not throw here. */
function isoStamp(timestamp: number): string {
  return Number.isFinite(timestamp) && timestamp > 0 && timestamp < 8.64e15
    ? new Date(timestamp).toISOString()
    : 'unknown';
}

// ── DOM settlement wait (T013) ───────────────────────────────────────────────────
// Replaces fixed setTimeout()s after click/type/navigate with an actual
// MutationObserver-based DOM-quiet check (bounded by a timeout so a page that
// never goes quiet — e.g. a live-updating dashboard — can't hang the loop).

async function waitForSettlement(tabId: number, opts?: { timeoutMs?: number; quietMs?: number }): Promise<void> {
  const timeoutMs = opts?.timeoutMs ?? 1500;
  const quietMs = opts?.quietMs ?? 200;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN' as chrome.scripting.ExecutionWorld,
      func: (quiet: number, timeout: number) => new Promise<void>((resolve) => {
        let lastMutation = Date.now();
        const observer = new MutationObserver(() => { lastMutation = Date.now(); });
        try {
          observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
        } catch { /* documentElement not ready */ }
        const start = Date.now();
        const check = () => {
          const now = Date.now();
          if (now - lastMutation >= quiet || now - start >= timeout) {
            observer.disconnect();
            resolve();
            return;
          }
          setTimeout(check, 100);
        };
        check();
      }),
      args: [quietMs, timeoutMs],
    });
  } catch {
    // Page may have navigated away mid-wait, or script injection was blocked — fall
    // back to a short fixed delay so callers still get a minimal settle window.
    await new Promise(r => setTimeout(r, 200));
  }
}

// ── Per-task tab tracking (T018) ─────────────────────────────────────────────────
// Tabs opened via manage_tabs('open') during the current agent run, so 'close' can
// refuse to close anything the task didn't create itself. Reset on AGENT_STARTED.

let currentTaskOpenedTabs = new Set<number>();
let currentTaskId: string | null = null;
let currentTaskName = 'Task';

// ── Broadcast helpers ─────────────────────────────────────────────────────────

async function broadcastToWebTabs(message: Record<string, unknown>): Promise<void> {
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
  for (const tab of tabs) {
    if (tab.id) chrome.tabs.sendMessage(tab.id, message).catch(() => {});
  }
}

// Issue 6: ensure tab is active before dispatching input events
async function activateTab(tabId: number): Promise<void> {
  try {
    await chrome.tabs.update(tabId, { active: true });
    await new Promise(r => setTimeout(r, 50));
  } catch { /* ignore if tab is gone */ }
}

// ── Key mapping ───────────────────────────────────────────────────────────────

interface KeyInfo { key: string; code: string; text?: string }

const KEY_MAP: Record<string, KeyInfo> = {
  'Return':     { key: 'Enter',      code: 'Enter',       text: '\r' },
  'Enter':      { key: 'Enter',      code: 'Enter',       text: '\r' },
  'Escape':     { key: 'Escape',     code: 'Escape' },
  'Tab':        { key: 'Tab',        code: 'Tab',         text: '\t' },
  'Backspace':  { key: 'Backspace',  code: 'Backspace' },
  'Delete':     { key: 'Delete',     code: 'Delete' },
  'ArrowUp':    { key: 'ArrowUp',    code: 'ArrowUp' },
  'ArrowDown':  { key: 'ArrowDown',  code: 'ArrowDown' },
  'ArrowLeft':  { key: 'ArrowLeft',  code: 'ArrowLeft' },
  'ArrowRight': { key: 'ArrowRight', code: 'ArrowRight' },
  'Home':       { key: 'Home',       code: 'Home' },
  'End':        { key: 'End',        code: 'End' },
  'PageUp':     { key: 'PageUp',     code: 'PageUp' },
  'PageDown':   { key: 'PageDown',   code: 'PageDown' },
  'space':      { key: ' ',          code: 'Space',       text: ' ' },
  'F1':  { key: 'F1',  code: 'F1'  }, 'F2':  { key: 'F2',  code: 'F2'  },
  'F3':  { key: 'F3',  code: 'F3'  }, 'F4':  { key: 'F4',  code: 'F4'  },
  'F5':  { key: 'F5',  code: 'F5'  }, 'F6':  { key: 'F6',  code: 'F6'  },
  'F7':  { key: 'F7',  code: 'F7'  }, 'F8':  { key: 'F8',  code: 'F8'  },
  'F9':  { key: 'F9',  code: 'F9'  }, 'F10': { key: 'F10', code: 'F10' },
  'F11': { key: 'F11', code: 'F11' }, 'F12': { key: 'F12', code: 'F12' },
};

  // ── Computer use action types ─────────────────────────────────────────────────
// ComputerAction / ComputerToolResult are imported from ./lib/types — the local
// duplicates that used to live here drifted from the canonical declarations (D12).

// ── Research actions (no tab needed) ─────────────────────────────────────────
// web_search / web_fetch / discover_site / sitemap_urls run in the service worker
// and never touch the user's tabs — so the agent can research BEFORE navigating,
// and never trips a bot wall by blindly navigating to guessed deep URLs.

const RESEARCH_ACTIONS = new Set(['web_search', 'web_fetch', 'discover_site', 'sitemap_urls']);

async function handleResearchAction(action: ComputerAction): Promise<ComputerToolResult[]> {
  switch (action.action) {
    case 'web_search': {
      const query = (action.query ?? '').trim();
      if (!query) return [{ type: 'text', text: 'Error: query required for web_search' }];
      try {
        const results = await searchWeb(query);
        const lines = [`Search results for "${query}":`];
        for (let i = 0; i < results.length; i++) {
          lines.push(`${i + 1}. ${results[i].title} — ${results[i].url}`);
          if (results[i].snippet) lines.push(`   ${results[i].snippet}`);
        }
        return [{ type: 'text', text: lines.join('\n') }];
      } catch (e) {
        return [{ type: 'text', text: `Search error: ${(e as Error).message}` }];
      }
    }

    case 'web_fetch': {
      const url = (action.url ?? '').trim();
      if (!url) return [{ type: 'text', text: 'Error: url required for web_fetch' }];
      try {
        const page = await fetchPageAsText(url, action.max_chars ?? 20000);
        return [{ type: 'text', text: `Fetched "${page.title}" (${page.url})\n${page.text}` }];
      } catch (e) {
        return [{ type: 'text', text: `web_fetch error: ${(e as Error).message}` }];
      }
    }

    case 'discover_site': {
      const domain = (action.domain ?? '').trim();
      if (!domain) return [{ type: 'text', text: 'Error: domain required for discover_site' }];
      try {
        const site = await discoverSite(domain);
        return [{ type: 'text', text: `[${summarizeDiscoveredSite(site)}]\n${formatDiscoveredSite(site)}` }];
      } catch (e) {
        return [{ type: 'text', text: `discover_site error: ${(e as Error).message}` }];
      }
    }

    case 'sitemap_urls': {
      const domain = (action.domain ?? '').trim();
      if (!domain) return [{ type: 'text', text: 'Error: domain required for sitemap_urls' }];
      const urls = await fetchSitemapUrls(domain);
      if (!urls.length) return [{ type: 'text', text: `No sitemap found for ${domain}.` }];
      const cap = Math.min(urls.length, 100);
      return [{ type: 'text', text: `Sitemap URLs for ${domain} (${urls.length} total):\n${urls.slice(0, cap).join('\n')}${urls.length > cap ? `\n… ${urls.length - cap} more` : ''}` }];
    }

    default:
      return [{ type: 'text', text: `Unknown research action: ${action.action}` }];
  }
}

// ── Saved-prompt actions (no tab needed) ─────────────────────────────────────
// FR-049: an MCP client can see the user's saved prompts and ask for one to run.
// Running it means handing the prompt to the side panel's agent loop — the service
// worker has no loop of its own — so this returns "queued"/"started", not an answer.

const SHORTCUT_ACTIONS = new Set(['list_shortcuts', 'run_shortcut']);

async function handleShortcutAction(action: ComputerAction): Promise<ComputerToolResult[]> {
  const shortcuts = await listShortcuts();

  if (action.action === 'list_shortcuts') {
    const list = shortcuts.map(s => ({ id: s.id, name: s.name, category: s.category ?? null, prompt: s.prompt }));
    return [{ type: 'text', text: JSON.stringify({ shortcuts: list, count: list.length }, null, 2) }];
  }

  const wanted = (action.name ?? action.shortcut_id ?? '').trim();
  if (!wanted) {
    return [{ type: 'text', text: 'Error: name or shortcut_id required for run_shortcut. Call list_shortcuts first.' }];
  }
  const shortcut = shortcuts.find(s => s.id === wanted) ?? resolveShortcut(shortcuts, wanted);
  if (!shortcut) {
    const names = shortcuts.map(s => s.name).join(', ') || '(none saved)';
    return [{ type: 'text', text: `Error: no saved prompt matches "${wanted}". Available: ${names}` }];
  }

  const outcome = await dispatchPrompt({ prompt: shortcut.prompt, source: 'shortcut', label: shortcut.name });
  return [{ type: 'text', text: JSON.stringify({
    ran: shortcut.name,
    status: outcome,
    note: outcome === 'delivered'
      ? 'The side panel is running it now; its answer appears there, not here.'
      : 'No side panel was free to take it — it runs the next time one opens.',
  }) }];
}

// ── Visual indicator gating (A4) ──────────────────────────────────────────────
// The glow border, stop button and phantom cursor live in the page's DOM, so they
// land in every screenshot and can sit on top of a click target. Hide them 50 ms
// before a pixel-affecting action and restore them ~100 ms after (FR-013/FR-014),
// keyed on a sequence number so a later hide is never undone by an earlier
// action's restore. Research actions never touch a page, so they never gate.

const PIXEL_AFFECTING_ACTIONS = new Set([
  'screenshot', 'read_page_state',
  'left_click', 'right_click', 'double_click', 'middle_click', 'click_element',
  'left_click_drag', 'key',
]);

let indicatorHideSeq = 0;

async function hideIndicatorForAction(tabId: number): Promise<number> {
  const seq = ++indicatorHideSeq;
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'HIDE_FOR_TOOL_USE' });
  } catch { /* no content script on this tab — nothing to hide */ }
  await new Promise(r => setTimeout(r, 50));
  return seq;
}

function restoreIndicatorAfterAction(tabId: number, seq: number): void {
  setTimeout(() => {
    if (seq !== indicatorHideSeq) return; // a newer action hid it again — leave it hidden
    chrome.tabs.sendMessage(tabId, { type: 'SHOW_AFTER_TOOL_USE' }).catch(() => {});
  }, 100);
}

// ── File upload (B5 / FR-041) ─────────────────────────────────────────────────
// CDP's DOM.setFileInputFiles is the primary path: it hands the input real files
// without ever opening the native picker. It only takes absolute local paths, so
// data:/blob:/http entries keep the in-page DataTransfer path, which also covers
// the case where the debugger can't attach at all (risk R6).

const UPLOAD_MAX_BYTES = 50 * 1024 * 1024;

/** A8 upload taxonomy — a code the caller can branch on, plus actionable prose. */
interface UploadFailure {
  error: 'no_file_input' | 'file_too_large' | 'unsupported_type' | 'cdp_unavailable';
  message: string;
}

/** Marks the target file input with a temp attribute so CDP's Runtime.evaluate
 * resolves the very same element, and reports what that input accepts. */
async function tagFileInput(
  tabId: number,
  attr: string,
  refId?: string,
  selector?: string,
): Promise<{ accept: string; multiple: boolean } | UploadFailure> {
  const res = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN' as chrome.scripting.ExecutionWorld,
    func: (a: string, ref: string, sel: string) => {
      const map = (window as unknown as Record<string, unknown>).__claudeElementMap as Record<string, WeakRef<Element>> | undefined;
      const el = ref ? (map?.[ref]?.deref() ?? null) : sel ? document.querySelector(sel) : document.querySelector('input[type="file"]');
      if (!el) return { missing: true, tag: '' };
      const input = el as HTMLInputElement;
      if (input.tagName !== 'INPUT' || input.type !== 'file') {
        return { missing: false, tag: `<${el.tagName.toLowerCase()} type="${input.type ?? ''}">` };
      }
      input.setAttribute(a, '1');
      return { ok: true, accept: input.accept ?? '', multiple: input.multiple === true };
    },
    args: [attr, refId ?? '', selector ?? ''],
  });
  const r = res[0]?.result as { ok?: boolean; missing?: boolean; tag?: string; accept?: string; multiple?: boolean } | null;
  if (!r) return { error: 'no_file_input', message: NO_INJECTION_RESULT };
  if (!r.ok) {
    return {
      error: 'no_file_input',
      message: r.missing
        ? 'No file input found. Call read_page first and pass ref_id (or selector) for the upload control — do not click the input, that opens the native picker.'
        : `Element is not a file input. Found: ${r.tag}`,
    };
  }
  return { accept: r.accept ?? '', multiple: r.multiple === true };
}

function untagFileInput(tabId: number, attr: string): void {
  chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN' as chrome.scripting.ExecutionWorld,
    func: (a: string) => { document.querySelector(`[${a}="1"]`)?.removeAttribute(a); },
    args: [attr],
  }).catch(() => { /* tab navigated — the attribute went with it */ });
}

/** Primary path: resolve the tagged input to a CDP objectId and set its files
 * directly. No native picker, no synthetic events needed. */
async function setFileInputFilesViaCdp(tabId: number, attr: string, paths: string[]): Promise<UploadFailure | null> {
  try {
    const evaluated = await cdp(tabId, 'Runtime.evaluate', {
      expression: `document.querySelector('[${attr}="1"]')`,
      returnByValue: false,
    }) as { result?: { objectId?: string } } | undefined;
    const objectId = evaluated?.result?.objectId;
    if (!objectId) return { error: 'cdp_unavailable', message: 'Could not resolve the file input over CDP — the page may have navigated mid-upload.' };
    await cdp(tabId, 'DOM.enable');
    try {
      await cdp(tabId, 'DOM.setFileInputFiles', { files: paths, objectId });
    } finally {
      await cdp(tabId, 'DOM.disable').catch(() => { /* session already gone */ });
    }
    return null;
  } catch (e) {
    return { error: 'cdp_unavailable', message: `CDP upload failed — ${(e as Error).message}. Absolute local paths are required for this path; send data URLs to use the in-page fallback.` };
  }
}

/** Fallback path (FR-041): build File objects inside the page and assign them via
 * DataTransfer. The only option for data:/blob: entries, which the path-based CDP
 * API cannot take, and the safety net when the debugger is unavailable. */
async function uploadViaDataTransfer(
  tabId: number,
  attr: string,
  urls: string[],
  accept: string,
): Promise<{ ok: true; count: number; fileInput: string } | UploadFailure> {
  const res = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN' as chrome.scripting.ExecutionWorld,
    func: async (a: string, dataUrls: string[], acceptAttr: string, cap: number) => {
      const input = document.querySelector(`[${a}="1"]`) as HTMLInputElement | null;
      if (!input) return { error: 'no_file_input', message: 'The file input disappeared before the upload started.' };
      const allowed = acceptAttr.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      const dt = new DataTransfer();
      for (const url of dataUrls) {
        let blob: Blob;
        try {
          blob = await (await fetch(url)).blob();
        } catch (e) {
          return { error: 'unsupported_type', message: `Could not read "${url.slice(0, 40)}…" — ${(e as Error).message}` };
        }
        if (blob.size > cap) {
          return { error: 'file_too_large', message: `File is ${Math.ceil(blob.size / 1048576)} MB; the limit is ${Math.round(cap / 1048576)} MB.` };
        }
        const ext = (blob.type.split('/')[1] ?? 'jpg').split(';')[0] || 'jpg';
        const matches = (p: string) => p === '*/*'
          || (p.endsWith('/*') ? blob.type.startsWith(p.slice(0, -1)) : p.startsWith('.') ? p === `.${ext}` : p === blob.type);
        if (allowed.length && !allowed.some(matches)) {
          return { error: 'unsupported_type', message: `This input accepts "${acceptAttr}" but the file is ${blob.type || 'of unknown type'}.` };
        }
        dt.items.add(new File([blob], `upload_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.${ext}`, { type: blob.type }));
      }
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return { ok: true, count: dt.files.length, fileInput: input.name || input.id };
    },
    args: [attr, urls, accept, UPLOAD_MAX_BYTES],
  });
  const r = res[0]?.result as ({ ok: true; count: number; fileInput: string } | UploadFailure) | null;
  return r ?? { error: 'no_file_input', message: NO_INJECTION_RESULT };
}

// ── Computer use handler ──────────────────────────────────────────────────────

/** Where a computer-tool call came from. MCP-originated calls park the tabs they
 * open in the separate `Claude (MCP)` group rather than the panel's group (B7). */
type ActionOrigin = 'panel' | 'mcp';

/** Appends the single trailing `tabContext` block every non-research result
 * carries (AD-1 / FR-002). Purely additive — the branch's own blocks pass through
 * untouched, and failing to build the echo never fails the tool call. */
async function withTabContext(
  results: ComputerToolResult[],
  ctx: { requestedTabId?: number; executedOnTabId: number | null; windowId?: number; note?: string },
): Promise<ComputerToolResult[]> {
  try {
    const tabContext = await buildTabContext({ ...ctx, groupConfinement: groupConfinementEnabled, isTracked: isExtensionTrackedGroup });
    return [...results, { type: 'text', text: JSON.stringify({ tabContext }) }];
  } catch {
    return results;
  }
}

/** Mirrors the resolved tab into the running task's journal (FR-008) so a
 * service-worker restart resumes against the tab the task was last acting on.
 * Fire-and-forget — a journal miss must never fail the tool call. */
function journalActiveTab(tabId: number): void {
  const taskId = currentTaskId;
  if (!taskId) return;
  void readJournal(taskId).then(journal => {
    if (!journal || journal.status !== 'in_progress' || journal.activeTabId === tabId) return;
    return writeJournal({ ...journal, activeTabId: tabId });
  }).catch(() => {});
}

/** MAIN-world injection came back with no result — the injected function threw,
 * the tab navigated mid-call, or the page refuses injection. Reported as an
 * actionable error instead of the old `Viewport: undefinedxundefined` line (A6). */
const NO_INJECTION_RESULT = 'Error: could not read the page — the injected script returned no result (the tab may have navigated, or the page blocks script injection). Retry once the page has finished loading.';

/**
 * captureVisibleTab first, CDP `Page.captureScreenshot` with no clip second — that
 * ordering is the v3.9.6 blank-screenshot fix and must not be inverted. screenshot.ts
 * walks the JPEG quality ladder until the payload fits the base64 budget, so an
 * oversized image is never handed to the API (A3 / FR-009…FR-012).
 */
async function captureTabScreenshot(tabId: number): Promise<BudgetedCapture> {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  return captureBudgeted({
    captureVisibleTab: async (quality) => {
      if (tab?.windowId === undefined) return null;
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: toChromeQuality(quality) });
      const data = dataUrl.split(',')[1] ?? '';
      // Tiny/empty payload means the compositor handed back a blank frame
      return data.length < MIN_USABLE_BASE64_CHARS ? null : data;
    },
    cdpCapture: async (quality) => {
      const cdpShot = await cdp(tabId, 'Page.captureScreenshot', {
        format: 'jpeg',
        quality: toChromeQuality(quality),
        captureBeyondViewport: false,
      }) as { data?: string };
      return cdpShot?.data ?? null;
    },
  });
}

async function handleComputerUse(action: ComputerAction, windowId?: number, origin: ActionOrigin = 'panel'): Promise<ComputerToolResult[]> {
  if (RESEARCH_ACTIONS.has(action.action)) {
    return handleResearchAction(action);
  }
  if (SHORTCUT_ACTIONS.has(action.action)) {
    return handleShortcutAction(action);
  }

  // Explicit target first, then the target window's active tab, then getWebTabId —
  // which is left untouched, so an action with no target resolves exactly as it
  // did before (AD-2 / FR-006). A rejected target is reported in `note`, never
  // silently swapped (FR-007).
  const { tabId, note } = await getEffectiveTabId(
    action.target_tab_id,
    action.target_window_id ?? windowId,
    { fallback: getWebTabId },
  );
  const ctx = { requestedTabId: action.target_tab_id, executedOnTabId: tabId, windowId: action.target_window_id ?? windowId, note };
  journalActiveTab(tabId);

  // Group confinement: when the extension group exists, the computer tool only
  // acts on tabs inside it — the agent never touches (or even observes) tabs
  // outside the group.
  if (groupConfinementEnabled && getExtensionGroupId() !== undefined) {
    if (!(await isTabInTrackedGroup(tabId))) {
      return withTabContext([{ type: 'text', text: 'Confinement: the active tab is outside the Claude Free group. The extension only works inside its tab group — select a tab in the group first.' }], ctx);
    }
  }

  const hideSeq = PIXEL_AFFECTING_ACTIONS.has(action.action) ? await hideIndicatorForAction(tabId) : null;
  try {
    return await withTabContext(await dispatchComputerAction(action, tabId, origin), ctx);
  } finally {
    if (hideSeq !== null) restoreIndicatorAfterAction(tabId, hideSeq);
  }
}

async function dispatchComputerAction(action: ComputerAction, tabId: number, origin: ActionOrigin): Promise<ComputerToolResult[]> {
  switch (action.action) {

    case 'screenshot': {
      const mediaType = 'image/jpeg';
      // Wait a frame so post-scroll paints settle
      await new Promise(r => setTimeout(r, 120));
      const shot = await captureTabScreenshot(tabId);
      if (!shot.ok) return [{ type: 'text', text: `Screenshot failed — ${shot.error}` }];
      return [
        { type: 'image', source: { type: 'base64', media_type: mediaType, data: shot.data } },
        { type: 'text', text: `Screenshot: quality ${shot.quality}, ${shot.data.length} base64 bytes, via ${shot.via}` },
      ];
    }

    case 'navigate': {
      const raw = action.url ?? '';
      const url = raw.startsWith('http') ? raw : `https://${raw}`;
      if (isAttached(tabId)) await detachDebugger(tabId);
      await chrome.tabs.update(tabId, { url });

      // Issue 7 / T012: wait for DOMContentReady (tab status 'complete') instead of a fixed sleep
      await new Promise<void>(resolve => {
        const MAX_WAIT = 8000;
        const timer = setTimeout(resolve, MAX_WAIT);
        const listener = (updatedId: number, info: chrome.tabs.TabChangeInfo) => {
          if (updatedId === tabId && info.status === 'complete') {
            clearTimeout(timer);
            chrome.tabs.onUpdated.removeListener(listener);
            resolve();
          }
        };
        chrome.tabs.onUpdated.addListener(listener);
      });
      // T013: DOM-mutation settlement instead of a fixed extra sleep, so JS-framework
      // hydration gets exactly as long as it actually needs (bounded by the timeout).
      await waitForSettlement(tabId);
      return [{ type: 'text', text: `Navigated to ${url}` }];
    }

    case 'left_click': {
      await activateTab(tabId); // Issue 6
      const [x, y] = action.coordinate ?? [0, 0];
      await broadcastToWebTabs({ type: 'UPDATE_PHANTOM_CURSOR', x, y });
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved',    x, y, button: 'none',  modifiers: 0 });
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed',  x, y, button: 'left',  clickCount: 1, modifiers: 0 });
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left',  clickCount: 1, modifiers: 0 });
      // Issue 12 / T013: DOM-mutation settlement instead of a fixed sleep
      await waitForSettlement(tabId);
      return [{ type: 'text', text: `Left-clicked at (${x}, ${y})` }];
    }

    case 'double_click': {
      await activateTab(tabId); // Issue 6
      const [x, y] = action.coordinate ?? [0, 0];
      await broadcastToWebTabs({ type: 'UPDATE_PHANTOM_CURSOR', x, y });
      for (const clickCount of [1, 2]) {
        await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed',  x, y, button: 'left', clickCount, modifiers: 0 });
        await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount, modifiers: 0 });
      }
      return [{ type: 'text', text: `Double-clicked at (${x}, ${y})` }];
    }

    case 'right_click': {
      await activateTab(tabId); // Issue 6
      const [x, y] = action.coordinate ?? [0, 0];
      await broadcastToWebTabs({ type: 'UPDATE_PHANTOM_CURSOR', x, y });
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed',  x, y, button: 'right', clickCount: 1, modifiers: 0 });
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'right', clickCount: 1, modifiers: 0 });
      return [{ type: 'text', text: `Right-clicked at (${x}, ${y})` }];
    }

    case 'middle_click': {
      await activateTab(tabId); // Issue 6
      const [x, y] = action.coordinate ?? [0, 0];
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed',  x, y, button: 'middle', clickCount: 1, modifiers: 0 });
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'middle', clickCount: 1, modifiers: 0 });
      return [{ type: 'text', text: `Middle-clicked at (${x}, ${y})` }];
    }

    case 'type': {
      await activateTab(tabId); // Issue 6
      await cdp(tabId, 'Input.insertText', { text: action.text ?? '' });
      return [{ type: 'text', text: `Typed: "${action.text}"` }];
    }

    case 'type_text': {
      // T014: unlike 'type' (types into whatever already has focus), this focuses a
      // specific element by ref-id/selector first, then types, with optional submit.
      await activateTab(tabId);
      const selector = action.selector ?? action.ref_id ?? '';
      const focusResult = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN' as chrome.scripting.ExecutionWorld,
        func: (id: string) => {
          const map = (window as unknown as Record<string, unknown>).__claudeElementMap as Record<string, WeakRef<Element>> | undefined;
          if (!map?.[id]) return { error: `Element ${id} not found. Call read_page_state first.` };
          const el = map[id].deref();
          if (!el) return { error: `Element ${id} no longer in DOM.` };
          (el as HTMLElement).focus?.();
          return { ok: true };
        },
        args: [selector],
      });
      const focusRes = focusResult[0]?.result as { ok?: boolean; error?: string } | null;
      if (focusRes?.error) return [{ type: 'text', text: `Error: ${focusRes.error}` }];

      await cdp(tabId, 'Input.insertText', { text: action.text ?? '' });
      if (action.submit) {
        const info = KEY_MAP['Return'];
        await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyDown', key: info.key, code: info.code, text: info.text });
        await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', key: info.key, code: info.code });
      }
      await waitForSettlement(tabId);
      return [{ type: 'text', text: `Typed "${action.text}" into ${selector}${action.submit ? ' and pressed Enter' : ''}` }];
    }

    case 'key': {
      await activateTab(tabId); // Issue 6
      const keyStr = action.text ?? '';
      const isCtrl  = /ctrl\+/i.test(keyStr);
      const isShift = /shift\+/i.test(keyStr);
      const isAlt   = /alt\+/i.test(keyStr);
      const isMeta  = /meta\+|cmd\+/i.test(keyStr);
      const base = keyStr.replace(/ctrl\+|shift\+|alt\+|meta\+|cmd\+/gi, '');
      const info: KeyInfo = KEY_MAP[base] ?? {
        key: base,
        code: base.length === 1 ? `Key${base.toUpperCase()}` : base,
        text: base.length === 1 ? base : undefined,
      };
      const modifiers = (isAlt ? 1 : 0) | (isCtrl ? 2 : 0) | (isMeta ? 4 : 0) | (isShift ? 8 : 0);
      await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyDown', key: info.key, code: info.code, modifiers, text: info.text });
      await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp',   key: info.key, code: info.code, modifiers });
      // Issue 12: after Enter/Return give the page time to submit forms or trigger navigation
      if (base === 'Return' || base === 'Enter') {
        await new Promise(r => setTimeout(r, 800));
      }
      return [{ type: 'text', text: `Pressed key: ${keyStr}` }];
    }

    case 'scroll': {
      const [x, y] = action.coordinate ?? [640, 400];
      const delta = (action.num_clicks ?? 3) * 100;
      const deltaY = action.direction === 'up' ? -delta : action.direction === 'down' ? delta : 0;
      const deltaX = action.direction === 'left' ? -delta : action.direction === 'right' ? delta : 0;
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY, modifiers: 0 });
      await waitForSettlement(tabId);
      return [{ type: 'text', text: `Scrolled ${action.direction}` }];
    }

    // ── Batch ad-uploading actions ──────────────────────────────────────
    case 'collect_all_fields': {
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN' as chrome.scripting.ExecutionWorld,
        func: () => {
          const fields: Array<Record<string, unknown>> = [];
          const els = document.querySelectorAll('input, textarea, select, [contenteditable="true"]');
          els.forEach((el, idx) => {
            const inp = el as HTMLInputElement;
            if (inp.type === 'hidden' || inp.type === 'submit' || inp.type === 'button') return;
            const label = (document.querySelector(`label[for="${inp.id}"]`)?.textContent || inp.placeholder || inp.name || `field_${idx}`).trim().slice(0, 80);
            const rect = el.getBoundingClientRect();
            fields.push({ index: idx, name: inp.name || inp.id || `field_${idx}`, label, type: inp.type || el.tagName.toLowerCase(), selector: inp.id ? `#${inp.id}` : `[name="${inp.name}"]`, required: inp.required, value: inp.value || '', visible: rect.width > 0 && rect.height > 0, x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) });
          });
          // Also capture file inputs separately
          const fileInputs = document.querySelectorAll('input[type="file"]');
          const files: Array<Record<string, unknown>> = [];
          fileInputs.forEach((el) => { const inp = el as HTMLInputElement; files.push({ name: inp.name || inp.id, selector: inp.id ? `#${inp.id}` : `input[type="file"]`, accept: inp.accept || '' }); });
          // Full page text for verification
          const pageText = (document.body?.innerText || '').slice(0, 8000);
          return { fields, fileInputs: files, pageText, url: location.href, title: document.title };
        },
      });
      const data = results[0]?.result as { fields: unknown[]; fileInputs: unknown[]; pageText: string; url: string; title: string } | null;
      return [{ type: 'text', text: JSON.stringify(data, null, 2) }];
    }

    case 'fill_form_batch': {
      const values = (action.field_values || action.prefill_data || {}) as Record<string, string>;
      if (!Object.keys(values).length) return [{ type: 'text', text: 'Error: field_values or prefill_data required' }];
      const res = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN' as chrome.scripting.ExecutionWorld,
        func: (vals: Record<string, string>) => {
          const filled: string[] = []; const failed: string[] = [];
          const norm = (s: string) => s.toLowerCase().replace(/[\s_:*]+/g, '');

          const isControl = (el: Element | null): el is HTMLElement => {
            if (!el) return false;
            const tag = el.tagName.toLowerCase();
            return tag === 'input' || tag === 'textarea' || tag === 'select'
              || (el as HTMLElement).isContentEditable === true;
          };
          const q = (sel: string): HTMLElement | null => {
            try { return document.querySelector(sel) as HTMLElement | null; } catch { return null; }
          };

          const resolve = (key: string): HTMLElement | null => {
            const bare = key.replace(/^#/, '');
            const byId = document.getElementById(bare);
            if (isControl(byId)) return byId;
            const byName = q(`[name="${CSS.escape(bare)}"]`);
            if (isControl(byName)) return byName;
            // Only trust a raw CSS selector if it resolves to a real form control —
            // a bare key like "title" otherwise matched <title> in <head>.
            const bySel = q(key);
            if (isControl(bySel)) return bySel;
            const target = norm(bare);
            const controls = [...document.querySelectorAll('input, textarea, select, [contenteditable="true"]')] as HTMLElement[];
            return controls.find(el => {
              const inp = el as HTMLInputElement;
              if (inp.type === 'hidden' || inp.type === 'submit' || inp.type === 'button') return false;
              const labelEl = inp.id ? document.querySelector(`label[for="${CSS.escape(inp.id)}"]`) : null;
              const label = `${labelEl?.textContent || ''} ${inp.placeholder || ''} ${el.getAttribute('aria-label') || ''} ${inp.name || ''} ${inp.id || ''}`;
              return norm(label).includes(target);
            }) ?? null;
          };

          // React/Vue keep their own copy of the value: assigning el.value directly
          // bypasses their setter, so the framework re-renders the old value and the
          // site submits an empty field. Go through the native prototype setter.
          const setValue = (el: HTMLElement, val: string) => {
            const proto = el instanceof HTMLTextAreaElement
              ? HTMLTextAreaElement.prototype
              : el instanceof HTMLSelectElement
                ? HTMLSelectElement.prototype
                : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) setter.call(el, val);
            else (el as HTMLInputElement).value = val;
          };

          for (const [key, val] of Object.entries(vals)) {
            const el = resolve(key);
            if (!el) { failed.push(key); continue; }
            el.scrollIntoView({ block: 'center' });
            (el as HTMLInputElement).focus?.();
            const tag = el.tagName.toLowerCase();
            const type = (el as HTMLInputElement).type;
            if (el.isContentEditable) {
              el.textContent = val;
            } else if (type === 'checkbox' || type === 'radio') {
              (el as HTMLInputElement).checked = val === 'true' || val === '1' || val === 'on';
            } else if (tag === 'select') {
              const opts = [...(el as HTMLSelectElement).options];
              const match = opts.find(o => o.value === val) ?? opts.find(o => norm(o.textContent || '') === norm(val)) ?? opts.find(o => norm(o.textContent || '').includes(norm(val)));
              if (match) (el as HTMLSelectElement).value = match.value;
              else { failed.push(key); continue; }
            } else {
              setValue(el, val);
            }
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
            (el as HTMLInputElement).blur?.();
            filled.push(key);
          }
          // Return verification: all field values + page text snapshot
          const allFields: Record<string, string> = {};
          document.querySelectorAll('input, textarea, select').forEach((e) => { const inp = e as HTMLInputElement; const k = inp.name || inp.id || ''; if (k) allFields[k] = inp.value || ''; });
          return { filled, failed, allFields, pageText: (document.body?.innerText || '').slice(0, 4000) };
        },
        args: [values],
      });
      await waitForSettlement(tabId);
      return [{ type: 'text', text: JSON.stringify(res[0]?.result ?? {}, null, 2) }];
    }

    case 'upload_media': {
      const files = (action.media_files || []) as string[];
      if (!files.length) return [{ type: 'text', text: 'Error: media_files required (absolute local paths for the CDP path, or data URLs for the in-page fallback)' }];
      const attr = `data-claude-upload-${Date.now()}`;
      const target = await tagFileInput(tabId, attr, action.ref_id, action.selector);
      if ('error' in target) return [{ type: 'text', text: JSON.stringify(target, null, 2) }];
      try {
        const paths = files.filter(f => !/^(data:|blob:|https?:)/i.test(f));
        if (paths.length && paths.length !== files.length) {
          return [{ type: 'text', text: JSON.stringify({ error: 'unsupported_type', message: 'media_files mixes local paths with data/blob URLs — send one kind per call.' } satisfies UploadFailure, null, 2) }];
        }
        if (paths.length) {
          const failure = await setFileInputFilesViaCdp(tabId, attr, paths);
          if (failure) return [{ type: 'text', text: JSON.stringify(failure, null, 2) }];
          await waitForSettlement(tabId);
          return [{ type: 'text', text: JSON.stringify({ ok: true, count: paths.length, via: 'cdp' }, null, 2) }];
        }
        const result = await uploadViaDataTransfer(tabId, attr, files, target.accept);
        await waitForSettlement(tabId);
        return [{ type: 'text', text: JSON.stringify('error' in result ? result : { ...result, via: 'data_transfer' }, null, 2) }];
      } finally {
        untagFileInput(tabId, attr);
      }
    }

    case 'validate_form': {
      const rules = (action.validation_rules || []) as Array<{ field_name: string; rule: string; param?: number }>;
      const vRes = await chrome.scripting.executeScript({
        target: { tabId },
        func: (r: Array<{ field_name: string; rule: string; param?: number }>) => {
          const results: Array<Record<string, unknown>> = [];
          const pageText = (document.body?.innerText || '').slice(0, 4000);
          // Collect all current values
          const values: Record<string, string> = {};
          document.querySelectorAll('input, textarea, select').forEach((e) => { const inp = e as HTMLInputElement; const k = inp.name || inp.id || ''; if (k) values[k] = inp.value || ''; });
          if (!r.length) {
            // Auto-validate: check required fields + collect page text for LLM verification
            const required = [...document.querySelectorAll('[required]')].map((e) => { const inp = e as HTMLInputElement; return { name: inp.name || inp.id, value: inp.value || '', valid: !!inp.value }; });
            return { values, required, pageText, url: location.href };
          }
          for (const rule of r) {
            const val = values[rule.field_name] || '';
            let pass = false;
            if (rule.rule === 'not_empty') pass = val.trim().length > 0;
            else if (rule.rule === 'email') pass = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val);
            else if (rule.rule === 'number') pass = !isNaN(Number(val)) && val !== '';
            else if (rule.rule === 'min_length') pass = val.length >= (rule.param ?? 0);
            results.push({ field: rule.field_name, rule: rule.rule, value: val.slice(0, 100), pass });
          }
          return { checks: results, values, pageText };
        },
        args: [rules],
      });
      return [{ type: 'text', text: JSON.stringify(vRes[0]?.result ?? {}, null, 2) }];
    }

    case 'auto_submit': {
      const sRes = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN' as chrome.scripting.ExecutionWorld,
        func: () => {
          // `button:has-text(...)` is a Playwright pseudo-class, not CSS —
          // querySelector threw SyntaxError and auto_submit never worked.
          const labelRe = /publish|post ad|post|submit|create|list|save|continue|next|send/i;
          const btn = (document.querySelector('button[type="submit"], input[type="submit"], [role="button"][aria-label*="submit" i]') as HTMLElement | null)
            || ([...document.querySelectorAll('button, [role="button"], input[type="button"], a[href="#"]')]
                  .find(b => {
                    const el = b as HTMLElement;
                    const rect = el.getBoundingClientRect();
                    if (rect.width === 0 || rect.height === 0) return false;
                    if ((el as HTMLButtonElement).disabled) return false;
                    const label = `${el.textContent || ''} ${el.getAttribute('aria-label') || ''} ${(el as HTMLInputElement).value || ''}`;
                    return labelRe.test(label);
                  }) as HTMLElement | undefined);
          if (btn) { btn.click(); return { clicked: btn.textContent?.trim().slice(0,40) || btn.getAttribute('aria-label') || btn.tagName, method: 'click' }; }
          const form = document.querySelector('form') as HTMLFormElement | null;
          if (form) { form.requestSubmit ? form.requestSubmit() : form.submit(); return { clicked: 'form.submit', method: 'form' }; }
          return { error: 'No submit button or form found' };
        },
      });
      await waitForSettlement(tabId);
      // Verify submission via page text + URL change
      const verify = await chrome.scripting.executeScript({ target: { tabId }, func: () => ({ url: location.href, title: document.title, pageText: (document.body?.innerText || '').slice(0, 3000) }) });
      return [{ type: 'text', text: JSON.stringify({ submit: sRes[0]?.result, verify: verify[0]?.result }, null, 2) }];
    }

    case 'left_click_drag': {
      await activateTab(tabId); // Issue 6
      const [sx, sy] = action.start_coordinate ?? [0, 0];
      const [ex, ey] = action.coordinate ?? [0, 0];
      await broadcastToWebTabs({ type: 'UPDATE_PHANTOM_CURSOR', x: sx, y: sy });
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: sx, y: sy, button: 'left', clickCount: 1, modifiers: 0 });
      const steps = 10;
      for (let i = 1; i <= steps; i++) {
        const x = Math.round(sx + (ex - sx) * i / steps);
        const y = Math.round(sy + (ey - sy) * i / steps);
        await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', modifiers: 0 });
        await broadcastToWebTabs({ type: 'UPDATE_PHANTOM_CURSOR', x, y });
        await new Promise(r => setTimeout(r, 20));
      }
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: ex, y: ey, button: 'left', clickCount: 1, modifiers: 0 });
      return [{ type: 'text', text: `Dragged from (${sx},${sy}) to (${ex},${ey})` }];
    }

    case 'read_page': {
      const filter = action.filter ?? 'interactive';
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN' as chrome.scripting.ExecutionWorld,
        func: (f: string, d: number) => {
          const fn = (window as unknown as Record<string, unknown>).__generateAccessibilityTree;
          if (typeof fn !== 'function') {
            return { error: 'Accessibility tree not ready. Try again after the page finishes loading.', pageContent: '', viewport: { width: window.innerWidth, height: window.innerHeight } };
          }
          return (fn as (f: string, d: number, c: number, r: undefined) => unknown)(f, d, 50000, undefined);
        },
        args: [filter, action.depth ?? 15],
      });
      const result = results[0]?.result as { pageContent?: string; viewport?: { width: number; height: number }; error?: string } | null;
      if (!result) return [{ type: 'text', text: NO_INJECTION_RESULT }];
      if (result.error) return [{ type: 'text', text: `Error: ${result.error}` }];
      return [{ type: 'text', text: `Viewport: ${result.viewport?.width ?? 0}x${result.viewport?.height ?? 0}\n${result.pageContent ?? ''}` }];
    }

    case 'get_page_text': {
      // Claude-style "get_page_text": read long pages as plain text instead of
      // scrolling through them. Runs in the isolated world (safe; no page globals).
      const maxChars = action.max_chars ?? 40000;
      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId },
          func: () => {
            const max = 50000;
            let text = '';
            try {
              const clone = document.body ? (document.body.cloneNode(true) as HTMLElement) : null;
              if (clone) {
                clone.querySelectorAll('script,style,noscript,svg,canvas,iframe,audio,video,template,[hidden]').forEach((el: Element) => el.remove());
                text = (clone.innerText ?? '').replace(/\n{3,}/g, '\n\n').trim();
              }
            } catch { /* fall through */ }
            if (text.length > max) text = text.slice(0, max) + '\n…[truncated]';
            return { title: document.title ?? '', url: window.location.href ?? '', text };
          },
        });
        const page = results[0]?.result as ({ title: string; url: string; text: string }) | null;
        if (!page) return [{ type: 'text', text: 'Error: could not extract page text.' }];
        const capped = page.text.slice(0, maxChars) + (page.text.length > maxChars ? '\n…[truncated by max_chars]' : '');
        return [{ type: 'text', text: `Page text: "${capped}"` }];
      } catch (e) {
        return [{ type: 'text', text: `get_page_text error: ${(e as Error).message}` }];
      }
    }

    case 'find': {
      // Claude-style "find": natural-language element search using the
      // accessibility tree (MAIN world — needs __generateAccessibilityTree).
      const query = (action.query ?? '').trim();
      if (!query) return [{ type: 'text', text: 'Error: query required for find' }];
      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId },
          world: 'MAIN' as chrome.scripting.ExecutionWorld,
          func: (q: string, d: number) => {
            const win = window as unknown as Record<string, unknown>;
            const fn = win.__generateAccessibilityTree as ((filter: string, depth: number, cap: number, _r?: unknown) => { pageContent?: string } | undefined) | undefined;
            if (typeof fn !== 'function') {
              return { error: 'Accessibility tree not ready.', matches: [] as string[] };
            }
            const tree = fn('interactive', d, 50000, undefined);
            const lines = (tree?.pageContent ?? '').split('\n');
            const tokens = q.toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length > 2).slice(0, 12);
            const scored: Array<{ line: string; score: number }> = [];
            for (const line of lines) {
              const name = (line.match(/"([^"]*)"/) ?? [])[1] ?? '';
              if (!name) continue;
              const lower = name.toLowerCase();
              let score = 0;
              for (const t of tokens) if (lower.includes(t)) score += t.length;
              if (score > 0) scored.push({ line: line.slice(0, 400), score });
            }
            scored.sort((a, b) => b.score - a.score);
            return { matches: scored.slice(0, 20).map(s => s.line) };
          },
          args: [query, action.depth ?? 15],
        });
        const res = results[0]?.result as { error?: string; matches?: string[] } | null;
        if (!res) return [{ type: 'text', text: NO_INJECTION_RESULT }];
        if (res.error) return [{ type: 'text', text: `Error: ${res.error}` }];
        const matches = res.matches ?? [];
        if (!matches.length) return [{ type: 'text', text: `No elements matched "${query}". Try read_page_state to see the tree.` }];
        return [{ type: 'text', text: `Matches for "${query}":\n${matches.join('\n')}` }];
      } catch (e) {
        return [{ type: 'text', text: `find error: ${(e as Error).message}` }];
      }
    }

    case 'tabs_context': {
      // Claude-style tabs_context: current tab metadata + any tabs this task opened,
      // including bot-wall detection so the agent can switch strategy without navigating.
      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId },
          func: () => {
            const bodyText = (document.body?.innerText ?? '');
            const suspectedBotWall =
              /just a moment|verify you are human|attention required|cf-browser-verification/i.test(bodyText.slice(0, 4000)) ||
              document.title.toLowerCase().includes('just a moment');
            return {
              title: document.title ?? '',
              url: window.location.href ?? '',
              readyState: document.readyState,
              suspectedBotWall,
            };
          },
        });
        const ctx = results[0]?.result as ({ title: string; url: string; readyState: string; suspectedBotWall: boolean }) | null;
        const extras = await Promise.all(
          [...currentTaskOpenedTabs].filter(id => id !== tabId).map(async (id) => {
            try {
              const t = await chrome.tabs.get(id);
              return { tabId: id, title: t.title ?? '', url: t.url ?? '' };
            } catch { return null; }
          }),
        );
        const others = extras.filter((t): t is { tabId: number; title: string; url: string } => t !== null);
        const lines = [
          `Current tab: ${ctx?.title ?? ''} — ${ctx?.url ?? ''}`,
          `State: ${ctx?.readyState ?? ''}`,
          ctx?.suspectedBotWall
            ? 'WARNING: This tab looks like a bot-protection challenge (Cloudflare "Just a moment" etc.). Do NOT keep hammering it — stop and reconsider: use web_search/web_fetch/discover_site instead, or ask_user for manual help. Never attempt to bypass the check.'
            : '',
        ];
        if (others.length) {
          lines.push(`Task tabs (${others.length}):`);
          for (const t of others) lines.push(`  - tab ${t.tabId}: ${t.title} — ${t.url}`);
        }
        return [{ type: 'text', text: lines.filter(Boolean).join('\n') }];
      } catch (e) {
        return [{ type: 'text', text: `tabs_context error: ${(e as Error).message}` }];
      }
    }

    case 'list_tabs': {
      // Full inventory across every window (FR-068) — the wide counterpart to
      // tabs_context, whose current-tab-plus-task-tabs view can't tell the agent
      // which other tab it should target. Same 80/200 truncation as tabContext.
      const all = await chrome.tabs.query({});
      const tabs = all
        .filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === 'number')
        .map(t => ({
          id: t.id,
          title: (t.title ?? '').slice(0, 80),
          url: (t.url ?? '').slice(0, 200),
          windowId: t.windowId,
          groupId: typeof t.groupId === 'number' ? t.groupId : -1,
          active: t.active === true,
          inClaudeGroup: typeof t.groupId === 'number' && t.groupId >= 0 && isExtensionTrackedGroup(t.groupId),
        }));
      return [{ type: 'text', text: JSON.stringify({ tabs, tabCount: tabs.length }, null, 2) }];
    }

    case 'read_page_state': {
      // T015/T016: read_page's accessibility tree + viewport, plus console/network
      // errors accumulated since the last call, plus an optional screenshot.
      await ensureDebugger(tabId);
      await enableLogNetworkDomains(tabId);

      const filter = action.filter ?? 'interactive';
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN' as chrome.scripting.ExecutionWorld,
        func: (f: string, d: number) => {
          const fn = (window as unknown as Record<string, unknown>).__generateAccessibilityTree;
          if (typeof fn !== 'function') {
            return { error: 'Accessibility tree not ready. Try again after the page finishes loading.', pageContent: '', viewport: { width: window.innerWidth, height: window.innerHeight } };
          }
          return (fn as (f: string, d: number, c: number, r: undefined) => unknown)(f, d, 50000, undefined);
        },
        args: [filter, action.depth ?? 15],
      });
      const result = results[0]?.result as { pageContent?: string; viewport?: { width: number; height: number }; error?: string } | null;
      const { consoleErrors, networkErrors } = drainErrors(tabId);

      const parts: string[] = [];
      if (!result) {
        parts.push(NO_INJECTION_RESULT);
      } else if (result.error) {
        parts.push(`Error: ${result.error}`);
      } else {
        parts.push(`Viewport: ${result.viewport?.width ?? 0}x${result.viewport?.height ?? 0}`);
        if (consoleErrors.length) {
          parts.push(`Console errors (${consoleErrors.length}): ` + consoleErrors.map(e => `[${e.level}] ${e.text}`).join(' | '));
        }
        if (networkErrors.length) {
          parts.push(`Network errors (${networkErrors.length}): ` + networkErrors.map(e => `${e.method} ${e.url} → ${e.status || 'failed'}`).join(' | '));
        }
        parts.push(result.pageContent ?? '');
      }

      const blocks: ComputerToolResult[] = [{ type: 'text', text: parts.join('\n') }];

      if (action.include_vision) {
        await new Promise(r => setTimeout(r, 120));
        const shot = await captureTabScreenshot(tabId);
        // Vision is best-effort — the accessibility-tree text is still worth returning.
        if (shot.ok) {
          blocks.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: shot.data } });
        }
      }

      return blocks;
    }

    case 'read_console_messages': {
      if (action.pattern && !compilePattern(action.pattern)) {
        return [{ type: 'text', text: `Error: pattern is not a valid regular expression: ${action.pattern}` }];
      }
      await ensureDebugger(tabId);
      await enableLogNetworkDomains(tabId);
      const { consoleErrors } = peekErrors(tabId, { limit: action.limit, pattern: action.pattern, onlyErrors: action.onlyErrors });
      if (action.clear === true) consoleErrorsByTab.delete(tabId);
      if (!consoleErrors.length) {
        return [{ type: 'text', text: 'No console errors or warnings captured for this tab. Only error and warning level entries are recorded, and capture starts when the debugger attaches — reload the page if it loaded before this call.' }];
      }
      const lines = consoleErrors.map(e => `[${isoStamp(e.timestamp)}] [${e.level}] ${e.text}`);
      return [{ type: 'text', text: `Console messages (${consoleErrors.length}):\n${lines.join('\n')}` }];
    }

    case 'read_network_requests': {
      if (action.urlPattern && !compilePattern(action.urlPattern)) {
        return [{ type: 'text', text: `Error: urlPattern is not a valid regular expression: ${action.urlPattern}` }];
      }
      await ensureDebugger(tabId);
      await enableLogNetworkDomains(tabId);
      const { networkErrors } = peekErrors(tabId, { limit: action.limit, urlPattern: action.urlPattern, onlyErrors: action.onlyErrors });
      if (action.clear === true) networkErrorsByTab.delete(tabId);
      if (!networkErrors.length) {
        return [{ type: 'text', text: 'No failed network requests captured for this tab. Only 4xx/5xx responses and outright request failures are recorded, and capture starts when the debugger attaches.' }];
      }
      const lines = networkErrors.map(e => `[${isoStamp(e.timestamp)}] ${e.method} ${e.url} → ${e.status || 'failed'}`);
      return [{ type: 'text', text: `Network requests (${networkErrors.length}):\n${lines.join('\n')}` }];
    }

    case 'click_element': {
      await activateTab(tabId); // Issue 6
      const refId = action.ref_id ?? '';
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN' as chrome.scripting.ExecutionWorld,
        func: (id: string) => {
          const map = (window as unknown as Record<string, unknown>).__claudeElementMap as Record<string, WeakRef<Element>> | undefined;
          if (!map?.[id]) return { error: `Element ${id} not found. Call read_page first.` };
          const el = map[id].deref();
          if (!el) return { error: `Element ${id} no longer in DOM.` };
          const rect = el.getBoundingClientRect();
          const x = Math.round(rect.left + rect.width / 2);
          const y = Math.round(rect.top + rect.height / 2);
          // T020: detect whether something else is actually on top at this point
          // (cookie banners, modals) before we blindly synthesize a click there.
          const topEl = document.elementFromPoint(x, y);
          const obscured = !!topEl && topEl !== el && !el.contains(topEl) && !topEl.contains(el);
          if (obscured && topEl) {
            const desc = topEl.tagName.toLowerCase() +
              (topEl.id ? `#${topEl.id}` : '') +
              (topEl.textContent ? ` "${topEl.textContent.trim().slice(0, 40)}"` : '');
            return { x, y, obscured: true, obscuredBy: desc };
          }
          return { x, y, obscured: false };
        },
        args: [refId],
      });
      const res = results[0]?.result as { x?: number; y?: number; error?: string; obscured?: boolean; obscuredBy?: string } | null;
      if (res?.error) return [{ type: 'text', text: `Error: ${res.error}` }];
      if (res?.obscured) {
        return [{ type: 'text', text: `Error: element ${refId} is obscured by ${res.obscuredBy}. Try dismissing the overlay first, then retry click_element.` }];
      }
      const { x = 0, y = 0 } = res ?? {};
      await broadcastToWebTabs({ type: 'UPDATE_PHANTOM_CURSOR', x, y });
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved',    x, y, button: 'none', modifiers: 0 });
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed',  x, y, button: 'left', clickCount: 1, modifiers: 0 });
      await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1, modifiers: 0 });
      // Issue 12 / T013: DOM-mutation settlement instead of a fixed sleep
      await waitForSettlement(tabId);
      return [{ type: 'text', text: `Clicked element ${refId} at (${x},${y})` }];
    }

    case 'wait': {
      await new Promise(r => setTimeout(r, (action.duration ?? 1) * 1000));
      return [{ type: 'text', text: `Waited ${action.duration ?? 1}s` }];
    }

    case 'execute_js': {
      // T017: arbitrary script execution, in the page's MAIN world via CDP
      // Runtime.evaluate.
      //
      // This used to go through chrome.scripting.executeScript with
      // `new Function(src)` inside the injected function. That silently did
      // nothing on every call: injected extension code inherits the extension
      // CSP (script-src 'self', no 'unsafe-eval'), so the Function constructor
      // was refused, and executeScript reports that as `result: undefined`
      // rather than throwing — so the failure never reached the catch below and
      // every script came back as "Result: null".
      //
      // CDP evaluation is the only way to run arbitrary source text, and MAIN
      // world is what the documented capabilities actually need: patching
      // window.fetch / XMLHttpRequest to intercept requests, reading and
      // mutating page globals, and viewport/device simulation.
      //
      // Caller (store.ts) always requires approval for this action regardless of
      // the user's general approval setting (T022).
      const src = action.script ?? '';
      if (!src.trim()) {
        return [{ type: 'text', text: 'Error: execute_js requires a non-empty "script"' }];
      }
      // A script written with `return` has to be wrapped in a function body.
      // Anything else is evaluated as a program so its final expression is the
      // result (`document.title` works, not just `return document.title`).
      // The async wrapper also lets `await` be used at the top level.
      const usesReturn = /(^|[^.A-Za-z0-9_$])return([^A-Za-z0-9_$]|$)/.test(src);
      const expression = usesReturn ? `(async () => {
${src}
})()` : src;
      try {
        const res = (await cdp(tabId, 'Runtime.evaluate', {
          expression,
          awaitPromise: true,
          returnByValue: true,
          userGesture: true,
        })) as {
          result?: { type?: string; value?: unknown; description?: string };
          exceptionDetails?: {
            text?: string;
            exception?: { description?: string; value?: unknown };
          };
        } | undefined;

        const ex = res?.exceptionDetails;
        if (ex) {
          const thrown = ex.exception;
          const detail =
            thrown?.description ??
            (thrown?.value !== undefined ? JSON.stringify(thrown.value) : undefined) ??
            ex.text;
          return [{ type: 'text', text: `Error: ${detail || 'Script threw an exception'}` }];
        }

        const r = res?.result;
        if (!r || r.type === 'undefined') {
          return [{ type: 'text', text: 'Result: undefined' }];
        }
        // returnByValue cannot serialise DOM nodes, functions or cyclic objects;
        // Chrome sends a description instead of a value for those.
        const serialized = r.value !== undefined ? JSON.stringify(r.value) : undefined;
        const text = serialized ?? r.description ?? String(r.type);
        return [{ type: 'text', text: `Result: ${text}` }];
      } catch (e) {
        return [{ type: 'text', text: `Error: ${(e as Error).message}` }];
      }
    }

    case 'manage_tabs': {
      // T018 + T026: single-task tab tracking, now tab-group-aware (US2). A group is
      // only created once a task opens its *second* tab (FR-006: "more than one tab") —
      // a single-tab task stays ungrouped.
      const op = action.op ?? 'group_status';

      if (op === 'open') {
        const raw = action.url ?? '';
        const url = raw ? (raw.startsWith('http') ? raw : `https://${raw}`) : undefined;
        const newTab = await chrome.tabs.create({ url, active: false });
        if (!newTab.id) return [{ type: 'text', text: JSON.stringify({ success: false, error: 'Failed to create tab' }) }];

        const wasFirstTab = currentTaskOpenedTabs.size === 1; // the one already there before this add
        const priorFirstTabId = wasFirstTab ? [...currentTaskOpenedTabs][0] : undefined;
        currentTaskOpenedTabs.add(newTab.id);
        // Durable mirror of the in-session Set (survives service-worker restarts).
        if (currentTaskId) addTaskTab(currentTaskId, newTab.id).catch(() => {});

        let groupId: number | undefined;
        // MCP-originated tabs go to their own `Claude (MCP)` group (B7), so an
        // IDE-driven session never reshuffles the side panel's group. Confinement
        // counts that group as tracked, so the panel doesn't close behind it.
        if (origin === 'mcp') {
          const mcpGroupId = await ensureMcpGroup(newTab.id, newTab.windowId);
          if (typeof mcpGroupId === 'number') groupId = mcpGroupId;
          return [{ type: 'text', text: JSON.stringify({ success: true, tabId: newTab.id, groupId }) }];
        }
        // Panel-open grouping: when the side panel opened the extension group,
        // every tab this task opens joins it — the user's current tab and the
        // task's tabs live in one group. Falls back to task-scoped grouping
        // (created at the second tab, seeded with the first) when no extension
        // group exists, e.g. the panel was never opened or the user closed it.
        const extensionGroupId = getExtensionGroupId();
        if (extensionGroupId !== undefined) {
          try {
            await chrome.tabs.group({ groupId: extensionGroupId, tabIds: [newTab.id] });
            groupId = extensionGroupId;
          } catch {
            // Extension group was closed since the panel opened — fall through to task grouping.
          }
        }
        if (groupId === undefined && currentTaskId && currentTaskOpenedTabs.size > 1) {
          groupId = await createOrJoinGroup(currentTaskId, currentTaskName, newTab.id);
          // First time crossing the 1→2 threshold: the earlier tab also needs to join.
          if (priorFirstTabId !== undefined) {
            try { await chrome.tabs.group({ groupId, tabIds: [priorFirstTabId] }); } catch { /* tab may be gone */ }
          }
        }
        return [{ type: 'text', text: JSON.stringify({ success: true, tabId: newTab.id, groupId }) }];
      }

      if (op === 'switch') {
        if (action.tab_id === undefined) return [{ type: 'text', text: JSON.stringify({ success: false, error: 'tab_id required for switch' }) }];
        // Confinement: switching to a tab outside the extension group is refused.
        if (groupConfinementEnabled && getExtensionGroupId() !== undefined && !(await isTabInTrackedGroup(action.tab_id))) {
          return [{ type: 'text', text: JSON.stringify({ success: false, error: 'Confinement: refusing to switch to a tab outside the Claude Free group' }) }];
        }
        await chrome.tabs.update(action.tab_id, { active: true });
        return [{ type: 'text', text: JSON.stringify({ success: true, tabId: action.tab_id }) }];
      }

      if (op === 'close') {
        if (action.tab_id === undefined) return [{ type: 'text', text: JSON.stringify({ success: false, error: 'tab_id required for close' }) }];
        if (!currentTaskOpenedTabs.has(action.tab_id)) {
          return [{ type: 'text', text: JSON.stringify({ success: false, error: 'Refusing to close a tab this task did not open' }) }];
        }
        await chrome.tabs.remove(action.tab_id);
        currentTaskOpenedTabs.delete(action.tab_id);
        return [{ type: 'text', text: JSON.stringify({ success: true, tabId: action.tab_id }) }];
      }

      // group_status
      return [{ type: 'text', text: JSON.stringify({
        success: true,
        memberTabIds: [...currentTaskOpenedTabs],
        groupId: currentTaskId ? getGroupId(currentTaskId) : undefined,
      }) }];
    }

    default:
      return [{ type: 'text', text: `Unknown action: ${action.action}` }];
  }
}

// ── Message router ────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'PING') {
    (async () => {
      await restoreRecordingSession();
      if (recordingActive && recordingTabId === sender.tab?.id) {
        chrome.tabs.sendMessage(recordingTabId, { type: 'ENABLE_RECORDING' }).catch(() => {});
      }
      sendResponse({ type: 'PONG' });
    })().catch(() => sendResponse({ type: 'PONG' }));
    return true;
  }

  if (msg.type === 'PANEL_OPENED') {
    // Side panel opened: group the user's current web tab into the extension
    // group so the agent's work stays visually isolated from other browsing.
    // No-op when the active tab is already grouped or isn't a web tab. Under
    // confinement the state is re-evaluated (re-locks when the user opened the
    // panel while outside the group; unlocks when a fresh group was created).
    (async () => {
      try {
        const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        if (active?.id) await ensureExtensionGroup(active.id);
        await evaluateConfinement();
      } catch { /* best-effort */ }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg.type === 'GET_CONFINEMENT_STATE') {
    (async () => {
      let inside = false;
      const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const windowId = active?.windowId;
      const groupId = windowId === undefined
        ? getExtensionGroupId()
        : getExtensionGroupIdForWindow(windowId);
      if (active?.id && groupId !== undefined) inside = await isTabInExtensionGroup(active.id);
      const locked = windowId === undefined
        ? false
        : confinementLockedByWindow.get(windowId) === true;
      sendResponse({ enabled: groupConfinementEnabled, locked, groupId, inside });
    })();
    return true;
  }

  if (msg.type === 'computer_use') {
    handleComputerUse(msg.action as ComputerAction, msg.windowId as number | undefined)
      .then(result => sendResponse({ result }))
      .catch(e => sendResponse({ error: (e as Error).message }));
    return true;
  }

  if (msg.type === 'START_RECORDING') {
    (async () => {
      recordingSteps = [];
      recordingActive = true;
      recordingTabId = null;
      const windowId = msg.windowId as number | undefined;
      const query = windowId ? { active: true, windowId } : { active: true, lastFocusedWindow: true };
      const tabs = await chrome.tabs.query(query);
      const tab = tabs.find(t => t.url && !t.url.startsWith('chrome-extension://') && !t.url.startsWith('chrome://'));
      if (tab?.id) {
        recordingTabId = tab.id;
        if (tab.url) recordingSteps.push({ action: 'navigate', url: tab.url });
        chrome.tabs.sendMessage(tab.id, { type: 'ENABLE_RECORDING' }).catch(() => {});
      }
      await saveRecordingSession();
      sendResponse({ ok: true });
    })().catch((error) => sendResponse({ ok: false, error: (error as Error).message }));
    return true;
  }

  if (msg.type === 'STOP_RECORDING') {
    (async () => {
      await restoreRecordingSession();
      recordingActive = false;
      if (recordingTabId !== null) {
        chrome.tabs.sendMessage(recordingTabId, { type: 'DISABLE_RECORDING' }).catch(() => {});
        recordingTabId = null;
      }
      const steps = [...recordingSteps];
      recordingSteps = [];
      await chrome.storage.local.remove(RECORDING_SESSION_KEY);
      sendResponse({ steps });
    })().catch((error) => sendResponse({ steps: [], error: (error as Error).message }));
    return true;
  }

  if (msg.type === 'RECORD_STEP') {
    (async () => {
      await restoreRecordingSession();
      if (recordingActive) {
        recordingSteps.push(msg.step as RecordedStep);
        await saveRecordingSession();
      }
      sendResponse({ ok: true });
    })().catch((error) => sendResponse({ ok: false, error: (error as Error).message }));
    return true;
  }

  if (msg.type === 'AGENT_STARTED') {
    currentTaskOpenedTabs = new Set(); // T018: fresh per-task tab tracking for manage_tabs
    currentTaskId = (msg.taskId as string | undefined) ?? null;
    currentTaskName = (msg.taskName as string | undefined) ?? 'Task';
    broadcastToWebTabs({ type: 'SHOW_AGENT_INDICATORS', bossMode: !!msg.bossMode });
    if (currentTaskId) {
      const taskId = currentTaskId;
      (async () => {
        await writeJournal(newJournal(taskId));
        await ensureOffscreenDocument();
      })().catch(() => {});
    }
    return false;
  }

  if (msg.type === 'AGENT_STOPPED') {
    // T027: group turns green (done/awaiting-approval) rather than closing —
    // TAB_GROUP_TERMINATE (explicit user action) is what actually closes tabs.
    if (currentTaskId) setGroupState(currentTaskId, 'done').catch(() => {});
    broadcastToWebTabs({ type: 'HIDE_AGENT_INDICATORS' });
    // Fall back to the message's taskId when currentTaskId is null (e.g. the
    // sidepanel cleared it before this message arrived) so the journal is still
    // marked completed instead of being left dangling.
    if (currentTaskId || msg.taskId) {
      // Guard guarantees at least one is truthy, so this is never undefined here.
      const taskId = currentTaskId ?? (msg.taskId as string);
      (async () => {
        await completeJournal(taskId);
        await closeOffscreenDocumentIfIdle();
      })().catch(() => {});
    }
    return false;
  }

  if (msg.type === 'STOP_AGENT') {
    chrome.runtime.sendMessage({ type: 'STOP_GENERATION' }).catch(() => {});
    return false;
  }

  if (msg.type === 'TAB_GROUP_TERMINATE') {
    // T028: close exactly the tabs this task opened, leave everything else untouched.
    (async () => {
      const taskId = (msg.taskId as string | undefined) ?? currentTaskId;
      // The persisted opened-tab set is the durable owner (survives SW restarts);
      // union with the in-session cache so a fresh session still closes exactly
      // the tabs this task opened.
      const persistedTabIds = taskId ? await getTaskTabs(taskId) : [];
      const tabIds = [...new Set([...currentTaskOpenedTabs, ...persistedTabIds])];
      // Terminal-write first: abortJournal before the close loop makes 'aborted'
      // the durable status even if a concurrent AGENT_STOPPED (completeJournal)
      // or the onRemoved tab mirrors land during the loop — a terminal status is
      // final, so those later writes become no-ops instead of flipping the
      // journal back to completed/in_progress.
      if (taskId) await abortJournal(taskId);
      for (const id of tabIds) {
        try { await chrome.tabs.remove(id); } catch { /* already gone */ }
        currentTaskOpenedTabs.delete(id);
      }
      if (taskId) {
        forgetGroup(taskId);
        await closeOffscreenDocumentIfIdle();
      }
      sendResponse({ ok: true, closedTabIds: tabIds });
    })();
    return true;
  }

  if (msg.type === 'TASK_ROUND_COMPLETE') {
    // T035/T036: journal write-after-every-round. Sent by store.ts's loop (still the
    // loop owner in this pass — see tasks.md T035 note on scope) so background.ts,
    // which does survive independently of the sidepanel, always has the latest state
    // on disk if it gets torn down and restarted mid-task.
    (async () => {
      const snapshot = msg.journal as ExecutionJournal | undefined;
      if (snapshot) {
        // The sidepanel's round snapshot doesn't know the task's opened-tab set —
        // preserve the persisted one so tab ownership survives round writes.
        const merged = snapshot.openedTabIds === undefined
          ? { ...snapshot, openedTabIds: (await readJournal(snapshot.taskId))?.openedTabIds ?? [] }
          : snapshot;
        await writeJournal(merged);
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  return false;
});

// ── MCP / IDE Bridge ─────────────────────────────────────────────────────────
// Bridge executor reused for MCP_TOGGLE restarts. The target rides inside the
// action object (contracts/mcp-target.md §1), so passing target_window_id through
// is all the bridge needs — previously this hardcoded `undefined`, which made
// every MCP call land on the last-focused window (D1).
const mcpExecutor = (action: ComputerAction) => handleComputerUse(action, action.target_window_id, 'mcp');

// Auto-start only if user previously enabled mcpConnected
chrome.storage.local.get('settings').then(({ settings }) => {
  const s = settings as AppSettings | undefined;
  if (s?.mcpConnected) {
    startMcpBridge(mcpExecutor).catch((e: unknown) => console.error("[MCP Bridge] Failed to start:", e));
  }
  syncNativeBridge(s);
}).catch(() => {});

// Native messaging (B6, FR-042) is a second transport for the same executor, not a
// replacement for the WebSocket relay. Users without a host manifest installed are
// left completely alone: the default is off, and nothing is opened until they opt in.
function syncNativeBridge(settings: AppSettings | undefined): void {
  if (settings?.nativeMessagingEnabled) startNativeBridge(mcpExecutor);
  else stopNativeBridge();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings) {
    syncNativeBridge(changes.settings.newValue as AppSettings | undefined);
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'MCP_TOGGLE') {
    (async () => {
      if (msg.enabled) await startMcpBridge(mcpExecutor);
      else await stopMcpBridge();
      sendResponse({ ok: true, status: getMcpBridgeStatus() });
    })().catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg.type === 'MCP_STATUS') {
    sendResponse({ ...getMcpBridgeStatus(), native: getNativeBridgeStatus() });
    return false;
  }
  return false;
});

// ── Scheduled tasks (B9, FR-050-053) ─────────────────────────────────────────
// Each fire arms a *fresh one-shot* alarm from nextRun() rather than using
// periodInMinutes, because months and years are unequal lengths (see scheduler.ts).
// Alarms survive service-worker teardown; the task list lives in storage.local.

/** A past-due task waits 30 s instead of firing immediately: Chrome clamps shorter
 * delays anyway, and this keeps a restart from running everything at once. */
async function armTaskAlarm(task: ScheduledTask): Promise<void> {
  const name = alarmName(task.id);
  if (!task.enabled) {
    await chrome.alarms.clear(name);
    return;
  }
  chrome.alarms.create(name, { when: Math.max(task.nextRunAt, Date.now() + 30_000) });
}

async function syncTaskAlarms(): Promise<void> {
  const tasks = await listTasks();
  await Promise.all(tasks.map(armTaskAlarm));
}

function notify(title: string, message: string): void {
  try {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icon-128.png'),
      title,
      message,
    });
  } catch (e) {
    console.warn('[Claude Free] Could not show notification:', e);
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  const taskId = taskIdFromAlarm(alarm.name);
  if (!taskId) return;
  (async () => {
    const task = await getTask(taskId);
    if (!task?.enabled) return;

    // The agent loop lives in the side panel, so the prompt is handed over rather
    // than run here — delivered to an idle panel, else queued for its next open.
    const outcome = await dispatchPrompt({ prompt: task.prompt, source: 'schedule', label: task.name });
    const summary = outcome === 'delivered'
      ? 'Handed to the open side panel.'
      : 'Queued — it runs the next time the side panel opens.';
    await logRun({ taskId, ranAt: Date.now(), ok: true, summary });
    notify(`Scheduled task: ${task.name}`, summary);

    const advanced = await advanceTask(taskId, Date.now());
    if (advanced) await armTaskAlarm(advanced);
  })().catch(async (e: unknown) => {
    const summary = describeError(e);
    await logRun({ taskId, ranAt: Date.now(), ok: false, summary }).catch(() => {});
    notify('Scheduled task failed', summary);
  });
});

chrome.runtime.onInstalled.addListener(() => { void syncTaskAlarms(); });
chrome.runtime.onStartup.addListener(() => { void syncTaskAlarms(); });

// The side panel edits tasks through storage, not messages, so the alarm set is
// rebuilt from whatever it wrote (FR-051).
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes['scheduledTasks']) void syncTaskAlarms();
});
