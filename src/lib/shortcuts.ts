import { COMMANDS, type SlashCommand } from '../sidepanel/commands';
import { generateId } from './storage';

/**
 * Saved prompts, a.k.a. shortcuts (spec 002-official-parity, FR-047-048). Stored in
 * chrome.storage.local under `shortcuts`; `asSlashCommands()` projects them into the
 * shape the `/` menu already renders, so saved prompts and built-ins share one list.
 */

export interface Shortcut {
  id: string;
  name: string;
  category?: string;
  prompt: string;
  createdAt: number;
}

const SHORTCUTS_KEY = 'shortcuts';
/** Prefix a shortcut falls back to when its name collides with a built-in (FR-048). */
const SHORTCUT_PREFIX = 's:';
const PREVIEW_LENGTH = 60;

/** A human-typed shortcut name ("Summarize page") reduced to something typeable
 * after a slash. */
export function commandName(name: string): string {
  return name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
}

export async function listShortcuts(): Promise<Shortcut[]> {
  try {
    const data = await chrome.storage.local.get(SHORTCUTS_KEY);
    const list = data[SHORTCUTS_KEY] as Shortcut[] | undefined;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function writeShortcuts(shortcuts: Shortcut[]): Promise<void> {
  try {
    await chrome.storage.local.set({ [SHORTCUTS_KEY]: shortcuts });
  } catch (err) {
    console.warn('[Claude Free] Could not save shortcut (storage error - disk may be full):', err);
  }
}

/** Upserts by id (a new id is generated when omitted) and returns the saved shortcut. */
export async function saveShortcut(input: {
  id?: string;
  name: string;
  category?: string;
  prompt: string;
  createdAt?: number;
}): Promise<Shortcut> {
  const existing = await listShortcuts();
  const previous = input.id ? existing.find(s => s.id === input.id) : undefined;
  const shortcut: Shortcut = {
    id: input.id ?? `sc_${generateId()}`,
    name: input.name.trim(),
    prompt: input.prompt,
    createdAt: input.createdAt ?? previous?.createdAt ?? Date.now(),
    ...(input.category?.trim() ? { category: input.category.trim() } : {}),
  };
  await writeShortcuts([...existing.filter(s => s.id !== shortcut.id), shortcut]);
  return shortcut;
}

export async function deleteShortcut(id: string): Promise<void> {
  const existing = await listShortcuts();
  const remaining = existing.filter(s => s.id !== id);
  if (remaining.length !== existing.length) await writeShortcuts(remaining);
}

function preview(prompt: string): string {
  const flat = prompt.replace(/\s+/g, ' ').trim();
  return flat.length > PREVIEW_LENGTH ? `${flat.slice(0, PREVIEW_LENGTH - 1)}…` : flat;
}

/** Built-in commands win every name collision: a shortcut called `retry` surfaces as
 * `/s:retry` instead of shadowing `/retry` (FR-048). Two shortcuts that reduce to the
 * same word keep the first — the later one would be unreachable either way. */
export function asSlashCommands(
  shortcuts: Shortcut[],
  reserved: Iterable<string> = COMMANDS.map(c => c.name),
): SlashCommand[] {
  const builtIns = new Set(reserved);
  const used = new Set<string>();
  const out: SlashCommand[] = [];
  for (const shortcut of shortcuts) {
    const base = commandName(shortcut.name);
    if (!base || used.has(base)) continue;
    const name = builtIns.has(base) ? `${SHORTCUT_PREFIX}${base}` : base;
    if (builtIns.has(name) || used.has(name)) continue;
    used.add(base);
    used.add(name);
    out.push({
      name,
      description: shortcut.category ? `${shortcut.category} · ${preview(shortcut.prompt)}` : preview(shortcut.prompt),
    });
  }
  return out;
}

/** Maps a typed command word back to its shortcut, accepting both the plain name and
 * the `s:` form a collision produced. */
export function resolveShortcut(shortcuts: Shortcut[], name: string): Shortcut | undefined {
  const wanted = name.startsWith(SHORTCUT_PREFIX) ? name.slice(SHORTCUT_PREFIX.length) : name;
  return shortcuts.find(s => commandName(s.name) === commandName(wanted));
}
