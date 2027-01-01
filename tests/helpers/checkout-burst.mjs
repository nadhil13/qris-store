import assert from 'node:assert/strict';
import http from 'node:http';
import { Worker } from 'node:worker_threads';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';

delete process.env.TELEGRAM_BOT_TOKEN;
delete process.env.MIDTRANS_ENABLED;
const buyers = Number(process.argv[2]);
const mode = process.argv[3] || 'warm';
assert.ok(['warm','cold','all-paid'].includes(mode));
assert.ok([50, 100, 200, 300].includes(buyers), 'Choose 50, 100, 200 or 300 buyers');
const stock = mode === 'all-paid' ? buyers : Math.floor(buyers * 0.6);
const bridge = process.env.INVENTORY_TEST_REDIS_URL;
assert.match(bridge || '', /^http:\/\/127\.0\.0\.1:\d+\/$/);
const token = () => randomBytes(32).toString('hex');
const admin = token(), webhook = token();
Object.assign(process.env, {
  NODE_ENV: 'production', VERCEL_ENV: 'production',
  KV_REST_API_URL: bridge, KV_REST_API_TOKEN: process.env.INVENTORY_TEST_REDIS_TOKEN,
  INVENTORY_ADMIN_TOKEN: admin, QRIS_WEBHOOK_SECRET: webhook
});
const { INVENTORY_SEED_PRODUCTS } = await import('../../api/inventory.js');
const { DEMO_STATIC_QRIS } = await import('../../scripts/core/store.js');
// Use a separate event loop so generating the burst cannot block the store listener.
const server = new Worker(new URL('./checkout-server.mjs',import.meta.url));
const [port] = await once(server, 'message');
const origin = 'http://127.0.0.1:' + port;
const product = 'prod-01';
const settings = {
  products: INVENTORY_SEED_PRODUCTS.map(p => p.id === product ? { ...p, stock } : p),
  qris: { uniqueCodeEnabled: true, payload: DEMO_STATIC_QRIS }
};
async function redis(...args) {
  const response = await fetch(bridge, {
    method: 'POST', headers: {Authorization: 'Bearer ' + process.env.KV_REST_API_TOKEN},
    body: JSON.stringify(args), signal: AbortSignal.timeout(15000)
  });
  const envelope = await response.json();
  assert.ok(response.ok && !envelope.error, 'Temporary Redis unavailable');
  return envelope.result;
}
const makeDraft = i => ({
  action: 'reserve', id: 'inv_load_' + i, capability: token(),
  customer: {name: 'Pembeli uji ' + i, phone:'081234567890', address:''},
  items: [{productId: product, qty: 1}], shippingId:'pickup', paymentMethod:'qris'
});
const drafts = Array.from({length:buyers}, (_,i)=>makeDraft(i));
const byId = new Map(drafts.map(d => [d.id, d]));
// Each warm client reads a static asset before checkout and keeps the connection open.
const clients = Array.from({length:stock*3},()=>new http.Agent({keepAlive:true,maxSockets:1}));
async function connectClients(n) {
  for (let i=0; i<n; i+=40) {
    await Promise.all(clients.slice(i,Math.min(i+40,n)).map(agent => new Promise((resolve,reject) => {
      http.get(origin + '/manifest.json', {agent,signal:AbortSignal.timeout(8000)}, res=>{
        assert.equal(res.statusCode,200);
        res.resume();
        res.once('end',resolve);
      }).once('error',reject);
    })));
  }
}
const request = (endpoint, payload, auth, slot=0) => new Promise((resolve, reject) => {
  const start = performance.now();
  const req = http.request(origin+'/api/'+endpoint,{
    method:payload?'POST':'GET',agent:clients[slot],
    headers: { ...(auth && {Authorization: 'Bearer ' + auth}), 'Content-Type': 'application/json' },
    signal:AbortSignal.timeout(12000)
  }, res => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data',chunk => {body+=chunk;});
    res.once('error', reject);
    res.once('end', () => {
      try {
        resolve({...JSON.parse(body),status:res.statusCode, ms:performance.now()-start,
          reused:req.reusedSocket, policy:res.headers['cache-control']});
      } catch (err) {reject(err);}
    });
  });
  req.once('error',reject);
  req.end(JSON.stringify(payload));
});
const reserve = (d,i) => request('inventory', d, undefined, i);
const lookup = (id,i) => request('inventory?' + new URLSearchParams({
  action:'order', id, capability: byId.get(id).capability
}),undefined, undefined, i);
const pay = (o,i) => request('qris-webhook', {
  amount: o.totals.total, reference:'test-' + o.id
}, webhook, i);
const cancel = (o,i) => request('inventory', {action:'cancel', id:o.id}, admin, i);
async function batch(label, jobs) {
  const start = performance.now();
  const pending = jobs.map((fn,i) => fn(i).catch(e=>({code:e.code || e.name,ms:performance.now()-start})));
  const dispatched = Math.round(performance.now() - start);
  const results = await Promise.all(pending);
  const times = results.map(r=>r.ms).sort((a,b)=>a-b);
  const at = p => Math.round(times[Math.ceil(p*times.length)-1]);
  const counts = {};
  for (const r of results) {
    const key = r.ok ? 'ok' : r.code;
    counts[key] = (counts[key] || 0) + 1;
  }
  console.log(label, {requests:jobs.length, reused:results.filter(r=>r.reused).length, dispatched, ...counts, p50:at(.5), p95:at(.95), max:at(1), elapsed:Math.round(performance.now()-start)});
  return results;
}

try {
  assert.equal(await redis('DBSIZE'), 0, 'Run via the isolated Redis launcher');
  assert.equal(await redis('SET', 'atelier_settings', JSON.stringify(settings), 'NX'), 'OK');
  const initial = await request('inventory?action=stock');
  assert.equal(initial.stock.products[product], stock);
  if (mode !== 'cold') await connectClients(buyers);
  else clients[0].destroy();
  console.log('Simultaneous buyers', buyers, mode, 'available units', stock, 'times in ms');
  const results = await batch('Checkout', drafts.map(d => i => reserve(d,i)));
  const orders = results.filter(r => r.ok).map(r=>r.order);
  assert.equal(orders.length, stock);
  assert.ok(results.every(r => r.ok || (r.code === 'OUT_OF_STOCK' && r.status === 409)));
  assert.equal(new Set(orders.map(o=>o.invoice)).size, stock);
  assert.equal(new Set(orders.map(o=>o.totals.total)).size, stock);
  assert.ok(orders.every(o=>o.totals.uniqueCode && o.payment.payload === DEMO_STATIC_QRIS));
  const target = orders[0];
  const retries = await batch('Repeat same checkout', Array.from({length:20}, () => i => reserve(byId.get(target.id),i)));
  assert.ok(retries.every(r=>r.order?.invoice === target.invoice && r.stock.products[product] === 0));
  const reads = await batch('Read status', orders.map(o=>i=>lookup(o.id,i)));
  assert.ok(reads.every((r,i)=>r.order?.id===orders[i].id && r.stock.revision===stock));
  const shouldCancel = i => mode !== 'all-paid' && i%3===2;
  const paid = orders.filter((_,i)=>!shouldCancel(i));
  const cancelled = orders.filter((_,i)=>shouldCancel(i));
  const ops = orders.flatMap((o,i) => {
    const fn = shouldCancel(i) ? cancel : pay;
    return [slot => fn(o,slot), slot => fn(o,slot), slot => lookup(o.id,slot)];
  });
  await connectClients(ops.length);
  const mixed = await batch('Payments, cancellations, retries and reads', ops);
  assert.ok(mixed.every((r,i)=>r.ok && r.order?.id===orders[Math.floor(i/3)].id));
  const list = await request('inventory?action=list', undefined, admin);
  assert.equal(list.orders.length, Math.min(stock,200));
  assert.equal(list.stock.products[product], cancelled.length);
  assert.equal(list.stock.revision, stock*2);
  const changed = new Map();
  let since = stock;
  while (since < list.stock.revision) {
    const page = await request('inventory?action=list&since='+since, undefined, admin);
    assert.ok(page.ok && page.nextRevision > since && page.orders.length <= 200);
    for (const order of page.orders) changed.set(order.id,order.status);
    since = page.nextRevision;
  }
  assert.equal(changed.size, stock);
  const state = JSON.parse(await redis('GET','atelier_inventory_v1'));
  for (const {order:o} of Object.values(state.orders)) {
    const expected = paid.some(p=>p.id===o.id) ? 'paid' : 'cancelled';
    assert.equal(o.status, expected);
    assert.equal(changed.get(o.id), expected);
    assert.equal(o.timeline.length, 2);
    if (expected === 'paid') assert.equal(o.payment.reference, 'test-' + o.id);
  }
  assert.equal(Object.keys(state.holds).length, 0);
  assert.equal(Object.keys(state.orders).length, stock);
  console.log('Final state', { paid:paid.length, cancelled:cancelled.length, remaining:list.stock.products[product] });
  assert.equal(list.policy,'no-store');
  assert.ok(reads.every(r=>r.policy==='no-store'));
} finally {
  for (const agent of clients.values()) agent.destroy();
  await server.terminate();
}
