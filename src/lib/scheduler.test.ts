import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  advanceTask,
  alarmName,
  deleteTask,
  getTask,
  listRunLogs,
  listTasks,
  logRun,
  nextRun,
  saveTask,
  setTaskEnabled,
  taskIdFromAlarm,
} from './scheduler';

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

beforeEach(() => {
  local = makeArea();
  Object.assign(globalThis, { chrome: { storage: { local } } });
});

afterEach(() => {
  delete (globalThis as { chrome?: unknown }).chrome;
  vi.restoreAllMocks();
});

// Local-time components on both sides, so the expectations hold in any timezone.
const at = (y: number, m: number, d: number, h = 9, min = 30) => new Date(y, m, d, h, min).getTime();
const parts = (ts: number) => {
  const date = new Date(ts);
  return [date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes()];
};

describe('nextRun', () => {
  it('returns null for once — the task disables itself instead of rescheduling', () => {
    expect(nextRun('once', at(2024, 0, 15))).toBeNull();
  });

  it('rolls a daily task over the end of a 31-day month, keeping the time of day', () => {
    expect(parts(nextRun('daily', at(2024, 0, 31))!)).toEqual([2024, 1, 1, 9, 30]);
    expect(parts(nextRun('daily', at(2024, 6, 31, 23, 59))!)).toEqual([2024, 7, 1, 23, 59]);
  });

  it('adds a week', () => {
    expect(parts(nextRun('weekly', at(2024, 0, 28))!)).toEqual([2024, 1, 4, 9, 30]);
  });

  it('clamps a monthly task to the target month (Jan 31 → Feb 29 in a leap year)', () => {
    expect(parts(nextRun('monthly', at(2024, 0, 31))!)).toEqual([2024, 1, 29, 9, 30]);
  });

  it('clamps a monthly task to Feb 28 in a non-leap year', () => {
    expect(parts(nextRun('monthly', at(2023, 0, 31))!)).toEqual([2023, 1, 28, 9, 30]);
  });

  it('clamps a 31st to a 30-day month', () => {
    expect(parts(nextRun('monthly', at(2024, 2, 31))!)).toEqual([2024, 3, 30, 9, 30]);
  });

  it('keeps the day of month when the target month is long enough', () => {
    expect(parts(nextRun('monthly', at(2024, 0, 15))!)).toEqual([2024, 1, 15, 9, 30]);
    expect(parts(nextRun('monthly', at(2024, 11, 15))!)).toEqual([2025, 0, 15, 9, 30]);
  });

  it('moves an annual task a year on, clamping Feb 29 to Feb 28', () => {
    expect(parts(nextRun('annually', at(2024, 1, 29))!)).toEqual([2025, 1, 28, 9, 30]);
    expect(parts(nextRun('annually', at(2024, 4, 10))!)).toEqual([2025, 4, 10, 9, 30]);
  });

  it('lands on Feb 29 when the annual target year is a leap year', () => {
    expect(parts(nextRun('annually', at(2023, 1, 28))!)).toEqual([2024, 1, 28, 9, 30]);
    expect(parts(nextRun('monthly', at(2024, 0, 29))!)).toEqual([2024, 1, 29, 9, 30]);
  });
});

describe('alarm names', () => {
  it('round-trips a task id and ignores foreign alarms', () => {
    expect(taskIdFromAlarm(alarmName('task_1'))).toBe('task_1');
    expect(taskIdFromAlarm('keepAlive')).toBeNull();
  });
});

describe('task storage', () => {
  it('saves under scheduledTasks with a computed first run', async () => {
    const task = await saveTask({ name: 'Morning digest', prompt: 'summarize my inbox', cadence: 'daily' });

    expect(local.data.has('scheduledTasks')).toBe(true);
    expect(await listTasks()).toEqual([task]);
    expect(task.enabled).toBe(true);
    expect(task.nextRunAt).toBeGreaterThan(Date.now());
  });

  it('upserts by id', async () => {
    const task = await saveTask({ name: 'Digest', prompt: 'v1', cadence: 'daily' });
    await saveTask({ id: task.id, name: 'Digest', prompt: 'v2', cadence: 'weekly' });

    const tasks = await listTasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.cadence).toBe('weekly');
    expect(tasks[0]!.nextRunAt).toBe(task.nextRunAt);
  });

  it('toggles enabled without losing the schedule', async () => {
    const task = await saveTask({ name: 'Digest', prompt: 'v1', cadence: 'daily' });

    const off = await setTaskEnabled(task.id, false);

    expect(off?.enabled).toBe(false);
    expect(off?.nextRunAt).toBe(task.nextRunAt);
    expect(await setTaskEnabled('task_missing', false)).toBeNull();
  });

  it('deletes by id', async () => {
    const task = await saveTask({ name: 'Digest', prompt: 'v1', cadence: 'daily' });
    await deleteTask(task.id);

    expect(await getTask(task.id)).toBeNull();
  });
});

describe('advanceTask', () => {
  it('arms the next one-shot slot for a recurring task', async () => {
    const task = await saveTask({ name: 'Monthly', prompt: 'p', cadence: 'monthly', nextRunAt: at(2024, 0, 31) });

    const advanced = await advanceTask(task.id, at(2024, 0, 31));

    expect(parts(advanced!.nextRunAt)).toEqual([2024, 1, 29, 9, 30]);
    expect(advanced!.enabled).toBe(true);
  });

  it('disables a once task after it runs', async () => {
    const task = await saveTask({ name: 'One off', prompt: 'p', cadence: 'once', nextRunAt: at(2024, 0, 31) });

    const advanced = await advanceTask(task.id, at(2024, 0, 31));

    expect(advanced!.enabled).toBe(false);
    expect((await getTask(task.id))?.enabled).toBe(false);
  });

  it('returns null for an unknown task', async () => {
    expect(await advanceTask('task_missing')).toBeNull();
  });
});

describe('logRun', () => {
  it('keeps only the newest 50 entries (FR-053)', async () => {
    for (let i = 0; i < 55; i++) {
      await logRun({ taskId: 'task_1', ranAt: i, ok: true, summary: `run ${i}` });
    }

    const logs = await listRunLogs();
    expect(logs).toHaveLength(50);
    expect(logs[0]!.summary).toBe('run 5');
    expect(logs[49]!.summary).toBe('run 54');
  });

  it('records failures too', async () => {
    await logRun({ taskId: 'task_1', ranAt: 1, ok: false, summary: 'provider error' });

    expect(await listRunLogs()).toEqual([{ taskId: 'task_1', ranAt: 1, ok: false, summary: 'provider error' }]);
  });
});
