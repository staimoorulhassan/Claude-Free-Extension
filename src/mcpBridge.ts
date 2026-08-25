/**
 * MCP / IDE Bridge — extension side (WebSocket client)
 *
 * Manifest V3 service workers CANNOT listen on a TCP port
 * (chrome.sockets.* is a removed Chrome Apps API). They CAN, however, open
 * outbound WebSocket connections. So the topology is inverted:
 *
 *   IDE / MCP client  --stdio-->  mcp-server  --HTTP-->  bridge relay
 *                                                            |
 *                                                       WebSocket
 *                                                            |
 *                                                      THIS extension
 *
 * The relay (bridge/server.mjs) listens on 127.0.0.1:8472 and simply forwards
 * commands to whichever extension is connected, then returns the reply.
 */

import type { ComputerAction, ComputerToolResult } from './lib/computer-use';
import type { AppSettings } from './lib/types';
import { DEFAULT_SETTINGS } from './lib/types';

export const BRIDGE_HOST = '127.0.0.1';
export const BRIDGE_PORT = 8472;
const BRIDGE_URL = `ws://${BRIDGE_HOST}:${BRIDGE_PORT}/extension`;

const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

type Executor = (action: ComputerAction) => Promise<ComputerToolResult[]>;

interface BridgeCommand {
  t: 'cmd';
  id: string;
  kind: 'execute' | 'config' | 'ping';
  action?: ComputerAction;
}

let socket: WebSocket | null = null;
let executor: Executor | null = null;
let reconnectDelay = RECONNECT_MIN_MS;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let stopped = false;
let connectedAt: number | null = null;
let commandsHandled = 0;
let lastError: string | null = null;

/** Snapshot of the extension's own model config, with secrets stripped. */
async function readSafeConfig(): Promise<Record<string, unknown>> {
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

function send(payload: unknown): void {
  if (socket && socket.readyState === WebSocket.OPEN) {
    try {
      socket.send(JSON.stringify(payload));
    } catch (e) {
      console.error('[MCP Bridge] send failed:', e);
    }
  }
}

async function onCommand(cmd: BridgeCommand): Promise<void> {
  if (cmd.kind === 'ping') {
    send({ t: 'res', id: cmd.id, ok: true, result: { pong: true } });
    return;
  }

  if (cmd.kind === 'config') {
    try {
      send({ t: 'res', id: cmd.id, ok: true, result: await readSafeConfig() });
    } catch (e) {
      send({ t: 'res', id: cmd.id, ok: false, error: describe(e) });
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
      commandsHandled++;
      send({ t: 'res', id: cmd.id, ok: true, result, durationMs: Date.now() - startedAt });
    } catch (e) {
      commandsHandled++;
      send({
        t: 'res',
        id: cmd.id,
        ok: false,
        error: describe(e),
        durationMs: Date.now() - startedAt,
      });
    }
    return;
  }

  send({ t: 'res', id: cmd.id, ok: false, error: `Unknown command kind: ${String(cmd.kind)}` });
}

function describe(e: unknown): string {
  if (e instanceof Error) return e.message || e.name;
  const s = String(e);
  return s === '[object Object]' ? JSON.stringify(e) : s;
}

function scheduleReconnect(): void {
  if (stopped || reconnectTimer) return;
  const delay = reconnectDelay;
  reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);
}

function connect(): void {
  if (stopped) return;
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }

  let ws: WebSocket;
  try {
    ws = new WebSocket(BRIDGE_URL);
  } catch (e) {
    lastError = describe(e);
    scheduleReconnect();
    return;
  }
  socket = ws;

  ws.onopen = () => {
    reconnectDelay = RECONNECT_MIN_MS;
    connectedAt = Date.now();
    lastError = null;
    const manifest = chrome.runtime.getManifest();
    send({ t: 'hello', name: manifest.name, version: manifest.version, id: chrome.runtime.id });
    console.log(`[MCP Bridge] Connected to relay at ${BRIDGE_URL}`);
  };

  ws.onmessage = (event: MessageEvent) => {
    let cmd: BridgeCommand;
    try {
      cmd = JSON.parse(typeof event.data === 'string' ? event.data : '') as BridgeCommand;
    } catch {
      return;
    }
    if (!cmd || cmd.t !== 'cmd' || typeof cmd.id !== 'string') return;
    onCommand(cmd).catch((e: unknown) => {
      send({ t: 'res', id: cmd.id, ok: false, error: describe(e) });
    });
  };

  ws.onerror = () => {
    // The relay simply is not running yet; that is the normal case, so this is
    // deliberately quiet. onclose follows and drives the retry.
    lastError = `Relay unreachable at ${BRIDGE_URL}`;
  };

  ws.onclose = () => {
    if (socket === ws) socket = null;
    connectedAt = null;
    scheduleReconnect();
  };
}

/** Start the bridge. Safe to call repeatedly; only the first call takes effect. */
export async function startMcpBridge(handleComputerUse: Executor): Promise<void> {
  executor = handleComputerUse;
  stopped = false;
  connect();
}

export async function stopMcpBridge(): Promise<void> {
  stopped = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (socket) {
    try {
      socket.close();
    } catch {
      /* already closing */
    }
    socket = null;
  }
  connectedAt = null;
}

export function getMcpBridgeStatus(): {
  connected: boolean;
  url: string;
  host: string;
  port: number;
  connectedAt: number | null;
  commandsHandled: number;
  lastError: string | null;
} {
  return {
    connected: socket !== null && socket.readyState === WebSocket.OPEN,
    url: BRIDGE_URL,
    host: BRIDGE_HOST,
    port: BRIDGE_PORT,
    connectedAt,
    commandsHandled,
    lastError,
  };
}
