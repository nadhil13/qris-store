import { createHash, randomBytes } from 'node:crypto';
import { inventoryCommand } from './lib/_inventory-kv.js';

const ttl = 30 * 86400;
const local = new Map();

// A single compare-and-set prevents a stale device from overwriting another cart.
const saveScript = `
local old = redis.call("GET", KEYS[1])
if ARGV[1] == "0" then
  if old then return "conflict" end
  local n = redis.call("INCR", KEYS[2])
  if n == 1 then redis.call("EXPIRE", KEYS[2], 60) end
  if n > 120 then return "busy" end
elseif not old then return "missing"
elseif cjson.decode(old).revision ~= tonumber(ARGV[1]) then return "conflict"
end
redis.call("SET", KEYS[1], ARGV[2], "EX", ARGV[3])
return "saved"`;

function validLines(lines) {
  if (!Array.isArray(lines) || lines.length > 60) return false;
  const keys = new Set();
  const counts = new Map();
  for (const line of lines) {
    if (!line || Object.keys(line).length !== 3 || typeof line.productId !== 'string'
      || !/^[a-zA-Z0-9_-]{1,100}$/.test(line.productId)
      || typeof line.variant !== 'string' || line.variant.length > 140 || /[\u0000-\u001f]/.test(line.variant)
      || !Number.isInteger(line.qty) || line.qty < 1) return false;
    const key = line.productId + '::' + line.variant;
    const count = (counts.get(line.productId) || 0) + line.qty;
    if (keys.has(key) || count > 99) return false;
    keys.add(key);
    counts.set(line.productId, count);
  }
  return true;
}

function memoryCart(key, action, revision, next) {
  const now = Date.now();
  for (const [id, item] of local) if (item.until <= now) local.delete(id);
  const current = local.get(key)?.data;
  if (action === 'read') return current || null;
  if (revision && !current) return 'missing';
  if ((current?.revision || 0) !== revision) return 'conflict';
  if (!current && local.size >= 500) return 'busy';
  local.set(key, { data: next, until: now + ttl * 1000 });
  return 'saved';
}

async function run(key, action, revision, next) {
  const env = process.env;
  const kv = env.KV_REST_API_URL && env.KV_REST_API_TOKEN
    ? { url: env.KV_REST_API_URL, token: env.KV_REST_API_TOKEN }
    : { url: env.UPSTASH_REDIS_REST_URL, token: env.UPSTASH_REDIS_REST_TOKEN };
  if (!kv.url || !kv.token) {
    if (env.NODE_ENV === 'production' || env.VERCEL || ['production', 'preview'].includes(env.VERCEL_ENV)) throw Error();
    return memoryCart(key, action, revision, next);
  }
  const command = action === 'read'
    ? ['GET', key]
    : ['EVAL', saveScript, 2, key, 'atelier:{cart}:creates', revision, JSON.stringify(next), ttl];
  const envelope = await inventoryCommand(kv, command);
  if (envelope.error || envelope.result === undefined) throw Error();
  return action === 'read' ? JSON.parse(envelope.result) : envelope.result;
}

export default async function cartSync(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const error = (status, code) => res.status(status).json({ ok: false, code });
  if (req.method !== 'POST') return error(405, 'METHOD_NOT_ALLOWED');
  if (!/^application\/json(?:;|$)/i.test(req.headers?.['content-type'] || '')) return error(415, 'JSON_REQUIRED');
  let body;
  try {
    const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    if (Buffer.byteLength(raw) > 24576) return error(413, 'TOO_LARGE');
    body = JSON.parse(raw);
  } catch {
    return error(400, 'INVALID_JSON');
  }
  const { action, lines } = body || {};
  const revision = action === 'save' ? body.revision : 0;
  if (!['create', 'read', 'save'].includes(action)
    || (action !== 'read' && !validLines(lines))
    || (action === 'save' && (!Number.isSafeInteger(revision) || revision < 1 || revision >= Number.MAX_SAFE_INTEGER))) {
    return error(400, 'INVALID_CART');
  }
  const token = action === 'create' ? randomBytes(32).toString('hex')
    : /^Bearer ([a-f0-9]{64})$/.exec(req.headers?.authorization || '')?.[1];
  if (!token) return error(401, 'UNAUTHORIZED');
  const key = 'atelier:{cart}:v1:' + createHash('sha256').update(token).digest('hex');
  const next = { revision: revision + 1, lines };
  try {
    const result = await run(key, action, revision, next);
    if (result === null || result === 'missing') return error(404, 'CART_NOT_FOUND');
    if (result === 'conflict') return error(409, 'REVISION_CONFLICT');
    if (result === 'busy') return error(429, 'BUSY');
    const cart = action === 'read' ? result : next;
    if ((action !== 'read' && result !== 'saved') || !Number.isSafeInteger(cart.revision) || !validLines(cart.lines)) throw Error();
    return res.status(200).json({ ok: true, revision: cart.revision, lines: cart.lines, ...(action === 'create' && { token }) });
  } catch {
    return error(503, 'STORAGE_UNAVAILABLE');
  }
}
