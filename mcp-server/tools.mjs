/**
 * Tool definitions for the MCP Browser Bridge server.
 * Agent-agnostic Chrome control with dedicated per-agent tab groups,
 * visual in-page indicator & animated cursor, ref-based DOM interaction,
 * CDP console/network capture, and overview + 1:1 zoom screenshots.
 */

export const TOOLS = [
  {
    name: 'tabs_context',
    description:
      'Get the current list of tabs in the active agent Chrome tab group. Call this at the start of a browser session to discover available tabIds. Optionally creates the tab group with an initial tab if none exists. When you finish your browser task, always call finish_session so Chrome removes the debugging banner and overlay.',
    inputSchema: {
      type: 'object',
      properties: {
        createIfEmpty: {
          type: 'boolean',
          description: 'If true and the agent tab group does not exist yet, create a new tab inside a fresh group.',
          default: true,
        },
      },
    },
  },
  {
    name: 'tabs_create',
    description:
      'Create a new tab inside the active agent Chrome tab group and return its tabId.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Optional URL to open immediately (e.g. "http://localhost:3000"). Defaults to about:blank.',
        },
        active: {
          type: 'boolean',
          description: 'Whether to focus the new tab immediately. Defaults to true.',
          default: true,
        },
      },
    },
  },
  {
    name: 'tabs_close',
    description: 'Close a tab managed by the active agent tab group.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'The tabId to close (must belong to the active agent tab group).',
        },
      },
      required: ['tabId'],
    },
  },
  {
    name: 'navigate',
    description:
      'Navigate a managed tab to a URL, or perform history actions ("back", "forward", "reload"). Waits until the page finishes loading.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target tabId. If omitted, uses the active managed tab.',
        },
        url: {
          type: 'string',
          description: 'Full URL (http://..., https://...) or special value: "back", "forward", "reload".',
        },
        timeoutMs: {
          type: 'integer',
          description: 'Max milliseconds to wait for load completion (default 15000).',
          default: 15000,
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'read_page',
    description:
      'Read an interactive accessibility/DOM tree of the page with stable ref IDs (ref_1, ref_2, ...). Use these ref IDs with click, form_input, hover, and scroll.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target tabId. If omitted, uses the active managed tab.',
        },
        filter: {
          type: 'string',
          enum: ['interactive', 'all'],
          description: '"interactive" returns buttons, links, inputs, selects, etc.; "all" also includes headings, paragraphs, landmarks, and text nodes.',
          default: 'interactive',
        },
        selector: {
          type: 'string',
          description: 'Optional CSS selector to scope the snapshot to a subtree.',
        },
        maxElements: {
          type: 'integer',
          description: 'Maximum number of elements to return (default 200).',
          default: 200,
        },
      },
    },
  },
  {
    name: 'find',
    description:
      'Find elements on the page matching text, label, placeholder, ARIA role, or CSS selector, returning their ref IDs and bounding boxes.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target tabId. If omitted, uses the active managed tab.',
        },
        query: {
          type: 'string',
          description: 'Text, label, placeholder, role, or CSS selector to search for.',
        },
        maxResults: {
          type: 'integer',
          description: 'Maximum matching elements to return (default 25).',
          default: 25,
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_page_text',
    description: 'Extract the clean visible text of the page (or of a specific CSS selector) for reading or assertions.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target tabId. If omitted, uses the active managed tab.',
        },
        selector: {
          type: 'string',
          description: 'Optional CSS selector to extract text from.',
        },
        maxLength: {
          type: 'integer',
          description: 'Maximum character length to return (default 20000).',
          default: 20000,
        },
      },
    },
  },
  {
    name: 'click',
    description:
      'Click an element using real CDP mouse events (trusted clicks compatible with React/Vue/Angular). Specify either ref (from read_page/find), CSS selector, or x/y viewport coordinates.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target tabId. If omitted, uses the active managed tab.',
        },
        ref: {
          type: 'string',
          description: 'Element ref from read_page or find (e.g. "ref_12").',
        },
        selector: {
          type: 'string',
          description: 'CSS selector to click if ref is not provided.',
        },
        x: {
          type: 'number',
          description: 'Viewport X coordinate in CSS pixels (used when neither ref nor selector is given).',
        },
        y: {
          type: 'number',
          description: 'Viewport Y coordinate in CSS pixels.',
        },
        button: {
          type: 'string',
          enum: ['left', 'right', 'middle'],
          default: 'left',
        },
        clickCount: {
          type: 'integer',
          description: '1 for single click, 2 for double click (default 1).',
          default: 1,
        },
      },
    },
  },
  {
    name: 'form_input',
    description:
      'Fill or change an input, textarea, checkbox, radio button, or <select> element by ref or CSS selector. Uses real CDP input events so frameworks (React/Vue/etc.) detect changes properly.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target tabId. If omitted, uses the active managed tab.',
        },
        ref: {
          type: 'string',
          description: 'Element ref from read_page or find.',
        },
        selector: {
          type: 'string',
          description: 'CSS selector if ref is not provided.',
        },
        value: {
          description: 'Value to type/set (string for text/select, boolean for checkbox/radio).',
        },
        clear: {
          type: 'boolean',
          description: 'Clear existing text before typing (default true).',
          default: true,
        },
        submit: {
          type: 'boolean',
          description: 'Press Enter after filling (default false).',
          default: false,
        },
      },
      required: ['value'],
    },
  },
  {
    name: 'keyboard',
    description:
      'Send keyboard presses, shortcuts (e.g. "Enter", "Escape", "Tab", "Control+a", "Backspace", "ArrowDown"), or type raw text into the currently focused element.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target tabId. If omitted, uses the active managed tab.',
        },
        key: {
          type: 'string',
          description: 'Key or shortcut to press (e.g. "Enter", "Escape", "Control+a", "Shift+Tab").',
        },
        text: {
          type: 'string',
          description: 'Raw text string to type into the focused element.',
        },
      },
    },
  },
  {
    name: 'hover',
    description: 'Move the mouse pointer over an element (by ref, selector, or x/y) to trigger hover menus or tooltips.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target tabId. If omitted, uses the active managed tab.',
        },
        ref: { type: 'string' },
        selector: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
      },
    },
  },
  {
    name: 'scroll',
    description: 'Scroll the viewport or scroll a specific element into view.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target tabId. If omitted, uses the active managed tab.',
        },
        ref: {
          type: 'string',
          description: 'If provided, scrolls this element into view.',
        },
        selector: {
          type: 'string',
          description: 'If provided, scrolls this CSS selector into view.',
        },
        direction: {
          type: 'string',
          enum: ['up', 'down', 'left', 'right'],
          default: 'down',
        },
        amount: {
          type: 'integer',
          description: 'Scroll delta in pixels (default 500).',
          default: 500,
        },
      },
    },
  },
  {
    name: 'screenshot',
    description:
      'Capture a visual screenshot of the tab via Chrome DevTools Protocol. By default takes a compact, token-efficient JPEG overview (quality 60, scaled to max 1280px wide). When you need to inspect small text or fine UI details, call screenshot again with "region" ([x0, y0, x1, y1] in viewport pixels), "ref", or "selector" to zoom in at crisp 1:1 resolution (quality 90). Temporarily hides the in-page overlay so screenshots stay clean.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target tabId. If omitted, uses the active managed tab.',
        },
        region: {
          type: 'array',
          items: { type: 'number' },
          minItems: 4,
          maxItems: 4,
          description:
            'Optional zoom rectangle [x0, y0, x1, y1] in CSS viewport pixels to capture at crisp 1:1 detail.',
        },
        ref: {
          type: 'string',
          description: 'Optional element ref (from read_page/find) to zoom in on at 1:1 detail.',
        },
        selector: {
          type: 'string',
          description: 'Optional CSS selector to zoom in on at 1:1 detail.',
        },
        padding: {
          type: 'integer',
          description: 'Padding in pixels around ref/selector zoom captures (default 16).',
          default: 16,
        },
        format: {
          type: 'string',
          enum: ['jpeg', 'png'],
          description: 'Image format. Defaults to "jpeg" for token efficiency; use "png" only when lossless detail is needed.',
          default: 'jpeg',
        },
        quality: {
          type: 'integer',
          description: 'JPEG quality 10-100 (default 60 for overview, 90 for zoomed captures).',
        },
        maxWidth: {
          type: 'integer',
          description: 'Max pixel width for overview screenshots before downscaling (default 1280).',
          default: 1280,
        },
        fullPage: {
          type: 'boolean',
          description: 'Capture the full scrollable page instead of only the visible viewport (default false).',
          default: false,
        },
      },
    },
  },
  {
    name: 'read_console_messages',
    description:
      'Read captured browser console logs (log, info, warn, error, debug) and uncaught JavaScript exceptions for a tab.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target tabId. If omitted, uses the active managed tab.',
        },
        level: {
          type: 'string',
          enum: ['all', 'error', 'warn', 'info', 'log', 'debug'],
          default: 'all',
        },
        pattern: {
          type: 'string',
          description: 'Optional case-insensitive substring or regex pattern to filter messages.',
        },
        limit: {
          type: 'integer',
          description: 'Maximum number of recent messages to return (default 100).',
          default: 100,
        },
        clear: {
          type: 'boolean',
          description: 'Clear stored console messages after reading (default false).',
          default: false,
        },
      },
    },
  },
  {
    name: 'read_network_requests',
    description:
      'Read captured network requests (XHR, fetch, document, scripts, etc.) with requestId, HTTP status, method, URL, resourceType, and failure info. Use the returned requestId with get_network_response to inspect the full response body.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target tabId. If omitted, uses the active managed tab.',
        },
        urlPattern: {
          type: 'string',
          description: 'Optional substring or regex to filter URLs.',
        },
        statusFilter: {
          type: 'string',
          enum: ['all', 'errors', '4xx', '5xx', '2xx'],
          default: 'all',
        },
        limit: {
          type: 'integer',
          description: 'Maximum number of recent requests to return (default 100).',
          default: 100,
        },
        clear: {
          type: 'boolean',
          description: 'Clear stored network requests after reading (default false).',
          default: false,
        },
      },
    },
  },
  {
    name: 'get_network_response',
    description:
      'Fetch the full response body (e.g. JSON API error or payload) and request postData for a specific requestId obtained from read_network_requests.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target tabId. If omitted, uses the active managed tab.',
        },
        requestId: {
          type: 'string',
          description: 'The requestId from read_network_requests.',
        },
        maxLength: {
          type: 'integer',
          description: 'Maximum response body character length to return (default 15000).',
          default: 15000,
        },
      },
      required: ['requestId'],
    },
  },
  {
    name: 'handle_dialog',
    description:
      'Inspect, accept, or dismiss a native browser JavaScript dialog (alert, confirm, prompt, beforeunload) currently open on a tab.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target tabId. If omitted, uses the active managed tab.',
        },
        accept: {
          type: 'boolean',
          description: 'True to accept/OK the dialog, false to cancel/dismiss it (default true).',
          default: true,
        },
        promptText: {
          type: 'string',
          description: 'Optional text to enter when accepting a prompt() dialog.',
        },
        inspectOnly: {
          type: 'boolean',
          description: 'If true, only returns info about any currently open dialog without closing it.',
          default: false,
        },
      },
    },
  },
  {
    name: 'drag_and_drop',
    description:
      'Drag an element (or coordinates) and drop it onto another element (or coordinates) using real CDP mouse drag events (works with sliders, Kanban boards, sortable lists, and HTML5 drag-and-drop).',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target tabId. If omitted, uses the active managed tab.',
        },
        fromRef: { type: 'string', description: 'Source element ref.' },
        fromSelector: { type: 'string', description: 'Source CSS selector.' },
        fromX: { type: 'number', description: 'Source viewport X coordinate.' },
        fromY: { type: 'number', description: 'Source viewport Y coordinate.' },
        toRef: { type: 'string', description: 'Destination element ref.' },
        toSelector: { type: 'string', description: 'Destination CSS selector.' },
        toX: { type: 'number', description: 'Destination viewport X coordinate.' },
        toY: { type: 'number', description: 'Destination viewport Y coordinate.' },
        steps: {
          type: 'integer',
          description: 'Number of intermediate drag steps (default 12).',
          default: 12,
        },
      },
    },
  },
  {
    name: 'upload_file',
    description:
      'Upload one or more local files (from WSL or Windows paths) directly into an <input type="file"> element without opening a native OS file picker.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target tabId. If omitted, uses the active managed tab.',
        },
        ref: {
          type: 'string',
          description: 'Element ref of the <input type="file"> element.',
        },
        selector: {
          type: 'string',
          description: 'CSS selector of the <input type="file"> element (if ref is omitted).',
        },
        filePaths: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          description: 'Array of local file paths (accessible from where the MCP server runs, e.g. WSL paths) to upload.',
        },
      },
      required: ['filePaths'],
    },
  },
  {
    name: 'javascript_exec',
    description:
      'Execute JavaScript inside the page context (supports async/await expressions) and return the serialized result.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target tabId. If omitted, uses the active managed tab.',
        },
        code: {
          type: 'string',
          description: 'JavaScript code or expression to evaluate (wrapped in an async IIFE if it contains return/statements).',
        },
      },
      required: ['code'],
    },
  },
  {
    name: 'wait_for',
    description:
      'Wait for a CSS selector to appear/disappear, for specific text to appear on the page, or for a fixed delay in milliseconds.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target tabId. If omitted, uses the active managed tab.',
        },
        selector: {
          type: 'string',
          description: 'CSS selector to wait for.',
        },
        text: {
          type: 'string',
          description: 'Visible text substring to wait for.',
        },
        state: {
          type: 'string',
          enum: ['present', 'absent'],
          default: 'present',
        },
        ms: {
          type: 'integer',
          description: 'Fixed delay in milliseconds (if neither selector nor text is specified).',
        },
        timeoutMs: {
          type: 'integer',
          description: 'Timeout in milliseconds (default 10000).',
          default: 10000,
        },
      },
    },
  },
  {
    name: 'resize_window',
    description:
      'Resize the Chrome browser window OR emulate an exact mobile/tablet viewport via CDP Emulation.setDeviceMetricsOverride. Automatically uses exact CDP viewport emulation when width < 700 (bypassing OS minimum window width limits) or when emulate: true. Pass reset: true (or a desktop width >= 700) to clear device emulation.',
    inputSchema: {
      type: 'object',
      properties: {
        tabId: {
          type: 'integer',
          description: 'Target tabId. If omitted, uses the active managed tab.',
        },
        width: {
          type: 'integer',
          description: 'Target width in pixels (e.g. 390 for mobile, 1440 for desktop).',
        },
        height: {
          type: 'integer',
          description: 'Target height in pixels (e.g. 844 for mobile, 900 for desktop).',
        },
        emulate: {
          type: 'boolean',
          description: 'Force CDP viewport emulation (defaults to auto: true when width < 700).',
        },
        mobile: {
          type: 'boolean',
          description: 'Enable mobile user-agent/viewport metadata during emulation (defaults to width <= 500).',
        },
        reset: {
          type: 'boolean',
          description: 'Clear active CDP device emulation without resizing the OS window.',
          default: false,
        },
      },
    },
  },
  {
    name: 'finish_session',
    description:
      'Finish the current browser debugging/testing session. Immediately detaches the Chrome debugger (dismissing Chrome\'s debugging banner and the in-page overlay/cursor). Optionally closes temporary tabs opened by the agent (closeAgentTabs: true) while keeping user-shared tabs untouched. Always call this when you are done with the browser.',
    inputSchema: {
      type: 'object',
      properties: {
        closeAgentTabs: {
          type: 'boolean',
          description:
            'If true, close temporary tabs that were created by the agent via tabs_create/tabs_context (never closes tabs shared by the user). Default false.',
          default: false,
        },
        ungroup: {
          type: 'boolean',
          description: 'If true, remove the agent tab group from remaining tabs after detaching. Default false.',
          default: false,
        },
      },
    },
  },
];

function formatElementLine(el) {
  const parts = [`[${el.ref}]`, el.tag];
  if (el.role) parts.push(`role=${el.role}`);
  if (el.type) parts.push(`type=${el.type}`);
  if (el.id) parts.push(`#${el.id}`);
  const label = el.name || el.text || '';
  if (label) parts.push(JSON.stringify(label));
  if (el.text && el.name && el.text !== el.name) {
    parts.push(`text=${JSON.stringify(el.text)}`);
  }
  if (el.value !== undefined && el.value !== '') parts.push(`val=${JSON.stringify(el.value)}`);
  if (el.placeholder && el.placeholder !== el.name) {
    parts.push(`ph=${JSON.stringify(el.placeholder)}`);
  }
  if (el.checked !== undefined) parts.push(el.checked ? 'checked' : 'unchecked');
  if (el.disabled) parts.push('disabled');
  if (el.href) parts.push(`href=${el.href}`);
  if (el.rect) {
    const cx = el.rect.x + Math.round(el.rect.width / 2);
    const cy = el.rect.y + Math.round(el.rect.height / 2);
    parts.push(`@(${cx},${cy} ${el.rect.width}x${el.rect.height})`);
  }
  return parts.join(' ');
}

export function formatToolResult(toolName, data) {
  if (toolName === 'screenshot' && data && typeof data.base64 === 'string') {
    const mimeType = data.format === 'png' ? 'image/png' : 'image/jpeg';
    const metaParts = [
      `tabId=${data.tabId}`,
      `${data.format || 'jpeg'}${data.quality ? `(q=${data.quality})` : ''}`,
      data.zoomed ? 'mode=zoom' : `mode=overview(scale=${data.scale ?? 1})`,
    ];
    if (data.fullPage) metaParts.push('fullPage=true');
    const hint = data.zoomed
      ? ''
      : '\nTip: pass region:[x0,y0,x1,y1], ref, or selector to zoom in at crisp 1:1 resolution.';
    return {
      content: [
        {
          type: 'image',
          data: data.base64,
          mimeType,
        },
        {
          type: 'text',
          text: `${metaParts.join(' | ')} | ${data.title || ''} (${data.url || ''})${hint}`,
        },
      ],
    };
  }

  if (toolName === 'tabs_context' && data && Array.isArray(data.tabs)) {
    const header = `Group "${data.groupTitle}" (${data.tabs.length} tab${data.tabs.length === 1 ? '' : 's'}):`;
    const lines = data.tabs.map((t) => {
      const flags = [];
      if (t.active) flags.push('active');
      if (t.attached) flags.push('attached');
      if (t.pausedByUser) flags.push('STOPPED_BY_USER');
      if (t.openDialog) flags.push(`DIALOG:${t.openDialog.type}`);
      return `[tabId=${t.tabId}] ${JSON.stringify(t.title || '')} — ${t.url || 'about:blank'}${flags.length ? ` (${flags.join(', ')})` : ''}`;
    });
    return { content: [{ type: 'text', text: [header, ...lines].join('\n') }] };
  }

  if (toolName === 'read_page' && data && Array.isArray(data.elements)) {
    const vp = data.viewport
      ? `${data.viewport.width}x${data.viewport.height} scroll=(${data.viewport.scrollX},${data.viewport.scrollY})`
      : '';
    const header = `${data.title || '(untitled)'} — ${data.url || ''} | viewport ${vp} | ${data.count} elements${data.truncated ? ' (truncated)' : ''}`;
    const lines = data.elements.map(formatElementLine);
    return { content: [{ type: 'text', text: [header, ...lines].join('\n') }] };
  }

  if (toolName === 'find' && data && Array.isArray(data.matches)) {
    const header = `find(${JSON.stringify(data.query)}): ${data.count} match(es)`;
    const lines = data.matches.map(formatElementLine);
    return { content: [{ type: 'text', text: [header, ...lines].join('\n') }] };
  }

  if (toolName === 'get_page_text' && data && typeof data.text === 'string') {
    const header = `${data.title || '(untitled)'} — ${data.url || ''}${data.truncated ? ' (truncated)' : ''}`;
    return { content: [{ type: 'text', text: `${header}\n\n${data.text}` }] };
  }

  if (toolName === 'read_console_messages' && data && Array.isArray(data.messages)) {
    const header = `Console (tabId=${data.tabId}, showing ${data.messages.length}/${data.total}):`;
    const lines = data.messages.map((m) => {
      const loc = m.url ? ` (${m.url}${m.line != null ? `:${m.line}` : ''})` : '';
      return `[${String(m.level || 'log').toUpperCase()}] ${m.text}${loc}`;
    });
    return { content: [{ type: 'text', text: [header, ...lines].join('\n') }] };
  }

  if (toolName === 'read_network_requests' && data && Array.isArray(data.requests)) {
    const header = `Network (tabId=${data.tabId}, showing ${data.requests.length}/${data.total}):`;
    const lines = data.requests.map((r) => {
      const status = r.failed ? `FAILED(${r.errorText || 'err'})` : (r.status ?? 'PENDING');
      const dur = r.durationMs != null ? `, ${r.durationMs}ms` : '';
      return `[req=${r.requestId}] ${r.method} ${status} ${r.url} (${r.resourceType}${dur})`;
    });
    return { content: [{ type: 'text', text: [header, ...lines].join('\n') }] };
  }

  if (toolName === 'get_network_response' && data) {
    const meta = [
      `[req=${data.requestId}] ${data.method || ''} ${data.status ?? ''} ${data.url || ''}`.trim(),
      data.mimeType ? `mime=${data.mimeType}` : '',
      data.base64Encoded ? 'base64Encoded=true' : '',
      data.truncated ? 'truncated=true' : '',
    ]
      .filter(Boolean)
      .join(' | ');
    const sections = [meta];
    if (data.postData) {
      sections.push(`--- Request Body ---\n${data.postData}`);
    }
    sections.push(`--- Response Body ---\n${data.body ?? ''}`);
    return { content: [{ type: 'text', text: sections.join('\n\n') }] };
  }

  return {
    content: [
      {
        type: 'text',
        text: typeof data === 'string' ? data : JSON.stringify(data),
      },
    ],
  };
}
