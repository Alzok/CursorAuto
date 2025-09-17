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
  // Silence console logs in production UI
  const cccLog = () => {};
  const caLog = () => {};
  const caWarn = () => {};
  const caError = () => {};
  // Guard against unhandled rejections from extension reloads/storage
  try {
    window.addEventListener('unhandledrejection', (e) => {
      // Prevent noisy console errors when the extension reloads ("Extension context invalidated")
      try { e.preventDefault(); } catch {}
      const msg = (e && e.reason && (e.reason.message || String(e.reason))) || '';
      // console log removed
    });
  } catch {}
  const APP_ID = 'cursor-auto';
  const LEGACY_APP_IDS = ['cursor-cruise-control'];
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
    selectors: 'ccc.selectors',
    ignoreGating: 'ccc.ignoreGating',
    autoIgnoreGating: 'ccc.autoIgnoreGating',
    apiKey: 'ccc.apiKey',
    apiRepo: 'ccc.api.repo',
    apiRef: 'ccc.api.ref',
    apiModel: 'ccc.api.model',
    apiReposCache: 'ccc.api.repos.cache'
  };

  const RUNTIME_KEY = 'ccc.runtime';
  const LOCK_KEY = 'ccc.lock';
  const LOCK_TTL_MS = 8000;
  const LOCK_HEARTBEAT_MS = 3000;
  const instanceId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let settingsWired = false; // prevent duplicate event bindings
  let apiConfigured = false;
  let selectedAgentId = null;
  // Allow run loop and UI to wake the background poller on agent selection
  let pollWake = null;
  let lastAgentName = '';
  let lastAgentStatus = '';
  let lastAgentProject = '';
  let lastAgentInstructions = '';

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
          // console log removed
          // console log removed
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
          // console log removed
          // console log removed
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
          // console log removed
          // console log removed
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
          // console log removed
          // console log removed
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
          // console log removed
          // console log removed
          if (invalidated) chromeStorageHealthy = false;
        }
      }
      try { localStorage.removeItem(key); } catch {}
    }
  };

  // Minimal API client for Cursor Background Agents
  const API_BASE = 'https://api.cursor.com';
  async function cursorApi(path, { method = 'GET', body, token, signal } = {}) {
    const headers = { 'Authorization': `Bearer ${token}` };
    if (body) headers['Content-Type'] = 'application/json';
    try { caLog('api:req', { method, path, hasBody: !!body }); } catch {}
    const t0 = Date.now();
    const res = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal
    });
    const dt = Date.now() - t0;
    try { caLog('api:res', { method, path, status: res.status, ok: res.ok, ms: dt, ct: res.headers.get('content-type') || '' }); } catch {}
    if (res.status === 401 || res.status === 403) {
      throw new Error('Unauthorized');
    }
    if (res.status === 429) {
      throw new Error('Rate limited');
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      try { caWarn('api:error', { method, path, status: res.status, text: String(text).slice(0, 300) }); } catch {}
      throw new Error(`HTTP ${res.status}: ${text}`);
    }
    const ct = res.headers.get('content-type') || '';
    return ct.includes('application/json') ? res.json() : res.text();
  }

  async function validateApiKey(token) {
    try {
      // Prefer /v0/me when available, fallback to /v0/models for compatibility
      try {
        await cursorApi('/v0/me', { token });
        return true;
      } catch (e) {
        await cursorApi('/v0/models', { token });
        return true;
      }
    } catch (e) {
      return false;
    }
  }

  async function getApiKey() {
    try {
      const v = await storage.getLocal(STORAGE_KEYS.apiKey);
      return (typeof v === 'string' && v.trim()) ? v.trim() : '';
    } catch { return ''; }
  }

  function logActivity(root, text, cls = 'tl-action') {
    try {
      const tl = root.querySelector('.ccc-tl-list');
      if (!tl) return;
      const fmt = (s) => {
        try {
          const esc = String(s || '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
          // Convert [label] suffixes into badge spans
          return esc.replace(/\[(.*?)\]/g, '<span class="ccc-badge branch">$1<\/span>');
        } catch { return String(s || ''); }
      };
      const key = `${cls}|${text}`;
      const last = tl.lastElementChild;
      if (last && last.getAttribute('data-key') === key) {
        // Coalesce with last entry
        let cntEl = last.querySelector('.ccc-tl-count');
        if (!cntEl) {
          cntEl = document.createElement('span');
          cntEl.className = 'ccc-tl-count';
          cntEl.style.marginLeft = '6px';
          cntEl.style.opacity = '0.85';
          // Insert before timestamp
          const tsOld = last.querySelector('small');
          if (tsOld) last.insertBefore(cntEl, tsOld);
          else last.appendChild(cntEl);
          cntEl.setAttribute('data-n', '1');
        }
        const n = Math.max(1, parseInt(cntEl.getAttribute('data-n') || '1', 10)) + 1;
        cntEl.setAttribute('data-n', String(n));
        cntEl.textContent = `×${n}`;
        const ts = last.querySelector('small') || document.createElement('small');
        ts.textContent = new Date().toLocaleTimeString();
        if (!ts.parentElement) last.appendChild(ts);
      } else {
        const li = document.createElement('li');
        li.className = `ccc-tl-item ${cls}`;
        li.setAttribute('data-key', key);
        const msg = document.createElement('span');
        msg.className = 'ccc-tl-msg';
        msg.innerHTML = fmt(text);
        const ts = document.createElement('small');
        ts.textContent = new Date().toLocaleTimeString();
        li.appendChild(msg);
        li.appendChild(ts);
        tl.appendChild(li);
        tl.scrollTop = tl.scrollHeight;
        try { trimTimeline(root, tl); } catch {}
      }
      try { caLog('activity', { text, cls, ts: Date.now() }); } catch {}
      refreshHeaderSummary(root);
    } catch {}
  }

  const MAX_TL_ITEMS = 500;
  function trimTimeline(root, tlEl) {
    try {
      const tl = tlEl || root.querySelector('.ccc-tl-list');
      if (!tl) return;
      const coMap = root.__tlCoalesce;
      while (tl.children.length > MAX_TL_ITEMS) {
        const victim = tl.firstElementChild;
        if (!victim) break;
        const key = victim.getAttribute('data-coalesce-key');
        if (key && coMap && typeof coMap.delete === 'function') {
          const entry = coMap.get(key);
          if (entry && entry.li === victim) coMap.delete(key);
        }
        tl.removeChild(victim);
      }
      refreshHeaderSummary(root);
    } catch {}
  }

  function getTimelineTone(li) {
    try {
      if (!li || !li.classList) return 'info';
      const cls = li.classList;
      if (cls.contains('tl-error')) return 'error';
      if (cls.contains('tl-success')) return 'success';
      if (cls.contains('tl-warning') || cls.contains('tl-wait') || cls.contains('tl-stop')) return 'warn';
      if (cls.contains('tl-run')) return 'run';
      if (cls.contains('tl-agent')) return 'agent';
      if (cls.contains('tl-info') || cls.contains('tl-api') || cls.contains('tl-model') || cls.contains('tl-repo') || cls.contains('tl-pr') || cls.contains('tl-action')) return 'info';
      return 'info';
    } catch {
      return 'info';
    }
  }

  function refreshHeaderSummary(root) {
    try {
      const panel = root?.querySelector('.ccc-panel');
      const isMinimized = !!(panel && panel.classList && panel.classList.contains('ccc-minimized'));
      const sum = root?.querySelector('.ccc-header-summary');
      if (!sum) return;
      const inline = root?.querySelector('.ccc-header-inline-summary');
      const inlineHtml = (inline && inline.innerHTML) ? inline.innerHTML.trim() : '';

      if (isMinimized) {
        if (inlineHtml) {
          sum.innerHTML = inlineHtml;
          sum.dataset.tone = '';
          sum.removeAttribute('title');
          sum.classList.add('has-text');
          sum.setAttribute('aria-hidden', 'false');
          return;
        }
        const statusText = (root.querySelector('.ccc-status')?.textContent || '').trim();
        if (statusText) {
          sum.textContent = statusText;
          sum.dataset.tone = 'status';
          sum.classList.add('has-text');
          sum.setAttribute('aria-hidden', 'false');
          return;
        }
      }

      sum.innerHTML = '';
      sum.dataset.tone = '';
      sum.removeAttribute('title');
      sum.classList.remove('has-text');
      sum.setAttribute('aria-hidden', 'true');

      if (inline) inline.setAttribute('aria-hidden', 'true');
    } catch {}
  }
  async function setApiKey(value) {
    try { await storage.setLocal(STORAGE_KEYS.apiKey, String(value || '')); } catch {}
  }
  async function clearApiKey() {
    try { await storage.removeLocal(STORAGE_KEYS.apiKey); } catch {}
  }

  async function applyApiKeyUIState(root) {
    const key = await getApiKey();
    apiConfigured = !!key;
    const ob = root.querySelector('.ccc-onboarding');
    const main = root.querySelector('.ccc-main-ui');
    if (ob) ob.style.display = apiConfigured ? 'none' : '';
    if (main) main.style.display = apiConfigured ? '' : 'none';
    // When onboarding shown, do a soft-disable: keep Start clickable for guidance
    if (!apiConfigured) {
      try {
        const startBtn = root.querySelector('.ccc-start');
        const stopBtn = root.querySelector('.ccc-stop');
        if (startBtn) {
          startBtn.removeAttribute('disabled');
          startBtn.setAttribute('aria-disabled', 'true');
          startBtn.classList.add('disabled');
          startBtn.style.pointerEvents = '';
        }
        if (stopBtn) stopBtn.disabled = true;
      } catch {}
    }
  }

  async function resetAllConfig(root) {
    try {
      logActivity(root, 'Reset config requested', 'tl-info');
      // Keys to remove from storage
      const syncKeys = Object.values(STORAGE_KEYS);
      const extraLocalKeys = ['ccc.panel.pos', 'ccc.history', 'ccc.tl.collapsed', RUNTIME_KEY, LOCK_KEY, 'ccc.debugVerbose'];
      // chrome.storage (best-effort)
      try {
        if (isChromeStorageAvailable() && chrome.storage.sync) {
          await chrome.storage.sync.remove(syncKeys);
        }
      } catch {}
      try {
        if (isChromeStorageAvailable() && chrome.storage.local) {
          await chrome.storage.local.remove([...syncKeys, ...extraLocalKeys]);
        }
      } catch {}
      // localStorage fallback
      try {
        for (const k of [...syncKeys, ...extraLocalKeys]) {
          try { localStorage.removeItem(k); } catch {}
        }
      } catch {}
      // Reset UI state
      await clearApiKey();
      apiConfigured = false;
      // Clear any input value
      const apiInput = root.querySelector('.ccc-api-key-input');
      if (apiInput) apiInput.value = '';
      await applyApiKeyUIState(root);
      try { await restoreSettings(root); } catch {}
      try { recomputeButtons(root); } catch {}
      logActivity(root, 'Config reset complete', 'tl-success');
    } catch {}
  }

  function initApiOnboardingUI(root) {
    (async () => {
      await applyApiKeyUIState(root);
      if (apiConfigured) { await initApiOptionsUI(root, { reload: true }); }
      const startBtn = root.querySelector('.ccc-api-start');
      const input = root.querySelector('.ccc-api-key-input');
      const msg = root.querySelector('.ccc-api-msg');
      if (startBtn && input) {
        startBtn.addEventListener('click', async () => {
          const token = (input.value || '').trim();
          if (!token) {
            // Guide the user: blink the GET YOUR API KEY button, then highlight the input
            try {
              const link = root.querySelector('.ccc-api-key-link');
              if (link) {
                link.classList.add('ccc-blink');
                setTimeout(() => { try { link.classList.remove('ccc-blink'); } catch {} }, 1200);
              }
              setTimeout(() => { try { highlightEl(input); } catch {} }, 1200);
            } catch {}
            if (msg) msg.textContent = 'Please enter an API key.';
            logActivity(root, 'Onboarding: empty API key', 'tl-error');
            return;
          }
          const labelBefore = startBtn.textContent;
          startBtn.disabled = true;
          startBtn.textContent = 'Validating…';
          if (msg) msg.textContent = '';
          logActivity(root, 'Onboarding: validating API key…', 'tl-api');
          let ok = false;
          try {
            ok = await validateApiKey(token);
          } catch {}
          if (ok) {
            await setApiKey(token);
            if (msg) msg.textContent = 'API key saved. You can now use API mode.';
            logActivity(root, 'Onboarding: API key saved', 'tl-api');
            await applyApiKeyUIState(root);
            await initApiOptionsUI(root, { reload: true });
            try { recomputeButtons(root); } catch {}
          } else {
            if (msg) msg.textContent = 'Invalid API key (401/403). Please check and try again.';
            logActivity(root, 'Onboarding: invalid API key', 'tl-error');
          }
          startBtn.disabled = false;
          startBtn.textContent = labelBefore;
        });
      }
    })();
  }

  async function initApiOptionsUI(root, { reload } = {}) {
    const token = await getApiKey();
    if (!token) return;
    const repoSel = root.querySelector('.ccc-api-repo');
    const refInput = root.querySelector('.ccc-api-ref');
    const modelSel = root.querySelector('.ccc-api-model');
    const refreshBtn = root.querySelector('.ccc-api-refresh, .ccc-api-refresh-icon');
    const moreBtn = null;
    const stopAllBtn = root.querySelector('.ccc-agents-stopall, .ccc-agents-stopall-icon');
    const agentsRefresh = root.querySelector('.ccc-agents-refresh, .ccc-agents-refresh-icon');
    const agentsList = root.querySelector('.ccc-agents-list');
    const agentsLoadMore = root.querySelector('.ccc-agents-load-more');
    const agentDetail = root.querySelector('.ccc-agent-detail');
    const followupBtn = null;
    const followupInput = null;
    const msg = root.querySelector('.ccc-api-msg');
    const mainMsg = root.querySelector('.ccc-main-msg');
    const meInfo = root.querySelector('.ccc-api-me');
    const agentSwitch = root.querySelector('.ccc-agent-switch');
    const createBtn = null;

    // Header spinners for loading states
    const apiSpinEl = root.querySelector('.ccc-api-loading');
    const agentsSpinEl = root.querySelector('.ccc-agents-loading');
    let apiLoadCount = 0;
    let agentLoadCount = 0;
    const apiSpin = (on) => {
      if (!apiSpinEl) return;
      apiLoadCount += on ? 1 : -1;
      if (apiLoadCount < 0) apiLoadCount = 0;
      apiSpinEl.style.display = apiLoadCount > 0 ? 'inline-block' : 'none';
    };
    const agSpin = (on) => {
      if (!agentsSpinEl) return;
      agentLoadCount += on ? 1 : -1;
      if (agentLoadCount < 0) agentLoadCount = 0;
      agentsSpinEl.style.display = agentLoadCount > 0 ? 'inline-block' : 'none';
    };

    // Restore saved values
    const savedRepo = await storage.getLocal(STORAGE_KEYS.apiRepo);
    const savedRef = await storage.getLocal(STORAGE_KEYS.apiRef);
    const savedModel = await storage.getLocal(STORAGE_KEYS.apiModel);
    // Agent mode defaults to 'existing'
    if (refInput && typeof savedRef === 'string') refInput.value = savedRef;
    if (agentSwitch) agentSwitch.checked = false; // default to use existing

    // Show /v0/me info when available
    (async () => {
      try {
        if (meInfo) meInfo.textContent = 'Connecting…';
        apiSpin(true);
        logActivity(root, 'Fetching /v0/me…', 'tl-api');
        const info = await cursorApi('/v0/me', { token });
        if (meInfo && info) meInfo.textContent = `Connected: ${info.userEmail || ''} (${info.apiKeyName || 'API Key'})`;
        logActivity(root, 'Connected to API', 'tl-api');
      } catch (e) {
        logActivity(root, `Failed /v0/me: ${e?.message || e}`, 'tl-error');
      } finally {
        apiSpin(false);
      }
    })();

    // Collapse/expand sections by clicking header or toggle button
    try {
      const apiHeadBtn = root.querySelector('.ccc-apiopt-toggle');
      const apiBody = root.querySelector('.ccc-apiopt-body');
      const apiHead = root.querySelector('.ccc-sec-api .ccc-sec-head');
      const agHeadBtn = root.querySelector('.ccc-agents-toggle');
      const agBody = root.querySelector('.ccc-agents-body');
      const agHead = root.querySelector('.ccc-sec-agents .ccc-sec-head');

      const setCollapsed = (body, btn, collapsed, persistKey, persist = true) => {
        try {
          const wrap = body.closest('.ccc-onboarding');
          if (!wrap) return;
          if (collapsed) wrap.classList.add('collapsed'); else wrap.classList.remove('collapsed');
          if (btn) btn.textContent = collapsed ? '+' : '–';
          updateHeadSummaries(root);
          if (persist && persistKey) localStorage.setItem(persistKey, collapsed ? 'true' : 'false');
        } catch {}
      };
      const toggle = (btn, body, persistKey) => {
        const wrap = body.closest('.ccc-onboarding');
        const collapsedNow = wrap?.classList?.contains('collapsed');
        setCollapsed(body, btn, !collapsedNow, persistKey, true);
      };
      if (apiHeadBtn && apiBody) apiHeadBtn.addEventListener('click', () => toggle(apiHeadBtn, apiBody, 'ccc.sec.api.collapsed'));
      if (agHeadBtn && agBody) agHeadBtn.addEventListener('click', () => toggle(agHeadBtn, agBody, 'ccc.sec.agents.collapsed'));
      if (apiHead && apiBody) apiHead.addEventListener('click', (e) => { if (e.target.closest('.ccc-sec-actions')) return; toggle(apiHeadBtn, apiBody, 'ccc.sec.api.collapsed'); });
      if (agHead && agBody) agHead.addEventListener('click', (e) => { if (e.target.closest('.ccc-sec-actions')) return; toggle(agHeadBtn, agBody, 'ccc.sec.agents.collapsed'); });

      // Apply persisted collapsed state on load
      try {
        const apiCollapsed = localStorage.getItem('ccc.sec.api.collapsed');
        if (apiCollapsed != null && apiBody) setCollapsed(apiBody, apiHeadBtn, apiCollapsed === 'true', 'ccc.sec.api.collapsed', false);
        const agCollapsed = localStorage.getItem('ccc.sec.agents.collapsed');
        if (agCollapsed != null && agBody) setCollapsed(agBody, agHeadBtn, agCollapsed === 'true', 'ccc.sec.agents.collapsed', false);
      } catch {}
      } catch {}

    const fillRepos = async (opts = {}) => {
      if (!repoSel) return;
      try {
        apiSpin(true);
        // Loading state
        try {
          repoSel.disabled = true;
          repoSel.innerHTML = '';
          const loadingOpt = document.createElement('option');
          loadingOpt.value = '';
          loadingOpt.textContent = 'Loading repositories…';
          repoSel.appendChild(loadingOpt);
        } catch {}
        logActivity(root, opts?.force ? 'Refreshing repositories…' : 'Loading repositories…', 'tl-action');
        const now = Date.now();
        const ttlMs = 3 * 60 * 1000; // 3 minutes
        const cached = await storage.getLocal(STORAGE_KEYS.apiReposCache);
        let data = null;
        if (!opts?.force && cached && cached.ts && (now - cached.ts < ttlMs) && cached.data) {
          data = cached.data;
        } else {
          data = await cursorApi('/v0/repositories', { token });
          try { await storage.setLocal(STORAGE_KEYS.apiReposCache, { ts: now, data }); } catch {}
        }
        const list = Array.isArray(data?.repositories) ? data.repositories : (Array.isArray(data) ? data : []);
        repoSel.innerHTML = '';
        for (const r of list) {
          const url = (r && typeof r === 'object') ? (r.repository || r.url) : r;
          if (!url) continue;
          const opt = document.createElement('option');
          opt.value = url;
          opt.textContent = String(url);
          repoSel.appendChild(opt);
        }
        if (savedRepo) repoSel.value = savedRepo;
        if (!repoSel.value && repoSel.options.length > 0) repoSel.value = repoSel.options[0].value;
        await storage.setLocal(STORAGE_KEYS.apiRepo, repoSel.value || '');
        try { repoSel.disabled = false; } catch {}
        logActivity(root, `Repositories loaded (${repoSel.options.length})`, 'tl-success');
      } catch (e) {
        const t = `Failed to load repositories: ${e?.message || e}`;
        if (msg) msg.textContent = t;
        if (mainMsg) mainMsg.textContent = t;
        logActivity(root, t, 'tl-error');
      } finally { apiSpin(false); }
    };

    const fillModels = async () => {
      if (!modelSel) return;
      try {
        apiSpin(true);
        try {
          modelSel.disabled = true;
          modelSel.innerHTML = '';
          const loadingOpt = document.createElement('option');
          loadingOpt.value = '';
          loadingOpt.textContent = 'Loading models…';
          modelSel.appendChild(loadingOpt);
        } catch {}
        logActivity(root, 'Loading models…', 'tl-model');
        const data = await cursorApi('/v0/models', { token });
        const list = Array.isArray(data?.models) ? data.models : (Array.isArray(data) ? data : []);
        modelSel.innerHTML = '';
        // Add an Auto option that lets Cursor choose the model
        {
          const opt = document.createElement('option');
          opt.value = '';
          opt.textContent = 'Auto (recommended)';
          modelSel.appendChild(opt);
        }
        for (const m of list) {
          const id = (m && typeof m === 'object') ? (m.id || m.name) : m;
          if (!id) continue;
          const opt = document.createElement('option');
          opt.value = String(id);
          opt.textContent = String(id);
          modelSel.appendChild(opt);
        }
        if (savedModel) modelSel.value = savedModel;
        if (modelSel.value === undefined || modelSel.value === null) modelSel.value = '';
        await storage.setLocal(STORAGE_KEYS.apiModel, modelSel.value || '');
        try { modelSel.disabled = false; } catch {}
        logActivity(root, `Models loaded (${modelSel.options.length - 1})`, 'tl-success');
      } catch (e) {
        const t = `Failed to load models: ${e?.message || e}`;
        if (msg) msg.textContent = t;
        if (mainMsg) mainMsg.textContent = t;
        logActivity(root, t, 'tl-error');
      } finally { apiSpin(false); }
    };

    if (reload) {
      await Promise.all([fillRepos(), fillModels()]);
    }

    if (repoSel) repoSel.addEventListener('change', () => { storage.setLocal(STORAGE_KEYS.apiRepo, repoSel.value || ''); try { logActivity(root, `Repo changed → ${repoSel.value || ''}`, 'tl-repo'); caLog('apiopt:repo', { value: repoSel.value || '' }); updateHeadSummaries(root); } catch {} });
    if (modelSel) modelSel.addEventListener('change', () => { storage.setLocal(STORAGE_KEYS.apiModel, modelSel.value || ''); try { logActivity(root, `Model changed → ${modelSel.value || 'Auto'}`, 'tl-model'); caLog('apiopt:model', { value: modelSel.value || '' }); updateHeadSummaries(root); } catch {} });
    if (refInput) refInput.addEventListener('input', () => { storage.setLocal(STORAGE_KEYS.apiRef, refInput.value || ''); try { caLog('apiopt:ref', { value: refInput.value || '' }); updateHeadSummaries(root); } catch {} });
    if (refreshBtn) refreshBtn.addEventListener('click', async () => {
      if (msg) msg.textContent = 'Refreshing options…';
      if (mainMsg) mainMsg.textContent = 'Refreshing options…';
      await Promise.all([fillRepos({ force: true }), fillModels()]);
      if (msg) msg.textContent = '';
      if (mainMsg) mainMsg.textContent = '';
    });
    function toggleAgentModeUI() {
      const showList = agentSwitch ? !agentSwitch.checked : true;
      if (agentsList) agentsList.style.display = showList ? '' : 'none';
      if (agentsRefresh) agentsRefresh.style.display = showList ? '' : 'none';
      try { updateHeadSummaries(root); } catch {}
      try { recomputeButtons(root); } catch {}
    }
    if (agentSwitch) agentSwitch.addEventListener('change', toggleAgentModeUI);
    toggleAgentModeUI();

    let agentsNextCursor = null;
    let agentsData = [];

    async function syncAgentContextIfNeeded() {
      try {
        if (!selectedAgentId) return;
        const agentSwitchEl = root.querySelector('.ccc-agent-switch');
        if (agentSwitchEl && agentSwitchEl.checked) return; // create mode handles context separately
        const token = await getApiKey();
        if (!token) return;
        const desired = (root.querySelector('.ccc-global')?.value || '').trim();
        const detail = await cursorApi(`/v0/agents/${selectedAgentId}`, { token });
        const current = String(detail?.instructions || '');
        if (desired === current) {
          lastAgentInstructions = current;
          return;
        }
        await cursorApi(`/v0/agents/${selectedAgentId}`, { method: 'PATCH', token, body: { instructions: desired } });
        lastAgentInstructions = desired;
        logActivity(root, 'Agent context updated', 'tl-agent');
        try { updateHeadSummaries(root); } catch {}
      } catch (e) {
        logActivity(root, `Context update failed: ${e?.message || e}`, 'tl-error');
      }
    }

    let contextSyncTimer = null;
    function scheduleContextSync() {
      if (!selectedAgentId) return;
      if (contextSyncTimer) clearTimeout(contextSyncTimer);
      contextSyncTimer = setTimeout(() => { syncAgentContextIfNeeded().catch(() => {}); }, 800);
    }

    const globalInput = root.querySelector('.ccc-global');
    if (globalInput) {
      globalInput.addEventListener('input', scheduleContextSync);
      globalInput.addEventListener('change', scheduleContextSync);
    }

    function renderAgents() {
      if (!agentsList) return;
      let arr = agentsData.slice();
      // Exclure les agents expirés
      arr = arr.filter(a => !/expired/i.test(String(a?.status || '')));
      agentsList.innerHTML = '';
      for (const a of arr) {
        const li = document.createElement('li');
        li.style.margin = '6px 0';
        li.style.padding = '6px 8px';
        li.style.border = '1px solid rgba(255,255,255,0.12)';
        li.style.borderRadius = '8px';
        li.style.cursor = 'pointer';
        li.addEventListener('mouseenter', () => { li.style.background = 'rgba(255,255,255,0.06)'; });
        li.addEventListener('mouseleave', () => { li.style.background = 'transparent'; });
        const id = a?.id || '';
        const name = a?.name || id;
        const stt = a?.status || '';
        const mark = document.createElement('span');
        mark.textContent = (selectedAgentId === id) ? '✓ ' : '';
        mark.style.color = '#6ea8ff';
        const text = document.createTextNode(`${name} — ${stt}`);
        li.appendChild(mark);
        li.appendChild(text);
        li.addEventListener('click', async () => {
          try {
            selectedAgentId = id;
            try { updateHeadSummaries(root); } catch {}
            scheduleContextSync();
            const projSel = a?.source?.repository ? ` [${getRepoTail(a.source.repository)}]` : '';
            logActivity(root, `Agent selected → ${name}${projSel}`, 'tl-action');
            try { caLog('agent:selected', { id, name, status: stt }); } catch {}
            try { recomputeButtons(root); } catch {}
            try { renderAgents(); } catch {}
            try { if (typeof pollWake === 'function') pollWake(); } catch {}
            logActivity(root, `Fetching status / conversation for ${name}…`, 'tl-action');
            showAgentDetailLoading(root);
            const detail = await cursorApi(`/v0/agents/${id}`, { token });
            const convo = await cursorApi(`/v0/agents/${id}/conversation`, { token });
            renderAgentDetailUI(root, detail, convo, id);
            animateAgentDetailToContent(root);
            try {
              const st = String(detail?.status || '');
              const msgs = Array.isArray(convo?.messages) ? convo.messages.length : (Array.isArray(convo) ? convo.length : 0);
              logActivity(root, `Loaded: status=${st}, messages=${msgs}`, /ERROR|FAILED/i.test(st) ? 'tl-error' : 'tl-success');
              caLog('agent:detail_loaded', { id, status: st, messages: msgs });
            } catch {}
          } catch (e) {
            agentDetail.textContent = `Failed to load details: ${e?.message || e}`;
          }
        });
        agentsList.appendChild(li);
      }
    }
    async function listAgents(append = false) {
      if (!agentsList) return;
      if (!append) { agentsData = []; agentsList.innerHTML = '<li style="list-style:none;opacity:.85;font-size:11px"><span class="ccc-inline-spinner"></span> Loading agents…</li>'; }
      try { agSpin(true);
        logActivity(root, 'Loading agents…', 'tl-agent');
        try { caLog('agents:list:start', { append }); } catch {}
        const qs = new URLSearchParams();
        qs.set('limit', '20');
        if (append && agentsNextCursor) qs.set('cursor', String(agentsNextCursor));
        const data = await cursorApi(`/v0/agents?${qs.toString()}`, { token });
        const items = Array.isArray(data?.agents) ? data.agents : (Array.isArray(data) ? data : []);
        agentsNextCursor = data?.nextCursor || null;
        agentsData = append ? agentsData.concat(items) : items.slice();
        renderAgents();
        const running = agentsData.filter(a => String(a?.status||'') === 'RUNNING').length;
        logActivity(root, `Agents loaded (${agentsData.length}, RUNNING=${running})`, 'tl-success');
        try { caLog('agents:list:done', { total: agentsData.length, running }); } catch {}
      } catch (e) {
        const t = `Failed to list agents: ${e?.message || e}`;
        if (msg) msg.textContent = t;
        if (mainMsg) mainMsg.textContent = t;
        logActivity(root, t, 'tl-error');
        try { caWarn('agents:list:error', { error: e?.message || String(e) }); } catch {}
      } finally { 
        agSpin(false);
        try { if (agentsLoadMore) agentsLoadMore.style.display = agentsNextCursor ? '' : 'none'; } catch {}
      }
    }
    if (agentsRefresh) agentsRefresh.addEventListener('click', () => listAgents(false));
    if (agentsLoadMore) agentsLoadMore.addEventListener('click', () => listAgents(true));
    if (stopAllBtn) stopAllBtn.addEventListener('click', async () => {
      try {
        if (!confirm('Delete all RUNNING agents? This cannot be undone.')) return;
        logActivity(root, 'Stop All: scanning agents…', 'tl-agent');
        const toDelete = [];
        let cursor = null;
        do {
          const qs = new URLSearchParams();
          qs.set('limit', '100');
          if (cursor) qs.set('cursor', String(cursor));
          const data = await cursorApi(`/v0/agents?${qs.toString()}`, { token });
          const items = Array.isArray(data?.agents) ? data.agents : (Array.isArray(data) ? data : []);
          for (const a of items) if (String(a?.status) === 'RUNNING') toDelete.push(a.id);
          cursor = data?.nextCursor || null;
        } while (cursor);
        if (toDelete.length === 0) { if (mainMsg) mainMsg.textContent = 'No RUNNING agents to delete.'; return; }
        logActivity(root, `Stop All: deleting ${toDelete.length} agent(s)…`, 'tl-agent');
        if (mainMsg) mainMsg.textContent = `Stopping ${toDelete.length} agent(s)…`;
        for (const id of toDelete) { try { await cursorApi(`/v0/agents/${id}`, { method: 'DELETE', token }); } catch {} }
        if (mainMsg) mainMsg.textContent = 'All RUNNING agents deleted.';
        logActivity(root, 'Stop All: done', 'tl-agent');
        await listAgents(false);
      } catch (e) {
        if (mainMsg) mainMsg.textContent = `Stop All failed: ${e?.message || e}`;
        logActivity(root, `Stop All failed: ${e?.message || e}`, 'tl-error');
      }
    });
    // Manual follow-up controls removed; follow-ups are sent via Start prompt queue
    // initial fill
    await listAgents(false);

    // Create new agent flow
    if (createBtn) createBtn.addEventListener('click', async () => {
      try {
        // Build initial instruction from first prompt
        const rows = collectPromptRows(root);
        const first = rows.find(r => r && r.text);
        if (!first) { if (mainMsg) mainMsg.textContent = 'Add a prompt first (used to initialize the agent).'; return; }
        const globalPrefix = (root.querySelector('.ccc-global')?.value || '').trim();
        const finalText = globalPrefix ? `General information : ${globalPrefix}\n\nIndication for the next action : ${first.text}` : `Indication for the next action : ${first.text}`;
        const repository = repoSel && repoSel.value ? String(repoSel.value) : '';
        const ref = refInput && refInput.value ? String(refInput.value) : 'main';
        const model = modelSel && modelSel.value ? String(modelSel.value) : undefined;
        const body = {
          name: `CursorAuto – ${new Date().toLocaleString()}`,
          source: repository ? { repository, ref } : undefined,
          model
        };
        let created;
        try {
          created = await cursorApi('/v0/agents', { method: 'POST', token, body: { ...body, prompt: { text: finalText } } });
        } catch (_) {
          created = await cursorApi('/v0/agents', { method: 'POST', token, body: { ...body, instructions: finalText } });
        }
        selectedAgentId = created?.id || null;
        if (selectedAgentId && useExisting) { useExisting.checked = true; toggleAgentModeUI(); }
        if (agentsRefresh) agentsRefresh.click();
        if (mainMsg) mainMsg.textContent = selectedAgentId ? `Agent created: ${selectedAgentId}` : 'Agent created.';
      } catch (e) {
        if (mainMsg) mainMsg.textContent = `Create failed: ${e?.message || e}`;
      }
    });
  }

  // Legacy DOM helpers removed (API-only mode)

  // Route and gating detection
  function isOnAgentsPage() {
    try {
      return location.pathname.startsWith('/agents');
    } catch { return false; }
  }

  function detectGatingIssue() {
    try {
      const scope = document.body;
      const txt = (scope && scope.innerText) ? scope.innerText : '';
      if (!txt) return null;
      if (/paid\s+subscription\s+required/i.test(txt)) return 'paid_required';
      if (/requires\s+on[- ]demand\s+usage/i.test(txt)) return 'on_demand_required';
      if (/privacy\s+mode\s+change\s+required/i.test(txt)) return 'privacy_mode_required';
      if (/upgrade\s+to\s+pro/i.test(txt)) return 'upgrade_needed';
      if (/open\s+settings/i.test(txt)) return 'settings_required';
      return null;
    } catch { return null; }
  }

  function applyEnvironmentGates(root) {
    try {
      const startBtn = root.querySelector('.ccc-start');
      const stopBtn = root.querySelector('.ccc-stop');
      const status = root.querySelector('.ccc-status');
      // API mode: if not configured, gate everything behind onboarding
      if (!apiConfigured) {
        if (status) status.textContent = 'Enter your API key to enable API mode.';
        if (startBtn) startBtn.disabled = true;
        if (stopBtn) stopBtn.disabled = true;
        try { logActivity(root, 'Gate: API key missing', 'tl-warning'); } catch {}
        return { allowed: false, reason: 'api_key_missing' };
      }
      // API-only: no DOM gating or composer checks
      if (status && /Waiting for conversation/i.test(status.textContent || '')) status.textContent = '';
      try { caLog('gate:allow', { apiConfigured: true }); } catch {}
      try { logActivity(root, 'Gate: environment OK', 'tl-info'); } catch {}
      return { allowed: true };
    } catch {
      return { allowed: true };
    }
  }

  // Recompute Start/Stop enabled state based on environment, composer and prompts
  function recomputeButtons(root) {
    try {
      const startBtn = root.querySelector('.ccc-start');
      const stopBtn = root.querySelector('.ccc-stop');
      const status = root.querySelector('.ccc-status');
      if (!apiConfigured) {
        if (startBtn) {
          startBtn.removeAttribute('disabled');
          startBtn.setAttribute('aria-disabled','true');
          startBtn.style.pointerEvents = '';
          startBtn.classList.add('disabled');
        }
        if (stopBtn) stopBtn.disabled = true;
        if (status) status.textContent = 'Enter your API key to enable API mode.';
        return;
      }
      // API-only: requires prompts; for existing mode requires an agent selection
      const hasPrompts = collectPromptRows(root).some((r) => r.text);
      const hasSelection = !!selectedAgentId;
      const agentSwitch = root.querySelector('.ccc-agent-switch');
      const createMode = !!(agentSwitch && agentSwitch.checked);
      try { caLog('recompute:state', { hasPrompts, hasSelection, createMode, startDisabled: !!(startBtn && startBtn.disabled), stopDisabled: !!(stopBtn && stopBtn.disabled) }); } catch {}
      if (!hasPrompts) {
        try { caLog('recompute:disable:no_prompts'); } catch {}
        if (startBtn) {
          startBtn.removeAttribute('disabled');
          startBtn.setAttribute('aria-disabled','true');
          startBtn.style.pointerEvents = '';
          startBtn.classList.add('disabled');
        }
        if (stopBtn) stopBtn.disabled = true;
        if (status) status.textContent = 'Add a prompt to enable Start';
        try { logActivity(root, 'Start disabled: no prompts', 'tl-wait'); } catch {}
        return;
      }
      if (!createMode && !hasSelection) {
        if (startBtn) {
          startBtn.removeAttribute('disabled');
          startBtn.setAttribute('aria-disabled','true');
          startBtn.style.pointerEvents = '';
          startBtn.classList.add('disabled');
        }
        if (stopBtn) stopBtn.disabled = true;
        if (status) status.textContent = 'Select an agent to send follow-ups';
        try { logActivity(root, 'Start disabled: no agent selected', 'tl-wait'); } catch {}
        return;
      }
      if (startBtn) {
        startBtn.disabled = false;
        try { startBtn.removeAttribute('disabled'); startBtn.setAttribute('aria-disabled','false'); startBtn.style.pointerEvents = ''; startBtn.classList.remove('disabled'); } catch {}
      }
      if (stopBtn) stopBtn.disabled = true;
      if (status && /Add a prompt|Waiting for conversation/i.test(status.textContent || '')) status.textContent = '';
      try { caLog('recompute:enable:start'); } catch {}
      try { logActivity(root, 'Start enabled', 'tl-success'); } catch {}
      try { caLog('recompute:post', { startDisabled: !!(startBtn && startBtn.disabled), stopDisabled: !!(stopBtn && stopBtn.disabled) }); } catch {}
    } catch {}
  }

  // Auto-expand conversation helper removed in API-only mode
  function findShowConversationButton() { return null; }
  function autoExpandConversationIfPresent() { /* no-op in API mode */ }

  // Smooth section collapse/expand and agent detail animations
  function setSectionCollapsedProgrammatic(root, key, collapsed) {
    try {
      let body, btn;
      if (key === 'api') {
        body = root.querySelector('.ccc-apiopt-body');
        btn = root.querySelector('.ccc-apiopt-toggle');
      } else if (key === 'agents') {
        body = root.querySelector('.ccc-agents-body');
        btn = root.querySelector('.ccc-agents-toggle');
      } else if (key === 'global') {
        body = root.querySelector('.ccc-global-body');
        btn = root.querySelector('.ccc-global-toggle');
      }
      if (!body) return;
      const wrap = body.closest('.ccc-onboarding');
      if (!wrap) return;
      if (collapsed) wrap.classList.add('collapsed'); else wrap.classList.remove('collapsed');
      if (btn) btn.textContent = collapsed ? '+' : '–';
      updateHeadSummaries(root);
      // Do not persist here (only for programmatic start behavior)
    } catch {}
  }

  function showAgentDetailLoading(root) {
    try {
      const el = root.querySelector('.ccc-agent-detail');
      if (!el) return;
      const prev = el.scrollHeight;
      el.style.overflow = 'hidden';
      el.style.transition = 'max-height .25s ease, opacity .25s ease';
      el.style.maxHeight = prev + 'px';
      el.style.opacity = '0.8';
      el.innerHTML = '<div class="ccc-agent-loading"><span class="ccc-inline-spinner"></span> Loading details…</div>';
      const next = el.scrollHeight;
      requestAnimationFrame(() => {
        el.style.maxHeight = next + 'px';
        el.style.opacity = '1';
      });
    } catch {}
  }

  function animateAgentDetailToContent(root) {
    try {
      const el = root.querySelector('.ccc-agent-detail');
      if (!el) return;
      const next = el.scrollHeight;
      el.style.overflow = 'hidden';
      el.style.transition = 'max-height .25s ease, opacity .25s ease';
      requestAnimationFrame(() => {
        el.style.maxHeight = next + 'px';
        el.style.opacity = '1';
      });
    } catch {}
  }

  // Build compact summaries for section headers when collapsed
  function getRepoTail(url) {
    try {
      const u = new URL(String(url));
      const parts = u.pathname.split('/').filter(Boolean);
      return parts[parts.length - 1] || String(url || '');
    } catch {
      const parts = String(url || '').split('/').filter(Boolean);
      return parts[parts.length - 1] || String(url || '');
    }
  }

  function escapeHtml(value) {
    return String(value || '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[c] || c));
  }

  function updateHeadSummaries(root) {
    try {
      const inline = root.querySelector('.ccc-header-inline-summary');
      const inlineParts = [];

      // API summary
      const apiSum = root.querySelector('.ccc-head-summary-api');
      if (apiSum || inline) {
        const repoSel = root.querySelector('.ccc-api-repo');
        const refInput = root.querySelector('.ccc-api-ref');
        const modelSel = root.querySelector('.ccc-api-model');
        const repoRaw = repoSel && repoSel.value ? String(repoSel.value).trim() : '';
        const tail = repoRaw ? getRepoTail(repoRaw) : '';
        const ref = (refInput && refInput.value) ? String(refInput.value).trim() || 'main' : 'main';
        const model = (modelSel && modelSel.value) ? String(modelSel.value).trim() || 'Auto' : 'Auto';
        if (apiSum) {
          apiSum.innerHTML = `${tail ? `<span>${escapeHtml(tail)}</span>` : ''} <span class="ccc-badge model">${escapeHtml(model)}</span> <span class="ccc-badge branch">${escapeHtml(ref)}</span>`;
        }
        if (inline) {
          if (tail) inlineParts.push(`<span class="ccc-badge branch" title="${escapeHtml(repoRaw)}">${escapeHtml(tail)}</span>`);
          inlineParts.push(`<span class="ccc-badge model">${escapeHtml(model)}</span>`);
          inlineParts.push(`<span class="ccc-badge branch">${escapeHtml(ref)}</span>`);
        }
      }
      // Agents summary
      const agSum = root.querySelector('.ccc-head-summary-agents');
      if (agSum || inline) {
        const agentSwitch = root.querySelector('.ccc-agent-switch');
        const createMode = !!(agentSwitch && agentSwitch.checked);
        if (agSum) {
          if (createMode) {
            agSum.innerHTML = `<span>Create new agent</span>`;
          } else {
            const name = lastAgentName || (selectedAgentId ? String(selectedAgentId) : '');
            const short = name && name.length > 28 ? `${name.slice(0, 28)}…` : name;
            let statusCls = 'status-ok';
            if (/CREATING|RUNNING|QUEUED|PENDING/i.test(lastAgentStatus)) statusCls = 'status-warn';
            if (/ERROR|FAILED|EXPIRED/i.test(lastAgentStatus)) statusCls = 'status-err';
            const st = lastAgentStatus || (selectedAgentId ? 'SELECTED' : '');
            const proj = lastAgentProject ? `<span class="ccc-badge branch">${escapeHtml(getRepoTail(lastAgentProject))}</span>` : '';
            const ctx = lastAgentInstructions && lastAgentInstructions.trim() ? `<span class="ccc-badge model">Context</span>` : '';
            agSum.innerHTML = `${short ? `<span>${escapeHtml(short)}</span>` : ''} ${proj} ${ctx} ${st ? `<span class=\"ccc-badge ${statusCls}\">${escapeHtml(st)}</span>` : ''}`;
          }
        }
        if (inline) {
          if (createMode) {
            inlineParts.push('<span class="ccc-badge status-alert">Create new agent</span>');
          } else {
            const name = lastAgentName || (selectedAgentId ? String(selectedAgentId) : '');
            const short = name && name.length > 32 ? `${escapeHtml(name.slice(0, 31))}…` : escapeHtml(name);
            let statusCls = 'status-ok';
            if (/CREATING|RUNNING|QUEUED|PENDING/i.test(lastAgentStatus)) statusCls = 'status-alert';
            if (/ERROR|FAILED|EXPIRED/i.test(lastAgentStatus)) statusCls = 'status-err';
            const st = lastAgentStatus || (selectedAgentId ? 'SELECTED' : '');
            if (short) inlineParts.push(`<span class="ccc-badge agent">${short}</span>`);
            if (lastAgentProject) inlineParts.push(`<span class="ccc-badge branch">${escapeHtml(getRepoTail(lastAgentProject))}</span>`);
            if (lastAgentInstructions && lastAgentInstructions.trim()) inlineParts.push('<span class="ccc-badge model">Context</span>');
            if (st) inlineParts.push(`<span class="ccc-badge ${statusCls}">${escapeHtml(st)}</span>`);
          }
        }
      }

      if (inline) {
        const stateText = (root.querySelector('.ccc-state')?.textContent || '').trim();
        const statusText = stateText || (root.querySelector('.ccc-status')?.textContent || '').trim();
        if (statusText) {
          const lower = statusText.toLowerCase();
          let tone = 'status-info';
          if (/(error|fail|failed)/.test(lower)) tone = 'status-err';
          else if (/(stop|stopped|blocked)/.test(lower)) tone = 'status-alert';
          else if (/(running|working|starting|creating)/.test(lower)) tone = 'status-alert';
          else if (/(finished|done|idle|not started)/.test(lower)) tone = 'status-ok';
          inlineParts.push(`<span class="ccc-badge ${tone}">${escapeHtml(statusText)}</span>`);
        }

        const inlineHtml = inlineParts.filter(Boolean).join(' ');
        inline.innerHTML = inlineHtml;
        inline.classList.toggle('has-text', !!inlineHtml);
        inline.setAttribute('aria-hidden', 'true');
      }

      refreshHeaderSummary(root);
    } catch {}
  }

  // Early handling if already injected: ensure rescue exists and bail
  const preExisting = document.getElementById(APP_ID) || document.getElementById(LEGACY_APP_IDS[0]);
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

  // Legacy DOM composer detection removed

  // Panel position helpers
  function clampToViewport(left, top, width, height, margin = 8) {
    const maxLeft = Math.max(margin, window.innerWidth - width - margin);
    const maxTop = Math.max(margin, window.innerHeight - height - margin);
    return {
      left: Math.min(maxLeft, Math.max(margin, Math.round(left))),
      top: Math.min(maxTop, Math.max(margin, Math.round(top)))
    };
  }
  function getEffectivePanelDims(panel) {
    try {
      const rect = panel.getBoundingClientRect();
      const halo = 10; // panel ::after expands by ~10px on each side
      // Timeline is now inside the panel via padding-right; no extra addition needed
      const totalWidth = rect.width + (halo * 2);
      const totalHeight = rect.height + (halo * 2);
      return { width: totalWidth, height: totalHeight };
    } catch {
      try {
        const r = panel.getBoundingClientRect();
        return { width: r.width + 20, height: r.height + 20 };
      } catch { return { width: 400, height: 300 }; }
    }
  }
  function ensurePanelInViewport(panel, reason = 'ensure') {
    try {
      const rect = panel.getBoundingClientRect();
      const dims = getEffectivePanelDims(panel);
      const { left, top } = clampToViewport(rect.left, rect.top, dims.width, dims.height);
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

  // Legacy text insertion removed

  // Legacy click helper removed

  // Subtle field highlight helper
  function highlightEl(el) {
    try {
      if (!el) return;
      el.classList.add('ccc-hi');
      try { el.focus({ preventScroll: false }); } catch {}
      try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch {}
      setTimeout(() => { try { el.classList.remove('ccc-hi'); } catch {} }, 1800);
    } catch {}
  }

  // legacy helper removed (textarea prompts)

  function createUI() {
    const container = document.createElement('div');
    container.id = APP_ID;
    container.className = 'ccc-root';
    container.innerHTML = `
      <style class="ccc-styles">
        .ccc-progress-section{margin:6px 0 10px}
        .ccc-state{font-size:10px;opacity:0.8;margin-bottom:4px}
        .ccc-progress-bar{position:relative;width:100%;height:6px;background:transparent;border:1px solid rgba(255,255,255,0.25);border-radius:999px;overflow:hidden}
        .ccc-progress-fill{position:absolute;left:0;top:0;bottom:0;width:0%;background:linear-gradient(90deg, rgba(72,135,202,.55), rgba(255,120,180,.6), rgba(72,135,202,.55));background-size:200% 100%;transition:width .25s ease;animation:ccc-fill-shift 3s ease-in-out infinite}
        .ccc-global{min-height:120px;resize:vertical}
        .ccc-progress-bar.success .ccc-progress-fill{background:linear-gradient(90deg,#27c93f,#3ddc97);background-size:200% 100%}
        .ccc-progress-bar.error .ccc-progress-fill{background:linear-gradient(90deg,#ff5f56,#ff9f43);background-size:200% 100%}
        .ccc-progress-bar.indeterminate .ccc-progress-fill{width:100%}
        @keyframes ccc-fill-shift{0%{background-position:0% 50%}50%{background-position:100% 50%}100%{background-position:0% 50%}}
        .ccc-progress-bar.indeterminate::before{content:'';position:absolute;left:-40%;top:0;width:40%;height:100%;background:linear-gradient(90deg,transparent,rgba(255,255,255,.4),transparent);animation:ccc-indet 1.2s infinite}
        /* Glow effect (modal and rescue button) */
        .ccc-panel{position:fixed;top:16px;right:16px;max-height:90vh;overflow:visible;background:rgba(23,24,28,0.6);box-shadow:rgba(72,135,202,0.4) 0 0 14px 0px, rgba(255,120,180,0.35) 0 0 16px 0px;display:flex;flex-direction:column;box-sizing:border-box;padding-right:230px;width:787px;transition:width .22s ease, padding-right .22s ease}
        .ccc-panel.ccc-minimized{padding-right:16px !important}
        .ccc-panel.tl-collapsed{padding-right:44px;width:601px}
        .ccc-rescue{position:fixed;right:18px;bottom:18px;display:none;align-items:center;justify-content:center;width:44px;height:44px;border-radius:999px;background:rgba(3,3,3,0.7);border:1px solid rgba(255,255,255,0.08);backdrop-filter:blur(4px);box-shadow:rgba(72,135,202,0.4) 0 0 14px 0px, rgba(255,120,180,0.35) 0 0 18px 0px;z-index:2147483647}
        .ccc-rescue img{width:28px;height:28px}
        /* Subtle animated halo using pseudo-elements (blue + pink) */
        .ccc-panel::after,.ccc-rescue::after{content:'';position:absolute;top:-10px;right:-10px;bottom:-10px;left:-10px;border-radius:inherit;pointer-events:none;background:conic-gradient(from 0deg, rgba(72,135,202,0.12), rgba(255,120,180,0.12), rgba(72,135,202,0.12));filter:blur(14px);opacity:.4;animation:ccc-halo-pulse 2.2s ease-in-out infinite alternate, ccc-halo-spread 2.2s ease-in-out infinite alternate}
        /* Ensure body scrolls instead of panel to avoid halo-caused scrollbars */
        .ccc-body{overflow:auto;flex:1 1 auto;min-height:0;max-width:100%;overflow-x:hidden}
        .ccc-header{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;gap:8px}
        .ccc-header > div:last-child{display:flex;align-items:center;gap:6px}
        .ccc-title{display:inline-flex;align-items:center;gap:8px}
        .ccc-title-text{font-weight:600}
        .ccc-header-inline-summary{display:none!important;align-items:center;gap:6px;margin-left:12px;font-size:11px;opacity:.88;flex-wrap:wrap}
        .ccc-header-inline-summary .ccc-badge{margin:0}
        .ccc-header-summary{display:none;align-items:center;gap:6px;margin-left:6px;font-size:11px;opacity:.85;max-width:260px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.3;transition:max-width .22s ease}
        .ccc-header-summary::before{content:'';flex:0 0 auto;width:7px;height:7px;border-radius:999px;background:rgba(255,255,255,0.35);box-shadow:0 0 6px rgba(255,255,255,0.25)}
        .ccc-panel.ccc-minimized .ccc-header-summary.has-text{display:inline-flex}
        .ccc-panel.ccc-minimized .ccc-header-summary{max-width:9999px}
        .ccc-header-summary[data-tone="success"]::before{background:#4CAF50}
        .ccc-header-summary[data-tone="error"]::before{background:#EF5350}
        .ccc-header-summary[data-tone="warn"]::before{background:#FFB74D}
        .ccc-header-summary[data-tone="run"]::before{background:#64B5F6}
        .ccc-header-summary[data-tone="agent"]::before{background:#8BC34A}
        .ccc-header-summary[data-tone="info"]::before{background:#64B5F6}
        .ccc-header-summary[data-tone="status"]::before{background:#90A4AE}
        .ccc-logo{width:18px;height:18px;cursor:pointer}
        .ccc-reset{text-transform:uppercase}
        .ccc-state{text-transform:uppercase}
        /* Discreet section actions */
        .ccc-sec-actions{display:inline-flex;gap:6px;align-items:center}
        .ccc-sec-icon{background:transparent;border:none;color:#C3CBD4;cursor:pointer;padding:2px 6px;border-radius:.25rem;font-size:12px}
        .ccc-sec-icon:hover{background:rgba(255,255,255,0.06);color:#fff}
        .ccc-agents-stopall{color:#ff5f5f}
        .ccc-agents-stopall:hover{background:rgba(255,92,92,0.18);color:#fff}
        .ccc-sec-head{margin-bottom:6px;transition:margin-bottom .2s ease}
        .ccc-sec-body{overflow:visible;transition:max-height .25s ease, opacity .25s ease;max-height:2000px;opacity:1}
        .ccc-onboarding.collapsed .ccc-sec-body{overflow:hidden;max-height:0;opacity:0;pointer-events:none}
        .ccc-onboarding.collapsed .ccc-sec-head{margin-bottom:0}
        /* Header reset button */
        .ccc-reset{background:transparent;color:#9AA4B2;border:none;font-size:11px;line-height:1;cursor:pointer;padding:4px 6px;border-radius:6px}
        .ccc-reset:hover{background:rgba(255,255,255,0.06);color:#E6E8EB}
        /* Field highlight */
        .ccc-hi{outline:2px solid rgba(110,168,255,.8);box-shadow:0 0 0 3px rgba(110,168,255,.2);transition:outline-color .2s ease}
        /* Content boxes */
        .ccc-box{margin-top:10px;padding:10px;border-top:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.03);border-radius:10px}
        .ccc-label-row{display:flex;align-items:center;justify-content:space-between;gap:8px}
        .ccc-info{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;color:#C3CBD4;cursor:help;position:relative}
        /* Disable legacy pseudo tooltip to avoid clipping */
        .ccc-info[data-tooltip]::after{display:none !important}
        /* New tooltip bubble (JS-managed, fixed to viewport) */
        .ccc-tooltip{position:fixed;z-index:2147483647;max-width:300px;background:rgba(20,25,32,0.96);color:#fff;border:1px solid rgba(255,255,255,0.12);box-shadow:0 6px 18px rgba(0,0,0,0.35);backdrop-filter:blur(4px);padding:6px 8px;border-radius:8px;font-size:11px;line-height:1.35;pointer-events:none}
        /* Full-width add button */
        .ccc-add-global{display:flex !important;align-items:center;justify-content:center;width:100% !important;height:36px;margin-top:10px;padding:0 12px;border-radius:10px;border:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.06);color:#fff;cursor:pointer;text-transform:uppercase}
        .ccc-add-global:hover{filter:brightness(1.06)}
        /* Prompt list */
        .ccc-prompt-item{display:grid;grid-template-columns:1fr 80px 80px 40px 40px;gap:6px;align-items:stretch;margin:8px 0}
        .ccc-prompt-input{width:100%;resize:none;line-height:1.35;overflow-y:hidden;border:1px solid rgba(255,255,255,0.12);background:#1B1D20;color:#fff;border-radius:.25rem;padding:6px;font-size:12px;transition:height .2s ease}
        .ccc-prompt-count{width:80px;height:100%;box-sizing:border-box;text-align:center;border:1px solid rgba(255,255,255,0.12);background:#1B1D20;color:#fff;border-radius:.25rem;padding:0 6px;font-size:12px;transition:height .2s ease}
        .ccc-prompt-mode{width:80px;height:100%;padding:4px;border-radius:.25rem;border:1px solid rgba(255,255,255,0.12);background:#1B1D20;color:#fff;font-size:12px;transition:height .2s ease}
        .ccc-row-inf,.ccc-row-del{width:40px;height:100%;display:flex;align-items:center;justify-content:center;border:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.06);color:#fff;border-radius:.25rem;cursor:pointer;transition:filter .15s ease,height .2s ease}
        .ccc-row-inf:hover,.ccc-row-del:hover{filter:brightness(1.08)}
        /* Agent detail styling */
        .ccc-chip{display:inline-block;padding:2px 6px;border-radius:999px;border:1px solid rgba(255,255,255,0.14);background:rgba(255,255,255,0.06);font-size:10px;opacity:.95}
        .ccc-chip.ok{border-color:rgba(39,201,63,.45);background:rgba(39,201,63,.15)}
        .ccc-chip.warn{border-color:rgba(240,173,78,.45);background:rgba(240,173,78,.15)}
        .ccc-chip.err{border-color:rgba(255,95,86,.45);background:rgba(255,95,86,.15)}
        /* .ccc-agent-meta removed (summary inline no longer displayed) */
        .ccc-agent-kv{display:grid;grid-template-columns:auto 1fr;gap:4px 10px;font-size:11px;opacity:.9}
        .ccc-agent-kv dt{opacity:.75}
        .ccc-agent-kv dd{margin:0}
        .ccc-agent-last{margin-top:6px;padding:6px 8px;border:1px dashed rgba(255,255,255,0.12);border-radius:8px;font-size:12px;opacity:.9}
        .ccc-agent-detail{overflow:hidden;transition:max-height .25s ease, opacity .25s ease}
        .ccc-agent-loading{display:flex;align-items:center;gap:8px;padding:6px 0;opacity:.8}
        /* Links row (GitHub + Coffee) */
        .ccc-links{display:flex;gap:8px;align-items:stretch;margin-top:12px}
        .ccc-link-btn{flex:1 1 0;display:inline-flex;align-items:center;justify-content:center;height:40px;border-radius:10px;border:1px solid rgba(255,255,255,0.14);padding:0 12px;box-sizing:border-box;color:#fff;text-decoration:none;font-weight:700;letter-spacing:.3px;font-size:10px;text-transform:uppercase}
        .ccc-link-btn:hover{filter:brightness(1.06)}
        .ccc-coffee{background:linear-gradient(90deg,#FFD36E,#FF8A65,#FFD36E);background-size:200% 100%;animation:ccc-fill-shift 4s ease-in-out infinite;color:#17191d}
        .ccc-gh{background:linear-gradient(90deg,#24292e,#2f3438,#24292e);background-size:200% 100%;animation:ccc-fill-shift 4s ease-in-out infinite;color:#fff}
        /* Inline spinner for async loads */
        .ccc-inline-spinner{display:inline-block;width:12px;height:12px;border:2px solid rgba(255,255,255,.3);border-top-color:#fff;border-radius:50%;animation:ccc-spin .8s linear infinite;vertical-align:middle;margin-left:6px}
        @keyframes ccc-halo-pulse{0%{opacity:.25}100%{opacity:.6}}
        @keyframes ccc-halo-spread{0%{transform:scale(0.98);filter:blur(8px)}100%{transform:scale(1.08);filter:blur(16px)}}
        /* Animated glow for progress bar while running */
        .ccc-progress-bar.indeterminate{animation:none}
        .ccc-progress-bar.indeterminate::after{content:'';position:absolute;top:-6px;right:-6px;bottom:-6px;left:-6px;border-radius:inherit;pointer-events:none;background:conic-gradient(from 0deg, rgba(72,135,202,0.12), rgba(255,120,180,0.12), rgba(72,135,202,0.12));filter:blur(10px);opacity:.4;animation:ccc-halo-pulse 1.8s ease-in-out infinite alternate, ccc-halo-spread 1.8s ease-in-out infinite alternate}
        @keyframes ccc-indet{0%{left:-40%}100%{left:100%}}
        .ccc-start{display:inline-flex;align-items:center;gap:6px}
        .ccc-spinner{display:none;width:12px;height:12px;border:2px solid rgba(255,255,255,.3);border-top-color:#fff;border-radius:50%;animation:ccc-spin .8s linear infinite}
        .ccc-start.spinning .ccc-spinner{display:inline-block}
        @keyframes ccc-spin{to{transform:rotate(360deg)}}
        /* Mode tabs removed in API-only mode */
        /* badges and summaries */
        .ccc-head-summary{display:none;gap:6px;align-items:center;font-size:11px;opacity:.85}
        .ccc-onboarding.collapsed .ccc-head-summary{display:inline-flex}
        .ccc-badge{display:inline-flex;align-items:center;gap:4px;padding:2px 6px;border-radius:999px;border:1px solid rgba(255,255,255,0.18);background:rgba(255,255,255,0.06);font-size:10px}
        .ccc-badge.model{border-color:rgba(79,156,255,.45);background:rgba(79,156,255,.15)}
        .ccc-badge.branch{border-color:rgba(255,120,180,.45);background:rgba(255,120,180,.15)}
        .ccc-badge.status-ok{border-color:rgba(39,201,63,.45);background:rgba(39,201,63,.15)}
        .ccc-badge.status-warn{border-color:rgba(255,211,110,.45);background:rgba(255,211,110,.15)}
        .ccc-badge.status-err{border-color:rgba(255,95,86,.45);background:rgba(255,95,86,.15)}
        .ccc-badge.status-info{border-color:rgba(144,164,174,.45);background:rgba(144,164,174,.15)}
        .ccc-badge.status-alert{border-color:rgba(255,211,110,.45);background:rgba(255,211,110,.18)}
        .ccc-title::after{content:none !important}
        /* Timeline sidebar (docked to the right of the modal, full height) */
        .ccc-timeline{position:absolute;top:0;bottom:0;right:0;left:auto;width:220px;background:rgb(21 22 25 / 61%);border-left:1px dashed rgba(255,255,255,0.12);border-radius:8px;padding:8px 8px 8px 10px;overflow:auto;transition:width .22s ease, padding .22s ease, opacity .18s ease}
        .ccc-sec-title{display:inline-flex;align-items:center;gap:6px}
        .ccc-tl-head{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px}
        .ccc-timeline h4{margin:0;font-size:11px;font-weight:600;opacity:.8;cursor:pointer}
        .ccc-tl-list{list-style:none;margin:0;padding:0}
        .ccc-tl-item{position:relative;padding-left:16px;margin:8px 0 10px 0;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .ccc-tl-item .ccc-tl-count{display:inline-block;min-width:20px;height:18px;line-height:18px;text-align:center;border-radius:999px;border:1px solid rgba(255,255,255,0.18);background:rgba(255,255,255,0.06);font-size:9px;padding:0 6px;vertical-align:middle;white-space:nowrap}
        .ccc-tl-item::before{content:'';position:absolute;left:0;top:3px;width:8px;height:8px;border-radius:50%;background:#8AB6FF;box-shadow:0 0 8px 0 rgba(47,123,255,.45)}
        .ccc-tl-item:not(:last-child)::after{content:'';position:absolute;left:3px;top:14px;bottom:-8px;border-left:1px dashed rgba(255,255,255,0.18)}
        .ccc-tl-item small{display:block;font-size:10px;opacity:.7;margin-top:2px}
        /* Colors aligned with existing UI palette (start/halo/coffee) */
        .ccc-tl-item.tl-wait::before{background:#FFD36E}
        .ccc-tl-item.tl-success::before{background:#4CAF50}
        .ccc-tl-item.tl-error::before{background:#EF5350}
        .ccc-tl-item.tl-action::before{background:#2F7BFF}
        /* Extended palette for fine-grained activity types */
        .ccc-tl-item.tl-info::before{background:#29B6F6}
        .ccc-tl-item.tl-warning::before{background:#FFB74D}
        .ccc-tl-item.tl-api::before{background:#26C6DA}
        .ccc-tl-item.tl-agent::before{background:#8BC34A}
        .ccc-tl-item.tl-model::before{background:#5C6BC0}
        .ccc-tl-item.tl-repo::before{background:#9575CD}
        .ccc-tl-item.tl-pr::before{background:#D81B60}
        .ccc-tl-item.tl-run::before{background:#42A5F5}
        .ccc-tl-item.tl-poll::before{background:#90A4AE}
        .ccc-tl-item.tl-stop::before{background:#AB47BC}
        .ccc-tl-toggle{width:18px;height:18px;border-radius:4px;border:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.06);color:#fff;font-size:12px;line-height:16px;text-align:center;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}
        .ccc-timeline.collapsed{width:40px;padding:8px 6px;}
        .ccc-timeline.collapsed h4{display:none}
        .ccc-timeline.collapsed .ccc-tl-head{justify-content:center}
        .ccc-timeline.collapsed .ccc-tl-toggle{margin:0 auto}
        /* Collapsed: center the dots column inside the list */
        .ccc-timeline.collapsed .ccc-tl-list{display:flex;flex-direction:column;align-items:center}
        .ccc-timeline.collapsed .ccc-tl-item{font-size:0;min-height:22px;line-height:22px;padding-left:0;margin:6px 0}
        .ccc-timeline.collapsed .ccc-tl-item::before{left:50%;top:50%;transform:translate(-50%,-50%)}
        .ccc-timeline.collapsed .ccc-tl-item:not(:last-child)::after{left:50%;top:calc(50% + 6px)}
        .ccc-timeline.collapsed .ccc-tl-item small{display:none}
        .ccc-timeline.collapsed .ccc-tl-toggle{transform:rotate(180deg)}
        /* Footer container (progress + actions) */
        .ccc-footer{margin-top:10px;padding:10px;border-top:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.03);border-radius:10px}
        .ccc-actions{display:flex;gap:8px;margin-top:6px;align-items:stretch}
        .ccc-actions button{display:inline-flex;align-items:center;justify-content:center;flex:1 1 0;padding:10px 12px;border-radius:10px;box-sizing:border-box;height:40px;line-height:1;margin:0}
        .ccc-coffee{display:flex;align-items:center;justify-content:center;border-radius:10px;border:1px solid rgba(255,255,255,0.14);text-decoration:none;padding:0 10px;box-sizing:border-box;background:linear-gradient(90deg,#FFD36E,#FF8A65,#FFD36E);background-size:200% 100%;animation:ccc-fill-shift 4s ease-in-out infinite;color:#17191d;font-weight:700;letter-spacing:.5px;font-size:10px;text-transform:uppercase}
        /* Ensure link row buttons have identical sizing and no overflow */
        .ccc-links .ccc-link-btn{height:40px;margin-top:0;width:auto}
        .ccc-links .ccc-coffee{height:40px;margin-top:0;width:auto}
        .ccc-coffee:hover{filter:brightness(1.06)}
        /* Inline spinner for async loads */
        .ccc-inline-spinner{display:inline-block;width:12px;height:12px;border:2px solid rgba(255,255,255,.3);border-top-color:#fff;border-radius:50%;animation:ccc-spin .8s linear infinite;vertical-align:middle;margin-left:6px}
        .ccc-progress-section{margin:4px 0 8px;padding:8px 6px}
        /* Enhanced Start button with animated gradient and halo */
        .ccc-start{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid rgba(255,255,255,0.12);color:#fff;background:linear-gradient(90deg, rgba(72,135,202,.55), rgba(255,120,180,.6), rgba(72,135,202,.55));background-size:200% 100%;animation:ccc-fill-shift 3s ease-in-out infinite;position:relative;overflow:hidden;text-transform:uppercase;order:2}
        .ccc-start:hover{filter:brightness(1.05)}
        .ccc-start::after{content:'';position:absolute;top:-6px;right:-6px;bottom:-6px;left:-6px;border-radius:inherit;pointer-events:none;background:conic-gradient(from 0deg, rgba(72,135,202,0.12), rgba(255,120,180,0.12), rgba(72,135,202,0.12));filter:blur(10px);opacity:.35;animation:ccc-halo-pulse 1.8s ease-in-out infinite alternate, ccc-halo-spread 1.8s ease-in-out infinite alternate}
        .ccc-start.disabled, .ccc-start[aria-disabled="true"]{opacity:.65;filter:grayscale(.2) brightness(.9)}
        .ccc-start.disabled::after, .ccc-start[aria-disabled="true"]::after{opacity:.18}
        .ccc-stop{text-transform:uppercase;order:1;border:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.06);color:#fff}
        .ccc-add-global{text-transform:uppercase}
        /* Modern toggle switches */
        .ccc-toggle{display:inline-flex;align-items:center;gap:8px;cursor:pointer;user-select:none}
        .ccc-toggle input{position:absolute;opacity:0;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0;padding:0}
        .ccc-toggle .ccc-toggle-track{position:relative;width:36px;height:20px;border-radius:999px;background:rgba(255,255,255,0.12);border:1px solid rgba(255,255,255,0.14);transition:all .2s ease}
        .ccc-toggle .ccc-toggle-thumb{position:absolute;top:50%;left:2px;width:16px;height:16px;transform:translate(0,-50%);border-radius:999px;background:#cfd8dc;box-shadow:0 0 6px rgba(0,0,0,.35);transition:all .2s ease}
        .ccc-toggle input:checked + .ccc-toggle-track{background:linear-gradient(90deg, rgba(72,135,202,.55), rgba(255,120,180,.6));border-color:rgba(79,156,255,0.45)}
        .ccc-toggle input:checked + .ccc-toggle-track .ccc-toggle-thumb{transform:translate(16px,-50%);background:#fff}
        .ccc-toggle input:focus + .ccc-toggle-track{box-shadow:0 0 0 2px rgba(79,156,255,.45)}
        .ccc-toggle .ccc-toggle-text{font-size:12px;opacity:.9;color:#fff}
        /* API onboarding */
        .ccc-onboarding{padding:10px;border:1px solid rgba(255,255,255,0.12);border-radius:10px;background:rgba(255,255,255,0.04);margin:8px 0}
        .ccc-sec-api{background: rgb(154 89 128 / 11%) !important}
        .ccc-sec-agents{background: hsl(219deg 98.04% 60% / 7%) !important}
        .ccc-sec-global{background: hsl(158deg 64% 52% / 8%) !important}
        .ccc-input{width:100%;padding:6px;border-radius:.25rem;border:1px solid rgba(255,255,255,0.12);background:#1B1D20;color:#fff;box-sizing:border-box;font-size:12px}
        /* Better select styling incl. arrow */
        select.ccc-input{appearance:none;-webkit-appearance:none;-moz-appearance:none;padding-right:28px;background-image:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8'><path fill='%23C3CBD4' d='M1.41 0L6 4.59 10.59 0 12 1.41 6 7.41 0 1.41z'/></svg>");background-repeat:no-repeat;background-position:right 8px center;background-color:#1B1D20}
        select.ccc-input:hover, select.ccc-input:focus{background-color:#20242A;border-color:rgba(255,255,255,0.18);outline:none}
        select.ccc-input option{background:#121418;color:#E6E8EB}
        /* Collapsible generic box (used for Global prefix) */
        .ccc-box{transition:max-height .25s ease, opacity .25s ease, margin .2s ease, padding .2s ease, border-width .2s ease}
        .ccc-box.collapsed{max-height:0;opacity:0;overflow:hidden;margin-top:0;margin-bottom:0;padding-top:0;padding-bottom:0;border-top-width:0}
        .ccc-btn{display:inline-flex;align-items:center;justify-content:center;padding:6px 10px;border-radius:.25rem;border:none;background:rgba(255,255,255,0.06);color:#fff;cursor:pointer;transition:filter .15s ease;font-size:11px;text-transform:uppercase}
        .ccc-btn:hover{filter:brightness(1.06)}
        .ccc-btn.primary{background:linear-gradient(90deg, rgba(72,135,202,.55), rgba(255,120,180,.6));}
        .ccc-btn.disabled, .ccc-btn[aria-disabled="true"]{opacity:.65;cursor:not-allowed;filter:grayscale(.15) brightness(.95)}
        .ccc-agents-load-more{margin-top:6px;min-height:28px;padding:4px 10px;border:1px solid rgba(255,255,255,0.12);border-radius:6px;background:rgba(255,255,255,0.05)}
        .ccc-agents-load-more:hover{background:rgba(255,255,255,0.08)}
        .ccc-link{color:#6ea8ff;text-decoration:underline;}
        .ccc-field{display:flex;flex-direction:column;gap:6px;min-width:180px}
        .ccc-row-wrap{display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end}
        /* Onboarding action rows: push last button to the right and normalize sizes */
        .ccc-onb-actions{display:flex;gap:8px;align-items:center}
        .ccc-onb-actions > .ccc-btn:last-child{margin-left:auto}
        .ccc-onb-actions > .ccc-btn{min-width:220px;height:36px}
        @keyframes ccc-blink { 0%, 100% { filter:none; box-shadow:none; } 50% { filter:brightness(1.18); box-shadow:0 0 0 3px rgba(110,168,255,.35); } }
        .ccc-blink{animation:ccc-blink .6s ease-in-out 2}
        /* Onboarding aesthetics */
        .ccc-onb-heading{font-size:12px;font-weight:600;margin:0 0 6px}
        .ccc-onboarding, .ccc-field span, .ccc-toggle-text{font-size:11px}
        .ccc-sec-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px}
        .ccc-sec-toggle{padding:2px 6px;border-radius:.25rem;border:1px solid rgba(255,255,255,0.12);background:rgba(255,255,255,0.06);color:#fff;cursor:pointer;font-size:11px}
        .ccc-sec-toggle:hover{filter:brightness(1.06)}
        .ccc-steps{display:flex;flex-direction:column;gap:6px;margin:6px 0 10px}
        .ccc-step{display:flex;gap:8px;align-items:flex-start;font-size:12px;opacity:.95}
        .ccc-step-num{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:999px;background:rgba(79,156,255,.18);border:1px solid rgba(79,156,255,.45);font-size:11px}
        .ccc-onb-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
      </style>
      <div class="ccc-panel">
        <div class="ccc-header">
          <div class="ccc-title"><img class="ccc-logo" alt="Cursor Auto"/><span class="ccc-title-text">Cursor Auto</span><span class="ccc-header-inline-summary" aria-live="polite" aria-hidden="true"></span><span class="ccc-header-summary" aria-live="polite" aria-hidden="true"></span></div>
          <div>
            <button class="ccc-reset" title="Réinitialiser la configuration" aria-label="Réinitialiser la configuration">RESET</button>
            <button class="ccc-minimize" title="Minimize">–</button>
            <button class="ccc-close" title="Close">✕</button>
          </div>
        </div>
        <div class="ccc-body">
          <div class="ccc-timeline">
            <div class="ccc-tl-head" style="position:sticky;top:0;z-index:3;backdrop-filter:blur(2px);padding:6px 0;">
              <h4>Activity</h4>
              <button class="ccc-tl-toggle" title="Toggle">›</button>
            </div>
            <ul class="ccc-tl-list"></ul>
          </div>
          <div class="ccc-onboarding" style="display:none">
            <div class="ccc-onboarding">
              <div class="ccc-onb-heading">Enable API Mode</div>
              <div class="ccc-steps">
                <div class="ccc-step"><span class="ccc-step-num">1</span> Click <strong>GET YOUR API KEY</strong> to open the Cursor dashboard.</div>
                <div class="ccc-step"><span class="ccc-step-num">2</span> Click <strong>+ NEW API KEY</strong>, then copy the generated key.</div>
                <div class="ccc-step"><span class="ccc-step-num">3</span> Return here, paste your key and press <strong>START</strong>.</div>
              </div>
              <div class="ccc-onb-actions">
                <a class="ccc-btn primary ccc-api-key-link" href="https://cursor.com/dashboard?tab=integrations" target="_blank" rel="noopener">GET YOUR API KEY</a>
              </div>
            </div>
            <div class="ccc-onboarding" style="margin-top:8px">
              <div class="ccc-onb-actions">
                <input type="password" class="ccc-input ccc-api-key-input" placeholder="Paste your Cursor API Key"/>
                <button class="ccc-btn primary ccc-api-start">START</button>
              </div>
              <div class="ccc-api-msg" style="font-size:11px;opacity:.8"></div>
            </div>
          </div>
          <div class="ccc-main-ui">
            <div class="ccc-onboarding ccc-sec-api" style="margin-top:0">
              <div class="ccc-sec-head"><span>API Options</span><span class="ccc-head-summary ccc-head-summary-api"></span><div class="ccc-sec-actions"><span class="ccc-inline-spinner ccc-api-loading" style="display:none"></span><button class="ccc-sec-icon ccc-api-refresh-icon" title="Refresh">⟳</button><button class="ccc-sec-toggle ccc-apiopt-toggle" title="Collapse">–</button></div></div>
              <div class="ccc-sec-body ccc-apiopt-body">
              <div class="ccc-api-me" style="margin:0 0 8px;font-size:11px;opacity:.8"></div>
              <div class="ccc-row-wrap">
                <label class="ccc-field">
                  <span style="font-size:12px;opacity:.8">Repository</span>
                  <select class="ccc-input ccc-api-repo"></select>
                </label>
                <label class="ccc-field">
                  <span style="font-size:12px;opacity:.8">Ref/Branch</span>
                  <input class="ccc-input ccc-api-ref" placeholder="main"/>
                </label>
                <label class="ccc-field">
                  <span style="font-size:12px;opacity:.8">Model</span>
                  <select class="ccc-input ccc-api-model"></select>
                </label>
              </div>
              <div class="ccc-main-msg" style="margin-top:6px;font-size:12px;opacity:.85"></div>
              </div>
            </div>
            <div class="ccc-onboarding ccc-sec-agents" style="margin-top:8px">
              <div class="ccc-sec-head"><span>Agents</span><span class="ccc-head-summary ccc-head-summary-agents"></span><div class="ccc-sec-actions"><span class="ccc-inline-spinner ccc-agents-loading" style="display:none"></span><button class="ccc-sec-icon ccc-agents-refresh-icon" title="Refresh">⟳</button><button class="ccc-sec-icon ccc-agents-stopall" title="Stop All">✖</button><button class="ccc-sec-toggle ccc-agents-toggle" title="Collapse">–</button></div></div>
              <div class="ccc-sec-body ccc-agents-body">
              <div class="ccc-row-wrap" style="align-items:center">
                <label class="ccc-toggle" title="Switch mode">
                  <input type="checkbox" class="ccc-agent-switch" />
                  <span class="ccc-toggle-track"><span class="ccc-toggle-thumb"></span></span>
                </label>
                <span class="ccc-toggle-text">Create new agent</span>
                
              </div>
              <div class="ccc-row-wrap" style="margin-top:6px">
                <!-- In create mode, Start will create the agent automatically -->
              </div>
            <ul class="ccc-agents-list" style="list-style:none;margin:8px 0 0;padding:0;max-height:160px;overflow:auto"></ul>
              <button class="ccc-btn ccc-agents-load-more" style="margin-top:6px;display:none">Load more</button>
              <div class="ccc-agent-detail" style="margin-top:8px;font-size:12px;opacity:.9"></div>
              </div>
            </div>
          
          <!-- Global prefix (collapsible section, same components as above) -->
          <div class="ccc-onboarding ccc-sec-global" style="margin-top:8px">
            <div class="ccc-sec-head"><div class="ccc-sec-title"><span>Global prefix</span><span class="ccc-info" data-tooltip="Prepended to every prompt."><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 10v6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="7" r="1.5" fill="currentColor"/></svg></span><span class="ccc-head-summary ccc-head-summary-global"></span></div><div class="ccc-sec-actions"><button class="ccc-sec-toggle ccc-global-toggle" title="Collapse">–</button></div></div>
            <div class="ccc-sec-body ccc-global-body">
              <textarea class="ccc-global" placeholder="Optional global instruction"></textarea>
            </div>
          </div>

          <div class="ccc-box">
            <div class="ccc-label-row"><label class="ccc-label">Prompts</label><span class="ccc-info" data-tooltip="Prompts run one after another."><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 10v6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="7" r="1.5" fill="currentColor"/></svg></span></div>
            <div class="ccc-repeater">
              <ul class="ccc-prompt-list"></ul>
            </div>
            <button class="ccc-add-global" title="Add a new prompt">Add a prompt</button>
          </div>

          <div class="ccc-footer" style="position:sticky;bottom:0;z-index:3;background:rgba(23,24,28,0.9);backdrop-filter:blur(2px);padding-top:8px;">
            <div class="ccc-progress-section">
              <div class="ccc-state">not started</div>
              <div class="ccc-progress-bar"><div class="ccc-progress-fill" style="width:0%"></div></div>
            </div>
            <div class="ccc-actions">
              <button class="ccc-start"><span class="ccc-spinner" aria-hidden="true"></span><span class="ccc-start-label">Start</span></button>
              <button class="ccc-stop" disabled>Stop</button>
            </div>
          </div>
          <div class="ccc-links">
            <a class="ccc-link-btn ccc-gh" href="https://github.com/Alzok/CursorAuto" target="_blank" rel="noopener" title="its open source so ...">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="margin-right:6px"><path d="M12 2a10 10 0 0 0-3.162 19.492c.5.093.686-.217.686-.483 0-.237-.009-.868-.013-1.703-2.793.607-3.382-1.347-3.382-1.347-.455-1.156-1.11-1.464-1.11-1.464-.908-.62.069-.607.069-.607 1.004.07 1.532 1.032 1.532 1.032.892 1.528 2.341 1.087 2.91.832.091-.647.35-1.087.636-1.338-2.231-.253-4.576-1.116-4.576-4.966 0-1.097.39-1.994 1.029-2.696-.103-.253-.446-1.272.098-2.65 0 0 .84-.269 2.75 1.03A9.56 9.56 0 0 1 12 6.844c.85.004 1.706.115 2.504.338 1.91-1.299 2.748-1.03 2.748-1.03.546 1.378.202 2.397.099 2.65.64.702 1.028 1.6 1.028 2.696 0 3.86-2.349 4.71-4.587 4.96.36.31.68.922.68 1.858 0 1.34-.012 2.422-.012 2.752 0 .268.183.58.69.481A10.001 10.001 0 0 0 12 2z"/></svg>
              its open source so ...
            </a>
            <a class="ccc-link-btn ccc-coffee" href="https://buymeacoffee.com/alzok" target="_blank" rel="noopener">BUY ME A COFFEE</a>
          </div>

          <div class="ccc-status" style="display:none"></div>
          </div>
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
      [STORAGE_KEYS.loopDelayMs]: '1000',
      [STORAGE_KEYS.ignoreGating]: 'false',
      [STORAGE_KEYS.autoIgnoreGating]: 'true'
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
        if (r && typeof r.text === 'string') rows.push({ text: r.text, count: Number(r.count) || 1, infinite: !!r.infinite, mode: (r.mode === 'code' ? 'code' : 'ask') });
      }
      }
    } catch {
      const lines = stored.split('\n').map((s) => s.trim()).filter(Boolean);
      for (const line of lines) rows.push({ text: line, count: 1, infinite: false });
    }
    const list = root.querySelector('.ccc-prompt-list');
    if (list) {
      list.innerHTML = '';
      for (const r of rows) {
        addPromptRow(root, r.text, r.count, r.infinite, (r.mode === 'code' ? 'code' : 'ask'));
      }
      if (rows.length === 0) addPromptRow(root, '', 1, false, 'ask');
    }
    const delayEl = root.querySelector('.ccc-delay-input');
    if (delayEl) delayEl.value = String(getNum(STORAGE_KEYS.loopDelayMs, 1000));
    try { validateUI(root); } catch {}
    updateAddButtonsVisibility(root);
    cccLog('restoreSettings:done');
  }

  function persistSettings(root) {
    if (settingsWired) return; // prevent duplicate wiring causing multiple + handlers
    settingsWired = true;
    const debounced = debounce(() => {
      const rows = collectPromptRows(root);
      const payload = {
        [STORAGE_KEYS.globalPrefix]: (root.querySelector('.ccc-global')?.value || ''),
        [STORAGE_KEYS.prompts]: JSON.stringify(rows)
      };
      const delayEl = root.querySelector('.ccc-delay-input');
      if (delayEl) payload[STORAGE_KEYS.loopDelayMs] = delayEl.value;
      // mirror to both storages
      storage.setSync(payload);
    }, 300);

    ['.ccc-global'].forEach((sel) => {
      const el = root.querySelector(sel);
      if (el) el.addEventListener('input', (e) => { debounced(); recomputeButtons(root); });
    });
    root.querySelector('.ccc-body').addEventListener('input', (e) => {
      if (e.target.closest('.ccc-prompt-item')) debounced();
      if (e.target.closest('.ccc-prompt-item')) recomputeButtons(root);
    });
    root.querySelector('.ccc-body').addEventListener('change', (e) => {
      if (e.target.closest('.ccc-prompt-item')) debounced();
      if (e.target.closest('.ccc-prompt-item')) recomputeButtons(root);
    });
    root.querySelector('.ccc-body').addEventListener('click', (e) => {
      const addBtn = e.target.closest('.ccc-add-global');
      const delBtn = e.target.closest('.ccc-row-del');
      const infBtn = e.target.closest('.ccc-row-inf');
      if (addBtn) {
        addPromptRow(root, '', 1, false);
        updateAddButtonsVisibility(root);
        debounced();
        recomputeButtons(root);
      }
      if (delBtn) {
        const li = delBtn.closest('.ccc-prompt-item');
        if (li) {
          const ul = li.parentElement;
          li.remove();
          if (ul && ul.children.length === 0) addPromptRow(root, '', 1, false);
          updateAddButtonsVisibility(root);
          debounced();
          recomputeButtons(root);
        }
      }
      if (infBtn) {
        const li = infBtn.closest('.ccc-prompt-item');
        if (li) {
          const box = li.querySelector('.ccc-prompt-inf');
          const count = li.querySelector('.ccc-prompt-count');
          const pressed = infBtn.getAttribute('aria-pressed') === 'true';
          const next = !pressed;
          infBtn.setAttribute('aria-pressed', String(next));
          box.checked = next;
          count.disabled = next;
          updateAddButtonsVisibility(root);
          debounced();
          recomputeButtons(root);
        }
      }
    });
    // Gating toggles removed in API-only mode
    // Removed advanced selectors and debug toggles for simplified UI
  }

  function renderAgentDetailUI(root, detail, convo, fallbackId) {
    try {
      const agentDetail = root.querySelector('.ccc-agent-detail');
      if (!agentDetail) return;
      const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;','\'':'&#39;'}[c]));
      const id = fallbackId || '';
      const name = detail?.name || id;
      const stt = String(detail?.status || '');
      try { lastAgentName = String(name || ''); lastAgentStatus = stt; lastAgentProject = String(detail?.source?.repository || lastAgentProject || ''); lastAgentInstructions = String(detail?.instructions || lastAgentInstructions || ''); } catch {}
      const msgs = Array.isArray(convo?.messages) ? convo.messages : (Array.isArray(convo) ? convo : []);
      const count = Array.isArray(msgs) ? msgs.length : 0;
      const last = count > 0 ? msgs[count - 1] : null;
      const lastText = last ? (last.content || last.text || last.message || '') : '';
      const lastExcerpt = String(lastText || '').trim();
      const excerpt = lastExcerpt.length > 220 ? lastExcerpt.slice(0,220) + '…' : lastExcerpt;
      try { caLog('agent:render_detail', { id, name, status: stt, messages: count }); } catch {}
      try { updateHeadSummaries(root); } catch {}
      let chip = '';
      if (/RUNNING|READY|IDLE/i.test(stt)) chip = 'ok';
      else if (/CREATING|QUEUED|PENDING/i.test(stt)) chip = 'warn';
      else if (/ERROR|FAILED|EXPIRED/i.test(stt)) chip = 'err';
      agentDetail.innerHTML = `
        <div class="ccc-agent-header"><strong>${esc(name)}</strong> <span class="ccc-chip ${chip}">${esc(stt)}</span></div>
        <dl class="ccc-agent-kv">
          <dt>Messages</dt><dd>${count}</dd>
        </dl>
        
        ${excerpt ? `<div class="ccc-agent-last"><div style="opacity:.75;font-size:10px;margin-bottom:4px">Last message</div><div>${esc(excerpt)}</div></div>` : ''}
      `;
    } catch {}
  }

  function addPromptRow(root, text, count, infinite, mode = 'ask') {
    const ul = root.querySelector('.ccc-prompt-list');
    if (!ul) return;
    const li = document.createElement('li');
    li.className = 'ccc-prompt-item';
    li.innerHTML = `
      <textarea class="ccc-prompt-input" rows="1" placeholder="Enter a prompt..."></textarea>
      <input type="number" min="1" max="99" step="1" class="ccc-prompt-count" title="Run count (1–99)" />
      <select class="ccc-prompt-mode" title="Mode">
        <option value="ask">Ask</option>
        <option value="code">Code</option>
      </select>
      <button type="button" class="ccc-row-inf" title="Infinite loop" aria-pressed="false">∞</button>
      <button type="button" class="ccc-row-del" title="Delete">✕</button>
      <input type="checkbox" class="ccc-prompt-inf" style="display:none"/>
    `;
    ul.appendChild(li);
    const ta = li.querySelector('.ccc-prompt-input');
    ta.value = text || '';
    li.querySelector('.ccc-prompt-count').value = String(Math.max(1, Math.min(99, Number(count) || 1)));
    const modeSel = li.querySelector('.ccc-prompt-mode');
    if (modeSel) modeSel.value = (mode === 'code') ? 'code' : 'ask';
    li.querySelector('.ccc-prompt-inf').checked = !!infinite;
    if (infinite) {
      li.querySelector('.ccc-row-inf').setAttribute('aria-pressed', 'true');
      li.querySelector('.ccc-prompt-count').disabled = true;
    }
    // Autosize textarea: start at 1 line, grow up to 6; stretch siblings via CSS height:100%
    const autoSize = (el) => {
      try {
        const cs = window.getComputedStyle(el);
        const lh = parseFloat(cs.lineHeight) || 18;
        const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
        const minH = Math.round(lh + pad);
        const max = Math.round(lh * 6 + pad);
        el.style.height = 'auto';
        const h = Math.max(minH, Math.min(max, el.scrollHeight));
        el.style.height = h + 'px';
        el.style.overflowY = (el.scrollHeight > max) ? 'auto' : 'hidden';
      } catch {}
    };
    ta.addEventListener('input', () => autoSize(ta));
    // Initial sizing
    setTimeout(() => autoSize(ta), 0);
    // Ensure only the last row shows the + button
    updateAddButtonsVisibility(root);
  }

  function collectPromptRows(root) {
    const rows = [];
    const items = root.querySelectorAll('.ccc-prompt-item');
    items.forEach((li) => {
      const text = li.querySelector('.ccc-prompt-input')?.value?.trim() || '';
      const count = Math.max(1, Math.min(99, parseInt(li.querySelector('.ccc-prompt-count')?.value || '1', 10)));
      const infinite = !!li.querySelector('.ccc-prompt-inf')?.checked;
      const modeEl = li.querySelector('.ccc-prompt-mode');
      const mode = modeEl && modeEl.value === 'code' ? 'code' : 'ask';
      if (text) rows.push({ text, count, infinite, mode });
    });
    return rows;
  }

  function updateAddButtonsVisibility(root) { /* per-row add removed; no-op retained for compatibility */ }

  function validateUI(root) {
    const startBtn = root.querySelector('.ccc-start');
    if (!startBtn) return;
    const rows = collectPromptRows(root);
    const hasAny = rows.some(r => r.text);
    if (!hasAny) {
      try {
        startBtn.removeAttribute('disabled');
        startBtn.setAttribute('aria-disabled','true');
        startBtn.style.pointerEvents = '';
        startBtn.classList.add('disabled');
      } catch {}
    }
    // Do not force-enable here; lock monitor handles enabling when safe
  }

  // UI/UX enhancements: tabs, progress bar, toasts, shortcuts
  function enhanceUI(root) {
    const panel = root.querySelector('.ccc-panel');
    const header = root.querySelector('.ccc-header');
    const body = root.querySelector('.ccc-body');
    if (!panel || !header || !body) return;
    cccLog('enhanceUI:start');
    // Tooltip manager: show fixed-position tooltip near cursor, avoid clipping
    (function initTooltips(){
      try {
        let tipEl = null;
        let hideTimer = null;
        const ensure = () => {
          if (tipEl) return tipEl;
          tipEl = document.createElement('div');
          tipEl.className = 'ccc-tooltip';
          tipEl.style.display = 'none';
          document.body.appendChild(tipEl);
          return tipEl;
        };
        const place = (x, y) => {
          const el = ensure();
          const pad = 8;
          const rect = el.getBoundingClientRect();
          let nx = Math.min(window.innerWidth - rect.width - pad, Math.max(pad, x + 12));
          let ny = Math.min(window.innerHeight - rect.height - pad, Math.max(pad, y + 12));
          el.style.left = nx + 'px';
          el.style.top = ny + 'px';
        };
        const show = (text, x, y) => {
          const el = ensure();
          if (!text) return;
          el.textContent = String(text);
          el.style.display = 'block';
          place(x, y);
        };
        const hide = () => {
          if (hideTimer) clearTimeout(hideTimer);
          hideTimer = setTimeout(() => { if (tipEl) tipEl.style.display = 'none'; }, 50);
        };
        const onEnter = (e) => {
          const t = e.currentTarget;
          const text = t?.getAttribute('data-tooltip') || '';
          const x = e.clientX || (t.getBoundingClientRect().right);
          const y = e.clientY || (t.getBoundingClientRect().top);
          show(text, x, y);
        };
        const onMove = (e) => { if (tipEl && tipEl.style.display !== 'none') place(e.clientX, e.clientY); };
        const onLeave = () => hide();
        const wireOne = (el) => {
          el.addEventListener('mouseenter', onEnter);
          el.addEventListener('mousemove', onMove);
          el.addEventListener('mouseleave', onLeave);
          el.addEventListener('focus', (e) => onEnter({ ...e, currentTarget: el, clientX: el.getBoundingClientRect().right, clientY: el.getBoundingClientRect().top }));
          el.addEventListener('blur', onLeave);
        };
        root.querySelectorAll('.ccc-info[data-tooltip]').forEach(wireOne);
        const mo = new MutationObserver(() => {
          root.querySelectorAll('.ccc-info[data-tooltip]').forEach((el) => {
            if (!el.__cccTooltipWired) { wireOne(el); el.__cccTooltipWired = true; }
          });
        });
        mo.observe(root, { childList: true, subtree: true });
      } catch {}
    })();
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
    // Remove debug logs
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

  // Legacy DOM generation detection removed

  // Legacy DOM completion wait removed

  // API-only: legacy DOM completion wait disabled
  async function waitForCompletion() { return; }

  async function runSequence(root, controller) {
    const status = root.querySelector('.ccc-status');
    const startBtn = root.querySelector('.ccc-start');
    const startLabel = root.querySelector('.ccc-start-label');
    const stopBtn = root.querySelector('.ccc-stop');
    const delayInput = root.querySelector('.ccc-delay-input');
    const stateEl = root.querySelector('.ccc-state');
    const bar = root.querySelector('.ccc-progress-bar');
    const fill = root.querySelector('.ccc-progress-fill');
    const tl = root.querySelector('.ccc-tl-list');
    const tlOnce = new Set();
    const pushTl = (text, cls = 'tl-action') => { try { logActivity(root, text, cls); } catch {} };
    const pushOnce = (key, text, cls) => { if (!tlOnce.has(key)) { tlOnce.add(key); pushTl(text, cls); } };

    // API mode: no DOM composer required
    let chatArea = null;

    stopBtn.disabled = false;
    startBtn.disabled = true;
    startBtn.classList.add('spinning');
    if (startLabel) startLabel.textContent = 'Working…';
    if (stateEl) stateEl.textContent = 'cursor is working';
    if (bar) { bar.classList.remove('success','error'); bar.classList.add('indeterminate'); }
    if (fill) fill.style.width = '10%';
    pushTl('Start sequence', 'tl-run');
    // simplified controls: no pause/continue/skip

    const globalPrefix = root.querySelector('.ccc-global').value.trim();
    let prefixIncluded = false;
    const rows = collectPromptRows(root);
    caLog('runSequence:queue-build', { globalPrefixLen: globalPrefix.length, rows });
    // Build round-robin schedule: infinite prompts run every cycle; finite prompts run count times then drop
    const schedule = [];
    for (const r of rows) {
      if (!r || !r.text) continue;
      const entry = {
        text: r.text,
        mode: (r.mode === 'code' ? 'code' : 'ask'),
        infinite: !!r.infinite,
        remaining: r.infinite ? Infinity : Math.max(1, Number(r.count) || 1)
      };
      schedule.push(entry);
    }
    const hasAny = schedule.length > 0;
    caLog('runSequence:schedule', { items: schedule.map(s => ({ textLen: (s.text||'').length, infinite: s.infinite, remaining: s.remaining })) });
    if (!hasAny) {
      caWarn('runSequence:empty-queue');
      status.textContent = 'Nothing to run. Please add a prompt.';
      pushTl('Nothing to run. Add a prompt first.', 'tl-warning');
      startBtn.disabled = false;
      startBtn.classList.remove('spinning');
      if (startLabel) startLabel.textContent = 'Start';
      stopBtn.disabled = true;
      if (stateEl) stateEl.textContent = 'not started';
      if (bar) { bar.classList.remove('indeterminate','success','error'); }
      if (fill) fill.style.width = '0%';
      return;
    }

    const retryCount = 1;
    const backoffMs = 2000;
    const continueOnError = true;

    // Acquire multi-tab lock
    const now = Date.now();
    const existingLock = await storage.getLocal(LOCK_KEY);
    if (existingLock && existingLock.ownerId && (now - (existingLock.timestampMs || 0) < LOCK_TTL_MS) && existingLock.ownerId !== instanceId) {
      status.textContent = 'Locked by another tab. Try again later.';
      pushTl('Locked by another tab. Try again later.', 'tl-warning');
      startBtn.disabled = false;
      stopBtn.disabled = true;
      return;
    }
    await storage.setLocal(LOCK_KEY, { ownerId: instanceId, timestampMs: now });
    let hb = setInterval(() => { storage.setLocal(LOCK_KEY, { ownerId: instanceId, timestampMs: Date.now() }); }, LOCK_HEARTBEAT_MS);
    try { await storage.setLocal(RUNTIME_KEY, { running: true, instanceId, phase: 'init' }); } catch {}

    // no history actions

    function refreshRefs() { /* not needed in API mode */ }

    async function waitIfPaused() { /* no pause */ }

    async function sendOnePrompt(promptText, index, total, mode = 'ask') {
      let finalText = '';
      try {
        if (!prefixIncluded && globalPrefix) {
          finalText = `General information : ${globalPrefix}\n\nIndication for the next action : ${promptText}`;
          prefixIncluded = true;
        } else {
          finalText = `Indication for the next action : ${promptText}`;
        }
        try { caLog('sendOnePrompt:finalTextBuilt', { hasGlobalPrefix: !!globalPrefix, promptLen: (promptText||'').length, gpLen: (globalPrefix||'').length, finalLen: (finalText||'').length, prefixIncluded }); } catch {}
      } catch {
        finalText = promptText;
      }
      caLog('sendOnePrompt:start', { index, total, textLen: (finalText||'').length });
      pushTl(`Start prompt ${index + 1} of ${total}`, 'tl-run');

      // progress + ETA
      const avgMs = await getAverageDurationMs();
      const remaining = Math.max(0, total - (index + 1));
      const eta = formatEta(avgMs * remaining);
      status.textContent = `Running prompt ${index + 1} of ${total} (ETA ${eta})`;
      pushOnce('working', 'Cursor is working…', 'tl-wait');
      if (stateEl) stateEl.textContent = 'cursor is working';
      if (bar) bar.classList.remove('indeterminate');
      if (fill) {
        const pct = Math.min(100, Math.round((((index + 1) / Math.max(1,total)) * 100)));
        fill.style.width = `${pct}%`;
      }

      // history removed in simplified UI

      // API call instead of DOM interaction
      const token = await getApiKey();
      if (!token) { pushTl('API key missing', 'tl-warning'); return; }
      // Use selected repo/ref/model if available
      const repoSel = root.querySelector('.ccc-api-repo');
      const refInput = root.querySelector('.ccc-api-ref');
      const modelSel = root.querySelector('.ccc-api-model');
      const runMode = 'existing';
      const repository = repoSel && repoSel.value ? String(repoSel.value) : '';
      const ref = refInput && refInput.value ? String(refInput.value) : 'main';
      const model = modelSel && modelSel.value ? String(modelSel.value) : undefined;
      // For first integration: launch a single agent per prompt
      try {
        if (selectedAgentId) {
          // Send as follow-up to selected agent
          const agentName = lastAgentName || String(selectedAgentId || '');
          const projLbl = lastAgentProject ? ` [${getRepoTail(lastAgentProject)}]` : '';
          const modeLabel = mode === 'code' ? 'Code' : 'Ask';
          logActivity(root, `Sending follow-up → ${agentName}${projLbl} (${modeLabel})`, 'tl-action');
          try {
            if (mode === 'code') {
              await cursorApi(`/v0/agents/${selectedAgentId}/followup`, { method: 'POST', token, body: { prompt: { text: finalText } } });
            } else {
              await cursorApi(`/v0/agents/${selectedAgentId}/followup`, { method: 'POST', token, body: { message: finalText } });
            }
          } catch (e) {
            try {
              if (mode === 'code') {
                await cursorApi(`/v0/agents/${selectedAgentId}/followup`, { method: 'POST', token, body: { message: finalText } });
              } else {
                await cursorApi(`/v0/agents/${selectedAgentId}/followup`, { method: 'POST', token, body: { prompt: { text: finalText } } });
              }
            } catch (e2) {
              pushTl(`API error: ${e2?.message || String(e2)}`, 'tl-error');
              return;
            }
          }
          const agentName2 = lastAgentName || String(selectedAgentId || '');
          const projLbl2 = lastAgentProject ? ` [${getRepoTail(lastAgentProject)}]` : '';
          pushTl(`Follow-up sent → ${agentName2}${projLbl2} (${modeLabel})`, 'tl-success');
          // Always wait for completion before proceeding
          pushTl('Waiting for agent to finish…', 'tl-wait');
          const startAt = Date.now();
          const hardMs = 20 * 60 * 1000; // 20 minutes
          let lastStatus = '';
          while (Date.now() - startAt < hardMs) {
            if (controller?.signal?.aborted) break;
            try {
              const detail = await cursorApi(`/v0/agents/${selectedAgentId}`, { token });
              const st = String(detail?.status || '');
              if (st !== lastStatus) {
          logActivity(root, `Follow-up status → ${st}`, /ERROR|FAILED/i.test(st) ? 'tl-error' : /RUNNING|QUEUED|CREATING/i.test(st) ? 'tl-wait' : 'tl-success');
                try { caLog('followup:status', { id: selectedAgentId, status: st }); } catch {}
                try { lastAgentStatus = st; updateHeadSummaries(root); } catch {}
                lastStatus = st;
              }
              if (!/CREATING|RUNNING|QUEUED/i.test(st)) {
                pushTl(`Agent status: ${st}`, st === 'ERROR' ? 'tl-error' : 'tl-agent');
                pushTl('Proceeding to next prompt…', 'tl-run');
                break;
              }
            } catch {}
            await new Promise((r) => setTimeout(r, 10000));
          }
        } 
      } catch (e) {
        pushTl(`API error: ${e?.message || String(e)}`, 'tl-error');
      }

      // no history
    }

    // Round-robin scheduler
    let i = 0;
    let idx = 0;
    const hasActive = () => schedule.some(s => s.infinite || s.remaining > 0);
    const cycleSize = () => schedule.filter(s => s.infinite || s.remaining > 0).length;
    while (!controller?.signal?.aborted && hasActive()) {
      // find next active entry
      let picked = null;
      for (let k = 0; k < schedule.length; k++) {
        const j = (idx + k) % schedule.length;
        const cand = schedule[j];
        if (cand && (cand.infinite || cand.remaining > 0)) { picked = { entry: cand, pos: j }; break; }
      }
      if (!picked) break;
      idx = (picked.pos + 1) % schedule.length;

      // Skip first occurrence if agent was created from that first prompt
      if (skipFirstPromptOnce && typeof skipFirstPromptText === 'string' && picked.entry.text.trim() === skipFirstPromptText.trim()) {
        skipFirstPromptOnce = false;
        // do not decrement remaining on skip
        continue;
      }

      const activeList = schedule.filter(s => s.infinite || s.remaining > 0);
      const totalActive = activeList.length;
      const activeIndex = Math.max(0, activeList.indexOf(picked.entry));
      try {
        const delayMs = Math.max(0, parseInt((delayInput && delayInput.value) ? delayInput.value : '0', 10) || 0);
        await storage.setLocal(RUNTIME_KEY, {
          running: true,
          instanceId,
          index: activeIndex,
          total: totalActive,
          phase: 'round_robin',
          prompts: rows.map(r => r.text),
          globalPrefix,
          options: {
            loopSingle: false,
            delay: delayMs,
            minWait: 1500,
            hardTimeout: 300000,
            strict: false,
            retryCount,
            backoffMs,
            continueOnError
          }
        });
      } catch (e) { caWarn('runtime:setLocal failed (rr)', e); }

      await sendOnePrompt(picked.entry.text, activeIndex, totalActive, picked.entry.mode || 'ask');
      // If we're on the last item of this cycle and there are infinite prompts,
      // reset the cycle progress to 0% for the next lap
      if (fill && totalActive > 0 && (activeIndex + 1) === totalActive && schedule.some(s => s.infinite)) {
        fill.style.width = '0%';
      }
      if (!picked.entry.infinite && picked.entry.remaining !== Infinity) {
        picked.entry.remaining = Math.max(0, (picked.entry.remaining || 0) - 1);
      }
      try {
        if (!controller?.signal?.aborted) {
          const anyInf = schedule.some(s => s.infinite);
          const finiteSum = schedule.filter(s => !s.infinite).reduce((a, s) => a + Math.max(0, s.remaining || 0), 0);
          const runsLeft = anyInf ? (finiteSum > 0 ? `∞ + ${finiteSum}` : '∞') : String(finiteSum);
          pushTl(`Remaining runs: ${runsLeft}`, 'tl-info');
        }
      } catch {}
      i += 1;
      const delay = Math.max(0, parseInt((delayInput && delayInput.value) ? delayInput.value : '0', 10) || 0);
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    }

    caLog('runSequence:done');

    startBtn.disabled = false;
    startBtn.classList.remove('spinning');
    if (startLabel) startLabel.textContent = 'Start';
    stopBtn.disabled = true;
    status.textContent = (controller?.signal?.aborted) ? 'Stopped' : 'Finished';
    pushTl((controller?.signal?.aborted) ? 'Sequence stopped' : 'Sequence finished', (controller?.signal?.aborted) ? 'tl-warning' : 'tl-success');
    if (bar) {
      bar.classList.remove('indeterminate','error');
      bar.classList.add((controller?.signal?.aborted) ? '' : 'success');
    }
    if (!controller?.signal?.aborted) {
      if (fill) fill.style.width = '100%';
      if (stateEl) stateEl.textContent = 'cursor has finish';
    } else {
      if (stateEl) stateEl.textContent = 'cursor auto stop';
    }

    // Clear runtime and release lock
    await storage.removeLocal(RUNTIME_KEY);
    try { clearInterval(hb); } catch {}
    const lock = await storage.getLocal(LOCK_KEY);
    if (lock && lock.ownerId === instanceId) await storage.removeLocal(LOCK_KEY);

    return;
  }

  // Build UI
  const root = createUI();
  try { logActivity(root, 'UI injected', 'tl-info'); } catch {}
  try { updateHeadSummaries(root); } catch {}
  // Wire Global prefix section toggle with same UX as others
  try {
    const glHeadBtn = root.querySelector('.ccc-global-toggle');
    const glBody = root.querySelector('.ccc-global-body');
    const glHead = root.querySelector('.ccc-sec-global .ccc-sec-head');
    const setCollapsed = (body, btn, collapsed, persistKey, persist = true) => {
      try {
        const wrap = body.closest('.ccc-onboarding');
        if (!wrap) return;
        if (collapsed) wrap.classList.add('collapsed'); else wrap.classList.remove('collapsed');
        if (btn) btn.textContent = collapsed ? '+' : '–';
        if (persist && persistKey) localStorage.setItem(persistKey, collapsed ? 'true' : 'false');
      } catch {}
    };
    const toggle = (btn, body, persistKey) => {
      const wrap = body.closest('.ccc-onboarding');
      const collapsedNow = wrap?.classList?.contains('collapsed');
      setCollapsed(body, btn, !collapsedNow, persistKey, true);
    };
    if (glHeadBtn && glBody) glHeadBtn.addEventListener('click', () => toggle(glHeadBtn, glBody, 'ccc.sec.global.collapsed'));
    if (glHead && glBody) glHead.addEventListener('click', (e) => { if (e.target.closest('.ccc-sec-actions')) return; toggle(glHeadBtn, glBody, 'ccc.sec.global.collapsed'); });
    const glCollapsed = localStorage.getItem('ccc.sec.global.collapsed');
    if (glCollapsed != null && glBody) setCollapsed(glBody, glHeadBtn, glCollapsed === 'true', 'ccc.sec.global.collapsed', false);
  } catch {}
  restoreSettings(root);
  persistSettings(root);
  enhanceUI(root);
  initApiOnboardingUI(root);
  // Apply environment gates early (API key presence)
  applyEnvironmentGates(root);
  // Initial compute of buttons after first render
  try { recomputeButtons(root); } catch {}
  // Adaptive polling for selected agent status and conversation (with backoff and jitter)
  (function setupAgentPolling(){
    let timeoutId;
    const agentDetail = root.querySelector('.ccc-agent-detail');
    let lastStatus = '';
    let lastConvoAt = 0;
    let convoIntervalMs = 5000; // baseline 5s for conversation (faster updates)
    let convoBackoffMs = 0;      // grows on 429, decays on success
    // Coalesced timeline entries to avoid spam (e.g., polling/status)
    const tlCoalesce = new Map(); // key -> { li, count }
    // Expose for global trimming when entries are removed by other loggers
    try { root.__tlCoalesce = tlCoalesce; } catch {}
    const getTl = () => root.querySelector('.ccc-tl-list');
    const pushCo = (key, text, cls) => {
      try {
        const tl = getTl();
        if (!tl) return;
        let entry = tlCoalesce.get(key);
        if (!entry) {
          const li = document.createElement('li');
          li.className = `ccc-tl-item ${cls}`;
          li.setAttribute('data-coalesce-key', key);
          const msg = document.createElement('span');
          msg.className = 'ccc-tl-msg';
          // Reuse formatter from logActivity scope
          try {
            const esc = String(text || '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
            msg.innerHTML = esc.replace(/\[(.*?)\]/g, '<span class="ccc-badge branch">$1<\/span>');
          } catch {
            msg.textContent = text;
          }
          const ts = document.createElement('small');
          ts.textContent = new Date().toLocaleTimeString();
          li.appendChild(msg);
          li.appendChild(ts);
          tl.appendChild(li);
          tl.scrollTop = tl.scrollHeight;
          tlCoalesce.set(key, { li, count: 1 });
          try { trimTimeline(root, tl); } catch {}
        } else {
          entry.count += 1;
          const li = entry.li;
          const msgEl = li.querySelector('.ccc-tl-msg');
          const cntEl = li.querySelector('.ccc-tl-count');
          const tsEl = li.querySelector('small');
          if (msgEl) {
            try {
              const esc = String(text || '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
              msgEl.innerHTML = esc.replace(/\[(.*?)\]/g, '<span class="ccc-badge branch">$1<\/span>');
            } catch { msgEl.textContent = text; }
          }
          if (cntEl) {
            cntEl.textContent = `×${entry.count}`;
          } else if (entry.count >= 2) {
            const cnt = document.createElement('span');
            cnt.className = 'ccc-tl-count';
            cnt.style.marginLeft = '6px';
            cnt.style.opacity = '0.8';
            cnt.textContent = `×${entry.count}`;
            if (tsEl) li.insertBefore(cnt, tsEl); else li.appendChild(cnt);
          }
          if (tsEl) tsEl.textContent = new Date().toLocaleTimeString();
        }
      } catch {}
    };
    function schedule(ms){
      try { clearTimeout(timeoutId); } catch {}
      // add small jitter ±10%
      const j = Math.round(ms * (0.9 + Math.random() * 0.2));
      timeoutId = setTimeout(tick, j);
    }
    async function tick(){
      try {
        try { caLog('poll:tick', { id: selectedAgentId || null, ts: Date.now(), running: (typeof running !== 'undefined' ? running : false) }); } catch {}
        if (!selectedAgentId) { return; }
        const token = await getApiKey();
        if (!token) {
          // If no key, stop polling; will be resumed on next wake
          return;
        }
        // Coalesced log entry for polling
        {
          const agentName = lastAgentName || String(selectedAgentId || '');
          const projLbl = lastAgentProject ? ` [${getRepoTail(lastAgentProject)}]` : '';
          pushCo('poll:agent', `Polling agent ${agentName}${projLbl}…`, 'tl-poll');
        }
        // Always fetch status, but slow down a bit
        const detail = await cursorApi(`/v0/agents/${selectedAgentId}`, { token });
        let st = String(detail?.status || '');
        let convo = null;
        const now = Date.now();
        const needConvo = !running && (
          st !== lastStatus || (now - lastConvoAt) > (convoIntervalMs + convoBackoffMs)
        );
        if (needConvo) {
          try {
            convo = await cursorApi(`/v0/agents/${selectedAgentId}/conversation`, { token });
            lastConvoAt = Date.now();
            // Reduce backoff gradually after a success
            convoBackoffMs = Math.max(0, Math.floor(convoBackoffMs * 0.5));
          } catch (e) {
            // Handle 429 specifically with exponential backoff
            const msg = e?.message || String(e);
            if (/rate limited|429/i.test(msg)) {
              convoBackoffMs = Math.min(60000, convoBackoffMs ? Math.floor(convoBackoffMs * 2) : 5000);
              logActivity(root, `Poll: conversation rate limited → backoff ${Math.round(convoBackoffMs/1000)}s`, 'tl-error');
              try { caWarn('poll:convo_backoff', { id: selectedAgentId, backoffMs: convoBackoffMs }); } catch {}
            } else {
              logActivity(root, `Poll: conversation error → ${msg}`, 'tl-error');
              try { caWarn('poll:convo_error', { id: selectedAgentId, error: msg }); } catch {}
            }
          }
        }
        if (convo == null) {
          // keep previous detail section; we still want to update header/status
          try { renderAgentDetailUI(root, detail, { messages: [] }, selectedAgentId); } catch {}
        } else {
          renderAgentDetailUI(root, detail, convo, selectedAgentId);
        }
        const msgs = convo ? (Array.isArray(convo?.messages) ? convo.messages.length : (Array.isArray(convo) ? convo.length : 0)) : undefined;
        const busy = /CREATING|RUNNING|QUEUED/i.test(st);
        // Detail poll cadence: 5s when busy, 10s when idle
        const delay = busy ? 5000 : 10000;
        // Coalesced status line grouped by status so a new line appears on change
        const statusCls = /ERROR|FAILED/i.test(st) ? 'tl-error' : busy ? 'tl-wait' : 'tl-success';
        pushCo(`poll:status:${st}`, `Poll: status=${st}${msgs!=null?`, messages=${msgs}`:''} → next ${Math.round(delay/1000)}s`, statusCls);
        try { caLog('poll:status', { id: selectedAgentId, status: st, messages: msgs, nextMs: delay, convoBackoffMs }); } catch {}
        lastStatus = st;
        schedule(delay);
      } catch (e) {
        logActivity(root, `Poll error: ${e?.message || e}`, 'tl-error');
        try { caWarn('poll:error', { id: selectedAgentId || null, error: e?.message || String(e) }); } catch {}
        // If we still have a selected agent, retry with backoff; otherwise stop until wake
        if (selectedAgentId) schedule(8000);
      }
    }
    // Expose a wake method so agent selection can start polling immediately
    pollWake = () => { try { clearTimeout(timeoutId); } catch {}; schedule(0); };
  })();
  // Set icons (header and rescue) with robust fallbacks (extension URL -> relative -> inline SVG)
  try {
    const inlineSvgDataUrl = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#2F7BFF"/><stop offset="100%" stop-color="#8AB6FF"/></linearGradient></defs><rect width="128" height="128" rx="28" fill="url(#g)"/><path d="M34 64c0-16.6 13.4-30 30-30s30 13.4 30 30-13.4 30-30 30S34 80.6 34 64zm48.5 0c0-10.2-8.3-18.5-18.5-18.5S45.5 53.8 45.5 64 53.8 82.5 64 82.5 82.5 74.2 82.5 64z" fill="#fff"/></svg>');
    const fromChrome = (typeof chrome !== 'undefined' && chrome.runtime?.getURL) ? chrome.runtime.getURL('icons/icon128.png') : null;
    const fallbackRel = '/icons/icon128.png';
    const url = fromChrome || fallbackRel;
    const applyWithFallback = (imgEl) => {
      if (!imgEl) return;
      imgEl.src = url;
      imgEl.onerror = () => { imgEl.src = inlineSvgDataUrl; };
    };
    applyWithFallback(root.querySelector('.ccc-logo'));
    applyWithFallback(document.querySelector('.ccc-rescue img'));
  } catch {}

  // Clicking the header logo opens Cursor Agents
  try {
    const logo = root.querySelector('.ccc-logo');
    if (logo) logo.addEventListener('click', (e) => {
      e.preventDefault();
      try { window.open('https://cursor.com/agents', '_blank'); } catch {}
    });
  } catch {}

  // Timeline toggle + state persistence
  try {
    const tl = root.querySelector('.ccc-timeline');
    const btn = root.querySelector('.ccc-tl-toggle');
    const panel = root.querySelector('.ccc-panel');
    if (tl && btn && panel) {
      const saved = localStorage.getItem('ccc.tl.collapsed');
      const apply = (collapsed) => {
        tl.classList.toggle('collapsed', collapsed);
        panel.classList.toggle('tl-collapsed', collapsed);
        ensurePanelInViewport(panel, 'timeline-toggle');
      };
      apply(saved === 'true');
      btn.addEventListener('click', () => {
        const collapsed = !tl.classList.contains('collapsed');
        apply(collapsed);
        try { localStorage.setItem('ccc.tl.collapsed', collapsed ? 'true' : 'false'); } catch {}
        try { caLog('timeline:toggle', { collapsed }); } catch {}
      });
      // Also allow collapsing by clicking the title
      const head = root.querySelector('.ccc-timeline h4');
      if (head) head.addEventListener('click', () => btn.click());
    }
  } catch {}

  // DOM auto-open behavior removed in API-only mode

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
          panel.classList.remove('ccc-minimized');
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
              const dims = getEffectivePanelDims(panel);
              const { left, top } = clampToViewport(rect.left, rect.top, dims.width, dims.height);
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
        try {
          const rootEl = document.getElementById(APP_ID);
          if (rootEl) refreshHeaderSummary(rootEl);
        } catch {}
      });
      cccLog('rescue:created');
    } catch {}
  })();

  // Wire up
  const startBtn = root.querySelector('.ccc-start');
  const stopBtn = root.querySelector('.ccc-stop');
  const minimizeBtn = root.querySelector('.ccc-minimize');
  const resetBtn = root.querySelector('.ccc-reset');
  const status = root.querySelector('.ccc-status');
  const stateEl = root.querySelector('.ccc-state');
  const bar = root.querySelector('.ccc-progress-bar');
  const fill = root.querySelector('.ccc-progress-fill');

  let running = false;
  let currentController = null;
  let skipFirstPromptOnce = false;
  let skipFirstPromptText = '';

  // Queue UI removed in simplified version
  startBtn.addEventListener('click', async () => {
    if (running) return;
    logActivity(root, 'Start clicked', 'tl-run');
    // Visually gray out Start while we validate
    try { startBtn.disabled = true; } catch {}
    // Re-check environment gates on every start
    const gateNow = applyEnvironmentGates(root);
    try { caLog('start:gate', gateNow); } catch {}
    if (!gateNow.allowed) {
      status.textContent = 'Blocked by environment (see message above).';
      logActivity(root, 'Blocked by environment', 'tl-warning');
      // Open API onboarding/options and highlight the API key field to guide the user
      try { setSectionCollapsedProgrammatic(root, 'api', false); } catch {}
      // Blink GET YOUR API KEY first, then highlight the input field
      try { const link = root.querySelector('.ccc-api-key-link'); if (link) { link.classList.add('ccc-blink'); setTimeout(() => { try { link.classList.remove('ccc-blink'); } catch {} }, 1200); } } catch {}
      setTimeout(() => { try { const el = root.querySelector('.ccc-api-key-input'); if (el) highlightEl(el); } catch {} }, 1200);
        try { setSectionCollapsedProgrammatic(root, 'global', true); } catch {}
        try { startBtn.disabled = false; } catch {}
        return;
      }
    // If no prompts, guide user to Prompts section instead of proceeding
    try {
      const rowsNow = collectPromptRows(root);
      const hasPrompts = rowsNow.some(r => r && r.text);
      if (!hasPrompts) {
        status.textContent = 'Add a prompt to enable Start';
        // Scroll and highlight the Prompts area + action button
        const promptsList = root.querySelector('.ccc-prompt-list');
        const promptsBox = promptsList ? promptsList.closest('.ccc-box') : null;
        if (promptsBox) promptsBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const promptsHead = promptsBox ? promptsBox.querySelector('.ccc-label-row') : null;
        const addBtn = root.querySelector('.ccc-add-global');
        if (promptsHead) highlightEl(promptsHead);
        setTimeout(() => { if (addBtn) highlightEl(addBtn); }, 150);
        try { setSectionCollapsedProgrammatic(root, 'global', true); } catch {}
        try { startBtn.disabled = false; } catch {}
        return;
      }
    } catch {}
    // Collapse API Options, Agents, and Global Prefix sections on Start (non-persistent)
    try { setSectionCollapsedProgrammatic(root, 'api', true); } catch {}
    try { setSectionCollapsedProgrammatic(root, 'agents', true); } catch {}
    try { setSectionCollapsedProgrammatic(root, 'global', true); } catch {}
    // Ensure proper selection when running in existing-agent mode
    // Determine agent mode via center switch (unchecked = use existing, checked = create new)
    const agentSwitch = root.querySelector('.ccc-agent-switch');
    const createMode = !!(agentSwitch && agentSwitch.checked);
    if (!createMode && !selectedAgentId) {
      status.textContent = 'Select an agent to send follow-ups';
      try {
        setSectionCollapsedProgrammatic(root, 'agents', false);
        // Scroll the Agents section into view and highlight header + list
        const agWrap = root.querySelector('.ccc-sec-agents');
        if (agWrap) agWrap.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const agHead = root.querySelector('.ccc-sec-agents .ccc-sec-head');
        const agList = root.querySelector('.ccc-agents-list');
        highlightEl(agHead);
        // Delay highlight a tick to ensure it's visible after animation
        setTimeout(() => highlightEl(agList), 150);
      } catch {}
      try { startBtn.disabled = false; } catch {}
      return;
    }
    // If create mode, create the agent now using the global prefix as instructions and the first prompt as initial message
    if (createMode) {
      try {
        const token = await getApiKey();
        const rows = collectPromptRows(root);
        const firstRow = rows.find(r => r && r.text);
        if (!firstRow) { status.textContent = 'Add a prompt first.'; logActivity(root, 'Create agent blocked: add a prompt first', 'tl-warning'); try { startBtn.disabled = false; } catch {}; return; }
        logActivity(root, 'Creating a new agent with context…', 'tl-agent');
        const globalPrefix = (root.querySelector('.ccc-global')?.value || '').trim();
        const instructions = String(globalPrefix || '');
        const initialText = globalPrefix
          ? `General information : ${globalPrefix}\n\nIndication for the next action : ${firstRow.text}`
          : `Indication for the next action : ${firstRow.text}`;
        const repoSel = root.querySelector('.ccc-api-repo');
        const refInput = root.querySelector('.ccc-api-ref');
        const modelSel = root.querySelector('.ccc-api-model');
        if (!repoSel || !repoSel.value) {
          status.textContent = 'Select a repository in API Options';
          logActivity(root, 'Create agent blocked: select a repository', 'tl-warning');
          try { setSectionCollapsedProgrammatic(root, 'api', false); } catch {}
          highlightEl(repoSel);
          try { startBtn.disabled = false; } catch {}
          return;
        }
        const repository = repoSel && repoSel.value ? String(repoSel.value) : '';
        const ref = refInput && refInput.value ? String(refInput.value) : 'main';
        const model = modelSel && modelSel.value ? String(modelSel.value) : undefined;
        // Create payload per latest API contract: omit name/instructions on POST
        const base = { source: repository ? { repository, ref } : undefined, model };
        let created;
        created = await cursorApi('/v0/agents', { method: 'POST', token, body: { ...base, prompt: { text: initialText } } });
        selectedAgentId = created?.id || selectedAgentId;
        if (selectedAgentId) {
          logActivity(root, `Agent created → ${selectedAgentId}`, 'tl-agent');
          try { lastAgentStatus = 'CREATING'; lastAgentName = created?.name || ''; if (base?.source?.repository) lastAgentProject = String(base.source.repository); updateHeadSummaries(root); } catch {}
          // Mark prefix as already included since initial message contains it
          try { if (globalPrefix) prefixIncluded = true; } catch {}
          try { if (typeof pollWake === 'function') pollWake(); } catch {}
        }
        skipFirstPromptOnce = true; // do not resend the first prompt as follow-up
        skipFirstPromptText = String(firstRow.text || '');
      } catch (e) {
        status.textContent = `Create failed: ${e?.message || e}`;
        logActivity(root, `Create failed: ${e?.message || e}`, 'tl-error');
        return;
      }
    }
    // Sync agent instructions (context) for existing agent when not in create mode
    if (!createMode && selectedAgentId) {
      try {
        const token = await getApiKey();
        const desired = (root.querySelector('.ccc-global')?.value || '').trim();
        const detail = await cursorApi(`/v0/agents/${selectedAgentId}`, { token });
        const current = String(detail?.instructions || '');
        if (desired !== current) {
          await cursorApi(`/v0/agents/${selectedAgentId}`, { method: 'PATCH', token, body: { instructions: desired } });
          lastAgentInstructions = desired;
          logActivity(root, 'Agent context updated', 'tl-agent');
          try { updateHeadSummaries(root); } catch {}
        } else {
          lastAgentInstructions = current;
        }
      } catch (e) {
        logActivity(root, `Context update failed: ${e?.message || e}`, 'tl-error');
      }
    }

    // API-only: no DOM composer or auto-expansion
    running = true;
    currentController = new AbortController();
    status.textContent = 'Starting...';
    if (stateEl) stateEl.textContent = 'cursor is working';
    if (bar) bar.classList.add('indeterminate');
    if (fill) fill.style.width = '10%';
    startBtn.classList.add('spinning');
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
      logActivity(root, `Sequence finished in ${Math.round(totalMs/1000)}s`, 'tl-success');
      setProgress(root, 0, 1);
    }
  });

  stopBtn.addEventListener('click', async () => {
    logActivity(root, 'Stop clicked', 'tl-stop');
    if (currentController) {
      try { currentController.abort(); } catch (e) {}
    }
    status.textContent = 'Stopping...';
    if (stateEl) stateEl.textContent = 'cursor auto stop';
    if (bar) { bar.classList.remove('indeterminate','success'); bar.classList.add('error'); }
    // runSequence checks this flag indirectly by closure; as a simple signal,
    // also re-enable the start button here.
    root.querySelector('.ccc-start').disabled = false;
    root.querySelector('.ccc-stop').disabled = true;
    const startLabel = root.querySelector('.ccc-start-label');
    const startB = root.querySelector('.ccc-start');
    if (startB) startB.classList.remove('spinning');
    if (startLabel) startLabel.textContent = 'Start';
    // Also try to stop the selected agent on the server
    try {
      const token = await getApiKey();
      if (token && selectedAgentId) {
        await cursorApi(`/v0/agents/${selectedAgentId}`, { method: 'DELETE', token });
        status.textContent = 'Agent stopped.';
        try { logActivity(root, 'Agent stopped', 'tl-agent'); } catch {}
      }
    } catch {}
  });

  // Removed debug toggle in simplified UI

  // Resume + lock awareness on load
  (async () => {
    await restoreSettings(root);
    persistSettings(root);

    const runtime = await storage.getLocal(RUNTIME_KEY);
    const lock = await storage.getLocal(LOCK_KEY);
    const now = Date.now();
    const lockedByOther = lock && lock.ownerId && (now - (lock.timestampMs || 0) < LOCK_TTL_MS) && lock.ownerId !== instanceId;

    if (lockedByOther) {
      status.textContent = 'Locked by another tab';
      startBtn.disabled = true;
      try { caLog('resume:locked-by-other', lock); } catch {}
      logActivity(root, 'Locked by another tab (resume)', 'tl-warning');
    }

    if (runtime && runtime.running && !lockedByOther) {
      try { caLog('resume:state-detected', { index: runtime.index, total: runtime.total }); } catch {}
      // We no longer auto-render a resume UI; user can press Start again.
      status.textContent = 'Previous run detected. Press Start to continue.';
      logActivity(root, 'Previous run detected. Ready to continue.', 'tl-info');
      // Auto-resume removed in API-only mode
    }

    // Restore minimized state
    try {
      const res = await storage.getSync({ [STORAGE_KEYS.panelMinimized]: 'false' });
      const minimized = (res[STORAGE_KEYS.panelMinimized] === true) || (res[STORAGE_KEYS.panelMinimized] === 'true');
      const bodyEl = root.querySelector('.ccc-body');
      const btn = root.querySelector('.ccc-minimize');
      const panelEl = root.querySelector('.ccc-panel');
      if (minimized) {
        if (bodyEl) bodyEl.style.display = 'none';
        if (btn) btn.textContent = '+';
        if (panelEl) panelEl.classList.add('ccc-minimized');
        cccLog('panel minimized on load');
        refreshHeaderSummary(root);
      } else {
        if (panelEl) panelEl.classList.remove('ccc-minimized');
      }
    } catch {}

    // Release lock on unload if we own it
    window.addEventListener('beforeunload', async () => {
      const lk = await storage.getLocal(LOCK_KEY);
      if (lk && lk.ownerId === instanceId) {
        await storage.removeLocal(LOCK_KEY);
      }
    });

    // Monitor lock periodically to re-enable Start when free
    setInterval(async () => {
      try {
        const lk = await storage.getLocal(LOCK_KEY);
        const now2 = Date.now();
        const busy = lk && lk.ownerId && (now2 - (lk.timestampMs || 0) < LOCK_TTL_MS) && lk.ownerId !== instanceId;
        const anyRunning = !!(await storage.getLocal(RUNTIME_KEY))?.running;
        if (!busy && !anyRunning) {
          startBtn.disabled = false;
          if (!status.textContent) status.textContent = '';
          recomputeButtons(root);
        }
      } catch {}
    }, 1000);
  })();

  minimizeBtn.addEventListener('click', () => {
    const body = root.querySelector('.ccc-body');
    const panel = root.querySelector('.ccc-panel');
    const wasHidden = body.style.display === 'none';
    const nextHidden = !wasHidden;
    body.style.display = nextHidden ? 'none' : '';
    minimizeBtn.textContent = nextHidden ? '+' : '–';
    if (panel) panel.classList.toggle('ccc-minimized', nextHidden);
    try { storage.setSync({ [STORAGE_KEYS.panelMinimized]: String(nextHidden) }); } catch {}
    refreshHeaderSummary(root);
  });

  // Reset all settings + API key (header broom icon)
  if (resetBtn) {
    resetBtn.addEventListener('click', async () => {
      await resetAllConfig(root);
    });
  }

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
    const list = root.querySelector('.ccc-prompt-list');
    let isDown = false;
    let startX = 0, startY = 0, origX = 0, origY = 0, width = 0, height = 0;
    header.addEventListener('mousedown', (e) => {
      isDown = true;
      startX = e.clientX; startY = e.clientY;
      const rect = panel.getBoundingClientRect();
      const dims = getEffectivePanelDims(panel);
      origX = rect.left; origY = rect.top; width = dims.width; height = dims.height;
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!isDown) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const nextLeft = origX + dx;
      const nextTop = origY + dy;
      const dims = getEffectivePanelDims(panel);
      const clamped = clampToViewport(nextLeft, nextTop, width || dims.width, height || dims.height);
      panel.style.left = `${clamped.left}px`;
      panel.style.top = `${clamped.top}px`;
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
    });
    window.addEventListener('mouseup', () => { isDown = false; });
  })();

  // Drag-and-drop to reorder rows removed as requested
  // Persist and restore panel position
  (async () => {
    try {
      const pos = await storage.getLocal('ccc.panel.pos');
      const panel = root.querySelector('.ccc-panel');
      cccLog('panel position read', pos);
      if (pos && typeof pos.left === 'number' && typeof pos.top === 'number') {
        const dims0 = getEffectivePanelDims(panel);
        const clamped = clampToViewport(pos.left, pos.top, dims0.width, dims0.height);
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
          const dims = getEffectivePanelDims(panel);
          const clamped = clampToViewport(rect.left, rect.top, dims.width, dims.height);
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
