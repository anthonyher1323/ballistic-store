// Admin API (/admin/api/*) + the admin screen (/admin). Owner: everything. Staff: orders, products, messages.
import path from 'node:path';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { auth as authMod } from './auth.js';
import { STATUSES, CARRIERS } from './orders.js';
import { DEFAULT_SHIPPING } from './catalog.js';
import { DEFAULT_TIERS } from './customers.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));

export function mountAdmin(app, { db, cfg, cat, ord, mail, bc, getJSON, setJSON, logEvent, bust, protection, reindex, runImport, runFitment, runCustomers, fit, C, hqManaging }) {
  const A = authMod({ db, cfg, mail, logEvent, getSetting: k => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value || '', setSetting: (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v)) });
  const staff = A.need('staff'), owner = A.need('owner');
  protection.setOwner(owner);
  const r2 = v => Math.round(v * 100) / 100;
  const J = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
  const day = n => new Date(Date.now() - n * 864e5).toISOString();
  // While Ballistic HQ is connected, HQ is the one place that approves dealers, sets levels and terms, and ships or readies orders.
  // This admin then refuses those changes (it still shows everything, and still cancels, refunds, marks paid and keeps notes).
  const hq = () => !!(hqManaging && hqManaging());
  const own = o => o.source !== 'bigcommerce';
  const HQ_SHIP = 'Ballistic HQ is connected, so shipping and pickup are done in HQ, under Orders & shipping.';
  const HQ_STATUS = 'Ballistic HQ is connected, so order status is set in HQ. Cancelling an order still works here.';
  const HQ_DEALER = 'Ballistic HQ is connected, so dealers are approved and their level and terms are set in HQ, under Sales, then Dealers. Notes still save here.';

  app.get(['/admin', '/admin/'], (req, res) => res.set('Cache-Control', 'no-store').sendFile(path.join(__dir, '../public/admin.html')));
  app.post('/admin/api/login', A.login);
  app.post('/admin/api/verify', A.verify);
  app.post('/admin/api/logout', A.logout);
  app.post('/admin/api/signout-others', staff, A.signOutOthers);
  app.get('/admin/api/me', (req, res) => { const u = A.who(req); u ? res.json({ user: u }) : res.status(401).json({ error: 'Please sign in.' }); });

  /* dashboard */
  app.get('/admin/api/dashboard', staff, (req, res) => {
    const sum = since => db.prepare("SELECT COUNT(*) n, COALESCE(SUM(total - refunded), 0) t FROM orders WHERE created >= ? AND status NOT IN ('Cancelled')").get(since);
    const az = new Date(Date.now() - 7 * 3600000); az.setUTCHours(0, 0, 0, 0);
    const today = new Date(az.getTime() + 7 * 3600000).toISOString();
    const daily = db.prepare(`SELECT substr(datetime(created, '-7 hours'), 1, 10) d, COUNT(*) n, SUM(total) t FROM orders WHERE created >= ? AND status != 'Cancelled' GROUP BY d ORDER BY d`).all(day(30));
    const st = getJSON('store_settings', {}) || {};
    res.json({
      today: sum(today), week: sum(day(7)), month: sum(day(30)), daily,
      hq: hq(),
      open: db.prepare("SELECT COUNT(*) n FROM orders WHERE source = 'web' AND status IN ('Awaiting Fulfillment', 'Awaiting Pickup', 'Ready for Pickup', 'Partially Shipped')").get().n,
      dealerApps: db.prepare("SELECT COUNT(*) n FROM customers WHERE dealer_status = 'pending'").get().n,
      pendingReviews: db.prepare("SELECT COUNT(*) n FROM reviews WHERE status = 'pending'").get().n,
      openReturns: db.prepare("SELECT COUNT(*) n FROM returns WHERE status = 'Requested'").get().n,
      openQuestions: db.prepare("SELECT COUNT(*) n FROM questions WHERE answer = ''").get().n,
      receivable: db.prepare("SELECT COUNT(*) n, COALESCE(SUM(total), 0) t, SUM(due_date < date('now')) late FROM orders WHERE payment = 'terms' AND paid = 0 AND status != 'Cancelled'").get(),
      fitment: fit.stats(), customers: db.prepare("SELECT COUNT(*) n, SUM(dealer_status = 'approved') d FROM customers").get(),
      recent: db.prepare('SELECT id, created, status, name, total, pickup FROM orders ORDER BY id DESC LIMIT 8').all(),
      low: db.prepare(`SELECT p.id, p.name, p.sku, p.inventory_level n FROM products p WHERE p.is_visible = 1 AND p.inventory_tracking = 'product' AND p.inventory_level <= MAX(p.inventory_warning, 2) ORDER BY n LIMIT 10`).all()
        .concat(db.prepare(`SELECT p.id, p.name, v.sku, v.inventory_level n FROM variants v JOIN products p ON p.id = v.product_id WHERE p.is_visible = 1 AND p.inventory_tracking = 'variant' AND v.inventory_level <= MAX(p.inventory_warning, 2) ORDER BY n LIMIT 10`).all()).slice(0, 12),
      messages: db.prepare('SELECT COUNT(*) n FROM messages WHERE handled = 0').get().n,
      catalog: { products: db.prepare('SELECT COUNT(*) n FROM products').get().n, visible: db.prepare('SELECT COUNT(*) n FROM products WHERE is_visible = 1').get().n, categories: db.prepare('SELECT COUNT(*) n FROM categories').get().n, images: db.prepare("SELECT COUNT(*) n, SUM(local != '') l FROM images").get() },
      setup: { stripe: !!(cfg.stripeSecret && cfg.stripePk), stripeLive: /^sk_live_/.test(cfg.stripeSecret), webhook: !!cfg.stripeWebhookSecret, tax: !!(cfg.stripeAutoTax || cfg.stripeTaxRate), email: mail.enabled, staffEmail: !!cfg.staffEmail,
        bc: !!bc, imported: getJSON('last_import'), images: db.prepare("SELECT value FROM settings WHERE key='images_mirrored'").get()?.value || '', launched: !!st.launched, publicUrl: cfg.publicUrl, feed: !!cfg.feedKey },
      importLog: getJSON('import_log'), sweep: getJSON('last_sweep')
    });
  });

  /* orders */
  app.get('/admin/api/orders', staff, (req, res) => {
    const w = [], a = [], qv = String(req.query.q || '').trim();
    if (req.query.status === 'open') w.push("source = 'web' AND status IN ('Awaiting Fulfillment', 'Awaiting Pickup', 'Ready for Pickup', 'Partially Shipped')");
    else if (req.query.status === 'dealer') w.push('dealer = 1');
    else if (req.query.status === 'unpaid') w.push("payment = 'terms' AND paid = 0 AND status != 'Cancelled'");
    else if (req.query.status) { w.push('status = ?'); a.push(req.query.status); }
    if (qv) { w.push('(CAST(id AS TEXT) = ? OR name LIKE ? OR email LIKE ? OR items LIKE ? OR tracking = ?)'); a.push(qv.replace('#', ''), `%${qv}%`, `%${qv}%`, `%${qv}%`, qv); }
    const W = w.length ? 'WHERE ' + w.join(' AND ') : '', page = Math.max(1, +req.query.page || 1);
    res.json({ total: db.prepare(`SELECT COUNT(*) n FROM orders ${W}`).get(...a).n, statuses: STATUSES,
      rows: db.prepare(`SELECT id, created, status, name, email, total, pickup, shipping_method, items, po, dealer, dropship, payment, paid, due_date, source FROM orders ${W} ORDER BY id DESC LIMIT 50 OFFSET ?`).all(...a, (page - 1) * 50).map(o => ({ ...o, items: J(o.items, []).reduce((s, i) => s + i.qty, 0) })) });
  });
  app.get('/admin/api/orders/:id', staff, (req, res) => {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(+req.params.id);
    if (!o) return res.status(404).json({ error: 'Not found' });
    res.json({ ...o, ship: J(o.ship, {}), bill: J(o.bill, {}), items: J(o.items, []), statuses: STATUSES, carriers: CARRIERS, trackUrl: ord.trackUrl(o), hq: hq() && own(o),
      events: db.prepare("SELECT * FROM events WHERE message LIKE ? ORDER BY id DESC LIMIT 30").all(`%#${o.id} %`) });
  });
  app.put('/admin/api/orders/:id', staff, (req, res) => {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(+req.params.id);
    if (!o) return res.status(404).json({ error: 'Not found' });
    const b = req.body || {};
    if (hq() && own(o) && b.status && STATUSES.includes(b.status) && b.status !== o.status && b.status !== 'Cancelled') return res.status(409).json({ error: HQ_STATUS });
    if (b.status && STATUSES.includes(b.status) && b.status !== o.status) { db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(b.status, o.id); logEvent(req.who, 'order', `Order #${o.id} status: ${o.status} → ${b.status}`); }
    if (b.notes !== undefined) db.prepare('UPDATE orders SET notes = ? WHERE id = ?').run(String(b.notes).slice(0, 5000), o.id);
    res.json({ ok: true });
  });
  app.post('/admin/api/orders/:id/ship', staff, async (req, res) => {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(+req.params.id);
    if (!o) return res.status(404).json({ error: 'Not found' });
    if (hq() && own(o)) return res.status(409).json({ error: HQ_SHIP });
    const { carrier = 'ups', tracking = '', notify = true } = req.body || {};
    db.prepare("UPDATE orders SET status = 'Shipped', carrier = ?, tracking = ?, shipped_at = ? WHERE id = ?").run(carrier, String(tracking).trim(), new Date().toISOString(), o.id);
    const n = db.prepare('SELECT * FROM orders WHERE id = ?').get(o.id);
    const sent = notify ? await ord.notifyShipped(n) : false;
    logEvent(req.who, 'order', `Order #${o.id} shipped ${CARRIERS[carrier] || carrier} ${tracking}${sent ? ' — customer emailed' : ''}`);
    res.json({ ok: true, emailed: sent });
  });
  app.post('/admin/api/orders/:id/ready', staff, async (req, res) => {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(+req.params.id);
    if (!o) return res.status(404).json({ error: 'Not found' });
    if (hq() && own(o)) return res.status(409).json({ error: HQ_SHIP });
    db.prepare("UPDATE orders SET status = 'Ready for Pickup' WHERE id = ?").run(o.id);
    const sent = await ord.notifyReady(o);
    logEvent(req.who, 'order', `Order #${o.id} ready for pickup${sent ? ' — customer emailed' : ''}`);
    res.json({ ok: true, emailed: sent });
  });
  app.post('/admin/api/orders/:id/refund', owner, async (req, res) => {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(+req.params.id);
    if (!o) return res.status(404).json({ error: 'Not found' });
    const amt = r2(+req.body?.amount || 0), left = r2(o.total - o.refunded);
    if (!(amt > 0 && amt <= left)) return res.status(400).json({ error: `Enter an amount up to $${left.toFixed(2)}.` });
    if (!o.stripe_pi) return res.status(400).json({ error: 'No online payment on this order. Refund it where it was paid.' });
    try {
      if (o.payment === 'paypal') {
        const { paypal } = await import('./paypal.js');
        if (!cfg.paypalClientId) throw new Error('PayPal isn’t connected. Refund it in PayPal.');
        await paypal({ clientId: cfg.paypalClientId, secret: cfg.paypalSecret, env: cfg.paypalEnv, apiBase: cfg.paypalApiBase || undefined }).refund(o.stripe_pi, amt);
      } else {
        const { stripe } = await import('./stripe.js');
        await stripe({ secretKey: cfg.stripeSecret, apiBase: cfg.stripeApiBase || undefined }).refund(o.stripe_pi, Math.round(amt * 100));
      }
      const total = r2(o.refunded + amt);
      const rlog = [...(() => { try { return JSON.parse(o.refund_log || '[]') || []; } catch { return []; } })(), { at: new Date().toISOString(), amount: amt, by: String(req.who || '').slice(0, 80) }];   // each refund with its date, for the tax reports
      db.prepare('UPDATE orders SET refunded = ?, status = ?, refund_log = ? WHERE id = ?').run(total, total >= o.total ? 'Refunded' : o.status, JSON.stringify(rlog), o.id);
      logEvent(req.who, 'order', `Order #${o.id} refunded $${amt.toFixed(2)}`);
      res.json({ ok: true });
    } catch (e) { res.status(400).json({ error: e.message }); }
  });
  app.get('/admin/api/export/orders.csv', staff, (req, res) => {
    const rows = db.prepare('SELECT * FROM orders ORDER BY id').all();
    const c = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const out = ['Order,Date,Status,Name,Email,Phone,Items,Subtotal,Shipping,Tax,Total,Refunded,Method,Tracking',
      ...rows.map(o => [o.id, o.created, o.status, o.name, o.email, o.phone, J(o.items, []).map(i => `${i.qty}x ${i.sku}`).join('; '), o.subtotal, o.shipping, o.tax, o.total, o.refunded, o.shipping_method, o.tracking].map(c).join(','))];
    res.type('text/csv').attachment('ballistic-orders.csv').send(out.join('\n'));
  });

  /* products */
  app.get('/admin/api/products', staff, (req, res) => {
    const w = [], a = [], qv = String(req.query.q || '').trim();
    if (qv) { w.push('(p.name LIKE ? OR p.sku LIKE ? OR p.id IN (SELECT product_id FROM variants WHERE sku LIKE ?))'); a.push(`%${qv}%`, `%${qv}%`, `%${qv}%`); }
    if (req.query.f === 'hidden') w.push('p.is_visible = 0');
    if (req.query.f === 'featured') w.push('p.is_featured = 1');
    if (req.query.f === 'low') w.push("((p.inventory_tracking = 'product' AND p.inventory_level <= MAX(p.inventory_warning, 2)) OR (p.inventory_tracking = 'variant' AND EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND v.inventory_level <= MAX(p.inventory_warning, 2))))");
    if (req.query.f === 'nophoto') w.push('NOT EXISTS (SELECT 1 FROM images i WHERE i.product_id = p.id)');
    const W = w.length ? 'WHERE ' + w.join(' AND ') : '', page = Math.max(1, +req.query.page || 1);
    res.json({ total: db.prepare(`SELECT COUNT(*) n FROM products p ${W}`).get(...a).n,
      rows: db.prepare(`SELECT p.id, p.name, p.sku, p.url, p.price, p.sale_price, p.inventory_tracking, p.inventory_level, p.is_visible, p.is_featured, p.total_sold,
        (SELECT COUNT(*) FROM variants v WHERE v.product_id = p.id) nv, (SELECT SUM(inventory_level) FROM variants v WHERE v.product_id = p.id) vstock FROM products p ${W} ORDER BY p.name COLLATE NOCASE LIMIT 50 OFFSET ?`).all(...a, (page - 1) * 50)
        .map(p => ({ ...p, img: cat.thumb(p.id) })) });
  });
  app.get('/admin/api/products/:id', staff, (req, res) => {
    const p = cat.q.product.get(+req.params.id);
    if (!p) return res.status(404).json({ error: 'Not found' });
    res.json({ ...p, img: cat.thumb(p.id), variants: cat.q.variants.all(p.id).map(v => ({ ...v, option_values: J(v.option_values, []) })), categories: db.prepare('SELECT category_id FROM product_categories WHERE product_id = ?').all(p.id).map(r => r.category_id), fields: cat.q.fields.all(p.id) });
  });
  const PFIELDS = { name: 's', sku: 's', price: 'n', sale_price: 'n', retail_price: 'n', cost_price: 'n', description: 's', weight: 'n', inventory_level: 'i', inventory_tracking: ['none', 'product', 'variant'],
    inventory_warning: 'i', is_visible: 'b', is_featured: 'b', sort_order: 'i', meta_title: 's', meta_desc: 's', search_keywords: 's', free_shipping: 'b', fixed_shipping: 'n', availability: ['available', 'preorder', 'disabled'] };
  app.put('/admin/api/products/:id', staff, (req, res) => {
    const p = cat.q.product.get(+req.params.id);
    if (!p) return res.status(404).json({ error: 'Not found' });
    const b = req.body || {}, set = {}, changes = [];
    for (const [k, t] of Object.entries(PFIELDS)) {
      if (!(k in b)) continue;
      let v = b[k];
      if (Array.isArray(t)) { if (!t.includes(v)) continue; } else if (t === 'n') v = Math.max(0, +v || 0); else if (t === 'i') v = Math.round(+v || 0); else if (t === 'b') v = v ? 1 : 0; else v = String(v ?? '');
      if (k === 'name' && !v.trim()) return res.status(400).json({ error: 'Name can’t be empty.' });
      if (v !== p[k]) { set[k] = v; if (k !== 'description') changes.push(`${k}: ${p[k]} → ${v}`); }
    }
    if (Object.keys(set).length) {
      db.prepare(`UPDATE products SET ${Object.keys(set).map(k => `${k} = @${k}`).join(', ')}, date_modified = @__m WHERE id = @__id`).run({ ...set, __m: new Date().toISOString(), __id: p.id });
      logEvent(req.who, 'product', `Edited ${p.sku || p.id} ${p.name}: ${changes.join('; ') || 'description'}`);
      if (['name', 'sku', 'description', 'search_keywords', 'is_visible'].some(k => k in set)) reindex(db);
      bust();
    }
    res.json({ ok: true });
  });
  app.put('/admin/api/variants/:id', staff, (req, res) => {
    const v = db.prepare('SELECT * FROM variants WHERE id = ?').get(+req.params.id);
    if (!v) return res.status(404).json({ error: 'Not found' });
    const b = req.body || {}, set = {};
    if ('price' in b) set.price = b.price === '' || b.price == null ? null : Math.max(0, +b.price);
    if ('sale_price' in b) set.sale_price = b.sale_price === '' || b.sale_price == null ? null : Math.max(0, +b.sale_price);
    if ('inventory_level' in b) set.inventory_level = Math.round(+b.inventory_level || 0);
    if ('purchasing_disabled' in b) set.purchasing_disabled = b.purchasing_disabled ? 1 : 0;
    if ('sku' in b) set.sku = String(b.sku);
    if (Object.keys(set).length) {
      db.prepare(`UPDATE variants SET ${Object.keys(set).map(k => `${k} = @${k}`).join(', ')} WHERE id = @__id`).run({ ...set, __id: v.id });
      logEvent(req.who, 'product', `Edited variant ${v.sku}: ${Object.entries(set).map(([k, x]) => `${k}: ${v[k]} → ${x}`).join('; ')}`); bust();
    }
    res.json({ ok: true });
  });
  app.get('/admin/api/export/products.csv', staff, (req, res) => {
    const rows = db.prepare('SELECT p.id, p.sku, p.name, p.price, p.sale_price, p.inventory_tracking, p.inventory_level, p.is_visible, p.url FROM products p ORDER BY p.name').all();
    const vr = db.prepare('SELECT product_id, sku, price, sale_price, inventory_level, option_values FROM variants').all();
    const c = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const out = ['Product ID,SKU,Name,Options,Price,Sale price,Tracking,Stock,Visible,URL'];
    for (const p of rows) {
      out.push([p.id, p.sku, p.name, '', p.price, p.sale_price, p.inventory_tracking, p.inventory_level, p.is_visible, cfg.publicUrl + p.url].map(c).join(','));
      for (const v of vr.filter(x => x.product_id === p.id && J(x.option_values, []).length)) out.push([p.id, v.sku, p.name, J(v.option_values, []).map(o => `${o.name}: ${o.label}`).join('; '), v.price ?? '', v.sale_price ?? '', '', v.inventory_level, '', ''].map(c).join(','));
    }
    res.type('text/csv').attachment('ballistic-products.csv').send(out.join('\n'));
  });

  /* categories + pages */
  app.get('/admin/api/categories', staff, (req, res) => res.json(db.prepare('SELECT c.*, (SELECT COUNT(*) FROM product_categories pc WHERE pc.category_id = c.id) n FROM categories c ORDER BY parent_id, sort_order, name').all()));
  app.put('/admin/api/categories/:id', owner, (req, res) => {
    const b = req.body || {}, c = db.prepare('SELECT * FROM categories WHERE id = ?').get(+req.params.id);
    if (!c) return res.status(404).json({ error: 'Not found' });
    db.prepare('UPDATE categories SET name = ?, description = ?, is_visible = ?, sort_order = ?, meta_desc = ? WHERE id = ?').run(String(b.name ?? c.name), String(b.description ?? c.description), b.is_visible === undefined ? c.is_visible : (b.is_visible ? 1 : 0), Math.round(+(b.sort_order ?? c.sort_order)), String(b.meta_desc ?? c.meta_desc), c.id);
    logEvent(req.who, 'catalog', `Edited category ${c.name}`); bust(); res.json({ ok: true });
  });
  app.get('/admin/api/pages', staff, (req, res) => res.json(db.prepare('SELECT * FROM pages ORDER BY sort, name').all()));
  app.put('/admin/api/pages/:id', owner, (req, res) => {
    const b = req.body || {};
    let url = String(b.url || '').trim(); if (url && !url.startsWith('/')) url = '/' + url;
    if (!b.name || !url) return res.status(400).json({ error: 'Name and address are required.' });
    if (+req.params.id) db.prepare('UPDATE pages SET name = ?, url = ?, body = ?, is_visible = ?, in_menu = ?, meta_desc = ? WHERE id = ?').run(b.name, url, b.body || '', b.is_visible ? 1 : 0, b.in_menu ? 1 : 0, b.meta_desc || '', +req.params.id);
    else db.prepare('INSERT INTO pages (id, name, url, body, is_visible, in_menu, meta_desc) VALUES ((SELECT COALESCE(MAX(id), 0) + 1 FROM pages), ?, ?, ?, ?, ?, ?)').run(b.name, url, b.body || '', b.is_visible ? 1 : 0, b.in_menu ? 1 : 0, b.meta_desc || '');
    logEvent(req.who, 'catalog', `Saved page ${b.name}`); bust(); res.json({ ok: true });
  });

  /* invoices for terms orders */
  app.post('/admin/api/orders/:id/paid', staff, (req, res) => {
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(+req.params.id); if (!o) return res.status(404).json({ error: 'Not found' });
    const paid = req.body?.paid === false ? 0 : 1;
    db.prepare('UPDATE orders SET paid = ?, paid_at = ? WHERE id = ?').run(paid, paid ? new Date().toISOString() : null, o.id);
    logEvent(req.who, 'order', `Order #${o.id} invoice marked ${paid ? 'PAID' : 'unpaid'}${req.body?.ref ? ' (' + String(req.body.ref).slice(0, 60) + ')' : ''}`); res.json({ ok: true });
  });
  app.get('/admin/api/orders/:id/slip', staff, (req, res) => { // packing slip; blind (no prices, no Ballistic branding) for drop-ship
    const o = db.prepare('SELECT * FROM orders WHERE id = ?').get(+req.params.id); if (!o) return res.status(404).send('Not found');
    const items = JSON.parse(o.items || '[]'), ship = JSON.parse(o.ship || '{}'), c = o.customer_id ? db.prepare('SELECT company FROM customers WHERE id = ?').get(o.customer_id) : null;
    const blind = !!o.dropship, e = v => String(v ?? '').replace(/[&<>"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[m]);
    res.type('html').send(`<!doctype html><meta charset="utf-8"><title>Packing slip ${o.id}</title><style>body{font:14px Arial;margin:40px;color:#111}h1{font-size:22px;margin:0 0 4px}table{width:100%;border-collapse:collapse;margin-top:20px}td,th{border-bottom:1px solid #ccc;padding:8px;text-align:left}.r{text-align:right}</style>
<h1>${blind ? 'Packing slip' : 'Ballistic Fabrication — Packing slip'}</h1><div>${blind && c?.company ? 'Shipped on behalf of ' + e(c.company) : '2010 W. McMillan St, Tucson, AZ 85705 · (520) 888-4441'}</div>
<p><b>Order:</b> ${blind ? '' : '#' + o.id + ' '}${o.po ? '<b>PO:</b> ' + e(o.po) : ''}<br><b>Date:</b> ${o.created.slice(0, 10)}</p>
<p><b>Ship to</b><br>${e(ship.name)}${ship.company ? '<br>' + e(ship.company) : ''}<br>${e(ship.line1)}${ship.line2 ? '<br>' + e(ship.line2) : ''}<br>${e(ship.city)}, ${e(ship.state)} ${e(ship.postal_code)}</p>
<table><tr><th>Qty</th><th>Part number</th><th>Description</th>${blind ? '' : '<th class="r">Price</th>'}</tr>${items.map(i => `<tr><td>${i.qty}</td><td>${e(i.sku)}</td><td>${e(i.name)}${i.options?.length ? '<br><small>' + i.options.map(x => e(x.name + ': ' + x.value)).join(' · ') + '</small>' : ''}</td>${blind ? '' : `<td class="r">$${(+i.line).toFixed(2)}</td>`}</tr>`).join('')}</table><script>print()</script>`);
  });

  /* customers + dealers */
  app.get('/admin/api/customers', staff, (req, res) => {
    const w = [], a = [], qv = String(req.query.q || '').trim();
    if (req.query.f === 'pending') w.push("dealer_status = 'pending'"); else if (req.query.f === 'dealers') w.push("dealer_status = 'approved'");
    if (qv) { w.push('(email LIKE ? OR name LIKE ? OR company LIKE ?)'); a.push(`%${qv}%`, `%${qv}%`, `%${qv}%`); }
    const W = w.length ? 'WHERE ' + w.join(' AND ') : '';
    res.json({ hq: hq(), total: db.prepare(`SELECT COUNT(*) n FROM customers ${W}`).get(...a).n, tiers: (getJSON('store_settings', {}) || {}).dealerTiers || DEFAULT_TIERS,
      rows: db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM orders o WHERE o.customer_id = c.id) orders, (SELECT COALESCE(SUM(total), 0) FROM orders o WHERE o.customer_id = c.id AND status != 'Cancelled') spent,
        (SELECT COALESCE(SUM(total), 0) FROM orders o WHERE o.customer_id = c.id AND payment = 'terms' AND paid = 0 AND status != 'Cancelled') owed
        FROM customers c ${W} ORDER BY (dealer_status = 'pending') DESC, (dealer_status = 'approved') DESC, last_login DESC, id DESC LIMIT 200`).all(...a).map(c => ({ ...c, application: C.safeApp(JSON.parse(c.application || '{}')), garage: JSON.parse(c.garage || '[]'), addresses: JSON.parse(c.addresses || '[]') })) });
  });
  app.put('/admin/api/customers/:id', staff, async (req, res) => {
    const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(+req.params.id); if (!c) return res.status(404).json({ error: 'Not found' });
    const b = req.body || {}, was = c.dealer_status;
    const status = ['none', 'pending', 'approved', 'denied'].includes(b.dealer_status) ? b.dealer_status : c.dealer_status;
    if (hq() && (status !== c.dealer_status || (b.tier !== undefined && String(b.tier) !== String(c.tier || '')) || ((b.terms === 'net' || b.terms === 'card') && b.terms !== (c.terms || 'card'))
      || (b.terms_days !== undefined && (Math.max(0, +b.terms_days) || 30) !== (c.terms_days || 30)) || (b.credit_limit !== undefined && (Math.max(0, +b.credit_limit) || 0) !== (c.credit_limit || 0))
      || (b.tax_exempt !== undefined && (b.tax_exempt ? 1 : 0) !== (c.tax_exempt ? 1 : 0)) || (b.company !== undefined && String(b.company) !== String(c.company || '')))) return res.status(409).json({ error: HQ_DEALER });
    if (req.user.role !== 'owner' && (status !== c.dealer_status || b.terms || b.credit_limit !== undefined)) return res.status(403).json({ error: 'Only the owner can approve dealers or set terms.' });
    db.prepare('UPDATE customers SET dealer_status = ?, type = ?, tier = ?, terms = ?, terms_days = ?, credit_limit = ?, tax_exempt = ?, company = ?, notes = ? WHERE id = ?')
      .run(status, status === 'approved' ? 'dealer' : 'retail', String(b.tier ?? c.tier), b.terms === 'net' ? 'net' : (b.terms === 'card' ? 'card' : c.terms), Math.max(0, +(b.terms_days ?? c.terms_days) || 30), Math.max(0, +(b.credit_limit ?? c.credit_limit) || 0), b.tax_exempt === undefined ? c.tax_exempt : (b.tax_exempt ? 1 : 0), String(b.company ?? c.company), String(b.notes ?? c.notes), c.id);
    logEvent(req.who, 'dealer', `Customer ${c.email}: dealer ${was} → ${status}, tier ${b.tier ?? c.tier}, terms ${b.terms ?? c.terms}`);
    let emailed = false;
    if (status === 'approved' && was !== 'approved') emailed = await C.notifyApproved(db.prepare('SELECT * FROM customers WHERE id = ?').get(c.id));
    if (status === 'denied' && was === 'pending' && b.notify) emailed = await mail.send(c.email, 'Your Ballistic dealer application', `Thanks for applying. We can’t open a dealer account right now${b.reason ? ': ' + b.reason : ''}. You can still order at retail, and call us at (520) 888-4441 with questions.`);
    res.json({ ok: true, emailed });
  });
  app.get('/admin/api/customers/:id/cert', staff, (req, res) => {
    const c = db.prepare('SELECT application FROM customers WHERE id = ?').get(+req.params.id); const f = c && JSON.parse(c.application || '{}').cert;
    if (!f) return res.status(404).send('No file'); res.sendFile(path.join(cfg.dataDir, 'dealer-docs', path.basename(f)));
  });

  /* fitment (vehicle data) */
  app.get('/admin/api/fitment', staff, (req, res) => res.json({ stats: fit.stats(), log: getJSON('fitment_log'), customers: getJSON('customers_log'),
    makes: db.prepare('SELECT make, COUNT(DISTINCT model) models, MIN(year) y1, MAX(year) y2, COUNT(DISTINCT product_id) products FROM fitment GROUP BY make ORDER BY make').all() }));
  app.post('/admin/api/fitment/import', owner, (req, res) => { runFitment(req.who).catch(() => { }); res.json({ ok: true }); });
  app.post('/admin/api/customers/import', owner, (req, res) => { if (!bc) return res.status(400).json({ error: 'BigCommerce isn’t connected.' }); runCustomers(req.who).catch(() => { }); res.json({ ok: true }); });
  app.get('/admin/api/fitment.csv', staff, (req, res) => {
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = db.prepare('SELECT f.*, p.sku FROM fitment f LEFT JOIN products p ON p.id = f.product_id ORDER BY p.sku, f.make, f.model, f.year').all();
    res.type('text/csv').attachment('ballistic-fitment.csv').send(['SKU,Year,Make,Model,Sub Model,Drive Type,Body Door,Body Type,Engine,Part type,Notes', ...rows.map(r => [r.sku, r.year, r.make, r.model, r.submodel, r.drive, r.doors, r.body, r.engine, r.parttype, r.notes].map(q).join(','))].join('\n'));
  });
  app.post('/admin/api/fitment.csv', owner, express.text({ type: '*/*', limit: '30mb' }), (req, res) => {
    const text = String(req.body || ''), lines = text.split(/\r?\n/).filter(l => l.trim());
    const parse = l => { const out = []; let cur = '', q = false; for (let i = 0; i < l.length; i++) { const ch = l[i]; if (q) { if (ch === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; };
    const head = parse(lines.shift() || '').map(h => h.trim().toLowerCase());
    const col = n => head.indexOf(n);
    if (col('sku') < 0 || col('year') < 0 || col('make') < 0 || col('model') < 0) return res.status(400).json({ error: 'The file needs SKU, Year, Make and Model columns (download the current file to see the layout).' });
    const by = new Map(); let bad = 0;
    for (const l of lines) {
      const c = parse(l), sku = c[col('sku')]?.trim();
      const p = db.prepare('SELECT id FROM products WHERE sku = ? COLLATE NOCASE').get(sku) || db.prepare('SELECT product_id id FROM variants WHERE sku = ? COLLATE NOCASE').get(sku);
      if (!p) { bad++; continue; }
      const g = k => (col(k) >= 0 ? c[col(k)] : '') || '';
      if (!by.has(p.id)) by.set(p.id, []);
      by.get(p.id).push({ year: g('year'), make: g('make'), model: g('model'), submodel: g('sub model'), drive: g('drive type'), doors: g('body door'), body: g('body type'), engine: g('engine'), parttype: g('part type'), notes: g('notes') });
    }
    // the uploaded file replaces all fitment for the products it mentions
    const del = db.prepare('DELETE FROM fitment WHERE product_id = ?');
    db.transaction(() => { for (const id of by.keys()) del.run(id); })();
    const n = fit.replaceAll(by, 'csv-' + Date.now());
    logEvent(req.who, 'catalog', `Uploaded fitment CSV: ${n} rows for ${by.size} products${bad ? `, ${bad} rows skipped (unknown SKU)` : ''}`); bust();
    res.json({ ok: true, rows: n, products: by.size, skipped: bad });
  });

  /* returns */
  app.get('/admin/api/returns', staff, (req, res) => res.json(db.prepare("SELECT r.*, o.total order_total, o.stripe_pi, o.refunded FROM returns r LEFT JOIN orders o ON o.id = r.order_id ORDER BY (r.status IN ('Requested', 'Approved')) DESC, r.id DESC LIMIT 200").all().map(r => ({ ...r, items: JSON.parse(r.items || '[]') }))));
  app.put('/admin/api/returns/:id', staff, async (req, res) => {
    const r = db.prepare('SELECT * FROM returns WHERE id = ?').get(+req.params.id); if (!r) return res.status(404).json({ error: 'Not found' });
    const status = ['Requested', 'Approved', 'Received', 'Refunded', 'Exchanged', 'Denied'].includes(req.body?.status) ? req.body.status : r.status, note = String(req.body?.admin_note ?? r.admin_note).slice(0, 2000);
    db.prepare('UPDATE returns SET status = ?, admin_note = ?, updated = ? WHERE id = ?').run(status, note, new Date().toISOString(), r.id);
    let emailed = false;
    if (status !== r.status && ['Approved', 'Denied', 'Refunded', 'Received', 'Exchanged'].includes(status) && req.body?.notify !== false) {
      const msg = { Approved: `Your return R${r.id} is approved. ${note || 'Ship the parts in their original condition to: Ballistic Fabrication, 2010 W. McMillan St, Tucson, AZ 85705. Write R' + r.id + ' on the box.'}`,
        Denied: `We can’t accept return R${r.id}. ${note}`, Received: `We received the parts for return R${r.id}. ${note}`, Refunded: `Your refund for return R${r.id} is on its way. ${note}`, Exchanged: `Your exchange for return R${r.id} is on its way. ${note}` }[status];
      emailed = await mail.send(r.email, `Return R${r.id}: ${status}`, msg + `\n\nSee it in your account: ${cfg.publicUrl}/account#returns`);
    }
    logEvent(req.who, 'return', `Return R${r.id} (order #${r.order_id}): ${r.status} → ${status}`); res.json({ ok: true, emailed });
  });

  /* reviews + questions */
  app.get('/admin/api/reviews', staff, (req, res) => res.json(db.prepare("SELECT r.*, p.name product, p.url FROM reviews r LEFT JOIN products p ON p.id = r.product_id ORDER BY (r.status = 'pending') DESC, r.date DESC LIMIT 300").all()));
  app.put('/admin/api/reviews/:id', staff, (req, res) => {
    const r = db.prepare('SELECT * FROM reviews WHERE id = ?').get(+req.params.id); if (!r) return res.status(404).json({ error: 'Not found' });
    const st = ['approved', 'pending', 'rejected'].includes(req.body?.status) ? req.body.status : r.status;
    db.prepare('UPDATE reviews SET status = ? WHERE id = ?').run(st, r.id); logEvent(req.who, 'review', `Review ${r.id} on product ${r.product_id}: ${st}`); bust(); res.json({ ok: true });
  });
  app.get('/admin/api/questions', staff, (req, res) => res.json(db.prepare("SELECT q.*, p.name product, p.url, p.sku FROM questions q LEFT JOIN products p ON p.id = q.product_id ORDER BY (q.answer = '') DESC, q.id DESC LIMIT 300").all()));
  app.put('/admin/api/questions/:id', staff, async (req, res) => {
    const qn = db.prepare('SELECT q.*, p.name product, p.url FROM questions q LEFT JOIN products p ON p.id = q.product_id WHERE q.id = ?').get(+req.params.id); if (!qn) return res.status(404).json({ error: 'Not found' });
    const answer = String(req.body?.answer ?? qn.answer).trim().slice(0, 4000), pub = req.body?.public ? 1 : 0;
    db.prepare('UPDATE questions SET answer = ?, public = ?, answered_at = ? WHERE id = ?').run(answer, pub, answer ? new Date().toISOString() : null, qn.id);
    let emailed = false;
    if (answer && !qn.answer && req.body?.notify !== false) emailed = await mail.send(qn.email, `Re: your question about ${qn.product}`, `You asked: ${qn.question}\n\nOur answer: ${answer}\n\n${cfg.publicUrl}${qn.url}`);
    logEvent(req.who, 'question', `Answered question ${qn.id} about ${qn.product}${emailed ? ' — customer emailed' : ''}`); bust(); res.json({ ok: true, emailed });
  });

  /* messages, subscribers */
  app.get('/admin/api/messages', staff, (req, res) => res.json(db.prepare('SELECT * FROM messages ORDER BY handled, id DESC LIMIT 200').all()));
  app.put('/admin/api/messages/:id', staff, (req, res) => { db.prepare('UPDATE messages SET handled = ? WHERE id = ?').run(req.body?.handled ? 1 : 0, +req.params.id); res.json({ ok: true }); });
  app.get('/admin/api/export/subscribers.csv', owner, (req, res) => res.type('text/csv').attachment('subscribers.csv').send('Email,Signed up\n' + db.prepare('SELECT * FROM subscribers ORDER BY created').all().map(s => `${s.email},${s.created}`).join('\n')));

  /* settings */
  app.get('/admin/api/settings', owner, (req, res) => res.json({ ...{ shipping: DEFAULT_SHIPPING }, ...(getJSON('store_settings', {}) || {}), hq: hq(), subscribers: db.prepare('SELECT COUNT(*) n FROM subscribers').get().n }));
  app.put('/admin/api/settings', owner, (req, res) => {
    const b = req.body || {}, cur = getJSON('store_settings', {}) || {};
    const allowed = ['name', 'phone', 'email', 'address', 'hours', 'announcement', 'heroTitle', 'heroText', 'popular', 'shipLine', 'shipSub', 'footerText', 'metaDesc', 'tagline', 'social', 'chatWidget', 'allowBackorders', 'allowPromo', 'shipping', 'promo', 'launched', 'logo', 'headHtml', 'switchDate', 'shipCountries', 'cutoffHour', 'holidays', 'financing', 'buildDays', 'useHqStock', 'salesTax', 'legalName', 'reviewRequests', 'reviewRequestDays', 'cartReminders', 'kits', 'dealerTiers', 'dealerTerms', 'returnDays'];
    const next = { ...cur };
    for (const k of allowed) if (k in b && !(k === 'dealerTiers' && hq())) next[k] = b[k]; // the level list is HQ's while HQ is connected
    if (next.shipping) {
      next.shipping = { pickup: { enabled: !!next.shipping.pickup?.enabled, label: String(next.shipping.pickup?.label || 'Local pickup'), days: String(next.shipping.pickup?.days || '') },
        methods: (next.shipping.methods || []).slice(0, 4).map((m, i) => ({ id: String(m.id || 'm' + i).replace(/\W/g, '') || 'm' + i, name: String(m.name || 'Shipping'), base: Math.max(0, +m.base || 0), per_lb: Math.max(0, +m.per_lb || 0), free_over: Math.max(0, +m.free_over || 0), max_lb: Math.max(0, +m.max_lb || 0), days: String(m.days || ''), enabled: m.enabled !== false })) };
    }
    if (next.kits) next.kits = (Array.isArray(next.kits) ? next.kits : []).slice(0, 40).map(k => ({ title: String(k.title || '').slice(0, 120), slug: String(k.slug || k.title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80), text: String(k.text || '').slice(0, 5000), skus: String(k.skus || '').slice(0, 4000), img: String(k.img || '') })).filter(k => k.title && k.slug);
    if (next.dealerTiers) next.dealerTiers = (Array.isArray(next.dealerTiers) ? next.dealerTiers : []).slice(0, 40).map(t => ({ fromBigCommerce: !!t.fromBigCommerce || undefined, id: String(t.id || t.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tier', name: String(t.name || 'Dealer').slice(0, 60), discount: Math.max(0, Math.min(90, +t.discount || 0)), brands: String(t.brands || '').slice(0, 1000), priceList: +t.priceList || null })).filter(t => t.name);
    if (next.cutoffHour !== undefined) next.cutoffHour = Math.max(0, Math.min(23, +next.cutoffHour || 14));
    if (next.holidays) next.holidays = (Array.isArray(next.holidays) ? next.holidays : String(next.holidays).split(/[\s,]+/)).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d));
    setJSON('store_settings', next);
    logEvent(req.who, 'settings', 'Changed store settings: ' + Object.keys(b).filter(k => JSON.stringify(b[k]) !== JSON.stringify(cur[k])).join(', '));
    bust(); res.json({ ok: true });
  });

  /* BigCommerce copy */
  app.post('/admin/api/import', owner, (req, res) => {
    if (!bc) return res.status(400).json({ error: 'Add BC_STORE_HASH and BC_ACCESS_TOKEN in Render → Environment first.' });
    runImport(req.who).catch(() => { });
    res.json({ ok: true, started: true });
  });
  app.get('/admin/api/import', staff, (req, res) => res.json({ log: getJSON('import_log'), last: getJSON('last_import') }));

  /* people + audit */
  app.get('/admin/api/users', owner, (req, res) => res.json(db.prepare('SELECT id, email, name, role, active, created FROM users ORDER BY id').all()));
  app.post('/admin/api/users', owner, (req, res) => {
    const { email, name, role, password } = req.body || {};
    const e = String(email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+$/.test(e) || String(password || '').length < 10) return res.status(400).json({ error: 'Enter an email and a password of at least 10 characters.' });
    try { db.prepare('INSERT INTO users (email, name, pass, role, active, created) VALUES (?, ?, ?, ?, 1, ?)').run(e, String(name || ''), A.hash(password), role === 'owner' ? 'owner' : 'staff', new Date().toISOString()); }
    catch { return res.status(400).json({ error: 'That email already has a login.' }); }
    logEvent(req.who, 'people', `Added ${role === 'owner' ? 'owner' : 'staff'} login ${e}`); res.json({ ok: true });
  });
  app.put('/admin/api/users/:id', owner, (req, res) => {
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(+req.params.id), b = req.body || {};
    if (!u) return res.status(404).json({ error: 'Not found' });
    if (u.id === req.user.id && (b.active === false || (b.role && b.role !== 'owner'))) return res.status(400).json({ error: 'You can’t remove your own owner access.' });
    if (b.password) { if (String(b.password).length < 10) return res.status(400).json({ error: 'Passwords need at least 10 characters.' }); db.prepare('UPDATE users SET pass = ? WHERE id = ?').run(A.hash(b.password), u.id); }
    if (b.active !== undefined) db.prepare('UPDATE users SET active = ? WHERE id = ?').run(b.active ? 1 : 0, u.id);
    if (b.role) db.prepare('UPDATE users SET role = ? WHERE id = ?').run(b.role === 'owner' ? 'owner' : 'staff', u.id);
    logEvent(req.who, 'people', `Changed login ${u.email}: ${Object.keys(b).filter(k => k !== 'password').join(', ')}${b.password ? ' password' : ''}`); res.json({ ok: true });
  });
  app.post('/admin/api/password', staff, (req, res) => {
    const { current, next } = req.body || {};
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!A.check(current, u.pass)) return res.status(400).json({ error: 'Your current password is wrong.' });
    if (String(next || '').length < 10) return res.status(400).json({ error: 'Use at least 10 characters.' });
    db.prepare('UPDATE users SET pass = ? WHERE id = ?').run(A.hash(next), u.id); logEvent(req.who, 'people', 'Changed own password'); res.json({ ok: true });
  });
  app.get('/admin/api/events', owner, (req, res) => res.json(db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT 300').all()));

  return { ensureOwner: A.ensureOwner };
}
