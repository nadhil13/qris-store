// Payment orchestration between buyer screen, admin dashboard and (later) a
// payment provider.
//
// How "auto respond" works today: the buyer screen watches its order. When the
// order flips to "paid" (admin taps "Konfirmasi lunas", the demo simulator, or a
// provider check), every open tab updates within a moment, without reloading.
//
// Static QRIS cannot report settlement on its own. To make detection fully
// automatic, register a provider whose `check(order)` asks your backend (bank
// mutation checker or a QRIS aggregator webhook) and returns
// { paid: true, reference } when money has arrived.

import { convertStaticToDynamicQRIS } from '../qris.js';
import { getOrder, getAdminOrder, updateOrder, saveAdminOrder, moveStockForOrder, subscribe, sweepExpiredOrders, getServerNow } from './store.js';
import { markPaid, cancelOrder, advanceOrder, isExpired, isPaidStatus, remainingMs, STATUS } from './orders.js';
import { isInventoryOrder, transitionInventoryOrder, refreshInventoryOrder } from './inventory.js';

const manualProvider = {
  id: 'manual',
  label: 'Konfirmasi manual dari dasbor admin',
  async check() {
    return null;
  }
};

let provider = manualProvider;

export function setPaymentProvider(next) {
  provider = next && typeof next.check === 'function' ? next : manualProvider;
}

export function getPaymentProvider() {
  return provider;
}

export function paymentStaticPayload(order, fallback) {
  if (isInventoryOrder(order)) {
    if (!order?.payment?.payload) throw Error('Snapshot QRIS pesanan belum tersedia. Muat ulang pesanan atau hubungi toko.');
    return order.payment.payload;
  }
  return fallback;
}
export function buildPaymentPayload(order, staticPayload) {
  return convertStaticToDynamicQRIS(paymentStaticPayload(order, staticPayload), order.totals.total, order.invoice);
}

async function inventoryTransition(action, orderId, detail) {
  try { return { ok: true, order: await transitionInventoryOrder(action, orderId, detail) }; }
  catch (error) { return { ok: false, reason: error.message, code: error.code }; }
}

export function advancePaymentOrder(orderId) {
  const order = getAdminOrder(orderId) || getOrder(orderId);
  if (!order) return { ok: false, reason: 'not-found' };
  if (isInventoryOrder(order)) return inventoryTransition('advance', orderId, { expectedStatus: order.status });
  const next = advanceOrder(order, { by: 'admin_dashboard' });
  return next ? { ok: true, order: updateOrder(orderId, () => next) } : { ok: false, reason: 'INVALID_TRANSITION' };
}

export function confirmPayment(orderId, { by = 'admin', reference = '', now = Date.now() } = {}) {
  const current = getAdminOrder(orderId) || getOrder(orderId);
  if (!current) return { ok: false, reason: 'not-found' };
  if (isInventoryOrder(current)) return inventoryTransition('confirm', orderId, { reference });
  if (current.status !== STATUS.AWAITING) return { ok: false, reason: current.status, order: current };
  if (isExpired(current, now)) {
    sweepExpiredOrders(now);
    return { ok: false, reason: STATUS.EXPIRED, order: getOrder(orderId) };
  }
  const saved = updateOrder(orderId, (o) => markPaid(o, { now, by, reference }), { type: 'paid' });
  if (!saved) return { ok: false, reason: 'rejected' };
  moveStockForOrder(saved, -1);
  return { ok: true, order: saved };
}

export function cancelOrderById(orderId, { by = 'admin', note = '' } = {}) {
  const current = getAdminOrder(orderId) || getOrder(orderId);
  if (!current) return { ok: false, reason: 'not-found' };
  if (isInventoryOrder(current)) return inventoryTransition('cancel', orderId, { note });
  const wasPaid = isPaidStatus(current.status);
  const owned = Boolean(getOrder(orderId));
  let saved = null;
  if (owned) {
    saved = updateOrder(orderId, (o) => cancelOrder(o, { by, note }), { type: 'cancelled' });
  } else {
    const cancelled = cancelOrder(current, { by, note });
    if (cancelled) saved = saveAdminOrder(cancelled, { type: 'cancelled' });
  }
  if (!saved) return { ok: false, reason: current.status };
  if (wasPaid) moveStockForOrder(saved, +1);
  return { ok: true, order: saved };
}

import { streaming } from './live.js';

export function watchOrder(orderId, { onUpdate, onTick, onError, onConnectionChange } = {}) {
  let last = getOrder(orderId);
  let stopped = false;
  let polling = false;
  let failures = 0;
  let nextCheck = 0;
  const doc = globalThis.document;
  const win = globalThis.window;
  const nowMs = () => (typeof getServerNow === 'function' ? getServerNow() : Date.now());

  const stopAll = () => {
    stopped = true;
    unsubscribe();
    clearInterval(tick);
    doc?.removeEventListener?.('visibilitychange', resume);
    win?.removeEventListener?.('focus', resume);
    win?.removeEventListener?.('online', resume);
    win?.removeEventListener?.('pageshow', resume);
  };

  const push = () => {
    if (stopped) return;
    const fresh = getOrder(orderId);
    if (!fresh) return;
    if (!last || fresh.status !== last.status || fresh.updatedAt !== last.updatedAt) {
      const previous = last;
      last = fresh;
      if (last.status !== STATUS.AWAITING) stopAll();
      onUpdate && onUpdate(fresh, previous);
    } else if (last.status !== STATUS.AWAITING) {
      stopAll();
    }
  };

  const checkServerOrder = async () => {
    if (stopped || polling || !last || doc?.visibilityState === 'hidden') return;
    if (last.status !== STATUS.AWAITING) {
      stopAll();
      return;
    }
    polling = true;
    try {
      if (isInventoryOrder(last)) {
        await refreshInventoryOrder(orderId);
        if (stopped) return;
        if (failures) onConnectionChange?.(true);
        failures = 0;
        push();
        return;
      }
      const result = await provider.check(last);
      if (result && result.paid) confirmPayment(orderId, { by: provider.id, reference: result.reference || '' });
    } catch (err) {
      if (stopped) return;
      if (err?.status === 404 && err?.code === 'ORDER_NOT_FOUND') {
        stopAll();
        onError && onError(err);
      } else {
        failures++;
        onConnectionChange?.(false);
        nextCheck = Date.now() + Math.min(8000, 1000 * 2 ** failures);
      }
    } finally {
      polling = false;
    }
  };

  const resume = () => {
    if (doc?.visibilityState === 'hidden') return;
    nextCheck = 0;
    checkServerOrder();
  };
  const unsubscribe = subscribe((change) => {
    if (change.domain === 'orders' && (!change.id || change.id === orderId)) push();
  });

  const tick = setInterval(() => {
    if (stopped || !last || doc?.visibilityState === 'hidden') return;
    if (last.status !== STATUS.AWAITING) {
      stopAll();
      return;
    }
    const now = nowMs();
    const msLeft = remainingMs(last, now);
    if (msLeft <= 0 && !isInventoryOrder(last)) {
      sweepExpiredOrders(now);
      push();
    } else if (Date.now() >= nextCheck || (streaming(orderId) && msLeft<=0 && !failures)) {
      if (streaming(orderId) && msLeft>0) nextCheck=Date.now()+6000;
      checkServerOrder();
    }
    if (!stopped) onTick?.(msLeft, last);
  }, 1000);

  doc?.addEventListener?.('visibilitychange', resume);
  win?.addEventListener?.('focus', resume);
  win?.addEventListener?.('online', resume);
  win?.addEventListener?.('pageshow', resume);

  if (last && onTick && last.status === STATUS.AWAITING) {
    const now = nowMs();
    const msLeft = remainingMs(last, now);
    if (msLeft <= 0) {
      if (isInventoryOrder(last)) checkServerOrder();
      else { sweepExpiredOrders(now); push(); }
    }
    onTick(msLeft, last);
  }

  return stopAll;
}
