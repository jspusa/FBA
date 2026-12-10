// Website sends a narrow request, never code, paths, files, Amazon IDs or charges.
import {actionIds as A,actions,receipt,countsText} from './actions.mjs';
const ID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const pending='請到本機助手核對本批並啟動。網頁只送出請求，尚未代你操作。';
export function chromeSiteTransport(extensionId) {
  if (typeof extensionId!=='string' || !/^[a-p]{32}$/.test(extensionId)) return null;
  return async function send(msg) {
    if (location.origin!=='https://jspusa.github.io' || !location.pathname.startsWith('/FBA/') || window.top!==window ||
        typeof globalThis.chrome?.runtime?.sendMessage!=='function') throw Error('unavailable');
    return new Promise((resolve,reject)=>{
      let timeout=setTimeout(()=>reject(Error('unknown')),4000);
      try { chrome.runtime.sendMessage(extensionId,msg,r=>{
        clearTimeout(timeout);if(chrome.runtime.lastError || !r) reject(Error('unavailable'));else resolve(r);
      }); } catch {clearTimeout(timeout);reject(Error('unavailable'));}
    });
  };
}
export function mountFbaStep3Panel(el,{transport=null,pollMs=1800}={}) {
  const root=el.attachShadow({mode:'open'}),t=document.createElement('template');
  t.innerHTML=`<style>:host{display:block;font:1rem/1.5 system-ui,sans-serif;color:#223348}.pane{padding:1rem 1.2rem;border:1px solid #a5b9cb;border-radius:12px;background:#fff}.tag{color:#385571;font-size:.85rem}.buttons{display:flex;flex-wrap:wrap;gap:.5rem}button{border:1px solid #245773;background:white;color:#1d4256;border-radius:6px;padding:.55rem .8rem;font:inherit;cursor:pointer}button:first-child:not(:disabled){background:#215776;color:white}button:disabled{cursor:not-allowed;background:#f1f3f5;color:#626e76;border-color:#c5cbd0}h2{font-size:1.25rem;margin:.25rem 0}.status{margin:.75rem 0}.totals{font-variant-numeric:tabular-nums;margin:.5rem 0}button:focus-visible{outline:3px solid #276c94;outline-offset:2px}</style>
  <section class="pane" aria-label="FBA 補貨工作台"><div class="tag">Chrome 與 Mac 本機助手</div><h2>補貨文件與交付</h2><p>前兩項從步驟 3 開始；後三項從已確認運費的原批次接手。助手不提交運費、不寄信。</p>
  <div class="buttons">${A.map(id=>`<button type="button" data-action="${id}" disabled>${actions[id].title}</button>`).join('')}<button type="button" data-action="refresh">檢查助手連線</button></div>
  <div role="status" aria-live="polite" class="status">尚未檢查；操作按鈕已停用。</div><div class="totals"></div></section>`;
  root.append(t.content.cloneNode(true));
  const btns=Object.fromEntries([...root.querySelectorAll('button')].map(b=>[b.dataset.action,b]));
  const status=root.querySelector('.status'), totals=root.querySelector('.totals');
  let caps=[],active=null,watch=null,busy=false,dead=false,checked=null,needReconcile=false;
  function controls() {
    for (const action of A) btns[action].disabled=busy || !!active || needReconcile || !caps.includes(action);
    btns.refresh.disabled=busy;btns.refresh.textContent=active?'重新查詢這次進度':'檢查助手連線';
  }
  function say(msg){if(!dead)status.textContent=msg;}
  function clearPoll(){clearTimeout(watch);watch=null;}
  function uncertain() {clearPoll();needReconcile=true;say('無法核實這次結果，可能已有部分完成。不要重按或再列印；請在本機助手檢查這批的下載回執。');}
  function apply(r) {
    if (!r?.ok || r.v!==1 || !active || r.requestId!==active.requestId || r.action!==active.action)throw Error('mismatch');
    const c=r.counts;
    if (!['pending','running','complete','stopped','expired','unknown'].includes(r.state))throw Error('invalid');
    if (r.state==='pending' && (c!==null||checked))throw Error('invalid');
    if (c) {
      const next=receipt(r.action,c,r.state==='complete',checked);
      if(!next)throw Error('bad-count');checked=next;
      totals.textContent=`本批 ${c.expected} 票｜${countsText(r.action,checked)}`;
    } else if (['running','complete'].includes(r.state)) throw Error('no-receipt');
    if (r.state==='complete') {
      say(actions[r.action].done);
      clearPoll();active=null;checked=null;needReconcile=false;
    } else if(r.state==='pending'){say(pending);}
    else if(r.state==='running'){say('本機助手正在處理；只有已讀回／驗檔的數量才會計入，不需重按。');}
    else if(r.state==='unknown'){uncertain();}
    else {clearPoll();active=null;checked=null;needReconcile=false;say(r.state==='expired'?'請求已過期，未獲本機接受。請先重新核對批次。':'本機已停止；請核對已完成的項目，只續作缺項。');caps=[];}
  }
  function schedule(){clearPoll();if(active && !needReconcile && !dead)watch=setTimeout(refresh,pollMs);}
  async function refresh(){
    if(busy||dead)return;clearPoll();busy=true;controls();
    try {
      if(active){if(!active.ticket)throw Error('no-ticket');const r=await transport({v:1,type:'status',requestId:active.requestId,ticket:active.ticket});if(dead)return;apply(r);if(active&&r.state!=='unknown')needReconcile=false;}
      else {caps=[];if(!transport)throw Error('no-adapter');
        const r=await transport({v:1,type:'probe'});if(dead)return;
        if(r?.v!==1 || !r.ok || r.mode!=='intent-only' || !Array.isArray(r.allowed) || !r.allowed.length || !r.allowed.every(x=>A.includes(x)))throw Error('invalid');
        caps=[...new Set(r.allowed)];say('已連上本機助手。請選擇操作；實際批次將在 Amazon 分頁確認。');}
    }catch{if(active)uncertain();else say('未連線。本頁不會操作 Amazon；請使用已核對的本機助手，或連線後重新檢查。');}
    finally{busy=false;if(!dead){controls();schedule();}}
  }
  async function intent(action){
    if(dead||busy||active||needReconcile||!caps.includes(action))return;
    busy=true;checked=null;totals.textContent='';active={action,requestId:crypto.randomUUID()};controls();
    try{const r=await transport({v:1,type:'intent',requestId:active.requestId,action});if(dead)return;
      if(!r?.ok && ['busy','not_available','invalid'].includes(r?.error)){active=null;caps=[];say(r.error==='busy'?'已有一個本機請求尚未結束。先回助手檢查，不會另開任務。':'本機未接受請求；請重新檢查助手連線。');return;}
      if(!ID.test(r?.ticket))throw Error('unverified');active.ticket=r.ticket;apply(r);
    }catch{uncertain();}finally{busy=false;if(!dead){controls();schedule();}}
  }
  for(const action of A) btns[action].addEventListener('click',e=>{if(e.isTrusted)void intent(action);});
  btns.refresh.addEventListener('click',e=>{if(e.isTrusted)void refresh();});
  controls();return {destroy(){dead=true;clearPoll();root.replaceChildren();}};
}
