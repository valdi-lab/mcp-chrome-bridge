const THEME_COLORS = {
  cyan: { accent: '#38bdf8', strong: '#0284c7' },
  blue: { accent: '#60a5fa', strong: '#2563eb' },
  orange: { accent: '#fb923c', strong: '#ea580c' },
  green: { accent: '#34d399', strong: '#059669' },
  purple: { accent: '#c084fc', strong: '#9333ea' },
  pink: { accent: '#f472b6', strong: '#db2777' },
  red: { accent: '#f87171', strong: '#dc2626' },
  yellow: { accent: '#facc15', strong: '#ca8a04' },
  grey: { accent: '#94a3b8', strong: '#475569' },
};

function t(key, substitutions) {
  return chrome.i18n?.getMessage(key, substitutions) || key;
}

function applyStaticI18n() {
  const uiLang = chrome.i18n?.getUILanguage?.();
  if (uiLang) {
    document.documentElement.lang = uiLang;
  }
  for (const el of document.querySelectorAll('[data-i18n]')) {
    const msg = t(el.dataset.i18n);
    if (msg) el.textContent = msg;
  }
  for (const el of document.querySelectorAll('[data-i18n-title]')) {
    const msg = t(el.dataset.i18nTitle);
    if (msg) el.title = msg;
  }
  for (const el of document.querySelectorAll('[data-i18n-placeholder]')) {
    const msg = t(el.dataset.i18nPlaceholder);
    if (msg) el.placeholder = msg;
  }
}

function applyAccentColor(colorName) {
  const palette = THEME_COLORS[colorName] || THEME_COLORS.cyan;
  document.documentElement.style.setProperty('--accent', palette.accent);
  document.documentElement.style.setProperty('--accent-strong', palette.strong);
}

const statusBadge = document.getElementById('statusBadge');
const statusText = document.getElementById('statusText');
const groupHeaderLabel = document.getElementById('groupHeaderLabel');
const ungroupAllBtn = document.getElementById('ungroupAllBtn');
const tabCount = document.getElementById('tabCount');
const tabList = document.getElementById('tabList');
const activityList = document.getElementById('activityList');
const portInput = document.getElementById('portInput');
const tokenInput = document.getElementById('tokenInput');
const groupTitleInput = document.getElementById('groupTitleInput');
const idleDetachInput = document.getElementById('idleDetachInput');
const toastEl = document.getElementById('toast');

let settingsLoaded = false;
let currentAgentName = 'MCP Bridge';

async function sendBg(type, payload = {}) {
  const resp = await chrome.runtime.sendMessage({ type, ...payload });
  if (!resp || !resp.ok) {
    throw new Error(resp?.error || 'Internal error');
  }
  return resp.data;
}

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => toastEl.classList.add('hidden'), 2600);
}

async function refresh() {
  try {
    const state = await sendBg('POPUP_GET_STATE');
    render(state);
  } catch (err) {
    showToast(err.message);
  }
}

function render(state) {
  const agentName = state.activeClient?.name || state.settings.groupTitle || 'MCP Bridge';
  const agentColor = state.activeClient?.color || state.settings.groupColor || 'cyan';
  currentAgentName = agentName;

  applyAccentColor(agentColor);

  statusBadge.classList.remove('online', 'offline', 'busy');
  if (state.busy) {
    statusBadge.classList.add('busy');
    statusText.textContent = t('statusRunning', [agentName]);
  } else if (state.connected) {
    statusBadge.classList.add('online');
    statusText.textContent = t('statusConnectedTo', [agentName]);
  } else {
    statusBadge.classList.add('offline');
    statusText.textContent = t('statusWaiting');
  }

  groupHeaderLabel.textContent = t('sectionTabs', [agentName]);
  ungroupAllBtn.title = t('btnUngroupTitle', [agentName]);
  tabCount.textContent = String(state.tabs.length);

  if (!settingsLoaded) {
    portInput.value = state.settings.port;
    tokenInput.value = state.settings.token || '';
    groupTitleInput.value = state.settings.groupTitle;
    idleDetachInput.value = state.settings.idleDetachSec ?? 30;
    settingsLoaded = true;
  }

  // Managed tabs list
  tabList.innerHTML = '';
  if (state.tabs.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = t('emptyTabs');
    tabList.appendChild(li);
  } else {
    for (const tab of state.tabs) {
      const li = document.createElement('li');
      li.className = 'tab-item';

      const main = document.createElement('div');
      main.className = 'tab-main';
      main.title = tab.url || tab.title;
      main.addEventListener('click', () => {
        sendBg('POPUP_FOCUS_TAB', { tabId: tab.tabId }).catch(() => {});
      });

      const dot = document.createElement('span');
      dot.className = `tab-dot ${tab.pausedByUser ? 'paused' : tab.attached ? 'attached' : ''}`;
      dot.title = tab.pausedByUser
        ? t('tabDotStopped')
        : tab.attached
          ? t('tabDotAttached')
          : t('tabDotIdle');

      const title = document.createElement('span');
      title.className = 'tab-title';
      title.textContent = tab.title || tab.url || t('tabFallback', [String(tab.tabId)]);

      main.appendChild(dot);
      main.appendChild(title);

      const controls = document.createElement('div');
      controls.className = 'tab-controls';

      if (tab.pausedByUser) {
        const resumeBtn = document.createElement('button');
        resumeBtn.className = 'icon-btn';
        resumeBtn.textContent = t('btnResume');
        resumeBtn.addEventListener('click', () => {
          sendBg('POPUP_RESUME_TAB', { tabId: tab.tabId })
            .then(refresh)
            .catch((e) => showToast(e.message));
        });
        controls.appendChild(resumeBtn);
      }

      const removeBtn = document.createElement('button');
      removeBtn.className = 'icon-btn';
      removeBtn.textContent = '×';
      removeBtn.title = t('btnRemoveTabTitle', [agentName]);
      removeBtn.addEventListener('click', () => {
        sendBg('POPUP_UNGROUP_TAB', { tabId: tab.tabId })
          .then(refresh)
          .catch((e) => showToast(e.message));
      });
      controls.appendChild(removeBtn);

      li.appendChild(main);
      li.appendChild(controls);
      tabList.appendChild(li);
    }
  }

  // Activity log
  activityList.innerHTML = '';
  if (!state.activityLog || state.activityLog.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = t('emptyActivity');
    activityList.appendChild(li);
  } else {
    for (const item of state.activityLog.slice(0, 12)) {
      const li = document.createElement('li');
      li.className = 'activity-item';

      const ts = document.createElement('span');
      ts.className = 'activity-ts';
      ts.textContent = item.ts;

      const tool = document.createElement('span');
      tool.className = `activity-tool ${item.ok ? '' : 'err'}`;
      tool.textContent = item.tool;

      const sum = document.createElement('span');
      sum.className = 'activity-summary';
      sum.textContent = item.summary || '';
      sum.title = item.summary || '';

      li.appendChild(ts);
      li.appendChild(tool);
      li.appendChild(sum);
      activityList.appendChild(li);
    }
  }
}

document.getElementById('addCurrentBtn').addEventListener('click', async () => {
  try {
    await sendBg('POPUP_ADD_CURRENT_TAB');
    showToast(t('toastTabAdded', [currentAgentName]));
    await refresh();
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('newTabBtn').addEventListener('click', async () => {
  try {
    await sendBg('POPUP_NEW_TAB');
    await refresh();
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('stopAllBtn').addEventListener('click', async () => {
  try {
    await sendBg('POPUP_STOP_ALL');
    showToast(t('toastStoppedAll'));
    await refresh();
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('ungroupAllBtn').addEventListener('click', async () => {
  try {
    await sendBg('POPUP_UNGROUP_ALL');
    showToast(t('toastUngrouped', [currentAgentName]));
    await refresh();
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('reconnectBtn').addEventListener('click', async () => {
  try {
    await sendBg('POPUP_RECONNECT');
    showToast(t('toastReconnecting'));
    setTimeout(refresh, 400);
  } catch (err) {
    showToast(err.message);
  }
});

document.getElementById('settingsForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  try {
    await sendBg('POPUP_SAVE_SETTINGS', {
      settings: {
        port: Number(portInput.value) || 19222,
        token: tokenInput.value.trim(),
        groupTitle: groupTitleInput.value.trim() || 'MCP Bridge',
        idleDetachSec: Math.max(0, Number(idleDetachInput.value) || 0),
      },
    });
    showToast(t('toastSettingsSaved'));
    setTimeout(refresh, 400);
  } catch (err) {
    showToast(err.message);
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'STATE_UPDATED') {
    refresh();
  }
});

applyStaticI18n();
refresh();
