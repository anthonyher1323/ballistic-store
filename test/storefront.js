// Storefront test: starts the fake BigCommerce, a fake "live site" sitemap and the store itself in a temp folder,
// then checks the pages shoppers and Google use. Run: node test/storefront.js  (also part of npm test)
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { fileURLToPath } from 'node:url';
import { zoneOf, famOf, rankForProduct } from '../lib/axle.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4391, LIVE = 4392, base = `http://localhost:${PORT}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'storefront-'));
let failed = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`); if (!cond) failed++; };
const get = async (p, o = {}) => { const r = await fetch(base + p, { redirect: 'manual', ...o }); return { status: r.status, loc: r.headers.get('location'), text: await r.text() }; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// a stand-in for the live store's sitemap: one address we answer, one saved redirect, one hidden product, one unknown
const sm = list => `<?xml version="1.0"?><urlset>${list.map(u => `<url><loc>http://localhost:${LIVE}${u}</loc></url>`).join('')}</urlset>`;
const live = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); res.setHeader('Content-Type', 'application/xml');
  if (u.pathname !== '/xmlsitemap.php') { res.statusCode = 404; return res.end(); }
  const type = u.searchParams.get('type');
  if (!type) return res.end(`<sitemapindex>${['products', 'categories', 'pages', 'news'].map(t => `<sitemap><loc>http://localhost:${LIVE}/xmlsitemap.php?type=${t}&amp;page=1</loc></sitemap>`).join('')}</sitemapindex>`);
  res.end(sm({ products: ['/forged-chromoly-2-63-in-ballistic-joint/', '/old-joint-page/', '/old-bracket/', '/a-part-that-only-the-live-site-has/'], categories: ['/steering/', '/Dana-60-Specific/'], pages: ['/about-us/', '/'], news: ['/blog/test-driver-wins-again/'] }[type] || []));
}).listen(LIVE);

const kids = [];
const run = (file, env = {}) => { const c = spawn(process.execPath, [file], { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); kids.push(c); let out = ''; c.stdout.on('data', d => out += d); c.stderr.on('data', d => out += d); c.out = () => out; return c; };
const bcUp = await fetch('http://localhost:9995/img/1-0.svg').then(r => r.ok).catch(() => false);
if (!bcUp) run('test/mock-bc.js');
const store = run('server.js', { DATA_DIR: tmp, PORT: String(PORT), ADMIN_EMAIL: 'me@test.com', ADMIN_PASSWORD: 'supersecret123', SESSION_SECRET: 'test', HQ_LINK_KEY: 'test-hq-link-key-0123456789', BC_STORE_HASH: 'test', BC_ACCESS_TOKEN: 'test-token', REFRESH_HOURS: '0', REFRESH_START_MS: '8000', CHANNELS_START_MS: '3000', LEVELS_START_MS: '5000', SHIPSTATION_API_KEY: 'test-key', SHIPSTATION_API_SECRET: 'test-secret', SHIPSTATION_BASE: 'http://localhost:9995/ss',
  BC_API_BASE: 'http://localhost:9995', LIVE_SITE: `http://localhost:${LIVE}`, PUBLIC_URL: base, STRIPE_SECRET_KEY: '', STRIPE_PUBLISHABLE_KEY: '', GMAIL_USER: '', HQ_STOCK_KEY: '' });

try {
  let n = 0;
  for (let i = 0; i < 80 && n < 10; i++) { await sleep(250); n = await fetch(base + '/healthz').then(r => r.json()).then(j => j.products).catch(() => 0); }
  ok(n >= 10, `store started and copied the test catalog (${n} products)`);
  for (let i = 0; i < 40; i++) { await sleep(250); if (/product photos saved|Images:/.test(store.out())) break; }

  console.log('\nthe new look');
  const home = await get('/');
  ok(home.status === 200, 'home page opens');
  ok(/\/s\/bf2\.css\?v=/.test(home.text) && /\/s\/store\.css\?v=/.test(home.text), 'home page loads the base styles and the 2026 look on top');
  ok(/<a class="logo"[^>]*><img src="\/s\/logo-96\.png"/.test(home.text), 'header shows the real Ballistic logo file, not text');
  ok(/class="ymm-f hero-ymm"/.test(home.text) && /id="ymmForm"/.test(home.text), 'year / make / model picker is in the header bar and on the home page');
  ok(/Shop by axle/.test(home.text) && /href="\/axle-builder\/dana-60\/"/.test(home.text), 'home page offers shop by axle with a link to the Dana 60 builder');
  for (const f of ['bf2.css', 'store.css', 'store.js', 'fonts/archivo-wdth.woff2', 'fonts/archivo-wdth-italic.woff2', 'fonts/mono.woff2', 'logo-96.png']) ok((await get('/s/' + f)).status === 200, `/s/${f} is served`);

  console.log('\nmenu');
  const navHtml = home.text.slice(home.text.indexOf('<ul class="nav-l">'), home.text.indexOf('</nav>'));
  const tops = [...navHtml.matchAll(/<li class="nav-i[^"]*"><a[^>]*href="([^"]+)"/g)].map(m => m[1]);
  ok(tops[0] === '/axle-builder/', 'first menu item is Shop by axle');
  ok(!tops.includes('/drivetrain/axles/'), 'a category under a hidden parent is not its own top-level menu item');
  ok(/<span class="mega-h">Drivetrain<\/span><a href="\/drivetrain\/axles\/">Axles<\/a>/.test(navHtml), 'it sits under More parts, grouped by the hidden parent’s name');
  ok((await get('/drivetrain/axles/')).status === 200 && (await get('/more-parts/')).status === 200, 'its own page and the More parts page open');

  console.log('\naxle builder');
  ok((await get('/axle-builder')).loc === '/axle-builder/', '/axle-builder forwards to /axle-builder/');
  const idx = await get('/axle-builder/');
  ok(idx.status === 200 && ['dana-60', 'dana-44', '14-bolt', 'rockwell', 'toyota', 'jeep'].every(s => idx.text.includes(`/axle-builder/${s}/`)), 'axle index lists every axle and platform that has parts');
  const d60 = await get('/axle-builder/dana-60/');
  ok(d60.status === 200 && /<h1 class="shout">Dana 60<\/h1>/.test(d60.text), 'Dana 60 builder opens');
  ok(/class="spot on up[^"]*"[^>]*aria-label="Truss: 2 parts"/.test(d60.text), 'it opens on the truss spot, with both trusses');
  ok(/Selected component · Truss/.test(d60.text) && /Dana 60 Front Truss/.test(d60.text) && /data-quick="120"/.test(d60.text), 'selected part panel shows the best-selling truss with an Add to cart button');
  const rear = await get('/axle-builder/dana-60/?end=rear');
  ok(/<h1 class="shout">Dana 60 Rear<\/h1>/.test(rear.text) && /Dana 60 Rear Truss/.test(rear.text) && !/Dana 60 Front Truss/.test(rear.text) && /Drawing of a rear axle/.test(rear.text), 'Rear shows the rear truss on the rear axle drawing and leaves the front truss out');
  ok(/Universal Dana 60 Differential Cover/.test((await get('/axle-builder/dana-60/?end=rear&part=cover')).text), 'a part that says neither front nor rear shows on both ends');
  ok(/Fits Dana 60/.test(d60.text), 'it says the part fits the axle (the catalog files it under Dana 60 Specific)');
  ok(/<link rel="canonical" href="[^"]*\/axle-builder\/dana-60\/">/.test(d60.text) && !/name="robots" content="noindex"/.test(d60.text), 'the plain builder address is the one Google indexes');
  const cov = await get('/axle-builder/dana-60/?part=cover');
  ok(/Selected component · Diff cover/.test(cov.text) && /Universal Dana 60 Differential Cover/.test(cov.text) && /name="robots" content="noindex"/.test(cov.text), '?part=cover selects the diff cover and is not indexed');
  const brk = await get('/axle-builder/dana-60/?part=brake');
  ok(/Choose options<\/a>/.test(brk.text) && !/data-quick="124"/.test(brk.text), 'a part with options sends the shopper to its page instead of adding blindly');
  ok((await get('/axle-builder/no-such-axle/')).status === 404, 'an unknown axle is a 404, not an empty page');
  const jeep = await get('/axle-builder/jeep/');
  ok(jeep.status === 200 && !/class="axle-art"/.test(jeep.text.slice(jeep.text.indexOf('id="builder"'))) && /Made for Jeep/.test(jeep.text), 'a platform that is not an axle (Jeep) gets its parts by spot with no axle drawing');
  const api = await fetch(base + '/api/axle/dana-60').then(r => r.json());
  const names = api.spots.flatMap(s => s.parts.map(p => p.name));
  ok(api.total === 11 && names.length === 11 && new Set(names).size === 11, 'every Dana 60 part is listed exactly once across the spots');
  ok(api.addedByName === 1 && names.includes('D60 Weld-On Axle Tube Seal Housing (test)') && !names.includes('Yukon Dana 60 Test Seal Not Filed'), 'a Ballistic part whose name names the axle is included even when it is not filed under it; another brand’s is not');
  ok(!names.some(x => /Dana 44|Old Bracket/.test(x)), 'no part from another axle and no hidden part is shown');
  ok(api.spots.find(s => s.spot === 'More for this axle')?.parts[0]?.name === 'Dana 60 Spacer Plate', 'a part that matches no spot is still listed, under More for this axle');
  const want = { 'Dana 60 Rear Truss': 'truss', 'Dana 60 Shave Kit': 'shave', 'Universal Dana 44 Differential Cover': 'cover', 'Dana 44 High Steer Arm(s) without Hardware': 'steer', 'Toyota 8" Pinion Guard': 'pinion',
    'Dana 60 Disc Brake Brackets (Pair)': 'brake', 'Adjustable Coil Buckets (Pair)': 'mount', 'Yukon Gear Replacement Pinion Seal For Dana 44HD / Dana 60': 'gears', 'Ballistic Logo Tee': 'other',
    'Dana 60 Rear Differential Cover WITH TRUSS RING': 'cover', 'Ford Kingpin Dana 60 Front Truss / Ram mount / Diff Cover': 'truss', 'Yukon Gear Hardcore Drive Flange Kit For Dana 60': 'hub', 'D60 Springless Cap Conversion Kit': 'steer',
    'Yukon Gear Replacement King-Pin Kit For Dana 60 - One Side (Pin/Bushing/Seals/Bearings/Spring/Cap)': 'steer', 'Yukon Gear Replacement Baffle For Dana 60': 'other',
    'Standard Ford Super Duty 2005+ (Coil Sprung) Dana 60 Front Truss w/ Diff Cover Tie In': 'truss', 'Dana 60 King Pin - Coil Over / Shock Mount And Gusset': 'mount', 'Dana 60 Kingpin Bushings Billet Bronze Or Synthetic Bushings': 'steer',
    'Dana 60 Shave Kit for Kingpin axles - MRK2': 'shave', 'Dana 60 High Steer Kit for Kingpin Axles': 'steer', 'Leaf Spring Perch (Pair)': 'mount' };
  for (const [name, z] of Object.entries(want)) ok(zoneOf(name) === z, `“${name}” sorts to ${z}`);

  const pics = await fetch(base + '/healthz/pictures').then(r => r.json());
  ok(typeof pics.noPicture === 'number' && Array.isArray(pics.none) && pics.none.every(r => r.name && r.url) && typeof pics.notOnOurDisk === 'number', 'the missing picture list gives a name and address for each product without a photo');

  console.log('\nold addresses still answer (search traffic)');
  ok((await get('/forged-chromoly-2-63-in-ballistic-joint/')).status === 200, 'a product keeps its BigCommerce address');
  ok((await get('/forged-chromoly-2-63-in-ballistic-joint')).loc === '/forged-chromoly-2-63-in-ballistic-joint/', 'the same address without the last slash forwards (301)');
  ok((await get('/catalog/axle-wheel-tire-steering/steering/high-steer-kits/')).status === 200, 'a category keeps its BigCommerce address');
  ok((await get('/old-joint-page/')).loc === '/forged-chromoly-2-63-in-ballistic-joint/', 'a redirect saved in BigCommerce still forwards');
  const oldJoint = await get('/old-joint-page/');
  ok(oldJoint.status === 301 && /forged-chromoly-2-63-in-ballistic-joint/.test(oldJoint.loc || '') && (await get('/other-storefront-old/')).status === 404, 'old addresses of this storefront still forward; another storefront\'s forwards are not copied');
  const hiddenPage = await get('/return-and-refund-policies/');
  ok(hiddenPage.status === 200 && hiddenPage.text.includes('returned within 30 days of delivery'), 'a page hidden from BigCommerce\'s menu still answers at its address, as it does on the live site');
  const about = await get('/about-us/');
  ok(about.text.includes('built off-road parts in Tucson since 2005') && !about.text.includes('other storefront (test)') && (await get('/other-storefront-warranty/')).status === 404, 'About Us is this storefront\'s own page; pages of another storefront in the same account are not copied');
  ok((await get('/about-us/')).status === 200 && (await get('/search.php?search_query=truss')).status === 301 && (await get('/cart.php')).status === 301, 'pages answer; /search.php and /cart.php forward to the new search and cart');
  const smx = await get('/sitemap.xml');
  ok(smx.text.includes(`${base}/axle-builder/dana-60/`) && smx.text.includes(`${base}/dana-60-front-truss/`), 'sitemap lists products and the axle builder pages');

  console.log('\nnews');
  const post = await fetch(base + '/blog/test-driver-wins-again/'), postHtml = await post.text();
  ok(post.status === 200 && /Test Driver Wins Again/.test(postHtml) && /March 9, 2025/.test(postHtml) && /first place on Ballistic joints/.test(postHtml), 'a news post from the live store answers at its old address with its date and text');
  const newsHtml = await fetch(base + '/blog/').then(r => r.text());
  ok(/href="\/blog\/test-driver-wins-again\/"/.test(newsHtml) && /joints\u2014again/.test(newsHtml) && !/&amp;mdash/.test(newsHtml) && /href="\/blog\/">News</.test(home.text), 'the news page lists it and the footer links to News');
  ok((await fetch(base + '/sitemap.xml').then(r => r.text())).includes('/blog/test-driver-wins-again/'), 'the sitemap lists the news post');

  console.log('\naddress check against the live sitemap');
  await get('/healthz/addresses?run=1');
  let ac = null;
  for (let i = 0; i < 40 && !ac; i++) { await sleep(200); ac = (await fetch(base + '/healthz/addresses').then(r => r.json())).last; }
  ok(ac && ac.ok === true, 'address check ran' + (ac && !ac.ok ? ': ' + ac.error : ''));
  ok(ac?.liveAddresses === 9 && ac.answeredSame === 6 && ac.answeredByRedirect === 1, `9 live addresses: 6 answered at the same address, 1 by a saved redirect (got ${ac?.answeredSame}/${ac?.answeredByRedirect} of ${ac?.liveAddresses})`);
  ok(ac?.hiddenHere === 1 && ac.hidden[0].path === '/old-bracket' && ac.missingHere === 1 && ac.missing[0].path === '/a-part-that-only-the-live-site-has', 'it names the hidden product and the address this store lacks');

  console.log('\ncatalog refresh from BigCommerce until launch');
  let rc = null; const firstCopy = (await fetch(base + '/healthz/catalog').then(r => r.json())).lastCopy;
  for (let i = 0; i < 80; i++) { rc = await fetch(base + '/healthz/catalog').then(r => r.json()); if (rc.copy?.lastRefresh && !rc.copy.running && rc.photosOnOurDisk === rc.photos) break; await new Promise(r => setTimeout(r, 500)); }
  ok(rc.copy?.connected === true && rc.copy.nightly === true, 'the store says it follows BigCommerce every night while it is not launched');
  ok(rc.copy?.lastRefresh?.ok === true && rc.copy.error === '' && rc.lastCopy >= firstCopy, 'a copy older than the limit is refreshed by itself after start (' + JSON.stringify(rc.copy?.lastRefresh) + ')');
  ok(rc.products === n, 'the refresh leaves the same products in place');
  const other = await fetch(base + '/search?q=Not+Filed').then(r => r.text());
  ok(!/Yukon Dana 60 Test Seal Not Filed/.test(other), 'a product that only another storefront of the same BigCommerce account carries is not copied');
  const sf = rc.storefronts;
  ok(sf && sf.liveChannel === 1 && sf.channels.length === 2 && sf.liveChannelProducts === n && sf.ofThoseHere === n && sf.visibleHereNotOnLiveChannel === 0, 'it finds which BigCommerce storefront is the live site and how many products are on it (' + JSON.stringify(sf && { live: sf.liveChannel, n: sf.liveChannelProducts, err: sf.error }) + ')');
  ok(sf && sf.visibleHereNotOnLiveChannel >= 0 && !JSON.stringify(sf).match(/token|key/i), 'it counts products shown here that the live storefront does not carry, and holds no keys');

  console.log('\ncustomers and past orders: the live storefront only');
  let cs = null;
  for (let i = 0; i < 60; i++) { cs = (await fetch(base + '/healthz/customers?run=1').then(r => r.json())).last; if (cs?.ok && cs.customers.copied >= 2) break; await new Promise(r => setTimeout(r, 500)); }
  ok(cs?.ok && cs.liveChannel === 1 && cs.orders.copied === 2 && cs.orders.onLiveStorefront === 2 && cs.orders.fromOtherStorefronts === 0, 'only the live storefront’s past orders are copied; the other storefront’s order is left out (' + JSON.stringify(cs?.orders || cs) + ')');
  ok(cs?.ok && cs.customers.copied === 2 && cs.customers.onLiveStorefront === 2 && cs.customers.fromOtherStorefronts === 0 && cs.customers.boughtOnLive === 2 && cs.customers.signedUpOnLive === 1, 'customers who signed up or bought on the live storefront are copied; one who only used the other storefront is not (' + JSON.stringify(cs?.customers) + ')');
  ok(!JSON.stringify(cs).match(/@|desertrigs|Ruiz|Speedway/i), 'the customer count page holds counts only: no email, name or address');

  console.log('\ndealer levels and a dealer’s own price');
  let dl = null;
  for (let i = 0; i < 60; i++) { dl = (await fetch(base + '/healthz/customers').then(r => r.json())).dealerLevels; if (dl?.set?.ok) break; await sleep(500); }
  ok(dl?.set?.ok && [5, 10, 15, 20, 25, 30, 35].every(n => dl.levels.some(l => l.id === 'off-' + n && !l.fromBigCommerce && l.hasPercent && l.dealers === 0)), 'seven levels, 5 to 35% off, and no dealer is put on one by default');
  ok(dl && !dl.levels.some(l => l.id === 'distributor' || l.id === 'shop') && dl.levels.find(l => l.id === 'dealer')?.fromBigCommerce === true && dl.levels.find(l => l.id === 'dealer').dealers === 1, 'the made-up levels are gone; a BigCommerce customer group stays a level with its dealer on it');
  ok(dl && !JSON.stringify(dl.levels).match(/"discount"|"name"|"pct"/), 'the counts page shows no percents and no names');
  const tdb = new Database(path.join(tmp, 'store.db'));
  const mk = (email, tier) => tdb.prepare("INSERT INTO customers (email, name, company, type, dealer_status, tier, created) VALUES (?, 'T', 'Test Dealer', 'dealer', 'approved', ?, '2026-12-24')").run(email, tier).lastInsertRowid;
  const sgn = x => crypto.createHmac('sha256', 'test:cust').update(x).digest('base64url');
  const ck = cid => { const p64 = Buffer.from(JSON.stringify({ cid: Number(cid), exp: Date.now() + 600000 })).toString('base64url'); return { headers: { cookie: 'bf_cust=' + encodeURIComponent(p64 + '.' + sgn(p64)) } }; };
  const c15 = mk('level15@test.example', 'off-15'), c0 = mk('nolevel@test.example', '');
  tdb.close();
  const retail = (await fetch(base + '/api/sku?q=BF-D44C').then(r => r.json()))[0];
  const d15 = (await fetch(base + '/api/sku?q=BF-D44C', ck(c15)).then(r => r.json()))[0], d0 = (await fetch(base + '/api/sku?q=BF-D44C', ck(c0)).then(r => r.json()))[0];
  ok(retail && retail.dealer === undefined && d15 && Math.abs(d15.dealer - Math.round(retail.price * 85) / 100) < 0.011 && d15.price === retail.price, `a dealer on the 15% level gets 15% off next to the part number in quick order (${d15?.dealer} of ${retail?.price})`);
  ok(d0 && d0.dealer === d0.price, 'a dealer with no level set gets no percent off');
  const cardP = await fetch(base + '/api/prices?ids=' + d15.pid, ck(c15)).then(r => r.json());
  ok(Math.abs(cardP.prices?.[d15.pid]?.min - d15.dealer) < 0.011, 'the same dealer price is what the listing cards show next to the part number');
  const sjs = fs.readFileSync(path.join(root, 'public/store.js'), 'utf8');
  ok(/Ship to your customer/.test(sjs) && /Shipping charges/.test(sjs) && /data-ds=/.test(sjs), 'the dealer cart has a drop ship panel: the customer’s name and address, and the shipping charges');
  console.log('\nUPS rates through ShipStation');
  const rate = (address, lines = [{ pid: d15.pid, vid: d15.vid, qty: 2 }]) => fetch(base + '/api/ship/rates', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lines, address }) }).then(r => r.json());
  const ups = await rate({ postal_code: '85001', state: 'AZ', city: 'Phoenix' });
  ok(ups.live === true && ups.options.length === 2 && ups.options[0].id === 'ups:ups_ground' && ups.options[0].name === 'UPS Ground' && ups.options[0].amount > 16 && ups.options[1].amount > ups.options[0].amount, 'with a ZIP and state the store shows UPS services and prices from ShipStation, cheapest first (' + JSON.stringify(ups.options.map(o => o.name + ' ' + o.amount)) + ')');
  ok(!ups.options.some(o => /usps/i.test(o.id)), 'only UPS is asked, not the other carriers in ShipStation');
  const biz = await rate({ postal_code: '85001', state: 'AZ', company: 'A Shop' });
  ok(biz.live && Math.abs(ups.options[0].amount - biz.options[0].amount - 4.5) < 0.011, 'a business address is quoted without the home delivery charge');
  const bad = await rate({ postal_code: '00000', state: 'AZ' }), none = await rate({ postal_code: '', state: '' });
  ok(bad.live === false && bad.options.some(o => o.id === 'ground') && none.live === false && none.options.some(o => o.id === 'ground'), 'when ShipStation cannot quote, or no ZIP is in yet, the store’s own weight table is shown');
  const hz = await fetch(base + '/healthz/catalog').then(r => r.json());
  ok(hz.upsRates?.connected === true && !JSON.stringify(hz.upsRates).match(/test-key|test-secret/), 'the counts page says ShipStation is connected and shows no keys');
  const tdb2 = new Database(path.join(tmp, 'store.db'));
  const cNet = tdb2.prepare("INSERT INTO customers (email, name, company, type, dealer_status, tier, terms, terms_days, created) VALUES ('net30@test.example', 'T', 'Test Dealer Net', 'dealer', 'approved', 'off-15', 'net', 30, '2026-12-24')").run().lastInsertRowid;
  tdb2.close();
  const term = body => fetch(base + '/api/checkout/terms', { method: 'POST', headers: { 'content-type': 'application/json', ...ck(cNet).headers }, body: JSON.stringify(body) }).then(r => r.json());
  const addr = { name: 'Sample Customer', line1: '1 Test St', city: 'Phoenix', state: 'AZ', postal_code: '85001' };
  const needDay = new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10);
  const early = await term({ lines: [{ pid: d15.pid, vid: d15.vid, qty: 1 }], method: 'ups:ups_ground', address: { name: 'Shop', line1: '2 Test St', city: 'Tucson', state: 'AZ', postal_code: '85705' } });
  await fetch(base + '/api/hq/ping', { headers: { 'x-hq-key': 'test-hq-link-key-0123456789', 'x-hq-review': '1' } });
  const upsOrder = await term({ lines: [{ pid: d15.pid, vid: d15.vid, qty: 2 }], method: 'ups:ups_ground', dropship: true, po: 'PO-2', address: addr, needBy: needDay });
  const tdb3 = new Database(path.join(tmp, 'store.db'), { readonly: true });
  const orow = upsOrder.id ? tdb3.prepare('SELECT shipping, shipping_method, dropship, payment, total, subtotal, tax FROM orders WHERE id = ?').get(upsOrder.id) : null;
  tdb3.close();
  ok(orow && orow.shipping === ups.options[0].amount && orow.shipping_method === 'UPS Ground' && orow.dropship === 1 && orow.payment === 'terms' && Math.abs(orow.total - orow.subtotal - orow.shipping - orow.tax) < 0.011 && Math.abs(orow.tax - Math.round(orow.subtotal * 8.7) / 100) < 0.011, 'a drop ship order on account is charged the UPS rate the store asked for itself, plus Arizona sales tax for a dealer who is not tax-exempt (' + JSON.stringify(orow) + ')');
  const tdb3b = new Database(path.join(tmp, 'store.db'), { readonly: true });
  const need1 = upsOrder.id ? tdb3b.prepare('SELECT need_by FROM orders WHERE id = ?').get(upsOrder.id).need_by : null;
  const book1 = JSON.parse(tdb3b.prepare('SELECT addresses FROM customers WHERE id = ?').get(cNet).addresses || '[]');
  tdb3b.close();
  ok(need1 === needDay, 'a dealer’s need-by date is kept on the order (' + need1 + ')');
  ok(book1.length === 1 && book1[0].dropship === true && book1[0].name === 'Sample Customer' && book1[0].postal_code === '85001', 'the customer a dealer drop shipped to is saved for next time (' + JSON.stringify(book1.map(a => [a.name, a.dropship])) + ')');
  const pastNeed = await term({ lines: [{ pid: d15.pid, vid: d15.vid, qty: 1 }], method: 'ups:ups_ground', dropship: true, address: addr, needBy: '2020-01-01' });
  const tdb3c = new Database(path.join(tmp, 'store.db'), { readonly: true });
  const need2 = pastNeed.id ? tdb3c.prepare('SELECT need_by FROM orders WHERE id = ?').get(pastNeed.id).need_by : 'no order';
  const book2 = JSON.parse(tdb3c.prepare('SELECT addresses FROM customers WHERE id = ?').get(cNet).addresses || '[]');
  tdb3c.close();
  ok(pastNeed.id && !need2 && book2.length === 1, 'a need-by date in the past is dropped, and the same customer is not saved twice (' + need2 + ', ' + book2.length + ')');
  const fake = await term({ lines: [{ pid: d15.pid, vid: d15.vid, qty: 1 }], method: 'ups:made_up_service', dropship: true, address: addr });
  ok(/no longer available/.test(fake.error || ''), 'a UPS service the store did not quote is refused');

  console.log('\nthe link Ballistic HQ uses');
  const HK = { 'x-hq-key': 'test-hq-link-key-0123456789', 'content-type': 'application/json' };
  const hq = (p, o = {}) => fetch(base + p, { ...o, headers: { ...HK, ...(o.headers || {}) }, body: o.body ? JSON.stringify(o.body) : undefined }).then(async r => ({ status: r.status, j: await r.json().catch(() => ({})) }));
  const noKey = await fetch(base + '/api/hq/orders'), badKey = await fetch(base + '/api/hq/dealers', { headers: { 'x-hq-key': 'test-hq-link-key-012345678X' } });
  ok(noKey.status === 401 && badKey.status === 401 && (await hq('/api/hq/ping')).j.ok === true, 'orders and dealers are closed without the shared key and open with it');
  const o1 = await hq('/api/hq/orders');
  const mine = o1.j.orders?.find(o => o.id === upsOrder.id);
  ok(mine && mine.dropship === true && mine.po === 'PO-2' && mine.payment === 'terms' && mine.paid === false && mine.dealer?.company === 'Test Dealer Net' && mine.dealer?.level === 'off-15' && mine.items?.length === 1 && mine.ship?.name === 'Sample Customer' && mine.needBy === needDay, 'HQ reads an order with its dealer, PO, need-by date, drop ship flag, terms and ship-to (' + JSON.stringify(mine && { d: mine.dealer, po: mine.po }) + ')');
  ok(o1.j.orders.every(o => o.id !== 48050) && !('lookup' in (mine || {})), 'orders copied from BigCommerce and the customer’s private order link are not sent');
  const o2 = await hq('/api/hq/orders?cursor=' + o1.j.cursor);
  ok(o1.j.cursor && o2.j.orders.length === 0 && o2.j.more === false, 'reading again from where HQ stopped returns nothing new');
  // a PO on account waits for sales to confirm it in HQ
  ok(early.id && o1.j.orders.find(o => o.id === early.id)?.review === '', 'before HQ says it reviews POs, an order on account is not held');
  const pgReview = await fetch(base + '/account/orders/' + upsOrder.id, ck(cNet)).then(r => r.text());
  ok(mine?.review === 'pending' && /We have your PO/.test(pgReview) && /PO received/.test(pgReview), 'an order on account is marked for review, and its page tells the dealer Ballistic is reviewing the PO');
  const stockOf = () => { const d = new Database(path.join(tmp, 'store.db'), { readonly: true }); const r = d.prepare('SELECT p.inventory_tracking t, p.inventory_level pl, (SELECT inventory_level FROM variants WHERE id = ?) vl FROM products p WHERE p.id = ?').get(d15.vid, d15.pid); d.close(); return r.t === 'product' ? r.pl : r.t === 'variant' ? r.vl : null; };
  const stock0 = stockOf();
  const dc = await hq(`/api/hq/orders/${pastNeed.id}/status`, { method: 'POST', body: { event: 'declined', reason: 'Over the credit limit (test)', by: 'Tester' } });
  const stock1 = stockOf();
  ok(dc.j.changed === true && dc.j.order?.status === 'Cancelled' && dc.j.order?.review === 'declined' && (stock0 === null || stock1 === stock0 + 1), 'HQ turns a waiting PO down: the order is cancelled and its part goes back in stock (' + stock0 + ' to ' + stock1 + ')');
  const pgDeclined = await fetch(base + '/account/orders/' + pastNeed.id, ck(cNet)).then(r => r.text());
  ok(/was not accepted/.test(pgDeclined), 'the dealer’s order page says the order was not accepted');
  const cf = await hq(`/api/hq/orders/${upsOrder.id}/status`, { method: 'POST', body: { event: 'confirmed', by: 'Tester' } });
  const cf2 = await hq(`/api/hq/orders/${upsOrder.id}/status`, { method: 'POST', body: { event: 'confirmed' } });
  const dc2 = await hq(`/api/hq/orders/${upsOrder.id}/status`, { method: 'POST', body: { event: 'declined' } });
  const pgConfirmed = await fetch(base + '/account/orders/' + upsOrder.id, ck(cNet)).then(r => r.text());
  ok(cf.j.changed === true && cf.j.order?.review === 'confirmed' && cf2.j.changed === false && dc2.status === 409 && !/We have your PO/.test(pgConfirmed), 'HQ confirms a PO once; a confirmed PO cannot be turned down, and its page goes back to being packed');
  const o1b = await hq('/api/hq/orders?cursor=' + o1.j.cursor);
  o1.j.cursor = o1b.j.cursor || o1.j.cursor;
  const sh = await hq(`/api/hq/orders/${upsOrder.id}/status`, { method: 'POST', body: { event: 'shipped', carrier: 'ups', tracking: '1ZTEST0001', by: 'Tester' } });
  const sh2 = await hq(`/api/hq/orders/${upsOrder.id}/status`, { method: 'POST', body: { event: 'shipped', carrier: 'ups', tracking: '1ZTEST0001' } });
  const o3 = await hq('/api/hq/orders?cursor=' + o1.j.cursor);
  ok(sh.j.changed === true && sh.j.order?.status === 'Shipped' && sh.j.order?.tracking === '1ZTEST0001' && sh2.j.changed === false && sh2.j.emailed === false, 'HQ marks an order shipped with its tracking number; saying it twice changes nothing and emails nobody twice');
  ok(o3.j.orders.length === 1 && o3.j.orders[0].id === upsOrder.id && o3.j.orders[0].status === 'Shipped', 'a changed order shows up on HQ’s next read');
  ok((await hq(`/api/hq/orders/${upsOrder.id}/status`, { method: 'POST', body: { event: 'deleted' } })).status === 400 && (await hq('/api/hq/orders/48050/status', { method: 'POST', body: { event: 'shipped' } })).status === 404, 'HQ can only say ready, shipped or picked up, and only for this store’s own orders');
  const pk = await hq(`/api/hq/orders/${upsOrder.id}/status`, { method: 'POST', body: { event: 'picked_up', by: 'Tester' } });
  const pk2 = await hq(`/api/hq/orders/${upsOrder.id}/status`, { method: 'POST', body: { event: 'picked_up' } });
  ok(pk.j.changed === true && pk.j.order?.status === 'Completed' && pk.j.emailed === false && pk2.j.changed === false, 'HQ closes an order as picked up, once, with no email');
  const dl1 = await hq('/api/hq/dealers');
  const dNet = dl1.j.dealers?.find(d => d.id === Number(cNet));
  ok(dNet && dNet.status === 'approved' && dNet.level === 'off-15' && dNet.terms === 'net' && dNet.owed > 0 && dNet.orders >= 1 && !dl1.j.dealers.some(d => d.email === 'jake@example.com') && dl1.j.levels.some(l => l.id === 'off-35'), 'HQ reads the dealers with level, terms, orders and what they owe; retail shoppers are not sent');
  const up = await hq(`/api/hq/dealers/${cNet}`, { method: 'PUT', body: { level: 'off-20', creditLimit: 5000, taxExempt: true, notes: 'set from HQ', by: 'Tester' } });
  const d20 = (await fetch(base + '/api/sku?q=BF-D44C', ck(cNet)).then(r => r.json()))[0];
  ok(up.j.ok && up.j.dealer.level === 'off-20' && up.j.dealer.creditLimit === 5000 && up.j.dealer.taxExempt === true && up.j.dealer.terms === 'net' && Math.abs(d20.dealer - Math.round(retail.price * 80) / 100) < 0.011, `a level set in HQ is the price that dealer sees on the website right away (${d20?.dealer} of ${retail?.price})`);
  ok((await hq(`/api/hq/dealers/${cNet}`, { method: 'PUT', body: { level: 'made-up' } })).status === 400 && (await hq(`/api/hq/dealers/${cNet}`, { method: 'PUT', body: { terms: 'free' } })).status === 400, 'a level or terms the store does not know is refused');
  const lv = await hq('/api/hq/levels');
  const renamed = await hq('/api/hq/levels', { method: 'PUT', body: { levels: lv.j.levels.filter(l => !l.fromBigCommerce).map(l => l.id === 'off-20' ? { ...l, name: 'Dealer' } : l) } });
  const dropped = await hq('/api/hq/levels', { method: 'PUT', body: { levels: lv.j.levels.filter(l => !l.fromBigCommerce && l.id !== 'off-20') } });
  ok(lv.j.inUse?.['off-20'] === 1 && renamed.j.levels?.find(l => l.id === 'off-20')?.name === 'Dealer' && renamed.j.levels.some(l => l.fromBigCommerce) && dropped.status === 409, 'HQ can rename a level; BigCommerce price-list levels are kept; a level with dealers on it cannot be dropped');
  const lk = await fetch(base + '/healthz/link').then(r => r.json());
  ok(lk.on === true && lk.lastOrdersRead && lk.lastWrite && !JSON.stringify(lk).match(/test-hq-link|@|Dealer Net/), 'the public link page says on and when HQ last read or wrote, and shows no key and nobody’s details');

  // while HQ is connected (it read this store minutes ago), the store's own admin leaves dealers, levels and shipping to HQ
  const lg = await fetch(base + '/admin/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'me@test.com', password: 'supersecret123' }) });
  const admCk = (lg.headers.getSetCookie?.() || []).map(c => c.split(';')[0]).join('; ');
  const adm = (m, u, b) => fetch(base + '/admin/api' + u, { method: m, headers: { cookie: admCk, 'content-type': 'application/json', 'x-requested-with': 'admin' }, body: b ? JSON.stringify(b) : undefined }).then(async r => ({ status: r.status, j: await r.json().catch(() => ({})) }));
  const dsh = await adm('GET', '/dashboard'), aOrd = await adm('GET', '/orders/' + early.id), bcId = (() => { const d = new Database(path.join(tmp, 'store.db'), { readonly: true }); const r = d.prepare("SELECT id FROM orders WHERE source = 'bigcommerce' LIMIT 1").get(); d.close(); return r && r.id; })(), aOld = bcId ? await adm('GET', '/orders/' + bcId) : null;
  ok(lg.status === 200 && dsh.j.hq === true && aOrd.j.hq === true && (!aOld || (aOld.status === 200 && aOld.j.hq === false)), 'the store admin knows HQ is connected, and marks this store’s own orders as HQ’s to ship (orders copied from BigCommerce are not)');
  const aShip = await adm('POST', '/orders/' + early.id + '/ship', { carrier: 'ups', tracking: '1ZNOPE', notify: false }), aReady = await adm('POST', '/orders/' + early.id + '/ready', {});
  const aSt = await adm('PUT', '/orders/' + early.id, { status: 'Shipped' }), aNote = await adm('PUT', '/orders/' + early.id, { notes: 'kept in the store admin' });
  const aAfter = await adm('GET', '/orders/' + early.id);
  ok(aShip.status === 409 && /HQ/.test(aShip.j.error || '') && aReady.status === 409 && aSt.status === 409 && aNote.status === 200 && aAfter.j.status === aOrd.j.status && !aAfter.j.tracking && aAfter.j.notes === 'kept in the store admin', 'with HQ connected the store admin cannot ship, ready or restatus that order, and still saves its notes');
  const aList = await adm('GET', '/customers?q=' + encodeURIComponent('Test Dealer Net') + '&f=');
  const aC = (aList.j.rows || []).find(c => c.id === Number(cNet)) || {};
  const same = { dealer_status: aC.dealer_status, tier: aC.tier || '', terms: aC.terms || 'card', terms_days: String(aC.terms_days || 30), credit_limit: String(aC.credit_limit || 0), tax_exempt: !!aC.tax_exempt };
  const aTier = await adm('PUT', '/customers/' + cNet, { ...same, tier: 'off-10', notes: 'x' }), aDeny = await adm('PUT', '/customers/' + cNet, { ...same, dealer_status: 'denied' }), aTerms = await adm('PUT', '/customers/' + cNet, { ...same, terms: 'card' });
  const aKeep = await adm('PUT', '/customers/' + cNet, { ...same, notes: 'note from the store admin' });
  const aC2 = ((await adm('GET', '/customers?q=' + encodeURIComponent('Test Dealer Net') + '&f=')).j.rows || []).find(c => c.id === Number(cNet)) || {};
  ok(aList.j.hq === true && aC.tier === 'off-20' && aTier.status === 409 && aDeny.status === 409 && aTerms.status === 409 && /Sales, then Dealers/.test(aTier.j.error || '') && aKeep.status === 200 && aC2.tier === 'off-20' && aC2.dealer_status === 'approved' && aC2.terms === 'net' && aC2.notes === 'note from the store admin', 'with HQ connected the store admin cannot change a dealer’s status, level or terms, and still saves a note');
  const tierKey = l => (l || []).map(t => [t.id, t.name, +t.discount].join(':')).join('|');
  const set0 = await adm('GET', '/settings');
  const setPut = await adm('PUT', '/settings', { dealerTiers: [{ id: 'off-99', name: 'Sneaky', discount: 90 }], returnDays: 31 });
  const set1 = await adm('GET', '/settings');
  ok(set0.j.hq === true && setPut.status === 200 && set1.j.returnDays === 31 && tierKey(set1.j.dealerTiers) === tierKey(set0.j.dealerTiers) && !JSON.stringify(set1.j.dealerTiers).includes('Sneaky'), 'with HQ connected the level list cannot be changed from the store admin; other settings still save');

  const placed = await fetch(base + '/api/checkout/terms', { method: 'POST', headers: { 'content-type': 'application/json', ...ck(c15).headers }, body: JSON.stringify({ lines: [{ pid: d15.pid, vid: d15.vid, qty: 1 }], method: 'ground', dropship: true, po: 'PO-1', address: { name: 'Sample Customer', line1: '1 Test St', city: 'Phoenix', state: 'AZ', postal_code: '85001' } }) }).then(r => r.json());
  ok(/terms/.test(placed.error || ''), 'a dealer without terms cannot place an order on account (' + (placed.error || 'no error') + ')');

  const pj = await get('/forged-chromoly-2-63-in-ballistic-joint/');
  ok(/id="skuPrice"/.test(pj.text) && /dl-yp/.test(fs.readFileSync(path.join(root, 'public/store.js'), 'utf8')), 'the product page and the cards have a place for the dealer’s price next to the part number');
  ok(/Net 30 accounts: accounting approval may take up to 1 business week\./.test((await get('/dealer')).text), 'the Dealers page says Net 30 approval by accounting may take up to 1 business week');

  console.log('\ndealer tax papers');
  const tdb5 = new Database(path.join(tmp, 'store.db'));
  const cApp = tdb5.prepare("INSERT INTO customers (email, name, company, created) VALUES ('newdealer@test.example', 'Ray', 'New Dealer Co', '2026-12-29')").run().lastInsertRowid;
  const cTax = tdb5.prepare("INSERT INTO customers (email, name, company, type, dealer_status, tier, terms, terms_days, created) VALUES ('taxed@test.example', 'T', 'Taxed Dealer', 'dealer', 'approved', 'off-15', 'net', 30, '2026-12-29')").run().lastInsertRowid;
  const netExempt = tdb5.prepare('SELECT tax_exempt FROM customers WHERE id = ?').get(cNet).tax_exempt;
  tdb5.close();
  const postC = (cid, p, body) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...ck(cid).headers }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, j: await r.json().catch(() => ({})) }));
  const appBody = { company: 'New Dealer Co', contact: 'Ray', phone: '5205550100', address: '1 Test Rd, Tucson, AZ', legalName: 'New Dealer Co LLC', ein: '98-7654321', taxId: 'TPT-123', resaleState: 'AZ' };
  const badEin = await postC(cApp, '/api/dealer/apply', { ...appBody, ein: '123-45' }), noCompany = await postC(cApp, '/api/dealer/apply', { ...appBody, company: ' ' });
  ok(noCompany.status === 400 && badEin.status === 400 && /9 digits/.test(badEin.j.error), 'a dealer application still needs the business details, and an EIN that is typed has to have 9 digits');
  const applied = await postC(cApp, '/api/dealer/apply', { ...appBody, certName: 'form 5000A.pdf', certData: 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 made-up').toString('base64') });
  const tdb6 = new Database(path.join(tmp, 'store.db'), { readonly: true });
  const rawApp = tdb6.prepare('SELECT application, dealer_status FROM customers WHERE id = ?').get(cApp); tdb6.close();
  ok(applied.j.ok && rawApp.dealer_status === 'pending' && !rawApp.application.includes('987654321') && !rawApp.application.includes('98-7654321') && /"ein4":"4321"/.test(rawApp.application) && /"einOnFile":true/.test(rawApp.application) && fs.existsSync(path.join(tmp, 'tax-papers.key')), 'the application saves, and the EIN is scrambled in the store’s database');
  const info = await fetch(base + '/api/dealer/info', ck(cApp)).then(r => r.json()), acct = await fetch(base + '/api/account', ck(cApp)).then(r => r.text());
  ok(info.papers?.cert === true && info.papers.ein === true && info.papers.ein4 === '4321' && !JSON.stringify(info).includes('7654321') && !acct.includes('einEnc') && !acct.includes('7654321'), 'the dealer’s own pages get “on file” and the last four digits, never the EIN');
  const dlp = await hq('/api/hq/dealers'), dApp = dlp.j.dealers.find(d => d.id === Number(cApp));
  ok(dApp && dApp.application.einOnFile === true && dApp.application.legalName === 'New Dealer Co LLC' && !JSON.stringify(dlp.j).includes('einEnc') && !JSON.stringify(dlp.j).includes('7654321'), 'HQ’s dealer list says the papers are on file without carrying the EIN');
  const pp = await hq(`/api/hq/dealers/${cApp}/papers`), ppNoKey = await fetch(base + `/api/hq/dealers/${cApp}/papers`);
  ok(pp.status === 200 && pp.j.ein === '98-7654321' && pp.j.legalName === 'New Dealer Co LLC' && pp.j.licNo === 'TPT-123' && pp.j.cert?.name === 'form 5000A.pdf' && Buffer.from(pp.j.cert.data, 'base64').toString().startsWith('%PDF') && ppNoKey.status === 401 && (await hq(`/api/hq/dealers/${c15}/papers`)).status === 404, 'only HQ, with the link key, can read a dealer’s papers in full; a dealer with none answers not found');
  const admList = await adm('GET', '/customers?q=newdealer');
  ok(admList.status === 200 && JSON.stringify(admList.j).includes('New Dealer Co LLC') && !JSON.stringify(admList.j).includes('einEnc') && !JSON.stringify(admList.j).includes('7654321'), 'the store’s own admin shows the application without the EIN');
  const later = await postC(cTax, '/api/dealer/papers', { ein: '11-1111111', certName: 'cert.png', certData: 'data:image/png;base64,' + Buffer.from('made-up').toString('base64') });
  const laterInfo = await fetch(base + '/api/dealer/info', ck(cTax)).then(r => r.json());
  ok(later.j.ok && later.j.got.join() === 'EIN,resale certificate' && laterInfo.papers.cert && laterInfo.papers.ein4 === '1111' && laterInfo.taxExempt === false && (await postC(cTax, '/api/dealer/papers', {})).status === 400 && (await postC(c15, '/api/dealer/papers', { ein: '123' })).status === 400, 'an approved dealer can send the certificate and EIN later; sending them does not make the dealer tax-exempt');
  const line2 = [{ pid: d15.pid, vid: d15.vid, qty: 2 }];
  const taxed = (await postC(cTax, '/api/checkout/terms', { lines: line2, method: 'ground', address: addr })).j;
  const exempt = (await postC(cNet, '/api/checkout/terms', { lines: line2, method: 'ground', address: addr })).j;
  const outOfState = (await postC(cTax, '/api/checkout/terms', { lines: line2, method: 'ground', address: { name: 'Sample Customer', line1: '1 Test St', city: 'El Paso', state: 'TX', postal_code: '79901' } })).j;
  const tdb7 = new Database(path.join(tmp, 'store.db'), { readonly: true });
  const trow = id => id ? tdb7.prepare('SELECT subtotal, shipping, tax, total FROM orders WHERE id = ?').get(id) : null, rT = trow(taxed.id), rE = trow(exempt.id), rO = trow(outOfState.id); tdb7.close();
  ok(rT && Math.abs(rT.tax - Math.round(rT.subtotal * 8.7) / 100) < 0.011 && rT.tax > 0 && Math.abs(rT.total - rT.subtotal - rT.shipping - rT.tax) < 0.011, 'an order on account from a dealer who is not tax-exempt is charged Arizona sales tax on the parts (' + JSON.stringify(rT || taxed) + ')');
  ok(netExempt === 1 && rE && rE.tax === 0 && Math.abs(rE.total - rE.subtotal - rE.shipping) < 0.011, 'a tax-exempt dealer’s order on account carries no tax (' + JSON.stringify(rE || exempt) + ')');
  ok(rO && rO.tax === 0, 'an order shipped to a state with no rate in Settings carries no tax (' + JSON.stringify(rO || outOfState) + ')');
  const sjs2 = fs.readFileSync(path.join(root, 'public/store.js'), 'utf8');
  ok(/Arizona Form 5000A/.test(sjs2) && /Sales tax is on because we don’t have your resale certificate on file and checked yet/.test(sjs2) && /id="tpf"/.test(sjs2), 'the dealer page can send the tax papers later, and the cart says why tax is on');

  console.log('\ntax papers from an emailed link');
  const plApf = sjs2.slice(sjs2.indexOf('id="apf"'), sjs2.indexOf("post('/api/dealer/apply'"));
  ok(plApf.length > 200 && !/name="ein"/.test(plApf) && !/name="legalName"/.test(plApf) && !/type="file"/.test(plApf) && /Once you’re approved we email you a button/.test(plApf), 'the application no longer asks for the EIN, license number or certificate; it says they are asked for after approval');
  const tdb8 = new Database(path.join(tmp, 'store.db'));
  const cLink = tdb8.prepare("INSERT INTO customers (email, name, company, created) VALUES ('linkdealer@test.example', 'Lee Buyer', 'Link Dealer Co', '2026-12-30')").run().lastInsertRowid;
  const cShopper = tdb8.prepare("INSERT INTO customers (email, name, company, created) VALUES ('shopper@test.example', 'S', '', '2026-12-30')").run().lastInsertRowid;
  tdb8.close();
  const plShort = await postC(cLink, '/api/dealer/apply', { company: 'Link Dealer Co', contact: 'Lee Buyer', phone: '5205550111', address: '2 Test Rd, Tucson, AZ' });
  const plShortInfo = await fetch(base + '/api/dealer/info', ck(cLink)).then(r => r.json());
  ok(plShort.status === 200 && plShort.j.ok && plShortInfo.status === 'pending' && plShortInfo.papers.ein === false && plShortInfo.papers.cert === false, 'an application with no tax papers goes through and waits for approval');
  const plMkNoKey = await fetch(base + `/api/hq/dealers/${cLink}/papers-link`, { method: 'POST' });
  const plMk = await hq(`/api/hq/dealers/${cLink}/papers-link`, { method: 'POST' }), plMkShopper = await hq(`/api/hq/dealers/${cShopper}/papers-link`, { method: 'POST' });
  const plTok = String(plMk.j.url || '').split('?t=')[1] || '';
  ok(plMkNoKey.status === 401 && plMk.status === 200 && /\/dealer\/papers\?t=[\w-]+\.[\w-]+$/.test(plMk.j.url) && plMk.j.email === 'linkdealer@test.example' && plMk.j.days === 14 && plMk.j.exp > Date.now() + 13 * 864e5 && plMkShopper.status === 404, 'only HQ, with the link key, can make a papers link, and only for a dealer account; it lasts 14 days');
  const plGet = t => fetch(base + '/api/dealer/papers-link?t=' + t).then(async r => ({ status: r.status, j: await r.json().catch(() => ({})), text: '' }));
  const plPost = (t, body) => fetch(base + '/api/dealer/papers-link?t=' + t, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async r => ({ status: r.status, j: await r.json().catch(() => ({})) }));
  const plLi = await plGet(plTok), plPage = await get('/dealer/papers?t=' + plTok);
  ok(plLi.status === 200 && plLi.j.company === 'Link Dealer Co' && JSON.stringify(Object.keys(plLi.j).sort()) === '["company","have","taxExempt"]' && plLi.j.have.ein === false && plLi.j.have.cert === false && plPage.status === 200 && /id="plAct"/.test(plPage.text) && /noindex/.test(plPage.text) && !plPage.text.includes('Link Dealer Co') && !plPage.text.includes('linkdealer@'), 'the link opens a page with no sign-in; the page is told the company name and what is on file, nothing else');
  const plBad = plTok.slice(0, -3) + (plTok.endsWith('aaa') ? 'bbb' : 'aaa'), plForged = Buffer.from(JSON.stringify({ d: Number(cTax), e: 'taxed@test.example', exp: Date.now() + 864e5 })).toString('base64url') + '.' + plTok.split('.')[1];
  const plAsCookie = await fetch(base + '/api/dealer/info', { headers: { cookie: 'bf_cust=' + plTok } }).then(r => r.json());
  ok((await plGet(plBad)).status === 403 && (await plGet(plForged)).status === 403 && (await plGet('')).status === 403 && (await plPost(plBad, { ein: '22-2222222' })).status === 403 && plAsCookie.signedIn === false, 'a changed or made-up link is refused, and a papers link cannot be used to sign in');
  const plSent = await plPost(plTok, { legalName: 'Link Dealer Co LLC', ein: '22-3334444', taxId: 'TPT-777', resaleState: 'AZ', certName: '5000A signed.pdf', certData: 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 made-up link').toString('base64') });
  const plLi2 = await plGet(plTok), plPpL = await hq(`/api/hq/dealers/${cLink}/papers`), plDl2 = (await hq('/api/hq/dealers')).j.dealers.find(d => d.id === Number(cLink));
  ok(plSent.status === 200 && plSent.j.ok && plSent.j.got.length === 4 && !JSON.stringify(plSent.j).includes('3334444') && plLi2.j.have.ein && plLi2.j.have.cert && plLi2.j.have.license && plLi2.j.have.legalName && !JSON.stringify(plLi2.j).includes('4444') && !JSON.stringify(plLi2.j).includes('TPT-777'), 'the dealer sends the papers from the link; the page never gets the EIN, the license number or the file back');
  ok(plPpL.j.ein === '22-3334444' && plPpL.j.legalName === 'Link Dealer Co LLC' && plPpL.j.licNo === 'TPT-777' && plPpL.j.cert?.name === '5000A signed.pdf' && plDl2 && plDl2.application.einOnFile === true && !!plDl2.application.papersAt && plDl2.taxExempt === false && plDl2.status === 'pending', 'HQ can read what arrived by the link; sending papers changes neither the dealer’s tax status nor their approval');
  ok((await plPost(plTok, {})).status === 400 && (await plPost(plTok, { ein: '123' })).status === 400, 'an empty send or a short EIN is turned back with a plain message');
  const tdb9 = new Database(path.join(tmp, 'store.db'));
  tdb9.prepare("UPDATE customers SET email = 'moved@test.example' WHERE id = ?").run(cLink); tdb9.close();
  const plAfterMove = await plGet(plTok);
  const tdb10 = new Database(path.join(tmp, 'store.db'));
  tdb10.prepare("UPDATE customers SET email = 'linkdealer@test.example', dealer_status = 'denied' WHERE id = ?").run(cLink); tdb10.close();
  ok(plAfterMove.status === 403 && (await plGet(plTok)).status === 403, 'the link stops working if the dealer’s email changes or the account is no longer a dealer account');

  console.log('\nparts that go together');
  const truss = { name: 'Standard Ford Super Duty 2005+ (Coil Sprung) Dana 60 Front Truss w/ Diff Cover Tie In' };
  const relNames = ['Large Weld-In Inspection Plug/Fill Cap', 'Toyota 8 inch Front Axle Bottom Skid Plate', 'Ford Super Duty F250/F350 Dana 60 Front Differential Shave Kit', 'Universal Dana 60 / Ford Super Duty F250 / F350 Front Differential Cover', 'Universal Dana 44 Differential Cover', 'Nissan C200 Diff Cover', 'Weld-In Fill Plug and Steel Bung - O-Ring style', 'Sterling 10.5" / 10.25" Shave Kit'];
  const ranked = rankForProduct(truss, relNames.map(name => ({ name }))).map(p => p.name);
  ok(ranked.length === 4 && /Dana 60/.test(ranked[0]) && /Dana 60/.test(ranked[1]) && !ranked.some(n => /Toyota|Nissan|Sterling|Dana 44/.test(n)), 'for a Dana 60 part, Dana 60 parts come first and parts for other axles are left out when enough others remain (' + ranked.join(' | ') + ')');
  ok(rankForProduct({ name: 'Weld-In Fill Plug' }, relNames.map(name => ({ name }))).length === 8 && famOf('Kingpin Dana 60 Front Truss / Ram mount').join() === 'dana 60' && famOf('1/2 in Laser Cut Bracket 9 in long').length === 0, 'a part that names no axle keeps its whole list, and a steering ram or a 9 in bracket is not read as a truck or an axle');

  console.log('\ncatalog counts');
  const cc = await fetch(base + '/healthz/catalog').then(r => r.json());
  ok(cc.products === n && cc.visible === n - 1 && cc.photosOnOurDisk === cc.photos && cc.axles.length === 6, 'catalog counts add up and every photo is on our own disk');
  ok(!JSON.stringify(cc).match(/@|sk_|token/i), 'the counts page holds no emails or keys');

  console.log('\nscripts');
  try { new vm.Script(fs.readFileSync(path.join(root, 'public/store.js'), 'utf8')); ok(true, 'public/store.js parses'); } catch (e) { ok(false, 'public/store.js parses: ' + e.message); }
  for (const p of ['/', '/axle-builder/dana-60/', '/universal-dana-44-differential-cover/']) {
    const t = (await get(p)).text, bad = [...t.matchAll(/<script type="application\/(?:ld\+)?json"[^>]*>([\s\S]*?)<\/script>/g)].filter(m => { try { JSON.parse(m[1]); return false; } catch { return true; } });
    ok(!bad.length, `${p}: its data blocks are valid JSON`);
  }
} catch (e) { ok(false, 'test run crashed: ' + (e.stack || e.message)); console.log(store.out().slice(-1500)); }
finally { for (const k of kids) k.kill(); live.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
