// One-way copy from BigCommerce: categories, brands, products (variants, options, modifiers, images, custom fields,
// related products, videos, reviews), web pages, 301 redirects and store details. Safe to run again: it refreshes
// everything it finds and keeps anything edited only here (orders, settings, admin logins).
// Images (product photos and pictures inside descriptions) are downloaded to our own disk so nothing breaks
// once the BigCommerce store is closed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { reindex } from './db.js';
import { DEFAULT_TIERS } from './customers.js';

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
    for (let page = 1; page <= 5000; page++) { // BigCommerce gives 10 products a page when options are included, so 500 pages cut a big catalog short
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

// The BigCommerce account can hold several storefronts (channels). This finds the one whose site is the live store's address.
export async function liveSiteRow(bc, liveSite) {
  let host; try { host = new URL(liveSite).hostname.replace(/^www\./, ''); } catch { return null; }
  const sites = ((await bc.call('/v3/sites?limit=100').catch(() => null)) || {}).data || [];
  return sites.find(x => { try { return new URL(x.url).hostname.replace(/^www\./, '') === host; } catch { return false; } }) || null;
}
export async function liveChannel(bc, liveSite) { const hit = await liveSiteRow(bc, liveSite); return hit ? +hit.channel_id : null; }

export async function importFromBigCommerce({ db, bc, dataDir, log = console.log, downloadImages = true, liveSite = '' }) {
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
    const inc = 'include=variants,images,custom_fields,options,modifiers,videos,bulk_pricing_rules';
    // Only the products the live storefront carries. Other storefronts in the same BigCommerce account (other brands) stay out.
    const chan = liveSite ? await liveChannel(bc, liveSite) : null;
    if (chan) {
      const ids = [...new Set((await bc.all(`/v3/catalog/products/channel-assignments?channel_id:in=${chan}`, 250)).map(a => +a.product_id))].filter(Boolean);
      log(`  the live storefront (channel ${chan}) carries ${ids.length} products`);
      if (!ids.length) throw new Error('BigCommerce lists no products on the live storefront. Nothing was changed.');
      for (let i = 0; i < ids.length; i += 40) products.push(...await bc.all(`/v3/catalog/products?id:in=${ids.slice(i, i + 40).join(',')}&${inc}`, 100));
      const seen = new Set(); products = products.filter(p => !seen.has(p.id) && seen.add(p.id));
      if (products.length < ids.length * 0.9) throw new Error(`BigCommerce returned ${products.length} of the ${ids.length} products on the live storefront. Nothing was changed.`);
      stats.storefront = chan;
    } else {
      log('  no storefront matches the live site address, so every product in the account is copied');
      products = await bc.all('/v3/catalog/products?' + inc, 100);
    }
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
    const all = await bc.all('/v3/content/pages?include=body').catch(e => { log('  pages skipped: ' + e.message); return []; });
    // A page belongs to one storefront. Only the live storefront's pages are kept: another storefront in the same BigCommerce
    // account can have a page at the same address (its own About Us), and that one must never replace ours.
    const chan = liveSite ? await liveChannel(bc, liveSite).catch(() => null) : null;
    const ours = p => !chan || p.channel_id == null || +p.channel_id === chan;
    const rows = all.filter(ours), others = all.filter(p => !ours(p));
    if (others.length) log(`  pages: ${rows.length} of the live storefront kept, ${others.length} of other storefronts left out`);
    const up = db.prepare(`INSERT INTO pages (id, name, url, body, is_visible, in_menu, sort, meta_title, meta_desc, type) VALUES (@id, @name, @url, @body, @is_visible, @in_menu, @sort, @meta_title, @meta_desc, @type)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, url=excluded.url, body=excluded.body, is_visible=excluded.is_visible, in_menu=excluded.in_menu, sort=excluded.sort,
      meta_title=excluded.meta_title, meta_desc=excluded.meta_desc, type=excluded.type`);
    // Keep footer choices and names already set here (earlier storefront copy or admin edits) for pages with the same address.
    const prev = new Map(db.prepare('SELECT id, url, name, in_menu, sort FROM pages').all().map(r => [r.url, r]));
    const curated = [...prev.values()].some(r => r.in_menu);
    const drop = db.prepare('DELETE FROM pages WHERE url = ? AND id != ?');
    const gone = db.prepare("DELETE FROM pages WHERE id = ? AND type != 'post'");
    db.transaction(() => {
      for (const p of others) gone.run(p.id); // copied here before this rule existed
      for (const p of rows) {
        if (p.is_homepage) continue;
        const url = p.url || `/page-${p.id}/`, old = prev.get(url);
        drop.run(url, p.id);
        up.run({ id: p.id, name: old?.name || p.name, url, body: p.body || '', is_visible: p.is_visible ? 1 : 0, in_menu: old ? old.in_menu : curated ? 0 : (p.is_visible ? 1 : 0),
          sort: old ? old.sort : p.sort_order || 0, meta_title: p.meta_title || '', meta_desc: p.meta_description || '', type: p.type || 'page' });
      }
    })();
    return rows.length;
  });

  await step('news', () => importNews({ db, bc, log }));

  await step('redirects', async () => {
    const all = await bc.all('/v3/storefront/redirects?include=to_url').catch(e => { log('  redirects skipped: ' + e.message); return []; });
    // A redirect belongs to one storefront's site. Keep the live site's; another storefront's old address must not send our shoppers anywhere.
    const site = liveSite ? await liveSiteRow(bc, liveSite).catch(() => null) : null;
    const ours = r => !site || r.site_id == null || +r.site_id === +site.id;
    const rows = all.filter(ours), others = all.filter(r => !ours(r));
    if (others.length) log(`  redirects: ${rows.length} of the live site kept, ${others.length} of other storefronts left out`);
    const dest = r => { const to = r.to_url || r.to?.url; return r.from_path && to ? [r.from_path.toLowerCase(), to.replace(/^https?:\/\/[^/]+/, '')] : null; };
    const up = db.prepare('INSERT INTO redirects (from_path, to_url) VALUES (?, ?) ON CONFLICT(from_path) DO UPDATE SET to_url = excluded.to_url');
    const gone = db.prepare('DELETE FROM redirects WHERE from_path = ? AND to_url = ?');
    db.transaction(() => {
      const mine = new Set(rows.map(r => (r.from_path || '').toLowerCase()));
      for (const r of others) { const d = dest(r); if (d && !mine.has(d[0])) gone.run(d[0], d[1]); } // copied here before this rule existed
      for (const r of rows) { const d = dest(r); if (d) up.run(d[0], d[1]); }
    })();
    return rows.length;
  });

  stats.searchIndex = reindex(db);
  db.prepare("INSERT INTO settings (key, value) VALUES ('last_import', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify({ at: new Date().toISOString(), stats, seconds: Math.round((Date.now() - t0) / 1000) }));
  log(`Catalog import finished in ${Math.round((Date.now() - t0) / 1000)}s`);
  if (downloadImages) mirrorImages({ db, dataDir, log }).catch(e => log('Image download stopped: ' + e.message));
  return stats;
}

// News posts (the live store's blog). Kept with the web pages as type 'post', so their addresses, pictures and the
// sitemap work the same way. A post that is no longer published at BigCommerce is hidden here, not deleted. Reads only.
export async function importNews({ db, bc, log = console.log }) {
  const rows = []; let ok = true;
  for (let pg = 1; pg < 50; pg++) {
    const r = await bc.call(`/v2/blog/posts?is_published=true&limit=250&page=${pg}`).catch(e => { ok = false; log('  news skipped: ' + e.message); return null; });
    if (!r || !r.length) break; rows.push(...r); if (r.length < 250) break;
  }
  if (!ok) return 0;
  const up = db.prepare(`INSERT INTO pages (id, name, url, body, is_visible, in_menu, sort, meta_title, meta_desc, type, published) VALUES (@id, @name, @url, @body, 1, 0, 0, '', @md, 'post', @pub)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, url=excluded.url, body=excluded.body, is_visible=1, meta_desc=excluded.meta_desc, type='post', published=excluded.published`);
  const drop = db.prepare('DELETE FROM pages WHERE url = ? AND id != ?');
  const text = h => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  const ids = [];
  db.transaction(() => {
    for (const b of rows) {
      if (!b.url || !b.title) continue;
      const id = 9000000 + +b.id, url = b.url.startsWith('/') ? b.url : '/' + b.url; ids.push(id);
      let pub = b.published_date_iso8601 || (b.published_date && b.published_date.date) || ''; const d = new Date(String(pub).replace(' ', 'T')); pub = isNaN(d) ? '' : d.toISOString();
      drop.run(url, id);
      up.run({ id, name: b.title, url, body: b.body || '', md: (b.meta_description || text(b.summary) || text(b.body)).slice(0, 300), pub });
    }
    db.prepare(`UPDATE pages SET is_visible = 0 WHERE type = 'post' AND id NOT IN (${ids.join(',') || 0})`).run();
  })();
  return ids.length;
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

// Customers (with addresses), customer groups → dealer tiers, price lists → dealer prices, and past orders,
// so returning customers and dealers can sign in with their email and see their history.
// Every BigCommerce order of the last years, lightest read possible. With a channel, only that storefront's orders.
async function ordersSince(bc, since, chan) {
  const out = [];
  for (let page = 1; page < 2000; page++) {
    const rows = await bc.call(`/v2/orders?limit=250&page=${page}&min_date_created=${since}&sort=id:asc${chan ? '&channel_id=' + chan : ''}`).catch(() => null);
    if (!rows || !rows.length) break;
    out.push(...rows); if (rows.length < 250) break;
  }
  return out;
}

// Which of the customers and past orders already copied belong to the live storefront, and which came from the other
// storefronts in the same BigCommerce account? Read only at BigCommerce. Here it only marks rows (orders.bc_channel,
// customers.bc_origin, customers.on_live); nothing is deleted. Returns counts, never a name or an address.
export async function customerScope({ db, bc, liveSite, orderYears = 3 }) {
  const chan = await liveChannel(bc, liveSite);
  if (!chan) return { ok: false, at: new Date().toISOString(), error: 'No storefront matches the live site address.' };
  const names = new Map((((await bc.call('/v3/channels?limit=100').catch(() => null)) || {}).data || []).map(c => [+c.id, String(c.name || '').trim()]));
  const since = new Date(Date.now() - (orderYears * 365 + 90) * 864e5).toISOString().slice(0, 10);
  const all = await ordersSince(bc, since, null);
  const chanOf = new Map(all.map(o => [o.id, +o.channel_id || 0])), boughtOnLive = new Set(all.filter(o => +o.channel_id === chan && o.customer_id).map(o => o.customer_id));
  const orders = { copied: 0, onLiveStorefront: 0, fromOtherStorefronts: 0, notFoundAtBigCommerce: 0, byStorefront: {} };
  const setO = db.prepare('UPDATE orders SET bc_channel = ? WHERE id = ?');
  db.transaction(() => {
    for (const r of db.prepare("SELECT id FROM orders WHERE source = 'bigcommerce'").all()) {
      orders.copied++;
      if (!chanOf.has(r.id)) { orders.notFoundAtBigCommerce++; continue; }
      const c = chanOf.get(r.id); setO.run(c, r.id);
      if (c === chan) orders.onLiveStorefront++; else orders.fromOtherStorefronts++;
      const k = names.get(c) || 'Channel ' + c; orders.byStorefront[k] = (orders.byStorefront[k] || 0) + 1;
    }
  })();
  const custs = await bc.all('/v3/customers', 250).catch(() => []);
  const origin = new Map(custs.map(c => [c.id, +c.origin_channel_id || 0]));
  const customers = { copied: 0, onLiveStorefront: 0, fromOtherStorefronts: 0, notFoundAtBigCommerce: 0, signedUpOnLive: 0, boughtOnLive: 0, byStorefrontOfSignUp: {},
    dealers: { copied: 0, onLiveStorefront: 0, fromOtherStorefronts: 0 } };
  const setC = db.prepare('UPDATE customers SET bc_origin = ?, on_live = ? WHERE id = ?');
  db.transaction(() => {
    for (const r of db.prepare("SELECT id, bc_id, type, dealer_status FROM customers WHERE bc_id IS NOT NULL").all()) {
      customers.copied++; const dealer = r.type === 'dealer' || r.dealer_status === 'approved'; if (dealer) customers.dealers.copied++;
      if (!origin.has(r.bc_id)) { customers.notFoundAtBigCommerce++; continue; }
      const o = origin.get(r.bc_id), bought = boughtOnLive.has(r.bc_id), live = o === chan || bought;
      setC.run(o, live ? 1 : 0, r.id);
      if (o === chan) customers.signedUpOnLive++; if (bought) customers.boughtOnLive++;
      if (live) { customers.onLiveStorefront++; if (dealer) customers.dealers.onLiveStorefront++; } else { customers.fromOtherStorefronts++; if (dealer) customers.dealers.fromOtherStorefronts++; }
      const k = names.get(o) || 'Channel ' + o; customers.byStorefrontOfSignUp[k] = (customers.byStorefrontOfSignUp[k] || 0) + 1;
    }
  })();
  return { ok: true, at: new Date().toISOString(), liveChannel: chan, liveStorefront: names.get(chan) || '', ordersSince: since, orders, customers };
}

export async function importCustomersAndOrders({ db, bc, getJSON, setJSON, log = console.log, orderYears = 3, liveSite = '' }) {
  const t0 = Date.now(), stats = {};
  const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  // groups → tiers
  const groups = (await bc.call('/v2/customer_groups?limit=250').catch(() => null)) || [];
  const assign = (await bc.all('/v3/pricelists/assignments').catch(() => [])) || [];
  const st = getJSON('store_settings', {}) || {};
  const tiers = st.dealerTiers || DEFAULT_TIERS.map(t => ({ ...t }));
  const groupTier = {};
  for (const g of groups) {
    if (!/dealer|wholesale|distribut|resell|shop|jobber|fleet|b2b/i.test(g.name)) continue;
    const id = slug(g.name), pct = (g.discount_rules || []).find(r => r.type === 'all' && r.method === 'percent')?.amount;
    const pl = assign.find(a => a.customer_group_id === g.id)?.price_list_id || null;
    groupTier[g.id] = id;
    const ex = tiers.find(t => t.id === id);
    if (ex) { ex.name = g.name; ex.discount = pct ? +pct : 0; ex.fromBigCommerce = true; if (pl) ex.priceList = pl; } // BigCommerce's own percent, never a made-up one
    else tiers.push({ id, name: g.name, discount: pct ? +pct : 0, brands: '', priceList: pl, fromBigCommerce: true });
  }
  if (Object.keys(groupTier).length) setJSON('store_settings', { ...st, dealerTiers: tiers });
  stats.dealerGroups = Object.keys(groupTier).length;
  log(`Customer groups: ${groups.length} (${stats.dealerGroups} treated as dealer tiers)`);

  // price lists
  const lists = await bc.all('/v3/pricelists').catch(() => []);
  let recs = 0;
  for (const pl of lists) {
    db.prepare('INSERT INTO price_lists (id, name, active) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, active = excluded.active').run(pl.id, pl.name, pl.active ? 1 : 0);
    const rows = await bc.all(`/v3/pricelists/${pl.id}/records?currency:in=usd`).catch(() => []);
    const ins = db.prepare('INSERT INTO price_records (price_list, variant_id, product_id, price, sale_price) VALUES (?, ?, ?, ?, ?) ON CONFLICT(price_list, variant_id) DO UPDATE SET price = excluded.price, sale_price = excluded.sale_price');
    db.transaction(() => { for (const r of rows) { ins.run(pl.id, r.variant_id, r.product_id, +r.price || 0, +r.sale_price || 0); recs++; } })();
  }
  stats.priceLists = lists.length; stats.priceRecords = recs;
  log(`Price lists: ${lists.length} (${recs} prices)`);

  // Only the live storefront's customers and orders. Other storefronts in the same BigCommerce account (other brands) stay out.
  const chan = liveSite ? await liveChannel(bc, liveSite) : null;
  const since = new Date(Date.now() - orderYears * 365 * 864e5).toISOString().slice(0, 10);
  const orders = await ordersSince(bc, since, chan);
  const buyers = new Set(orders.map(o => o.customer_id).filter(Boolean));
  if (chan) { stats.storefront = chan; log(`Only the live storefront (channel ${chan}): ${orders.length} orders since ${since}`); }

  // customers
  const everyone = await bc.all('/v3/customers?include=addresses', 250).catch(e => { log('Customers skipped: ' + e.message); return []; });
  const custs = chan ? everyone.filter(c => +c.origin_channel_id === chan || buyers.has(c.id)) : everyone;
  if (chan) log(`Customers of the live storefront: ${custs.length} of ${everyone.length} in the account`);
  const up = db.prepare(`INSERT INTO customers (email, name, company, phone, bc_id, bc_group, type, dealer_status, tier, tax_exempt, addresses, created, accepts_marketing)
    VALUES (@email, @name, @company, @phone, @bc_id, @bc_group, @type, @dealer_status, @tier, @tax_exempt, @addresses, @created, @am)
    ON CONFLICT(email) DO UPDATE SET bc_id = excluded.bc_id, bc_group = excluded.bc_group, name = CASE WHEN customers.name = '' THEN excluded.name ELSE customers.name END,
      company = CASE WHEN customers.company = '' THEN excluded.company ELSE customers.company END, phone = CASE WHEN customers.phone = '' THEN excluded.phone ELSE customers.phone END,
      addresses = CASE WHEN customers.addresses = '[]' THEN excluded.addresses ELSE customers.addresses END,
      type = CASE WHEN customers.dealer_status = 'none' THEN excluded.type ELSE customers.type END,
      dealer_status = CASE WHEN customers.dealer_status = 'none' THEN excluded.dealer_status ELSE customers.dealer_status END,
      tier = CASE WHEN customers.tier = '' THEN excluded.tier ELSE customers.tier END, tax_exempt = MAX(customers.tax_exempt, excluded.tax_exempt)`);
  let dealers = 0;
  db.transaction(() => {
    for (const c of custs) {
      if (!c.email) continue;
      const tier = groupTier[c.customer_group_id] || '';
      if (tier) dealers++;
      up.run({ email: c.email.toLowerCase(), name: [c.first_name, c.last_name].filter(Boolean).join(' '), company: c.company || '', phone: c.phone || '', bc_id: c.id,
        bc_group: groups.find(g => g.id === c.customer_group_id)?.name || '', type: tier ? 'dealer' : 'retail', dealer_status: tier ? 'approved' : 'none', tier, tax_exempt: c.tax_exempt_category ? 1 : 0,
        addresses: JSON.stringify((c.addresses || []).map(a => ({ label: a.address_type || '', name: [a.first_name, a.last_name].filter(Boolean).join(' '), company: a.company || '', line1: a.address1, line2: a.address2 || '', city: a.city, state: a.state_or_province, postal_code: a.postal_code, country: a.country_code || 'US', phone: a.phone || '' }))),
        created: c.date_created || new Date().toISOString(), am: c.accepts_product_review_abandoned_cart_emails ? 1 : 0 });
    }
  })();
  stats.customers = custs.length; stats.dealers = dealers;
  log(`Customers: ${custs.length} (${dealers} dealers)`);

  // orders (recent years) with their line items
  log(`Orders since ${since}: ${orders.length}. Copying line items…`);
  const have = new Set(db.prepare("SELECT id FROM orders WHERE source = 'bigcommerce'").all().map(r => r.id));
  const custByBc = new Map(db.prepare('SELECT id, bc_id FROM customers WHERE bc_id IS NOT NULL').all().map(r => [r.bc_id, r.id]));
  const ins = db.prepare(`INSERT OR IGNORE INTO orders (id, created, status, email, name, phone, ship, bill, items, subtotal, shipping, tax, total, shipping_method, pickup, stripe_session, paid_at, lookup, customer_id, source, payment, paid, customer_note, refunded)
    VALUES (@id, @created, @status, @email, @name, @phone, @ship, @bill, @items, @subtotal, @shipping, @tax, @total, @method, 0, @sess, @created, @lookup, @cid, 'bigcommerce', @payment, 1, @note, @refunded)`);
  if (chan) { // rows copied from now on are the live storefront's
    const mark = db.prepare('UPDATE customers SET on_live = 1, bc_origin = ? WHERE bc_id = ?');
    db.transaction(() => { for (const c of custs) mark.run(+c.origin_channel_id || 0, c.id); })();
  }
  let i = 0, n = 0;
  const todo = orders.filter(o => !have.has(o.id));
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < todo.length) {
      const o = todo[i++];
      const [items, ships] = await Promise.all([bc.call(`/v2/orders/${o.id}/products?limit=250`).catch(() => []), bc.call(`/v2/orders/${o.id}/shipping_addresses`).catch(() => [])]);
      const b = o.billing_address || {}, s = (ships || [])[0] || {};
      const addr = a => ({ name: [a.first_name, a.last_name].filter(Boolean).join(' '), line1: a.street_1 || '', line2: a.street_2 || '', city: a.city || '', state: a.state || '', postal_code: a.zip || '', country: a.country_iso2 || '' });
      ins.run({ id: o.id, created: new Date(o.date_created).toISOString(), status: o.status, email: (b.email || '').toLowerCase(), name: [b.first_name, b.last_name].filter(Boolean).join(' '), phone: b.phone || '',
        ship: JSON.stringify(s.street_1 ? addr(s) : {}), bill: JSON.stringify(addr(b)), method: s.shipping_method || '', sess: 'bc-' + o.id, lookup: Math.random().toString(36).slice(2, 10),
        items: JSON.stringify((items || []).map(p => ({ pid: p.product_id, vid: p.variant_id, name: p.name, sku: p.sku, qty: p.quantity, unit: +p.price_inc_tax || +p.base_price || 0, line: +p.total_inc_tax || 0, options: (p.product_options || []).map(x => ({ name: x.display_name, value: x.display_value })) }))),
        subtotal: +o.subtotal_ex_tax || 0, shipping: +o.shipping_cost_ex_tax || 0, tax: +o.total_tax || 0, total: +o.total_inc_tax || 0, cid: custByBc.get(o.customer_id) || null,
        payment: o.payment_method || 'card', note: o.customer_message || '', refunded: +o.refunded_amount || 0 });
      if (o.channel_id) db.prepare('UPDATE orders SET bc_channel = ? WHERE id = ?').run(+o.channel_id, o.id);
      if (++n % 200 === 0) log(`  ${n} of ${todo.length} orders copied`);
    }
  }));
  stats.orders = n;
  db.prepare("UPDATE orders SET customer_id = (SELECT id FROM customers c WHERE c.email = orders.email) WHERE customer_id IS NULL AND email != ''").run();
  log(`Customers & orders copied in ${Math.round((Date.now() - t0) / 1000)}s`);
  return stats;
}
