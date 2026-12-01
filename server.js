// Ballistic Fabrication store — replaces BigCommerce. One Node app + one SQLite file on a Render disk.
import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, reindex } from './lib/db.js';
import { catalog, DEFAULT_SHIPPING } from './lib/catalog.js';
import { views, esc } from './lib/views.js';
import { mailer } from './lib/mail.js';
import { stripe, verifyStripeSignature } from './lib/stripe.js';
import { orders as ordersMod, TRACK } from './lib/orders.js';
import { bcClient, importFromBigCommerce } from './lib/bc-import.js';
import { mountAdmin } from './lib/admin.js';
import { mountProtection, finishPendingRestore } from './lib/protect.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
const dataDir = env.DATA_DIR || path.join(__dir, 'data');
const cfg = {
  port: +env.PORT || 3000,
  dataDir, dbFile: env.DB_FILE || path.join(dataDir, 'store.db'),
  publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || `http://localhost:${+env.PORT || 3000}`).replace(/\/$/, ''),
  secret: env.SESSION_SECRET || '',
  adminEmail: (env.ADMIN_EMAIL || '').toLowerCase().trim(), adminPassword: env.ADMIN_PASSWORD || '',
  bcHash: env.BC_STORE_HASH || '', bcToken: env.BC_ACCESS_TOKEN || '', bcApiBase: env.BC_API_BASE || '',
  stripeSecret: env.STRIPE_SECRET_KEY || '', stripePk: env.STRIPE_PUBLISHABLE_KEY || '', stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET || '',
  stripeTaxRate: env.STRIPE_TAX_RATE || '', stripeAutoTax: /^(1|true|yes)$/i.test(env.STRIPE_AUTOMATIC_TAX || ''), stripeApiBase: env.STRIPE_API_BASE || '',
  stripeJs: env.STRIPE_JS || 'https://js.stripe.com/v3/',
  staffEmail: env.STAFF_EMAIL || '', ownerEmail: env.OWNER_EMAIL || env.STAFF_EMAIL || env.ADMIN_EMAIL || '',
  feedKey: env.FEED_KEY || '', uploadDir: path.join(dataDir, 'media')
};
if (!cfg.secret) { cfg.secret = crypto.randomBytes(32).toString('hex'); console.warn('SESSION_SECRET not set: admin sign-ins reset when the server restarts.'); }

finishPendingRestore(cfg.dbFile);
const db = openDb(cfg.dbFile);
const getSetting = k => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value || '';
const setSetting = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v ?? ''));
const getJSON = (k, d = null) => { try { return JSON.parse(getSetting(k)) ?? d; } catch { return d; } };
const setJSON = (k, v) => setSetting(k, JSON.stringify(v));
const logEvent = (who, kind, message, ip = '') => db.prepare('INSERT INTO events (ts, who, kind, message, ip) VALUES (?, ?, ?, ?, ?)').run(new Date().toISOString(), who, kind, message, ip);

const mail = mailer({ smtpUrl: env.SMTP_URL, gmailUser: env.GMAIL_USER, gmailPass: env.GMAIL_APP_PASSWORD,
  from: env.MAIL_FROM || (env.GMAIL_USER ? `Ballistic Fabrication <${env.GMAIL_USER.trim()}>` : ''), staff: cfg.staffEmail });
const pay = cfg.stripeSecret && cfg.stripePk ? stripe({ secretKey: cfg.stripeSecret, apiBase: cfg.stripeApiBase || undefined }) : null;
const bc = cfg.bcHash && cfg.bcToken ? bcClient({ storeHash: cfg.bcHash, token: cfg.bcToken, apiBase: cfg.bcApiBase }) : null;
const cat = catalog(db, getJSON);
const ord = ordersMod({ db, cfg, cat, pay, mail, getJSON, setJSON, logEvent });

/* ---------------- store settings + navigation (cached, cleared on any catalog change) ---------------- */
const ASSET_V = Date.now().toString(36);
let cache = {};
const bust = () => { cache = {}; };
function st() {
  if (cache.st) return cache.st;
  const bcs = getJSON('bc_store', {}) || {};
  cache.st = { name: 'Ballistic Fabrication', phone: bcs.phone || '(520) 888-4441', address: '2010 W. McMillan St, Tucson, AZ 85705', email: '', hours: '',
    announcement: 'In stock, ready to ship — free local pickup in Tucson', chatWidget: 'https://ballistic-hq.onrender.com/widget.js', social: {},
    logo: bcs.logo && !/^http/.test(bcs.logo) ? bcs.logo : '', shipping: DEFAULT_SHIPPING, ...(getJSON('store_settings', {}) || {}), publicUrl: cfg.publicUrl, assetV: ASSET_V };
  return cache.st;
}
function nav() {
  if (cache.nav) return cache.nav;
  const all = db.prepare('SELECT id, parent_id, name, url FROM categories WHERE is_visible = 1 ORDER BY sort_order, name').all();
  const by = new Map(all.map(c => [c.id, { ...c, children: [] }]));
  const roots = [];
  for (const c of by.values()) (c.parent_id && by.get(c.parent_id) ? by.get(c.parent_id).children : roots).push(c);
  cache.nav = roots; cache.catMap = by;
  return roots;
}
const catMap = () => (nav(), cache.catMap);
const footerPages = () => cache.pages || (cache.pages = db.prepare('SELECT name, url FROM pages WHERE is_visible = 1 AND in_menu = 1 AND type NOT IN (\'link\', \'contact_form\') ORDER BY sort, name').all());
const V = views({ st, nav, pages: footerPages });

function descendants(id) {
  return db.prepare(`WITH RECURSIVE t(id) AS (SELECT ? UNION SELECT c.id FROM categories c JOIN t ON c.parent_id = t.id) SELECT id FROM t`).all(id).map(r => r.id);
}
function catCount(id) {
  const k = 'cc' + id; if (cache[k] != null) return cache[k];
  const ids = descendants(id);
  return (cache[k] = db.prepare(`SELECT COUNT(DISTINCT pc.product_id) n FROM product_categories pc JOIN products p ON p.id = pc.product_id WHERE p.is_visible = 1 AND pc.category_id IN (${ids.join(',')})`).get().n);
}
function trailFor(c) {
  const out = []; let x = c; const m = catMap();
  while (x) { out.unshift({ name: x.name, url: x.url }); x = x.parent_id ? m.get(x.parent_id) : null; }
  return out;
}

/* ---------------- product listing query ---------------- */
const PRICE = 'CASE WHEN p.sale_price > 0 AND p.sale_price < p.price THEN p.sale_price ELSE (SELECT COALESCE(MIN(CASE WHEN v.sale_price > 0 THEN v.sale_price ELSE COALESCE(NULLIF(v.price, 0), p.price) END), p.price) FROM variants v WHERE v.product_id = p.id) END';
const INSTOCK = "(p.availability != 'disabled' AND (p.inventory_tracking = 'none' OR (p.inventory_tracking = 'product' AND p.inventory_level > 0) OR (p.inventory_tracking = 'variant' AND EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND v.inventory_level > 0 AND v.purchasing_disabled = 0))))";
function readFilters(req) {
  const q = req.query, num = v => (v === '' || v == null || isNaN(+v) ? '' : Math.max(0, +v));
  return { sort: ['featured', 'best', 'new', 'price-asc', 'price-desc', 'name', 'relevance'].includes(q.sort) ? q.sort : '', brand: /^\d+$/.test(q.brand || '') ? +q.brand : '', stock: q.stock ? 1 : '', min: num(q.min), max: num(q.max), q: String(q.q || '').slice(0, 100), page: Math.max(1, Math.min(500, +q.page || 1)) };
}
function list({ catIds, brandId, ids, f, per = 24, defaultSort = 'featured' }) {
  const where = ['p.is_visible = 1'], args = [];
  if (catIds) where.push(`p.id IN (SELECT product_id FROM product_categories WHERE category_id IN (${catIds.join(',')}))`);
  if (brandId) { where.push('p.brand_id = ?'); args.push(brandId); }
  if (ids) where.push(ids.length ? `p.id IN (${ids.join(',')})` : '0');
  const facetWhere = where.join(' AND '), facetArgs = [...args];
  if (f.brand) { where.push('p.brand_id = ?'); args.push(f.brand); }
  if (f.stock) where.push(INSTOCK);
  if (f.min !== '') { where.push(`${PRICE} >= ?`); args.push(f.min); }
  if (f.max !== '') { where.push(`${PRICE} <= ?`); args.push(f.max); }
  const sort = f.sort || defaultSort;
  const order = { featured: 'p.is_featured DESC, p.sort_order, p.total_sold DESC, p.name', best: 'p.total_sold DESC, p.name', new: 'p.date_created DESC, p.id DESC',
    'price-asc': `${PRICE} ASC`, 'price-desc': `${PRICE} DESC`, name: 'p.name COLLATE NOCASE', relevance: ids?.length ? `CASE p.id ${ids.map((id, i) => `WHEN ${id} THEN ${i}`).join(' ')} END` : 'p.name' }[sort];
  const W = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) n FROM products p WHERE ${W}`).get(...args).n;
  const rows = db.prepare(`SELECT p.* FROM products p WHERE ${W} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, per, (f.page - 1) * per);
  const brands = db.prepare(`SELECT b.id, b.name, COUNT(*) n FROM products p JOIN brands b ON b.id = p.brand_id WHERE ${facetWhere} GROUP BY b.id ORDER BY n DESC, b.name LIMIT 30`).all(...facetArgs);
  return { items: rows.map(cat.summary), total, facets: { brands }, f: { ...f, sort } };
}
function searchIds(q, limit = 600) {
  const words = String(q).toLowerCase().replace(/["*():^]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 8);
  if (!words.length) return [];
  const expr = words.map(w => `"${w.replace(/"/g, '')}"*`).join(' ');
  try { return db.prepare('SELECT rowid id FROM search WHERE search MATCH ? ORDER BY bm25(search, 10, 8, 3, 2, 4, 1) LIMIT ?').all(expr, limit).map(r => r.id); }
  catch { return []; }
}

/* ---------------- app ---------------- */
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'SAMEORIGIN' });
  if (!st().launched) res.set('X-Robots-Tag', 'noindex'); // preview address stays out of Google until launch
  next();
});
app.post('/stripe/webhook', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  const raw = req.body.toString('utf8');
  if (!verifyStripeSignature(raw, req.get('stripe-signature'), cfg.stripeWebhookSecret)) return res.status(400).send('bad signature');
  const ev = JSON.parse(raw);
  if (/^checkout\.session\.(completed|async_payment_succeeded)$/.test(ev.type)) await ord.finalize(ev.data.object.id, 'webhook').catch(e => console.error('webhook finalize', e.message));
  res.json({ received: true });
});
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));
app.use('/s', express.static(path.join(__dir, 'public'), { maxAge: '30d', immutable: true }));
app.use('/media', express.static(path.join(dataDir, 'media'), { maxAge: '365d', immutable: true }));
app.get('/favicon.png', (req, res) => res.sendFile(path.join(__dir, 'public/favicon.png')));
app.get('/favicon.ico', (req, res) => res.sendFile(path.join(__dir, 'public/favicon.png')));
app.get('/healthz', (req, res) => res.json({ ok: true, products: db.prepare('SELECT COUNT(*) n FROM products').get().n }));

const html = (res, body, code = 200) => res.status(code).type('html').set('Cache-Control', 'no-cache').send(body);
const hits = new Map();
function limited(req, key, max, ms) {
  const k = key + req.ip, h = (hits.get(k) || []).filter(t => Date.now() - t < ms); h.push(Date.now()); hits.set(k, h); return h.length > max;
}

app.get('/robots.txt', (req, res) => res.type('text').send(st().launched ? `User-agent: *\nDisallow: /cart\nDisallow: /checkout\nDisallow: /admin\nDisallow: /api/\nDisallow: /search\nSitemap: ${cfg.publicUrl}/sitemap.xml\n` : 'User-agent: *\nDisallow: /\n'));
app.get(['/sitemap.xml', '/xmlsitemap.php', '/sitemap.php'], (req, res) => {
  const u = (loc, mod) => `<url><loc>${esc(cfg.publicUrl + loc)}</loc>${mod ? `<lastmod>${String(mod).slice(0, 10)}</lastmod>` : ''}</url>`;
  const parts = [u('/'), u('/brands/'), u('/contact'),
    ...db.prepare('SELECT url FROM categories WHERE is_visible = 1').all().map(r => u(r.url)),
    ...db.prepare('SELECT url, date_modified FROM products WHERE is_visible = 1').all().map(r => u(r.url, r.date_modified)),
    ...db.prepare('SELECT url FROM brands').all().map(r => u(r.url)),
    ...db.prepare("SELECT url FROM pages WHERE is_visible = 1 AND type != 'link'").all().map(r => u(r.url))];
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${parts.join('')}</urlset>`);
});

/* home */
app.get('/', (req, res) => {
  if (cache.home) return html(res, cache.home);
  const pick = sql => db.prepare(`SELECT * FROM products p WHERE p.is_visible = 1 AND ${INSTOCK} ${sql} LIMIT 12`).all().map(cat.summary);
  const featured = pick('AND p.is_featured = 1 ORDER BY p.sort_order, p.total_sold DESC');
  const best = pick('ORDER BY p.total_sold DESC');
  const newest = pick('ORDER BY p.date_created DESC, p.id DESC');
  const tree = nav();
  const platRoot = [...catMap().values()].find(c => /platform|vehicle specific/i.test(c.name));
  const platforms = (platRoot ? platRoot.children : []).map(c => ({ name: c.name, url: c.url, count: catCount(c.id) })).filter(c => c.count);
  const tiles = tree.map(c => {
    const row = db.prepare('SELECT image_url FROM categories WHERE id = ?').get(c.id);
    let img = row?.image_url || '';
    if (!img) { const ids = descendants(c.id); const p = db.prepare(`SELECT p.id FROM products p JOIN product_categories pc ON pc.product_id = p.id WHERE pc.category_id IN (${ids.join(',')}) AND p.is_visible = 1 ORDER BY p.is_featured DESC, p.total_sold DESC LIMIT 1`).get(); img = p ? cat.thumb(p.id) : ''; }
    return { name: c.name, url: c.url, img, count: catCount(c.id) };
  }).filter(t => t.count);
  const brandList = db.prepare("SELECT b.*, COUNT(p.id) n FROM brands b JOIN products p ON p.brand_id = b.id AND p.is_visible = 1 GROUP BY b.id ORDER BY n DESC LIMIT 12").all();
  const reviews = db.prepare("SELECT r.*, p.name product, p.url FROM reviews r JOIN products p ON p.id = r.product_id WHERE r.status = 'approved' AND r.rating >= 4 AND length(r.text) > 40 ORDER BY r.date DESC LIMIT 3").all();
  cache.home = V.home({ featured: featured.length ? featured : best, newest, best, platforms, tiles, brandList, reviews });
  html(res, cache.home);
});

/* search */
app.get(['/search', '/search.php'], (req, res) => {
  if (req.path === '/search.php') return res.redirect(301, '/search?q=' + encodeURIComponent(req.query.search_query || req.query.q || ''));
  const f = readFilters(req);
  if (!f.q) return html(res, V.listing({ kind: 'search', title: 'Search', url: '/search', trail: [{ name: 'Search' }], items: [], total: 0, page: 1, per: 24, f, facets: { brands: [] } }));
  const exact = db.prepare('SELECT url FROM products WHERE is_visible = 1 AND (sku = ? COLLATE NOCASE OR id IN (SELECT product_id FROM variants WHERE sku = ? COLLATE NOCASE)) LIMIT 2').all(f.q.trim(), f.q.trim());
  if (exact.length === 1 && !req.query.page && !req.query.sort) return res.redirect(302, exact[0].url); // typed an exact part number
  const ids = searchIds(f.q);
  const r = list({ ids, f, defaultSort: 'relevance' });
  html(res, V.listing({ kind: 'search', title: `Results for “${f.q}”`, url: '/search', trail: [{ name: 'Search' }], ...r, page: f.page, per: 24, canonical: null }));
});
app.get('/api/suggest', (req, res) => {
  const q = String(req.query.q || '').slice(0, 60);
  if (q.length < 2) return res.json({ products: [], categories: [] });
  const ids = searchIds(q, 6);
  const products = ids.map(id => cat.q.product.get(id)).filter(Boolean).map(cat.summary).map(s => ({ name: s.name, url: s.url, img: s.img, sku: s.sku, price: s.min, max: s.max }));
  const categories = db.prepare('SELECT name, url FROM categories WHERE is_visible = 1 AND name LIKE ? ORDER BY length(name) LIMIT 4').all(`%${q}%`);
  res.set('Cache-Control', 'public, max-age=60').json({ products, categories });
});

/* brands */
app.get(['/brands', '/brands/'], (req, res) => html(res, V.brandsPage(db.prepare('SELECT b.*, COUNT(p.id) n FROM brands b JOIN products p ON p.brand_id = b.id AND p.is_visible = 1 GROUP BY b.id ORDER BY b.name').all())));
app.get(/^\/brands\/(.+)\.html$/i, (req, res, next) => { // old BigCommerce brand links: /brands/Method-Wheels.html
  const name = decodeURIComponent(req.params[0]).replace(/%2d/gi, '-').replace(/-/g, ' ');
  const b = db.prepare("SELECT url FROM brands WHERE replace(replace(name, '-', ' '), '&', '&') = ? COLLATE NOCASE").get(name.replace(/%26/g, '&'));
  b && b.url.toLowerCase() !== req.path.toLowerCase() ? res.redirect(301, b.url) : next();
});

/* cart + checkout */
app.get(['/cart', '/cart.php'], (req, res) => req.path === '/cart.php' ? res.redirect(301, '/cart') : html(res, V.cartPage()));
app.post('/api/cart', (req, res) => {
  const cart = cat.priceCart(req.body?.lines);
  res.json({ ...cart, checkoutOn: !!pay, pickupOn: cart.shipping.some(s => s.pickup) });
});
app.post('/api/quick/:pid', (req, res) => { // "Add" from a product card (single-variant items only)
  const r = cat.priceLine({ pid: +req.params.pid, qty: 1 });
  r.error && r.blocked !== false && !r.key ? res.status(400).json({ error: r.error }) : res.json(r);
});
app.get('/checkout', (req, res) => html(res, V.checkoutPage(cfg.stripePk, cfg.stripeJs)));
app.post('/api/checkout', async (req, res) => {
  if (limited(req, 'co', 30, 600000)) return res.status(429).json({ error: 'Too many tries. Please wait a few minutes.' });
  try { res.json(await ord.createSession({ lines: req.body?.lines, pickup: !!req.body?.pickup, email: String(req.body?.email || '').slice(0, 200) || undefined })); }
  catch (e) { console.error('checkout:', e.message); res.status(400).json({ error: e.message.replace(/^Stripe: /, 'Payment setup failed: ') }); }
});
app.get('/checkout/complete', async (req, res) => {
  const sid = String(req.query.session_id || '');
  let o = null;
  try { if (sid && pay) o = await ord.finalize(sid); } catch (e) { console.error('complete:', e.message); }
  if (!o) return html(res, V.layout({ title: 'Payment', noindex: true, body: `<div class="wrap narrow"><h1 class="page-h">We’re confirming your payment…</h1><p>This usually takes a few seconds. If you were charged, your order is safe — you’ll get an email receipt. <a href="/checkout/complete?session_id=${esc(sid)}">Check again</a> or call ${esc(st().phone)}.</p></div>` }));
  html(res, V.layout({ title: `Order #${o.id}`, noindex: true, body: V.orderView(o, { fresh: true }) + '<script>try{localStorage.removeItem("bf_cart")}catch(e){}</script>' }));
});
app.get(['/order-status', '/login.php', '/account.php', '/orderstatus.php'], (req, res) => {
  if (req.path !== '/order-status') return res.redirect(301, '/order-status');
  const { o, email, k } = req.query;
  if (!o) return html(res, V.layout({ title: 'Order status', noindex: true, body: V.orderStatusForm() }));
  if (limited(req, 'os', 20, 600000)) return html(res, V.layout({ title: 'Order status', noindex: true, body: V.orderStatusForm('Too many lookups. Please wait a few minutes.') }), 429);
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(+o);
  const ok = row && ((k && row.lookup === k) || (email && row.email === String(email).trim().toLowerCase()));
  if (!ok) return html(res, V.layout({ title: 'Order status', noindex: true, body: V.orderStatusForm('We couldn’t find an order with that number and email.', req.query) }));
  row.trackUrl = row.carrier && TRACK[row.carrier] && row.tracking ? TRACK[row.carrier](row.tracking) : '';
  html(res, V.layout({ title: `Order #${row.id}`, noindex: true, body: V.orderView(row) }));
});

/* contact + newsletter */
app.get(['/contact', '/contact-us', '/contact-us/'], (req, res) => req.path === '/contact' ? html(res, V.contactPage(req.query.sent)) : res.redirect(301, '/contact'));
app.post('/contact', (req, res) => {
  const b = req.body || {};
  if (b.website || limited(req, 'ct', 5, 3600000)) return res.redirect(303, '/contact?sent=1'); // bots / floods
  const name = String(b.name || '').slice(0, 120), email = String(b.email || '').slice(0, 200), phone = String(b.phone || '').slice(0, 40), body = String(b.body || '').slice(0, 5000);
  if (!email || !body) return res.redirect(303, '/contact');
  db.prepare('INSERT INTO messages (created, name, email, phone, subject, body) VALUES (?, ?, ?, ?, ?, ?)').run(new Date().toISOString(), name, email, phone, 'Website contact form', body);
  mail.staff(`Website message from ${name}`, `${name} <${email}> ${phone}\n\n${body}\n\n${cfg.publicUrl}/admin#messages`);
  res.redirect(303, '/contact?sent=1');
});
app.post('/api/subscribe', (req, res) => {
  const e = String(req.body?.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) || limited(req, 'sub', 10, 3600000)) return res.status(400).json({ error: 'Enter a valid email.' });
  db.prepare('INSERT OR IGNORE INTO subscribers (email, created) VALUES (?, ?)').run(e, new Date().toISOString());
  res.json({ ok: true });
});

/* Ballistic HQ / other tools can read new orders: GET /api/feed/orders?since=<id> with header X-Feed-Key */
app.get('/api/feed/orders', (req, res) => {
  const k = String(req.get('x-feed-key') || '');
  if (!cfg.feedKey || k.length !== cfg.feedKey.length || !crypto.timingSafeEqual(Buffer.from(k), Buffer.from(cfg.feedKey))) return res.status(401).json({ error: 'Wrong key' });
  const rows = db.prepare('SELECT * FROM orders WHERE id > ? ORDER BY id LIMIT 200').all(+req.query.since || 0);
  res.json(rows.map(o => ({ ...o, ship: JSON.parse(o.ship), bill: JSON.parse(o.bill), items: JSON.parse(o.items), lookup: undefined })));
});

/* admin + backups */
const protection = mountProtection(app, { db, cfg, mail, logEvent, getSetting, setSetting });
const admin = mountAdmin(app, { db, cfg, cat, ord, mail, bc, getJSON, setJSON, logEvent, bust, protection, reindex, runImport });

/* everything else: product, category, brand and page URLs (same paths as on BigCommerce), then old redirects */
app.get('*', (req, res) => {
  let p = decodeURIComponent(req.path);
  const variants = [p, p.endsWith('/') ? p.slice(0, -1) : p + '/'];
  for (const u of variants) {
    const prod = cat.q.byUrl.get(u);
    if (prod && prod.is_visible) {
      if (u !== p) return res.redirect(301, u);
      const full = cat.full(prod);
      const c0 = full.categories.sort((a, b) => b.parent_id - a.parent_id)[0];
      const trail = [...(c0 ? trailFor(catMap().get(c0.id) || c0) : []), { name: prod.name }];
      let rel = db.prepare('SELECT p.* FROM related r JOIN products p ON p.id = r.related_id WHERE r.product_id = ? AND p.is_visible = 1 LIMIT 8').all(prod.id);
      if (rel.length < 4 && c0) rel = rel.concat(db.prepare(`SELECT p.* FROM products p JOIN product_categories pc ON pc.product_id = p.id WHERE pc.category_id = ? AND p.id != ? AND p.is_visible = 1 AND ${INSTOCK} ORDER BY p.total_sold DESC LIMIT ?`).all(c0.id, prod.id, 8 - rel.length)).filter((x, i, a) => a.findIndex(y => y.id === x.id) === i);
      db.prepare('UPDATE products SET views = views + 1 WHERE id = ?').run(prod.id);
      return html(res, V.product(full, { related: rel.slice(0, 8).map(cat.summary), trail }));
    }
    const c = db.prepare('SELECT * FROM categories WHERE url = ? COLLATE NOCASE AND is_visible = 1').get(u);
    if (c) {
      if (u !== p) return res.redirect(301, u);
      const f = readFilters(req), node = catMap().get(c.id);
      const r = list({ catIds: descendants(c.id), f });
      const subs = (node?.children || []).map(k => ({ name: k.name, url: k.url, count: catCount(k.id) })).filter(k => k.count);
      return html(res, V.listing({ kind: 'category', title: c.name, desc: c.description, url: c.url, trail: trailFor(node || c), subs, ...r, page: f.page, per: 24, image: c.image_url }));
    }
    const b = db.prepare('SELECT * FROM brands WHERE url = ? COLLATE NOCASE').get(u);
    if (b) {
      if (u !== p) return res.redirect(301, u);
      const f = readFilters(req), r = list({ brandId: b.id, f });
      return html(res, V.listing({ kind: 'brand', title: b.name, desc: b.meta_desc, url: b.url, trail: [{ name: 'Brands', url: '/brands/' }, { name: b.name }], ...r, page: f.page, per: 24, image: b.image_url }));
    }
    const pg = db.prepare('SELECT * FROM pages WHERE url = ? COLLATE NOCASE AND is_visible = 1').get(u);
    if (pg) {
      if (pg.type === 'link') return res.redirect(302, pg.body || '/');
      if (/contact/i.test(pg.type || '')) return res.redirect(301, '/contact');
      return html(res, V.staticPage(pg));
    }
  }
  const red = db.prepare('SELECT to_url FROM redirects WHERE from_path = ? OR from_path = ?').get(p.toLowerCase(), variants[1].toLowerCase());
  if (red) return res.redirect(301, red.to_url);
  if (/\.php$/i.test(p) || p === '/compare') return res.redirect(302, '/');
  html(res, V.notFound(p.replace(/[/-]+/g, ' ').trim()), 404);
});
app.use((err, req, res, next) => { console.error(err); res.status(500).type('html').send('<h1>Something went wrong</h1><p>Please try again, or call (520) 888-4441.</p>'); });

/* ---------------- start ---------------- */
let importing = null;
async function runImport(who = 'system') {
  if (!bc) throw new Error('BigCommerce isn’t connected (BC_STORE_HASH and BC_ACCESS_TOKEN).');
  if (importing) return importing;
  const logLines = [];
  importing = importFromBigCommerce({ db, bc, dataDir, log: m => { console.log(m); logLines.push(m); setJSON('import_log', { at: Date.now(), running: true, lines: logLines.slice(-40) }); } })
    .then(stats => { bust(); logEvent(who, 'import', 'Copied catalog from BigCommerce: ' + JSON.stringify(stats)); setJSON('import_log', { at: Date.now(), running: false, lines: logLines.slice(-40) }); setTimeout(bust, 120000); setTimeout(bust, 900000); return stats; })
    .catch(e => { logEvent(who, 'import', 'Import FAILED: ' + e.message); setJSON('import_log', { at: Date.now(), running: false, error: e.message, lines: logLines.slice(-40) }); throw e; })
    .finally(() => { importing = null; });
  return importing;
}
app.listen(cfg.port, () => {
  console.log(`Ballistic store on ${cfg.publicUrl} (port ${cfg.port}). Stripe ${pay ? 'ON' : 'off'}, BigCommerce ${bc ? 'connected' : 'not connected'}, email ${mail.enabled ? 'ON' : 'off'}.`);
  admin.ensureOwner();
  protection.start();
  const n = db.prepare('SELECT COUNT(*) n FROM products').get().n;
  if (!n && bc) runImport('first start').catch(e => console.error('First import failed:', e.message));
  if (pay) { setTimeout(() => ord.sweep(), 20000); setInterval(() => ord.sweep(), 5 * 60000); }
});
