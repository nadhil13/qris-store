import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { inventoryCommand } from '../api/lib/_inventory-kv.js';

test('Redis REST queue limits concurrency and releases slots after failed commands', async t => {
  let active = 0, peak = 0, calls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  t.mock.method(globalThis,'fetch',async () => {
    calls++;
    peak = Math.max(peak,++active);
    await gate;
    active--;
    return {ok:false};
  });
  const kv = {url:'http://127.0.0.1', token:'test'};
  const results = Promise.allSettled(Array.from({length:1057},()=>inventoryCommand(kv,['PING'])));
  await new Promise(resolve=>setImmediate(resolve));
  const initial = calls;
  release();
  const settled = await results;
  assert.equal(initial,32);
  assert.equal(peak,32);
  assert.equal(calls,1056);
  assert.equal(settled.filter(item=>item.reason?.message === 'Inventory queue full').length,1);
  assert.equal(settled.filter(item=>item.reason?.message === 'Inventory storage unavailable').length,1056);
});

test('Production HTTP adapter applies the storefront and private API response policies', async t => {
  process.env.NODE_ENV = 'production';
  process.env.VERCEL_ENV = 'production';
  for (const key of ['KV_REST_API_URL','UPSTASH_REDIS_REST_URL','KV_REST_API_TOKEN','UPSTASH_REDIS_REST_TOKEN']) delete process.env[key];
  process.env.INVENTORY_ADMIN_TOKEN = randomUUID();
  process.env.QRIS_WEBHOOK_SECRET = randomUUID();
  const {handleRequest} = await import('../server.js');
  const server = http.createServer(handleRequest);
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const config = JSON.parse(await readFile(new URL('../vercel.json',import.meta.url),'utf8'));
  for (const pathname of ['/', '/index.html']) {
    const response = await fetch(origin + pathname);
    assert.equal(response.status, 200);
    const declared = config.headers.find(rule=>rule.source===pathname).headers;
    for (const {key,value} of declared) {
      if (['X-Frame-Options','Permissions-Policy','X-Content-Type-Options','Cross-Origin-Opener-Policy'].includes(key))
        assert.equal(response.headers.get(key),value);
    }
    for (const part of ["script-src 'self'", "frame-ancestors 'none'", "object-src 'none'", "connect-src 'self'"]) {
      assert.ok(response.headers.get('content-security-policy').includes(part));
      assert.ok(declared.find(h=>h.key==='Content-Security-Policy').value.includes(part));
    }
    await response.text();
  }
  const headers = {Authorization:'Bearer '+process.env.INVENTORY_ADMIN_TOKEN};
  for (const [endpoint,status] of [['inventory?action=list',503],['orders',503],['qris-webhook',200]]) {
    await t.test(endpoint, async () => {
      const response = await fetch(origin+'/api/'+endpoint, {headers});
      const data = await response.json();
      assert.equal(response.status,status);
      if (status === 503) assert.equal(data.ok,false);
      assert.match(response.headers.get('cache-control'), /no-store/);
      assert.equal(response.headers.get('x-content-type-options'),'nosniff');
      assert.equal(response.headers.get('referrer-policy'),'no-referrer');
      assert.equal(response.headers.get('access-control-allow-origin'), null);
    });
  }
  const reserve = {action:'reserve',id:'inv_test',capability:'x'.repeat(64),items:[{productId:'prod-01',qty:1}],
    shippingId:'pickup', customer:{name:'Pembeli uji',phone:'081234567890'},paymentMethod:'qris'};
  for (const endpoint of ['inventory','settings','qris-webhook']) {
    await t.test(endpoint+' without storage', async () => {
      const isHook = endpoint==='qris-webhook';
      const response = await fetch(origin+'/api/'+endpoint,{
        method:'POST', headers:{'Content-Type':'application/json', ...(isHook?{Authorization:'Bearer '+process.env.QRIS_WEBHOOK_SECRET}:headers)},
        body: JSON.stringify(isHook ? {amount:10000} : endpoint==='inventory' ? reserve : {updatedAt:Date.now()})
      });
      assert.equal(response.status,503);
      assert.equal((await response.json()).code,'STORAGE_UNAVAILABLE');
      assert.match(response.headers.get('cache-control'),/no-store/);
      assert.equal(response.headers.get('access-control-allow-origin'), null);
    });
  }
});
