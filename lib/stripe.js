// Minimal Stripe client (no SDK): embedded Checkout Sessions, session lookup, webhook signature check.
import crypto from 'node:crypto';

// Stripe takes form-encoded nested params: line_items[0][price_data][currency]=usd
function encode(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((item, i) => (typeof item === 'object' ? encode(item, `${key}[${i}]`, out) : out.append(`${key}[${i}]`, String(item))));
    else if (typeof v === 'object') encode(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

export function stripe({ secretKey, apiBase = 'https://api.stripe.com' }) {
  async function call(method, path, params) {
    const res = await fetch(apiBase + path, {
      method,
      headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params ? encode(params) : undefined
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Stripe: ${d.error?.message || res.status}`);
    return d;
  }
  return {
    // Newer Stripe API versions call this mode 'embedded_page'; older accounts use 'embedded'.
    async createEmbeddedSession(params) {
      try { return await call('POST', '/v1/checkout/sessions', { ...params, ui_mode: 'embedded_page' }); }
      catch (e) {
        if (/ui_mode/i.test(e.message)) return call('POST', '/v1/checkout/sessions', { ...params, ui_mode: 'embedded' });
        throw e;
      }
    },
    session: id => call("GET", `/v1/checkout/sessions/${encodeURIComponent(id)}?expand[]=shipping_cost.shipping_rate&expand[]=payment_intent`),
    refund: (pi, amount) => call("POST", "/v1/refunds", { payment_intent: pi, amount }),
    async listSince(status, unixSeconds) {
      const out = [];
      let after = null;
      for (let page = 0; page < 20; page++) {
        const q = new URLSearchParams({ limit: '100', status, 'created[gte]': String(unixSeconds) });
        if (after) q.set('starting_after', after);
        const d = await call('GET', `/v1/checkout/sessions?${q}`);
        out.push(...d.data);
        if (!d.has_more || !d.data.length) break;
        after = d.data[d.data.length - 1].id;
      }
      return out;
    },
    async completedSince(unixSeconds) {
      const out = [];
      let after = null;
      for (let page = 0; page < 20; page++) {
        const q = new URLSearchParams({ limit: '100', status: 'complete', 'created[gte]': String(unixSeconds) });
        if (after) q.set('starting_after', after);
        const d = await call('GET', `/v1/checkout/sessions?${q}`);
        out.push(...d.data);
        if (!d.has_more || !d.data.length) break;
        after = d.data[d.data.length - 1].id;
      }
      return out;
    }
  };
}

// Verify the Stripe-Signature header on a webhook (t=timestamp, v1=HMAC-SHA256 of "t.body").
export function verifyStripeSignature(rawBody, header, secret, toleranceSec = 300) {
  if (!header || !secret || !rawBody) return false;
  const parts = Object.fromEntries(header.split(',').map(p => p.split('=')).filter(p => p.length === 2).map(([k, v]) => [k.trim(), v]));
  const sigs = header.split(',').filter(p => p.trim().startsWith('v1=')).map(p => p.trim().slice(3));
  const t = +parts.t;
  if (!t || Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
  return sigs.some(s => s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
}
