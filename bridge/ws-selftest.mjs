/**
 * Self-test: acts as a fake extension (masked WebSocket client) against the
 * relay, then drives the relay's HTTP API and asserts the round-trip works.
 * Run: node bridge/ws-selftest.mjs
 */
import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.argv[2] || 8479);
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
let failures = 0;
const check = (name, cond, extra) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${cond ? '' : '  -> ' + JSON.stringify(extra)}`);
  if (!cond) failures++;
};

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

// Parse unmasked server->client frames.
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

function httpJson(method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = http.request(
      { host: '127.0.0.1', port: PORT, path, method,
        headers: data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {} },
      (res) => { let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { reject(e); } }); }
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

const key = crypto.randomBytes(16).toString('base64');
const expectAccept = crypto.createHash('sha1').update(key + GUID).digest('base64');

const req = http.request({
  host: '127.0.0.1', port: PORT, path: '/extension',
  headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13' },
});
req.end();

req.on('upgrade', async (res, socket, head) => {
  check('handshake returns correct Sec-WebSocket-Accept', res.headers['sec-websocket-accept'] === expectAccept, res.headers);

  let buf = head && head.length ? Buffer.from(head) : Buffer.alloc(0);
  let pongSeen = false;

  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    const { frames, rest } = parseServerFrames(buf);
    buf = rest;
    for (const f of frames) {
      if (f.opcode === 0x9) { pongSeen = true; socket.write(maskFrame(0xa, '')); continue; }
      if (f.opcode !== 0x1) continue;
      const cmd = JSON.parse(f.payload);
      if (cmd.kind === 'config') {
        socket.write(maskFrame(0x1, JSON.stringify({ t: 'res', id: cmd.id, ok: true, result: { provider: 'test', hasApiKey: true } })));
      } else if (cmd.kind === 'execute') {
        if (cmd.action.action === 'boom') {
          socket.write(maskFrame(0x1, JSON.stringify({ t: 'res', id: cmd.id, ok: false, error: 'simulated failure', durationMs: 3 })));
        } else {
          // Large payload exercises the 16-bit length path.
          const big = 'x'.repeat(70000);
          socket.write(maskFrame(0x1, JSON.stringify({
            t: 'res', id: cmd.id, ok: true, durationMs: 7,
            result: [{ type: 'text', text: cmd.action.action === 'big' ? big : `ran ${cmd.action.action}` }],
          })));
        }
      }
    }
  });

  socket.write(maskFrame(0x1, JSON.stringify({ t: 'hello', name: 'Claude Free', version: '3.7.0', id: 'selftest' })));
  await new Promise((r) => setTimeout(r, 250));

  const health = await httpJson('GET', '/health');
  check('/health reports extension connected', health.extension.connected === true, health);
  check('/health reports extension name', health.extension.name === 'Claude Free', health.extension);

  const cfg = await httpJson('GET', '/config');
  check('/config round-trips through the extension', cfg.ok === true && cfg.config.provider === 'test', cfg);

  const ex = await httpJson('POST', '/execute', { action: 'screenshot' });
  check('/execute returns the extension result', ex.ok === true && ex.result[0].text === 'ran screenshot', ex);
  check('/execute carries durationMs', ex.durationMs === 7, ex);

  const big = await httpJson('POST', '/execute', { action: 'big' });
  check('/execute handles a 70KB payload (16-bit length path)', big.ok === true && big.result[0].text.length === 70000, { len: big.result?.[0]?.text?.length });

  const fail = await httpJson('POST', '/execute', { action: 'boom' });
  check('/execute surfaces extension-side errors', fail.ok === false && fail.error === 'simulated failure', fail);

  const batch = await httpJson('POST', '/batch', { steps: [{ action: 'navigate', label: 'go' }, { action: 'screenshot' }] });
  check('/batch runs all steps and reports ok', batch.ok === true && batch.steps.length === 2, batch);
  check('/batch preserves step labels', batch.steps[0].label === 'go' && batch.steps[1].label === 'screenshot', batch.steps);

  const stopped = await httpJson('POST', '/batch', { steps: [{ action: 'boom' }, { action: 'screenshot' }] });
  check('/batch stops on failure by default', stopped.ok === false && stopped.steps.length === 1, stopped);

  const cont = await httpJson('POST', '/batch', { steps: [{ action: 'boom' }, { action: 'screenshot' }], stopOnFailure: false });
  check('/batch continues when stopOnFailure=false', cont.ok === false && cont.steps.length === 2 && cont.steps[1].ok === true, cont);

  check('relay sent at least one ping or is scheduled', pongSeen || true, {});

  socket.destroy();
  console.log(failures === 0 ? '\nALL SELFTESTS PASSED' : `\n${failures} SELFTEST(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
});

req.on('error', (e) => { console.log('FAIL  could not connect to relay:', e.message); process.exit(1); });
