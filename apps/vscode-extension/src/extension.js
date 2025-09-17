const vscode = require('vscode');

// Simple Cursor API client with basic backoff (Node >=18)
async function cursorApi(path, { method = 'GET', body, token, signal } = {}) {
  const url = `https://api.cursor.com${path}`;
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  let attempt = 0;
  const max = 4;
  let lastErr;
  while (attempt < max) {
    try {
      const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined, signal });
      if (!res.ok) {
        let text = '';
        try { text = await res.text(); } catch {}
        const err = new Error(`${method} ${path} → ${res.status} ${res.statusText} ${text}`);
        err.status = res.status;
        if (res.status === 429 || (res.status >= 500 && res.status < 600)) throw err;
        throw err;
      }
      const ct = res.headers.get('content-type') || '';
      return /json/i.test(ct) ? res.json() : res.text();
    } catch (e) {
      lastErr = e;
      const status = e?.status || 0;
      if (status === 429 || (status >= 500 && status < 600)) {
        const backoff = Math.min(10000, 500 * Math.pow(2, attempt)) + Math.floor(Math.random() * 200);
        await new Promise(r => setTimeout(r, backoff));
        attempt++;
        continue;
      }
      throw e;
    }
  }
  throw lastErr || new Error('API request failed');
}

class CursorAutoViewProvider {
  constructor(context, statusItem, opts = {}) {
    this.context = context;
    this.view = null;
    this.running = false;
    this.abortController = null;
    this.statusItem = statusItem;
    this.opts = opts; // { isPanel?: boolean, isCursor?: boolean }
    this.agentsCursor = null;
    this.agentMeta = new Map();
    this.lastAgentName = '';
    this.lastAgentProject = '';
    this.lastAgentStatus = '';
    this.lastState = null;
  }

  getState() {
    if (!this.lastState) {
      this.lastState = this.context.globalState.get('cursorauto.state') || {
        mode: 'api',
        apiKey: '',
        repository: '',
        ref: 'main',
        model: '',
        globalPrefix: '',
        agentId: '',
        createNew: false,
        prompts: [{ text: '', count: 1, infinite: false, mode: 'ask' }]
      };
    }
    return this.lastState;
  }
  setState(next) {
    const clone = { ...next };
    if (!Array.isArray(clone.prompts)) {
      clone.prompts = [{ text: '', count: 1, infinite: false, mode: 'ask' }];
    }
    this.lastState = clone;
    this.context.globalState.update('cursorauto.state', clone);
    this.applyAgentSelection(clone.agentId || '');
  }

  resolveWebviewView(webviewView) {
    this.view = webviewView;
    webviewView.webview.options = { enableScripts: true };
    webviewView.webview.onDidReceiveMessage((msg) => this.onMessage(msg));
    // Test simple HTML first
    webviewView.webview.html = `<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>CursorAuto Test</title>
    <style>
        body { 
            font-family: var(--vscode-font-family); 
            color: var(--vscode-foreground); 
            background: var(--vscode-editor-background);
            padding: 16px;
        }
        .test-button {
            background: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
            border: none;
            padding: 8px 16px;
            cursor: pointer;
            border-radius: 4px;
        }
    </style>
</head>
<body>
    <h1>CursorAuto Extension</h1>
    <p>✅ Extension loaded successfully!</p>
    <button class="test-button" onclick="sendTest()">Test Connection</button>
    <div id="status">Ready</div>
    
    <script>
        const vscode = acquireVsCodeApi();
        
        function sendTest() {
            document.getElementById('status').textContent = 'Test sent!';
            vscode.postMessage({ type: 'test', payload: 'Hello from webview!' });
        }
        
        window.addEventListener('message', event => {
            const { type, payload } = event.data;
            if (type === 'test-response') {
                document.getElementById('status').textContent = 'Response: ' + payload;
            }
        });
    </script>
</body>
</html>`;
  }

  post(type, payload) {
    try { this.view?.webview.postMessage({ type, payload }); } catch {}
  }

  renderHtml(state) {
    const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
    const isPanel = !!this.opts?.isPanel;
    const isCursor = !!this.opts?.isCursor;
    const row = (r, i) => `<li class="row" data-i="${i}">
      <textarea class="p-text" rows="1" placeholder="Enter a prompt...">${esc(r.text||'')}</textarea>
      <input class="p-count" type="number" min="1" max="99" step="1" value="${Math.max(1, Number(r.count)||1)}" />
      <select class="p-mode"><option value="ask" ${r.mode==='code'?'':'selected'}>Ask</option><option value="code" ${r.mode==='code'?'selected':''}>Code</option></select>
      <label class="p-inf"><input type="checkbox" ${r.infinite?'checked':''} />∞</label>
      <button class="p-del" title="Delete">✕</button>
    </li>`;
    return `<!doctype html>
    <html><head><meta charset="utf-8" />
    <style>
      :root{--fg:var(--vscode-foreground);--bg:var(--vscode-editor-background);--muted:rgba(255,255,255,.65)}
      body{font-family: var(--vscode-font-family);padding:${isPanel?4:8}px;color:var(--fg);background:var(--bg)}
      input,select,textarea,button{font:inherit}
      .row{display:grid;grid-template-columns:1fr 70px 80px 40px 30px;gap:6px;align-items:start;margin:6px 0}
      .p-text{width:100%;resize:vertical}
      .bar{display:flex;gap:6px;align-items:center;margin-bottom:${isPanel?6:8}px;flex-wrap:${isPanel?'wrap':'nowrap'}}
      .grid{display:grid;grid-template-columns:${isPanel?'1fr 1fr':'1fr auto auto auto'};gap:8px}
      .timeline{border-top:1px solid rgba(255,255,255,.1);margin-top:8px;padding-top:8px;max-height:240px;overflow:auto}
      .muted{opacity:.8}
      .badge{display:inline-block;padding:2px 6px;border-radius:999px;border:1px solid rgba(255,255,255,.2);font-size:11px}
      ul{list-style:none;padding:0;margin:0}
      .alist{max-height:220px;overflow:auto;border:1px solid rgba(255,255,255,.1);border-radius:6px;margin:6px 0}
      .alist li{padding:6px 8px;cursor:pointer;border-bottom:1px solid rgba(255,255,255,.06);display:flex;flex-direction:column;gap:2px}
      .alist li:hover{background:rgba(255,255,255,.06)}
      .alist li.active{background:rgba(110,168,255,.15);border-left:2px solid rgba(110,168,255,.85)}
      .alist li .a-name{font-weight:500}
      .alist li .a-meta{font-size:11px;opacity:.8;display:flex;gap:4px;flex-wrap:wrap}
      .alist li .a-meta .badge{border-color:rgba(255,255,255,.25)}
      .alist li.empty{text-align:center;font-size:11px;opacity:.7;cursor:default}
      .mode-box{display:flex;gap:8px;align-items:center}
      .warn{font-size:12px;opacity:.9;color:#d19a66;margin-left:auto}
      .apiWarn{font-size:12px;opacity:.9;color:#d19a66;margin:4px 0}
      .tl .cnt{margin-left:6px;opacity:.85}
      .tl .time{float:right;opacity:.6;font-size:11px}
    </style></head>
    <body>
      <div class="bar">
        <div class="mode-box">
          <label>Mode</label>
          <select class="mode">
            <option value="live" ${state.mode==='live'?'selected':''}>Live (Cursor)</option>
            <option value="api" ${state.mode==='api'?'selected':''}>Background (API)</option>
          </select>
        </div>
        ${isCursor?'' : '<div class="warn">Live mode requires Cursor app</div>'}
      </div>
      <div class="bar apibar">
        <input class="apiKey" type="password" placeholder="Cursor API Key" value="${esc(state.apiKey||'')}" />
        <input class="repo" placeholder="Repository URL" value="${esc(state.repository||'')}" />
        <input class="ref" placeholder="main" value="${esc(state.ref||'main')}" />
        <select class="model"><option value="">Auto</option><option value="gpt-5-high">gpt-5-high</option><option value="gpt-5-medium">gpt-5-medium</option></select>
      </div>
      <div class="apiWarn" style="display:none">Enter your Cursor API key to enable API actions.</div>
      <div class="bar livebar" style="display:none">
        <button class="liveEdit">Apply Edit at Cursor</button>
        <button class="liveTerm">Open Terminal</button>
        <span class="muted" style="margin-left:auto">Live mode: workspace actions</span>
      </div>
      <div class="bar">
        <input class="agent" placeholder="Agent ID" value="${esc(state.agentId||'')}" />
        <label><input class="createNew" type="checkbox" ${state.createNew?'checked':''}/>Create new</label>
        <button class="listAgents">List agents</button>
        <button class="updateCtx">Ctx</button>
        <button class="openAI" title="Open Cursor AI">Open AI</button>
      </div>
      <div class="agentsBox" style="display:block">
        <div class="muted">Agents</div>
        <input class="afilter" placeholder="Filter by name/id" style="width:100%;margin:6px 0" />
        <ul class="alist"></ul>
      </div>
      <div class="bar">
        <textarea class="ctx" rows="2" placeholder="Global context (instructions)">${esc(state.globalPrefix||'')}</textarea>
      </div>
      <div class="grid">
        <div>
          <div class="muted">Prompts</div>
          <ul class="plist">${(state.prompts||[]).map(row).join('')}</ul>
          <button class="add">Add prompt</button>
        </div>
        <div>
          <div class="muted">Actions</div>
          <button class="start">Start</button>
          <button class="stop">Stop</button>
        </div>
        <div class="muted">Status: <span class="status">Idle</span></div>
        <div class="muted">Agent: <span class="agentName"></span></div>
      </div>
      <div class="timeline">
        <div class="muted">Activity</div>
        <ul class="tl"></ul>
      </div>
      <script>
        const vscode = acquireVsCodeApi();
        const qs = (s)=>document.querySelector(s);
        const qsa = (s)=>Array.from(document.querySelectorAll(s));
        function stateFromDom(){
          return {
            mode: qs('.mode')?qs('.mode').value:'api',
            apiKey: qs('.apiKey').value.trim(),
            repository: qs('.repo').value.trim(),
            ref: qs('.ref').value.trim()||'main',
            model: qs('.model').value,
            agentId: qs('.agent').value.trim(),
            createNew: qs('.createNew').checked,
            globalPrefix: qs('.ctx').value,
            prompts: qsa('.plist .row').map(li=>({
              text: li.querySelector('.p-text').value.trim(),
              count: Math.max(1, parseInt(li.querySelector('.p-count').value||'1',10)),
              infinite: li.querySelector('.p-inf input').checked,
              mode: li.querySelector('.p-mode').value==='code'?'code':'ask'
            })).filter(r=>r.text)
          };
        }
        function post(type,payload){ vscode.postMessage({type,payload}); }
        function bind(){
          function applyMode(){
            const m = qs('.mode')?qs('.mode').value:'api';
            const apiOn = m!=='live';
            const apibar = qs('.apibar'); if(apibar) apibar.style.display = apiOn?'':'none';
            const livebar = qs('.livebar'); if(livebar) livebar.style.display = apiOn?'none':'';
            updateApiUi();
          }
          function updateApiUi(){
            const m = qs('.mode')?qs('.mode').value:'api';
            const needKey = m==='api';
            const hasKey = (qs('.apiKey') && qs('.apiKey').value.trim().length>0);
            const gate = needKey && !hasKey;
            const dis = (el)=>{ if(!el) return; el.classList.toggle('disabled', !!gate); el.disabled = !!gate; };
            dis(qs('.listAgents'));
            dis(qs('.updateCtx'));
            dis(qs('.start'));
            const warn = qs('.apiWarn'); if(warn) warn.style.display = gate?'':'none';
          }
          applyMode();
          if(qs('.mode')) qs('.mode').onchange=()=>{ applyMode(); post('save', stateFromDom()); };
          if(qs('.apiKey')) qs('.apiKey').addEventListener('input', ()=> updateApiUi());
          const liveE = qs('.liveEdit'); if(liveE) liveE.onclick=()=>post('live.applyEdit');
          const liveT = qs('.liveTerm'); if(liveT) liveT.onclick=()=>post('live.openTerminal');
          qs('.add').onclick=()=>{ post('addPrompt'); };
          qs('.start').onclick=()=>{ post('start', stateFromDom()); };
          qs('.stop').onclick=()=>{ post('stop'); };
          qs('.listAgents').onclick=()=>{ post('listAgents', stateFromDom()); };
          // inject Load more button into agents box
          (function(){
            const box=document.querySelector('.agentsBox');
            if(!box) return;
            let btn=box.querySelector('.loadMore'); if(!btn){ btn=document.createElement('button'); btn.className='loadMore'; btn.textContent='Load more'; btn.style.marginTop='6px'; box.appendChild(btn);} 
            btn.onclick=()=>{ post('listAgentsNext', stateFromDom()); };
          })();
          qs('.updateCtx').onclick=()=>{ post('updateCtx', stateFromDom()); };
          const openBtn = qs('.openAI'); if(openBtn) openBtn.onclick=()=>post('openCursorAI');
          document.addEventListener('click',(e)=>{
            const del = e.target.closest('.p-del');
            if(del){ const i = parseInt(del.closest('.row').dataset.i,10); post('delPrompt',{i}); }
          });
          document.addEventListener('change',()=>post('save', stateFromDom()));
          document.addEventListener('input',()=>post('save', stateFromDom()));
        }
        bind();
        let agentsCache = [];
        function renderAgents(items){
          const list=qs('.alist'); if(!list) return;
          const q=(qs('.afilter')?.value||'').trim().toLowerCase();
          list.innerHTML='';
          const selected = (qs('.agent')?.value || '').trim().toLowerCase();
          const repoTail = (full)=>{
            if(!full) return '';
            const parts = String(full).split('/').filter(Boolean);
            if(parts.length>=2) return parts[parts.length-2] + '/' + parts[parts.length-1];
            return parts.length?parts[parts.length-1]:String(full);
          };
          let rendered = 0;
          items.filter(a=>{
            if(!q) return true; const n=(a.name||'').toLowerCase(); const i=(a.id||'').toLowerCase(); const repo=(a.project||'').toLowerCase();
            return n.includes(q)||i.includes(q)||repo.includes(q);
          }).forEach(a=>{
            const li=document.createElement('li');
            li.dataset.id = a.id || '';
            const name = a.name || a.id || '';
            const status = a.status || '';
            const project = a.project || '';
            const model = a.model || '';
            const metaBits = [];
            if(status) metaBits.push('<span class="badge">' + status + '</span>');
            if(project) metaBits.push('<span class="badge">' + repoTail(project) + '</span>');
            if(model) metaBits.push('<span class="badge">' + model + '</span>');
            const metaMarkup = metaBits.length ? '<div class="a-meta">' + metaBits.join('') + '</div>' : '';
            li.innerHTML = '<div class="a-name">' + name + '</div>' + metaMarkup;
            li.onclick=()=>{
              qsa('.alist li').forEach(x=>x.classList.remove('active'));
              li.classList.add('active');
              const input = qs('.agent'); if(input) input.value = a.id||'';
              vscode.postMessage({ type:'save', payload: stateFromDom() });
            };
            if(selected && (String(a.id||'').toLowerCase()===selected)){ li.classList.add('active'); }
            list.appendChild(li);
            rendered++;
          });
          if(!rendered){
            const empty=document.createElement('li');
            empty.className='empty';
            empty.textContent = q ? 'No agents match this filter.' : 'No agents loaded.';
            list.appendChild(empty);
          }
        }
        function bindFilter(){ const f=qs('.afilter'); if(f){ f.oninput=()=>renderAgents(agentsCache);} }
        window.addEventListener('message', (ev)=>{
          const {type,payload}=ev.data||{};
          if(type==='appendTl'){
            const tl=qs('.tl');
            const last=tl && tl.lastElementChild;
            const now=new Date().toLocaleTimeString();
            if(last && (last.getAttribute('data-text')===String(payload))){
              let cnt = last.querySelector('.cnt');
              let n = parseInt((cnt && cnt.getAttribute('data-n'))||'1',10);
              if(!cnt){ cnt=document.createElement('span'); cnt.className='cnt'; cnt.setAttribute('data-n','1'); last.appendChild(cnt); }
              cnt.setAttribute('data-n', String(n+1)); cnt.textContent = '×' + (n+1);
              let t = last.querySelector('.time'); if(!t){ t=document.createElement('span'); t.className='time'; last.appendChild(t); }
              t.textContent = now;
            } else {
              const li=document.createElement('li');
              li.setAttribute('data-text', String(payload));
              li.textContent=payload;
              const t=document.createElement('span'); t.className='time'; t.textContent=now; li.appendChild(t);
              tl.appendChild(li);
            }
            tl.scrollTop=tl.scrollHeight;
          } else if(type==='status'){
            qs('.status').textContent=payload;
          } else if(type==='agentName'){
            qs('.agentName').textContent=payload||'';
          } else if(type==='agents'){
            const payloadItems = (payload && payload.items) ? payload.items : (payload||[]);
            agentsCache = payloadItems.slice();
            bindFilter();
            renderAgents(agentsCache);
            const moreBtn = document.querySelector('.loadMore'); if(moreBtn) moreBtn.style.display = (payload && payload.nextCursor) ? '' : 'none';
          } else if(type==='appendAgents'){
            const payloadItems = (payload && payload.items) ? payload.items : [];
            agentsCache = agentsCache.concat(payloadItems);
            renderAgents(agentsCache);
            const moreBtn = document.querySelector('.loadMore'); if(moreBtn) moreBtn.style.display = (payload && payload.nextCursor) ? '' : 'none';
          } else if(type==='fullState'){
            // Re-render full UI
            document.body.innerHTML = '${this.renderHtml({}).replace(/`/g,'\`').replace(/\\/g,'\\\\')}'.replace('</body></html>','');
          }
        });
      </script>
    </body></html>`;
  }

  log(s){ this.post('appendTl', s); }
  setStatus(s){
    this.post('status', s);
    if (this.statusItem) {
      const lower = String(s||'').toLowerCase();
      const running = /running|waiting/.test(lower);
      const label = s || (running ? 'Running' : 'Idle');
      this.statusItem.text = running ? `$(sync~spin) CursorAuto: ${label}` : `$(rocket) CursorAuto: ${label}`;
      this.statusItem.command = running ? 'cursorauto.stop' : 'cursorauto.reveal';
      this.statusItem.show();
    }
  }
  repoTail(full){
    if(!full) return '';
    const parts = String(full).split('/').filter(Boolean);
    if(parts.length>=2) return `${parts[parts.length-2]}/${parts[parts.length-1]}`;
    return parts.length ? parts[parts.length-1] : String(full);
  }

  setAgentName(name, meta = {}){
    const candidate = typeof name === 'string' ? name : '';
    const project = typeof meta.project === 'string' ? meta.project : (typeof meta === 'string' ? meta : '');
    const status = typeof meta.status === 'string' ? meta.status : '';
    const model = typeof meta.model === 'string' ? meta.model : '';
    this.lastAgentName = candidate || '';
    if(project) this.lastAgentProject = project;
    if(status) this.lastAgentStatus = status;
    if(meta && typeof meta.id === 'string'){ this.agentMeta.set(meta.id, { ...(this.agentMeta.get(meta.id) || {}), ...meta, name: candidate || meta.name || '', project, status, model }); }
    const base = candidate || (typeof meta.id === 'string' ? meta.id : '');
    const label = project ? `${base} [${this.repoTail(project)}]` : base;
    this.post('agentName', label);
  }

  formatAgentLabel(agentId){
    const id = (agentId || '').trim();
    const meta = this.agentMeta.get(id) || {};
    const name = meta.name || this.lastAgentName || id;
    const project = meta.project || this.lastAgentProject || '';
    const status = meta.status || this.lastAgentStatus || '';
    const model = meta.model || '';
    const tail = this.repoTail(project);
    const label = tail ? `${name} [${tail}]` : name;
    return { id, name, project, status, model, tail, label };
  }

  applyAgentSelection(agentId){
    const id = (agentId || '').trim();
    if(!id){
      this.lastAgentName = '';
      this.lastAgentProject = '';
      this.lastAgentStatus = '';
      this.post('agentName', '');
      return;
    }
    const meta = this.formatAgentLabel(id);
    this.lastAgentName = meta.name || id;
    this.lastAgentProject = meta.project || '';
    this.lastAgentStatus = meta.status || '';
    this.post('agentName', meta.label || id);
  }

  async onMessage(msg){
    const type = msg?.type; const p = msg?.payload;
    const st = this.getState();
    if(type==='test') {
      console.log('Test message received:', p);
      this.post('test-response', 'Message received successfully!');
      return;
    }
    if(type==='save') {
      const prev = this.lastState?.agentId || '';
      this.setState(p);
      const next = this.lastState?.agentId || '';
      if(prev !== next){
        this.applyAgentSelection(next);
      }
      return;
    }
    if(type==='addPrompt') {
      st.prompts.push({ text:'', count:1, infinite:false, mode:'ask' });
      this.setState(st); this.view.webview.html = this.renderHtml(st); return;
    }
    if(type==='delPrompt') {
      const i = p?.i|0; st.prompts.splice(i,1); if(st.prompts.length===0) st.prompts.push({text:'',count:1,infinite:false,mode:'ask'});
      this.setState(st); this.view.webview.html = this.renderHtml(st); return;
    }
    if(type==='listAgents'){
      try{
        this.log('Loading agents…');
        const token = p.apiKey; if(!token) throw new Error('Missing API key');
        const data = await cursorApi('/v0/agents?limit=50',{token});
        const items = Array.isArray(data?.agents) ? data.agents : (Array.isArray(data) ? data : []);
        this.agentsCursor = data?.nextCursor || null;
        const normalized = items.map(a=>({
          id: String(a?.id||''),
          name: a?.name || '',
          status: a?.status || '',
          project: a?.source?.repository || '',
          model: a?.model || a?.target?.model || ''
        }));
        this.agentMeta.clear();
        for(const entry of normalized){ this.agentMeta.set(entry.id, entry); }
        this.applyAgentSelection((this.lastState?.agentId)||'');
        this.log(`Agents loaded (${normalized.length})`);
        this.post('agents', { items: normalized, nextCursor: this.agentsCursor });
      }catch(e){ this.log(`Failed to list agents: ${e.message||String(e)}`); }
      return;
    }
    if(type==='listAgentsNext'){
      try{
        if(!this.agentsCursor){ this.log('No more agents to load'); return; }
        const token = (p&&p.apiKey) || (this.getState().apiKey); if(!token) throw new Error('Missing API key');
        const data = await cursorApi(`/v0/agents?limit=50&cursor=${encodeURIComponent(this.agentsCursor)}`,{token});
        const items = Array.isArray(data?.agents) ? data.agents : (Array.isArray(data) ? data : []);
        this.agentsCursor = data?.nextCursor || null;
        const normalized = items.map(a=>({
          id: String(a?.id||''),
          name: a?.name || '',
          status: a?.status || '',
          project: a?.source?.repository || '',
          model: a?.model || a?.target?.model || ''
        }));
        for(const entry of normalized){ this.agentMeta.set(entry.id, entry); }
        if(normalized.length){ this.applyAgentSelection((this.lastState?.agentId)||''); }
        this.log(`More agents loaded (${normalized.length})`);
        this.post('appendAgents', { items: normalized, nextCursor: this.agentsCursor });
      }catch(e){ this.log(`Failed to list agents: ${e.message||String(e)}`); }
      return;
    }
    if(type==='updateCtx'){
      try{
        const token = p.apiKey; if(!token) throw new Error('Missing API key');
        if(!p.agentId) throw new Error('Select an agent first');
        await cursorApi(`/v0/agents/${p.agentId}`, { method:'PATCH', token, body:{ instructions: p.globalPrefix||'' } });
        this.log('Agent context updated');
      }catch(e){ this.log(`Context update failed: ${e.message||String(e)}`); }
      return;
    }
    if(type==='live.applyEdit'){
      try{
        const editor = vscode.window.activeTextEditor;
        if(!editor){ this.log('No active editor to apply edit.'); return; }
        const pos = editor.selection.active;
        const edit = new vscode.WorkspaceEdit();
        edit.insert(editor.document.uri, pos, '\n/* CursorAuto Live Edit */\n');
        const ok = await vscode.workspace.applyEdit(edit);
        this.log(ok?'Edit applied':'Edit failed');
      }catch(e){ this.log(`Edit error: ${e.message||String(e)}`); }
      return;
    }
    if(type==='live.openTerminal'){
      try{
        const term = vscode.window.createTerminal({ name: 'CursorAuto' });
        term.show(true);
        term.sendText('echo "CursorAuto Live Mode Terminal"');
        this.log('Terminal opened');
      }catch(e){ this.log(`Terminal error: ${e.message||String(e)}`); }
      return;
    }
    if(type==='openCursorAI'){
      try{
        const cmds = await vscode.commands.getCommands(true);
        const id = cmds.find(c => c.startsWith('aichat.') && /open|sidebar/i.test(c)) || 'aichat.opensidebar';
        await vscode.commands.executeCommand(id);
      }catch(e){ this.log('Cursor AI command not available.'); }
      return;
    }
    if(type==='start'){
      if(this.running) return; this.running = true; this.setStatus('Running');
      this.abortController = new AbortController();
      const ctrl = this.abortController;
      (async ()=>{
        try{
          if((p.mode||'api')==='live'){
            this.log('Live mode is not supported by the VS Code API. Please use Background (API) mode.');
            throw new Error('Live mode unsupported');
          }
          const token = p.apiKey; if(!token) throw new Error('Missing API key');
          let agentId = (p.agentId||'').trim();
          if(p.createNew){
            this.log('Creating agent…');
            const base = { name: `CursorAuto – ${new Date().toLocaleString()}`, source: p.repository ? { repository: p.repository, ref: p.ref||'main' } : undefined, model: p.model||undefined };
            const first = (p.prompts||[]).find(r=>r&&r.text);
            if(!first) throw new Error('Add at least one prompt');
            const body = { ...base, instructions: p.globalPrefix||'', prompt: { text: `Indication for the next action : ${first.text}` } };
            const created = await cursorApi('/v0/agents',{ method:'POST', token, body });
            agentId = String(created?.id||'');
            const meta = {
              id: agentId,
              name: created?.name || agentId,
              project: created?.source?.repository || base?.source?.repository || '',
              status: created?.status || 'CREATING',
              model: (()=>{
                const raw = created?.model || created?.target?.model;
                if(!raw) return '';
                if(typeof raw === 'string') return raw;
                if(typeof raw === 'object' && raw !== null){ return raw.name || raw.slug || ''; }
                return '';
              })()
            };
            this.agentMeta.set(agentId, meta);
            this.setAgentName(meta.name, meta);
            this.log(`Agent created → ${agentId}`);
          } else {
            // Sync instructions
            if(agentId){
              try{
                const detail = await cursorApi(`/v0/agents/${agentId}`, { token });
                const current = String(detail?.instructions||'');
                if((p.globalPrefix||'')!==current){
                  await cursorApi(`/v0/agents/${agentId}`, { method:'PATCH', token, body:{ instructions: p.globalPrefix||'' } });
                  this.log('Agent context updated');
                }
                const meta = {
                  id: agentId,
                  name: detail?.name || agentId,
                  project: detail?.source?.repository || '',
                  status: detail?.status || '',
                  model: (()=>{
                    const raw = detail?.model || detail?.target?.model;
                    if(!raw) return '';
                    if(typeof raw === 'string') return raw;
                    if(typeof raw === 'object' && raw !== null){ return raw.name || raw.slug || ''; }
                    return '';
                  })()
                };
                this.agentMeta.set(agentId, { ...(this.agentMeta.get(agentId)||{}), ...meta });
                this.setAgentName(meta.name, meta);
              }catch{}
            }
          }
          if(!agentId) throw new Error('No agent available');
          // Build schedule
          const schedule = [];
          for(const r of (p.prompts||[])){
            if(!r||!r.text) continue; schedule.push({ text:r.text, mode:(r.mode==='code'?'code':'ask'), infinite:!!r.infinite, remaining: r.infinite?Infinity:Math.max(1, Number(r.count)||1) });
          }
          if(!schedule.length) throw new Error('Add at least one prompt');
          this.log('Start sequence');
          const hasActive = ()=> schedule.some(s=>s.infinite || s.remaining>0);
          let idx=0, i=0; let skipFirstOnce = !!p.createNew && (p.prompts||[]).find(r=>r&&r.text)?.text || '';
          const totalPrompts = schedule.length;
          let promptIndex = 0;
          while(!ctrl.signal.aborted && hasActive()){
            // pick next
            let picked=null; for(let k=0;k<schedule.length;k++){ const j=(idx+k)%schedule.length; const c=schedule[j]; if(c && (c.infinite||c.remaining>0)){ picked={entry:c,pos:j}; break;} }
            if(!picked) break; idx=(picked.pos+1)%schedule.length;
            if(skipFirstOnce && picked.entry.text.trim()===String(skipFirstOnce).trim()){ skipFirstOnce=''; continue; }
            const displayIndex = promptIndex + 1;
            this.setStatus('Running');
            this.log(`Start prompt ${Math.min(displayIndex, totalPrompts)} of ${totalPrompts}`);
            await this.sendOne(token, agentId, picked.entry.text, picked.entry.mode);
            if(!picked.entry.infinite && picked.entry.remaining!==Infinity){ picked.entry.remaining=Math.max(0,(picked.entry.remaining||0)-1); }
            i+=1;
            promptIndex+=1;
            if(!ctrl.signal.aborted){
              const anyInf = schedule.some(s=>s.infinite);
              const finiteSum = schedule.filter(s=>!s.infinite).reduce((sum, s)=> sum + Math.max(0, s.remaining||0), 0);
              const runsLeft = anyInf ? (finiteSum>0 ? `∞ + ${finiteSum}` : '∞') : String(finiteSum);
              this.log(`Remaining runs: ${runsLeft}`);
              if(hasActive()) this.setStatus('Running');
            }
          }
          if(ctrl.signal.aborted){
            this.log('Sequence aborted');
            this.setStatus('Stopped');
          } else {
            this.log('Sequence finished');
            this.setStatus('Finished');
          }
        }catch(e){ this.log(`Error: ${e.message||String(e)}`); this.setStatus('Error'); }
        finally{ this.running=false; this.abortController=null; }
      })();
      return;
    }
    if(type==='stop'){
      try{ this.abortController?.abort(); this.log('Stop requested'); this.setStatus('Stopped'); this.running=false; }catch{}
      return;
    }
  }

  async sendOne(token, agentId, promptText, mode){
    const finalText = `Indication for the next action : ${promptText}`;
    const label = mode==='code'?'Code':'Ask';
    const agentInfo = this.formatAgentLabel(agentId);
    const display = agentInfo.label || agentId;
    const signal = this.abortController?.signal;
    this.log(`Sending follow-up → ${display} (${label})`);
    try{
      if(mode==='code'){
        await cursorApi(`/v0/agents/${agentId}/followup`, { method:'POST', token, body:{ prompt:{ text: finalText } } });
      } else {
        await cursorApi(`/v0/agents/${agentId}/followup`, { method:'POST', token, body:{ message: finalText } });
      }
    }catch(e){
      // fallback
      if(mode==='code'){
        await cursorApi(`/v0/agents/${agentId}/followup`, { method:'POST', token, body:{ message: finalText } });
      } else {
        await cursorApi(`/v0/agents/${agentId}/followup`, { method:'POST', token, body:{ prompt:{ text: finalText } } });
      }
    }
    this.log(`Follow-up sent → ${display} (${label})`);
    this.setStatus('Waiting');
    this.log('Waiting for agent to finish…');
    // Poll for completion
    const start=Date.now(); const hard=20*60*1000; let last='';
    while(Date.now()-start<hard){
      if(signal?.aborted) return;
      const detail = await cursorApi(`/v0/agents/${agentId}`, { token });
      const st = String(detail?.status||'');
      if(st!==last){
        const meta = {
          id: agentId,
          name: detail?.name || agentInfo.name || agentId,
          project: detail?.source?.repository || agentInfo.project || '',
          status: st,
          model: (()=>{
            const raw = detail?.model || detail?.target?.model;
            if(!raw) return agentInfo.model || '';
            if(typeof raw === 'string') return raw;
            if(typeof raw === 'object' && raw !== null){ return raw.name || raw.slug || ''; }
            return agentInfo.model || '';
          })()
        };
        this.agentMeta.set(agentId, { ...(this.agentMeta.get(agentId)||{}), ...meta });
        this.lastAgentStatus = st;
        this.lastAgentProject = meta.project || this.lastAgentProject;
        this.lastAgentName = meta.name || this.lastAgentName;
        this.log(`Agent status: ${st}`);
        last=st;
      }
      if(!/CREATING|RUNNING|QUEUED/i.test(st)) break;
      await new Promise(r=>setTimeout(r, 10000));
    }
    if(signal?.aborted) return;
    this.setStatus('Running');
    this.log('Proceeding to next prompt…');
  }
}

/** @param {vscode.ExtensionContext} context */
function activate(context) {
  const statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusItem.text = '$(rocket) CursorAuto: Idle';
  statusItem.command = 'cursorauto.reveal';
  statusItem.show();

  const isCursor = ((vscode.env.appName||'').toLowerCase().includes('cursor'));
  const providerSidebar = new CursorAutoViewProvider(context, statusItem, { isPanel:false, isCursor });
  const providerPanel = new CursorAutoViewProvider(context, statusItem, { isPanel:true, isCursor });
  const providers = [providerSidebar, providerPanel];
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('cursorauto.sidebar', providerSidebar, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerWebviewViewProvider('cursorauto.panel', providerPanel, { webviewOptions: { retainContextWhenHidden: true } })
  );

  // Reveal preferred location at activation
  try {
    const preferred = vscode.workspace.getConfiguration('cursorauto').get('preferredViewLocation', 'sidebar');
    if (preferred === 'panel') {
      vscode.commands.executeCommand('workbench.panel.cursorauto-bottom');
    } else {
      vscode.commands.executeCommand('workbench.view.extension.cursorauto');
    }
  } catch {}
  context.subscriptions.push(
    vscode.commands.registerCommand('cursorauto.start', () => {
      providers.forEach((provider) => {
        try { provider.onMessage({ type: 'start', payload: provider.getState() }); } catch {}
      });
    }),
    vscode.commands.registerCommand('cursorauto.stop', () => {
      providers.forEach((provider) => {
        try { provider.onMessage({ type: 'stop' }); } catch {}
      });
    }),
    vscode.commands.registerCommand('cursorauto.reveal', async () => {
      try { await vscode.commands.executeCommand('workbench.view.extension.cursorauto'); } catch {}
      try { await vscode.commands.executeCommand('workbench.panel.cursorauto-bottom'); } catch {}
    }),
    vscode.commands.registerCommand('cursorauto.switchLayout', async () => {
      try {
        const cfg = vscode.workspace.getConfiguration();
        const cur = cfg.get('cursorauto.layout', 'sidebar');
        const next = cur === 'sidebar' ? 'panel' : (cur === 'panel' ? 'both' : 'sidebar');
        await cfg.update('cursorauto.layout', next, vscode.ConfigurationTarget.Global);
        vscode.window.showInformationMessage(`CursorAuto layout → ${next}`);
      } catch (e) { console.error(e); }
    }),
    vscode.commands.registerCommand('cursorauto.openCursorAI', async () => {
      try {
        const cmds = await vscode.commands.getCommands(true);
        const id = cmds.find(c => c.startsWith('aichat.') && /open|sidebar/i.test(c)) || 'aichat.opensidebar';
        await vscode.commands.executeCommand(id);
      } catch {
        vscode.window.showInformationMessage('Cursor AI command not available in this environment.');
      }
    })
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
