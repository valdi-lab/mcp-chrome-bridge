(() => {
  if (window.__MCP_BRIDGE_LOADED__) return;
  window.__MCP_BRIDGE_LOADED__ = true;

  const OVERLAY_HOST_ID = '__mcp_bridge_overlay_host__';
  const refMap = new Map();
  const elToRef = new WeakMap();
  let nextRefNum = 1;

  const THEME_PALETTES = {
    cyan: { hex: '#38bdf8', bright: '#22d3ee', dark: '#0284c7', rgb: '56, 189, 248' },
    blue: { hex: '#60a5fa', bright: '#93c5fd', dark: '#2563eb', rgb: '96, 165, 250' },
    orange: { hex: '#fb923c', bright: '#fdba74', dark: '#ea580c', rgb: '251, 146, 60' },
    green: { hex: '#34d399', bright: '#6ee7b7', dark: '#059669', rgb: '52, 211, 153' },
    purple: { hex: '#c084fc', bright: '#d8b4fe', dark: '#9333ea', rgb: '192, 132, 252' },
    pink: { hex: '#f472b6', bright: '#f9a8d4', dark: '#db2777', rgb: '244, 114, 182' },
    red: { hex: '#f87171', bright: '#fca5a5', dark: '#dc2626', rgb: '248, 113, 113' },
    yellow: { hex: '#facc15', bright: '#fde047', dark: '#ca8a04', rgb: '250, 204, 21' },
    grey: { hex: '#94a3b8', bright: '#cbd5e1', dark: '#475569', rgb: '148, 163, 184' },
  };

  let activeClientName = 'MCP Bridge';
  let activeColorName = 'cyan';

  function getPalette(colorName = activeColorName) {
    return THEME_PALETTES[colorName] || THEME_PALETTES.cyan;
  }

  function t(key, substitutions) {
    return chrome.i18n?.getMessage(key, substitutions) || key;
  }

  // ---------------------------------------------------------------------------
  // Visual Overlay (Bottom-right pill, animated perimeter border, virtual cursor
  // with semi-tooltip + click ripple, and live working tab favicon)
  // ---------------------------------------------------------------------------
  let overlayRoot = null;
  let overlayShadow = null;
  let overlayBorder = null;
  let overlayPill = null;
  let overlayTitle = null;
  let overlayStatus = null;
  let overlayStopBtn = null;
  let overlayCursor = null;
  let overlayCursorPath = null;
  let overlayCursorTip = null;
  let overlayRipple = null;
  let overlayVisible = false;
  let cursorHideTimer = null;
  let lastCursorPos = { x: 0, y: 0, initialized: false };

  // Dynamic tab favicon state (shows a cursor icon in the Chrome tab bar while busy)
  let faviconActive = false;
  let savedIconLinks = [];
  let faviconTimer = null;
  let faviconFrame = 0;

  function buildCursorFaviconUrl(pulseOn) {
    const p = getPalette();
    const glow = pulseOn ? p.bright : p.dark;
    const dotOpacity = pulseOn ? '1' : '0.35';
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">` +
      `<rect x="1" y="1" width="30" height="30" rx="8" fill="#0f172a" stroke="${glow}" stroke-width="2.2"/>` +
      `<path d="M9 6.5 L9 23.5 L14.2 18.8 L17.6 25.5 L20.6 24 L17.3 17.5 L23.5 17.5 Z" fill="#f8fafc" stroke="${p.dark}" stroke-width="1.3" stroke-linejoin="round"/>` +
      `<circle cx="24.5" cy="8.5" r="3" fill="${p.hex}" opacity="${dotOpacity}"/>` +
      `</svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
  }

  function applyFaviconFrame() {
    const head = document.head || document.documentElement;
    if (!head) return;
    let link = head.querySelector('link[data-mcp-bridge-favicon="1"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      link.type = 'image/svg+xml';
      link.setAttribute('data-mcp-bridge-favicon', '1');
      head.appendChild(link);
    }
    faviconFrame = (faviconFrame + 1) % 2;
    link.href = buildCursorFaviconUrl(faviconFrame === 1);
  }

  function setWorkingFavicon(active) {
    const head = document.head || document.documentElement;
    if (!head) return;

    if (active) {
      if (faviconActive) return;
      faviconActive = true;
      savedIconLinks = [];
      const existing = head.querySelectorAll('link[rel~="icon"]:not([data-mcp-bridge-favicon="1"])');
      for (const el of existing) {
        savedIconLinks.push(el.cloneNode(true));
        el.remove();
      }
      applyFaviconFrame();
      faviconTimer = setInterval(applyFaviconFrame, 650);
    } else {
      if (!faviconActive) return;
      faviconActive = false;
      clearInterval(faviconTimer);
      faviconTimer = null;
      const injected = head.querySelector('link[data-mcp-bridge-favicon="1"]');
      if (injected) injected.remove();
      for (const orig of savedIconLinks) {
        head.appendChild(orig);
      }
      savedIconLinks = [];
    }
  }

  function ensureOverlay() {
    if (overlayRoot && document.getElementById(OVERLAY_HOST_ID)) {
      return;
    }

    const existing = document.getElementById(OVERLAY_HOST_ID);
    if (existing) existing.remove();

    const host = document.createElement('div');
    host.id = OVERLAY_HOST_ID;
    host.style.cssText =
      'position:fixed;inset:0;pointer-events:none;z-index:2147483647;display:none;';

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host {
          all: initial;
          --mcp-accent: #38bdf8;
          --mcp-bright: #22d3ee;
          --mcp-rgb: 56, 189, 248;
        }
        .mcp-frame {
          position: fixed;
          inset: 0;
          pointer-events: none;
          border: 3px solid rgba(var(--mcp-rgb), 0.82);
          box-shadow: inset 0 0 22px rgba(var(--mcp-rgb), 0.24);
          box-sizing: border-box;
          transition: border-color 0.2s ease, box-shadow 0.2s ease;
        }
        .mcp-frame.busy {
          border-color: var(--mcp-bright);
          animation: mcpPulse 1.3s ease-in-out infinite;
        }
        @keyframes mcpPulse {
          0%, 100% {
            box-shadow: inset 0 0 18px rgba(var(--mcp-rgb), 0.22);
          }
          50% {
            box-shadow: inset 0 0 36px rgba(var(--mcp-rgb), 0.5);
          }
        }
        .mcp-pill {
          position: fixed;
          bottom: 16px;
          right: 16px;
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 8px 12px 8px 14px;
          border-radius: 999px;
          background: rgba(15, 23, 42, 0.92);
          backdrop-filter: blur(10px);
          -webkit-backdrop-filter: blur(10px);
          border: 1px solid rgba(var(--mcp-rgb), 0.55);
          box-shadow: 0 10px 30px rgba(2, 6, 23, 0.45);
          color: #f8fafc;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          font-size: 13px;
          line-height: 1.2;
          pointer-events: auto;
          user-select: none;
        }
        .mcp-dot {
          width: 9px;
          height: 9px;
          border-radius: 50%;
          background: var(--mcp-accent);
          box-shadow: 0 0 8px var(--mcp-accent);
          flex-shrink: 0;
        }
        .mcp-pill.busy .mcp-dot {
          background: var(--mcp-bright);
          animation: mcpBlink 0.9s ease-in-out infinite;
        }
        @keyframes mcpBlink {
          0%, 100% { opacity: 1; transform: scale(1); }
          50% { opacity: 0.45; transform: scale(0.8); }
        }
        .mcp-text {
          display: flex;
          flex-direction: column;
          gap: 1px;
        }
        .mcp-title {
          font-weight: 600;
          letter-spacing: 0.01em;
          color: #f8fafc;
        }
        .mcp-sub {
          font-size: 11px;
          color: #94a3b8;
          max-width: 240px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .mcp-stop {
          appearance: none;
          border: 1px solid rgba(248, 113, 113, 0.45);
          background: rgba(239, 68, 68, 0.2);
          color: #fecaca;
          font-size: 11px;
          font-weight: 600;
          padding: 4px 10px;
          border-radius: 999px;
          cursor: pointer;
          transition: background 0.15s ease, border-color 0.15s ease;
        }
        .mcp-stop:hover {
          background: rgba(239, 68, 68, 0.42);
          border-color: rgba(248, 113, 113, 0.85);
          color: #ffffff;
        }
        .mcp-cursor {
          position: fixed;
          top: 0;
          left: 0;
          pointer-events: none;
          opacity: 0;
          transform: translate3d(-100px, -100px, 0);
          transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease;
          will-change: transform, opacity;
        }
        .mcp-cursor.visible {
          opacity: 1;
        }
        .mcp-cursor.visible.idle {
          opacity: 0.78;
        }
        .mcp-cursor-svg {
          width: 24px;
          height: 24px;
          filter: drop-shadow(0 2px 5px rgba(2, 6, 23, 0.55));
          display: block;
          transform: translate(-3px, -2px);
        }
        .mcp-cursor-tip {
          position: absolute;
          left: 18px;
          top: 18px;
          padding: 3px 9px;
          border-radius: 999px;
          background: rgba(15, 23, 42, 0.8);
          backdrop-filter: blur(6px);
          -webkit-backdrop-filter: blur(6px);
          border: 1px solid rgba(var(--mcp-rgb), 0.55);
          color: #f8fafc;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          font-size: 11px;
          font-weight: 500;
          white-space: nowrap;
          max-width: 220px;
          overflow: hidden;
          text-overflow: ellipsis;
          box-shadow: 0 4px 12px rgba(2, 6, 23, 0.3);
          transition: opacity 250ms ease;
        }
        .mcp-cursor.idle .mcp-cursor-tip {
          opacity: 0;
        }
        .mcp-cursor-tip:empty {
          display: none;
        }
        .mcp-ripple {
          position: fixed;
          top: 0;
          left: 0;
          width: 28px;
          height: 28px;
          margin-left: -14px;
          margin-top: -14px;
          border-radius: 50%;
          border: 2.5px solid var(--mcp-bright);
          background: rgba(var(--mcp-rgb), 0.25);
          pointer-events: none;
          opacity: 0;
        }
        .mcp-ripple.animate {
          animation: mcpRipple 420ms ease-out forwards;
        }
        @keyframes mcpRipple {
          0% {
            opacity: 0.95;
            transform: translate3d(var(--rx), var(--ry), 0) scale(0.35);
          }
          100% {
            opacity: 0;
            transform: translate3d(var(--rx), var(--ry), 0) scale(1.75);
          }
        }
      </style>
      <div class="mcp-frame" id="frame"></div>
      <div class="mcp-pill" id="pill">
        <span class="mcp-dot"></span>
        <div class="mcp-text">
          <span class="mcp-title" id="title"></span>
          <span class="mcp-sub" id="status"></span>
        </div>
        <button class="mcp-stop" id="stopBtn"></button>
      </div>
      <div class="mcp-ripple" id="ripple"></div>
      <div class="mcp-cursor" id="cursor">
        <svg class="mcp-cursor-svg" viewBox="0 0 24 24" fill="none">
          <path
            id="cursorPath"
            d="M4.5 2.5L4.5 18.8L9.1 14.5L12.1 20.6L14.7 19.3L11.8 13.4L17.6 13.4L4.5 2.5Z"
            fill="#38bdf8"
            stroke="#ffffff"
            stroke-width="1.6"
            stroke-linejoin="round"
          />
        </svg>
        <div class="mcp-cursor-tip" id="cursorTip"></div>
      </div>
    `;

    overlayRoot = host;
    overlayShadow = shadow;
    overlayBorder = shadow.getElementById('frame');
    overlayPill = shadow.getElementById('pill');
    overlayTitle = shadow.getElementById('title');
    overlayStatus = shadow.getElementById('status');
    overlayStopBtn = shadow.getElementById('stopBtn');
    overlayCursor = shadow.getElementById('cursor');
    overlayCursorPath = shadow.getElementById('cursorPath');
    overlayCursorTip = shadow.getElementById('cursorTip');
    overlayRipple = shadow.getElementById('ripple');

    applyOverlayIdentity(activeClientName, activeColorName);
    overlayStatus.textContent = t('overlayConnected');

    overlayStopBtn.textContent = t('overlayStop');
    overlayStopBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      chrome.runtime.sendMessage({ type: 'USER_STOP_TAB' }).catch(() => {});
      setOverlay({ visible: false });
    });

    (document.documentElement || document.body).appendChild(host);
  }

  function applyOverlayIdentity(clientName, colorName) {
    if (clientName) activeClientName = clientName;
    if (colorName) activeColorName = colorName;
    const p = getPalette(activeColorName);
    if (overlayRoot) {
      overlayRoot.style.setProperty('--mcp-accent', p.hex);
      overlayRoot.style.setProperty('--mcp-bright', p.bright);
      overlayRoot.style.setProperty('--mcp-rgb', p.rgb);
    }
    if (overlayTitle) {
      overlayTitle.textContent = t('overlayTitle', [activeClientName]);
    }
    if (overlayStopBtn) {
      overlayStopBtn.title = t('overlayStopTitle', [activeClientName]);
    }
    if (overlayCursorPath) {
      overlayCursorPath.setAttribute('fill', p.hex);
    }
  }

  function moveCursor({ x, y, label = '', click = false } = {}) {
    ensureOverlay();
    clearTimeout(cursorHideTimer);

    const targetX =
      typeof x === 'number'
        ? x
        : lastCursorPos.initialized
          ? lastCursorPos.x
          : Math.round(window.innerWidth * 0.72);
    const targetY =
      typeof y === 'number'
        ? y
        : lastCursorPos.initialized
          ? lastCursorPos.y
          : Math.round(window.innerHeight * 0.25);

    lastCursorPos = { x: targetX, y: targetY, initialized: true };
    overlayCursor.style.transform = `translate3d(${targetX}px, ${targetY}px, 0)`;
    overlayCursor.classList.add('visible');
    overlayCursor.classList.remove('idle');
    if (label) {
      overlayCursorTip.textContent = label;
    }

    // Flip tooltip to the left/top when near viewport edges so it never clips
    const flipX = targetX > window.innerWidth - 220;
    const flipY = targetY > window.innerHeight - 60;
    overlayCursorTip.style.left = flipX ? 'auto' : '18px';
    overlayCursorTip.style.right = flipX ? '14px' : 'auto';
    overlayCursorTip.style.top = flipY ? '-26px' : '18px';

    if (click) {
      overlayRipple.style.setProperty('--rx', `${targetX}px`);
      overlayRipple.style.setProperty('--ry', `${targetY}px`);
      overlayRipple.classList.remove('animate');
      void overlayRipple.offsetWidth;
      overlayRipple.classList.add('animate');
    }
  }

  function hideCursor() {
    clearTimeout(cursorHideTimer);
    if (!overlayCursor) return;
    overlayCursor.classList.remove('visible', 'idle');
  }

  function setCursorIdle(delayMs = 1400) {
    clearTimeout(cursorHideTimer);
    if (!overlayCursor || !lastCursorPos.initialized) return;
    cursorHideTimer = setTimeout(() => {
      overlayCursor?.classList.add('idle');
    }, delayMs);
  }

  function setOverlay({ visible, busy = false, label = '', clientName = '', color = '' }) {
    if (!visible) {
      overlayVisible = false;
      setWorkingFavicon(false);
      hideCursor();
      const host = document.getElementById(OVERLAY_HOST_ID);
      if (host) host.style.display = 'none';
      return;
    }

    ensureOverlay();
    applyOverlayIdentity(clientName || activeClientName, color || activeColorName);
    overlayVisible = true;
    overlayRoot.style.display = 'block';
    overlayBorder.classList.toggle('busy', Boolean(busy));
    overlayPill.classList.toggle('busy', Boolean(busy));
    const displayLabel = label || (busy ? t('overlayWorking') : t('overlayControlled', [activeClientName]));
    overlayStatus.textContent = displayLabel;

    setWorkingFavicon(Boolean(busy));

    if (busy) {
      moveCursor({ label: displayLabel });
    } else if (lastCursorPos.initialized) {
      overlayCursor.classList.add('visible');
      setCursorIdle(1400);
    }
  }

  function setTempHidden(hidden) {
    const host = document.getElementById(OVERLAY_HOST_ID);
    if (!host) return;
    if (hidden) {
      host.style.display = 'none';
    } else if (overlayVisible) {
      host.style.display = 'block';
    }
  }

  // ---------------------------------------------------------------------------
  // DOM Inspection, Ref Registry & Interactive Helpers
  // ---------------------------------------------------------------------------
  const INTERACTIVE_TAGS = new Set([
    'A',
    'BUTTON',
    'INPUT',
    'TEXTAREA',
    'SELECT',
    'OPTION',
    'SUMMARY',
    'DETAILS',
  ]);

  const INTERACTIVE_ROLES = new Set([
    'button',
    'link',
    'textbox',
    'searchbox',
    'checkbox',
    'radio',
    'switch',
    'combobox',
    'listbox',
    'option',
    'tab',
    'menuitem',
    'menuitemcheckbox',
    'menuitemradio',
    'slider',
    'spinbutton',
  ]);

  const SEMANTIC_TAGS = new Set([
    'H1',
    'H2',
    'H3',
    'H4',
    'H5',
    'H6',
    'MAIN',
    'NAV',
    'HEADER',
    'FOOTER',
    'FORM',
    'DIALOG',
    'LABEL',
    'P',
    'LI',
    'TH',
    'TD',
    'IMG',
  ]);

  function isOverlayNode(el) {
    if (!el) return false;
    if (el.id === OVERLAY_HOST_ID) return true;
    return Boolean(el.closest && el.closest(`#${OVERLAY_HOST_ID}`));
  }

  function getTopViewportRect(el) {
    const rect = el.getBoundingClientRect();
    let offsetX = 0;
    let offsetY = 0;
    try {
      let win = el.ownerDocument?.defaultView;
      while (win && win !== window && win.frameElement) {
        const fRect = win.frameElement.getBoundingClientRect();
        offsetX += fRect.left;
        offsetY += fRect.top;
        win = win.parent;
      }
    } catch {
      // Cross-origin frame boundary
    }
    return {
      left: rect.left + offsetX,
      top: rect.top + offsetY,
      width: rect.width,
      height: rect.height,
    };
  }

  function querySelectorDeep(selector) {
    const docs = [document];
    for (const frame of document.querySelectorAll('iframe')) {
      try {
        if (frame.contentDocument) docs.push(frame.contentDocument);
      } catch {
        // Cross-origin iframe
      }
    }

    let firstHidden = null;
    for (const doc of docs) {
      let nodes;
      try {
        nodes = doc.querySelectorAll(selector);
      } catch {
        return null;
      }
      for (const el of nodes) {
        if (isOverlayNode(el)) continue;
        if (isVisible(el)) return el;
        if (!firstHidden) firstHidden = el;
      }
    }
    return firstHidden;
  }

  function isVisible(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (isOverlayNode(el)) return false;
    const view = el.ownerDocument?.defaultView || window;
    const style = view.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    return true;
  }

  function isInteractive(el) {
    if (INTERACTIVE_TAGS.has(el.tagName)) {
      if (el.tagName === 'A' && !el.hasAttribute('href') && !el.onclick) return false;
      if (el.tagName === 'INPUT' && el.type === 'hidden') return false;
      return true;
    }
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (INTERACTIVE_ROLES.has(role)) return true;
    if (el.isContentEditable) return true;
    if (el.hasAttribute('onclick')) return true;
    const tabIdx = el.getAttribute('tabindex');
    if (tabIdx !== null && tabIdx !== '-1') return true;
    return false;
  }

  function getAccessibleName(el) {
    const ariaLabel = el.getAttribute('aria-label');
    if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();

    const doc = el.ownerDocument || document;
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const parts = labelledBy
        .split(/\s+/)
        .map((id) => doc.getElementById(id)?.innerText?.trim())
        .filter(Boolean);
      if (parts.length) return parts.join(' ');
    }

    if (el.id) {
      const label = doc.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (label && label.innerText?.trim()) return label.innerText.trim();
    }

    const parentLabel = el.closest('label');
    if (parentLabel && parentLabel !== el) {
      const clone = parentLabel.cloneNode(true);
      clone.querySelectorAll('input,select,textarea').forEach((n) => n.remove());
      const txt = clone.textContent?.trim();
      if (txt) return txt;
    }

    if (el.getAttribute('placeholder')) return el.getAttribute('placeholder').trim();
    if (el.getAttribute('title')) return el.getAttribute('title').trim();
    if (el.getAttribute('alt')) return el.getAttribute('alt').trim();
    return '';
  }

  function cleanText(str, maxLen = 140) {
    if (!str) return '';
    const normalized = String(str).replace(/\s+/g, ' ').trim();
    if (normalized.length <= maxLen) return normalized;
    return normalized.slice(0, maxLen - 1) + '…';
  }

  function pruneDetachedRefs() {
    for (const [ref, weak] of refMap.entries()) {
      const el = weak.deref();
      if (!el || !el.isConnected) {
        refMap.delete(ref);
      }
    }
  }

  function registerElement(el) {
    const existingRef = elToRef.get(el);
    if (existingRef && refMap.has(existingRef)) {
      return existingRef;
    }
    const ref = `ref_${nextRefNum++}`;
    refMap.set(ref, new WeakRef(el));
    elToRef.set(el, ref);
    return ref;
  }

  function lookupElement({ ref, selector }) {
    if (ref) {
      const weak = refMap.get(ref);
      const el = weak?.deref();
      if (el && el.isConnected) return el;
      throw new Error(`Element "${ref}" not found or removed from DOM. Run read_page or find again.`);
    }
    if (selector) {
      const el = querySelectorDeep(selector);
      if (!el || isOverlayNode(el)) {
        throw new Error(`No element found for CSS selector: ${selector}`);
      }
      return el;
    }
    throw new Error('Specify either "ref" or "selector".');
  }

  function serializeElement(el, ref) {
    const rect = getTopViewportRect(el);
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role') || undefined;
    const name = cleanText(getAccessibleName(el), 120) || undefined;
    const rawText =
      tag === 'input' || tag === 'textarea' || tag === 'select'
        ? ''
        : cleanText(el.innerText || el.textContent || '', 140);

    const entry = {
      ref,
      tag,
      rect: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    };
    if (role) entry.role = role;
    if (name) entry.name = name;
    if (rawText && rawText !== name) entry.text = rawText;
    if (el.id) entry.id = el.id;
    if (tag === 'input' || tag === 'button') {
      const t = el.getAttribute('type');
      if (t) entry.type = t;
    }
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      if (el.type === 'checkbox' || el.type === 'radio') {
        entry.checked = Boolean(el.checked);
      } else if (el.type === 'password') {
        entry.value = el.value ? '••••••' : '';
      } else {
        entry.value = cleanText(el.value, 120);
      }
      if (el.placeholder) entry.placeholder = cleanText(el.placeholder, 80);
    }
    if (tag === 'a' && el.href) {
      entry.href = cleanText(el.href, 160);
    }
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') {
      entry.disabled = true;
    }
    return entry;
  }

  function* walkElements(root) {
    if (!root) return;
    const stack = [root];
    while (stack.length) {
      const node = stack.pop();
      if (!node || node.nodeType !== Node.ELEMENT_NODE) continue;
      if (node.id === OVERLAY_HOST_ID) continue;
      yield node;
      if (node.shadowRoot) {
        const sChildren = Array.from(node.shadowRoot.children);
        for (let i = sChildren.length - 1; i >= 0; i--) {
          stack.push(sChildren[i]);
        }
      }
      if (node.tagName === 'IFRAME') {
        try {
          const frameBody = node.contentDocument?.body || node.contentDocument?.documentElement;
          if (frameBody) stack.push(frameBody);
        } catch {
          // Cross-origin iframe cannot be inspected
        }
      }
      const children = node.children;
      for (let i = children.length - 1; i >= 0; i--) {
        stack.push(children[i]);
      }
    }
  }

  function readPage({ filter = 'interactive', selector = '', maxElements = 200 } = {}) {
    pruneDetachedRefs();

    const root = selector ? querySelectorDeep(selector) : document.body || document.documentElement;
    if (!root) {
      throw new Error(selector ? `Root selector not found: ${selector}` : 'Document not ready');
    }

    const elements = [];
    let truncated = false;

    for (const el of walkElements(root)) {
      if (!isVisible(el)) continue;

      const interactive = isInteractive(el);
      const include =
        filter === 'all'
          ? interactive ||
            SEMANTIC_TAGS.has(el.tagName) ||
            Boolean(el.getAttribute('role'))
          : interactive;

      if (!include) continue;

      // In 'all' mode, avoid redundant container nodes that have no direct text or label
      if (filter === 'all' && !interactive) {
        const hasOwnText = Array.from(el.childNodes).some(
          (n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim().length > 0
        );
        const hasName = Boolean(getAccessibleName(el));
        if (!hasOwnText && !hasName && el.tagName !== 'IMG') continue;
      }

      if (elements.length >= maxElements) {
        truncated = true;
        break;
      }

      const ref = registerElement(el);
      elements.push(serializeElement(el, ref));
    }

    return {
      url: location.href,
      title: document.title,
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
        scrollX: Math.round(window.scrollX),
        scrollY: Math.round(window.scrollY),
      },
      count: elements.length,
      truncated,
      elements,
    };
  }

  function findElements({ query, maxResults = 25 } = {}) {
    const q = String(query || '').trim();
    if (!q) throw new Error('Specify a "query" parameter.');

    const matches = [];
    const seen = new Set();

    // 1. Try CSS selector match first (including same-origin iframes and hidden file inputs)
    try {
      const docs = [document];
      for (const frame of document.querySelectorAll('iframe')) {
        try {
          if (frame.contentDocument) docs.push(frame.contentDocument);
        } catch {
          // Cross-origin iframe
        }
      }
      for (const doc of docs) {
        const cssNodes = doc.querySelectorAll(q);
        for (const el of cssNodes) {
          if (matches.length >= maxResults) break;
          const isFileInput = el.tagName === 'INPUT' && el.type === 'file';
          if ((!isVisible(el) && !isFileInput) || seen.has(el)) continue;
          seen.add(el);
          const ref = registerElement(el);
          matches.push(serializeElement(el, ref));
        }
      }
    } catch {
      // Not a valid CSS selector — fall back to semantic/text search
    }

    // 2. Case-insensitive text / label / placeholder / role match
    if (matches.length < maxResults) {
      const needle = q.toLowerCase();
      for (const el of walkElements(document.body || document.documentElement)) {
        if (matches.length >= maxResults) break;
        if (seen.has(el) || !isVisible(el)) continue;

        const name = getAccessibleName(el).toLowerCase();
        const role = (el.getAttribute('role') || '').toLowerCase();
        const text = (el.innerText || '').toLowerCase();
        const placeholder = (el.getAttribute('placeholder') || '').toLowerCase();
        const tag = el.tagName.toLowerCase();

        const directText = Array.from(el.childNodes)
          .filter((n) => n.nodeType === Node.TEXT_NODE)
          .map((n) => n.textContent)
          .join(' ')
          .toLowerCase();

        const isMatch =
          name.includes(needle) ||
          placeholder.includes(needle) ||
          role === needle ||
          directText.includes(needle) ||
          (isInteractive(el) && text.includes(needle)) ||
          (tag === needle && isInteractive(el));

        if (!isMatch) continue;
        seen.add(el);
        const ref = registerElement(el);
        matches.push(serializeElement(el, ref));
      }
    }

    return {
      query: q,
      count: matches.length,
      matches,
    };
  }

  function getPageText({ selector = '', maxLength = 20000 } = {}) {
    const root = selector ? querySelectorDeep(selector) : document.body;
    if (!root) throw new Error(`Element not found: ${selector || 'document.body'}`);

    const host = document.getElementById(OVERLAY_HOST_ID);
    const prevDisplay = host ? host.style.display : null;
    if (host) host.style.display = 'none';
    let text = '';
    try {
      text = (root.innerText || root.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
    } finally {
      if (host && prevDisplay !== null) host.style.display = prevDisplay;
    }

    const truncated = text.length > maxLength;
    return {
      url: location.href,
      title: document.title,
      truncated,
      text: truncated ? text.slice(0, maxLength) + '\n…[truncated]' : text,
    };
  }

  async function resolveTargetForPointer({ ref, selector }) {
    const el = lookupElement({ ref, selector });
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const rect = getTopViewportRect(el);
    if (rect.width <= 0 || rect.height <= 0) {
      throw new Error('Element found but not visible (0x0 dimensions).');
    }
    return {
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
      tag: el.tagName.toLowerCase(),
      type: (el.getAttribute('type') || '').toLowerCase(),
      isContentEditable: Boolean(el.isContentEditable),
    };
  }

  function prepareFormInput({ ref, selector, value, clear = true }) {
    const el = lookupElement({ ref, selector });
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();

    const rect = getTopViewportRect(el);
    const cx = Math.round(rect.left + rect.width / 2);
    const cy = Math.round(rect.top + rect.height / 2);

    if (tag === 'select') {
      const targetVal = String(value);
      let matched = false;
      for (const opt of el.options) {
        if (opt.value === targetVal || opt.text.trim().toLowerCase() === targetVal.toLowerCase()) {
          el.value = opt.value;
          matched = true;
          break;
        }
      }
      if (!matched) {
        throw new Error(`Option "${targetVal}" not found in <select>.`);
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { handled: true, tag, value: el.value, x: cx, y: cy };
    }

    if (tag === 'input' && (type === 'checkbox' || type === 'radio')) {
      const desired = Boolean(value);
      if (el.checked !== desired) {
        el.click();
      }
      return { handled: true, tag, type, checked: Boolean(el.checked), x: cx, y: cy };
    }

    const role = (el.getAttribute('role') || '').toLowerCase();
    if (role === 'checkbox' || role === 'radio' || role === 'switch') {
      const desired = Boolean(value);
      const current = el.getAttribute('aria-checked') === 'true';
      if (current !== desired) {
        el.click();
      }
      const after = el.getAttribute('aria-checked') === 'true';
      return { handled: true, tag, role, checked: after, x: cx, y: cy };
    }

    el.focus();
    if (clear) {
      if (el.isContentEditable) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      } else if (typeof el.select === 'function') {
        el.select();
      }
    }

    return {
      handled: false,
      tag,
      type,
      x: cx,
      y: cy,
    };
  }

  function findBestScrollableContainer(horizontal = false) {
    let best = null;
    let bestArea = 0;
    for (const el of walkElements(document.body || document.documentElement)) {
      if (!isVisible(el)) continue;
      const view = el.ownerDocument?.defaultView || window;
      const style = view.getComputedStyle(el);
      const ov = horizontal ? style.overflowX : style.overflowY;
      if (ov !== 'auto' && ov !== 'scroll' && ov !== 'overlay') continue;
      const scrollable = horizontal
        ? el.scrollWidth > el.clientWidth + 2
        : el.scrollHeight > el.clientHeight + 2;
      if (!scrollable) continue;
      const rect = el.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (area > bestArea) {
        bestArea = area;
        best = el;
      }
    }
    return best;
  }

  function scrollPage({ ref, selector, direction = 'down', amount = 500 } = {}) {
    if (ref || selector) {
      const el = lookupElement({ ref, selector });
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
      const rect = getTopViewportRect(el);
      return {
        scrolledToElement: true,
        rect: {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
        scrollX: Math.round(window.scrollX),
        scrollY: Math.round(window.scrollY),
      };
    }

    const dx = direction === 'left' ? -amount : direction === 'right' ? amount : 0;
    const dy = direction === 'up' ? -amount : direction === 'down' ? amount : 0;
    const prevX = window.scrollX;
    const prevY = window.scrollY;
    window.scrollBy({ left: dx, top: dy, behavior: 'instant' });

    if (window.scrollX !== prevX || window.scrollY !== prevY) {
      return {
        scrolledToElement: false,
        scrolledContainer: false,
        scrollX: Math.round(window.scrollX),
        scrollY: Math.round(window.scrollY),
        scrollHeight: document.documentElement.scrollHeight,
        innerHeight: window.innerHeight,
      };
    }

    // SPA fallback: window is not scrollable, scroll the primary inner scrollable container
    const horizontal = direction === 'left' || direction === 'right';
    const container = findBestScrollableContainer(horizontal);
    if (container) {
      container.scrollBy({ left: dx, top: dy, behavior: 'instant' });
      return {
        scrolledToElement: false,
        scrolledContainer: true,
        containerTag: container.tagName.toLowerCase(),
        containerClass: cleanText(container.className || '', 60),
        scrollLeft: Math.round(container.scrollLeft),
        scrollTop: Math.round(container.scrollTop),
        scrollHeight: container.scrollHeight,
        clientHeight: container.clientHeight,
      };
    }

    return {
      scrolledToElement: false,
      scrolledContainer: false,
      scrollX: Math.round(window.scrollX),
      scrollY: Math.round(window.scrollY),
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
    };
  }

  function getClipMetrics({ ref, selector, padding = 16 } = {}) {
    const viewport = {
      scrollX: window.scrollX,
      scrollY: window.scrollY,
      width: window.innerWidth,
      height: window.innerHeight,
    };

    if (!ref && !selector) {
      return { viewport, elementClip: null };
    }

    const el = lookupElement({ ref, selector });
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const rect = getTopViewportRect(el);
    const pad = Math.max(0, Number(padding) || 0);

    const x = Math.max(0, window.scrollX + rect.left - pad);
    const y = Math.max(0, window.scrollY + rect.top - pad);
    const width = Math.max(1, Math.round(rect.width + pad * 2));
    const height = Math.max(1, Math.round(rect.height + pad * 2));

    return {
      viewport: {
        scrollX: window.scrollX,
        scrollY: window.scrollY,
        width: window.innerWidth,
        height: window.innerHeight,
      },
      elementClip: { x: Math.round(x), y: Math.round(y), width, height },
    };
  }

  function uploadFilesToInput({ ref, selector, files = [] } = {}) {
    const el = lookupElement({ ref, selector });
    if (el.tagName !== 'INPUT' || el.type !== 'file') {
      throw new Error(
        `Target element is <${el.tagName.toLowerCase()} type="${el.type || ''}">, expected <input type="file">.`
      );
    }
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error('No files provided for upload.');
    }

    const view = el.ownerDocument?.defaultView || window;
    const dt = new view.DataTransfer();
    for (const f of files) {
      const binary = atob(f.base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const fileObj = new view.File([bytes], f.name, {
        type: f.mimeType || 'application/octet-stream',
        lastModified: Date.now(),
      });
      dt.items.add(fileObj);
    }

    el.files = dt.files;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));

    const rect = getTopViewportRect(el);
    return {
      uploaded: files.map((f) => ({ name: f.name, size: f.size, mimeType: f.mimeType })),
      count: el.files.length,
      x: rect.width > 0 ? Math.round(rect.left + rect.width / 2) : null,
      y: rect.height > 0 ? Math.round(rect.top + rect.height / 2) : null,
    };
  }

  function checkWaitCondition({ selector, text }) {
    if (selector) {
      const el = querySelectorDeep(selector);
      return Boolean(el && isVisible(el));
    }
    if (text) {
      const host = document.getElementById(OVERLAY_HOST_ID);
      const prev = host ? host.style.display : null;
      if (host) host.style.display = 'none';
      try {
        const bodyText = document.body?.innerText || '';
        return bodyText.includes(text);
      } finally {
        if (host && prev !== null) host.style.display = prev;
      }
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // Message Listener from Background Service Worker
  // ---------------------------------------------------------------------------
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return false;

    const run = async () => {
      switch (msg.type) {
        case 'PING':
          return { ok: true };
        case 'SET_OVERLAY':
          setOverlay(msg.payload || {});
          return { ok: true };
        case 'MOVE_CURSOR':
          moveCursor(msg.payload || {});
          return { ok: true };
        case 'TEMP_HIDE_OVERLAY':
          setTempHidden(Boolean(msg.hidden));
          return { ok: true };
        case 'READ_PAGE':
          return readPage(msg.payload);
        case 'FIND_ELEMENTS':
          return findElements(msg.payload);
        case 'GET_PAGE_TEXT':
          return getPageText(msg.payload);
        case 'RESOLVE_TARGET':
          return await resolveTargetForPointer(msg.payload);
        case 'PREPARE_FORM_INPUT':
          return prepareFormInput(msg.payload);
        case 'SCROLL_PAGE':
          return scrollPage(msg.payload);
        case 'GET_CLIP_METRICS':
          return getClipMetrics(msg.payload);
        case 'UPLOAD_FILES':
          return uploadFilesToInput(msg.payload);
        case 'CHECK_WAIT':
          return { matched: checkWaitCondition(msg.payload) };
        default:
          throw new Error(`Unknown content message: ${msg.type}`);
      }
    };

    run()
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));

    return true;
  });
})();
