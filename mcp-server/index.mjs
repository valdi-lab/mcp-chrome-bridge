#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalWebSocketServer } from './ws-server.mjs';
import { McpStdioServer } from './mcp-protocol.mjs';
import { TOOLS, formatToolResult } from './tools.mjs';

const MAX_UPLOAD_TOTAL_BYTES = 25 * 1024 * 1024;

const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.html': 'text/html',
  '.xml': 'application/xml',
  '.zip': 'application/zip',
  '.epub': 'application/epub+zip',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
};

export function prepareUploadFiles(filePaths) {
  if (!Array.isArray(filePaths) || filePaths.length === 0) {
    throw new Error('Specify a non-empty "filePaths" array.');
  }
  let totalBytes = 0;
  const files = [];
  for (const fp of filePaths) {
    const resolved = path.resolve(String(fp));
    if (!fs.existsSync(resolved)) {
      throw new Error(`File not found: ${resolved}`);
    }
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) {
      throw new Error(`Not a regular file: ${resolved}`);
    }
    totalBytes += stat.size;
    if (totalBytes > MAX_UPLOAD_TOTAL_BYTES) {
      throw new Error(`Total upload size exceeds limit (${MAX_UPLOAD_TOTAL_BYTES} bytes).`);
    }
    const buf = fs.readFileSync(resolved);
    const ext = path.extname(resolved).toLowerCase();
    files.push({
      name: path.basename(resolved),
      mimeType: MIME_BY_EXT[ext] || 'application/octet-stream',
      size: stat.size,
      base64: buf.toString('base64'),
    });
  }
  return files;
}

export const VALID_COLORS = new Set([
  'blue',
  'cyan',
  'green',
  'orange',
  'pink',
  'purple',
  'red',
  'yellow',
  'grey',
]);

export function inferDefaultColor(clientName = '') {
  const low = String(clientName).toLowerCase();
  if (low.includes('claude') || low.includes('anthropic')) return 'orange';
  if (low.includes('codex') || low.includes('openai')) return 'green';
  if (low.includes('cursor') || low.includes('windsurf')) return 'purple';
  if (low.includes('gemini') && !low.includes('antigravity')) return 'blue';
  if (low.includes('copilot')) return 'pink';
  return 'cyan';
}

export function normalizeColor(raw, fallbackName = '') {
  const c = String(raw || '').trim().toLowerCase();
  if (VALID_COLORS.has(c)) return c;
  if (c === 'gray') return 'grey';
  return inferDefaultColor(fallbackName);
}

export function formatClientDisplayName(raw = '') {
  const s = String(raw || '').trim();
  if (!s) return 'MCP Bridge';
  const low = s.toLowerCase();
  if (low === 'claude-code' || low === 'claude_code') return 'Claude Code';
  if (low === 'claude-ai' || low === 'claude-desktop' || low === 'claude') return 'Claude';
  if (low === 'agy' || low.startsWith('antigravity')) return 'Antigravity';
  if (low === 'gemini-cli') return 'Gemini CLI';
  if (low.startsWith('gemini')) return 'Gemini';
  if (low.startsWith('codex')) return 'Codex';
  if (low.startsWith('cursor')) return 'Cursor';
  if (low.startsWith('windsurf')) return 'Windsurf';
  return s;
}

export function parseArgs(argv) {
  const opts = {
    host: process.env.MCP_BRIDGE_HOST || process.env.AGY_CHROME_HOST || '127.0.0.1',
    port: Number(process.env.MCP_BRIDGE_PORT || process.env.AGY_CHROME_PORT || 19222),
    token: process.env.MCP_BRIDGE_TOKEN || process.env.AGY_CHROME_TOKEN || '',
    timeoutMs: Number(process.env.MCP_BRIDGE_TIMEOUT_MS || process.env.AGY_CHROME_TIMEOUT_MS || 30000),
    clientName: process.env.MCP_BRIDGE_NAME || '',
    color: process.env.MCP_BRIDGE_COLOR || '',
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === '--port' || arg === '-p') && argv[i + 1]) {
      opts.port = Number(argv[++i]);
    } else if (arg.startsWith('--port=')) {
      opts.port = Number(arg.slice('--port='.length));
    } else if (arg === '--host' && argv[i + 1]) {
      opts.host = argv[++i];
    } else if (arg.startsWith('--host=')) {
      opts.host = arg.slice('--host='.length);
    } else if (arg === '--token' && argv[i + 1]) {
      opts.token = argv[++i];
    } else if (arg.startsWith('--token=')) {
      opts.token = arg.slice('--token='.length);
    } else if ((arg === '--name' || arg === '-n') && argv[i + 1]) {
      opts.clientName = argv[++i];
    } else if (arg.startsWith('--name=')) {
      opts.clientName = arg.slice('--name='.length);
    } else if ((arg === '--color' || arg === '-c') && argv[i + 1]) {
      opts.color = argv[++i];
    } else if (arg.startsWith('--color=')) {
      opts.color = arg.slice('--color='.length);
    }
  }
  return opts;
}

export class ExtensionBridge {
  constructor({
    host = '127.0.0.1',
    port = 19222,
    token = '',
    timeoutMs = 30000,
    clientName = '',
    color = '',
    log = () => {},
  } = {}) {
    this.wsServer = new LocalWebSocketServer({ host, port, token });
    this.timeoutMs = timeoutMs;
    this.explicitName = String(clientName || '').trim();
    this.explicitColor = String(color || '').trim();
    this.detectedClientName = '';
    this.log = log;
    this.activeClient = null;
    this.nextId = 1;
    this.pending = new Map();
  }

  getIdentity() {
    const clientName = this.explicitName || formatClientDisplayName(this.detectedClientName);
    const color = normalizeColor(this.explicitColor, clientName);
    return { clientName, color };
  }

  setDetectedClient(clientInfo) {
    if (clientInfo && typeof clientInfo.name === 'string' && clientInfo.name.trim()) {
      this.detectedClientName = clientInfo.name.trim();
      this.log(`MCP client identified: ${this.detectedClientName} -> display "${this.getIdentity().clientName}" (${this.getIdentity().color})`);
      this._sendServerInfo();
    }
  }

  _sendServerInfo() {
    if (!this.activeClient) return;
    const identity = this.getIdentity();
    try {
      this.activeClient.send(
        JSON.stringify({
          type: 'server_info',
          clientName: identity.clientName,
          color: identity.color,
        })
      );
    } catch {
      // ignore send errors
    }
  }

  get port() {
    return this.wsServer.port;
  }

  async start() {
    this.wsServer.on('connection', (client) => {
      if (this.activeClient && this.activeClient !== client) {
        this.log('New Chrome extension connection replaced previous client');
        this.activeClient.close(1000, 'Replaced by new connection');
      }
      this.activeClient = client;
      this.log('Chrome extension connected');
      this._sendServerInfo();

      client.on('message', (raw) => {
        this._handleExtensionMessage(raw);
      });

      client.on('close', () => {
        if (this.activeClient === client) {
          this.activeClient = null;
          this.log('Chrome extension disconnected');
          for (const [id, entry] of this.pending.entries()) {
            clearTimeout(entry.timer);
            entry.reject(new Error('Chrome extension disconnected before completing request'));
            this.pending.delete(id);
          }
        }
      });
    });

    await this.wsServer.start();
    this.log(`WebSocket bridge listening on ws://${this.wsServer.host}:${this.wsServer.port}`);
  }

  async close() {
    for (const [, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Bridge shutting down'));
    }
    this.pending.clear();
    await this.wsServer.close();
  }

  _handleExtensionMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      this.log('Received invalid JSON from extension');
      return;
    }

    if (msg.type === 'hello') {
      this.log(`Extension hello: v${msg.version || 'unknown'}`);
      return;
    }

    if (msg.type === 'event') {
      this.log(`Extension event: ${msg.event}`);
      return;
    }

    if (msg.type === 'response' && msg.id != null) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg.data);
      } else {
        entry.reject(new Error(msg.error || 'Unknown extension error'));
      }
    }
  }

  async invokeTool(toolName, args = {}) {
    if (!this.activeClient) {
      throw new Error(
        `Chrome extension "MCP Browser Bridge" is not connected on ws://127.0.0.1:${this.wsServer.port}. ` +
          'Open Chrome, make sure the extension is installed and enabled (green ON badge), and try again.'
      );
    }

    const id = this.nextId++;
    const timeout = Math.max(this.timeoutMs, Number(args.timeoutMs || 0) + 5000);

    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout (${timeout}ms) waiting for Chrome extension response to "${toolName}"`));
      }, timeout);

      this.pending.set(id, { resolve, reject, timer });

      try {
        this.activeClient.send(
          JSON.stringify({
            type: 'command',
            id,
            tool: toolName,
            args,
          })
        );
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }
}

export async function runMain() {
  const opts = parseArgs(process.argv.slice(2));
  const log = (msg) => process.stderr.write(`[mcp-browser-bridge] ${msg}\n`);

  const bridge = new ExtensionBridge({
    host: opts.host,
    port: opts.port,
    token: opts.token,
    timeoutMs: opts.timeoutMs,
    clientName: opts.clientName,
    color: opts.color,
    log,
  });

  try {
    await bridge.start();
  } catch (err) {
    if (err?.code === 'EADDRINUSE') {
      log(
        `Port ${opts.port} is already in use (another MCP Browser Bridge instance may be running). ` +
          'Use a different port via --port or MCP_BRIDGE_PORT.'
      );
    } else {
      log(`Failed to start WebSocket bridge: ${err?.message || err}`);
    }
    process.exit(1);
  }

  const mcp = new McpStdioServer({
    name: 'mcp-browser-bridge',
    version: '1.1.0',
    tools: TOOLS,
    log,
    onInitialize: (clientInfo) => bridge.setDetectedClient(clientInfo),
    callTool: async (toolName, args) => {
      const known = TOOLS.some((t) => t.name === toolName);
      if (!known) {
        throw new Error(`Unknown tool: ${toolName}`);
      }
      let effectiveArgs = args;
      if (toolName === 'upload_file') {
        const files = prepareUploadFiles(args.filePaths);
        effectiveArgs = {
          tabId: args.tabId,
          ref: args.ref,
          selector: args.selector,
          files,
        };
      }
      const data = await bridge.invokeTool(toolName, effectiveArgs);
      return formatToolResult(toolName, data);
    },
  });

  mcp.start();

  const shutdown = async () => {
    await bridge.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

// Run when invoked directly
const isDirect =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirect) {
  runMain();
}
