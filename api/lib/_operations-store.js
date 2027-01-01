import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { storage, command } from './_ledger.js';

const records = 'atelier_operations_v1';
const events = 'atelier_settings:activity';
const local = new Map();
const recent = [];
const actors = new WeakMap();
const digest = token => createHash('sha256').update(token).digest('hex');

const run = (kv, args) => command(kv, ...args);

async function write(key, value) {
  const kv = storage();
  if (kv) await run(kv, ['HSET', records, key, JSON.stringify(value)]);
  else local.set(key, value);
}

export async function createCashier(name) {
  const id = randomBytes(12).toString('hex');
  const token = 'kasir_' + id + '_' + randomBytes(32).toString('base64url');
  const account = { id, name, createdAt: Date.now() };
  await write('cashier:' + id, { ...account, digest: digest(token) });
  return { token, account };
}

export async function revokeCashier(id) {
  const kv = storage();
  const key = 'cashier:' + id;
  return kv ? run(kv, ['HDEL', records, key]) : local.delete(key);
}

export async function identifyCashier(req) {
  const match = /^Bearer (kasir_([a-f0-9]{24})_[A-Za-z0-9_-]{43})$/.exec(req.headers?.authorization || '');
  if (!match) return null;
  const kv = storage();
  const key = 'cashier:' + match[2];
  const account = kv ? JSON.parse(await run(kv, ['HGET', records, key])) : local.get(key);
  if (!account || !timingSafeEqual(Buffer.from(account.digest), Buffer.from(digest(match[1])))) return null;
  actors.set(req, account.name + ' · ' + account.id.slice(-6));
  return { role: 'cashier', name: account.name };
}

export function saveCost(productId, cost) {
  const at = Date.now();
  return write('cost:' + productId + ':' + at, { productId, at, cost });
}

export const saveThreshold = threshold => write('threshold', { threshold });
export const saveExpense = (date, amount) => write('expense:' + date, { date, amount });

export async function readOperations() {
  const kv = storage();
  const [values, audit] = kv ? await Promise.all([
    run(kv, ['HVALS', records]).then(list => list.map(value => JSON.parse(value))),
    run(kv, ['LRANGE', events, 0, 499]).then(list => list.map(value => JSON.parse(value)))
  ]) : [[...local.values()], [...recent]];
  const accounts = values.filter(v => v.id).map(({ id, name, createdAt }) => ({ id, name, createdAt }));
  const costs = values.filter(v => v.productId).sort((a, b) => a.at - b.at);
  const expenses = values.filter(v => v.date).sort((a, b) => b.date.localeCompare(a.date));
  return { role: 'owner', accounts, costs, expenses, threshold: values.find(v => v.threshold != null)?.threshold ?? 5, audit };
}

export function recordInventoryActivity(req, input, result) {
  const action = input.paymentMethod === 'cash' ? 'pos' : input.action;
  if (!['pos', 'adjust', 'confirm', 'advance', 'cancel'].includes(action)) return;
  const subject = action === 'adjust' ? input.productId + ' · ' + (input.stock ?? 'tanpa batas') : result.order?.invoice || input.id;
  return recordActivity(req, action, subject);
}

// Inventory may already be committed. A logging failure must not invite a second payment.
export async function recordActivity(req, action, subject = '') {
  try {
    const kv = storage();
    const entry = { at: Date.now(), actor: actors.get(req) || 'Pemilik', action: String(action).slice(0, 64), subject: String(subject).slice(0, 140) };
    if (kv) {
      await run(kv, ['EVAL', "redis.call('LPUSH',KEYS[1],ARGV[1]) return redis.call('LTRIM',KEYS[1],0,499)", 1, events, JSON.stringify(entry)]);
    } else {
      recent.unshift(entry);
      if (recent.length > 500) recent.pop();
    }
  } catch {
    console.warn('Gagal mencatat aktivitas toko.');
  }
}
