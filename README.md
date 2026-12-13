# MCP Browser Bridge

Zero-dependency Chrome Extension (Manifest V3) + local MCP (`stdio`) server that lets **any MCP-compatible AI agent** — running in **WSL** or **Windows** — inspect, control, and test pages inside your **real Google Chrome** session (preserving your existing logins).

### Key Features
* **Agent-agnostic with dynamic identity:** Chrome's native debugger banner stays clean (`"MCP Browser Bridge" started debugging this browser`), while the **Chrome tab group**, **in-page overlay** (*"<Agent> is working here"*), **animated virtual cursor**, **working tab favicon**, **toolbar badge**, and **popup UI** dynamically adapt to the connected agent's **name** and **color**!
* **Automatic + manual identity:** Reads `clientInfo.name` during the MCP `initialize` handshake automatically, or lets you set an explicit `--name` and `--color` per agent in your MCP config.
* **Per-agent Chrome Tab Groups:** Each agent manages its own tab group (`Antigravity`, `Claude`, `Codex`, `Cursor`, etc.) so your personal tabs stay untouched unless you explicitly share a tab from the popup.
* **Clean debugging lifecycle:** Lazy debugger attach (no banner until the agent actually works), explicit `finish_session` tool (optional cleanup of agent-opened tabs), and configurable idle auto-detach (default 30s).
* **Token-efficient output & 1:1 zoom screenshots:** Compact text output for DOM/console/network, compressed JPEG overview screenshots by default, and crisp 1:1 zoom via `region`, `ref`, or `selector`.
* **Auto-localized UI (`chrome.i18n`):** Automatically follows Chrome's UI language (English default + Italian).
* **Zero `.wslconfig` changes needed:** The MCP server listens on `127.0.0.1:19222` inside WSL, which WSL2 automatically forwards to Windows `localhost`.

---

## 1. Load the Extension in Google Chrome (Windows)

1. Open Chrome and navigate to `chrome://extensions`.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select the `extension/` folder inside this repository:
   ```text
   <path-to-repo>/extension
   ```
4. Pin **MCP Browser Bridge** in Chrome's toolbar to see connection status (`ON` / `OFF` / `RUN`), active agent name & color, managed tabs, and live activity.

---

## 2. Configure for Each Agent (Name & Color)

### CLI Options & Environment Variables

| CLI Flag | Env Variable | Default | Description |
| :--- | :--- | :--- | :--- |
| `--name <label>` | `MCP_BRIDGE_NAME` | auto from MCP `clientInfo.name` (fallback `MCP Bridge`) | Display name shown in the tab group, in-page pill, and popup |
| `--color <color>` | `MCP_BRIDGE_COLOR` | auto-inferred from name (`cyan` default) | Theme color for tab group, border, cursor, favicon, and popup |
| `--port <num>` | `MCP_BRIDGE_PORT` | `19222` | Local WebSocket port |
| `--host <addr>` | `MCP_BRIDGE_HOST` | `127.0.0.1` | Bind address |
| `--token <secret>` | `MCP_BRIDGE_TOKEN` | *(empty)* | Optional shared token (set the same token in popup → Connection settings) |

**Supported colors (`--color`):** `cyan`, `blue`, `orange`, `green`, `purple`, `pink`, `red`, `yellow`, `grey`.

> **Tip for WSL users:** Use `/path/to/mcp-chrome-bridge/mcp-server/index.mjs` (or copy `mcp-server/` to your Linux home directory like `~/mcp-browser-bridge/mcp-server/`). On Windows, use `C:\\path\\to\\mcp-chrome-bridge\\mcp-server\\index.mjs`.

---

### Antigravity (`agy` CLI / App / IDE) — Cyan

**WSL (`agy` CLI):**
```bash
agy mcp add browser -- node /path/to/mcp-chrome-bridge/mcp-server/index.mjs --name Antigravity --color cyan
```

**Or manually in `~/.gemini/config/mcp_config.json`** (WSL or Windows):
```json
{
  "mcpServers": {
    "browser": {
      "command": "node",
      "args": [
        "/path/to/mcp-chrome-bridge/mcp-server/index.mjs",
        "--name", "Antigravity",
        "--color", "cyan"
      ]
    }
  }
}
```
*(To auto-approve all browser tools in `agy`, add `"mcp(browser/*)"` under `"permissions": { "allow": [...] }` in `~/.gemini/antigravity-cli/settings.json` or via `/permissions`.)*

---

### Claude Code — Orange

**WSL / Linux:**
```bash
claude mcp add browser -- node /path/to/mcp-chrome-bridge/mcp-server/index.mjs --name Claude --color orange
```

**Windows (PowerShell):**
```powershell
claude mcp add browser -- node C:\path\to\mcp-chrome-bridge\mcp-server\index.mjs --name Claude --color orange
```

---

### Codex CLI — Green

Add to `~/.codex/config.toml` (WSL or Windows):
```toml
[mcp_servers.browser]
command = "node"
args = [
  "/path/to/mcp-chrome-bridge/mcp-server/index.mjs",
  "--name", "Codex",
  "--color", "green"
]
```

---

### Gemini CLI — Blue

Add to `~/.gemini/settings.json`:
```json
{
  "mcpServers": {
    "browser": {
      "command": "node",
      "args": [
        "/path/to/mcp-chrome-bridge/mcp-server/index.mjs",
        "--name", "Gemini",
        "--color", "blue"
      ]
    }
  }
}
```

---

### Cursor / Windsurf / VS Code / Cline / Roo Code — Purple

Add to your editor's MCP config (e.g., `~/.cursor/mcp.json` or `.vscode/mcp.json`):
```json
{
  "mcpServers": {
    "browser": {
      "command": "node",
      "args": [
        "C:\\path\\to\\mcp-chrome-bridge\\mcp-server\\index.mjs",
        "--name", "Cursor",
        "--color", "purple"
      ]
    }
  }
}
```

> **Switching between agents:** Only one MCP server can listen on port `19222` at a time. When you close one agent and start another (e.g. switch from Antigravity to Claude Code), the extension reconnects automatically within ~1–2 seconds and switches the name, color, and active tab group.

---

## 3. Optional Security (Shared Token)

The bridge binds strictly to `127.0.0.1` and rejects connections from regular web origins (`403 Forbidden`), accepting only `chrome-extension://` origins. To also require a shared token, add `"--token", "your-secret"` (or `MCP_BRIDGE_TOKEN`) to your MCP config and enter the same token in the extension popup → **Connection settings** → **Save and reconnect**.

---

## 4. Included MCP Tools (23)

| Tool | Description |
| :--- | :--- |
| `tabs_context` | Lists tabs in the active agent's tab group (creating one if empty) |
| `tabs_create` / `tabs_close` | Opens or closes tabs inside the active agent's tab group |
| `navigate` | Navigates to a URL or performs `back`, `forward`, `reload` |
| `read_page` | Extracts an interactive/DOM snapshot (including Shadow DOM and same-origin `iframe`s) with stable `ref_1`, `ref_2`, … |
| `find` | Searches elements by text, label, placeholder, ARIA role, or CSS selector (including same-origin `iframe`s) |
| `get_page_text` | Extracts visible text from the page or a selector |
| `click` / `hover` / `scroll` | Dispatches real CDP mouse/scroll interactions (with SPA inner-container scroll fallback and animated cursor) |
| `drag_and_drop` | Drags and drops between refs, selectors, or coordinates via CDP |
| `form_input` / `keyboard` | Fills inputs, `<select>`, native & custom ARIA checkboxes/radios/switches, and sends keyboard shortcuts via CDP |
| `upload_file` | Uploads local WSL/Windows files directly into `<input type="file">` via `DataTransfer` |
| `screenshot` | Captures compact JPEG overview by default, or crisp 1:1 zoom via `region`, `ref`, or `selector` |
| `read_console_messages` | Reads captured `console.*` logs and uncaught JS exceptions |
| `read_network_requests` | Reads captured HTTP/XHR/fetch requests with `requestId`, status, timing, and errors |
| `get_network_response` | Reads the full response body (e.g. JSON API error) and request payload for a `requestId` |
| `handle_dialog` | Inspects, accepts, or dismisses native `alert` / `confirm` / `prompt` dialogs |
| `javascript_exec` | Executes JavaScript (including `async`) in page context |
| `wait_for` | Waits for a selector, text, or delay |
| `resize_window` | Resizes the window or uses exact CDP mobile viewport emulation (`width < 700` or `emulate: true`, `reset: true` to clear) |
| `finish_session` | Detaches the debugger (dismissing banner/overlay/emulation) and optionally closes agent-opened tabs |

---

## 5. Running Tests

```bash
node --test test/bridge.test.mjs
```
