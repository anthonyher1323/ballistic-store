// Live UPS rates, asked from ShipStation the same way Ballistic HQ does (HQ: shiplabel.js). In ShipStation, UPS runs on the
// shop's Unishippers account, so the quote is the shop's own UPS rate. Only reads: it asks for prices, it never buys a label.
// Needs SHIPSTATION_API_KEY and SHIPSTATION_API_SECRET (the same two values HQ uses). Without them, or when a quote fails,
// `quote` returns null and the store falls back to its own weight table.
export function shipRates({ key = '', secret = '', base = 'https://ssapi.shipstation.com', log = console.error } = {}) {
  key = String(key).trim(); secret = String(secret).trim();
  const on = !!(key && secret);
  const H = () => ({ Accept: 'application/json', 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(key + ':' + secret).toString('base64') });
  async function ss(method, p, body) {
    const r = await fetch(base + p, { method, headers: H(), body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(9000) });
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { raw: t }; }
    if (!r.ok) throw new Error('ShipStation ' + r.status + ': ' + String(j.ExceptionMessage || j.Message || j.message || t).slice(0, 160));
    return j;
  }
  const isUps = c => /^ups/i.test(c.code || '') || /\bUPS\b|unishippers/i.test(c.name || '');
  let carriersC = { t: 0, v: [] }, originC = { t: 0, v: '' };
  const carriers = async () => { if (carriersC.v.length && Date.now() - carriersC.t < 3600e3) return carriersC.v; carriersC = { t: Date.now(), v: (await ss('GET', '/carriers')).filter(isUps).map(c => ({ code: c.code, name: c.name })) }; return carriersC.v; };
  const origin = async () => { if (originC.v && Date.now() - originC.t < 3600e3) return originC.v; const w = await ss('GET', '/warehouses'); originC = { t: Date.now(), v: ((w.find(x => x.isDefault) || w[0] || {}).originAddress || {}).postalCode || '' }; return originC.v; };
  const cache = new Map(); // same ZIP and weight within 10 minutes: one question to ShipStation
  let last = { at: null, ok: null, error: '' };

  // UPS services and prices for one box of `weightLb` to an address. null = no live quote (caller uses the weight table).
  async function quote({ postal_code, state = '', city = '', country = 'US', residential = true, weightLb }) {
    const zip = String(postal_code || '').trim().slice(0, 10), lb = Math.ceil(Math.max(0.1, +weightLb || 0) * 10) / 10;
    if (!on || !/^\d{5}(-\d{4})?$/.test(zip) || !(+weightLb > 0) || lb > 150) return null; // UPS takes one box up to 150 lb
    const k = [zip, String(state).toUpperCase().slice(0, 2), residential ? 'r' : 'c', lb].join('|'), hit = cache.get(k);
    if (hit && Date.now() - hit.t < 600e3) return hit.v;
    try {
      const from = await origin(), out = [];
      if (!from) throw new Error('No ship-from ZIP in ShipStation');
      for (const c of await carriers()) {
        const r = await ss('POST', '/shipments/getrates', { carrierCode: c.code, fromPostalCode: from, toState: String(state).toUpperCase().slice(0, 2) || undefined, toCountry: country || 'US', toPostalCode: zip.slice(0, 5), toCity: city || undefined,
          weight: { value: Math.round(lb * 16), units: 'ounces' }, confirmation: 'none', residential: !!residential });
        for (const x of r || []) { const amt = Math.round(((+x.shipmentCost || 0) + (+x.otherCost || 0)) * 100) / 100; if (amt > 0 && x.serviceCode) out.push({ id: 'ups:' + x.serviceCode, name: String(x.serviceName || x.serviceCode).replace(/[®™]/g, '').trim(), amount: amt }); }
      }
      const seen = new Set(), v = out.sort((a, b) => a.amount - b.amount).filter(o => !seen.has(o.id) && seen.add(o.id)).slice(0, 8);
      last = { at: new Date().toISOString(), ok: v.length > 0, error: v.length ? '' : 'No UPS service came back' };
      if (!v.length) return null;
      if (cache.size > 500) cache.clear();
      cache.set(k, { t: Date.now(), v }); return v;
    } catch (e) { last = { at: new Date().toISOString(), ok: false, error: String(e.message).slice(0, 160) }; log('UPS rates: ' + e.message); return null; }
  }
  return { on, quote, status: () => ({ connected: on, last }) };
}
