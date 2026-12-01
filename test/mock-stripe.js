// Fake Stripe (Checkout Sessions + refunds + a fake Stripe.js) for local testing. Port 9996.
import express from 'express';
const app = express();
app.use(express.urlencoded({ extended: true }));
app.use((req, res, next) => { res.set('Access-Control-Allow-Origin', '*'); next(); });
const sessions = [], refunds = [];
app.post('/v1/checkout/sessions', (req, res) => {
  if (req.get('authorization') !== 'Bearer sk_test_mock') return res.status(401).json({ error: { message: 'Invalid API Key provided' } });
  const b = req.body;
  if (!b.return_url?.includes('{CHECKOUT_SESSION_ID}')) return res.status(400).json({ error: { message: 'return_url needs {CHECKOUT_SESSION_ID}' } });
  const sub = (b.line_items || []).reduce((t, li) => t + +li.price_data.unit_amount * +li.quantity, 0);
  const s = { id: 'cs_test_' + (sessions.length + 1), client_secret: 'cs_secret_' + (sessions.length + 1), status: 'open', payment_status: 'unpaid', created: Math.floor(Date.now() / 1000), metadata: b.metadata, params: b, amount_subtotal: sub };
  sessions.push(s); res.json(s);
});
app.get('/v1/checkout/sessions/:id', (req, res) => { const s = sessions.find(x => x.id === req.params.id); s ? res.json(s) : res.status(404).json({ error: { message: 'No such checkout.session' } }); });
app.get('/v1/checkout/sessions', (req, res) => res.json({ data: sessions.filter(s => s.status === req.query.status && s.created >= +req.query.created.gte), has_more: false }));
app.post('/v1/refunds', (req, res) => { refunds.push(req.body); res.json({ id: 're_' + refunds.length, status: 'succeeded' }); });
// Simulate paying, choosing the first (or ?opt=n) shipping option. Tax 8.7% when shipping to AZ / pickup.
app.post('/_pay/:id', (req, res) => {
  const s = sessions.find(x => x.id === req.params.id), opt = s.params.shipping_options[+req.query.opt || 0].shipping_rate_data;
  const ship = +opt.fixed_amount.amount, tax = Math.round((s.amount_subtotal) * 0.087);
  Object.assign(s, { status: 'complete', payment_status: 'paid', payment_intent: { id: 'pi_' + s.id }, customer_details: { name: 'Maria Lopez', email: 'maria@example.com', phone: '+15205550123', address: { line1: '12 Desert Rd', city: 'Tucson', state: 'AZ', postal_code: '85701', country: 'US' } },
    collected_information: s.params.shipping_address_collection ? { shipping_details: { name: 'Maria Lopez', address: { line1: '12 Desert Rd', city: 'Tucson', state: 'AZ', postal_code: '85701', country: 'US' } } } : null,
    shipping_cost: { amount_total: ship, shipping_rate: { display_name: opt.display_name } }, total_details: { amount_tax: tax, amount_shipping: ship, amount_discount: 0 }, amount_total: s.amount_subtotal + ship + tax });
  res.json({ ok: true, return_url: s.params.return_url.replace('{CHECKOUT_SESSION_ID}', s.id) });
});
app.get('/_log', (req, res) => res.json({ sessions: sessions.map(s => ({ id: s.id, status: s.status, params: s.params })), refunds }));
app.get('/stripe.js', (req, res) => res.type('js').send(`window.Stripe = pk => ({ initEmbeddedCheckout: async ({ fetchClientSecret }) => { const cs = await fetchClientSecret(); const id = cs.replace('cs_secret_', 'cs_test_');
  return { mount(sel) { const el = typeof sel === 'string' ? document.querySelector(sel) : sel; el.innerHTML = '<div style="padding:30px;font:15px system-ui"><p><b>Stripe payment form (test stand-in)</b></p><p>Card details, address and shipping speed are entered here on the real site.</p><button id="mockPay" style="background:#635bff;color:#fff;border:0;padding:12px 20px;border-radius:6px;font-weight:600">Pay</button></div>';
    el.querySelector('#mockPay').onclick = async () => { const r = await fetch('http://localhost:9996/_pay/' + id, { method: 'POST' }).then(r => r.json()); location.href = r.return_url; }; }, destroy() {} }; } });`));
app.listen(9996, () => console.log('mock Stripe on 9996'));
