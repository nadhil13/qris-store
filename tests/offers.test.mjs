import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import offers, { localOffers } from '../api/offers.js';
import { INVENTORY_SCRIPT, parseInventoryInput } from '../api/inventory.js';
import { createLocalInventoryEngine } from '../api/lib/_local-inventory.js';
import { inventoryCommand } from '../api/lib/_inventory-kv.js';
import { calculateDiscount, estimateShipping } from '../scripts/core/offers.js';

const env = process.env;
const token = randomUUID();
const adminHeaders = { authorization: 'Bearer ' + token };
const products = [{ id: 'item', name: 'Kopi', price: 20000, stock: 12 }];
const zones = [
  { area: 'Jakarta', instant: 15000, regular: 11000 },
  { area: 'Jakarta Barat', instant: 9000, regular: 6000 }
];
const body = {
  action: 'reserve', id: 'order', capability: 'a'.repeat(43), items: [{ productId: 'item', qty: 1 }],
  shippingId: 'regular', voucherCode: 'test', paymentMethod: 'qris', expectedTotal: 22400,
  customer: { name: 'Buyer', phone: '081234567890', address: 'Jl. A, JAKARTA-BARAT 12345' }
};
async function request(method, body, admin = false) {
  const res = {
    setHeader() {},
    status(code) { this.code = code; return this; },
    json(payload) { this.body = payload; }
  };
  await offers({ method, body: JSON.stringify(body), query: admin ? { admin: '1' } : {}, headers: admin ? adminHeaders : {} }, res);
  return res;
}
function isolate(t) {
  const names = ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN',
    'NODE_ENV', 'VERCEL_ENV', 'INVENTORY_ADMIN_TOKEN'];
  for (const name of names) {
    const saved = env[name];
    delete env[name];
    t.after(() => { if (saved !== undefined) env[name] = saved; else delete env[name]; });
  }
  env.INVENTORY_ADMIN_TOKEN = token;
}

test('address matches complete words, longest zone first, and pickup stays free', () => {
  const methods = [{ id: 'regular', price: 10000 }, { id: 'pickup', price: 0 }];
  assert.equal(estimateShipping(methods, 'Jakartabarat', zones)[0].price, 10000);
  assert.equal(estimateShipping(methods, 'Jakarta Timur', zones)[0].price, 11000);
  assert.deepEqual(estimateShipping(methods, body.customer.address, zones).map(m => m.price), [6000, 0]);
  assert.equal(methods[0].price, 10000);
  assert.deepEqual(calculateDiscount(101, { percent: 50 }, { percent: 10 }), { sale: 51, discount: 56 });
});

test('production offers fail closed and reject unauthorized changes', async t => {
  isolate(t);
  env.NODE_ENV = 'production';
  assert.equal((await request('GET')).code, 503);
  assert.equal((await request('POST', {})).code, 401);
  assert.equal((await request('POST', {}, true)).code, 400);
});

async function exercise(run, expire) {
  const now = Date.now();
  const voucher = { code: 'TEST', active: true, limit: 1, percent: 10, endsAt: now + 3600000 };
  const flash = { startsAt: now - 60000, active: true, limit: 1, percent: 20, endsAt: now + 3600000 };
  const config = { revision: 0, banner: 'Promo', vouchers: [voucher], flash, zones };
  for (const change of [
    { vouchers: [voucher, voucher] }, { vouchers: [{ ...voucher, percent: 101 }] },
    { flash: { ...flash, startsAt: flash.endsAt } }, { zones: [{ ...zones[0], regular: -1 }] }
  ]) assert.equal((await request('POST', { ...config, ...change }, true)).code, 400);
  assert.equal((await request('POST', config, true)).code, 200);
  assert.equal((await request('POST', config, true)).code, 409);
  const reserve = (id, patch) => run(parseInventoryInput({ method: 'POST', body: { ...body, id, ...patch } }).input);
  assert.equal((await reserve('wrong', { expectedTotal: 1 })).code, 'PRICE_CHANGED');
  const attempts = await Promise.all(['a', 'b'].map(id => reserve(id)));
  assert.equal(attempts.filter(x => x.ok).length, 1, JSON.stringify(attempts));
  assert.equal(attempts.find(x => !x.ok).code, 'INVALID_VOUCHER');
  const { order } = attempts.find(x => x.ok);
  assert.equal(order.totals.discount, 5600);
  assert.equal(order.totals.flashDiscount, 4000);
  assert.equal(order.totals.shippingCost, 6000);
  assert.equal(order.totals.total, 22400);
  assert.equal((await reserve(order.id)).order.id, order.id);
  const read = async admin => (await request('GET', null, admin)).body.offers;
  assert.equal((await read(true)).flash.used, 1);
  assert.equal((await read(true)).vouchers[0].used, 1);
  assert.equal((await read(false)).flash, null);
  assert.deepEqual((await read(false)).vouchers, []);
  assert.equal((await reserve('c', { voucherCode: '', expectedTotal: 24000 })).code, 'PRICE_CHANGED');
  assert.equal((await run({ action: 'cancel', id: order.id })).order.status, 'cancelled');
  assert.equal((await read(true)).flash.used, 0);
  assert.equal((await reserve('c')).order.totals.total, 22400);
  await expire('c');
  assert.equal((await reserve('d')).order.totals.total, 22400);
  assert.equal((await read(true)).vouchers[0].used, 1);
  const pos = parseInventoryInput({ method: 'POST', headers: adminHeaders, body: {
    action: 'pos', id: 'cash', capability: body.capability, items: body.items, expectedTotal: 20000
  } }).input;
  const cash = await run(pos);
  assert.equal(cash.order.status, 'paid');
  assert.equal(cash.order.payment.method, 'cash');
  assert.equal(cash.order.totals.total, 20000);
  assert.equal((await run(pos)).stock.revision, cash.stock.revision);
  const expired = { ...config, revision: 1, vouchers: [{ ...voucher, endsAt: now - 100, limit: 0 }],
    flash: { ...flash, endsAt: now - 100, limit: 0 } };
  assert.equal((await request('POST', expired, true)).code, 200);
  assert.equal((await reserve('e')).code, 'INVALID_VOUCHER');
  assert.equal((await reserve('e', { voucherCode: '', expectedTotal: 28000 })).order.totals.discount, 0);
}

test('local offers reserve and restore quotas with inventory', async t => {
  isolate(t);
  const before = { ...localOffers };
  t.after(() => Object.assign(localOffers, before));
  let time = Date.now();
  const local = createLocalInventoryEngine({ getSettings: () => ({ products }), nowFn: () => time });
  await exercise(local.execute, () => { time += 601000; });
});

test('Redis offers reserve one last voucher and flash sale atomically', {
  skip: !env.INVENTORY_TEST_REDIS_URL || !env.INVENTORY_TEST_REDIS_TOKEN
}, async t => {
  isolate(t);
  assert.match(env.INVENTORY_TEST_REDIS_URL, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  const kv = { url: env.KV_REST_API_URL = env.INVENTORY_TEST_REDIS_URL, token: env.KV_REST_API_TOKEN = env.INVENTORY_TEST_REDIS_TOKEN };
  const prefix = 'test:{' + randomUUID() + '}';
  const key = prefix + ':inventory';
  const settings = prefix + ':settings';
  const fetchOriginal = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    const cmd = JSON.parse(options.body);
    if (cmd[0] === 'EVAL' && cmd[3] === 'atelier_inventory_v1') cmd[3] = key;
    return fetchOriginal(url, { ...options, body: JSON.stringify(cmd) });
  });
  async function command(...args) {
    const data = await inventoryCommand(kv, args);
    assert.ok(!data.error, data.error);
    return data.result;
  }
  t.after(() => command('DEL', key, key + ':offers', settings));
  await command('SET', settings, JSON.stringify({ products }));
  const run = async input => JSON.parse(await command('EVAL', INVENTORY_SCRIPT, 2, key, settings, JSON.stringify(input)));
  await exercise(run, async id => {
    const state = JSON.parse(await command('GET', key));
    state.holds[id].expiresAt = state.orders[id].order.expiresAt = 0;
    await command('SET', key, JSON.stringify(state));
  });
});
