var d=require("vscode");async function b(A,{method:o="GET",body:t,token:s,signal:l}={}){let e=`https://api.cursor.com${A}`,a={"Content-Type":"application/json"};s&&(a.Authorization=`Bearer ${s}`);let n=0,r=4,c;for(;n<r;)try{let u=await fetch(e,{method:o,headers:a,body:t?JSON.stringify(t):void 0,signal:l});if(!u.ok){let f="";try{f=await u.text()}catch{}let g=new Error(`${o} ${A} \u2192 ${u.status} ${u.statusText} ${f}`);throw g.status=u.status,u.status===429||u.status>=500&&u.status<600,g}let w=u.headers.get("content-type")||"";return/json/i.test(w)?u.json():u.text()}catch(u){c=u;let w=u?.status||0;if(w===429||w>=500&&w<600){let f=Math.min(1e4,500*Math.pow(2,n))+Math.floor(Math.random()*200);await new Promise(g=>setTimeout(g,f)),n++;continue}throw u}throw c||new Error("API request failed")}var C=class{constructor(o,t,s={}){this.context=o,this.view=null,this.running=!1,this.abortController=null,this.statusItem=t,this.opts=s,this.agentsCursor=null,this.agentMeta=new Map,this.lastAgentName="",this.lastAgentProject="",this.lastAgentStatus="",this.lastState=null}getState(){return this.lastState||(this.lastState=this.context.globalState.get("cursorauto.state")||{mode:"api",apiKey:"",repository:"",ref:"main",model:"",globalPrefix:"",agentId:"",createNew:!1,prompts:[{text:"",count:1,infinite:!1,mode:"ask"}]}),this.lastState}setState(o){let t={...o};Array.isArray(t.prompts)||(t.prompts=[{text:"",count:1,infinite:!1,mode:"ask"}]),this.lastState=t,this.context.globalState.update("cursorauto.state",t),this.applyAgentSelection(t.agentId||"")}resolveWebviewView(o){this.view=o,o.webview.options={enableScripts:!0},o.webview.onDidReceiveMessage(t=>this.onMessage(t)),o.webview.html=`<!DOCTYPE html>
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
    <p>\u2705 Extension loaded successfully!</p>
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
</html>`}post(o,t){try{this.view?.webview.postMessage({type:o,payload:t})}catch{}}renderHtml(o){let t=a=>String(a||"").replace(/[&<>"']/g,n=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"})[n]),s=!!this.opts?.isPanel,l=!!this.opts?.isCursor,e=(a,n)=>`<li class="row" data-i="${n}">
      <textarea class="p-text" rows="1" placeholder="Enter a prompt...">${t(a.text||"")}</textarea>
      <input class="p-count" type="number" min="1" max="99" step="1" value="${Math.max(1,Number(a.count)||1)}" />
      <select class="p-mode"><option value="ask" ${a.mode==="code"?"":"selected"}>Ask</option><option value="code" ${a.mode==="code"?"selected":""}>Code</option></select>
      <label class="p-inf"><input type="checkbox" ${a.infinite?"checked":""} />\u221E</label>
      <button class="p-del" title="Delete">\u2715</button>
    </li>`;return`<!doctype html>
    <html><head><meta charset="utf-8" />
    <style>
      :root{--fg:var(--vscode-foreground);--bg:var(--vscode-editor-background);--muted:rgba(255,255,255,.65)}
      body{font-family: var(--vscode-font-family);padding:${s?4:8}px;color:var(--fg);background:var(--bg)}
      input,select,textarea,button{font:inherit}
      .row{display:grid;grid-template-columns:1fr 70px 80px 40px 30px;gap:6px;align-items:start;margin:6px 0}
      .p-text{width:100%;resize:vertical}
      .bar{display:flex;gap:6px;align-items:center;margin-bottom:${s?6:8}px;flex-wrap:${s?"wrap":"nowrap"}}
      .grid{display:grid;grid-template-columns:${s?"1fr 1fr":"1fr auto auto auto"};gap:8px}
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
            <option value="live" ${o.mode==="live"?"selected":""}>Live (Cursor)</option>
            <option value="api" ${o.mode==="api"?"selected":""}>Background (API)</option>
          </select>
        </div>
        ${l?"":'<div class="warn">Live mode requires Cursor app</div>'}
      </div>
      <div class="bar apibar">
        <input class="apiKey" type="password" placeholder="Cursor API Key" value="${t(o.apiKey||"")}" />
        <input class="repo" placeholder="Repository URL" value="${t(o.repository||"")}" />
        <input class="ref" placeholder="main" value="${t(o.ref||"main")}" />
        <select class="model"><option value="">Auto</option><option value="gpt-5-high">gpt-5-high</option><option value="gpt-5-medium">gpt-5-medium</option></select>
      </div>
      <div class="apiWarn" style="display:none">Enter your Cursor API key to enable API actions.</div>
      <div class="bar livebar" style="display:none">
        <button class="liveEdit">Apply Edit at Cursor</button>
        <button class="liveTerm">Open Terminal</button>
        <span class="muted" style="margin-left:auto">Live mode: workspace actions</span>
      </div>
      <div class="bar">
        <input class="agent" placeholder="Agent ID" value="${t(o.agentId||"")}" />
        <label><input class="createNew" type="checkbox" ${o.createNew?"checked":""}/>Create new</label>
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
        <textarea class="ctx" rows="2" placeholder="Global context (instructions)">${t(o.globalPrefix||"")}</textarea>
      </div>
      <div class="grid">
        <div>
          <div class="muted">Prompts</div>
          <ul class="plist">${(o.prompts||[]).map(e).join("")}</ul>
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
              cnt.setAttribute('data-n', String(n+1)); cnt.textContent = '\xD7' + (n+1);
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
            document.body.innerHTML = '${this.renderHtml({}).replace(/`/g,"`").replace(/\\/g,"\\\\")}'.replace('</body></html>','');
          }
        });
      </script>
    </body></html>`}log(o){this.post("appendTl",o)}setStatus(o){if(this.post("status",o),this.statusItem){let t=String(o||"").toLowerCase(),s=/running|waiting/.test(t),l=o||(s?"Running":"Idle");this.statusItem.text=s?`$(sync~spin) CursorAuto: ${l}`:`$(rocket) CursorAuto: ${l}`,this.statusItem.command=s?"cursorauto.stop":"cursorauto.reveal",this.statusItem.show()}}repoTail(o){if(!o)return"";let t=String(o).split("/").filter(Boolean);return t.length>=2?`${t[t.length-2]}/${t[t.length-1]}`:t.length?t[t.length-1]:String(o)}setAgentName(o,t={}){let s=typeof o=="string"?o:"",l=typeof t.project=="string"?t.project:typeof t=="string"?t:"",e=typeof t.status=="string"?t.status:"",a=typeof t.model=="string"?t.model:"";this.lastAgentName=s||"",l&&(this.lastAgentProject=l),e&&(this.lastAgentStatus=e),t&&typeof t.id=="string"&&this.agentMeta.set(t.id,{...this.agentMeta.get(t.id)||{},...t,name:s||t.name||"",project:l,status:e,model:a});let n=s||(typeof t.id=="string"?t.id:""),r=l?`${n} [${this.repoTail(l)}]`:n;this.post("agentName",r)}formatAgentLabel(o){let t=(o||"").trim(),s=this.agentMeta.get(t)||{},l=s.name||this.lastAgentName||t,e=s.project||this.lastAgentProject||"",a=s.status||this.lastAgentStatus||"",n=s.model||"",r=this.repoTail(e),c=r?`${l} [${r}]`:l;return{id:t,name:l,project:e,status:a,model:n,tail:r,label:c}}applyAgentSelection(o){let t=(o||"").trim();if(!t){this.lastAgentName="",this.lastAgentProject="",this.lastAgentStatus="",this.post("agentName","");return}let s=this.formatAgentLabel(t);this.lastAgentName=s.name||t,this.lastAgentProject=s.project||"",this.lastAgentStatus=s.status||"",this.post("agentName",s.label||t)}async onMessage(o){let t=o?.type,s=o?.payload,l=this.getState();if(t==="test"){console.log("Test message received:",s),this.post("test-response","Message received successfully!");return}if(t==="save"){let e=this.lastState?.agentId||"";this.setState(s);let a=this.lastState?.agentId||"";e!==a&&this.applyAgentSelection(a);return}if(t==="addPrompt"){l.prompts.push({text:"",count:1,infinite:!1,mode:"ask"}),this.setState(l),this.view.webview.html=this.renderHtml(l);return}if(t==="delPrompt"){let e=s?.i|0;l.prompts.splice(e,1),l.prompts.length===0&&l.prompts.push({text:"",count:1,infinite:!1,mode:"ask"}),this.setState(l),this.view.webview.html=this.renderHtml(l);return}if(t==="listAgents"){try{this.log("Loading agents\u2026");let e=s.apiKey;if(!e)throw new Error("Missing API key");let a=await b("/v0/agents?limit=50",{token:e}),n=Array.isArray(a?.agents)?a.agents:Array.isArray(a)?a:[];this.agentsCursor=a?.nextCursor||null;let r=n.map(c=>({id:String(c?.id||""),name:c?.name||"",status:c?.status||"",project:c?.source?.repository||"",model:c?.model||c?.target?.model||""}));this.agentMeta.clear();for(let c of r)this.agentMeta.set(c.id,c);this.applyAgentSelection(this.lastState?.agentId||""),this.log(`Agents loaded (${r.length})`),this.post("agents",{items:r,nextCursor:this.agentsCursor})}catch(e){this.log(`Failed to list agents: ${e.message||String(e)}`)}return}if(t==="listAgentsNext"){try{if(!this.agentsCursor){this.log("No more agents to load");return}let e=s&&s.apiKey||this.getState().apiKey;if(!e)throw new Error("Missing API key");let a=await b(`/v0/agents?limit=50&cursor=${encodeURIComponent(this.agentsCursor)}`,{token:e}),n=Array.isArray(a?.agents)?a.agents:Array.isArray(a)?a:[];this.agentsCursor=a?.nextCursor||null;let r=n.map(c=>({id:String(c?.id||""),name:c?.name||"",status:c?.status||"",project:c?.source?.repository||"",model:c?.model||c?.target?.model||""}));for(let c of r)this.agentMeta.set(c.id,c);r.length&&this.applyAgentSelection(this.lastState?.agentId||""),this.log(`More agents loaded (${r.length})`),this.post("appendAgents",{items:r,nextCursor:this.agentsCursor})}catch(e){this.log(`Failed to list agents: ${e.message||String(e)}`)}return}if(t==="updateCtx"){try{let e=s.apiKey;if(!e)throw new Error("Missing API key");if(!s.agentId)throw new Error("Select an agent first");await b(`/v0/agents/${s.agentId}`,{method:"PATCH",token:e,body:{instructions:s.globalPrefix||""}}),this.log("Agent context updated")}catch(e){this.log(`Context update failed: ${e.message||String(e)}`)}return}if(t==="live.applyEdit"){try{let e=d.window.activeTextEditor;if(!e){this.log("No active editor to apply edit.");return}let a=e.selection.active,n=new d.WorkspaceEdit;n.insert(e.document.uri,a,`
/* CursorAuto Live Edit */
`);let r=await d.workspace.applyEdit(n);this.log(r?"Edit applied":"Edit failed")}catch(e){this.log(`Edit error: ${e.message||String(e)}`)}return}if(t==="live.openTerminal"){try{let e=d.window.createTerminal({name:"CursorAuto"});e.show(!0),e.sendText('echo "CursorAuto Live Mode Terminal"'),this.log("Terminal opened")}catch(e){this.log(`Terminal error: ${e.message||String(e)}`)}return}if(t==="openCursorAI"){try{let a=(await d.commands.getCommands(!0)).find(n=>n.startsWith("aichat.")&&/open|sidebar/i.test(n))||"aichat.opensidebar";await d.commands.executeCommand(a)}catch{this.log("Cursor AI command not available.")}return}if(t==="start"){if(this.running)return;this.running=!0,this.setStatus("Running"),this.abortController=new AbortController;let e=this.abortController;(async()=>{try{if((s.mode||"api")==="live")throw this.log("Live mode is not supported by the VS Code API. Please use Background (API) mode."),new Error("Live mode unsupported");let a=s.apiKey;if(!a)throw new Error("Missing API key");let n=(s.agentId||"").trim();if(s.createNew){this.log("Creating agent\u2026");let i={name:`CursorAuto \u2013 ${new Date().toLocaleString()}`,source:s.repository?{repository:s.repository,ref:s.ref||"main"}:void 0,model:s.model||void 0},h=(s.prompts||[]).find(m=>m&&m.text);if(!h)throw new Error("Add at least one prompt");let y={...i,instructions:s.globalPrefix||"",prompt:{text:`Indication for the next action : ${h.text}`}},p=await b("/v0/agents",{method:"POST",token:a,body:y});n=String(p?.id||"");let v={id:n,name:p?.name||n,project:p?.source?.repository||i?.source?.repository||"",status:p?.status||"CREATING",model:(()=>{let m=p?.model||p?.target?.model;return m?typeof m=="string"?m:typeof m=="object"&&m!==null&&(m.name||m.slug)||"":""})()};this.agentMeta.set(n,v),this.setAgentName(v.name,v),this.log(`Agent created \u2192 ${n}`)}else if(n)try{let i=await b(`/v0/agents/${n}`,{token:a}),h=String(i?.instructions||"");(s.globalPrefix||"")!==h&&(await b(`/v0/agents/${n}`,{method:"PATCH",token:a,body:{instructions:s.globalPrefix||""}}),this.log("Agent context updated"));let y={id:n,name:i?.name||n,project:i?.source?.repository||"",status:i?.status||"",model:(()=>{let p=i?.model||i?.target?.model;return p?typeof p=="string"?p:typeof p=="object"&&p!==null&&(p.name||p.slug)||"":""})()};this.agentMeta.set(n,{...this.agentMeta.get(n)||{},...y}),this.setAgentName(y.name,y)}catch{}if(!n)throw new Error("No agent available");let r=[];for(let i of s.prompts||[])!i||!i.text||r.push({text:i.text,mode:i.mode==="code"?"code":"ask",infinite:!!i.infinite,remaining:i.infinite?1/0:Math.max(1,Number(i.count)||1)});if(!r.length)throw new Error("Add at least one prompt");this.log("Start sequence");let c=()=>r.some(i=>i.infinite||i.remaining>0),u=0,w=0,f=!!s.createNew&&(s.prompts||[]).find(i=>i&&i.text)?.text||"",g=r.length,x=0;for(;!e.signal.aborted&&c();){let i=null;for(let y=0;y<r.length;y++){let p=(u+y)%r.length,v=r[p];if(v&&(v.infinite||v.remaining>0)){i={entry:v,pos:p};break}}if(!i)break;if(u=(i.pos+1)%r.length,f&&i.entry.text.trim()===String(f).trim()){f="";continue}let h=x+1;if(this.setStatus("Running"),this.log(`Start prompt ${Math.min(h,g)} of ${g}`),await this.sendOne(a,n,i.entry.text,i.entry.mode),!i.entry.infinite&&i.entry.remaining!==1/0&&(i.entry.remaining=Math.max(0,(i.entry.remaining||0)-1)),w+=1,x+=1,!e.signal.aborted){let y=r.some(m=>m.infinite),p=r.filter(m=>!m.infinite).reduce((m,S)=>m+Math.max(0,S.remaining||0),0),v=y?p>0?`\u221E + ${p}`:"\u221E":String(p);this.log(`Remaining runs: ${v}`),c()&&this.setStatus("Running")}}e.signal.aborted?(this.log("Sequence aborted"),this.setStatus("Stopped")):(this.log("Sequence finished"),this.setStatus("Finished"))}catch(a){this.log(`Error: ${a.message||String(a)}`),this.setStatus("Error")}finally{this.running=!1,this.abortController=null}})();return}if(t==="stop"){try{this.abortController?.abort(),this.log("Stop requested"),this.setStatus("Stopped"),this.running=!1}catch{}return}}async sendOne(o,t,s,l){let e=`Indication for the next action : ${s}`,a=l==="code"?"Code":"Ask",n=this.formatAgentLabel(t),r=n.label||t,c=this.abortController?.signal;this.log(`Sending follow-up \u2192 ${r} (${a})`);try{l==="code"?await b(`/v0/agents/${t}/followup`,{method:"POST",token:o,body:{prompt:{text:e}}}):await b(`/v0/agents/${t}/followup`,{method:"POST",token:o,body:{message:e}})}catch{l==="code"?await b(`/v0/agents/${t}/followup`,{method:"POST",token:o,body:{message:e}}):await b(`/v0/agents/${t}/followup`,{method:"POST",token:o,body:{prompt:{text:e}}})}this.log(`Follow-up sent \u2192 ${r} (${a})`),this.setStatus("Waiting"),this.log("Waiting for agent to finish\u2026");let u=Date.now(),w=20*60*1e3,f="";for(;Date.now()-u<w;){if(c?.aborted)return;let g=await b(`/v0/agents/${t}`,{token:o}),x=String(g?.status||"");if(x!==f){let i={id:t,name:g?.name||n.name||t,project:g?.source?.repository||n.project||"",status:x,model:(()=>{let h=g?.model||g?.target?.model;return h?typeof h=="string"?h:typeof h=="object"&&h!==null?h.name||h.slug||"":n.model||"":n.model||""})()};this.agentMeta.set(t,{...this.agentMeta.get(t)||{},...i}),this.lastAgentStatus=x,this.lastAgentProject=i.project||this.lastAgentProject,this.lastAgentName=i.name||this.lastAgentName,this.log(`Agent status: ${x}`),f=x}if(!/CREATING|RUNNING|QUEUED/i.test(x))break;await new Promise(i=>setTimeout(i,1e4))}c?.aborted||(this.setStatus("Running"),this.log("Proceeding to next prompt\u2026"))}};function q(A){let o=d.window.createStatusBarItem(d.StatusBarAlignment.Left,100);o.text="$(rocket) CursorAuto: Idle",o.command="cursorauto.reveal",o.show();let t=(d.env.appName||"").toLowerCase().includes("cursor"),s=new C(A,o,{isPanel:!1,isCursor:t}),l=new C(A,o,{isPanel:!0,isCursor:t}),e=[s,l];A.subscriptions.push(d.window.registerWebviewViewProvider("cursorauto.sidebar",s,{webviewOptions:{retainContextWhenHidden:!0}}),d.window.registerWebviewViewProvider("cursorauto.panel",l,{webviewOptions:{retainContextWhenHidden:!0}}));try{d.workspace.getConfiguration("cursorauto").get("preferredViewLocation","sidebar")==="panel"?d.commands.executeCommand("workbench.panel.cursorauto-bottom"):d.commands.executeCommand("workbench.view.extension.cursorauto")}catch{}A.subscriptions.push(d.commands.registerCommand("cursorauto.start",()=>{e.forEach(a=>{try{a.onMessage({type:"start",payload:a.getState()})}catch{}})}),d.commands.registerCommand("cursorauto.stop",()=>{e.forEach(a=>{try{a.onMessage({type:"stop"})}catch{}})}),d.commands.registerCommand("cursorauto.reveal",async()=>{try{await d.commands.executeCommand("workbench.view.extension.cursorauto")}catch{}try{await d.commands.executeCommand("workbench.panel.cursorauto-bottom")}catch{}}),d.commands.registerCommand("cursorauto.switchLayout",async()=>{try{let a=d.workspace.getConfiguration(),n=a.get("cursorauto.layout","sidebar"),r=n==="sidebar"?"panel":n==="panel"?"both":"sidebar";await a.update("cursorauto.layout",r,d.ConfigurationTarget.Global),d.window.showInformationMessage(`CursorAuto layout \u2192 ${r}`)}catch(a){console.error(a)}}),d.commands.registerCommand("cursorauto.openCursorAI",async()=>{try{let n=(await d.commands.getCommands(!0)).find(r=>r.startsWith("aichat.")&&/open|sidebar/i.test(r))||"aichat.opensidebar";await d.commands.executeCommand(n)}catch{d.window.showInformationMessage("Cursor AI command not available in this environment.")}}))}function $(){}module.exports={activate:q,deactivate:$};
