import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { COMMANDS } from '../sidepanel/commands';
import {
  asSlashCommands,
  commandName,
  deleteShortcut,
  listShortcuts,
  resolveShortcut,
  saveShortcut,
} from './shortcuts';
import type { Shortcut } from './shortcuts';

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

const shortcut = (name: string, prompt = 'Do the thing', category?: string): Shortcut => ({
  id: `sc_${name}`,
  name,
  prompt,
  createdAt: 1,
  ...(category ? { category } : {}),
});

describe('commandName', () => {
  it('reduces a typed name to something usable after a slash', () => {
    expect(commandName('Summarize page')).toBe('summarize-page');
    expect(commandName('  Weekly Report!  ')).toBe('weekly-report');
    expect(commandName('!!!')).toBe('');
  });
});

describe('shortcut storage', () => {
  it('saves under the shortcuts key and reads back', async () => {
    const saved = await saveShortcut({ name: 'Summarize page', prompt: 'Summarize this page' });

    expect(local.data.has('shortcuts')).toBe(true);
    expect(await listShortcuts()).toEqual([saved]);
    expect(saved.id.startsWith('sc_')).toBe(true);
    expect(saved.category).toBeUndefined();
  });

  it('upserts by id and keeps the original createdAt', async () => {
    const saved = await saveShortcut({ name: 'Report', prompt: 'v1', category: 'Work' });
    const updated = await saveShortcut({ id: saved.id, name: 'Report', prompt: 'v2' });

    const all = await listShortcuts();
    expect(all).toHaveLength(1);
    expect(all[0]!.prompt).toBe('v2');
    expect(updated.createdAt).toBe(saved.createdAt);
  });

  it('deletes by id', async () => {
    const saved = await saveShortcut({ name: 'Report', prompt: 'v1' });
    await deleteShortcut(saved.id);

    expect(await listShortcuts()).toEqual([]);
  });

  it('returns an empty list when storage fails', async () => {
    local.get.mockRejectedValueOnce(new Error('boom'));
    expect(await listShortcuts()).toEqual([]);
  });
});

describe('asSlashCommands', () => {
  it('exposes a saved prompt as its own slash command', () => {
    expect(asSlashCommands([shortcut('Summarize page', 'Summarize this page', 'Reading')])).toEqual([
      { name: 'summarize-page', description: 'Reading · Summarize this page' },
    ]);
  });

  it('lets built-in commands win a collision, prefixing the shortcut with s: (FR-048)', () => {
    const commands = asSlashCommands([shortcut('retry', 'Retry my way'), shortcut('mine')]);

    expect(commands.map(c => c.name)).toEqual(['s:retry', 'mine']);
    expect(COMMANDS.map(c => c.name)).toContain('retry');
  });

  it('keeps the first of two shortcuts that reduce to the same command word', () => {
    const commands = asSlashCommands([shortcut('Weekly report', 'first'), shortcut('weekly-report', 'second')]);

    expect(commands).toHaveLength(1);
    expect(commands[0]!.description).toBe('first');
  });

  it('skips a shortcut whose name has no usable characters', () => {
    expect(asSlashCommands([shortcut('***')])).toEqual([]);
  });

  it('truncates a long prompt for the menu description', () => {
    const [command] = asSlashCommands([shortcut('long', 'x'.repeat(200))]);

    expect(command!.description).toHaveLength(60);
    expect(command!.description.endsWith('…')).toBe(true);
  });

  it('accepts an explicit reserved list', () => {
    expect(asSlashCommands([shortcut('mine')], ['mine']).map(c => c.name)).toEqual(['s:mine']);
  });
});

describe('resolveShortcut', () => {
  it('matches both the plain and the s:-prefixed command word', () => {
    const shortcuts = [shortcut('Weekly report'), shortcut('retry')];

    expect(resolveShortcut(shortcuts, 'weekly-report')?.name).toBe('Weekly report');
    expect(resolveShortcut(shortcuts, 's:retry')?.name).toBe('retry');
    expect(resolveShortcut(shortcuts, 'nope')).toBeUndefined();
  });
});
