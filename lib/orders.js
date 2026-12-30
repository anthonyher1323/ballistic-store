// Checkout (Stripe embedded payment form) → paid order → stock taken → emails.
import { emailHtml } from './mail.js';

export const STATUSES = ['Awaiting Payment', 'Awaiting Fulfillment', 'Awaiting Pickup', 'Ready for Pickup', 'Partially Shipped', 'Shipped', 'Completed', 'Cancelled', 'Refunded'];
export const CARRIERS = { ups: 'UPS', usps: 'USPS', fedex: 'FedEx', dhl: 'DHL', freight: 'Freight', other: 'Other' };
export const TRACK = { ups: n => `https://www.ups.com/track?tracknum=${n}`, usps: n => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`, fedex: n => `https://www.fedex.com/fedextrack/?trknbr=${n}`, dhl: n => `https://www.dhl.com/us-en/home/tracking.html?tracking-id=${n}` };

export function orders({ db, cfg, cat, pay, pp = null, mail, getJSON, setJSON, logEvent, reviewOn = () => false }) {
  const cents = v => Math.round(v * 100);
  const now = () => new Date().toISOString();
  const abs = u => (!u ? '' : /^https?:/.test(u) ? u : (cfg.publicUrl || '') + u);
  const store = () => ({ name: 'Ballistic Fabrication', phone: '(520) 888-4441', logo: '/s/logo-96.png', ...getJSON('store_settings', {}) });

  async function createSession({ lines, pickup, email, ctx = null, customer = null, po = '', dropship = false, needBy = '' }) {
    if (!pay) throw new Error('Online checkout isn’t switched on yet. Please call us to order.');
    const cart = cat.priceCart(lines, ctx);
    const bad = cart.items.filter(i => i.error && (i.blocked || !i.key));
    if (!cart.count) throw new Error('Your cart is empty.');
    if (bad.length) throw new Error(bad.map(b => b.error).join(' '));
    const st = getJSON('store_settings', {});
    const ship = pickup ? cart.shipping.filter(s => s.pickup) : cart.shipping.filter(s => !s.pickup);
    if (!ship.length) throw new Error(pickup ? 'Local pickup isn’t available right now.' : 'We can’t ship this order online — please call us for a freight quote.');
    const ok = cart.items.filter(i => i.key && !i.blocked);
    const taxRate = cfg.stripeTaxRate;
    const params = {
      mode: 'payment',
      return_url: `${cfg.publicUrl}/checkout/complete?session_id={CHECKOUT_SESSION_ID}`,
      line_items: ok.map(i => ({
        quantity: i.qty,
        price_data: { currency: 'usd', unit_amount: cents(i.unit),
          product_data: { name: i.name.slice(0, 250), description: [i.options.map(o => `${o.name}: ${o.value}`).join(' · '), 'SKU ' + i.sku].filter(Boolean).join(' — ').slice(0, 500) || undefined,
            images: /^https:/.test(abs(i.img)) ? [abs(i.img)] : undefined } },
        ...(taxRate && !cfg.stripeAutoTax && !ctx?.taxExempt ? (pickup ? { tax_rates: [taxRate] } : { dynamic_tax_rates: [taxRate] }) : {})
      })),
      shipping_options: ship.slice(0, 5).map(s => ({ shipping_rate_data: { type: 'fixed_amount', display_name: s.name.slice(0, 100), fixed_amount: { amount: cents(s.amount), currency: 'usd' }, metadata: { id: s.id } } })),
      phone_number_collection: { enabled: true },
      billing_address_collection: 'required',
      customer_email: email || customer?.email || undefined,
      metadata: { store: 'ballistic-fabrication', pickup: pickup ? '1' : '0', po: String(po || '').slice(0, 60), dealer: ctx ? '1' : '0' },
      payment_intent_data: { description: 'Ballistic Fabrication web order' },
      expires_at: Math.floor(Date.now() / 1000) + 3 * 3600 // unfinished checkouts expire after 3 hours → one reminder email
    };
    if (!pickup) params.shipping_address_collection = { allowed_countries: st.shipCountries?.length ? st.shipCountries : ['US'] };
    if (cfg.stripeAutoTax && !ctx?.taxExempt) params.automatic_tax = { enabled: true };
    if (st.allowPromo) params.allow_promotion_codes = true;
    const s = await pay.createEmbeddedSession(params);
    db.prepare('INSERT INTO checkouts (session_id, created, cart, totals, meta) VALUES (?, ?, ?, ?, ?)').run(s.id, now(), JSON.stringify(ok), JSON.stringify({ subtotal: cart.subtotal, pickup: !!pickup, ship }),
      JSON.stringify({ customerId: customer?.id || null, po: String(po || '').slice(0, 60), dropship: !!dropship, dealer: !!ctx, needBy: ctx ? needDay(needBy) : '' }));
    return { clientSecret: s.client_secret, id: s.id };
  }

  // A dealer's "need it by" date: a real day from today on, at most a year out. Anything else is dropped, never an error.
  const needDay = v => { const d = String(v || '').slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(Date.parse(d + 'T12:00:00Z'))) return ''; const t = Date.parse(d + 'T23:59:59-07:00'); return t >= Date.now() && t < Date.now() + 366 * 864e5 ? d : ''; };
  const setNeed = (id, v) => { const d = needDay(v); if (d) db.prepare('UPDATE orders SET need_by = ? WHERE id = ?').run(d, id); };
  // The customer a dealer drop shipped to is kept in the dealer's address book, so the next order to them is one tap.
  function saveDropShip(customer, a) {
    if (!customer || !a || !a.line1) return;
    const list = JSON.parse(db.prepare('SELECT addresses FROM customers WHERE id = ?').get(customer.id)?.addresses || '[]'), k = x => [x.name, x.line1, x.postal_code].map(v => String(v || '').trim().toLowerCase()).join('|');
    if (list.some(x => k(x) === k(a))) return;
    const S = (v, n) => String(v || '').slice(0, n);
    list.push({ label: S(a.name || a.company, 60), name: S(a.name, 100), company: S(a.company, 100), line1: S(a.line1, 120), line2: S(a.line2, 120), city: S(a.city, 80), state: S(a.state, 20), postal_code: S(a.postal_code, 12), country: S(a.country || 'US', 2), phone: S(a.phone, 30), dropship: true });
    db.prepare('UPDATE customers SET addresses = ? WHERE id = ?').run(JSON.stringify(list.slice(-40)), customer.id);
  }
  const nextId = () => {
    const a = db.prepare('SELECT MAX(id) m FROM orders').get().m || 0, b = +(db.prepare("SELECT value FROM settings WHERE key='bc_last_order'").get()?.value || 0);
    return Math.max(a, b, 100) + 1;
  };

  // Turn a finished Stripe session into an order (safe to call many times for the same session).
  async function finalize(sessionId, via = 'return page') {
    const existing = db.prepare('SELECT * FROM orders WHERE stripe_session = ?').get(sessionId);
    if (existing) return existing;
    const co = db.prepare('SELECT * FROM checkouts WHERE session_id = ?').get(sessionId);
    if (!co) return null; // not one of ours
    const s = await pay.session(sessionId);
    if (s.status !== 'complete' || !['paid', 'no_payment_required'].includes(s.payment_status)) return null;
    const again = db.prepare('SELECT * FROM orders WHERE stripe_session = ?').get(sessionId);
    if (again) return again;
    const items = JSON.parse(co.cart), totals = JSON.parse(co.totals), meta = JSON.parse(co.meta || '{}');
    const cd = s.customer_details || {}, sd = s.collected_information?.shipping_details || s.shipping_details || null;
    const addr = a => (a ? { line1: a.line1 || '', line2: a.line2 || '', city: a.city || '', state: a.state || '', postal_code: a.postal_code || '', country: a.country || '' } : {});
    const rate = s.shipping_cost?.shipping_rate, rateName = typeof rate === 'object' && rate ? rate.display_name : (totals.ship.find(x => cents(x.amount) === s.shipping_cost?.amount_total)?.name || totals.ship[0]?.name);
    const shipping = (s.shipping_cost?.amount_total ?? s.total_details?.amount_shipping ?? 0) / 100;
    const tax = (s.total_details?.amount_tax || 0) / 100, discount = (s.total_details?.amount_discount || 0) / 100;
    const id = nextId(), pickup = totals.pickup ? 1 : 0;
    const o = { id, created: now(), status: pickup ? 'Awaiting Pickup' : 'Awaiting Fulfillment', email: (cd.email || '').toLowerCase(), name: cd.name || sd?.name || '', phone: cd.phone || '',
      ship: JSON.stringify(sd ? { name: sd.name, ...addr(sd.address) } : {}), bill: JSON.stringify({ name: cd.name, ...addr(cd.address) }),
      items: JSON.stringify(items.map(i => ({ pid: i.pid, vid: i.vid, name: i.name, sku: i.sku, options: i.options, qty: i.qty, unit: i.unit, line: i.line, img: i.img, url: i.url }))),
      subtotal: (s.amount_subtotal ?? cents(totals.subtotal)) / 100, shipping, tax, discount, total: s.amount_total / 100, shipping_method: rateName || (pickup ? 'Local pickup' : 'Shipping'),
      pickup, stripe_session: sessionId, stripe_pi: typeof s.payment_intent === 'object' ? s.payment_intent?.id || '' : s.payment_intent || '', paid_at: now(),
      lookup: Math.random().toString(36).slice(2, 10), customer_id: meta.customerId || null, po: meta.po || '', dropship: meta.dropship ? 1 : 0, dealer: meta.dealer ? 1 : 0, payment: 'card', paid: 1, due_date: null };
    try {
      db.transaction(() => {
        insertOrder(o);
        db.prepare('UPDATE checkouts SET order_id = ? WHERE session_id = ?').run(id, sessionId);
        takeStock(items);
        setNeed(id, meta.needBy);
      })();
    } catch (e) { if (/UNIQUE/.test(e.message)) return db.prepare('SELECT * FROM orders WHERE stripe_session = ?').get(sessionId); throw e; }
    logEvent('Checkout', 'order', `Order #${id} paid — $${o.total.toFixed(2)} from ${o.name} <${o.email}>${o.po ? ' PO ' + o.po : ''} (via ${via})`);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    rememberAddress(order);
    notifyPaid(order);
    return order;
  }
  // Signed-in customers: keep the ship-to address for next time (not for drop-ship orders).
  function rememberAddress(o) {
    try {
      const c = o.customer_id ? db.prepare('SELECT * FROM customers WHERE id = ?').get(o.customer_id) : db.prepare('SELECT * FROM customers WHERE email = ?').get(o.email);
      if (!c) return;
      if (!o.customer_id) db.prepare('UPDATE orders SET customer_id = ? WHERE id = ?').run(c.id, o.id);
      const a = JSON.parse(o.ship || '{}'); if (o.dropship || !a.line1) return;
      const list = JSON.parse(c.addresses || '[]');
      if (list.some(x => (x.line1 || '').toLowerCase() === a.line1.toLowerCase() && (x.postal_code || '') === (a.postal_code || ''))) return;
      list.unshift({ label: list.length ? '' : 'Home', name: a.name || o.name, company: a.company || '', line1: a.line1, line2: a.line2 || '', city: a.city, state: a.state, postal_code: a.postal_code, country: a.country || 'US', phone: o.phone || '' });
      db.prepare('UPDATE customers SET addresses = ? WHERE id = ?').run(JSON.stringify(list.slice(0, 20)), c.id);
    } catch (e) { console.error('remember address', e.message); }
  }
  function insertOrder(o) {
    db.prepare(`INSERT INTO orders (id, created, status, email, name, phone, ship, bill, items, subtotal, shipping, tax, discount, total, shipping_method, pickup, stripe_session, stripe_pi, paid_at, lookup, customer_id, po, dropship, dealer, payment, paid, due_date)
      VALUES (@id, @created, @status, @email, @name, @phone, @ship, @bill, @items, @subtotal, @shipping, @tax, @discount, @total, @shipping_method, @pickup, @stripe_session, @stripe_pi, @paid_at, @lookup, @customer_id, @po, @dropship, @dealer, @payment, @paid, @due_date)`).run(o);
  }
  function giveStock(items) { // an order turned down before it was picked: its parts go back on the shelf
    for (const i of items) {
      const p = cat.q.product.get(i.pid); if (!p) continue;
      if (p.inventory_tracking === 'product') db.prepare('UPDATE products SET inventory_level = inventory_level + ?, total_sold = MAX(0, total_sold - ?) WHERE id = ?').run(i.qty, i.qty, p.id);
      else { db.prepare('UPDATE products SET total_sold = MAX(0, total_sold - ?) WHERE id = ?').run(i.qty, p.id); if (p.inventory_tracking === 'variant' && i.vid) db.prepare('UPDATE variants SET inventory_level = inventory_level + ? WHERE id = ?').run(i.qty, i.vid); }
    }
  }
  function takeStock(items) {
        for (const i of items) { // take stock
          const p = cat.q.product.get(i.pid); if (!p) continue;
          if (p.inventory_tracking === 'product') db.prepare('UPDATE products SET inventory_level = inventory_level - ?, total_sold = total_sold + ? WHERE id = ?').run(i.qty, i.qty, p.id);
          else { db.prepare('UPDATE products SET total_sold = total_sold + ? WHERE id = ?').run(i.qty, p.id); if (p.inventory_tracking === 'variant' && i.vid) db.prepare('UPDATE variants SET inventory_level = inventory_level - ? WHERE id = ?').run(i.qty, i.vid); }
        }
  }

  // Dealer order on account (net terms): no card, invoice due in N days.
  function placeOnTerms({ lines, ctx, customer, pickup, methodId, address, po, dropship, note, needBy, liveOption = null }) {
    if (!ctx?.terms) throw new Error('This account isn’t set up for terms. Pay by card, or call us.');
    const cart = cat.priceCart(lines, ctx), ok = cart.items.filter(i => i.key && !i.blocked);
    if (!ok.length) throw new Error('Your cart is empty.');
    const bad = cart.items.filter(i => i.error && (i.blocked || !i.key)); if (bad.length) throw new Error(bad.map(b => b.error).join(' '));
    const opt = (!pickup && liveOption) || cart.shipping.find(s => (pickup ? s.pickup : s.id === methodId)) || (pickup ? null : cart.shipping.find(s => !s.pickup));
    if (!opt) throw new Error(pickup ? 'Pickup isn’t available.' : 'Choose a shipping method, or call us for freight.');
    const a = address || {};
    if (!opt.pickup && !(a.line1 && a.city && a.state && a.postal_code)) throw new Error('Enter the full ship-to address.');
    const st = getJSON('store_settings', {}) || {};
    const limit = customer.credit_limit || 0;
    const owed = db.prepare("SELECT COALESCE(SUM(total), 0) t FROM orders WHERE customer_id = ? AND payment = 'terms' AND paid = 0 AND status NOT IN ('Cancelled')").get(customer.id).t;
    // sales tax on account: none for a tax-exempt dealer; anyone else is charged like a PayPal order (percent by state on the parts, from Settings)
    const tax = Math.round(cart.subtotal * taxPct(opt.pickup ? 'AZ' : a.state, !!opt.pickup, !!ctx.taxExempt)) / 100;
    const total = Math.round((cart.subtotal + opt.amount + tax) * 100) / 100;
    if (limit && owed + total > limit) throw new Error(`This order would go over your credit limit ($${limit.toFixed(2)}, $${owed.toFixed(2)} open). Pay by card or call us.`);
    const id = nextId(), due = new Date(Date.now() + ctx.terms * 864e5).toISOString().slice(0, 10);
    const o = { id, created: now(), status: opt.pickup ? 'Awaiting Pickup' : 'Awaiting Fulfillment', email: customer.email, name: customer.company || customer.name || a.name || '', phone: customer.phone || a.phone || '',
      ship: JSON.stringify(opt.pickup ? {} : { name: a.name || '', company: a.company || '', line1: a.line1, line2: a.line2 || '', city: a.city, state: a.state, postal_code: a.postal_code, country: a.country || 'US' }),
      bill: JSON.stringify({ name: customer.company || customer.name }), items: JSON.stringify(ok.map(i => ({ pid: i.pid, vid: i.vid, name: i.name, sku: i.sku, options: i.options, qty: i.qty, unit: i.unit, line: i.line, img: i.img, url: i.url }))),
      subtotal: cart.subtotal, shipping: opt.amount, tax, discount: 0, total, shipping_method: opt.name, pickup: opt.pickup ? 1 : 0, stripe_session: 'terms-' + id, stripe_pi: '', paid_at: null,
      lookup: Math.random().toString(36).slice(2, 10), customer_id: customer.id, po: String(po || '').slice(0, 60), dropship: dropship ? 1 : 0, dealer: 1, payment: 'terms', paid: 0, due_date: due };
    db.transaction(() => { insertOrder(o); takeStock(ok); })();
    if (note) db.prepare('UPDATE orders SET customer_note = ? WHERE id = ?').run(String(note).slice(0, 2000), id);
    setNeed(id, needBy); if (dropship && !opt.pickup) saveDropShip(customer, a);
    if (reviewOn()) db.prepare("UPDATE orders SET review = 'pending' WHERE id = ?").run(id); // sales confirms it in Ballistic HQ before it is picked
    logEvent(customer.email, 'order', `Order #${id} on Net ${ctx.terms} terms — $${total.toFixed(2)} ${customer.company}${o.po ? ' PO ' + o.po : ''}`);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    notifyPaid(order);
    return order;
  }


  /* ---------- PayPal (PayPal balance, Pay Later, Venmo) ---------- */
  const money2 = v => (Math.round(v * 100) / 100).toFixed(2);
  // Sales tax for PayPal orders (Stripe orders use Stripe's tax). Percent by state, items only, from Settings → Sales tax.
  function taxPct(state, pickup, exempt) {
    if (exempt) return 0;
    const t = getJSON('store_settings', {})?.salesTax || { AZ: 8.7 };
    return +(pickup ? t.AZ : t[String(state || '').toUpperCase()]) || 0;
  }
  function ppAmounts(co, { state, optionId } = {}) {
    const items = JSON.parse(co.cart), totals = JSON.parse(co.totals), meta = JSON.parse(co.meta || '{}');
    const lines = items.map(i => ({ name: i.name.slice(0, 127), sku: String(i.sku || '').slice(0, 127) || undefined, quantity: String(i.qty), unit_amount: { currency_code: 'USD', value: money2(i.unit) }, category: 'PHYSICAL_GOODS' }));
    const itemTotal = items.reduce((t, i) => t + Math.round(i.unit * 100) * i.qty, 0) / 100;
    const opts = totals.ship || [];
    const sel = opts.find(o => String(o.id) === String(optionId)) || opts[0] || { id: 'pickup', name: 'Local pickup', amount: 0 };
    const tax = Math.round(itemTotal * taxPct(state, totals.pickup, meta.taxExempt)) / 100;
    const total = Math.round((itemTotal + sel.amount + tax) * 100) / 100;
    return { lines, itemTotal, sel, opts, tax, total, pickup: !!totals.pickup,
      amount: { currency_code: 'USD', value: money2(total), breakdown: { item_total: { currency_code: 'USD', value: money2(itemTotal) }, shipping: { currency_code: 'USD', value: money2(sel.amount) }, tax_total: { currency_code: 'USD', value: money2(tax) } } },
      options: totals.pickup ? undefined : opts.slice(0, 10).map(o => ({ id: String(o.id), label: o.name.slice(0, 127), type: 'SHIPPING', selected: o === sel, amount: { currency_code: 'USD', value: money2(o.amount) } })) };
  }
  async function paypalCreate({ lines, pickup, ctx = null, customer = null, po = '', dropship = false, needBy = '' }) {
    if (!pp) throw new Error('PayPal isn’t switched on yet. Pay by card, or call us.');
    const cart = cat.priceCart(lines, ctx);
    if (!cart.count) throw new Error('Your cart is empty.');
    const bad = cart.items.filter(i => i.error && (i.blocked || !i.key)); if (bad.length) throw new Error(bad.map(b => b.error).join(' '));
    const ship = pickup ? cart.shipping.filter(s => s.pickup) : cart.shipping.filter(s => !s.pickup);
    if (!ship.length) throw new Error(pickup ? 'Local pickup isn’t available right now.' : 'We can’t ship this order online — please call us for a freight quote.');
    const ok = cart.items.filter(i => i.key && !i.blocked);
    const co = { cart: JSON.stringify(ok), totals: JSON.stringify({ subtotal: cart.subtotal, pickup: !!pickup, ship: ship.slice(0, 10) }),
      meta: JSON.stringify({ customerId: customer?.id || null, po: String(po || '').slice(0, 60), dropship: !!dropship, dealer: !!ctx, taxExempt: !!ctx?.taxExempt, via: 'paypal', needBy: ctx ? needDay(needBy) : '' }) };
    const a = ppAmounts(co, { state: pickup ? 'AZ' : '' });
    const st = store();
    const o = await pp.createOrder({ intent: 'CAPTURE',
      purchase_units: [{ reference_id: 'default', description: 'Ballistic Fabrication web order', soft_descriptor: 'BALLISTIC FAB', amount: a.amount, items: a.lines,
        ...(a.options ? { shipping: { options: a.options } } : {}) }],
      application_context: { brand_name: (st.name || 'Ballistic Fabrication').slice(0, 127), shipping_preference: pickup ? 'NO_SHIPPING' : 'GET_FROM_FILE', user_action: 'PAY_NOW' } });
    db.prepare('INSERT INTO checkouts (session_id, created, cart, totals, meta) VALUES (?, ?, ?, ?, ?)').run('pp-' + o.id, now(), co.cart, co.totals, co.meta);
    return { id: o.id };
  }
  // Customer changed address or shipping speed inside the PayPal window → reprice (tax by state, chosen speed).
  async function paypalUpdate(orderId, { state, country, optionId }) {
    const co = db.prepare('SELECT * FROM checkouts WHERE session_id = ?').get('pp-' + orderId);
    if (!co) throw new Error('Checkout not found. Refresh and try again.');
    const allowed = getJSON('store_settings', {})?.shipCountries?.length ? getJSON('store_settings', {}).shipCountries : ['US'];
    if (country && !allowed.includes(String(country).toUpperCase())) { const e = new Error('We don’t ship there online. Call us for an international quote.'); e.reject = 'COUNTRY_ERROR'; throw e; }
    if (!state || !optionId) { // fill in whatever PayPal already knows (address or chosen speed)
      const cur = await pp.getOrder(orderId).catch(() => null), pu = cur?.purchase_units?.[0];
      state = state || pu?.shipping?.address?.admin_area_1; optionId = optionId || (pu?.shipping?.options || []).find(x => x.selected)?.id;
    }
    const a = ppAmounts(co, { state, optionId });
    const ops = [{ op: 'replace', path: "/purchase_units/@reference_id=='default'/amount", value: a.amount }];
    if (a.options) ops.push({ op: 'replace', path: "/purchase_units/@reference_id=='default'/shipping/options", value: a.options });
    await pp.patchOrder(orderId, ops);
    return { total: a.total, tax: a.tax, shipping: a.sel.amount };
  }
  async function paypalCapture(orderId) {
    const key = 'pp-' + orderId;
    const done = db.prepare('SELECT * FROM orders WHERE stripe_session = ?').get(key); if (done) return done;
    const co = db.prepare('SELECT * FROM checkouts WHERE session_id = ?').get(key);
    if (!co) throw new Error('Checkout not found. Refresh and try again.');
    let o = await pp.getOrder(orderId);
    const pu0 = o.purchase_units?.[0] || {};
    const shipAddr = pu0.shipping?.address || {};
    const optionId = (pu0.shipping?.options || []).find(x => x.selected)?.id;
    const a = ppAmounts(co, { state: shipAddr.admin_area_1, optionId });
    if (o.status !== 'COMPLETED') {
      if (pu0.amount?.value !== money2(a.total)) await paypalUpdate(orderId, { state: shipAddr.admin_area_1, country: shipAddr.country_code, optionId });
      o = await pp.capture(orderId);
    }
    const pu = o.purchase_units?.[0] || {}, cap = pu.payments?.captures?.[0] || {};
    if (!['COMPLETED', 'PENDING'].includes(cap.status)) throw new Error('PayPal didn’t approve the payment. Try again or pay by card.');
    const again = db.prepare('SELECT * FROM orders WHERE stripe_session = ?').get(key); if (again) return again;
    const items = JSON.parse(co.cart), meta = JSON.parse(co.meta || '{}');
    const payer = o.payer || {}, nm = [payer.name?.given_name, payer.name?.surname].filter(Boolean).join(' ');
    const sa = pu.shipping?.address || shipAddr, sName = pu.shipping?.name?.full_name || nm;
    const paid = cap.status === 'COMPLETED';
    const id = nextId();
    const ord = { id, created: now(), status: !paid ? 'Awaiting Payment' : a.pickup ? 'Awaiting Pickup' : 'Awaiting Fulfillment', email: String(payer.email_address || '').toLowerCase(), name: nm || sName, phone: payer.phone?.phone_number?.national_number || '',
      ship: JSON.stringify(a.pickup ? {} : { name: sName, line1: sa.address_line_1 || '', line2: sa.address_line_2 || '', city: sa.admin_area_2 || '', state: sa.admin_area_1 || '', postal_code: sa.postal_code || '', country: sa.country_code || 'US' }),
      bill: JSON.stringify({ name: nm }), items: JSON.stringify(items.map(i => ({ pid: i.pid, vid: i.vid, name: i.name, sku: i.sku, options: i.options, qty: i.qty, unit: i.unit, line: i.line, img: i.img, url: i.url }))),
      subtotal: a.itemTotal, shipping: a.sel.amount, tax: a.tax, discount: 0, total: +(cap.amount?.value || a.total), shipping_method: a.pickup ? 'Local pickup' : a.sel.name,
      pickup: a.pickup ? 1 : 0, stripe_session: key, stripe_pi: cap.id || '', paid_at: paid ? now() : null, lookup: Math.random().toString(36).slice(2, 10),
      customer_id: meta.customerId || null, po: meta.po || '', dropship: meta.dropship ? 1 : 0, dealer: meta.dealer ? 1 : 0, payment: 'paypal', paid: paid ? 1 : 0, due_date: null };
    try { db.transaction(() => { insertOrder(ord); db.prepare('UPDATE checkouts SET order_id = ? WHERE session_id = ?').run(id, key); takeStock(items); setNeed(id, meta.needBy); })(); }
    catch (e) { if (/UNIQUE/.test(e.message)) return db.prepare('SELECT * FROM orders WHERE stripe_session = ?').get(key); throw e; }
    logEvent('Checkout', 'order', `Order #${id} ${paid ? 'paid' : 'pending'} by PayPal — $${ord.total.toFixed(2)} from ${ord.name} <${ord.email}>${ord.po ? ' PO ' + ord.po : ''}`);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    rememberAddress(order);
    if (paid) notifyPaid(order);
    return order;
  }

  function trackUrl(o) { return `${cfg.publicUrl}/order-status?o=${o.id}&k=${o.lookup}`; }
  function notifyPaid(o) {
    const st = store();
    const extra = [o.po ? `PO ${o.po}` : '', o.payment === 'terms' ? `On account — invoice due ${o.due_date}` : ''].filter(Boolean).join(' · ');
    const acct = `${cfg.publicUrl}/account#orders`;
    mail.send(o.email, `Order #${o.id} confirmed${o.po ? ' (PO ' + o.po + ')' : ''} — ${st.name}`, `Thanks for your order! Order #${o.id}, total $${o.total.toFixed(2)}. Track it: ${trackUrl(o)}`,
      emailHtml({ title: `Thanks — order #${o.id} is in!`, intro: (extra ? `<b>${extra}</b><br><br>` : '') + (o.review === 'pending' ? 'We have your PO. Ballistic reviews orders on account before they are packed, and you’ll get another email when it ships or is ready.' : o.pickup ? 'We’re pulling your parts now. We’ll email you as soon as your order is ready to pick up at our Tucson shop.' : 'We’re getting your parts ready. You’ll get another email with tracking as soon as it ships.'),
        order: o, button: { label: 'View order status', url: trackUrl(o) }, phone: st.phone, logo: abs(st.logo),
        footer: `Track all your orders, reorder, start a return and keep your garage in <a href="${acct}">your account</a> — sign in with this email, no password needed.` }));
    mail.staff(`New ${o.dealer ? 'DEALER ' : ''}web order #${o.id} — $${o.total.toFixed(2)} (${o.pickup ? 'PICKUP' : o.shipping_method})${o.payment === 'terms' ? ' ON TERMS' : ''}${o.dropship ? ' DROP-SHIP' : ''}${o.po ? ' PO ' + o.po : ''}`,
      `${o.name} <${o.email}> ${o.phone}\n\n${JSON.parse(o.items).map(i => `${i.qty} x ${i.sku} ${i.name}${i.options?.length ? ' (' + i.options.map(x => x.name + ': ' + x.value).join(', ') + ')' : ''}`).join('\n')}\n\nTotal $${o.total.toFixed(2)}\n${cfg.publicUrl}/admin#order/${o.id}`);
  }
  function notifyShipped(o) {
    const st = store(), link = o.carrier && TRACK[o.carrier] && o.tracking ? TRACK[o.carrier](o.tracking) : trackUrl(o);
    return mail.send(o.email, `Order #${o.id} has shipped`, `Your order #${o.id} shipped via ${CARRIERS[o.carrier] || o.carrier}. Tracking: ${o.tracking}\n${link}`,
      emailHtml({ title: `Order #${o.id} is on its way`, intro: `Shipped via <b>${CARRIERS[o.carrier] || o.carrier || 'carrier'}</b>${o.tracking ? `, tracking number <b>${o.tracking}</b>` : ''}.`, order: o, button: { label: 'Track package', url: link }, phone: st.phone, logo: abs(st.logo) }));
  }
  const escM = v => String(v ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function notifyDeclined(o, reason) {
    const st = store(), why = String(reason || '').trim().slice(0, 400);
    return mail.send(o.email, `Order #${o.id}${o.po ? ' (PO ' + o.po + ')' : ''} was not accepted`, `We could not accept order #${o.id} on account.${why ? ' ' + why : ''} Call us at ${st.phone}.`,
      emailHtml({ title: `Order #${o.id} was not accepted`, intro: `We could not accept this order on account, so nothing will ship and nothing is owed.${why ? `<br><br><b>${escM(why)}</b>` : ''}<br><br>Questions? Call us at ${st.phone}.`, order: o, phone: st.phone, logo: abs(st.logo) }));
  }
  function notifyReady(o) {
    const st = store();
    return mail.send(o.email, `Order #${o.id} is ready for pickup`, `Your order #${o.id} is ready at 2010 W. McMillan St, Tucson AZ 85705.`,
      emailHtml({ title: `Order #${o.id} is ready for pickup`, intro: `Come by <b>2010 W. McMillan St, Tucson, AZ 85705</b>${st.hours ? ` (${st.hours})` : ''}. Bring your order number.`, order: o, phone: st.phone, logo: abs(st.logo) }));
  }

  // Catch payments whose customer closed the tab before returning (webhook may not be set up).
  async function sweep() {
    if (!pay) return;
    try {
      const since = Math.floor(Date.now() / 1000) - 2 * 86400;
      const done = await pay.completedSince(since);
      for (const s of done) if (s.metadata?.store === 'ballistic-fabrication') await finalize(s.id, 'background check').catch(e => console.error('finalize', s.id, e.message));
      setJSON('last_sweep', { at: Date.now(), ok: true });
    } catch (e) { setJSON('last_sweep', { at: Date.now(), error: e.message }); }
  }

  const once = (kind, ref) => { try { db.prepare('INSERT INTO mail_log (kind, ref, sent) VALUES (?, ?, ?)').run(kind, String(ref), now()); return true; } catch { return false; } };

  // Ask for a review a while after the parts arrive (reviews matter most on higher-priced parts).
  async function reviewRequests() {
    const st = getJSON('store_settings', {}) || {};
    if (st.reviewRequests === false) return;
    const days = +st.reviewRequestDays || 10, before = new Date(Date.now() - days * 864e5).toISOString(), after = new Date(Date.now() - (days + 20) * 864e5).toISOString();
    const rows = db.prepare(`SELECT * FROM orders WHERE source = 'web' AND dealer = 0 AND status IN ('Shipped', 'Completed') AND COALESCE(shipped_at, paid_at) <= ? AND COALESCE(shipped_at, paid_at) >= ?`).all(before, after);
    for (const o of rows) {
      if (!once('review', o.id)) continue;
      const items = JSON.parse(o.items || '[]'), S = store();
      const links = items.map(i => `<li style="margin:6px 0"><a href="${cfg.publicUrl}${i.url}#reviews" style="color:#B8141D;font-weight:bold">${i.name}</a></li>`).join('');
      await mail.send(o.email, `How are your Ballistic parts holding up?`, `Hi ${o.name.split(' ')[0] || ''}, how did order #${o.id} work out? A quick review helps other builders: ${items.map(i => cfg.publicUrl + i.url + '#reviews').join(' ')}`,
        emailHtml({ title: 'How are they holding up?', intro: `Your parts from order #${o.id} should be on the rig by now. A two-minute review helps other builders pick the right part — and tells us what to make better.<ul style="padding-left:18px">${links}</ul>`, phone: S.phone, logo: abs(S.logo),
          footer: 'Something not right? Reply to this email or call us and we’ll make it right.' }));
      logEvent('Store', 'email', `Review request sent for order #${o.id}`);
    }
  }

  // One reminder for a checkout that was started (email entered) but not paid.
  async function cartReminders() {
    const st = getJSON('store_settings', {}) || {};
    if (!pay || st.cartReminders === false) return;
    const expired = await pay.listSince('expired', Math.floor(Date.now() / 1000) - 2 * 86400).catch(() => []);
    for (const s of expired) {
      if (s.metadata?.store !== 'ballistic-fabrication') continue;
      const email = (s.customer_details?.email || s.customer_email || '').toLowerCase();
      if (!email) continue;
      const co = db.prepare('SELECT * FROM checkouts WHERE session_id = ?').get(s.id);
      if (!co || co.order_id) continue;
      if (db.prepare('SELECT 1 FROM orders WHERE email = ? AND created >= ?').get(email, co.created)) continue; // bought anyway
      if (!once('cart', email + ':' + co.created.slice(0, 10))) continue;
      const items = JSON.parse(co.cart), S = store(), url = `${cfg.publicUrl}/cart?restore=${encodeURIComponent(s.id)}`;
      await mail.send(email, 'Your Ballistic cart is saved', `You left parts in your cart: ${items.map(i => i.qty + ' x ' + i.name).join(', ')}. Pick up where you left off: ${url}`,
        emailHtml({ title: 'Your parts are still in your cart', intro: `${items.map(i => `${i.qty} × ${i.name}`).join('<br>')}<br><br>Questions about fitment? Call us at ${S.phone} — we build with these parts every day.`, button: { label: 'Finish checking out', url }, phone: S.phone, logo: abs(S.logo),
          footer: 'You’re getting this one-time reminder because you started a checkout on our site.' }));
      logEvent('Store', 'email', `Cart reminder sent to ${email}`);
    }
  }
  async function jobs() { await reviewRequests().catch(e => console.error('review emails', e.message)); await cartReminders().catch(e => console.error('cart emails', e.message)); }

  return { createSession, finalize, sweep, jobs, notifyShipped, notifyReady, notifyDeclined, giveStock, trackUrl, placeOnTerms, paypalCreate, paypalUpdate, paypalCapture };
}
