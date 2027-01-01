import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright-core');
for (const key of ['KV_REST_API_URL', 'UPSTASH_REDIS_REST_URL', 'VERCEL_ENV', 'VERCEL']) delete process.env[key];
delete process.env.MIDTRANS_ENABLED;
delete process.env.TELEGRAM_BOT_TOKEN;
process.env.NODE_ENV = 'development';
if (process.argv.includes('--redis')) {
  assert.match(process.env.INVENTORY_TEST_REDIS_URL, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.ok(process.env.INVENTORY_TEST_REDIS_TOKEN);
  process.env.KV_REST_API_URL = process.env.INVENTORY_TEST_REDIS_URL;
  process.env.KV_REST_API_TOKEN = process.env.INVENTORY_TEST_REDIS_TOKEN;
  process.env.NODE_ENV = 'production';
}
process.env.QRIS_WEBHOOK_SECRET = randomUUID();
process.env.INVENTORY_ADMIN_TOKEN = randomUUID();
const { handleRequest } = await import('../server.js');
const server = http.createServer(handleRequest);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = await chromium.launch({channel: 'chrome', headless: true}).catch(err => {
  server.close();
  throw err;
});
const issues = new Set();
const check = (condition, label) => { if (!condition) issues.add(label); };
const post = async (path, body, token = process.env.INVENTORY_ADMIN_TOKEN) => {
  const res = await fetch(origin + '/api/' + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const result = await res.json();
  assert.equal(res.ok, true, result.code);
  return result.order;
};
async function open(width, path = '/', serviceWorkers = 'block', context) {
  const page = context ? await context.newPage() : await browser.newPage({viewport: {width, height: 800}, serviceWorkers});
  if (context) await page.setViewportSize({width,height:740});
  page.setDefaultTimeout(4500);
  page.on('pageerror', err => issues.add(err.message));
  page.on('console', msg => {
    if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) issues.add(msg.text().slice(0, 120));
  });
  await (context ? page : page.context()).route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await page.goto(origin + path);
  await page.waitForSelector('#product-grid .card-title-btn', {state:'attached'});
  if (serviceWorkers === 'allow') return page;
  await page.route(origin+'/audit-axe.js', route => route.fulfill({path: require.resolve('axe-core/axe.min.js'),contentType:'text/javascript'}));
  await page.addScriptTag({url:'/audit-axe.js'});
  return page;
}
async function audit(page, name) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    await Promise.allSettled(document.getAnimations().filter(a=>a.effect.getTiming().iterations===1).map(a=>a.finished));
  });
  if (process.env.SNAPSHOTS) await page.screenshot({path:join(tmpdir(),'atelier-web-qa',name+'.png')});
  const results = await page.evaluate(async () => {
    const root = document.querySelector('.open[role=dialog], .modal-backdrop.open') || document.body;
    const problems = [];
    if (document.documentElement.scrollWidth > innerWidth) problems.push('overflow page');
    for (const el of root.querySelectorAll('*')) {
      if (el.closest('[inert],.sr-only') || !el.clientWidth || !el.clientHeight || getComputedStyle(el).clip !== 'auto') continue;
      const id = el.id || el.classList[0] || el.tagName;
      if (el.scrollWidth > el.clientWidth + 2 && !['auto','scroll'].includes(getComputedStyle(el).overflowX)
        && el.matches('button,a[href],label,p,h1,h2,h3,h4,.hero-grid,.story-stage-pin,#filosofi,[role=dialog]'))
        problems.push('overflow ' + id + ' ' + el.clientWidth + '/' + el.scrollWidth);
      if (el.matches('button,a[href],select,input:not([type=checkbox])') && (el.offsetHeight < 44 || el.offsetWidth < 44))
        problems.push('target ' + id + ' ' + el.offsetWidth + 'x' + el.offsetHeight);
    }
    const {violations} = await axe.run({preload:false,runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}});
    for (const rule of violations) {
      for (const node of rule.nodes.slice(0,3)) problems.push(rule.id + ' ' + node.target + ' ' + (node.any[0]?.message || '').slice(0,110));
    }
    return [...new Set(problems)];
  });
  console.log(name, results);
  for (const result of results) issues.add(name+' '+result);
}
async function reserveFromHero(page) {
  await page.click('#hero-showcase-btn');
  await page.click('#header-cart-btn:visible, #mob-nav-cart:visible');
  await page.fill('#customer-name', 'Pengujian lokal');
  await page.fill('#customer-phone', '081234567890');
  await page.click('[data-shipping-id=pickup]');
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/api/inventory') && r.request().method() === 'POST'),
    page.click('#btn-checkout')
  ]);
  const {order, code} = await response.json();
  assert.ok(order, code);
  await page.waitForSelector('#qris-svg-container svg');
  return order;
}
async function verifyHostedCheckout() {
  const buyer=await open(390);
  const original=globalThis.fetch;
  const key=process.env.MIDTRANS_SERVER_KEY=randomUUID();
  process.env.MIDTRANS_ENABLED='true';
  process.env.MIDTRANS_PRODUCTION='false';
  let payment;
  globalThis.fetch=async (url,options)=>{
    if (String(url).startsWith('https://app.sandbox.midtrans.com/')) {
      const {order_id,gross_amount}=JSON.parse(options.body).transaction_details;
      payment={order_id,gross_amount:gross_amount+'.00',currency:'IDR',transaction_id:randomUUID(),transaction_status:'settlement',status_code:'200'};
      return Response.json({redirect_url:'https://app.sandbox.midtrans.com/snap/test'});
    }
    if (String(url).startsWith('https://api.sandbox.midtrans.com/')) return Response.json(payment);
    return original(url,options);
  };
  try {
    await buyer.click('#hero-showcase-btn');
    await buyer.click('#header-cart-btn:visible, #mob-nav-cart:visible');
    await buyer.fill('#customer-name','Pengujian gateway');
    await buyer.fill('#customer-phone','081234567890');
    await buyer.click('[data-shipping-id=pickup]');
    await buyer.click('#btn-checkout');
    await buyer.waitForSelector('#qris-svg-container a');
    await audit(buyer,'midtrans');
    assert.equal(await buyer.locator('#qris-svg-container svg').count(),0);
    assert.equal(await buyer.locator('.qris-phone-helper-card').isVisible(),false);
    const signature_key=createHash('sha512').update(payment.order_id+'200'+payment.gross_amount+key).digest('hex');
    await post('gateway',{...payment,signature_key});
    await buyer.waitForSelector('#receipt-modal-backdrop.open');
    assert.equal(await buyer.textContent('#receipt-method'),'Midtrans');
  } finally {
    globalThis.fetch=original;
    delete process.env.MIDTRANS_ENABLED;
    delete process.env.MIDTRANS_SERVER_KEY;
    await buyer.close();
  }
}
async function verifyAdminOrders(admin) {
  const buyer = await open(1100);
  const sse=buyer.waitForResponse(response=>response.url()===origin+'/api/events');
  const automatic = await reserveFromHero(buyer);
  assert.match((await sse).headers()['content-type'],/^text\/event-stream/);
  await admin.waitForSelector('[data-admin-row="'+automatic.invoice+'"]');
  await admin.click('.admin-section-nav-item[data-admin-section=payments]');
  const start = Date.now();
  const observed = (page, selector) => page.waitForFunction(
    ({selector, invoice}) => document.querySelector(selector)?.textContent.includes(invoice),
    {selector,invoice:automatic.invoice}
  ).then(() => Date.now() - start);
  const receipt = observed(buyer,'#receipt-modal-backdrop.open #receipt-invoice');
  const alert = observed(admin,'#admin-live-alert-banner.is-paid');
  const log = observed(admin,'#admin-webhook-activity-list').catch(() => null);
  const payment = {merchantAt:Date.now(),amount:automatic.totals.total, reference:'browser-'+automatic.id};
  await post('qris-webhook',payment,process.env.QRIS_WEBHOOK_SECRET);
  console.log('Webhook to API, buyer receipt, admin alert and log (ms)', Date.now()-start, await receipt, await alert, await log);
  check(await log, 'admin webhook log stale');
  await admin.click('[data-action=openOrdersFromAlert]');
  const row = admin.locator('[data-admin-row="'+automatic.invoice+'"]');
  await row.locator('[data-action=admin-advance-order]').waitFor();
  check(await row.evaluate(el=>el===document.activeElement),'alert did not focus the matching order');
  for (const width of [320, 768, 820, 1024, 1366, 360]) {
    await admin.setViewportSize({width,height:800});
    await audit(admin, 'orders'+width);
    check(await admin.locator('#admin-orders-table-wrap').evaluate(el=>el.scrollWidth<=el.clientWidth+1), 'orders clipped at '+width);
  }
  await admin.click('[data-action=dismissAdminAlert]');
  check(!await row.locator('.admin-badge-new').count(), 'dismissed order still marked new');
  await buyer.click('[data-action=closeReceiptModal]');
  await buyer.click('.buyer-tools [data-buyer=history]');
  await buyer.click('#buyer-body [data-buyer=reorder]');
  await buyer.waitForSelector('#cart-drawer:not([inert]) .cart-item');
  await buyer.keyboard.press('Escape');
  const manual = await reserveFromHero(buyer);
  await admin.click('[data-action=admin-confirm-payment][data-order-id="'+manual.id+'"]');
  await buyer.waitForSelector('#receipt-modal-backdrop.open');
  check(await buyer.textContent('#receipt-invoice') === manual.invoice,'manual confirmation');
  await admin.click('[data-action=admin-advance-order][data-invoice="'+manual.invoice+'"]');
  await buyer.click('[data-action=closeReceiptModal]');
  const cancelled = await reserveFromHero(buyer);
  await admin.click('[data-action=admin-cancel-order][data-order-id="'+cancelled.id+'"]');
  await admin.click('.app-dialog button[type=submit]');
  await buyer.waitForSelector('#payment-expired-banner');
  check(await buyer.locator('#btn-download-qris').isDisabled(), 'cancelled QR download');
  check(!await buyer.locator('#qris-svg-container svg').count(),'cancelled QR visible');
  await buyer.click('[data-action=restartExpiredOrder]');
  await buyer.waitForSelector('#cart-drawer.open');
  await buyer.close();
  const endpoint = origin + '/api/inventory?action=list*';
  await admin.route(endpoint, route => route.fulfill({status:503,json:{ok:false, code:'STORAGE_UNAVAILABLE'}}));
  const warned = await admin.waitForSelector('#admin-orders-error-banner',{timeout:3500}).catch(()=>null);
  check(warned, 'missed admin sync failure');
  await admin.unroute(endpoint);
  if (warned) await admin.waitForSelector('#admin-orders-error-banner',{state:'hidden'});
}
async function verifyCatalog(admin) {
  const custom = admin.locator('#admin-products-tbody tr').filter({hasText:'Menu uji lokal'});
  const save = '#admin-new-product-form button[type=submit]';
  await admin.click('[data-action=toggleAddProductForm]:not([data-arg])');
  await admin.fill('#new-prod-name','Menu uji lokal');
  await admin.fill('#new-prod-price','25000');
  await admin.click('[data-action=toggleCustomCategoryInput]');
  await admin.fill('#admin-new-category-name','Kategori uji');
  await admin.click('[data-action=addCustomProductCategory]');
  await admin.waitForSelector('#admin-new-category-box',{state:'hidden'});
  await admin.click(save);
  await admin.waitForSelector('#admin-product-form-box',{state:'hidden'});
  await custom.locator('[data-action=admin-adjust-stock]').click();
  await admin.fill('#app-dialog-input','23');
  await admin.click('.app-dialog button[type=submit]');
  await admin.waitForSelector('#toast-notification:has-text("Stok tersimpan")');
  await custom.locator('[data-action=admin-toggle-product]').click();
  await custom.getByText('Set Habis').waitFor();
  await custom.locator('[data-action=admin-edit-product]').click();
  check(await admin.inputValue('#new-prod-name')==='Menu uji lokal', 'missing product name');
  await admin.fill('#new-prod-name','Menu uji lokal revisi');
  await admin.click(save);
  await custom.getByText('Menu uji lokal revisi').waitFor();
  await custom.locator('[data-action=admin-delete-product]').click();
  await admin.click('.app-dialog button[type=submit]');
  await custom.waitFor({state:'detached'});
  console.log('Catalog create, stock, availability, edit and delete checked');
}
async function verifyOfflineAndWhatsApp() {
  const page = await open(1280, '/', 'allow');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await page.reload();
  await page.waitForSelector('#product-grid .card-title-btn');
  check(await page.evaluate(() => !!navigator.serviceWorker.controller), 'service worker inactive');
  await page.click('#hero-showcase-btn');
  await page.click('#header-cart-btn');
  await page.fill('#customer-name', 'Pengujian offline');
  await page.fill('#customer-phone', '081234567890');
  await page.click('[data-shipping-id=pickup]');
  await page.evaluate(() => { window.open = () => null; });
  await page.click('#btn-checkout-whatsapp');
  await page.waitForSelector('#checkout-whatsapp-link');
  const target = new URL(await page.getAttribute('#checkout-whatsapp-link', 'href'));
  check(target.hostname === 'wa.me' && target.searchParams.get('text').includes('No. Invoice'), 'WhatsApp fallback');
  check(await page.locator('#cart-badge').textContent() === '1','blocked popup lost cart');
  await page.context().setOffline(true);
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForSelector('#product-grid .card-title-btn');
  check(await page.locator('#cart-badge').textContent() === '1','offline reload lost cart');
  check(await page.evaluate(async () => {
    const cache = await caches.open((await caches.keys()).find(name => name.startsWith('atelier-nusantara-cache-')));
    return (await cache.keys()).every(r => !new URL(r.url).pathname.startsWith('/api/'));
  }), 'cached API response');
  await page.close();
  console.log('WhatsApp fallback and offline reload checked');
}
async function verifyBuyerControls() {
  const context = await browser.newContext({serviceWorkers:'block'});
  let reservations = 0;
  context.on('request', r => {
    if (r.url().endsWith('/api/inventory') && r.method() === 'POST' && r.postDataJSON()?.action === 'reserve') reservations++;
  });
  const original = await open(1024, '/', 'block', context);
  const first = await reserveFromHero(original);
  const qr = await original.innerHTML('#qris-svg-container');
  await original.close();
  const page = await open(360, '/', 'block', context);
  await page.click('#order-tracker-dock');
  await page.waitForSelector('#qris-svg-container svg');
  assert.equal(await page.innerHTML('#qris-svg-container'),qr);
  await page.click('[data-action=closeCheckoutModal]');
  await page.click('#mob-nav-cart');
  await page.click('#btn-checkout');
  await page.waitForSelector('#order-tracker-modal-backdrop.open');
  assert.equal(await page.textContent('#tracker-invoice'),first.invoice);
  await page.click('[data-action=closeOrderTrackerModal]');
  await page.click('#mob-nav-cart');
  await page.click('#cart-resume');
  await page.waitForSelector('#qris-svg-container svg');
  assert.equal(await page.textContent('#payment-invoice-number'),first.invoice);
  assert.equal(reservations,1);
  await page.click('[data-action=trackPayment]');
  await page.waitForSelector('#order-tracker-modal-backdrop.open');
  await audit(page,'tracking');
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{window.copiedCode=value;}}}));
  await page.click('[data-action=copyOrderCode]');
  assert.equal(await page.evaluate(()=>window.copiedCode),first.invoice);
  await page.click('#tracker-refresh');
  await page.waitForSelector('#tracker-action-status:has-text("otomatis")');
  await page.click('#tracker-cancel');
  await page.click('.app-dialog button[type=button]');
  await page.click('#tracker-resume');
  await page.waitForSelector('#qris-svg-container svg');
  await page.context().setOffline(true);
  await page.click('#payment-cancel');
  await page.click('.app-dialog button[type=submit]');
  await page.waitForSelector('#payment-action-status:has-text("belum bisa dipastikan")');
  assert.equal(await page.locator('#qris-svg-container svg').count(),0);
  await page.click('[data-action=closeCheckoutModal]');
  await page.click('#order-tracker-dock');
  await page.waitForSelector('#tracker-action-status:has-text("tersimpan di browser")');
  await page.context().setOffline(false);
  await page.click('#tracker-resume');
  await page.waitForSelector('#qris-svg-container svg');
  await page.click('#payment-cancel');
  await page.click('.app-dialog button[type=submit]');
  await page.waitForSelector('#payment-expired-banner');
  assert.equal(await page.locator('#qris-svg-container svg').count(),0);
  assert.equal(reservations,1);
  await page.click('[data-action=closeCheckoutModal]');
  await page.setViewportSize({width:1024,height:800});
  const second = await reserveFromHero(page);
  await page.click('#payment-cancel');
  await page.waitForSelector('.app-dialog');
  await post('qris-webhook',{amount:second.totals.total,reference:'race-'+second.id},process.env.QRIS_WEBHOOK_SECRET);
  await page.waitForSelector('#receipt-modal-backdrop.open');
  assert.equal(await page.locator('.app-dialog').count(),0);
  await page.click('[data-action=trackReceipt]');
  assert.equal(await page.textContent('#tracker-invoice'),second.invoice);
  assert.ok(await page.isHidden('#tracker-cancel'));
  await page.selectOption('#tracker-order-select',first.id);
  assert.match(await page.textContent('#tracker-timeline'),/Dibatalkan/);
  assert.ok(await page.isHidden('#tracker-resume'));
  await page.selectOption('#tracker-order-select',second.id);
  await audit(page,'trackingPaid');
  await page.click('[data-action=closeOrderTrackerModal]');
  const third = await reserveFromHero(page);
  await page.close();
  await post('qris-webhook',{amount:third.totals.total,reference:'closed-'+third.id},process.env.QRIS_WEBHOOK_SECRET);
  const reopened = await open(360, '/', 'block', context);
  await reopened.click('#order-tracker-dock');
  await reopened.selectOption('#tracker-order-select',third.id);
  await reopened.waitForSelector('#tracker-current:has-text("Pembayaran diterima")');
  assert.ok(await reopened.isHidden('#tracker-resume'));
  assert.equal(await reopened.textContent('#mob-cart-badge'),'0');
  assert.equal(reservations,3);
  await context.close();
}
async function verifyPaymentRecovery() {
  const page = await open(1024);
  for (const reconnect of [false, true]) {
    const order = await reserveFromHero(page);
    check(order.totals.uniqueCode > 0, 'new QR missing unique amount');
    await page.waitForSelector('#qris-unique-badge');
    if (reconnect) {
      await page.context().setOffline(true);
      await page.waitForSelector('#qris-polling-label:has-text("jangan bayar ulang")');
    }
    const start = Date.now();
    await post('qris-webhook', {
      text: 'Pembayaran QRIS masuk Rp' + order.totals.total.toLocaleString('id-ID'),
      reference: 'local-' + order.id
    }, process.env.QRIS_WEBHOOK_SECRET);
    if (reconnect) await page.context().setOffline(false);
    await page.waitForSelector('#receipt-modal-backdrop.open');
    console.log(reconnect ? 'Webhook to receipt upon reconnect (ms)' : 'Notification to receipt (ms)', Date.now() - start);
    check((await page.textContent('#receipt-invoice')) === order.invoice, 'receipt for wrong reservation');
    check((await page.textContent('#receipt-items-list')).includes('Kode unik'), 'missing unique amount on receipt');
    await page.click('[data-action=closeReceiptModal]');
  }
  await page.close();
}
async function checkout(page) {
  await page.locator('#product-grid .card-title-btn').first().click();
  await page.locator('.variant-pill-label').last().click();
  await audit(page,'variant');
  await page.click('[data-action=addQuickViewToCart]');
  await page.click('#mob-nav-cart:visible, #header-cart-btn:visible');
  await page.fill('#customer-name', 'Pembeli uji');
  await page.fill('#customer-phone', '081234567890');
  await page.click('[data-shipping-id=pickup]');
  check(await page.locator('[data-shipping-id=pickup]').evaluate(el=>el === document.activeElement), 'shipping loses focus');
  const increase = page.locator('#cart-drawer [aria-label="Tambah kuantitas"]');
  await increase.click();
  check(await increase.evaluate(el=>el === document.activeElement), 'quantity loses focus');
  await page.click('#cart-drawer [aria-label="Kurangi kuantitas"]');
  await page.click('.cart-item-note');
  await page.fill('#app-dialog-input','uji');
  await page.click('.app-dialog button[type=submit]');
  await page.fill('#voucher-input','RASAHEMAT');
  await page.click('[data-action=applyVoucher]');
  await page.waitForSelector('#summary-discount-row');
  await audit(page,'cart');
  const reservation = page.waitForResponse(r => r.url().endsWith('/api/inventory') && r.request().method() === 'POST');
  await page.click('#btn-checkout');
  const {order, code} = await (await reservation).json();
  assert.ok(order, code);
  await page.waitForSelector('#qris-svg-container svg');
  await audit(page,'qris');
  check(!await page.locator('#toast-notification.show').count(), 'previous toast overlaps payment');
  await page.click('[data-target=view-va]');
  await page.waitForSelector('#view-va');
  await page.evaluate(() => { window.open = () => null; window.print = () => { window.printCalled = true; }; });
  await page.click('#view-va [data-action=sendOrderToWhatsApp]');
  check(await page.locator('#payment-whatsapp-link').isVisible(), 'missing QR confirmation fallback');
  await page.click('[data-action=switchToQrisTab]');
  await page.waitForSelector('#view-qris');
  const [download] = await Promise.all([page.waitForEvent('download'),page.click('#btn-download-qris')]);
  check(download.suggestedFilename().endsWith('.png'),'QR download');
  return order;
}
async function verifyLoadingAndFlight() {
  const page = await open(390);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('https://images.unsplash.com/**', async route => {
    await gate;
    await route.fulfill({ path: 'assets/notification-icon.svg', contentType: 'image/svg+xml' });
  });
  await page.route(origin+'/api/settings',async route => {
    await gate;
    await route.continue();
  });
  await page.reload({waitUntil:'domcontentloaded'});
  await page.waitForSelector('#results-count[data-skeleton="count"]');
  await page.waitForSelector('.showcase-img-wrap.photo-loading');
  const height = await page.locator('.showcase-img-wrap').evaluate(el=>el.offsetHeight);
  release();
  await page.waitForSelector('#results-count:not([aria-busy])');
  await page.waitForFunction(()=>document.getElementById('hero-showcase-img').naturalWidth>0);
  assert.equal(await page.locator('.showcase-img-wrap').evaluate(el=>el.offsetHeight), height);
  assert.equal(await page.locator('.showcase-img-wrap.photo-loading').count(),0);
  const checkFlight = async (trigger, target) => {
    await page.click(trigger);
    await page.waitForSelector('.buyer-flight canvas');
    const landing = await page.evaluate(target=>{
      const token=document.querySelector('.buyer-flight');
      const frames=token.getAnimations()[0].effect.getKeyframes();
      const xy=frames.at(-1).transform.match(/translate3d\(([^p]+)px, ([^p]+)px/);
      const end=document.querySelector(target).getBoundingClientRect();
      return [Number(xy[1])-end.x-end.width/2,Number(xy[2])-end.y-end.height/2];
    },target);
    assert.ok(landing.every(v=>Math.abs(v)<4),JSON.stringify(landing));
    await page.waitForSelector('.buyer-flight',{state:'detached'});
  };
  await checkFlight('#hero-showcase-btn','#mob-nav-cart svg');
  await page.locator('.card-title-btn').first().click();
  await page.waitForFunction(()=>document.getElementById('qv-img').complete);
  await checkFlight('[data-action=addQuickViewToCart]','#mob-nav-cart svg');
  await page.setViewportSize({width:1366,height:820});
  await page.waitForFunction(()=>document.getElementById('hero-showcase-img').complete);
  await checkFlight('#hero-showcase-btn','#header-cart-btn svg');
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.click('#hero-showcase-btn');
  assert.equal(await page.locator('.buyer-flight').count(),0);
  await page.close();
  console.log('Photo loading, mobile and desktop cart flights, cleanup and reduced motion checked');
}
try {
  await verifyLoadingAndFlight();
  const page = await open(320);
  await audit(page,'shop');
  check(await page.locator('.hero-grid').evaluate(el=>el.scrollWidth <= el.clientWidth),'hero grid overflow');
  await page.click('#mob-nav-search');
  check(await page.locator('#search-input').evaluate(el=>el === document.activeElement),'mobile search needs a second tap');
  await page.fill('#search-input','zzzzzzzzz');
  await page.waitForSelector('.empty-state');
  await page.click('#search-clear');
  await page.selectOption('#sort-select','price-high');
  await page.selectOption('#sort-select','price-low');
  await page.selectOption('#sort-select','popular');
  await page.selectOption('#sort-select','featured');
  await page.click('.tab-btn[data-category=barang]');
  await page.click('.tab-btn[data-category=semua]');
  const order = await checkout(page);
  const start = Date.now();
  await post('qris-webhook', {amount: order.totals.total, orderId:order.id, reference:'local-1'}, process.env.QRIS_WEBHOOK_SECRET);
  await post('inventory',{action:'advance',id:order.id,expectedStatus:'paid'});
  const showed = await page.waitForSelector('#receipt-modal-backdrop.open',{timeout:3400}).catch(() => null);
  console.log('Webhook to receipt (ms)', showed ? Date.now() - start : 'missing');
  check(showed, 'receipt missing after immediate fulfillment');
  if (showed) {
    check(!await page.locator('#toast-notification.show').count(),'toast overlaps receipt');
    await audit(page,'receipt');
    const [invoice] = await Promise.all([page.waitForEvent('download'),page.click('.receipt-action-group [data-buyer=pdf]')]);
    assert.ok((await readFile(await invoice.path(),'ascii')).includes(order.invoice));
    const details = await page.textContent('#receipt-items-list');
    check(details.includes('Diskon') && details.includes('Kemasan'), 'missing receipt breakdown');
    check((await page.textContent('#receipt-invoice')) === order.invoice, 'receipt mismatch');
    await page.click('[data-action=printThermalReceipt]');
    check(await page.evaluate(()=>window.printCalled), 'missing print action');
    await page.click('[data-action=shareReceiptWhatsApp]');
    const share = page.locator('#receipt-whatsapp-link');
    check(await share.isVisible() && (await share.getAttribute('href')).includes(order.invoice), 'missing share fallback');
    await page.click('[data-action=closeReceiptModal]');
    await page.click('#order-tracker-dock');
    await post('inventory',{action:'advance',id:order.id,expectedStatus:'processing'});
    await page.waitForSelector('#tracker-timeline .timeline-step:nth-child(3).step-active');
    await page.click('[data-action=viewReceipt]');
    await page.waitForSelector('#receipt-modal-backdrop.open');
    await page.click('[data-action=closeReceiptModal]');
    await page.click('#order-tracker-dock');
    await page.click('[data-action=clearActiveOrder]');
    await page.waitForSelector('#order-tracker-dock',{state:'hidden'});
  }
  await page.close();
  const desktop = await open(1366);
  await audit(desktop,'desktop');
  await desktop.click('#theme-toggle');
  await audit(desktop,'dark');
  await desktop.click('#theme-toggle');
  await desktop.locator('.buyer-heart').first().click();
  await desktop.click('.buyer-tools [data-buyer=favorites]');
  await desktop.waitForSelector('#buyer-body [data-buyer=detail]');
  await desktop.click('#buyer-panel [data-buyer=close]');
  await desktop.click('.buyer-tools [data-buyer=account]');
  await desktop.click('#buyer-body [data-buyer=create]');
  await desktop.waitForSelector('#buyer-body [data-buyer=key]');
  await desktop.click('#buyer-panel [data-buyer=close]');
  await desktop.click('#audio-toggle-btn');
  await desktop.click('#audio-toggle-btn');
  await desktop.click('#story-tab-1');
  await desktop.keyboard.press('End');
  await desktop.waitForSelector('#story-tab-3:focus[aria-selected=true]');
  await desktop.keyboard.press('Home');
  await desktop.waitForSelector('#story-tab-1:focus[aria-selected=true]');
  const variant = desktop.locator('#story-panel-1-chips button').last();
  await variant.click();
  const selected = await variant.getAttribute('data-story-variant');
  await desktop.click('#story-panel-1-btn');
  check(await desktop.locator('.variant-pill-label[aria-pressed=true]').getAttribute('data-variant') === selected, 'story variant changed in popup');
  check(await desktop.textContent('#qv-price') === await desktop.textContent('#story-panel-1-price'), 'story price');
  await desktop.click('[data-action=closeQuickView]');
  await desktop.click('#hero-showcase-btn');
  await desktop.click('#header-cart-btn');
  await desktop.keyboard.press('Escape');
  for (const key of ['pay-channel','ritual-preset']) {
    for (const choice of await desktop.locator('[data-'+key+']').all()) {
      await choice.click();
      check(await choice.getAttribute('aria-pressed')==='true', 'inactive '+key);
    }
  }
  for (const summary of await desktop.locator('.ritual-faq-item summary').all()) {
    await summary.click();
    check(await summary.evaluate(el=>el.parentElement.open),'FAQ did not open');
    await summary.click();
  }
  await desktop.click('#footer-privacy-trigger');
  await desktop.waitForSelector('#privasi');
  await desktop.click('.footer-privacy-close');
  await desktop.emulateMedia({reducedMotion:'reduce'});
  await desktop.waitForSelector('body:not(.gsap-motion-active)');
  check(await desktop.locator('.hero-field-canvas').isHidden(),'reduced motion');
  await desktop.emulateMedia({reducedMotion:'no-preference'});
  await desktop.waitForSelector('body.gsap-motion-active');
  await desktop.setViewportSize({width:1366,height:1200});
  await desktop.waitForSelector('.pin-spacer .story-stage-pin', {timeout:2000}).catch(()=>issues.add('story not pinned on a tall display'));
  await desktop.setViewportSize({width:1366,height:500});
  await desktop.waitForSelector('.pin-spacer .story-stage-pin', {state:'detached',timeout:2000}).catch(()=>issues.add('story clipped after resize'));
  for (const width of [1024, 820, 769, 768, 640, 390]) {
    await desktop.setViewportSize({width,height:800});
    await audit(desktop,'shop'+width);
  }
  await desktop.close();
  const admin = await open(360,'/?admin=1');
  await admin.fill('#admin-login-password',process.env.INVENTORY_ADMIN_TOKEN);
  await admin.click('#admin-login-form [type=submit]');
  for (const section of ['overview','orders','intelligence','operations','catalog','storefront','payments','tools']) {
    const delayed = {
      intelligence: ['/api/history?*','.intel-orders[data-skeleton=rows]'],
      operations: ['/api/operations','#admin-operations [data-skeleton=report]']
    }[section];
    let resume;
    if (delayed) {
      const gate = new Promise(resolve=>{resume=resolve;});
      await admin.route(origin+delayed[0], async route=>{await gate;await route.continue();},{times:1});
    }
    await admin.click('.admin-section-nav-item[data-admin-section='+section+']');
    if (delayed) {
      try { await admin.waitForSelector(delayed[1]); } finally { resume(); }
      await admin.waitForSelector(delayed[1],{state:'detached'});
    }
    if (section==='intelligence') {
      await admin.waitForSelector('.intel-orders summary');
      const row=admin.locator('.intel-orders details').filter({hasText:'browser-inv_'}).first();
      await row.locator('summary').click();
      assert.ok(!/Belum tercatat/.test(await row.innerText()));
    }
    if (section==='operations') {
      await admin.waitForSelector('.ops-bars');
      await admin.click('#admin-operations [data-tab=team]');
      await admin.fill('#admin-operations [name=name]','Kasir pengujian');
      await admin.click('[data-op=create_cashier] button');
      await admin.waitForSelector('#ops-key input');
      const cashier = await open(390,'/?admin=1');
      await cashier.fill('#admin-login-password',await admin.inputValue('#ops-key input'));
      await cashier.click('#admin-login-form [type=submit]');
      await cashier.waitForSelector('[data-op=add]');
      assert.deepEqual(await cashier.locator('.admin-section-nav-item:visible').evaluateAll(els=>els.map(e=>e.dataset.adminSection)),['orders','operations']);
      await cashier.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await audit(cashier,'cashier');
      await cashier.close();
      await admin.click('#admin-operations [data-tab=pos]');
      await admin.click('[data-op=add] button');
      await admin.fill('[name=cash]','99999999');
      await admin.click('[data-op=pos] button');
      await admin.click('.app-dialog button[type=submit]');
      await admin.waitForSelector('#ops-message:has-text("Kembalian")');
      await admin.click('#admin-operations [data-tab=report]');
    }
    if (section==='storefront') {
      await admin.click('.offer-editor summary');
      await admin.waitForSelector('.offer-editor form');
      await admin.fill('.offer-editor [name=banner]','Promo hari ini');
      await admin.click('.offer-editor [type=submit]');
      await admin.waitForSelector('.offer-banner:has-text("Promo hari ini")',{state:'attached'});
    }
    await audit(admin, section);
    if(section==='overview') check(await admin.locator('.admin-workspace-main').evaluate(el=>el.getBoundingClientRect().top<innerHeight/3),'mobile admin header too tall');
    if(section==='orders') await verifyAdminOrders(admin);
    if(section==='catalog') await verifyCatalog(admin);
    if(section==='storefront') {
      await admin.fill('#admin-storefront-hours','09.00–17.00');
      const [saved] = await Promise.all([
        admin.waitForResponse(r => r.url().endsWith('/api/settings') && r.request().method()==='POST'),
        admin.click('[data-setting=availability]')
      ]);
      check(saved.ok() && (await saved.json()).settings?.store?.hours==='09.00–17.00', 'store hours');
      await admin.fill('#admin-storefront-whatsapp','081234567890');
      for (const setting of ['merchantWhatsApp','shipping','shipping']) {
        if (setting==='shipping') await admin.click('#admin-storefront-shipping-enabled');
        const [res] = await Promise.all([
          admin.waitForResponse(r=>r.url().endsWith('/api/settings') && r.request().method()==='POST'),
          admin.click('[data-setting="'+setting+'"]')
        ]);
        const stored = (await res.json()).settings?.store;
        if (setting==='shipping') assert.equal(stored.shippingEnabled,await admin.isChecked('#admin-storefront-shipping-enabled'));
        else assert.equal(stored.whatsapp,'6281234567890');
      }
    }
    if(section==='payments') {
      await admin.setInputFiles('#admin-qris-file-input','qris/qris_dil.jpeg');
      await admin.waitForSelector('#admin-qris-scan-status:has-text("langsung aktif")',{timeout:10000});
      await admin.click('#admin-reset-qris-btn');
      await admin.waitForSelector('#admin-qris-scan-status:has-text("diaktifkan kembali")');
      await admin.fill('#admin-custom-qris-input','invalid');
      await admin.click('#admin-apply-qris-btn');
      await admin.waitForSelector('.app-dialog:has-text("tidak valid")');
      await admin.keyboard.press('Escape');
      await admin.fill('#admin-custom-qris-input',await admin.locator('#admin-custom-qris-input').evaluate(el=>el.defaultValue));
      await admin.click('#admin-apply-qris-btn');
      await admin.waitForSelector('#admin-qris-scan-status:has-text("berhasil diterapkan")');
      await admin.click('[data-action=checkWebhookStatus]');
      await admin.waitForSelector('#admin-webhook-activity-list:has-text("Proses server")');
      await admin.route(origin+'/api/qris-webhook',route=>route.fulfill({status:503,json:{ok:false}}));
      await admin.click('[data-action=checkWebhookStatus]');
      await admin.waitForSelector('#admin-webhook-status-badge:has-text("belum diperbarui")');
      await admin.unroute(origin+'/api/qris-webhook');
      await admin.click('[data-action=checkWebhookStatus]');
      await admin.waitForSelector('#admin-webhook-status-badge.done');
      const [saved] = await Promise.all([
        admin.waitForResponse(r => r.url().endsWith('/api/settings') && r.request().method()==='POST'),
        admin.click('#admin-unique-code-toggle')
      ]);
      check(saved.ok(), 'QR unique amount toggle');
    }
    if(section==='tools') {
      await admin.evaluate(()=>{window.Notification.requestPermission=async()=>'denied';});
      await admin.click('[data-action=requestNotificationPermission]');
      await admin.waitForSelector('#toast-text:has-text("tidak diberikan")',{state:'attached'});
      await admin.click('[data-action=testNotificationSound]');
      const [csv] = await Promise.all([admin.waitForEvent('download'),admin.click('[data-action=exportOrdersCSV]')]);
      check(csv.suggestedFilename().endsWith('.csv'),'csv');
      assert.match(await readFile(await csv.path(),'utf8'), /Siap diambil/);
    }
  }
  await admin.click('[data-action=logoutAdminSession]');
  await admin.close();
  await verifyPaymentRecovery();
  await verifyHostedCheckout();
  await verifyBuyerControls();
  await verifyOfflineAndWhatsApp();
  assert.deepEqual([...issues], []);
  console.log('All browser checks passed');
} finally {
  await browser.close();
  server.close();
}
