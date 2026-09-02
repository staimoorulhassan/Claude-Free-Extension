import type { AppSettings } from '@/lib/types';

export interface SlashCommand {
  /** Command word without the leading slash. */
  name: string;
  /** Short placeholder shown after the name when the command takes an argument. */
  hint?: string;
  description: string;
}

export const COMMANDS: SlashCommand[] = [
  { name: 'retry', description: 'Re-run the last request' },
  { name: 'compact', description: 'Summarize older messages to free up context' },
  { name: 'context', description: 'Show how much context this conversation uses' },
  { name: 'thinking', hint: 'on|off', description: 'Show or hide the model’s thinking blocks' },
  { name: 'new', description: 'Start a new conversation' },
  { name: 'clear', description: 'Delete every message in this conversation' },
  { name: 'help', description: 'List the available slash commands' },
];

const BY_NAME = new Map(COMMANDS.map(c => [c.name, c]));

export interface ParsedSlash {
  name: string;
  args: string;
}

/** Recognizes a slash command only when the word is one we actually implement, so an
 * ordinary message that happens to start with a slash (`/usr/bin/env`, `/etc/hosts`)
 * is still sent to the model instead of being swallowed. `extraNames` carries the
 * saved-prompt commands, including the `s:`-prefixed form a name collision produces
 * (FR-048) — hence the colon in the character class. */
export function parseSlash(input: string, extraNames: Iterable<string> = []): ParsedSlash | null {
  const trimmed = input.trim();
  if (!trimmed.startsWith('/')) return null;
  const match = /^\/([a-z0-9:-]+)\s*([\s\S]*)$/i.exec(trimmed);
  if (!match) return null;
  const name = match[1]!.toLowerCase();
  if (!BY_NAME.has(name) && !new Set(extraNames).has(name)) return null;
  return { name, args: match[2]!.trim() };
}

/** Commands whose name starts with what has been typed so far. Returns nothing once
 * the user has typed a space — by then they are writing arguments, not picking. */
export function matchCommands(input: string, extra: SlashCommand[] = []): SlashCommand[] {
  if (!input.startsWith('/')) return [];
  const rest = input.slice(1);
  if (/\s/.test(rest)) return [];
  const prefix = rest.toLowerCase();
  return [...COMMANDS, ...extra].filter(c => c.name.startsWith(prefix));
}

export function formatHelp(extra: SlashCommand[] = []): string {
  const all = [...COMMANDS, ...extra];
  const width = Math.max(...all.map(c => c.name.length + (c.hint ? c.hint.length + 1 : 0)));
  return all.map(c => {
    const label = c.hint ? `${c.name} ${c.hint}` : c.name;
    return `/${label.padEnd(width)}  ${c.description}`;
  }).join('\n');
}

/** Resolves `/thinking`, `/thinking on`, `/thinking off` to the next value. */
export function resolveThinkingArg(args: string, current: boolean): boolean {
  const value = args.toLowerCase();
  if (value === 'on' || value === 'show') return true;
  if (value === 'off' || value === 'hide') return false;
  return !current;
}

export function describeContext(used: number, limit: number, settings: AppSettings): string {
  const pct = limit > 0 ? Math.round((used / limit) * 100) : 0;
  const fmt = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  const lines = [`Context: ~${fmt(used)} of ${fmt(limit)} tokens (${pct}%)`];
  lines.push(
    settings.autoCompact
      ? `Auto-compaction fires at ${Math.round(settings.compactThreshold * 100)}%.`
      : 'Auto-compaction is off — run /compact to trim manually.'
  );
  return lines.join('\n');
}
