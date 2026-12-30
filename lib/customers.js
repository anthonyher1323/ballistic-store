// Customer accounts (sign in with an emailed code — no password to forget), My Garage, order history,
// and the dealer program: application, approval, tier pricing, tax-exempt, net terms, PO numbers, drop-ship.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { emailHtml } from './mail.js';
import { taxPapers } from './papers.js';

export function customers({ db, cfg, mail, getJSON, logEvent }) {
  const TP = taxPapers({ dataDir: cfg.dataDir, envKey: cfg.taxPapersKey });
  const sign = s => crypto.createHmac('sha256', cfg.secret + ':cust').update(s).digest('base64url');
  const seal = o => { const p = Buffer.from(JSON.stringify(o)).toString('base64url'); return p + '.' + sign(p); };
  const open = t => { const [p, s] = String(t || '').split('.'); if (!p || !s || s !== sign(p)) return null; try { const o = JSON.parse(Buffer.from(p, 'base64url').toString()); return o.exp > Date.now() ? o : null; } catch { return null; } };
  const cookie = (req, k) => decodeURIComponent((String(req.headers.cookie || '').match(new RegExp('(?:^|; )' + k + '=([^;]*)')) || [])[1] || '');
  const secure = /^https:/.test(cfg.publicUrl);
  const setCookie = (res, v, age) => res.append('Set-Cookie', `bf_cust=${encodeURIComponent(v)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? '; Secure' : ''}`);
  const J = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
  const now = () => new Date().toISOString();
  const normEmail = e => String(e || '').trim().toLowerCase().slice(0, 200);
  const okEmail = e => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);

  function current(req) {
    if (req._cust !== undefined) return req._cust;
    const s = open(cookie(req, 'bf_cust'));
    const c = s ? db.prepare('SELECT * FROM customers WHERE id = ?').get(s.cid) : null;
    return (req._cust = c || null);
  }
  const isDealer = c => !!c && c.type === 'dealer' && c.dealer_status === 'approved';

  // Pricing context for the cart (null for retail shoppers).
  function ctxFor(c) {
    if (!isDealer(c)) return null;
    const tiers = getJSON('store_settings', {})?.dealerTiers || DEFAULT_TIERS;
    const t = tiers.find(x => x.id === c.tier); // no level set = no percent off (a BigCommerce price list on the account still applies)
    const brandPct = {};
    for (const part of String(t?.brands || '').split(/[,;\n]+/)) {
      const m = part.match(/^\s*(.+?)\s*[:=]\s*(\d+(?:\.\d+)?)\s*%?\s*$/); if (!m) continue;
      const b = db.prepare('SELECT id FROM brands WHERE name = ? COLLATE NOCASE').get(m[1]); if (b) brandPct[b.id] = +m[2];
    }
    return { pct: +t?.discount || 0, brandPct, priceList: c.price_list || t?.priceList || null, tier: t?.name || 'Dealer', taxExempt: !!c.tax_exempt, terms: c.terms === 'net' ? c.terms_days || 30 : 0, customerId: c.id };
  }

  /* ---- sign in with a code ---- */
  const tries = new Map();
  async function sendCode(req, res) {
    const email = normEmail(req.body?.email);
    if (!okEmail(email)) return res.status(400).json({ error: 'Enter your email address.' });
    const k = req.ip + email, t = (tries.get(k) || []).filter(x => Date.now() - x < 3600000);
    if (t.length >= 6) return res.status(429).json({ error: 'Too many codes sent. Wait an hour or call us.' });
    t.push(Date.now()); tries.set(k, t);
    if (!mail.enabled) return res.status(503).json({ error: 'Account sign-in isn’t available yet. Call us at (520) 888-4441.' });
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    const ticket = seal({ e: email, c: sign('code' + code + email), exp: Date.now() + 15 * 60000 });
    const sent = await mail.send(email, `Your Ballistic Fabrication sign-in code: ${code}`, `Your sign-in code is ${code}. It works for 15 minutes.`,
      emailHtml({ title: `Your sign-in code: ${code}`, intro: 'Enter this code on the sign-in page. It works for 15 minutes. If you didn’t ask for it, ignore this email.' }));
    if (!sent) { t.pop(); return res.status(503).json({ error: 'We couldn’t email your sign-in code right now. Please try again in a few minutes, or call us at (520) 888-4441.' }); }
    res.json({ ok: true, ticket });
  }
  function verify(req, res) {
    const tk = open(req.body?.ticket), code = String(req.body?.code || '').trim();
    const k = req.ip + 'v', t = (tries.get(k) || []).filter(x => Date.now() - x < 900000);
    if (t.length >= 10) return res.status(429).json({ error: 'Too many tries. Wait 15 minutes.' });
    if (!tk || tk.c !== sign('code' + code + tk.e)) { t.push(Date.now()); tries.set(k, t); return res.status(401).json({ error: 'That code is wrong or expired.' }); }
    let c = db.prepare('SELECT * FROM customers WHERE email = ?').get(tk.e);
    if (!c) { db.prepare('INSERT INTO customers (email, created) VALUES (?, ?)').run(tk.e, now()); c = db.prepare('SELECT * FROM customers WHERE email = ?').get(tk.e); }
    db.prepare('UPDATE customers SET last_login = ? WHERE id = ?').run(now(), c.id);
    // link past web orders placed with this email
    db.prepare('UPDATE orders SET customer_id = ? WHERE customer_id IS NULL AND email = ?').run(c.id, c.email);
    setCookie(res, seal({ cid: c.id, exp: Date.now() + 90 * 864e5 }), 90 * 86400);
    res.json({ ok: true });
  }
  const logout = (req, res) => { setCookie(res, '', 0); res.json({ ok: true }); };

  function me(req, res) {
    const c = current(req);
    if (!c) return res.json({ customer: null });
    const ctx = ctxFor(c);
    res.json({ customer: { id: c.id, email: c.email, name: c.name, company: c.company, phone: c.phone, type: c.type, dealer_status: c.dealer_status, garage: J(c.garage, []), addresses: J(c.addresses, []), tax_exempt: !!c.tax_exempt, wishlist: J(c.wishlist, []), accepts_marketing: !!c.accepts_marketing, since: c.created },
      dealer: ctx ? { tier: ctx.tier, pct: ctx.pct, terms: ctx.terms, taxExempt: ctx.taxExempt } : null });
  }
  function update(req, res) {
    const c = current(req); if (!c) return res.status(401).json({ error: 'Please sign in.' });
    const b = req.body || {};
    const addrs = Array.isArray(b.addresses) ? b.addresses.slice(0, 40).map(a => ({ ...(a.dropship ? { dropship: true } : {}), label: String(a.label || '').slice(0, 60), name: String(a.name || '').slice(0, 100), company: String(a.company || '').slice(0, 100), line1: String(a.line1 || '').slice(0, 120), line2: String(a.line2 || '').slice(0, 120), city: String(a.city || '').slice(0, 80), state: String(a.state || '').slice(0, 40), postal_code: String(a.postal_code || '').slice(0, 20), country: String(a.country || 'US').slice(0, 2), phone: String(a.phone || '').slice(0, 40) })) : J(c.addresses, []);
    db.prepare('UPDATE customers SET name = ?, company = ?, phone = ?, addresses = ?, accepts_marketing = ? WHERE id = ?').run(String(b.name ?? c.name).slice(0, 100), String(b.company ?? c.company).slice(0, 120), String(b.phone ?? c.phone).slice(0, 40), JSON.stringify(addrs), b.accepts_marketing === undefined ? c.accepts_marketing : (b.accepts_marketing ? 1 : 0), c.id);
    if (b.accepts_marketing === true) db.prepare('INSERT OR IGNORE INTO subscribers (email, created) VALUES (?, ?)').run(c.email, now());
    if (b.accepts_marketing === false) db.prepare('DELETE FROM subscribers WHERE email = ?').run(c.email);
    res.json({ ok: true });
  }
  function saveWishlist(req, res) {
    const c = current(req); if (!c) return res.json({ ok: false });
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Boolean))].slice(0, 200);
    db.prepare('UPDATE customers SET wishlist = ? WHERE id = ?').run(JSON.stringify(ids), c.id); res.json({ ok: true });
  }
  function saveGarage(req, res) {
    const c = current(req); if (!c) return res.json({ ok: false });
    const g = (Array.isArray(req.body?.garage) ? req.body.garage : []).slice(0, 20).map(v => ({ year: +v.year || null, make: String(v.make || '').slice(0, 60), model: String(v.model || '').slice(0, 60), submodel: String(v.submodel || '').slice(0, 60), rigId: +v.rigId || null, name: String(v.name || '').slice(0, 80), nick: String(v.nick || '').slice(0, 60), active: !!v.active }));
    db.prepare('UPDATE customers SET garage = ? WHERE id = ?').run(JSON.stringify(g), c.id);
    res.json({ ok: true });
  }

  /* ---- dealer program ---- */
  async function apply(req, res) {
    const c = current(req); if (!c) return res.status(401).json({ error: 'Sign in first, then apply.' });
    const b = req.body || {};
    for (const k of ['company', 'contact', 'phone', 'address']) if (!String(b[k] || '').trim()) return res.status(400).json({ error: 'Fill in company, contact, phone and address.' });
    // tax papers are asked for after approval (Dec 30, 2026): Ballistic HQ emails the dealer a link to send them. The application
    // itself no longer needs them. An older page that still sends them is taken, so nothing a dealer typed is thrown away.
    const app = { company: b.company, contact: b.contact, phone: b.phone, website: b.website || '', address: b.address, type: b.type || '', legalName: String(b.legalName || '').trim().slice(0, 160), taxId: String(b.taxId || '').trim().slice(0, 40), resaleState: String(b.resaleState || '').trim().slice(0, 20), volume: b.volume || '', brands: b.brands || '', message: b.message || '', submitted: now() };
    if (String(b.ein || '').trim()) { const einErr = TP.setEin(app, b.ein); if (einErr) return res.status(400).json({ error: einErr }); }
    if (b.certName && b.certData) { const er = TP.saveCert(app, c.id, b.certName, b.certData); if (er) return res.status(400).json({ error: er }); } // resale certificate upload (base64, ≤ 6 MB)
    db.prepare("UPDATE customers SET company = ?, name = COALESCE(NULLIF(name, ''), ?), phone = ?, application = ?, dealer_status = CASE WHEN dealer_status = 'approved' THEN 'approved' ELSE 'pending' END WHERE id = ?")
      .run(String(app.company).slice(0, 120), String(app.contact).slice(0, 100), String(app.phone).slice(0, 40), JSON.stringify(app), c.id);
    logEvent(c.email, 'dealer', `Dealer application from ${app.company}`);
    mail.staff(`Dealer application: ${app.company}`, `${app.contact} <${c.email}> ${app.phone}\n${app.address}\n${app.website}\nType: ${app.type}  Volume: ${app.volume}\nTax papers: asked for after approval, from Ballistic HQ.\n\n${app.message}\n\nReview: ${cfg.publicUrl}/admin#dealers`);
    mail.send(c.email, 'We got your Ballistic dealer application', `Thanks ${app.contact}. We review dealer applications within 2 business days and will email you when your account is approved.`,
      emailHtml({ title: 'Application received', intro: `Thanks ${app.contact}. We review dealer applications within 2 business days. You’ll get an email as soon as dealer pricing is turned on for <b>${c.email}</b>. For tax-free orders, that email has a button to send us your resale certificate and tax details.` }));
    res.json({ ok: true });
  }
  async function notifyApproved(c) {
    const ctx = ctxFor(c);
    return mail.send(c.email, 'Your Ballistic dealer account is approved', `Your dealer account is active. Sign in at ${cfg.publicUrl}/account to see dealer pricing.`,
      emailHtml({ title: 'You’re approved — welcome aboard', intro: `Dealer pricing (${ctx?.tier || 'Dealer'}) is now on for <b>${c.email}</b>. Sign in and you’ll see your price on every part, plus quick order, price sheets and the dealer data feed.${ctx?.terms ? ` Your account has Net ${ctx.terms} terms.` : ''}${c.tax_exempt ? ' Orders are tax-exempt with your resale certificate on file.' : ''}`, button: { label: 'Open the dealer portal', url: `${cfg.publicUrl}/dealer` } }));
  }
  // a dealer's tax papers arriving: from their own Dealers page (signed in) or from the link in Ballistic HQ's email (no sign-in)
  function papersSave(c, b, how) {
    const app = JSON.parse(c.application || '{}'), got = [];
    if (String(b.legalName || '').trim()) { app.legalName = String(b.legalName).trim().slice(0, 160); got.push('legal name'); }
    if (String(b.taxId || '').trim()) { app.taxId = String(b.taxId).trim().slice(0, 40); if (b.resaleState != null) app.resaleState = String(b.resaleState).trim().slice(0, 20); got.push('license number'); }
    if (String(b.ein || '').trim()) { const er = TP.setEin(app, b.ein); if (er) return { error: er }; got.push('EIN'); }
    if (b.certName && b.certData) { const er = TP.saveCert(app, c.id, b.certName, b.certData); if (er) return { error: er }; got.push('resale certificate'); }
    if (!got.length) return { error: 'Nothing to save. Choose your certificate file or fill in a field.' };
    app.papersAt = new Date().toISOString();
    db.prepare('UPDATE customers SET application = ? WHERE id = ?').run(JSON.stringify(app), c.id);
    logEvent(c.email, 'dealer', `Tax papers from ${c.company || c.email}${how ? ' (' + how + ')' : ''}: ${got.join(', ')}`);
    mail.staff(`Dealer tax papers: ${c.company || c.email}`, `${c.company || c.name || c.email} sent: ${got.join(', ')}.\nCheck them in Ballistic HQ: Sales, Dealers, Tax papers. Orders stay taxed until they are checked there.`);
    return { got, app };
  }
  // a dealer (approved or still waiting) adds or replaces their tax papers later, from the Dealers page
  async function papersUpdate(req, res) {
    const c = current(req); if (!c) return res.status(401).json({ error: 'Sign in first.' });
    if (!['approved', 'pending'].includes(c.dealer_status)) return res.status(403).json({ error: 'This is for dealer accounts. Apply first.' });
    const r = papersSave(c, req.body || {}, '');
    if (r.error) return res.status(400).json({ error: r.error });
    res.json({ ok: true, got: r.got, papers: papersInfo({ ...c, application: JSON.stringify(r.app) }) });
  }
  // ---- the papers link (Dec 30, 2026): Ballistic HQ asks for a link for one dealer and emails it. The page it opens can only
  // send papers in. It never shows an EIN, a license number or a file back, so a forwarded email gives nothing away. The link is
  // signed with its own key (not the sign-in one, so it can never be used as a sign-in), names one dealer and one email address,
  // and stops working after 14 days, or sooner if the dealer's email changes or the account stops being a dealer account.
  const PL_DAYS = 14;
  const plSign = s => crypto.createHmac('sha256', cfg.secret + ':papers-link').update(s).digest('base64url');
  const papersLink = c => { const exp = Date.now() + PL_DAYS * 864e5, p = Buffer.from(JSON.stringify({ d: c.id, e: c.email, exp })).toString('base64url'); return { url: `${cfg.publicUrl}/dealer/papers?t=${p}.${plSign(p)}`, exp, days: PL_DAYS }; };
  const plOpen = t => {
    const [p, s] = String(t || '').split('.'); if (!p || !s || s !== plSign(p)) return null;
    let o; try { o = JSON.parse(Buffer.from(p, 'base64url').toString()); } catch { return null; }
    if (!o || !(o.exp > Date.now())) return null;
    const c = db.prepare('SELECT * FROM customers WHERE id = ?').get(+o.d);
    return c && c.email === o.e && ['approved', 'pending'].includes(c.dealer_status) ? c : null;
  };
  const plTries = new Map();
  const PL_GONE = 'This link has run out or was already replaced. Ask us for a new one, or sign in and send your papers from the Dealers page.';
  // what the page may know: the company's name and which papers we already have, as yes or no. Nothing else.
  function papersLinkInfo(req, res) {
    const c = plOpen(req.query.t); if (!c) return res.status(403).json({ error: PL_GONE });
    const a = JSON.parse(c.application || '{}');
    res.json({ company: c.company || '', have: { legalName: !!a.legalName, ein: !!a.einOnFile, license: !!a.taxId, cert: !!a.cert }, taxExempt: !!c.tax_exempt });
  }
  function papersLinkSave(req, res) {
    const c = plOpen(req.query.t); if (!c) return res.status(403).json({ error: PL_GONE });
    const k = req.ip + ':' + c.id, t = (plTries.get(k) || []).filter(x => Date.now() - x < 3600000);
    if (t.length >= 12) return res.status(429).json({ error: 'That’s a lot of tries. Wait an hour, or call us at (520) 888-4441.' });
    t.push(Date.now()); plTries.set(k, t);
    const r = papersSave(c, req.body || {}, 'emailed link');
    if (r.error) return res.status(400).json({ error: r.error });
    res.json({ ok: true, got: r.got });
  }
  const papersInfo = c => { const a = c ? JSON.parse(c.application || '{}') : {}; return { cert: !!a.cert, certName: a.certName || '', ein: !!a.einOnFile, ein4: a.ein4 || '', legalName: a.legalName || '', licNo: a.taxId || '', licState: a.resaleState || '' }; };
  // for Ballistic HQ only, over the keyed link: the papers in full, so the owner can bring them in and check them there
  const papersFor = c => { const a = JSON.parse(c.application || '{}'); return { legalName: a.legalName || '', ein: TP.einOf(a), licNo: a.taxId || '', licState: a.resaleState || '', cert: TP.certFile(a) }; };
  return { current, isDealer, ctxFor, sendCode, verify, logout, me, update, saveGarage, saveWishlist, apply, notifyApproved, open, seal, papersUpdate, papersInfo, papersFor, papersLink, papersLinkInfo, papersLinkSave, safeApp: TP.safe };
}

// Dealer discount levels. Anthony, Dec 24, 2026: "just do tiers from 5, 10, 15, 20, 25, 30, and 35% off". He has no names
// for them yet, so each is named by its percent. Which dealer gets which level is his to set: nobody is put on one by default.
// Levels can be added, removed or renamed in the admin (Settings) without a code change.
export const DEFAULT_TIERS = [5, 10, 15, 20, 25, 30, 35].map(n => ({ id: 'off-' + n, name: n + '% off', discount: n, brands: '' }));
// The three levels the Dec 1 build made up (20 / 30 / 10%). They are removed at start unless a BigCommerce customer group uses the same name.
export const OLD_MADE_UP_TIERS = ['dealer', 'distributor', 'shop'];
