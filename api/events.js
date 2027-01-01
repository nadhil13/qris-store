import { authorizeInventoryAdmin } from './inventory.js';
import { identifyCashier } from './lib/_operations-store.js';
import { bodyOf, bus, channel, ownedOrder, storage } from './lib/_ledger.js';

export default async function handler(req,res,{localExecutor}={}) {
  res.setHeader('Cache-Control','private, no-store, no-transform');
  const abort = new AbortController();
  const close = () => abort.abort();
  const timer = setTimeout(close,24000);
  res.once('close',close);
  try {
    if (req.method !== 'POST') return res.status(405).end();
    const data = bodyOf(req);
    if (data.admin === true) {
      if (authorizeInventoryAdmin(req) && !await identifyCashier(req)) return res.status(401).end();
    } else if (!(await ownedOrder(data,localExecutor)).ok) return res.status(404).end();
    const topic = channel(data.admin === true ? null : data.id);
    const kv = storage();
    const remote = kv && !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(kv.url);
    const stream = remote && await fetch(kv.url.replace(/\/$/,'')+'/subscribe/'+topic,{
      method:'POST',headers:{Authorization:'Bearer '+kv.token,Accept:'text/event-stream'},signal:abort.signal
    });
    if (remote && (!stream.ok || !stream.headers.get('content-type')?.includes('text/event-stream'))) return res.status(503).end();
    res.setHeader('Content-Type','text/event-stream; charset=utf-8');
    res.setHeader('X-Accel-Buffering','no');
    res.write('data: ready\n\n');
    const notify = () => { if (!abort.signal.aborted) res.write('data: changed\n\n'); };
    if (!remote) {
      bus.on(topic,notify);
      if (!abort.signal.aborted) await new Promise(resolve=>abort.signal.addEventListener('abort',resolve,{once:true}));
      bus.off(topic,notify);
    } else {
      let buffer='';
      for await (const chunk of stream.body) {
        buffer+=Buffer.from(chunk).toString();
        const lines=buffer.split('\n');
        buffer=lines.pop();
        for (const line of lines) if (line.startsWith('data:') && line.includes('changed')) notify();
      }
    }
  } catch (error) {
    if (!res.headersSent) res.status(error.status===400 ? 400 : 503);
  } finally {
    clearTimeout(timer);
    close();
    if (!res.destroyed && !res.writableEnded) res.end();
  }
}
