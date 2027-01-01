import { inventoryAdminHeaders, getAdminSessionVersion } from './auth.js';
import { orderAccess, refreshInventoryOrder } from './inventory.js';

let active;
export function streaming(id) {
  return Boolean(active?.ready && active.key===id);
}

async function listen(target,update) {
  const {key,controller} = target;
  const admin = key==='admin';
  const credentials = admin ? {admin:true} : orderAccess(key);
  if (!credentials) return;
  let retry=1000;
  while (!controller.signal.aborted) {
    try {
      const res = await fetch('/api/events',{
        method:'POST',signal:controller.signal,cache:'no-store',
        headers:{'Content-Type':'application/json',...(admin ? inventoryAdminHeaders() : {})},
        body:JSON.stringify(credentials)
      });
      if (!res.ok || !res.headers.get('content-type')?.includes('text/event-stream')) throw Error();
      const reader=res.body.getReader();
      const decoder=new TextDecoder();
      let buffer='';
      while (true) {
        const {done,value}=await reader.read();
        if (done || active!==target) break;
        buffer+=decoder.decode(value,{stream:true});
        const parts=buffer.split('\n\n');
        buffer=parts.pop();
        if (parts.some(line=>line.startsWith('data:'))) {
          retry=350;
          target.ready=true;
          update();
        }
      }
    } catch { retry=Math.min(30000,retry*2); }
    target.ready=false;
    if (!controller.signal.aborted) await new Promise(resolve=>setTimeout(resolve,retry));
  }
}

export function initLive(state,sync,refreshHistory) {
  function connect() {
    const dashboard=state.adminAuthenticated && document.getElementById('admin-dashboard-modal-backdrop')?.classList.contains('open');
    const key=document.hidden ? null : dashboard ? 'admin' : state.activeTrackerOrderId || state.activeCheckoutOrderId;
    const session=getAdminSessionVersion();
    if (active && key===active.key && session===active.session) return;
    active?.controller.abort();
    active={key,session,controller:new AbortController()};
    if (!key) return;
    const target=active;
    let busy=false, dirty=false;
    listen(target,async () => {
      if (busy) { dirty=true; return; }
      busy=true;
      do {
        dirty=false;
        try {
          if (key==='admin') {
            if (await sync()===false) {
              await new Promise(resolve=>setTimeout(resolve,150));
              if (active===target) await sync();
            }
            if (state.activeAdminSection==='intelligence') refreshHistory();
          } else await refreshInventoryOrder(key);
        } catch { target.ready=false; }
      } while (dirty && active===target);
      busy=false;
    });
  }
  const observer = new MutationObserver(connect);
  for (const id of ['admin-dashboard-modal-backdrop','order-tracker-modal-backdrop','payment-modal-backdrop']) {
    const modal=document.getElementById(id);
    if (modal) observer.observe(modal,{attributes:true,attributeFilter:['inert','class']});
  }
  document.addEventListener('visibilitychange',connect);
  window.addEventListener('pageshow',connect);
  window.addEventListener('pagehide',()=>{active?.controller.abort();active=null;});
  setInterval(connect,1000);
  connect();
}
