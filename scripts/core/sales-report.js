import { isPaidStatus } from './orders.js';

const wib = 7 * 3600000;
const day = 86400000;
export const jakartaDate = time => new Date(time + wib).toISOString().slice(0, 10);

function periods(period, now) {
  const current = new Date(now + wib);
  const year = current.getUTCFullYear();
  const month = current.getUTCMonth();
  const today = Date.UTC(year, month, current.getUTCDate());
  const monday = today - (current.getUTCDay() + 6) % 7 * day;
  const count = { daily: 7, weekly: 8, monthly: 12 }[period];
  const format = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', month: 'short',
    ...(period === 'monthly' ? { year: '2-digit' } : { day: 'numeric' }) });
  return Array.from({ length: count }, (_, i) => {
    const offset = i - count + 1;
    const start = period === 'monthly' ? Date.UTC(year, month + offset, 1)
      : period === 'weekly' ? monday + offset * 7 * day : today + offset * day;
    return { start: start - wib, label: format.format(start), revenue: 0 };
  });
}

export function salesReport(orders, { costs = [], expenses = [] }, period = 'daily', now = Date.now()) {
  const bars = periods(period, now);
  const prices = new Map();
  for (const row of costs) {
    if (!prices.has(row.productId)) prices.set(row.productId, []);
    prices.get(row.productId).push(row);
  }
  const products = new Map();
  let capital = 0;
  let count = 0;
  let revenue = 0;
  let fees = 0;
  for (const order of orders) {
    const paid = Number(order.payment?.paidAt || order.createdAt);
    if (!isPaidStatus(order.status) || !Number.isFinite(paid) || paid > now || paid < bars[0].start) continue;
    const totals = order.totals;
    bars.findLast(bar => paid >= bar.start).revenue += totals.total;
    revenue += totals.total;
    fees += (totals.shippingCost || 0) + (totals.packaging || 0) + (totals.uniqueCode || 0);
    count++;
    for (const { productId, name, qty } of order.items) {
      const product = products.get(productId) || { productId, name, qty: 0 };
      const history = prices.get(productId);
      const price = history?.findLast(entry => entry.at <= paid) || history?.[0];
      if (price) capital += price.cost * qty;
      else product.missing = true;
      product.qty += qty;
      products.set(productId, product);
    }
  }
  const top = [...products.values()].sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name));
  const overhead = expenses.filter(e => e.date >= jakartaDate(bars[0].start) && e.date <= jakartaDate(now))
    .reduce((sum, expense) => sum + expense.amount, 0);
  const missing = top.filter(row => row.missing);
  const profit = missing.length ? null : revenue - fees - capital - overhead;
  return { bars, revenue, capital, fees, overhead, count, top, missing, profit };
}
