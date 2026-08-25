#!/usr/bin/env node
/**
 * Claude Free — Browser Bridge Relay
 *
 * A dependency-free local relay that connects MCP clients (Claude Desktop,
 * VS Code, Cursor, Windsurf, any CLI) to the Claude Free Chrome extension.
 *
 *   IDE / MCP client --stdio--> mcp-server --HTTP--> THIS RELAY
 *                                                       |
 *                                                  WebSocket
 *                                                       |
 *                                          Claude Free extension (MV3)
 *
 * MV3 service workers cannot listen on a port, but they can open outbound
 * WebSocket connections. So the extension dials in here and this process owns
 * the listening socket.
 *
 * Uses only node:http and node:crypto — no npm install required.
 *
 * Usage:  node bridge/server.mjs [--port 8472] [--verbose]
 */

import http from 'node:http';
import crypto from 'node:crypto';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES = 64 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;
const PING_INTERVAL_MS = 20_000;
const HOST = '127.0.0.1';

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : null;
}

const PORT = Number(argValue('--port') || process.env.CLAUDE_BRIDGE_PORT || 8472);
const VERBOSE = process.argv.includes('--verbose') || process.env.CLAUDE_BRIDGE_VERBOSE === '1';

// stdout is reserved; everything human-readable goes to stderr.
const log = (...a) => console.error('[bridge]', ...a);
const vlog = (...a) => { if (VERBOSE) console.error('[bridge]', ...a); };

/* ------------------------------------------------------------------ *
 * WebSocket frame codec (RFC 6455)
 * ------------------------------------------------------------------ */

/** Build an unmasked server->client frame. */
function buildFrame(opcode, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload ?? ''), 'utf8');
  const len = body.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = 0x80 | opcode;
  return Buffer.concat([header, body]);
}

/** Parse as many complete masked client frames as the buffer holds. */
function readFrames(buf) {
  const frames = [];
  let off = 0;
  while (off + 2 <= buf.length) {
    const b0 = buf[off];
    const b1 = buf[off + 1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let cursor = off + 2;

    if (len === 126) {
      if (cursor + 2 > buf.length) break;
      len = buf.readUInt16BE(cursor);
      cursor += 2;
    } else if (len === 127) {
      if (cursor + 8 > buf.length) break;
      const big = buf.readBigUInt64BE(cursor);
      if (big > BigInt(MAX_FRAME_BYTES)) throw new Error('Frame too large');
      len = Number(big);
      cursor += 8;
    }
    if (len > MAX_FRAME_BYTES) throw new Error('Frame too large');

    let maskKey = null;
    if (masked) {
      if (cursor + 4 > buf.length) break;
      maskKey = buf.subarray(cursor, cursor + 4);
      cursor += 4;
    }
    if (cursor + len > buf.length) break;

    const payload = Buffer.from(buf.subarray(cursor, cursor + len));
    if (maskKey) {
      for (let i = 0; i < payload.length; i++) payload[i] ^= maskKey[i & 3];
    }
    frames.push({ opcode, payload, fin });
    off = cursor + len;
  }
  return { frames, rest: buf.subarray(off) };
}

/* ------------------------------------------------------------------ *
 * Extension connection state
 * ------------------------------------------------------------------ */

let extension = null;            // { socket, info, connectedAt }
const pending = new Map();       // id -> { resolve, timer }
let nextId = 1;
let commandsForwarded = 0;

function sendToExtension(obj) {
  if (!extension) return false;
  try {
    extension.socket.write(buildFrame(0x1, JSON.stringify(obj)));
    return true;
  } catch (e) {
    log('write to extension failed:', e.message);
    return false;
  }
}

const NOT_CONNECTED =
  'Browser extension is not connected. Open Chrome with the Claude Free ' +
  'extension installed and enabled, then retry. The extension reconnects ' +
  'automatically within a few seconds.';

/** Forward one command to the extension and await its reply. */
function request(kind, action, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    if (!extension) {
      resolve({ ok: false, error: NOT_CONNECTED });
      return;
    }
    const id = String(nextId++);
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ ok: false, error: `Timed out after ${timeoutMs}ms waiting for the browser extension.` });
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    pending.set(id, { resolve, timer });
    commandsForwarded++;
    if (!sendToExtension({ t: 'cmd', id, kind, action })) {
      clearTimeout(timer);
      pending.delete(id);
      resolve({ ok: false, error: NOT_CONNECTED });
    }
  });
}

function handleExtensionMessage(text) {
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    vlog('ignoring non-JSON frame from extension');
    return;
  }
  if (msg.t === 'hello') {
    if (extension) {
      extension.info = { name: msg.name, version: msg.version, id: msg.id };
    }
    log(`extension connected: ${msg.name} v${msg.version}`);
    return;
  }
  if (msg.t === 'res' && typeof msg.id === 'string') {
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    clearTimeout(entry.timer);
    entry.resolve(msg);
  }
}

function dropExtension(reason) {
  if (!extension) return;
  log('extension disconnected:', reason);
  extension = null;
  for (const [id, entry] of pending) {
    clearTimeout(entry.timer);
    entry.resolve({ ok: false, error: 'Extension disconnected before replying.' });
    pending.delete(id);
  }
}

/* ------------------------------------------------------------------ *
 * HTTP API consumed by the MCP server
 * ------------------------------------------------------------------ */

function json(res, status, body) {
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': payload.length,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    Connection: 'close',
  });
  res.end(payload);
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function healthPayload() {
  return {
    status: 'ok',
    relay: { host: HOST, port: PORT, pid: process.pid, uptimeSec: Math.round(process.uptime()) },
    extension: extension
      ? {
          connected: true,
          name: extension.info?.name ?? null,
          version: extension.info?.version ?? null,
          connectedAt: extension.connectedAt,
        }
      : { connected: false },
    commandsForwarded,
    pending: pending.size,
  };
}

/** Run a list of computer actions in order, collecting per-step outcomes. */
async function runBatch(steps, stopOnFailure) {
  const out = [];
  for (let i = 0; i < steps.length; i++) {
    const raw = steps[i] ?? {};
    const { label, __timeoutMs, ...action } = raw;
    const startedAt = Date.now();
    const reply = await request('execute', action, Number(__timeoutMs) || DEFAULT_TIMEOUT_MS);
    out.push({
      index: i,
      label: label ?? action.action ?? `step ${i}`,
      ok: Boolean(reply.ok),
      result: reply.ok ? reply.result : undefined,
      error: reply.ok ? undefined : reply.error,
      durationMs: reply.durationMs ?? Date.now() - startedAt,
    });
    if (!reply.ok && stopOnFailure !== false) break;
  }
  return out;
}

const server = http.createServer(async (req, res) => {
  const url = (req.url || '/').split('?')[0];

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    });
    res.end();
    return;
  }

  try {
    if (req.method === 'GET' && (url === '/health' || url === '/')) {
      json(res, 200, healthPayload());
      return;
    }

    if (req.method === 'GET' && url === '/config') {
      const reply = await request('config', undefined, 15_000);
      json(res, 200, { ok: Boolean(reply.ok), config: reply.result, error: reply.error });
      return;
    }

    if (req.method === 'POST' && url === '/execute') {
      const body = await readBody(req);
      let action;
      try {
        action = body ? JSON.parse(body) : {};
      } catch {
        json(res, 400, { ok: false, error: 'Body is not valid JSON' });
        return;
      }
      if (!action || typeof action.action !== 'string') {
        json(res, 400, { ok: false, error: 'Missing required string field "action"' });
        return;
      }
      const timeoutMs = Number(action.__timeoutMs) || DEFAULT_TIMEOUT_MS;
      delete action.__timeoutMs;
      vlog('execute', action.action);
      const reply = await request('execute', action, timeoutMs);
      json(res, 200, {
        ok: Boolean(reply.ok),
        result: reply.result,
        error: reply.error,
        durationMs: reply.durationMs,
      });
      return;
    }

    if (req.method === 'POST' && url === '/batch') {
      const body = await readBody(req);
      let parsed;
      try {
        parsed = body ? JSON.parse(body) : {};
      } catch {
        json(res, 400, { ok: false, error: 'Body is not valid JSON' });
        return;
      }
      const steps = Array.isArray(parsed.steps) ? parsed.steps : null;
      if (!steps || steps.length === 0) {
        json(res, 400, { ok: false, error: 'Body must contain a non-empty "steps" array' });
        return;
      }
      vlog(`batch of ${steps.length} step(s)`);
      const results = await runBatch(steps, parsed.stopOnFailure);
      json(res, 200, {
        ok: results.length === steps.length && results.every((r) => r.ok),
        steps: results,
      });
      return;
    }

    json(res, 404, {
      ok: false,
      error: `No route for ${req.method} ${url}`,
      routes: ['GET /health', 'GET /config', 'POST /execute', 'POST /batch', 'WS /extension'],
    });
  } catch (e) {
    json(res, 500, { ok: false, error: e?.message || String(e) });
  }
});

/* ------------------------------------------------------------------ *
 * WebSocket upgrade — the extension dials in here
 * ------------------------------------------------------------------ */

server.on('upgrade', (req, socket) => {
  const url = (req.url || '/').split('?')[0];
  const key = req.headers['sec-websocket-key'];
  const upgradeHeader = String(req.headers.upgrade || '').toLowerCase();

  if (url !== '/extension' || upgradeHeader !== 'websocket' || !key) {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }

  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );
  socket.setNoDelay(true);

  if (extension) {
    log('replacing previous extension connection');
    try {
      extension.socket.destroy();
    } catch {
      /* already gone */
    }
  }
  extension = { socket, info: null, connectedAt: Date.now() };

  let buf = Buffer.alloc(0);
  let fragmentOpcode = 0;
  let fragments = [];

  const deliver = (opcode, payload) => {
    if (opcode === 0x1 || opcode === 0x2) handleExtensionMessage(payload.toString('utf8'));
  };

  socket.on('data', (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    let parsed;
    try {
      parsed = readFrames(buf);
    } catch (e) {
      log('protocol error:', e.message);
      socket.destroy();
      return;
    }
    buf = parsed.rest;

    for (const frame of parsed.frames) {
      const { opcode, payload, fin } = frame;

      if (opcode === 0x8) {
        try {
          socket.write(buildFrame(0x8, Buffer.alloc(0)));
        } catch {
          /* peer already gone */
        }
        socket.destroy();
        return;
      }
      if (opcode === 0x9) {
        try {
          socket.write(buildFrame(0xa, payload));
        } catch {
          /* ignore */
        }
        continue;
      }
      if (opcode === 0xa) continue;

      if (opcode === 0x0) {
        fragments.push(payload);
        if (fin) {
          deliver(fragmentOpcode, Buffer.concat(fragments));
          fragments = [];
          fragmentOpcode = 0;
        }
        continue;
      }

      if (fin) {
        deliver(opcode, payload);
      } else {
        fragmentOpcode = opcode;
        fragments = [payload];
      }
    }
  });

  /* A peer that vanishes without sending a WS close frame (browser crash,
   * Chrome killed, machine slept) only ever gives us 'end': the socket is
   * detached from the HTTP server, so half-open is allowed and neither
   * 'close' nor 'error' fires while it stays nominally writable. Without
   * this handler the relay would keep advertising a dead extension. */
  socket.on('end', () => {
    if (extension && extension.socket === socket) dropExtension('peer closed the connection');
    socket.destroy();
  });
  socket.on('close', () => {
    if (extension && extension.socket === socket) dropExtension('socket closed');
  });
  socket.on('error', (e) => {
    if (extension && extension.socket === socket) dropExtension(e.message);
  });
});

/* Periodic ping: proves liveness and keeps the MV3 service worker awake
 * (Chrome 116+ counts WebSocket activity toward service-worker lifetime). */
const pingTimer = setInterval(() => {
  if (!extension) return;
  try {
    extension.socket.write(buildFrame(0x9, Buffer.alloc(0)));
  } catch {
    dropExtension('ping failed');
  }
}, PING_INTERVAL_MS);
if (typeof pingTimer.unref === 'function') pingTimer.unref();

/* ------------------------------------------------------------------ *
 * Lifecycle
 * ------------------------------------------------------------------ */

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    log(`port ${PORT} is already in use — assuming another relay is running. Exiting.`);
    process.exit(0);
  }
  log('fatal server error:', e.message);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  log(`listening  http://${HOST}:${PORT}  (ws://${HOST}:${PORT}/extension)`);
  log('waiting for the Claude Free extension to connect…');
});

function shutdown(signal) {
  log(`${signal} received, shutting down`);
  clearInterval(pingTimer);
  try {
    if (extension) extension.socket.destroy();
  } catch {
    /* ignore */
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
