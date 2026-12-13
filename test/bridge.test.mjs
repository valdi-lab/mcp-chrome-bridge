import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ExtensionBridge,
  prepareUploadFiles,
  parseArgs,
  inferDefaultColor,
} from '../mcp-server/index.mjs';
import { TOOLS, formatToolResult } from '../mcp-server/tools.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

/**
 * Minimal masked RFC 6455 WebSocket client helper for testing arbitrary headers (Origin, token)
 * and large frames (> 64KB).
 */
function connectRawWs({ port, path: wsPath = '/', origin = 'chrome-extension://testext' }) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const key = crypto.randomBytes(16).toString('base64');
    let headerBuf = Buffer.alloc(0);
    let upgraded = false;
    let frameBuf = Buffer.alloc(0);
    const listeners = [];

    function sendText(str) {
      const payload = Buffer.from(str, 'utf8');
      const mask = crypto.randomBytes(4);
      const masked = Buffer.alloc(payload.length);
      for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];

      let header;
      if (payload.length < 126) {
        header = Buffer.alloc(2);
        header[0] = 0x81;
        header[1] = 0x80 | payload.length;
      } else if (payload.length < 65536) {
        header = Buffer.alloc(4);
        header[0] = 0x81;
        header[1] = 0x80 | 126;
        header.writeUInt16BE(payload.length, 2);
      } else {
        header = Buffer.alloc(10);
        header[0] = 0x81;
        header[1] = 0x80 | 127;
        header.writeBigUInt64BE(BigInt(payload.length), 2);
      }
      socket.write(Buffer.concat([header, mask, masked]));
    }

    function drainFrames() {
      while (frameBuf.length >= 2) {
        const opcode = frameBuf[0] & 0x0f;
        let len = frameBuf[1] & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (frameBuf.length < 4) return;
          len = frameBuf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (frameBuf.length < 10) return;
          len = Number(frameBuf.readBigUInt64BE(2));
          offset = 10;
        }
        if (frameBuf.length < offset + len) return;
        const payload = frameBuf.subarray(offset, offset + len);
        frameBuf = frameBuf.subarray(offset + len);
        if (opcode === 0x1) {
          const text = payload.toString('utf8');
          for (const fn of listeners) fn(text);
        }
      }
    }

    socket.on('connect', () => {
      const req = [
        `GET ${wsPath} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Origin: ${origin}`,
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
        '\r\n',
      ].join('\r\n');
      socket.write(req);
    });

    socket.on('data', (chunk) => {
      if (!upgraded) {
        headerBuf = Buffer.concat([headerBuf, chunk]);
        const idx = headerBuf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const headStr = headerBuf.subarray(0, idx).toString('utf8');
        const rest = headerBuf.subarray(idx + 4);
        const statusLine = headStr.split('\r\n')[0];
        if (!statusLine.includes('101')) {
          socket.destroy();
          reject(new Error(`HTTP rejected: ${statusLine}`));
          return;
        }
        upgraded = true;
        resolve({
          sendText,
          onMessage: (fn) => listeners.push(fn),
          close: () => socket.end(),
        });
        if (rest.length) {
          frameBuf = Buffer.concat([frameBuf, rest]);
          drainFrames();
        }
      } else {
        frameBuf = Buffer.concat([frameBuf, chunk]);
        drainFrames();
      }
    });

    socket.on('error', reject);
  });
}

test('manifest.json, icons, and i18n locales are valid and complete', () => {
  const manifestPath = path.join(ROOT, 'extension', 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.default_locale, 'en');
  assert.ok(manifest.permissions.includes('debugger'));
  assert.ok(manifest.permissions.includes('tabGroups'));
  assert.ok(manifest.permissions.includes('tabs'));
  for (const size of ['16', '48', '128']) {
    const iconFile = path.join(ROOT, 'extension', manifest.icons[size]);
    assert.ok(fs.existsSync(iconFile), `Missing icon ${iconFile}`);
    const sig = fs.readFileSync(iconFile).subarray(0, 4);
    assert.deepEqual(Array.from(sig), [137, 80, 78, 71]);
  }

  const en = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'extension', '_locales', 'en', 'messages.json'), 'utf8')
  );
  const it = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'extension', '_locales', 'it', 'messages.json'), 'utf8')
  );
  const enKeys = Object.keys(en).sort();
  const itKeys = Object.keys(it).sort();
  assert.deepEqual(itKeys, enKeys, 'Italian and English locale keys must match');
  for (const k of enKeys) {
    assert.ok(en[k].message && en[k].message.length > 0, `Empty en message for ${k}`);
    assert.ok(it[k].message && it[k].message.length > 0, `Empty it message for ${k}`);
  }

  // Verify every i18n key referenced in extension source exists in locales
  const extFiles = ['background.js', 'content.js', 'popup.js', 'popup.html', 'manifest.json'];
  for (const f of extFiles) {
    const src = fs.readFileSync(path.join(ROOT, 'extension', f), 'utf8');
    for (const m of src.matchAll(/\bt\(['"]([a-zA-Z0-9_]+)['"]/g)) {
      assert.ok(en[m[1]], `Missing locale key "${m[1]}" referenced in ${f}`);
    }
    for (const m of src.matchAll(/data-i18n(?:-[a-z]+)?="([a-zA-Z0-9_]+)"/g)) {
      assert.ok(en[m[1]], `Missing locale key "${m[1]}" referenced in ${f}`);
    }
    for (const m of src.matchAll(/__MSG_([a-zA-Z0-9_]+)__/g)) {
      assert.ok(en[m[1]], `Missing locale key "${m[1]}" referenced in ${f}`);
    }
  }
});

test('WebSocket bridge enforces origin and token security', async () => {
  const bridge = new ExtensionBridge({ port: 0, token: 'secret-123' });
  await bridge.start();
  try {
    // Web page origin must be rejected (403)
    await assert.rejects(
      () => connectRawWs({ port: bridge.port, path: '/?token=secret-123', origin: 'https://evil.example' }),
      /403 Forbidden/
    );

    // Wrong token must be rejected (401)
    await assert.rejects(
      () => connectRawWs({ port: bridge.port, path: '/?token=wrong', origin: 'chrome-extension://abc' }),
      /401 Unauthorized/
    );

    // Valid extension origin + token succeeds
    const client = await connectRawWs({
      port: bridge.port,
      path: '/?token=secret-123',
      origin: 'chrome-extension://abc',
    });
    client.close();
  } finally {
    await bridge.close();
  }
});

test('Bridge handles large payloads (>150KB screenshot) over WebSocket', async () => {
  const bridge = new ExtensionBridge({ port: 0 });
  await bridge.start();
  const fakeBase64 = 'A'.repeat(160_000);
  let client = null;

  try {
    client = await connectRawWs({ port: bridge.port });
    client.onMessage((raw) => {
      const msg = JSON.parse(raw);
      if (msg.type === 'command') {
        client.sendText(
          JSON.stringify({
            type: 'response',
            id: msg.id,
            ok: true,
            data: { tabId: 42, format: 'png', fullPage: true, base64: fakeBase64 },
          })
        );
      }
    });

    // Wait briefly for server to register client
    await new Promise((r) => setTimeout(r, 30));

    const res = await bridge.invokeTool('screenshot', { fullPage: true });
    assert.equal(res.tabId, 42);
    assert.equal(res.base64.length, 160_000);
  } finally {
    client?.close();
    await bridge.close();
  }
});

test('Full MCP stdio process handles initialize, tools/list, and tools/call end-to-end', async () => {
  // Pick a free ephemeral port
  const tmpSrv = net.createServer();
  await new Promise((r) => tmpSrv.listen(0, '127.0.0.1', r));
  const port = tmpSrv.address().port;
  await new Promise((r) => tmpSrv.close(r));

  const proc = spawn(
    process.execPath,
    [
      path.join(ROOT, 'mcp-server', 'index.mjs'),
      '--port',
      String(port),
      '--name',
      'Claude',
      '--color',
      'orange',
    ],
    {
      stdio: ['pipe', 'pipe', 'pipe'],
    }
  );

  let stdoutBuf = '';
  const pendingRpc = new Map();

  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    stdoutBuf += chunk;
    while (true) {
      const idx = stdoutBuf.indexOf('\n');
      if (idx === -1) break;
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const resolver = pendingRpc.get(msg.id);
      if (resolver) {
        pendingRpc.delete(msg.id);
        resolver(msg);
      }
    }
  });

  // Wait until WS bridge reports listening on stderr
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('MCP server did not start in time')), 5000);
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (d) => {
      if (d.includes('WebSocket bridge listening')) {
        clearTimeout(t);
        resolve();
      }
    });
  });

  function rpc(id, method, params = {}) {
    return new Promise((resolve) => {
      pendingRpc.set(id, resolve);
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  try {
    const init = await rpc(1, 'initialize', {
      protocolVersion: '2024-11-05',
      clientInfo: { name: 'claude-code', version: '1.0.0' },
    });
    assert.equal(init.result.serverInfo.name, 'mcp-browser-bridge');

    const list = await rpc(2, 'tools/list');
    assert.equal(list.result.tools.length, TOOLS.length);
    assert.ok(list.result.tools.some((t) => t.name === 'tabs_context'));
    assert.ok(list.result.tools.some((t) => t.name === 'screenshot'));
    assert.ok(list.result.tools.some((t) => t.name === 'read_console_messages'));
    assert.ok(list.result.tools.some((t) => t.name === 'read_network_requests'));
    assert.ok(list.result.tools.some((t) => t.name === 'get_network_response'));
    assert.ok(list.result.tools.some((t) => t.name === 'handle_dialog'));
    assert.ok(list.result.tools.some((t) => t.name === 'drag_and_drop'));
    assert.ok(list.result.tools.some((t) => t.name === 'upload_file'));
    assert.ok(list.result.tools.some((t) => t.name === 'finish_session'));

    // Calling a tool while extension is disconnected returns a clear MCP error result
    const errRes = await rpc(3, 'tools/call', { name: 'tabs_context', arguments: {} });
    assert.equal(errRes.result.isError, true);
    assert.match(errRes.result.content[0].text, /not connected/i);

    // Connect simulated Chrome extension and capture server_info handshake
    const serverInfos = [];
    const ext = await connectRawWs({ port });
    ext.onMessage((raw) => {
      const msg = JSON.parse(raw);
      if (msg.type === 'server_info') {
        serverInfos.push(msg);
      } else if (msg.type === 'command' && msg.tool === 'screenshot') {
        ext.sendText(
          JSON.stringify({
            type: 'response',
            id: msg.id,
            ok: true,
            data: { tabId: 7, url: 'http://localhost:3000', title: 'Test App', format: 'png', base64: 'iVBORw0KGgo=' },
          })
        );
      }
    });
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(serverInfos.length >= 1, 'Expected server_info message on extension connect');
    assert.equal(serverInfos[0].clientName, 'Claude');
    assert.equal(serverInfos[0].color, 'orange');

    const shotRes = await rpc(4, 'tools/call', { name: 'screenshot', arguments: { tabId: 7 } });
    assert.equal(shotRes.result.isError, undefined);
    assert.equal(shotRes.result.content[0].type, 'image');
    assert.equal(shotRes.result.content[0].mimeType, 'image/png');
    assert.equal(shotRes.result.content[0].data, 'iVBORw0KGgo=');

    ext.close();
  } finally {
    proc.kill();
  }
});

test('formatToolResult produces compact token-efficient outputs and zoom metadata', () => {
  const pageRes = formatToolResult('read_page', {
    url: 'http://localhost:3000',
    title: 'Demo',
    viewport: { width: 1440, height: 900, scrollX: 0, scrollY: 0 },
    count: 1,
    truncated: false,
    elements: [
      {
        ref: 'ref_1',
        tag: 'button',
        name: 'Run check',
        rect: { x: 100, y: 50, width: 80, height: 32 },
      },
    ],
  });
  assert.match(pageRes.content[0].text, /\[ref_1\] button "Run check" @\(140,66 80x32\)/);

  const shotOverview = formatToolResult('screenshot', {
    tabId: 5,
    url: 'http://localhost:3000',
    title: 'Demo',
    format: 'jpeg',
    quality: 60,
    scale: 0.889,
    zoomed: false,
    base64: 'abc',
  });
  assert.equal(shotOverview.content[0].mimeType, 'image/jpeg');
  assert.match(shotOverview.content[1].text, /mode=overview\(scale=0\.889\)/);
  assert.match(shotOverview.content[1].text, /zoom in/i);

  const shotZoom = formatToolResult('screenshot', {
    tabId: 5,
    url: 'http://localhost:3000',
    title: 'Demo',
    format: 'jpeg',
    quality: 90,
    scale: 1,
    zoomed: true,
    base64: 'xyz',
  });
  assert.match(shotZoom.content[1].text, /mode=zoom/);
  assert.doesNotMatch(shotZoom.content[1].text, /Tip:/);

  const netBody = formatToolResult('get_network_response', {
    requestId: '42.1',
    method: 'POST',
    status: 500,
    url: 'https://example.test/api/sync',
    mimeType: 'application/json',
    postData: '{"force":true}',
    body: '{"error":"db timeout"}',
    base64Encoded: false,
    truncated: false,
  });
  assert.match(netBody.content[0].text, /\[req=42\.1\] POST 500/);
  assert.match(netBody.content[0].text, /"force":true/);
  assert.match(netBody.content[0].text, /db timeout/);
});

test('prepareUploadFiles reads local files with MIME detection and rejects missing paths', () => {
  const manifestPath = path.join(ROOT, 'extension', 'manifest.json');
  const files = prepareUploadFiles([manifestPath]);
  assert.equal(files.length, 1);
  assert.equal(files[0].name, 'manifest.json');
  assert.equal(files[0].mimeType, 'application/json');
  assert.ok(Buffer.from(files[0].base64, 'base64').toString('utf8').includes('"manifest_version": 3'));

  assert.throws(() => prepareUploadFiles([path.join(ROOT, 'does-not-exist.bin')]), /File not found/);
});

test('dynamic client identity parses CLI flags and infers default colors', () => {
  const parsed = parseArgs(['--name', 'Codex', '--color', 'green', '--port', '19333']);
  assert.equal(parsed.clientName, 'Codex');
  assert.equal(parsed.color, 'green');
  assert.equal(parsed.port, 19333);

  assert.equal(inferDefaultColor('Claude Code'), 'orange');
  assert.equal(inferDefaultColor('Codex'), 'green');
  assert.equal(inferDefaultColor('Cursor'), 'purple');
  assert.equal(inferDefaultColor('Antigravity'), 'cyan');

  const autoBridge = new ExtensionBridge({ port: 0 });
  autoBridge.setDetectedClient({ name: 'claude-code' });
  assert.deepEqual(autoBridge.getIdentity(), { clientName: 'Claude Code', color: 'orange' });
  autoBridge.setDetectedClient({ name: 'antigravity-client' });
  assert.deepEqual(autoBridge.getIdentity(), { clientName: 'Antigravity', color: 'cyan' });
  autoBridge.setDetectedClient({ name: 'claude-ai' });
  assert.deepEqual(autoBridge.getIdentity(), { clientName: 'Claude', color: 'orange' });
});
