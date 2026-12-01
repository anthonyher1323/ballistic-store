// Live stock from Ballistic HQ (the real inventory). BigCommerce quantities are placeholders (HQ sets them to 1000 every
// night so customers can always order), so for Ballistic-made parts the store shows HQ's numbers instead. Parts HQ builds
// stay orderable at 0 ("built to order"). Resale brands keep the quantities copied from BigCommerce.
export const OURS = /^(BJ|BJP|BRK|BRKP|BUS|BUSP|GVB|BF|DIF|DIFP|TRU|TB|RBK|HSA|HMS|TA|KIT|SWA|RE|SPA|STE|DOM|JAM|AXL|JEEP|JK|MISC|REID|SHAVE)[-\d_]/i;
const key = sku => String(sku || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '-');

export async function syncFromHq({ db, url, storeKey, log = () => {} }) {
  const r = await fetch(url.replace(/\/$/, '') + '/api/store/stock', { headers: { 'X-Store-Key': storeKey }, signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('HQ stock: ' + (j.error || r.status));
  const S = j.stock || {}; if (!Object.keys(S).length) throw new Error('HQ stock: empty list');
  const ballistic = new Set(db.prepare("SELECT id FROM brands WHERE name LIKE '%ballistic%'").all().map(b => b.id));
  const prods = db.prepare('SELECT id, sku, brand_id, inventory_tracking FROM products').all();
  const vars = db.prepare('SELECT id, sku FROM variants WHERE product_id = ?');
  const setP = db.prepare('UPDATE products SET inventory_tracking = ?, inventory_level = ?, made_to_order = 1, hq_at = ? WHERE id = ?');
  const setV = db.prepare('UPDATE variants SET inventory_level = ? WHERE id = ?');
  const at = j.at || new Date().toISOString(); let n = 0, zero = 0;
  db.transaction(() => {
    for (const p of prods) {
      const vs = vars.all(p.id), ours = ballistic.has(p.brand_id) || OURS.test(p.sku || '') || vs.some(v => OURS.test(v.sku || ''));
      if (!ours) continue;
      const hit = vs.filter(v => S[key(v.sku)]);
      if (vs.length > 1 && hit.length) { // options (thread, size…): each variant's own count
        for (const v of vs) setV.run(S[key(v.sku)] ? S[key(v.sku)].q : 0, v.id);
        setP.run('variant', hit.reduce((t, v) => t + S[key(v.sku)].q, 0), at, p.id); n++; if (!hit.some(v => S[key(v.sku)].q > 0)) zero++;
      } else if (S[key(p.sku)] || hit.length) {
        const q = (S[key(p.sku)] || S[key(hit[0].sku)]).q;
        setP.run('product', q, at, p.id); if (vs.length === 1) setV.run(q, vs[0].id); n++; if (!q) zero++;
      }
    }
  })();
  log(`HQ stock: ${n} Ballistic parts updated (${zero} built to order right now)`);
  return { n, zero, at };
}
