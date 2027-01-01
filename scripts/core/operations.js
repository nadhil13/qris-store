import { beginLoading } from './loading.js';
import { inventoryAdminHeaders, getAdminSessionVersion, onAdminLogout, rejectUnauthorized } from './auth.js';
import { formatIDR as money, formatDateTime, escapeHTML as esc } from './format.js';
import { getProducts, saveAdminOrder, setInventoryStock, getServerNow, subscribe, getAdminOrders } from './store.js';
import { formatInventoryError } from './inventory.js';
import { jakartaDate, salesReport } from './sales-report.js';

const activities = {
  create_cashier: 'Membuat akun kasir', revoke_cashier: 'Mencabut akses kasir', expense: 'Mengubah biaya',
  threshold: 'Mengubah batas stok', cost: 'Mengubah modal', catalog: 'Memperbarui katalog',
  settings: 'Mengubah pengaturan', pos: 'Menerima tunai', confirm: 'Mengonfirmasi pembayaran',
  cancel: 'Membatalkan pesanan', advance: 'Memproses pesanan', adjust: 'Mengatur stok'
};
const options = (rows, key, value) => rows.map(row =>
  `<option value="${esc(key(row))}">${esc(value(row))}</option>`).join('');
const numberField = (name, label, value = '', max = 1e9, min = 0) =>
  `<label>${label}<input name="${name}" type="number" inputmode="numeric" required min="${min}" max="${max}" value="${value}"></label>`;
const stat = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;

async function request(path, body, session = getAdminSessionVersion()) {
  const check = () => { if (session !== getAdminSessionVersion()) throw Error('Sesi telah berakhir.'); };
  check();
  const response = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET', headers: { ...inventoryAdminHeaders(), 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body), cache: 'no-store', signal: AbortSignal.timeout(15000)
  });
  check();
  rejectUnauthorized(response);
  const result = await response.json();
  check();
  if (!response.ok || !result.ok) {
    const error = Error(result.code === 'PRICE_CHANGED' ? 'Harga berubah. Muat ulang katalog sebelum melanjutkan.' :
      result.code === 'INVALID_REQUEST' ? 'Periksa kembali isian Anda.' : formatInventoryError(result));
    error.definitive = response.status >= 400 && response.status < 500;
    throw error;
  }
  return result;
}

async function history(session) {
  const rows = new Map();
  let total;
  for (let page = 1; ; page++) {
    const result = await request('history?limit=100&page=' + page, null, session);
    total ??= result.total;
    for (const order of result.orders) rows.set(order.id, order);
    if (!result.orders.length || page * 100 >= total) break;
  }
  if (rows.size !== total) throw Error('Daftar pesanan berubah. Muat ulang laporan.');
  return rows;
}

function reportView(report, period) {
  const max = Math.max(1, ...report.bars.map(b => b.revenue));
  return `<div class="ops-line">
    <h4>Omzet penjualan</h4>
    <label>Periode<select name="period">${[['daily', 'Harian'], ['weekly', 'Mingguan'], ['monthly', 'Bulanan']]
      .map(([id, label]) => `<option value="${id}" ${id === period ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
    </div>
    <strong class="ops-total" data-count="revenue" data-value="${report.revenue}">${money(report.revenue)}</strong>
    <p>${report.count} transaksi lunas sejak ${jakartaDate(report.bars[0].start)} WIB. ${period === 'weekly' ? 'Minggu dimulai hari Senin.' : ''}</p>
    <div class="ops-split">
      <ol class="ops-bars" aria-label="Omzet per periode">${report.bars.map(b =>
        `<li><span>${esc(b.label)}</span><i aria-hidden="true" style="width:${100 * b.revenue / max}%"></i><span>${money(b.revenue)}</span></li>`).join('')}</ol>
      <div><h4>Produk terlaris</h4>
      ${report.top.length ? `<ol class="ops-list">${report.top.slice(0, 10).map(p =>
        `<li><span>${esc(p.name)}</span><strong>${p.qty} unit</strong></li>`).join('')}</ol>` : '<p>Belum ada produk terjual pada periode ini.</p>'}
      </div>
    </div>
    <h4>Perhitungan laba</h4>
    <dl class="ops-ledger">
    ${stat('Ongkir, kemasan, dan kode unik', money(report.fees))}
    ${stat('Modal produk terjual', report.missing.length ? 'Belum lengkap' : money(report.capital))}
    ${stat('Biaya operasional', money(report.overhead))}
    ${stat('Keuntungan bersih', report.profit === null ? 'Belum dihitung' : money(report.profit))}
    </dl>
    <p>Omzet setelah diskon dikurangi biaya di atas. Masukkan semua pengeluaran di tab Modal &amp; stok.</p>
    ${report.missing.length ? `<p>Isi modal untuk ${report.missing.map(p => esc(p.name)).join(', ')} agar laba bisa dihitung.</p>` : ''}`;
}

function costView(data, products, orders) {
  const names = new Map(products.map(p => [p.id, p.name]));
  for (const order of orders.values()) for (const item of order.items) {
    if (!names.has(item.productId)) names.set(item.productId, item.name);
  }
  const today = jakartaDate(getServerNow());
  return `<h4>Modal per unit</h4>
    <p>Nilai pertama berlaku juga untuk penjualan sebelumnya. Perubahan berikutnya berlaku sejak disimpan, untuk semua varian produk.</p>
    <form data-op="cost"><label>Produk<select name="productId" required>${options([...names], p => p[0], p => p[1])}</select></label>
    ${numberField('cost', 'Modal (Rp)')}<button>Simpan modal</button></form>
    <h4>Biaya operasional</h4>
    <p>Masukkan total biaya di luar modal, ongkir, dan kemasan. Nilai baru menggantikan biaya pada tanggal yang sama.</p>
    <form data-op="expense"><label>Tanggal (WIB)<input type="date" name="date" value="${today}" max="${today}" required></label>
    ${numberField('amount', 'Total harian (Rp)', data.expenses.find(e => e.date === today)?.amount ?? '')}<button>Simpan biaya</button></form>
    <h4>Peringatan stok</h4>
    <form data-op="threshold">${numberField('threshold', 'Ingatkan saat sisa stok paling banyak', data.threshold)}<button>Simpan batas</button></form>`;
}

function teamView(data) {
  return `<h4>Akun kasir</h4>
    <p>Kasir bisa melihat pesanan, mengonfirmasi pembayaran, memproses pesanan, dan mencatat transaksi tunai.</p>
    <form data-op="create_cashier"><label>Nama kasir<input name="name" required maxlength="64" autocomplete="off"></label><button>Buat akun kasir</button></form>
    <div id="ops-key"></div>
    <ul class="ops-list">${data.accounts.map(a =>
      `<li><span>${esc(a.name)} · ${esc(a.id.slice(-6))}</span><button type="button" data-revoke="${esc(a.id)}">Cabut akses</button></li>`).join('')}</ul>
    ${data.accounts.length ? '' : '<p>Belum ada akun kasir.</p>'}
    <h4>Riwayat aktivitas</h4>
    ${data.audit.length ? `<p>Menampilkan hingga 500 aktivitas terbaru.</p>
      <ol class="ops-log">${data.audit.map(e => `<li><time>${esc(formatDateTime(e.at))}</time><strong>${esc(e.actor)}</strong>
      <span>${esc(activities[e.action] || e.action)} · ${esc(e.subject)}</span></li>`).join('')}</ol>` : '<p>Belum ada aktivitas.</p>'}`;
}

function posView(products, cart, locked) {
  const total = cart.reduce((sum, row) => sum + row.qty * row.price, 0);
  return `<h4>Kasir tunai</h4>
    ${locked ? '<p>Periksa pembayaran sebelumnya dengan mengirim ulang transaksi yang sama.</p>' :
      `<form data-op="add">
        <label>Produk dan varian<select name="line" required>${options(products, p => p.index, p => p.label + ' · ' + money(p.price))}</select></label>
        ${numberField('qty', 'Jumlah', 1, 99, 1)}<button ${products.length ? '' : 'disabled'}>Tambah</button>
      </form>`}
    ${cart.length ? `<ul class="ops-list">${cart.map((row, index) =>
      `<li><span>${row.qty} × ${esc(row.label)}</span><strong>${money(row.qty * row.price)}</strong>
      ${locked ? '' : `<button type="button" data-remove="${index}">Hapus</button>`}</li>`).join('')}</ul>
      <dl class="ops-ledger">${stat('Total tunai', money(total))}</dl>
      <form data-op="pos">${locked ? '' : numberField('cash', 'Tunai diterima (Rp)', '', 1e12, total)}
      <button class="ops-primary">${locked ? 'Periksa transaksi' : 'Catat pembayaran'}</button></form>` :
      `<p>${products.length ? 'Pilih produk untuk memulai transaksi.' : 'Tidak ada produk yang tersedia.'}</p>`}
      <p role="status" id="ops-change"></p>`;
}

export function initOperations({ state, showToast, showDialog }) {
  const root = document.getElementById('admin-operations');
  const section = document.getElementById('admin-section-operations');
  if (!root || !section || root.dataset.bound) return;
  root.dataset.bound = 'true';
  const tabs = { report: 'Laporan', cost: 'Modal & stok', team: 'Akun & aktivitas', pos: 'Kasir' };
  let data, pending, lines, busy = false;
  let orders = new Map(), tab = 'report', period = 'daily', cart = [];
  const counters = new Map();
  const field = name => root.querySelector('[name="' + name + '"]');
  const total = () => cart.reduce((sum, item) => sum + item.price * item.qty, 0);
  const message = text => {
    const status = root.querySelector('#ops-message');
    if (status) status.textContent = text;
  };

  function countChanges() {
    for (const el of root.querySelectorAll('[data-count]')) {
      const { count, value } = el.dataset;
      const start = counters.get(count);
      counters.set(count, Number(value));
      if (start == null || start === Number(value) || matchMedia('(prefers-reduced-motion: reduce)').matches) continue;
      const begin = performance.now();
      const frame = now => {
        if (!el.isConnected) return;
        const progress = Math.max(0, Math.min(1, (now - begin) / 320));
        const n = Math.round(start + (Number(value) - start) * progress);
        el.textContent = count === 'revenue' ? money(n) : n;
        if (progress < 1) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }
  }

  function stockWarning() {
    const area = root.querySelector('#ops-warning');
    if (!area || !data || data.role !== 'owner') return;
    const low = getProducts().filter(p => p.stock != null && p.stock <= data.threshold).sort((a, b) => a.stock - b.stock);
    area.innerHTML = low.length ? `<details ${tab === 'cost' ? 'open' : ''}><summary>${low.length} produk hampir habis atau kosong</summary>
      <ul class="ops-list">${low.map(p => `<li>${esc(p.name)} <strong>Sisa <span data-count="stock-${esc(p.id)}" data-value="${p.stock}">${p.stock}</span></strong></li>`).join('')}</ul></details>`
      : (tab === 'cost' ? 'Semua produk dengan stok terbatas masih di atas batas peringatan.' : '');
    countChanges();
  }

  function render(focus) {
    const owner = data.role === 'owner';
    if (!owner) tab = 'pos';
    const products = getProducts();
    lines = products.filter(p => p.isAvailable !== false && p.stock !== 0).flatMap(p =>
      (p.variants?.length ? p.variants : [{ label: '', delta: 0 }]).map(v => ({
        productId: p.id, variant: v.label, price: p.price + v.delta, stock: p.stock,
        label: p.name + (v.label ? ' · ' + v.label : '')
      })));
    lines.forEach((line, i) => { line.index = i; });
    root.innerHTML = `<div class="ops-tools">${owner ? Object.entries(tabs).map(([id, title]) =>
        `<button type="button" data-tab="${id}" aria-pressed="${id === tab}">${esc(title)}</button>`).join('')
        : `<strong>Kasir · ${esc(data.name)}</strong>`}
      <button type="button" data-sync>Perbarui</button></div>
      <p id="ops-message" role="status"></p><div id="ops-warning" aria-live="polite"></div>
      <div id="ops-panel">${tab === 'report' ? reportView(salesReport(orders.values(), data, period, getServerNow()), period)
        : tab === 'cost' ? costView(data, products, orders) : tab === 'team' ? teamView(data) : posView(lines, cart, pending)}</div>`;
    if (tab === 'cost') setCost();
    stockWarning();
    if (focus) root.querySelector(focus)?.focus({ preventScroll: true });
  }

  function setCost() {
    field('cost').value = data.costs.findLast(row => row.productId === field('productId').value)?.cost ?? '';
  }

  async function load() {
    if (busy || section.hidden || !state.adminAuthenticated) return;
    const session = getAdminSessionVersion();
    busy = true;
    root.innerHTML = '<p role="status">Memuat data toko…</p>';
    const finish = beginLoading(root.firstElementChild, 'report');
    try {
      const profile = await request('operations', null, session);
      if (profile.role === 'owner') orders = await history(session);
      if (session !== getAdminSessionVersion()) return;
      data = profile;
      render();
    } catch (error) {
      if (session === getAdminSessionVersion()) root.innerHTML = `<p role="alert">Gagal memuat data toko. ${esc(error.message)}</p><button type="button" data-sync>Coba lagi</button>`;
    } finally {
      finish();
      if (session === getAdminSessionVersion()) busy = false;
    }
  }

  async function save(payload, session) {
    const result = await request('operations', payload, session);
    if (result.token) {
      data.accounts.push(result.account);
      render();
      const key = root.querySelector('#ops-key');
      key.innerHTML = '<label>Salin token masuk kasir sekarang. Token hanya tampil sekali.<input readonly></label><button type="button" data-dismiss>Sembunyikan token</button>';
      const input = key.querySelector('input');
      input.value = result.token;
      input.select();
    } else {
      data = await request('operations', null, session);
      render();
      message('Perubahan tersimpan.');
    }
  }

  async function collect(cash, session) {
    if (!pending) {
      if (!cart.length || cash < total() || !await showDialog('Uang tunai ' + money(cash) + ' sudah diterima?', { kind: 'confirm' })) return;
      if (session !== getAdminSessionVersion()) return;
      pending = { cash, body: {
        action: 'pos', id: 'inv_' + crypto.randomUUID(), capability: crypto.randomUUID() + crypto.randomUUID(),
        items: cart.map(({ productId, variant, qty }) => ({ productId, variant, qty })), expectedTotal: total()
      } };
    }
    let result;
    try {
      result = await request('inventory', pending.body, session);
      if (result.order?.id !== pending.body.id) throw Error('Respons transaksi belum lengkap.');
    } catch (error) {
      if (session !== getAdminSessionVersion()) return;
      if (error.definitive) pending = null;
      render();
      throw error;
    }
    const { order, stock } = result;
    const change = pending.cash - order.totals.total;
    pending = null;
    cart = [];
    orders.set(order.id, order);
    setInventoryStock(stock);
    saveAdminOrder({ ...order, inventory: true });
    render('[name="line"]');
    message('Lunas · ' + order.invoice + ' · ' + money(order.totals.total) + '. Kembalian ' + money(change) + '.');
  }

  async function run(fn) {
    if (busy) return;
    const session = getAdminSessionVersion();
    busy = true;
    root.setAttribute('aria-busy', 'true');
    const finish = beginLoading(root.querySelector('#ops-message'));
    message('Memproses…');
    try { await fn(session); }
    catch (error) {
      if (session === getAdminSessionVersion()) message(error.message || 'Permintaan gagal. Periksa koneksi.');
    } finally {
      finish();
      if (session === getAdminSessionVersion()) {
        busy = false;
        root.removeAttribute('aria-busy');
        if (root.querySelector('#ops-message')?.textContent === 'Memproses…') message('');
      }
    }
  }

  root.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button || busy) return;
    const { tab: next, sync, revoke, remove, dismiss } = button.dataset;
    if (next) {
      tab = next;
      render('[data-tab="' + next + '"]');
    } else if (sync != null) load();
    else if (dismiss != null) root.querySelector('#ops-key').replaceChildren();
    else if (remove != null && !pending) {
      cart.splice(Number(remove), 1);
      render('[name="line"]');
    } else if (revoke) run(async session => {
      if (await showDialog('Cabut akses akun kasir ini?', { kind: 'confirm' })) await save({ action: 'revoke_cashier', id: revoke }, session);
    });
  });

  root.addEventListener('change', event => {
    if (busy) return;
    const { name, value } = event.target;
    if (name === 'period') { period = value; render('[name="period"]'); }
    if (name === 'productId') setCost();
    if (name === 'date') field('amount').value = data.expenses.find(row => row.date === value)?.amount ?? '';
  });
  root.addEventListener('input', event => {
    if (event.target.name === 'cash') {
      const change = Number(event.target.value) - total();
      root.querySelector('#ops-change').textContent = change < 0 ? 'Kurang ' + money(-change) : 'Kembalian ' + money(change);
    }
  });
  root.addEventListener('submit', event => {
    event.preventDefault();
    const action = event.target.dataset.op;
    const values = Object.fromEntries(new FormData(event.target));
    run(async session => {
      if (action === 'add') {
        const line = lines[values.line];
        const qty = Number(values.qty);
        const same = cart.filter(row => row.productId === line.productId);
        const previous = same.find(row => row.variant === line.variant);
        if (same.reduce((sum, row) => sum + row.qty, qty) > Math.min(99, line.stock ?? 99)) throw Error('Jumlah melebihi stok atau batas 99 unit per produk.');
        if (previous) previous.qty += qty;
        else cart.push({ ...line, qty });
        render('[name="line"]');
      } else if (action === 'pos') await collect(Number(values.cash), session);
      else {
        for (const key of ['amount', 'threshold', 'cost']) if (key in values) values[key] = Number(values[key]);
        await save({ ...values, action }, session);
      }
    });
  });

  new MutationObserver(() => {
    if (!section.hidden) load();
    else root.querySelector('#ops-key')?.replaceChildren();
  }).observe(section, { attributes: true, attributeFilter: ['hidden'] });
  subscribe(change => {
    if (!data || !state.adminAuthenticated || data.role !== 'owner') return;
    if (change.domain === 'products') stockWarning();
    if (change.domain === 'orders' && !busy) {
      for (const order of getAdminOrders()) if (order.inventory) orders.set(order.id, order);
      if (!section.hidden && tab === 'report') render(document.activeElement === field('period') ? '[name="period"]' : null);
    }
  });
  onAdminLogout(() => {
    data = pending = null;
    counters.clear();
    orders.clear();
    cart = [];
    busy = false;
    tab = 'report';
    root.removeAttribute('aria-busy');
    root.replaceChildren();
  });
  load();
}
