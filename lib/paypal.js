// PayPal Checkout (Orders v2). Customers pay with PayPal, Pay Later or Venmo; money lands in Ballistic's PayPal account.
// Needs PAYPAL_CLIENT_ID + PAYPAL_SECRET (PayPal Developer → Apps & Credentials). PAYPAL_ENV=sandbox for testing.
export function paypal({ clientId, secret, env = 'live', apiBase }) {
  const base = apiBase || (env === 'sandbox' ? 'https://api-m.sandbox.paypal.com' : 'https://api-m.paypal.com');
  let tok = null, tokExp = 0;
  async function token() {
    if (tok && Date.now() < tokExp) return tok;
    const r = await fetch(base + '/v1/oauth2/token', { method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(clientId + ':' + secret).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('PayPal sign-in failed: ' + (j.error_description || r.status));
    tok = j.access_token; tokExp = Date.now() + Math.max(60, (j.expires_in || 3000) - 120) * 1000;
    return tok;
  }
  async function call(method, path, body, extra = {}) {
    const r = await fetch(base + path, { method, headers: { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json', Prefer: 'return=representation', ...extra }, body: body ? JSON.stringify(body) : undefined });
    const txt = await r.text(); let j = {}; try { j = txt ? JSON.parse(txt) : {}; } catch {}
    if (!r.ok) { const d = j.details?.[0]; const e = new Error('PayPal: ' + (d ? `${d.issue}${d.description ? ' — ' + d.description : ''}` : j.message || r.status)); e.issue = d?.issue; throw e; }
    return j;
  }
  return {
    createOrder: (body, requestId) => call('POST', '/v2/checkout/orders', body, requestId ? { 'PayPal-Request-Id': requestId } : {}),
    getOrder: id => call('GET', '/v2/checkout/orders/' + encodeURIComponent(id)),
    patchOrder: (id, ops) => call('PATCH', '/v2/checkout/orders/' + encodeURIComponent(id), ops),
    capture: id => call('POST', '/v2/checkout/orders/' + encodeURIComponent(id) + '/capture', {}, { 'PayPal-Request-Id': 'cap-' + id }),
    refund: (captureId, amount) => call('POST', '/v2/payments/captures/' + encodeURIComponent(captureId) + '/refund', amount ? { amount: { value: amount.toFixed(2), currency_code: 'USD' } } : {})
  };
}
