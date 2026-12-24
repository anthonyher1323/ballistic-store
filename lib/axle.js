// Axle builder: the shopper picks an axle and sees which parts go where on it.
// Nothing here invents fitment. A part is shown for an axle only because the catalog files it under that
// axle's own category (e.g. "Dana 60 Specific"). Where it sits on the drawing comes from the part's own name
// and the names of its other categories. Parts that match no spot are still listed, under "More for this axle".
import { slugify } from './fitment.js';

// Order matters: the first spot whose words match wins ("Shave kit" before "cover", "Pinion guard" before "gears").
export const ZONES = [
  { key: 'truss', label: 'Truss', re: /truss/i },
  { key: 'shave', label: 'Shave kit', re: /\bshave/i },
  { key: 'cover', label: 'Diff cover', re: /\bcovers?\b|diff(erential)? ?guard/i },
  { key: 'steer', label: 'Steering', re: /steer|knuckle|tie[ -]?rod|drag[ -]?link|king ?pin/i },
  { key: 'brake', label: 'Brakes', re: /brake|caliper|rotor/i },
  { key: 'hub', label: 'Hubs & spindles', re: /\bhubs?\b|spindle|wheel bearing|\bstuds?\b|lockout/i },
  { key: 'pinion', label: 'Pinion guard', re: /pinion (guard|skid)|\byokes?\b|\bskid/i },
  { key: 'mount', label: 'Link & shock mounts', re: /bracket|\bmounts?\b|\btabs?\b|coil|spring|shock|bucket|perch|tower|tra(c|ck) ?bar|panhard|\blinks?\b|radius|wishbone|sway|bump/i },
  { key: 'gears', label: 'Gears & internals', re: /\bring\b|pinion|\bgears?\b|locker|spool|\bshafts?\b|\bseals?\b|bearing|install kit|overhaul|rebuild|u-?joint|carrier|\bshims?\b/i }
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

export const zoneOf = text => (ZONES.find(z => z.re.test(text)) || OTHER).key;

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
  // Every visible part filed under the axle, sorted into spots. In-stock best sellers lead each spot.
  function build(axle) {
    const ids = descendants(axle.id);
    const rows = db.prepare(`SELECT DISTINCT p.* FROM products p JOIN product_categories pc ON pc.product_id = p.id
      WHERE p.is_visible = 1 AND pc.category_id IN (${ids.join(',')}) ORDER BY p.is_featured DESC, p.total_sold DESC, p.name`).all();
    const platformIds = new Set((() => { const root = [...catMap().values()].find(c => /platform|vehicle specific/i.test(c.name)); return root ? descendants(root.id) : []; })());
    const by = new Map();
    for (const p of rows) {
      let key = zoneOf(p.name);
      if (key === 'other') { // the name says nothing: try the part's other categories ("Axle Trusses", "Disk Brake Brackets" …)
        const names = cat.q.cats.all(p.id).filter(c => !platformIds.has(c.id)).map(c => c.name).join(' | ');
        key = zoneOf(names);
      }
      if (!by.has(key)) by.set(key, []);
      by.get(key).push(cat.summary(p));
    }
    const zones = [...ZONES, OTHER].filter(z => by.has(z.key)).map(z => {
      const items = by.get(z.key).sort((a, b) => (b.inStock ? 1 : 0) - (a.inStock ? 1 : 0));
      const spot = (axle.spots && axle.spots[z.key]) || (SPOTS[axle.view] || {})[z.key] || null;
      return { key: z.key, label: z.label, items, spot };
    });
    return { zones, total: rows.length };
  }
  return { axles, build };
}
