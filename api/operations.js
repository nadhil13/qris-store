import { authorizeInventoryAdmin, setInventoryHeaders } from './inventory.js';
import {
  identifyCashier, createCashier, revokeCashier, readOperations,
  recordActivity, saveCost, saveThreshold, saveExpense
} from './lib/_operations-store.js';

export { recordActivity };

export default async function handler(req, res) {
  setInventoryHeaders(res);
  const error = (status, code) => res.status(status).json({ ok: false, code });
  const success = data => res.status(200).json({ ok: true, ...data });
  try {
    if (!['GET', 'POST'].includes(req.method)) return error(405, 'METHOD_NOT_ALLOWED');
    const status = authorizeInventoryAdmin(req);
    if (status === 503) return error(status, 'ADMIN_UNAVAILABLE');
    if (status) {
      const cashier = await identifyCashier(req);
      if (!cashier) return error(401, 'UNAUTHORIZED');
      return req.method === 'GET' ? success(cashier) : error(403, 'FORBIDDEN');
    }
    if (req.method === 'GET') return success(await readOperations());
    const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    if (Buffer.byteLength(raw || '') > 4096) return error(413, 'PAYLOAD_TOO_LARGE');
    let body;
    try { body = JSON.parse(raw); } catch { return error(400, 'INVALID_REQUEST'); }
    const { action, id, name, productId, cost, threshold, date, amount } = body || {};
    const validAmount = n => Number.isSafeInteger(n) && n >= 0 && n <= 1e9;
    if (action === 'create_cashier' && typeof name === 'string' && name.trim() && name.length <= 64) {
      const result = await createCashier(name.trim());
      await recordActivity(req, action, name.trim() + ' · ' + result.account.id.slice(-6));
      return success(result);
    }
    if (action === 'revoke_cashier' && typeof id === 'string' && /^[a-f0-9]{24}$/.test(id)) {
      if (!await revokeCashier(id)) return error(404, 'ACCOUNT_NOT_FOUND');
      await recordActivity(req, action, id.slice(-6));
    } else if (action === 'cost' && typeof productId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(productId) && validAmount(cost)) {
      await saveCost(productId, cost);
      await recordActivity(req, action, productId + ' · Rp' + cost);
    } else if (action === 'expense' && typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
      && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date && validAmount(amount)) {
      await saveExpense(date, amount);
      await recordActivity(req, action, date + ' · Rp' + amount);
    } else if (action === 'threshold' && validAmount(threshold)) {
      await saveThreshold(threshold);
      await recordActivity(req, action, threshold);
    } else return error(400, 'INVALID_REQUEST');
    return success({});
  } catch {
    return error(503, 'STORAGE_UNAVAILABLE');
  }
}
