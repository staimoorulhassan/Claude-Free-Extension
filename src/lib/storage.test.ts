import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Conversation } from './types';
import {
  getConversations,
  mergeConversations,
  removeConversation,
  saveConversations,
  upsertConversation,
} from './storage';

// ── chrome.storage.local fake ────────────────────────────────────────────────────
// A stateful disk, so a read-merge-write helper can actually be observed picking
// up what another window wrote (defect D6).

let disk: Record<string, unknown>;

function installChrome() {
  disk = {};
  Object.assign(globalThis, {
    chrome: {
      storage: {
        local: {
          get: vi.fn((keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            const out: Record<string, unknown> = {};
            for (const key of list) if (key in disk) out[key] = disk[key];
            return Promise.resolve(out);
          }),
          set: vi.fn((items: Record<string, unknown>) => {
            Object.assign(disk, items);
            return Promise.resolve();
          }),
          remove: vi.fn(() => Promise.resolve()),
        },
      },
    },
  });
}

function conv(id: string, updatedAt: number, title = id): Conversation {
  return {
    id,
    title,
    createdAt: updatedAt,
    updatedAt,
    messages: [{ id: `${id}-m1`, role: 'user', content: [{ type: 'text', text: id }], timestamp: updatedAt }],
  };
}

function ids(list: Conversation[]): string[] {
  return list.map(c => c.id);
}

describe('conversation persistence (D6)', () => {
  beforeEach(() => {
    installChrome();
  });

  afterEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
    vi.restoreAllMocks();
  });

  it('keeps both conversations when two stale writers save one each', async () => {
    // Both windows loaded the same snapshot and neither knows about the other's
    // new conversation.
    const snapshot = [conv('old', 1000)];
    disk['conversations'] = snapshot;

    const windowA = [conv('a', 2000), ...snapshot];
    const windowB = [conv('b', 2001), ...snapshot];

    await upsertConversation(windowA[0]!);
    await upsertConversation(windowB[0]!);

    expect(ids(await getConversations()).sort()).toEqual(['a', 'b', 'old']);
  });

  it('loses a conversation when a stale writer writes its whole array (the defect)', async () => {
    const snapshot = [conv('old', 1000)];
    disk['conversations'] = snapshot;

    const windowA = [conv('a', 2000), ...snapshot];
    const windowB = [conv('b', 2001), ...snapshot];

    await saveConversations(windowA);
    await saveConversations(windowB);

    // Documents why the store must not call saveConversations with its own
    // in-memory array: window B's blind write deleted window A's conversation.
    expect(ids(await getConversations())).toEqual(['b', 'old']);
  });

  it('adopts the merged list it returns, so a stale window self-heals', async () => {
    disk['conversations'] = [conv('other-window', 3000)];

    const merged = await upsertConversation(conv('mine', 2000));

    expect(ids(merged)).toEqual(['other-window', 'mine']);
    expect(ids(await getConversations())).toEqual(['other-window', 'mine']);
  });

  it('overwrites a same-id conversation only when the incoming copy is newer', async () => {
    disk['conversations'] = [conv('c1', 5000, 'stored title')];

    await upsertConversation(conv('c1', 4000, 'older title'));
    expect((await getConversations())[0]!.title).toBe('stored title');

    await upsertConversation(conv('c1', 6000, 'newer title'));
    expect((await getConversations())[0]!.title).toBe('newer title');
    expect(await getConversations()).toHaveLength(1);
  });

  it('removes only its own id and preserves conversations added by another window', async () => {
    disk['conversations'] = [conv('keep-1', 3000), conv('doomed', 2000), conv('keep-2', 1000)];

    const remaining = await removeConversation('doomed');

    expect(ids(remaining)).toEqual(['keep-1', 'keep-2']);
    expect(ids(await getConversations())).toEqual(['keep-1', 'keep-2']);
  });

  it('is a no-op when the id to remove is not on disk', async () => {
    disk['conversations'] = [conv('keep-1', 3000)];
    expect(ids(await removeConversation('never-existed'))).toEqual(['keep-1']);
  });

  it('returns an empty list when nothing has ever been stored', async () => {
    expect(await getConversations()).toEqual([]);
    expect(ids(await upsertConversation(conv('first', 1000)))).toEqual(['first']);
  });
});

describe('mergeConversations', () => {
  it('sorts newest-first', () => {
    const merged = mergeConversations([conv('mid', 2000)], [conv('old', 1000), conv('new', 3000)]);
    expect(ids(merged)).toEqual(['new', 'mid', 'old']);
  });

  it('breaks an updatedAt tie in favour of the caller-supplied copy', () => {
    const merged = mergeConversations([conv('c1', 2000, 'mine')], [conv('c1', 2000, 'stored')]);
    expect(merged.map(c => c.title)).toEqual(['mine']);
  });

  it('never drops a stored conversation the caller has not seen', () => {
    const merged = mergeConversations([], [conv('a', 1000), conv('b', 2000)]);
    expect(ids(merged)).toEqual(['b', 'a']);
  });
});
