import { beginLoading } from './core/loading.js';
import {
  normalizeCategorySlug,
  getAllCategories,
  setCustomCategories,
  getCategoryLabel
} from './core/catalog.js';
import { isPurchasable, productRequiresShipping } from './core/cart.js';
import {
  STATUS,
  statusLabel,
  statusTone,
  isPaidStatus,
  isOpenStatus
} from './core/orders.js';
import { formatIDR, formatDateTime, escapeHTML } from './core/format.js';
import {
  validateQRIS,
  describeQRIS,
  renderQRCodeSVG,
  scanQRISFromImageFile,
  DEMO_STATIC_QRIS
} from './qris.js';
import {
  getProducts,
  getCatalogProducts,
  getAdminOrders,
  publishProducts,
  getInventoryStock,
  getProduct,
  getSettings,
  replaceQRIS,
  saveSharedSettings
} from './core/store.js';
import {
  confirmPayment,
  cancelOrderById,
  advancePaymentOrder
} from './core/payments.js';
import {
  listInventoryOrders,
  setInventoryAdminToken,
  hasInventoryAdminToken,
  refreshInventoryStock,
  adjustInventoryStock,
  formatInventoryError
} from './core/inventory.js';
import { getAdminSessionVersion, inventoryAdminHeaders, onAdminLogout } from './core/auth.js';

import { streaming } from './core/live.js';
import { markSeen } from './core/intelligence.js';

let host = null;
let logoutHookBound = false;

export function bindAdminHost(nextHost) {
  host = nextHost;
  if (!logoutHookBound) {
    logoutHookBound = true;
    onAdminLogout(() => {
      handleAdminSessionExpired();
    });
  }
  const newProdCatSelect = document.getElementById?.('new-prod-category');
  const newProdShipCheckbox = document.getElementById?.('new-prod-requires-shipping');
  if (newProdCatSelect && newProdShipCheckbox && !newProdCatSelect._catShippingBound) {
    newProdCatSelect._catShippingBound = true;
    newProdCatSelect.addEventListener?.('change', () => {
      if (!host?.state?.editingProductId) {
        newProdShipCheckbox.checked = newProdCatSelect.value !== 'digital';
      }
    });
  }
  syncProductCategoryOptions();
}

export async function submitAdminLogin(event) {
  if (event && event.preventDefault) event.preventDefault();
  const passwordEl = document.getElementById('admin-login-password');
  const errorEl = document.getElementById('admin-login-error');
  const password = (passwordEl && passwordEl.value || '').trim();

  if (passwordEl) passwordEl.value = '';
  const finish = beginLoading(document.getElementById('admin-login-form'));
  setInventoryAdminToken(password);
  try {
    await listInventoryOrders();
  } catch (error) {
    host.state.adminAuthenticated = false;
    setInventoryAdminToken('');
    if (errorEl) { errorEl.textContent = error.message; errorEl.style.display = 'block'; }
    host.showToast('Akses backend belum terverifikasi. Periksa token dan koneksi.');
    return;
  } finally { finish(); }
  if (errorEl) errorEl.style.display = 'none';
  host.state.adminAuthenticated = true;
  host.state.adminRole = password.startsWith('kasir_') ? 'cashier' : 'owner';
  host.closeAdminLoginModal();
  openAdminDashboardModal();
  host.sfx.playSuccess();
  host.showToast('Akses admin aktif. Dashboard toko terbuka.');
}

function handleAdminSessionExpired() {
  if (!host) return;
  webhookRequest?.abort();
  webhookRequest = null;
  adminWebhookStatus = { configured: null, recentEvents: [] };
  renderWebhookStatusBadge();
  const wasAuthenticated = host.state.adminAuthenticated;
  host.state.adminAuthenticated = false;
  adminBaselineCaptured = false;
  knownAdminOrderStates.clear();
  recentAlertOrderIds.clear();
  dismissAdminAlert();
  if (!wasAuthenticated) return;
  closeAdminDashboardModal();
  host.showToast('Sesi admin berakhir atau tidak sah. Silakan login kembali.');
}

export function logoutAdminSession() {
  host.state.adminAuthenticated = false;
  adminBaselineCaptured = false;
  knownAdminOrderStates.clear();
  recentAlertOrderIds.clear();
  dismissAdminAlert();
  setInventoryAdminToken('');
  try { localStorage.removeItem(host.STORAGE_KEY_ADMIN_SESSION); } catch { }
  closeAdminDashboardModal();
  host.openAdminLoginModal();
  host.showToast('Sesi admin ditutup.');
}

let adminOrdersSyncState = 'idle';

function setAdminOrdersError(message = '') {
  const banner = document.getElementById('admin-orders-error-banner');
  if (!banner) return;
  if (!message) {
    banner.hidden = true;
    banner.innerHTML = '';
    return;
  }
  banner.hidden = false;
  banner.innerHTML = `
    <div>
      <strong>Gagal menyinkronkan pesanan server:</strong>
      <span>${escapeHTML(message)}</span>
    </div>
    <button type="button" class="btn-secondary btn-admin-sm" data-action="retryAdminOrdersSync">Coba Lagi</button>
  `;
}

export function reportAdminOrderSync(error = null) {
  if (!host.state.adminAuthenticated || adminOrdersSyncState === 'loading') return;
  if (error) {
    if (adminOrdersSyncState === 'error') return;
    adminOrdersSyncState = 'error';
    setAdminOrdersError(formatInventoryError(error));
  } else {
    if (adminOrdersSyncState !== 'error') return;
    adminOrdersSyncState = 'ready';
    setAdminOrdersError('');
  }
  refreshAdminDashboard();
}

export async function retryAdminOrdersSync() {
  adminOrdersSyncState = 'loading';
  const syncStatus = document.getElementById('admin-live-sync');
  if (syncStatus) syncStatus.textContent = 'Menyinkronkan ulang pesanan server...';
  setAdminOrdersError('');
  try {
    await listInventoryOrders();
    adminOrdersSyncState = 'ready';
    refreshAdminDashboard();
  } catch (error) {
    adminOrdersSyncState = 'error';
    if (syncStatus) syncStatus.textContent = 'Gagal sinkronisasi server · data lokal ditampilkan';
    setAdminOrdersError(formatInventoryError(error));
  }
}

export function openAdminDashboardModal() {
  if (!host.state.adminAuthenticated || !hasInventoryAdminToken()) {
    host.openAdminLoginModal();
    return;
  }
  host.state.adminAuthenticated = true;
  host.sfx.playClick();

  const modal = document.getElementById('admin-dashboard-modal-backdrop');
  if (modal) {
    host.overlays().open(modal, closeAdminDashboardModal);
    switchAdminSection(host.state.adminRole === 'cashier' ? 'operations' : 'overview');
    adminOrdersSyncState = 'loading';
    setAdminOrdersError('');
    refreshAdminDashboard();
    listInventoryOrders({ changesOnly: true })
      .then(() => {
        adminOrdersSyncState = 'ready';
        setAdminOrdersError('');
        refreshAdminDashboard();
      })
      .catch((error) => {
        adminOrdersSyncState = 'error';
        const syncStatus = document.getElementById('admin-live-sync');
        if (syncStatus) syncStatus.textContent = 'Gagal sinkronisasi server · data lokal ditampilkan';
        setAdminOrdersError(formatInventoryError(error));
      });
    checkWebhookStatus().catch(() => { });
  }
}

export function closeAdminDashboardModal() {
  const modal = document.getElementById('admin-dashboard-modal-backdrop');
  host.overlays().close(modal);
}

export function switchAdminSection(sectionName, invoice) {
  const cashier = host.state.adminRole === 'cashier';
  if (cashier && !['operations','orders'].includes(sectionName)) sectionName = 'operations';
  const changed = host.state.activeAdminSection !== sectionName;
  host.state.activeAdminSection = sectionName;
  document.querySelectorAll('.admin-section-nav-item').forEach((btn) => {
    btn.hidden = cashier && !['operations','orders'].includes(btn.dataset.adminSection);
    const active = btn.dataset.adminSection === sectionName;
    btn.classList.toggle('active', active);
    if (active) {
      btn.setAttribute?.('aria-current', 'page');
      btn.scrollIntoView?.({inline:'nearest',block:'nearest'});
    } else btn.removeAttribute?.('aria-current');
  });
  document.querySelectorAll('.admin-section-view').forEach((sec) => {
    sec.hidden = sec.id !== `admin-section-${sectionName}`;
  });
  if (sectionName === 'payments') {
    checkWebhookStatus().catch(() => { });
  }
  refreshAdminDashboard();
  const body = document.querySelector?.('.admin-workspace-main > .admin-body');
  if (changed && body) body.scrollTop = 0;
  if (sectionName === 'orders' && invoice) {
    const row = Array.from(document.querySelectorAll('[data-admin-row]')).find(el => el.dataset.adminRow === invoice);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }
}

const knownAdminOrderStates = new Map();
const recentAlertOrderIds = new Set();
let adminBaselineCaptured = false;
let adminWebhookStatus = { configured: null, endpoint: '/api/qris-webhook', recentEvents: [] };
let webhookRequest = null;

function describeWebhookEvent(ev) {
  const time = ev?.at ? new Date(ev.at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '-';
  const timeStr = Number.isSafeInteger(ev?.durationMs) ? `${time} · Proses server ${ev.durationMs} ms` : time;
  const amt = ev?.amount ? `Rp ${Number(ev.amount).toLocaleString('id-ID')}` : '';
  if (ev?.status === 200 || ev?.code === 'CONFIRMED') {
    return `${timeStr} · OK (Lunas): ${escapeHTML(ev.invoice || ev.orderId || '')} ${amt}`.trim();
  }
  if (ev?.code === 'UNAUTHORIZED') {
    return `${timeStr} · Gagal 401: Header X-Webhook-Secret / Bearer di HP tidak cocok dengan QRIS_WEBHOOK_SECRET Vercel.`;
  }
  if (ev?.code === 'INVALID_REQUEST') {
    return `${timeStr} · Gagal 400. Periksa format pesan, ID pesanan, invoice, dan referensi transaksi.`;
  }
  if (ev?.code === 'AMOUNT_NOT_FOUND') {
    return `${timeStr} · Gagal 400. Periksa nominal dan status pembayaran di notifikasi (${escapeHTML(ev.snippet || '-')}).`;
  }
  if (ev?.code === 'ORDER_NOT_FOUND') {
    return `${timeStr} · 404: Nominal terbaca ${amt || '-'}, tetapi tidak ada pesanan QRIS aktif dengan nominal tepat itu.`;
  }
  if (ev?.code === 'AMBIGUOUS_AMOUNT') {
    return `${timeStr} · 409: Ada lebih dari 1 pesanan dengan nominal ${amt}. Aktifkan Kode Unik 3 digit.`;
  }
  return `${timeStr} · HTTP ${ev?.status || '?'} (${escapeHTML(ev?.code || 'ERR')}) ${amt}`;
}

function renderWebhookStatusBadge() {
  const badge = document.getElementById('admin-webhook-status-badge');
  if (badge) {
    if (adminWebhookStatus.error) {
      badge.className = 'status-badge-step pending';
      badge.textContent = 'Log belum diperbarui. Periksa koneksi atau coba lagi.';
    } else if (adminWebhookStatus.configured === true) {
      badge.className = 'status-badge-step done';
      badge.textContent = 'Kunci webhook terpasang';
    } else if (adminWebhookStatus.configured === false) {
      badge.className = 'status-badge-step pending';
      badge.textContent = 'Belum terpasang (isi QRIS_WEBHOOK_SECRET di server)';
    } else {
      badge.className = 'status-badge-step muted';
      badge.textContent = 'Memeriksa status webhook server...';
    }
  }
  const overviewWebhook = document.getElementById('admin-overview-webhook');
  if (overviewWebhook) {
    if (adminWebhookStatus.error) {
      overviewWebhook.textContent = 'Log tidak tersedia. Coba lagi di Pembayaran.';
    } else if (adminWebhookStatus.configured === true) {
      overviewWebhook.textContent = 'Kunci webhook terpasang';
    } else if (adminWebhookStatus.configured === false) {
      overviewWebhook.textContent = 'Konfirmasi manual / pasang QRIS_WEBHOOK_SECRET';
    } else {
      overviewWebhook.textContent = 'Memeriksa status webhook server...';
    }
  }
  const logBox = document.getElementById('admin-webhook-activity-list');
  if (logBox) {
    const events = Array.isArray(adminWebhookStatus.recentEvents) ? adminWebhookStatus.recentEvents : [];
    if (events.length === 0) {
      logBox.textContent = adminWebhookStatus.error ? 'Log tidak tersedia.'
        : adminWebhookStatus.configured === null ? 'Memuat log pembayaran...' : 'Belum ada notifikasi yang tercatat di log.';
    } else {
      logBox.innerHTML = `<strong style="display:block; margin-bottom:4px; color:var(--ink-primary);">Log webhook (${Math.min(5, events.length)} terbaru)</strong>`
        + events.slice(0, 5).map((ev) => {
          const isOk = ev.status === 200 || ev.code === 'CONFIRMED';
          return `<div style="padding:2px 0; color:${isOk ? 'var(--status-success)' : 'var(--status-danger, #B91C1C)'};">${describeWebhookEvent(ev)}</div>`;
        }).join('');
    }
  }
}

export async function checkWebhookStatus({ manual = false, background = false } = {}) {
  if (host?.state.adminRole === 'cashier' || !hasInventoryAdminToken() || typeof fetch !== 'function' || (background && webhookRequest)) return adminWebhookStatus;
  const session = getAdminSessionVersion();
  webhookRequest?.abort();
  const controller = new AbortController();
  webhookRequest = controller;
  const finish = !background || adminWebhookStatus.configured === null
    ? beginLoading(document.getElementById('admin-webhook-activity-list'), adminWebhookStatus.recentEvents?.length ? 'line' : 'rows')
    : null;
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch('/api/qris-webhook', {
      cache: 'no-store',
      signal: controller.signal,
      headers: inventoryAdminHeaders()
    });
    if (!res.ok) throw new Error('WEBHOOK_LOG_UNAVAILABLE');
    const data = await res.json();
    if (webhookRequest !== controller || session !== getAdminSessionVersion()) return adminWebhookStatus;
    if (!Array.isArray(data?.recentEvents)) throw new Error('WEBHOOK_LOG_UNAVAILABLE');
    adminWebhookStatus = {
      configured: Boolean(data?.configured),
      endpoint: data?.endpoint || '/api/qris-webhook',
      recentEvents: data.recentEvents
    };
    renderWebhookStatusBadge();
    if (manual) host.showToast('Log webhook server diperbarui.');
  } catch {
    if (webhookRequest !== controller || session !== getAdminSessionVersion()) return adminWebhookStatus;
    adminWebhookStatus.error = true;
    renderWebhookStatusBadge();
    if (manual) host.showToast('Log webhook gagal dimuat. Periksa koneksi dan coba lagi.');
  } finally {
    clearTimeout(timeout);
    finish?.();
    if (webhookRequest === controller) webhookRequest = null;
  }
  return adminWebhookStatus;
}

export async function toggleUniqueCodeSetting(enabled) {
  const toggleEl = document.getElementById('admin-unique-code-toggle');
  if (toggleEl) toggleEl.disabled = true;
  try {
    await saveSharedSettings((s) => ({
      ...s,
      qris: { ...s.qris, uniqueCodeEnabled: Boolean(enabled) }
    }), { type: 'qris' });
    renderAdminPaymentsSection({ force: true });
    host.showToast(enabled
      ? 'Kode unik 3 digit diaktifkan untuk checkout QRIS.'
      : 'Kode unik checkout QRIS dinonaktifkan.');
  } catch (error) {
    if (toggleEl) toggleEl.checked = Boolean(getSettings().qris?.uniqueCodeEnabled);
    host.showToast(error?.message || 'Gagal menyimpan pengaturan kode unik.');
  } finally {
    if (toggleEl) toggleEl.disabled = false;
  }
}

export function dismissAdminAlert() {
  recentAlertOrderIds.clear();
  const banner = document.getElementById('admin-live-alert-banner');
  if (banner) {
    banner.hidden = true;
    banner.className = 'admin-live-alert';
    banner.innerHTML = '';
  }
  renderAdminOrderTable();
}

export function openOrdersFromAlert(invoice) {
  switchAdminSection('orders', invoice);
}

function renderAdminLiveAlert(type, order, extraCount = 0) {
  const banner = document.getElementById('admin-live-alert-banner');
  if (!banner || !order) return;
  const isPaid = type === 'paid';
  const suffix = extraCount > 0 ? ` (+${extraCount} lainnya)` : '';
  const sourceLabel = order.payment?.confirmedBy === 'gopay_merchant_webhook' ? 'otomatis via GoPay Merchant' : 'terkonfirmasi';
  const title = isPaid
    ? `Pembayaran QRIS masuk (${sourceLabel})`
    : 'Pesanan baru masuk';
  banner.className = isPaid ? 'admin-live-alert is-paid' : 'admin-live-alert';
  banner.hidden = false;
  banner.innerHTML = `
    <div>
      <strong>${escapeHTML(title)}:</strong>
      <span>${escapeHTML(order.invoice)} &middot; ${escapeHTML(order.customer?.name || 'Pelanggan')} &middot; <strong>${formatIDR(order.totals?.total || 0)}</strong>${escapeHTML(suffix)}</span>
    </div>
    <div style="display:flex; gap:8px; flex-wrap:wrap;">
      <button type="button" class="btn-primary btn-admin-sm" data-action="openOrdersFromAlert" data-invoice="${escapeHTML(order.invoice)}">Lihat Pesanan</button>
      <button type="button" class="btn-secondary btn-admin-sm" data-action="dismissAdminAlert">Tutup</button>
    </div>
  `;
}

function syncAdminOrderAlerts(orders) {
  const navBadge = document.getElementById('admin-orders-nav-badge');
  const actionableCount = orders.filter((o) => [STATUS.AWAITING, STATUS.PAID, STATUS.PROCESSING].includes(o.status)).length;
  if (navBadge) {
    navBadge.textContent = String(actionableCount);
    navBadge.hidden = actionableCount === 0;
  }

  if (!host.state.adminAuthenticated) return;

  if (!adminBaselineCaptured) {
    orders.forEach((o) => knownAdminOrderStates.set(o.id, o.status));
    adminBaselineCaptured = true;
    return;
  }

  const freshOrders = [];
  const freshPaidOrders = [];
  for (const o of orders) {
    const prevStatus = knownAdminOrderStates.get(o.id);
    if ((prevStatus === undefined || prevStatus === STATUS.AWAITING) && isPaidStatus(o.status)
      && o.payment?.method === 'qris' && o.payment.confirmedBy !== 'admin') {
      freshPaidOrders.push(o);
    } else if (prevStatus === undefined) {
      if (isOpenStatus(o.status)) freshOrders.push(o);
    }
    knownAdminOrderStates.set(o.id, o.status);
  }

  if (freshPaidOrders.length > 0) {
    freshPaidOrders.forEach((o) => recentAlertOrderIds.add(o.id));
    renderAdminLiveAlert('paid', freshPaidOrders[0], freshPaidOrders.length - 1);
    host.triggerPaymentAlert(freshPaidOrders[0]);
    if (host.state.adminRole !== 'cashier' && !document.hidden && document.getElementById('admin-dashboard-modal-backdrop')?.classList?.contains?.('open')) freshPaidOrders.forEach(o=>markSeen(o.id));
    if (host.state.activeAdminSection === 'payments') checkWebhookStatus();
  } else if (freshOrders.length > 0) {
    freshOrders.forEach((o) => recentAlertOrderIds.add(o.id));
    renderAdminLiveAlert('incoming', freshOrders[0], freshOrders.length - 1);
    host.sfx.playOrderAlert();
    if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
      try {
        const first = freshOrders[0];
        new Notification('Pesanan baru masuk', {
          body: `${first.invoice} - ${first.customer?.name || 'Pelanggan'} (${formatIDR(first.totals?.total || 0)})`,
          icon: './assets/notification-icon.svg',
          tag: `new-${first.invoice}`
        });
      } catch { }
    }
  }
}

const storefrontBaselines = { availability: null, merchantWhatsApp: null, shipping: null };
const storefrontDirtyDomains = { availability: false, merchantWhatsApp: false, shipping: false };

export function markStorefrontDirtyById(id) {
  if (id === 'admin-storefront-whatsapp') storefrontDirtyDomains.merchantWhatsApp = true;
  else if (id === 'admin-storefront-hours' || id === 'admin-storefront-is-open') storefrontDirtyDomains.availability = true;
  else if (id === 'admin-storefront-shipping-enabled' || id === 'admin-storefront-pickup-enabled') storefrontDirtyDomains.shipping = true;
}

function readAvailabilityDraft() {
  return [
    document.getElementById('admin-storefront-hours')?.value,
    document.getElementById('admin-storefront-is-open')?.checked
  ];
}

function readMerchantWhatsAppDraft() {
  return document.getElementById('admin-storefront-whatsapp')?.value;
}

function readShippingDraft() {
  return [
    Boolean(document.getElementById('admin-storefront-shipping-enabled')?.checked),
    Boolean(document.getElementById('admin-storefront-pickup-enabled')?.checked)
  ];
}

export function refreshAdminDashboard() {
  const orders = getAdminOrders();
  const products = getProducts();
  const settings = getSettings();
  syncAdminOrderAlerts(orders);

  const settledOrders = orders.filter((o) => isPaidStatus(o.status));
  const settledCount = settledOrders.length;
  const totalOmzet = settledOrders.reduce((sum, o) => sum + Number(o.totals?.total || 0), 0);
  const totalOrders = orders.length;
  const aov = settledCount > 0 ? Math.round(totalOmzet / settledCount) : 0;
  const needsAction = orders.filter((o) => o.status === STATUS.PAID || o.status === STATUS.PROCESSING).length;
  const activeOrders = orders.filter((o) => isOpenStatus(o.status)).length;
  const readyCount = products.filter((p) => isPurchasable(p)).length;
  const unavailableCount = Math.max(0, products.length - readyCount);

  const omzetEl = document.getElementById('admin-metric-omzet');
  const ordersEl = document.getElementById('admin-metric-orders');
  const aovEl = document.getElementById('admin-metric-aov');
  const settledEl = document.getElementById('admin-metric-settled');
  const countEl = document.getElementById('admin-orders-count');
  const needsActionEl = document.getElementById('admin-needs-action');
  const activeOrdersEl = document.getElementById('admin-active-orders');
  const overviewOrders = document.getElementById('admin-overview-orders');
  const overviewProducts = document.getElementById('admin-overview-products');
  const overviewQueue = document.getElementById('admin-overview-queue');
  const overviewQris = document.getElementById('admin-overview-qris');
  const storefrontCatalogStatus = document.getElementById('admin-storefront-catalog-status');
  const hoursInput = document.getElementById('admin-storefront-hours');
  const openInput = document.getElementById('admin-storefront-is-open');
  const storefrontWa = document.getElementById('admin-storefront-whatsapp');
  const shippingEnabledInput = document.getElementById('admin-storefront-shipping-enabled');
  const pickupEnabledInput = document.getElementById('admin-storefront-pickup-enabled');
  const syncStatus = document.getElementById('admin-live-sync');

  if (omzetEl) omzetEl.textContent = formatIDR(totalOmzet);
  if (ordersEl) ordersEl.textContent = totalOrders;
  if (aovEl) aovEl.textContent = formatIDR(aov);
  if (settledEl) settledEl.textContent = settledCount;
  if (countEl) countEl.textContent = `${totalOrders} pesanan tercatat`;
  if (needsActionEl) needsActionEl.textContent = needsAction;
  if (activeOrdersEl) activeOrdersEl.textContent = activeOrders;
  if (overviewOrders) overviewOrders.textContent = `${totalOrders} pesanan (${activeOrders} aktif)`;
  if (overviewProducts) overviewProducts.textContent = `${products.length} produk (${readyCount} tersedia)`;
  if (overviewQueue) {
    const pendingQueue = orders.filter((o) => [STATUS.AWAITING, STATUS.PAID, STATUS.PROCESSING, STATUS.READY].includes(o.status));
    if (pendingQueue.length === 0) {
      overviewQueue.innerHTML = '<p class="admin-panel-muted">Semua pesanan aktif sudah selesai. Tidak ada antrean tertunda saat ini.</p>';
    } else {
      overviewQueue.innerHTML = pendingQueue.slice(0, 4).map((o) => `
        <div class="admin-queue-row">
          <div>
            <strong>${escapeHTML(o.invoice)} &middot; ${escapeHTML(o.customer?.name || 'Pelanggan')}</strong>
            <span>${formatIDR(o.totals?.total || 0)} &middot; ${escapeHTML(statusLabel(o.status, o))}</span>
          </div>
          <button type="button" class="btn-secondary btn-admin-sm" data-action="switchAdminSection" data-admin-section="orders" data-invoice="${escapeHTML(o.invoice)}">Proses</button>
        </div>
      `).join('');
    }
  }
  if (overviewQris) {
    const qrisMeta = describeQRIS(settings.qris?.payload || DEMO_STATIC_QRIS);
    overviewQris.textContent = `${qrisMeta.merchantName || settings.store.name} (${qrisMeta.acquirer || 'QRIS Dinamis'})`;
  }
  if (storefrontCatalogStatus) {
    storefrontCatalogStatus.textContent = `${products.length} produk terdaftar (${readyCount} siap dipesan, ${unavailableCount} habis/nonaktif).`;
  }

  if (storefrontBaselines.availability !== null && JSON.stringify(readAvailabilityDraft()) !== JSON.stringify(storefrontBaselines.availability)) {
    storefrontDirtyDomains.availability = true;
  }
  if (!storefrontDirtyDomains.availability) {
    if (hoursInput) hoursInput.value = settings.store.hours || '';
    if (openInput) openInput.checked = settings.store.isOpen !== false;
    storefrontBaselines.availability = readAvailabilityDraft();
  }

  if (storefrontBaselines.merchantWhatsApp !== null && readMerchantWhatsAppDraft() !== storefrontBaselines.merchantWhatsApp) {
    storefrontDirtyDomains.merchantWhatsApp = true;
  }
  if (!storefrontDirtyDomains.merchantWhatsApp) {
    if (storefrontWa) storefrontWa.value = settings.store.whatsapp || '';
    storefrontBaselines.merchantWhatsApp = readMerchantWhatsAppDraft();
  }

  if (storefrontBaselines.shipping !== null && JSON.stringify(readShippingDraft()) !== JSON.stringify(storefrontBaselines.shipping)) {
    storefrontDirtyDomains.shipping = true;
  }
  if (!storefrontDirtyDomains.shipping) {
    if (shippingEnabledInput) shippingEnabledInput.checked = settings.store.shippingEnabled !== false;
    if (pickupEnabledInput) pickupEnabledInput.checked = settings.store.pickupEnabled !== false;
    storefrontBaselines.shipping = readShippingDraft();
  }
  if (syncStatus) {
    if (adminOrdersSyncState === 'loading') {
      syncStatus.textContent = 'Menyinkronkan pesanan server...';
    } else if (adminOrdersSyncState === 'error') {
      syncStatus.textContent = 'Gagal sinkronisasi server · data lokal ditampilkan';
    } else {
      syncStatus.textContent = streaming('admin') ? 'Terhubung langsung' : 'Sinkronisasi berkala';
    }
  }

  renderWebhookStatusBadge();
  renderAdminOrderTable();
  renderAdminProductsTable();
  const paymentSection = document.getElementById('admin-section-payments');
  const customQrisInput = document.getElementById('admin-custom-qris-input');
  const hasQrisDraft = Boolean(customQrisInput && customQrisInput.value !== customQrisInput.defaultValue);
  const focusInPayments = Boolean(
    paymentSection
    && document.activeElement
    && (document.activeElement === paymentSection || paymentSection.contains?.(document.activeElement))
  );
  if (!hasQrisDraft && !focusInPayments) {
    renderAdminPaymentsSection();
  }
}

function renderAdminOrderTable() {
  const tbody = document.getElementById('admin-orders-tbody');
  const emptyStateEl = document.getElementById('admin-empty-state');
  const tableWrapEl = document.getElementById('admin-orders-table-wrap');
  if (!tbody) return;

  const orders = getAdminOrders();
  if (emptyStateEl) emptyStateEl.hidden = orders.length !== 0;
  if (tableWrapEl) tableWrapEl.hidden = orders.length === 0;

  if (orders.length === 0) {
    tbody.innerHTML = '';
    return;
  }

  const desc = describeQRIS(getSettings().qris.payload || DEMO_STATIC_QRIS);
  const html = orders.map((o) => {
    const itemsSummary = (o.items || []).map((i) => `${escapeHTML(i.name)} (x${i.qty})`).join(', ');
    const isAwaiting = o.status === STATUS.AWAITING;
    const isComplete = o.status === STATUS.COMPLETED || o.status === STATUS.CANCELLED || o.status === STATUS.EXPIRED;
    const isNewAlert = recentAlertOrderIds.has(o.id);

    let actionBtn = '';
    if (isAwaiting && o.payment?.gateway) {
      actionBtn = '<span>Menunggu Midtrans</span>';
    } else if (isAwaiting) {
      actionBtn = `<button type="button" class="btn-admin-action" style="background:var(--brand-forest); color:#fff;" data-action="admin-confirm-payment" data-order-id="${escapeHTML(o.id)}">Konfirmasi Lunas</button>`;
    } else if (!isComplete) {
      actionBtn = `<button type="button" class="btn-admin-action" data-action="admin-advance-order" data-invoice="${escapeHTML(o.invoice)}">Majukan status</button>`;
    } else if (o.status === STATUS.CANCELLED) {
      actionBtn = `<span style="font-size:0.78rem; color:var(--ink-secondary);">Dibatalkan</span>`;
    } else if (o.status === STATUS.EXPIRED) {
      actionBtn = `<span style="font-size:0.78rem; color:var(--ink-secondary);">Kedaluwarsa</span>`;
    } else {
      actionBtn = `<span style="font-size:0.78rem; color:var(--ink-secondary);">Selesai</span>`;
    }
    if (host.state.adminRole !== 'cashier' && o.status !== STATUS.CANCELLED) {
      actionBtn += `<button type="button" class="btn-admin-action" data-action="admin-cancel-order" data-order-id="${escapeHTML(o.id)}">Batalkan</button>`;
    }

    return `
      <tr class="admin-order-row${isNewAlert ? ' is-new' : ''}" data-admin-row="${escapeHTML(o.invoice)}" tabindex="-1">
        <td data-label="No. Invoice">
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <strong style="font-family: var(--font-mono);">${escapeHTML(o.invoice)}</strong>
            ${isNewAlert ? '<span class="admin-badge-new">Baru</span>' : ''}
          </div>
        </td>
        <td data-label="Waktu" style="white-space: nowrap; font-size: 0.78rem;">${formatDateTime(o.createdAt)}</td>
        <td data-label="Pemesan"><div><strong>${escapeHTML(o.customer?.name || 'Pelanggan')}</strong><br><span style="font-size:0.75rem; color:var(--ink-secondary);">${escapeHTML(o.customer?.phone || '-')}</span></div></td>
        <td data-label="Item Pesanan" class="admin-orders-items">${itemsSummary}</td>
        <td data-label="Metode" style="font-size: 0.78rem;">${escapeHTML(host.paymentMethodLabel(o, desc))}</td>
        <td data-label="Total Tagihan" style="font-weight: 700; font-family: var(--font-mono); color: var(--brand-forest); font-variant-numeric: tabular-nums;">${formatIDR(o.totals?.total || 0)}</td>
        <td data-label="Status"><span class="status-badge-step ${statusTone(o.status)}">${escapeHTML(statusLabel(o.status, o))}</span></td>
        <td data-label="Aksi"><div class="admin-table-actions">${actionBtn}</div></td>
      </tr>
    `;
  }).join('');
  if (tbody._orderMarkup === html && tbody.innerHTML) return;
  const active = document.activeElement;
  const invoice = active?.closest?.('[data-admin-row]')?.dataset?.adminRow;
  tbody.innerHTML = html;
  tbody._orderMarkup = html;
  if (invoice) {
    const row = Array.from(tbody.rows || []).find(el => el.dataset.adminRow === invoice);
    const button = Array.from(row?.querySelectorAll('button') || []).find(el => el.dataset.action === active.dataset.action);
    (button || row)?.focus({ preventScroll: true });
  }
}

export async function adminConfirmPayment(orderId) {
  const res = await confirmPayment(orderId, { by: 'admin_dashboard' });
  if (res.ok) {
    refreshAdminDashboard();
    host.showToast(`Pesanan ${res.order.invoice} dikonfirmasi lunas.`);
  } else {
    host.showToast(`Gagal: ${res.reason}`);
  }
}

export async function adminAdvanceOrderStatus(invoice) {
  const order = getAdminOrders().find((o) => o.invoice === invoice);
  if (!order) return;
  host.sfx.playClick();
  const result = await advancePaymentOrder(order.id);
  if (!result.ok) { host.showToast(`Gagal: ${result.reason}`); return; }
  const updated = result.order;
  if (updated) {
    refreshAdminDashboard();
    host.showToast(`Status pesanan ${invoice} dimajukan ke: ${statusLabel(updated.status, updated)}`);
  }
}

export async function adminCancelOrder(orderId) {
  if (!await host.showDialog('Batalkan pesanan ini?', { kind: 'confirm' })) return;
  host.sfx.playClick();
  const res = await cancelOrderById(orderId, { by: 'admin_dashboard', note: 'Dibatalkan oleh admin' });
  if (res.ok) {
    if (host.state.activeCheckoutOrderId === orderId) host.handlePaymentCancelled(res.order);
    refreshAdminDashboard();
    host.renderCatalog();
    host.updateCartUI();
    host.updateOrderTrackerDockUI();
    host.showToast(`Pesanan ${res.order.invoice} dibatalkan.`);
  } else {
    const errText = formatInventoryError({ code: res.code, message: res.reason });
    host.showToast(`Gagal membatalkan pesanan: ${errText}`);
  }
}

let adjustingStock = false;
export async function adminAdjustStock(productId) {
  if (adjustingStock) return;
  adjustingStock = true;
  try {
    await refreshInventoryStock();
    const snapshot = getInventoryStock();
    const initialized = Object.hasOwn(snapshot.products, productId);
    const value = await host.showDialog(`Stok tersedia untuk ${getProduct(productId)?.name || productId}. Pesanan aktif sudah mengurangi stok ini. Isi 0–1000000000 atau "tanpa batas".${initialized ? '' : ' Produk ini belum diinisialisasi.'}`, { kind: 'prompt', value: initialized ? (snapshot.products[productId] === null ? 'tanpa batas' : String(snapshot.products[productId])) : '0' });
    if (value === null || value === undefined) return;
    const text = String(value).trim();
    if (text !== 'tanpa batas' && !/^\d+$/.test(text)) throw Error('Isi bilangan bulat atau "tanpa batas".');
    const stock = text === 'tanpa batas' ? null : Number(text);
    await adjustInventoryStock(productId, stock, snapshot.revision);
    host.showToast('Stok tersimpan di server.');
  } catch (error) {
    host.showToast(error.message === 'REVISION_CONFLICT' ? 'Stok berubah saat diedit. Buka Atur stok lagi dan periksa nilai terbaru; perubahan belum diterapkan.' : `Stok belum tersimpan: ${error.message}`);
  } finally { adjustingStock = false; refreshAdminDashboard(); }
}

export function renderAdminProductsTable() {
  const tbody = document.getElementById('admin-products-tbody');
  if (!tbody) return;
  const products = getProducts();

  tbody.innerHTML = products.map((p) => {
    const usesCourier = productRequiresShipping(p);
    return `
    <tr>
      <td data-label="Produk">
        <div style="display:flex; align-items:center; gap:10px;">
          <img src="${escapeHTML(p.image)}" width="36" height="36" style="border-radius:4px; object-fit:cover;" alt="" />
          <div>
            <strong>${escapeHTML(p.name)}</strong>
            <span style="display:block; font-size:0.75rem; color:var(--ink-secondary);">${host.formatProductStockLabel(p)} &middot; ${usesCourier ? 'Kurir aktif' : 'Tanpa kurir'}</span>
          </div>
        </div>
      </td>
      <td data-label="Kategori" style="font-size:0.8rem;">${escapeHTML(getCategoryLabel(p.category))}</td>
      <td data-label="Harga" style="font-family:var(--font-mono); font-weight:700; font-variant-numeric: tabular-nums;">${formatIDR(p.price)}</td>
      <td data-label="Status Stok">
        <span class="status-badge-step ${p.isAvailable !== false ? 'done' : 'muted'}">
          ${p.isAvailable !== false ? 'Tersedia' : 'Habis'}
        </span>
      </td>
      <td data-label="Aksi">
        <div class="admin-table-actions">
          <button type="button" class="btn-secondary btn-admin-sm" data-action="admin-adjust-stock" data-product-id="${escapeHTML(p.id)}">Atur stok</button>
          <button type="button" class="btn-secondary btn-admin-sm" data-action="admin-edit-product" data-product-id="${escapeHTML(p.id)}">Edit</button>
          <button type="button" class="btn-secondary btn-admin-sm" data-action="admin-toggle-product" data-product-id="${escapeHTML(p.id)}">
            ${p.isAvailable !== false ? 'Set Habis' : 'Set Ready'}
          </button>
          <button type="button" class="btn-secondary btn-admin-sm" style="color:var(--status-danger);" data-action="admin-delete-product" data-product-id="${escapeHTML(p.id)}">Hapus</button>
        </div>
      </td>
    </tr>
  `;
  }).join('');
}

export function syncProductCategoryOptions(preferredValue = '') {
  const select = document.getElementById('new-prod-category');
  if (!select || typeof document?.createElement !== 'function' || typeof select.appendChild !== 'function') return;
  const previous = preferredValue || select.value || 'makanan';
  const categories = getAllCategories(getCatalogProducts(), getSettings().store?.categories);
  select.innerHTML = '';
  categories.forEach((cat) => {
    const opt = document.createElement('option');
    opt.value = cat.id;
    opt.textContent = cat.label;
    select.appendChild(opt);
  });
  if (categories.some((c) => c.id === previous)) {
    select.value = previous;
  } else if (categories.length) {
    select.value = categories[0].id;
  }
}

export function toggleCustomCategoryInput(forceOpen) {
  const box = document.getElementById('admin-new-category-box');
  const input = document.getElementById('admin-new-category-name');
  if (!box) return;
  const nextVisible = typeof forceOpen === 'boolean' ? forceOpen : box.hidden;
  box.hidden = !nextVisible;
  if (nextVisible) {
    if (input) { input.value = ''; input.focus?.(); }
  } else if (input) {
    input.value = '';
  }
}

export async function addCustomProductCategory() {
  const input = document.getElementById('admin-new-category-name');
  const label = String(input?.value ?? '').trim();
  if (label.length < 2 || label.length > 36) {
    host.showToast('Nama kategori baru harus 2 hingga 36 karakter.');
    input?.focus?.();
    return;
  }
  const id = normalizeCategorySlug(label);
  if (!id || id === 'semua') {
    host.showToast('Gunakan huruf atau angka untuk nama kategori.');
    input?.focus?.();
    return;
  }
  const settings = getSettings();
  const existing = getAllCategories(getCatalogProducts(), settings.store?.categories);
  if (existing.some((c) => c.id === id)) {
    syncProductCategoryOptions(id);
    toggleCustomCategoryInput(false);
    host.showToast(`Kategori "${existing.find((c) => c.id === id).label}" dipilih.`);
    return;
  }
  try {
    const nextCustom = setCustomCategories([...(settings.store?.categories || []), { id, label }]);
    await saveSharedSettings((s) => ({ ...s, store: { ...s.store, categories: nextCustom } }));
    syncProductCategoryOptions(id);
    host.renderCategoryTabs();
    toggleCustomCategoryInput(false);
    host.showToast(`Kategori "${label}" berhasil ditambahkan.`);
  } catch (error) {
    host.showToast(error.message);
  }
}

function resetProductFormFields() {
  for (const id of ['new-prod-name', 'new-prod-price', 'new-prod-tag', 'new-prod-image', 'new-prod-desc', 'new-prod-story']) {
    const el = document.getElementById(id);
    if (el) el.value = '';
  }
  syncProductCategoryOptions('makanan');
  toggleCustomCategoryInput(false);
  const shipCheckbox = document.getElementById('new-prod-requires-shipping');
  if (shipCheckbox) shipCheckbox.checked = true;
}

export function toggleAddProductForm(forceOpen) {
  const formBox = document.getElementById('admin-product-form-box');
  if (!formBox) return;
  const wasEditing = Boolean(host.state.editingProductId);
  const nextVisible = typeof forceOpen === 'boolean'
    ? forceOpen
    : formBox.style.display === 'none';
  formBox.style.display = nextVisible ? 'flex' : 'none';
  if (nextVisible) syncProductCategoryOptions();
  if (!nextVisible || forceOpen === undefined) {
    host.state.editingProductId = null;
    if (wasEditing || (forceOpen === undefined && nextVisible)) {
      resetProductFormFields();
    }
    const title = document.getElementById('admin-product-form-title');
    if (title) title.textContent = 'Tambah Produk Baru ke Toko';
    const label = document.getElementById('admin-product-submit-label');
    if (label) label.textContent = 'Simpan Produk Baru';
  }
}

export function openProductEditForm(productId) {
  const p = getCatalogProducts().find((item) => item.id === productId);
  if (!p) return;
  host.state.editingProductId = productId;
  toggleAddProductForm(true);

  const nameInput = document.getElementById('new-prod-name');
  const catSelect = document.getElementById('new-prod-category');
  const priceInput = document.getElementById('new-prod-price');
  const tagInput = document.getElementById('new-prod-tag');
  const imgInput = document.getElementById('new-prod-image');
  const descInput = document.getElementById('new-prod-desc');
  const storyInput = document.getElementById('new-prod-story');
  const shipCheckbox = document.getElementById('new-prod-requires-shipping');
  const title = document.getElementById('admin-product-form-title');
  const label = document.getElementById('admin-product-submit-label');

  syncProductCategoryOptions(p.category || 'makanan');
  if (nameInput) nameInput.value = p.name || '';
  if (catSelect) catSelect.value = normalizeCategorySlug(p.category) || 'makanan';
  if (priceInput) priceInput.value = p.price || '';
  if (tagInput) tagInput.value = p.tags && p.tags[0] ? p.tags[0] : '';
  if (imgInput) imgInput.value = p.image || '';
  if (descInput) descInput.value = p.desc || '';
  if (storyInput) storyInput.value = p.story || '';
  if (shipCheckbox) shipCheckbox.checked = productRequiresShipping(p);
  if (title) title.textContent = `Edit Produk: ${p.name}`;
  if (label) label.textContent = 'Simpan Perubahan Produk';
}

export async function submitNewProduct(e) {
  if (e && e.preventDefault) e.preventDefault();
  host.sfx.playClick();

  const name = String(document.getElementById('new-prod-name')?.value ?? '').trim();
  const category = normalizeCategorySlug(document.getElementById('new-prod-category')?.value || 'makanan') || 'makanan';
  const rawPrice = Number(document.getElementById('new-prod-price')?.value);
  const price = rawPrice;
  const tag = String(document.getElementById('new-prod-tag')?.value ?? '').trim();
  let image = String(document.getElementById('new-prod-image')?.value ?? '').trim();
  const desc = String(document.getElementById('new-prod-desc')?.value ?? '').trim() || 'Koleksi pilihan toko.';
  const story = String(document.getElementById('new-prod-story')?.value ?? '').trim();
  const shipCheckbox = document.getElementById('new-prod-requires-shipping');
  const requiresShipping = shipCheckbox ? Boolean(shipCheckbox.checked) : category !== 'digital';

  if (!name) {
    host.showToast('Mohon isi nama produk terlebih dahulu.');
    return;
  }
  if (!Number.isSafeInteger(price) || price < 1 || price > 1_000_000_000) {
    host.showToast('Harga produk harus bilangan bulat antara Rp 1 hingga Rp 1.000.000.000.');
    return;
  }
  if (image && !/^(https?:\/\/|\.\/|\/)/i.test(image)) {
    host.showToast('URL foto produk harus diawali http://, https://, atau path lokal.');
    return;
  }

  if (!image) {
    const defaults = {
      makanan: 'https://images.unsplash.com/photo-1544025162-d76694265947?auto=format&fit=crop&w=700&q=80',
      minuman: 'https://images.unsplash.com/photo-1536256263959-770b48d82b0a?auto=format&fit=crop&w=700&q=80',
      barang: 'https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?auto=format&fit=crop&w=700&q=80',
      fashion: 'https://images.unsplash.com/photo-1596755094514-f87e34085b2c?auto=format&fit=crop&w=700&q=80',
      gadget: 'https://images.unsplash.com/photo-1587829741301-dc798b83add3?auto=format&fit=crop&w=700&q=80',
      digital: 'https://images.unsplash.com/photo-1549465220-1a8b9238cd48?auto=format&fit=crop&w=700&q=80'
    };
    image = defaults[category] || defaults.makanan;
  }

  try {
    const list = getCatalogProducts();
    if (host.state.editingProductId) {
      const target = list.find((p) => p.id === host.state.editingProductId);
      if (target) {
        const invalidVariant = (target.variants || []).find((v) => !Number.isSafeInteger(v.delta) || price + v.delta < 0);
        if (invalidVariant) {
          host.showToast(`Harga baru membuat varian "${invalidVariant.label}" bernilai negatif.`);
          return;
        }
        Object.assign(target, {
          name,
          category,
          requiresShipping,
          price,
          tags: tag ? [tag] : target.tags,
          desc,
          story: story || target.story || desc,
          image
        });
        await publishProducts(list, { type: 'edit', id: target.id });
        host.showToast(`Produk "${name}" berhasil diperbarui.`);
      }
    } else {
      const newProd = {
        id: `prod-custom-${Date.now()}`,
        name,
        category,
        requiresShipping,
        price,
        tags: tag ? [tag] : ['Baru'],
        desc,
        story: story || desc,
        image,
        isAvailable: false,
        stock: 0,
        variants: [{ label: 'Standar Pilihan', delta: 0 }]
      };
      list.unshift(newProd);
      await publishProducts(list, { type: 'create', id: newProd.id });
      try {
        await refreshInventoryStock();
        await adjustInventoryStock(newProd.id, 0, getInventoryStock().revision);
        host.showToast(`Produk "${name}" tersimpan dengan stok 0. Atur stok lalu Set Ready.`);
      } catch (error) {
        host.showToast(`Produk tersimpan tetapi stok belum diinisialisasi: ${error.message}. Gunakan Atur stok sebelum Set Ready.`);
      }
    }

    toggleAddProductForm(false);
    host.renderCategoryTabs();
    refreshAdminDashboard();
    host.renderCatalog();
    host.updateCartUI();
  } catch (error) { host.showToast(error.message); }
}

export async function toggleProductAvailability(productId) {
  host.sfx.playClick();
  const list = getCatalogProducts();
  const p = list.find((item) => item.id === productId);
  if (!p) return;
  if (p.isAvailable === false) {
    try { await refreshInventoryStock(); } catch (error) { host.showToast(error.message); return; }
    if (!Object.hasOwn(getInventoryStock()?.products || {}, p.id)) { host.showToast('Inisialisasi stok melalui Atur stok terlebih dahulu.'); return; }
  }
  p.isAvailable = p.isAvailable === false ? true : false;
  try { await publishProducts(list, { type: 'availability', id: p.id }); }
  catch (error) { host.showToast(error.message); return; }
  refreshAdminDashboard();
  host.renderCatalog();
  host.showToast(`Status "${p.name}": ${p.isAvailable ? 'Tersedia' : 'Habis'}`);
}

export async function deleteProduct(productId) {
  const p = getProduct(productId);
  if (!p) return;
  if (!await host.showDialog(`Hapus produk "${p.name}" dari katalog toko?`, { kind: 'confirm' })) return;
  host.sfx.playClick();
  const list = getCatalogProducts().filter((item) => item.id !== productId);
  try { await publishProducts(list, { type: 'delete', id: productId }); }
  catch (error) { host.showToast(error.message); return; }
  refreshAdminDashboard();
  host.renderCatalog();
  host.showToast(`Produk "${p.name}" dihapus.`);
}

export async function resetProductsToDefault() {
  if (!await host.showDialog('Kembalikan seluruh katalog ke daftar produk awal bawaan?', { kind: 'confirm' })) return;
  host.sfx.playClick();
  try { await publishProducts(host.PRODUCTS.map((p) => ({ ...p })), { type: 'reset' }); }
  catch (error) { host.showToast(error.message); return; }
  refreshAdminDashboard();
  host.renderCatalog();
  host.showToast('Katalog produk di-reset ke default.');
}

function snapshotQrisScanStatus() {
  const el = document.getElementById('admin-qris-scan-status');
  if (!el || el.style?.display === 'none' || !el.innerHTML) return null;
  return {
    display: el.style.display || 'block',
    background: el.style.background || '',
    color: el.style.color || '',
    border: el.style.border || '',
    html: el.innerHTML
  };
}

function clearQrisScanStatus() {
  const el = document.getElementById('admin-qris-scan-status');
  if (!el) return;
  el.style.display = 'none';
  el.innerHTML = '';
}

export function renderAdminPaymentsSection({ force = false } = {}) {
  const section = document.getElementById('admin-section-payments');
  if (!section) return;
  const settings = getSettings();
  const activePayload = settings.qris.payload || DEMO_STATIC_QRIS;
  const uniqueCodeEnabled = Boolean(settings.qris.uniqueCodeEnabled);
  const webhookUrl = `${typeof window !== 'undefined' && window.location?.origin ? window.location.origin : ''}/api/qris-webhook`;
  const nextSignature = JSON.stringify({
    payload: activePayload,
    history: (settings.qris.history || []).map((h) => h.payload),
    storeName: settings.store.name || '',
    uniqueCodeEnabled
  });
  if (!force && section.innerHTML && section.dataset?.qrisSignature === nextSignature) return;

  const prevScanStatus = snapshotQrisScanStatus();
  const desc = describeQRIS(activePayload);
  const val = validateQRIS(activePayload);

  section.innerHTML = `
    <div class="admin-section-heading">
      <div>
        <h3 id="admin-payments-title">Kelola QRIS Toko (Upload Foto / Statis ke Dinamis)</h3>
        <p>Unggah foto atau poster QRIS merchant Anda (GoPay Merchant, BCA, Mandiri, ShopeePay, DANA, dsb). Sistem otomatis memindai QR, memverifikasi checksum, dan mengubahnya menjadi QRIS Dinamis yang mengunci nominal tagihan otomatis di scanner pembeli.</p>
      </div>
    </div>

    <div class="admin-settings-grid">
      <section class="admin-settings-card">
        <h4 style="margin-bottom:4px;">${escapeHTML(desc.merchantName || settings.store.name)}</h4>
        <div style="font-family:var(--font-mono); font-size:0.78rem; color:var(--ink-secondary); margin:6px 0 14px; line-height:1.6;">
          NMID: <strong>${escapeHTML(desc.nmid || 'Tidak tercantum')}</strong><br>
          Kota: <strong>${escapeHTML(desc.city || 'Tidak tercantum')}</strong><br>
          Acquirer: <strong>${escapeHTML(desc.acquirer || 'Tidak tercantum')}</strong><br>
          Status Checksum: <span style="color:${val.ok ? 'var(--status-success)' : 'var(--status-danger)'}; font-weight:700;">${val.ok ? 'Valid (CRC OK)' : 'Rusak'}</span>
        </div>
        <div style="background:#ffffff; padding:12px; border-radius:8px; display:inline-block; border:1px solid var(--border-hairline); box-shadow:0 2px 8px rgba(0,0,0,0.06); text-align:center;">
          ${renderQRCodeSVG(activePayload, { label: 'Preview QRIS Toko', size: 180 })}
          <span style="display:block; font-size:0.75rem; color:var(--ink-secondary); margin-top:8px;">${activePayload === DEMO_STATIC_QRIS ? 'QRIS bawaan. Periksa nama penerima sebelum menerima pembayaran.' : 'Pratinjau QRIS toko'}</span>
        </div>
        <div style="margin-top:12px; font-size:0.78rem; color:var(--brand-forest); background:rgba(46,69,50,0.08); padding:8px 12px; border-radius:6px; line-height:1.4;">
          <strong>QRIS dinamis aktif:</strong> Nominal tagihan disertakan dalam kode QRIS saat checkout.
        </div>
      </section>

      <section class="admin-settings-card">
        <h4>1. Upload Foto / Poster QRIS Baru</h4>
        <p style="font-size:0.8rem; color:var(--ink-secondary); margin-bottom:12px;">
          Punya poster atau screenshot QRIS dari GoPay Merchant / m-Banking? Upload langsung fotonya di sini:
        </p>

        <div id="admin-qris-dropzone" class="qris-upload-dropzone">
          <div class="upload-icon-circle">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
              <circle cx="8.5" cy="8.5" r="1.5"/>
              <polyline points="21 15 16 10 5 21"/>
            </svg>
          </div>
          <strong style="display:block; font-size:0.88rem; margin-top:8px; color:var(--ink-primary);">Klik atau Seret Foto QRIS ke Sini</strong>
          <p style="font-size:0.78rem; color:var(--ink-secondary); margin:4px 0 10px;">Format: PNG, JPG, JPEG, atau WebP</p>
          <button type="button" id="admin-qris-upload-btn" class="btn-primary" data-action="triggerQRISUpload">Pilih File Gambar</button>
          <input type="file" id="admin-qris-file-input" aria-label="Foto QRIS" accept="image/*" hidden data-change="handleQRISImageUpload" />
        </div>
        <div id="admin-qris-scan-status" role="status" style="display:none; padding:8px 12px; border-radius:6px; font-size:0.8rem; margin-bottom:12px;"></div>

        <div style="border-top:1px dashed var(--border-hairline); padding-top:12px; margin-top:8px;">
          <h4 style="font-size:0.88rem;"><label for="admin-custom-qris-input">2. Tempel kode EMVCo QRIS</label></h4>
          <p style="font-size:0.78rem; color:var(--ink-secondary); margin-bottom:6px;">Jika Anda memiliki salinan teks string QRIS (diawali <code>000201...</code>):</p>
          <textarea id="admin-custom-qris-input" class="config-textarea" rows="3" placeholder="000201010211...">${escapeHTML(activePayload)}</textarea>
          <div style="display:flex; gap:8px; margin-top:10px; flex-wrap:wrap;">
            <button type="button" id="admin-apply-qris-btn" class="btn-primary btn-admin-sm" data-action="adminApplyCustomQRIS">Terapkan String QRIS</button>
            <button type="button" id="admin-reset-qris-btn" class="btn-secondary btn-admin-sm" data-action="adminResetQRISDefault">Gunakan QRIS Demo</button>
          </div>
        </div>

        ${settings.qris.history && settings.qris.history.length > 0 ? `
          <div style="margin-top:14px; border-top:1px dashed var(--border-hairline); padding-top:8px;">
            <small style="color:var(--ink-secondary); display:block; margin-bottom:6px; font-weight:600;">Riwayat QRIS Sebelumnya:</small>
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
              ${settings.qris.history.map((h, idx) => `
                <button type="button" class="btn-secondary btn-admin-sm" data-action="admin-restore-qris" data-qris-payload="${escapeHTML(h.payload)}">
                  Pulihkan #${idx + 1} (${formatDateTime(h.replacedAt)})
                </button>
              `).join('')}
            </div>
          </div>
        ` : ''}
      </section>

      <section class="admin-settings-card webhook-guide-card" style="grid-column: 1 / -1;">
        <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;">
          <h4 style="margin:0;">3. Konfirmasi Lunas Otomatis dari Notifikasi HP Merchant</h4>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <span id="admin-webhook-status-badge" class="status-badge-step muted">Memeriksa status webhook server...</span>
            <button type="button" class="btn-secondary btn-admin-sm" data-action="checkWebhookStatus" data-manual="true">Cek Log Webhook</button>
          </div>
        </div>
        <p style="font-size:0.8rem; color:var(--ink-secondary); line-height:1.5; margin:0;">
          HP kasir dapat meneruskan notifikasi dana masuk dari <strong>GoPay Merchant</strong> lewat MacroDroid. Server mencocokkan nominal dengan pesanan QRIS yang masih aktif. Jika notifikasi terlambat atau nominalnya sama, periksa mutasi sebelum mengonfirmasi secara manual.
        </p>

        <label class="webhook-toggle-row" for="admin-unique-code-toggle">
          <input type="checkbox" id="admin-unique-code-toggle" ${uniqueCodeEnabled ? 'checked' : ''} data-change="toggleUniqueCodeSetting" />
          <div>
            <strong style="display:block; font-size:0.84rem; color:var(--ink-primary);">Aktifkan kode unik 3 digit (Rp 101 sampai Rp 999)</strong>
            <span style="display:block; font-size:0.76rem; color:var(--ink-secondary); line-height:1.45;">
              Menambahkan kode ke total QRIS agar pesanan aktif dengan nilai belanja sama lebih mudah dibedakan.
            </span>
          </div>
        </label>

        <div id="admin-webhook-activity-list" style="font-size:0.76rem; color:var(--ink-secondary); background:var(--surface-cream, #FAF7F2); border:1px solid var(--border-hairline); border-radius:8px; padding:10px 12px;"></div>

        <div style="font-size:0.78rem; color:var(--ink-secondary); line-height:1.6;">
          <strong style="color:var(--ink-primary); display:block; margin-bottom:4px;">Langkah singkat di HP Android kasir:</strong>
          <div>1. Pasang env <code>QRIS_WEBHOOK_SECRET</code> di pengaturan proyek Vercel lalu redeploy.</div>
          <div>2. Di MacroDroid, pilih <em>Notifikasi Diterima</em> dari <strong>GoPay Merchant</strong>. Teruskan hanya notifikasi pembayaran masuk yang berhasil. Abaikan promo, saldo, dan transaksi gagal.</div>
          <div>3. Buat Tindakan: <em>Permintaan HTTP (POST)</em> ke URL:</div>
          <div class="webhook-code-box" style="margin:6px 0;">${escapeHTML(webhookUrl)}</div>
          <div>4. Di tab <em>Parameter header</em> tambah <code>X-Webhook-Secret: &lt;QRIS_WEBHOOK_SECRET&gt;</code>. Di tab <em>Badan konten</em>, pilih Tipe konten <code>text/plain</code> dan isi <code>[not_title] [notification]</code> (atau JSON <code>{"title":"[not_title]","text":"[notification]"}</code>). Jika HP kasir belum disambungkan, admin tetap dapat menekan <strong>Konfirmasi Lunas</strong> sekali ketuk di tab Pesanan.</div>
        </div>
      </section>
    </div>
  `;
  renderWebhookStatusBadge();
  if (section.dataset) section.dataset.qrisSignature = nextSignature;
  if (prevScanStatus) {
    const nextStatusEl = document.getElementById('admin-qris-scan-status');
    if (nextStatusEl) {
      nextStatusEl.style.display = prevScanStatus.display;
      nextStatusEl.style.background = prevScanStatus.background;
      nextStatusEl.style.color = prevScanStatus.color;
      nextStatusEl.style.border = prevScanStatus.border;
      nextStatusEl.innerHTML = prevScanStatus.html;
    }
  }
}

export function triggerQRISUpload() {
  const fileInput = document.getElementById('admin-qris-file-input');
  if (fileInput) fileInput.click();
}

export function handleQRISDragOver(event) {
  event.preventDefault();
  const zone = document.getElementById('admin-qris-dropzone');
  if (zone) zone.classList.add('drag-active');
}

export function handleQRISDragLeave(event) {
  event.preventDefault();
  const zone = document.getElementById('admin-qris-dropzone');
  if (zone) zone.classList.remove('drag-active');
}

export function handleQRISDrop(event) {
  event.preventDefault();
  const zone = document.getElementById('admin-qris-dropzone');
  if (zone) zone.classList.remove('drag-active');
  if (event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0]) {
    processQRISFile(event.dataTransfer.files[0]);
  }
}

function setQrisButtonsBusy(busy, activeBtn = null, activeLabel = 'Menerapkan...') {
  const buttons = [
    document.getElementById('admin-qris-upload-btn'),
    document.getElementById('admin-apply-qris-btn'),
    document.getElementById('admin-reset-qris-btn'),
    ...Array.from(document.querySelectorAll?.('[data-action="admin-restore-qris"]') || [])
  ].filter(Boolean);
  for (const btn of buttons) {
    if (busy) {
      if (!btn.dataset.idleLabel) btn.dataset.idleLabel = btn.textContent || '';
      btn.disabled = true;
      btn.setAttribute?.('aria-busy', 'true');
      if (btn === activeBtn) btn.textContent = activeLabel;
    } else {
      btn.disabled = false;
      btn.removeAttribute?.('aria-busy');
      if (btn.dataset.idleLabel) btn.textContent = btn.dataset.idleLabel;
    }
  }
}

function setQrisScanBanner(tone, content, { textOnly = false } = {}) {
  const statusEl = document.getElementById('admin-qris-scan-status');
  if (!statusEl) return;
  const tones = {
    info: { background: '#EFF6FF', color: '#1D4ED8', border: '1px solid #BFDBFE' },
    error: { background: '#FEE2E2', color: '#B91C1C', border: '1px solid #FCA5A5' },
    success: { background: 'var(--status-success-bg)', color: 'var(--status-success)', border: '1px solid #B7E4C7' }
  };
  const style = tones[tone] || tones.info;
  statusEl.style.display = 'block';
  statusEl.style.background = style.background;
  statusEl.style.color = style.color;
  statusEl.style.border = style.border;
  if (textOnly) statusEl.textContent = content;
  else statusEl.innerHTML = content;
}

async function applyQRISUpdate(val, { sourceBtn = null, activeLabel = 'Menerapkan...', statusHtml = '', toastMessage = 'QRIS baru berhasil diterapkan ke toko.' } = {}) {
  clearQrisScanStatus();
  setQrisButtonsBusy(true, sourceBtn, activeLabel);
  try {
    await replaceQRIS(val.payload, val.info || {});
    if (statusHtml) setQrisScanBanner('success', statusHtml);
    renderAdminPaymentsSection({ force: true });
    host.sfx.playSuccess();
    refreshAdminDashboard();
    host.showToast(toastMessage);
    return true;
  } catch (error) {
    host.showToast(error.message);
    return false;
  } finally {
    setQrisButtonsBusy(false);
  }
}

export function handleQRISImageUpload(event) {
  const file = event.target && event.target.files && event.target.files[0];
  if (event.target) event.target.value = '';
  if (file) {
    processQRISFile(file);
  }
}

export async function processQRISFile(file) {
  const uploadBtn = document.getElementById('admin-qris-upload-btn');
  setQrisScanBanner('info', `Sedang memindai gambar <strong>${escapeHTML(file.name)}</strong>...`);
  setQrisButtonsBusy(true, uploadBtn, 'Memindai...');
  host.sfx.playClick();
  await new Promise((resolve) => setTimeout(resolve, 0));

  try {
    const rawPayload = await scanQRISFromImageFile(file);
    if (!rawPayload) {
      setQrisScanBanner('error', 'Kode QR tidak terdeteksi dari foto ini. Pastikan foto QRIS jelas, tidak buram, dan tidak terpotong.');
      host.showToast('Gambar QRIS tidak dapat dideteksi.');
      return;
    }

    const val = validateQRIS(rawPayload);
    if (!val.ok) {
      setQrisScanBanner('error', `Kode QR terdeteksi namun struktur QRIS tidak valid: ${val.errors.join(', ')}`, { textOnly: true });
      host.showToast('QRIS tidak valid: ' + val.errors[0]);
      return;
    }

    setQrisScanBanner('info', `QRIS <strong>${escapeHTML(val.info?.merchantName || 'Toko')}</strong> valid (CRC OK). Menyimpan &amp; menerapkan ke toko...`);
    setQrisButtonsBusy(true, uploadBtn, 'Menyimpan...');
    await replaceQRIS(val.payload, val.info || {});
    setQrisScanBanner('success', `QRIS <strong>${escapeHTML(val.info?.merchantName || 'Toko')}</strong> valid (CRC OK) dan langsung aktif.`);
    renderAdminPaymentsSection({ force: true });
    host.sfx.playSuccess();
    refreshAdminDashboard();
    host.showToast(`QRIS ${val.info.merchantName || 'Toko'} berhasil diperbarui.`);
  } catch (err) {
    console.error('QR decode error:', err);
    setQrisScanBanner('error', `Gagal memproses gambar: ${escapeHTML(err.message)}`);
    host.showToast('Gagal memproses gambar: ' + err.message);
  } finally {
    setQrisButtonsBusy(false);
  }
}

export async function adminApplyCustomQRIS() {
  const input = document.getElementById('admin-custom-qris-input');
  if (!input) return;
  const str = input.value.trim();
  const val = validateQRIS(str);
  if (!val.ok) {
    await host.showDialog(`String QRIS tidak valid:\n${val.errors.join('\n')}`);
    return;
  }
  await applyQRISUpdate(val, {
    sourceBtn: document.getElementById('admin-apply-qris-btn'),
    activeLabel: 'Menerapkan...',
    statusHtml: `QRIS <strong>${escapeHTML(val.info?.merchantName || 'Toko')}</strong> berhasil diterapkan dan langsung aktif.`,
    toastMessage: 'QRIS baru berhasil diterapkan ke toko.'
  });
}

export async function adminRestoreQRIS(payload, triggerEl = null) {
  const val = validateQRIS(payload);
  if (!val.ok) return;
  await applyQRISUpdate(val, {
    sourceBtn: triggerEl,
    activeLabel: 'Memulihkan...',
    statusHtml: `QRIS riwayat <strong>${escapeHTML(val.info?.merchantName || 'Toko')}</strong> dipulihkan dan langsung aktif.`,
    toastMessage: 'QRIS riwayat berhasil dipulihkan.'
  });
}

export async function adminResetQRISDefault() {
  await applyQRISUpdate(
    { ok: true, payload: DEMO_STATIC_QRIS, info: { merchantName: 'Atelier Nusantara' } },
    {
      sourceBtn: document.getElementById('admin-reset-qris-btn'),
      activeLabel: 'Mereset...',
      statusHtml: 'QRIS demo default diaktifkan kembali.',
      toastMessage: 'QRIS di-reset ke default demo.'
    }
  );
}

export async function saveAdminStorefrontSetting(key) {
  try {
    if (key === 'merchantWhatsApp') {
      const input = document.getElementById('admin-storefront-whatsapp');
      const whatsapp = host.configuredWhatsApp(input?.value.trim() || '');
      if (!whatsapp) {
        host.showToast('Isi nomor WhatsApp Indonesia yang valid, diawali 08 atau 62.');
        return;
      }
      await saveSharedSettings((s) => ({ ...s, store: { ...s.store, whatsapp } }));
      host.updateStorefrontStatus();
      storefrontDirtyDomains.merchantWhatsApp = false;
      storefrontBaselines.merchantWhatsApp = null;
      host.showToast('Nomor WhatsApp storefront berhasil diperbarui.');
    } else if (key === 'availability') {
      const hours = document.getElementById('admin-storefront-hours')?.value.trim();
      const isOpen = document.getElementById('admin-storefront-is-open')?.checked;
      if (!hours) {
        host.showToast('Jam operasional wajib diisi.');
        return;
      }
      await saveSharedSettings((s) => ({ ...s, store: { ...s.store, hours, isOpen } }));
      host.updateStorefrontStatus();
      storefrontDirtyDomains.availability = false;
      storefrontBaselines.availability = null;
      host.showToast('Ketersediaan toko berhasil disimpan.');
    } else if (key === 'shipping') {
      const shippingEnabled = Boolean(document.getElementById('admin-storefront-shipping-enabled')?.checked);
      const pickupEnabled = Boolean(document.getElementById('admin-storefront-pickup-enabled')?.checked);
      await saveSharedSettings((s) => ({ ...s, store: { ...s.store, shippingEnabled, pickupEnabled } }));
      storefrontDirtyDomains.shipping = false;
      storefrontBaselines.shipping = null;
      host.updateCartUI();
      host.showToast('Pengaturan kurir & pengambilan berhasil disimpan.');
    }
    refreshAdminDashboard();
  } catch (error) { host.showToast(error.message); }
}

export function exportOrdersCSV() {
  const orders = getAdminOrders();
  if (orders.length === 0) {
    host.showToast('Belum ada pesanan untuk diekspor.');
    return;
  }
  host.sfx.playSuccess();

  let csv = 'Invoice,Tanggal,Status,Nama Pemesan,WhatsApp,Pengiriman,Alamat,Item Ringkasan,Total (Rp)\n';
  orders.forEach((o) => {
    const items = o.items.map((i) => `${i.name} (x${i.qty})`).join('; ');
    const escapeCsv = (str) => `"${String(str || '').replace(/"/g, '""')}"`;
    csv += [
      escapeCsv(o.invoice),
      escapeCsv(formatDateTime(o.createdAt)),
      escapeCsv(statusLabel(o.status, o)),
      escapeCsv(o.customer.name || 'Pelanggan Umum'),
      escapeCsv(o.customer.phone || '-'),
      escapeCsv(o.shipping?.name || 'Ambil di Toko'),
      escapeCsv(o.customer.address || '-'),
      escapeCsv(items),
      o.totals.total
    ].join(',') + '\n';
  });

  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `pesanan_atelier_nusantara_${Date.now()}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  host.showToast('File CSV pesanan berhasil diunduh.');
}

export function requestNotificationPermission() {
  if (!('Notification' in window)) {
    host.showToast('Browser ini tidak mendukung Web Notifications.');
    return;
  }
  Notification.requestPermission().then((perm) => {
    if (perm === 'granted') {
      host.sfx.playCashChime();
      host.showToast('Notifikasi aktif. Anda akan menerima peringatan saat pesanan dibayar.');
      host.triggerPaymentAlert({ invoice: 'NOTIF-TEST', totals: { total: 50000 }, customer: { name: 'Tes Notifikasi' } });
    } else {
      host.showToast('Izin notifikasi tidak diberikan.');
    }
  });
}

export function testNotificationSound() {
  host.sfx.playCashChime();
  if (navigator.vibrate) {
    try { navigator.vibrate([200, 100, 200, 100, 400]); } catch { }
  }
  host.showToast('Memutar bunyi kasir.');
}
