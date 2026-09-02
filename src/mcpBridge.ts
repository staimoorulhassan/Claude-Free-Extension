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

import type { BridgeCommand, BridgeExecutor } from './lib/bridgeProtocol';
import { describeError, handleBridgeCommand, isBridgeCommand } from './lib/bridgeProtocol';

export const BRIDGE_HOST = '127.0.0.1';
export const BRIDGE_PORT = 8472;
const BRIDGE_URL = `ws://${BRIDGE_HOST}:${BRIDGE_PORT}/extension`;

const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

type Executor = BridgeExecutor;

let socket: WebSocket | null = null;
let executor: Executor | null = null;
let reconnectDelay = RECONNECT_MIN_MS;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let stopped = false;
let connectedAt: number | null = null;
let commandsHandled = 0;
let lastError: string | null = null;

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
  await handleBridgeCommand(cmd, {
    executor,
    send,
    onHandled: () => {
      commandsHandled++;
    },
  });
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
    lastError = describeError(e);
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
    let parsed: unknown;
    try {
      parsed = JSON.parse(typeof event.data === 'string' ? event.data : '');
    } catch {
      return;
    }
    if (!isBridgeCommand(parsed)) return;
    const cmd = parsed;
    onCommand(cmd).catch((e: unknown) => {
      send({ t: 'res', id: cmd.id, ok: false, error: describeError(e) });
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
