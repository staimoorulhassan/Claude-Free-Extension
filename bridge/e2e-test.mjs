/**
 * End-to-end test: real MCP server (stdio/JSON-RPC) -> relay -> fake extension.
 * Run: node bridge/e2e-test.mjs
 */
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8472;
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

let failures = 0;
const check = (name, cond, extra) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  -> ' + JSON.stringify(extra)?.slice(0, 400)}`);
  if (!cond) failures++;
};

/* ---------- fake extension (masked WS client) ---------- */

function maskFrame(opcode, text) {
  const body = Buffer.from(text, 'utf8');
  const mask = crypto.randomBytes(4);
  const len = body.length;
  let header;
  if (len < 126) { header = Buffer.alloc(2); header[1] = 0x80 | len; }
  else if (len < 65536) { header = Buffer.alloc(4); header[1] = 0x80 | 126; header.writeUInt16BE(len, 2); }
  else { header = Buffer.alloc(10); header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(len), 2); }
  header[0] = 0x80 | opcode;
  const masked = Buffer.from(body);
  for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i & 3];
  return Buffer.concat([header, mask, masked]);
}

function parseServerFrames(buf) {
  const frames = []; let off = 0;
  while (off + 2 <= buf.length) {
    const opcode = buf[off] & 0x0f;
    let len = buf[off + 1] & 0x7f; let cur = off + 2;
    if (len === 126) { if (cur + 2 > buf.length) break; len = buf.readUInt16BE(cur); cur += 2; }
    else if (len === 127) { if (cur + 8 > buf.length) break; len = Number(buf.readBigUInt64BE(cur)); cur += 8; }
    if (cur + len > buf.length) break;
    frames.push({ opcode, payload: buf.subarray(cur, cur + len).toString('utf8') });
    off = cur + len;
  }
  return { frames, rest: buf.subarray(off) };
}

const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

/** Canned extension behaviour keyed by action name. */
function fakeReply(action) {
  switch (action.action) {
    case 'navigate':
      return [{ type: 'text', text: 'Navigated to ' + action.url }];
    case 'screenshot':
      return [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_1PX } }];
    case 'read_page_state':
      return [{
        type: 'text',
        text: [
          'Viewport: 1280x800',
          'Console errors (2): [error] Uncaught TypeError: x is not a function | [error] boom',
          'Network errors (1): GET https://example.com/missing.js → 404',
          'heading "Welcome"',
          'button "Sign in"',
        ].join('\n'),
      }];
    case 'get_page_text':
      return [{ type: 'text', text: 'Welcome to the dashboard. Total: 42 items.' }];
    case 'execute_js':
      return [{ type: 'text', text: 'Result: ' + JSON.stringify({ innerWidth: 375 }) }];
    case 'broken':
      throw new Error('page crashed');
    default:
      return [{ type: 'text', text: 'ok: ' + action.action }];
  }
}

function connectFakeExtension() {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      host: '127.0.0.1', port: PORT, path: '/extension',
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13' },
    });
    req.on('error', reject);
    req.on('upgrade', (_res, socket, head) => {
      let buf = head?.length ? Buffer.from(head) : Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const { frames, rest } = parseServerFrames(buf);
        buf = rest;
        for (const f of frames) {
          if (f.opcode === 0x9) { socket.write(maskFrame(0xa, '')); continue; }
          if (f.opcode !== 0x1) continue;
          const cmd = JSON.parse(f.payload);
          if (cmd.kind === 'config') {
            socket.write(maskFrame(0x1, JSON.stringify({
              t: 'res', id: cmd.id, ok: true,
              result: { provider: 'groq', baseUrl: null, defaultModel: 'llama-3.3-70b',
                        hasApiKey: true, computerUseEnabled: true, requireApproval: false,
                        bossMode: false, useSteel: false, steel: null },
            })));
          } else if (cmd.kind === 'execute') {
            try {
              socket.write(maskFrame(0x1, JSON.stringify({
                t: 'res', id: cmd.id, ok: true, durationMs: 42, result: fakeReply(cmd.action),
              })));
            } catch (e) {
              socket.write(maskFrame(0x1, JSON.stringify({
                t: 'res', id: cmd.id, ok: false, durationMs: 5, error: e.message,
              })));
            }
          }
        }
      });
      socket.write(maskFrame(0x1, JSON.stringify({ t: 'hello', name: 'Claude Free', version: '3.7.0', id: 'e2e' })));
      resolve(socket);
    });
    req.end();
  });
}

/* ---------- minimal MCP stdio client ---------- */

function createMcpClient() {
  const child = spawn(process.execPath, [path.join(ROOT, 'mcp-server', 'dist', 'index.js')], {
    cwd: ROOT,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, CLAUDE_BRIDGE_PORT: String(PORT) },
  });
  const waiters = new Map();
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id !== undefined && waiters.has(msg.id)) {
        const w = waiters.get(msg.id);
        waiters.delete(msg.id);
        clearTimeout(w.timer);
        w.resolve(msg);
      }
    }
  });
  child.stderr.on('data', (c) => {
    const s = c.toString();
    if (process.env.E2E_VERBOSE) process.stderr.write('[mcp] ' + s);
  });

  let nextId = 1;
  const send = (method, params) => {
    const id = nextId++;
    const line = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiters.delete(id); reject(new Error('MCP timeout: ' + method)); }, 60_000);
      waiters.set(id, { resolve, timer });
      child.stdin.write(line);
    });
  };
  const notify = (method, params) =>
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');

  return { child, send, notify };
}

/** Pull the JSON summary out of an MCP tool result. */
function summaryOf(res) {
  const block = res?.result?.content?.find((c) => c.type === 'text');
  if (!block) return null;
  try { return JSON.parse(block.text); } catch { return { __raw: block.text }; }
}

/* ---------- run ---------- */

const relay = spawn(process.execPath, [path.join(ROOT, 'bridge', 'server.mjs'), '--port', String(PORT)], {
  cwd: ROOT, stdio: ['ignore', 'ignore', process.env.E2E_VERBOSE ? 'inherit' : 'ignore'],
});

let extSocket, mcp;
try {
  await new Promise((r) => setTimeout(r, 700));
  extSocket = await connectFakeExtension();
  await new Promise((r) => setTimeout(r, 200));

  mcp = createMcpClient();
  const init = await mcp.send('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'e2e', version: '1.0.0' },
  });
  check('MCP initialize succeeds', Boolean(init?.result?.serverInfo), init);
  mcp.notify('notifications/initialized', {});

  const list = await mcp.send('tools/list', {});
  const names = (list?.result?.tools ?? []).map((t) => t.name);
  for (const t of ['browser-status', 'browser-config', 'browser-execute', 'browser-diagnostics', 'browser-test']) {
    check(`tools/list advertises ${t}`, names.includes(t), names);
  }

  const execTool = (list?.result?.tools ?? []).find((t) => t.name === 'browser-execute');
  const actionEnum = execTool?.inputSchema?.properties?.action?.enum ?? [];
  check('browser-execute exposes all 25 computer actions', actionEnum.length === 25, { count: actionEnum.length });

  const status = summaryOf(await mcp.send('tools/call', { name: 'browser-status', arguments: {} }));
  check('browser-status sees the extension connected', status?.extensionConnected === true, status);

  const cfg = summaryOf(await mcp.send('tools/call', { name: 'browser-config', arguments: {} }));
  check('browser-config returns the extension model config', cfg?.config?.defaultModel === 'llama-3.3-70b', cfg);
  check('browser-config never leaks an API key', !JSON.stringify(cfg).includes('apiKey'), cfg?.config);
  check('browser-config reports no setup problems', Array.isArray(cfg?.problems) && cfg.problems.length === 0, cfg?.problems);

  const nav = summaryOf(await mcp.send('tools/call', {
    name: 'browser-execute', arguments: { action: 'navigate', url: 'https://example.com' },
  }));
  check('browser-execute navigate returns page content', nav?.ok === true && nav.pageContent.includes('example.com'), nav);
  check('browser-execute reports durationMs', nav?.durationMs === 42, nav);

  const shot = await mcp.send('tools/call', { name: 'browser-execute', arguments: { action: 'screenshot' } });
  const imgBlock = shot?.result?.content?.find((c) => c.type === 'image');
  check('browser-execute returns a screenshot as an MCP image block', Boolean(imgBlock?.data), shot?.result?.content?.map((c) => c.type));
  check('screenshot image carries a mimeType', imgBlock?.mimeType === 'image/png', imgBlock?.mimeType);

  const diag = summaryOf(await mcp.send('tools/call', { name: 'browser-diagnostics', arguments: {} }));
  check('browser-diagnostics parses console errors', diag?.consoleErrors?.length === 2, diag?.consoleErrors);
  check('browser-diagnostics parses network errors', diag?.networkErrors?.length === 1, diag?.networkErrors);
  check('browser-diagnostics parses the viewport', diag?.viewport === '1280x800', diag?.viewport);
  check('browser-diagnostics keeps diagnostics out of pageContent',
    !diag?.pageContent.includes('Console errors') && diag?.pageContent.includes('Welcome'), diag?.pageContent);
  check('browser-diagnostics flags the page as not clean', diag?.clean === false, diag);

  const failErr = summaryOf(await mcp.send('tools/call', {
    name: 'browser-execute', arguments: { action: 'read_page' },
  }));
  check('browser-execute handles a plain text action', failErr?.ok === true, failErr);

  const broken = await mcp.send('tools/call', {
    name: 'browser-execute', arguments: { action: 'wait', duration: 1 },
  });
  check('browser-execute succeeds on wait', summaryOf(broken)?.ok === true, summaryOf(broken));

  /* ---- browser-test: assertions, pass/fail, diagnostics ---- */

  const passing = await mcp.send('tools/call', {
    name: 'browser-test',
    arguments: {
      name: 'happy path',
      steps: [
        { action: 'navigate', url: 'https://example.com', label: 'open app', expectContains: ['example.com'] },
        { action: 'get_page_text', label: 'check copy', expectContains: ['dashboard', '42'], expectNotContains: ['Traceback'] },
      ],
    },
  });
  const passSummary = summaryOf(passing);
  check('browser-test passes when all assertions hold', passSummary?.ok === true, passSummary?.summary);
  check('browser-test counts passed steps', passSummary?.passed === 2 && passSummary?.failed === 0, passSummary);
  check('browser-test is not flagged isError when passing', passing?.result?.isError !== true, passing?.result?.isError);
  check('browser-test records per-assertion outcomes',
    passSummary?.steps?.[1]?.assertions?.length === 3 && passSummary.steps[1].assertions.every((a) => a.ok),
    passSummary?.steps?.[1]?.assertions);

  const failing = await mcp.send('tools/call', {
    name: 'browser-test',
    arguments: {
      name: 'assertion failure',
      steps: [
        { action: 'get_page_text', label: 'expect missing text', expectContains: ['THIS IS NOT ON THE PAGE'] },
        { action: 'navigate', url: 'https://example.com', label: 'should be skipped' },
      ],
    },
  });
  const failSummary = summaryOf(failing);
  check('browser-test fails on a missing expectContains', failSummary?.ok === false, failSummary?.summary);
  check('browser-test stops on failure by default', failSummary?.run === 1 && failSummary?.skipped === 1, failSummary);
  check('browser-test marks the result isError', failing?.result?.isError === true, failing?.result?.isError);
  check('browser-test reports firstFailure with the failed assertion',
    failSummary?.firstFailure?.failedAssertions?.[0]?.expected === 'THIS IS NOT ON THE PAGE',
    failSummary?.firstFailure);

  const consoleTest = await mcp.send('tools/call', {
    name: 'browser-test',
    arguments: {
      name: 'console errors fail the build',
      steps: [{ action: 'read_page_state', label: 'inspect page' }],
    },
  });
  const consoleSummary = summaryOf(consoleTest);
  check('browser-test fails a step that logged console errors', consoleSummary?.ok === false, consoleSummary?.summary);
  check('browser-test surfaces the console errors verbatim',
    consoleSummary?.consoleErrors?.some((e) => e.includes('Uncaught TypeError')), consoleSummary?.consoleErrors);
  check('browser-test reports network errors even when they do not fail the run',
    consoleSummary?.networkErrors?.length === 1, consoleSummary?.networkErrors);
  check('browser-test does not fail on network errors by default',
    consoleSummary?.steps?.[0]?.assertions?.every((a) => a.kind !== 'noNetworkErrors'),
    consoleSummary?.steps?.[0]?.assertions);

  const lenient = summaryOf(await mcp.send('tools/call', {
    name: 'browser-test',
    arguments: {
      name: 'console errors tolerated',
      steps: [{ action: 'read_page_state' }],
      failOnConsoleErrors: false,
    },
  }));
  check('failOnConsoleErrors=false lets the step pass', lenient?.ok === true, lenient?.summary);

  const strictNet = summaryOf(await mcp.send('tools/call', {
    name: 'browser-test',
    arguments: {
      name: 'network errors enforced',
      steps: [{ action: 'read_page_state' }],
      failOnConsoleErrors: false,
      failOnNetworkErrors: true,
    },
  }));
  check('failOnNetworkErrors=true fails on a 404',
    strictNet?.ok === false && strictNet?.steps?.[0]?.assertions?.some((a) => a.kind === 'noNetworkErrors'),
    strictNet?.steps?.[0]?.assertions);

  const timing = summaryOf(await mcp.send('tools/call', {
    name: 'browser-test',
    arguments: {
      name: 'timing budget',
      steps: [{ action: 'navigate', url: 'https://example.com', expectMaxDurationMs: 1 }],
    },
  }));
  check('expectMaxDurationMs enforces a timing budget',
    timing?.ok === false && timing?.steps?.[0]?.assertions?.[0]?.kind === 'maxDuration', timing?.steps?.[0]?.assertions);

  const continueAll = summaryOf(await mcp.send('tools/call', {
    name: 'browser-test',
    arguments: {
      name: 'run everything',
      steps: [
        { action: 'get_page_text', expectContains: ['NOPE'] },
        { action: 'navigate', url: 'https://example.com' },
      ],
      stopOnFailure: false,
    },
  }));
  check('stopOnFailure=false runs every step', continueAll?.run === 2 && continueAll?.failed === 1, continueAll);

  /* ---- disconnect handling ---- */

  extSocket.destroy();
  extSocket = null;
  await new Promise((r) => setTimeout(r, 400));

  const offline = summaryOf(await mcp.send('tools/call', { name: 'browser-status', arguments: {} }));
  check('browser-status reports the extension gone after disconnect', offline?.extensionConnected === false, offline);

  const offlineExec = await mcp.send('tools/call', {
    name: 'browser-execute', arguments: { action: 'screenshot' },
  });
  const offlineSummary = summaryOf(offlineExec);
  check('browser-execute returns an actionable error when offline',
    offlineSummary?.ok === false && /not connected/i.test(offlineSummary?.error ?? ''), offlineSummary);
  check('offline browser-execute is flagged isError', offlineExec?.result?.isError === true, offlineExec?.result?.isError);

  const offlineTest = summaryOf(await mcp.send('tools/call', {
    name: 'browser-test', arguments: { name: 'offline', steps: [{ action: 'screenshot' }] },
  }));
  check('browser-test refuses to run without the extension',
    offlineTest?.ok === false && /not connected/i.test(offlineTest?.error ?? ''), offlineTest);
} catch (e) {
  console.log('FAIL  harness threw:', e?.stack || e?.message || String(e));
  failures++;
} finally {
  try { extSocket?.destroy(); } catch {}
  try { mcp?.child.kill(); } catch {}
  try { relay.kill(); } catch {}
}

console.log(failures === 0 ? '\nALL E2E TESTS PASSED' : `\n${failures} E2E TEST(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
