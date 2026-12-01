// Checkout (Stripe embedded payment form) → paid order → stock taken → emails.
import { emailHtml } from './mail.js';

export const STATUSES = ['Awaiting Payment', 'Awaiting Fulfillment', 'Awaiting Pickup', 'Ready for Pickup', 'Partially Shipped', 'Shipped', 'Completed', 'Cancelled', 'Refunded'];
export const CARRIERS = { ups: 'UPS', usps: 'USPS', fedex: 'FedEx', dhl: 'DHL', freight: 'Freight', other: 'Other' };
export const TRACK = { ups: n => `https://www.ups.com/track?tracknum=${n}`, usps: n => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`, fedex: n => `https://www.fedex.com/fedextrack/?trknbr=${n}`, dhl: n => `https://www.dhl.com/us-en/home/tracking.html?tracking-id=${n}` };

export function orders({ db, cfg, cat, pay, mail, getJSON, setJSON, logEvent }) {
  const cents = v => Math.round(v * 100);
  const now = () => new Date().toISOString();
  const abs = u => (!u ? '' : /^https?:/.test(u) ? u : (cfg.publicUrl || '') + u);
  const store = () => ({ name: 'Ballistic Fabrication', phone: '(520) 888-4441', logo: '/s/logo-96.png', ...getJSON('store_settings', {}) });

  async function createSession({ lines, pickup, email, ctx = null, customer = null, po = '', dropship = false }) {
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
      JSON.stringify({ customerId: customer?.id || null, po: String(po || '').slice(0, 60), dropship: !!dropship, dealer: !!ctx }));
    return { clientSecret: s.client_secret, id: s.id };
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
  function takeStock(items) {
        for (const i of items) { // take stock
          const p = cat.q.product.get(i.pid); if (!p) continue;
          if (p.inventory_tracking === 'product') db.prepare('UPDATE products SET inventory_level = inventory_level - ?, total_sold = total_sold + ? WHERE id = ?').run(i.qty, i.qty, p.id);
          else { db.prepare('UPDATE products SET total_sold = total_sold + ? WHERE id = ?').run(i.qty, p.id); if (p.inventory_tracking === 'variant' && i.vid) db.prepare('UPDATE variants SET inventory_level = inventory_level - ? WHERE id = ?').run(i.qty, i.vid); }
        }
  }

  // Dealer order on account (net terms): no card, invoice due in N days.
  function placeOnTerms({ lines, ctx, customer, pickup, methodId, address, po, dropship, note }) {
    if (!ctx?.terms) throw new Error('This account isn’t set up for terms. Pay by card, or call us.');
    const cart = cat.priceCart(lines, ctx), ok = cart.items.filter(i => i.key && !i.blocked);
    if (!ok.length) throw new Error('Your cart is empty.');
    const bad = cart.items.filter(i => i.error && (i.blocked || !i.key)); if (bad.length) throw new Error(bad.map(b => b.error).join(' '));
    const opt = cart.shipping.find(s => (pickup ? s.pickup : s.id === methodId)) || (pickup ? null : cart.shipping.find(s => !s.pickup));
    if (!opt) throw new Error(pickup ? 'Pickup isn’t available.' : 'Choose a shipping method, or call us for freight.');
    const a = address || {};
    if (!opt.pickup && !(a.line1 && a.city && a.state && a.postal_code)) throw new Error('Enter the full ship-to address.');
    const st = getJSON('store_settings', {}) || {};
    const limit = customer.credit_limit || 0;
    const owed = db.prepare("SELECT COALESCE(SUM(total), 0) t FROM orders WHERE customer_id = ? AND payment = 'terms' AND paid = 0 AND status NOT IN ('Cancelled')").get(customer.id).t;
    const total = Math.round((cart.subtotal + opt.amount) * 100) / 100; // tax-exempt dealers; others are invoiced tax separately
    if (limit && owed + total > limit) throw new Error(`This order would go over your credit limit ($${limit.toFixed(2)}, $${owed.toFixed(2)} open). Pay by card or call us.`);
    const id = nextId(), due = new Date(Date.now() + ctx.terms * 864e5).toISOString().slice(0, 10);
    const o = { id, created: now(), status: opt.pickup ? 'Awaiting Pickup' : 'Awaiting Fulfillment', email: customer.email, name: customer.company || customer.name || a.name || '', phone: customer.phone || a.phone || '',
      ship: JSON.stringify(opt.pickup ? {} : { name: a.name || '', company: a.company || '', line1: a.line1, line2: a.line2 || '', city: a.city, state: a.state, postal_code: a.postal_code, country: a.country || 'US' }),
      bill: JSON.stringify({ name: customer.company || customer.name }), items: JSON.stringify(ok.map(i => ({ pid: i.pid, vid: i.vid, name: i.name, sku: i.sku, options: i.options, qty: i.qty, unit: i.unit, line: i.line, img: i.img, url: i.url }))),
      subtotal: cart.subtotal, shipping: opt.amount, tax: 0, discount: 0, total, shipping_method: opt.name, pickup: opt.pickup ? 1 : 0, stripe_session: 'terms-' + id, stripe_pi: '', paid_at: null,
      lookup: Math.random().toString(36).slice(2, 10), customer_id: customer.id, po: String(po || '').slice(0, 60), dropship: dropship ? 1 : 0, dealer: 1, payment: 'terms', paid: 0, due_date: due };
    db.transaction(() => { insertOrder(o); takeStock(ok); })();
    if (note) db.prepare('UPDATE orders SET customer_note = ? WHERE id = ?').run(String(note).slice(0, 2000), id);
    logEvent(customer.email, 'order', `Order #${id} on Net ${ctx.terms} terms — $${total.toFixed(2)} ${customer.company}${o.po ? ' PO ' + o.po : ''}`);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
    notifyPaid(order);
    return order;
  }

  function trackUrl(o) { return `${cfg.publicUrl}/order-status?o=${o.id}&k=${o.lookup}`; }
  function notifyPaid(o) {
    const st = store();
    const extra = [o.po ? `PO ${o.po}` : '', o.payment === 'terms' ? `On account — invoice due ${o.due_date}` : ''].filter(Boolean).join(' · ');
    const acct = `${cfg.publicUrl}/account#orders`;
    mail.send(o.email, `Order #${o.id} confirmed${o.po ? ' (PO ' + o.po + ')' : ''} — ${st.name}`, `Thanks for your order! Order #${o.id}, total $${o.total.toFixed(2)}. Track it: ${trackUrl(o)}`,
      emailHtml({ title: `Thanks — order #${o.id} is in!`, intro: (extra ? `<b>${extra}</b><br><br>` : '') + (o.pickup ? 'We’re pulling your parts now. We’ll email you as soon as your order is ready to pick up at our Tucson shop.' : 'We’re getting your parts ready. You’ll get another email with tracking as soon as it ships.'),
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

  return { createSession, finalize, sweep, jobs, notifyShipped, notifyReady, trackUrl, placeOnTerms };
}
