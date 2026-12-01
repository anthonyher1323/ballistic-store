// Vehicle fitment (Year / Make / Model / Sub Model …) — the data behind the "Shop by vehicle" widget, My Garage,
// vehicle landing pages and the "Fits your vehicle" check on product pages.
// Copied from the APA Catapult YMM service the BigCommerce store used, and editable here (CSV) afterwards.
export const FIELDS = { year: 'Year', make: 'Make', model: 'Model', submodel: 'Sub Model', drive: 'Drive Type', doors: 'Body Door', body: 'Body Type', engine: 'Engine' };
const tidy = v => String(v ?? '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
export const slugify = s => String(s).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function fitment(db) {
  const q = {
    years: db.prepare("SELECT DISTINCT f.year v FROM fitment f JOIN products p ON p.id = f.product_id AND p.is_visible = 1 ORDER BY f.year DESC"),
    makes: db.prepare("SELECT DISTINCT f.make v FROM fitment f JOIN products p ON p.id = f.product_id AND p.is_visible = 1 WHERE f.year = ? ORDER BY f.make"),
    models: db.prepare("SELECT DISTINCT f.model v FROM fitment f JOIN products p ON p.id = f.product_id AND p.is_visible = 1 WHERE f.year = ? AND f.make = ? ORDER BY f.model"),
    subs: db.prepare("SELECT DISTINCT f.submodel v FROM fitment f JOIN products p ON p.id = f.product_id AND p.is_visible = 1 WHERE f.year = ? AND f.make = ? AND f.model = ? AND f.submodel != 'All' ORDER BY f.submodel"),
    forProduct: db.prepare('SELECT * FROM fitment WHERE product_id = ? ORDER BY make, model, year DESC, submodel'),
    count: db.prepare('SELECT COUNT(*) n, COUNT(DISTINCT product_id) p FROM fitment')
  };
  const options = ({ year, make, model }) => {
    if (!year) return q.years.all().map(r => String(r.v));
    if (!make) return q.makes.all(+year).map(r => r.v);
    if (!model) return q.models.all(+year, make).map(r => r.v);
    return q.subs.all(+year, make, model).map(r => r.v);
  };
  // A vehicle is {year, make, model, submodel?}. A fitment row matches when each field is equal or "All".
  function where(v, alias = 'f') {
    const w = [`${alias}.year = ?`, `${alias}.make = ?`, `${alias}.model = ?`], a = [+v.year, v.make, v.model];
    if (v.submodel && v.submodel !== 'All') { w.push(`(${alias}.submodel = ? OR ${alias}.submodel = 'All')`); a.push(v.submodel); }
    return { sql: w.join(' AND '), args: a };
  }
  function productIds(v) {
    if (!valid(v)) return [];
    const { sql, args } = where(v);
    return db.prepare(`SELECT DISTINCT f.product_id id FROM fitment f JOIN products p ON p.id = f.product_id AND p.is_visible = 1 WHERE ${sql}`).all(...args).map(r => r.id);
  }
  function partTypes(v) {
    if (!valid(v)) return [];
    const { sql, args } = where(v);
    return db.prepare(`SELECT f.parttype t, COUNT(DISTINCT f.product_id) n FROM fitment f JOIN products p ON p.id = f.product_id AND p.is_visible = 1 WHERE ${sql} GROUP BY f.parttype ORDER BY n DESC`).all(...args);
  }
  // Does this product fit? → null (no fitment data: universal / fabrication part), {fits:true, notes}, or {fits:false}
  function check(pid, v) {
    const rows = q.forProduct.all(pid);
    if (!rows.length) return null;
    if (!valid(v)) return { fits: null, rows };
    const m = rows.filter(r => r.year === +v.year && r.make === v.make && r.model === v.model && (!v.submodel || v.submodel === 'All' || r.submodel === 'All' || r.submodel === v.submodel));
    return { fits: m.length > 0, notes: [...new Set(m.map(r => r.notes).filter(Boolean))], rows };
  }
  // Summarise rows into "2018–2024 Jeep Wrangler (Rubicon, Sport)" lines for the product page.
  function summarize(rows) {
    const g = new Map();
    for (const r of rows) {
      const k = [r.make, r.model, r.submodel, r.notes].join('|');
      if (!g.has(k)) g.set(k, { make: r.make, model: r.model, submodel: r.submodel, notes: r.notes, years: new Set() });
      g.get(k).years.add(r.year);
    }
    const ranges = ys => { const a = [...ys].sort((x, y) => x - y), out = []; for (const y of a) { const l = out[out.length - 1]; if (l && y === l[1] + 1) l[1] = y; else out.push([y, y]); } return out.map(([x, y]) => x === y ? String(x) : `${x}–${y}`).join(', '); };
    return [...g.values()].map(x => ({ years: ranges(x.years), make: x.make, model: x.model, submodel: x.submodel, notes: x.notes }))
      .sort((a, b) => (a.make + a.model).localeCompare(b.make + b.model) || b.years.localeCompare(a.years));
  }
  const valid = v => v && v.year && v.make && v.model;
  const label = v => [v.year, v.make, v.model, v.submodel && v.submodel !== 'All' ? v.submodel : ''].filter(Boolean).join(' ');
  const slug = v => slugify(label(v));
  function fromSlug(s) { // "2020-jeep-wrangler-rubicon" → vehicle
    const m = String(s).match(/^(\d{4})-(.+)$/); if (!m) return null;
    const year = +m[1];
    for (const make of q.makes.all(year).map(r => r.v)) {
      if (!m[2].startsWith(slugify(make) + '-')) continue;
      const rest = m[2].slice(slugify(make).length + 1);
      for (const model of q.models.all(year, make).map(r => r.v).sort((a, b) => b.length - a.length)) {
        const ms = slugify(model);
        if (rest === ms) return { year, make, model };
        if (rest.startsWith(ms + '-')) { const sub = q.subs.all(year, make, model).map(r => r.v).find(x => slugify(x) === rest.slice(ms.length + 1)); if (sub) return { year, make, model, submodel: sub }; }
      }
    }
    return null;
  }
  function replaceAll(rowsByProduct, source = 'apa') {
    const ins = db.prepare('INSERT INTO fitment (product_id, year, make, model, submodel, drive, doors, body, engine, parttype, notes, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    let n = 0;
    db.transaction(() => {
      db.prepare('DELETE FROM fitment WHERE source = ?').run(source);
      for (const [pid, rows] of rowsByProduct) for (const r of rows) {
        const year = +r.year; if (!year || !r.make || !r.model) continue;
        ins.run(pid, year, tidy(r.make), tidy(r.model), tidy(r.submodel) || 'All', tidy(r.drive) || 'All', tidy(r.doors) || 'All', tidy(r.body) || 'All', tidy(r.engine) || 'All', tidy(r.parttype), tidy(r.notes), source); n++;
      }
    })();
    return n;
  }
  return { options, productIds, partTypes, check, summarize, label, slug, fromSlug, valid, replaceAll, stats: () => q.count.get(), tidy };
}

// Copy fitment out of the APA Catapult YMM service (the widget on the BigCommerce store). No login needed:
// it walks every Year → Make → Model the widget offers and records each product's full fitment list.
export async function importFromApa({ db, base = 'https://ballistic-ymm.apacatapult.com/', log = console.log }) {
  const call = async (p, d) => {
    for (let t = 0; t < 4; t++) {
      try {
        const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: JSON.stringify(d) });
        if (r.ok) return await r.json();
      } catch { }
      await new Promise(r => setTimeout(r, 1000 * (t + 1)));
    }
    throw new Error('The vehicle-fitment service did not answer (' + p + ').');
  };
  const vals = r => (r.result || []).map(x => x.val ?? x.value).filter(v => v != null && String(v).trim());
  const years = vals(await call('apa_ymmwidget_getfield', { order: 1, field: 'field_6', field_sort: 'desc', condition: {} }));
  const combos = [];
  for (const y of years) for (const m of vals(await call('apa_ymmwidget_getfield', { order: 2, field: 'field_7', field_sort: 'asc', condition: { field_6: y } })))
    for (const mo of vals(await call('apa_ymmwidget_getfield', { order: 3, field: 'field_8', field_sort: 'asc', condition: { field_6: y, field_7: m } }))) combos.push([y, m, mo]);
  log(`Vehicle list: ${years.length} years, ${combos.length} year/make/model combinations`);
  const byProduct = new Map(); let i = 0, done = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (i < combos.length) {
      const [y, m, mo] = combos[i++];
      const r = await call('apa_catalogue_fitment_webcategory', { ymmval: { field_6: y, field_7: m, field_8: mo }, brand: '', tag: '', webcategory: '', customer: '' });
      for (const p of r.result || []) if (!byProduct.has(+p.productid)) byProduct.set(+p.productid, (p.fitment || []).map(f => ({ year: f.field_6, make: f.field_7, model: f.field_8, submodel: f.field_30, drive: f.field_28, doors: f.field_29, body: f.field_20, engine: f.field_19, parttype: f.field_33, notes: f.notes })));
      if (++done % 50 === 0) log(`  checked ${done} of ${combos.length} vehicles, ${byProduct.size} products so far`);
    }
  }));
  const known = new Set(db.prepare('SELECT id FROM products').all().map(r => r.id));
  const missing = [...byProduct.keys()].filter(id => !known.has(id));
  for (const id of missing) byProduct.delete(id);
  const n = fitment(db).replaceAll(byProduct, 'apa');
  log(`Fitment copied: ${n} vehicle rows for ${byProduct.size} products${missing.length ? ` (${missing.length} products not in the catalog were skipped)` : ''}`);
  return { rows: n, products: byProduct.size, vehicles: combos.length };
}
