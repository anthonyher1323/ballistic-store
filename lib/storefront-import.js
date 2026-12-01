// Load the catalog from data read off the live BigCommerce storefront (its public GraphQL API), for when the
// BigCommerce API keys aren't set yet. The full API copy (Admin → BigCommerce copy) is still the complete one:
// it also brings cost prices, hidden products, option price add-ons, reviews and redirects.
import { reindex } from './db.js';
import { fitment } from './fitment.js';

const sized = u => String(u || '').replace('/images/stencil/original/', '/images/stencil/1280x1280/');
const edges = x => (x && x.edges ? x.edges.map(e => e.node) : []);

export function importStorefrontPart(db, part, data) {
  if (part === 'meta') {
    const flat = [];
    const walk = (nodes, parent, depth) => (nodes || []).forEach((c, i) => { flat.push({ id: c.entityId, parent_id: parent, name: c.name, url: c.path, description: c.description || '', image_url: c.image?.urlOriginal ? sized(c.image.urlOriginal) : '', sort: i }); walk(c.children, c.entityId, depth + 1); });
    walk(data.cats, 0, 0);
    db.transaction(() => {
      if (flat.length) { db.prepare('UPDATE categories SET url = NULL').run(); }
      const up = db.prepare(`INSERT INTO categories (id, parent_id, name, description, url, sort_order, image_url, is_visible) VALUES (@id, @parent_id, @name, @description, @url, @sort, @image_url, 1)
        ON CONFLICT(id) DO UPDATE SET parent_id=excluded.parent_id, name=excluded.name, description=excluded.description, url=excluded.url, sort_order=excluded.sort_order, image_url=excluded.image_url, is_visible=1`);
      const seenCat = new Set();
      for (const c of flat) { if (seenCat.has(c.url)) c.url = `/category-${c.id}/`; seenCat.add(c.url); up.run(c); }
      const ub = db.prepare('INSERT INTO brands (id, name, url, image_url) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, url=excluded.url, image_url=excluded.image_url');
      db.prepare('UPDATE brands SET url = NULL').run();
      const seen = new Set();
      for (const b of data.brands || []) { let u = b.path || `/brands/${b.entityId}/`; if (seen.has(u)) u = `/brands/${b.entityId}/`; seen.add(u); ub.run(b.entityId, b.name, u, b.defaultImage?.urlOriginal ? sized(b.defaultImage.urlOriginal) : ''); }
      const seenC = new Set();
      const upg = db.prepare(`INSERT INTO pages (id, name, url, body, is_visible, in_menu, type) VALUES (?, ?, ?, ?, 1, ?, 'page') ON CONFLICT(id) DO UPDATE SET name=excluded.name, url=excluded.url, body=excluded.body, in_menu=excluded.in_menu`);
      for (const p of data.pages || []) if (p.path && p.path !== '/') upg.run(p.entityId, p.name, p.path, p.htmlBody || '', p.isVisibleInNavigation ? 1 : 0);
    })();
    return { categories: flat.length, brands: (data.brands || []).length, pages: (data.pages || []).length };
  }
  if (part === 'products') {
    const P = db.prepare(`INSERT INTO products (id, name, sku, url, price, sale_price, retail_price, description, brand_id, weight, inventory_level, inventory_tracking, inventory_warning, is_visible, availability, upc, mpn, date_modified)
      VALUES (@id, @name, @sku, @url, @price, @sale, @retail, @description, @brand, @weight, @inv, @track, @warn, 1, @avail, @upc, @mpn, @mod)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, sku=excluded.sku, url=excluded.url, price=excluded.price, sale_price=excluded.sale_price, retail_price=excluded.retail_price, description=excluded.description,
      brand_id=excluded.brand_id, weight=excluded.weight, inventory_level=excluded.inventory_level, inventory_tracking=excluded.inventory_tracking, inventory_warning=excluded.inventory_warning, is_visible=1, availability=excluded.availability, upc=excluded.upc, mpn=excluded.mpn, date_modified=excluded.date_modified`);
    const del = ['images', 'variants', 'options', 'modifiers', 'custom_fields', 'product_categories'].map(t => db.prepare(`DELETE FROM ${t} WHERE product_id = ?`));
    const I = db.prepare('INSERT OR REPLACE INTO images (id, product_id, url, local, sort, is_thumb, alt) VALUES (NULL, ?, ?, \'\', ?, ?, ?)');
    const V = db.prepare('INSERT OR REPLACE INTO variants (id, product_id, sku, price, sale_price, weight, inventory_level, purchasing_disabled, image_url, option_values) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)');
    const O = db.prepare('INSERT OR REPLACE INTO options (id, product_id, display_name, type, sort, vals) VALUES (?, ?, ?, ?, ?, ?)');
    const M = db.prepare('INSERT OR REPLACE INTO modifiers (id, product_id, display_name, type, required, sort, config, vals) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const F = db.prepare('INSERT INTO custom_fields (product_id, name, value) VALUES (?, ?, ?)');
    const PC = db.prepare('INSERT OR IGNORE INTO product_categories (product_id, category_id) VALUES (?, ?)');
    let n = 0;
    db.transaction(() => {
      for (const p of data.products || []) {
        const vs = edges(p.variants), opts = edges(p.productOptions);
        const counts = vs.map(v => v.inventory?.aggregated?.availableToSell).filter(x => typeof x === 'number');
        const multi = vs.length > 1;
        const tracked = counts.length > 0, inv = p.inventory?.aggregated?.availableToSell;
        const price = p.prices?.price?.value ?? 0, sale = p.prices?.salePrice?.value || 0, retail = p.prices?.retailPrice?.value || 0;
        const clash = db.prepare('SELECT id FROM products WHERE url = ? AND id != ?').get(p.path, p.entityId); if (clash) db.prepare('UPDATE products SET url = NULL WHERE id = ?').run(clash.id);
        P.run({ id: p.entityId, name: p.name, sku: p.sku || '', url: p.path, price: sale && retail > sale ? retail : price, sale: sale && retail > sale ? sale : 0, retail, description: p.description || '', brand: p.brand?.entityId || null,
          weight: p.weight?.value || 0, inv: typeof inv === 'number' ? inv : 0, track: !tracked ? (p.inventory?.isInStock === false ? 'product' : 'none') : multi ? 'variant' : 'product',
          warn: p.inventory?.aggregated?.warningLevel || 0, avail: p.availabilityV2?.status === 'Unavailable' ? 'disabled' : 'available', upc: p.upc || '', mpn: p.mpn || '', mod: new Date().toISOString() });
        for (const d of del) d.run(p.entityId);
        edges(p.images).sort((a, b) => (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0)).forEach((im, i) => I.run(p.entityId, sized(im.urlOriginal), i, im.isDefault ? 1 : 0, im.altText || ''));
        for (const v of vs) {
          const ov = edges(v.options).map(o => ({ option_id: o.entityId, id: edges(o.values)[0]?.entityId, label: edges(o.values)[0]?.label, name: o.displayName }));
          const vp = v.prices?.price?.value, vsale = v.prices?.salePrice?.value || null;
          V.run(v.entityId, p.entityId, v.sku || '', multi ? vp : null, multi ? vsale : null, typeof v.inventory?.aggregated?.availableToSell === 'number' ? v.inventory.aggregated.availableToSell : (v.inventory?.isInStock === false ? 0 : 999), v.inventory?.isInStock === false && !tracked ? 1 : 0, v.defaultImage?.urlOriginal ? sized(v.defaultImage.urlOriginal) : '', JSON.stringify(ov));
        }
        opts.forEach((o, i) => {
          const vals = edges(o.values).map((x, k) => ({ id: x.entityId, label: x.label, sort: k, is_default: !!x.isDefault }));
          if (o.isVariantOption) O.run(o.entityId, p.entityId, o.displayName, o.displayStyle === 'DropdownList' ? 'dropdown' : 'rectangles', i, JSON.stringify(vals));
          else M.run(o.entityId, p.entityId, o.displayName, o.label !== undefined || o.checkedByDefault !== undefined ? 'checkbox' : (o.displayStyle === 'DropdownList' ? 'dropdown' : 'radio_buttons'), o.isRequired ? 1 : 0, i, JSON.stringify(o.label ? { checkbox_label: o.label } : {}), JSON.stringify(vals.length ? vals : [{ id: 1, label: 'Yes' }]));
        });
        for (const f of edges(p.customFields)) F.run(p.entityId, f.name, f.value);
        for (const c of edges(p.categories)) PC.run(p.entityId, c.entityId);
        n++;
      }
    })();
    return { products: n };
  }
  if (part === 'fitment') {
    const by = new Map();
    for (const p of data.products || []) if (p.id && Array.isArray(p.fitment)) by.set(+p.id, p.fitment.map(f => ({ year: f.field_6, make: f.field_7, model: f.field_8, submodel: f.field_30, drive: f.field_28, doors: f.field_29, body: f.field_20, engine: f.field_19, parttype: f.field_33, notes: f.notes })));
    const known = new Set(db.prepare('SELECT id FROM products').all().map(r => r.id));
    for (const id of [...by.keys()]) if (!known.has(id)) by.delete(id);
    const del = db.prepare("DELETE FROM fitment WHERE product_id = ? AND source = 'apa'");
    db.transaction(() => { for (const id of by.keys()) del.run(id); })();
    const ins = db.prepare('INSERT INTO fitment (product_id, year, make, model, submodel, drive, doors, body, engine, parttype, notes, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, \'apa\')');
    const t = fitment(db).tidy; let n = 0;
    db.transaction(() => { for (const [pid, rows] of by) for (const r of rows) { if (!+r.year || !r.make || !r.model) continue; ins.run(pid, +r.year, t(r.make), t(r.model), t(r.submodel) || 'All', t(r.drive) || 'All', t(r.doors) || 'All', t(r.body) || 'All', t(r.engine) || 'All', t(r.parttype), t(r.notes)); n++; } })();
    return { fitmentRows: n, products: by.size };
  }
  if (part === 'pages') {
    // content pages (About, Shipping, Returns, Privacy …) + redirects for the ones we don't copy
    const up = db.prepare(`INSERT INTO pages (name, url, body, is_visible, in_menu, sort, meta_title, meta_desc, type) VALUES (?, ?, ?, 1, ?, ?, ?, ?, 'page')
      ON CONFLICT(url) DO UPDATE SET name = excluded.name, body = excluded.body, is_visible = 1, in_menu = excluded.in_menu, sort = excluded.sort, meta_title = excluded.meta_title, meta_desc = excluded.meta_desc, type = 'page'`);
    const rd = db.prepare('INSERT OR REPLACE INTO redirects (from_path, to_url) VALUES (?, ?)');
    let n = 0;
    db.transaction(() => {
      (data.pages || []).forEach((pg, i) => {
        const url = String(pg.url || '').trim(); if (!/^\/[\w\-\/]*$/.test(url) || !pg.body) return;
        up.run(String(pg.name || '').trim(), url, String(pg.body), pg.inMenu ? 1 : 0, +pg.sort || i, String(pg.metaTitle || ''), String(pg.metaDesc || ''));
        n++;
      });
      for (const [from, to] of Object.entries(data.redirects || {})) if (/^\//.test(from) && /^\//.test(to)) rd.run(from, to);
    })();
    return { pages: n };
  }
  if (part === 'finish') {
    // products no longer on the storefront → hidden
    if (Array.isArray(data.ids) && data.ids.length > 50) db.prepare(`UPDATE products SET is_visible = 0 WHERE id NOT IN (${data.ids.map(Number).join(',')})`).run();
    return { indexed: reindex(db) };
  }
  throw new Error('Unknown part');
}
