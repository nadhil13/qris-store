import { createHash, timingSafeEqual } from 'node:crypto';
import { bodyOf, command, storage, ownedOrder, execute, review, changed } from './lib/_ledger.js';

const sessions = new Map();
const pending = new Map();
function asWib(ms) {
  return new Date(ms+25200000).toISOString().slice(0,19).replace('T',' ')+' +0700';
}
async function createSession(order,host,headers) {
  const kv = storage();
  const key = 'atelier_snap:'+host+':'+order.invoice;
  const existing = kv ? await command(kv,'GET',key) : sessions.get(key);
  if (existing) return existing;
  const response = await fetch(host+'/snap/v1/transactions',{
    method:'POST',headers,redirect:'error',signal:AbortSignal.timeout(7500),
    body:JSON.stringify({
      transaction_details:{order_id:order.invoice,gross_amount:order.totals.total},
      expiry:{start_time:asWib(order.createdAt),unit:'minute',duration:10}
    })
  });
  if (!response.ok) throw Error();
  const link = new URL((await response.json()).redirect_url);
  if (link.origin !== host || link.username || link.password) throw Error();
  if (kv) await command(kv,'SET',key,link.href,'EX',600);
  else {
    sessions.set(key,link.href);
    setTimeout(()=>sessions.delete(key),600000).unref();
  }
  return link.href;
}
export default async function handler(req,res,{localExecutor}={}) {
  const receivedAt=Date.now();
  res.setHeader('Cache-Control','no-store');
  const fail = status => res.status(status).json({ok:false});
  const send = data => res.status(200).json({ok:true,...data});
  if (req.method!=='POST') return fail(405);
  const secret = process.env.MIDTRANS_SERVER_KEY?.trim();
  if (!secret || process.env.MIDTRANS_ENABLED!=='true') return fail(503);
  const domain = process.env.MIDTRANS_PRODUCTION==='true' ? 'midtrans.com' : 'sandbox.midtrans.com';
  const headers = {Authorization:'Basic '+Buffer.from(secret+':').toString('base64'),Accept:'application/json','Content-Type':'application/json'};
  const body = bodyOf(req);
  try {
    if (body.action==='start') {
      const {order} = await ownedOrder(body,localExecutor);
      if (!order || order.payment.gateway!=='midtrans') return fail(404);
      if (order.status!=='awaiting_payment' || order.expiresAt<=Date.now()) return fail(409);
      if (!pending.has(order.id)) pending.set(order.id,createSession(order,'https://app.'+domain,headers).finally(()=>pending.delete(order.id)));
      return send({url:await pending.get(order.id)});
    }
    const {order_id:invoice,status_code:code,gross_amount:gross,signature_key:signature} = body;
    if (!/^AN\d+-\d+$/.test(invoice) || !/^\d{3}$/.test(code) || !/^\d+(\.00)?$/.test(gross) || !/^[\da-f]{128}$/i.test(signature)) return fail(400);
    const expected = createHash('sha512').update(invoice+code+gross+secret).digest();
    if (!timingSafeEqual(expected,Buffer.from(signature,'hex'))) return fail(401);
    const response = await fetch('https://api.'+domain+'/v2/'+invoice+'/status',{headers,redirect:'error',signal:AbortSignal.timeout(7500)});
    if (!response.ok) return fail(503);
    const tx = await response.json();
    if (tx.order_id!==invoice || !tx.transaction_id || tx.transaction_id!==body.transaction_id) return fail(409);
    if (!['settlement','capture'].includes(tx.transaction_status) || (tx.fraud_status && tx.fraud_status!=='accept') ||
        (tx.transaction_status==='capture' && tx.fraud_status!=='accept')) return send({verified:false});
    const amount = Number(tx.gross_amount);
    if (!Number.isSafeInteger(amount) || amount<=0) return fail(409);
    const merchantAt = Date.parse(String(tx.settlement_time).replace(' ','T')+'+07:00');
    const input = {action:'webhook_confirm',invoice,amount,reference:tx.transaction_id,confirmedBy:'midtrans',receivedAt,
      ...(Number.isFinite(merchantAt) ? {merchantAt} : {})};
    if (tx.currency!=='IDR' || amount!==Number(gross)) {
      await review(input,tx.currency!=='IDR' ? 'CURRENCY_MISMATCH' : 'AMOUNT_MISMATCH');
      return send({verified:false});
    }
    const result = await execute(input,localExecutor);
    if (!result.ok) {
      if (result.status>=500) return fail(503);
      await review(input,result.code);
      return send({verified:false});
    }
    await changed(input,result);
    return send({verified:true});
  } catch (error) { return fail(error.status===400 ? 400 : 503); }
}
