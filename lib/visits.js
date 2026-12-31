// Visitor counting, our own: no outside service. The same file runs in the Fabrication store (lib/visits.js) and the
// Manufacturing website (visits.js); only what each site passes in differs. Carried over from the ADS website's
// lib/track.js, lib/click-heat.js and lib/ads/site-report.js, with these changes:
//   - a small database file of its own (visits.db, next to the site's database), so the numbers are never copied into the
//     site's own backups and can never fill the disk: a limit on age, a limit on size, and a stop when the disk is low.
//     Nothing here is needed to sell a part. If this file cannot be opened or written, counting stops and the site goes on.
//   - no names. A cart left is parts and a value, never who. An order is counted by a scrambled number, never the order.
//     Accounts, order pages and checkout are counted as "/account", "/order-status" and "/checkout" only.
//   - staff are left out: a browser signed in to the site's own admin, a browser that came from Ballistic HQ's buttons
//     (they add ?count=off, which any visitor may use too), and HQ's own look at a page (?hm=1).
// What is kept: page addresses, search words, parts looked at and put in the cart, the outside link a visit came from,
// phone / tablet / computer, browser name, time zone, and which button or link was clicked. An IP address is kept only
// scrambled, only to spot robots, and is blanked after 3 days. Never kept: form fields, card boxes, names, emails, phones.
//
// Ballistic HQ reads the numbers (read-only, with HQ's own key or signed pass, checked by `ok`):
//   GET /api/feed/site/caps · overview?days= · heat/pages?days=&dev= · heat/page?path=&days=&dev= · marketing?days=
// Turn all of it off: VISITS=off in the site's environment (HQ then says the website has not been updated for this).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const BOT = /bot|crawl|spider|slurp|facebookexternalhit|embedly|preview|monitor|uptime|curl|wget|python|httpclient|headless|lighthouse|go-http|axios|node-fetch|^node$|render|semrush|ahrefs|bing|yandex|duckduck/i;
const DAY = 864e5, ID = /^[a-z0-9]{8,20}$/;
export const KEEP = { days: 395, clicks: 180, robots: 90, ip: 3, carts: 60 }; // days
const TZ = { 'America/Phoenix': 'Arizona', 'America/Los_Angeles': 'Pacific (CA, NV, WA, OR)', 'America/Denver': 'Mountain (CO, UT, NM, WY)', 'America/Boise': 'Mountain (ID)', 'America/Chicago': 'Central (TX, IL, MN…)',
  'America/New_York': 'Eastern (NY, FL, GA…)', 'America/Detroit': 'Eastern (MI)', 'America/Indiana/Indianapolis': 'Eastern (IN)', 'America/Anchorage': 'Alaska', 'Pacific/Honolulu': 'Hawaii' };
export const tzLabel = z => TZ[z] || (z ? z.split('/').pop().replace(/_/g, ' ') : 'Unknown');

// Automated bursts: tools that do run our script but open the site as a stream of brand-new visitors. Same browser name from one
// network 8+ times in 5 minutes, or from any network 15+ times in 5 minutes. Only one-page visits from no link at all are looked at.
export const BURST = { ms: 5 * 60000, ip: 8, ua: 15 };
export function burstVids(rows, { ms, ip, ua } = BURST) {
  const out = new Map(), mark = (key, min, why) => {
    const by = new Map(); for (const r of rows) { const k = key(r); if (k) by.has(k) ? by.get(k).push(r) : by.set(k, [r]); }
    for (const list of by.values()) {
      list.sort((a, b) => a.ms - b.ms);
      for (let i = 0, j = 0; j < list.length; j++) {
        while (list[j].ms - list[i].ms > ms) i++;
        if (j - i + 1 >= min) for (let k = i; k <= j; k++) if (!out.has(list[k].vid)) out.set(list[k].vid, { ...list[k], why });
      }
    }
  };
  rows = rows.map(r => ({ ...r, ms: Date.parse(r.t) }));
  mark(r => r.iph && r.ua && r.iph + '|' + r.ua, ip, 'network'); mark(r => r.ua, ua, 'browser');
  return [...out.values()];
}

// Words that could be a person (an email address, a phone number, a long card-like number) are not kept, wherever they come from.
export const personal = s => /@|%40/.test(s) || /(?:\d[ ().-]?){13,}/.test(s) || /(?:^|\D)(?:1[ .-]?)?\(?\d{3}\)?[ .-]{0,2}\d{3}[ .-]?\d{4}(?:\D|$)/.test(s);
const words = (s, n) => { s = String(s ?? '').toLowerCase().trim().slice(0, n); return personal(s) ? '' : s; };

// The wording that goes with the counting, for each site's privacy page. ?count=off is the switch for a visitor who asks.
export const PRIVACY_NOTE = `<h2 id="counting">How we count visits</h2>
<p>We count visits to this website ourselves. No outside company does it for us. We keep which pages are opened, words searched for, parts added to the cart, buttons and links clicked, the link that brought you here, your time zone, and the browser and kind of device you use.</p>
<p>Two cookies with random numbers tell us that page views belong to the same browser. One lasts a year, the other ends 30 minutes after your last page. A third remembers for 30 days which link brought you here. In this count your IP address is used only to spot robots: it is kept scrambled and dropped after 3 days. The count does not hold your name, email, phone number or anything you type into a form.</p>
<p><a href="?count=off" rel="nofollow">Don’t count this browser</a> (one cookie remembers that you asked)</p>`;

const off = why => { const no = () => { }, next = (req, res, go) => go();
  return { on: false, why, middleware: next, beacon: (req, res) => res.status(204).end(), search: no, event: no, order: no, cart: no, visitor: () => ({ vid: '', sid: '' }), isStaff: () => false, report: null, marketing: null, tidy: no, status: () => ({ on: false, why }), mount: no, close: no }; };

// site: {
//   file          where visits.db goes                         prefix     start of the cookie names (bf → bf_v, bf_s, bf_src, bf_nc)
//   publicUrl     the site's address                           secret     scrambles IP addresses and order numbers
//   maxMB         size limit of visits.db                      staff(req) true: this browser is one of ours
//   productAt(path) → id or null                               productInfo(id) → { name, url }
//   machineOf(path) → 'dana 60' or ''                          stepKind   'product' (a part page) or 'quote' (saw a price)
//   groupKind     which events carry the group table ('view': axle and vehicle pages, 'cart': materials)
//   orders(sinceIso) → { n, sales, requests, byDay: { 'yyyy-mm-dd': n }, sold: Map(id → qty) }   from the site's own orders
// }
export function visits(site) {
  if (/^(off|0|false|no)$/i.test(String(process.env.VISITS || ''))) return off('switched off');
  let db;
  try {
    db = new Database(site.file);
    db.pragma('auto_vacuum = INCREMENTAL'); db.pragma('journal_mode = WAL'); db.pragma('synchronous = NORMAL'); db.pragma('journal_size_limit = 4000000');
    db.exec(`CREATE TABLE IF NOT EXISTS trk (id INTEGER PRIMARY KEY AUTOINCREMENT, t TEXT, vid TEXT, sid TEXT, kind TEXT, path TEXT DEFAULT '', pid INTEGER, machine TEXT DEFAULT '',
        q TEXT DEFAULT '', n INTEGER, src TEXT DEFAULT '', device TEXT DEFAULT '', tz TEXT DEFAULT '', ref TEXT DEFAULT '', amount REAL DEFAULT 0, ua TEXT DEFAULT '', iph TEXT DEFAULT '');
      CREATE INDEX IF NOT EXISTS trk_t ON trk (t); CREATE INDEX IF NOT EXISTS trk_s ON trk (sid);
      CREATE UNIQUE INDEX IF NOT EXISTS trk_order ON trk (q) WHERE kind = 'order';
      CREATE TABLE IF NOT EXISTS trk_human (vid TEXT PRIMARY KEY, t TEXT) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS trk_auto (vid TEXT PRIMARY KEY, t TEXT, ua TEXT, iph TEXT, why TEXT);
      CREATE TABLE IF NOT EXISTS carts (vid TEXT PRIMARY KEY, sid TEXT, items TEXT, subtotal REAL, at TEXT);
      CREATE TABLE IF NOT EXISTS hm2 (id INTEGER PRIMARY KEY AUTOINCREMENT, t TEXT, pv TEXT UNIQUE, vid TEXT DEFAULT '', path TEXT, dev TEXT, c TEXT DEFAULT '[]', s INTEGER DEFAULT 0);
      CREATE INDEX IF NOT EXISTS hm2_p ON hm2 (path, dev, t);
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);`);
    db.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('since', ?)").run(new Date().toISOString());
  } catch (e) { console.error('Visitor counting is off (the site is not affected):', e.message); try { db?.close(); } catch { } return off('its file could not be opened'); }

  const P = site.prefix || 'bf', secret = String(site.secret || ''), maxBytes = Math.max(5, +process.env.VISITS_MAX_MB || site.maxMB || 40) * 1048576;
  const now = () => new Date().toISOString(), ago = ms => new Date(Date.now() - ms).toISOString();
  const cookie = (req, k) => (String(req.headers.cookie || '').match(new RegExp('(?:^|; ?)' + P + '_' + k + '=([^;]*)')) || [])[1] || '';
  const secure = String(site.publicUrl || '').startsWith('https') ? '; Secure' : '';
  const setCookie = (res, k, v, age) => res.append('Set-Cookie', `${P}_${k}=${v}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Lax${secure}`);
  const rid = () => crypto.randomBytes(10).toString('hex').slice(0, 14);
  const isBot = req => !req.headers['user-agent'] || BOT.test(req.headers['user-agent']);
  const isStaff = req => { if (cookie(req, 'nc') === '1') return true; try { return !!site.staff?.(req); } catch { return false; } };
  const skip = req => paused || isBot(req) || isStaff(req) || req.query?.hm === '1' || /prefetch|prerender/i.test(String(req.headers['sec-purpose'] || req.headers.purpose || ''));
  const device = req => { const u = req.headers['user-agent'] || ''; return /ipad|tablet/i.test(u) ? 'Tablet' : /mobi|iphone|android/i.test(u) ? 'Phone' : 'Computer'; };
  // scrambled with the site's own secret and the month, so the same address cannot be followed from one month to the next
  const ipOf = req => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || ''; // the first one: the proxies in front of the site add theirs after it
  const iph = req => { const ip = ipOf(req); return ip ? crypto.createHash('sha256').update(secret + '|' + now().slice(0, 7) + '|' + ip).digest('hex').slice(0, 12) : ''; };
  const plainPath = p => { p = String(p || '/').slice(0, 200); for (const x of ['/account', '/checkout', '/order-status', '/dealer/']) if (p === x || p.startsWith(x.endsWith('/') ? x : x + '/')) return x.replace(/\/$/, ''); return personal(p) ? '/' : p; };
  const visitor = req => { const vid = cookie(req, 'v'), sid = cookie(req, 's'); return { vid: ID.test(vid) ? vid : '', sid: ID.test(sid) ? sid : '' }; };

  /* ---- size and age ---- */
  let paused = '', writes = 0;
  const bytes = () => { const n = k => db.pragma(k, { simple: true }); return (n('page_count') - n('freelist_count')) * n('page_size'); };
  const freeDisk = () => { try { const s = fs.statfsSync(path.dirname(path.resolve(site.file))); return s.bavail * s.bsize; } catch { return Infinity; } };
  const lowDisk = site.lowDisk || 80 * 1048576;
  function room() { // counting waits while the disk is nearly full, so it can never be what stops an order or a backup
    const was = paused; paused = freeDisk() < lowDisk ? 'the website’s disk is nearly full' : '';
    if (paused !== was) console.log(paused ? 'Visitor counting is waiting: ' + paused : 'Visitor counting is on again');
  }
  function tidy() {
    try {
      room();
      const drop = (sql, ...a) => db.prepare(sql).run(...a).changes;
      drop('DELETE FROM trk WHERE t < ?', ago(KEEP.days * DAY)); drop('DELETE FROM trk_auto WHERE t < ?', ago(KEEP.days * DAY));
      drop('DELETE FROM hm2 WHERE t < ?', ago(KEEP.clicks * DAY)); drop('DELETE FROM carts WHERE at < ?', ago(KEEP.carts * DAY));
      drop('DELETE FROM trk WHERE t < ? AND vid NOT IN (SELECT vid FROM trk_human)', ago(KEEP.robots * DAY));
      drop("UPDATE trk SET iph = '' WHERE t < ? AND iph != ''", ago(KEEP.ip * DAY)); drop("UPDATE trk_auto SET iph = '' WHERE t < ? AND iph != ''", ago(KEEP.ip * DAY));
      let cut = 0;
      for (let i = 0; i < 60 && bytes() > maxBytes * (cut ? .85 : 1); i++) { // over the limit: robots first, then the oldest visits and clicks
        const n = drop('DELETE FROM trk WHERE id IN (SELECT id FROM trk WHERE vid NOT IN (SELECT vid FROM trk_human) AND t < ? ORDER BY id LIMIT 20000)', ago(3600000))
          || drop('DELETE FROM trk WHERE id IN (SELECT id FROM trk ORDER BY id LIMIT (SELECT COUNT(*) / 12 + 1 FROM trk))') + drop('DELETE FROM hm2 WHERE id IN (SELECT id FROM hm2 ORDER BY id LIMIT (SELECT COUNT(*) / 12 + 1 FROM hm2))');
        if (!n) break; cut += n;
      }
      drop('DELETE FROM trk_human WHERE t < ? AND vid NOT IN (SELECT vid FROM trk)', ago(DAY));
      db.pragma('incremental_vacuum'); db.pragma('wal_checkpoint(TRUNCATE)');
      if (cut) console.log(`Visitor counting: at its size limit, the oldest ${cut} records were dropped`);
    } catch (e) { console.error('Visitor counting, tidy up:', e.message); }
  }

  /* ---- writing ---- */
  const ins = db.prepare('INSERT OR IGNORE INTO trk (t, vid, sid, kind, path, pid, machine, q, n, src, device, tz, ref, amount, ua, iph) VALUES (@t, @vid, @sid, @kind, @path, @pid, @machine, @q, @n, @src, @device, @tz, @ref, @amount, @ua, @iph)');
  function log(e) {
    if (paused) return;
    try { ins.run({ t: now(), vid: '', sid: '', path: '', pid: null, machine: '', q: '', n: null, src: '', device: '', tz: '', ref: '', amount: 0, ua: '', iph: '', ...e }); if (++writes % 5000 === 0) setImmediate(tidy); }
    catch (err) { if (/full|ENOSPC/i.test(err.message)) paused = 'the website’s disk is nearly full'; console.error('Visitor counting:', err.message); }
  }
  let ownHost = ''; try { ownHost = new URL(site.publicUrl).hostname.replace(/^www\./, ''); } catch { }
  const outside = req => { try { const h = new URL(String(req.headers.referer || '')).hostname.replace(/^www\./, ''); return h && h !== ownHost && h !== String(req.hostname || '').replace(/^www\./, '') && !/onrender\.com$|stripe\.com$|paypal\.com$/.test(h) ? h.slice(0, 60) : ''; } catch { return ''; } };
  // where a visit came from: a tagged link, an ad click, another site; remembered for 30 days for a visitor who comes back
  function source(req) {
    const q = req.query || {}, ref = outside(req), tag = [words(q.utm_source, 40), words(q.utm_campaign, 40)];
    const s = tag[0] ? tag[0] + (tag[1] ? ' · ' + tag[1] : '') : q.gclid ? 'google · cpc' : q.fbclid ? 'facebook' : q.msclkid ? 'bing · cpc' : ref;
    return { s, ref };
  }
  const srcCookie = req => { try { return words(decodeURIComponent(cookie(req, 'src')), 90); } catch { return ''; } };

  function middleware(req, res, next) {
    try {
      if (req.method !== 'GET' || /^\/(s|media|admin|api|feeds|healthz|files|webhooks|sso|command|board)(\/|$)/.test(req.path) || /\.\w{2,5}$/.test(req.path)) return next();
      // ?count=off: do not count this browser (HQ's buttons, and the link in the privacy wording). ?count=on takes it back.
      if (req.query.count === 'off' || req.query.count === 'on') {
        const gone = req.query.count === 'off'; setCookie(res, 'nc', gone ? '1' : '', gone ? 2 * 365 * 86400 : 0);
        if (gone) for (const k of ['v', 's', 'src']) setCookie(res, k, '', 0);
        const rest = String(req.originalUrl.split('?')[1] || '').split('&').filter(x => x && !/^count=/.test(x)).join('&');
        return res.redirect(302, req.path.replace(/^[/\\]+/, '/') + (rest ? '?' + rest : ''));
      }
      if (skip(req)) return next();
      let { vid, sid } = visitor(req); const fresh = !sid, { s, ref } = source(req);
      if (!vid) { vid = rid(); setCookie(res, 'v', vid, 365 * 86400); }
      if (!sid) sid = rid();
      setCookie(res, 's', sid, 1800);
      if (s) setCookie(res, 'src', encodeURIComponent(s), 30 * 86400);
      const src = fresh ? s || srcCookie(req) : '', ua = fresh ? String(req.headers['user-agent'] || '').slice(0, 160) : '';
      req.visit = { vid, sid };
      res.on('finish', () => {
        if (res.statusCode !== 200 || !/html/.test(String(res.getHeader('content-type') || ''))) return;
        const p = plainPath(req.path); let pid = null, machine = '';
        try { pid = site.productAt?.(req.path) || null; machine = String(site.machineOf?.(req.path) || '').slice(0, 80); } catch { }
        log({ vid, sid, kind: 'view', path: p, pid, machine, src, device: fresh ? device(req) : '', ref: fresh ? ref : '', ua, iph: fresh ? iph(req) : '' });
      });
    } catch (e) { console.error('Visitor counting:', e.message); }
    next();
  }

  /* ---- notes from the browser (public/hm.js and the page's own script) ---- */
  const hits = new Map(); setInterval(() => hits.clear(), 10 * 60000).unref?.();
  const human = db.prepare('INSERT OR IGNORE INTO trk_human (vid, t) VALUES (?, ?)');
  const int = (v, lo, hi) => { v = Math.round(+v); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : lo; };
  function beacon(req, res) {
    res.status(204).end();
    try {
      const { vid, sid } = visitor(req), b = req.body; if (!vid || !b || typeof b !== 'object' || skip(req)) return;
      const k = ipOf(req), n = (hits.get(k) || 0) + 1, all = (hits.get('') || 0) + 1; hits.set(k, n); hits.set('', all); if (n > 900 || all > 60000) return; // one address, and everybody, in ten minutes
      human.run(vid, now());
      if (b.kind === 'tz' && sid && /^[A-Za-z_\/+-]{2,40}$/.test(b.tz || '')) db.prepare("UPDATE trk SET tz = ? WHERE sid = ? AND tz = ''").run(b.tz, sid);
      else if (b.kind === 'hm') record(b, vid);
      else if (b.kind === 'cart') { const c = site.cartAdd ? site.cartAdd(b) : { pid: int(b.pid, 0, 1e12) || null }; if (c) log({ vid, sid, kind: 'cart', pid: c.pid || null, machine: String(c.machine || '').slice(0, 80), n: int(b.qty || 1, 1, 10000), path: '' }); }
      else if (b.kind === 'cart_now' && Array.isArray(b.items)) { const c = site.cartNow(b, req); if (c) cart(vid, sid, c.items, c.subtotal); }
      else if (b.kind === 'quote' && site.stepKind === 'quote') log({ vid, sid, kind: 'quote', q: ['upload', 'sample', 'cnc'].includes(b.what) ? b.what : '' });
    } catch (e) { console.error('Visitor counting:', e.message); }
  }
  function cart(vid, sid, items, subtotal) {
    if (paused) return; if (!items?.length) return db.prepare('DELETE FROM carts WHERE vid = ?').run(vid);
    db.prepare('INSERT INTO carts (vid, sid, items, subtotal, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (vid) DO UPDATE SET sid = excluded.sid, items = excluded.items, subtotal = excluded.subtotal, at = excluded.at')
      .run(vid, sid, JSON.stringify(items.slice(0, 30).map(i => ({ sku: String(i.sku || '').slice(0, 60), name: String(i.name || '').slice(0, 90), qty: int(i.qty, 1, 1e5) }))), Math.max(0, Math.min(1e6, Math.round((+subtotal || 0) * 100) / 100)), now());
  }
  /* ---- things the site's own server sees ---- */
  const event = (req, kind, more = {}) => { try { const v = req.visit || visitor(req); if (v.vid && !skip(req)) log({ ...v, kind, ...more }); } catch (e) { console.error('Visitor counting:', e.message); } };
  const search = (req, q, n) => { const w = words(q, 80); if (w) event(req, 'search', { q: w, n: int(n, 0, 1e6) }); };
  // ref (the order number) is kept only scrambled, so an order page opened twice counts once
  function order(req, ref, amount) {
    try {
      const v = req.visit || visitor(req); if (!v.vid || skip(req)) return;
      const src = db.prepare("SELECT src FROM trk WHERE sid = ? AND kind = 'view' AND device != '' ORDER BY id LIMIT 1").get(v.sid)?.src || '';
      log({ ...v, kind: 'order', q: crypto.createHmac('sha256', secret).update('order|' + ref).digest('hex').slice(0, 20), amount: Math.round((+amount || 0) * 100) / 100, src });
      db.prepare('DELETE FROM carts WHERE vid = ?').run(v.vid);
    } catch (e) { console.error('Visitor counting:', e.message); }
  }

  /* ---- automated bursts ---- */
  function sweepBursts(since = '') {
    const from = since ? new Date(Date.parse(since) - BURST.ms).toISOString() : '';
    const rows = db.prepare(`SELECT vid, MIN(t) t, MAX(ua) ua, MAX(iph) iph FROM trk WHERE t >= ? AND vid != '' GROUP BY vid
      HAVING SUM(kind = 'view') = 1 AND SUM(kind != 'view') = 0 AND MAX(ua) != '' AND MAX(src) = '' AND MAX(ref) = ''`).all(from);
    const found = burstVids(rows).filter(r => r.t >= since);
    db.transaction(() => {
      db.prepare('DELETE FROM trk_auto WHERE t >= ?').run(since);
      const add = db.prepare('INSERT OR REPLACE INTO trk_auto (vid, t, ua, iph, why) VALUES (?, ?, ?, ?, ?)');
      for (const r of found) add.run(r.vid, r.t, r.ua, r.iph, r.why);
    })();
    return found.length;
  }
  const sweepSafe = () => { try { if (!paused) sweepBursts(ago(2 * 3600000)); } catch (e) { console.error('Visitor counting, bursts:', e.message); } };

  /* ---- the reports ---- */
  const PEOPLE = 'vid IN (SELECT vid FROM trk_human) AND vid NOT IN (SELECT vid FROM trk_auto)';
  const own = since => ({ n: 0, sales: 0, requests: 0, byDay: {}, sold: new Map(), ...(site.orders?.(since) || {}) });
  function leftCarts(since) {
    const rows = db.prepare(`SELECT * FROM carts WHERE at >= ? AND ${PEOPLE} ORDER BY at DESC LIMIT 5000`).all(since), cut = ago(30 * 60000), left = rows.filter(r => r.at <= cut);
    return { count: left.length, value: Math.round(left.reduce((n, r) => n + r.subtotal, 0) * 100) / 100, active: rows.length - left.length,
      list: left.slice(0, 50).map(r => { const items = JSON.parse(r.items); return { at: r.at, items: items.reduce((n, i) => n + i.qty, 0), value: r.subtotal, lines: items.slice(0, 12), customer: null }; }) };
  }
  function report(days) {
    sweepSafe();
    const since = ago(days * DAY), all = (sql, ...a) => db.prepare(sql.replace('$P', `t >= ? AND ${PEOPLE}`)).all(since, ...a), one = (sql, ...a) => db.prepare(sql.replace('$P', `t >= ? AND ${PEOPLE}`)).get(since, ...a);
    const sess = w => one(`SELECT COUNT(DISTINCT sid) n FROM trk WHERE $P AND sid != '' AND ${w}`).n, O = own(since);
    const seen = db.prepare("SELECT COUNT(DISTINCT vid) n FROM trk WHERE t >= ? AND kind = 'view'").get(since).n, visitors = one("SELECT COUNT(DISTINCT vid) n FROM trk WHERE $P AND kind = 'view'").n;
    const burst = db.prepare("SELECT COUNT(DISTINCT vid) n FROM trk WHERE t >= ? AND kind = 'view' AND vid IN (SELECT vid FROM trk_human) AND vid IN (SELECT vid FROM trk_auto)").get(since).n;
    const placed = one("SELECT COUNT(*) n, COALESCE(SUM(amount), 0) t FROM trk WHERE $P AND kind = 'order'");
    const inCart = Object.fromEntries(all("SELECT pid, COUNT(*) n FROM trk WHERE $P AND kind = 'cart' AND pid IS NOT NULL GROUP BY pid").map(r => [r.pid, r.n]));
    const regions = {}; for (const r of all("SELECT tz, COUNT(DISTINCT sid) n FROM trk WHERE $P AND kind = 'view' AND tz != '' GROUP BY tz")) { const k = tzLabel(r.tz); regions[k] = (regions[k] || 0) + r.n; }
    return { days, visitors, sessions: sess("kind = 'view'"), views: one("SELECT COUNT(*) n FROM trk WHERE $P AND kind = 'view'").n,
      funnel: { sessions: sess("kind = 'view'"), productSessions: sess(site.stepKind === 'quote' ? "kind = 'quote'" : "kind = 'view' AND pid IS NOT NULL"), cartSessions: sess("kind = 'cart'"), checkoutSessions: sess("kind = 'checkout'"), orders: placed.n, sales: Math.round(placed.t) },
      allOrders: O.n, allSales: Math.round(O.sales), requests: O.requests,
      daily: all("SELECT substr(datetime(t, '-7 hours'), 1, 10) d, COUNT(DISTINCT vid) v, COUNT(DISTINCT sid) s, SUM(kind = 'view') pv FROM trk WHERE $P GROUP BY d ORDER BY d").map(r => ({ ...r, o: O.byDay[r.d] || 0 })), // Arizona days
      topProducts: all("SELECT pid, COUNT(*) views, COUNT(DISTINCT vid) people FROM trk WHERE $P AND kind = 'view' AND pid IS NOT NULL GROUP BY pid ORDER BY views DESC LIMIT 25")
        .map(r => ({ ...r, ...(site.productInfo?.(r.pid) || { name: '(removed part)', url: '' }), carts: inCart[r.pid] || 0, sold: O.sold.get(r.pid) || 0 })),
      machines: all(`SELECT machine m, COUNT(*) n, COUNT(DISTINCT vid) people FROM trk WHERE $P AND kind = '${site.groupKind === 'cart' ? 'cart' : 'view'}' AND machine != '' GROUP BY machine ORDER BY people DESC, n DESC LIMIT 20`),
      searches: all("SELECT q, COUNT(*) n, MIN(n) results FROM trk WHERE $P AND kind = 'search' GROUP BY q ORDER BY n DESC LIMIT 30"),
      noResults: all("SELECT q, COUNT(*) n FROM trk WHERE $P AND kind = 'search' AND n = 0 GROUP BY q ORDER BY n DESC LIMIT 30"),
      sources: all("SELECT CASE WHEN src = '' THEN 'Direct / typed in' ELSE src END s, COUNT(DISTINCT sid) n FROM trk WHERE $P AND kind = 'view' AND device != '' GROUP BY s ORDER BY n DESC LIMIT 15"),
      devices: all("SELECT device d, COUNT(*) n FROM trk WHERE $P AND kind = 'view' AND device != '' GROUP BY d ORDER BY n DESC"),
      regions: Object.entries(regions).sort((a, b) => b[1] - a[1]),
      landing: all("SELECT path p, COUNT(*) n FROM trk WHERE $P AND kind = 'view' AND device != '' GROUP BY p ORDER BY n DESC LIMIT 12"),
      pages: all("SELECT path p, COUNT(*) n FROM trk WHERE $P AND kind = 'view' GROUP BY p ORDER BY n DESC LIMIT 15"),
      botVisitors: Math.max(0, seen - visitors - burst), burstVisitors: burst, verifiedSince: status().since,
      bursts: db.prepare('SELECT ua, COUNT(*) visits, COUNT(DISTINCT iph) ips, MIN(t) first, MAX(t) last FROM trk_auto WHERE t >= ? AND vid IN (SELECT vid FROM trk_human) GROUP BY ua ORDER BY visits DESC LIMIT 12').all(since),
      unverified: db.prepare("SELECT CASE WHEN ua = '' THEN '(no browser name)' ELSE ua END ua, COUNT(DISTINCT sid) visits, COUNT(DISTINCT iph) ips FROM trk WHERE t >= ? AND kind = 'view' AND device != '' AND vid NOT IN (SELECT vid FROM trk_human) GROUP BY 1 ORDER BY visits DESC LIMIT 12").all(since),
      live: db.prepare(`SELECT COUNT(DISTINCT vid) n FROM trk WHERE t >= ? AND ${PEOPLE}`).get(ago(5 * 60000)).n, carts: leftCarts(since), counting: status() };
  }
  // Marketing: visits, carts and orders by where the visit came from. An order nobody can tie to a visit goes under "direct".
  function marketing(days) {
    const since = ago(days * DAY), by = new Map(), tags = new Map(), O = own(since);
    const split = src => { const i = src.indexOf(' · '); return src === 'google · cpc' || src === 'bing · cpc' ? [src.slice(0, i), ''] : i < 0 ? [src, ''] : [src.slice(0, i), src.slice(i + 3)]; };
    const row = (m, k, x) => { let r = m.get(k); if (!r) m.set(k, r = { ...x, visits: 0, visitors: new Set(), carts: 0, orders: 0, sales: 0 }); return r; };
    const add = (src, fn) => { const [s, tag] = split(src || ''); fn(row(by, s, { source: s || 'direct' })); if (tag) { const t = row(tags, tag, { tag, sources: new Set() }); t.sources.add(s); fn(t); } };
    const S = db.prepare(`SELECT sid, MIN(vid) vid, MAX(src) src FROM trk WHERE t >= ? AND kind = 'view' AND device != '' AND ${PEOPLE} GROUP BY sid`).all(since), of = new Map(S.map(v => [v.sid, v.src]));
    for (const v of S) add(v.src, r => { r.visits++; r.visitors.add(v.vid); });
    const C = db.prepare(`SELECT DISTINCT sid FROM trk WHERE t >= ? AND kind = 'cart' AND ${PEOPLE}`).all(since); for (const c of C) add(of.get(c.sid), r => { r.carts++; });
    const placed = db.prepare(`SELECT src, amount FROM trk WHERE t >= ? AND kind = 'order' AND ${PEOPLE}`).all(since); let n = 0, sales = 0;
    for (const o of placed) { n++; sales += o.amount; add(o.src, r => { r.orders++; r.sales += o.amount; }); }
    if (O.n > n) add('', r => { r.orders += O.n - n; r.sales += Math.max(0, O.sales - sales); });
    const r2 = v => Math.round(v * 100) / 100, flat = r => ({ ...r, visitors: r.visitors.size, sales: r2(r.sales), ...(r.sources ? { sources: [...r.sources].sort() } : {}) });
    const order = (a, b) => b.sales - a.sales || b.orders - a.orders || b.visits - a.visits || String(a.source || a.tag).localeCompare(String(b.source || b.tag));
    return { days, sources: [...by.values()].map(flat).sort(order), tags: [...tags.values()].map(flat).sort(order), tagsSeen: [...tags.keys()].sort(),
      totals: { visits: S.length, visitors: new Set(S.map(v => v.vid)).size, carts: C.length, orders: Math.max(n, O.n), sales: r2(Math.max(sales, O.sales)) } };
  }

  /* ---- click heat map: which button, link or part of the page, never a spot on the screen ---- */
  const PATH = /^\/[^\s?#<>"']{0,199}$/, HSKIP = /^\/(admin|api|account|checkout|order-status|s|media|feeds|files)(\/|$)/;
  const SEL = /^(?:body|#[A-Za-z][\w-]{0,60}|[a-z][a-z0-9-]{0,30}:nth-of-type\(\d{1,4}\))(?: > [a-z][a-z0-9-]{0,30}:nth-of-type\(\d{1,4}\)){0,40}$/;
  const HREF = /^(?:\/[^\s?#<>"']{0,199}|ext:[a-z0-9.-]{1,120}|[a-z]{2,11}:)$/i, FP = /^[\w|=.-]{1,80}$/;
  function click(p) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
    const k = ['a', 'b', 'f', 'x'].includes(p.k) ? p.k : '', s = String(p.s || ''), g = String(p.g || ''), h = k === 'a' ? String(p.h || '') : '';
    if (!k || s.length > 1500 || !SEL.test(s) || !FP.test(g) || (h && !HREF.test(h))) return null;
    return { k, s, h, g, z: ['o', 'h', 'n', 'f', 'm'].includes(p.z) ? p.z : 'm', x: int(p.x, 0, 100), y: int(p.y, 0, 100) };
  }
  function record(b, vid) {
    const p = String(b.path || ''), pv = String(b.pv || ''); if (paused || !PATH.test(p) || HSKIP.test(p) || personal(p) || !ID.test(pv)) return;
    const c = (Array.isArray(b.c) ? b.c : []).slice(0, 60).map(click).filter(Boolean), s = int(b.s, 0, 1000), had = db.prepare('SELECT id, c, s FROM hm2 WHERE pv = ? AND path = ?').get(pv, p);
    if (had) db.prepare('UPDATE hm2 SET c = ?, s = ? WHERE id = ?').run(JSON.stringify(JSON.parse(had.c).concat(c).slice(0, 60)), Math.max(had.s, s), had.id);
    else db.prepare('INSERT OR IGNORE INTO hm2 (t, pv, vid, path, dev, c, s) VALUES (?, ?, ?, ?, ?, ?, ?)').run(now(), pv, vid, p, b.dev === 'm' ? 'm' : 'd', JSON.stringify(c), s);
  }
  const HUMAN = 'vid NOT IN (SELECT vid FROM trk_auto)', from = days => days ? ago(days * DAY) : '', D = dev => dev === 'm' ? 'm' : 'd';
  const heatInfo = () => ({ since: db.prepare('SELECT MIN(t) t FROM hm2').get().t || '', rough: 0 });
  const heatPages = (days, dev) => ({ pages: db.prepare(`SELECT path, COUNT(*) views, SUM(json_array_length(c)) clicks FROM hm2 WHERE t >= ? AND dev = ? AND ${HUMAN} GROUP BY path ORDER BY views DESC LIMIT 60`).all(from(days), D(dev)), mode: 'exact', days, dev: D(dev), ...heatInfo() });
  function heatPage(p, days, dev) {
    const rows = db.prepare(`SELECT c, s FROM hm2 WHERE path = ? AND dev = ? AND t >= ? AND ${HUMAN}`).all(p, D(dev), from(days)), by = new Map(); let clicks = 0;
    for (const r of rows) for (const c of JSON.parse(r.c)) {
      const key = c.k + '\n' + c.s + '\n' + c.h + '\n' + c.g; let T = by.get(key); if (!T) by.set(key, T = { k: c.k, s: c.s, h: c.h, g: c.g, z: c.z, n: 0, at: new Map() });
      T.n++; clicks++; const cell = Math.min(9, Math.floor(c.x / 10)) * 10 + 5 + ',' + (Math.min(9, Math.floor(c.y / 10)) * 10 + 5); T.at.set(cell, (T.at.get(cell) || 0) + 1);
    }
    const all = [...by.values()].sort((a, b) => b.n - a.n), scroll = Array.from({ length: 11 }, (_, i) => rows.length ? Math.round(rows.filter(r => r.s >= i * 100 - 1).length / rows.length * 100) : 0);
    return { path: p, dev: D(dev), days, mode: 'exact', views: rows.length, clicks, targets: all.slice(0, 300).map(T => ({ ...T, at: [...T.at].map(([k, n]) => [...k.split(',').map(Number), n]) })), more: all.slice(300).reduce((n, T) => n + T.n, 0), scroll, ...heatInfo() };
  }

  const status = () => ({ on: true, paused, since: db.prepare("SELECT v FROM meta WHERE k = 'since'").get()?.v || '', mb: Math.round(bytes() / 104857.6) / 10, maxMB: Math.round(maxBytes / 1048576) });

  /* ---- what HQ reads. ok(req): is this Ballistic HQ (may be a promise) ---- */
  function mount(app, ok) {
    const gate = fn => async (req, res) => {
      try { if (!await ok(req)) return res.status(401).json({ error: 'Wrong key' }); } catch { return res.status(401).json({ error: 'Wrong key' }); }
      res.set('Cache-Control', 'no-store'); try { fn(req, res); } catch (e) { console.error('Visitor report:', e.message); res.status(500).json({ error: 'Could not build the report' }); }
    };
    const num = (v, lo, hi, d) => { const n = Math.floor(+v); return typeof v === 'string' && v !== '' && Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; }, stamp = x => ({ ok: true, generated: now(), ...x });
    app.get('/api/feed/site/caps', gate((req, res) => res.json({ ok: true, v: 1, has: ['overview', 'heat', 'frame', 'marketing'] })));
    app.get('/api/feed/site/overview', gate((req, res) => res.json(stamp(report(num(req.query.days, 1, 365, 7))))));
    app.get('/api/feed/site/marketing', gate((req, res) => res.json(stamp(marketing(num(req.query.days, 1, 365, 30))))));
    app.get('/api/feed/site/heat/pages', gate((req, res) => res.json(heatPages(num(req.query.days, 0, 3650, 30), req.query.dev))));
    app.get('/api/feed/site/heat/page', gate((req, res) => { const p = String(req.query.path || ''); if (!PATH.test(p) || p.includes('//')) return res.status(400).json({ error: 'path must be a page on this site' }); res.json(heatPage(p, num(req.query.days, 0, 3650, 30), req.query.dev)); }));
  }

  tidy(); sweepSafe();
  const timers = [setInterval(room, 5 * 60000), setInterval(tidy, 6 * 3600000), setInterval(sweepSafe, 5 * 60000)]; timers.forEach(t => t.unref?.());
  console.log(`Visitor counting on (${status().mb} MB of ${status().maxMB} MB)`);
  return { on: true, middleware, beacon, search, event, order, visitor, isStaff, report, marketing, tidy, status, mount, sweepBursts, db, close: () => { timers.forEach(clearInterval); db.close(); } };
}
