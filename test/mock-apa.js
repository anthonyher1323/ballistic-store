// Fake APA Catapult YMM service (port 9997) shaped like ballistic-ymm.apacatapult.com.
import express from 'express';
const app = express();
app.use(express.text({ type: '*/*' }));
const rows = [];
const add = (pid, sku, years, make, model, subs, pt, notes = '') => { for (const y of years) for (const s of subs) rows.push({ pid, sku, f: { field_6: String(y), field_7: make, field_8: model, field_30: s, field_28: 'All', field_29: 'All', field_20: 'All', field_19: 'All', field_33: pt, notes } }); };
const yrs = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
add(117, 'ADS-BS25', yrs(2018, 2024), 'Jeep', 'Wrangler', ['Rubicon', 'Sport', 'Unlimited_Rubicon'], 'Suspension_Bump_Stop_Mounting_Kit', 'Fits_Vehicles_With_2-3_(in)_Lift');
add(117, 'ADS-BS25', yrs(2020, 2024), 'Jeep', 'Gladiator', ['All'], 'Suspension_Bump_Stop_Mounting_Kit');
add(106, 'CS-DATB-14-REAR', yrs(2014, 2025), 'Ram', '2500', ['All'], 'Suspension_Trailing_Arm_Panhard_Rod_Kit', 'Rear');
add(105, 'BF-ACB', yrs(2007, 2018), 'Jeep', 'Wrangler', ['All'], 'Suspension_Kit');
add(999, 'GONE', [2020], 'Toyota', 'Tacoma', ['All'], 'Suspension_Kit');
const body = req => { try { return JSON.parse(req.body || '{}'); } catch { return {}; } };
const uniq = a => [...new Set(a)].sort();
app.post('/apa_ymmwidget_getfield', (req, res) => {
  const b = body(req), c = b.condition || {};
  const m = rows.filter(r => Object.entries(c).every(([k, v]) => r.f[k] === v)).map(r => r.f[b.field]);
  res.json({ result: uniq(m).map(val => ({ val })) });
});
app.post('/apa_catalogue_fitment_webcategory', (req, res) => {
  const v = body(req).ymmval || {};
  const pids = uniq(rows.filter(r => Object.entries(v).every(([k, x]) => r.f[k] === x)).map(r => r.pid));
  res.json({ result: pids.map(pid => ({ productid: String(pid), productsku: rows.find(r => r.pid === pid).sku, page_title: 'x', fitment: rows.filter(r => r.pid === pid).map(r => r.f) })), result_count: pids.length });
});
app.listen(9997, () => console.log('mock APA on 9997'));
