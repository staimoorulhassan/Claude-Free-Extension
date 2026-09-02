import type { AppSettings, ComputerAction, ComputerToolResult } from './types';
import { DEFAULT_SETTINGS } from './types';

/**
 * The command protocol both bridge transports speak (spec 002-official-parity FR-064).
 * The WebSocket relay ([mcpBridge.ts](../mcpBridge.ts)) and the native-messaging host
 * ([nativeBridge.ts](./nativeBridge.ts)) frame commands identically, so the handling
 * lives here once instead of being duplicated per transport.
 *
 * `kind` is a closed set on purpose: the relay rejects anything else, so every new
 * capability arrives as a new `action` string on the existing `execute` kind
 * (contracts/mcp-target.md §5).
 */

export type BridgeCommandKind = 'execute' | 'config' | 'ping';

export interface BridgeCommand {
  t: 'cmd';
  id: string;
  kind: BridgeCommandKind;
  action?: ComputerAction;
}

export type BridgeExecutor = (action: ComputerAction) => Promise<ComputerToolResult[]>;

export function describeError(e: unknown): string {
  if (e instanceof Error) return e.message || e.name;
  const s = String(e);
  return s === '[object Object]' ? JSON.stringify(e) : s;
}

/** Snapshot of the extension's own model config, with secrets stripped. */
export async function readSafeConfig(): Promise<Record<string, unknown>> {
  const { settings } = await chrome.storage.local.get('settings');
  const s = (settings as AppSettings | undefined) ?? DEFAULT_SETTINGS;
  return {
    provider: s.provider?.provider ?? 'unknown',
    baseUrl: s.provider?.baseURL ?? null,
    defaultModel: s.provider?.defaultModel ?? 'unknown',
    hasApiKey: Boolean(s.provider?.apiKey),
    computerUseEnabled: s.computerUseEnabled ?? false,
    requireApproval: s.requireApproval ?? true,
    bossMode: s.bossMode ?? false,
    useSteel: s.useSteel ?? false,
    steel: s.useSteel
      ? {
          hasApiKey: Boolean(s.steel?.apiKey),
          solveCaptcha: s.steel?.solveCaptcha ?? false,
          region: s.steel?.region ?? null,
        }
      : null,
  };
}

export function isBridgeCommand(value: unknown): value is BridgeCommand {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return v.t === 'cmd' && typeof v.id === 'string';
}

export interface BridgeHandlerDeps {
  executor: BridgeExecutor | null;
  send: (payload: unknown) => void;
  /** Called once per `execute` command, successful or not, for status counters. */
  onHandled?: () => void;
}

/** Runs one command and sends exactly one response. Errors become `ok: false`
 * payloads — a bridge command must never reject into the transport. */
export async function handleBridgeCommand(cmd: BridgeCommand, deps: BridgeHandlerDeps): Promise<void> {
  const { executor, send, onHandled } = deps;

  if (cmd.kind === 'ping') {
    send({ t: 'res', id: cmd.id, ok: true, result: { pong: true } });
    return;
  }

  if (cmd.kind === 'config') {
    try {
      send({ t: 'res', id: cmd.id, ok: true, result: await readSafeConfig() });
    } catch (e) {
      send({ t: 'res', id: cmd.id, ok: false, error: describeError(e) });
    }
    return;
  }

  if (cmd.kind === 'execute') {
    if (!executor) {
      send({ t: 'res', id: cmd.id, ok: false, error: 'Extension executor not ready' });
      return;
    }
    if (!cmd.action || typeof cmd.action.action !== 'string') {
      send({ t: 'res', id: cmd.id, ok: false, error: 'Missing or invalid "action" field' });
      return;
    }
    const startedAt = Date.now();
    try {
      const result = await executor(cmd.action);
      onHandled?.();
      send({ t: 'res', id: cmd.id, ok: true, result, durationMs: Date.now() - startedAt });
    } catch (e) {
      onHandled?.();
      send({ t: 'res', id: cmd.id, ok: false, error: describeError(e), durationMs: Date.now() - startedAt });
    }
    return;
  }

  send({ t: 'res', id: cmd.id, ok: false, error: `Unknown command kind: ${String(cmd.kind)}` });
}
