import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { inventoryCommand } from './_inventory-kv.js';

export const bus = new EventEmitter().setMaxListeners(0);
export const channel = id => id ? 'atelier.order.' + id : 'atelier.admin';
export function storage() {
  const e = process.env;
  if (e.KV_REST_API_URL && e.KV_REST_API_TOKEN) return {url:e.KV_REST_API_URL,token:e.KV_REST_API_TOKEN};
  if (e.UPSTASH_REDIS_REST_URL && e.UPSTASH_REDIS_REST_TOKEN) return {url:e.UPSTASH_REDIS_REST_URL,token:e.UPSTASH_REDIS_REST_TOKEN};
  if (e.NODE_ENV === 'production' || ['production','preview'].includes(e.VERCEL_ENV)) throw Error('Storage unavailable');
}
export async function command(kv, ...args) {
  const reply = await inventoryCommand(kv, args);
  if (reply.error || reply.result === undefined) throw Error('Storage unavailable');
  return reply.result;
}
export function bodyOf(req) {
  const raw = req.body;
  if (Buffer.byteLength(typeof raw === 'string' ? raw : JSON.stringify(raw || {})) > 32768) return {};
  try { return (typeof raw === 'string' ? JSON.parse(raw) : raw) || {}; } catch { return {}; }
}
export async function execute(input, localExecutor) {
  if (localExecutor) return localExecutor(input);
  const { INVENTORY_SCRIPT, INVENTORY_SEED_PRODUCTS } = await import('../inventory.js');
  return JSON.parse(await command(storage(),'EVAL',INVENTORY_SCRIPT,2,'atelier_inventory_v1','atelier_settings',
    JSON.stringify({...input,seedProducts:INVENTORY_SEED_PRODUCTS})));
}
export async function ownedOrder({id,capability},localExecutor) {
  const { parseInventoryInput } = await import('../inventory.js');
  return execute(parseInventoryInput({method:'GET',query:{action:'order',id,capability}}).input,localExecutor);
}

const memory = new Map();
const queue = 'atelier_reviews_v1';
export async function putOnce(group,key,value) {
  const kv = storage();
  if (kv) return Boolean(await command(kv,'HSETNX',group,key,JSON.stringify(value)));
  if (!memory.has(group)) memory.set(group,new Map());
  const entries = memory.get(group);
  if (entries.has(key)) return false;
  entries.set(key,value);
  return true;
}
export async function readFields(group,keys) {
  if (!keys.length) return [];
  const kv = storage();
  if (!kv) return keys.map(k=>memory.get(group)?.get(k));
  return (await command(kv,'HMGET',group,...keys)).map(x=>x && JSON.parse(x));
}
export async function review(input,code) {
  if (!['ORDER_NOT_FOUND','AMOUNT_MISMATCH','AMBIGUOUS_AMOUNT','INVOICE_MISMATCH','REFERENCE_CONFLICT',
    'PAYMENT_METHOD_MISMATCH','INVALID_TRANSITION','CURRENCY_MISMATCH','LATE_PAYMENT'].includes(code)) return;
  const {invoice='',id='',amount,reference='',receivedAt:at,confirmedBy:source} = input;
  const key = createHash('sha256').update(JSON.stringify([invoice,id,amount,reference,source,code,reference ? 0 : at])).digest('hex');
  if (await putOnce(queue,key,{key,invoice,id,amount,reference,at,source,code})) await notifyReview();
}
async function notifyReview() {
  bus.emit(channel());
  const kv=storage();
  if (kv) await command(kv,'PUBLISH',channel(),'changed').catch(()=>{});
}
export async function reviews() {
  const kv = storage();
  const rows = kv ? (await command(kv,'HVALS',queue)).map(x=>JSON.parse(x)) : [...(memory.get(queue)?.values() || [])];
  const done = await readFields(queue+':done',rows.map(r=>r.key));
  return rows.filter((_,i)=>!done[i]).sort((a,b)=>b.at-a.at);
}
export async function resolveReview(key,note) {
  if (!(await readFields(queue,[key]))[0]) return false;
  const saved=await putOnce(queue+':done',key,{at:Date.now(),note});
  if (saved) await notifyReview();
  return saved;
}
export async function changed(input,result) {
  const order = result.order;
  if (!order || !['reserve','confirm','webhook_confirm','advance','cancel','cancel_own'].includes(input.action)) return;
  bus.emit(channel(order.id));
  bus.emit(channel());
  const { TELEGRAM_CHAT_ID: chat_id, TELEGRAM_BOT_TOKEN: token } = process.env;
  if (!chat_id || !token || !['awaiting_payment','paid'].includes(order.status)) return;
  try {
    const key = order.id + '.' + order.status;
    if (!await putOnce('atelier_telegram_v1',key,Date.now())) return;
    const text = [order.status === 'paid' ? 'Pembayaran diterima' : 'Pesanan baru',order.invoice,
      'Rp ' + order.totals.total.toLocaleString('id-ID')].join(' · ');
    const reply = await fetch('https://api.telegram.org/bot'+token+'/sendMessage',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id,text}),signal:AbortSignal.timeout(2200)
    });
    if (!reply.ok) throw Error();
  } catch { console.warn('Notifikasi Telegram gagal dikirim'); }
}
