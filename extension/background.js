const DEFAULT_SETTINGS = {
  port: 19222,
  token: '',
  groupTitle: 'MCP Bridge',
  groupColor: 'cyan',
  autoConnect: true,
  idleDetachSec: 30,
};

const VALID_TAB_GROUP_COLORS = new Set([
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

const BADGE_HEX_BY_COLOR = {
  cyan: '#06b6d4',
  blue: '#2563eb',
  orange: '#ea580c',
  green: '#059669',
  purple: '#9333ea',
  pink: '#db2777',
  red: '#dc2626',
  yellow: '#ca8a04',
  grey: '#475569',
};

const MAX_LOG_ITEMS = 500;
const MAX_ACTIVITY_ITEMS = 30;

function t(key, substitutions) {
  return chrome.i18n?.getMessage(key, substitutions) || key;
}

let settings = { ...DEFAULT_SETTINGS };
let activeClient = { name: '', color: '' };
let ws = null;
let wsConnected = false;
let isConnecting = false;
let reconnectTimer = null;
let reconnectDelayMs = 1500;
let busyCount = 0;
let idleDetachTimer = null;

function getActiveClientName() {
  return activeClient.name || settings.groupTitle || 'MCP Bridge';
}

function getActiveClientColor() {
  const c = activeClient.color || settings.groupColor || 'cyan';
  return VALID_TAB_GROUP_COLORS.has(c) ? c : 'cyan';
}

// Per-tab debugger state & captured telemetry
const attachedTabs = new Set();
const agentCreatedTabs = new Set();
const emulatedTabs = new Set();
const pausedTabs = new Set();
const consoleBuffers = new Map(); // tabId -> Array<entry>
const networkBuffers = new Map(); // tabId -> Map<requestId, entry>
const openDialogs = new Map(); // tabId -> { type, message, defaultPrompt, url, timestamp }
const activityLog = [];

// ---------------------------------------------------------------------------
// Initialization & Persistence
// ---------------------------------------------------------------------------
async function persistAgentTabs() {
  try {
    const store = chrome.storage.session || chrome.storage.local;
    await store.set({ agentCreatedTabs: Array.from(agentCreatedTabs) });
  } catch {
    // ignore storage errors
  }
}

async function loadSettings() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  settings = { ...DEFAULT_SETTINGS, ...stored };
  try {
    const store = chrome.storage.session || chrome.storage.local;
    const sess = await store.get(['agentCreatedTabs']);
    if (Array.isArray(sess.agentCreatedTabs)) {
      agentCreatedTabs.clear();
      for (const id of sess.agentCreatedTabs) agentCreatedTabs.add(id);
    }
  } catch {
    // ignore
  }
}

async function saveSettings(partial) {
  settings = { ...settings, ...partial };
  await chrome.storage.local.set(partial);
}

function recordActivity(tool, summary, ok = true) {
  activityLog.unshift({
    ts: new Date().toLocaleTimeString('en-US', { hour12: false }),
    tool,
    summary,
    ok,
  });
  if (activityLog.length > MAX_ACTIVITY_ITEMS) {
    activityLog.length = MAX_ACTIVITY_ITEMS;
  }
  broadcastPopupState();
}

function updateBadge() {
  if (busyCount > 0) {
    chrome.action.setBadgeText({ text: 'RUN' });
    chrome.action.setBadgeBackgroundColor({
      color: BADGE_HEX_BY_COLOR[getActiveClientColor()] || '#06b6d4',
    });
  } else if (wsConnected) {
    chrome.action.setBadgeText({ text: 'ON' });
    chrome.action.setBadgeBackgroundColor({
      color: BADGE_HEX_BY_COLOR[getActiveClientColor()] || '#10b981',
    });
  } else {
    chrome.action.setBadgeText({ text: 'OFF' });
    chrome.action.setBadgeBackgroundColor({ color: '#64748b' });
  }

  const title = wsConnected
    ? t('actionTitleConnected', [getActiveClientName()])
    : t('actionTitle');
  chrome.action.setTitle({ title }).catch(() => {});
}

function broadcastPopupState() {
  chrome.runtime
    .sendMessage({ type: 'STATE_UPDATED' })
    .catch(() => {
      // Popup is not open
    });
}

// ---------------------------------------------------------------------------
// WebSocket Bridge Client (connects outbound to WSL / local MCP server)
// ---------------------------------------------------------------------------
async function isBridgeReachable() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(`http://127.0.0.1:${settings.port}/health`, {
      signal: controller.signal,
      cache: 'no-store',
    });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

async function connectWebSocket() {
  if (!settings.autoConnect) return;
  if (isConnecting) return;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  isConnecting = true;
  clearTimeout(reconnectTimer);

  try {
    // Probe /health silently first so Chrome does not flood chrome://extensions Errors
    // with WebSocket ERR_CONNECTION_REFUSED while agy is closed.
    const reachable = await isBridgeReachable();
    if (!reachable || !settings.autoConnect) {
      isConnecting = false;
      scheduleReconnect();
      return;
    }

    // Re-check in case another socket became active while probing
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      isConnecting = false;
      return;
    }

    const query = settings.token ? `?token=${encodeURIComponent(settings.token)}` : '';
    const url = `ws://127.0.0.1:${settings.port}${query}`;

    let socket;
    try {
      socket = new WebSocket(url);
    } catch {
      isConnecting = false;
      scheduleReconnect();
      return;
    }

    ws = socket;

    socket.onopen = () => {
      if (ws !== socket) return;
      isConnecting = false;
      wsConnected = true;
      reconnectDelayMs = 1500;
      updateBadge();
      broadcastPopupState();
      wsSend({
        type: 'hello',
        version: chrome.runtime.getManifest().version,
        groupTitle: getActiveClientName(),
      });
    };

    socket.onmessage = async (event) => {
      if (ws !== socket) return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type === 'server_info') {
        const nextName = typeof msg.clientName === 'string' ? msg.clientName.trim() : '';
        const nextColor = VALID_TAB_GROUP_COLORS.has(msg.color) ? msg.color : '';
        activeClient = { name: nextName, color: nextColor };
        updateBadge();
        broadcastPopupState();
        return;
      }
      if (msg.type === 'command' && msg.id != null) {
        await handleCommand(msg);
      }
    };

    socket.onerror = () => {
      // onclose will handle reconnection
    };

    socket.onclose = () => {
      if (ws !== socket) return;
      isConnecting = false;
      const wasConnected = wsConnected;
      wsConnected = false;
      activeClient = { name: '', color: '' };
      ws = null;
      updateBadge();
      broadcastPopupState();
      if (wasConnected) {
        cancelIdleDetach();
        detachAllDebuggers().catch(() => {});
      }
      scheduleReconnect();
    };
  } catch {
    isConnecting = false;
    scheduleReconnect();
  }
}

function disconnectWebSocket() {
  clearTimeout(reconnectTimer);
  isConnecting = false;
  const old = ws;
  ws = null;
  if (old) {
    try {
      old.close(1000, 'Manual disconnect');
    } catch {
      // ignore
    }
  }
  wsConnected = false;
  activeClient = { name: '', color: '' };
  updateBadge();
  broadcastPopupState();
}

function scheduleReconnect() {
  if (!settings.autoConnect) return;
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    connectWebSocket();
  }, reconnectDelayMs);
  reconnectDelayMs = Math.min(reconnectDelayMs * 1.5, 5000);
}

function wsSend(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

// Keepalive alarm wakes the MV3 service worker if Chrome suspends it while MCP client is offline
chrome.alarms.create('mcp-bridge-keepalive', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'mcp-bridge-keepalive') {
    loadSettings().then(() => {
      if (settings.autoConnect && !wsConnected) {
        connectWebSocket();
      }
    });
  }
});

chrome.runtime.onInstalled.addListener(() => {
  loadSettings().then(() => {
    updateBadge();
    connectWebSocket();
  });
});

chrome.runtime.onStartup.addListener(() => {
  loadSettings().then(() => {
    updateBadge();
    connectWebSocket();
  });
});

loadSettings().then(() => {
  updateBadge();
  connectWebSocket();
});

// ---------------------------------------------------------------------------
// Dynamic Per-Agent Tab Group Management
// ---------------------------------------------------------------------------
async function findManagedGroups() {
  const title = getActiveClientName();
  const groups = await chrome.tabGroups.query({ title });
  return groups || [];
}

async function getManagedTabs() {
  const groups = await findManagedGroups();
  if (!groups.length) return [];
  const groupIds = new Set(groups.map((g) => g.id));
  const allTabs = await chrome.tabs.query({});
  return allTabs.filter((tab) => groupIds.has(tab.groupId));
}

async function isTabManaged(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) return false;
    const group = await chrome.tabGroups.get(tab.groupId);
    return group.title === getActiveClientName();
  } catch {
    return false;
  }
}

async function addTabToManagedGroup(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const title = getActiveClientName();
  const color = getActiveClientColor();
  const groups = await findManagedGroups();
  const sameWindowGroup = groups.find((g) => g.windowId === tab.windowId);

  let groupId;
  if (sameWindowGroup) {
    groupId = await chrome.tabs.group({ tabIds: [tabId], groupId: sameWindowGroup.id });
    if (sameWindowGroup.color !== color) {
      await chrome.tabGroups.update(groupId, { color }).catch(() => {});
    }
  } else {
    groupId = await chrome.tabs.group({ tabIds: [tabId] });
    await chrome.tabGroups.update(groupId, {
      title,
      color,
      collapsed: false,
    });
  }
  pausedTabs.delete(tabId);
  broadcastPopupState();
  return groupId;
}

async function resolveTargetTab(tabId, { allowCreate = false } = {}) {
  const groupName = getActiveClientName();
  if (tabId != null) {
    const managed = await isTabManaged(tabId);
    if (!managed) {
      throw new Error(
        `Tab ${tabId} does not belong to the "${groupName}" group. ` +
          'Use tabs_create or add it from the extension popup.'
      );
    }
    if (pausedTabs.has(tabId)) {
      throw new Error(
        `The user stopped ${groupName} on tab ${tabId} by clicking Stop. ` +
          'Ask for confirmation or create a new tab.'
      );
    }
    return await chrome.tabs.get(tabId);
  }

  const managedTabs = await getManagedTabs();
  const available = managedTabs.filter((tab) => !pausedTabs.has(tab.id));
  if (available.length > 0) {
    return available.find((tab) => tab.active) || available[available.length - 1];
  }

  if (allowCreate) {
    const created = await createManagedTab({ url: 'about:blank', active: true });
    return await chrome.tabs.get(created.tabId);
  }

  throw new Error(
    `No active tab in the "${groupName}" group. Call tabs_context or tabs_create first.`
  );
}

async function createManagedTab({ url = 'about:blank', active = true, byAgent = true } = {}) {
  const groups = await findManagedGroups();
  const createProps = { url, active };
  if (groups.length > 0) {
    createProps.windowId = groups[0].windowId;
  }
  const tab = await chrome.tabs.create(createProps);
  await addTabToManagedGroup(tab.id);
  if (byAgent) {
    agentCreatedTabs.add(tab.id);
    await persistAgentTabs();
  }

  if (url && url !== 'about:blank') {
    await waitForTabComplete(tab.id, 15000).catch(() => {});
    // Attach lazily only when actually opening a real URL on behalf of the agent
    if (byAgent) {
      await attachDebugger(tab.id).catch(() => {});
      await setTabOverlay(tab.id, { visible: true, busy: false, label: t('overlayReady') });
    }
  }

  const updated = await chrome.tabs.get(tab.id);

  return {
    tabId: updated.id,
    url: updated.url || url,
    title: updated.title || '',
    groupTitle: getActiveClientName(),
  };
}

// ---------------------------------------------------------------------------
// Content Script & Visual Overlay Helpers
// ---------------------------------------------------------------------------
function isScriptableUrl(url) {
  if (!url) return false;
  return url.startsWith('http://') || url.startsWith('https://') || url.startsWith('file://');
}

async function ensureContentScript(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!isScriptableUrl(tab.url)) {
    throw new Error(`Cannot inspect this browser-restricted URL: ${tab.url || 'about:blank'}`);
  }
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'PING' });
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js'],
    });
  }
}

async function sendContentMessage(tabId, type, payload = {}) {
  await ensureContentScript(tabId);
  const resp = await chrome.tabs.sendMessage(tabId, { type, payload });
  if (!resp || !resp.ok) {
    throw new Error(resp?.error || `Page script error (${type})`);
  }
  return resp.data;
}

async function setTabOverlay(tabId, payload) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!isScriptableUrl(tab.url)) return;
    await ensureContentScript(tabId);
    await chrome.tabs.sendMessage(tabId, {
      type: 'SET_OVERLAY',
      payload: {
        clientName: getActiveClientName(),
        color: getActiveClientColor(),
        ...payload,
      },
    });
  } catch {
    // Ignore on restricted pages or closed tabs
  }
}

async function setOverlayTempHidden(tabId, hidden) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'TEMP_HIDE_OVERLAY', hidden });
  } catch {
    // Ignore
  }
}

async function moveVisualCursor(tabId, payload) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'MOVE_CURSOR', payload });
  } catch {
    // Ignore on restricted pages
  }
}

async function hideAllOverlays() {
  const tabs = await getManagedTabs();
  for (const t of tabs) {
    await setTabOverlay(t.id, { visible: false });
  }
}

// ---------------------------------------------------------------------------
// Chrome Debugger (CDP) + Console & Network Telemetry
// ---------------------------------------------------------------------------
function ensureBuffers(tabId) {
  if (!consoleBuffers.has(tabId)) consoleBuffers.set(tabId, []);
  if (!networkBuffers.has(tabId)) networkBuffers.set(tabId, new Map());
}

function pushConsoleEntry(tabId, entry) {
  ensureBuffers(tabId);
  const buf = consoleBuffers.get(tabId);
  buf.push(entry);
  if (buf.length > MAX_LOG_ITEMS) buf.shift();
}

async function attachDebugger(tabId) {
  if (attachedTabs.has(tabId)) return;
  const tab = await chrome.tabs.get(tabId);
  if (tab.url && (tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://'))) {
    throw new Error(`Chrome does not allow debugging internal pages (${tab.url}).`);
  }

  await chrome.debugger.attach({ tabId }, '1.3');
  attachedTabs.add(tabId);
  ensureBuffers(tabId);

  await Promise.allSettled([
    cdp(tabId, 'Runtime.enable'),
    cdp(tabId, 'Log.enable'),
    cdp(tabId, 'Network.enable'),
    cdp(tabId, 'Page.enable'),
  ]);

  broadcastPopupState();
}

async function detachDebugger(tabId) {
  if (attachedTabs.has(tabId)) {
    if (emulatedTabs.has(tabId)) {
      await cdp(tabId, 'Emulation.clearDeviceMetricsOverride').catch(() => {});
      emulatedTabs.delete(tabId);
    }
    try {
      await chrome.debugger.detach({ tabId });
    } catch {
      // already detached
    }
    attachedTabs.delete(tabId);
  }
  await setTabOverlay(tabId, { visible: false });
  broadcastPopupState();
}

async function detachAllDebuggers() {
  const ids = Array.from(attachedTabs);
  for (const tid of ids) {
    await detachDebugger(tid);
  }
  await hideAllOverlays();
  return ids.length;
}

function cancelIdleDetach() {
  if (idleDetachTimer) {
    clearTimeout(idleDetachTimer);
    idleDetachTimer = null;
  }
}

function scheduleIdleDetach() {
  cancelIdleDetach();
  const sec = Number(settings.idleDetachSec ?? 30);
  if (!sec || sec <= 0 || attachedTabs.size === 0) return;

  idleDetachTimer = setTimeout(async () => {
    idleDetachTimer = null;
    if (busyCount > 0 || attachedTabs.size === 0) return;
    const count = await detachAllDebuggers();
    if (count > 0) {
      recordActivity('idle', t('logAutoDetached'), true);
    }
  }, sec * 1000);
}

async function cdp(tabId, method, params = {}) {
  return await chrome.debugger.sendCommand({ tabId }, method, params);
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source.tabId;
  if (tabId == null) return;
  ensureBuffers(tabId);

  if (method === 'Runtime.consoleAPICalled') {
    const text = (params.args || [])
      .map((a) => {
        if (a.value !== undefined) return String(a.value);
        if (a.description) return a.description;
        return `[${a.type}]`;
      })
      .join(' ');
    pushConsoleEntry(tabId, {
      timestamp: Date.now(),
      level: params.type || 'log',
      text,
      url: params.stackTrace?.callFrames?.[0]?.url || '',
      line: params.stackTrace?.callFrames?.[0]?.lineNumber,
    });
  } else if (method === 'Runtime.exceptionThrown') {
    const details = params.exceptionDetails || {};
    const msg =
      details.exception?.description ||
      details.text ||
      'Uncaught exception';
    pushConsoleEntry(tabId, {
      timestamp: Date.now(),
      level: 'error',
      text: msg,
      url: details.url || '',
      line: details.lineNumber,
    });
  } else if (method === 'Log.entryAdded') {
    const entry = params.entry || {};
    pushConsoleEntry(tabId, {
      timestamp: Date.now(),
      level: entry.level === 'warning' ? 'warn' : entry.level || 'info',
      text: entry.text || '',
      url: entry.url || '',
      line: entry.lineNumber,
    });
  } else if (method === 'Network.requestWillBeSent') {
    const map = networkBuffers.get(tabId);
    map.set(params.requestId, {
      requestId: params.requestId,
      method: params.request?.method || 'GET',
      url: params.request?.url || '',
      postData: params.request?.postData ? String(params.request.postData).slice(0, 8000) : '',
      resourceType: params.type || 'Other',
      startTime: params.timestamp,
      timestamp: Date.now(),
      status: null,
      statusText: '',
      failed: false,
      errorText: '',
      durationMs: null,
    });
    if (map.size > MAX_LOG_ITEMS) {
      const oldestKey = map.keys().next().value;
      map.delete(oldestKey);
    }
  } else if (method === 'Network.responseReceived') {
    const map = networkBuffers.get(tabId);
    const entry = map.get(params.requestId);
    if (entry) {
      entry.status = params.response?.status ?? null;
      entry.statusText = params.response?.statusText || '';
      entry.mimeType = params.response?.mimeType || '';
      if (params.timestamp && entry.startTime) {
        entry.durationMs = Math.round((params.timestamp - entry.startTime) * 1000);
      }
    }
  } else if (method === 'Network.loadingFailed') {
    const map = networkBuffers.get(tabId);
    const entry = map.get(params.requestId);
    if (entry) {
      entry.failed = true;
      entry.errorText = params.errorText || 'Failed';
      if (params.timestamp && entry.startTime) {
        entry.durationMs = Math.round((params.timestamp - entry.startTime) * 1000);
      }
    }
  } else if (method === 'Page.javascriptDialogOpening') {
    const dialog = {
      type: params.type || 'alert',
      message: params.message || '',
      defaultPrompt: params.defaultPrompt || '',
      url: params.url || '',
      timestamp: Date.now(),
    };
    openDialogs.set(tabId, dialog);
    pushConsoleEntry(tabId, {
      timestamp: Date.now(),
      level: 'info',
      text: `[Dialog ${dialog.type}] ${dialog.message}`,
      url: dialog.url,
    });
  } else if (method === 'Page.javascriptDialogClosed') {
    openDialogs.delete(tabId);
  }
});

chrome.debugger.onDetach.addListener((source) => {
  const tabId = source.tabId;
  if (tabId == null) return;
  attachedTabs.delete(tabId);
  setTabOverlay(tabId, { visible: false }).catch(() => {});
  broadcastPopupState();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  attachedTabs.delete(tabId);
  emulatedTabs.delete(tabId);
  if (agentCreatedTabs.delete(tabId)) {
    persistAgentTabs();
  }
  pausedTabs.delete(tabId);
  consoleBuffers.delete(tabId);
  networkBuffers.delete(tabId);
  openDialogs.delete(tabId);
  broadcastPopupState();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'complete' && attachedTabs.has(tabId) && !pausedTabs.has(tabId)) {
    setTabOverlay(tabId, {
      visible: true,
      busy: busyCount > 0,
      label: busyCount > 0 ? t('overlayWorking') : t('overlayControlled', [getActiveClientName()]),
    }).catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// CDP Low-Level Actions (Mouse, Keyboard, Navigation, Screenshot, JS)
// ---------------------------------------------------------------------------
async function waitForTabComplete(tabId, timeoutMs = 15000) {
  const current = await chrome.tabs.get(tabId);
  if (current.status === 'complete') return;

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      reject(new Error(`Page load timeout (${timeoutMs}ms)`));
    }, timeoutMs);

    function onUpdated(id, info) {
      if (id === tabId && info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        resolve();
      }
    }
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

async function dispatchMouseClick(tabId, x, y, button = 'left', clickCount = 1) {
  await cdp(tabId, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x,
    y,
    button: 'none',
  });

  for (let i = 1; i <= clickCount; i++) {
    await cdp(tabId, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button,
      clickCount: i,
    });
    await cdp(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button,
      clickCount: i,
    });
  }
}

const KEY_DEFS = {
  Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 },
  Space: { key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 },
  Home: { key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 },
  End: { key: 'End', code: 'End', windowsVirtualKeyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
};

async function dispatchKeyShortcut(tabId, combo) {
  const parts = String(combo).split('+').map((p) => p.trim()).filter(Boolean);
  let modifiers = 0;
  let mainKey = parts[parts.length - 1] || '';

  for (const part of parts.slice(0, -1)) {
    const low = part.toLowerCase();
    if (low === 'alt') modifiers |= 1;
    else if (low === 'control' || low === 'ctrl') modifiers |= 2;
    else if (low === 'meta' || low === 'cmd' || low === 'command') modifiers |= 4;
    else if (low === 'shift') modifiers |= 8;
  }

  const def = KEY_DEFS[mainKey] || {
    key: mainKey,
    code: mainKey.length === 1 ? `Key${mainKey.toUpperCase()}` : mainKey,
    windowsVirtualKeyCode: mainKey.length === 1 ? mainKey.toUpperCase().charCodeAt(0) : 0,
    text: modifiers === 0 && mainKey.length === 1 ? mainKey : undefined,
  };

  await cdp(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyDown',
    modifiers,
    key: def.key,
    code: def.code,
    windowsVirtualKeyCode: def.windowsVirtualKeyCode,
    nativeVirtualKeyCode: def.windowsVirtualKeyCode,
    text: modifiers === 0 ? def.text : undefined,
  });

  await cdp(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyUp',
    modifiers,
    key: def.key,
    code: def.code,
    windowsVirtualKeyCode: def.windowsVirtualKeyCode,
    nativeVirtualKeyCode: def.windowsVirtualKeyCode,
  });
}

// ---------------------------------------------------------------------------
// MCP Tool Command Dispatcher
// ---------------------------------------------------------------------------
const ACTION_LABEL_KEYS = {
  tabs_context: 'actTabsContext',
  tabs_create: 'actTabsCreate',
  tabs_close: 'actTabsClose',
  navigate: 'actNavigate',
  read_page: 'actReadPage',
  find: 'actFind',
  get_page_text: 'actGetPageText',
  click: 'actClick',
  form_input: 'actFormInput',
  keyboard: 'actKeyboard',
  hover: 'actHover',
  scroll: 'actScroll',
  screenshot: 'actScreenshot',
  read_console_messages: 'actReadConsole',
  read_network_requests: 'actReadNetwork',
  get_network_response: 'actGetNetworkResponse',
  handle_dialog: 'actHandleDialog',
  drag_and_drop: 'actDragAndDrop',
  upload_file: 'actUploadFile',
  javascript_exec: 'actJavascriptExec',
  wait_for: 'actWaitFor',
  resize_window: 'actResizeWindow',
  finish_session: 'actFinishSession',
};

async function handleCommand(msg) {
  const { id, tool, args = {} } = msg;
  cancelIdleDetach();
  busyCount++;
  updateBadge();

  let targetTabId = null;

  try {
    const data = await executeTool(tool, args, (resolvedTabId) => {
      targetTabId = resolvedTabId;
      setTabOverlay(resolvedTabId, {
        visible: true,
        busy: true,
        label: ACTION_LABEL_KEYS[tool] ? t(ACTION_LABEL_KEYS[tool]) : `${tool}…`,
      }).catch(() => {});
    });

    recordActivity(tool, summarizeArgs(tool, args), true);
    wsSend({ type: 'response', id, ok: true, data });
  } catch (err) {
    recordActivity(tool, err?.message || String(err), false);
    wsSend({ type: 'response', id, ok: false, error: err?.message || String(err) });
  } finally {
    busyCount = Math.max(0, busyCount - 1);
    updateBadge();
    if (targetTabId != null && attachedTabs.has(targetTabId) && !pausedTabs.has(targetTabId)) {
      setTabOverlay(targetTabId, {
        visible: true,
        busy: false,
        label: t('overlayControlled', [getActiveClientName()]),
      }).catch(() => {});
    }
    if (busyCount === 0 && tool !== 'finish_session') {
      scheduleIdleDetach();
    }
  }
}

function summarizeArgs(tool, args) {
  if (tool === 'navigate') return args.url || '';
  if (tool === 'tabs_create') return args.url || 'about:blank';
  if (tool === 'click' || tool === 'hover') return args.ref || args.selector || `(${args.x},${args.y})`;
  if (tool === 'form_input') return `${args.ref || args.selector || ''} = ${String(args.value ?? '').slice(0, 30)}`;
  if (tool === 'find') return args.query || '';
  if (tool === 'wait_for') return args.selector || args.text || `${args.ms || 0}ms`;
  return '';
}

async function executeTool(tool, args, onTabResolved) {
  switch (tool) {
    case 'tabs_context': {
      let tabs = await getManagedTabs();
      if (tabs.length === 0 && args.createIfEmpty !== false) {
        await createManagedTab({ url: 'about:blank', active: true });
        tabs = await getManagedTabs();
      }
      return {
        groupTitle: getActiveClientName(),
        tabs: tabs.map((tab) => ({
          tabId: tab.id,
          title: tab.title || '',
          url: tab.url || '',
          active: Boolean(tab.active),
          attached: attachedTabs.has(tab.id),
          pausedByUser: pausedTabs.has(tab.id),
          openDialog: openDialogs.get(tab.id) || null,
        })),
      };
    }

    case 'tabs_create': {
      return await createManagedTab({
        url: args.url || 'about:blank',
        active: args.active !== false,
      });
    }

    case 'tabs_close': {
      const tab = await resolveTargetTab(args.tabId);
      await detachDebugger(tab.id);
      await chrome.tabs.remove(tab.id);
      return { closed: true, tabId: tab.id };
    }

    case 'navigate': {
      const tab = await resolveTargetTab(args.tabId, { allowCreate: true });
      onTabResolved(tab.id);
      const timeoutMs = Number(args.timeoutMs || 15000);
      const url = String(args.url || '').trim();

      if (url === 'back') {
        await chrome.tabs.goBack(tab.id);
      } else if (url === 'forward') {
        await chrome.tabs.goForward(tab.id);
      } else if (url === 'reload') {
        await chrome.tabs.reload(tab.id);
      } else {
        await chrome.tabs.update(tab.id, { url, active: true });
      }

      await waitForTabComplete(tab.id, timeoutMs).catch(() => {});
      await attachDebugger(tab.id).catch(() => {});
      const updated = await chrome.tabs.get(tab.id);
      await setTabOverlay(tab.id, { visible: true, busy: false, label: t('overlayNavComplete') });

      return {
        tabId: updated.id,
        url: updated.url || '',
        title: updated.title || '',
      };
    }

    case 'read_page': {
      const tab = await resolveTargetTab(args.tabId);
      await attachDebugger(tab.id);
      onTabResolved(tab.id);
      return await sendContentMessage(tab.id, 'READ_PAGE', {
        filter: args.filter || 'interactive',
        selector: args.selector || '',
        maxElements: args.maxElements || 200,
      });
    }

    case 'find': {
      const tab = await resolveTargetTab(args.tabId);
      await attachDebugger(tab.id);
      onTabResolved(tab.id);
      return await sendContentMessage(tab.id, 'FIND_ELEMENTS', {
        query: args.query,
        maxResults: args.maxResults || 25,
      });
    }

    case 'get_page_text': {
      const tab = await resolveTargetTab(args.tabId);
      await attachDebugger(tab.id);
      onTabResolved(tab.id);
      return await sendContentMessage(tab.id, 'GET_PAGE_TEXT', {
        selector: args.selector || '',
        maxLength: args.maxLength || 20000,
      });
    }

    case 'click': {
      const tab = await resolveTargetTab(args.tabId);
      await attachDebugger(tab.id);
      onTabResolved(tab.id);

      let x = args.x;
      let y = args.y;
      let targetMeta = null;

      if (args.ref || args.selector) {
        targetMeta = await sendContentMessage(tab.id, 'RESOLVE_TARGET', {
          ref: args.ref,
          selector: args.selector,
        });
        x = targetMeta.x;
        y = targetMeta.y;
      }

      if (typeof x !== 'number' || typeof y !== 'number') {
        throw new Error('Specify ref, selector, or numeric x and y coordinates.');
      }

      await moveVisualCursor(tab.id, {
        x,
        y,
        label: t('actClick'),
        click: true,
      });
      await new Promise((r) => setTimeout(r, 180));

      await dispatchMouseClick(tab.id, x, y, args.button || 'left', args.clickCount || 1);
      return { clicked: true, tabId: tab.id, x, y, target: targetMeta };
    }

    case 'hover': {
      const tab = await resolveTargetTab(args.tabId);
      await attachDebugger(tab.id);
      onTabResolved(tab.id);

      let x = args.x;
      let y = args.y;
      if (args.ref || args.selector) {
        const target = await sendContentMessage(tab.id, 'RESOLVE_TARGET', {
          ref: args.ref,
          selector: args.selector,
        });
        x = target.x;
        y = target.y;
      }
      if (typeof x !== 'number' || typeof y !== 'number') {
        throw new Error('Specify ref, selector, or x and y coordinates.');
      }
      await moveVisualCursor(tab.id, { x, y, label: t('actHover'), click: false });
      await new Promise((r) => setTimeout(r, 140));
      await cdp(tab.id, 'Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x,
        y,
        button: 'none',
      });
      return { hovered: true, tabId: tab.id, x, y };
    }

    case 'form_input': {
      const tab = await resolveTargetTab(args.tabId);
      await attachDebugger(tab.id);
      onTabResolved(tab.id);

      const prep = await sendContentMessage(tab.id, 'PREPARE_FORM_INPUT', {
        ref: args.ref,
        selector: args.selector,
        value: args.value,
        clear: args.clear !== false,
      });

      if (typeof prep.x === 'number' && typeof prep.y === 'number') {
        await moveVisualCursor(tab.id, {
          x: prep.x,
          y: prep.y,
          label: t('actFormInput'),
          click: true,
        });
        await new Promise((r) => setTimeout(r, 140));
      }

      if (!prep.handled) {
        if (args.clear !== false) {
          await dispatchKeyShortcut(tab.id, 'Backspace');
        }
        const textVal = String(args.value ?? '');
        if (textVal.length > 0) {
          await cdp(tab.id, 'Input.insertText', { text: textVal });
        }
      }

      if (args.submit) {
        await dispatchKeyShortcut(tab.id, 'Enter');
      }

      return {
        filled: true,
        tabId: tab.id,
        tag: prep.tag,
        value: args.value,
        submitted: Boolean(args.submit),
      };
    }

    case 'keyboard': {
      const tab = await resolveTargetTab(args.tabId);
      await attachDebugger(tab.id);
      onTabResolved(tab.id);

      if (args.text) {
        await cdp(tab.id, 'Input.insertText', { text: String(args.text) });
      }
      if (args.key) {
        await dispatchKeyShortcut(tab.id, args.key);
      }
      if (!args.text && !args.key) {
        throw new Error('Specify "key" or "text".');
      }
      return { ok: true, tabId: tab.id, key: args.key || null, textLength: (args.text || '').length };
    }

    case 'scroll': {
      const tab = await resolveTargetTab(args.tabId);
      await attachDebugger(tab.id);
      onTabResolved(tab.id);
      return await sendContentMessage(tab.id, 'SCROLL_PAGE', {
        ref: args.ref,
        selector: args.selector,
        direction: args.direction || 'down',
        amount: args.amount || 500,
      });
    }

    case 'screenshot': {
      const tab = await resolveTargetTab(args.tabId);
      await attachDebugger(tab.id);
      onTabResolved(tab.id);

      // Focus the tab so Chrome paints its surface reliably
      await chrome.tabs.update(tab.id, { active: true });

      const hasRegion = Array.isArray(args.region) && args.region.length === 4;
      const hasTarget = Boolean(args.ref || args.selector);
      const isZoom = hasRegion || hasTarget;

      // Default to compact JPEG for full-viewport overviews; use sharper quality on zoom
      const format = args.format === 'png' ? 'png' : 'jpeg';
      const defaultQuality = isZoom ? 90 : 60;
      const quality = Number(args.quality || defaultQuality);

      let clip = null;
      let scale = 1;
      let zoomMeta = null;

      try {
        const metrics = await sendContentMessage(tab.id, 'GET_CLIP_METRICS', {
          ref: args.ref,
          selector: args.selector,
          padding: args.padding ?? 16,
        });

        if (hasTarget && metrics.elementClip) {
          clip = { ...metrics.elementClip, scale: 1 };
          zoomMeta = metrics.elementClip;
        } else if (hasRegion) {
          const [x0, y0, x1, y1] = args.region.map(Number);
          if ([x0, y0, x1, y1].some((n) => Number.isNaN(n)) || x1 <= x0 || y1 <= y0) {
            throw new Error('Invalid region: expected [x0, y0, x1, y1] with x1 > x0 and y1 > y0.');
          }
          clip = {
            x: Math.round(metrics.viewport.scrollX + x0),
            y: Math.round(metrics.viewport.scrollY + y0),
            width: Math.round(x1 - x0),
            height: Math.round(y1 - y0),
            scale: 1,
          };
          zoomMeta = { x0, y0, x1, y1 };
        } else if (!args.fullPage) {
          // Downscale wide desktop viewports for compact token usage on overview shots
          const maxW = Number(args.maxWidth || 1280);
          scale =
            metrics.viewport.width > maxW
              ? Number((maxW / metrics.viewport.width).toFixed(3))
              : 1;
          clip = {
            x: Math.round(metrics.viewport.scrollX),
            y: Math.round(metrics.viewport.scrollY),
            width: Math.round(metrics.viewport.width),
            height: Math.round(metrics.viewport.height),
            scale,
          };
        }
      } catch (err) {
        if (isZoom) throw err;
        // Fallback to default CDP viewport capture if page metrics are unavailable
      }

      await setOverlayTempHidden(tab.id, true);
      await new Promise((r) => setTimeout(r, 80));

      const params = {
        format,
        captureBeyondViewport: Boolean(args.fullPage || hasTarget),
      };
      if (format === 'jpeg') {
        params.quality = Math.min(100, Math.max(10, quality));
      }
      if (clip) {
        params.clip = clip;
      }

      let shot;
      try {
        shot = await cdp(tab.id, 'Page.captureScreenshot', params);
      } finally {
        await setOverlayTempHidden(tab.id, false);
      }

      const updated = await chrome.tabs.get(tab.id);
      return {
        tabId: updated.id,
        url: updated.url || '',
        title: updated.title || '',
        format,
        quality: format === 'jpeg' ? params.quality : undefined,
        scale,
        zoomed: isZoom,
        zoomMeta,
        fullPage: Boolean(args.fullPage),
        base64: shot.data,
      };
    }

    case 'read_console_messages': {
      const tab = await resolveTargetTab(args.tabId);
      await attachDebugger(tab.id);
      onTabResolved(tab.id);
      ensureBuffers(tab.id);

      let items = [...consoleBuffers.get(tab.id)];
      const level = args.level || 'all';
      if (level !== 'all') {
        items = items.filter((m) => m.level === level);
      }
      if (args.pattern) {
        const re = buildSafeRegex(args.pattern);
        items = items.filter((m) => re.test(m.text));
      }
      const limit = Number(args.limit || 100);
      const sliced = items.slice(-limit);

      if (args.clear) {
        consoleBuffers.set(tab.id, []);
      }

      return {
        tabId: tab.id,
        total: items.length,
        messages: sliced,
      };
    }

    case 'read_network_requests': {
      const tab = await resolveTargetTab(args.tabId);
      await attachDebugger(tab.id);
      onTabResolved(tab.id);
      ensureBuffers(tab.id);

      let items = Array.from(networkBuffers.get(tab.id).values());
      if (args.urlPattern) {
        const re = buildSafeRegex(args.urlPattern);
        items = items.filter((r) => re.test(r.url));
      }
      const sf = args.statusFilter || 'all';
      if (sf === 'errors') {
        items = items.filter((r) => r.failed || (r.status != null && r.status >= 400));
      } else if (sf === '4xx') {
        items = items.filter((r) => r.status != null && r.status >= 400 && r.status < 500);
      } else if (sf === '5xx') {
        items = items.filter((r) => r.status != null && r.status >= 500);
      } else if (sf === '2xx') {
        items = items.filter((r) => r.status != null && r.status >= 200 && r.status < 300);
      }

      const limit = Number(args.limit || 100);
      const sliced = items.slice(-limit);
      if (args.clear) {
        networkBuffers.set(tab.id, new Map());
      }

      return {
        tabId: tab.id,
        total: items.length,
        requests: sliced,
      };
    }

    case 'get_network_response': {
      const tab = await resolveTargetTab(args.tabId);
      await attachDebugger(tab.id);
      onTabResolved(tab.id);
      ensureBuffers(tab.id);

      const requestId = String(args.requestId || '').trim();
      if (!requestId) throw new Error('Specify "requestId" from read_network_requests.');

      const meta = networkBuffers.get(tab.id).get(requestId) || {};
      const maxLength = Number(args.maxLength || 15000);
      const res = await cdp(tab.id, 'Network.getResponseBody', { requestId });
      const rawBody = res?.body ?? '';
      const truncated = rawBody.length > maxLength;

      return {
        tabId: tab.id,
        requestId,
        method: meta.method || '',
        url: meta.url || '',
        status: meta.status ?? null,
        mimeType: meta.mimeType || '',
        postData: meta.postData || '',
        base64Encoded: Boolean(res?.base64Encoded),
        truncated,
        body: truncated ? rawBody.slice(0, maxLength) + '\n…[truncated]' : rawBody,
      };
    }

    case 'handle_dialog': {
      const tab = await resolveTargetTab(args.tabId);
      await attachDebugger(tab.id);
      onTabResolved(tab.id);

      const current = openDialogs.get(tab.id) || null;
      if (args.inspectOnly) {
        return { tabId: tab.id, open: Boolean(current), dialog: current };
      }

      const accept = args.accept !== false;
      const params = { accept };
      if (args.promptText !== undefined) {
        params.promptText = String(args.promptText);
      }

      await cdp(tab.id, 'Page.handleJavaScriptDialog', params);
      openDialogs.delete(tab.id);

      return {
        tabId: tab.id,
        handled: true,
        accepted: accept,
        promptText: params.promptText ?? null,
        dialog: current,
      };
    }

    case 'drag_and_drop': {
      const tab = await resolveTargetTab(args.tabId);
      await attachDebugger(tab.id);
      onTabResolved(tab.id);

      let fromX = args.fromX;
      let fromY = args.fromY;
      if (args.fromRef || args.fromSelector) {
        const src = await sendContentMessage(tab.id, 'RESOLVE_TARGET', {
          ref: args.fromRef,
          selector: args.fromSelector,
        });
        fromX = src.x;
        fromY = src.y;
      }

      let toX = args.toX;
      let toY = args.toY;
      if (args.toRef || args.toSelector) {
        const dst = await sendContentMessage(tab.id, 'RESOLVE_TARGET', {
          ref: args.toRef,
          selector: args.toSelector,
        });
        toX = dst.x;
        toY = dst.y;
      }

      if (
        typeof fromX !== 'number' ||
        typeof fromY !== 'number' ||
        typeof toX !== 'number' ||
        typeof toY !== 'number'
      ) {
        throw new Error('Specify valid source (fromRef/fromSelector/fromX+fromY) and destination (toRef/toSelector/toX+toY).');
      }

      const steps = Math.min(40, Math.max(2, Number(args.steps || 12)));

      await moveVisualCursor(tab.id, { x: fromX, y: fromY, label: t('actDragAndDrop'), click: true });
      await new Promise((r) => setTimeout(r, 140));

      await cdp(tab.id, 'Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: fromX,
        y: fromY,
        button: 'none',
      });
      await cdp(tab.id, 'Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: fromX,
        y: fromY,
        button: 'left',
        buttons: 1,
        clickCount: 1,
      });

      for (let i = 1; i <= steps; i++) {
        const ratio = i / steps;
        const cx = Math.round(fromX + (toX - fromX) * ratio);
        const cy = Math.round(fromY + (toY - fromY) * ratio);
        await cdp(tab.id, 'Input.dispatchMouseEvent', {
          type: 'mouseMoved',
          x: cx,
          y: cy,
          button: 'left',
          buttons: 1,
        });
        if (i === steps || i % 3 === 0) {
          await moveVisualCursor(tab.id, { x: cx, y: cy, label: t('actDragAndDrop'), click: false });
        }
        await new Promise((r) => setTimeout(r, 20));
      }

      await cdp(tab.id, 'Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: toX,
        y: toY,
        button: 'left',
        buttons: 0,
        clickCount: 1,
      });
      await moveVisualCursor(tab.id, { x: toX, y: toY, label: t('actDragAndDrop'), click: true });

      return {
        dragged: true,
        tabId: tab.id,
        from: { x: fromX, y: fromY },
        to: { x: toX, y: toY },
        steps,
      };
    }

    case 'upload_file': {
      const tab = await resolveTargetTab(args.tabId);
      await attachDebugger(tab.id);
      onTabResolved(tab.id);

      const result = await sendContentMessage(tab.id, 'UPLOAD_FILES', {
        ref: args.ref,
        selector: args.selector,
        files: args.files || [],
      });

      if (typeof result.x === 'number' && typeof result.y === 'number') {
        await moveVisualCursor(tab.id, {
          x: result.x,
          y: result.y,
          label: t('actUploadFile'),
          click: true,
        });
      }

      return {
        tabId: tab.id,
        uploaded: result.uploaded,
        count: result.count,
      };
    }

    case 'javascript_exec': {
      const tab = await resolveTargetTab(args.tabId);
      await attachDebugger(tab.id);
      onTabResolved(tab.id);

      const rawCode = String(args.code || '').trim();
      if (!rawCode) throw new Error('Specify "code".');

      // Allow both simple expressions ("document.title") and multi-statement blocks ("const a = 1; return a;")
      const expression = /\breturn\b|;/.test(rawCode)
        ? `(async () => { ${rawCode} })()`
        : `(async () => (${rawCode}))()`;

      const res = await cdp(tab.id, 'Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });

      if (res.exceptionDetails) {
        const errMsg =
          res.exceptionDetails.exception?.description ||
          res.exceptionDetails.text ||
          'JavaScript execution error';
        throw new Error(errMsg);
      }

      return {
        tabId: tab.id,
        result: res.result?.value ?? null,
      };
    }

    case 'wait_for': {
      const tab = await resolveTargetTab(args.tabId);
      onTabResolved(tab.id);

      if (!args.selector && !args.text) {
        const ms = Math.min(Math.max(Number(args.ms || 1000), 0), 30000);
        await new Promise((r) => setTimeout(r, ms));
        return { waitedMs: ms };
      }

      const timeoutMs = Number(args.timeoutMs || 10000);
      const wantPresent = (args.state || 'present') === 'present';
      const deadline = Date.now() + timeoutMs;

      while (Date.now() < deadline) {
        try {
          const check = await sendContentMessage(tab.id, 'CHECK_WAIT', {
            selector: args.selector,
            text: args.text,
          });
          if (Boolean(check.matched) === wantPresent) {
            return {
              matched: true,
              state: wantPresent ? 'present' : 'absent',
              selector: args.selector || null,
              text: args.text || null,
            };
          }
        } catch {
          // Page might still be navigating
        }
        await new Promise((r) => setTimeout(r, 200));
      }

      throw new Error(
        `Timeout (${timeoutMs}ms) waiting for ${args.selector || `"${args.text}"`} to be ${wantPresent ? 'present' : 'absent'}.`
      );
    }

    case 'resize_window': {
      const tab = await resolveTargetTab(args.tabId);
      await attachDebugger(tab.id);
      onTabResolved(tab.id);

      if (args.reset) {
        if (emulatedTabs.has(tab.id)) {
          await cdp(tab.id, 'Emulation.clearDeviceMetricsOverride').catch(() => {});
          emulatedTabs.delete(tab.id);
        }
        const win = await chrome.windows.get(tab.windowId);
        return { windowId: win.id, width: win.width, height: win.height, emulated: false, reset: true };
      }

      const width = Number(args.width);
      const height = Number(args.height);
      if (!width || !height) throw new Error('Specify numeric width and height.');

      // Use true CDP viewport emulation for mobile/narrow widths (<700px) or when emulate=true
      const useEmulation = args.emulate === true || (args.emulate !== false && width < 700);
      if (useEmulation) {
        const isMobile = args.mobile !== undefined ? Boolean(args.mobile) : width <= 500;
        const deviceScaleFactor = Number(args.deviceScaleFactor || (isMobile ? 2 : 1));
        await cdp(tab.id, 'Emulation.setDeviceMetricsOverride', {
          width,
          height,
          deviceScaleFactor,
          mobile: isMobile,
        });
        emulatedTabs.add(tab.id);
        return {
          tabId: tab.id,
          width,
          height,
          emulated: true,
          mobile: isMobile,
          deviceScaleFactor,
        };
      }

      if (emulatedTabs.has(tab.id)) {
        await cdp(tab.id, 'Emulation.clearDeviceMetricsOverride').catch(() => {});
        emulatedTabs.delete(tab.id);
      }
      const win = await chrome.windows.update(tab.windowId, {
        width,
        height,
        state: 'normal',
      });
      return {
        windowId: win.id,
        width: win.width,
        height: win.height,
        emulated: false,
      };
    }

    case 'finish_session': {
      cancelIdleDetach();
      const detachedCount = await detachAllDebuggers();

      const closedTabIds = [];
      if (args.closeAgentTabs) {
        const managedTabs = await getManagedTabs();
        for (const tab of managedTabs) {
          if (agentCreatedTabs.has(tab.id)) {
            await chrome.tabs.remove(tab.id).catch(() => {});
            agentCreatedTabs.delete(tab.id);
            closedTabIds.push(tab.id);
          }
        }
        await persistAgentTabs();
      }

      if (args.ungroup) {
        const remaining = await getManagedTabs();
        if (remaining.length > 0) {
          await chrome.tabs.ungroup(remaining.map((tab) => tab.id)).catch(() => {});
        }
      }

      recordActivity(
        'finish',
        t('logSessionFinished', [String(detachedCount), String(closedTabIds.length)]),
        true
      );
      broadcastPopupState();

      return {
        finished: true,
        detachedTabs: detachedCount,
        closedTabIds,
      };
    }

    default:
      throw new Error(`Unsupported extension tool: ${tool}`);
  }
}

function buildSafeRegex(pattern) {
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  }
}

// ---------------------------------------------------------------------------
// Messages from Content Script (Stop button) and Popup UI
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  const run = async () => {
    switch (msg.type) {
      case 'USER_STOP_TAB': {
        const tabId = sender.tab?.id ?? msg.tabId;
        if (tabId != null) {
          pausedTabs.add(tabId);
          await detachDebugger(tabId);
          recordActivity('stop', t('logUserStopped', [String(tabId)]), true);
          wsSend({ type: 'event', event: 'user_stopped_tab', tabId });
        }
        return { ok: true };
      }

      case 'POPUP_GET_STATE': {
        const tabs = await getManagedTabs();
        return {
          connected: wsConnected,
          busy: busyCount > 0,
          activeClient: {
            name: getActiveClientName(),
            color: getActiveClientColor(),
          },
          settings,
          tabs: tabs.map((tab) => ({
            tabId: tab.id,
            title: tab.title || tab.url || t('newTabFallback'),
            url: tab.url || '',
            active: Boolean(tab.active),
            attached: attachedTabs.has(tab.id),
            pausedByUser: pausedTabs.has(tab.id),
          })),
          activityLog,
        };
      }

      case 'POPUP_ADD_CURRENT_TAB': {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!activeTab?.id) throw new Error('No active tab found.');
        await addTabToManagedGroup(activeTab.id);
        agentCreatedTabs.delete(activeTab.id);
        await persistAgentTabs();
        recordActivity('attach', t('logAddedTab', [activeTab.title || activeTab.url || '']), true);
        return { tabId: activeTab.id };
      }

      case 'POPUP_NEW_TAB': {
        return await createManagedTab({ url: 'about:blank', active: true, byAgent: false });
      }

      case 'POPUP_FOCUS_TAB': {
        const tab = await chrome.tabs.update(msg.tabId, { active: true });
        await chrome.windows.update(tab.windowId, { focused: true });
        return { ok: true };
      }

      case 'POPUP_RESUME_TAB': {
        pausedTabs.delete(msg.tabId);
        await attachDebugger(msg.tabId).catch(() => {});
        await setTabOverlay(msg.tabId, {
          visible: true,
          busy: false,
          label: t('overlayResumed'),
        });
        broadcastPopupState();
        return { ok: true };
      }

      case 'POPUP_UNGROUP_TAB': {
        await detachDebugger(msg.tabId);
        pausedTabs.delete(msg.tabId);
        await chrome.tabs.ungroup(msg.tabId).catch(() => {});
        broadcastPopupState();
        return { ok: true };
      }

      case 'POPUP_STOP_ALL': {
        cancelIdleDetach();
        const ids = Array.from(attachedTabs);
        for (const tid of ids) {
          pausedTabs.add(tid);
          await detachDebugger(tid);
        }
        await hideAllOverlays();
        recordActivity('stop', t('logDetachedAll'), true);
        return { detached: ids.length };
      }

      case 'POPUP_UNGROUP_ALL': {
        cancelIdleDetach();
        const tabs = await getManagedTabs();
        for (const tab of tabs) {
          await detachDebugger(tab.id);
          pausedTabs.delete(tab.id);
        }
        if (tabs.length > 0) {
          await chrome.tabs.ungroup(tabs.map((tab) => tab.id)).catch(() => {});
        }
        recordActivity('ungroup', t('logUngrouped', [String(tabs.length)]), true);
        broadcastPopupState();
        return { count: tabs.length };
      }

      case 'POPUP_SAVE_SETTINGS': {
        await saveSettings(msg.settings || {});
        disconnectWebSocket();
        if (settings.autoConnect) {
          connectWebSocket();
        }
        return { ok: true };
      }

      case 'POPUP_RECONNECT': {
        disconnectWebSocket();
        settings.autoConnect = true;
        await saveSettings({ autoConnect: true });
        connectWebSocket();
        return { ok: true };
      }

      default:
        return { ok: false, error: `Unknown message ${msg.type}` };
    }
  };

  run()
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));

  return true;
});
