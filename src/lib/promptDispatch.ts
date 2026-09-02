import { generateId } from './storage';

/**
 * Background → side panel prompt handoff (spec 002-official-parity, FR-049/FR-052).
 *
 * The agent loop lives in the side panel document, so anything that fires in the
 * service worker — a scheduled task alarm, an MCP `run_shortcut` — cannot run a turn
 * itself. It hands the prompt over instead: delivered straight to an idle panel, or
 * parked in chrome.storage.session for the next `init()` to drain.
 *
 * Both callers share this one module on purpose: the queue's dedupe rule (newest
 * entry per source+label wins) is what stops a daily task from stacking up seven
 * unattended turns while the panel was closed.
 */

export type PromptSource = 'schedule' | 'shortcut' | 'mcp';

export interface QueuedPrompt {
  id: string;
  prompt: string;
  source: PromptSource;
  /** Task or shortcut name — also the dedupe key within a source. */
  label: string;
  queuedAt: number;
}

export interface PromptRequest {
  prompt: string;
  source: PromptSource;
  label: string;
}

const QUEUE_KEY = 'promptQueue';
const QUEUE_LIMIT = 10;

export const RUN_PROMPT_MESSAGE = 'RUN_PROMPT';

export async function readQueue(): Promise<QueuedPrompt[]> {
  try {
    const data = await chrome.storage.session.get(QUEUE_KEY);
    const list = data[QUEUE_KEY] as QueuedPrompt[] | undefined;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function writeQueue(queue: QueuedPrompt[]): Promise<void> {
  try {
    await chrome.storage.session.set({ [QUEUE_KEY]: queue });
  } catch (err) {
    console.warn('[Claude Free] Could not queue prompt (storage error):', err);
  }
}

/** One pending prompt per source+label: a task that fired every day for a week while
 * the panel was closed runs once, not seven times. */
export async function queuePrompt(request: PromptRequest): Promise<QueuedPrompt> {
  const entry: QueuedPrompt = { id: `qp_${generateId()}`, queuedAt: Date.now(), ...request };
  const existing = await readQueue();
  const kept = existing.filter(q => !(q.source === entry.source && q.label === entry.label));
  await writeQueue([...kept, entry].slice(-QUEUE_LIMIT));
  return entry;
}

/** Drains the queue — the caller owns the entries it gets back, so a panel that
 * crashes mid-turn loses them rather than replaying them forever. */
export async function takeQueuedPrompts(): Promise<QueuedPrompt[]> {
  const queue = await readQueue();
  if (queue.length > 0) await writeQueue([]);
  return queue;
}

/**
 * Tries the open panel first, falls back to the queue. Returns which happened so a
 * caller can tell the user "running now" vs "will run when you open the panel".
 * A busy panel (mid-turn) answers `{ ok: false }`, which queues.
 */
export async function dispatchPrompt(request: PromptRequest): Promise<'delivered' | 'queued'> {
  try {
    const response = await chrome.runtime.sendMessage({ type: RUN_PROMPT_MESSAGE, ...request });
    if (response && typeof response === 'object' && (response as { ok?: boolean }).ok) return 'delivered';
  } catch {
    /* no side panel document is listening */
  }
  await queuePrompt(request);
  return 'queued';
}
