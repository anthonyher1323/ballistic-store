// Axle builder: the shopper picks an axle and sees which parts go where on it.
// Nothing here invents fitment. A part is shown for an axle only because the catalog files it under that
// axle's own category (e.g. "Dana 60 Specific"). Where it sits on the drawing comes from the part's own name
// and the names of its other categories. Parts that match no spot are still listed, under "More for this axle".
import { slugify } from './fitment.js';

// A part goes to the spot whose words come first in its name ("Rear Differential Cover with truss ring" is a cover,
// "Front Truss / Ram Mount / Diff Cover" is a truss). When two spots match at the same place, the earlier one here wins.
export const ZONES = [
  { key: 'truss', label: 'Truss', re: /truss/i },
  { key: 'shave', label: 'Shave kit', re: /\bshave/i },
  { key: 'cover', label: 'Diff cover', re: /\bcovers?\b|diff(erential)? ?guard/i },
  { key: 'steer', label: 'Steering & knuckles', re: /steer|knuckle|tie[ -]?rod|drag[ -]?link|king[ -]?pin(?=\s+(kit|bushings?|spring|cap|bearings?|seals?)\b)|springless/i }, // "Kingpin Dana 60" and "Kingpin axles" name the axle type, not the part,
  { key: 'brake', label: 'Brakes', re: /brake|caliper|rotor/i },
  { key: 'hub', label: 'Hubs & spindles', re: /\bhubs?\b|spindle|wheel bearing|\bstuds?\b|lockout|drive flange/i },
  { key: 'pinion', label: 'Pinion & yoke', re: /pinion (guard|skid)|\byokes?\b|\bskid/i },
  { key: 'mount', label: 'Link & shock mounts', re: /bracket|\bmounts?\b|\btabs?\b|coil[ -]?overs?|coil spring|\bsprings?\b|shock|bucket|perch|tower|tra(c|ck) ?bar|panhard|\blinks?\b|radius|wishbone|sway|bump|clasp/i },
  { key: 'gears', label: 'Gears & internals', re: /\bring\b|pinion|\bgears?\b|locker|spool|\bshafts?\b|replacement axle|axle (shaft|delete)|\bseals?\b|bearing|install kit|overhaul|rebuild|u-?joint|carrier|\bshims?\b|clutch/i }
];
export const OTHER = { key: 'other', label: 'More for this axle' };

// Where each spot's marker sits on the drawing, in percent of its width and height: [x, y, label side].
// "front" is a steering axle seen from the front (offset differential, knuckles); "rear" has a centered differential.
export const SPOTS = {
  front: { steer: [17, 15.7, 'up'], truss: [35.6, 33.1, 'up'], gears: [58, 16.6, 'up'], pinion: [75.3, 22.9, 'up'], brake: [91.2, 17.1, 'up'], cover: [63.8, 46.3, 'down'], shave: [63.8, 78.6, 'down'], hub: [93.1, 62.9, 'down'], mount: [25.5, 65.7, 'down'] },
  rear: { truss: [28.2, 33.1, 'up'], gears: [44.1, 16.6, 'up'], pinion: [61.5, 22.9, 'up'], brake: [89.4, 17.1, 'up'], cover: [50, 46.3, 'down'], shave: [50, 78.6, 'down'], hub: [92.2, 62.9, 'down'], mount: [23.4, 65.7, 'down'] }
};
// Which drawing an axle gets. An axle the shop sells front and rear parts for gets the front drawing, because
// it shows every spot. A platform that is a vehicle, not an axle (Jeep), gets no drawing, only the parts by spot.
const viewOf = name => /14 ?bolt|10\.25|10\.5|sterling|9 ?inch|ford 9|8\.8|rear/i.test(name) ? 'rear' : /dana|rockwell|toyota|axle|\bd\d\d\b|kingpin/i.test(name) ? 'front' : 'none';

// A brand's own name must not decide the spot ("Yukon Gear" is not a gear).
const BRAND_WORDS = /yukon gear( & axle)?|usa standard( gear)?|g2 axle( & gear)?|motive gear|nitro gear( & axle)?/ig;
export function zoneOf(text) {
  const t = String(text || '').replace(BRAND_WORDS, ' ');
  let best = null, at = Infinity;
  for (const z of ZONES) { const m = z.re.exec(t); if (m && m.index < at) { best = z; at = m.index; } }
  return (best || OTHER).key;
}
// Front or rear, read from the part's own name. A part that says neither (or both) goes on either end.
export const endOf = name => { const f = /\bfront\b/i.test(name), b = /\brear\b/i.test(name); return f && !b ? 'front' : b && !f ? 'rear' : 'both'; };
// How the shop's own part names spell an axle: "Dana 60" is also "D60", "14 Bolt" is also "14B".
const nameRe = axle => { const m = axle.match(/^dana ?(\d+)$/i); if (m) return new RegExp(`\\b(dana ?${m[1]}|d${m[1]})\\b`, 'i'); if (/^14 ?bolt$/i.test(axle)) return /\b14[- ]?bolt\b|\b14b\b/i; return new RegExp(`\\b${axle.replace(/[^a-z0-9 ]/gi, '').replace(/ /g, '[- ]?')}\\b`, 'i'); };

// Which axle or truck a part is for, read from its own name. Used to put parts for the same axle first in
// "Goes with this" and "Built together", and to keep parts for a different axle out when there are enough others.
export const FAMILIES = [
  ['dana 60', /\b(dana|d)[ -]?60\b|super ?duty|\bf-?250\b|\bf-?350\b/i], ['dana 44', /\b(dana|d)[ -]?44\b/i], ['dana 30', /\b(dana|d)[ -]?30\b/i],
  ['dana 70/80', /\b(dana|d)[ -]?(70|80)\b/i], ['14 bolt', /\b14[ -]?bolt\b/i], ['10 bolt', /\b10[ -]?bolt\b/i], ['12 bolt', /\b12[ -]?bolt\b/i],
  ['sterling', /sterling/i], ['ford 9', /\bford 9\b|\b9[ -]?inch (rear|axle|housing|diff)/i], ['ford 8.8', /\b8\.8\b/i], ['toyota', /toyota|tacoma|4runner|land ?cruiser|\bfj\b/i],
  ['nissan', /nissan|\bc200\b|titan|frontier|xterra/i], ['rockwell', /rockwell/i], ['jeep', /\bjeep\b|wrangler|cherokee|\b(jk|jl|jt|tj|xj|yj|cj|zj|wj|mj)\b/i],
  ['aam', /\baam\b/i], ['gm', /\b(gm|chevy|chevrolet|gmc|silverado|sierra|duramax)\b/i], ['ram truck', /\bdodge\b|cummins|\bram ?(1500|2500|3500)\b/i]];
export const famOf = name => FAMILIES.filter(([, re]) => re.test(name || '')).map(f => f[0]);
// 2 = names the same axle or truck, 1 = names none (fits anything), 0 = names only a different one
export function famScore(mine, name) { const f = famOf(name); return !mine.length || !f.length ? 1 : f.some(x => mine.includes(x)) ? 2 : 0; }
export function rankForProduct(prod, list, keep = 4) {
  const mine = famOf(prod.name); if (!mine.length) return list;
  const scored = list.map((p, i) => ({ p, i, s: famScore(mine, p.name) })).sort((a, b) => b.s - a.s || a.i - b.i);
  const good = scored.filter(x => x.s > 0);
  return (good.length >= keep ? good : scored).map(x => x.p);
}

export function axleBuilder({ db, cat, catMap, descendants, catCount, settings }) {
  const clean = n => n.replace(/\s*specific$/i, '').trim();
  function axles() {
    const root = [...catMap().values()].find(c => /platform|vehicle specific/i.test(c.name));
    const cfg = settings().axleBuilder || {};
    return (root ? root.children : []).map(c => {
      const name = clean(c.name), slug = slugify(name), o = cfg[slug] || {};
      return { id: c.id, name, slug, url: `/axle-builder/${slug}/`, catUrl: c.url, count: catCount(c.id), view: o.view || viewOf(name), photo: o.photo || '', spots: o.spots || null };
    }).filter(a => a.count);
  }
  // Every visible part for the axle, sorted into spots. A part belongs to the axle when the catalog files it under
  // the axle's category, or when it is one of the shop's own parts and its name names the axle ("Universal Dana 60
  // Front Differential Cover" is a Dana 60 part even if nobody ticked the Dana 60 category). In-stock parts lead.
  function build(axle, end = '') {
    const ids = descendants(axle.id);
    const rows = db.prepare(`SELECT DISTINCT p.* FROM products p JOIN product_categories pc ON pc.product_id = p.id
      WHERE p.is_visible = 1 AND pc.category_id IN (${ids.join(',')}) ORDER BY p.is_featured DESC, p.total_sold DESC, p.name`).all();
    const have = new Set(rows.map(p => p.id));
    let byName = 0;
    if (axle.view !== 'none') {
      const re = nameRe(axle.name);
      for (const p of db.prepare(`SELECT p.* FROM products p JOIN brands b ON b.id = p.brand_id WHERE p.is_visible = 1 AND b.name LIKE 'Ballistic%' ORDER BY p.is_featured DESC, p.total_sold DESC, p.name`).all())
        if (!have.has(p.id) && re.test(p.name)) { rows.push(p); have.add(p.id); byName++; }
    }
    const platformIds = new Set((() => { const root = [...catMap().values()].find(c => /platform|vehicle specific/i.test(c.name)); return root ? descendants(root.id) : []; })());
    const ends = { front: 0, rear: 0, both: 0 }, by = new Map();
    for (const p of rows) {
      const e = endOf(p.name); ends[e]++;
      if (end && e !== 'both' && e !== end) continue;
      let key = zoneOf(p.name);
      if (key === 'other') { // the name says nothing: try the part's other categories ("Axle Trusses", "Disk Brake Brackets" …)
        const names = cat.q.cats.all(p.id).filter(c => !platformIds.has(c.id)).map(c => c.name).join(' | ');
        key = zoneOf(names);
      }
      if (!by.has(key)) by.set(key, []);
      by.get(key).push({ ...cat.summary(p), end: e });
    }
    const view = end || axle.view;
    const zones = [...ZONES, OTHER].filter(z => by.has(z.key)).map(z => {
      const items = by.get(z.key).sort((a, b) => (b.inStock ? 1 : 0) - (a.inStock ? 1 : 0));
      const spot = (axle.spots && axle.spots[z.key]) || (SPOTS[view] || {})[z.key] || null;
      return { key: z.key, label: z.label, items, spot };
    });
    return { zones, total: rows.length, shown: [...by.values()].reduce((n, l) => n + l.length, 0), byName, ends, view, hasEnds: axle.view !== 'none' && ends.front > 0 && ends.rear > 0 };
  }
  return { axles, build };
}
