// Ballistic Fabrication store — replaces BigCommerce. One Node app + one SQLite file on a Render disk.
import express from 'express';
import compression from 'compression';
import { shipPlan, arrival, fmtDay } from './lib/ship.js';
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
import { removeOtherStorefronts } from './lib/cleanup.js';
import { mountHqLink } from './lib/hq-link.js';
import { famOf, famScore, rankForProduct } from './lib/axle.js';
import { shipRates } from './lib/ship-rates.js';
import { DEFAULT_TIERS, OLD_MADE_UP_TIERS } from './lib/customers.js';
import { bcClient, importFromBigCommerce, importCustomersAndOrders, liveChannel, customerScope, importNews } from './lib/bc-import.js';
import { fitment, importFromApa, slugify } from './lib/fitment.js';
import { customers } from './lib/customers.js';
import { importStorefrontPart } from './lib/storefront-import.js';
import { mirrorImages } from './lib/bc-import.js';
import { mountAdmin } from './lib/admin.js';
import { paypal } from './lib/paypal.js';
import { syncFromHq } from './lib/hq-stock.js';
import { mountProtection, finishPendingRestore } from './lib/protect.js';
import { axleBuilder } from './lib/axle.js';
import { axleSvg } from './lib/axle-art.js';
import { visits, PRIVACY_NOTE } from './lib/visits.js';
import { addressCheck } from './lib/address-check.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
const dataDir = env.DATA_DIR || path.join(__dir, 'data');
const cfg = {
  port: +env.PORT || 3000,
  dataDir, dbFile: env.DB_FILE || path.join(dataDir, 'store.db'),
  publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || `http://localhost:${+env.PORT || 3000}`).replace(/\/$/, ''),
  secret: env.SESSION_SECRET || '', taxPapersKey: env.TAX_PAPERS_KEY || '',
  adminEmail: (env.ADMIN_EMAIL || '').toLowerCase().trim(), adminPassword: env.ADMIN_PASSWORD || '',
  bcHash: env.BC_STORE_HASH || '', bcToken: env.BC_ACCESS_TOKEN || '', bcApiBase: env.BC_API_BASE || '',
  stripeSecret: env.STRIPE_SECRET_KEY || '', stripePk: env.STRIPE_PUBLISHABLE_KEY || '', stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET || '',
  stripeTaxRate: env.STRIPE_TAX_RATE || '', stripeAutoTax: /^(1|true|yes)$/i.test(env.STRIPE_AUTOMATIC_TAX || ''), stripeApiBase: env.STRIPE_API_BASE || '',
  stripeJs: env.STRIPE_JS || 'https://js.stripe.com/v3/',
  hqUrl: (env.HQ_URL || 'https://ballistic-hq.onrender.com').replace(/\/$/, ''), hqStockKey: env.HQ_STOCK_KEY || '',
  paypalClientId: env.PAYPAL_CLIENT_ID || '', paypalSecret: env.PAYPAL_SECRET || '', paypalEnv: /sandbox/i.test(env.PAYPAL_ENV || '') ? 'sandbox' : 'live', paypalApiBase: env.PAYPAL_API_BASE || '', paypalJs: env.PAYPAL_JS || 'https://www.paypal.com/sdk/js',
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
// live UPS rates through ShipStation (the stand-in address is for tests only, never on Render)
const upsRates = shipRates({ key: env.SHIPSTATION_API_KEY, secret: env.SHIPSTATION_API_SECRET, base: env.SHIPSTATION_BASE && !env.RENDER ? env.SHIPSTATION_BASE : undefined });
const bc = cfg.bcHash && cfg.bcToken ? bcClient({ storeHash: cfg.bcHash, token: cfg.bcToken, apiBase: cfg.bcApiBase }) : null;
const cat = catalog(db, getJSON);
const pp = cfg.paypalClientId && cfg.paypalSecret ? paypal({ clientId: cfg.paypalClientId, secret: cfg.paypalSecret, env: cfg.paypalEnv, apiBase: cfg.paypalApiBase || undefined }) : null;
const ord = ordersMod({ db, cfg, cat, pay, pp, mail, getJSON, setJSON, logEvent, reviewOn: () => String(env.HQ_LINK_KEY || '').length >= 24 && !!(getJSON('hq_link', {}) || {}).review });
const fit = fitment(db);
const C = customers({ db, cfg, mail, getJSON, logEvent });

/* ---------------- store settings + navigation (cached, cleared on any catalog change) ---------------- */
const ASSET_V = Date.now().toString(36);
let cache = {}, counting = false; // counting: is visitor counting on (set once lib/visits.js has started)
const bust = () => { cache = {}; };
function st() {
  if (cache.st) return cache.st;
  const bcs = getJSON('bc_store', {}) || {};
  cache.st = { name: 'Ballistic Fabrication', phone: bcs.phone || '(520) 888-4441', address: '2010 W. McMillan St, Tucson, AZ 85705', email: '', hours: '',
    announcement: 'In stock, ready to ship — free local pickup in Tucson', chatWidget: 'https://ballistic-hq.onrender.com/widget.js', social: {},
    logo: '/s/logo-96.png', shipping: DEFAULT_SHIPPING, ...(getJSON('store_settings', {}) || {}), publicUrl: cfg.publicUrl, assetV: ASSET_V };
  cache.st.counting = counting;
  cache.st.legalName = cache.st.legalName || 'Ballistic Fabrication';
  cache.st.payWith = [pay && 'cards', pp && 'PayPal', pay && cache.st.financing && 'Affirm'].filter(Boolean);
  cache.st.hasKits = kits().some(k => k.items.length);
  cache.st.hasDeals = dealIds().length > 0;
  return cache.st;
}
function nav() {
  if (cache.nav) return cache.nav;
  const all = db.prepare('SELECT id, parent_id, name, url FROM categories WHERE is_visible = 1 ORDER BY sort_order, name').all();
  const by = new Map(all.map(c => [c.id, { ...c, children: [] }]));
  const roots = [], strays = [];
  for (const c of by.values()) (c.parent_id ? (by.get(c.parent_id) ? by.get(c.parent_id).children : strays) : roots).push(c);
  cache.catMap = by;
  // hide empty categories from menus (their pages still open)
  const prune = list => list.filter(c => catCount(c.id) > 0).map(c => ({ ...c, children: prune(c.children) }));
  cache.nav = prune(roots);
  // A category whose parent is hidden (or gone) used to show as its own top-level menu item, which filled the menu
  // with dozens of resale categories. They now sit together under "More parts", grouped by that hidden parent's name.
  const hidden = new Map(db.prepare('SELECT id, name FROM categories WHERE is_visible = 0').all().map(c => [c.id, c.name]));
  const groups = new Map();
  for (const c of prune(strays)) { const g = hidden.get(c.parent_id) || 'Other parts'; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(c); }
  cache.more = [...groups.entries()].map(([name, items]) => ({ name, items })).sort((a, b) => a.name.localeCompare(b.name));
  return cache.nav;
}
const moreNav = () => (nav(), cache.more);
const catMap = () => (nav(), cache.catMap);
const PLACEHOLDER = /To edit this page, log in to your control panel/i;
// BigCommerce's "visible" flag on a page only means "show it in the menu": the live site answers hidden pages by address too
// (its own footer links Shipping & Returns to a hidden page). So a page is served whenever it has text, and the footer lists
// the pages picked for it (in_menu) or shown in BigCommerce's menu, minus the ones that are not reading pages.
const NOT_FOOTER = /search|klarna|release notes|registration|^blog$|^reviews$|mobile terms/i;
const footerPages = () => cache.pages || (cache.pages = db.prepare("SELECT name, url, body FROM pages WHERE (is_visible = 1 OR in_menu = 1) AND type NOT IN ('link', 'post') AND url NOT LIKE '%contact%' ORDER BY sort, name").all().filter(p => p.body && p.body.replace(/<[^>]+>/g, '').trim().length > 40 && !PLACEHOLDER.test(p.body) && !NOT_FOOTER.test(p.name)).slice(0, 8).map(({ name, url }) => ({ name, url })));
const AB = axleBuilder({ db, cat, catMap: () => catMap(), descendants: id => descendants(id), catCount: id => catCount(id), settings: () => st() });
const axleList = () => cache.axles || (cache.axles = AB.axles().map(a => ({ ...a, count: AB.build(a).total || a.count }))); // the same count the builder page shows
const hasNews = () => cache.news ?? (cache.news = !!db.prepare("SELECT 1 FROM pages WHERE type = 'post' AND is_visible = 1 LIMIT 1").get());
const V = views({ st, nav, pages: footerPages, axles: axleList, more: moreNav, axleSvg, news: hasNews });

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
  return { sort: ['featured', 'best', 'new', 'price-asc', 'price-desc', 'name', 'relevance'].includes(q.sort) ? q.sort : '', brand: /^\d+$/.test(q.brand || '') ? +q.brand : '', stock: q.stock ? 1 : '', min: num(q.min), max: num(q.max), q: String(q.q || '').slice(0, 100), type: String(q.type || '').slice(0, 80), page: Math.max(1, Math.min(500, +q.page || 1)) };
}
function list({ catIds, brandId, ids, f, per = 24, defaultSort = 'featured', veh = null }) {
  const where = ['p.is_visible = 1'], args = [];
  if (veh && f.type) { const w = fit.valid(veh) ? 1 : 0; if (w) { where.push(`p.id IN (SELECT product_id FROM fitment WHERE parttype = ? AND year = ? AND make = ? AND model = ?)`); args.push(f.type, +veh.year, veh.make, veh.model); } }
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

/* ---------------- rig (axle/platform the shopper picked), kits, bundles ---------------- */
const cookieOf = (req, k) => (String(req.headers.cookie || '').match(new RegExp('(?:^|; )' + k + '=([^;]*)')) || [])[1];
function rigFor(req) {
  const id = +cookieOf(req, 'bf_rig'); if (!id) return null;
  const c = catMap().get(id); if (!c) return null;
  const k = 'rig' + id;
  if (!cache[k]) cache[k] = new Set(db.prepare(`SELECT product_id FROM product_categories WHERE category_id IN (${descendants(id).join(',')})`).all().map(r => r.product_id));
  return { id, name: c.name.replace(/\s*specific$/i, ''), ids: cache[k] };
}
function vehicleFor(req) {
  const raw = decodeURIComponent(cookieOf(req, 'bf_veh') || ''); if (!raw) return null;
  const [year, make, model, submodel] = raw.split('|'); const v = { year: +year, make, model, submodel: submodel || '' };
  if (!fit.valid(v)) return null;
  const k = 'veh' + raw; if (!cache[k]) cache[k] = new Set(fit.productIds(v));
  return { v, name: [v.year, v.model].join(' '), ids: cache[k] };
}
const markFits = (items, rig, req) => {
  const veh = req ? vehicleFor(req) : null;
  return items.map(s => veh && veh.ids.has(s.id) ? { ...s, fits: veh.name } : rig && rig.ids.has(s.id) ? { ...s, fits: rig.name } : s);
};
function resolveSku(sku) {
  sku = String(sku || '').trim(); if (!sku) return null;
  const p = db.prepare('SELECT * FROM products WHERE sku = ? COLLATE NOCASE AND is_visible = 1').get(sku);
  if (p) return { p, v: null };
  const v = db.prepare('SELECT v.* FROM variants v JOIN products p ON p.id = v.product_id WHERE v.sku = ? COLLATE NOCASE AND p.is_visible = 1').get(sku);
  return v ? { p: cat.q.product.get(v.product_id), v } : null;
}
function kits() {
  if (cache.kits) return cache.kits;
  return (cache.kits = (st().kits || []).filter(k => k.title && k.slug).map(k => {
    const items = String(k.skus || '').split(/[\n,;]+/).map(x => x.trim()).filter(Boolean).map(x => {
      const [sku, q] = x.split(/\s*[x×*]\s*|\s+/i); const r = resolveSku(sku); if (!r) return null;
      const s = cat.summary(r.p), price = r.v ? cat.unitPrice(r.p, r.v) : s.min;
      return { ...s, sku: r.v?.sku || s.sku, vid: r.v?.id || null, min: price, max: r.v ? price : s.max, hasOptions: r.v ? false : s.hasOptions, inStock: r.v ? cat.stockOf(r.p, r.v) > 0 : s.inStock, qty: Math.max(1, +q || 1) };
    }).filter(Boolean);
    return { ...k, items, total: Math.round(items.reduce((t, i) => t + i.min * i.qty, 0) * 100) / 100, img: k.img || items[0]?.img || '' };
  }).filter(k => k.items.length));
}
function bundleFor(prod) {
  const picks = [];
  const co = db.prepare(`SELECT json_extract(j.value, '$.pid') pid, COUNT(*) n FROM orders o, json_each(o.items) j WHERE o.items LIKE ? AND json_extract(j.value, '$.pid') != ? GROUP BY pid ORDER BY n DESC LIMIT 6`).all(`%"pid":${prod.id},%`, prod.id);
  for (const r of co) picks.push(r.pid);
  const mine = famOf(prod.name);
  for (const r of db.prepare('SELECT related_id FROM related WHERE product_id = ?').all(prod.id)) { const rp = cat.q.product.get(r.related_id); if (rp && famScore(mine, rp.name) > 0) picks.push(r.related_id); } // not a part for a different axle
  const out = [];
  // only parts that can go in the cart from here: a part with options is chosen on its own page
  for (const id of [...new Set(picks)]) { const p = cat.q.product.get(id); if (p && p.is_visible) { const s = cat.summary(p); if (s.inStock && !s.hasOptions) out.push(s); } if (out.length >= 2) break; }
  return out.length ? [cat.summary(prod), ...out] : [];
}
function deliveryFor(prod) {
  const S = st(), plan = shipPlan(S);
  const opts = cat.shippingOptions({ weight: prod.free_shipping || prod.fixed_shipping ? 0 : prod.weight, subtotal: cat.summary(prod).min, fixedShip: prod.fixed_shipping || 0, allFree: !!prod.free_shipping });
  const left = plan.cutoffAt ? Math.max(0, plan.cutoffAt - Date.now()) : 0;
  return { today: plan.today, cutoffAt: plan.cutoffAt?.toISOString() || '', left: `${Math.floor(left / 3600000)} hr ${Math.floor(left % 3600000 / 60000)} min`, shipDay: fmtDay(plan.shipDate),
    options: opts.map(o => ({ ...o, arrive: o.pickup ? '' : arrival(plan, o.days) })), freeOver: (S.shipping?.methods || []).find(m => m.free_over > 0)?.free_over || 0,
    freight: !opts.some(o => !o.pickup) };
}

/* ---------------- visitor counting (lib/visits.js): our own, in its own small file, no names ---------------- */
const VISITS = visits({ file: path.join(path.dirname(path.resolve(cfg.dbFile)), 'visits.db'), prefix: 'bf', publicUrl: cfg.publicUrl, secret: cfg.secret, maxMB: 40, stepKind: 'product', groupKind: 'view',
  staff: req => !!cookieOf(req, 'bf_admin'),
  productAt: p => { const x = cat.q.byUrl.get(p) || cat.q.byUrl.get(p.endsWith('/') ? p.slice(0, -1) : p + '/'); return x && x.is_visible ? x.id : null; },
  productInfo: id => { const x = cat.q.product.get(id); return x ? { name: x.name, url: x.url } : null; },
  machineOf: p => { let m = p.match(/^\/axle-builder\/([^/]+)\/$/); if (m) { const a = axleList().find(x => x.slug === m[1]); return a ? a.name + ' axle' : ''; } m = p.match(/^\/vehicle\/([^/]+)\/$/); const v = m && fit.fromSlug(m[1]); return v ? [v.year, v.make, v.model].join(' ') : ''; },
  cartAdd: b => { const x = cat.q.product.get(+b.pid || 0); return x && x.is_visible ? { pid: x.id } : null; },
  cartNow: (b, req) => { if (!b.items.length) return { items: [], subtotal: 0 }; const c = cat.priceCart(b.items.slice(0, 30), C.ctxFor(C.current(req))); return { items: c.items.filter(i => i.key).map(i => ({ sku: i.sku, name: i.name, qty: i.qty })), subtotal: c.subtotal }; },
  // orders placed on this store only: the history copied from BigCommerce was never bought here
  orders: since => { const o = { n: 0, sales: 0, byDay: {}, sold: new Map() };
    for (const r of db.prepare("SELECT created, total, items FROM orders WHERE created >= ? AND source != 'bigcommerce' AND status NOT IN ('Cancelled', 'Refunded')").all(since)) {
      o.n++; o.sales += +r.total || 0; const d = new Date(Date.parse(r.created) - 7 * 3600000).toISOString().slice(0, 10); o.byDay[d] = (o.byDay[d] || 0) + 1;
      for (const i of JSON.parse(r.items || '[]')) if (i.pid) o.sold.set(i.pid, (o.sold.get(i.pid) || 0) + (i.qty || 1)); }
    return o; } });
counting = VISITS.on; bust();

/* ---------------- app ---------------- */
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(compression());
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'SAMEORIGIN' });
  if (!st().launched) res.set('X-Robots-Tag', 'noindex'); // preview address stays out of Google until launch
  next();
});
// One-time catalog load from the live BigCommerce storefront, sent by a browser on ballisticfabrication.com.
// Only works while IMPORT_KEY is set in Render; remove it afterwards.
app.use('/api/import/storefront', (req, res, next) => {
  const o = req.get('origin') || '';
  if (/^https:\/\/(www\.)?ballisticfabrication\.com$/.test(o)) res.set({ 'Access-Control-Allow-Origin': o, 'Access-Control-Allow-Headers': 'Content-Type, X-Import-Key', 'Access-Control-Allow-Methods': 'POST, OPTIONS' });
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.post('/api/import/storefront', express.json({ limit: '40mb' }), (req, res) => {
  const k = String(req.get('x-import-key') || '');
  if (!env.IMPORT_KEY || k.length !== env.IMPORT_KEY.length || !crypto.timingSafeEqual(Buffer.from(k), Buffer.from(env.IMPORT_KEY))) return res.status(401).json({ error: 'Import is switched off.' });
  try {
    const r = importStorefrontPart(db, req.body?.part, req.body || {});
    if (req.body?.part === 'pages') bust();
    if (req.body?.part === 'finish') { bust(); logEvent('Storefront copy', 'import', 'Catalog loaded from the live BigCommerce storefront: ' + JSON.stringify(r)); setJSON('last_import', { at: new Date().toISOString(), stats: r, source: 'storefront' }); mirrorImages({ db, dataDir, log: m => console.log(m) }).then(() => bust()).catch(e => console.error(e.message)); }
    res.json({ ok: true, ...r });
  } catch (e) { console.error('storefront import', e); res.status(400).json({ error: e.message }); }
});
app.post('/stripe/webhook', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  const raw = req.body.toString('utf8');
  if (!verifyStripeSignature(raw, req.get('stripe-signature'), cfg.stripeWebhookSecret)) return res.status(400).send('bad signature');
  const ev = JSON.parse(raw);
  if (/^checkout\.session\.(completed|async_payment_succeeded)$/.test(ev.type)) await ord.finalize(ev.data.object.id, 'webhook').catch(e => console.error('webhook finalize', e.message));
  res.json({ received: true });
});
// A payment company's own error text stays in the log. The shopper gets a plain line and the phone number; cart errors (out of stock and the like) pass through.
const payErr = (e, what) => /^(Stripe: |PayPal: |PayPal sign-in failed)/.test(String(e && e.message)) ? `${what} isn’t available right now. Your cart is saved. Call (520) 888-4441 and we’ll place the order with you.` : String((e && e.message) || 'Something went wrong.');
const jsonSmall = express.json({ limit: '2mb' });
app.use((req, res, next) => req.path === '/api/dealer/apply' || req.path === '/api/dealer/papers' || req.path === '/api/dealer/papers-link' ? next() : jsonSmall(req, res, next));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));
app.use('/s', express.static(path.join(__dir, 'public'), { maxAge: '30d', immutable: true }));
app.use('/media', express.static(path.join(dataDir, 'media'), { maxAge: '365d', immutable: true }));
app.get('/favicon.png', (req, res) => res.sendFile(path.join(__dir, 'public/favicon.png')));
app.get('/apple-touch-icon.png', (req, res) => res.sendFile(path.join(__dir, 'public/apple-touch-icon.png')));
app.get('/favicon.ico', (req, res) => res.sendFile(path.join(__dir, 'public/favicon.png')));
app.use(VISITS.middleware);
app.post('/api/e', VISITS.beacon);
{ // Ballistic HQ reads the counts with the key it already uses for this store (HQ_LINK_KEY)
  const want = String(env.HQ_LINK_KEY || '');
  VISITS.mount(app, req => { const k = String(req.get('x-hq-key') || ''); return want.length >= 24 && k.length === want.length && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(want)); });
}
const count = sql => db.prepare(sql).get().n;
app.get('/healthz', (req, res) => res.json({ ok: true, products: count('SELECT COUNT(*) n FROM products') }));
// Catalog counts (numbers only, no customer or order data), to check the copy from BigCommerce without signing in.
// Which products still need a picture (names, part numbers and addresses only: all of it is already public on the store).
app.get('/healthz/pictures', (req, res) => {
  const own = "b.name LIKE 'Ballistic%'";
  const none = db.prepare(`SELECT p.name, p.sku, p.url, COALESCE(b.name, '') brand FROM products p LEFT JOIN brands b ON b.id = p.brand_id
    WHERE p.is_visible = 1 AND NOT EXISTS (SELECT 1 FROM images i WHERE i.product_id = p.id) ORDER BY (${own}) DESC, brand, p.name LIMIT 600`).all();
  const one = db.prepare(`SELECT p.name, p.sku, p.url FROM products p JOIN brands b ON b.id = p.brand_id
    WHERE p.is_visible = 1 AND ${own} AND (SELECT COUNT(*) FROM images i WHERE i.product_id = p.id) = 1 ORDER BY p.total_sold DESC, p.name LIMIT 300`).all();
  const byBrand = {}; for (const r of none) byBrand[r.brand || 'No brand'] = (byBrand[r.brand || 'No brand'] || 0) + 1;
  res.set('Cache-Control', 'no-store').json({ noPicture: none.length, noPictureByBrand: byBrand, ownBrandOnePicture: one.length, none, one,
    notOnOurDisk: db.prepare("SELECT COUNT(*) n FROM images WHERE COALESCE(local, '') = ''").get().n });
});
// Counts only (see runCustomerScope below): copied customers and past orders by BigCommerce storefront.
app.get('/healthz/customers', (req, res) => {
  const last = getJSON('customer_scope', null);
  if (req.query.run && bc && !scoping && (!last || Date.now() - Date.parse(last.at || 0) > 10 * 60000)) runCustomerScope();
  res.set('Cache-Control', 'no-store').json({ running: !!scoping, last, removal: getJSON('removed_other_storefronts', null), dealerLevels: dealerLevelCounts() });
});
app.get('/healthz/catalog', (req, res) => {
  const li = getJSON('last_import', {}) || {};
  res.set('Cache-Control', 'no-store').json({ ok: true,
    products: count('SELECT COUNT(*) n FROM products'), visible: count('SELECT COUNT(*) n FROM products WHERE is_visible = 1'),
    categories: count('SELECT COUNT(*) n FROM categories'), categoriesShown: count('SELECT COUNT(*) n FROM categories WHERE is_visible = 1'),
    brands: count('SELECT COUNT(*) n FROM brands'), pages: count('SELECT COUNT(*) n FROM pages'), redirects: count('SELECT COUNT(*) n FROM redirects'),
    pageList: db.prepare("SELECT name, url, is_visible shown, in_menu footer, LENGTH(body) chars FROM pages WHERE type != 'post' ORDER BY url").all(), // public pages only: to check they are this storefront's own
    photos: count('SELECT COUNT(*) n FROM images'), photosOnOurDisk: count("SELECT COUNT(*) n FROM images WHERE local != ''"),
    visibleWithoutPhoto: count('SELECT COUNT(*) n FROM products p WHERE p.is_visible = 1 AND NOT EXISTS (SELECT 1 FROM images i WHERE i.product_id = p.id)'),
    visibleWithoutDescription: count("SELECT COUNT(*) n FROM products WHERE is_visible = 1 AND length(trim(COALESCE(description, ''))) < 40"),
    visibleWithoutSku: count("SELECT COUNT(*) n FROM products p WHERE p.is_visible = 1 AND COALESCE(p.sku, '') = '' AND NOT EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND COALESCE(v.sku, '') != '')"),
    withOptions: count('SELECT COUNT(DISTINCT product_id) n FROM options'), withPriceAddOns: count('SELECT COUNT(DISTINCT product_id) n FROM modifiers'),
    withSpecs: count('SELECT COUNT(DISTINCT product_id) n FROM custom_fields'), reviews: count("SELECT COUNT(*) n FROM reviews WHERE status = 'approved'"),
    fitmentRows: count('SELECT COUNT(*) n FROM fitment'), productsWithFitment: count('SELECT COUNT(DISTINCT product_id) n FROM fitment'),
    byBrand: db.prepare("SELECT COALESCE(b.name, 'No brand') brand, COUNT(*) n FROM products p LEFT JOIN brands b ON b.id = p.brand_id WHERE p.is_visible = 1 GROUP BY 1 ORDER BY n DESC LIMIT 12").all(),
    axles: axleList().map(a => ({ name: a.name, parts: a.count, url: a.url })),
    lastCopy: li.at || null, lastCopySource: li.source || null, launched: !!st().launched,
    storefronts: getJSON('bc_channels', null),
    upsRates: upsRates.status(), // whether ShipStation is connected and how the last UPS quote went; no keys
    copy: (() => { const il = getJSON('import_log', {}) || {}, rf = getJSON('refresh', null); return { connected: !!bc, nightly: !!bc && !st().launched, running: !!il.running, step: il.running ? String((il.lines || []).slice(-1)[0] || '').slice(0, 120) : '', error: il.error ? String(il.error).slice(0, 160) : '', lastRefresh: rf }; })() });
});

const html = (res, body, code = 200) => res.status(code).type('html').set('Cache-Control', 'no-cache').send(body);
const hits = new Map();
function limited(req, key, max, ms) {
  const k = key + req.ip, h = (hits.get(k) || []).filter(t => Date.now() - t < ms); h.push(Date.now()); hits.set(k, h); return h.length > max;
}

app.get('/robots.txt', (req, res) => res.type('text').send(st().launched ? `User-agent: *\nDisallow: /cart\nDisallow: /checkout\nDisallow: /admin\nDisallow: /api/\nDisallow: /search\nSitemap: ${cfg.publicUrl}/sitemap.xml\n` : 'User-agent: *\nDisallow: /\n'));
app.get(['/sitemap.xml', '/xmlsitemap.php', '/sitemap.php'], (req, res) => {
  const u = (loc, mod) => `<url><loc>${esc(cfg.publicUrl + loc)}</loc>${mod ? `<lastmod>${String(mod).slice(0, 10)}</lastmod>` : ''}</url>`;
  const parts = [u('/'), u('/brands/'), u('/contact'), ...(hasNews() ? [u('/blog/')] : []), u('/axle-builder/'), ...axleList().map(a => u(a.url)),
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
  const platforms = (platRoot ? platRoot.children : []).map(c => ({ id: c.id, name: c.name, url: c.url, count: catCount(c.id) })).filter(c => c.count);
  const tiles = tree.map(c => {
    const row = db.prepare('SELECT image_url FROM categories WHERE id = ?').get(c.id);
    let img = row?.image_url || '';
    if (!img) { const ids = descendants(c.id); const p = db.prepare(`SELECT p.id FROM products p JOIN product_categories pc ON pc.product_id = p.id WHERE pc.category_id IN (${ids.join(',')}) AND p.is_visible = 1 ORDER BY p.is_featured DESC, p.total_sold DESC LIMIT 1`).get(); img = p ? cat.thumb(p.id) : ''; }
    return { name: c.name, url: c.url, img, count: catCount(c.id) };
  }).filter(t => t.count);
  const brandList = db.prepare("SELECT b.*, COUNT(p.id) n FROM brands b JOIN products p ON p.brand_id = b.id AND p.is_visible = 1 GROUP BY b.id ORDER BY (b.name LIKE 'Ballistic%') DESC, n DESC LIMIT 12").all(); // our own brand leads
  const reviews = db.prepare("SELECT r.*, p.name product, p.url FROM reviews r JOIN products p ON p.id = r.product_id WHERE r.status = 'approved' AND r.rating >= 4 AND length(r.text) > 40 ORDER BY r.date DESC LIMIT 3").all();
  cache.home = V.home({ featured: featured.length ? featured : best, newest, best, platforms, tiles, brandList, reviews, kits: kits() });
  html(res, cache.home);
});

/* search */
app.get(['/search', '/search.php'], (req, res) => {
  if (req.path === '/search.php') return res.redirect(301, '/search?q=' + encodeURIComponent(req.query.search_query || req.query.q || ''));
  const f = readFilters(req);
  if (!f.q) return html(res, V.listing({ kind: 'search', title: 'Search', url: '/search', trail: [{ name: 'Search' }], items: [], total: 0, page: 1, per: 24, f, facets: { brands: [] } }));
  const exact = db.prepare('SELECT url FROM products WHERE is_visible = 1 AND (sku = ? COLLATE NOCASE OR id IN (SELECT product_id FROM variants WHERE sku = ? COLLATE NOCASE)) LIMIT 2').all(f.q.trim(), f.q.trim());
  if (!req.query.page && !req.query.sort && exact.length === 1) VISITS.search(req, f.q, 1);
  if (exact.length === 1 && !req.query.page && !req.query.sort) return res.redirect(302, exact[0].url); // typed an exact part number
  const ids = searchIds(f.q);
  const r = list({ ids, f, defaultSort: 'relevance' }); r.items = markFits(r.items, rigFor(req), req);
  if (Object.keys(req.query).join() === 'q') VISITS.search(req, f.q, r.total); // the search itself, not its next pages or filters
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

/* news: the live store's blog posts, at the same addresses */
app.get(['/blog', '/blog/'], (req, res) => req.path === '/blog' ? res.redirect(301, '/blog/') : html(res, V.newsIndex(db.prepare("SELECT name, url, meta_desc, published FROM pages WHERE type = 'post' AND is_visible = 1 ORDER BY published DESC, id DESC").all())));
/* brands */
app.get(['/brands', '/brands/'], (req, res) => html(res, V.brandsPage(db.prepare('SELECT b.*, COUNT(p.id) n FROM brands b JOIN products p ON p.brand_id = b.id AND p.is_visible = 1 GROUP BY b.id ORDER BY b.name').all())));
app.get(/^\/brands\/(.+)\.html$/i, (req, res, next) => { // old BigCommerce brand links: /brands/Method-Wheels.html
  const name = decodeURIComponent(req.params[0]).replace(/%2d/gi, '-').replace(/-/g, ' ');
  const b = db.prepare("SELECT url FROM brands WHERE replace(replace(name, '-', ' '), '&', '&') = ? COLLATE NOCASE").get(name.replace(/%26/g, '&'));
  b && b.url.toLowerCase() !== req.path.toLowerCase() ? res.redirect(301, b.url) : next();
});

/* address check: which of the live store's page addresses does this store answer? (read only; see lib/address-check.js) */
const LIVE_BASE = (env.LIVE_SITE || 'https://ballisticfabrication.com').replace(/\/$/, '');
const addr = addressCheck({ db, liveBase: LIVE_BASE, getJSON, setJSON });
app.get('/healthz/addresses', (req, res) => {
  const last = addr.last(), sameSite = cfg.publicUrl.replace(/^https?:\/\/(www\.)?/, '') === LIVE_BASE.replace(/^https?:\/\/(www\.)?/, '');
  if (sameSite) return res.json({ ok: true, note: 'This store is the live site now, so there is nothing to compare.', last });
  const stale = !last || Date.now() - Date.parse(last.at) > 10 * 60000;
  if (req.query.run && stale && !addr.running()) addr.run().catch(() => { });
  res.set('Cache-Control', 'no-store').json({ running: addr.running(), last });
});

/* axle builder: pick an axle, see the parts that go on it, spot by spot */
app.get(['/more-parts', '/more-parts/'], (req, res) => req.path === '/more-parts' ? res.redirect(301, '/more-parts/') : html(res, V.morePage(moreNav())));
app.get(['/axle-builder', '/axle-builder/'], (req, res) => req.path === '/axle-builder' ? res.redirect(301, '/axle-builder/') : html(res, V.axleIndex(axleList())));
app.get('/axle-builder/:slug', (req, res, next) => req.path.endsWith('/') ? next() : res.redirect(301, `/axle-builder/${encodeURIComponent(req.params.slug)}/`));
app.get('/axle-builder/:slug/', (req, res, next) => {
  const a = axleList().find(x => x.slug === req.params.slug); if (!a) return next();
  let end = ['front', 'rear'].includes(req.query.end) ? req.query.end : '';
  const get = e => { const k = 'ab' + a.id + e; return cache[k] || (cache[k] = AB.build(a, e)); };
  let b = get(end);
  if (end && !b.hasEnds) { end = ''; b = get(''); } // the axle has no separate front and rear parts
  if (!b.zones.length) return next();
  const zone = b.zones.find(z => z.key === req.query.part) || b.zones[0];
  const pick = zone.items.find(i => i.id === +req.query.p) || zone.items[0];
  const p = cat.q.product.get(pick.id), full = p ? cat.full(p) : null;
  html(res, V.axlePage({ axle: a, all: axleList(), build: b, end, zone, pick, full, canonical: !req.query.part && !req.query.p && !end }));
});
app.get('/api/axle/:slug', (req, res) => { // the same data as the page, for checking how parts were sorted into spots
  const a = axleList().find(x => x.slug === req.params.slug); if (!a) return res.status(404).json({ error: 'No such axle' });
  const b = AB.build(a, ['front', 'rear'].includes(req.query.end) ? req.query.end : '');
  res.json({ axle: a.name, view: b.view, total: b.total, shown: b.shown, addedByName: b.byName, ends: b.ends, spots: b.zones.map(z => ({ spot: z.label, parts: z.items.map(i => ({ name: i.name, sku: i.sku, price: i.min, inStock: i.inStock, photo: !!i.img, end: i.end })) })) });
});

/* vehicle (Year/Make/Model) search, My Garage, fitment */
app.get('/api/ymm', (req, res) => res.set('Cache-Control', 'public, max-age=300').json(fit.options({ year: req.query.year, make: req.query.make, model: req.query.model })));
app.get(['/vehicle', '/vehicle/'], (req, res) => {
  const v = { year: +req.query.year, make: String(req.query.make || ''), model: String(req.query.model || ''), submodel: String(req.query.submodel || '') };
  fit.valid(v) ? res.redirect(302, `/vehicle/${fit.slug(v)}/`) : res.redirect(302, '/');
});
app.get('/vehicle/:slug/', (req, res, next) => {
  const v = fit.fromSlug(req.params.slug); if (!v) return next();
  const f = readFilters(req), ids = fit.productIds(v), url = `/vehicle/${req.params.slug}/`;
  const r = list({ ids, f, veh: v, defaultSort: 'best' }); r.items = r.items.map(s => ({ ...s, fits: [v.year, v.model].join(' ') }));
  html(res, V.vehiclePage({ v, label: fit.label(v), types: fit.partTypes(v), r, f, url }));
});
app.get('/api/fit/:pid', (req, res) => {
  const v = { year: +req.query.year, make: String(req.query.make || ''), model: String(req.query.model || ''), submodel: String(req.query.submodel || '') };
  const r = fit.check(+req.params.pid, v);
  res.json(r ? { hasFitment: true, fits: r.fits, notes: r.notes || [], label: fit.label(v), url: fit.valid(v) ? `/vehicle/${fit.slug(v)}/` : '' } : { hasFitment: false });
});

/* customer accounts + dealers */
app.get('/account', (req, res) => html(res, V.accountPage()));
app.get('/account/orders/:id', (req, res) => {
  const c = C.current(req); if (!c) return res.redirect(302, '/account');
  const o = db.prepare('SELECT * FROM orders WHERE id = ? AND (customer_id = ? OR email = ?)').get(+req.params.id, c.id, c.email);
  if (!o) return res.redirect(302, '/account');
  o.trackUrl = o.carrier && TRACK[o.carrier] && o.tracking ? TRACK[o.carrier](o.tracking) : '';
  html(res, V.layout({ title: `Order #${o.id}`, noindex: true, body: V.orderView(o).replace('<p><a class="btn" href="/">Keep shopping</a></p>', `<p class="o-acts"><button class="btn" data-reorder='${esc(JSON.stringify(JSON.parse(o.items).filter(i => i.pid).map(i => ({ pid: i.pid, vid: i.vid, qty: i.qty }))))}'>Order these again</button> <a class="btn-ghost" href="/account/orders/${o.id}/receipt" target="_blank">${o.payment === 'terms' ? 'Invoice' : 'Receipt'}</a> <a class="btn-ghost" href="/account#returns/${o.id}">Start a return</a> <a class="btn-ghost" href="/account#orders">All orders</a>${o.po ? ` <span class="muted">PO ${esc(o.po)}</span>` : ''}</p>`) }));
});
app.post('/api/account/code', (req, res) => C.sendCode(req, res));
app.post('/api/account/verify', (req, res) => C.verify(req, res));
app.post('/api/account/logout', (req, res) => C.logout(req, res));
app.get('/api/account', (req, res) => {
  const c = C.current(req); if (!c) return C.me(req, res);
  const orders = db.prepare('SELECT id, created, status, total, po, payment, paid, due_date, tracking, items, review, need_by FROM orders WHERE customer_id = ? OR email = ? ORDER BY id DESC LIMIT 100').all(c.id, c.email)
    .map(o => ({ ...o, items: JSON.parse(o.items || '[]').reduce((t, i) => t + (i.qty || 0), 0) }));
  const returns = db.prepare('SELECT id, order_id, status, created, reason, items, admin_note FROM returns WHERE customer_id = ? OR email = ? ORDER BY id DESC').all(c.id, c.email).map(r => ({ ...r, items: JSON.parse(r.items || '[]') }));
  // parts bought but not reviewed yet (from delivered/completed orders)
  const bought = new Map();
  for (const o of db.prepare("SELECT items FROM orders WHERE (customer_id = ? OR email = ?) AND status IN ('Shipped', 'Completed') ORDER BY id DESC LIMIT 30").all(c.id, c.email))
    for (const i of JSON.parse(o.items || '[]')) if (i.pid && !bought.has(i.pid)) bought.set(i.pid, i);
  const reviewed = new Set(db.prepare('SELECT product_id FROM reviews WHERE email = ?').all(c.email).map(r => r.product_id));
  const toReview = [...bought.values()].filter(i => !reviewed.has(i.pid) && cat.q.product.get(i.pid)?.is_visible).slice(0, 8).map(i => { const p = cat.q.product.get(i.pid); return { pid: p.id, name: p.name, url: p.url, img: cat.thumb(p.id) }; });
  const send = res.json.bind(res); res.json = body => send({ ...body, orders, returns, toReview, application: C.safeApp(JSON.parse(c.application || '{}')) });
  C.me(req, res);
});
app.put('/api/account', (req, res) => C.update(req, res));
app.put('/api/account/garage', (req, res) => C.saveGarage(req, res));
app.get('/api/account/order-items/:id', (req, res) => {
  const c = C.current(req); if (!c) return res.status(401).json([]);
  const o = db.prepare('SELECT items FROM orders WHERE id = ? AND (customer_id = ? OR email = ?)').get(+req.params.id, c.id, c.email);
  res.json(o ? JSON.parse(o.items || '[]').map(i => ({ name: i.name, sku: i.sku, qty: i.qty })) : []);
});
app.put('/api/account/wishlist', (req, res) => C.saveWishlist(req, res));
app.get('/api/products', (req, res) => res.json(String(req.query.ids || '').split(',').map(Number).filter(Boolean).slice(0, 100).map(id => cat.q.product.get(id)).filter(p => p && p.is_visible).map(cat.summary)));
// Returns: customer starts one from an order in their account; staff approve it in Admin → Returns.
app.post('/api/returns', (req, res) => {
  const c = C.current(req); if (!c) return res.status(401).json({ error: 'Please sign in.' });
  const o = db.prepare('SELECT * FROM orders WHERE id = ? AND (customer_id = ? OR email = ?)').get(+req.body?.order_id, c.id, c.email);
  if (!o) return res.status(404).json({ error: 'Order not found.' });
  const st = st2(), days = +st.returnDays || 30;
  if (Date.now() - new Date(o.shipped_at || o.created).getTime() > (days + 10) * 864e5) return res.status(400).json({ error: `This order is past our ${days}-day return window. Call us and we’ll see what we can do.` });
  const items = JSON.parse(o.items || '[]'), pick = (Array.isArray(req.body?.items) ? req.body.items : []).map(x => ({ i: +x.i, qty: Math.max(1, +x.qty || 1) })).filter(x => items[x.i]);
  if (!pick.length) return res.status(400).json({ error: 'Choose the parts you want to return.' });
  const reason = String(req.body?.reason || '').slice(0, 80); if (!reason) return res.status(400).json({ error: 'Choose a reason.' });
  const list = pick.map(x => ({ name: items[x.i].name, sku: items[x.i].sku, qty: Math.min(x.qty, items[x.i].qty), unit: items[x.i].unit }));
  const r = db.prepare('INSERT INTO returns (order_id, customer_id, email, items, reason, note, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(o.id, c.id, c.email, JSON.stringify(list), reason, String(req.body?.note || '').slice(0, 2000), new Date().toISOString(), new Date().toISOString());
  logEvent(c.email, 'return', `Return #${r.lastInsertRowid} requested for order #${o.id}: ${reason}`);
  mail.staff(`Return request R${r.lastInsertRowid} — order #${o.id}`, `${c.email}\nReason: ${reason}\n${list.map(i => `${i.qty} x ${i.sku} ${i.name}`).join('\n')}\n\n${req.body?.note || ''}\n\n${cfg.publicUrl}/admin#returns`);
  mail.send(c.email, `Return request R${r.lastInsertRowid} received`, `We got your return request for order #${o.id}. We'll email you return instructions within one business day.`);
  res.json({ ok: true, id: r.lastInsertRowid });
});
const st2 = () => st();
app.get('/account/orders/:id/receipt', (req, res) => {
  const c = C.current(req); if (!c) return res.redirect(302, '/account');
  const o = db.prepare('SELECT * FROM orders WHERE id = ? AND (customer_id = ? OR email = ?)').get(+req.params.id, c.id, c.email);
  if (!o) return res.redirect(302, '/account');
  const items = JSON.parse(o.items || '[]'), ship = JSON.parse(o.ship || '{}'), e = esc, m = n => '$' + (+n || 0).toFixed(2);
  res.type('html').send(`<!doctype html><meta charset="utf-8"><title>Receipt ${o.id}</title><style>body{font:14px Arial;margin:40px;color:#111;max-width:760px}h1{font-size:22px}table{width:100%;border-collapse:collapse;margin:16px 0}td,th{border-bottom:1px solid #ccc;padding:7px;text-align:left}.r{text-align:right}</style>
<h1>Ballistic Fabrication — ${o.payment === 'terms' ? 'Invoice' : 'Receipt'} #${o.id}</h1><p>2010 W. McMillan St, Tucson, AZ 85705 · (520) 888-4441</p>
<p><b>Date:</b> ${o.created.slice(0, 10)}${o.po ? ` · <b>PO:</b> ${e(o.po)}` : ''}${o.payment === 'terms' ? ` · <b>Due:</b> ${e(o.due_date)} · ${o.paid ? 'PAID' : 'OPEN'}` : ''}<br><b>Customer:</b> ${e(o.name)} · ${e(o.email)}</p>
${ship.line1 ? `<p><b>Ship to:</b> ${e(ship.name)}, ${e(ship.line1)}${ship.line2 ? ', ' + e(ship.line2) : ''}, ${e(ship.city)}, ${e(ship.state)} ${e(ship.postal_code)}</p>` : ''}
<table><tr><th>Qty</th><th>Part</th><th class="r">Each</th><th class="r">Total</th></tr>${items.map(i => `<tr><td>${i.qty}</td><td>${e(i.sku)} ${e(i.name)}${i.options?.length ? '<br><small>' + i.options.map(x => e(x.name + ': ' + x.value)).join(' · ') + '</small>' : ''}</td><td class="r">${m(i.unit)}</td><td class="r">${m(i.line)}</td></tr>`).join('')}
<tr><td colspan="3" class="r">Subtotal</td><td class="r">${m(o.subtotal)}</td></tr><tr><td colspan="3" class="r">${e(o.shipping_method || 'Shipping')}</td><td class="r">${m(o.shipping)}</td></tr><tr><td colspan="3" class="r">Tax</td><td class="r">${m(o.tax)}</td></tr><tr><td colspan="3" class="r"><b>Total</b></td><td class="r"><b>${m(o.total)}</b></td></tr></table><script>print()</script>`);
});
app.post('/api/dealer/apply', express.json({ limit: '9mb' }), (req, res) => C.apply(req, res));
app.post('/api/dealer/papers', express.json({ limit: '9mb' }), (req, res) => C.papersUpdate(req, res));
// the page behind the link in Ballistic HQ's email: one dealer sends their tax papers in, no sign-in (lib/customers.js)
app.get('/api/dealer/papers-link', (req, res) => C.papersLinkInfo(req, res));
app.post('/api/dealer/papers-link', express.json({ limit: '9mb' }), (req, res) => C.papersLinkSave(req, res));
app.get('/dealer/papers', (req, res) => { res.set('Referrer-Policy', 'no-referrer'); res.set('Cache-Control', 'no-store'); html(res, V.papersPage(st())); });
app.get(['/dealer', '/dealers', '/wholesale', '/dealer/'], (req, res) => req.path === '/dealer' ? html(res, V.dealerPage(st())) : res.redirect(301, '/dealer'));
// Dealer prices for what's on screen (pages are cached for everyone; dealer prices are filled in by the browser).
app.get('/api/prices', (req, res) => {
  const ctx = C.ctxFor(C.current(req)); if (!ctx) return res.json({});
  const out = {};
  if (req.query.pid) {
    const p = cat.q.product.get(+req.query.pid); if (!p) return res.json({});
    out.variants = Object.fromEntries(cat.q.variants.all(p.id).map(v => { const r = cat.unitPrice(p, v); return [v.id, { retail: r, dealer: cat.dealerUnit(p, v, r, ctx) ?? r }]; }));
    out.tier = ctx.tier; return res.json(out);
  }
  for (const id of String(req.query.ids || '').split(',').map(Number).filter(Boolean).slice(0, 120)) {
    const p = cat.q.product.get(id); if (!p) continue;
    const ps = cat.q.variants.all(id).map(v => { const r = cat.unitPrice(p, v); return cat.dealerUnit(p, v, r, ctx) ?? r; });
    out[id] = { min: Math.min(...ps), max: Math.max(...ps) };
  }
  res.json({ tier: ctx.tier, prices: out });
});
function dealerRows(ctx) {
  const rows = [];
  for (const p of db.prepare('SELECT * FROM products WHERE is_visible = 1 ORDER BY name').all()) {
    const b = p.brand_id ? cat.q.brand.get(p.brand_id)?.name : '', vs = cat.q.variants.all(p.id);
    for (const v of vs) {
      const r = cat.unitPrice(p, v), d = cat.dealerUnit(p, v, r, ctx) ?? r, ov = JSON.parse(v.option_values || '[]');
      rows.push({ sku: v.sku || p.sku, name: p.name + (ov.length ? ' (' + ov.map(o => o.label).join(', ') + ')' : ''), brand: b, msrp: r, price: d, stock: cat.stockOf(p, v) > 0 ? 1 : 0, weight: (v.weight ?? p.weight) || 0, upc: p.upc || '', mpn: p.mpn || '', url: cfg.publicUrl + p.url, image: (cat.thumb(p.id) ? (/^http/.test(cat.thumb(p.id)) ? cat.thumb(p.id) : cfg.publicUrl + cat.thumb(p.id)) : ''), product_id: p.id, variant_id: v.id });
    }
  }
  return rows;
}
app.get('/dealer/price-sheet.csv', (req, res) => {
  const c = C.current(req), ctx = C.ctxFor(c); if (!ctx) return res.redirect(302, '/dealer');
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  res.type('text/csv').attachment(`ballistic-price-sheet-${new Date().toISOString().slice(0, 10)}.csv`)
    .send(['SKU,Name,Brand,MSRP,Your price,In stock,Weight (lb),UPC,MPN,URL,Image', ...dealerRows(ctx).map(r => [r.sku, r.name, r.brand, r.msrp.toFixed(2), r.price.toFixed(2), r.stock ? 'Yes' : 'Ships when made', r.weight, r.upc, r.mpn, r.url, r.image].map(q).join(','))].join('\n'));
});
// Live JSON feed for dealer websites: /dealer/feed.json?key=<key shown in the dealer portal>
const feedKey = cid => crypto.createHmac('sha256', cfg.secret + ':feed').update(String(cid)).digest('hex').slice(0, 32);
app.get('/dealer/feed.json', (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(+String(req.query.key || '').split('-')[0]);
  if (!c || req.query.key !== `${c.id}-${feedKey(c.id)}` || !C.isDealer(c)) return res.status(401).json({ error: 'Wrong or expired key' });
  res.set('Cache-Control', 'private, max-age=900').json({ generated: new Date().toISOString(), dealer: c.company, items: dealerRows(C.ctxFor(c)) });
});
app.get('/api/dealer/info', (req, res) => {
  const c = C.current(req), ctx = C.ctxFor(c);
  if (!ctx) return res.json({ dealer: false, signedIn: !!c, status: c?.dealer_status || 'none', papers: c ? C.papersInfo(c) : null });
  const open = db.prepare("SELECT id, created, total, due_date, po FROM orders WHERE customer_id = ? AND payment = 'terms' AND paid = 0 AND status != 'Cancelled' ORDER BY id").all(c.id);
  res.json({ dealer: true, tier: ctx.tier, pct: ctx.pct, terms: ctx.terms, taxExempt: ctx.taxExempt, papers: C.papersInfo(c), creditLimit: c.credit_limit, open, feed: `${cfg.publicUrl}/dealer/feed.json?key=${c.id}-${feedKey(c.id)}`, company: c.company });
});
app.post('/api/checkout/terms', async (req, res) => {
  const c = C.current(req), ctx = C.ctxFor(c);
  if (!ctx) return res.status(401).json({ error: 'Sign in with your dealer account.' });
  // a UPS service picked in the cart is priced again here, for this address, so the charge is ShipStation's and not the browser's
  let liveOption = null;
  if (/^ups:/.test(String(req.body?.method || '')) && !req.body?.pickup) {
    const ch = await shipChoices(cat.priceCart(req.body?.lines, ctx), req.body?.address);
    liveOption = ch.live ? ch.options.find(o => o.id === req.body.method) : null;
    if (!liveOption) return res.status(400).json({ error: 'That UPS rate is no longer available. Pick a shipping option again.' });
  }
  try { const o = ord.placeOnTerms({ liveOption, lines: req.body?.lines, ctx, customer: c, pickup: !!req.body?.pickup, methodId: req.body?.method, address: req.body?.address, po: req.body?.po, dropship: !!req.body?.dropship, note: req.body?.note, needBy: req.body?.needBy }); VISITS.event(req, 'checkout'); VISITS.order(req, o.id, o.total); res.json({ ok: true, id: o.id, url: `/account/orders/${o.id}` }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

/* deals, build kits, quick order, compare */
function dealIds() {
  return cache.deals || (cache.deals = db.prepare(`SELECT id FROM products p WHERE is_visible = 1 AND ((sale_price > 0 AND sale_price < price) OR EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND v.sale_price > 0 AND v.sale_price < COALESCE(NULLIF(v.price, 0), p.price))
    OR id IN (SELECT pc.product_id FROM product_categories pc JOIN categories c ON c.id = pc.category_id WHERE c.name LIKE '%deal%' OR c.name LIKE '%clearance%' OR c.name LIKE '%sale%'))`).all().map(r => r.id));
}
app.get(['/deals', '/deals/', '/hot-deals/', '/clearance/'], (req, res) => {
  if (req.path !== '/deals/') return res.redirect(301, '/deals/');
  const f = readFilters(req);
  const ids = dealIds();
  const r = list({ ids, f, defaultSort: 'best' }); r.items = markFits(r.items, rigFor(req), req);
  html(res, V.listing({ kind: 'deals', title: 'Deals', desc: '<p>Sale prices and clearance parts while they last.</p>', url: '/deals/', trail: [{ name: 'Deals' }], ...r, page: f.page, per: 24 }));
});
app.get(['/builds', '/builds/'], (req, res) => req.path === '/builds' ? res.redirect(301, '/builds/') : html(res, V.buildsIndex(kits())));
app.get('/builds/:slug/', (req, res, next) => { const k = kits().find(x => x.slug === req.params.slug); k ? html(res, V.buildPage(k)) : next(); });
app.post('/api/kit/:slug', (req, res) => {
  const k = kits().find(x => x.slug === req.params.slug); if (!k) return res.status(404).json({ error: 'Not found' });
  res.json({ lines: k.items.filter(i => (req.body?.ids || []).includes(i.id) && !i.hasOptions).map(i => ({ pid: i.id, vid: i.vid, qty: i.qty })) });
});
app.get('/quick-order', (req, res) => html(res, V.quickOrder()));
app.get('/api/sku', (req, res) => {
  const qv = String(req.query.q || '').trim().slice(0, 60);
  if (qv.length < 2) return res.json([]);
  const exact = resolveSku(qv);
  const like = db.prepare(`SELECT p.id pid, NULL vid, p.sku, p.name FROM products p WHERE p.is_visible = 1 AND p.sku LIKE ? AND (SELECT COUNT(*) FROM variants v WHERE v.product_id = p.id) <= 1
    UNION ALL SELECT v.product_id, v.id, v.sku, p.name || ' (' || (SELECT group_concat(json_extract(j.value, '$.label'), ', ') FROM json_each(v.option_values) j) || ')' FROM variants v JOIN products p ON p.id = v.product_id WHERE p.is_visible = 1 AND v.sku LIKE ? AND (SELECT COUNT(*) FROM variants v2 WHERE v2.product_id = p.id) > 1 LIMIT 8`).all(qv + '%', qv + '%');
  // a signed-in dealer also gets their own price for each part number
  const ctx = C.ctxFor(C.current(req)); if (ctx) res.set('Cache-Control', 'private, no-store');
  const priced = (p, v) => { const r = cat.unitPrice(p, v); return ctx ? { price: r, dealer: cat.dealerUnit(p, v, r, ctx) ?? r } : { price: r }; };
  const out = like.map(r => { const p = cat.q.product.get(r.pid), v = r.vid ? cat.q.variant.get(r.vid, r.pid) : cat.q.variants.all(r.pid)[0]; return { pid: r.pid, vid: r.vid, sku: r.sku, name: r.name, ...priced(p, v), stock: cat.stockOf(p, v) > 0 ? 1 : 0 }; });
  if (exact && (exact.v || cat.q.variants.all(exact.p.id).length <= 1) && !out.some(o => o.sku.toLowerCase() === qv.toLowerCase())) { const v = exact.v || cat.q.variants.all(exact.p.id)[0]; out.unshift({ pid: exact.p.id, vid: exact.v?.id || null, sku: exact.v?.sku || exact.p.sku, name: exact.p.name, ...priced(exact.p, v), stock: cat.stockOf(exact.p, v) > 0 ? 1 : 0 }); }
  res.json(out.slice(0, 8));
});
app.get('/compare', (req, res) => {
  const ids = String(req.query.ids || '').split(',').map(Number).filter(Boolean).slice(0, 4);
  html(res, V.comparePage(ids.map(id => cat.q.product.get(id)).filter(p => p && p.is_visible).map(cat.full)));
});

/* reviews + questions from customers (held for approval in Admin) */
app.post('/api/review', (req, res) => {
  const b = req.body || {}, p = cat.q.product.get(+b.pid);
  if (b.website || !p || limited(req, 'rv', 5, 3600000)) return res.json({ ok: true });
  const text = String(b.text || '').trim().slice(0, 4000), email = String(b.email || '').trim().toLowerCase().slice(0, 200);
  if (text.length < 20 || !/^[^@\s]+@[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Write a few more words and add your email.' });
  const verified = db.prepare('SELECT id FROM orders WHERE email = ? AND items LIKE ? LIMIT 1').get(email, `%"pid":${p.id},%`);
  const id = Math.max(10000000, (db.prepare('SELECT MAX(id) m FROM reviews').get().m || 0) + 1);
  db.prepare("INSERT INTO reviews (id, product_id, title, text, rating, name, email, status, date, verified, source, order_id) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, 'site', ?)")
    .run(id, p.id, String(b.title || '').slice(0, 120), text, Math.max(1, Math.min(5, +b.rating || 5)), String(b.name || 'Customer').slice(0, 60), email, new Date().toISOString(), verified ? 1 : 0, verified?.id || null);
  mail.staff(`New review to approve: ${p.name}`, `${b.rating} stars from ${b.name} <${email}>${verified ? ' (verified buyer)' : ''}\n\n${text}\n\n${cfg.publicUrl}/admin#reviews`);
  res.json({ ok: true });
});
app.post('/api/question', (req, res) => {
  const b = req.body || {}, p = cat.q.product.get(+b.pid);
  if (b.website || !p || limited(req, 'qa', 5, 3600000)) return res.json({ ok: true });
  const qv = String(b.question || '').trim().slice(0, 2000), email = String(b.email || '').trim().slice(0, 200);
  if (qv.length < 8 || !/^[^@\s]+@[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Add your question and email.' });
  db.prepare('INSERT INTO questions (product_id, name, email, question, created) VALUES (?, ?, ?, ?, ?)').run(p.id, String(b.name || '').slice(0, 60), email, qv, new Date().toISOString());
  mail.staff(`Product question: ${p.name}`, `${b.name} <${email}> asks about ${p.sku} ${p.name}:\n\n${qv}\n\nAnswer it: ${cfg.publicUrl}/admin#questions`);
  res.json({ ok: true });
});

/* cart + checkout */
app.get(['/cart', '/cart.php'], (req, res) => {
  if (req.path === '/cart.php') return res.redirect(301, '/cart');
  const co = req.query.restore ? db.prepare('SELECT cart FROM checkouts WHERE session_id = ?').get(String(req.query.restore)) : null;
  const lines = co ? JSON.parse(co.cart).map(i => ({ pid: i.pid, vid: i.vid, mods: i.mods, qty: i.qty })) : null;
  html(res, V.cartPage().replace('</main>', lines ? `<script>try{localStorage.setItem('bf_cart',${JSON.stringify(JSON.stringify(lines)).replace(/</g, '\\u003c')})}catch(e){}</script></main>` : '</main>'));
});
// Shipping choices for a cart going to one address: live UPS rates when ShipStation answers, the store's weight table when not.
async function shipChoices(cart, address) {
  const table = cart.shipping.filter(o => !o.pickup);
  if (!upsRates.on || cart.allFree || !(cart.weight > 0)) return { live: false, options: table };
  const a = address || {};
  const q = await upsRates.quote({ postal_code: a.postal_code, state: a.state, city: a.city, country: a.country || 'US', residential: !String(a.company || '').trim(), weightLb: cart.weight });
  if (!q) return { live: false, options: table };
  return { live: true, options: q.map(o => ({ id: o.id, name: o.name, amount: Math.round((o.amount + (cart.fixedShip || 0)) * 100) / 100, days: '' })) };
}
app.post('/api/ship/rates', async (req, res) => {
  if (limited(req, 'rates', 40, 600000)) return res.status(429).json({ error: 'Too many tries. Please wait a few minutes.' });
  const cart = cat.priceCart(req.body?.lines, C.ctxFor(C.current(req)));
  if (!cart.count) return res.json({ live: false, options: [] });
  res.set('Cache-Control', 'no-store').json(await shipChoices(cart, req.body?.address));
});
app.post('/api/cart', (req, res) => {
  const c = C.current(req), ctx = C.ctxFor(c);
  const cart = cat.priceCart(req.body?.lines, ctx);
  res.json({ ...cart, upsOn: upsRates.on, checkoutOn: !!pay, pickupOn: cart.shipping.some(s => s.pickup), dealer: ctx ? { tier: ctx.tier, terms: ctx.terms, taxExempt: ctx.taxExempt } : null, signedIn: !!c, addresses: c ? JSON.parse(c.addresses || '[]') : [] });
});
app.post('/api/quick/:pid', (req, res) => { // "Add" from a product card (single-variant items only)
  const r = cat.priceLine({ pid: +req.params.pid, qty: 1 }, C.ctxFor(C.current(req)));
  r.error && r.blocked !== false && !r.key ? res.status(400).json({ error: r.error }) : res.json(r);
});
app.get('/checkout', (req, res) => html(res, V.checkoutPage(pay ? cfg.stripePk : '', cfg.stripeJs, pp ? { clientId: cfg.paypalClientId, js: cfg.paypalJs } : null)));
app.post('/api/paypal/order', async (req, res) => {
  if (limited(req, 'co', 30, 600000)) return res.status(429).json({ error: 'Too many tries. Please wait a few minutes.' });
  const c = C.current(req); VISITS.event(req, 'checkout');
  try { res.json(await ord.paypalCreate({ lines: req.body?.lines, pickup: !!req.body?.pickup, ctx: C.ctxFor(c), customer: c, po: req.body?.po, dropship: !!req.body?.dropship, needBy: req.body?.needBy })); }
  catch (e) { console.error('paypal create:', e.message); res.status(400).json({ error: payErr(e, 'PayPal') }); }
});
app.post('/api/paypal/update', async (req, res) => {
  try { res.json(await ord.paypalUpdate(String(req.body?.id || ''), { state: req.body?.state, country: req.body?.country, optionId: req.body?.optionId })); }
  catch (e) { res.status(400).json({ error: e.message, reject: e.reject || 'ADDRESS_ERROR' }); }
});
app.post('/api/paypal/capture', async (req, res) => {
  try { const o = await ord.paypalCapture(String(req.body?.id || '')); res.json({ ok: true, url: `/order-status?o=${o.id}&k=${o.lookup}&new=1` }); }
  catch (e) { console.error('paypal capture:', e.message); res.status(400).json({ error: e.message }); }
});
app.post('/api/checkout', async (req, res) => {
  if (limited(req, 'co', 30, 600000)) return res.status(429).json({ error: 'Too many tries. Please wait a few minutes.' });
  const c = C.current(req); VISITS.event(req, 'checkout');
  try { res.json(await ord.createSession({ lines: req.body?.lines, pickup: !!req.body?.pickup, email: String(req.body?.email || '').slice(0, 200) || undefined, ctx: C.ctxFor(c), customer: c, po: req.body?.po, dropship: !!req.body?.dropship , needBy: req.body?.needBy})); }
  catch (e) { console.error('checkout:', e.message); res.status(400).json({ error: payErr(e, 'Card payment') }); }
});
app.get('/checkout/complete', async (req, res) => {
  const sid = String(req.query.session_id || '');
  let o = null;
  try { if (sid && pay) o = await ord.finalize(sid); } catch (e) { console.error('complete:', e.message); }
  if (!o) return html(res, V.layout({ title: 'Payment', noindex: true, body: `<div class="wrap narrow"><h1 class="page-h">We’re confirming your payment…</h1><p>This usually takes a few seconds. If you were charged, your order is safe — you’ll get an email receipt. <a href="/checkout/complete?session_id=${esc(sid)}">Check again</a> or call ${esc(st().phone)}.</p></div>` }));
  VISITS.order(req, o.id, o.total);
  html(res, V.layout({ title: `Order #${o.id}`, noindex: true, body: V.orderView(o, { fresh: true }) + '<script>try{localStorage.removeItem("bf_cart")}catch(e){}</script>' }));
});
app.get(['/login.php', '/account.php'], (req, res) => res.redirect(301, '/account'));
app.get(['/order-status', '/orderstatus.php'], (req, res) => {
  if (req.path !== '/order-status') return res.redirect(301, '/order-status');
  const { o, email, k } = req.query;
  if (!o) return html(res, V.layout({ title: 'Order status', noindex: true, body: V.orderStatusForm() }));
  if (limited(req, 'os', 20, 600000)) return html(res, V.layout({ title: 'Order status', noindex: true, body: V.orderStatusForm('Too many lookups. Please wait a few minutes.') }), 429);
  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(+o);
  const ok = row && ((k && row.lookup === k) || (email && row.email === String(email).trim().toLowerCase()));
  if (!ok) return html(res, V.layout({ title: 'Order status', noindex: true, body: V.orderStatusForm('We couldn’t find an order with that number and email.', req.query) }));
  row.trackUrl = row.carrier && TRACK[row.carrier] && row.tracking ? TRACK[row.carrier](row.tracking) : '';
  if (req.query.new && Date.now() - Date.parse(row.created) < 3600000) VISITS.order(req, row.id, row.total); // straight from PayPal
  html(res, V.layout({ title: `Order #${row.id}`, noindex: true, body: V.orderView(row, { fresh: !!req.query.new }) + (req.query.new ? '<script>try{localStorage.removeItem("bf_cart")}catch(e){}</script>' : '') }));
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
// Ballistic HQ's side door: off until HQ_LINK_KEY (24+ characters) is set in this service's environment.
const hqLink = mountHqLink(app, { db, key: env.HQ_LINK_KEY || '', json: (req, res, next) => next(), ord, mail, C, getJSON, setJSON, logEvent, bust, limited });
app.get('/healthz/link', (req, res) => res.set('Cache-Control', 'no-store').json(hqLink.status())); // on or off and when HQ last read or wrote; nothing about anyone
const admin = mountAdmin(app, { db, cfg, cat, ord, mail, bc, getJSON, setJSON, logEvent, bust, protection, reindex, runImport, runFitment, runCustomers, fit, C, hqManaging: () => hqLink.managing() });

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
      // parts for the same axle first; when the copied "related" list is mostly for other axles, fill from this part's own category
      if (famOf(prod.name).length && c0 && rel.filter(x => famScore(famOf(prod.name), x.name) > 0).length < 4)
        rel = rel.concat(db.prepare(`SELECT p.* FROM products p JOIN product_categories pc ON pc.product_id = p.id WHERE pc.category_id = ? AND p.id != ? AND p.is_visible = 1 AND ${INSTOCK} ORDER BY p.total_sold DESC LIMIT 40`).all(c0.id, prod.id)).filter((x, i, a2) => a2.findIndex(y => y.id === x.id) === i);
      rel = rankForProduct(prod, rel);
      if (req.query.hm !== '1') db.prepare('UPDATE products SET views = views + 1 WHERE id = ?').run(prod.id); // HQ looking at the page is not a view
      return html(res, V.product(full, { related: markFits(rel.slice(0, 8).map(cat.summary), rigFor(req), req), trail, delivery: deliveryFor(prod), bundle: bundleFor(prod), fit: (() => { const rows = fit.check(prod.id)?.rows; if (!rows) return null; const lines = fit.summarize(rows); return { lines, vehicles: new Set(rows.map(r => r.year + r.make + r.model + r.submodel)).size }; })() }));
    }
    const c = db.prepare('SELECT * FROM categories WHERE url = ? COLLATE NOCASE AND is_visible = 1').get(u);
    if (c) {
      if (u !== p) return res.redirect(301, u);
      const f = readFilters(req), node = catMap().get(c.id);
      const r = list({ catIds: descendants(c.id), f }); r.items = markFits(r.items, rigFor(req), req);
      const subs = (node?.children || []).map(k => ({ name: k.name, url: k.url, count: catCount(k.id) })).filter(k => k.count);
      return html(res, V.listing({ kind: 'category', title: c.name, desc: c.description, url: c.url, trail: trailFor(node || c), subs, ...r, page: f.page, per: 24, image: c.image_url }));
    }
    const b = db.prepare('SELECT * FROM brands WHERE url = ? COLLATE NOCASE').get(u);
    if (b) {
      if (u !== p) return res.redirect(301, u);
      const f = readFilters(req), r = list({ brandId: b.id, f }); r.items = markFits(r.items, rigFor(req), req);
      return html(res, V.listing({ kind: 'brand', title: b.name, desc: b.meta_desc, url: b.url, trail: [{ name: 'Brands', url: '/brands/' }, { name: b.name }], ...r, page: f.page, per: 24, image: b.image_url }));
    }
    const pg = db.prepare('SELECT * FROM pages WHERE url = ? COLLATE NOCASE').get(u);
    if (pg && (pg.is_visible || pg.type === 'post' || (pg.body || '').replace(/<[^>]+>/g, '').trim().length > 40)) { // hidden from the menu is not hidden from the address
      if (pg.type === 'link') return res.redirect(302, pg.body || '/');
      if (/contact/i.test(pg.type || '') && (!pg.body || /contact/i.test(pg.url))) return res.redirect(301, '/contact');
      if (PLACEHOLDER.test(pg.body || '')) { const alt = db.prepare("SELECT url FROM pages WHERE url != ? AND type != 'post' AND name LIKE '%ship%' AND LENGTH(body) > 200 AND body NOT LIKE '%To edit this page, log in%' ORDER BY is_visible DESC, in_menu DESC, sort LIMIT 1").get(pg.url); return res.redirect(302, alt?.url || '/'); }
      return html(res, V.staticPage(VISITS.on && pg.url === '/privacy-policy/' ? { ...pg, body: pg.body + PRIVACY_NOTE } : pg));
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
// real stock for Ballistic-made parts comes from HQ (BigCommerce numbers are placeholders)
let hqBusy = false;
async function hqStock(why = 'timer') {
  if (!cfg.hqStockKey || hqBusy) return null;
  if (!st().useHqStock) { // switched off in Settings until HQ's counts are trustworthy: Ballistic parts show "In stock"
    const n = db.prepare("UPDATE products SET inventory_tracking = 'none', hq_at = NULL WHERE hq_at IS NOT NULL").run().changes;
    if (n) { console.log(`HQ stock is off: ${n} Ballistic parts back to "In stock"`); bust(); }
    setJSON('hq_stock', { ok: true, off: true, why, checked: new Date().toISOString() }); return null;
  }
  hqBusy = true;
  try { const r = await syncFromHq({ db, url: cfg.hqUrl, storeKey: cfg.hqStockKey, log: m => console.log(m) }); setJSON('hq_stock', { ...r, ok: true, why, checked: new Date().toISOString() }); bust(); return r; }
  catch (e) { console.error(e.message); setJSON('hq_stock', { ok: false, error: e.message, why, checked: new Date().toISOString() }); return null; }
  finally { hqBusy = false; }
}
setTimeout(() => hqStock('start'), 20000); setInterval(() => hqStock(), 10 * 60000);
async function runImport(who = 'system') {
  if (!bc) throw new Error('BigCommerce isn’t connected (BC_STORE_HASH and BC_ACCESS_TOKEN).');
  if (importing) return importing;
  const logLines = []; let copied = false;
  importing = importFromBigCommerce({ db, bc, dataDir, liveSite: env.LIVE_SITE || 'https://ballisticfabrication.com', log: m => { console.log(m); logLines.push(m); setJSON('import_log', { at: Date.now(), running: !copied, lines: logLines.slice(-40) }); } })
    .then(stats => { copied = true; bust(); setJSON('last_import', { at: new Date().toISOString(), stats, source: 'bc' }); if (stats.storefront) setJSON('copy_scope', COPY_SCOPE); hqStock('after import'); logEvent(who, 'import', 'Copied catalog from BigCommerce: ' + JSON.stringify(stats)); setJSON('import_log', { at: Date.now(), running: false, lines: logLines.slice(-40) }); setTimeout(bust, 120000); setTimeout(bust, 900000); return stats; })
    .catch(e => { logEvent(who, 'import', 'Import FAILED: ' + e.message); setJSON('import_log', { at: Date.now(), running: false, error: e.message, lines: logLines.slice(-40) }); throw e; })
    .finally(() => { importing = null; });
  return importing;
}
let fitting = null, custImporting = null;
function jobLog(key) { const lines = []; return m => { console.log(m); lines.push(m); setJSON(key, { at: Date.now(), running: true, lines: lines.slice(-30) }); }; }
function runFitment(who = 'system') {
  if (fitting) return fitting;
  const log = jobLog('fitment_log');
  fitting = importFromApa({ db, base: env.APA_BASE || undefined, log })
    .then(r => { bust(); logEvent(who, 'import', `Copied vehicle fitment: ${r.rows} rows, ${r.products} products`); setJSON('fitment_log', { ...getJSON('fitment_log', {}), running: false, result: r, at: Date.now() }); return r; })
    .catch(e => { setJSON('fitment_log', { ...getJSON('fitment_log', {}), running: false, error: e.message }); throw e; })
    .finally(() => { fitting = null; });
  return fitting;
}
function runCustomers(who = 'system') {
  if (!bc) return Promise.reject(new Error('BigCommerce isn’t connected.'));
  if (custImporting) return custImporting;
  const log = jobLog('customers_log');
  custImporting = importCustomersAndOrders({ db, bc, getJSON, setJSON, log, liveSite: env.LIVE_SITE || 'https://ballisticfabrication.com' })
    .then(r => { bust(); logEvent(who, 'import', 'Copied customers, dealers and orders: ' + JSON.stringify(r)); setJSON('customers_log', { ...getJSON('customers_log', {}), running: false, result: r, at: Date.now() }); return r; })
    .catch(e => { setJSON('customers_log', { ...getJSON('customers_log', {}), running: false, error: e.message }); throw e; })
    .finally(() => { custImporting = null; });
  return custImporting;
}
// Until the domain swap, BigCommerce is still the store people buy from, so this copy follows it: once at start when the
// copy is older than 20 hours, then every night at 1 AM Arizona. It only reads BigCommerce. A backup is taken first, so the
// copy before it can be brought back. It stops by itself once "Site is live" is on, because from then on this store is the master.
// Which BigCommerce storefront (channel) is ballisticfabrication.com, and which products are on it? The BigCommerce account is
// shared by several storefronts, and the copy above reads every product in the account. Read only; names and counts are saved.
async function readChannels() {
  if (!bc) return null;
  try {
    const liveHost = new URL(env.LIVE_SITE || 'https://ballisticfabrication.com').hostname.replace(/^www\./, '');
    const chans = ((await bc.call('/v3/channels?limit=100')) || {}).data || [];
    const sites = ((await bc.call('/v3/sites?limit=100')) || {}).data || [];
    const siteOf = id => (sites.find(x => +x.channel_id === +id) || {}).url || '';
    const live = sites.find(x => { try { return new URL(x.url).hostname.replace(/^www\./, '') === liveHost; } catch { return false; } });
    const out = { at: new Date().toISOString(), channels: chans.map(c => ({ id: c.id, name: c.name, type: c.type, platform: c.platform, status: c.status, site: siteOf(c.id) })), liveChannel: live ? +live.channel_id : null };
    if (live) {
      const ids = [...new Set((await bc.all(`/v3/catalog/products/channel-assignments?channel_id:in=${live.channel_id}`, 250)).map(a => +a.product_id))];
      const here = new Map(db.prepare('SELECT id, is_visible v FROM products').all().map(r => [r.id, r.v]));
      const on = new Set(ids);
      Object.assign(out, { liveChannelProducts: ids.length, ofThoseHere: ids.filter(i => here.has(i)).length, ofThoseVisibleHere: ids.filter(i => here.get(i) === 1).length,
        visibleHereNotOnLiveChannel: [...here].filter(([i, v]) => v === 1 && !on.has(i)).length });
      setJSON('live_channel_products', ids);
    }
    setJSON('bc_channels', out); return out;
  } catch (e) { const out = { at: new Date().toISOString(), error: String(e.message).slice(0, 160) }; setJSON('bc_channels', out); return out; }
}
// Counts only: how many copied customers and past orders are the live storefront's, and how many came from the other
// storefronts of the same BigCommerce account. Marks the rows, deletes nothing. Runs once after start, then on request.
let scoping = null;
// Dealer levels (see lib/customers.js). Once per store: add his seven percent levels, take BigCommerce's own percent for levels
// that are BigCommerce customer groups, and drop the three made-up levels of the Dec 1 build where no dealer is on them.
// No dealer is moved to another level here.
const dealerSlug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const dealersOn = id => db.prepare("SELECT COUNT(*) n FROM customers WHERE type = 'dealer' AND tier = ?").get(id).n;
async function setDealerLevels() {
  if (getJSON('dealer_levels_v1', null)?.ok) return null;
  const stg = getJSON('store_settings', {}) || {};
  let tiers = (stg.dealerTiers || []).map(t => ({ ...t }));
  if (bc) {
    const groups = await bc.call('/v2/customer_groups?limit=250');
    for (const g of groups || []) {
      const t = tiers.find(x => x.id === dealerSlug(g.name)); if (!t) continue;
      const pct = (g.discount_rules || []).find(r => r.type === 'all' && r.method === 'percent')?.amount;
      t.name = g.name; t.discount = pct ? +pct : 0; t.fromBigCommerce = true;
    }
  }
  const kept = [];
  tiers = tiers.filter(t => { if (!OLD_MADE_UP_TIERS.includes(t.id) || t.fromBigCommerce) return true; if (dealersOn(t.id)) { kept.push(t.id); return true; } return false; });
  tiers = [...DEFAULT_TIERS.filter(d => !tiers.some(t => t.id === d.id)).map(d => ({ ...d })), ...tiers];
  setJSON('store_settings', { ...stg, dealerTiers: tiers }); bust();
  const r = { ok: true, at: new Date().toISOString(), levels: tiers.length, madeUpLevelsStillInUse: kept };
  setJSON('dealer_levels_v1', r); return r;
}
// Counts only, no percents and no names: which levels exist and how many dealers are on each.
function dealerLevelCounts() {
  const tiers = (getJSON('store_settings', {}) || {}).dealerTiers || DEFAULT_TIERS;
  const known = new Set(tiers.map(t => t.id));
  const none = db.prepare("SELECT tier, COUNT(*) n FROM customers WHERE type = 'dealer' GROUP BY tier").all().filter(r => !known.has(r.tier)).reduce((a, r) => a + r.n, 0);
  return { set: getJSON('dealer_levels_v1', null), levels: tiers.map(t => ({ id: t.id, fromBigCommerce: !!t.fromBigCommerce, hasPercent: +t.discount > 0, hasPriceList: !!t.priceList, dealers: dealersOn(t.id) })), dealersWithoutLevel: none };
}
// One-time removal he approved on Dec 24, 2026 (his words to the question: "Yes, move forward"): the ADS and Ballistic Diesel
// customers and past orders that the Dec 1 copy brought into this test store. Never more rows than he was shown (420 / 149).
// A full copy of the database is kept first in DATA_DIR/kept. BigCommerce is not touched. See lib/cleanup.js.
async function removeApprovedRows() {
  if (st().launched || getJSON('removed_other_storefronts', null)?.ok) return null;
  if (!getJSON('customer_scope', null)?.ok) return null; // rows are marked by storefront first
  const r = await removeOtherStorefronts({ db, channels: (env.REMOVE_CHANNELS || '1848902,1890623').split(','), maxOrders: +(env.REMOVE_MAX_ORDERS || 149), maxCustomers: +(env.REMOVE_MAX_CUSTOMERS || 420), keepDir: path.join(cfg.dataDir, 'kept') })
    .catch(e => ({ ok: false, at: new Date().toISOString(), error: String(e.message).slice(0, 160) }));
  setJSON('removed_other_storefronts', r); bust();
  if (r.ok && (r.removed.orders || r.removed.customers)) { logEvent('system', 'cleanup', `Removed ${r.removed.customers} customers and ${r.removed.orders} past orders of other storefronts. Backup kept: ${r.backup}`); runCustomerScope(); }
  else if (!r.ok) console.error('Removal of other storefronts’ rows did not run:', r.error);
  return r;
}
function runCustomerScope() {
  if (!bc) return Promise.resolve(null);
  if (scoping) return scoping;
  scoping = customerScope({ db, bc, liveSite: env.LIVE_SITE || 'https://ballisticfabrication.com' })
    .catch(e => ({ ok: false, at: new Date().toISOString(), error: String(e.message).slice(0, 160) }))
    .then(r => { setJSON('customer_scope', r); return r; }).finally(() => { scoping = null; });
  return scoping;
}
const COPY_SCOPE = 'live-storefront-only-v2'; // v2: pages and redirects of other storefronts left out too
const REFRESH_HOURS = env.REFRESH_HOURS != null && env.REFRESH_HOURS !== '' ? +env.REFRESH_HOURS : 20;
let refreshing = false;
async function refreshFromLive(why) {
  if (!bc || st().launched || importing || refreshing) return null;
  const last = Date.parse((getJSON('last_import', {}) || {}).at || '') || 0;
  if (Date.now() - last < REFRESH_HOURS * 3600000 && getJSON('copy_scope', '') === COPY_SCOPE) return null; // a copy made before the storefront filter is redone once
  refreshing = true;
  try {
    try { await protection.backupNow('manual'); } catch (e) { console.error('Backup before the catalog refresh failed:', e.message); }
    const stats = await runImport(why);
    try { await runFitment(why); } catch (e) { console.error('Fitment refresh failed:', e.message); }
    try { await readChannels(); } catch { }
    setJSON('copy_scope', COPY_SCOPE);
    setJSON('refresh', { ok: true, why, at: new Date().toISOString() });
    return stats;
  } catch (e) { console.error('Catalog refresh failed:', e.message); setJSON('refresh', { ok: false, why, at: new Date().toISOString(), error: String(e.message).slice(0, 160) }); return null; }
  finally { refreshing = false; }
}
app.listen(cfg.port, () => {
  console.log(`Ballistic store on ${cfg.publicUrl} (port ${cfg.port}). Stripe ${pay ? 'ON' : 'off'}, PayPal ${pp ? 'ON (' + cfg.paypalEnv + ')' : 'off'}, HQ stock ${cfg.hqStockKey ? 'ON' : 'off'}, BigCommerce ${bc ? 'connected' : 'not connected'}, email ${mail.enabled ? 'ON' : 'off'}.`);
  admin.ensureOwner();
  protection.start();
  const n = db.prepare('SELECT COUNT(*) n FROM products').get().n;
  if (bc && (!n || getJSON('last_import', {})?.source !== 'bc')) runImport(n ? 'BigCommerce connected' : 'first start').then(() => runFitment('first start').catch(e => console.error('Fitment at first start failed:', e.message))).then(() => runCustomers('first start')).catch(e => console.error('First import failed:', e.message));
  setTimeout(() => { if (!getJSON('customer_scope', null)?.ok) runCustomerScope(); }, +env.SCOPE_START_MS || 150000);
  setTimeout(() => readChannels(), +env.CHANNELS_START_MS || 90000);
  setTimeout(() => removeApprovedRows(), +env.REMOVE_START_MS || 30000);
  setTimeout(() => setDealerLevels().catch(e => console.error('Dealer levels not set:', e.message)), +env.LEVELS_START_MS || 40000);
  // news posts were added to the copy on Dec 24; a store copied before that reads them once at start (BigCommerce is only read)
  setTimeout(() => { if (bc && !st().launched && !getJSON('news_copied', null)) importNews({ db, bc }).then(n => { setJSON('news_copied', { at: new Date().toISOString(), posts: n }); bust(); return mirrorImages({ db, dataDir: cfg.dataDir }); }).catch(e => console.error('News copy failed:', e.message)); }, +env.NEWS_START_MS || 20000);
  setTimeout(() => refreshFromLive('catalog refresh at start'), +env.REFRESH_START_MS || 45000);
  setInterval(() => { if (new Date(Date.now() - 7 * 3600000).getUTCHours() === 1) refreshFromLive('nightly catalog refresh'); }, 20 * 60000); // 1 AM Arizona
  if (pay) { setTimeout(() => ord.sweep(), 20000); setInterval(() => ord.sweep(), 5 * 60000); }
  setTimeout(() => ord.jobs(), 60000); setInterval(() => ord.jobs(), 30 * 60000);
});
