import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const html = read('index.html');
const css = read('styles/main.css');
const serverSource = read('server.js');
const vercelConfig = JSON.parse(read('vercel.json'));

test('zero inline JS script tags or on* event attributes exist in HTML or JS sources', () => {
  const inlineJsScripts = html.match(/<script\b(?![^>]*\bsrc=)(?![^>]*type=["']application\/ld\+json["'])[^>]*>/gi) || [];
  assert.equal(inlineJsScripts.length, 0, `Unexpected inline script tags: ${inlineJsScripts.join(', ')}`);

  const coreFiles = readdirSync(path.join(ROOT, 'scripts/core'))
    .filter((name) => name.endsWith('.js'))
    .map((name) => `scripts/core/${name}`);

  const targets = [
    'index.html',
    'scripts/bootstrap.js',
    'scripts/app.js',
    'scripts/admin-ui.js',
    ...coreFiles
  ];

  for (const rel of targets) {
    const src = read(rel);
    const htmlEventAttrs = src.match(/<[a-z][^>]*\son[a-z]+\s*=/gi) || [];
    assert.equal(htmlEventAttrs.length, 0, `${rel} contains inline event handler(s): ${htmlEventAttrs.join(', ')}`);
  }
});

test('vercel.json enforces strict CSP, security headers, and BFCache-safe Cache-Control', () => {
  const mapBySource = new Map(vercelConfig.headers.map((entry) => [
    entry.source,
    new Map(entry.headers.map((h) => [h.key, h.value]))
  ]));

  for (const docRoute of ['/', '/index.html']) {
    const h = mapBySource.get(docRoute);
    assert.ok(h, `Missing headers rule for ${docRoute}`);
    assert.equal(h.get('Cache-Control'), 'no-cache, must-revalidate');
    assert.equal(h.get('CDN-Cache-Control'), 'no-store');
    const csp = h.get('Content-Security-Policy') || '';
    assert.match(csp, /(?:^|;\s*)script-src\s+'self'(?:\s*;|$)/);
    assert.doesNotMatch(csp, /script-src[^;]*'unsafe-(?:inline|eval)'/);
    assert.match(csp, /object-src\s+'none'/);
    assert.match(csp, /frame-ancestors\s+'none'/);
    assert.match(csp, /base-uri\s+'self'/);
    assert.match(csp, /form-action\s+'self'/);
    assert.equal(h.get('Strict-Transport-Security'), 'max-age=63072000; includeSubDomains; preload');
    assert.equal(h.get('X-Frame-Options'), 'DENY');
    assert.equal(h.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(h.get('Referrer-Policy'), 'strict-origin-when-cross-origin');
    assert.equal(h.get('Cross-Origin-Opener-Policy'), 'same-origin');
    assert.equal(h.get('Cross-Origin-Resource-Policy'), 'same-origin');
    assert.ok(h.get('Permissions-Policy'));
  }

  for (const assetRoute of ['/sw.js', '/manifest.json', '/scripts/(.*)', '/styles/(.*)', '/assets/(.*)', '/qris/(.*)']) {
    const h = mapBySource.get(assetRoute);
    assert.ok(h, `Missing headers rule for ${assetRoute}`);
    assert.equal(h.get('Cache-Control'), 'no-cache, must-revalidate');
    assert.equal(h.get('CDN-Cache-Control'), 'no-store');
    assert.equal(h.get('X-Content-Type-Options'), 'nosniff');
    assert.equal(h.get('Cross-Origin-Resource-Policy'), 'same-origin');
  }

  const apiHeaders = mapBySource.get('/api/(.*)');
  assert.ok(apiHeaders);
  assert.equal(apiHeaders.get('Cache-Control'), 'no-store');
});

test('server.js serves static assets with BFCache-safe Cache-Control and strict CSP without wildcard CORS', () => {
  assert.match(serverSource, /'Cache-Control':\s*'no-cache, must-revalidate'/);
  assert.match(serverSource, /script-src 'self'/);
  assert.match(serverSource, /headers\['Cross-Origin-Opener-Policy'\]\s*=\s*'same-origin'/);
  assert.match(serverSource, /'Cross-Origin-Resource-Policy':\s*'same-origin'/);
  assert.doesNotMatch(serverSource, /'Access-Control-Allow-Origin':\s*'\*'/);
});

test('API handlers use no-cache on public GET reads for BFCache while keeping no-store on private/mutations', async () => {
  const prevEnv = { ...process.env };
  process.env.NODE_ENV = 'development';
  delete process.env.VERCEL_ENV;
  delete process.env.KV_REST_API_URL;
  delete process.env.KV_REST_API_TOKEN;
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  process.env.INVENTORY_ADMIN_TOKEN = 'test-secret-token';

  try {
    const createRes = () => {
      const headers = {};
      return {
        headers,
        statusCode: 200,
        body: null,
        setHeader(k, v) { headers[k] = v; },
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; },
        end() { return this; }
      };
    };

    const { default: settingsHandler } = await import('../api/settings.js');
    const sGet = createRes();
    await settingsHandler({ method: 'GET', headers: {} }, sGet);
    assert.equal(sGet.headers['Cache-Control'], 'no-cache, must-revalidate');
    assert.equal(sGet.headers['CDN-Cache-Control'], 'no-store');

    const sPost = createRes();
    await settingsHandler({ method: 'POST', headers: {} }, sPost);
    assert.match(sPost.headers['Cache-Control'], /\bno-store\b/);

    const { default: inventoryHandler } = await import('../api/inventory.js');
    const iStock = createRes();
    await inventoryHandler({ method: 'GET', url: '/api/inventory?action=stock', query: { action: 'stock' }, headers: {} }, iStock);
    assert.equal(iStock.headers['Cache-Control'], 'no-cache, must-revalidate');
    assert.equal(iStock.headers['CDN-Cache-Control'], 'no-store');

    const iList = createRes();
    await inventoryHandler({ method: 'GET', url: '/api/inventory?action=list', query: { action: 'list' }, headers: {} }, iList);
    assert.equal(iList.headers['Cache-Control'], 'no-store');

    const { createLocalInventoryEngine } = await import('../api/lib/_local-inventory.js');
    const localInv = createLocalInventoryEngine();
    const lStock = createRes();
    localInv({ method: 'GET', url: '/api/inventory?action=stock', query: { action: 'stock' }, headers: {} }, lStock);
    assert.equal(lStock.headers['Cache-Control'], 'no-cache, must-revalidate');

    const lList = createRes();
    localInv({ method: 'GET', url: '/api/inventory?action=list', query: { action: 'list' }, headers: {} }, lList);
    assert.equal(lList.headers['Cache-Control'], 'no-store');
  } finally {
    process.env = prevEnv;
  }
});

test('accessibility fixes: .tab-count high contrast and #header-cart-btn Label-in-Name match', () => {
  const activeTabCountBlock = css.match(/\.tab-count\s*\{[^}]*\}/)?.[0] || '';
  assert.match(activeTabCountBlock, /opacity:\s*1\s*;/);
  assert.match(activeTabCountBlock, /background:\s*rgba\(\s*16\s*,\s*28\s*,\s*20\s*,\s*0\.28\s*\)\s*;/);
  assert.match(activeTabCountBlock, /color:\s*#ffffff\s*;/);

  const cartBtnHtml = html.match(/<button[^>]*id="header-cart-btn"[^>]*>[\s\S]*?<\/button>/)?.[0] || '';
  assert.ok(cartBtnHtml, 'Missing #header-cart-btn in index.html');
  assert.doesNotMatch(cartBtnHtml, /aria-label=/);
  assert.match(cartBtnHtml, /<span>Keranjang<\/span>/);
  assert.match(cartBtnHtml, /<span class="cart-badge" id="cart-badge">0<\/span><span class="sr-only"> item<\/span>/);

  const dockBtnHtml = html.match(/<button[^>]*id="order-tracker-dock"[^>]*>[\s\S]*?<\/button>/)?.[0] || '';
  assert.ok(dockBtnHtml, 'Missing #order-tracker-dock in index.html');
  assert.doesNotMatch(dockBtnHtml, /aria-label=/);
  assert.match(dockBtnHtml, /id="tracker-dock-text"/);
  assert.match(dockBtnHtml, /class="sr-only"/);

  const mobileCartRule = css.match(/\.cart-button\s+span:first-of-type\s*\{[^}]*\}/)?.[0] || '';
  assert.doesNotMatch(mobileCartRule, /display:\s*none/);
  const categoryTabsRule = css.match(/\.category-tabs\s*\{[^}]*\}/)?.[0] || '';
  assert.match(categoryTabsRule, /scrollbar-width:\s*none\s*;/);
});

test('index.html hero and story images define responsive Unsplash srcset and sizes', () => {
  for (const id of ['hero-showcase-img', 'story-preview-img']) {
    const tag = html.match(new RegExp(`<img[^>]*id="${id}"[^>]*>`))?.[0] || '';
    assert.ok(tag, `Missing <img id="${id}">`);
    assert.match(tag, /\bsrcset="/);
    assert.match(tag, /\bsizes="/);
  }
});

test('build-assets minifiers preserve CSS calc whitespace, JS regex/templates, and pass node --check', async () => {
  const { minifyCss, minifyJs } = await import('../scripts/build-assets.mjs');

  const cssOut = minifyCss('/* note */\n.box { width: calc(100% - 16px); content: "a /* keep */ b"; margin: 0; }\n');
  assert.doesNotMatch(cssOut, /note/);
  assert.match(cssOut, /calc\(100% - 16px\)/);
  assert.match(cssOut, /"a \/\* keep \*\/ b"/);

  const jsSample = `
    // comment
    export function check(x) {
      const re = /foo\\s+bar\\/baz/gi;
      const msg = \`hi \${x} /* raw */\`;
      return re.test(typeof x === 'string' ? msg : '');
    }
  `;
  const jsOut = minifyJs(jsSample);
  assert.doesNotMatch(jsOut, /comment/);
  assert.match(jsOut, /\/foo\\s\+bar\\\/baz\/gi/);
  assert.match(jsOut, /`hi \$\{x\} \/\* raw \*\/`/);
  assert.match(jsOut, /return re\.test\(typeof x/);

  execFileSync(process.execPath, ['--check', 'scripts/bootstrap.min.js'], { cwd: ROOT });
  execFileSync(process.execPath, ['--check', 'scripts/app.min.js'], { cwd: ROOT });
  execFileSync(process.execPath, ['--check', 'scripts/admin-ui.min.js'], { cwd: ROOT });
});

test('scripts/app.min.js parity: srcset cards, splitKineticWords ARIA semantics, and lazy admin-ui loading', async () => {
  const nativeSetInterval = globalThis.setInterval;
  const activeTimers = [];
  globalThis.setInterval = (...args) => {
    const timer = nativeSetInterval(...args);
    timer.unref();
    activeTimers.push(timer);
    return timer;
  };

  const prevWindow = globalThis.window;
  const prevDoc = globalThis.document;
  const prevNode = globalThis.Node;
  const prevStorage = globalThis.localStorage;
  const prevRaf = globalThis.requestAnimationFrame;

  try {
    globalThis.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
    const storageMap = new Map();
    globalThis.localStorage = {
      getItem: (k) => storageMap.get(k) ?? null,
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k)
    };

    const makeText = (text) => ({
      nodeType: 3,
      textContent: String(text),
      cloneNode() { return makeText(this.textContent); }
    });

    const makeNode = (tagName, initialText = '', extraClass = '') => {
      const attrs = new Map();
      if (extraClass) attrs.set('class', extraClass);
      const classes = new Set(extraClass ? extraClass.split(/\s+/).filter(Boolean) : []);
      const el = {
        nodeType: 1,
        tagName: tagName.toUpperCase(),
        childNodes: [],
        dataset: {},
        style: {},
        value: '',
        defaultValue: '',
        checked: false,
        innerHTML: '',
        parentElement: null,
        classList: {
          add: (...names) => names.forEach((n) => classes.add(n)),
          remove: (...names) => names.forEach((n) => classes.delete(n)),
          toggle: (n, force) => (force === undefined ? (classes.has(n) ? classes.delete(n) : classes.add(n)) : (force ? classes.add(n) : classes.delete(n))),
          contains: (n) => classes.has(n)
        },
        get className() { return Array.from(classes).join(' '); },
        set className(val) {
          classes.clear();
          String(val || '').split(/\s+/).filter(Boolean).forEach((n) => classes.add(n));
        },
        get textContent() {
          return this.childNodes.map((c) => c.textContent || '').join('');
        },
        set textContent(v) {
          this.childNodes = v === '' || v == null ? [] : [makeText(v)];
        },
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.get(k) ?? null; },
        removeAttribute(k) { attrs.delete(k); },
        hasAttribute(k) { return attrs.has(k); },
        appendChild(child) { this.childNodes.push(child); return child; },
        replaceChildren(...nodes) { this.childNodes = [...nodes]; },
        cloneNode(deep = false) {
          const copy = makeNode(this.tagName, '', this.className);
          attrs.forEach((v, k) => copy.setAttribute(k, v));
          if (deep) copy.childNodes = this.childNodes.map((c) => c.cloneNode(true));
          return copy;
        },
        querySelectorAll(sel) {
          const out = [];
          const walk = (node) => {
            for (const c of node.childNodes || []) {
              if (c.nodeType === 1) {
                if (sel === '.kt-word' && c.classList.contains('kt-word')) out.push(c);
                walk(c);
              }
            }
          };
          walk(this);
          return out;
        },
        querySelector() { return null; },
        addEventListener() {},
        removeEventListener() {},
        matches() { return true; },
        contains() { return false; },
        focus() {},
        getBoundingClientRect: () => ({ top: 0, left: 0, width: 120, height: 40 })
      };
      if (initialText) el.childNodes.push(makeText(initialText));
      return el;
    };

    const h1 = makeNode('h1', 'Makanan dan kopi', 'hero-headline');
    const em = makeNode('em', 'dalam satu keranjang.');
    h1.appendChild(makeText(' '));
    h1.appendChild(em);

    const footerBrand = makeNode('div', 'Atelier Nusantara', 'footer-brand');
    footerBrand.setAttribute('aria-label', 'Stale Footer Label');

    const byId = new Map();
    const getById = (id) => {
      if (!byId.has(id)) {
        const node = makeNode('div');
        node.id = id;
        byId.set(id, node);
      }
      return byId.get(id);
    };

    globalThis.document = {
      readyState: 'complete',
      body: makeNode('body'),
      createElement: (tag) => makeNode(tag),
      createTextNode: (text) => makeText(text),
      getElementById: getById,
      querySelector(sel) {
        if (sel === '.hero-headline') return h1;
        if (sel === '.footer-brand') return footerBrand;
        return null;
      },
      querySelectorAll() { return []; },
      addEventListener() {},
      removeEventListener() {}
    };

    const timelineChain = () => ({
      from() { return this; },
      fromTo() { return this; },
      to() { return this; }
    });

    globalThis.window = {
      document: globalThis.document,
      localStorage: globalThis.localStorage,
      innerWidth: 1280,
      innerHeight: 800,
      location: { protocol: 'https:' },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      addEventListener() {},
      removeEventListener() {},
      gsap: {
        registerPlugin() {},
        context(fn) { fn(); return { revert() {} }; },
        matchMedia() { return { add(_q, cb) { cb({ matches: true }); } }; },
        timeline: timelineChain,
        fromTo() {},
        from() {},
        to() {},
        set() {}
      },
      ScrollTrigger: {
        config() {},
        create() {},
        batch() {},
        refresh() {},
        getAll: () => []
      }
    };
    globalThis.requestAnimationFrame = () => {};

    const minApp = await import('../scripts/app.min.js');
    assert.ok(Array.isArray(minApp.PRODUCTS) && minApp.PRODUCTS.length > 0);

    minApp.renderCatalog();
    const gridHtml = byId.get('product-grid').innerHTML;
    assert.match(gridHtml, /src="https:\/\/images\.unsplash\.com\/[^"]*w=480[^"]*"/);
    assert.match(gridHtml, /srcset="https:\/\/images\.unsplash\.com\/[^"]*320w, https:\/\/images\.unsplash\.com\/[^"]*480w, https:\/\/images\.unsplash\.com\/[^"]*700w"/);
    assert.match(gridHtml, /decoding="async"/);

    minApp.initGSAPAnimations();

    // <h1> preserves aria-label for kinetic words
    assert.equal(h1.getAttribute('aria-label'), 'Makanan dan kopi dalam satu keranjang.');
    assert.ok(h1.querySelectorAll('.kt-word').length >= 4);

    // Non-nameable <div class="footer-brand"> strips aria-label and uses .sr-only full text
    assert.equal(footerBrand.hasAttribute('aria-label'), false);
    assert.equal(footerBrand.childNodes[0].classList.contains('sr-only'), true);
    assert.equal(footerBrand.childNodes[0].textContent, 'Atelier Nusantara');
    assert.equal(footerBrand.querySelectorAll('.kt-word').length, 2);

    const adminMod = await minApp.ensureAdminUI();
    assert.equal(typeof adminMod.submitAdminLogin, 'function');
    assert.equal(typeof adminMod.openAdminDashboardModal, 'function');
  } finally {
    activeTimers.forEach((t) => clearInterval(t));
    globalThis.setInterval = nativeSetInterval;
    globalThis.window = prevWindow;
    globalThis.document = prevDoc;
    globalThis.Node = prevNode;
    globalThis.localStorage = prevStorage;
    globalThis.requestAnimationFrame = prevRaf;
  }
});
