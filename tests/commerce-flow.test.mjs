import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import events from '../api/events.js';
import gateway from '../api/gateway.js';
import history from '../api/history.js';
import operations from '../api/operations.js';
import cart from '../api/cart-sync.js';
import webhook from '../api/qris-webhook.js';
import { parseInventoryInput, parseStaffInventoryInput, INVENTORY_SCRIPT } from '../api/inventory.js';
import { createLocalInventoryEngine } from '../api/lib/_local-inventory.js';
import { command } from '../api/lib/_ledger.js';
import { salesReport } from '../scripts/core/sales-report.js';
import { timeline } from '../scripts/core/intelligence.js';
import { invoicePdf, reorder, arrivalEstimate } from '../scripts/core/buyer.js';

const env=process.env;
for (const name of ['NODE_ENV','VERCEL_ENV','VERCEL','KV_REST_API_URL','UPSTASH_REDIS_REST_URL','TELEGRAM_BOT_TOKEN','MIDTRANS_ENABLED','MIDTRANS_PRODUCTION']) delete env[name];
const admin=env.INVENTORY_ADMIN_TOKEN=randomUUID();
const secret=env.QRIS_WEBHOOK_SECRET=randomUUID();
const products=[{id:'kopi',name:'Kopi',price:18000,stock:null}];
const capability='a'.repeat(64);
const reserve=id=>parseInventoryInput({method:'POST',body:{
  action:'reserve',id,capability,items:[{productId:'kopi',qty:1}],customer:{name:'Nina',phone:'081234567890'},shippingId:'pickup'
}}).input;
let now=Date.now();
const localExecutor=createLocalInventoryEngine({getSettings:()=>({products}),nowFn:()=>now}).execute;
const headers=token=>({authorization:'Bearer '+token,'content-type':'application/json'});
async function call(handler,body,token=admin,url='/') {
  const res={setHeader(){},status(code){this.code=code;return this;},json(data){this.data=data;}};
  await handler({method:body?'POST':'GET',body,headers:headers(token),url},res,{localExecutor});
  return {code:res.code,...res.data};
}

test('buyer markers, owner-only history, mismatches, late payments, and idempotent review',async()=>{
  const id='inv_timeline';
  const {order}=localExecutor(reserve(id));
  const invoice=order.invoice;
  const amount=order.totals.total;
  assert.equal((await call(history,null,'bad')).code,401);
  assert.equal((await call(history,{action:'display',id,capability:'z'.repeat(64)})).code,404);
  assert.ok((await call(history,{action:'display',id,capability})).ok);
  const mismatch={amount:amount+1,invoice,reference:'amount-mismatch'};
  for (let i=0;i<2;i++) assert.equal((await call(webhook,mismatch,secret)).code,'AMOUNT_MISMATCH');
  const read=()=>call(history,null,admin,'/?monitor=1&limit=1&q='+invoice.toLowerCase());
  const first=await read();
  assert.equal(first.queue.length,1);
  assert.equal(first.orders[0].status,'awaiting_payment');
  const resolve={action:'resolve',key:first.queue[0].key,note:'Disesuaikan di laporan merchant'};
  assert.equal((await call(history,resolve,'bad')).code,401);
  assert.ok((await call(history,resolve)).ok);
  assert.equal((await call(history,resolve)).code,409);
  now=Date.now();
  assert.ok((await call(webhook,{invoice,amount,merchantAt:now-300,reference:'test-paid'},secret)).ok);
  assert.ok((await call(history,{action:'seen',id})).ok);
  const report=await read();
  assert.equal(report.queue.length,0);
  const paid=report.orders[0];
  assert.ok(paid.adminAt && paid.qrAt && paid.payment.merchantAt && paid.payment.webhookAt && paid.payment.paidAt);
  assert.ok(!JSON.stringify(report).includes('capabilityHash'));
  assert.match(timeline(paid),/Merchant hingga admin/);
  assert.match(invoicePdf(paid,{name:'Kopi'}),/^%PDF-1.4/);
  assert.equal(reorder(paid.items,products,[]).added,1);
  assert.match(arrivalEstimate(paid,now),/30 menit/);
  assert.equal((await call(history,null,admin,'/?status=cancelled')).total,0);
  assert.equal((await call(history,null,admin,'/?from=2099-01-01')).total,0);
  assert.equal((await call(history,null,admin,'/?page=2&limit=1')).orders.length,0);
  const late=localExecutor(reserve('inv_late')).order;
  now+=610000;
  assert.equal((await call(webhook,{amount,invoice:late.invoice,reference:'late'},secret)).code,'INVALID_TRANSITION');
  assert.equal((await read()).queue[0].code,'INVALID_TRANSITION');
  now=Date.now();
});

test('Midtrans sandbox checkout uses stored amount, verified status and exact order; Telegram is deduplicated',async t=>{
  const key=env.MIDTRANS_SERVER_KEY=randomUUID();
  env.MIDTRANS_ENABLED='true';
  env.TELEGRAM_BOT_TOKEN='mock';
  env.TELEGRAM_CHAT_ID='mock';
  t.after(()=>{delete env.MIDTRANS_ENABLED;delete env.MIDTRANS_SERVER_KEY;delete env.TELEGRAM_BOT_TOKEN;});
  const id='inv_snap';
  const {order}=localExecutor(reserve(id));
  const invoice=order.invoice;
  const amount=order.totals.total;
  assert.equal(order.payment.gateway,'midtrans');
  assert.equal(localExecutor({action:'confirm',id}).code,'PAYMENT_METHOD_MISMATCH');
  assert.equal(localExecutor({action:'webhook_confirm',invoice,amount}).code,'PAYMENT_METHOD_MISMATCH');
  let count=0,notified=0;
  const tx={order_id:invoice,status_code:'200',transaction_id:'snap-reference',currency:'IDR',gross_amount:amount+'.00',transaction_status:'pending'};
  const signature=createHash('sha512').update(invoice+'200'+tx.gross_amount+key).digest('hex');
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if (url.startsWith('https://api.telegram.org/')) {notified++;return Response.json({ok:true});}
    if (url.endsWith('/transactions')) {
      count++;
      assert.equal(JSON.parse(options.body).transaction_details.gross_amount,amount);
      return Response.json({redirect_url:'https://app.sandbox.midtrans.com/snap/test'});
    }
    assert.equal(url,'https://api.sandbox.midtrans.com/v2/'+invoice+'/status');
    return Response.json(tx);
  });
  for(let i=0;i<2;i++) assert.ok((await call(gateway,{action:'start',id,capability,amount:5})).url);
  assert.equal(count,1);
  assert.equal((await call(gateway,{...tx,signature_key:'a'.repeat(128)})).code,401);
  const callback=()=>call(gateway,{...tx,signature_key:signature});
  assert.equal((await callback()).verified,false);
  tx.transaction_status='settlement';
  assert.equal((await callback()).verified,true);
  assert.equal((await callback()).verified,true);
  assert.equal(notified,1);
  assert.equal(localExecutor(reserve(id)).order.payment.confirmedBy,'midtrans');
});

test('cashier can accept cash, cannot access owner history, and loses access after revocation',async()=>{
  const {token,account}=await call(operations,{action:'create_cashier',name:'Kasir A'});
  assert.equal((await call(operations,null,token)).role,'cashier');
  assert.equal((await call(history,null,token)).code,401);
  const pos={action:'pos',id:'inv_cash',capability,items:[{productId:'kopi',qty:1}],expectedTotal:18000};
  const parse=body=>parseStaffInventoryInput({method:'POST',headers:headers(token),body});
  assert.equal((await parse({action:'cancel'})).status,401);
  const cash=localExecutor((await parse(pos)).input);
  assert.equal(cash.order.payment.method,'cash');
  for (const period of ['daily','weekly','monthly']) {
    const data=salesReport([cash.order],{costs:[{productId:'kopi',cost:8000,at:now}]},period,now);
    assert.equal(data.profit,10000);
    assert.equal(data.top[0].qty,1);
  }
  assert.ok((await call(operations,{action:'revoke_cashier',id:account.id})).ok);
  assert.equal((await parse(pos)).status,401);
});
test('shared cart detects simultaneous writes on two devices',async()=>{
  const lines=[{productId:'kopi',variant:'',qty:1}];
  const {token,revision}=await call(cart,{action:'create',lines});
  assert.ok(token);
  assert.deepEqual((await call(cart,{action:'read'},token)).lines,lines);
  const updates=await Promise.all([2,3].map(qty=>call(cart,{action:'save',revision,lines:[{...lines[0],qty}]},token)));
  assert.deepEqual(updates.map(u=>u.code).sort(),[200,'REVISION_CONFLICT']);
});

test('SSE requires credentials and relays only change notifications from the matching Redis channel',async t=>{
  env.KV_REST_API_URL='https://redis.invalid';
  env.KV_REST_API_TOKEN=randomUUID();
  t.after(()=>{delete env.KV_REST_API_URL;delete env.KV_REST_API_TOKEN;});
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'https://redis.invalid/subscribe/atelier.admin');
    assert.equal(options.headers.Authorization,'Bearer '+env.KV_REST_API_TOKEN);
    const stream=new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from('data: subscribe,atelier.admin,1\n\ndata: message,atelier.admin,cha'));
        controller.enqueue(Buffer.from('nged\n\n'));
        controller.close();
      }
    });
    return new Response(stream,{headers:{'Content-Type':'text/event-stream'}});
  });
  const connect=async(token,body)=>{
    const res=Object.assign(new EventEmitter(),{
      code:200,output:'',status(code){this.code=code;return this;},setHeader(){},
      write(chunk){this.output+=chunk;},end(){this.writableEnded=true;}
    });
    await events({method:'POST',body,headers:headers(token)},res,{localExecutor});
    return res;
  };
  assert.equal((await connect('wrong',{admin:true})).code,401);
  assert.equal((await connect('',{id:'missing',capability})).code,404);
  const feed=await connect(admin,{admin:true});
  assert.equal(feed.output,'data: ready\n\ndata: changed\n\n');
});

test('Redis archives terminal orders, keeps buyer access, deduplicates retries and retains a daily snapshot',{
  skip:!env.INVENTORY_TEST_REDIS_URL
},async()=>{
  assert.match(env.INVENTORY_TEST_REDIS_URL,/^http:\/\/127\.0\.0\.1:\d+\/$/);
  const kv={url:env.INVENTORY_TEST_REDIS_URL,token:env.INVENTORY_TEST_REDIS_TOKEN};
  const key='test:'+randomUUID();
  const run=async input=>JSON.parse(await command(kv,'EVAL',INVENTORY_SCRIPT,2,key,key+'settings',JSON.stringify({...input,seedProducts:products})));
  await run(reserve('inv_first'));
  const state=JSON.parse(await command(kv,'GET',key));
  const record=state.orders.inv_first;
  record.order.status='expired';
  record.order.expiresAt=record.order.updatedAt=Date.now()-32*86400000;
  state.holds={};
  state.sequence=5000;
  for (let i=2;i<=5000;i++) state.orders['inv_'+i]={...record,fingerprint:reserve('inv_'+i).fingerprint,sequence:i,order:{...record.order,id:'inv_'+i,invoice:'old-'+i}};
  await command(kv,'SET',key,JSON.stringify(state));
  const next=await run(reserve('inv_latest'));
  assert.ok(next.ok);
  const list=await run({action:'history',status:'',q:'',start:0,untilMs:Date.now()+10000,offset:0,limit:100});
  assert.equal(list.total,5001);
  assert.equal(list.archived,100);
  assert.equal(list.orders[0].id,'inv_latest');
  const [id]=await command(kv,'HKEYS',key+':archive');
  const prior=await run(reserve(id));
  assert.equal(prior.order.status,'expired');
  const owned=await run({action:'order',id,capabilityHash:record.capabilityHash});
  assert.equal(owned.order.invoice,prior.order.invoice);
  const group=await run({action:'order_batch',queries:[{id,capabilityHash:record.capabilityHash},
    {id,capabilityHash:'wrong'},{id:'missing',capabilityHash:record.capabilityHash},
    {id:'inv_latest',capabilityHash:record.capabilityHash}]});
  assert.deepEqual(group.orders.map(o=>o && o.id),[id,false,false,'inv_latest']);
  assert.equal((await run({action:'order',id,capabilityHash:'wrong'})).code,'ORDER_NOT_FOUND');
  assert.equal(prior.stock.revision,next.stock.revision);
  const correct={action:'webhook_confirm',amount:next.order.totals.total,invoice:next.order.invoice,reference:'verified'};
  const replies=await run({action:'webhook_batch',queries:[
    {...correct,amount:1},correct,{...correct,reference:'other'},correct
  ]});
  assert.deepEqual(replies.entries.map(e=>e.code || e.order.status),['AMOUNT_MISMATCH','paid','REFERENCE_CONFLICT','paid']);
  assert.equal(replies.entries[3].stock.revision,next.stock.revision+1);
  assert.ok(await command(kv,'HGET',key+':daily:'+Math.floor(Date.now()/86400000),'inventory'));
});
