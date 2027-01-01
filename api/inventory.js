import { createHash, timingSafeEqual } from 'node:crypto';
import { INVENTORY_SCRIPT } from './lib/_inventory-script.js';
import { inventoryCommand } from './lib/_inventory-kv.js';
import { changed } from './lib/_ledger.js';
import { identifyCashier, recordInventoryActivity } from './lib/_operations-store.js';
import { PRODUCTS as SEED_PRODUCTS } from '../scripts/core/catalog.js';
export { INVENTORY_SCRIPT };

export const INVENTORY_SEED_PRODUCTS = SEED_PRODUCTS.map((product) => ({
  id: product.id,
  name: product.name,
  price: product.price,
  stock: product.stock ?? null,
  category: product.category,
  requiresShipping: product.requiresShipping !== undefined ? Boolean(product.requiresShipping) : product.category !== 'digital',
  isAvailable: product.isAvailable !== false,
  image: product.image,
  variants: Array.isArray(product.variants) ? product.variants : []
}));

const MAX_BODY = 64 * 1024;
const idPattern = /^[a-zA-Z0-9_-]{1,64}$/;
const capabilityPattern = /^[a-zA-Z0-9_-]{43,128}$/;
const validId = value => typeof value === 'string' && idPattern.test(value);
const validCapability = value => typeof value === 'string' && capabilityPattern.test(value);
const hash = value => createHash('sha256').update(value).digest('hex');
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const integer = (value, max = 1e9) => Number.isSafeInteger(value) && value >= 0 && value <= max;
const text = (value, max, required = false) => typeof value === 'string' && value.length <= max && (!required || value.trim().length > 0);
export const INVENTORY_COMMERCE = {
  shipping: [
    { id: 'instant', name: 'Kurir instan', price: 15000, eta: '1-2 jam' },
    { id: 'regular', name: 'Kurir reguler', price: 10000, eta: '1-2 hari' },
    { id: 'pickup', name: 'Ambil di toko', price: 0, eta: 'Siap 30 menit' }
  ],
  packagingFee: 2000,
  vouchers: [{ code: 'RASAHEMAT', percent: 15, active: true }]
};

function invalid() { const error = new Error('Invalid inventory request'); error.status = 400; throw error; }
function exactKeys(value, keys) { if (!object(value) || Object.keys(value).some(k => !keys.includes(k))) invalid(); }
function normalize(body, cash = false) {
  if (!object(body)) invalid();
  const { action } = body;
  if (action === 'cancel_own') {
    exactKeys(body, ['action', 'id', 'capability']);
    if (!validId(body.id) || !validCapability(body.capability)) invalid();
    return { action, id: body.id, capabilityHash: hash(body.capability) };
  }
  if (action === 'reserve') {
    exactKeys(body, ['action', 'id', 'capability', 'items', 'customer', 'shippingId', 'voucherCode', 'paymentMethod', 'expectedTotal']);
    if ((cash || body.expectedTotal !== undefined) && !integer(body.expectedTotal, 1e12)) invalid();
    if (!validId(body.id) || !validCapability(body.capability) || !Array.isArray(body.items) || body.items.length < 1 || body.items.length > 100) invalid();
    exactKeys(body.customer, ['name', 'phone', 'address']);
    if (!text(body.customer.name, 100, true) || !text(body.customer.address ?? '', 500)) invalid();
    if (!cash && (!text(body.customer.phone, 24, true) || !/^\+?[0-9 ()-]{8,24}$/.test(body.customer.phone) || body.customer.phone.replace(/\D/g, '').length < 8)) invalid();
    if (!text(body.shippingId, 64, true) || !text(body.voucherCode ?? '', 64) || (!cash && !['qris', 'whatsapp'].includes(body.paymentMethod ?? 'qris'))) invalid();
    const items = body.items.map(line => {
      exactKeys(line, ['productId', 'variant', 'qty', 'note']);
      if (!validId(line.productId) || !Number.isInteger(line.qty) || line.qty < 1 || line.qty > 99 || !text(line.variant ?? '', 100) || !text(line.note ?? '', 140)) invalid();
      return { productId: line.productId, variant: line.variant ?? '', qty: line.qty, note: (line.note ?? '').trim() };
    }).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b), 'en'));
    const normalized = { action, id: body.id, items, customer: { name: body.customer.name.trim(), phone: body.customer.phone.trim(), address: (body.customer.address ?? '').trim() }, shippingId: body.shippingId, voucherCode: (body.voucherCode ?? '').trim().toUpperCase(), paymentMethod: body.paymentMethod ?? 'qris' };
    if (body.expectedTotal !== undefined) normalized.expectedTotal = body.expectedTotal;
    return { ...normalized, capabilityHash: hash(body.capability), fingerprint: hash(JSON.stringify(normalized)), commerce: INVENTORY_COMMERCE,
      gateway: process.env.MIDTRANS_SERVER_KEY && process.env.MIDTRANS_ENABLED === 'true' && normalized.paymentMethod === 'qris' ? 'midtrans' : undefined };
  }
  if (['confirm', 'cancel', 'advance'].includes(action)) {
    exactKeys(body, ['action', 'id', 'expectedStatus', 'reference', 'note']);
    if (!validId(body.id) || !text(body.reference ?? '', 100) || !text(body.note ?? '', 140)) invalid();
    if (action === 'advance' && !['paid', 'processing', 'ready'].includes(body.expectedStatus)) invalid();
    return { action, id: body.id, expectedStatus: body.expectedStatus, reference: body.reference ?? '', note: body.note ?? '' };
  }
  if (action === 'adjust') {
    exactKeys(body, ['action', 'productId', 'stock', 'expectedRevision']);
    if (!validId(body.productId) || !(body.stock === null || integer(body.stock)) || !integer(body.expectedRevision, Number.MAX_SAFE_INTEGER)) invalid();
    return { action, productId: body.productId, stock: body.stock, expectedRevision: body.expectedRevision };
  }
  invalid();
}

// Dashboard-pasted env values often carry quotes, spaces or a trailing newline.
const normalizeSecret = value => String(value ?? '').trim().replace(/^(['"])([\s\S]*)\1$/, '$2').trim();

export function authorizeInventoryAdmin(req) {
  const secret = normalizeSecret(process.env.INVENTORY_ADMIN_TOKEN);
  if (!secret) return 503;
  const header = req.headers?.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return 401;
  return timingSafeEqual(Buffer.from(hash(header.slice(7).trim())), Buffer.from(hash(secret))) ? 0 : 401;
}

const cashierAccess = Symbol('cashier');

export async function parseStaffInventoryInput(req) {
  if (req.headers?.authorization?.startsWith?.('Bearer kasir_') && authorizeInventoryAdmin(req) === 401) {
    if (await identifyCashier(req)) return parseInventoryInput(req, cashierAccess);
  }
  return parseInventoryInput(req);
}

export function parseInventoryInput(req, access) {
  if (req.method === 'GET') {
    const query = req.query || Object.fromEntries(new URL(req.url || '/', 'http://localhost').searchParams);
    const action = query.action || 'stock';
    if (!['stock', 'order', 'list'].includes(action)) invalid();
    if (action === 'list') {
      const status = access === cashierAccess ? 0 : authorizeInventoryAdmin(req);
      if (status) return { ok: false, status, body: { ok: false, code: status === 401 ? 'UNAUTHORIZED' : 'ADMIN_UNAVAILABLE' } };
      if (query.since !== undefined) {
        if (typeof query.since !== 'string' || !/^\d+$/.test(query.since) || !Number.isSafeInteger(Number(query.since))) invalid();
        return { ok: true, input: { action, since: Number(query.since) } };
      }
    }
    if (action === 'order' && (!validId(query.id) || !validCapability(query.capability))) invalid();
    return { ok: true, input: { action, ...(action === 'order' ? { id: query.id, capabilityHash: hash(query.capability) } : {}) } };
  }
  let body = req.body;
  let serialized;
  try { serialized = typeof body === 'string' ? body : JSON.stringify(body); } catch { invalid(); }
  if (Buffer.byteLength(serialized || '') > MAX_BODY) return { ok: false, status: 413, body: { ok: false, code: 'PAYLOAD_TOO_LARGE' } };
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { invalid(); } }
  if (['confirm', 'cancel', 'advance', 'adjust', 'pos'].includes(body?.action)) {
    const status = access === cashierAccess && ['confirm', 'advance', 'pos'].includes(body.action) ? 0 : authorizeInventoryAdmin(req);
    if (status) return { ok: false, status, body: { ok: false, code: status === 401 ? 'UNAUTHORIZED' : 'ADMIN_UNAVAILABLE' } };
  }
  if (body?.action === 'pos') {
    exactKeys(body, ['action', 'id', 'capability', 'items', 'expectedTotal']);
    return { ok: true, input: normalize({ ...body, action: 'reserve', paymentMethod: 'cash',
      customer: { name: 'Pelanggan toko', phone: '' }, shippingId: 'pickup' }, true) };
  }
  if (body?.action === 'reserve' && (body.paymentMethod ?? 'qris') === 'qris' &&
      process.env.MIDTRANS_ENABLED === 'true' && !process.env.MIDTRANS_SERVER_KEY?.trim()) {
    return { ok:false, status:503, body:{ok:false,code:'GATEWAY_UNAVAILABLE'} };
  }
  return { ok: true, input: normalize(body) };
}

export function setInventoryHeaders(res, isPublicStockRead = false) {
  res.setHeader('Cache-Control', isPublicStockRead ? 'no-cache, must-revalidate' : 'no-store');
  res.setHeader('CDN-Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
}

async function runInventory(kv,input) {
  const envelope = await inventoryCommand(kv, [
    'EVAL', INVENTORY_SCRIPT, 2, 'atelier_inventory_v1', 'atelier_settings',
    JSON.stringify({ ...input, seedProducts: INVENTORY_SEED_PRODUCTS })
  ]);
  if (envelope.error || typeof envelope.result !== 'string') throw Error();
  return JSON.parse(envelope.result);
}

// Decode inventory once per event-loop turn. Credentials and results stay per request.
const batches = new Map();
export function batchInventory(kv, input) {
  const key = JSON.stringify([kv.url, hash(kv.token), input.action]);
  let group = batches.get(key);
  if (!group) {
    group = [];
    batches.set(key, group);
    group.timer = setImmediate(flush);
  }
  return new Promise((resolve, reject) => {
    group.push({input, resolve, reject});
    if (group.length === 32) flush();
  });

  async function flush() {
    clearImmediate(group.timer);
    batches.delete(key);
    if (group.length === 1) return group[0].resolve(runInventory(kv, group[0].input));
    try {
      const reading = input.action === 'order';
      const result = await runInventory(kv, {
        action: reading ? 'order_batch' : 'webhook_batch',
        queries: group.map(item => item.input)
      });
      if (result.code === 'RECLAIM_REQUIRED') {
        for (const item of group) item.resolve(runInventory(kv, item.input));
        return;
      }
      const rows = reading ? result.orders : result.entries;
      if (!result.ok || !Array.isArray(rows) || rows.length !== group.length) throw Error();
      group.forEach((item, index) => {
        const row = rows[index];
        if (!reading) item.resolve(row);
        else if (row === false) item.resolve({ok:false, code:'ORDER_NOT_FOUND', status:404});
        else if (row?.id === item.input.id) item.resolve({ok:true, order:row, stock:result.stock});
        else item.reject(Error('Order mismatch'));
      });
    } catch (error) {
      for (const item of group) item.reject(error);
    }
  }
}

export default async function handler(req, res) {
  setInventoryHeaders(res);
  const send = (status, body) => res.status(status).json(body);
  if (!['GET', 'POST', 'OPTIONS'].includes(req.method)) return send(405, { ok: false, code: 'METHOD_NOT_ALLOWED' });
  if (req.method === 'OPTIONS') { res.setHeader('Allow', 'GET, POST, OPTIONS'); return res.status(204).end(); }
  try {
    const parsed = await parseStaffInventoryInput(req);
    if (!parsed.ok) return send(parsed.status, parsed.body);
    const { input } = parsed;
    if (input.action === 'stock') setInventoryHeaders(res, true);
    const url = process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN ? process.env.KV_REST_API_URL : process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN ? process.env.KV_REST_API_TOKEN : process.env.UPSTASH_REDIS_REST_TOKEN;
    if (!url || !token) return send(503, { ok: false, code: 'STORAGE_UNAVAILABLE' });
    const kv = { url, token };
    const result = await (input.action==='order' ? batchInventory(kv,input) : runInventory(kv,input));
    if (!object(result) || typeof result.ok !== 'boolean') throw Error();
    if (!result.ok && (!Number.isInteger(result.status) || result.status < 400 || result.status > 599 || !/^[A-Z_]+$/.test(result.code))) throw Error();
    const { status, ...payload } = result;
    if (result.ok) await changed(input,result);
    if (result.ok) await recordInventoryActivity(req, input, result);
    return send(result.ok ? 200 : status, payload);
  } catch (error) {
    return send(error.status === 400 ? 400 : 503, { ok: false, code: error.status === 400 ? 'INVALID_REQUEST' : 'STORAGE_UNAVAILABLE' });
  }
}
