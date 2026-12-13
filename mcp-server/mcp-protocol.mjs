/**
 * Minimal zero-dependency MCP (Model Context Protocol) JSON-RPC 2.0 server over stdio.
 * Compatible with Antigravity (agy), Claude Code, and standard MCP clients.
 */
export class McpStdioServer {
  constructor({
    name,
    version,
    tools,
    callTool,
    onInitialize = null,
    stdin = process.stdin,
    stdout = process.stdout,
    log = () => {},
  }) {
    this.name = name;
    this.version = version;
    this.tools = tools;
    this.callTool = callTool;
    this.onInitialize = onInitialize;
    this.stdin = stdin;
    this.stdout = stdout;
    this.log = log;
    this.buffer = '';
    this.started = false;
  }

  start() {
    if (this.started) return;
    this.started = true;
    this.stdin.setEncoding('utf8');
    this.stdin.on('data', (chunk) => this._onData(chunk));
    this.stdin.on('end', () => {
      this.log('stdin closed');
    });
  }

  _onData(chunk) {
    this.buffer += chunk;
    while (true) {
      const newlineIdx = this.buffer.indexOf('\n');
      if (newlineIdx === -1) break;
      const line = this.buffer.slice(0, newlineIdx).trim();
      this.buffer = this.buffer.slice(newlineIdx + 1);
      if (!line) continue;
      this._handleLine(line).catch((err) => {
        this.log(`Unhandled RPC error: ${err?.stack || err}`);
      });
    }
  }

  async _handleLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch (err) {
      this._write({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: `Parse error: ${err.message}` },
      });
      return;
    }

    // Notifications have no id
    if (msg.id === undefined || msg.id === null) {
      if (msg.method === 'notifications/initialized') {
        this.log('MCP client initialized');
      }
      return;
    }

    const { id, method, params = {} } = msg;

    try {
      switch (method) {
        case 'initialize': {
          const protocolVersion = params.protocolVersion || '2024-11-05';
          if (this.onInitialize && params.clientInfo) {
            try {
              this.onInitialize(params.clientInfo);
            } catch (err) {
              this.log(`onInitialize callback error: ${err?.message || err}`);
            }
          }
          this._write({
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion,
              capabilities: {
                tools: {},
              },
              serverInfo: {
                name: this.name,
                version: this.version,
              },
            },
          });
          return;
        }

        case 'ping': {
          this._write({ jsonrpc: '2.0', id, result: {} });
          return;
        }

        case 'tools/list': {
          this._write({
            jsonrpc: '2.0',
            id,
            result: {
              tools: this.tools,
            },
          });
          return;
        }

        case 'tools/call': {
          const toolName = params.name;
          const args = params.arguments || {};
          if (!toolName) {
            this._write({
              jsonrpc: '2.0',
              id,
              error: { code: -32602, message: 'Missing tool name' },
            });
            return;
          }
          try {
            const result = await this.callTool(toolName, args);
            this._write({
              jsonrpc: '2.0',
              id,
              result,
            });
          } catch (toolErr) {
            this._write({
              jsonrpc: '2.0',
              id,
              result: {
                isError: true,
                content: [
                  {
                    type: 'text',
                    text: `Error executing ${toolName}: ${toolErr?.message || String(toolErr)}`,
                  },
                ],
              },
            });
          }
          return;
        }

        default: {
          this._write({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${method}` },
          });
        }
      }
    } catch (err) {
      this._write({
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: err?.message || 'Internal error' },
      });
    }
  }

  _write(obj) {
    this.stdout.write(JSON.stringify(obj) + '\n');
  }
}
