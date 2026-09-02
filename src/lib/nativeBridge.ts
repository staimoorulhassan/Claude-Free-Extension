/**
 * Native-messaging transport — the second way an MCP client can reach the
 * extension (spec 002-official-parity FR-042/FR-043).
 *
 *   IDE / MCP client --stdio--> host process --native messaging--> THIS extension
 *
 * It runs **alongside** [mcpBridge.ts](../mcpBridge.ts), not instead of it: both
 * speak the frame protocol in [bridgeProtocol.ts](./bridgeProtocol.ts), so a
 * command arriving over either path is handled identically. Off unless
 * `settings.nativeMessagingEnabled` is true, because a user without a host
 * manifest installed would otherwise get a permanent connection error.
 */

import type { BridgeExecutor } from './bridgeProtocol';
import { describeError, handleBridgeCommand, isBridgeCommand } from './bridgeProtocol';

/** Host manifest `name`. Native-messaging names allow only lowercase letters,
 * digits, underscores and dots — no hyphens. README (T095) carries the sample
 * manifest and the per-platform install path. */
export const NATIVE_HOST_NAME = 'com.claude_free.bridge';

const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

/** A disconnect carrying one of these is fatal — the host is not installed or
 * this extension is not in its `allowed_origins`. Retrying cannot fix either,
 * so the bridge stays down instead of looping forever. */
const FATAL_DISCONNECT = /not found|forbidden|not allowed|invalid name|access to the specified/i;

let port: chrome.runtime.Port | null = null;
let executor: BridgeExecutor | null = null;
let reconnectDelay = RECONNECT_MIN_MS;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let stopped = true;
let connectedAt: number | null = null;
let commandsHandled = 0;
let lastError: string | null = null;

export function isNativeMessagingSupported(): boolean {
  return typeof chrome !== 'undefined' && typeof chrome.runtime?.connectNative === 'function';
}

function send(payload: unknown): void {
  if (!port) return;
  try {
    port.postMessage(payload);
  } catch (e) {
    lastError = describeError(e);
  }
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
  if (stopped || port) return;
  if (!isNativeMessagingSupported()) {
    lastError = 'chrome.runtime.connectNative is unavailable';
    stopped = true;
    return;
  }

  let p: chrome.runtime.Port;
  try {
    p = chrome.runtime.connectNative(NATIVE_HOST_NAME);
  } catch (e) {
    lastError = describeError(e);
    scheduleReconnect();
    return;
  }
  port = p;
  connectedAt = Date.now();
  lastError = null;

  p.onMessage.addListener((raw: unknown) => {
    if (!isBridgeCommand(raw)) return;
    const cmd = raw;
    reconnectDelay = RECONNECT_MIN_MS;
    handleBridgeCommand(cmd, {
      executor,
      send,
      onHandled: () => {
        commandsHandled++;
      },
    }).catch((e: unknown) => {
      send({ t: 'res', id: cmd.id, ok: false, error: describeError(e) });
    });
  });

  p.onDisconnect.addListener(() => {
    const message = chrome.runtime.lastError?.message ?? null;
    if (port === p) port = null;
    connectedAt = null;
    if (message) lastError = message;
    if (message && FATAL_DISCONNECT.test(message)) {
      stopped = true;
      return;
    }
    scheduleReconnect();
  });

  const manifest = chrome.runtime.getManifest();
  send({ t: 'hello', name: manifest.name, version: manifest.version, id: chrome.runtime.id });
}

/** Start the native transport. Safe to call repeatedly. */
export function startNativeBridge(handleComputerUse: BridgeExecutor): void {
  executor = handleComputerUse;
  stopped = false;
  reconnectDelay = RECONNECT_MIN_MS;
  connect();
}

export function stopNativeBridge(): void {
  stopped = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (port) {
    try {
      port.disconnect();
    } catch {
      /* already gone */
    }
    port = null;
  }
  connectedAt = null;
}

export function getNativeBridgeStatus(): {
  connected: boolean;
  hostName: string;
  supported: boolean;
  connectedAt: number | null;
  commandsHandled: number;
  lastError: string | null;
} {
  return {
    connected: port !== null,
    hostName: NATIVE_HOST_NAME,
    supported: isNativeMessagingSupported(),
    connectedAt,
    commandsHandled,
    lastError,
  };
}
