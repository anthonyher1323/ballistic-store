// The link to Ballistic HQ. HQ is where the team works: it reads this store's own orders and its dealers, and it sets a
// dealer's status, level, terms and credit limit, the list of levels, and an order's ready / shipped state. Nothing here is
// reachable without the shared key (env HQ_LINK_KEY, 24+ characters, sent as the x-hq-key header); with no key the link is off.
// Server to server only: no browser, no cookies. Every write is logged in the store's own history with who in HQ made it.
import crypto from 'node:crypto';
import { DEFAULT_TIERS } from './customers.js';

const J = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
const str = (v, n) => String(v ?? '').slice(0, n);

export function mountHqLink(app, { db, key, json, ord, mail, C, getJSON, setJSON, logEvent, bust, limited }) {
  const on = typeof key === 'string' && key.length >= 24;
  const mark = what => setJSON('hq_link', { ...(getJSON('hq_link', {}) || {}), [what]: new Date().toISOString() });
  const status = () => ({ on, ...(on ? { lastOrdersRead: null, lastDealersRead: null, lastWrite: null, ...(getJSON('hq_link', {}) || {}) } : {}) });
  // HQ is the one place for dealers, levels and shipping while it is really connected: it reads this store every few minutes,
  // so a read in the last 15 minutes means HQ is running the lane. If HQ stops reading, the store's own admin takes over again by itself.
  const managing = () => on && Date.now() - (Date.parse((getJSON('hq_link', {}) || {}).lastOrdersRead || '') || 0) < 15 * 60000;
  if (!on) return { on, status, managing: () => false };

  const gate = (req, res, next) => {
    const k = String(req.get('x-hq-key') || '');
    if (limited(req, 'hq', 600, 600000)) return res.status(429).json({ error: 'Too many calls. Try again in a few minutes.' });
    if (k.length !== key.length || !crypto.timingSafeEqual(Buffer.from(k), Buffer.from(key))) return res.status(401).json({ error: 'Wrong key' });
    const rv = req.get('x-hq-review'); // HQ says on every call whether it reviews POs on account before they are picked
    if (rv === '1' || rv === '0') { const cur = getJSON('hq_link', {}) || {}; if (!!cur.review !== (rv === '1')) setJSON('hq_link', { ...cur, review: rv === '1' }); }
    res.set('Cache-Control', 'no-store'); next();
  };
  // "cursor" is the last row HQ has seen, as "<changed>:<id>". Rows come oldest change first, so HQ can stop anywhere and pick up there.
  const page = (req, max) => { const [c, i] = String(req.query.cursor || '0:0').split(':').map(n => Math.max(0, +n || 0)); return { c, i, n: Math.min(max, Math.max(1, +req.query.limit || max)) }; };
  const paged = (rows, n, shape) => { const more = rows.length > n, out = rows.slice(0, n), last = out[out.length - 1]; return { rows: out.map(shape), cursor: last ? `${last.changed}:${last.id}` : null, more }; };
  const levels = () => ((getJSON('store_settings', {}) || {}).dealerTiers || DEFAULT_TIERS).map(t => ({ id: t.id, name: t.name, discount: +t.discount || 0, fromBigCommerce: !!t.fromBigCommerce }));
  const who = req => 'HQ' + (req.body?.by ? ' · ' + str(req.body.by, 60) : '');

  app.get('/api/hq/ping', gate, (req, res) => res.json({ ok: true, store: 'ballistic-fabrication', levels: levels().length,
    orders: db.prepare("SELECT COUNT(*) n FROM orders WHERE source != 'bigcommerce'").get().n, dealers: db.prepare("SELECT COUNT(*) n FROM customers WHERE dealer_status != 'none'").get().n }));

  // ---- orders placed on this store (history copied from BigCommerce is not HQ's to fulfil and stays out) ----
  const dealerOf = db.prepare('SELECT id, company, name, tier, terms, terms_days, credit_limit, tax_exempt FROM customers WHERE id = ?');
  const orderOut = o => {
    const d = o.customer_id ? dealerOf.get(o.customer_id) : null;
    return { id: o.id, created: o.created, changed: o.changed, status: o.status, name: o.name, email: o.email, phone: o.phone, ship: J(o.ship, {}), bill: J(o.bill, {}), items: J(o.items, []),
      subtotal: o.subtotal, shipping: o.shipping, tax: o.tax, discount: o.discount, total: o.total, refunded: o.refunded || 0, refunds: J(o.refund_log, []) || [], shippingMethod: o.shipping_method, pickup: !!o.pickup,
      carrier: o.carrier, tracking: o.tracking, shippedAt: o.shipped_at, customerNote: o.customer_note, payment: o.payment, paid: !!o.paid, paidAt: o.paid_at, dueDate: o.due_date,
      po: o.po || '', needBy: o.need_by || '', review: o.review || '', dropship: !!o.dropship, isDealer: !!o.dealer,
      dealer: o.dealer && d ? { id: d.id, company: d.company, contact: d.name, level: d.tier || '', terms: d.terms, termsDays: d.terms_days } : null };
  };
  app.get('/api/hq/orders', gate, (req, res) => {
    const { c, i, n } = page(req, 100);
    const rows = db.prepare("SELECT * FROM orders WHERE source != 'bigcommerce' AND (changed > ? OR (changed = ? AND id > ?)) ORDER BY changed, id LIMIT ?").all(c, c, i, n + 1);
    const out = paged(rows, n, orderOut); mark('lastOrdersRead');
    res.json({ orders: out.rows, cursor: out.cursor, more: out.more });
  });
  app.get('/api/hq/orders/:id', gate, (req, res) => {
    const o = db.prepare("SELECT * FROM orders WHERE id = ? AND source != 'bigcommerce'").get(+req.params.id);
    o ? res.json(orderOut(o)) : res.status(404).json({ error: 'Not found' });
  });
  // HQ says an order is ready for pickup, picked up or shipped. The store saves it and emails the customer, once: repeating the same call changes nothing.
  app.post('/api/hq/orders/:id/status', gate, json, async (req, res) => {
    const o = db.prepare("SELECT * FROM orders WHERE id = ? AND source != 'bigcommerce'").get(+req.params.id);
    if (!o) return res.status(404).json({ error: 'Not found' });
    const b = req.body || {}, event = String(b.event || '');
    if (['Cancelled', 'Refunded'].includes(o.status)) return res.status(409).json({ error: `Order is ${o.status}` });
    let emailed = false, changed = false;
    if (event === 'ready') {
      if (o.status !== 'Ready for Pickup' && o.status !== 'Shipped' && o.status !== 'Completed') { db.prepare("UPDATE orders SET status = 'Ready for Pickup' WHERE id = ?").run(o.id); changed = true; if (b.notify !== false) emailed = !!(await ord.notifyReady(o)); }
    } else if (event === 'shipped') {
      const carrier = str(b.carrier || 'ups', 30).toLowerCase(), tracking = str(b.tracking, 80).trim();
      if (!(o.status === 'Shipped' && o.tracking === tracking && o.carrier === carrier)) {
        db.prepare("UPDATE orders SET status = 'Shipped', carrier = ?, tracking = ?, shipped_at = COALESCE(shipped_at, ?) WHERE id = ?").run(carrier, tracking, new Date().toISOString(), o.id); changed = true;
        if (b.notify !== false) emailed = !!(await ord.notifyShipped(db.prepare('SELECT * FROM orders WHERE id = ?').get(o.id)));
      }
    } else if (event === 'picked_up') { // handed over at the counter: closes the order, no email
      if (o.status !== 'Completed') { db.prepare("UPDATE orders SET status = 'Completed' WHERE id = ?").run(o.id); changed = true; }
    } else if (event === 'confirmed') { // sales confirmed a PO on account: it can be picked now
      if (o.review === 'pending') { db.prepare("UPDATE orders SET review = 'confirmed' WHERE id = ?").run(o.id); changed = true; }
    } else if (event === 'declined') { // sales turned a PO down before anything was picked: cancelled, parts back in stock, dealer told why
      if (o.review !== 'pending') return res.status(409).json({ error: 'Only an order that is still waiting for review can be turned down' });
      db.transaction(() => { db.prepare("UPDATE orders SET status = 'Cancelled', review = 'declined' WHERE id = ?").run(o.id); ord.giveStock(J(o.items, [])); })(); changed = true; bust();
      if (b.notify !== false) emailed = !!(await ord.notifyDeclined(o, str(b.reason, 400)));
    } else return res.status(400).json({ error: 'event must be ready, shipped, picked_up, confirmed or declined' });
    if (changed) { logEvent(who(req), 'order', `Order #${o.id} ${event === 'ready' ? 'ready for pickup' : event === 'picked_up' ? 'picked up' : event === 'confirmed' ? 'PO confirmed' : event === 'declined' ? 'PO turned down' + (b.reason ? ': ' + str(b.reason, 400) : '') : 'shipped ' + str(b.carrier || 'ups', 30) + ' ' + str(b.tracking, 80)}${emailed ? ' — customer emailed' : ''}`); mark('lastWrite'); }
    res.json({ ok: true, changed, emailed, order: orderOut(db.prepare('SELECT * FROM orders WHERE id = ?').get(o.id)) });
  });

  // ---- dealers: everyone who applied or is approved (retail shoppers are not sent) ----
  const dealerOut = c => ({ id: c.id, changed: c.changed, email: c.email, name: c.name, company: c.company, phone: c.phone, status: c.dealer_status, level: c.tier || '',
    terms: c.terms, termsDays: c.terms_days, creditLimit: c.credit_limit, taxExempt: !!c.tax_exempt, priceList: c.price_list ? (db.prepare('SELECT name FROM price_lists WHERE id = ?').get(c.price_list)?.name || String(c.price_list)) : '',
    bigCommerceGroup: c.bc_group || '', notes: c.notes || '', application: C.safeApp(J(c.application, {})), created: c.created, lastLogin: c.last_login,
    orders: db.prepare("SELECT COUNT(*) n FROM orders WHERE customer_id = ? AND status != 'Cancelled'").get(c.id).n,
    owed: db.prepare("SELECT COALESCE(SUM(total), 0) n FROM orders WHERE customer_id = ? AND payment = 'terms' AND paid = 0 AND status != 'Cancelled'").get(c.id).n });
  // one dealer's tax papers in full (legal name, EIN, license number, the certificate file), for the owner to bring into HQ and check there
  app.get('/api/hq/dealers/:id/papers', gate, (req, res) => {
    const c = db.prepare("SELECT * FROM customers WHERE id = ? AND dealer_status != 'none'").get(+req.params.id); if (!c) return res.status(404).json({ error: 'Not found' });
    const p = C.papersFor(c); if (!p.cert && !p.ein && !p.legalName && !p.licNo) return res.status(404).json({ error: 'No papers' });
    logEvent(who(req), 'dealer', `Tax papers of ${c.company || c.email} read by HQ`); res.json(p);
  });
  // a link for one dealer to send their tax papers in with no sign-in. Only HQ can ask for one; HQ puts it in its own email.
  app.post('/api/hq/dealers/:id/papers-link', gate, (req, res) => {
    const c = db.prepare("SELECT * FROM customers WHERE id = ? AND dealer_status IN ('approved', 'pending')").get(+req.params.id); if (!c) return res.status(404).json({ error: 'Not found' });
    logEvent(who(req), 'dealer', `Papers link made for ${c.company || c.email}`); res.json({ ...C.papersLink(c), email: c.email });
  });
  app.get('/api/hq/dealers', gate, (req, res) => {
    const { c, i, n } = page(req, 200);
    const rows = db.prepare("SELECT * FROM customers WHERE dealer_status != 'none' AND (changed > ? OR (changed = ? AND id > ?)) ORDER BY changed, id LIMIT ?").all(c, c, i, n + 1);
    const out = paged(rows, n, dealerOut); mark('lastDealersRead');
    res.json({ dealers: out.rows, cursor: out.cursor, more: out.more, levels: levels() });
  });
  app.get('/api/hq/dealers/:id', gate, (req, res) => {
    const c = db.prepare("SELECT * FROM customers WHERE id = ? AND dealer_status != 'none'").get(+req.params.id);
    c ? res.json(dealerOut(c)) : res.status(404).json({ error: 'Not found' });
  });
  // HQ sets a dealer's status, level, terms, credit limit, tax-exempt flag, company or team notes. Only the fields sent are changed.
  app.put('/api/hq/dealers/:id', gate, json, async (req, res) => {
    const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(+req.params.id);
    if (!c || (c.dealer_status === 'none' && req.body?.status !== 'pending' && req.body?.status !== 'approved')) return res.status(404).json({ error: 'Not found' });
    const b = req.body || {}, was = c.dealer_status;
    const st = b.status === undefined ? was : ['pending', 'approved', 'denied', 'none'].includes(b.status) ? b.status : null;
    if (st === null) return res.status(400).json({ error: 'status must be pending, approved, denied or none' });
    const lv = b.level === undefined ? c.tier : String(b.level || '');
    if (lv && !levels().some(l => l.id === lv)) return res.status(400).json({ error: 'No such level: ' + str(lv, 40) });
    const terms = b.terms === undefined ? c.terms : b.terms === 'net' ? 'net' : b.terms === 'card' ? 'card' : null;
    if (terms === null) return res.status(400).json({ error: 'terms must be card or net' });
    const num = (v, old, max) => v === undefined ? old : Math.min(max, Math.max(0, +v || 0));
    db.prepare('UPDATE customers SET dealer_status = ?, type = ?, tier = ?, terms = ?, terms_days = ?, credit_limit = ?, tax_exempt = ?, company = ?, notes = ? WHERE id = ?')
      .run(st, st === 'approved' ? 'dealer' : 'retail', lv, terms, num(b.termsDays, c.terms_days, 120) || 30, num(b.creditLimit, c.credit_limit, 1e7), b.taxExempt === undefined ? c.tax_exempt : (b.taxExempt ? 1 : 0),
        b.company === undefined ? c.company : str(b.company, 160), b.notes === undefined ? c.notes : str(b.notes, 4000), c.id);
    logEvent(who(req), 'dealer', `Customer #${c.id}: dealer ${was} → ${st}, level ${lv || 'none'}, terms ${terms}`);
    let emailed = false;
    if (st === 'approved' && was !== 'approved' && b.notify !== false) emailed = !!(await C.notifyApproved(db.prepare('SELECT * FROM customers WHERE id = ?').get(c.id)));
    mark('lastWrite');
    res.json({ ok: true, emailed, dealer: dealerOut(db.prepare('SELECT * FROM customers WHERE id = ?').get(c.id)) });
  });

  // ---- the list of levels ----
  app.get('/api/hq/levels', gate, (req, res) => res.json({ levels: levels(), inUse: Object.fromEntries(db.prepare("SELECT tier, COUNT(*) n FROM customers WHERE dealer_status = 'approved' AND tier != '' GROUP BY tier").all().map(r => [r.tier, r.n])) }));
  // Replace the percent-off levels. Levels that came from BigCommerce price lists are kept as they are, and a level that still has
  // dealers on it cannot be dropped: move those dealers first.
  app.put('/api/hq/levels', gate, json, (req, res) => {
    const list = Array.isArray(req.body?.levels) ? req.body.levels : null;
    if (!list || !list.length || list.length > 16) return res.status(400).json({ error: 'Send 1 to 16 levels' });
    const S = getJSON('store_settings', {}) || {}, cur = S.dealerTiers || DEFAULT_TIERS, seen = new Set(), next = [];
    for (const l of list) {
      const id = str(l.id, 40).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, ''), d = Math.round((+l.discount || 0) * 100) / 100;
      if (!id || seen.has(id)) return res.status(400).json({ error: 'Each level needs its own id' });
      if (!(d >= 0 && d <= 40)) return res.status(400).json({ error: 'A level is 0 to 40 percent off' });
      seen.add(id); const old = cur.find(t => t.id === id);
      next.push({ ...(old || {}), id, name: str(l.name || `${d}% off`, 60), discount: old?.fromBigCommerce ? old.discount : d, brands: old?.brands || '' });
    }
    for (const t of cur) if (t.fromBigCommerce && !seen.has(t.id)) { next.push(t); seen.add(t.id); }
    const stranded = db.prepare("SELECT tier, COUNT(*) n FROM customers WHERE dealer_status = 'approved' AND tier != '' GROUP BY tier").all().filter(r => !seen.has(r.tier));
    if (stranded.length) return res.status(409).json({ error: 'Dealers are still on a level you left out', levels: stranded });
    setJSON('store_settings', { ...S, dealerTiers: next }); bust(); mark('lastWrite');
    logEvent(who(req), 'settings', 'Dealer levels set: ' + next.map(t => `${t.name} ${t.discount}%`).join(', '));
    res.json({ ok: true, levels: levels() });
  });
  return { on, status, managing };
}
