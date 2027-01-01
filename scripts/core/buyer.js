import { beginLoading } from './loading.js';
import { addLine, lineKey, isPurchasable } from './cart.js';
import { formatIDR, formatDateTime, escapeHTML as esc } from './format.js';
import { STATUS, isPaidStatus, statusLabel, fulfillmentKind } from './orders.js';
import {
  getMyOrderIds, getOrders, getProducts, getOrder, getSettings, getPrefs, savePrefs,
  subscribe, saveCart, getServerNow
} from './store.js';

const byId = id => document.getElementById(id);
const accountKey = 'an.cart-account.v1';
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const actionButton = (action, label, id = '') =>
  `<button type="button" class="buyer-button" data-buyer="${action}" data-id="${esc(id)}">${esc(label)}</button>`;

export function reorder(items, products, cart) {
  let added = 0;
  let skipped = 0;
  for (const item of items) {
    if (!Number.isSafeInteger(item.qty) || item.qty < 1) continue;
    const product = products.find(p => p.id === item.productId);
    const variants = product?.variants || [];
    if (!product || (variants.length ? !variants.some(v => v.label === item.variant) : Boolean(item.variant))) {
      skipped += item.qty;
      continue;
    }
    const next = addLine(cart, product, { qty: item.qty, variant: item.variant });
    cart = next.cart;
    added += next.added;
    skipped += item.qty - next.added;
  }
  return { cart, added, skipped };
}

export function arrivalEstimate(order, now = getServerNow()) {
  if (!order || ![STATUS.PAID, STATUS.PROCESSING, STATUS.READY].includes(order.status)) return '';
  const type = fulfillmentKind(order);
  if (order.status === STATUS.READY && type !== 'delivery') return '';
  const text = order.shipping?.eta?.trim() || '';
  const range = /^(?:siap\s+)?(\d+)(?:\s*[-–]\s*(\d+))?\s*(menit|jam|hari)$/i.exec(text.split(' · ')[0]);
  const start = order.payment?.paidAt || order.timeline?.find(t => t.status === STATUS.PAID)?.at;
  if (!range || !start || type === 'digital' || type === 'direct') return text;
  const scale = { menit: 60000, jam: 3600000, hari: 86400000 }[range[3].toLowerCase()];
  const end = Number(start) + Number(range[2] || range[1]) * scale;
  const minutes = Math.ceil((end - now) / 60000);
  if (!Number.isFinite(minutes) || !Number.isFinite(new Date(end).getTime())) return text;
  if (minutes <= 0) return 'Perkiraan waktu sudah lewat. Cek status terbaru atau hubungi toko.';
  const remaining = [Math.floor(minutes / 60) && Math.floor(minutes / 60) + ' jam', minutes % 60 && minutes % 60 + ' menit']
    .filter(Boolean).join(' ');
  const target = type === 'pickup' ? 'siap diambil' : 'tiba';
  return `Perkiraan ${target} ${text.replace(/^siap\s+/i, '')} setelah pembayaran. Hingga ${formatDateTime(end)} (sekitar ${remaining} lagi).`;
}

// PDF standard fonts use WinAnsi. Octal escapes keep stream lengths and xref offsets byte-accurate.
function pdfText(value) {
  const symbols = { '’': 146, '‘': 145, '“': 147, '”': 148, '–': 150, '…': 133 };
  return String(value).replace(/[^ -~]|[()\\]/gu, ch => {
    const code = symbols[ch] || ch.codePointAt(0);
    return code >= 32 && code <= 255 ? '\\' + code.toString(8).padStart(3, '0') : '?';
  });
}

export function invoicePdf(order, store) {
  const pages = [];
  const totals = order.totals;
  let y;
  function line(value, size = 11, bold = false) {
    const width = Math.floor(490 / (size * 0.6));
    for (const part of String(value).replace(/\s+/gu, ' ').match(new RegExp('.{1,' + width + '}', 'gu')) || ['']) {
      if (!pages.length || y < 56) {
        y = 790;
        pages.push(`0.16 0.26 0.20 rg BT /F1 9 Tf 48 30 Td (Faktur ${pdfText(order.invoice)}   /   Halaman ${pages.length + 1}) Tj ET\n`);
      }
      pages[pages.length - 1] += `BT /F${bold ? 2 : 1} ${size} Tf 48 ${y} Td (${pdfText(part)}) Tj ET\n`;
      y -= size + 7;
    }
  }
  line(store.name || 'Atelier Nusantara', 19, true);
  line('Faktur pembayaran  /  ' + order.invoice, 14, true);
  const method = order.payment?.gateway === 'midtrans' ? 'Midtrans' : ({cash:'Tunai',whatsapp:'WhatsApp'})[order.payment?.method] || 'QRIS';
  line(formatDateTime(order.payment?.paidAt || order.updatedAt) + '   /   ' + method);
  if (order.payment?.reference) line('Referensi   ' + order.payment.reference);
  line('Pembeli   ' + (order.customer?.name || 'Pelanggan umum'));
  line('Layanan   ' + (order.shipping?.name || '-'));
  line('');
  for (const item of order.items) {
    line(item.name + (item.variant ? ' (' + item.variant + ')' : ''), 11, true);
    line(`${item.qty} x ${formatIDR(item.unitPrice)}  =  ${formatIDR(item.qty * item.unitPrice)}`);
  }
  if (y < 190) y = 0;
  line('');
  line('Subtotal      ' + formatIDR(totals.subtotal));
  line('Diskon        -' + formatIDR(totals.discount) + (order.voucherCode ? '  (' + order.voucherCode + ')' : ''));
  line('Ongkos kirim  ' + formatIDR(totals.shippingCost));
  line('Kemasan       ' + formatIDR(totals.packaging));
  line('Kode unik     ' + formatIDR(totals.uniqueCode));
  line('Total lunas   ' + formatIDR(totals.total), 14, true);

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => (5 + i * 2) + ' 0 R').join(' ')}] >>`,
    ...['Courier', 'Courier-Bold'].map(font => `<< /Type /Font /Subtype /Type1 /BaseFont /${font} /Encoding /WinAnsiEncoding >>`)
  ];
  pages.forEach(stream => objects.push(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`
  ));
  let pdf = '%PDF-1.4\n';
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  objects.forEach((obj, i) => {
    xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  return pdf + xref + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}

function downloadInvoice(order) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([invoicePdf(order, getSettings().store)], { type: 'application/pdf' }));
  link.download = 'Faktur-' + order.invoice + '.pdf';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function cartAccount(host) {
  let busy = false;
  let applying = false;
  let timer;
  let status = '';
  let conflict = null;
  const settings = () => {
    try { return JSON.parse(localStorage.getItem(accountKey)); } catch { return null; }
  };
  const lines = () => host.state.cart.map(({ productId, variant, qty }) => ({ productId, variant: variant || '', qty }));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function update(message) {
    status = message;
    if (byId('sync-status')) byId('sync-status').textContent = message;
    byId('sync-options')?.toggleAttribute('hidden', !conflict);
    const button = document.querySelector('#cart-drawer [data-buyer="account"]');
    button.textContent = settings() ? (conflict ? 'Tinjau perubahan' : 'Keranjang terhubung') : 'Hubungkan perangkat';
  }
  function markup() {
    return `<p>Hanya produk, varian, dan jumlah yang ikut tersimpan. Catatan, alamat, favorit, dan riwayat tetap di perangkat ini.</p>
      <p>Siapa pun yang memegang kunci dapat melihat dan mengubah keranjang. Simpan kunci di perangkat pribadi. Keranjang di server kedaluwarsa 30 hari setelah perubahan terakhir.</p>
      <div class="buyer-actions">${settings()
        ? actionButton('key', 'Lihat kunci') + actionButton('sync', 'Sinkronkan') + actionButton('leave', 'Putuskan koneksi')
        : actionButton('create', 'Buat akun keranjang') + actionButton('join', 'Masukkan kunci')}</div>
      <p role="status" id="sync-status">${esc(status)}</p>
      <div id="sync-options" ${conflict ? '' : 'hidden'}>
        <p>Isi keranjang berbeda. Versi yang Anda pilih akan menggantikan versi lainnya.</p>
        <div class="buyer-actions">${actionButton('use-remote', 'Gunakan isi server') + actionButton('use-local', 'Gunakan isi perangkat')}</div>
      </div>`;
  }
  async function request(action, token, payload = {}) {
    const finish = beginLoading(byId('sync-status'));
    try {
      return await send(action, token, payload);
    } finally { finish(); }
  }
  async function send(action, token, payload) {
    const res = await fetch('/api/cart-sync', {
      method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
      body: JSON.stringify({ action, ...payload })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw Object.assign(Error(), { status: res.status });
    return data;
  }
  function remember(token, data, apply) {
    localStorage.setItem(accountKey, JSON.stringify({ token, revision: data.revision, lines: data.lines }));
    conflict = null;
    if (apply && !same(lines(), data.lines)) {
      const notes = new Map(host.state.cart.map(item => [item.key, item.note]));
      host.state.cart = data.lines.map(item => {
        const key = lineKey(item.productId, item.variant);
        return { ...item, key, note: notes.get(key) || '' };
      });
      applying = true;
      try {
        saveCart(host.state.cart);
        host.renderCatalog();
        host.updateCartUI();
      } finally { applying = false; }
    }
    update('Keranjang tersinkron.');
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => run('sync'), 350);
  }
  async function run(action, refresh = () => {}) {
    const account = settings();
    if (busy || (action === 'sync' && (!account || conflict))) return;
    if (action === 'key' && account) {
      return host.showDialog('Salin kunci ini ke perangkat pribadi lain. Jangan bagikan kepada orang lain.', {
        title: 'Kunci keranjang', kind: 'prompt', value: account.token, readOnly: true, confirmLabel: 'Tutup'
      });
    }
    busy = true;
    update('Menghubungkan…');
    try {
      if (action === 'leave') {
        localStorage.removeItem(accountKey);
        conflict = null;
        update('Koneksi perangkat ini terputus. Isi keranjang lokal tetap ada.');
        refresh();
        return;
      }
      const snapshot = lines();
      if (action === 'create' || action === 'join') {
        let token;
        if (action === 'join') {
          token = (await host.showDialog('Tempel kunci dari perangkat pertama.', {
            title: 'Hubungkan keranjang', kind: 'prompt', confirmLabel: 'Hubungkan'
          }))?.trim();
          if (!token) return update('');
          if (!/^[a-f0-9]{64}$/.test(token)) return update('Kunci tidak sesuai. Salin ulang kunci dari perangkat pertama.');
        }
        const data = token ? await request('read', token) : await request('create', null, { lines: snapshot });
        if (token && snapshot.length && !same(snapshot, data.lines) && !await host.showDialog(
          'Menghubungkan akan mengganti isi keranjang di perangkat ini dengan ' + data.lines.length + ' jenis produk dari server.',
          { kind: 'confirm', confirmLabel: 'Ganti keranjang' })) return update('Batal menghubungkan.');
        if (!same(snapshot, lines()) || settings()) return update('Keranjang berubah. Coba hubungkan kembali.');
        remember(token || data.token, data, true);
        refresh();
        return;
      }
      if (!account) return;
      const { token, revision } = account;
      const current = () => same(account, settings());
      const force = action === 'use-local';
      const changed = !same(snapshot, account.lines);
      const pull = action === 'use-remote' || (!changed && !force);
      const data = pull
        ? await request('read', token)
        : await request('save', token, { revision: force ? conflict.revision : revision, lines: snapshot });
      if (!current()) return;
      if (pull && !same(snapshot, lines())) return schedule();
      remember(token, data, pull);
      if (!same(lines(), data.lines)) schedule();
    } catch (err) {
      if (err.status === 409 && account) {
        try {
          const data = await request('read', account.token);
          if (!same(account, settings())) return;
          if (same(lines(), data.lines)) return remember(account.token, data, false);
          conflict = data;
          update('Perangkat lain juga mengubah keranjang. Pilih versi yang ingin dipakai.');
          host.showToast('Buka akun keranjang untuk meninjau perubahan.');
          return;
        } catch { /* Retry on the next sync. */ }
      }
      update([401, 404].includes(err.status) ? 'Kunci salah atau sudah kedaluwarsa. Periksa kembali atau buat akun baru.'
        : err.status === 400 || err.status === 413 ? 'Keranjang terlalu besar atau tidak valid. Periksa isinya.'
        : 'Sinkronisasi gagal. Periksa koneksi dan izin penyimpanan, lalu coba lagi.');
    } finally { busy = false; }
  }
  subscribe(change => {
    if (change.domain === 'cart' && !change.remote && !applying && settings()) schedule();
  });
  window.addEventListener('storage', event => {
    if (event.key !== accountKey) return;
    conflict = null;
    update('');
    const body = byId('buyer-body');
    if (byId('sync-status')) body.innerHTML = markup();
  });
  const poll = () => {
    if (document.hidden || !settings() || conflict || document.activeElement?.closest('.cart-item')) return;
    run('sync');
  };
  setInterval(poll, 15000);
  window.addEventListener('online', poll);
  document.addEventListener('visibilitychange', poll);
  update('');
  poll();
  return { run, markup };
}

const flights = new Set();

function captureProduct(button) {
  const card = button.closest('.product-card, .cart-item');
  const photo = card ? card.querySelector('img')
    : byId(button.matches('.btn-add-variant') ? 'qv-img' : 'hero-showcase-img');
  const photoBox = photo?.getBoundingClientRect();
  const visible = photoBox?.width && photoBox.top + photoBox.height / 2 > 0
    && photoBox.top + photoBox.height / 2 < innerHeight;
  return {
    photo,
    start: visible ? photoBox : button.getBoundingClientRect(),
    inDrawer: Boolean(button.closest('#cart-drawer'))
  };
}

function productThumbnail(photo) {
  if (!photo?.complete || !photo.naturalWidth || !photo.naturalHeight) return null;
  // Snapshot the decoded image before the catalogue is rebuilt, without loading a second URL.
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 144;
  const context = canvas.getContext('2d');
  if (!context) return null;
  const { naturalWidth: w, naturalHeight: h } = photo;
  const size = Math.min(w, h);
  try {
    context.drawImage(photo, (w - size) / 2, (h - size) / 2, size, size, 0, 0, 144, 144);
    return canvas;
  } catch { return null; }
}

function flyToCart({ photo, start, inDrawer }, quantity) {
  if (!Element.prototype.animate || reducedMotion() || document.hidden) return;
  const mobile = byId('mob-nav-cart');
  const target = inDrawer ? byId('drawer-count') : mobile?.offsetWidth ? mobile : byId('header-cart-btn');
  const icon = target?.querySelector('svg') || target;
  const end = icon?.getBoundingClientRect();
  if (!end?.width || !start.width) return;

  const image = productThumbnail(photo);
  const token = document.createElement('span');
  token.className = 'buyer-flight';
  token.setAttribute('aria-hidden', 'true');
  if (image) token.append(image);
  const count = document.createElement('span');
  count.textContent = '+' + quantity;
  token.append(count);
  const x = start.x + start.width / 2;
  const y = start.y + start.height / 2;
  const dx = end.x + end.width / 2 - x;
  const dy = end.y + end.height / 2 - y;
  const distance = Math.hypot(dx, dy);
  const lift = Math.min(108, distance * .24, Math.max(0, y - 40));
  const frames = Array.from({ length: 17 }, (_, i) => {
    const t = i / 16;
    const arc = 4 * t * (1 - t);
    const left = x + dx * t + Math.min(52, distance * .12) * arc * (x < innerWidth / 2 ? 1 : -1);
    const top = y + dy * t - lift * arc;
    const scale = .76 + .46 * arc - .53 * t;
    return {
      transform: `translate3d(${left}px, ${top}px, 0) translate(-50%, -50%) scale(${scale})`,
      opacity: Math.min(1, (1 - t) * 7)
    };
  });
  while (flights.size >= 3) {
    const oldest = flights.values().next().value;
    flights.delete(oldest);
    oldest.cancel();
  }
  document.body.append(token);
  const flight = token.animate(frames, {
    duration: Math.min(580, 350 + distance * .26), easing: 'cubic-bezier(.25,.05,.32,1)'
  });
  flights.add(flight);
  const clear = () => { flights.delete(flight); token.remove(); };
  flight.oncancel = clear;
  flight.onfinish = () => {
    clear();
    if (!reducedMotion() && icon.isConnected) {
      icon.animate([{transform:'scale(1)'},{transform:'scale(1.17)'},{transform:'scale(1)'}], {duration:180});
    }
  };
}

function bindFeedback(host) {
  const cancelFlights = () => { for (const flight of flights) flight.cancel(); };
  window.addEventListener('pagehide', cancelFlights);
  window.addEventListener('resize', cancelFlights);
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', cancelFlights);
  let start;
  document.addEventListener('touchstart', event => {
    start = null;
    if (event.touches.length !== 1 || event.target.closest('button, a, input, select, textarea')) return;
    const handle = event.target.closest('.bottom-sheet-grabber, .modal-header, .drawer-header, .receipt-icon-circle');
    const panel = handle?.closest('[role="dialog"]');
    if (!panel || panel.closest('[inert], #admin-dashboard-modal-backdrop') || panel.scrollTop > 0) return;
    start = { panel, x: event.touches[0].clientX, y: event.touches[0].clientY };
  }, { passive: true });
  document.addEventListener('touchend', event => {
    if (!start) return;
    const { panel, x, y } = start;
    start = null;
    const touch = event.changedTouches[0];
    if (!touch || !panel.isConnected || panel.closest('[inert]')) return;
    const dx = touch.clientX - x;
    const dy = touch.clientY - y;
    if ((dy > 76 && dy > Math.abs(dx) * 1.5) || (panel.id === 'cart-drawer' && dx > 76 && dx > Math.abs(dy) * 1.5)) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    }
  }, { passive: true });

  let origin;
  document.addEventListener('click', e => {
    const target = e.target.closest('.btn-add-variant, [data-action="add-to-cart"], [data-action="update-qty"]');
    origin = target && !reducedMotion() ? captureProduct(target) : null;
    setTimeout(() => { origin = null; }, 0);
  }, true);
  let count = host.state.cart.reduce((n, line) => n + line.qty, 0);
  subscribe(change => {
    if (change.domain !== 'cart') return;
    const before = count;
    count = host.state.cart.reduce((n, line) => n + line.qty, 0);
    if (change.remote || !origin || count <= before || reducedMotion()) return;
    navigator.vibrate?.(15);
    flyToCart(origin, count - before);
  });
}

function bindTracker(host) {
  byId('tracker-current').insertAdjacentHTML('afterend', '<p id="buyer-eta" hidden></p>');
  byId('tracker-receipt-btn').insertAdjacentHTML('afterend', actionButton('reorder', 'Pesan lagi'));
  document.querySelector('.receipt-action-group').insertAdjacentHTML('afterbegin', actionButton('pdf', 'Unduh faktur PDF'));
  let previous = '';
  const update = () => {
    const order = host.state.activeTrackerOrderId && getOrder(host.state.activeTrackerOrderId);
    const eta = byId('buyer-eta');
    const text = arrivalEstimate(order);
    if (eta.textContent !== text) eta.textContent = text;
    eta.hidden = !text;
    const tracker = byId('tracker-current');
    const current = order && order.id + ':' + order.status;
    if (current && current !== previous && !reducedMotion()) {
      tracker.animate?.([{ transform: 'translateY(5px)' }, { transform: 'none' }], { duration: 260 });
    }
    previous = current;
    document.querySelector('.tracker-step-controls [data-buyer="reorder"]').hidden = !order || order.status === STATUS.AWAITING;
  };
  new MutationObserver(update).observe(byId('tracker-current'), { childList: true });
  setInterval(() => { if (!document.hidden && host.state.activeTrackerOrderId) update(); }, 15000);
}

function bindTheme() {
  byId('audio-toggle-btn').insertAdjacentHTML('beforebegin', `<button class="audio-toggle" type="button" id="theme-toggle" aria-label="Mode gelap" title="Mode gelap">
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
      <path d="M20 15a9 9 0 0 1-11-11A9 9 0 1 0 20 15Z"/>
      <g><circle cx="12" cy="12" r="4"/><path d="M12 1v4m0 14v4M1 12h4m14 0h4M4 4l3 3m10 10 3 3M4 20l3-3M17 7l3-3"/></g>
    </svg></button>`);
  const toggle = byId('theme-toggle');
  function apply() {
    const dark = getPrefs().theme === 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    toggle.setAttribute('aria-pressed', String(dark));
    toggle.title = dark ? 'Gunakan mode terang' : 'Gunakan mode gelap';
  }
  toggle.addEventListener('click', () => {
    savePrefs({ theme: getPrefs().theme === 'dark' ? 'light' : 'dark' });
    apply();
  });
  window.addEventListener('storage', apply);
  apply();
}

export function initBuyer(host) {
  const grid = byId('product-grid');
  if (!grid?.insertAdjacentHTML || typeof MutationObserver === 'undefined' || byId('buyer-panel')) return;
  const titles = { favorites: 'Favorit', history: 'Riwayat pesanan', account: 'Akun keranjang' };
  const favorites = () => Array.isArray(getPrefs().favorites) ? getPrefs().favorites : [];
  document.querySelector('.catalog-header').insertAdjacentHTML('afterend', `<div class="buyer-actions buyer-tools">
    ${actionButton('favorites', titles.favorites)}${actionButton('history', titles.history)}${actionButton('account', titles.account)}
  </div>`);
  byId('cart-resume').insertAdjacentHTML('beforebegin', `<div class="buyer-actions buyer-cart-tools">
    ${actionButton('history', 'Riwayat')}${actionButton('account', 'Hubungkan perangkat')}</div>`);
  document.body.insertAdjacentHTML('beforeend', `<div id="buyer-panel" class="modal-backdrop" inert>
    <section class="buyer-panel" role="dialog" aria-labelledby="buyer-title" aria-modal="true">
      <div class="bottom-sheet-grabber" aria-hidden="true"></div>
      <div class="modal-header"><h2 id="buyer-title"></h2>
        <button type="button" class="drawer-close" data-buyer="close" aria-label="Tutup">&times;</button>
      </div><div id="buyer-body"></div>
    </section></div>`);
  const panel = byId('buyer-panel');
  const body = byId('buyer-body');
  const account = cartAccount(host);
  const close = () => host.overlays().close(panel);
  panel.addEventListener('click', event => { if (event.target === panel) close(); });

  function decorate() {
    const ids = favorites();
    document.querySelector('.buyer-tools [data-buyer="favorites"]').textContent = 'Favorit (' + ids.length + ')';
    for (const media of grid.querySelectorAll('.card-media')) {
      const id = media.closest('[data-id]').dataset.id;
      const img = media.querySelector('img');
      let button = media.querySelector('[data-buyer]');
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'buyer-heart';
        button.dataset.buyer = 'favorite';
        button.dataset.id = id;
        button.setAttribute('aria-label', 'Favorit untuk ' + img.alt);
        button.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 21 3.4 12C-2 5 7-1 12 6 17-1 26 5 20.6 12Z"/></svg>';
        media.append(button);
      }
      button.setAttribute('aria-pressed', String(ids.includes(id)));
      button.title = ids.includes(id) ? 'Hapus dari favorit' : 'Simpan ke favorit';
    }
  }
  function savedProducts() {
    const products = getProducts();
    return favorites().map(id => {
      const p = products.find(product => product.id === id);
      return `<div class="buyer-row"><strong>${esc(p?.name || 'Produk sudah dihapus')}</strong>
        <p>${p ? formatIDR(p.price) : ''}${p && !isPurchasable(p) ? ' · Habis' : ''}</p>
        <div class="buyer-actions">${p ? actionButton('detail', 'Lihat produk', id) : ''}${actionButton('favorite', 'Hapus dari favorit', id)}</div></div>`;
    }).join('') || '<p>Belum ada favorit. Pilih tanda hati pada foto produk untuk menyimpannya di perangkat ini.</p>';
  }
  function history() {
    const orders = getOrders();
    return getMyOrderIds().map(id => orders.find(o => o.id === id)).filter(Boolean).map(o =>
      `<div class="buyer-row"><strong>${esc(o.invoice)} · ${esc(statusLabel(o.status, o))}</strong>
      <p>${formatDateTime(o.createdAt)} · ${formatIDR(o.totals.total)}</p>
      <p>${esc(o.items.map(i => i.qty + ' × ' + i.name + (i.variant ? ' (' + i.variant + ')' : '')).join(', '))}</p>
      <div class="buyer-actions">${actionButton('track', 'Lacak pesanan', o.id)}
      ${isPaidStatus(o.status) ? actionButton('pdf', 'Unduh faktur PDF', o.id) : ''}
      ${o.status !== STATUS.AWAITING ? actionButton('reorder', 'Pesan lagi', o.id) : ''}</div></div>`
    ).join('') || '<p>Belum ada pesanan tersimpan. Riwayat di perangkat ini memuat hingga 20 pesanan terbaru.</p>';
  }
  function show(view) {
    byId('buyer-title').textContent = titles[view];
    body.innerHTML = view === 'account' ? account.markup() : view === 'favorites' ? savedProducts() : history();
    host.overlays().open(panel, close);
    panel.querySelector('.drawer-close').focus();
  }
  new MutationObserver(decorate).observe(grid, { childList: true });
  window.addEventListener('storage', decorate);
  document.addEventListener('click', event => {
    const trigger = event.target.closest('[data-buyer]');
    if (!trigger) return;
    const { buyer: action, id } = trigger.dataset;
    if (Object.hasOwn(titles, action)) return show(action);
    if (action === 'close') return close();
    if (action === 'favorite') {
      const ids = favorites();
      savePrefs({ favorites: ids.includes(id) ? ids.filter(i => i !== id) : [id, ...ids] });
      decorate();
      if (panel.contains(trigger)) show('favorites');
      return;
    }
    if (action === 'detail') {
      close();
      return host.openQuickView(id);
    }
    if (['pdf', 'track', 'reorder'].includes(action)) {
      const orderId = id || (action === 'pdf' ? host.state.activeReceiptOrderId : host.state.activeTrackerOrderId);
      const order = getMyOrderIds().includes(orderId) && getOrder(orderId);
      if (!order) return host.showDialog('Pesanan ini sudah tidak tersedia di perangkat ini.');
      if (action === 'pdf') return isPaidStatus(order.status) && downloadInvoice(order);
      if (action === 'track') {
        close();
        return host.openOrderTrackerModal(order.id);
      }
      const result = reorder(order.items, getProducts(), host.state.cart);
      if (!result.added) return host.showDialog('Produk atau varian sudah habis, berubah, atau mencapai batas stok di keranjang.');
      host.state.cart = result.cart;
      saveCart(result.cart);
      host.renderCatalog();
      host.updateCartUI();
      close();
      if (!id) byId('order-tracker-modal-backdrop').querySelector('.drawer-close').click();
      host.openCartDrawer();
      if (result.skipped) host.showDialog(`${result.added} barang masuk ke keranjang. ${result.skipped} barang tidak tersedia atau melebihi stok. Periksa harga dan jumlah sebelum membayar.`);
      return;
    }
    account.run(action, () => show('account'));
  });
  decorate();
  bindTheme();
  bindTracker(host);
  bindFeedback(host);
}
