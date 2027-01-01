import {
  PRODUCTS as SEED_PRODUCTS,
  CATEGORIES,
  getAllCategories,
  getCategoryLabel
} from './core/catalog.js';
import { createModalManager, createDialogService, bindTabs } from './core/dialogs.js';

import { initBuyer } from './core/buyer.js';
import { initOffers, availableVouchers, estimateShipping, discountedTotals, refreshOffers } from './core/offers.js';
import { initOperations } from './core/operations.js';
import { initLive, streaming } from './core/live.js';
import { initIntelligence, refreshHistory, markDisplay, showGateway } from './core/intelligence.js';

let modalManager;
let modalManagerDoc;
let dialogService;
let dialogServiceDoc;
function overlays() {
  if (!modalManager || modalManagerDoc !== document) {
    modalManagerDoc = document;
    modalManager = createModalManager(document);
  }
  return modalManager;
}
function showDialog(message, options) {
  if (!dialogService || dialogServiceDoc !== document) {
    dialogServiceDoc = document;
    dialogService = createDialogService(overlays(), document);
  }
  return dialogService(message, options);
}
import {
  lineKey,
  getVariant,
  unitPrice,
  isPurchasable,
  maxQty,
  productQty,
  addLine,
  setLineQty,
  setLineNote,
  removeLine,
  resolveLines,
  findVoucher,
  isDigitalOnly,
  isStrictDigitalOnly,
  productRequiresShipping
} from './core/cart.js';
import {
  STATUS,
  PAYMENT_WINDOW_MS,
  createOrder,
  statusLabel,
  trackerSteps,
  remainingMs,
  isExpired,
  applyExpiry,
  markPaid,
  isPaidStatus,
  isOpenStatus
} from './core/orders.js';
import {
  formatIDR,
  formatDateTime,
  formatTime,
  formatCountdown,
  escapeHTML,
  normalizePhone
} from './core/format.js';
import {
  calculateCRC16,
  parseEMVCoQRIS,
  validateQRIS,
  describeQRIS,
  convertStaticToDynamicQRIS,
  renderQRCodeSVG,
  renderQRCodeCanvas,
  qrMatrix,
  acquirerLabel,
  DEMO_STATIC_QRIS
} from './qris.js';
import {
  getProducts,
  getInventoryStock,
  getProduct,
  getOrders,
  getOrder,
  saveOrder,
  sweepExpiredOrders,
  clearOrders,
  getSettings,
  saveSettings,
  syncSettingsWithCloud,
  syncOrdersWithCloud,
  pushSettingsToCloud,
  moveStockForOrder,
  getCart,
  saveCart,
  getMyOrderIds,
  rememberMyOrder,
  forgetMyOrder,
  getPrefs,
  savePrefs,
  subscribe,
  isRealtimeSupported,
  getServerNow,
  STORAGE_KEYS
} from './core/store.js';
import {
  buildPaymentPayload,
  paymentStaticPayload,
  watchOrder
} from './core/payments.js';

import {
  reserveInventory,
  getPendingReservation,
  refreshInventoryOrder,
  cancelBuyerOrder,
  isInventoryOrder,
  syncInventory,
  listInventoryOrders,
  hasInventoryAdminToken,
  formatInventoryError
} from './core/inventory.js';

// Realtime synchronization across browser tabs powered by BroadcastChannel
export const REALTIME_CHANNEL_TYPE = typeof BroadcastChannel !== 'undefined' ? 'BroadcastChannel' : 'StorageEvent';
export const PRODUCTS = [...SEED_PRODUCTS];
export { getCategoryLabel };

export const STORAGE_KEY_CUSTOM_PRODUCTS = STORAGE_KEYS.products;
export const STORAGE_KEY_ADMIN_SESSION = 'an.admin.session.v3';

export function updateStorefrontStatus() {
  const { store } = getSettings();
  const statusPrefix = store.isOpen === false ? 'Tutup' : 'Buka';
  const hoursLabel = store.hours || 'Jam operasional belum diatur';
  const label = document.getElementById('store-status-label');
  if (label) label.textContent = `${statusPrefix} (${hoursLabel})`;
  const dot = document.getElementById('store-status-dot');
  if (dot) dot.hidden = store.isOpen === false;

  const footerLabel = document.getElementById('footer-status-label');
  if (footerLabel) footerLabel.textContent = `${statusPrefix} · ${hoursLabel}`;
  const footerDot = document.getElementById('footer-status-dot');
  if (footerDot) footerDot.hidden = store.isOpen === false;

  const waNum = configuredWhatsApp(store.whatsapp);
  const footerWaLabel = document.getElementById('footer-whatsapp-label');
  if (footerWaLabel) footerWaLabel.textContent = waNum ? 'WhatsApp Toko' : 'WhatsApp belum diatur';
  document.querySelectorAll('[data-store-whatsapp]').forEach((el) => {
    if (waNum) {
      el.href = `https://wa.me/${waNum}`;
      el.target = '_blank';
      el.rel = 'noreferrer noopener';
      el.setAttribute('aria-disabled', 'false');
    } else {
      el.href = '#pembayaran-info';
      el.target = '';
      el.removeAttribute?.('target');
      el.removeAttribute?.('rel');
      el.setAttribute('aria-disabled', 'true');
    }
  });
  syncFeaturedShowcase();
}

export function toggleFooterPrivacy(forceOpen) {
  const panel = document.getElementById('privasi');
  const trigger = document.getElementById('footer-privacy-trigger');
  if (!panel) return false;
  const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : panel.hidden;
  panel.hidden = !shouldOpen;
  if (trigger) trigger.setAttribute('aria-expanded', shouldOpen ? 'true' : 'false');
  if (shouldOpen && typeof window !== 'undefined' && window.gsap && !isReducedMotion()) {
    window.gsap.fromTo(panel, { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.34, ease: 'power2.out', clearProps: 'transform,opacity' });
  }
  scheduleScrollTriggerRefresh();
  if (shouldOpen && forceOpen === true) {
    panel.scrollIntoView?.({ behavior: isReducedMotion() ? 'instant' : 'smooth', block: 'nearest' });
    panel.focus?.({ preventScroll: true });
  }
  return shouldOpen;
}

function configuredWhatsApp(value) {
  const number = normalizePhone(value);
  return /^62\d{8,13}$/.test(number) ? number : '';
}

function requireWhatsApp() {
  const number = configuredWhatsApp(getSettings().store.whatsapp);
  if (!number) showToast('Nomor WhatsApp toko belum tersedia. Silakan gunakan pembayaran QRIS.');
  return number;
}

function canCheckout() {
  const products = getProducts();
  const invalidLine = resolveLines(state.cart, products).find((line) =>
    !line.available || productQty(state.cart, line.productId) > maxQty(line.product));
  if (invalidLine) {
    showToast('Stok berubah. Sesuaikan atau hapus item keranjang sebelum melanjutkan.');
    updateCartUI();
    return false;
  }
  const { store } = getSettings();
  if (store.isOpen !== false) return true;
  showToast(`Toko sedang tutup. Jam operasional: ${store.hours || 'belum diatur'}.`);
  return false;
}

class SoundFX {
  constructor() {
    this.ctx = null;
    this.enabled = getPrefs().audio !== false;
  }

  init() {
    if (!this.ctx && typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext)) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => { });
    }
  }

  toggle(force) {
    this.enabled = typeof force === 'boolean' ? force : !this.enabled;
    savePrefs({ audio: this.enabled });
    return this.enabled;
  }

  playClick() {
    if (!this.enabled) return;
    this.init();
    if (!this.ctx) return;
    try {
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(640, now);
      osc.frequency.exponentialRampToValueAtTime(320, now + 0.04);
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.045);
    } catch { }
  }

  playSuccess() {
    if (!this.enabled) return;
    this.init();
    if (!this.ctx) return;
    try {
      const now = this.ctx.currentTime;
      const notes = [523.25, 659.25, 783.99]; // C5, E5, G5
      notes.forEach((freq, i) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        const start = now + i * 0.09;
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.09, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.22);
        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(start);
        osc.stop(start + 0.23);
      });
    } catch { }
  }

  playCashChime() {
    if (!this.enabled) return;
    this.init();
    if (!this.ctx) return;
    try {
      const now = this.ctx.currentTime;
      const osc1 = this.ctx.createOscillator();
      const gain1 = this.ctx.createGain();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(1320, now);
      osc1.frequency.exponentialRampToValueAtTime(1760, now + 0.08);
      gain1.gain.setValueAtTime(0.16, now);
      gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
      osc1.connect(gain1);
      gain1.connect(this.ctx.destination);
      osc1.start(now);
      osc1.stop(now + 0.16);

      const oscBell = this.ctx.createOscillator();
      const gainBell = this.ctx.createGain();
      oscBell.type = 'sine';
      oscBell.frequency.setValueAtTime(2093, now + 0.08);
      gainBell.gain.setValueAtTime(0.24, now + 0.08);
      gainBell.gain.exponentialRampToValueAtTime(0.0001, now + 0.85);
      oscBell.connect(gainBell);
      gainBell.connect(this.ctx.destination);
      oscBell.start(now + 0.08);
      oscBell.stop(now + 0.85);
    } catch { }
  }

  playOrderAlert() {
    if (!this.enabled) return;
    this.init();
    if (!this.ctx) return;
    try {
      const now = this.ctx.currentTime;
      [660, 880, 1100].forEach((freq, idx) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        const start = now + idx * 0.085;
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.14, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.24);
        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(start);
        osc.stop(start + 0.25);
      });
    } catch { }
  }
}

const sfx = new SoundFX();

export const state = {
  activeCategory: 'semua',
  searchQuery: '',
  sortBy: 'featured',
  cart: getCart(),
  activeShippingId: 'instant',
  activeVoucherCode: '',
  voucherDiscountPercent: 0,
  customer: { name: '', phone: '', address: '' },
  activeQuickViewId: null,
  selectedQuickViewVariant: null,
  activeCheckoutOrderId: null,
  activeReceiptOrderId: null,
  activeTrackerOrderId: null,
  activeOrderStopWatch: null,
  currentQRISDisplayMode: 'dynamic',
  adminAuthenticated: false,
  activeAdminSection: 'overview',
  editingProductId: null,
  orderFilter: 'all',
  lastHighlightedInvoice: null
};

export function showToast(message, { duration = 3200 } = {}) {
  const toast = document.getElementById('toast-notification');
  const text = document.getElementById('toast-text');
  if (!toast || !text) return;
  text.textContent = message;
  toast.classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => {
    toast.classList.remove('show');
  }, duration);
}

function dismissToast() {
  clearTimeout(showToast.timer);
  document.getElementById('toast-notification')?.classList?.remove('show');
}

function handleCategoryTabSelect(btn) {
  if (!btn) return;
  sfx.playClick();
  document.querySelectorAll('.category-tabs .tab-btn').forEach((b) => {
    b.classList.remove('active');
    b.setAttribute?.('aria-pressed', 'false');
  });
  btn.classList.add('active');
  btn.setAttribute?.('aria-pressed', 'true');
  state.activeCategory = btn.dataset.category;
  renderCatalog();
  syncCategoryTabSlider();
}

function bindCategoryTabButton(btn) {
  if (!btn || btn._catTabBound) return;
  btn._catTabBound = true;
  btn.addEventListener?.('click', () => handleCategoryTabSelect(btn));
}

export function renderCategoryTabs() {
  const container = document.querySelector?.('.category-tabs');
  if (!container || typeof document?.createElement !== 'function' || typeof container.appendChild !== 'function') {
    renderCategoryBadges();
    return;
  }
  const products = getProducts();
  const settings = getSettings();
  const allCats = getAllCategories(products, settings.store?.categories);
  const allowedIds = new Set(['semua', ...allCats.map((c) => c.id)]);
  if (!allowedIds.has(state.activeCategory)) state.activeCategory = 'semua';

  const existingButtons = Array.from(container.querySelectorAll?.('.tab-btn') || []);
  const byCat = new Map();
  existingButtons.forEach((btn) => {
    const catId = btn.dataset?.category;
    if (!allowedIds.has(catId)) {
      btn.remove?.();
    } else {
      byCat.set(catId, btn);
    }
  });

  const slider = document.getElementById?.('tab-active-slider');
  for (const cat of allCats) {
    let btn = byCat.get(cat.id);
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tab-btn';
      btn.dataset.category = cat.id;
      btn.innerHTML = `<span>${escapeHTML(cat.label)}</span><span class="tab-count">0</span>`;
      if (slider && slider.parentNode === container) container.insertBefore(btn, slider);
      else container.appendChild(btn);
    }
    bindCategoryTabButton(btn);
  }

  Array.from(container.querySelectorAll?.('.tab-btn') || []).forEach((btn) => {
    const active = btn.dataset?.category === state.activeCategory;
    btn.classList?.toggle?.('active', active);
    btn.setAttribute?.('aria-pressed', active ? 'true' : 'false');
  });

  renderCategoryBadges();
  syncCategoryTabSlider(true);
}

export function renderCategoryBadges() {
  const products = getProducts();
  const tabs = document.querySelectorAll('.category-tabs .tab-btn');
  tabs.forEach((tab) => {
    const cat = tab.dataset.category;
    const countEl = tab.querySelector('.tab-count');
    if (!countEl) return;
    if (cat === 'semua') {
      countEl.textContent = products.length;
    } else {
      const match = products.filter((p) => p.category === cat);
      countEl.textContent = match.length;
    }
  });
}

let lastRenderedCatalogHtml = '';
let featuredProductId = 'prod-01';

/**
 * Formats live stock availability for a product across admin and storefront views.
 */
function formatProductStockLabel(product, { fallback = 'Stok server belum dimuat' } = {}) {
  if (!product) return fallback;
  const snapshot = getInventoryStock();
  if (!snapshot) return fallback;
  if (!Object.hasOwn(snapshot.products, product.id)) return 'Stok belum diinisialisasi';
  return product.stock === null ? 'Stok: Tanpa Batas' : `Stok: ${product.stock}`;
}

function buildUnsplashSrcSet(url, widths = [320, 480, 700]) {
  const raw = String(url || '').trim();
  if (!/^https:\/\/images\.unsplash\.com\/photo-/i.test(raw)) return '';
  try {
    const u = new URL(raw);
    return widths.map((w) => {
      u.searchParams.set('auto', 'format');
      u.searchParams.set('fit', 'crop');
      u.searchParams.set('q', '75');
      u.searchParams.set('w', String(w));
      return `${u.toString()} ${w}w`;
    }).join(', ');
  } catch {
    return '';
  }
}

function samePhotoBase(currentUrl, nextUrl) {
  const a = String(currentUrl || '').split('?')[0];
  const b = String(nextUrl || '').split('?')[0];
  return Boolean(a && b && a === b);
}

export function syncFeaturedShowcase(products = getProducts()) {
  if (typeof document === 'undefined') return null;
  const list = Array.isArray(products) ? products : [];
  const featured =
    list.find((p) => p.id === 'prod-01' && isPurchasable(p))
    || list.find((p) => isPurchasable(p))
    || list.find((p) => p.id === 'prod-01')
    || list[0];
  if (!featured) return null;

  featuredProductId = featured.id;
  const available = isPurchasable(featured);
  const { store } = getSettings();
  const storeOpen = store.isOpen !== false;
  const variants = Array.isArray(featured.variants) ? featured.variants : [];
  const firstVariant = variants[0]?.label || '';
  const activeVariantObj = variants.find((v) => v.label === selectedStoryVariant) || variants[0] || null;
  selectedStoryVariant = activeVariantObj ? activeVariantObj.label : '';
  const effectivePrice = unitPrice(featured, selectedStoryVariant);

  const heroQuickBtn = document.getElementById('hero-showcase-quick-btn');
  if (heroQuickBtn) {
    heroQuickBtn.disabled = !available || !storeOpen;
    if (heroQuickBtn.dataset) {
      heroQuickBtn.dataset.action = 'add-to-cart';
      heroQuickBtn.dataset.productId = featured.id;
      heroQuickBtn.dataset.variant = firstVariant;
    }
    const span = heroQuickBtn.querySelector?.('span');
    const shortName = featured.name.split(/\s+/).slice(0, 2).join(' ');
    if (span) {
      span.textContent = !storeOpen
        ? 'Toko Sedang Tutup'
        : available
          ? `+ Pesan ${shortName}`
          : `${shortName} Habis`;
    }
  }

  const heroTag = document.getElementById('hero-showcase-tag');
  if (heroTag) heroTag.textContent = available ? (featured.tags?.[0] || 'Produk unggulan') : 'Stok habis';
  const heroImg = document.getElementById('hero-showcase-img');
  if (heroImg && featured.image) {
    if (!samePhotoBase(heroImg.src, featured.image)) {
      const heroSrcSet = buildUnsplashSrcSet(featured.image, [420, 680, 960]);
      if (heroSrcSet) heroImg.setAttribute?.('srcset', heroSrcSet);
      else heroImg.removeAttribute?.('srcset');
      heroImg.src = featured.image;
    }
    heroImg.alt = `${featured.name} Atelier Nusantara`;
  }
  const heroTitle = document.getElementById('hero-showcase-title');
  if (heroTitle) heroTitle.textContent = featured.name;
  const heroPrice = document.getElementById('hero-showcase-price');
  if (heroPrice) heroPrice.textContent = formatIDR(featured.price);
  const heroDesc = document.getElementById('hero-showcase-desc');
  if (heroDesc) heroDesc.textContent = featured.desc || '';
  const heroBtn = document.getElementById('hero-showcase-btn');
  if (heroBtn) {
    heroBtn.disabled = !available || !storeOpen;
    if (heroBtn.dataset) {
      heroBtn.dataset.action = 'add-to-cart';
      heroBtn.dataset.productId = featured.id;
      heroBtn.dataset.variant = firstVariant;
    }
    const btnSpan = heroBtn.querySelector?.('span');
    if (btnSpan) {
      btnSpan.textContent = !storeOpen ? 'Toko Tutup' : available ? 'Tambah ke Pesanan' : 'Stok Habis';
    }
  }

  const storyImg = document.getElementById('story-preview-img');
  if (storyImg && featured.image) {
    if (!samePhotoBase(storyImg.src, featured.image)) {
      const storySrcSet = buildUnsplashSrcSet(featured.image, [420, 720]);
      if (storySrcSet) storyImg.setAttribute?.('srcset', storySrcSet);
      else storyImg.removeAttribute?.('srcset');
      storyImg.src = featured.image;
    }
    storyImg.alt = `${featured.name} Atelier Nusantara`;
  }
  const storyTitle = document.getElementById('story-panel-1-title');
  if (storyTitle) storyTitle.textContent = featured.name;
  const storyDesc = document.getElementById('story-panel-1-desc');
  if (storyDesc) {
    storyDesc.textContent = featured.desc || 'Buka detail untuk melihat varian, sisa stok, dan harga terkini sebelum menambahkannya ke keranjang.';
  }
  const storyPrice = document.getElementById('story-panel-1-price');
  if (storyPrice) storyPrice.textContent = formatIDR(effectivePrice);
  const storyBtn = document.getElementById('story-panel-1-btn');
  if (storyBtn && storyBtn.dataset) {
    storyBtn.dataset.action = 'quick-view';
    storyBtn.dataset.productId = featured.id;
    storyBtn.dataset.variant = selectedStoryVariant;
  }

  const chipsWrap = document.getElementById('story-panel-1-chips');
  const noteEl = document.getElementById('story-variant-note');
  if (chipsWrap) {
    if (variants.length > 0) {
      chipsWrap.hidden = false;
      const chipSig = `${featured.id}|${variants.map((v) => `${v.label}:${v.delta || 0}`).join(',')}|${selectedStoryVariant}`;
      if (chipsWrap.dataset?.signature !== chipSig) {
        if (chipsWrap.dataset) chipsWrap.dataset.signature = chipSig;
        chipsWrap.innerHTML = variants.map((v) => {
          const isSelected = v.label === selectedStoryVariant;
          return `<button type="button" class="story-variant-chip${isSelected ? ' is-active' : ''}" data-story-variant="${escapeHTML(v.label)}" aria-pressed="${isSelected ? 'true' : 'false'}">${escapeHTML(v.label.replace(':', ' ·'))}</button>`;
        }).join('');
      }
      if (noteEl) {
        const stockText = formatProductStockLabel(featured, { fallback: 'Stok aktif' });
        noteEl.textContent = `Varian dipilih: ${selectedStoryVariant} (${formatIDR(effectivePrice)}) · ${stockText}.`;
      }
    } else {
      chipsWrap.hidden = true;
      chipsWrap.innerHTML = '';
      if (noteEl) noteEl.textContent = `Stok saat ini: ${formatProductStockLabel(featured, { fallback: 'Stok aktif' })}.`;
    }
  }

  return featured;
}

export function renderCatalog() {
  const all = getProducts();
  syncFeaturedShowcase(all);

  const grid = document.getElementById('product-grid');
  const countEl = document.getElementById('results-count');
  if (!grid) return;

  renderCategoryBadges();
  let list = all.filter((p) => {
    const matchCat = state.activeCategory === 'semua' || p.category === state.activeCategory;
    const q = state.searchQuery.toLowerCase();
    const matchQuery = !q ||
      p.name.toLowerCase().includes(q) ||
      (p.desc && p.desc.toLowerCase().includes(q)) ||
      (p.tags && p.tags.some((t) => t.toLowerCase().includes(q)));
    return matchCat && matchQuery;
  });

  if (state.sortBy === 'price-low') {
    list.sort((a, b) => a.price - b.price);
  } else if (state.sortBy === 'price-high') {
    list.sort((a, b) => b.price - a.price);
  } else if (state.sortBy === 'popular') {
    list.sort((a, b) => {
      const aPop = (a.tags && a.tags.some((t) => /best|populer|favorit/i.test(t))) ? 1 : 0;
      const bPop = (b.tags && b.tags.some((t) => /best|populer|favorit/i.test(t))) ? 1 : 0;
      return bPop - aPop;
    });
  }

  if (countEl) {
    countEl.textContent = `Menampilkan ${list.length} produk & karya pilihan`;
  }

  const filterKey = `${state.activeCategory}|${state.sortBy}|${state.searchQuery}`;
  const filterChanged = gsapReady && filterKey !== lastCatalogFilterKey;
  const countChanged = gsapReady && list.length !== lastCatalogCount;
  lastCatalogFilterKey = filterKey;
  lastCatalogCount = list.length;

  const emptyHtml = `
      <div class="empty-state">
        <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        <h3>Koleksi tidak ditemukan</h3>
        <p>Coba gunakan kata kunci lain atau pilih kategori koleksi di atas.</p>
      </div>
    `;

  const nextHtml = list.length === 0 ? emptyHtml : list.map((item) => {
    const available = isPurchasable(item);
    const cardClass = available ? 'product-card' : 'product-card is-sold-out';
    const totalInCart = productQty(state.cart, item.id);
    const firstVariant = item.variants && item.variants[0] ? item.variants[0].label : '';
    const singleVariantKey = lineKey(item.id, firstVariant);

    const srcset = buildUnsplashSrcSet(item.image, [320, 480, 700]);
    const srcsetAttr = srcset ? ` srcset="${escapeHTML(srcset)}" sizes="(max-width: 640px) calc(100vw - 48px), (max-width: 1024px) 44vw, 380px"` : '';
    const cardSrc = srcset ? buildUnsplashSrcSet(item.image, [480]).split(' ')[0] : item.image;

    return `
      <article class="${cardClass}" data-id="${escapeHTML(item.id)}" id="card-${escapeHTML(item.id)}">
        <div class="card-media">
          ${!available ? '<span class="badge-sold-out">Stok Habis</span>' : ''}
          <img src="${escapeHTML(cardSrc)}"${srcsetAttr} alt="${escapeHTML(item.name)}" width="380" height="240" loading="lazy" decoding="async" style="aspect-ratio: 16/10; object-fit: cover;" />
        </div>
        <div class="card-body">
          <div class="card-meta-row">
            <span class="badge-pill badge-category" data-cat="${escapeHTML(item.category)}">${escapeHTML(getCategoryLabel(item.category))}</span>
            ${item.tags && item.tags[0] ? `<span class="badge-pill badge-tag">${escapeHTML(item.tags[0])}</span>` : ''}
          </div>
          <button type="button" class="card-title-btn" data-action="quick-view" data-product-id="${escapeHTML(item.id)}" aria-label="Lihat detail ${escapeHTML(item.name)}">
            <h3 class="card-title">${escapeHTML(item.name)}</h3>
          </button>
          <p class="card-desc">${escapeHTML(item.desc || '')}</p>
          <div class="card-footer">
            <div class="card-price">
              <span class="price-label">Mulai dari</span>
              <span class="price-value">${formatIDR(item.price)}</span>
            </div>
            <div class="card-action-slot">
              ${!available ? `
                <button type="button" class="btn-add" disabled title="Stok sedang habis">
                  Habis
                </button>
              ` : totalInCart > 0 && item.variants && item.variants.length > 1 ? `
                <button type="button" class="btn-add in-cart" data-action="quick-view" data-product-id="${escapeHTML(item.id)}" aria-label="Sudah ada ${totalInCart} di keranjang. Buka varian lain">
                  <span>${totalInCart} di Keranjang</span>
                </button>
              ` : totalInCart > 0 && (!item.variants || item.variants.length <= 1) ? `
                <div class="qty-stepper">
                  <button type="button" class="stepper-btn" data-action="update-qty" data-line-key="${escapeHTML(singleVariantKey)}" data-qty="${totalInCart - 1}" aria-label="Kurangi kuantitas">−</button>
                  <span class="stepper-val">${totalInCart}</span>
                  <button type="button" class="stepper-btn" data-action="update-qty" data-line-key="${escapeHTML(singleVariantKey)}" data-qty="${totalInCart + 1}" aria-label="Tambah kuantitas">+</button>
                </div>
              ` : `
                <button type="button" class="btn-add" data-action="quick-view" data-product-id="${escapeHTML(item.id)}" aria-label="Pilih varian ${escapeHTML(item.name)}">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                  <span>Pilih Varian</span>
                </button>
              `}
            </div>
          </div>
        </div>
      </article>
    `;
  }).join('');

  if (!filterChanged && !countChanged && nextHtml === lastRenderedCatalogHtml && grid.innerHTML !== '') {
    return;
  }

  grid.innerHTML = nextHtml;
  lastRenderedCatalogHtml = nextHtml;

  if (list.length === 0) {
    clearCatalogBatchTriggers();
    if (countChanged) scheduleScrollTriggerRefresh();
    return;
  }

  if (filterChanged) {
    animateCatalogCards(grid);
    scheduleScrollTriggerRefresh();
  } else if (gsapReady) {
    bindCatalogCardBatch(window.gsap, window.ScrollTrigger, grid, true);
    if (countChanged) scheduleScrollTriggerRefresh();
  }
}

export function openQuickView(productId, preferredVariant = '') {
  const product = getProduct(productId);
  if (!product) return;

  const matchedVariant = preferredVariant && product.variants?.find((v) => v.label === preferredVariant);
  state.activeQuickViewId = productId;
  state.selectedQuickViewVariant = matchedVariant
    ? matchedVariant.label
    : (product.variants && product.variants[0] ? product.variants[0].label : '');
  sfx.playClick();

  const modal = document.getElementById('quick-view-modal-backdrop');
  const imgEl = document.getElementById('qv-img');
  const titleEl = document.getElementById('qv-title');
  const priceEl = document.getElementById('qv-price');
  const storyEl = document.getElementById('qv-story');
  const factsEl = document.getElementById('qv-facts');
  const variantTitleEl = document.getElementById('qv-variant-title');
  const variantGridEl = document.getElementById('qv-variant-grid');

  if (imgEl) {
    imgEl.src = product.image;
    imgEl.alt = product.name;
  }
  if (titleEl) titleEl.textContent = product.name;
  if (storyEl) storyEl.textContent = product.story || product.desc || '';
  if (priceEl) {
    const p = unitPrice(product, state.selectedQuickViewVariant);
    priceEl.textContent = formatIDR(p);
  }
  if (factsEl) {
    const origin = product.origin ? `<span>Asal: ${escapeHTML(product.origin)}</span>` : '';
    const spec = product.spec ? `<span>${escapeHTML(product.spec)}</span>` : '';
    const stock = product.stock !== null && product.stock !== undefined ? `<span>Sisa stok: ${product.stock}</span>` : '';
    factsEl.innerHTML = [origin, spec, stock].filter(Boolean).join(' · ');
  }

  if (variantGridEl) {
    if (product.variants && product.variants.length > 0) {
      if (variantTitleEl) variantTitleEl.textContent = product.variantTitle || 'Pilih Varian';
      variantGridEl.innerHTML = product.variants.map((v) => {
        const delta = v.delta ? ` (+${formatIDR(v.delta)})` : '';
        const active = v.label === state.selectedQuickViewVariant ? 'active' : '';
        return `
          <button type="button" class="variant-pill-label ${active}" aria-pressed="${Boolean(active)}" data-action="select-variant" data-variant="${escapeHTML(v.label)}">
            <span>${escapeHTML(v.label)}${delta}</span>
          </button>
        `;
      }).join('');
    } else {
      if (variantTitleEl) variantTitleEl.textContent = 'Pilihan Tunggal';
      variantGridEl.innerHTML = '<span style="font-size:0.85rem; color:var(--ink-secondary);">Standar koleksi</span>';
    }
  }

  overlays().open(modal, closeQuickView);
}

export function closeQuickView() {
  const modal = document.getElementById('quick-view-modal-backdrop');
  overlays().close(modal);
  state.activeQuickViewId = null;
  state.selectedQuickViewVariant = null;
}

export function selectVariantOption(optionVal, element) {
  state.selectedQuickViewVariant = optionVal;
  sfx.playClick();
  document.querySelectorAll('.variant-pill-label').forEach((el) => {
    el.classList.toggle('active', el === element);
    el.setAttribute('aria-pressed', String(el === element));
  });

  const product = getProduct(state.activeQuickViewId);
  const priceEl = document.getElementById('qv-price');
  if (product && priceEl) {
    priceEl.textContent = formatIDR(unitPrice(product, optionVal));
  }
}

export function addQuickViewToCart() {
  const product = getProduct(state.activeQuickViewId);
  if (!product) return;

  const res = addLine(state.cart, product, {
    variant: state.selectedQuickViewVariant,
    qty: 1
  });

  if (res.reason === 'sold-out') {
    showToast('Maaf, produk ini sedang habis.');
    return;
  }
  if (res.reason === 'stock-limit') {
    showToast('Jumlah di keranjang sudah mencapai batas stok.');
    return;
  }

  const chosenVariant = state.selectedQuickViewVariant || 'Standar';
  state.cart = res.cart;
  saveCart(state.cart);
  sfx.playClick();
  updateCartUI();
  renderCatalog();
  closeQuickView();
  showToast(`Ditambahkan: ${product.name} (${chosenVariant})`);
}

export function addToCart(productId, variantLabel = '') {
  const product = getProduct(productId);
  if (!product) return;
  const res = addLine(state.cart, product, { variant: variantLabel, qty: 1 });
  if (res.reason === 'sold-out') {
    showToast('Maaf, produk ini sedang habis.');
    return;
  }
  if (res.reason === 'stock-limit') {
    showToast('Jumlah di keranjang sudah mencapai batas stok.');
    return;
  }
  state.cart = res.cart;
  saveCart(state.cart);
  sfx.playClick();
  updateCartUI();
  renderCatalog();
  showToast(`Ditambahkan: ${product.name}`);
}

export function updateQuantity(lineKeyToUpdate, newQty) {
  sfx.playClick();
  const focused = document.activeElement;
  const group = focused?.closest?.('#drawer-items, #product-grid');
  state.cart = setLineQty(state.cart, lineKeyToUpdate, newQty, getProducts());
  saveCart(state.cart);
  updateCartUI();
  renderCatalog();
  if (group && !focused.isConnected) {
    const controls = Array.from(group.querySelectorAll('[data-action="update-qty"]'));
    const next = controls.find(btn => btn.dataset.lineKey === lineKeyToUpdate
      && btn.getAttribute('aria-label') === focused.getAttribute('aria-label'));
    (next || controls[0] || document.querySelector('#cart-drawer .drawer-close'))?.focus?.({preventScroll:true});
  }
}

export async function promptNote(targetLineKey) {
  const line = state.cart.find((l) => l.key === targetLineKey);
  if (!line) return;
  const product = getProduct(line.productId);
  const title = product ? product.name : 'Produk';
  const val = await showDialog(`Catatan khusus untuk ${title} (${line.variant || 'Standar'}):`, { kind: 'prompt', value: line.note || '' });
  if (val !== null) {
    state.cart = setLineNote(state.cart, targetLineKey, val);
    saveCart(state.cart);
    updateCartUI();
  }
}

export function selectShippingMethod(methodId) {
  sfx.playClick();
  state.activeShippingId = methodId;
  updateCartUI();
}

export function updateCustomerInfo() {
  const previousAddress = state.customer.address;
  const nameEl = document.getElementById('customer-name');
  const phoneEl = document.getElementById('customer-phone');
  const addrEl = document.getElementById('customer-address');
  state.customer = {
    name: nameEl ? nameEl.value.trim() : state.customer.name,
    phone: phoneEl ? phoneEl.value.trim() : state.customer.phone,
    address: addrEl ? addrEl.value.trim() : state.customer.address
  };
  clearCustomerErrors();
  if (state.customer.address !== previousAddress) updateCartUI();
}

function setCustomerFieldError(field, message) {
  const input = document.getElementById(`customer-${field}`);
  const errEl = document.getElementById(`error-customer-${field}`);
  const hasErr = Boolean(message);
  if (input) {
    if (hasErr) {
      input.classList?.add?.('is-invalid');
      input.setAttribute?.('aria-invalid', 'true');
    } else {
      input.classList?.remove?.('is-invalid');
      input.removeAttribute?.('aria-invalid');
    }
  }
  if (errEl) {
    errEl.textContent = message || '';
    errEl.hidden = !hasErr;
  }
  return hasErr ? input : null;
}

function clearCustomerErrors() {
  for (const field of ['name', 'phone', 'address']) {
    setCustomerFieldError(field, '');
  }
}

function validateCheckoutCustomer({ digitalOnly = false, shippingId = 'instant' } = {}) {
  clearCustomerErrors();
  const name = String(state.customer?.name || '').trim();
  const phone = String(state.customer?.phone || '').trim();
  const address = String(state.customer?.address || '').trim();
  const phoneDigits = phone.replace(/\D/g, '');
  const needsAddress = !digitalOnly && shippingId !== 'pickup' && shippingId !== 'no_courier';

  let firstInvalid = null;
  let firstMessage = '';
  const recordErr = (field, msg) => {
    const el = setCustomerFieldError(field, msg);
    if (!firstInvalid && el) firstInvalid = el;
    if (!firstMessage) firstMessage = msg;
  };

  if (name.length < 2 || name.length > 100) {
    recordErr('name', 'Isi nama pemesan minimal 2 huruf.');
  }
  if (!phone || !/^\+?[0-9 ()-]{8,24}$/.test(phone) || phoneDigits.length < 8) {
    recordErr('phone', 'Isi nomor WhatsApp aktif minimal 8 angka.');
  }
  if (needsAddress && address.length === 0) {
    recordErr('address', 'Alamat pengantaran wajib diisi untuk kurir pilihan Anda.');
  } else if (address.length > 500) {
    recordErr('address', 'Alamat terlalu panjang (maksimal 500 karakter).');
  }

  if (firstMessage) {
    if (firstInvalid) {
      firstInvalid.focus?.();
      firstInvalid.scrollIntoView?.({ behavior: isReducedMotion() ? 'instant' : 'smooth', block: 'center' });
    }
    showToast(firstMessage);
    return false;
  }
  return true;
}

export function applyVoucher() {
  const input = document.getElementById('voucher-input');
  if (!input) return;
  const code = input.value.trim().toUpperCase();
  const settings = getSettings();
  const found = findVoucher(code, availableVouchers(settings.vouchers));

  if (found) {
    state.activeVoucherCode = found.code;
    state.voucherDiscountPercent = found.percent;
    sfx.playSuccess();
    showToast(`Voucher ${found.code} aktif! Diskon ${found.percent}%.`);
  } else if (code === '') {
    state.activeVoucherCode = '';
    state.voucherDiscountPercent = 0;
    showToast('Voucher dihapus.');
  } else {
    showToast('Kode voucher tidak valid atau sudah tidak berlaku.');
  }
  updateCartUI();
}

const DIGITAL_SHIPPING = { id: 'digital', name: 'Dikirim digital via WhatsApp', price: 0, eta: 'Setelah pembayaran' };
const NO_COURIER_SHIPPING = { id: 'no_courier', name: 'Tanpa kurir (diproses toko)', price: 0, eta: 'Sesuai konfirmasi toko' };

function resolveAvailableShippingMethods(settings, purchasableLines) {
  const digitalOnly = isDigitalOnly(purchasableLines);
  const strictDigital = isStrictDigitalOnly(purchasableLines);
  if (digitalOnly) {
    return [strictDigital ? DIGITAL_SHIPPING : NO_COURIER_SHIPPING];
  }
  const shippingEnabled = settings?.store?.shippingEnabled !== false;
  const pickupEnabled = settings?.store?.pickupEnabled !== false;
  const list = (Array.isArray(settings?.shipping) ? settings.shipping : []).filter((s) =>
    s.id === 'pickup' ? pickupEnabled : shippingEnabled
  );
  return list.length ? list : [NO_COURIER_SHIPPING];
}

export function getCalculatedCart() {
  const products = getProducts();
  const lines = resolveLines(state.cart, products);
  const settings = getSettings();
  const purchasable = lines.filter((l) => l.available);
  const digitalOnly = isDigitalOnly(purchasable);
  const availableShipping = estimateShipping(resolveAvailableShippingMethods(settings, purchasable), state.customer?.address);
  const chosen = availableShipping.find((s) => s.id === state.activeShippingId) || availableShipping[0];
  if (!digitalOnly && chosen && chosen.id !== state.activeShippingId) state.activeShippingId = chosen.id;
  const activeShipping = chosen;
  const voucher = findVoucher(state.activeVoucherCode, availableVouchers(settings.vouchers));
  const totals = discountedTotals({
    lines,
    shipping: activeShipping,
    voucher,
    packagingFee: settings.packagingFee
  });
  return { lines, totals, settings, activeShipping, availableShipping, voucher };
}

function renderShippingOptions(settings, totals, activeShipping, availableShipping = []) {
  const grid = document.getElementById('shipping-methods-grid');
  const note = document.getElementById('shipping-digital-note');
  const title = document.getElementById('shipping-section-title');
  const addressGroup = document.getElementById('customer-address-group');
  const addressEl = document.getElementById('customer-address');
  const errorAddressEl = document.getElementById('error-customer-address');
  const digital = totals.digitalOnly;
  const noCourierOnly = digital || activeShipping?.id === 'no_courier';

  if (note) {
    note.hidden = !noCourierOnly;
    if (noCourierOnly) {
      note.textContent = activeShipping?.id === 'no_courier'
        ? 'Pesanan ini tidak memerlukan kurir pengiriman. Tanpa ongkir dan alamat kurir.'
        : 'Produk digital dikirim ke WhatsApp Anda setelah pembayaran diterima. Tanpa ongkir dan alamat.';
    }
  }
  if (grid) grid.hidden = noCourierOnly;
  if (title) title.textContent = noCourierOnly ? 'Pengiriman' : 'Metode Pengiriman';
  if (addressGroup) addressGroup.hidden = noCourierOnly;
  if (noCourierOnly && errorAddressEl) errorAddressEl.hidden = true;
  if (addressEl) {
    const pickup = activeShipping?.id === 'pickup';
    addressEl.hidden = noCourierOnly;
    addressEl.placeholder = pickup ? 'Catatan ambil (opsional)' : 'Alamat pengantaran';
    addressEl.setAttribute('aria-label', addressEl.placeholder);
  }
  if (!grid || noCourierOnly) return;

  const list = availableShipping.length ? availableShipping : settings.shipping;
  const signature = JSON.stringify(list);
  if (grid.dataset.signature === signature) {
    grid.querySelectorAll?.('[data-shipping-id]').forEach(btn => {
      const selected = btn.dataset.shippingId === state.activeShippingId;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
    return;
  }
  grid.dataset.signature = signature;
  grid.innerHTML = list.map((s) => `
    <button type="button" class="shipping-method-card ${s.id === state.activeShippingId ? 'active' : ''}" data-action="select-shipping" data-shipping-id="${escapeHTML(s.id)}"
      aria-pressed="${s.id === state.activeShippingId}">
      <span class="shipping-name">${escapeHTML(s.name)}</span>
      <span class="shipping-price">${Number(s.price) > 0 ? formatIDR(s.price) : 'Gratis'}</span>
      <span class="shipping-eta">${escapeHTML(s.eta || '')}</span>
    </button>
  `).join('');
}

let lastCartBadgeCount = null;
let ritualPreviewMode = 'auto';
let lastShownRitualAmount = null;
let selectedStoryVariant = 'Level 0: Ramah Anak';
let manualStoryOverrideUntil = 0;
let lastAutoStoryStep = '1';
let applyStoryStepFn = null;

function syncRitualLiveTicket(totalsOverride = null) {
  const amountEl = document.getElementById?.('ritual-ticket-amount');
  const labelEl = document.getElementById?.('ritual-ticket-label');
  if (!amountEl || !labelEl) return;

  const totals = totalsOverride || getCalculatedCart()?.totals || { itemCount: 0, total: 0 };
  const presetBtns = Array.from(document.querySelectorAll?.('.ritual-preset-btn') || []);
  let mode = ritualPreviewMode;
  if (mode === 'auto') {
    mode = totals.itemCount > 0 ? 'cart' : '78000';
  }

  let displayAmount = 78000;
  let displayLabel = 'Contoh nominal produk';
  if (mode === '156000') {
    displayAmount = 156000;
    displayLabel = 'Simulasi 2 porsi Wagyu Se’i';
  } else if (mode === 'cart') {
    displayAmount = totals.total > 0 ? totals.total : 0;
    displayLabel = totals.itemCount > 0
      ? `Total keranjang Anda (${totals.itemCount} item)`
      : 'Keranjang masih kosong';
  }

  presetBtns.forEach((btn) => {
    const active = btn.dataset?.ritualPreset === mode;
    btn.classList?.toggle?.('is-active', active);
    btn.setAttribute?.('aria-pressed', active ? 'true' : 'false');
  });

  labelEl.textContent = displayLabel;
  amountEl.textContent = formatIDR(displayAmount);

  if (lastShownRitualAmount !== null && lastShownRitualAmount !== displayAmount && gsapReady && !isReducedMotion() && typeof window?.gsap?.fromTo === 'function') {
    window.gsap.fromTo(
      amountEl,
      { y: 5 },
      { y: 0, duration: 0.24, ease: 'power2.out', clearProps: 'transform', overwrite: 'auto' }
    );
  }
  lastShownRitualAmount = displayAmount;
}

function buyerOrders() {
  const orders = new Map(getOrders().map(o => [o.id, o]));
  return getMyOrderIds().map(id => orders.get(id)).filter(Boolean);
}

function pendingCartPayment() {
  const waiting = buyerOrders().filter(o => o.status === STATUS.AWAITING && o.payment?.method === 'qris');
  const match = waiting.find(o => o.items?.length && o.items.length === state.cart.length &&
    state.cart.every(line => o.items.some(item => item.productId === line.productId && item.qty === line.qty &&
      (item.variant || '') === (line.variant || '') && (item.note || '') === (line.note || ''))));
  return { match, latest: match || waiting[0] };
}

export function updateCartUI() {
  const countBadge = document.getElementById('cart-badge');
  const mobBadge = document.getElementById('mob-cart-badge');
  const drawerCount = document.getElementById('drawer-count');
  const drawerItems = document.getElementById('drawer-items');
  const subtotalEl = document.getElementById('summary-subtotal');
  const discountRow = document.getElementById('summary-discount-row');
  const discountEl = document.getElementById('summary-discount');
  const discountLabel = document.getElementById('summary-discount-label');
  const shippingEl = document.getElementById('summary-shipping');
  const packagingRow = document.getElementById('summary-packaging-row');
  const packagingEl = document.getElementById('summary-packaging');
  const totalEl = document.getElementById('summary-total');
  const btnCheckout = document.getElementById('btn-checkout');
  const {match, latest} = pendingCartPayment();
  const resume = document.getElementById('cart-resume');
  if (resume) {
    resume.hidden = !latest;
    resume.disabled = checkoutPending;
    const info = document.getElementById('cart-resume-info');
    if (info && latest) info.textContent = latest.invoice + ' · ' + formatIDR(latest.totals.total);
  }

  const { lines, totals, settings, activeShipping, availableShipping, voucher } = getCalculatedCart();

  if (countBadge) countBadge.textContent = totals.itemCount;
  if (mobBadge) mobBadge.textContent = totals.itemCount;
  if (lastCartBadgeCount !== null && lastCartBadgeCount !== totals.itemCount && gsapReady && !isReducedMotion() && typeof window?.gsap?.fromTo === 'function') {
    const badgeTargets = [countBadge, mobBadge].filter(Boolean);
    if (badgeTargets.length) {
      window.gsap.fromTo(
        badgeTargets,
        { scale: 1.28 },
        { scale: 1, duration: 0.34, ease: 'back.out(2.4)', clearProps: 'transform', overwrite: 'auto' }
      );
    }
  }
  lastCartBadgeCount = totals.itemCount;
  syncRitualLiveTicket(totals);
  if (drawerCount) drawerCount.textContent = `(${totals.itemCount} pesanan)`;

  if (subtotalEl) subtotalEl.textContent = formatIDR(totals.subtotal);
  if (shippingEl) {
    if (totals.digitalOnly || activeShipping?.id === 'no_courier') {
      shippingEl.textContent = isStrictDigitalOnly(lines.filter((l) => l.available)) ? 'Gratis (digital)' : 'Tanpa kurir';
    } else {
      shippingEl.textContent = formatIDR(totals.shippingCost);
    }
  }
  if (packagingRow) packagingRow.style.display = totals.packaging > 0 ? 'flex' : 'none';
  if (packagingEl) packagingEl.textContent = formatIDR(totals.packaging);
  if (totalEl) totalEl.textContent = formatIDR(totals.total);

  if (discountRow && discountEl) {
    if (totals.discount > 0) {
      discountRow.style.display = 'flex';
      discountEl.textContent = `- ${formatIDR(totals.discount)}`;
      if (discountLabel) discountLabel.textContent = totals.discountLabel;
    } else {
      discountRow.style.display = 'none';
    }
  }

  renderShippingOptions(settings, totals, activeShipping, availableShipping);

  if (btnCheckout) {
    btnCheckout.disabled = checkoutPending || (!match && !getPendingReservation() && (totals.itemCount === 0 || settings.store.isOpen === false));
    const label = btnCheckout.querySelector?.('span');
    if (label && !checkoutPending) label.textContent = match ? 'Periksa pesanan yang belum dibayar' : 'Lanjut ke Pembayaran QRIS';
    btnCheckout.style.opacity = btnCheckout.disabled ? '0.6' : '1';
  }
  const whatsappCheckout = document.getElementById('btn-checkout-whatsapp');
  if (whatsappCheckout) whatsappCheckout.disabled = checkoutPending || (!getPendingReservation() && (totals.itemCount === 0 || settings.store.isOpen === false));

  if (!drawerItems) return;
  const cartSignature = JSON.stringify([lines, match?.id]);
  if (drawerItems._cartSignature === cartSignature && drawerItems.innerHTML) return;
  drawerItems._cartSignature = cartSignature;

  if (lines.length === 0) {
    drawerItems.innerHTML = `
      <div class="cart-empty-view">
        <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>
        <p>Keranjang pesanan masih kosong.<br>Silakan pilih menu atau karya yang Anda inginkan.</p>
      </div>
    `;
    return;
  }

  drawerItems.innerHTML = lines.map((item) => !item.available ? `
    <div class="cart-item cart-item-unavailable">
      <div class="cart-item-info">
        <h4>${escapeHTML(item.name)} ${escapeHTML(item.variant || '')} (×${item.qty})</h4>
        <span>${match ? 'Stok sudah dipesan untuk pembayaran Anda.' : 'Tidak tersedia. Hapus untuk melanjutkan.'}</span>
      </div>
      <button type="button" class="btn-secondary" data-action="update-qty" data-line-key="${escapeHTML(item.key)}" data-qty="0">Hapus</button>
    </div>
  ` : `
    <div class="cart-item">
      <div class="cart-item-thumb">
        <img src="${escapeHTML(item.image)}" alt="${escapeHTML(item.name)}" width="64" height="64" style="aspect-ratio: 1/1; object-fit: cover;" />
      </div>
      <div class="cart-item-info">
        <h4>${escapeHTML(item.name)}</h4>
        <div style="font-size:0.75rem; color:var(--ink-secondary); margin-bottom: 2px;">
          ${item.variant ? `<span class="cart-variant-tag">${escapeHTML(item.variant)}</span>` : ''}
          <span class="cart-item-price">${formatIDR(item.unitPrice)}</span>
        </div>
        <button type="button" class="cart-item-note" data-action="prompt-note" data-line-key="${escapeHTML(item.key)}" aria-label="Tambah catatan khusus">
          ${item.note ? `Catatan: ${escapeHTML(item.note)}` : '+ Catatan khusus'}
        </button>
      </div>
      <div class="qty-stepper">
        <button type="button" class="stepper-btn" data-action="update-qty" data-line-key="${escapeHTML(item.key)}" data-qty="${item.qty - 1}" aria-label="Kurangi kuantitas">−</button>
        <span class="stepper-val">${item.qty}</span>
        <button type="button" class="stepper-btn" data-action="update-qty" data-line-key="${escapeHTML(item.key)}" data-qty="${item.qty + 1}" aria-label="Tambah kuantitas">+</button>
      </div>
    </div>
  `).join('');
}

export function openCartDrawer() {
  dismissToast();
  sfx.playClick();
  updateCartUI();
  setActiveMobileNav('mob-nav-cart');
  const drawer = document.getElementById('cart-drawer');
  const backdrop = document.getElementById('drawer-backdrop');
  overlays().open(drawer, closeCartDrawer);
  if (backdrop) backdrop.classList.add('open');
}

export function closeCartDrawer() {
  const drawer = document.getElementById('cart-drawer');
  const backdrop = document.getElementById('drawer-backdrop');
  overlays().close(drawer);
  if (backdrop) backdrop.classList.remove('open');
  setActiveMobileNav('mob-nav-katalog');
}

let checkoutPending = false;
function setCheckoutPending(value) {
  checkoutPending = value;
  updateCartUI();
  for (const id of ['btn-checkout', 'btn-checkout-whatsapp']) {
    const button = document.getElementById(id);
    if (!button) continue;
    button.disabled ||= value;
    button.setAttribute('aria-busy', String(value));
    const label = button.querySelector?.('span');
    if (label && (value || id !== 'btn-checkout')) {
      if (value) label.dataset.original = label.textContent;
      label.textContent = value ? 'Menyiapkan pesanan…' : label.dataset.original;
    }
  }
}
async function reserveCheckout(method, activeShipping) {
  try {
    const pending = getPendingReservation();
    if (pending) {
      showToast('Memulihkan reservasi sebelumnya dengan data asli, bukan membuat pesanan baru.');
      const { action, id, capability, ...original } = pending.payload;
      return await reserveInventory(original);
    }
    return await reserveInventory({
      expectedTotal: getCalculatedCart().totals.total,
      items: state.cart.map(line => ({ productId: line.productId, variant: line.variant || '', qty: line.qty, note: line.note || '' })),
      customer: { ...state.customer }, shippingId: activeShipping?.id || 'digital',
      voucherCode: state.activeVoucherCode || '', paymentMethod: method
    });
  } finally { void refreshOffers(); }
}

export async function openCheckoutModal(existingOrderId = null) {
  if (checkoutPending || cancellation) return;
  if (typeof existingOrderId !== 'string') existingOrderId = null;
  const pending = getPendingReservation();
  if (!pending && !existingOrderId) {
    const {match} = pendingCartPayment();
    if (match) {
      closeCartDrawer();
      return openOrderTrackerModal(match.id);
    }
  }
  if (!pending && !existingOrderId && !canCheckout()) return;
  const { lines, totals, settings, activeShipping } = getCalculatedCart();
  if (!pending && !existingOrderId && totals.itemCount === 0) {
    showToast('Keranjang Anda masih kosong.');
    return;
  }

  updateCustomerInfo();
  if (!pending && !existingOrderId && !validateCheckoutCustomer({ digitalOnly: totals.digitalOnly, shippingId: activeShipping?.id || 'digital' })) {
    return;
  }
  let newOrder;
  setCheckoutPending(true);
  try {
    if (existingOrderId) {
      if (!getMyOrderIds().includes(existingOrderId)) throw Error('Pesanan bukan milik pembeli ini.');
      const owned = getOrder(existingOrderId);
      newOrder = isInventoryOrder(owned) ? await refreshInventoryOrder(existingOrderId) : owned;
    } else newOrder = await reserveCheckout('qris', activeShipping);
    if (!newOrder) throw Error('Pesanan tidak tersedia.');
    if (newOrder.payment?.method !== 'qris') throw Error('Reservasi sebelumnya menggunakan WhatsApp. Lanjutkan melalui tombol WhatsApp.');
  }
  catch (error) {
    if (existingOrderId && getMyOrderIds().includes(existingOrderId) && getOrder(existingOrderId)) {
      closeCartDrawer();
      return openOrderTrackerModal(existingOrderId, {offline:true});
    }
    showToast(formatInventoryError(error));
    return;
  }
  finally { setCheckoutPending(false); }
  if (isPaidStatus(newOrder.status)) {
    closeCartDrawer();
    handlePaymentCompleted(newOrder);
    return;
  }
  if (!existingOrderId && (newOrder.status !== STATUS.AWAITING || remainingMs(newOrder, getServerNow()) <= 0)) {
    showToast(`Reservasi berstatus ${statusLabel(newOrder.status, newOrder)}. Tidak ada tagihan baru dibuat.`);
    return;
  }
  if (newOrder.status === STATUS.AWAITING && !isInventoryOrder(newOrder) && remainingMs(newOrder, getServerNow()) <= 0) {
    sweepExpiredOrders(getServerNow());
    newOrder = getOrder(newOrder.id) || newOrder;
  }

  const adminDash = document.getElementById('admin-dashboard-modal-backdrop');
  overlays().close(adminDash);
  const adminLogin = document.getElementById('admin-login-modal-backdrop');
  overlays().close(adminLogin);
  closeCartDrawer();

  updateCustomerInfo();
  sfx.playClick();

  rememberMyOrder(newOrder.id);
  state.activeCheckoutOrderId = newOrder.id;
  state.activeOrder = newOrder;

  dismissToast();
  const modal = document.getElementById('payment-modal-backdrop');
  if (state.activePayTab === 'view-va') document.querySelector('.payment-tabs [data-target="view-qris"]')?.click?.();
  overlays().open(modal, closeCheckoutModal);
  const content = modal?.querySelector?.('.payment-content');
  if (content) content.scrollTop = 0;

  try {
    renderCheckoutView(newOrder);
  } catch (err) {
    console.error('Checkout view render error:', err);
  }

  stopActiveOrderWatch();
  if (newOrder.status !== STATUS.AWAITING) return;
  let verifying = false;
  try {
    state.activeOrderStopWatch = watchOrder(newOrder.id, {
      onTick: (msRemaining, currentOrder) => {
        const clockEl = document.getElementById('payment-countdown-clock');
        if (clockEl) clockEl.textContent = msRemaining <= 0 ? '00:00' : formatCountdown(msRemaining);
        if (msRemaining <= 0 && !verifying) {
          verifying = true;
          setPaymentControls(false);
          disablePaymentCode('Waktu bayar habis. Menunggu status akhir dari toko.');
        } else if (msRemaining > 0 && verifying) {
          verifying = false;
          renderCheckoutView(currentOrder);
        }
      },
      onConnectionChange: (online) => {
        const label = document.getElementById('qris-polling-label');
        if (label) label.textContent = online ? waitingForPayment : 'Koneksi terputus. Kami akan mengecek lagi. Jika sudah membayar, jangan bayar ulang.';
      },
      onUpdate: (updatedOrder) => {
        if (isPaidStatus(updatedOrder.status)) {
          handlePaymentCompleted(updatedOrder);
        } else if (updatedOrder.status === STATUS.EXPIRED) {
          handlePaymentExpired(updatedOrder);
        } else if (updatedOrder.status === STATUS.CANCELLED) {
          handlePaymentCancelled(updatedOrder);
        }
      },
      onError: () => {
        stopActiveOrderWatch();
        disablePaymentCode('Pesanan tidak ditemukan. Jika sudah membayar, hubungi toko dengan nomor invoice ini.');
        const polling = document.querySelector('.polling-indicator');
        if (polling) polling.style.display = 'none';
        showToast('Status pesanan tidak tersedia. Hubungi toko sebelum membayar lagi.');
      }
    });
  } catch (err) {
    console.warn('Watch order warning:', err);
  }
}

function stopActiveOrderWatch() {
  if (state.activeOrderStopWatch) {
    state.activeOrderStopWatch();
    state.activeOrderStopWatch = null;
  }
}

function renderPaymentTerminationBanner(banner, mode) {
  if (!banner) return;
  if (mode === 'cancelled') {
    banner.innerHTML = `
      <strong>Pesanan Dibatalkan</strong>
      <p style="font-size:0.8rem; margin:4px 0 8px;">Pesanan ini dibatalkan dan reservasi stok telah dikembalikan.</p>
      <button type="button" class="btn-primary" data-action="restartExpiredOrder" style="background:#B91C1C; padding:10px 16px; min-height:44px; font-size:0.85rem; margin:0 auto;">Buat Pesanan Ulang</button>
    `;
  } else {
    banner.innerHTML = `
      <strong>Waktu Pembayaran 10 Menit Habis · Pesanan Dibatalkan Otomatis</strong>
      <p style="font-size:0.8rem; margin:4px 0 8px;">Batas waktu pembayaran telah berakhir sehingga pesanan ini dibatalkan otomatis. Silakan buat pesanan ulang.</p>
      <button type="button" class="btn-primary" data-action="restartExpiredOrder" style="background:#B91C1C; padding:10px 16px; min-height:44px; font-size:0.85rem; margin:0 auto;">Buat Pesanan Ulang</button>
    `;
  }
}

const waitingForPayment = 'Menunggu konfirmasi pembayaran. Status diperbarui otomatis.';

function disablePaymentCode(message) {
  hideWhatsAppLink('payment-whatsapp-link');
  state.activeCheckoutPayload = '';
  const qr = document.getElementById('qris-svg-container');
  if (qr) qr.textContent = message;
  const download = document.getElementById('btn-download-qris');
  if (download) download.disabled = true;
  const helper = document.querySelector('.qris-phone-helper-card');
  if (helper) helper.hidden = true;
}

function renderCheckoutView(order) {
  hideWhatsAppLink('payment-whatsapp-link');
  const settings = getSettings();

  const amountEl = document.getElementById('qris-amount-number');
  const uniqueBadgeEl = document.getElementById('qris-unique-badge');
  const invoiceEl = document.getElementById('payment-invoice-number');
  const merchantEl = document.getElementById('qris-merchant-display');
  const nmidEl = document.getElementById('qris-nmid-display');
  const vaEl = document.getElementById('va-code-number');
  const banner = document.getElementById('payment-expired-banner');
  const polling = document.querySelector('.polling-indicator');
  const clockEl = document.getElementById('payment-countdown-clock');
  const hosted = order.payment?.gateway === 'midtrans';
  document.getElementById('qris-svg-container')?.classList?.toggle?.('hosted',hosted);
  for (const selector of ['.payment-tabs','#view-qris .simulator-actions','.qris-national-logo']) {
    const control = document.querySelector(selector);
    if (control?.style) control.style.display = hosted ? 'none' : '';
  }
  const msLeft = remainingMs(order, getServerNow());
  const cancelled = order.status === STATUS.CANCELLED;
  setPaymentControls(order.status === STATUS.AWAITING && msLeft > 0);
  const expired = order.status === STATUS.EXPIRED || (!isInventoryOrder(order) && !cancelled && msLeft <= 0);

  if (banner) {
    renderPaymentTerminationBanner(banner, cancelled ? 'cancelled' : 'expired');
    banner.style.display = (cancelled || expired) ? 'block' : 'none';
  }
  if (polling) polling.style.display = (cancelled || expired) ? 'none' : 'flex';
  const label = document.getElementById('qris-polling-label');
  if (label) label.textContent = waitingForPayment;
  if (clockEl) clockEl.textContent = cancelled ? 'Dibatalkan' : (expired ? '00:00 (Batal Otomatis)' : formatCountdown(msLeft));

  if (amountEl) amountEl.textContent = formatIDR(order.totals.total);
  if (uniqueBadgeEl) {
    const code = Number(order.totals?.uniqueCode || 0);
    if (code > 0) {
      uniqueBadgeEl.textContent = `Termasuk kode unik Rp ${code}. Bayar sesuai total di atas.`;
      uniqueBadgeEl.hidden = false;
    } else {
      uniqueBadgeEl.textContent = '';
      uniqueBadgeEl.hidden = true;
    }
  }
  if (invoiceEl) invoiceEl.textContent = order.invoice;
  if (merchantEl) merchantEl.textContent = '';
  if (nmidEl) nmidEl.textContent = '';
  if (cancelled || expired || msLeft <= 0 || order.status !== STATUS.AWAITING) {
    disablePaymentCode('Kode QRIS tidak bisa digunakan lagi.');
    return;
  }
  if (order?.payment?.gateway === 'midtrans') {
    disablePaymentCode('');
    showGateway(order);
    return;
  }
  let rawStatic;
  try { rawStatic = paymentStaticPayload(order, settings.qris.payload || DEMO_STATIC_QRIS); }
  catch (error) { showPaymentSnapshotError(error); return; }
  const desc = describeQRIS(rawStatic);
  if (merchantEl) merchantEl.textContent = desc.merchantName || settings.store.name;
  if (nmidEl) nmidEl.textContent = [desc.nmid ? `NMID: ${desc.nmid}` : '', desc.city].filter(Boolean).join(' · ');
  if (vaEl) {
    vaEl.textContent = 'Toko ini belum mengaktifkan integrasi penyedia Virtual Account perbankan.';
  }

  switchQRISDisplayMode('dynamic', order);
}

function showPaymentSnapshotError(error) {
  disablePaymentCode(error.message);
  showToast(error.message);
}

export function switchQRISDisplayMode(mode = 'dynamic', explicitOrder = null) {
  state.currentQRISDisplayMode = 'dynamic';
  const order = explicitOrder || (state.activeCheckoutOrderId ? getOrder(state.activeCheckoutOrderId) : null) || state.activeOrder;
  if (order && ((order.status && order.status !== STATUS.AWAITING) || (order.expiresAt != null && remainingMs(order, getServerNow()) <= 0))) {
    disablePaymentCode('Kode QRIS tidak bisa digunakan lagi.');
    return;
  }
  const settings = getSettings();
  if (order?.payment?.gateway === 'midtrans') {
    disablePaymentCode('');
    showGateway(order);
    return;
  }
  let rawStatic;
  try { rawStatic = paymentStaticPayload(order, settings.qris.payload || DEMO_STATIC_QRIS); }
  catch (error) { showPaymentSnapshotError(error); return; }

  const pill = document.getElementById('qris-acquirer-pill');
  if (pill) {
    const acquirer = acquirerLabel(describeQRIS(rawStatic).acquirer);
    pill.textContent = acquirer ? `${acquirer} · QRIS Dinamis` : 'QRIS Dinamis';
  }

  const amountLabelEl = document.getElementById('qris-amount-label');
  const qrContainer = document.getElementById('qris-svg-container');
  if (amountLabelEl) amountLabelEl.textContent = 'Total yang harus dibayar';

  let payload = rawStatic;
  try {
    const amount = order ? order.totals.total : 10000;
    const invoice = order ? order.invoice : 'INV01';
    payload = convertStaticToDynamicQRIS(rawStatic, amount, invoice);
  } catch (error) {
    if (isInventoryOrder(order)) { showPaymentSnapshotError(error); return; }
    payload = rawStatic;
  }

  state.activeCheckoutPayload = payload;
  const download = document.getElementById('btn-download-qris');
  if (download) download.disabled = false;
  const helper = document.querySelector('.qris-phone-helper-card');
  if (helper) helper.hidden = false;

  if (qrContainer) {
    try {
      const svg = renderQRCodeSVG(payload, { label: 'Kode QRIS Pembayaran', size: 236 });
      if (svg && svg.includes('<svg')) {
        qrContainer.innerHTML = svg;
        if (order) markDisplay(order.id);
      } else {
        throw new Error('SVG output invalid');
      }
    } catch (err) {
      console.warn('QR SVG render error, falling back to canvas:', err);
      qrContainer.innerHTML = '<canvas class="qr-canvas" style="display:block; width:100%; height:100%; aspect-ratio:1/1;"></canvas>';
      const canvasEl = qrContainer.querySelector('canvas');
      const rendered = renderQRCodeCanvas(canvasEl, payload, { size: 236 });
      if (rendered && order) markDisplay(order.id);
      if (!rendered) {
        qrContainer.innerHTML = '<div class="qr-fallback" style="padding:15px; font-size:0.82rem; text-align:center; color:#374151;">Gagal membuat kode QRIS di perangkat ini. Muat ulang halaman atau hubungi toko lewat WhatsApp.</div>';
      }
    }
  }
}

export function downloadQRISImage() {
  const order = getOrder(state.activeCheckoutOrderId);
  if (!order || !state.activeCheckoutPayload || order.status !== STATUS.AWAITING || remainingMs(order, getServerNow()) <= 0) {
    showToast('Kode QRIS tidak tersedia. Periksa status pesanan.');
    return;
  }
  sfx.playClick();
  const payload = state.activeCheckoutPayload;
  const desc = describeQRIS(payload);

  const canvas = document.createElement('canvas');
  canvas.width = 800;
  canvas.height = 1040;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    showToast('Browser tidak mendukung ekspor canvas.');
    return;
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, 800, 1040);

  ctx.fillStyle = '#C8102E';
  ctx.fillRect(0, 0, 800, 16);

  ctx.fillStyle = '#C8102E';
  ctx.font = 'bold 44px "Plus Jakarta Sans", sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('QRIS', 400, 75);

  ctx.fillStyle = '#4B5563';
  ctx.font = '700 13px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('STANDAR PEMBAYARAN DIGITAL NASIONAL', 400, 102);

  ctx.strokeStyle = '#E5E7EB';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(60, 122);
  ctx.lineTo(740, 122);
  ctx.stroke();

  ctx.fillStyle = '#1B2B1E';
  ctx.font = 'bold 24px "Playfair Display", Georgia, serif';
  ctx.fillText(desc.merchantName || 'Atelier Nusantara', 400, 165);

  ctx.fillStyle = '#6E5B4F';
  ctx.font = '600 15px "JetBrains Mono", monospace';
  ctx.fillText([desc.nmid ? `NMID: ${desc.nmid}` : '', desc.city].filter(Boolean).join(' · '), 400, 195);

  const qrX = 150;
  const qrY = 225;
  const qrSize = 500;

  // Same generator as the on-screen QR, including the low-ECC retry for long payloads.
  const matrix = qrMatrix(payload);
  if (!matrix) {
    showToast('Gagal membuat gambar QR. Silakan coba lagi atau hubungi toko via WhatsApp.');
    return;
  }
  const count = matrix.length;
  const modSize = qrSize / count;
  ctx.fillStyle = '#000000';
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (matrix[r][c]) {
        ctx.fillRect(qrX + c * modSize, qrY + r * modSize, modSize + 0.3, modSize + 0.3);
      }
    }
  }

  const isStatic = state.currentQRISDisplayMode === 'static';
  const boxY = 790;
  ctx.fillStyle = '#F9FAFB';
  ctx.fillRect(100, boxY, 600, 130);
  ctx.strokeStyle = '#E5E7EB';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(100, boxY, 600, 130);

  ctx.fillStyle = '#4B5563';
  ctx.font = '700 13px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(isStatic ? 'KETIK NOMINAL INI DI APLIKASI SAAT MEMBAYAR:' : 'NOMINAL SUDAH TERISI OTOMATIS SAAT DIPINDAI:', 400, boxY + 36);

  ctx.fillStyle = '#C8102E';
  ctx.font = '800 36px "Plus Jakarta Sans", sans-serif';
  ctx.fillText(formatIDR(order.totals.total), 400, boxY + 80);

  ctx.fillStyle = '#6E5B4F';
  ctx.font = '600 14px "JetBrains Mono", monospace';
  ctx.fillText(`No. Invoice: ${order.invoice}`, 400, boxY + 112);

  ctx.fillStyle = '#1B2B1E';
  ctx.font = '700 13px "Plus Jakarta Sans", sans-serif';
  ctx.fillText('GOPAY · BCA · DANA · LIVIN · SHOPEEPAY · OVO · LINKAJA', 400, 960);

  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `QRIS_${order.invoice}${isStatic ? '_statis' : ''}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    sfx.playSuccess();
    showToast('Gambar QRIS tersimpan. Buka aplikasi bank, pilih scan dari galeri.');
  }, 'image/png');
}

function handlePaymentCompleted(order) {
  closeCheckoutModal();
  dismissToast();
  triggerPaymentAlert(order);

  removeOrderedItems(order);
  updateOrderTrackerDockUI();
  openReceipt(order);
}

function removeOrderedItems(order) {
  const before = state.cart;
  state.cart = state.cart.flatMap(line => {
    const paid = order.items.find(item => item.productId === line.productId && (item.variant || '') === (line.variant || '') && (item.note || '') === (line.note || ''));
    if (!paid) return [line];
    return line.qty > paid.qty ? [{ ...line, qty: line.qty - paid.qty }] : [];
  });
  if (state.cart.length === before.length && state.cart.every((line, i) => line === before[i])) return;
  if (!state.cart.length || order.voucherCode === state.activeVoucherCode) {
    state.activeVoucherCode = '';
    state.voucherDiscountPercent = 0;
    const voucherInput = document.getElementById('voucher-input');
    if (voucherInput) voucherInput.value = '';
  }
  saveCart(state.cart);
  updateCartUI();
  renderCatalog();
}

function openReceipt(order) {
  renderReceiptModal(order);
  const receiptModal = document.getElementById('receipt-modal-backdrop');
  const card = receiptModal?.querySelector?.('.receipt-card');
  if (card) card.scrollTop = 0;
  overlays().open(receiptModal, closeReceiptModal, { initialFocus: card });
}

function handlePaymentExpired(order) {
  stopActiveOrderWatch();
  setPaymentControls(false);
  disablePaymentCode('Waktu pembayaran sudah habis.');
  const clockEl = document.getElementById('payment-countdown-clock');
  if (clockEl) clockEl.textContent = '00:00 (Batal Otomatis)';
  const banner = document.getElementById('payment-expired-banner');
  renderPaymentTerminationBanner(banner, 'expired');
  if (banner) banner.style.display = 'block';
  const polling = document.querySelector('.polling-indicator');
  if (polling) polling.style.display = 'none';
  renderCatalog();
  updateCartUI();
  updateOrderTrackerDockUI();
  showToast('Waktu pembayaran 10 menit telah habis dan pesanan dibatalkan otomatis. Silakan buat pesanan ulang.');
}

function handlePaymentCancelled(order) {
  stopActiveOrderWatch();
  setPaymentControls(false);
  disablePaymentCode('Pesanan dibatalkan.');
  const clockEl = document.getElementById('payment-countdown-clock');
  if (clockEl) clockEl.textContent = 'Dibatalkan';
  const banner = document.getElementById('payment-expired-banner');
  renderPaymentTerminationBanner(banner, 'cancelled');
  if (banner) banner.style.display = 'block';
  const polling = document.querySelector('.polling-indicator');
  if (polling) polling.style.display = 'none';
  renderCatalog();
  updateOrderTrackerDockUI();
  showToast('Pesanan dibatalkan. Stok reservasi telah dikembalikan.');
}

export function restartExpiredOrder() {
  closeCheckoutModal();
  openCartDrawer();
  showToast('Silakan cek kembali keranjang Anda dan lanjutkan checkout.');
}

export function closeCheckoutModal() {
  const modal = document.getElementById('payment-modal-backdrop');
  overlays().close(modal);
  stopActiveOrderWatch();
  state.activeCheckoutOrderId = null;
  state.activeOrder = null;
  state.activeCheckoutPayload = '';
}

function paymentMethodLabel(order, desc) {
  const method = order?.payment?.method;
  if (method === 'cash') return 'Tunai';
  if (order?.payment?.gateway === 'midtrans') return 'Midtrans';
  if (method === 'va') return 'Virtual Account';
  if (method === 'whatsapp') return 'Konfirmasi via WhatsApp';
  const acquirer = acquirerLabel(desc?.acquirer);
  return acquirer ? `QRIS (${acquirer})` : 'QRIS';
}

function formatPhoneDisplay(raw) {
  const digits = normalizePhone(raw);
  if (!digits) return '';
  const local = digits.startsWith('62') ? `0${digits.slice(2)}` : digits;
  return local.replace(/(\d{4})(\d{4})(\d+)/, '$1-$2-$3');
}

export function renderReceiptModal(order) {
  hideWhatsAppLink('receipt-whatsapp-link');
  state.activeReceiptOrderId = order.id || null;
  const settings = getSettings();
  const receiptPayload = order?.payment?.payload || settings.qris.payload || DEMO_STATIC_QRIS;
  const desc = describeQRIS(receiptPayload);
  const receiptInvoice = document.getElementById('receipt-invoice');
  const receiptTime = document.getElementById('receipt-time');
  const receiptTotal = document.getElementById('receipt-total');
  const receiptItemsList = document.getElementById('receipt-items-list');
  const receiptCustomerName = document.getElementById('receipt-customer-name');
  const receiptShippingName = document.getElementById('receipt-shipping-name');
  const receiptMethod = document.getElementById('receipt-method');
  const printStore = document.getElementById('receipt-print-store');
  const printAddress = document.getElementById('receipt-print-address');
  const printContact = document.getElementById('receipt-print-contact');
  const printFooter = document.getElementById('receipt-print-footer');

  const methodLabel = paymentMethodLabel(order, desc);
  if (receiptMethod) receiptMethod.textContent = methodLabel;
  if (printStore) printStore.textContent = (settings.store.name || 'Atelier Nusantara').toUpperCase();
  if (printAddress) {
    printAddress.textContent = settings.store.address || '';
    printAddress.hidden = !settings.store.address;
  }
  if (printContact) {
    const phone = formatPhoneDisplay(settings.store.whatsapp);
    printContact.textContent = [desc.nmid ? `NMID: ${desc.nmid}` : '', phone ? `WA: ${phone}` : ''].filter(Boolean).join(' · ');
  }
  if (printFooter) printFooter.textContent = `STRUK PEMBAYARAN ${methodLabel.toUpperCase()}`;

  if (receiptInvoice) receiptInvoice.textContent = order.invoice;
  if (receiptTime) receiptTime.textContent = formatDateTime(order.payment?.paidAt || order.updatedAt);
  if (receiptTotal) receiptTotal.textContent = formatIDR(order.totals.total);
  if (receiptCustomerName) receiptCustomerName.textContent = order.customer.name || 'Pelanggan Umum';
  if (receiptShippingName) receiptShippingName.textContent = order.shipping?.name || 'Ambil di Tempat';

  if (receiptItemsList) {
    const extras = [
      ['Diskon', order.totals.discount, '-'],
      ['Ongkos kirim', order.totals.shippingCost],
      ['Kemasan', order.totals.packaging],
      ['Kode unik', order.totals.uniqueCode]
    ].filter(([, amount]) => amount > 0);
    receiptItemsList.innerHTML = order.items.map((i) => `
      <div class="receipt-slip-row">
        <span>${escapeHTML(i.name)} ${i.variant ? `(${escapeHTML(i.variant)})` : ''} (x${i.qty})</span>
        <span>${formatIDR(i.unitPrice * i.qty)}</span>
      </div>
    `).join('') + extras.map(([label, amount, sign = '']) => `
      <div class="receipt-slip-row"><span>${label}</span><span>${sign}${formatIDR(amount)}</span></div>
    `).join('');
  }
}

export function closeReceiptModal() {
  const receiptModal = document.getElementById('receipt-modal-backdrop');
  overlays().close(receiptModal);
}

function buildWhatsAppOrderMessage(order, settings) {
  const storeName = String(settings?.store?.name || 'Atelier Nusantara').trim();
  const lines = [
    `*PESANAN ${storeName.toUpperCase()}*`,
    '----------------------------------------',
    `No. Invoice: ${order.invoice || '-'}`,
    `Waktu: ${formatDateTime(order.createdAt || Date.now())}`,
    '',
    '*Data Pemesan:*',
    `- Nama: ${order.customer?.name || '-'}`,
    `- WhatsApp: ${order.customer?.phone || '-'}`,
    `- Pengiriman: ${order.shipping?.name || 'Ambil di toko'}`
  ];
  if (order.shipping?.id && !['digital', 'no_courier'].includes(order.shipping.id)) {
    lines.push(`- Alamat/Catatan: ${order.customer?.address || '-'}`);
  } else if (order.customer?.address) {
    lines.push(`- Catatan: ${order.customer.address}`);
  }
  lines.push('', '*Rincian Pesanan:*');
  (order.items || []).forEach((item) => {
    const variantPart = item.variant ? ` [${item.variant}]` : '';
    const notePart = item.note ? ` (catatan: ${item.note})` : '';
    lines.push(`- ${item.name} (x${item.qty})${variantPart}${notePart}: ${formatIDR(Number(item.unitPrice || 0) * Number(item.qty || 1))}`);
  });
  lines.push('', `Subtotal: ${formatIDR(order.totals?.subtotal || 0)}`);
  if (Number(order.totals?.discount || 0) > 0) {
    lines.push(`Diskon${order.voucherCode ? ` (${order.voucherCode})` : ''}: -${formatIDR(order.totals.discount)}`);
  }
  if (Number(order.totals?.shippingCost || 0) > 0) {
    lines.push(`Ongkos Kirim: ${formatIDR(order.totals.shippingCost)}`);
  }
  if (Number(order.totals?.packaging || 0) > 0) {
    lines.push(`Kemasan: ${formatIDR(order.totals.packaging)}`);
  }
  if (order.totals?.uniqueCode > 0) lines.push(`Kode unik: ${formatIDR(order.totals.uniqueCode)}`);
  lines.push(`*TOTAL: ${formatIDR(order.totals?.total || 0)}*`);
  if (order.status === STATUS.AWAITING) {
    const methodLabel = order.payment?.method === 'whatsapp'
      ? 'Konfirmasi & ketersediaan lewat WhatsApp'
      : 'Pembayaran QRIS Dinamis';
    lines.push(`Status: ${methodLabel} (berlaku hingga ${formatTime(order.expiresAt)})`);
  } else {
    lines.push(`Status: ${statusLabel(order.status, order)}`);
  }
  lines.push('----------------------------------------', 'Mohon konfirmasi pesanan ini. Terima kasih!');
  return lines.join('\n');
}

export async function checkoutViaWhatsApp(existingOrderId = null) {
  if (typeof existingOrderId !== 'string') existingOrderId = null;
  const pending = getPendingReservation();
  if (checkoutPending || (!pending && !existingOrderId && !canCheckout()) || !requireWhatsApp()) return;
  const { lines, totals, settings, activeShipping } = getCalculatedCart();
  if (!pending && !existingOrderId && totals.itemCount === 0) {
    showToast('Keranjang Anda masih kosong.');
    return;
  }
  updateCustomerInfo();
  if (!pending && !existingOrderId && !validateCheckoutCustomer({ digitalOnly: totals.digitalOnly, shippingId: activeShipping?.id || 'digital' })) {
    return;
  }

  let popup = null;
  try { popup = window.open('about:blank', '_blank'); if (popup) popup.opener = null; } catch { }
  let newOrder;
  setCheckoutPending(true);
  try {
    if (existingOrderId) {
      if (!getMyOrderIds().includes(existingOrderId)) throw Error('Pesanan bukan milik pembeli ini.');
      newOrder = await refreshInventoryOrder(existingOrderId);
    } else newOrder = await reserveCheckout('whatsapp', activeShipping);
  }
  catch (error) { popup?.close(); showToast(formatInventoryError(error)); return; }
  finally { setCheckoutPending(false); }
  if (newOrder.status !== STATUS.AWAITING || remainingMs(newOrder, getServerNow()) <= 0 || newOrder.payment?.method !== 'whatsapp') {
    popup?.close();
    showToast('Reservasi tidak menunggu konfirmasi WhatsApp. Periksa pelacak pesanan.');
    return;
  }
  rememberMyOrder(newOrder.id);

  const msg = buildWhatsAppOrderMessage(newOrder, settings);
  const waNum = configuredWhatsApp(settings.store.whatsapp);
  const url = `https://wa.me/${waNum}?text=${encodeURIComponent(msg)}`;
  const fallback = document.getElementById('checkout-whatsapp-link');
  let launched = false;
  try { if (popup && !popup.closed) { popup.location.href = url; launched = true; } } catch { popup?.close(); }
  if (fallback) { fallback.href = url; fallback.hidden = launched; }
  if (!launched) {
    const drawer = document.getElementById('cart-drawer');
    if (drawer && !drawer.classList?.contains?.('open')) {
      openCartDrawer();
    }
    updateOrderTrackerDockUI();
    fallback?.focus?.();
    showToast('Reservasi tersimpan. Ketuk Buka WhatsApp untuk melanjutkan; pesan belum dikirim dan keranjang tetap tersimpan.', { duration: 6000 });
    return;
  }

  if (!existingOrderId) removeOrderedItems(newOrder);
  closeCartDrawer();
  updateOrderTrackerDockUI();
  showToast(`WhatsApp dibuka untuk pesanan ${newOrder.invoice}. Ketuk Kirim di WhatsApp; pengiriman pesan belum dikonfirmasi.`, { duration: 5000 });
}

function hideWhatsAppLink(id) {
  const link = document.getElementById(id);
  if (link) {
    link.hidden = true;
    link.removeAttribute?.('href');
  }
}

function openWhatsAppMessage(number, message, linkId) {
  const url = `https://wa.me/${number}?text=${encodeURIComponent(message)}`;
  let popup = null;
  try { popup = window.open(url, '_blank'); } catch { }
  if (popup) {
    popup.opener = null;
    hideWhatsAppLink(linkId);
    return;
  }
  const link = document.getElementById(linkId);
  if (link) {
    link.href = url;
    link.hidden = false;
    link.focus?.();
  }
}

export function sendOrderToWhatsApp() {
  const order = getOrder(state.activeCheckoutOrderId) || state.activeOrder;
  if (!order) return;
  if (order.status === STATUS.CANCELLED || order.status === STATUS.EXPIRED || (order.status === STATUS.AWAITING && remainingMs(order, getServerNow()) <= 0)) {
    showToast('Pesanan sudah kedaluwarsa atau dibatalkan. Silakan buat pesanan ulang.');
    return;
  }
  const waNum = requireWhatsApp();
  if (!waNum) return;
  const settings = getSettings();
  const msg = buildWhatsAppOrderMessage(order, settings);
  openWhatsAppMessage(waNum, msg, 'payment-whatsapp-link');
}

export function shareReceiptWhatsApp() {
  const order = state.activeReceiptOrderId ? getOrder(state.activeReceiptOrderId) : null;
  if (!order || !isPaidStatus(order.status)) {
    showToast('Struk pembayaran tidak tersedia untuk pesanan ini.');
    return;
  }
  const settings = getSettings();
  let msg = `*STRUK PEMBAYARAN ${(settings.store.name || 'Atelier Nusantara').toUpperCase()}*\n`;
  msg += `No. Invoice: ${order.invoice}\n`;
  msg += `Status: ${statusLabel(order.status)}\n`;
  msg += `Total: ${formatIDR(order.totals.total)}\n`;
  msg += `Terima kasih atas pesanan Anda!`;
  const waNum = requireWhatsApp();
  if (!waNum) return;
  openWhatsAppMessage(waNum, msg, 'receipt-whatsapp-link');
}

export function printThermalReceipt() {
  window.print();
}

function setPaymentControls(waiting) {
  if (!waiting && state.activePayTab === 'view-va') document.querySelector('.payment-tabs [data-target="view-qris"]')?.click?.();
  const cancel = document.getElementById('payment-cancel');
  if (cancel) cancel.hidden = !waiting;
  const hint = document.getElementById('payment-resume-hint');
  if (hint) hint.hidden = !waiting;
  const message = document.getElementById('payment-action-status');
  if (message) message.textContent = '';
}

let cancellation = null;
async function cancelSelectedOrder() {
  const id = state.activeTrackerOrderId || state.activeCheckoutOrderId;
  const order = getOrder(id);
  if (cancellation || !order || !getMyOrderIds().includes(id) || order.status !== STATUS.AWAITING) return;
  const controller = new AbortController();
  cancellation = {id, controller};
  const tracking = Boolean(state.activeTrackerOrderId);
  const prefix = tracking ? 'tracker' : 'payment';
  const message = document.getElementById(prefix + '-action-status');
  const button = document.getElementById(prefix + '-cancel');
  const current = () => id === (tracking ? state.activeTrackerOrderId : state.activeCheckoutOrderId);
  try {
    const agreed = await showDialog(
      'Pesanan ' + order.invoice + ' senilai ' + formatIDR(order.totals.total) +
      '. Batalkan hanya jika Anda belum membayar.' +
      (order.payment?.method === 'qris' ? ' Setelah dibatalkan, jangan gunakan QR yang sudah disimpan.' : ''),
      {kind:'confirm', title:'Batalkan pesanan?', cancelLabel:'Tetap pesan', confirmLabel:'Ya, batalkan', signal:controller.signal}
    );
    if (!agreed || !current() || getOrder(id)?.status !== STATUS.AWAITING) return;
    button.disabled = true;
    if (tracking) document.getElementById('tracker-resume').disabled = true;
    message.textContent = 'Memeriksa pembayaran sebelum membatalkan…';
    if (!tracking) disablePaymentCode('Pembatalan sedang diproses.');
    await cancelBuyerOrder(id);
    if (current()) message.textContent = '';
  } catch {
    if (current()) message.textContent = 'Pembatalan belum bisa dipastikan. Cek status pesanan sebelum membayar.';
  } finally {
    button.disabled = false;
    if (tracking) document.getElementById('tracker-resume').disabled = false;
    cancellation = null;
  }
}

export function updateOrderTrackerDockUI() {
  const dock = document.getElementById('order-tracker-dock');
  const textEl = document.getElementById('tracker-dock-text');
  const statusEl = document.getElementById('tracker-dock-status');
  if (!dock) return;
  const owned = buyerOrders();
  const active = owned.find(o => isOpenStatus(o.status)) || owned[0];
  dock.style.display = active ? 'flex' : 'none';
  if (!active) return;
  const direct = owned.length === 1 && active.status === STATUS.AWAITING && active.payment?.method === 'qris';
  if (textEl) textEl.textContent = direct ? 'Lanjutkan pembayaran' : owned.length > 1 ? 'Lacak ' + owned.length + ' pesanan' : 'Lacak pesanan';
  if (statusEl) statusEl.textContent = active.invoice + (direct ? '' : ' · ' + statusLabel(active.status, active));
}

const trackerOffline = 'Status terakhir tersimpan di browser. Periksa koneksi lalu pilih Cek status.';
async function checkTrackedOrder(id) {
  const message = document.getElementById('tracker-action-status');
  if (!message || !isInventoryOrder(getOrder(id))) return;
  message.textContent = 'Memeriksa status…';
  try {
    const order = await refreshInventoryOrder(id);
    if (state.activeTrackerOrderId !== id) return;
    renderOrderTracker(order);
    message.textContent = isOpenStatus(order.status) ? 'Status diperbarui otomatis selama halaman ini terbuka.' : '';
  } catch {
    if (state.activeTrackerOrderId === id) message.textContent = trackerOffline;
  }
}

export async function openOrderTrackerModal(id = null, {fromDock = false, offline = false} = {}) {
  const owned = buyerOrders();
  const active = id ? owned.find(o => o.id === id) : owned.find(o => isOpenStatus(o.status)) || owned[0];
  if (!active) {
    showToast('Tidak ada pesanan aktif saat ini.');
    return;
  }
  const direct = !fromDock || (owned.length === 1 && active.payment?.method === 'qris');
  if (!id && direct && active.status === STATUS.AWAITING) {
    if (active.payment?.method === 'qris') return openCheckoutModal(active.id);
    if (active.payment?.method === 'whatsapp') return checkoutViaWhatsApp(active.id);
  }
  state.activeTrackerOrderId = active.id;
  sfx.playClick();
  const modal = document.getElementById('order-tracker-modal-backdrop');
  renderOrderTracker(active);
  overlays().open(modal, closeOrderTrackerModal);
  const message = document.getElementById('tracker-action-status');
  if (message) message.textContent = offline ? trackerOffline : '';
  if (!offline && isOpenStatus(active.status)) await checkTrackedOrder(active.id);
}

function renderOrderTracker(active) {
  const select = document.getElementById('tracker-order-select');
  if (select) {
    const owned = buyerOrders();
    select.hidden = owned.length < 2;
    const options = owned.map(order => '<option value="' + escapeHTML(order.id) + '">' +
      escapeHTML(order.invoice + ' · ' + statusLabel(order.status, order)) + '</option>').join('');
    if (select.innerHTML !== options) select.innerHTML = options;
    select.value = active.id;
  }
  const summary = document.getElementById('tracker-summary');
  if (summary) {
    const items = (active.items || []).map(item => item.qty + ' × ' + item.name + (item.variant ? ' (' + item.variant + ')' : ''));
    const amount = formatIDR(active.totals?.total).replace(' ', '\u00a0');
    summary.textContent = [...items, active.shipping?.name, amount].filter(Boolean).join(' · ');
  }
  const waiting = active.status === STATUS.AWAITING;
  const current = document.getElementById('tracker-current');
  if (current) current.textContent = statusLabel(active.status, active) + (waiting
    ? ' hingga ' + formatDateTime(active.expiresAt) + '. Jika sudah bayar, tunggu konfirmasi toko.'
    : ' · ' + formatDateTime(active.updatedAt));
  const actions = document.getElementById('tracker-payment-actions');
  if (actions) actions.hidden = !waiting;
  const resume = document.getElementById('tracker-resume');
  if (resume) {
    resume.textContent = active.payment?.method === 'whatsapp' ? 'Buka WhatsApp' : 'Lanjutkan pembayaran';
  }
  const archive = document.getElementById('tracker-archive');
  if (archive) archive.hidden = waiting;
  const refresh = document.getElementById('tracker-refresh');
  if (refresh) refresh.hidden = !isOpenStatus(active.status);
  const receiptButton = document.getElementById('tracker-receipt-btn');
  if (receiptButton) receiptButton.hidden = !isPaidStatus(active.status);
  const invoiceEl = document.getElementById('tracker-invoice');
  const timelineEl = document.getElementById('tracker-timeline');

  if (invoiceEl) invoiceEl.textContent = active.invoice;
  if (timelineEl) {
    if (active.status === STATUS.CANCELLED || active.status === STATUS.EXPIRED) {
      const label = statusLabel(active.status, active);
      const detail = active.status === STATUS.EXPIRED
        ? 'Batas waktu reservasi atau pembayaran berakhir dan stok telah dikembalikan.'
        : 'Pesanan ini dibatalkan. Buat pesanan baru jika masih membutuhkan item.';
      timelineEl.innerHTML = `
        <div class="timeline-step step-danger">
          <div class="timeline-marker">!</div>
          <div class="timeline-body">
            <strong>${escapeHTML(label)}</strong>
            <small style="color:var(--ink-secondary);">${escapeHTML(detail)}</small>
          </div>
        </div>
      `;
    } else {
      const steps = trackerSteps(active);
      const flowStatus = [STATUS.PAID, STATUS.PROCESSING, STATUS.READY, STATUS.COMPLETED];
      const currentIndex = flowStatus.indexOf(active.status);
      const allDone = active.status === STATUS.COMPLETED;

      timelineEl.innerHTML = steps.map((st, idx) => {
        let stateClass = 'step-waiting';
        let stateDesc = 'Belum dimulai';
        if (allDone || idx < currentIndex) {
          stateClass = 'step-done';
          stateDesc = 'Selesai';
        } else if (idx === currentIndex) {
          stateClass = 'step-active';
          stateDesc = 'Sedang berlangsung';
        }

        const at = active.timeline?.find(step => step.status === st.status)?.at;
        if (at) stateDesc = formatDateTime(at);
        if (waiting && idx === 0) stateDesc = 'Menunggu konfirmasi toko';
        return `
          <div class="timeline-step ${stateClass}" ${idx === currentIndex ? 'aria-current="step"' : ''}>
            <div class="timeline-marker">${idx + 1}</div>
            <div class="timeline-body">
              <strong>${escapeHTML(waiting && idx === 0 ? 'Pembayaran' : st.label)}</strong>
              <small style="color:var(--ink-secondary);">${escapeHTML(stateDesc)}</small>
            </div>
          </div>
        `;
      }).join('');
    }
  }

}

export function closeOrderTrackerModal() {
  state.activeTrackerOrderId = null;
  const modal = document.getElementById('order-tracker-modal-backdrop');
  overlays().close(modal);
}

export function clearActiveOrder() {
  const myIds = getMyOrderIds();
  const targetId = state.activeTrackerOrderId || myIds[0];
  if (targetId && getOrder(targetId)?.status !== STATUS.AWAITING) {
    forgetMyOrder(targetId);
    state.activeTrackerOrderId = null;
    updateOrderTrackerDockUI();
    closeOrderTrackerModal();
    showToast('Pesanan selesai diarsipkan.');
  }
}

export function openMerchantConfigModal() {
  sfx.playClick();
  switchAdminSection('payments');
}

export function openAdminLoginModal() {
  ensureAdminUI().catch(() => { });
  const modal = document.getElementById('admin-login-modal-backdrop');
  const password = document.getElementById('admin-login-password');
  const errorEl = document.getElementById('admin-login-error');
  const passwordLabel = document.querySelector('label[for="admin-login-password"]');
  if (passwordLabel) passwordLabel.textContent = 'Token admin backend';
  const credentialHint = password?.parentElement?.querySelector('p');
  if (credentialHint) credentialHint.textContent = 'Token diverifikasi oleh server dan disimpan hanya selama halaman ini terbuka.';
  if (password) {
    password.value = '';
    password.type = 'password';
    password.placeholder = 'Token admin backend';
    password.setAttribute('autocomplete', 'off');
    password.setAttribute('aria-label', 'Token admin backend');
  }
  if (errorEl) { errorEl.textContent = ''; errorEl.style.display = 'none'; }
  overlays().open(modal, closeAdminLoginModal, { initialFocus: password });
}

export function closeAdminLoginModal() {
  const modal = document.getElementById('admin-login-modal-backdrop');
  overlays().close(modal);
}

let adminModule = null;
let adminModulePromise = null;

function createAdminHost() {
  return {
    state,
    PRODUCTS,
    STORAGE_KEY_ADMIN_SESSION,
    overlays,
    showDialog,
    showToast,
    sfx,
    configuredWhatsApp,
    formatProductStockLabel,
    paymentMethodLabel,
    renderCategoryTabs,
    renderCatalog,
    updateCartUI,
    updateOrderTrackerDockUI,
    updateStorefrontStatus,
    handlePaymentCancelled,
    openAdminLoginModal,
    closeAdminLoginModal,
    triggerPaymentAlert
  };
}

export async function ensureAdminUI() {
  const host = createAdminHost();
  if (adminModule) {
    adminModule.bindAdminHost(host);
    return adminModule;
  }
  if (!adminModulePromise) {
    const metaUrl = import.meta.url || "";
    const basePath = metaUrl.split("?")[0];
    const query = metaUrl.includes("?") ? `?${metaUrl.split("?")[1]}` : "";
    const target = basePath.endsWith(".min.js")
      ? "./admin-ui.min.js?v=20270101-v37"
      : `./admin-ui.js${query}`;
    adminModulePromise = import(target).then((mod) => {
      adminModule = mod;
      return mod;
    }).catch((err) => {
      adminModulePromise = null;
      throw err;
    });
  }
  const mod = await adminModulePromise;
  mod.bindAdminHost(host);
  return mod;
}

function withAdminSync(fnName, ...args) {
  if (adminModule && typeof adminModule[fnName] === "function") return adminModule[fnName](...args);
  ensureAdminUI().then((m) => m[fnName]?.(...args)).catch(() => { });
  return undefined;
}

function withAdminAsync(fnName, ...args) {
  return ensureAdminUI().then((m) => m[fnName](...args));
}

export const submitAdminLogin = (event) => withAdminAsync("submitAdminLogin", event);
export const logoutAdminSession = () => withAdminSync("logoutAdminSession");
export const retryAdminOrdersSync = () => withAdminAsync("retryAdminOrdersSync");
export const openAdminDashboardModal = () => withAdminSync("openAdminDashboardModal");
export const closeAdminDashboardModal = () => withAdminSync("closeAdminDashboardModal");
export const switchAdminSection = (sectionName, invoice) => withAdminSync("switchAdminSection", sectionName, invoice);
export const checkWebhookStatus = (opts) => withAdminAsync("checkWebhookStatus", opts);
export const toggleUniqueCodeSetting = (enabled) => withAdminAsync("toggleUniqueCodeSetting", enabled);
export const dismissAdminAlert = () => withAdminSync("dismissAdminAlert");
export const openOrdersFromAlert = (invoice) => withAdminSync("openOrdersFromAlert", invoice);
export const refreshAdminDashboard = () => withAdminSync("refreshAdminDashboard");
export const syncProductCategoryOptions = (preferredValue) => withAdminSync("syncProductCategoryOptions", preferredValue);
export const toggleCustomCategoryInput = (forceOpen) => withAdminSync("toggleCustomCategoryInput", forceOpen);
export const addCustomProductCategory = () => withAdminAsync("addCustomProductCategory");
export const toggleAddProductForm = (forceOpen) => withAdminSync("toggleAddProductForm", forceOpen);
export const openProductEditForm = (productId) => withAdminSync("openProductEditForm", productId);
export const submitNewProduct = (e) => withAdminAsync("submitNewProduct", e);
export const toggleProductAvailability = (productId) => withAdminAsync("toggleProductAvailability", productId);
export const deleteProduct = (productId) => withAdminAsync("deleteProduct", productId);
export const resetProductsToDefault = () => withAdminAsync("resetProductsToDefault");
export const adminConfirmPayment = (orderId) => withAdminAsync("adminConfirmPayment", orderId);
export const adminAdvanceOrderStatus = (invoice) => withAdminAsync("adminAdvanceOrderStatus", invoice);
export const adminCancelOrder = (orderId) => withAdminAsync("adminCancelOrder", orderId);
export const adminAdjustStock = (productId) => withAdminAsync("adminAdjustStock", productId);
export const triggerQRISUpload = () => withAdminSync("triggerQRISUpload");
export const handleQRISDragOver = (event) => withAdminSync("handleQRISDragOver", event);
export const handleQRISDragLeave = (event) => withAdminSync("handleQRISDragLeave", event);
export const handleQRISDrop = (event) => withAdminSync("handleQRISDrop", event);
export const handleQRISImageUpload = (event) => withAdminSync("handleQRISImageUpload", event);
export const processQRISFile = (file) => withAdminAsync("processQRISFile", file);
export const adminApplyCustomQRIS = () => withAdminAsync("adminApplyCustomQRIS");
export const adminRestoreQRIS = (payload, triggerEl) => withAdminAsync("adminRestoreQRIS", payload, triggerEl);
export const adminResetQRISDefault = () => withAdminAsync("adminResetQRISDefault");
export const saveAdminStorefrontSetting = (key) => withAdminAsync("saveAdminStorefrontSetting", key);
export const exportOrdersCSV = () => withAdminSync("exportOrdersCSV");
export const requestNotificationPermission = () => withAdminSync("requestNotificationPermission");
export const testNotificationSound = () => withAdminSync("testNotificationSound");

export function triggerPaymentAlert(order) {
  sfx.playCashChime();
  try { globalThis.navigator?.vibrate?.([200, 100, 200, 100, 400]); } catch { }

  const title = `Pembayaran diterima`;
  const body = `Invoice: ${order.invoice} (${formatIDR(order.totals.total)}) dari ${order.customer.name || 'Pelanggan'}`;

  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(title, { body, icon: './assets/notification-icon.svg', tag: order.invoice });
    } catch { }
  }
}

function setActiveMobileNav(activeId) {
  document.querySelectorAll('.mobile-app-bar .mobile-nav-item').forEach((item) => {
    item.classList.remove('active');
    if (item.id === activeId) {
      item.classList.add('active');
      item.setAttribute('aria-current', 'page');
    } else {
      item.removeAttribute?.('aria-current');
    }
  });
}

export function switchMobileTab(target = 'katalog') {
  if (target === 'search') {
    focusMobileSearch();
    return;
  }
  if (target === 'cart') {
    openCartDrawer();
    return;
  }
  setActiveMobileNav('mob-nav-katalog');
  const catalogEl = document.getElementById('katalog');
  if (catalogEl) catalogEl.scrollIntoView({ behavior: isReducedMotion() ? 'instant' : 'smooth' });
}

export function focusMobileSearch() {
  setActiveMobileNav('mob-nav-search');
  const searchInput = document.getElementById('search-input');
  searchInput?.focus?.({preventScroll:true});
  document.getElementById('katalog')?.scrollIntoView?.({ behavior: isReducedMotion() ? 'instant' : 'smooth' });
}

export function initEventBindings() {
  if (initEventBindings._bound) return;
  initEventBindings._bound = true;
  const handlePhoto = (img, failed) => {
    const frame = img?.parentElement;
    if (frame?.matches?.('.showcase-img-wrap, .story-photo-wrap, .quick-view-media, .card-media, .cart-item-thumb')) {
      frame.classList.toggle('photo-unavailable', failed);
    }
  };
  document.addEventListener('error', event => handlePhoto(event.target, true), true);
  document.addEventListener('load', event => handlePhoto(event.target, false), true);
  for (const img of Array.from(document.images || [])) {
    if (img.complete && !img.naturalWidth) handlePhoto(img, true);
  }
  document.getElementById('tracker-order-select')?.addEventListener?.('change', event => {
    openOrderTrackerModal(event.target.value);
  });
  // Category tabs
  document.querySelectorAll('.category-tabs .tab-btn').forEach((btn) => bindCategoryTabButton(btn));

  // Search
  const searchInput = document.getElementById('search-input');
  const searchClear = document.getElementById('search-clear');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      state.searchQuery = e.target.value.trim();
      if (searchClear) searchClear.style.display = state.searchQuery ? 'block' : 'none';
      renderCatalog();
    });
  }
  if (searchClear) {
    searchClear.addEventListener('click', () => {
      if (searchInput) searchInput.value = '';
      state.searchQuery = '';
      searchClear.style.display = 'none';
      renderCatalog();
      searchInput?.focus();
    });
  }

  // Sort
  const sortSelect = document.getElementById('sort-select');
  if (sortSelect) {
    sortSelect.addEventListener('change', (e) => {
      state.sortBy = e.target.value;
      renderCatalog();
    });
  }

  // Audio toggle
  const audioBtn = document.getElementById('audio-toggle-btn');
  if (audioBtn) {
    const updateAudioIcon = () => {
      audioBtn.setAttribute('aria-pressed', sfx.enabled ? 'true' : 'false');
      audioBtn.innerHTML = sfx.enabled
        ? `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>`
        : `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`;
    };
    updateAudioIcon();
    audioBtn.addEventListener('click', () => {
      const next = sfx.toggle();
      updateAudioIcon();
      showToast(next ? 'Efek audio diaktifkan' : 'Efek audio dimatikan');
    });
  }

  // Checkout payment view tab switcher (QRIS vs VA)
  document.querySelectorAll('.payment-tabs .pay-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      sfx.playClick();
      document.querySelectorAll('.payment-tabs .pay-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const target = tab.dataset.target;
      state.activePayTab = target;
      const viewQris = document.getElementById('view-qris');
      const viewVa = document.getElementById('view-va');
      if (viewQris) viewQris.style.display = target === 'view-qris' ? 'block' : 'none';
      if (viewVa) viewVa.style.display = target === 'view-va' ? 'block' : 'none';
    });
  });

  // Track per-card storefront drafts and delegated input/change/submit actions (zero inline handlers under CSP script-src 'self')
  const markStorefrontDirtyByTarget = (target) => {
    if (target?.id) adminModule?.markStorefrontDirtyById?.(target.id);
  };
  document.addEventListener('input', (e) => {
    markStorefrontDirtyByTarget(e?.target);
    const inputEl = e?.target?.closest?.('[data-input]');
    if (inputEl && inputEl.dataset.input === 'updateCustomerInfo') {
      updateCustomerInfo();
    }
  });
  document.addEventListener('change', (e) => {
    markStorefrontDirtyByTarget(e?.target);
    const changeEl = e?.target?.closest?.('[data-change]');
    if (!changeEl) return;
    const action = changeEl.dataset.change;
    if (action === 'handleQRISImageUpload') handleQRISImageUpload(e);
    else if (action === 'toggleUniqueCodeSetting') toggleUniqueCodeSetting(Boolean(changeEl.checked));
  });
  document.addEventListener('submit', (e) => {
    const formEl = e?.target?.closest?.('[data-submit]');
    if (!formEl) return;
    const action = formEl.dataset.submit;
    if (action === 'submitAdminLogin') submitAdminLogin(e);
    else if (action === 'submitNewProduct') submitNewProduct(e);
  });
  document.addEventListener('dragover', (e) => {
    if (e?.target?.closest?.('#admin-qris-dropzone')) handleQRISDragOver(e);
  });
  document.addEventListener('dragleave', (e) => {
    if (e?.target?.closest?.('#admin-qris-dropzone')) handleQRISDragLeave(e);
  });
  document.addEventListener('drop', (e) => {
    if (e?.target?.closest?.('#admin-qris-dropzone')) handleQRISDrop(e);
  });

  // Delegated dynamic actions (safe from apostrophes/quotes in IDs, variant labels, or QR payloads)
  document.addEventListener('click', (e) => {
    const dropzone = e.target && typeof e.target.closest === 'function' ? e.target.closest('#admin-qris-dropzone') : null;
    if (dropzone && !e.target.closest('button, input')) {
      triggerQRISUpload();
      return;
    }
    const waLink = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-store-whatsapp]') : null;
    if (waLink && waLink.getAttribute('aria-disabled') === 'true') {
      e.preventDefault();
      showToast('Nomor WhatsApp toko belum tersedia. Silakan gunakan pembayaran QRIS.');
      return;
    }
    const trigger = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-action]') : null;
    if (!trigger) return;
    const action = trigger.dataset.action;
    if (action === 'add-to-cart') {
      addToCart(trigger.dataset.productId || featuredProductId, trigger.dataset.variant || '');
    } else if (action === 'quick-view') {
      openQuickView(trigger.dataset.productId, trigger.dataset.variant || '');
    } else if (action === 'update-qty') {
      updateQuantity(trigger.dataset.lineKey, Number(trigger.dataset.qty));
    } else if (action === 'select-variant') {
      selectVariantOption(trigger.dataset.variant, trigger);
    } else if (action === 'select-shipping') {
      selectShippingMethod(trigger.dataset.shippingId);
    } else if (action === 'prompt-note') {
      promptNote(trigger.dataset.lineKey);
    } else if (action === 'openCartDrawer') {
      openCartDrawer();
    } else if (action === 'closeCartDrawer') {
      closeCartDrawer();
    } else if (action === 'open-privacy-from-cart') {
      e.preventDefault();
      closeCartDrawer();
      toggleFooterPrivacy(true);
    } else if (action === 'applyVoucher') {
      applyVoucher();
    } else if (action === 'openCheckoutModal') {
      openCheckoutModal();
    } else if (action === 'closeCheckoutModal') {
      closeCheckoutModal();
    } else if (action === 'checkoutViaWhatsApp') {
      checkoutViaWhatsApp();
    } else if (action === 'restartExpiredOrder') {
      restartExpiredOrder();
    } else if (action === 'downloadQRISImage') {
      downloadQRISImage();
    } else if (action === 'sendOrderToWhatsApp') {
      sendOrderToWhatsApp();
    } else if (action === 'switchToQrisTab') {
      document.querySelector('.payment-tabs [data-target="view-qris"]')?.click?.();
    } else if (action === 'printThermalReceipt') {
      printThermalReceipt();
    } else if (action === 'shareReceiptWhatsApp') {
      shareReceiptWhatsApp();
    } else if (action === 'closeReceiptModal') {
      closeReceiptModal();
    } else if (action === 'viewReceipt') {
      const order = getOrder(state.activeTrackerOrderId);
      if (order && isPaidStatus(order.status)) {
        closeOrderTrackerModal();
        openReceipt(order);
      }
    } else if (action === 'closeQuickView') {
      closeQuickView();
    } else if (action === 'addQuickViewToCart') {
      addQuickViewToCart();
    } else if (action === 'openOrderTrackerModal') {
      openOrderTrackerModal(null, {fromDock:true});
    } else if (action === 'resumeCart') {
      const {latest} = pendingCartPayment();
      if (latest) openCheckoutModal(latest.id);
    } else if (action === 'trackPayment') {
      const id = state.activeCheckoutOrderId;
      closeCheckoutModal();
      openOrderTrackerModal(id);
    } else if (action === 'trackReceipt') {
      closeReceiptModal();
      openOrderTrackerModal(state.activeReceiptOrderId);
    } else if (action === 'resumeOrder' && !cancellation) {
      const order = getOrder(state.activeTrackerOrderId);
      if (order?.status === STATUS.AWAITING) {
        closeOrderTrackerModal();
        if (order.payment.method === 'whatsapp') checkoutViaWhatsApp(order.id);
        else openCheckoutModal(order.id);
      }
    } else if (action === 'refreshTracker') {
      checkTrackedOrder(state.activeTrackerOrderId);
    } else if (action === 'copyOrderCode') {
      const invoice = getOrder(state.activeTrackerOrderId)?.invoice;
      const clipboard = globalThis.navigator?.clipboard;
      if (invoice && clipboard?.writeText) {
        clipboard.writeText(invoice).then(() => {
          document.getElementById('tracker-action-status').textContent = 'Kode pesanan disalin.';
        }).catch(() => showDialog('Salin kode pesanan', {kind:'prompt', readOnly:true, value:invoice}));
      } else if (invoice) showDialog('Salin kode pesanan', {kind:'prompt', readOnly:true, value:invoice});
    } else if (action === 'cancelBuyer') {
      cancelSelectedOrder();
    } else if (action === 'closeOrderTrackerModal') {
      closeOrderTrackerModal();
    } else if (action === 'clearActiveOrder') {
      clearActiveOrder();
    } else if (action === 'closeAdminLoginModal') {
      closeAdminLoginModal();
    } else if (action === 'logoutAdminSession') {
      logoutAdminSession();
    } else if (action === 'closeAdminDashboardModal') {
      closeAdminDashboardModal();
    } else if (action === 'switchAdminSection') {
      switchAdminSection(trigger.dataset.adminSection, trigger.dataset.invoice);
    } else if (action === 'toggleAddProductForm') {
      const arg = trigger.dataset.arg;
      toggleAddProductForm(arg === 'false' ? false : arg === 'true' ? true : undefined);
    } else if (action === 'resetProductsToDefault') {
      resetProductsToDefault();
    } else if (action === 'toggleCustomCategoryInput') {
      toggleCustomCategoryInput();
    } else if (action === 'addCustomProductCategory') {
      addCustomProductCategory();
    } else if (action === 'saveAdminStorefrontSetting') {
      saveAdminStorefrontSetting(trigger.dataset.setting);
    } else if (action === 'exportOrdersCSV') {
      exportOrdersCSV();
    } else if (action === 'requestNotificationPermission') {
      requestNotificationPermission();
    } else if (action === 'testNotificationSound') {
      testNotificationSound();
    } else if (action === 'switchMobileTab') {
      e.preventDefault();
      switchMobileTab(trigger.dataset.tab || 'katalog');
    } else if (action === 'focusMobileSearch') {
      focusMobileSearch();
    } else if (action === 'toggleFooterPrivacy') {
      toggleFooterPrivacy();
    } else if (action === 'closePrivacyAndFocusTrigger') {
      toggleFooterPrivacy(false);
      document.getElementById('footer-privacy-trigger')?.focus?.();
    } else if (action === 'retryAdminOrdersSync') {
      retryAdminOrdersSync();
    } else if (action === 'openOrdersFromAlert') {
      openOrdersFromAlert(trigger.dataset.invoice);
    } else if (action === 'dismissAdminAlert') {
      dismissAdminAlert();
    } else if (action === 'triggerQRISUpload') {
      triggerQRISUpload();
    } else if (action === 'adminApplyCustomQRIS') {
      adminApplyCustomQRIS();
    } else if (action === 'adminResetQRISDefault') {
      adminResetQRISDefault();
    } else if (action === 'checkWebhookStatus') {
      checkWebhookStatus({ manual: trigger.dataset.manual === 'true' });
    } else if (action === 'admin-confirm-payment') {
      adminConfirmPayment(trigger.dataset.orderId);
    } else if (action === 'admin-advance-order') {
      adminAdvanceOrderStatus(trigger.dataset.invoice);
    } else if (action === 'admin-cancel-order') {
      adminCancelOrder(trigger.dataset.orderId);
    } else if (action === 'admin-adjust-stock') {
      adminAdjustStock(trigger.dataset.productId);
    } else if (action === 'admin-edit-product') {
      openProductEditForm(trigger.dataset.productId);
    } else if (action === 'admin-toggle-product') {
      toggleProductAvailability(trigger.dataset.productId);
    } else if (action === 'admin-delete-product') {
      deleteProduct(trigger.dataset.productId);
    } else if (action === 'admin-restore-qris') {
      adminRestoreQRIS(trigger.dataset.qrisPayload, trigger);
    }
  });

  bindTabs(document.querySelector('.category-tabs'), { filter: true });
  bindTabs(document.querySelector('.payment-tabs'));
  document.querySelectorAll('.modal-backdrop, #cart-drawer').forEach((root) => { root.inert = true; });
  overlays();

  // Shift + Alt + A, Ctrl + Shift + A, or Alt + A opens admin login/dashboard
  document.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

    const isAKey = e.key && (e.key.toLowerCase() === 'a' || e.code === 'KeyA');
    if (isAKey && ((e.shiftKey && e.altKey) || (e.ctrlKey && e.shiftKey) || (e.altKey && e.key.toLowerCase() === 'a'))) {
      e.preventDefault();
      if (state.adminAuthenticated && hasInventoryAdminToken()) {
        openAdminDashboardModal();
      } else {
        openAdminLoginModal();
      }
    }
  });

  // Check URL query param for ?admin=1
  const params = new URLSearchParams(window.location.search);
  if (params.get('admin') === '1' || params.get('mode') === 'admin' || window.location.hash === '#admin') {
    if (state.adminAuthenticated && hasInventoryAdminToken()) {
      openAdminDashboardModal();
    } else {
      openAdminLoginModal();
    }
  }
}

let realtimeSyncBound = false;
let expiredSweepTimer = null;
export function initRealtimeSync() {
  if (!realtimeSyncBound) {
    realtimeSyncBound = true;
    const awaiting = new Set(buyerOrders().filter(o => o.status === STATUS.AWAITING).map(o => o.id));
    subscribe((change) => {
      if (change.domain === 'products') {
        renderCatalog();
        renderCategoryTabs();
        updateCartUI();
        if (state.adminAuthenticated) {
          adminModule?.syncProductCategoryOptions?.();
          adminModule?.renderAdminProductsTable?.();
        }
      } else if (change.domain === 'orders' || change.domain === 'myOrders') {
        const owned = buyerOrders();
        for (const order of owned) {
          if (order.status === STATUS.AWAITING) awaiting.add(order.id);
          else if (awaiting.delete(order.id) && isPaidStatus(order.status) && order.id !== state.activeCheckoutOrderId
            && order.payment?.method === 'qris' && !checkoutPending && !change.remote) removeOrderedItems(order);
        }
        if (cancellation && getOrder(cancellation.id)?.status !== STATUS.AWAITING) cancellation.controller.abort();
        updateCartUI();
        updateOrderTrackerDockUI();
        if (state.activeTrackerOrderId) {
          const tracked = owned.find(o => o.id === state.activeTrackerOrderId);
          if (tracked) renderOrderTracker(tracked);
          else closeOrderTrackerModal();
        }
        if (state.adminAuthenticated) {
          if (change.remote && change.type !== 'admin-inventory') {
            listInventoryOrders({ changesOnly: true }).catch(error => adminModule?.reportAdminOrderSync?.(error));
          } else {
            refreshAdminDashboard();
          }
        }
      } else if (change.domain === 'settings') {
        updateStorefrontStatus();
        renderCategoryTabs();
        updateCartUI();
        if ((change.type === 'qris' || change.type === 'cloud-sync') && state.activeCheckoutOrderId) {
          const order = getOrder(state.activeCheckoutOrderId);
          if (order && !isInventoryOrder(order)) renderCheckoutView(order);
        }
        if (state.adminAuthenticated) {
          syncProductCategoryOptions();
          refreshAdminDashboard();
        }
      } else if (change.domain === 'cart' && change.remote) {
        state.cart = getCart();
        updateCartUI();
        renderCatalog();
      }
    });
  }

  // Story 3-step interactive dossier, timeline rail, variant chips, & QRIS channel/preset selector
  const storyTabs = Array.from(document.querySelectorAll?.('.story-step-tab') || []);
  const storyRailItems = Array.from(document.querySelectorAll?.('.story-rail-item[data-story-step]') || []);
  if (storyTabs.length) {
    const tagByStep = { '1': 'Contoh produk', '2': 'Alur checkout', '3': 'Struk & QRIS' };
    const fillByStep = { '1': 0.333, '2': 0.667, '3': 1 };
    const photoTag = document.querySelector?.('.story-photo-tag');
    const railFill = document.getElementById?.('story-rail-fill');

    const applyStoryStep = (step, { focusTab = false, userInitiated = false, syncRail = true } = {}) => {
      if (!step) return;
      if (userInitiated) {
        manualStoryOverrideUntil = Date.now() + 2800;
      }
      lastAutoStoryStep = String(step);
      let activeTabBtn = null;
      storyTabs.forEach((btn) => {
        const isTarget = btn?.dataset?.storyStep === String(step);
        if (isTarget) activeTabBtn = btn;
        btn.tabIndex = isTarget ? 0 : -1;
        btn.classList?.toggle?.('active', isTarget);
        btn.setAttribute?.('aria-selected', isTarget ? 'true' : 'false');
      });
      storyRailItems.forEach((item) => {
        const isTarget = item?.dataset?.storyStep === String(step);
        item.classList?.toggle?.('is-active', isTarget);
        if (isTarget) item.setAttribute?.('aria-current', 'step');
        else item.removeAttribute?.('aria-current');
      });
      if (syncRail && railFill && fillByStep[step]) {
        if (gsapReady && !isReducedMotion() && typeof window?.gsap?.to === 'function') {
          window.gsap.to(railFill, { scaleY: fillByStep[step], duration: 0.32, ease: 'power2.out', overwrite: 'auto' });
        } else if (railFill.style) {
          railFill.style.transform = `scaleY(${fillByStep[step]})`;
        }
      }
      document.querySelectorAll?.('.story-panel')?.forEach((panel) => {
        const matches = panel.id === `story-panel-${step}`;
        panel.classList?.toggle?.('active', matches);
        if (matches) {
          panel.removeAttribute?.('hidden');
          if (gsapReady && !isReducedMotion() && typeof window?.gsap?.fromTo === 'function') {
            window.gsap.fromTo(
              panel,
              { y: 8 },
              { y: 0, opacity: 1, duration: 0.26, ease: 'power3.out', clearProps: 'transform', overwrite: 'auto' }
            );
          }
        } else {
          panel.setAttribute?.('hidden', '');
        }
      });
      if (photoTag && tagByStep[step]) {
        photoTag.textContent = tagByStep[step];
      }
      if (focusTab && activeTabBtn) activeTabBtn.focus?.();
    };
    applyStoryStepFn = applyStoryStep;

    storyTabs.forEach((btn, idx) => {
      btn.tabIndex = idx === 0 ? 0 : -1;
      btn.addEventListener?.('click', () => {
        sfx.playClick();
        applyStoryStep(btn.dataset?.storyStep, { userInitiated: true });
      });
      btn.addEventListener?.('keydown', (e) => {
        if (!['Home', 'End', 'ArrowRight', 'ArrowLeft'].includes(e.key)) return;
        e.preventDefault();
        const direction = e.key === 'ArrowRight' ? 1 : -1;
        const nextIdx = e.key === 'Home' ? 0 : e.key === 'End' ? storyTabs.length - 1
          : (idx + direction + storyTabs.length) % storyTabs.length;
        sfx.playClick();
        applyStoryStep(storyTabs[nextIdx]?.dataset?.storyStep, { focusTab: true, userInitiated: true });
      });
    });

    storyRailItems.forEach((item) => {
      item.addEventListener?.('click', () => {
        sfx.playClick();
        applyStoryStep(item.dataset?.storyStep, { userInitiated: true });
      });
    });
  }

  const storyChipsContainer = document.getElementById?.('story-panel-1-chips');
  const storyVariantNote = document.getElementById?.('story-variant-note');
  const storyPriceEl = document.getElementById?.('story-panel-1-price');
  const storyPreviewBtn = document.getElementById?.('story-panel-1-btn');
  if (storyChipsContainer) {
    storyChipsContainer.addEventListener?.('click', (e) => {
      const chip = e.target?.closest?.('.story-variant-chip[data-story-variant]');
      if (!chip) return;
      sfx.playClick();
      const featured = getProduct(featuredProductId) || getProducts().find((p) => p.id === featuredProductId) || getProducts()[0];
      selectedStoryVariant = chip.dataset?.storyVariant || featured?.variants?.[0]?.label || '';
      if (storyPreviewBtn) storyPreviewBtn.dataset.variant = selectedStoryVariant;
      storyChipsContainer.querySelectorAll?.('.story-variant-chip[data-story-variant]')?.forEach((c) => {
        const active = c === chip;
        c.classList?.toggle?.('is-active', active);
        c.setAttribute?.('aria-pressed', active ? 'true' : 'false');
      });
      const effectivePrice = unitPrice(featured, selectedStoryVariant);
      if (storyPriceEl) storyPriceEl.textContent = formatIDR(effectivePrice);
      if (storyVariantNote) {
        const stockText = featured ? ` · ${formatProductStockLabel(featured, { fallback: 'Stok aktif' })}` : '';
        storyVariantNote.textContent = `Varian dipilih: ${selectedStoryVariant} (${formatIDR(effectivePrice)})${stockText}.`;
        if (gsapReady && !isReducedMotion() && typeof window?.gsap?.fromTo === 'function') {
          window.gsap.fromTo(
            storyVariantNote,
            { y: 4 },
            { y: 0, duration: 0.22, ease: 'power2.out', clearProps: 'transform', overwrite: 'auto' }
          );
        }
      }
    });
  }

  const ritualChannelBtns = Array.from(document.querySelectorAll?.('.ritual-badge[data-pay-channel]') || []);
  if (ritualChannelBtns.length) {
    const channelNotes = {
      qris: 'Satu kode standar nasional terbaca langsung dengan nominal tepat.',
      ewallet: 'Pindai langsung lewat GoPay, OVO, DANA, atau ShopeePay tanpa ketik nominal.',
      mbanking: 'Didukung BCA mobile, Livin’ Mandiri, BRImo, dan bank QRIS lainnya.'
    };
    const noteEl = document.getElementById?.('ritual-channel-note');
    ritualChannelBtns.forEach((btn) => {
      btn.addEventListener?.('click', () => {
        sfx.playClick();
        const channel = btn.dataset?.payChannel || 'qris';
        ritualChannelBtns.forEach((item) => {
          const active = item === btn;
          item.classList?.toggle?.('is-active', active);
          item.setAttribute?.('aria-pressed', active ? 'true' : 'false');
        });
        if (noteEl && channelNotes[channel]) {
          noteEl.textContent = channelNotes[channel];
          if (gsapReady && !isReducedMotion() && typeof window?.gsap?.fromTo === 'function') {
            window.gsap.fromTo(
              noteEl,
              { y: 4 },
              { y: 0, duration: 0.24, ease: 'power2.out', clearProps: 'transform', overwrite: 'auto' }
            );
            if (document.querySelector?.('.ritual-qr-scanline')) {
              window.gsap.fromTo(
                '.ritual-qr-scanline',
                { y: 0, opacity: 0.5 },
                { y: 52, opacity: 0.9, duration: 1.05, repeat: 1, yoyo: true, ease: 'sine.inOut', overwrite: 'auto' }
              );
            }
          }
        }
      });
    });
  }

  document.querySelectorAll?.('.ritual-preset-btn[data-ritual-preset]')?.forEach((btn) => {
    btn.addEventListener?.('click', () => {
      sfx.playClick();
      ritualPreviewMode = btn.dataset?.ritualPreset || '78000';
      syncRitualLiveTicket();
    });
  });

  document.querySelectorAll?.('details.ritual-faq-item')?.forEach((detailsEl) => {
    detailsEl.addEventListener?.('toggle', () => {
      const answer = detailsEl.querySelector?.('p');
      if (detailsEl.open && answer && gsapReady && !isReducedMotion() && typeof window?.gsap?.fromTo === 'function') {
        window.gsap.fromTo(
          answer,
          { y: -6 },
          { y: 0, duration: 0.24, ease: 'power2.out', clearProps: 'transform', overwrite: 'auto' }
        );
      }
      scheduleScrollTriggerRefresh();
    });
  });

  // Sweep expired orders periodically (once)
  if (!expiredSweepTimer) {
    expiredSweepTimer = setInterval(() => {
      sweepExpiredOrders();
    }, 10000);
  }
}

let activeGsapContext = null;
let gsapReady = false;
let lastCatalogFilterKey = '';
let lastCatalogCount = -1;
let catalogVelocityTimer = null;
let catalogBatchTriggers = [];
let scrollRefreshQueued = false;
let reducedMotionQueryBound = false;
const kineticElements = new Set();

function isReducedMotion() {
  return Boolean(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
}

function scheduleScrollTriggerRefresh() {
  if (scrollRefreshQueued || typeof window === 'undefined' || typeof window.ScrollTrigger?.refresh !== 'function') return;
  scrollRefreshQueued = true;
  const run = () => {
    scrollRefreshQueued = false;
    window.ScrollTrigger?.refresh?.();
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else run();
}

function getVisibleProductCards(grid) {
  const fromGrid = grid?.querySelectorAll?.('.product-card');
  const list = fromGrid?.length ? fromGrid : document.querySelectorAll?.('.product-card');
  return list ? Array.from(list) : [];
}

function readCategoryTabRect() {
  const tabsContainer = document.querySelector?.('.category-tabs');
  const slider = document.getElementById?.('tab-active-slider');
  const activeBtn = tabsContainer?.querySelector?.('.tab-btn.active');
  if (!tabsContainer || !slider || !activeBtn) return null;
  const left = activeBtn.offsetLeft || 0;
  const width = activeBtn.offsetWidth || 0;
  return width ? { slider, left, width } : null;
}

function applyCategoryTabRect(rect, immediate = false) {
  if (!rect || !rect.slider || !rect.width) return;
  const { slider, left, width } = rect;
  if (!immediate && gsapReady && !isReducedMotion() && typeof window?.gsap?.to === 'function') {
    window.gsap.to(slider, { x: left, width, opacity: 1, duration: 0.32, ease: 'power3.out', overwrite: 'auto' });
  } else if (slider.style) {
    slider.style.width = `${width}px`;
    slider.style.transform = `translate3d(${left}px, 0, 0)`;
    slider.style.opacity = '1';
  }
}

function syncCategoryTabSlider(immediate = false, preMeasuredRect = null) {
  const rect = preMeasuredRect || readCategoryTabRect();
  applyCategoryTabRect(rect, immediate);
}

function clearCatalogBatchTriggers() {
  catalogBatchTriggers.forEach((st) => st?.kill?.());
  catalogBatchTriggers = [];
}

function bindCatalogCardBatch(gsap, ScrollTrigger, grid, skipInitial = false) {
  clearCatalogBatchTriggers();
  const cards = getVisibleProductCards(grid);
  if (!cards.length || typeof ScrollTrigger?.batch !== 'function') return;
  const alreadyVisible = new Set(skipInitial ? cards.filter(card => ScrollTrigger.isInViewport?.(card)) : []);
  const created = ScrollTrigger.batch(cards, {
    start: 'top 93%',
    end: 'bottom 7%',
    onEnter: (batch) => {
      batch = batch.filter(card => !alreadyVisible.delete(card));
      if (!batch.length) return;
      gsap.fromTo(
        batch,
        { y: 40, scale: 0.94, rotationX: 6, transformPerspective: 1100 },
        { y: 0, opacity: 1, scale: 1, rotationX: 0, duration: 0.52, stagger: 0.055, ease: 'power3.out', clearProps: 'transform', overwrite: 'auto' }
      );
    },
    onEnterBack: (batch) => {
      gsap.fromTo(
        batch,
        { y: -34, scale: 0.94, rotationX: -5, transformPerspective: 1100 },
        { y: 0, opacity: 1, scale: 1, rotationX: 0, duration: 0.5, stagger: 0.055, ease: 'power3.out', clearProps: 'transform', overwrite: 'auto' }
      );
    }
  });
  if (Array.isArray(created)) catalogBatchTriggers = created;
}

function animateCatalogCards(grid) {
  if (!gsapReady || isReducedMotion() || typeof window === 'undefined' || typeof window.gsap === 'undefined') return;
  const cards = getVisibleProductCards(grid);
  if (!cards.length) return;
  window.gsap.fromTo(
    cards,
    { y: 34, scale: 0.94, rotationX: 5, transformPerspective: 1100 },
    { y: 0, opacity: 1, scale: 1, rotationX: 0, duration: 0.48, stagger: { amount: 0.28, from: 'start' }, ease: 'power3.out', clearProps: 'transform,opacity', overwrite: 'auto' }
  );
  bindCatalogCardBatch(window.gsap, window.ScrollTrigger, grid, true);
}

function splitKineticWords(el) {
  if (!el || typeof document?.createElement !== 'function' || typeof Node === 'undefined') return [];
  if (el.dataset.kineticReady === '1') {
    return Array.from(el.querySelectorAll?.('.kt-word') || []);
  }
  const plainText = (el.textContent || '').replace(/\s+/g, ' ').trim();
  if (!plainText) return [];

  const snapshot = Array.from(el.childNodes || []).map((child) => child.cloneNode(true));
  el._kineticSnapshot = snapshot;
  el._kineticPrevAriaLabel = el.getAttribute?.('aria-label') ?? null;

  // Use aria-label only on nameable heading/interactive elements; generic divs/spans use .sr-only text
  const tagName = String(el.tagName || '').toUpperCase();
  const explicitRole = String(el.getAttribute?.('role') || '').trim();
  const allowsAriaLabel = /^H[1-6]$/.test(tagName) || tagName === 'A' || tagName === 'BUTTON' || Boolean(explicitRole);
  if (allowsAriaLabel) {
    el.setAttribute?.('aria-label', plainText);
  } else {
    el.removeAttribute?.('aria-label');
  }

  const transformNode = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const frag = [];
      const parts = String(node.textContent || '').split(/(\s+)/);
      for (const part of parts) {
        if (!part) continue;
        if (/^\s+$/.test(part)) {
          frag.push(document.createTextNode(part));
        } else {
          const clip = document.createElement('span');
          clip.className = 'kt-clip';
          clip.setAttribute('aria-hidden', 'true');
          const word = document.createElement('span');
          word.className = 'kt-word';
          word.textContent = part;
          clip.appendChild(word);
          frag.push(clip);
        }
      }
      return frag;
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const clone = node.cloneNode(false);
      clone.setAttribute?.('aria-hidden', 'true');
      Array.from(node.childNodes || []).forEach((grandChild) => {
        transformNode(grandChild).forEach((out) => clone.appendChild(out));
      });
      return [clone];
    }
    return [node.cloneNode(true)];
  };

  const rebuilt = [];
  if (!allowsAriaLabel) {
    const sr = document.createElement('span');
    sr.className = 'sr-only';
    sr.textContent = plainText;
    rebuilt.push(sr);
  }
  snapshot.forEach((child) => {
    transformNode(child).forEach((out) => rebuilt.push(out));
  });
  el.replaceChildren?.(...rebuilt);
  el.dataset.kineticReady = '1';
  kineticElements.add(el);
  return Array.from(el.querySelectorAll?.('.kt-word') || []);
}

function revertAllKineticWords() {
  kineticElements.forEach((el) => {
    if (Array.isArray(el._kineticSnapshot) && typeof el.replaceChildren === 'function') {
      el.replaceChildren(...el._kineticSnapshot);
      delete el._kineticSnapshot;
    }
    if (el._kineticPrevAriaLabel === null) el.removeAttribute?.('aria-label');
    else if (el._kineticPrevAriaLabel !== undefined) el.setAttribute?.('aria-label', el._kineticPrevAriaLabel);
    delete el._kineticPrevAriaLabel;
    delete el.dataset.kineticReady;
  });
  kineticElements.clear();
}

function cleanupGsapMotion() {
  if (catalogVelocityTimer) {
    clearTimeout(catalogVelocityTimer);
    catalogVelocityTimer = null;
  }
  clearCatalogBatchTriggers();
  activeGsapContext?.revert?.();
  activeGsapContext = null;
  gsapReady = false;
  revertAllKineticWords();
  document.body?.classList?.remove?.('gsap-motion-active');
}

function animateWordReveal(gsap, selector, scrollTriggerConfig, vars = {}) {
  const el = document.querySelector?.(selector);
  if (!el) return;
  const words = splitKineticWords(el);
  if (!words.length) return;
  const isScrub = Boolean(scrollTriggerConfig && scrollTriggerConfig.scrub !== undefined && scrollTriggerConfig.scrub !== false);
  const triggerCfg = scrollTriggerConfig
    ? (isScrub
      ? scrollTriggerConfig
      : { toggleActions: 'play none play none', ...scrollTriggerConfig })
    : undefined;
  const toVars = {
    yPercent: 0,
    opacity: 1,
    rotateZ: 0,
    duration: vars.duration ?? 0.62,
    stagger: vars.stagger ?? (isScrub ? 0.045 : 0.032),
    ease: isScrub ? 'none' : (vars.ease ?? 'power3.out')
  };
  if (!isScrub) toVars.clearProps = 'transform';
  if (triggerCfg) toVars.scrollTrigger = triggerCfg;
  gsap.fromTo(
    words,
    { yPercent: isScrub ? 94 : 104, opacity: 1, rotateZ: isScrub ? 2.2 : 1.5 },
    toVars
  );
}

function setupHeroAntigravityField(gsap, ScrollTrigger, cleanups, preHeroRect = null) {
  const canvas = document.getElementById?.('hero-field-canvas');
  const hero = document.getElementById?.('hero');
  if (!canvas || !hero || typeof canvas.getContext !== 'function') return;
  if (typeof gsap.ticker?.add !== 'function' || typeof gsap.ticker?.remove !== 'function') return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  let width = 0;
  let height = 0;
  let dpr = 1;
  let active = true;
  let pointerX = -9999;
  let pointerY = -9999;
  let scrollBoost = 0;
  let scrollDirection = 1;
  let heroScrollProgress = 0;
  let lastDrawAt = 0;
  let animateUntil = performance.now() + 4000;
  const wake = () => { animateUntil = performance.now() + 1800; };

  const resize = (initialRect = null) => {
    const rect = initialRect || hero.getBoundingClientRect?.() || { width: 1200, height: 680 };
    width = Math.max(320, Math.floor(rect.width || 1200));
    height = Math.max(360, Math.floor(rect.height || 680));
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };
  resize(preHeroRect);

  const palette = [
    '45, 72, 56',    // Matcha / Forest Sage
    '163, 72, 37',   // Terracotta
    '194, 134, 62',  // Warm Ochre
    '29, 23, 19'     // Deep Espresso Ink
  ];
  const particleCount = width < 768 ? 36 : 68;
  const particles = Array.from({ length: particleCount }, (_, idx) => {
    const ringTier = idx % 4;
    const baseRadius = (Math.min(width, height) * (0.24 + ringTier * 0.14)) + ((idx * 17) % 38);
    const angle = (idx / particleCount) * Math.PI * 2 + ringTier * 0.45;
    const isCapsule = idx % 5 !== 0;
    const color = palette[idx % palette.length];
    const alpha = color === '29, 23, 19' ? 0.24 : (color === '163, 72, 37' ? 0.44 : 0.4);
    return {
      angle,
      radius: baseRadius,
      angularVel: (0.0014 + (idx % 4) * 0.00045) * (ringTier % 2 === 0 ? 1 : -1),
      ox: 0,
      oy: 0,
      vx: 0,
      vy: 0,
      len: isCapsule ? 10 + (idx % 4) * 4.5 : 3.2,
      thick: isCapsule ? 2.4 + (idx % 3) * 0.5 : 3.2,
      isCapsule,
      tiltOffset: (idx % 7) * 0.22 - 0.65,
      phase: idx * 0.55,
      color,
      strokeStyle: `rgba(${color}, ${alpha})`,
      dotStyle: `rgba(${color}, ${alpha + 0.08})`
    };
  });

  const onPointerMove = (e) => {
    wake();
    const rect = hero.getBoundingClientRect?.();
    if (!rect) return;
    pointerX = e.clientX - rect.left;
    pointerY = e.clientY - rect.top;
  };
  const onPointerLeave = () => {
    wake();
    pointerX = -9999;
    pointerY = -9999;
  };
  const onResize = () => {
    const previousSize = Math.min(width, height);
    resize(null);
    const ratio = Math.min(width, height) / previousSize;
    for (const particle of particles) particle.radius *= ratio;
    wake();
  };

  hero.addEventListener?.('pointermove', onPointerMove, { passive: true });
  hero.addEventListener?.('pointerleave', onPointerLeave);
  window.addEventListener?.('resize', onResize, { passive: true });

  ScrollTrigger?.create?.({
    trigger: hero,
    start: 'top top',
    end: 'bottom top',
    onUpdate: (self) => {
      const rawVel = self.getVelocity?.() || 0;
      wake();
      const vel = Math.abs(rawVel);
      scrollDirection = rawVel >= 0 ? 1 : -1;
      scrollBoost = Math.min(3.4, vel / 520);
      heroScrollProgress = Math.max(0, Math.min(1, self.progress ?? 0));
    }
  });

  let io = null;
  if (typeof window.IntersectionObserver === 'function') {
    io = new window.IntersectionObserver((entries) => {
      active = Boolean(entries[0]?.isIntersecting);
      if (active) wake();
    }, { threshold: 0.02 });
    io.observe(hero);
  }

  const tick = () => {
    if (!active || document.hidden) return;
    const now = performance.now();
    if (now > animateUntil && lastDrawAt) return;
    const elapsed = lastDrawAt ? now - lastDrawAt : 16.67;
    const step = elapsed > 100 ? 1 : Math.min(2, elapsed / 16.67);
    lastDrawAt = now;
    const damping = Math.pow(0.88, step);
    ctx.clearRect(0, 0, width, height);
    ctx.lineCap = 'round';
    scrollBoost *= Math.pow(0.91, step);

    const originX = width * (width < 768 ? 0.52 : 0.56);
    const originY = height * 0.48;
    const radialSpread = 1 + heroScrollProgress * 0.48 + scrollBoost * 0.05;
    const hasPointer = pointerX > -9000;

    for (let i = 0; i < particles.length; i++) {
      const p = particles[i];
      p.phase += 0.022 * step;
      p.angle += p.angularVel * (1 + scrollBoost * 1.9 * scrollDirection) * step;

      const wobble = Math.sin(p.phase) * 9;
      const r = p.radius * radialSpread + wobble;
      const anchorX = originX + Math.cos(p.angle) * r * 1.18;
      const anchorY = originY + Math.sin(p.angle) * r * 0.78;

      if (hasPointer) {
        const currX = anchorX + p.ox;
        const currY = anchorY + p.oy;
        const dx = currX - pointerX;
        const dy = currY - pointerY;
        const distSq = dx * dx + dy * dy;

        if (distSq > 4 && distSq < 175 * 175) {
          const dist = Math.sqrt(distSq);
          const force = (1 - dist / 175) * 1.65;
          p.vx += (dx / dist) * force * step;
          p.vy += (dy / dist) * force * step;

          ctx.beginPath();
          ctx.moveTo(currX, currY);
          ctx.lineTo(pointerX, pointerY);
          ctx.strokeStyle = `rgba(${p.color}, ${(1 - dist / 175) * 0.16})`;
          ctx.lineWidth = 0.85;
          ctx.stroke();
        }
      }

      if (p.vx || p.vy || p.ox || p.oy) {
        p.vx = (p.vx - p.ox * 0.032 * step) * damping;
        p.vy = (p.vy - p.oy * 0.032 * step) * damping;
        p.ox += p.vx * step;
        p.oy += p.vy * step;
        if (Math.abs(p.ox) < 0.01 && Math.abs(p.vx) < 0.01) { p.ox = 0; p.vx = 0; }
        if (Math.abs(p.oy) < 0.01 && Math.abs(p.vy) < 0.01) { p.oy = 0; p.vy = 0; }
      }

      const drawX = anchorX + p.ox;
      const drawY = anchorY + p.oy;
      if (drawX < -30 || drawX > width + 30 || drawY < -30 || drawY > height + 30) continue;

      if (p.isCapsule) {
        const tangent = p.angle + Math.PI / 2 + p.tiltOffset;
        const halfLen = p.len * 0.5;
        const hx = Math.cos(tangent) * halfLen;
        const hy = Math.sin(tangent) * halfLen;
        ctx.beginPath();
        ctx.moveTo(drawX - hx, drawY - hy);
        ctx.lineTo(drawX + hx, drawY + hy);
        ctx.strokeStyle = p.strokeStyle;
        ctx.lineWidth = p.thick;
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(drawX, drawY, p.len, 0, Math.PI * 2);
        ctx.fillStyle = p.dotStyle;
        ctx.fill();
      }
    }
  };

  gsap.ticker.add(tick);
  cleanups.push(() => {
    gsap.ticker.remove(tick);
    hero.removeEventListener?.('pointermove', onPointerMove);
    hero.removeEventListener?.('pointerleave', onPointerLeave);
    window.removeEventListener?.('resize', onResize);
    io?.disconnect?.();
    ctx.clearRect(0, 0, width, height);
  });
}

function bindPointerInteractions(gsap) {
  const finePointer = Boolean(window.matchMedia?.('(hover: hover) and (pointer: fine)')?.matches);
  const cleanups = [];
  const onResizeSlider = () => syncCategoryTabSlider(true);
  window.addEventListener?.('resize', onResizeSlider, { passive: true });
  cleanups.push(() => window.removeEventListener?.('resize', onResizeSlider));

  if (!finePointer) return cleanups;

  const attachMicroTilt = (selector, maxDeg) => {
    const el = document.querySelector?.(selector);
    if (!el || typeof el.getBoundingClientRect !== 'function') return;
    gsap.set?.(el, { transformPerspective: 920 });
    const rxTo = gsap.quickTo(el, 'rotationX', { duration: 0.42, ease: 'power3.out' });
    const ryTo = gsap.quickTo(el, 'rotationY', { duration: 0.42, ease: 'power3.out' });
    const onMove = (e) => {
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const nx = (e.clientX - rect.left) / rect.width - 0.5;
      const ny = (e.clientY - rect.top) / rect.height - 0.5;
      rxTo(-ny * maxDeg);
      ryTo(nx * maxDeg);
    };
    const onLeave = () => {
      rxTo(0);
      ryTo(0);
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerleave', onLeave);
    cleanups.push(() => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerleave', onLeave);
    });
  };

  attachMicroTilt('.showcase-card', 5);
  attachMicroTilt('.story-dossier', 3.4);
  attachMicroTilt('.ritual-ticket', 2.4);

  document.querySelectorAll?.('.hero-actions .btn-primary, .cta-actions .btn-primary, .showcase-btn')?.forEach((btn) => {
    if (typeof btn.getBoundingClientRect !== 'function') return;
    const xTo = gsap.quickTo(btn, 'x', { duration: 0.34, ease: 'power3.out' });
    const yTo = gsap.quickTo(btn, 'y', { duration: 0.34, ease: 'power3.out' });
    const onMove = (e) => {
      const rect = btn.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      xTo(((e.clientX - rect.left) / rect.width - 0.5) * 9);
      yTo(((e.clientY - rect.top) / rect.height - 0.5) * 9);
    };
    const onLeave = () => {
      gsap.to(btn, { x: 0, y: 0, duration: 0.52, ease: 'elastic.out(1, 0.48)', overwrite: 'auto' });
    };
    btn.addEventListener('pointermove', onMove);
    btn.addEventListener('pointerleave', onLeave);
    cleanups.push(() => {
      btn.removeEventListener('pointermove', onMove);
      btn.removeEventListener('pointerleave', onLeave);
    });
  });

  return cleanups;
}

function setupGlobalScrollChrome(gsap, ScrollTrigger) {
  const progressBar = document.getElementById('scroll-progress-bar');
  if (progressBar) {
    gsap.to(progressBar, {
      scaleX: 1,
      ease: 'none',
      scrollTrigger: {
        trigger: document.documentElement,
        start: 'top top',
        end: 'bottom bottom',
        scrub: true
      }
    });
  }

  const header = document.getElementById('site-header');
  if (header) {
    ScrollTrigger.create({
      start: 28,
      end: 'max',
      onUpdate: (self) => header.classList?.toggle?.('is-scrolled', (self.scroll?.() || 0) > 28)
    });
  }

  const navLinks = Array.from(document.querySelectorAll?.('.nav-links .nav-link') || []);
  if (navLinks.length) {
    const syncNav = (id) => {
      navLinks.forEach((link) => link.classList?.toggle?.('active', link.getAttribute?.('href') === `#${id}`));
    };
    ['katalog', 'filosofi', 'pembayaran-info'].forEach((sectionId) => {
      const targetEl = document.getElementById(sectionId);
      if (!targetEl) return;
      ScrollTrigger.create({
        trigger: `#${sectionId}`,
        start: 'top 42%',
        end: 'bottom 42%',
        onToggle: (self) => {
          if (self.isActive) syncNav(sectionId);
        }
      });
    });
  }
}

function setupHeroChoreography(gsap, isDesktop, enter) {
  const headlineWords = splitKineticWords(document.querySelector?.('.hero-headline'));
  const descEl = document.querySelector?.('.hero-description');

  const entrance = gsap.timeline({ defaults: { ease: 'power3.out' } });
  if (headlineWords.length) {
    entrance.fromTo(
      headlineWords,
      { yPercent: 108, opacity: 1, rotateZ: 2.2 },
      { yPercent: 0, opacity: 1, rotateZ: 0, duration: 0.72, stagger: 0.036, clearProps: 'transform' }
    );
  } else {
    entrance.from('.hero-headline', { y: 28, duration: 0.65, clearProps: 'transform' });
  }
  if (descEl) {
    entrance.fromTo(descEl, { y: 20 }, { y: 0, opacity: 1, duration: 0.48, clearProps: 'transform' }, '-=0.45');
  }
  const hasSel = (sel) => Boolean(document.querySelector?.(sel));
  if (hasSel('.hero-actions')) {
    entrance.fromTo('.hero-actions', { y: 22, scale: 0.96 }, { y: 0, scale: 1, opacity: 1, duration: 0.46, clearProps: 'transform' }, '-=0.38');
  }
  if (hasSel('.hero-visual')) {
    entrance.fromTo('.hero-visual', { y: 44, scale: 0.93, rotationX: isDesktop ? 5 : 0, transformPerspective: 1100 }, { y: 0, scale: 1, rotationX: 0, opacity: 1, duration: 0.72, clearProps: 'transform' }, '-=0.54');
  }

  if (!enter) entrance.progress?.(1);
  if (hasSel('.hero-section')) {
    const heroScroll = gsap.timeline({
      scrollTrigger: {
        trigger: '.hero-section',
        start: 'top top',
        end: 'bottom top',
        scrub: 0.65,
        invalidateOnRefresh: true
      }
    });
    if (hasSel('.hero-editorial')) heroScroll.to('.hero-editorial', { y: isDesktop ? -68 : -24, ease: 'none' }, 0);
    if (hasSel('.hero-actions')) heroScroll.to('.hero-actions', { y: isDesktop ? 22 : 8, ease: 'none' }, 0);
    if (isDesktop) {
      if (hasSel('.hero-visual')) heroScroll.to('.hero-visual', { y: -96, scale: 0.92, rotationX: 4, rotationY: -5, transformPerspective: 1100, ease: 'none' }, 0);
      if (hasSel('.showcase-card')) heroScroll.to('.showcase-card', { yPercent: -12, rotation: -3.6, transformPerspective: 1100, ease: 'none' }, 0);
      if (hasSel('.showcase-tag')) heroScroll.to('.showcase-tag', { y: -44, x: 14, ease: 'none' }, 0);
      if (hasSel('.showcase-img-wrap img')) heroScroll.to('.showcase-img-wrap img', { yPercent: 12, scale: 1.15, ease: 'none' }, 0);
    } else if (hasSel('.hero-visual')) {
      heroScroll.to('.hero-visual', { y: -26, scale: 0.96, ease: 'none' }, 0);
    }
  }
}

function setupCatalogChoreography(gsap, ScrollTrigger) {
  animateWordReveal(gsap, '.catalog-title', {
    trigger: '.catalog-title',
    start: 'top 95%',
    end: 'top 66%',
    scrub: 0.55
  });

  const grid = document.getElementById('product-grid');
  bindCatalogCardBatch(gsap, ScrollTrigger, grid);

  if (grid && typeof gsap.quickTo === 'function') {
    const skewGridTo = gsap.quickTo(grid, 'skewY', { duration: 0.36, ease: 'power3.out' });
    ScrollTrigger.create({
      trigger: '#product-grid',
      start: 'top bottom',
      end: 'bottom top',
      onUpdate: (self) => {
        const clamped = Math.max(-2.4, Math.min(2.4, (self.getVelocity?.() || 0) / 550));
        skewGridTo(clamped);
        if (catalogVelocityTimer) clearTimeout(catalogVelocityTimer);
        catalogVelocityTimer = setTimeout(() => skewGridTo(0), 120);
      },
      onLeave: () => skewGridTo(0),
      onLeaveBack: () => skewGridTo(0)
    });
  }
}

function setupStoryAndClosingChoreography(gsap, ScrollTrigger, isDesktop, cleanups, preMetrics = null) {
  const headerHeight = preMetrics?.headerHeight ?? Math.round(document.getElementById?.('site-header')?.getBoundingClientRect?.().height || 72);
  const pinStage = document.querySelector?.('.story-stage-pin');
  const stageHeight = preMetrics?.stageHeight ?? Math.round(pinStage?.getBoundingClientRect?.().height || 0);

  animateWordReveal(gsap, '.story-copy h2', {
    trigger: '.story-copy h2',
    start: 'top 95%',
    end: 'top 64%',
    scrub: 0.55
  });

  const hasSel = (sel) => Boolean(document.querySelector?.(sel));
  if (hasSel('.luxury-story')) {
    const storyArrival = gsap.timeline({
      scrollTrigger: {
        trigger: '.luxury-story',
        start: 'top 94%',
        end: 'top 42%',
        scrub: 0.65
      }
    });
    if (hasSel('.story-copy')) storyArrival.fromTo('.story-copy', { x: isDesktop ? -40 : 0, y: isDesktop ? 14 : 20, opacity: 1 }, { x: 0, y: 0, opacity: 1, ease: 'none' }, 0);
    if (hasSel('.story-visual')) storyArrival.fromTo('.story-visual', { x: isDesktop ? 42 : 0, y: 28, scale: 0.94, rotationY: isDesktop ? -5 : 0, transformPerspective: 1100, opacity: 1 }, { x: 0, y: 0, scale: 1, rotationY: 0, opacity: 1, ease: 'none' }, 0);
    if (hasSel('.story-metrics > div')) storyArrival.fromTo('.story-metrics > div', { y: 24, scale: 0.96, opacity: 1 }, { y: 0, scale: 1, opacity: 1, stagger: 0.08, ease: 'none' }, 0.05);
    if (hasSel('.story-rail-item')) storyArrival.fromTo('.story-rail-item', { x: isDesktop ? -22 : 0, y: 14, opacity: 1 }, { x: 0, y: 0, opacity: 1, stagger: 0.06, ease: 'none' }, 0.08);
  }

  const storyParallax = gsap.timeline({
    scrollTrigger: {
      trigger: '.luxury-story',
      start: 'top bottom',
      end: 'bottom top',
      scrub: 0.65
    }
  });
  if (document.querySelector?.('.story-photo-wrap img')) {
    storyParallax.fromTo('.story-photo-wrap img', { yPercent: -11, scale: 1.16 }, { yPercent: 11, scale: 1, ease: 'none' }, 0);
  }

  const railFill = document.getElementById?.('story-rail-fill');
  const pinTop = headerHeight + 18;
  const fitsPinnedViewport = height => Boolean(isDesktop && pinStage && window.innerWidth > 1024
    && window.innerHeight >= 540 && height > 0 && height <= window.innerHeight - pinTop - 18);

  if (typeof applyStoryStepFn === 'function') {
    const syncStoryProgress = (self) => {
      if (Date.now() < manualStoryOverrideUntil) return;
      const p = self.progress ?? 0;
      const nextStep = p < 0.36 ? '1' : p < 0.72 ? '2' : '3';
      if (nextStep !== lastAutoStoryStep) {
        applyStoryStepFn(nextStep, { syncRail: false });
      }
    };

    const createStage = canPinStoryStage => {
      const storyStageTl = gsap.timeline({
        scrollTrigger: canPinStoryStage
          ? {
            trigger: '.story-stage-pin',
            start: () => `top ${pinTop}px`,
            end: '+=680',
            pin: true,
            pinSpacing: true,
            anticipatePin: 1,
            invalidateOnRefresh: true,
            scrub: 0.5,
            onUpdate: syncStoryProgress
          }
          : {
            trigger: '.luxury-story',
            start: 'top 74%',
            end: 'bottom 32%',
            scrub: 0.5,
            onUpdate: syncStoryProgress
          }
      });

      if (railFill) {
        storyStageTl.fromTo(railFill, { scaleY: 0.333 }, { scaleY: 1, ease: 'none' }, 0);
      }
      if (document.querySelector?.('.story-dossier')) {
        storyStageTl.fromTo(
          '.story-dossier',
          { rotationY: isDesktop ? -3.5 : 0, rotationX: 2, y: canPinStoryStage ? 12 : 24, transformPerspective: 1100 },
          { rotationY: isDesktop ? 3.5 : 0, rotationX: -1.8, y: canPinStoryStage ? -12 : -24, ease: 'none' },
          0
        );
      }
    };
    let pinned = fitsPinnedViewport(stageHeight);
    let stageContext = gsap.context(() => createStage(pinned));
    const checkFit = () => {
      const next = fitsPinnedViewport(pinStage?.offsetHeight);
      if (pinned === next) return;
      stageContext.revert();
      pinned = next;
      stageContext = gsap.context(() => createStage(pinned));
      scheduleScrollTriggerRefresh();
    };
    ScrollTrigger.addEventListener?.('refresh', checkFit);
    cleanups.push(() => {
      ScrollTrigger.removeEventListener?.('refresh', checkFit);
      stageContext.revert();
    });
  } else if (isDesktop && document.querySelector?.('.story-dossier')) {
    storyParallax.fromTo('.story-dossier', { y: 26, rotationY: -4, transformPerspective: 1100 }, { y: -26, rotationY: 4, ease: 'none' }, 0);
  }

  document.querySelectorAll?.('[data-count-to]')?.forEach((counterEl) => {
    const target = Number(counterEl.dataset?.countTo);
    if (!Number.isFinite(target) || target <= 0) return;
    const holder = { value: 1 };
    gsap.fromTo(
      holder,
      { value: 1 },
      {
        value: target,
        duration: 0.78,
        ease: 'power2.out',
        scrollTrigger: {
          trigger: '.story-metrics',
          start: 'top 92%',
          end: 'bottom 8%',
          toggleActions: 'play none play none'
        },
        onUpdate: () => {
          counterEl.textContent = String(Math.max(1, Math.round(holder.value)));
        }
      }
    );
    cleanups?.push?.(() => {
      counterEl.textContent = String(target);
    });
  });

  animateWordReveal(gsap, '.ritual-copy h2', {
    trigger: '.ritual-copy h2',
    start: 'top 95%',
    end: 'top 64%',
    scrub: 0.55
  });
  if (hasSel('.ritual-shell')) {
    gsap.fromTo(
      '.ritual-shell',
      { y: 42, scale: 0.93, rotationX: isDesktop ? 4 : 1.5, transformPerspective: 1100, opacity: 1 },
      {
        y: 0,
        scale: 1,
        rotationX: 0,
        opacity: 1,
        ease: 'none',
        scrollTrigger: {
          trigger: '.ritual-shell',
          start: 'top 95%',
          end: 'top 56%',
          scrub: 0.6
        }
      }
    );
  }
  if (hasSel('.ritual-ticket')) {
    gsap.fromTo(
      '.ritual-ticket',
      { y: 46, x: isDesktop ? 24 : 0, scale: 0.92, rotationY: isDesktop ? -9 : 0, rotationX: isDesktop ? 5 : 0, transformPerspective: 1100, opacity: 1 },
      {
        y: 0,
        x: 0,
        scale: 1,
        rotationY: 0,
        rotationX: 0,
        opacity: 1,
        ease: 'none',
        scrollTrigger: {
          trigger: '.ritual-shell',
          start: 'top 95%',
          end: 'top 56%',
          scrub: 0.6
        }
      }
    );
  }
  if (hasSel('.ritual-qr-scanline')) {
    gsap.fromTo(
      '.ritual-qr-scanline',
      { y: 0, opacity: 0.55 },
      {
        y: 52,
        opacity: 0.95,
        duration: 1.25,
        repeat: 1,
        yoyo: true,
        ease: 'sine.inOut',
        scrollTrigger: {
          trigger: '.ritual-shell',
          start: 'top 92%',
          end: 'bottom 8%',
          toggleActions: 'restart pause restart pause'
        }
      }
    );
  }
  if (hasSel('.ritual-badge')) {
    gsap.fromTo(
      '.ritual-badge',
      { y: 28, scale: 0.9, rotationZ: -2.5, opacity: 1 },
      {
        y: 0,
        scale: 1,
        rotationZ: 0,
        opacity: 1,
        stagger: 0.08,
        ease: 'none',
        scrollTrigger: {
          trigger: '.ritual-shell',
          start: 'top 94%',
          end: 'top 62%',
          scrub: 0.55
        }
      }
    );
  }

  if (hasSel('.cta-shell')) {
    gsap.fromTo(
      '.cta-shell',
      { scale: 0.89, y: 48, rotationX: isDesktop ? 5 : 2, transformPerspective: 1100, opacity: 1 },
      {
        scale: 1,
        y: 0,
        rotationX: 0,
        opacity: 1,
        ease: 'none',
        scrollTrigger: {
          trigger: '.cta-shell',
          start: 'top 96%',
          end: 'top 58%',
          scrub: 0.6
        }
      }
    );
  }
  animateWordReveal(gsap, '.cta-copy h2', {
    trigger: '.cta-copy h2',
    start: 'top 95%',
    end: 'top 66%',
    scrub: 0.55
  });
  if (hasSel('.cta-actions')) {
    gsap.fromTo(
      '.cta-actions',
      { y: 36, scale: 0.95, opacity: 1 },
      {
        y: 0,
        scale: 1,
        opacity: 1,
        ease: 'none',
        scrollTrigger: {
          trigger: '.cta-shell',
          start: 'top 95%',
          end: 'top 60%',
          scrub: 0.55
        }
      }
    );
  }

  animateWordReveal(gsap, '.footer-brand', {
    trigger: '.site-footer',
    start: 'top 98%',
    end: 'bottom bottom',
    scrub: 0.45
  });
  const footerTargets = ['.footer-brand-col', '.footer-nav-col', '.footer-bottom'].filter(hasSel);
  if (footerTargets.length && hasSel('.site-footer')) {
    gsap.fromTo(
      footerTargets,
      { y: 42, scale: 0.96, opacity: 1 },
      {
        y: 0,
        scale: 1,
        opacity: 1,
        stagger: 0.08,
        ease: 'none',
        scrollTrigger: {
          trigger: '.site-footer',
          start: 'top 98%',
          end: 'bottom bottom',
          scrub: 0.45
        }
      }
    );
  }

  void ScrollTrigger;
}

export function initGSAPAnimations() {
  cleanupGsapMotion();
  if (typeof window === 'undefined' || typeof window.gsap === 'undefined') return;
  const gsap = window.gsap;
  const reducedQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  if (!reducedMotionQueryBound && reducedQuery?.addEventListener) {
    reducedMotionQueryBound = true;
    reducedQuery.addEventListener('change', () => initGSAPAnimations());
  }
  if (reducedQuery?.matches) {
    syncCategoryTabSlider(true);
    return;
  }
  if (typeof window.ScrollTrigger === 'undefined') return;

  const ScrollTrigger = window.ScrollTrigger;
  gsap.registerPlugin(ScrollTrigger);
  ScrollTrigger.config?.({ ignoreMobileResize: true });
  gsapReady = true;
  lastCatalogFilterKey = `${state.activeCategory}|${state.sortBy}|${state.searchQuery}`;

  // Batch layout reads BEFORE adding gsap-motion-active or mutating DOM (prevents forced reflow)
  const preTabRect = readCategoryTabRect();
  const heroEl = document.getElementById?.('hero');
  const preHeroRect = heroEl?.getBoundingClientRect?.() || null;
  let preMetrics = {
    headerHeight: Math.round(document.getElementById?.('site-header')?.getBoundingClientRect?.().height || 72),
    stageHeight: Math.round(document.querySelector?.('.story-stage-pin')?.getBoundingClientRect?.().height || 0)
  };

  document.body?.classList?.add?.('gsap-motion-active');
  syncCategoryTabSlider(true, preTabRect);

  activeGsapContext = gsap.context(() => {
    const mm = typeof gsap.matchMedia === 'function' ? gsap.matchMedia() : null;
    setupGlobalScrollChrome(gsap, ScrollTrigger);
    setupCatalogChoreography(gsap, ScrollTrigger);
    const cleanups = bindPointerInteractions(gsap);
    setupHeroAntigravityField(gsap, ScrollTrigger, cleanups, preHeroRect);

    const runResponsiveSections = (isDesktop) => {
      const metrics = preMetrics;
      preMetrics = null;
      const sectionCleanups = [];
      setupHeroChoreography(gsap, isDesktop, Boolean(metrics));
      setupStoryAndClosingChoreography(gsap, ScrollTrigger, isDesktop, sectionCleanups, metrics);
      scheduleScrollTriggerRefresh();
      return () => sectionCleanups.forEach(fn => fn());
    };

    if (mm) {
      mm.add('(min-width: 1025px)', () => runResponsiveSections(true));
      mm.add('(min-width: 769px) and (max-width: 1024px)', () => runResponsiveSections(true));
      mm.add('(max-width: 768px)', () => runResponsiveSections(false));
    } else {
      const isDesktop = Boolean(window.matchMedia?.('(min-width: 769px)')?.matches);
      cleanups.push(runResponsiveSections(isDesktop));
    }

    const onWindowLoad = () => {
      if (gsapReady) scheduleScrollTriggerRefresh();
    };
    window.addEventListener?.('load', onWindowLoad);
    cleanups.push(() => window.removeEventListener?.('load', onWindowLoad));

    if (typeof document !== 'undefined' && document.fonts?.ready?.then) {
      document.fonts.ready.then(() => {
        if (gsapReady) scheduleScrollTriggerRefresh();
      });
    }

    return () => cleanups.forEach((fn) => fn());
  });
}

function initApp() {
  updateStorefrontStatus();
  renderCategoryTabs();
  renderCatalog();
  updateCartUI();
  updateOrderTrackerDockUI();
  initEventBindings();
  initRealtimeSync();
  const interactive = typeof MutationObserver === 'function' && document.getElementById('admin-operations');
  if (interactive) {
    const host = { state,renderCatalog,updateCartUI,openCartDrawer,showToast,openOrderTrackerModal,openQuickView,addToCart,openReceipt,overlays,showDialog,switchAdminSection };
    initBuyer(host);
    initOffers(host);
    initOperations(host);
    initIntelligence(host);
  }
  if (typeof window !== 'undefined') {
    if (window.location?.hash === '#privasi') toggleFooterPrivacy(true);
    window.addEventListener?.('hashchange', () => {
      if (window.location?.hash === '#privasi') toggleFooterPrivacy(true);
    });
  }
  const isModalVisible = (id) => {
    const el = document.getElementById(id);
    return Boolean(el && !el.inert && el.classList?.contains?.('open'));
  };
  let pollTick = 0;
  const syncStockAndOrders = async () => {
    const admin = state.adminAuthenticated && hasInventoryAdminToken();
    try {
      const synced = await syncInventory({
        watchedOrderId: state.activeOrderStopWatch ? state.activeCheckoutOrderId : null
      });
      if (admin && synced) adminModule?.reportAdminOrderSync?.();
      return synced;
    } catch (error) {
      if (admin) adminModule?.reportAdminOrderSync?.(error);
    }
  };
  if (interactive) initLive(state,syncStockAndOrders,refreshHistory);
  syncStockAndOrders();
  setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    pollTick++;
    const dashboard = state.adminAuthenticated && isModalVisible('admin-dashboard-modal-backdrop');
    const tracking = isModalVisible('order-tracker-modal-backdrop');
    if ((dashboard && (!streaming('admin') || pollTick % 3 === 0)) || (tracking && !streaming(state.activeTrackerOrderId)) || pollTick % 6 === 0 || (pollTick % 2 === 0 && !state.activeOrderStopWatch
      && getOrders().some(o => o.status === STATUS.AWAITING && o.payment?.method === 'qris'))) {
      syncStockAndOrders();
    }
    if (dashboard && state.activeAdminSection === 'intelligence' && !streaming('admin') && pollTick % 6 === 0) refreshHistory();
    if (dashboard && state.activeAdminSection === 'payments' && pollTick % 4 === 0) {
      adminModule?.checkWebhookStatus({ background: true });
    }
  }, 1000);
  let cloudTick = 0;
  const syncCloudState = ({ inventory = false, orders = false } = {}) => {
    if (inventory) syncStockAndOrders();
    syncSettingsWithCloud().catch(() => { });
    if (orders && state.adminRole !== 'cashier' && hasInventoryAdminToken()) {
      syncOrdersWithCloud().catch(() => { });
    }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener?.('visibilitychange', () => {
      if (document.visibilityState === 'visible') syncCloudState({ inventory: true, orders: true });
    });
  }

  // Initial sync and foreground settings sync; legacy orders sync on startup/focus/12s when admin is active
  syncCloudState({ orders: true });
  if (typeof window !== 'undefined') {
    setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      cloudTick++;
      syncCloudState({ orders: cloudTick % 3 === 0 });
    }, 4000);
    window.addEventListener('focus', () => syncCloudState({ inventory: true, orders: true }));
    window.addEventListener('online', () => syncCloudState({ inventory: true, orders: true }));
  }

  if (typeof window !== 'undefined' && typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      initGSAPAnimations();
    });
  }

  // Register service worker if available with instant update check
  const serviceWorker = globalThis.navigator?.serviceWorker;
  if (serviceWorker?.register) {
    serviceWorker.register('./sw.js').then((registration) => {
      registration.update().catch(() => { });
    }).catch(() => { });
  }
}

if (typeof window !== 'undefined') {
  window.addToCart = addToCart;
  window.updateQuantity = updateQuantity;
  window.promptNote = promptNote;
  window.openCartDrawer = openCartDrawer;
  window.closeCartDrawer = closeCartDrawer;
  window.openCheckoutModal = openCheckoutModal;
  window.closeCheckoutModal = closeCheckoutModal;
  window.applyVoucher = applyVoucher;
  window.closeReceiptModal = closeReceiptModal;
  window.openQuickView = openQuickView;
  window.closeQuickView = closeQuickView;
  window.selectVariantOption = selectVariantOption;
  window.addQuickViewToCart = addQuickViewToCart;
  window.openOrderTrackerModal = openOrderTrackerModal;
  window.closeOrderTrackerModal = closeOrderTrackerModal;
  window.clearActiveOrder = clearActiveOrder;
  window.openMerchantConfigModal = openMerchantConfigModal;
  window.switchQRISDisplayMode = switchQRISDisplayMode;
  window.downloadQRISImage = downloadQRISImage;
  window.toggleCustomCategoryInput = toggleCustomCategoryInput;
  window.addCustomProductCategory = addCustomProductCategory;
  window.renderCategoryTabs = renderCategoryTabs;
  window.checkoutViaWhatsApp = checkoutViaWhatsApp;
  window.sendOrderToWhatsApp = sendOrderToWhatsApp;
  window.shareReceiptWhatsApp = shareReceiptWhatsApp;
  window.printThermalReceipt = printThermalReceipt;
  window.openAdminLoginModal = openAdminLoginModal;
  window.closeAdminLoginModal = closeAdminLoginModal;
  window.submitAdminLogin = submitAdminLogin;
  window.logoutAdminSession = logoutAdminSession;
  window.openAdminDashboardModal = openAdminDashboardModal;
  window.closeAdminDashboardModal = closeAdminDashboardModal;
  window.switchAdminSection = switchAdminSection;
  window.toggleAddProductForm = toggleAddProductForm;
  window.openProductEditForm = openProductEditForm;
  window.submitNewProduct = submitNewProduct;
  window.toggleProductAvailability = toggleProductAvailability;
  window.deleteProduct = deleteProduct;
  window.resetProductsToDefault = resetProductsToDefault;
  window.adminAdvanceOrderStatus = adminAdvanceOrderStatus;
  window.adminConfirmPayment = adminConfirmPayment;
  window.adminCancelOrder = adminCancelOrder;
  window.saveAdminStorefrontSetting = saveAdminStorefrontSetting;
  window.exportOrdersCSV = exportOrdersCSV;
  window.requestNotificationPermission = requestNotificationPermission;
  window.testNotificationSound = testNotificationSound;
  window.selectShippingMethod = selectShippingMethod;
  window.updateCustomerInfo = updateCustomerInfo;
  window.switchMobileTab = switchMobileTab;
  window.focusMobileSearch = focusMobileSearch;
  window.toggleFooterPrivacy = toggleFooterPrivacy;
  window.adminApplyCustomQRIS = adminApplyCustomQRIS;
  window.adminRestoreQRIS = adminRestoreQRIS;
  window.adminResetQRISDefault = adminResetQRISDefault;
  window.restartExpiredOrder = restartExpiredOrder;
  window.triggerQRISUpload = triggerQRISUpload;
  window.handleQRISDragOver = handleQRISDragOver;
  window.handleQRISDragLeave = handleQRISDragLeave;
  window.handleQRISDrop = handleQRISDrop;
  window.handleQRISImageUpload = handleQRISImageUpload;
  window.processQRISFile = processQRISFile;
  window.toggleUniqueCodeSetting = toggleUniqueCodeSetting;
  window.dismissAdminAlert = dismissAdminAlert;
  window.openOrdersFromAlert = openOrdersFromAlert;
  window.checkWebhookStatus = checkWebhookStatus;
  window.retryAdminOrdersSync = retryAdminOrdersSync;
  window.syncFeaturedShowcase = syncFeaturedShowcase;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
  } else {
    initApp();
  }
}
