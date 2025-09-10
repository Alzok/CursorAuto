// Cursor Cruise Control - content script
// Injects a floating UI to queue prompts and automates sending them sequentially
// to the Cursor cloud agent page. The most critical logic is completion detection.
//
// Completion detection strategy (robust, multi-signal):
// 1) Observe the native submit button disabled state: sending starts when it becomes disabled
//    and completes when it re-enables.
// 2) Observe chat/response container for new response blocks appended after send.
// 3) Observe presence/absence of known loading indicators (spinners, aria-busy, codicon-loading).
// We combine these with timeouts and a safety min-wait to avoid false positives.

(function () {
  // Verbose debug logging gate
  const CCC_LOG_PREFIX = '[CCC]';
  const CCC_VERBOSE = (() => {
    try {
      const q = new URLSearchParams(location.search);
      if (q.get('cccDebug') === '1') return true;
      const v = localStorage.getItem('ccc.debugVerbose');
      if (v === 'true') return true;
    } catch {}
    return false; // disable by default now that UI is stable
  })();
  const cccLog = (...args) => { if (CCC_VERBOSE) try { console.info(CCC_LOG_PREFIX, ...args); } catch {} };
  cccLog('Boot', { href: location.href, readyState: document.readyState });
  // Guard against unhandled rejections from extension reloads/storage
  try {
    window.addEventListener('unhandledrejection', (e) => {
      // Prevent noisy console errors when the extension reloads ("Extension context invalidated")
      try { e.preventDefault(); } catch {}
      const msg = (e && e.reason && (e.reason.message || String(e.reason))) || '';
      if (CCC_VERBOSE && msg) console.debug('[CCC] Unhandled rejection suppressed:', msg);
    });
  } catch {}
  const APP_ID = 'cursor-cruise-control';
  const STORAGE_KEYS = {
    globalPrefix: 'ccc.globalPrefix',
    prompts: 'ccc.prompts',
    loopSinglePrompt: 'ccc.loopSinglePrompt',
    loopDelayMs: 'ccc.loopDelayMs',
    minWaitMs: 'ccc.minWaitMs',
    hardTimeoutMs: 'ccc.hardTimeoutMs',
    strictMode: 'ccc.strictMode',
    ultraStrictMode: 'ccc.ultraStrictMode',
    debugOn: 'ccc.debugOn',
    retryCount: 'ccc.retryCount',
    backoffMs: 'ccc.backoffMs',
    continueOnError: 'ccc.continueOnError',
    dryRun: 'ccc.dryRun',
    activeTab: 'ccc.activeTab',
    panelMinimized: 'ccc.minimized',
    compactMode: 'ccc.compact',
    selectors: 'ccc.selectors'
  };

  const RUNTIME_KEY = 'ccc.runtime';
  const LOCK_KEY = 'ccc.lock';
  const LOCK_TTL_MS = 8000;
  const LOCK_HEARTBEAT_MS = 3000;
  const instanceId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  // Storage helpers: prefer chrome.storage.sync/local when available, fallback to localStorage
  let chromeStorageHealthy = true;
  function isChromeStorageAvailable() {
    try {
      // runtime.id becomes undefined when the extension is reloaded/disabled
      return chromeStorageHealthy && typeof chrome !== 'undefined' && !!chrome?.storage && !!chrome?.runtime?.id;
    } catch {
      return false;
    }
  }
  const storage = {
    async getSync(keysWithDefaults) {
      const keys = Object.keys(keysWithDefaults);
      if (isChromeStorageAvailable() && chrome.storage.sync) {
        try {
          const res = await chrome.storage.sync.get(keys);
          return Object.fromEntries(keys.map((k) => [k, res[k] ?? keysWithDefaults[k]]));
        } catch (err) {
          const msg = String(err?.message || err);
          const invalidated = msg.toLowerCase().includes('context invalidated');
          if (!invalidated && CCC_VERBOSE) console.debug('[CCC] sync.get fallback due to error:', msg);
          else if (invalidated && CCC_VERBOSE) console.debug('[CCC] sync.get suppressed (extension context invalidated)');
          if (invalidated) chromeStorageHealthy = false;
        }
      }
      const out = {};
      for (const k of keys) {
        try {
          const v = localStorage.getItem(k);
          out[k] = v ?? keysWithDefaults[k];
        } catch {
          out[k] = keysWithDefaults[k];
        }
      }
      return out;
    },
    async setSync(obj) {
      if (isChromeStorageAvailable() && chrome.storage.sync) {
        try {
          await chrome.storage.sync.set(obj);
        } catch (err) {
          const msg = String(err?.message || err);
          const invalidated = msg.toLowerCase().includes('context invalidated');
          if (!invalidated && CCC_VERBOSE) console.debug('[CCC] sync.set fallback due to error:', msg);
          else if (invalidated && CCC_VERBOSE) console.debug('[CCC] sync.set suppressed (extension context invalidated)');
          if (invalidated) chromeStorageHealthy = false;
        }
      }
      // always mirror to local for resilience
      for (const [k, v] of Object.entries(obj)) {
        try { localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); } catch {}
      }
    },
    async getLocal(key) {
      if (isChromeStorageAvailable() && chrome.storage.local) {
        try {
          const res = await chrome.storage.local.get([key]);
          return res[key];
        } catch (err) {
          const msg = String(err?.message || err);
          const invalidated = msg.toLowerCase().includes('context invalidated');
          if (!invalidated && CCC_VERBOSE) console.debug('[CCC] local.get fallback due to error:', msg);
          else if (invalidated && CCC_VERBOSE) console.debug('[CCC] local.get suppressed (extension context invalidated)');
          if (invalidated) chromeStorageHealthy = false;
        }
      }
      try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : undefined;
      } catch { return undefined; }
    },
    async setLocal(key, value) {
      if (isChromeStorageAvailable() && chrome.storage.local) {
        try {
          await chrome.storage.local.set({ [key]: value });
          return;
        } catch (err) {
          const msg = String(err?.message || err);
          const invalidated = msg.toLowerCase().includes('context invalidated');
          if (!invalidated && CCC_VERBOSE) console.debug('[CCC] local.set fallback due to error:', msg);
          else if (invalidated && CCC_VERBOSE) console.debug('[CCC] local.set suppressed (extension context invalidated)');
          if (invalidated) chromeStorageHealthy = false;
        }
      }
      try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
    },
    async removeLocal(key) {
      if (isChromeStorageAvailable() && chrome.storage.local) {
        try {
          await chrome.storage.local.remove([key]);
          return;
        } catch (err) {
          const msg = String(err?.message || err);
          const invalidated = msg.toLowerCase().includes('context invalidated');
          if (!invalidated && CCC_VERBOSE) console.debug('[CCC] local.remove fallback due to error:', msg);
          else if (invalidated && CCC_VERBOSE) console.debug('[CCC] local.remove suppressed (extension context invalidated)');
          if (invalidated) chromeStorageHealthy = false;
        }
      }
      try { localStorage.removeItem(key); } catch {}
    }
  };

  // Default selectors and current overrides
  const DEFAULT_SELECTORS = {
    inputSelector: 'div[contenteditable="true"][role="textbox"][data-lexical-editor="true"]',
    submitSelector: '#bg-composer-submit-btn',
    chatSelector: '[aria-live="polite"],[aria-live="assertive"]',
    spinnerSelector: '.codicon-loading, .codicon-tree-item-loading, [aria-busy="true"], .animate-spin, .loading, [data-state="loading"]',
    sidebarGeneratingSelector: '',
    sidebarIdleSelector: ''
  };
  let currentSelectors = { ...DEFAULT_SELECTORS };

  // Early handling if already injected: ensure rescue exists and bail
  const preExisting = document.getElementById(APP_ID);
  if (preExisting) {
    cccLog('Container already present; ensuring rescue button exists and exiting');
    try {
      if (!document.querySelector('.ccc-rescue')) {
        const btn = document.createElement('button');
        btn.className = 'ccc-rescue';
        btn.title = 'Reopen Cursor Auto panel';
        btn.innerHTML = '<img alt="Cursor Auto" />';
        document.documentElement.appendChild(btn);
        btn.addEventListener('click', async () => {
          try {
            const panel = document.querySelector('.ccc-panel');
            if (panel) {
              panel.style.display = '';
              const body = panel.querySelector('.ccc-body');
              if (body) body.style.display = '';
              const min = panel.querySelector('.ccc-minimize');
              if (min) min.textContent = '–';
            }
          } catch {}
        });
        // Set icons for header and rescue (handle stale ids after reload)
        try {
          const url = (typeof chrome !== 'undefined' && chrome.runtime?.getURL) ? chrome.runtime.getURL('icons/icon128.png') : '/icons/icon128.png';
          const logo = document.querySelector('.ccc-logo');
          if (logo) logo.src = url;
          const rescueImg = btn.querySelector('img');
          if (rescueImg) rescueImg.src = url;
        } catch {}
        cccLog('Rescue button created (post-detect)');
      }
    } catch {}
    return;
  }

  // Utility: debounce
  function debounce(fn, ms) {
    let t;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  }

  // Heuristics to find essential DOM nodes. Use configurable selectors with fallbacks.
  function findComposerElements() {
    let input = null;
    let submit = null;
    let chatArea = null;
    try { input = document.querySelector(currentSelectors.inputSelector); } catch {}
    if (!input) {
      input = document.querySelector('div[contenteditable="true"][role="textbox"]');
    }
    try { submit = document.querySelector(currentSelectors.submitSelector); } catch {}
    if (!submit) {
      const candidateButtons = Array.from(document.querySelectorAll('button'));
      submit = candidateButtons.find((b) => b.id?.includes('composer') || b.ariaLabel?.match(/send|submit/i));
      if (!submit && input) {
        submit = input.closest('div')?.querySelector('button');
      }
    }
    try { chatArea = document.querySelector(currentSelectors.chatSelector); } catch {}
    if (!chatArea) {
      chatArea = document.querySelector('main [data-radix-scroll-area-viewport], main');
    }
    return { input, submit, chatArea };
  }

  // Panel position helpers
  function clampToViewport(left, top, width, height, margin = 8) {
    const maxLeft = Math.max(margin, window.innerWidth - width - margin);
    const maxTop = Math.max(margin, window.innerHeight - height - margin);
    return {
      left: Math.min(maxLeft, Math.max(margin, Math.round(left))),
      top: Math.min(maxTop, Math.max(margin, Math.round(top)))
    };
  }
  function ensurePanelInViewport(panel, reason = 'ensure') {
    try {
      const rect = panel.getBoundingClientRect();
      const { left, top } = clampToViewport(rect.left, rect.top, rect.width, rect.height);
      if (left !== Math.round(rect.left) || top !== Math.round(rect.top)) {
        panel.style.left = `${left}px`;
        panel.style.top = `${top}px`;
        panel.style.right = 'auto';
        panel.style.bottom = 'auto';
        cccLog('panel:clamp', { reason, from: { left: rect.left, top: rect.top }, to: { left, top } });
        storage.setLocal('ccc.panel.pos', { left, top });
      }
    } catch {}
  }

  function insertTextIntoContentEditable(el, text) {
    // Clear existing content
    el.focus();
    // Try Selection API to set text reliably into lexical editor
    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
    }
    // Use execCommand as a fallback for contenteditable
    // First clear content
    el.innerHTML = '';
    document.execCommand('insertText', false, text);
    // Dispatch input events that frameworks rely on
    el.dispatchEvent(new InputEvent('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('keyup', { bubbles: true }));
  }

  function clickElement(el) {
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    el.click();
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  }

  // legacy helper removed (textarea prompts)

  function createUI() {
    const container = document.createElement('div');
    container.id = APP_ID;
    container.className = 'ccc-root';
    container.innerHTML = `
      <div class="ccc-panel">
        <div class="ccc-header">
          <div class="ccc-title"><img class="ccc-logo" alt="Cursor Auto"/> Cursor Auto</div>
          <div>
            <button class="ccc-minimize" title="Réduire">–</button>
            <button class="ccc-close" title="Fermer">✕</button>
          </div>
        </div>
        <div class="ccc-body">
          <div class="ccc-label-row"><label class="ccc-label">Global prefix (optionnel)</label><span class="ccc-info" data-tooltip="Ajouté en tête de chaque prompt.">ⓘ</span></div>
          <textarea class="ccc-global" placeholder="Instruction globale (optionnelle)"></textarea>

          <div class="ccc-label-row"><label class="ccc-label">Prompts</label><span class="ccc-info" data-tooltip="Les prompts s'exécutent l'un après l'autre. Définissez le nombre d'exécutions par ligne, ou activez ∞ pour une boucle.">ⓘ</span></div>
          <div class="ccc-repeater">
            <ul class="ccc-prompt-list"></ul>
          </div>

          <div class="ccc-row">
            <label class="ccc-delay">Delay ms entre prompts <input type="number" min="0" step="100" class="ccc-delay-input" value="1000"/></label>
            <span class="ccc-info" data-tooltip="Temps à attendre entre deux prompts (en millisecondes).">ⓘ</span>
          </div>

          <div class="ccc-actions">
            <button class="ccc-start">Start</button>
            <button class="ccc-stop" disabled>Stop</button>
          </div>

          <div class="ccc-status">Idle</div>
        </div>
      </div>
    `;
    document.documentElement.appendChild(container);
    cccLog('UI container appended');
    return container;
  }

  async function restoreSettings(root) {
    cccLog('restoreSettings:start');
    const values = await storage.getSync({
      [STORAGE_KEYS.globalPrefix]: '',
      [STORAGE_KEYS.prompts]: '',
      [STORAGE_KEYS.loopSinglePrompt]: 'false',
      [STORAGE_KEYS.loopDelayMs]: '1000'
    });
    const getNum = (k, fallback) => {
      const v = values[k];
      const n = parseInt(v ?? localStorage.getItem(k) ?? `${fallback}`, 10);
      return Number.isFinite(n) ? n : fallback;
    };
    const getStr = (k, fallback) => {
      const v = values[k];
      const s = (v ?? localStorage.getItem(k));
      return (s ?? fallback) || fallback;
    };
    const globalEl = root.querySelector('.ccc-global');
    if (globalEl) globalEl.value = getStr(STORAGE_KEYS.globalPrefix, '');
    // Build repeater from stored prompts (fallback legacy textarea string)
    const stored = getStr(STORAGE_KEYS.prompts, '');
    const rows = [];
    try {
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed)) {
        for (const r of parsed) {
          if (r && typeof r.text === 'string') rows.push({ text: r.text, count: Number(r.count) || 1, infinite: !!r.infinite });
        }
      }
    } catch {
      const lines = stored.split('\n').map((s) => s.trim()).filter(Boolean);
      for (const line of lines) rows.push({ text: line, count: 1, infinite: false });
    }
    const list = root.querySelector('.ccc-prompt-list');
    if (list) {
      list.innerHTML = '';
      for (const r of rows) addPromptRow(root, r.text, r.count, r.infinite);
      if (rows.length === 0) addPromptRow(root, '', 1, false);
    }
    const delayEl = root.querySelector('.ccc-delay-input');
    if (delayEl) delayEl.value = String(getNum(STORAGE_KEYS.loopDelayMs, 1000));
    cccLog('restoreSettings:done');
  }

  function persistSettings(root) {
    const debounced = debounce(() => {
      const rows = collectPromptRows(root);
      const payload = {
        [STORAGE_KEYS.globalPrefix]: root.querySelector('.ccc-global').value,
        [STORAGE_KEYS.prompts]: JSON.stringify(rows),
        [STORAGE_KEYS.loopDelayMs]: root.querySelector('.ccc-delay-input').value
      };
      // mirror to both storages
      storage.setSync(payload);
    }, 300);

    ['.ccc-global', '.ccc-delay-input'].forEach((sel) => {
      root.querySelector(sel).addEventListener('input', debounced);
    });
    root.querySelector('.ccc-body').addEventListener('input', (e) => {
      if (e.target.closest('.ccc-prompt-item')) debounced();
    });
    root.querySelector('.ccc-body').addEventListener('click', (e) => {
      const addBtn = e.target.closest('.ccc-row-add');
      const clearBtn = null;
      const delBtn = e.target.closest('.ccc-row-del');
      const infBtn = e.target.closest('.ccc-row-inf');
      const upBtn = e.target.closest('.ccc-row-up');
      const downBtn = e.target.closest('.ccc-row-down');
      if (addBtn) { addPromptRow(root, '', 1, false); debounced(); }
      if (delBtn) { const li = delBtn.closest('.ccc-prompt-item'); if (li) { const ul = li.parentElement; li.remove(); if (ul && ul.children.length === 0) addPromptRow(root, '', 1, false); debounced(); } }
      if (infBtn) { const li = infBtn.closest('.ccc-prompt-item'); if (li) { const box = li.querySelector('.ccc-prompt-inf'); const count = li.querySelector('.ccc-prompt-count'); const pressed = infBtn.getAttribute('aria-pressed') === 'true'; const next = !pressed; infBtn.setAttribute('aria-pressed', String(next)); box.checked = next; count.disabled = next; debounced(); } }
      if (upBtn) { const li = upBtn.closest('.ccc-prompt-item'); const ul = li?.parentElement; if (li && ul && li.previousElementSibling) { ul.insertBefore(li, li.previousElementSibling); debounced(); } }
      if (downBtn) { const li = downBtn.closest('.ccc-prompt-item'); const ul = li?.parentElement; if (li && ul && li.nextElementSibling) { ul.insertBefore(li.nextElementSibling, li); debounced(); } }
    });
    // Removed advanced selectors and debug toggles for simplified UI
  }

  function addPromptRow(root, text, count, infinite) {
    const ul = root.querySelector('.ccc-prompt-list');
    if (!ul) return;
    const li = document.createElement('li');
    li.className = 'ccc-prompt-item';
    li.innerHTML = `
      <textarea class="ccc-prompt-input" placeholder="Entrez un prompt..."></textarea>
      <input type="number" min="1" max="9" step="1" class="ccc-prompt-count" title="Nombre d'exécutions (1–9)" />
      <button type="button" class="ccc-row-inf" title="Boucle infinie" aria-pressed="false">∞</button>
      <div class="ccc-row-arrows">
        <button type="button" class="ccc-row-up" title="Monter">↑</button>
        <button type="button" class="ccc-row-down" title="Descendre">↓</button>
      </div>
      <button type="button" class="ccc-row-del" title="Supprimer">✕</button>
      <button type="button" class="ccc-row-add" title="Ajouter">+</button>
      <input type="checkbox" class="ccc-prompt-inf" style="display:none"/>
    `;
    ul.appendChild(li);
    li.querySelector('.ccc-prompt-input').value = text || '';
    li.querySelector('.ccc-prompt-count').value = String(Math.max(1, Math.min(9, Number(count) || 1)));
    li.querySelector('.ccc-prompt-inf').checked = !!infinite;
    if (infinite) {
      li.querySelector('.ccc-row-inf').setAttribute('aria-pressed', 'true');
      li.querySelector('.ccc-prompt-count').disabled = true;
    }
  }

  function collectPromptRows(root) {
    const rows = [];
    const items = root.querySelectorAll('.ccc-prompt-item');
    items.forEach((li) => {
      const text = li.querySelector('.ccc-prompt-input')?.value?.trim() || '';
      const count = Math.max(1, Math.min(9, parseInt(li.querySelector('.ccc-prompt-count')?.value || '1', 10)));
      const infinite = !!li.querySelector('.ccc-prompt-inf')?.checked;
      if (text) rows.push({ text, count, infinite });
    });
    return rows;
  }

  function validateUI(root) {
    const rows = collectPromptRows(root);
    const hasAny = rows.some(r => r.text);
    const startBtn = root.querySelector('.ccc-start');
    if (startBtn) startBtn.disabled = !hasAny;
  }

  // UI/UX enhancements: tabs, progress bar, toasts, shortcuts
  function enhanceUI(root) {
    const panel = root.querySelector('.ccc-panel');
    const header = root.querySelector('.ccc-header');
    const body = root.querySelector('.ccc-body');
    if (!panel || !header || !body) return;
    cccLog('enhanceUI:start');
    // Keyboard shortcuts (reduced)
    window.addEventListener('keydown', (e) => {
      if (!e.altKey || !e.shiftKey) return;
      const startBtn = root.querySelector('.ccc-start');
      const panel = root.querySelector('.ccc-panel');
      switch ((e.key || '').toLowerCase()) {
        case 's': if (startBtn) { startBtn.click(); e.preventDefault(); } break;
        case 'r': {
          if (panel) {
            panel.style.left = '';
            panel.style.top = '';
            panel.style.right = '0px';
            panel.style.bottom = 'auto';
            storage.setLocal('ccc.panel.pos', { left: window.innerWidth - panel.getBoundingClientRect().width - 16, top: 16 });
            cccLog('shortcut:R -> reset panel position');
            e.preventDefault();
          }
          break;
        }
      }
    });
    try {
      const rect = panel.getBoundingClientRect();
      cccLog('enhanceUI:panel-visible', { left: rect.left, top: rect.top, w: rect.width, h: rect.height, display: panel.style.display || 'auto' });
    } catch {}
  }

  function showToast(root, message) { /* removed toasts in simplified UI */ }

  function setProgress(root, completed, total) { /* progress removed */ }

  // Presets removed

  // History removed

  async function getAverageDurationMs() {
    try {
      const list = (await storage.getLocal('ccc.history')) || [];
      const durations = list
        .filter((x) => x.startedAt && x.endedAt && !x.error)
        .slice(-20)
        .map((x) => Math.max(0, x.endedAt - x.startedAt));
      if (!durations.length) return 30000; // default 30s if unknown
      return Math.max(1000, Math.round(durations.reduce((a, b) => a + b, 0) / durations.length));
    } catch { return 30000; }
  }

  function formatEta(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    const m = Math.floor(s / 60);
    const ss = s % 60;
    return `${m}:${String(ss).padStart(2, '0')}`;
  }

  // Determine if agent is currently generating
  function isGenerating({ submit, chatArea }) {
    // Signal A: submit disabled
    const submitDisabled = !!(submit && submit.hasAttribute('disabled'));
    // Signal B: spinners
    let spinner = null;
    try { spinner = document.querySelector(currentSelectors.spinnerSelector); } catch {}
    if (!spinner) {
      try { spinner = document.querySelector('.codicon-loading, .codicon-tree-item-loading, [aria-busy="true"], .animate-spin, .loading, [data-state="loading"]'); } catch {}
    }
    // Signal C: input blocked (aria-disabled)
    const blocked = document.querySelector('[role="textbox"][aria-disabled="true"]');
    // Any signal indicates generating
    return Boolean(submitDisabled || spinner || blocked);
  }

  // Wait for generation to complete after a send action (event-driven + fallbacks).
  async function waitForCompletion({ submit, chatArea }, options = {}) {
    const {
      minWaitMs = 1500,
      hardTimeoutMs = 5 * 60 * 1000,
      strictMode = false,
      ultraStrictMode = false,
      signal,
      debugUpdater
    } = options;

    const start = performance.now();
    const countMessages = () => (chatArea ? chatArea.querySelectorAll('[data-message-id], article, li, div[data-kind="message"]').length : 0);
    const baselineCount = countMessages();
    let observedNewMessage = false;

    // Observe new messages
    const target = chatArea || document.body;
    const mo = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'childList' && (m.addedNodes && m.addedNodes.length > 0)) {
          observedNewMessage = true;
        }
      }
    });
    try {
      mo.observe(target, { childList: true, subtree: true });
    } catch (e) {
      // ignore if cannot observe
    }

    // Wait for generating to start (or timeout quickly)
    const startTimeoutAt = performance.now() + 5000;
    while (performance.now() < startTimeoutAt) {
      if (signal?.aborted) throw new Error('Aborted');
      if (isGenerating({ submit, chatArea })) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    // Poll with events until completion
    while (true) {
      if (signal?.aborted) throw new Error('Aborted');
      const elapsed = performance.now() - start;
      if (elapsed > hardTimeoutMs) throw new Error('Completion wait timed out');

      const submitDisabled = !!(submit && submit.hasAttribute('disabled'));
      const spinnerPresent = !!document.querySelector(currentSelectors.spinnerSelector) || !!document.querySelector('.codicon-loading, .codicon-tree-item-loading, [aria-busy="true"], .animate-spin, .loading, [data-state="loading"]');
      const inputBlocked = !!document.querySelector('[role="textbox"][aria-disabled="true"]');
      const sidebarGen = currentSelectors.sidebarGeneratingSelector ? !!document.querySelector(currentSelectors.sidebarGeneratingSelector) : null;
      const sidebarIdle = currentSelectors.sidebarIdleSelector ? !!document.querySelector(currentSelectors.sidebarIdleSelector) : null;
      const gen = submitDisabled || spinnerPresent || inputBlocked || (sidebarGen === true) || (sidebarIdle === false);
      const msgCount = countMessages();
      const msgDelta = msgCount - baselineCount;
      const minWaitSatisfied = elapsed >= minWaitMs;

      const signals = {
        submitEnabled: !submitDisabled,
        spinnerGone: !spinnerPresent,
        newMessage: observedNewMessage || msgDelta > 0,
        inputUnblocked: !inputBlocked,
        sidebarIdle: sidebarIdle === null ? true : sidebarIdle === true,
        sidebarNotGenerating: sidebarGen === null ? true : sidebarGen === false
      };

      const baseScore = Number(signals.submitEnabled) + Number(signals.spinnerGone) + Number(signals.newMessage);
      const extendedScore = baseScore + Number(signals.inputUnblocked) + Number(signals.sidebarIdle) + Number(signals.sidebarNotGenerating);
      const strictSatisfied = baseScore >= 2; // 2/3 of core signals
      const ultraSatisfied = (baseScore >= 2) && (extendedScore >= 5); // require extra confirmations

      // debug update
      if (typeof debugUpdater === 'function') {
        debugUpdater({ submitDisabled, spinnerPresent, msgDelta, strictSatisfied });
      }

      if (!gen && minWaitSatisfied) {
        const conditionOk = ultraStrictMode ? ultraSatisfied : (strictMode ? strictSatisfied : signals.newMessage);
        if (conditionOk) {
          // settle
          await new Promise((r) => setTimeout(r, 300));
          if (!isGenerating({ submit, chatArea })) break;
        }
      }

      // Event-driven wait with small idle
      await new Promise((r) => setTimeout(r, 150));
    }

    mo.disconnect();
  }

  async function runSequence(root, controller) {
    const status = root.querySelector('.ccc-status');
    const startBtn = root.querySelector('.ccc-start');
    const stopBtn = root.querySelector('.ccc-stop');
    const loopSingle = root.querySelector('.ccc-loop-single');
    const delayInput = root.querySelector('.ccc-delay-input');

    let { input, submit, chatArea } = findComposerElements();
    if (!input || !submit) {
      status.textContent = 'Error: Could not find input or submit button';
      return;
    }

    stopBtn.disabled = false;
    startBtn.disabled = true;
    // simplified controls: no pause/continue/skip

    const globalPrefix = root.querySelector('.ccc-global').value.trim();
    const rows = collectPromptRows(root);
    const queue = [];
    for (const r of rows) {
      if (!r || !r.text) continue;
      if (r.infinite) {
        queue.push({ text: r.text, infinite: true });
      } else {
        const n = Math.max(1, Number(r.count) || 1);
        for (let k = 0; k < n; k++) queue.push({ text: r.text, infinite: false });
      }
    }
    const retryCount = 1;
    const backoffMs = 2000;
    const continueOnError = true;

    // Acquire multi-tab lock
    const now = Date.now();
    const existingLock = await storage.getLocal(LOCK_KEY);
    if (existingLock && existingLock.ownerId && (now - (existingLock.timestampMs || 0) < LOCK_TTL_MS) && existingLock.ownerId !== instanceId) {
      status.textContent = 'Locked by another tab. Try again later.';
      startBtn.disabled = false;
      stopBtn.disabled = true;
      return;
    }
    await storage.setLocal(LOCK_KEY, { ownerId: instanceId, timestampMs: now });
    let hb = setInterval(() => { storage.setLocal(LOCK_KEY, { ownerId: instanceId, timestampMs: Date.now() }); }, LOCK_HEARTBEAT_MS);

    // no history actions

    function refreshRefs() {
      const refs = findComposerElements();
      if (refs.input) input = refs.input;
      if (refs.submit) submit = refs.submit;
      if (refs.chatArea) chatArea = refs.chatArea;
    }

    async function waitIfPaused() { /* no pause */ }

    async function sendOnePrompt(promptText, index, total) {
      const finalText = globalPrefix ? `${globalPrefix}\n\n${promptText}` : promptText;

      // progress + ETA
      const avgMs = await getAverageDurationMs();
      const remaining = Math.max(0, total - index);
      const eta = formatEta(avgMs * remaining);
      status.textContent = `Running prompt ${index + 1} of ${total} (ETA ${eta})`;

      const startedAt = Date.now();
      await appendHistory({ status: 'start', startedAt, prompt: finalText });
      await renderHistory(root);

      refreshRefs();
      {
        await waitIfPaused();
        insertTextIntoContentEditable(input, finalText);
        // Some UIs enable the button after input settles
        await new Promise((r) => setTimeout(r, 50));

        if (submit.hasAttribute('disabled')) {
          // try to nudge by key event
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
        }

        refreshRefs();
        clickElement(submit);
      }

      const minWaitMs = 1500;
      const hardTimeoutMs = 300000;
      const strictMode = false;
      const ultraStrictMode = false;

      const debugUpdater = null;

      let attempt = 0;
      let lastErr = null;
      while (attempt <= retryCount) {
        if (controller?.signal?.aborted) throw new Error('Aborted');
        await waitIfPaused();
        try {
          if (isDryRun) {
            await new Promise((r) => setTimeout(r, Math.max(300, Math.round(minWaitMs * 0.75))));
          } else {
            await waitForCompletion({ submit, chatArea }, { minWaitMs, hardTimeoutMs, strictMode, ultraStrictMode, signal: controller?.signal, debugUpdater });
          }
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          if (attempt >= retryCount) break;
          const sleepMs = backoffMs * Math.pow(2, attempt);
          await new Promise((r) => setTimeout(r, sleepMs));
          attempt += 1;
          continue;
        }
      }
      if (lastErr) {
        console.warn('Prompt failed after retries:', lastErr);
        if (!continueOnError) throw lastErr;
      }

      // no history
    }

    const total = queue.length || 1;
    let i = 0;
    do {
      if (controller?.signal?.aborted) break;
      const next = queue.shift();
      if (!next) break;

      // simplified: no skip

      // Persist runtime state before executing prompt
      await storage.setLocal(RUNTIME_KEY, {
        running: true,
        instanceId,
        index: i,
        total,
        queue: [...queue],
        prompts: rows.map(r => r.text),
        globalPrefix,
        options: {
          loopSingle: false,
          delay: parseInt(delayInput.value || '0', 10),
          minWait: 1500,
          hardTimeout: 300000,
          strict: false,
          retryCount,
          backoffMs,
          continueOnError
        }
      });

      await sendOnePrompt(next.text || String(next), i, total);
      if (next.infinite) queue.push(next);
      i += 1;
      // progress removed

      if (controller?.signal?.aborted) break;

      const delay = Math.max(0, parseInt(delayInput.value || '0', 10));
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    } while (queue.length > 0 && !(controller?.signal?.aborted));

    startBtn.disabled = false;
    stopBtn.disabled = true;
    status.textContent = (controller?.signal?.aborted) ? 'Stopped' : 'Finished';

    // Clear runtime and release lock
    await storage.removeLocal(RUNTIME_KEY);
    try { clearInterval(hb); } catch {}
    const lock = await storage.getLocal(LOCK_KEY);
    if (lock && lock.ownerId === instanceId) await storage.removeLocal(LOCK_KEY);

    return;
  }

  // Build UI
  const root = createUI();
  restoreSettings(root);
  persistSettings(root);
  enhanceUI(root);
  // Set icons (header and rescue) from extension assets (guard against undefined chrome)
  try {
    const guessFromScript = () => {
      const thisScript = document.currentScript; // content_script.js element (may be null)
      if (!thisScript) return null;
      const src = thisScript.src || '';
      const m = src.match(/^(chrome-extension:\/\/[^\/]+)/);
      return m ? `${m[1]}/icons/icon128.png` : null;
    };
    const fromChrome = (typeof chrome !== 'undefined' && chrome.runtime?.getURL) ? chrome.runtime.getURL('icons/icon128.png') : null;
    const fallback = guessFromScript() || '/icons/icon128.png';
    const url = fromChrome || fallback;
    const logo = root.querySelector('.ccc-logo');
    if (logo) logo.src = url;
    const rescueImg = document.querySelector('.ccc-rescue img');
    if (rescueImg) rescueImg.src = url;
  } catch {}

  // Always render a small rescue button to re-open the panel if hidden or moved off-screen
  (function addRescueButton() {
    try {
      const btn = document.createElement('button');
      btn.className = 'ccc-rescue';
      btn.title = 'Reopen Cursor Auto panel';
      btn.innerHTML = '<img alt="Cursor Auto" />';
      document.documentElement.appendChild(btn);
      try {
        const fromChrome = (typeof chrome !== 'undefined' && chrome.runtime?.getURL) ? chrome.runtime.getURL('icons/icon128.png') : null;
        const url = fromChrome || '/icons/icon128.png';
        const img = btn.querySelector('img');
        if (img) img.src = url;
      } catch {}
      const toggle = () => {
        const panel = document.querySelector('.ccc-panel');
        let showRescue = false;
        if (!panel || panel.style.display === 'none') {
          showRescue = true;
        } else {
          try {
            const rect = panel.getBoundingClientRect();
            const offscreen = (rect.right < 0) || (rect.bottom < 0) || (rect.left > window.innerWidth) || (rect.top > window.innerHeight);
            showRescue = offscreen;
          } catch { showRescue = true; }
        }
        btn.style.display = showRescue ? 'flex' : 'none';
        cccLog('rescue:toggle', { showRescue, hasPanel: !!panel });
      };
      toggle();
      const mo = new MutationObserver(toggle);
      mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style','class'] });
      btn.addEventListener('click', async (ev) => {
        const panel = document.querySelector('.ccc-panel');
        if (panel) {
          panel.style.display = '';
          const body = panel.querySelector('.ccc-body');
          if (body) body.style.display = '';
          const min = panel.querySelector('.ccc-minimize');
          if (min) min.textContent = '–';
          await storage.setSync({ [STORAGE_KEYS.panelMinimized]: 'false' });
          try {
            const rect = panel.getBoundingClientRect();
            const offscreen = (rect.right < 0) || (rect.bottom < 0) || (rect.left > window.innerWidth) || (rect.top > window.innerHeight);
            if (ev && ev.shiftKey) {
              const left = Math.max(8, window.innerWidth - rect.width - 16);
              const top = 16;
              panel.style.left = `${left}px`;
              panel.style.top = `${top}px`;
              panel.style.right = 'auto';
              panel.style.bottom = 'auto';
              await storage.setLocal('ccc.panel.pos', { left, top });
              cccLog('rescue:shift-click -> reset position', { left, top });
            } else if (offscreen) {
              const { left, top } = clampToViewport(rect.left, rect.top, rect.width, rect.height);
              panel.style.left = `${left}px`;
              panel.style.top = `${top}px`;
              panel.style.right = 'auto';
              panel.style.bottom = 'auto';
              await storage.setLocal('ccc.panel.pos', { left, top });
              cccLog('rescue:clicked -> repositioned', { left, top });
            } else {
              cccLog('rescue:clicked -> panel restored');
            }
          } catch {}
        }
        toggle();
      });
      cccLog('rescue:created');
    } catch {}
  })();

  // Wire up
  const startBtn = root.querySelector('.ccc-start');
  const stopBtn = root.querySelector('.ccc-stop');
  const minimizeBtn = root.querySelector('.ccc-minimize');
  const status = root.querySelector('.ccc-status');

  let running = false;
  let currentController = null;

  // Queue UI removed in simplified version
  startBtn.addEventListener('click', async () => {
    if (running) return;
    running = true;
    currentController = new AbortController();
    status.textContent = 'Starting...';
    const t0 = Date.now();
    try {
      await runSequence(root, currentController);
    } finally {
      running = false;
      currentController = null;
      const t1 = Date.now();
      const totalMs = t1 - t0;
      // Simple ETA/progress can be logged into status
      status.textContent = `${status.textContent} (elapsed ${Math.round(totalMs/1000)}s)`;
      setProgress(root, 0, 1);
    }
  });

  stopBtn.addEventListener('click', () => {
    if (currentController) {
      try { currentController.abort(); } catch (e) {}
    }
    status.textContent = 'Stopping...';
    // runSequence checks this flag indirectly by closure; as a simple signal,
    // also re-enable the start button here.
    root.querySelector('.ccc-start').disabled = false;
    root.querySelector('.ccc-stop').disabled = true;
  });

  // Removed debug toggle in simplified UI

  // Resume + lock awareness on load
  (async () => {
    await restoreSettings(root);
    persistSettings(root);

    const resumeBtn = root.querySelector('.ccc-resume');
    const runtime = await storage.getLocal(RUNTIME_KEY);
    const lock = await storage.getLocal(LOCK_KEY);
    const now = Date.now();
    const lockedByOther = lock && lock.ownerId && (now - (lock.timestampMs || 0) < LOCK_TTL_MS) && lock.ownerId !== instanceId;

    if (lockedByOther) {
      status.textContent = 'Locked by another tab';
      startBtn.disabled = true;
      cccLog('resume:locked-by-other', lock);
    }

    if (runtime && runtime.running && !lockedByOther) {
      cccLog('resume:state-detected', { index: runtime.index, total: runtime.total });
      // restore UI
      if (runtime.globalPrefix) root.querySelector('.ccc-global').value = runtime.globalPrefix;
      if (Array.isArray(runtime.prompts)) root.querySelector('.ccc-prompts').value = runtime.prompts.join('\n');
      if (runtime.options) {
        const o = runtime.options;
        root.querySelector('.ccc-loop-single').checked = !!o.loopSingle;
        root.querySelector('.ccc-delay-input').value = String(o.delay ?? 0);
        root.querySelector('.ccc-minwait-input').value = String(o.minWait ?? 1500);
        root.querySelector('.ccc-hardtimeout-input').value = String(o.hardTimeout ?? 300000);
        root.querySelector('.ccc-strict-mode').checked = !!o.strict;
        root.querySelector('.ccc-retry-count').value = String(o.retryCount ?? 0);
        root.querySelector('.ccc-backoff-ms').value = String(o.backoffMs ?? 0);
        root.querySelector('.ccc-continue-on-error').checked = !!o.continueOnError;
      }
      resumeBtn.style.display = '';
      resumeBtn.disabled = false;
      resumeBtn.addEventListener('click', async () => {
        if (running) return;
        running = true;
        currentController = new AbortController();
        status.textContent = 'Resuming...';
        try {
          await runSequence(root, currentController);
        } finally {
          running = false;
          currentController = null;
        }
      }, { once: true });
    }

    // Restore minimized state
    try {
      const res = await storage.getSync({ [STORAGE_KEYS.panelMinimized]: 'false' });
      const minimized = (res[STORAGE_KEYS.panelMinimized] === true) || (res[STORAGE_KEYS.panelMinimized] === 'true');
      const bodyEl = root.querySelector('.ccc-body');
      const btn = root.querySelector('.ccc-minimize');
      if (minimized) {
        bodyEl.style.display = 'none';
        if (btn) btn.textContent = '+';
        cccLog('panel minimized on load');
      }
    } catch {}

    // Release lock on unload if we own it
    window.addEventListener('beforeunload', async () => {
      const lk = await storage.getLocal(LOCK_KEY);
      if (lk && lk.ownerId === instanceId) {
        await storage.removeLocal(LOCK_KEY);
      }
    });
  })();

  minimizeBtn.addEventListener('click', () => {
    const body = root.querySelector('.ccc-body');
    const isHidden = body.style.display === 'none';
    body.style.display = isHidden ? '' : 'none';
    minimizeBtn.textContent = isHidden ? '–' : '+';
    try { storage.setSync({ [STORAGE_KEYS.panelMinimized]: String(!isHidden) }); } catch {}
  });

  // Add close (hide) behavior
  const closeBtn = root.querySelector('.ccc-close');
  if (closeBtn) {
    closeBtn.addEventListener('click', async () => {
      const panel = root.querySelector('.ccc-panel');
      if (panel) panel.style.display = 'none';
      await storage.setSync({ [STORAGE_KEYS.panelMinimized]: 'false' });
      const rescue = document.querySelector('.ccc-rescue');
      if (rescue) rescue.style.display = 'flex';
    });
  }

  // Draggable panel
  (function makeDraggable() {
    const panel = root.querySelector('.ccc-panel');
    const header = root.querySelector('.ccc-header');
    let isDown = false;
    let startX = 0, startY = 0, origX = 0, origY = 0, width = 0, height = 0;
    header.addEventListener('mousedown', (e) => {
      isDown = true;
      startX = e.clientX; startY = e.clientY;
      const rect = panel.getBoundingClientRect();
      origX = rect.left; origY = rect.top; width = rect.width; height = rect.height;
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!isDown) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const nextLeft = origX + dx;
      const nextTop = origY + dy;
      const clamped = clampToViewport(nextLeft, nextTop, width || panel.getBoundingClientRect().width, height || panel.getBoundingClientRect().height);
      panel.style.left = `${clamped.left}px`;
      panel.style.top = `${clamped.top}px`;
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
    });
    window.addEventListener('mouseup', () => { isDown = false; });
  })();
  // Persist and restore panel position
  (async () => {
    try {
      const pos = await storage.getLocal('ccc.panel.pos');
      const panel = root.querySelector('.ccc-panel');
      cccLog('panel position read', pos);
      if (pos && typeof pos.left === 'number' && typeof pos.top === 'number') {
        const rect0 = panel.getBoundingClientRect();
        const clamped = clampToViewport(pos.left, pos.top, rect0.width, rect0.height);
        panel.style.left = `${clamped.left}px`;
        panel.style.top = `${clamped.top}px`;
        panel.style.right = 'auto';
        panel.style.bottom = 'auto';
        cccLog('panel position restored', { raw: pos, applied: clamped });
      } else {
        // Ensure default visible position is clamped too
        ensurePanelInViewport(panel, 'default');
      }
      let saveTimer;
      window.addEventListener('mousemove', (e) => {
        const rect = panel.getBoundingClientRect();
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => {
          const clamped = clampToViewport(rect.left, rect.top, rect.width, rect.height);
          if (clamped.left !== Math.round(rect.left) || clamped.top !== Math.round(rect.top)) {
            panel.style.left = `${clamped.left}px`;
            panel.style.top = `${clamped.top}px`;
          }
          storage.setLocal('ccc.panel.pos', { left: clamped.left, top: clamped.top });
          cccLog('panel position saved', { left: clamped.left, top: clamped.top });
        }, 300);
      });

      // Clamp on resize to keep visible
      window.addEventListener('resize', () => {
        ensurePanelInViewport(panel, 'resize');
      });
    } catch {}
  })();
})();


