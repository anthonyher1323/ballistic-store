// Admin sign-in: personal logins, password + 6-digit emailed code on new devices ("trust this device" for 30 days),
// 7-day sessions, rate-limited, "sign everyone else out". Never locks the owner out if email can't send.
import crypto from 'node:crypto';

export function auth({ db, cfg, mail, logEvent, getSetting, setSetting }) {
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const sign = s => crypto.createHmac('sha256', cfg.secret).update(s).digest('base64url');
  const seal = o => { const p = b64(o); return p + '.' + sign(p); };
  const open = t => {
    const [p, s] = String(t || '').split('.');
    if (!p || !s || s.length !== sign(p).length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(sign(p)))) return null;
    try { const o = JSON.parse(Buffer.from(p, 'base64url').toString()); return o.exp > Date.now() ? o : null; } catch { return null; }
  };
  const hash = pw => { const salt = crypto.randomBytes(16).toString('hex'); return `s1$${salt}$${crypto.scryptSync(pw, salt, 64).toString('hex')}`; };
  const check = (pw, h) => { const [, salt, hx] = String(h || '').split('$'); if (!salt) return false; const a = crypto.scryptSync(String(pw), salt, 64), b = Buffer.from(hx, 'hex'); return a.length === b.length && crypto.timingSafeEqual(a, b); };
  const cookies = req => Object.fromEntries(String(req.headers.cookie || '').split(/;\s*/).filter(Boolean).map(c => { const i = c.indexOf('='); return [c.slice(0, i), decodeURIComponent(c.slice(i + 1))]; }));
  const secure = /^https:/.test(cfg.publicUrl);
  const setCookie = (res, name, val, maxAgeSec) => res.append('Set-Cookie', `${name}=${encodeURIComponent(val)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`);
  const epoch = uid => +getSetting('epoch_' + uid) || 0;

  function ensureOwner() {
    const owners = db.prepare("SELECT * FROM users WHERE role = 'owner' AND active = 1").all();
    if (!cfg.adminEmail || !cfg.adminPassword) { if (!owners.length) console.warn('No admin yet: set ADMIN_EMAIL and ADMIN_PASSWORD, then restart.'); return; }
    const u = db.prepare('SELECT * FROM users WHERE email = ?').get(cfg.adminEmail);
    if (!u) { db.prepare("INSERT INTO users (email, name, pass, role, active, created) VALUES (?, 'Owner', ?, 'owner', 1, ?)").run(cfg.adminEmail, hash(cfg.adminPassword), new Date().toISOString()); console.log('Created owner login for ' + cfg.adminEmail); }
    else if (process.env.ADMIN_RESET === '1' || !owners.length) { db.prepare("UPDATE users SET pass = ?, role = 'owner', active = 1 WHERE id = ?").run(hash(cfg.adminPassword), u.id); console.log('Owner password set from ADMIN_PASSWORD'); }
  }

  function who(req) {
    const c = cookies(req), s = open(c.bf_admin);
    if (!s) return null;
    const u = db.prepare('SELECT id, email, name, role, active FROM users WHERE id = ?').get(s.uid);
    if (!u || !u.active || (s.ep || 0) < epoch(u.id)) return null;
    return u;
  }
  const need = role => (req, res, next) => {
    const u = who(req);
    if (!u) return res.status(401).json({ error: 'Please sign in.' });
    if (role === 'owner' && u.role !== 'owner') return res.status(403).json({ error: 'Only the owner can do that.' });
    if (req.method !== 'GET' && !req.is('application/json') && !req.get('x-requested-with')) return res.status(400).json({ error: 'Bad request.' });
    req.user = u; req.who = u.email; next();
  };

  const tries = new Map();
  async function login(req, res) {
    const ip = req.ip, t = (tries.get(ip) || []).filter(x => Date.now() - x < 15 * 60000);
    if (t.length >= 10) return res.status(429).json({ error: 'Too many sign-in attempts. Wait 15 minutes.' });
    const { email, password } = req.body || {};
    const u = db.prepare('SELECT * FROM users WHERE email = ? AND active = 1').get(String(email || '').trim().toLowerCase());
    if (!u || !check(password, u.pass)) { t.push(Date.now()); tries.set(ip, t); logEvent(String(email || ''), 'signin', 'Failed sign-in', ip); return res.status(401).json({ error: 'Wrong email or password.' }); }
    const dev = open(cookies(req).bf_dev);
    if ((dev && dev.uid === u.id) || !mail.enabled) {
      if (!mail.enabled) logEvent(u.email, 'signin', 'Signed in with password only (email isn’t set up, so no code was sent)', ip);
      return finish(req, res, u, false);
    }
    const code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    const ticket = seal({ uid: u.id, c: sign('code' + code + u.id), exp: Date.now() + 10 * 60000 });
    const sent = await mail.send(u.email, `Your Ballistic store sign-in code: ${code}`, `Your sign-in code is ${code}. It expires in 10 minutes.\n\nIf this wasn’t you, change your password: someone has it. Sign-in from IP ${ip}.`);
    if (!sent) {
      // Don't leave them waiting for a code that will never come, and never lock the owner out: password-only, logged, with the reason.
      logEvent(u.email, 'signin', 'Sign-in code email FAILED, signed in with password only: ' + (mail.why() || 'email error'), ip);
      req.emailWarning = 'Your sign-in code couldn’t be emailed, so you were signed in with your password only. ' + (mail.why() || 'Email isn’t working right now.');
      return finish(req, res, u, false);
    }
    res.json({ needCode: true, ticket, to: u.email.replace(/^(.).*(@.*)$/, '$1•••$2') });
  }
  function verify(req, res) {
    const { ticket, code, trust } = req.body || {}, tk = open(ticket);
    const ip = req.ip, t = (tries.get(ip) || []).filter(x => Date.now() - x < 15 * 60000);
    if (t.length >= 10) return res.status(429).json({ error: 'Too many attempts. Wait 15 minutes.' });
    if (!tk || tk.c !== sign('code' + String(code || '').trim() + tk.uid)) { t.push(Date.now()); tries.set(ip, t); return res.status(401).json({ error: 'That code is wrong or expired.' }); }
    const u = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(tk.uid);
    if (!u) return res.status(401).json({ error: 'Account not found.' });
    finish(req, res, u, !!trust);
  }
  function finish(req, res, u, trust) {
    setCookie(res, 'bf_admin', seal({ uid: u.id, ep: epoch(u.id), exp: Date.now() + 7 * 864e5 }), 7 * 86400);
    if (trust) setCookie(res, 'bf_dev', seal({ uid: u.id, exp: Date.now() + 30 * 864e5 }), 30 * 86400);
    logEvent(u.email, 'signin', 'Signed in' + (trust ? ' (trusted this device)' : ''), req.ip);
    res.json({ ok: true, user: { email: u.email, name: u.name, role: u.role }, warning: req.emailWarning || undefined });
  }
  function logout(req, res) { setCookie(res, 'bf_admin', '', 0); res.json({ ok: true }); }
  function signOutOthers(req, res) {
    setSetting('epoch_' + req.user.id, Date.now()); finish(req, res, db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id), false);
  }
  return { ensureOwner, who, need, login, verify, logout, signOutOthers, hash, check };
}
