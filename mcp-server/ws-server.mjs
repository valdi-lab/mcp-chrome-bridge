import http from 'node:http';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/**
 * Minimal, standards-compliant RFC 6455 WebSocket server with zero external dependencies.
 * Supports arbitrary payload sizes (needed for full-page PNG screenshots), fragmented frames,
 * ping/pong keepalive, and optional shared-secret token verification via query string.
 */
export class LocalWebSocketServer extends EventEmitter {
  constructor({ host = '127.0.0.1', port = 19222, token = '' } = {}) {
    super();
    this.host = host;
    this.port = port;
    this.token = token;
    this.httpServer = null;
    this.clients = new Set();
    this.heartbeatTimer = null;
  }

  async start() {
    this.httpServer = http.createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(JSON.stringify({ ok: true, clients: this.clients.size }));
        return;
      }
      res.writeHead(426, { 'Content-Type': 'text/plain' });
      res.end('Upgrade Required');
    });

    this.httpServer.on('upgrade', (req, socket, head) => {
      this._handleUpgrade(req, socket, head);
    });

    await new Promise((resolve, reject) => {
      this.httpServer.once('error', reject);
      this.httpServer.listen(this.port, this.host, () => {
        this.httpServer.off('error', reject);
        const addr = this.httpServer.address();
        if (addr && typeof addr === 'object') {
          this.port = addr.port;
        }
        resolve();
      });
    });

    // Periodic ping keeps Chrome MV3 Service Worker awake while connected
    this.heartbeatTimer = setInterval(() => {
      for (const client of this.clients) {
        if (!client.isAlive) {
          client.terminate();
          continue;
        }
        client.isAlive = false;
        client.ping();
      }
    }, 20000);
    this.heartbeatTimer.unref?.();
  }

  async close() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const client of this.clients) {
      client.close(1001, 'Server shutting down');
    }
    this.clients.clear();
    if (this.httpServer) {
      await new Promise((resolve) => this.httpServer.close(resolve));
      this.httpServer = null;
    }
  }

  _handleUpgrade(req, socket, head) {
    const upgradeHeader = (req.headers.upgrade || '').toLowerCase();
    const key = req.headers['sec-websocket-key'];

    if (upgradeHeader !== 'websocket' || !key) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    // Reject non-extension web origins to prevent cross-site WebSocket hijacking from normal tabs
    const origin = req.headers.origin || '';
    const isAllowedOrigin =
      !origin ||
      origin.startsWith('chrome-extension://') ||
      origin.startsWith('edge-extension://') ||
      origin === 'null';
    if (!isAllowedOrigin) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    if (this.token) {
      const url = new URL(req.url || '/', `http://${this.host}:${this.port}`);
      const provided = url.searchParams.get('token') || '';
      if (!timingSafeEqualStr(provided, this.token)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    const accept = crypto
      .createHash('sha1')
      .update(key + WS_GUID)
      .digest('base64');

    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '\r\n',
      ].join('\r\n')
    );

    const client = new WsConnection(socket);
    this.clients.add(client);

    client.on('close', () => {
      this.clients.delete(client);
    });

    this.emit('connection', client, req);

    if (head && head.length > 0) {
      client._onData(head);
    }
  }
}

class WsConnection extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentOpcode = null;
    this.isAlive = true;
    this.closed = false;

    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._markClosed());
    socket.on('error', (err) => {
      this.emit('error', err);
      this._markClosed();
    });
  }

  send(text) {
    if (this.closed) return;
    const payload = Buffer.isBuffer(text) ? text : Buffer.from(String(text), 'utf8');
    this._sendFrame(0x1, payload);
  }

  ping(payload = Buffer.alloc(0)) {
    if (this.closed) return;
    this._sendFrame(0x9, payload);
  }

  pong(payload = Buffer.alloc(0)) {
    if (this.closed) return;
    this._sendFrame(0xa, payload);
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    const reasonBuf = Buffer.from(reason, 'utf8');
    const payload = Buffer.alloc(2 + reasonBuf.length);
    payload.writeUInt16BE(code, 0);
    reasonBuf.copy(payload, 2);
    try {
      this._sendFrame(0x8, payload);
    } catch {
      // ignore write errors during close
    }
    this.socket.end();
    this._markClosed();
  }

  terminate() {
    this.socket.destroy();
    this._markClosed();
  }

  _markClosed() {
    if (this.closed) return;
    this.closed = true;
    this.emit('close');
  }

  _sendFrame(opcode, payload) {
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.alloc(2);
      header[0] = 0x80 | opcode;
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    this.socket.write(Buffer.concat([header, payload]));
  }

  _onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    this.isAlive = true;

    while (this.buffer.length >= 2) {
      const byte1 = this.buffer[0];
      const byte2 = this.buffer[1];
      const fin = (byte1 & 0x80) !== 0;
      const opcode = byte1 & 0x0f;
      const masked = (byte2 & 0x80) !== 0;
      let payloadLen = byte2 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(64 * 1024 * 1024)) {
          this.close(1009, 'Message too big');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (this.buffer.length < offset + maskLen + payloadLen) return;

      let maskKey = null;
      if (masked) {
        maskKey = this.buffer.subarray(offset, offset + 4);
        offset += 4;
      }

      const payload = Buffer.from(this.buffer.subarray(offset, offset + payloadLen));
      this.buffer = this.buffer.subarray(offset + payloadLen);

      if (masked && maskKey) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i & 3];
        }
      }

      this._handleFrame(fin, opcode, payload);
    }
  }

  _handleFrame(fin, opcode, payload) {
    // Control frames
    if (opcode === 0x8) {
      this.close(1000, 'Normal closure');
      return;
    }
    if (opcode === 0x9) {
      this.pong(payload);
      return;
    }
    if (opcode === 0xa) {
      this.isAlive = true;
      return;
    }

    // Data frames (text / binary / continuation)
    if (opcode !== 0x0) {
      this.fragmentOpcode = opcode;
      this.fragments = [payload];
    } else {
      this.fragments.push(payload);
    }

    if (fin) {
      const fullPayload = Buffer.concat(this.fragments);
      const msgOpcode = this.fragmentOpcode;
      this.fragments = [];
      this.fragmentOpcode = null;

      if (msgOpcode === 0x1) {
        this.emit('message', fullPayload.toString('utf8'));
      } else if (msgOpcode === 0x2) {
        this.emit('message', fullPayload);
      }
    }
  }
}

function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
