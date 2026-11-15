(() => {
  const fontsLink = document.getElementById('google-fonts-css');
  if (fontsLink) {
    const activateFonts = () => {
      if (fontsLink.media !== 'all') fontsLink.media = 'all';
    };
    if (fontsLink.sheet) {
      activateFonts();
    } else {
      fontsLink.addEventListener('load', activateFonts, { once: true });
    }
  }

  if ('serviceWorker' in navigator) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let swReloading = false;
    navigator.serviceWorker.addEventListener?.('controllerchange', () => {
      if (!hadController || swReloading) return;
      swReloading = true;
      window.location.reload();
    });
    navigator.serviceWorker.getRegistrations()
      .then((regs) => {
        for (const reg of regs) reg.update();
      })
      .catch(() => {});
  }

  if (window.location?.protocol === 'file:') {
    const renderFileWarning = () => {
      if (!document.body || document.getElementById('file-protocol-warning')) return;
      const warn = document.createElement('div');
      warn.id = 'file-protocol-warning';
      warn.style.cssText = 'position:fixed; top:0; left:0; right:0; z-index:999999; background:#FEF3C7; color:#92400E; border-bottom:2px solid #F59E0B; padding:12px 16px; font-family:sans-serif; font-size:13px; text-align:center; box-shadow:0 4px 12px rgba(0,0,0,0.15);';
      warn.innerHTML = '<strong>Peringatan Akses Lokal:</strong> Anda membuka file via <code>file://</code>. Browser memblokir JavaScript Module pada protokol ini. Jalankan web server dengan klik ganda <strong>start-server.bat</strong> atau buka <a href="http://localhost:3000/?admin=1" style="color:#B45309; font-weight:bold; text-decoration:underline;">http://localhost:3000/?admin=1</a> agar dashboard admin dan fitur toko aktif.';
      document.body.prepend(warn);
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', renderFileWarning, { once: true });
    } else {
      renderFileWarning();
    }
    return;
  }

  if (typeof window.fetch === 'function') {
    const timeoutSignal = (ms) => (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(ms)
      : undefined);
    window.__atelierBoot = {
      settingsPromise: window.fetch('/api/settings', {
        cache: 'reload',
        signal: timeoutSignal(3000)
      }).then((res) => (res.ok ? res.json() : null)).catch(() => null),
      stockPromise: window.fetch('/api/inventory?action=stock', {
        cache: 'reload',
        signal: timeoutSignal(5000)
      }).then((res) => (res.ok ? res.json() : null)).catch(() => null)
    };
  }
})();
