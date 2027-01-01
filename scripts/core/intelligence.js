import { beginLoading } from './loading.js';
import { inventoryAdminHeaders, getAdminSessionVersion, onAdminLogout, rejectUnauthorized } from './auth.js';
import { orderAccess } from './inventory.js';
import { formatIDR, escapeHTML as esc } from './format.js';
import { statusLabel, STATUS } from './orders.js';

let refresh=()=>{};
function refreshHistory() { refresh(); }
async function request(path,body,admin=true) {
  const session=getAdminSessionVersion();
  const res=await fetch('/api/'+path,{
    headers:{'Content-Type':'application/json',...(admin ? inventoryAdminHeaders() : {})},
    method:body ? 'POST' : 'GET',body:body && JSON.stringify(body),cache:'no-store',signal:AbortSignal.timeout(11000)
  });
  const result=await res.json();
  if (admin) {
    if (session!==getAdminSessionVersion()) throw Error();
    rejectUnauthorized(res);
  }
  if (!result.ok || !res.ok) throw Error();
  return result;
}
const displayed=new Set();
function markDisplay(id) {
  if (!orderAccess(id) || displayed.has(id) || typeof requestAnimationFrame!=='function') return;
  requestAnimationFrame(()=>{
    if (!document.getElementById('payment-modal-backdrop')?.classList.contains('open') || document.hidden) return;
    displayed.add(id);
    request('history',{action:'display',...orderAccess(id)},false).catch(()=>displayed.delete(id));
  });
}
function markSeen(id) {
  request('history',{action:'seen',id}).then(refreshHistory).catch(()=>{});
}
function showGateway(order) {
  const box=document.getElementById('qris-svg-container');
  document.getElementById('qris-acquirer-pill').textContent='Midtrans';
  const load=async()=>{
    const holder=document.createElement('span');
    holder.textContent='Menyiapkan tautan Midtrans…';
    box.replaceChildren(holder);
    const finish = beginLoading(holder, 'gateway');
    try {
      const {url}=await request('gateway',{action:'start',...orderAccess(order.id)},false);
      if (!/^https:\/\/app\.(sandbox\.)?midtrans\.com\//.test(url)) throw Error();
      const link=document.createElement('a');
      link.className='btn-primary';
      link.href=url;
      link.target='_blank';
      link.rel='noopener noreferrer';
      link.textContent='Bayar di Midtrans';
      holder.replaceWith(link);
    } catch {
      const button=document.createElement('button');
      button.className='btn-secondary';
      button.textContent='Tautan gagal dimuat. Coba lagi';
      button.onclick=load;
      holder.replaceWith(button);
    } finally { finish(); }
  };
  load();
}

const clock=new Intl.DateTimeFormat('id-ID',{timeZone:'Asia/Jakarta',hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3,hourCycle:'h23'});
const day=new Intl.DateTimeFormat('id-ID',{timeZone:'Asia/Jakarta',day:'numeric',month:'short',year:'numeric'});
function elapsed(first,last) {
  if (!first || !last) return 'Belum tercatat';
  if (last<first) return 'Jam sumber berbeda';
  const ms=last-first;
  return ms<1000 ? ms+' ms' : (ms/1000).toLocaleString('id-ID',{maximumFractionDigits:3})+' detik';
}
function timeline(order) {
  const p=order.payment;
  const times=[['Pesanan dibuat',order.createdAt],['QRIS ditampilkan',order.qrAt],['Diterima merchant',p.merchantAt],
    ['Webhook masuk',p.webhookAt],['Pembayaran terverifikasi',p.paidAt],['Admin menerima notifikasi',order.adminAt]];
  const stages=[['Pengiriman webhook',p.merchantAt,p.webhookAt],['Verifikasi server',p.webhookAt,p.paidAt],['Pemberitahuan admin',p.paidAt,order.adminAt]];
  const slow=stages.filter(([,a,b])=>a && b && b>=a).sort(([,a,b],[,x,y])=>(y-x)-(b-a))[0];
  return `<p>${esc(order.customer?.name || 'Pelanggan')} · ${esc(p.gateway || (p.method==='cash'?'Tunai':p.method))} · ${esc(p.reference || 'Tanpa referensi')}</p>
    <ul>${order.items.map(i=>`<li>${i.qty} × ${esc(i.name)} ${esc(i.variant || '')}</li>`).join('')}</ul>
    <dl class="ops-ledger">${times.map(([label,t],i)=>`<div><dt>${label}</dt><dd>${t ? clock.format(t) : '—'}${i>2 && times[i-1][1] && t ? ' · '+elapsed(times[i-1][1],t):''}</dd></div>`).join('')}</dl>
    <p>Merchant hingga admin · <strong>${elapsed(p.merchantAt,order.adminAt)}</strong></p>
    ${slow ? `<p>Tahap terlama yang terukur · ${slow[0]} (${elapsed(slow[1],slow[2])})</p>`:''}
    <p>Garis menandai waktu yang tidak tersedia. Waktu notifikasi dicatat saat server menerima tanda dari layar admin.</p>`;
}
const reasons={LATE_PAYMENT:'Waktu pembayaran di luar masa pesanan',AMOUNT_MISMATCH:'Nominal berbeda',ORDER_NOT_FOUND:'Pesanan tidak ditemukan',INVALID_TRANSITION:'Pembayaran terlambat atau pesanan dibatalkan',
  REFERENCE_CONFLICT:'Referensi sudah digunakan',AMBIGUOUS_AMOUNT:'Nominal cocok dengan beberapa pesanan',PAYMENT_METHOD_MISMATCH:'Metode pembayaran berbeda',
  INVOICE_MISMATCH:'Invoice berbeda',CURRENCY_MISMATCH:'Mata uang berbeda'};
function initIntelligence({state,showDialog,showToast}) {
  const section=document.getElementById('admin-section-intelligence');
  const root=document.getElementById('payment-history');
  root.innerHTML=`<form>
    <label>Invoice<input type="search" name="q" placeholder="Cari nomor invoice" maxlength="80"></label>
    <label>Dari<input name="from" type="date"></label><label>Sampai<input name="to" type="date"></label>
    <label>Status<select name="status"><option value="">Semua status</option>${Object.values(STATUS).map(s=>`<option value="${s}">${statusLabel(s)}</option>`).join('')}</select></label>
    <button>Terapkan</button><button type="reset">Reset</button></form>
    <p role="status"></p><div class="intel-review"></div><div class="intel-orders"></div>
    <div class="ops-tools"><button data-page="-1">Sebelumnya</button><span></span><button data-page="1">Berikutnya</button></div>`;
  const form=root.querySelector('form');
  const status=root.querySelector('[role=status]');
  const list=root.querySelector('.intel-orders');
  const review=root.querySelector('.intel-review');
  let page=1,serial=0,filters='',timer,finish;
  async function load(silent=false) {
    if (section.hidden || !state.adminAuthenticated || state.adminRole==='cashier') return;
    const current=++serial;
    if (!silent) {
      status.textContent='Memuat riwayat…';
      finish=beginLoading(list,list.childElementCount ? 'line' : 'rows');
    }
    try {
      const data=await request('history?monitor=1&page='+page+'&'+filters);
      if (serial!==current) return;
      const opened=new Set([...list.querySelectorAll('details[open]')].map(d=>d.dataset.key));
      const focused=document.activeElement?.closest?.('details')?.dataset.key;
      const pages=Math.max(1,Math.ceil(data.total/20));
      if (page>pages) { page=pages; return load(); }
      status.textContent=`${data.total} hasil · ${data.archived} pesanan di arsip · ${data.persistent?'Cadangan harian Redis':'Mode lokal sementara'} · Midtrans ${data.gateway?'aktif':'nonaktif'} · Telegram ${data.telegram?'aktif':'nonaktif'}`;
      review.innerHTML=`<h4>Perlu diperiksa (${data.queue.length})</h4>`+data.queue.map(r=>`<article>
        <strong>${esc(reasons[r.code] || r.code)} · ${formatIDR(r.amount)}</strong>
        <p>${esc(r.invoice || r.id || 'Tanpa invoice')} · ${esc(r.reference || 'Tanpa referensi')} · ${day.format(r.at)} ${clock.format(r.at)}</p>
        <button data-review="${r.key}">Catat hasil pemeriksaan</button></article>`).join('');
      list.innerHTML=data.orders.map(o=>`<details data-key="${esc(o.id)}" ${opened.has(o.id)?'open':''}><summary>
        <span>${esc(o.invoice)}<small>${day.format(o.createdAt)} · ${clock.format(o.createdAt)}</small></span>
        <span>${statusLabel(o.status,o)}</span><strong>${formatIDR(o.totals.total)}</strong></summary>${timeline(o)}</details>`).join('') || '<p>Tidak ada transaksi yang cocok.</p>';
      if (focused) [...list.querySelectorAll('details')].find(el=>el.dataset.key===focused)?.querySelector('summary').focus({preventScroll:true});
      root.querySelector('[data-page="-1"]').disabled=page===1;
      root.querySelector('[data-page="1"]').disabled=page>=pages;
      root.querySelector('.ops-tools span').textContent=page+' / '+pages;
    } catch {
      if (serial===current) status.textContent='Gagal memuat riwayat. Tekan Terapkan untuk mencoba lagi.';
    } finally { if (serial===current) finish?.(); }
  }
  refresh=()=>{clearTimeout(timer);timer=setTimeout(()=>load(true),200);};
  form.onsubmit=e=>{ e.preventDefault();page=1;filters=new URLSearchParams(new FormData(form)).toString();load(); };
  form.onreset=()=>{page=1;filters='';load();};
  root.addEventListener('click',async e=>{
    const {page:step,review:key}=e.target.dataset;
    if (step) {page+=Number(step);load();}
    if (!key) return;
    const note=await showDialog('Tulis hasil pemeriksaan. Status pembayaran tetap sama.',{kind:'prompt'});
    if (!note?.trim()) return;
    try {
      await request('history',{action:'resolve',key,note:note.trim()});
      load();
    } catch { showToast('Catatan gagal disimpan. Periksa panjang catatan (maksimal 300 karakter).'); }
  });
  new MutationObserver(()=>{if (!section.hidden) load();}).observe(section,{attributes:true,attributeFilter:['hidden']});
  onAdminLogout(()=>{finish?.();serial++;page=1;filters='';form.reset();list.replaceChildren();review.replaceChildren();status.textContent='';});
}

export { initIntelligence, refreshHistory, markDisplay, markSeen, showGateway, timeline };
