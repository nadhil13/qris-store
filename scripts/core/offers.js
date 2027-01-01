import { beginLoading } from './loading.js';
import { computeTotals } from './cart.js';
import { inventoryAdminHeaders, onAdminLogout, rejectUnauthorized, getAdminSessionVersion } from './auth.js';

let offers, context, offset = 0;
const serverNow = () => Date.now() + offset;
const eligible = (item, now) => item && item.active !== false
  && (!item.startsAt || item.startsAt <= now) && (!item.endsAt || now < item.endsAt)
  && (!item.limit || (item.used || 0) < item.limit);

export function availableVouchers(fallback = []) {
  const now = serverNow();
  return (offers?.vouchers ?? fallback).filter(voucher => eligible(voucher, now));
}

export function estimateShipping(methods, address, zones = offers?.zones || []) {
  const text = ' ' + String(address || '').replace(/[^a-zA-Z0-9]+/g, ' ').toLowerCase() + ' ';
  let match;
  for (const zone of zones) {
    if (text.includes(' ' + zone.area.toLowerCase() + ' ') && (!match || match.area.length < zone.area.length)) match = zone;
  }
  if (!match) return methods;
  return methods.map(method => ['instant', 'regular'].includes(method.id)
    ? { ...method, price: match[method.id], eta: method.eta + ' · ' + match.area }
    : method);
}

export function calculateDiscount(subtotal, flash, voucher) {
  const sale = flash ? Math.round(subtotal * flash.percent / 100) : 0;
  const extra = voucher ? Math.round((subtotal - sale) * voucher.percent / 100) : 0;
  return { sale, discount: sale + extra };
}

export function quotePromotions(config, uses, code, subtotal, now) {
  const keys = [];
  function select(item, key) {
    if (!eligible(item, now) || (item.limit && (uses[key] || 0) >= item.limit)) return null;
    keys.push(key);
    return item;
  }
  const voucher = select(config.vouchers.find(v => v.code === code), 'v:' + code);
  if (code && !voucher) return null;
  const flash = select(config.flash, 'f:' + config.flash?.startsAt);
  return { keys, ...calculateDiscount(subtotal, flash, voucher) };
}

export function discountedTotals({ voucher, ...cart }) {
  const totals = computeTotals(cart);
  const flash = eligible(offers?.flash, serverNow()) ? offers.flash : null;
  const { discount, sale } = calculateDiscount(totals.subtotal, flash, voucher);
  const parts = [];
  if (sale) parts.push('Flash sale ' + flash.percent + '%');
  if (voucher) parts.push(voucher.code + ' (' + voucher.percent + '%)');
  return { ...totals, discount, total: totals.total - discount, discountLabel: parts.join(' + ') };
}

let banner, timer, serial = 0;

async function request(admin, changes) {
  const session = getAdminSessionVersion();
  const response = await fetch(admin ? '/api/offers?admin=1' : '/api/offers', {
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
    headers: { ...(admin ? inventoryAdminHeaders() : {}), ...(changes ? { 'Content-Type': 'application/json' } : {}) },
    ...(changes ? { method: 'POST', body: JSON.stringify(changes) } : {})
  });
  const data = await response.json();
  if (admin && session !== getAdminSessionVersion()) throw Error();
  if (admin) rejectUnauthorized(response);
  if (!response.ok || !data.ok) throw Error(data.code);
  return data;
}

function displayOffers() {
  const now = serverNow();
  const { flash, vouchers } = offers;
  const active = eligible(flash, now);
  const text = [offers.banner];
  if (active) {
    const until = new Date(flash.endsAt).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' });
    text.push('Flash sale ' + flash.percent + '% untuk semua produk hingga ' + until + '. Diskon otomatis di keranjang.');
  }
  banner.textContent = text.filter(Boolean).join(' · ');
  banner.hidden = !banner.textContent;
  const { state, updateCartUI, showToast } = context;
  if (state.activeVoucherCode && !availableVouchers().some(v => v.code === state.activeVoucherCode)) {
    state.activeVoucherCode = '';
    state.voucherDiscountPercent = 0;
    showToast('Voucher sudah tidak berlaku. Periksa kembali total pesanan.');
  }
  updateCartUI();
  clearTimeout(timer);
  const times = [flash?.startsAt, flash?.endsAt, ...vouchers.map(v => v.endsAt)].filter(t => t > now);
  if (times.length) timer = setTimeout(displayOffers, Math.min(2147483647, Math.min(...times) - now + 5));
}

export async function refreshOffers() {
  if (!context) return;
  const id = ++serial;
  try {
    const data = await request(false);
    if (id !== serial) return;
    offset = data.serverTime - Date.now();
    offers = data.offers;
    displayOffers();
  } catch {
    // A failed refresh must not silently remove a discount from an open cart.
  }
}

const localTime = stamp => {
  if (!stamp) return '';
  const date = new Date(stamp);
  return new Date(stamp - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

function mountEditor(section) {
  const editor = document.createElement('details');
  editor.className = 'offer-editor';
  editor.innerHTML = `
    <summary>Promo, voucher, dan tarif pengiriman</summary>
    <p role="status"></p>
    <form hidden>
      <fieldset>
        <legend>Banner promo</legend>
        <label>Pesan di atas katalog
          <input name="banner" maxlength="160" placeholder="Kosongkan untuk menyembunyikan banner" />
        </label>
      </fieldset>
      <fieldset>
        <legend>Flash sale</legend>
        <p>Diskon otomatis untuk semua produk. Voucher memotong sisa subtotal setelah flash sale. Jam mengikuti waktu perangkat ini.</p>
        <div data-rows="flash"></div>
        <button class="btn-secondary" type="button" data-add="flash">Jadwalkan flash sale</button>
      </fieldset>
      <fieldset>
        <legend>Voucher</legend>
        <p>Kode aktif tersedia untuk umum. Kuota berlaku per kode atau per jadwal flash sale. Isi 0 untuk pemakaian tanpa batas. Pesanan batal atau kedaluwarsa mengembalikan kuota.</p>
        <div data-rows="voucher"></div>
        <button class="btn-secondary" type="button" data-add="voucher">Tambah voucher</button>
      </fieldset>
      <fieldset>
        <legend>Tarif pengiriman per wilayah</legend>
        <p>Masukkan nama wilayah atau kode pos. Jika alamat cocok dengan beberapa wilayah, toko memakai nama terpanjang. Alamat lain mengikuti tarif standar.</p>
        <div data-rows="zone"></div>
        <button class="btn-secondary" type="button" data-add="zone">Tambah wilayah</button>
      </fieldset>
      <button type="submit" class="btn-primary">Simpan promo dan tarif</button>
    </form>
    <button class="btn-secondary" type="button" data-reload>Muat ulang pengaturan</button>`;
  section.append(editor);
  const form = editor.querySelector('form');
  const status = editor.querySelector('[role=status]');
  const reload = editor.querySelector('[data-reload]');
  let revision;

  function add(type, item = {}) {
    const addButton = form.querySelector('[data-add=' + type + ']');
    const row = document.createElement('div');
    row.className = 'offer-row';
    if (type === 'zone') {
      row.innerHTML = `
        <label>Wilayah atau kode pos<input name="area" required maxlength="48" pattern="[A-Za-z0-9][A-Za-z0-9 ]{1,47}" /></label>
        <label>Instan (Rp)<input name="instant" type="number" required min="0" max="100000000" /></label>
        <label>Reguler (Rp)<input name="regular" type="number" required min="0" max="100000000" /></label>`;
    } else {
      const flash = type === 'flash';
      row.innerHTML = (flash
        ? '<label>Mulai<input type="datetime-local" name="startsAt" required /></label>'
        : '<label>Kode voucher<input name="code" required pattern="[a-zA-Z0-9_\\-]{2,32}" maxlength="32" /></label>') + `
        <label>Diskon (%)<input type="number" name="percent" min="1" max="99" required /></label>
        <label>Kuota (pesanan)<input type="number" name="limit" min="0" max="1000000" required value="0" /></label>
        <label>Berakhir${flash ? '' : ' (opsional)'}<input type="datetime-local" name="endsAt" ${flash ? 'required' : ''} /></label>
        <label class="offer-active"><input name="active" type="checkbox" checked /> Aktif</label>`;
      if (flash) addButton.hidden = true;
      if (item.used != null) {
        const count = document.createElement('span');
        count.textContent = item.used + ' pemakaian';
        row.append(count);
      }
    }
    for (const input of row.querySelectorAll('input')) {
      if (item[input.name] == null) continue;
      if (input.type === 'checkbox') input.checked = item.active;
      else input.value = input.type === 'datetime-local' ? localTime(item[input.name]) : item[input.name];
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn-secondary';
    remove.textContent = 'Hapus ' + ({ flash: 'flash sale', voucher: 'voucher', zone: 'wilayah' })[type];
    remove.onclick = () => { row.remove(); addButton.hidden = false; addButton.focus(); };
    row.append(remove);
    form.querySelector('[data-rows=' + type + ']').append(row);
    return row;
  }
  function collect(type) {
    return [...form.querySelectorAll('[data-rows=' + type + '] .offer-row')].map(row => {
      const result = {};
      for (const field of row.querySelectorAll('input')) {
        if (field.type === 'checkbox') result[field.name] = field.checked;
        else if (field.type === 'datetime-local') result[field.name] = field.value ? Date.parse(field.value) : 0;
        else if (field.type === 'number') result[field.name] = field.valueAsNumber;
        else result[field.name] = field.value.trim();
      }
      return result;
    });
  }
  async function sync(next) {
    const session = getAdminSessionVersion();
    const finish = beginLoading(status, form.hidden ? 'form' : 'line');
    reload.disabled = form.inert = true;
    status.textContent = next ? 'Menyimpan perubahan…' : 'Memuat promo dan tarif…';
    try {
      const { offers: data } = await request(true, next);
      revision = data.revision;
      form.elements.banner.value = data.banner;
      for (const rows of form.querySelectorAll('[data-rows]')) rows.replaceChildren();
      form.querySelector('[data-add=flash]').hidden = false;
      if (data.flash) add('flash', data.flash);
      for (const voucher of data.vouchers) add('voucher', voucher);
      for (const zone of data.zones) add('zone', zone);
      form.hidden = false;
      status.textContent = next ? 'Promo dan tarif tersimpan.' : '';
      if (next) {
        context.showToast(status.textContent);
        void refreshOffers();
      }
    } catch (error) {
      if (session !== getAdminSessionVersion()) return;
      status.textContent = error.message === 'REVISION_CONFLICT'
        ? 'Admin lain mengubah pengaturan. Muat ulang sebelum menyimpan.'
        : error.message === 'INVALID_OFFERS'
          ? 'Periksa kode dan wilayah ganda serta waktu mulai dan berakhir.'
          : 'Toko belum bisa memproses pengaturan. Coba lagi.';
      context.showToast(status.textContent);
    } finally {
      finish();
      reload.disabled = form.inert = false;
    }
  }
  for (const button of form.querySelectorAll('[data-add]')) {
    button.onclick = () => add(button.dataset.add).querySelector('input').focus();
  }
  form.onsubmit = event => {
    event.preventDefault();
    void sync({ revision, banner: form.elements.banner.value, flash: collect('flash')[0] || null,
      vouchers: collect('voucher'), zones: collect('zone') });
  };
  editor.ontoggle = () => { if (editor.open && form.hidden && !reload.disabled) void sync(); };
  reload.onclick = () => void sync();
  onAdminLogout(() => {
    form.hidden = true;
    editor.open = false;
    form.reset();
    for (const rows of form.querySelectorAll('[data-rows]')) rows.replaceChildren();
  });
}

export function initOffers(app) {
  const catalog = document.getElementById('katalog');
  if (context || !catalog?.prepend || location.protocol === 'file:') return;
  context = app;
  banner = document.createElement('p');
  banner.className = 'offer-banner';
  banner.hidden = true;
  catalog.prepend(banner);
  const section = document.getElementById('admin-section-storefront');
  if (section) mountEditor(section);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refreshOffers(); });
  window.setInterval(() => { if (!document.hidden) void refreshOffers(); }, 60000);
  void refreshOffers();
}
