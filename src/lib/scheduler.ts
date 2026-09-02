import { generateId } from './storage';

/**
 * Scheduled tasks (spec 002-official-parity, FR-050-053).
 *
 * `nextRun()` is pure and month-aware, which is why the design does not use
 * `chrome.alarms.periodInMinutes`: months and years are unequal lengths, so every
 * run schedules a **fresh one-shot alarm** from `nextRun()` instead. That is
 * MV3-restart-safe because alarms persist across service-worker teardown, while the
 * task list itself lives in chrome.storage.local.
 */

export type Cadence = 'once' | 'daily' | 'weekly' | 'monthly' | 'annually';

export interface ScheduledTask {
  id: string;
  name: string;
  prompt: string;
  cadence: Cadence;
  nextRunAt: number;
  enabled: boolean;
}

export interface TaskRunLog {
  taskId: string;
  ranAt: number;
  ok: boolean;
  summary: string;
}

const TASKS_KEY = 'scheduledTasks';
const LOGS_KEY = 'scheduledTaskLogs';
const LOG_LIMIT = 50;
const ALARM_PREFIX = 'scheduledTask:';

/** Alarm name for a task — the only mapping background.ts needs to route onAlarm. */
export function alarmName(taskId: string): string {
  return `${ALARM_PREFIX}${taskId}`;
}

/** The task id behind an alarm name, or null when the alarm belongs to something else. */
export function taskIdFromAlarm(name: string): string | null {
  return name.startsWith(ALARM_PREFIX) ? name.slice(ALARM_PREFIX.length) : null;
}

/** Calendar-component arithmetic (not `+ n * 86400000`) so a task keeps its
 * wall-clock time of day across a DST change. */
function addDays(from: number, days: number): number {
  const date = new Date(from);
  date.setDate(date.getDate() + days);
  return date.getTime();
}

/** Same day-of-month `months` later, clamped to the target month's length: Jan 31
 * lands on Feb 28 (Feb 29 in a leap year), not Mar 3. */
function addMonths(from: number, months: number): number {
  const date = new Date(from);
  const day = date.getDate();
  date.setDate(1);
  date.setMonth(date.getMonth() + months);
  const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(day, lastDay));
  return date.getTime();
}

/** Next fire time for a cadence, or null for `once` — which disables the task
 * instead of rescheduling it. */
export function nextRun(cadence: Cadence, from: number): number | null {
  switch (cadence) {
    case 'once':
      return null;
    case 'daily':
      return addDays(from, 1);
    case 'weekly':
      return addDays(from, 7);
    case 'monthly':
      return addMonths(from, 1);
    case 'annually':
      return addMonths(from, 12);
  }
}

export async function listTasks(): Promise<ScheduledTask[]> {
  try {
    const data = await chrome.storage.local.get(TASKS_KEY);
    const list = data[TASKS_KEY] as ScheduledTask[] | undefined;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function writeTasks(tasks: ScheduledTask[]): Promise<void> {
  try {
    await chrome.storage.local.set({ [TASKS_KEY]: tasks });
  } catch (err) {
    console.warn('[Claude Free] Could not save scheduled task (storage error - disk may be full):', err);
  }
}

export async function getTask(id: string): Promise<ScheduledTask | null> {
  return (await listTasks()).find(t => t.id === id) ?? null;
}

/** Upserts by id. `nextRunAt` defaults to the cadence's first slot from now. */
export async function saveTask(input: {
  id?: string;
  name: string;
  prompt: string;
  cadence: Cadence;
  nextRunAt?: number;
  enabled?: boolean;
}): Promise<ScheduledTask> {
  const existing = await listTasks();
  const previous = input.id ? existing.find(t => t.id === input.id) : undefined;
  const task: ScheduledTask = {
    id: input.id ?? `task_${generateId()}`,
    name: input.name.trim(),
    prompt: input.prompt,
    cadence: input.cadence,
    nextRunAt: input.nextRunAt ?? previous?.nextRunAt ?? nextRun(input.cadence, Date.now()) ?? Date.now(),
    enabled: input.enabled ?? previous?.enabled ?? true,
  };
  await writeTasks([...existing.filter(t => t.id !== task.id), task]);
  return task;
}

export async function deleteTask(id: string): Promise<void> {
  const existing = await listTasks();
  const remaining = existing.filter(t => t.id !== id);
  if (remaining.length !== existing.length) await writeTasks(remaining);
}

export async function setTaskEnabled(id: string, enabled: boolean): Promise<ScheduledTask | null> {
  const task = await getTask(id);
  if (!task) return null;
  return saveTask({ ...task, enabled });
}

/** Post-run bookkeeping: recurring tasks get their next slot, a `once` task disables
 * itself. Returns the stored task so the caller can arm the new one-shot alarm. */
export async function advanceTask(id: string, from: number = Date.now()): Promise<ScheduledTask | null> {
  const task = await getTask(id);
  if (!task) return null;
  const next = nextRun(task.cadence, from);
  return saveTask(next === null ? { ...task, enabled: false } : { ...task, nextRunAt: next });
}

export async function listRunLogs(): Promise<TaskRunLog[]> {
  try {
    const data = await chrome.storage.local.get(LOGS_KEY);
    const list = data[LOGS_KEY] as TaskRunLog[] | undefined;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** Appends a run entry, keeping only the newest LOG_LIMIT (FR-053). */
export async function logRun(entry: TaskRunLog): Promise<void> {
  const logs = [...(await listRunLogs()), entry].slice(-LOG_LIMIT);
  try {
    await chrome.storage.local.set({ [LOGS_KEY]: logs });
  } catch (err) {
    console.warn('[Claude Free] Could not save task run log (storage error - disk may be full):', err);
  }
}
