import { authorizeInventoryAdmin, INVENTORY_COMMERCE, setInventoryHeaders } from './inventory.js';
import { recordActivity } from './lib/_operations-store.js';
import { inventoryCommand } from './lib/_inventory-kv.js';

const defaults = { revision: 0, banner: '', vouchers: INVENTORY_COMMERCE.vouchers, flash: null, zones: [] };
export const localOffers = { config: defaults, uses: {} };

const validInt = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const validDate = n => validInt(n, 253402300799999);
function check(condition) {
  if (!condition) throw new TypeError('Invalid offer settings');
}

function validate(config) {
  check(validInt(config?.revision, 1e12) && typeof config.banner === 'string' && config.banner.length <= 160);
  check(Array.isArray(config.vouchers) && config.vouchers.length <= 50);
  check(Array.isArray(config.zones) && config.zones.length <= 50);
  function promotion(item) {
    check(typeof item?.active === 'boolean' && validInt(item.percent, 99) && item.percent > 0);
    check(validInt(item.limit, 1e6) && validDate(item.endsAt));
    const { active, percent, limit, endsAt } = item;
    return { active, percent, limit, endsAt };
  }
  let flash = null;
  if (config.flash !== null) {
    const { startsAt, endsAt } = config.flash;
    check(validDate(startsAt) && startsAt > 0 && startsAt < endsAt);
    flash = { ...promotion(config.flash), startsAt };
  }
  const vouchers = config.vouchers.map(item => {
    check(typeof item?.code === 'string' && /^[a-zA-Z0-9_-]{2,32}$/.test(item.code));
    return { ...promotion(item), code: item.code.toUpperCase() };
  });
  const zones = config.zones.map(({ area, instant, regular }) => {
    check(typeof area === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9 ]{1,47}$/.test(area));
    check(validInt(instant, 1e8) && validInt(regular, 1e8));
    return { area: area.trim().replace(/ +/g, ' '), instant, regular };
  });
  check(new Set(vouchers.map(v => v.code)).size === vouchers.length);
  check(new Set(zones.map(z => z.area.toLowerCase())).size === zones.length);
  return { revision: config.revision + 1, banner: config.banner.trim(), vouchers, flash, zones };
}

// Return only the counters. The inventory record also contains customers' addresses.
const OFFERS_SCRIPT = `
local key=KEYS[1] .. ':offers'
local raw=redis.call('GET',key)
local revision=raw and cjson.decode(raw).revision or 0
if ARGV[1]~='' then
  if tonumber(ARGV[1])~=revision then return 'conflict' end
  raw=ARGV[2]
end
local uses={}
if raw then
  local inventory=redis.call('GET',KEYS[1])
  if inventory then uses=cjson.decode(inventory).offerUses or {} end
end
local time=redis.call('TIME')
local reply=cjson.encode({raw=raw,uses=uses,now=tonumber(time[1])*1000+math.floor(tonumber(time[2])/1000)})
if ARGV[1]~='' then redis.call('SET',key,raw) end
return reply`;

async function loadOrSave(next) {
  const env = process.env;
  const kv = env.KV_REST_API_URL && env.KV_REST_API_TOKEN
    ? { url: env.KV_REST_API_URL, token: env.KV_REST_API_TOKEN }
    : { url: env.UPSTASH_REDIS_REST_URL, token: env.UPSTASH_REDIS_REST_TOKEN };
  if (kv.url && kv.token) {
    const response = await inventoryCommand(kv, [
      'EVAL', OFFERS_SCRIPT, 1, 'atelier_inventory_v1', next ? next.revision - 1 : '', next ? JSON.stringify(next) : ''
    ]);
    if (response.error || typeof response.result !== 'string') throw Error();
    if (response.result === 'conflict') return null;
    const { raw, uses, now } = JSON.parse(response.result);
    return { config: raw ? JSON.parse(raw) : defaults, uses, now };
  }
  if (env.NODE_ENV === 'production' || ['production', 'preview'].includes(env.VERCEL_ENV)) throw Error();
  if (next && localOffers.config.revision !== next.revision - 1) return null;
  if (next) localOffers.config = next;
  return { ...localOffers, now: Date.now() };
}

export default async function handler(req, res) {
  setInventoryHeaders(res);
  const fail = (status, code) => res.status(status).json({ ok: false, code });
  if (!['GET', 'POST'].includes(req.method)) return fail(405, 'METHOD_NOT_ALLOWED');
  const admin = req.method === 'POST' || req.query?.admin === '1' || new URL(req.url || '/', 'http://localhost').searchParams.get('admin') === '1';
  if (admin) {
    const status = authorizeInventoryAdmin(req);
    if (status) return fail(status, status === 401 ? 'UNAUTHORIZED' : 'ADMIN_UNAVAILABLE');
  }
  let next;
  if (req.method === 'POST') {
    try {
      const body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
      if (Buffer.byteLength(body) > 32768) return fail(413, 'PAYLOAD_TOO_LARGE');
      next = validate(JSON.parse(body));
    } catch {
      return fail(400, 'INVALID_OFFERS');
    }
  }
  try {
    const data = await loadOrSave(next);
    if (!data) return fail(409, 'REVISION_CONFLICT');
    if (next) await recordActivity(req,'Promo dan tarif','Revisi '+next.revision);
    const { config, uses, now } = data;
    function visible(item, key) {
      if (!item) return null;
      const used = uses[key] || 0;
      if (admin) return { limit: 0, endsAt: 0, ...item, used };
      if (!item.active || (item.endsAt && item.endsAt <= now) || (item.limit && used >= item.limit)) return null;
      return item;
    }
    const flash = visible(config.flash, 'f:' + config.flash?.startsAt);
    const vouchers = config.vouchers.map(v => visible(v, 'v:' + v.code)).filter(Boolean);
    return res.status(200).json({ ok: true, serverTime: now, offers: { ...config, flash, vouchers } });
  } catch {
    return fail(503, 'STORAGE_UNAVAILABLE');
  }
}
