// One-way copy from BigCommerce: categories, brands, products (variants, options, modifiers, images, custom fields,
// related products, videos, reviews), web pages, 301 redirects and store details. Safe to run again: it refreshes
// everything it finds and keeps anything edited only here (orders, settings, admin logins).
// Images (product photos and pictures inside descriptions) are downloaded to our own disk so nothing breaks
// once the BigCommerce store is closed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { reindex } from './db.js';

export function bcClient({ storeHash, token, apiBase }) {
  const base = (apiBase || 'https://api.bigcommerce.com') + `/stores/${storeHash}`;
  async function call(p, tries = 0) {
    const res = await fetch(base + p, { headers: { 'X-Auth-Token': token, Accept: 'application/json' } });
    if (res.status === 429 && tries < 6) { await new Promise(r => setTimeout(r, (+res.headers.get('x-rate-limit-time-reset-ms') || 2000) + 200)); return call(p, tries + 1); }
    if (res.status === 204 || res.status === 404) return null;
    const text = await res.text();
    if (res.status === 403) throw new Error(`BigCommerce refused ${p.split('?')[0]} (403). The API account needs read access to that area.`);
    if (!res.ok) throw new Error(`BigCommerce ${p.split('?')[0]} returned ${res.status}: ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  }
  async function all(p, limit = 250) { // V3 paging
    const out = [];
    for (let page = 1; page < 500; page++) {
      const d = await call(`${p}${p.includes('?') ? '&' : '?'}limit=${limit}&page=${page}`);
      if (!d || !d.data) break;
      out.push(...d.data);
      const tp = d.meta?.pagination?.total_pages || 1;
      if (page >= tp) break;
    }
    return out;
  }
  return { call, all };
}

const nz = v => (v === null || v === undefined ? null : +v);
const urlOf = o => (o?.custom_url?.url || o?.url || '').trim();

export async function importFromBigCommerce({ db, bc, dataDir, log = console.log, downloadImages = true }) {
  const t0 = Date.now(), stats = {};
  const step = async (name, fn) => { log(`Importing ${name}…`); const n = await fn(); stats[name] = n; log(`  ${name}: ${n}`); };

  await step('store', async () => {
    const s = await bc.call('/v2/store').catch(() => null);
    if (!s) return 0;
    const info = { name: s.name, phone: s.phone, email: s.admin_email && '', address: s.address, logo: s.logo?.url || '', domain: s.domain, currency: s.currency };
    db.prepare("INSERT INTO settings (key, value) VALUES ('bc_store', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(info));
    const last = await bc.call('/v2/orders?sort=id:desc&limit=1').catch(() => null);
    if (last && last[0]) db.prepare("INSERT INTO settings (key, value) VALUES ('bc_last_order', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(last[0].id));
    return 1;
  });

  await step('categories', async () => {
    const rows = await bc.all('/v3/catalog/categories');
    const up = db.prepare(`INSERT INTO categories (id, parent_id, name, description, url, sort_order, image_url, is_visible, meta_title, meta_desc)
      VALUES (@id, @parent_id, @name, @description, @url, @sort_order, @image_url, @is_visible, @meta_title, @meta_desc)
      ON CONFLICT(id) DO UPDATE SET parent_id=excluded.parent_id, name=excluded.name, description=excluded.description, url=excluded.url,
      sort_order=excluded.sort_order, image_url=excluded.image_url, is_visible=excluded.is_visible, meta_title=excluded.meta_title, meta_desc=excluded.meta_desc`);
    db.transaction(() => {
      db.prepare('UPDATE categories SET url = NULL').run(); // avoid unique clashes when BigCommerce URLs were swapped
      for (const c of rows) up.run({ id: c.id, parent_id: c.parent_id || 0, name: c.name, description: c.description || '', url: urlOf(c) || `/category-${c.id}/`,
        sort_order: c.sort_order || 0, image_url: c.image_url || '', is_visible: c.is_visible ? 1 : 0, meta_title: c.page_title || '', meta_desc: c.meta_description || '' });
      const ids = rows.map(c => c.id);
      if (ids.length) db.prepare(`DELETE FROM categories WHERE id NOT IN (${ids.join(',')})`).run();
    })();
    return rows.length;
  });

  await step('brands', async () => {
    const rows = await bc.all('/v3/catalog/brands');
    const up = db.prepare(`INSERT INTO brands (id, name, url, image_url, meta_desc) VALUES (@id, @name, @url, @image_url, @meta_desc)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, url=excluded.url, image_url=excluded.image_url, meta_desc=excluded.meta_desc`);
    db.transaction(() => {
      db.prepare('UPDATE brands SET url = NULL').run();
      for (const b of rows) up.run({ id: b.id, name: b.name, url: urlOf(b) || `/brands/${b.id}/`, image_url: b.image_url || '', meta_desc: b.meta_description || '' });
    })();
    return rows.length;
  });

  let products = [];
  await step('products', async () => {
    products = await bc.all('/v3/catalog/products?include=variants,images,custom_fields,options,modifiers,videos,bulk_pricing_rules', 100);
    const P = db.prepare(`INSERT INTO products (id, name, sku, url, type, price, sale_price, retail_price, cost_price, description, brand_id, weight, width, height, depth,
      inventory_level, inventory_tracking, inventory_warning, is_visible, is_featured, total_sold, sort_order, availability, availability_desc, condition, upc, mpn, gtin,
      meta_title, meta_desc, search_keywords, warranty, free_shipping, fixed_shipping, min_qty, max_qty, date_created, date_modified)
      VALUES (@id, @name, @sku, @url, @type, @price, @sale_price, @retail_price, @cost_price, @description, @brand_id, @weight, @width, @height, @depth,
      @inventory_level, @inventory_tracking, @inventory_warning, @is_visible, @is_featured, @total_sold, @sort_order, @availability, @availability_desc, @condition, @upc, @mpn, @gtin,
      @meta_title, @meta_desc, @search_keywords, @warranty, @free_shipping, @fixed_shipping, @min_qty, @max_qty, @date_created, @date_modified)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, sku=excluded.sku, url=excluded.url, type=excluded.type, price=excluded.price, sale_price=excluded.sale_price,
      retail_price=excluded.retail_price, cost_price=excluded.cost_price, description=excluded.description, brand_id=excluded.brand_id, weight=excluded.weight,
      width=excluded.width, height=excluded.height, depth=excluded.depth, inventory_level=excluded.inventory_level, inventory_tracking=excluded.inventory_tracking,
      inventory_warning=excluded.inventory_warning, is_visible=excluded.is_visible, is_featured=excluded.is_featured, total_sold=excluded.total_sold,
      sort_order=excluded.sort_order, availability=excluded.availability, availability_desc=excluded.availability_desc, condition=excluded.condition, upc=excluded.upc,
      mpn=excluded.mpn, gtin=excluded.gtin, meta_title=excluded.meta_title, meta_desc=excluded.meta_desc, search_keywords=excluded.search_keywords, warranty=excluded.warranty,
      free_shipping=excluded.free_shipping, fixed_shipping=excluded.fixed_shipping, min_qty=excluded.min_qty, max_qty=excluded.max_qty,
      date_created=excluded.date_created, date_modified=excluded.date_modified`);
    const keepLocal = new Map(db.prepare("SELECT url, local FROM images WHERE local != ''").all().map(r => [r.url, r.local]));
    const I = db.prepare('INSERT INTO images (id, product_id, url, local, sort, is_thumb, alt) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const V = db.prepare('INSERT INTO variants (id, product_id, sku, price, sale_price, weight, inventory_level, purchasing_disabled, image_url, option_values) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const O = db.prepare('INSERT INTO options (id, product_id, display_name, type, sort, vals) VALUES (?, ?, ?, ?, ?, ?)');
    const M = db.prepare('INSERT INTO modifiers (id, product_id, display_name, type, required, sort, config, vals) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const F = db.prepare('INSERT INTO custom_fields (id, product_id, name, value) VALUES (?, ?, ?, ?)');
    const PC = db.prepare('INSERT OR IGNORE INTO product_categories (product_id, category_id) VALUES (?, ?)');
    const R = db.prepare('INSERT OR IGNORE INTO related (product_id, related_id) VALUES (?, ?)');
    const VI = db.prepare('INSERT INTO videos (product_id, video_id, title) VALUES (?, ?, ?)');
    const BP = db.prepare('INSERT INTO bulk_pricing (product_id, qmin, qmax, type, amount) VALUES (?, ?, ?, ?, ?)');
    db.transaction(() => {
      db.prepare('UPDATE products SET url = NULL').run();
      for (const t of ['images', 'variants', 'options', 'modifiers', 'custom_fields', 'product_categories', 'related', 'videos', 'bulk_pricing']) db.prepare(`DELETE FROM ${t}`).run();
      for (const p of products) {
        P.run({ id: p.id, name: p.name, sku: p.sku || '', url: urlOf(p) || `/product-${p.id}/`, type: p.type || 'physical', price: +p.price || 0, sale_price: +p.sale_price || 0,
          retail_price: +p.retail_price || 0, cost_price: +p.cost_price || 0, description: p.description || '', brand_id: p.brand_id || null,
          weight: +p.weight || 0, width: +p.width || 0, height: +p.height || 0, depth: +p.depth || 0, inventory_level: p.inventory_level || 0,
          inventory_tracking: p.inventory_tracking || 'none', inventory_warning: p.inventory_warning_level || 0, is_visible: p.is_visible ? 1 : 0,
          is_featured: p.is_featured ? 1 : 0, total_sold: p.total_sold || 0, sort_order: p.sort_order || 0, availability: p.availability || 'available',
          availability_desc: p.availability_description || '', condition: p.condition || 'New', upc: p.upc || '', mpn: p.mpn || '', gtin: p.gtin || '',
          meta_title: p.page_title || '', meta_desc: p.meta_description || '', search_keywords: p.search_keywords || '', warranty: p.warranty || '',
          free_shipping: p.is_free_shipping ? 1 : 0, fixed_shipping: +p.fixed_cost_shipping_price || 0, min_qty: p.order_quantity_minimum || 0,
          max_qty: p.order_quantity_maximum || 0, date_created: p.date_created || null, date_modified: p.date_modified || null });
        for (const im of p.images || []) { const u = im.url_zoom || im.url_standard; I.run(im.id, p.id, u, keepLocal.get(u) || '', im.sort_order || 0, im.is_thumbnail ? 1 : 0, im.description || ''); }
        const multi = (p.variants || []).length > 1 || (p.options || []).length > 0;
        for (const v of p.variants || []) {
          V.run(v.id, p.id, v.sku || '', multi ? nz(v.price) : null, multi ? nz(v.sale_price) : null, multi ? nz(v.weight) : null, v.inventory_level || 0, v.purchasing_disabled ? 1 : 0,
            v.image_url || '', JSON.stringify((v.option_values || []).map(o => ({ option_id: o.option_id, id: o.id, label: o.label, name: o.option_display_name }))));
        }
        for (const o of p.options || []) O.run(o.id, p.id, o.display_name, o.type, o.sort_order || 0, JSON.stringify((o.option_values || []).map(x => ({ id: x.id, label: x.label, sort: x.sort_order || 0, is_default: !!x.is_default, data: x.value_data || null }))));
        for (const m of p.modifiers || []) M.run(m.id, p.id, m.display_name, m.type, m.required ? 1 : 0, m.sort_order || 0, JSON.stringify(m.config || {}),
          JSON.stringify((m.option_values || []).map(x => ({ id: x.id, label: x.label, sort: x.sort_order || 0, is_default: !!x.is_default, adj: x.adjusters?.price?.adjuster ? { type: x.adjusters.price.adjuster, value: +x.adjusters.price.adjuster_value || 0 } : null }))));
        for (const f of p.custom_fields || []) F.run(f.id, p.id, f.name, f.value);
        for (const c of p.categories || []) PC.run(p.id, c);
        for (const r of p.related_products || []) if (r > 0) R.run(p.id, r);
        for (const v of p.videos || []) VI.run(p.id, v.video_id, v.title || '');
        for (const b of p.bulk_pricing_rules || []) BP.run(p.id, b.quantity_min || 1, b.quantity_max || 0, b.type || 'percent', +b.amount || 0);
      }
      const ids = products.map(p => p.id);
      if (ids.length) db.prepare(`DELETE FROM products WHERE id NOT IN (${ids.join(',')})`).run();
    })();
    return products.length;
  });

  await step('reviews', async () => {
    let n = 0;
    const up = db.prepare(`INSERT INTO reviews (id, product_id, title, text, rating, name, email, status, date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET title=excluded.title, text=excluded.text, rating=excluded.rating, status=excluded.status`);
    for (const p of products.filter(p => p.reviews_count > 0)) {
      const rows = await bc.all(`/v3/catalog/products/${p.id}/reviews`).catch(() => []);
      for (const r of rows) { up.run(r.id, p.id, r.title || '', r.text || '', r.rating || 5, r.name || 'Customer', r.email || '', r.status === 'approved' ? 'approved' : 'pending', r.date_reviewed || r.date_created); n++; }
    }
    return n;
  });

  await step('pages', async () => {
    const rows = await bc.all('/v3/content/pages?include=body').catch(e => { log('  pages skipped: ' + e.message); return []; });
    const up = db.prepare(`INSERT INTO pages (id, name, url, body, is_visible, in_menu, sort, meta_title, meta_desc, type) VALUES (@id, @name, @url, @body, @is_visible, @in_menu, @sort, @meta_title, @meta_desc, @type)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, url=excluded.url, body=excluded.body, is_visible=excluded.is_visible, in_menu=excluded.in_menu, sort=excluded.sort,
      meta_title=excluded.meta_title, meta_desc=excluded.meta_desc, type=excluded.type`);
    db.transaction(() => {
      for (const p of rows) {
        if (p.is_homepage) continue;
        up.run({ id: p.id, name: p.name, url: p.url || `/page-${p.id}/`, body: p.body || '', is_visible: p.is_visible ? 1 : 0, in_menu: p.is_visible ? 1 : 0,
          sort: p.sort_order || 0, meta_title: p.meta_title || '', meta_desc: p.meta_description || '', type: p.type || 'page' });
      }
    })();
    return rows.length;
  });

  await step('redirects', async () => {
    const rows = await bc.all('/v3/storefront/redirects?include=to_url').catch(e => { log('  redirects skipped: ' + e.message); return []; });
    const up = db.prepare('INSERT INTO redirects (from_path, to_url) VALUES (?, ?) ON CONFLICT(from_path) DO UPDATE SET to_url = excluded.to_url');
    db.transaction(() => { for (const r of rows) { const to = r.to_url || r.to?.url; if (r.from_path && to) up.run(r.from_path.toLowerCase(), to.replace(/^https?:\/\/[^/]+/, '')); } })();
    return rows.length;
  });

  stats.searchIndex = reindex(db);
  db.prepare("INSERT INTO settings (key, value) VALUES ('last_import', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify({ at: new Date().toISOString(), stats, seconds: Math.round((Date.now() - t0) / 1000) }));
  log(`Catalog import finished in ${Math.round((Date.now() - t0) / 1000)}s`);
  if (downloadImages) mirrorImages({ db, dataDir, log }).catch(e => log('Image download stopped: ' + e.message));
  return stats;
}

// Download every remote picture (product photos, category/brand images, and <img> inside descriptions and pages)
// to DATA_DIR/media and point the database at our copy.
export async function mirrorImages({ db, dataDir, log = console.log }) {
  const dir = path.join(dataDir, 'media');
  fs.mkdirSync(dir, { recursive: true });
  const done = new Map();
  const nameFor = u => crypto.createHash('sha1').update(u).digest('hex').slice(0, 20) + (path.extname(new URL(u).pathname).toLowerCase().match(/^\.(jpe?g|png|gif|webp|svg)$/) ? path.extname(new URL(u).pathname).toLowerCase() : '.jpg');
  async function grab(u) {
    if (!/^https?:\/\//.test(u)) return null;
    if (done.has(u)) return done.get(u);
    const name = nameFor(u), f = path.join(dir, name);
    if (fs.existsSync(f) && fs.statSync(f).size > 0) { done.set(u, '/media/' + name); return '/media/' + name; }
    try {
      const r = await fetch(u);
      if (!r.ok) throw new Error(r.status);
      fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()));
      db.prepare('INSERT INTO files (name, path, created) VALUES (?, ?, ?)').run(name, f, new Date().toISOString());
      done.set(u, '/media/' + name); return '/media/' + name;
    } catch (e) { done.set(u, null); return null; }
  }
  async function pool(items, fn, n = 6) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) await fn(items[i++]); })); }

  const imgs = db.prepare("SELECT id, url FROM images WHERE local = '' AND url != ''").all();
  log(`Downloading ${imgs.length} product photos…`);
  let n = 0;
  await pool(imgs, async im => { const l = await grab(im.url); if (l) { db.prepare('UPDATE images SET local = ? WHERE id = ?').run(l, im.id); n++; } });
  const vimgs = db.prepare("SELECT id, image_url FROM variants WHERE image_url LIKE 'http%'").all();
  await pool(vimgs, async v => { const l = await grab(v.image_url); if (l) db.prepare('UPDATE variants SET image_url = ? WHERE id = ?').run(l, v.id); });
  for (const t of ['categories', 'brands']) {
    const rows = db.prepare(`SELECT id, image_url FROM ${t} WHERE image_url LIKE 'http%'`).all();
    await pool(rows, async r => { const l = await grab(r.image_url); if (l) db.prepare(`UPDATE ${t} SET image_url = ? WHERE id = ?`).run(l, r.id); });
  }
  // pictures inside HTML (descriptions, pages, category text)
  const re = /(src|href)=["'](https?:\/\/[^"']*(?:bigcommerce\.com|\/product_images\/|\/content\/)[^"']*\.(?:jpe?g|png|gif|webp|svg|pdf))(?:\?[^"']*)?["']/gi;
  for (const [t, col] of [['products', 'description'], ['pages', 'body'], ['categories', 'description']]) {
    const rows = db.prepare(`SELECT id, ${col} html FROM ${t} WHERE ${col} LIKE '%http%'`).all();
    for (const r of rows) {
      const urls = [...new Set([...r.html.matchAll(re)].map(m => m[2]))];
      if (!urls.length) continue;
      let html = r.html;
      for (const u of urls) { const l = await grab(u); if (l) html = html.split(u).join(l); }
      if (html !== r.html) db.prepare(`UPDATE ${t} SET ${col} = ? WHERE id = ?`).run(html, r.id);
    }
  }
  const s = db.prepare("SELECT value FROM settings WHERE key='bc_store'").get();
  if (s) { const info = JSON.parse(s.value); if (info.logo && /^http/.test(info.logo)) { const l = await grab(info.logo); if (l) { info.logo = l; db.prepare("UPDATE settings SET value = ? WHERE key = 'bc_store'").run(JSON.stringify(info)); } } }
  log(`Images: ${n} product photos saved on our disk.`);
  db.prepare("INSERT INTO settings (key, value) VALUES ('images_mirrored', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(new Date().toISOString());
  return n;
}
