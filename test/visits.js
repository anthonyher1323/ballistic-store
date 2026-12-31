// Visitor counting (lib/visits.js): what is counted, what is left out, what is never kept, what Ballistic HQ can read, and that the
// store goes on selling when counting is off, broken or out of room. Run: node test/visits.js (also part of npm test). Every key is made up.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import Database from 'better-sqlite3';
import { fileURLToPath } from 'node:url';
import { openDb, reindex } from '../lib/db.js';
import { visits, personal, burstVids } from '../lib/visits.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), KEY = 'test-hq-link-key-0123456789', sleep = ms => new Promise(r => setTimeout(r, ms));
const PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1';
let failed = 0; const ok = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) failed++; }, same = (a, b, m) => { const x = JSON.stringify(a), y = JSON.stringify(b); ok(x === y, m + (x === y ? '' : `\n       got  ${x}\n       want ${y}`)); };
const kids = [];

async function boot(port, extra = {}, before) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'visits-')), db = openDb(path.join(dir, 'store.db'));
  db.prepare("INSERT INTO categories (id, name, url) VALUES (1, 'Axle', '/axle/')").run();
  db.prepare("INSERT INTO categories (id, name, url) VALUES (2, 'Platform Specific', '/platform/')").run(); db.prepare("INSERT INTO categories (id, parent_id, name, url) VALUES (3, 2, 'Dana 60 Specific', '/dana-60/')").run();
  for (const [id, name, sku, price] of [[11, 'Dana 60 Differential Cover', 'D60-100', 199.95], [12, 'Forged Heim Joint', 'HJ-34', 49.5]]) { db.prepare("INSERT INTO products (id, name, sku, url, price, weight) VALUES (?, ?, ?, ?, ?, 5)").run(id, name, sku, `/part-${id}/`, price); db.prepare('INSERT INTO product_categories VALUES (?, 1)').run(id); db.prepare("INSERT INTO variants (id, product_id, sku, price) VALUES (?, ?, ?, ?)").run(id * 10, id, sku, price); }
  db.prepare("INSERT INTO pages (name, url, body) VALUES ('Privacy Policy', '/privacy-policy/', '<p>We keep your order private and safe, as described on this page.</p>')").run();
  const o = db.prepare("INSERT INTO orders (id, created, status, email, name, items, total, lookup, source, payment) VALUES (?, ?, 'Awaiting Fulfillment', 'pat@example.com', 'Pat Example', ?, ?, ?, ?, 'paypal')"), line = JSON.stringify([{ pid: 11, sku: 'D60-100', name: 'Cover', qty: 2, unit: 199.95, line: 399.9 }]);
  o.run(900, new Date().toISOString(), line, 5000, 'aaaa', 'bigcommerce'); o.run(1001, new Date().toISOString(), line, 399.9, 'look1001', 'web');
  db.prepare('INSERT INTO product_categories VALUES (11, 3)').run(); db.prepare("INSERT INTO fitment (product_id, year, make, model) VALUES (11, 2020, 'Jeep', 'Wrangler')").run();
  reindex(db); db.close(); before?.(dir);
  const kid = spawn(process.execPath, ['server.js'], { cwd: root, env: { ...process.env, PORT: String(port), DATA_DIR: dir, DB_FILE: '', SESSION_SECRET: 'test', PUBLIC_URL: `http://127.0.0.1:${port}`, HQ_LINK_KEY: KEY, ADMIN_EMAIL: '', ADMIN_PASSWORD: '', BC_STORE_HASH: '', STRIPE_SECRET_KEY: '', GMAIL_USER: '', VISITS: '', ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
  kids.push(kid); let out = ''; kid.stdout.on('data', d => out += d); kid.stderr.on('data', d => out += d);
  const base = `http://127.0.0.1:${port}`; for (let i = 0; i < 80; i++) { try { if ((await fetch(base + '/healthz')).ok) break; } catch { } await sleep(150); }
  return { base, dir, file: path.join(dir, 'visits.db'), out: () => out };
}
const shopper = (base, ua = PC, ip = '203.0.113.' + Math.ceil(Math.random() * 250)) => {
  const jar = {}, head = x => ({ ...(ua ? { 'User-Agent': ua } : {}), 'X-Forwarded-For': ip, ...(Object.keys(jar).length ? { Cookie: Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ') } : {}), ...x });
  const keep = r => { for (const c of r.headers.getSetCookie()) { const [, k, v, rest] = c.match(/^([^=]+)=([^;]*)(.*)/); if (/Max-Age=0/.test(rest)) delete jar[k]; else jar[k] = v; } return r; };
  return { jar, get: async (p, h) => { const r = keep(await fetch(base + p, { redirect: 'manual', headers: head(h) })); return { status: r.status, loc: r.headers.get('location'), cookies: r.headers.getSetCookie(), text: await r.text() }; },
    note: async b => keep(await fetch(base + '/api/e', { method: 'POST', headers: head({ 'Content-Type': 'application/json' }), body: JSON.stringify(b) })).status };
};
const hq = async (base, p, key = KEY) => { const r = await fetch(base + p, { headers: key ? { 'x-hq-key': key } : {} }); return { status: r.status, cache: r.headers.get('cache-control'), j: await r.json().catch(() => null) }; };

try {
  console.log('\nvisitor counting: a shopper, start to finish');
  const S = await boot(4471), a = shopper(S.base, PC, '198.51.100.7');
  const home = await a.get('/?utm_source=Instagram&utm_campaign=Dana-60-Reel', { Referer: 'https://www.instagram.com/' });
  ok(home.status === 200 && /\/s\/hm\.js\?v=/.test(home.text) && a.jar.bf_v && a.jar.bf_s, 'a page view gives the browser two random-number cookies and loads the click recorder');
  ok(home.cookies.every(c => /HttpOnly/.test(c) && /SameSite=Lax/.test(c)), 'the cookies cannot be read by any script');
  same((await hq(S.base, '/api/feed/site/overview')).j.visitors, 0, 'a browser that never runs the page is not a visitor');
  await a.note({ kind: 'hi' }); await a.note({ kind: 'tz', tz: 'America/Phoenix' });
  await a.get('/part-11/'); await a.get('/search?q=heim'); await a.get('/search?q=zzqqxx'); await a.get('/search?q=pat%40example.com'); await a.get('/search?q=520-888-4441');
  await a.note({ kind: 'cart', pid: 11, qty: 2 }); await a.note({ kind: 'cart', pid: 999999, qty: 1 });
  await a.note({ kind: 'cart_now', items: [{ pid: 11, vid: 110, qty: 2 }] });
  await a.note({ kind: 'hm', v: 2, pv: 'abcdefgh1234', path: '/', dev: 'd', s: 700, c: [{ k: 'a', s: '#nav > ul:nth-of-type(1)', h: '/axle/', g: 'a|c=nav-i', z: 'n', x: 40, y: 50 }, { k: 'f', s: '#q', g: 'input|n=q', z: 'h', x: 5, y: 5, value: 'secret words' }] });
  let o = (await hq(S.base, '/api/feed/site/overview')).j;
  same([o.visitors, o.sessions, o.live, o.views], [1, 1, 1, 6], 'HQ reads one visitor, one visit, six pages'); // the four searches are pages too
  same(o.searches.map(x => [x.q, x.n, x.results > 0]).sort(), [['heim', 1, true], ['zzqqxx', 1, false]], 'searches are counted; one that holds an email address or a phone number is not kept');
  same(o.noResults.map(x => x.q), ['zzqqxx'], 'the search that found nothing is listed');
  { const x = shopper(S.base, PHONE, '203.0.113.40'); await x.get('/axle-builder/dana-60/'); await x.get('/vehicle/2020-jeep-wrangler/'); await x.get('/vehicle/2020-pat-example/'); await x.note({ kind: 'hi' }); const m = (await hq(S.base, '/api/feed/site/overview?days=2')).j.machines;
    same(m.map(r => [r.m, r.n]).sort(), [['2020 Jeep Wrangler', 1], ['Dana 60 axle', 1]], 'the axle builder and vehicle pages say which axle or vehicle; a made-up one is dropped'); new Database(S.file).prepare('DELETE FROM trk_human WHERE vid = ?').run(x.jar.bf_v); }
  same(o.topProducts.map(p => [p.name, p.views, p.people, p.carts, p.sold]), [['Dana 60 Differential Cover', 1, 1, 1, 2]], 'the part shows its views, carts and what sold here; a made-up part number is dropped');
  same(o.sources, [{ s: 'instagram · dana-60-reel', n: 1 }], 'the tagged link is the source'); same(o.devices, [{ d: 'Computer', n: 1 }], 'the device is known'); same(o.regions, [['Arizona', 1]], 'the region comes from the time zone');
  same([o.allOrders, o.allSales], [1, 400], 'orders count this store only, never the history copied from BigCommerce');
  same([o.carts.count, o.carts.active], [0, 1], 'a cart touched a minute ago is still being shopped');
  { const d = new Database(S.file); d.prepare('UPDATE carts SET at = ?').run(new Date(Date.now() - 2 * 3600000).toISOString()); d.close(); }
  o = (await hq(S.base, '/api/feed/site/overview?days=30')).j;
  same(o.carts.list.map(c => [c.value, c.items, c.lines, c.customer]), [[399.9, 2, [{ sku: 'D60-100', name: 'Dana 60 Differential Cover', qty: 2 }], null]], 'two hours later it is a cart left: parts and value, no name');
  const paid = await a.get('/order-status?o=1001&k=look1001&new=1'); await a.get('/order-status?o=1001&k=look1001&new=1');
  ok(paid.status === 200 && /Order #1001/.test(paid.text), 'the order page opens'); await sleep(80);
  o = (await hq(S.base, '/api/feed/site/overview')).j; same([o.funnel.productSessions, o.funnel.cartSessions, o.funnel.orders, o.funnel.sales, o.carts.count + o.carts.active], [1, 1, 1, 400, 0], 'the order counts once however often its page is opened, and the cart is gone');
  const m = (await hq(S.base, '/api/feed/site/marketing?days=30')).j;
  same(m.sources, [{ source: 'instagram', visits: 1, visitors: 1, carts: 1, orders: 1, sales: 399.9 }], 'marketing: the visit, the cart and the sale go to Instagram');
  same(m.tags.map(t => [t.tag, t.visits, t.orders, t.sources]), [['dana-60-reel', 1, 1, ['instagram']]], 'and to the tag on the link');
  const hp = (await hq(S.base, '/api/feed/site/heat/pages?days=30&dev=d')).j, hm = (await hq(S.base, '/api/feed/site/heat/page?path=/&days=30&dev=d')).j;
  same(hp.pages, [{ path: '/', views: 1, clicks: 2 }], 'heat map: the page and its clicks'); same(hm.targets.map(t => [t.k, t.h, t.n]).sort(), [['a', '/axle/', 1], ['f', '', 1]], 'each click is the link or field that was pressed');

  console.log('\nwhat is never kept');
  await a.get('/account/orders/1001'); await a.get('/checkout'); await a.get('/dealer/papers?t=private-token'); await sleep(80);
  { const d = new Database(S.file, { readonly: true }), all = ['trk', 'trk_human', 'carts', 'hm2', 'meta', 'trk_auto'].map(t => JSON.stringify(d.prepare('SELECT * FROM ' + t).all())).join('\n');
    for (const [w, why] of [['198.51.100.7', 'the IP address'], ['example.com', 'an email address'], ['Pat', 'a name'], ['888-4441', 'a phone number'], ['1001', 'an order number'], ['private-token', 'a private link'], ['secret words', 'words typed in a field']]) ok(!all.includes(w), `not in the file: ${why}`);
    ok(!fs.readdirSync(S.dir).some(f => f === 'store.db' && new Database(path.join(S.dir, f), { readonly: true }).prepare("SELECT 1 FROM sqlite_master WHERE name = 'trk'").get()), 'the counts are not in the store’s own database, so its backups do not grow'); d.close(); }

  console.log('\nwho is left out');
  const T = await boot(4472), n0 = async () => { const x = (await hq(T.base, '/api/feed/site/overview')).j; return [x.visitors, x.botVisitors]; };
  const bot = shopper(T.base, 'Googlebot/2.1'); await bot.get('/'); await bot.note({ kind: 'hi' }); ok(!bot.jar.bf_v, 'a search robot gets no cookie');
  const seen = shopper(T.base); await seen.get('/?hm=1'); await seen.note({ kind: 'hi' }); ok(!seen.jar.bf_v, 'Ballistic HQ looking at a page is not a visit');
  { const before = new Database(path.join(T.dir, 'store.db')); await fetch(T.base + '/part-11/?hm=1', { headers: { 'x-hq-key': KEY, 'User-Agent': 'node' } }); same(before.prepare('SELECT views FROM products WHERE id = 11').get().views, 0, 'nor a view of the part'); before.close(); }
  const admin = shopper(T.base); admin.jar.bf_admin = 'signed-in'; await admin.get('/'); await admin.note({ kind: 'hi' }); ok(!admin.jar.bf_v, 'a browser signed in to the store’s admin is not counted');
  const us = shopper(T.base); await us.get('/'); const back = await us.get('/part-11/?count=off&x=1'); same([back.status, back.loc, us.jar.bf_nc, us.jar.bf_v], [302, '/part-11/?x=1', '1', undefined], 'HQ’s button (?count=off) marks the browser, drops its cookies and lands on the same page');
  await us.get('/'); await us.note({ kind: 'hi' }); ok(!us.jar.bf_v, 'from then on that browser is not counted'); await us.get('/?count=on'); await us.get('/'); ok(us.jar.bf_v, '?count=on takes it back');
  same((await shopper(T.base).get('//evil.example/?count=off')).loc?.startsWith('//') || false, false, 'the switch cannot send anyone to another website');
  same((await n0())[0], 0, 'none of them is a visitor');
  for (let i = 0; i < 9; i++) { const b = shopper(T.base, PC + ' burst', '192.0.2.9'); await b.get('/'); await b.note({ kind: 'hi' }); } const real = shopper(T.base, PHONE); await real.get('/', { Referer: 'https://www.google.com/' }); await real.note({ kind: 'hi' });
  { const x = (await hq(T.base, '/api/feed/site/overview')).j; same([x.visitors, x.burstVisitors, x.sources, x.devices], [1, 9, [{ s: 'google.com', n: 1 }], [{ d: 'Phone', n: 1 }]], 'nine brand-new one-page visits from one place in a minute are a robot; the shopper from Google still counts'); }

  console.log('\nwho can read it');
  for (const p of ['caps', 'overview', 'marketing', 'heat/pages', 'heat/page?path=/']) { const u = '/api/feed/site/' + p, no = await hq(T.base, u, ''), bad = await hq(T.base, u, KEY.replace('9', '8')), good = await hq(T.base, u); ok(no.status === 401 && bad.status === 401 && good.status === 200 && good.cache === 'no-store', `${p}: only with HQ’s key`); }
  same((await hq(T.base, '/api/feed/site/caps')).j, { ok: true, v: 1, has: ['overview', 'heat', 'frame', 'marketing'] }, 'HQ is told which screens this site can fill'); same((await hq(T.base, '/api/feed/site/heat/page?path=//x')).status, 400, 'a path that is not a page is refused');
  ok((await shopper(T.base).get('/privacy-policy/')).text.includes('How we count visits') && (await shopper(T.base).get('/privacy-policy/')).text.includes('We keep your order private'), 'the privacy page says what is counted, under its own words');

  console.log('\nthe store never depends on it');
  const O = await boot(4473, { VISITS: 'off' }), off = shopper(O.base), oh = await off.get('/part-11/');
  ok(oh.status === 200 && !off.jar.bf_v && !/hm\.js/.test(oh.text) && !fs.existsSync(O.file) && (await hq(O.base, '/api/feed/site/caps')).status === 404 && (await off.note({ kind: 'hi' })) === 204, 'VISITS=off: pages open, no cookie, no recorder, no file, HQ gets 404 as today');
  ok(!(await off.get('/privacy-policy/')).text.includes('How we count visits'), 'and the privacy page is as before');
  const B = await boot(4474, {}, dir => fs.writeFileSync(path.join(dir, 'visits.db'), 'this is not a database, it is just a text file long enough to be read as one'.repeat(20))), bs = shopper(B.base);
  ok((await bs.get('/part-11/')).status === 200 && /Visitor counting is off/.test(B.out()), 'a damaged counting file switches counting off; the store runs');

  console.log('\nroom on the disk');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'visits-size-')), opt = { file: path.join(dir, 'visits.db'), prefix: 'bf', publicUrl: 'https://x.test', secret: 's', maxMB: 5, cartNow: () => null };
  let V = visits(opt); const day = d => new Date(Date.now() - d * 864e5).toISOString(), put = V.db.prepare("INSERT INTO trk (t, vid, sid, kind, path, device, ua, iph) VALUES (?, ?, ?, 'view', '/some/part/page/', 'Phone', ?, 'abcdef123456')");
  V.db.transaction(() => { for (let i = 0; i < 40000; i++) put.run(day(200 - i / 210), 'v' + String(i % 9000).padStart(9, '0'), 's' + String(i % 20000).padStart(9, '0'), i % 3 ? '' : PC); })();
  const was = V.status().mb; const per = Math.round(was * 1048576 / 40000); V.tidy(); const is = V.status(), left = V.db.prepare('SELECT MAX(t) t, COUNT(*) n FROM trk').get(), disk = fs.statSync(opt.file).size / 1048576;
  ok(was > 5 && is.mb <= 5 && disk < 6, `at its limit it drops the oldest and gives the room back (${was} MB → ${is.mb} MB, file ${disk.toFixed(1)} MB, ${per} bytes a record)`); ok(left.n > 5000 && Date.now() - Date.parse(left.t) < 12 * 864e5, 'the newest records stay');
  const ph = V.db.prepare("SELECT COUNT(*) n FROM trk WHERE iph != '' AND t < ?").get(day(3.1)).n; same(ph, 0, 'scrambled addresses are blank after 3 days');
  put.run(day(400), 'vold000000', 'sold000000', ''); V.tidy(); same(V.db.prepare("SELECT COUNT(*) n FROM trk WHERE vid = 'vold000000'").get().n, 0, 'nothing older than 13 months is kept'); V.close();
  V = visits({ ...opt, lowDisk: Infinity }); const app = express(); app.use(express.json()); app.use(V.middleware); app.post('/api/e', V.beacon); app.get('*', (q, r) => r.type('html').send('<p>page')); const srv = app.listen(4475), b4 = V.db.prepare('SELECT COUNT(*) n FROM trk').get().n, lo = shopper('http://127.0.0.1:4475');
  ok((await lo.get('/')).status === 200 && (await lo.note({ kind: 'hi' })) === 204 && V.db.prepare('SELECT COUNT(*) n FROM trk').get().n === b4 && /nearly full/.test(V.status().paused), 'with the disk nearly full, pages open and nothing is written'); srv.close(); V.close();
  ok(personal('a@b.com') && personal('4111 1111 1111 1111') && !personal('yukon 012345678905') && !personal('dana 60 35 spline'), 'part numbers and bar codes are not mistaken for people'); same(burstVids([]).length, 0, 'no visits, no bursts');
} catch (e) { console.error(e); failed++; } finally { kids.forEach(k => k.kill()); }
console.log(failed ? `\n${failed} FAILED` : '\nall passed'); process.exit(failed ? 1 : 0);
