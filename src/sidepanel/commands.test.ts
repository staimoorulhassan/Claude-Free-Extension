import { describe, it, expect } from 'vitest';
import { DEFAULT_SETTINGS } from '@/lib/types';
import { asSlashCommands } from '@/lib/shortcuts';
import {
  COMMANDS,
  describeContext,
  formatHelp,
  matchCommands,
  parseSlash,
  resolveThinkingArg,
} from './commands';

const shortcut = (name: string, prompt = 'do the thing') => ({
  id: `sc_${name}`,
  name,
  prompt,
  createdAt: 0,
});

describe('parseSlash', () => {
  it('parses a bare command', () => {
    expect(parseSlash('/retry')).toEqual({ name: 'retry', args: '' });
  });

  it('parses a command with arguments and trims them', () => {
    expect(parseSlash('/thinking   off  ')).toEqual({ name: 'thinking', args: 'off' });
  });

  it('is case-insensitive and normalizes to lower case', () => {
    expect(parseSlash('/COMPACT')).toEqual({ name: 'compact', args: '' });
  });

  it('ignores leading and trailing whitespace around the whole input', () => {
    expect(parseSlash('  /new  ')).toEqual({ name: 'new', args: '' });
  });

  it('returns null for text that only looks like a command', () => {
    expect(parseSlash('/usr/bin/env python')).toBeNull();
    expect(parseSlash('/etc/hosts')).toBeNull();
    expect(parseSlash('/notacommand')).toBeNull();
  });

  it('returns null when there is no leading slash', () => {
    expect(parseSlash('retry')).toBeNull();
  });

  it('returns null for a lone slash', () => {
    expect(parseSlash('/')).toBeNull();
  });

  it('accepts a saved-prompt name passed in extraNames', () => {
    expect(parseSlash('/summarize this page', ['summarize'])).toEqual({
      name: 'summarize',
      args: 'this page',
    });
  });

  // FR-048: a shortcut whose name collides with a built-in surfaces as `/s:<name>`,
  // so the parser has to accept a colon in the command word.
  it('accepts the s: form a collision produces', () => {
    expect(parseSlash('/s:retry', ['s:retry'])).toEqual({ name: 's:retry', args: '' });
  });

  it('still rejects an s: name that no shortcut claims', () => {
    expect(parseSlash('/s:retry')).toBeNull();
  });

  it('lets a built-in win even when a shortcut shares its name', () => {
    expect(parseSlash('/retry', ['retry'])).toEqual({ name: 'retry', args: '' });
  });
});

describe('matchCommands', () => {
  it('returns every command for a bare slash', () => {
    expect(matchCommands('/')).toHaveLength(COMMANDS.length);
  });

  it('filters by prefix', () => {
    expect(matchCommands('/c').map(c => c.name)).toEqual(['compact', 'context', 'clear']);
  });

  it('is case-insensitive', () => {
    expect(matchCommands('/RET').map(c => c.name)).toEqual(['retry']);
  });

  it('returns nothing once arguments are being typed', () => {
    expect(matchCommands('/thinking o')).toEqual([]);
  });

  it('returns nothing for input that is not a command', () => {
    expect(matchCommands('hello')).toEqual([]);
  });

  it('returns nothing when the prefix matches no command', () => {
    expect(matchCommands('/zzz')).toEqual([]);
  });

  it('includes saved prompts after the built-ins', () => {
    const extra = asSlashCommands([shortcut('Summarize page')]);
    const names = matchCommands('/s', extra).map(c => c.name);
    expect(names).toContain('summarize-page');
    expect(names.indexOf('summarize-page')).toBeGreaterThan(-1);
  });

  it('surfaces a colliding shortcut under its s: name', () => {
    const extra = asSlashCommands([shortcut('retry')]);
    expect(matchCommands('/s:', extra).map(c => c.name)).toEqual(['s:retry']);
  });
});

describe('formatHelp', () => {
  it('lists every built-in command with its description', () => {
    const help = formatHelp();
    for (const command of COMMANDS) {
      expect(help).toContain(`/${command.name}`);
      expect(help).toContain(command.description);
    }
  });

  it('renders the argument hint next to the name', () => {
    expect(formatHelp()).toMatch(/\/thinking on\|off/);
  });

  it('appends saved prompts when they are supplied', () => {
    const help = formatHelp(asSlashCommands([shortcut('Summarize page', 'Summarize the current page')]));
    expect(help).toContain('/summarize-page');
    expect(help).toContain('Summarize the current page');
  });
});

describe('resolveThinkingArg', () => {
  it('turns thinking on explicitly', () => {
    expect(resolveThinkingArg('on', false)).toBe(true);
    expect(resolveThinkingArg('SHOW', false)).toBe(true);
  });

  it('turns thinking off explicitly', () => {
    expect(resolveThinkingArg('off', true)).toBe(false);
    expect(resolveThinkingArg('Hide', true)).toBe(false);
  });

  it('toggles when no argument is given', () => {
    expect(resolveThinkingArg('', true)).toBe(false);
    expect(resolveThinkingArg('', false)).toBe(true);
  });

  it('toggles when the argument is not recognized', () => {
    expect(resolveThinkingArg('maybe', false)).toBe(true);
  });
});

describe('describeContext', () => {
  it('reports usage, the limit and the percentage', () => {
    const text = describeContext(12_400, 128_000, DEFAULT_SETTINGS);
    expect(text).toContain('12.4k');
    expect(text).toContain('128.0k');
    expect(text).toContain('(10%)');
  });

  it('mentions the auto-compaction threshold when auto-compaction is on', () => {
    const text = describeContext(1000, 100_000, { ...DEFAULT_SETTINGS, autoCompact: true, compactThreshold: 0.75 });
    expect(text).toContain('75%');
  });

  it('points at /compact when auto-compaction is off', () => {
    const text = describeContext(1000, 100_000, { ...DEFAULT_SETTINGS, autoCompact: false });
    expect(text).toContain('/compact');
  });

  it('does not divide by zero when the limit is unknown', () => {
    expect(describeContext(500, 0, DEFAULT_SETTINGS)).toContain('(0%)');
  });
});
