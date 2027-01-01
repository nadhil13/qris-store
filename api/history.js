import { authorizeInventoryAdmin } from './inventory.js';
import { bodyOf, execute, ownedOrder, putOnce, readFields, resolveReview, reviews } from './lib/_ledger.js';
import { recordActivity } from './lib/_operations-store.js';

const dateStart = date => /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(date+'T00:00:00+07:00') : NaN;
export default async function handler(req,res,{localExecutor}={}) {
  res.setHeader('Cache-Control','private, no-store');
  const fail = (status=400) => res.status(status).json({ok:false});
  const success = data => res.status(200).json({ok:true,...data});
  try {
    const body = bodyOf(req);
    if (req.method === 'POST' && body.action === 'display') {
      const result = await ownedOrder(body,localExecutor);
      if (!result.ok || result.order.status !== 'awaiting_payment' || result.order.payment.method !== 'qris' || result.order.payment.gateway) return fail(404);
      await putOnce('atelier_qr',body.id,Date.now());
      return success();
    }
    const status = authorizeInventoryAdmin(req);
    if (status) return fail(status);
    if (req.method === 'POST') {
      if (body.action === 'seen' && /^inv_[\w-]{1,76}$/.test(body.id)) {
        await putOnce('atelier_seen',body.id,Date.now());
        return success();
      }
      if (body.action === 'resolve' && /^[a-f0-9]{64}$/.test(body.key) && typeof body.note === 'string' && body.note.trim() && body.note.length <= 300) {
        if (!await resolveReview(body.key,body.note.trim())) return fail(409);
        await recordActivity(req,'Rekonsiliasi',body.key.slice(0,10)+' · '+body.note.trim());
        return success();
      }
      return fail();
    }
    if (req.method !== 'GET') return fail(405);
    const p = new URL(req.url,'http://localhost').searchParams;
    const limit = Number(p.get('limit') || 20);
    const page = Number(p.get('page') || 1);
    const start = p.get('from') ? dateStart(p.get('from')) : 0;
    const untilMs = p.get('to') ? dateStart(p.get('to'))+86400000 : 8640000000000000;
    const q = (p.get('q') || '').trim().toLowerCase();
    const filter = p.get('status') || '';
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000000 || !Number.isInteger(limit) || limit<1 || limit>100 ||
        !(start < untilMs) || q.length>80 || filter.length>32) return fail();
    const result = await execute({action:'history',q,status:filter,start,untilMs,limit,offset:(page-1)*limit},localExecutor);
    if (!result.ok) return fail(503);
    if (p.get('monitor') === '1') {
      const ids = result.orders.map(o=>o.id);
      const [qr,seen,queue] = await Promise.all([readFields('atelier_qr',ids),readFields('atelier_seen',ids),reviews()]);
      result.orders.forEach((o,i)=>{o.qrAt=qr[i]; o.adminAt=seen[i];});
      result.queue=queue;
      result.gateway=Boolean(process.env.MIDTRANS_ENABLED==='true' && process.env.MIDTRANS_SERVER_KEY);
      result.telegram=Boolean(process.env.TELEGRAM_CHAT_ID && process.env.TELEGRAM_BOT_TOKEN);
      result.persistent=!localExecutor;
    }
    return success(result);
  } catch (error) { return fail(error.status===400 ? 400 : 503); }
}
