// A dealer's tax papers as they arrive on the website: legal business name, EIN, state sales tax license number and the
// resale certificate file. Ballistic HQ is where they are checked and kept; the store only collects them and hands them
// over when the owner asks for them there. The EIN is scrambled before it is saved and is never sent to a browser again:
// only "on file" and its last four digits are. The key is a file of its own in the data folder (or TAX_PAPERS_KEY).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function taxPapers({ dataDir, envKey = '' }) {
  let KEY = null;
  const key = () => {
    if (KEY) return KEY;
    if (String(envKey).trim().length >= 24) return (KEY = crypto.createHash('sha256').update(String(envKey).trim()).digest());
    const f = path.join(dataDir, 'tax-papers.key');
    if (!fs.existsSync(f)) { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600 }); }
    return (KEY = Buffer.from(fs.readFileSync(f, 'utf8').trim(), 'hex'));
  };
  const enc = s => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key(), iv), b = Buffer.concat([c.update(String(s), 'utf8'), c.final()]); return [iv, c.getAuthTag(), b].map(x => x.toString('hex')).join(':'); };
  const dec = s => { try { const [iv, tag, b] = String(s).split(':').map(x => Buffer.from(x, 'hex')), d = crypto.createDecipheriv('aes-256-gcm', key(), iv); d.setAuthTag(tag); return Buffer.concat([d.update(b), d.final()]).toString('utf8'); } catch { return ''; } };
  const digits = v => String(v || '').replace(/\D/g, '');
  // put an EIN into an application record; returns an error text or ''
  const setEin = (app, v) => { const d = digits(v); if (d.length !== 9) return 'An EIN has 9 digits, like 12-3456789. Please don’t enter a Social Security number.'; app.einEnc = enc(d); app.ein4 = d.slice(-4); app.einOnFile = true; delete app.ein; return ''; };
  const einOf = app => { const d = app && app.einEnc ? dec(app.einEnc) : ''; return d.length === 9 ? d.slice(0, 2) + '-' + d.slice(2) : ''; };
  // what may leave the server in a list or to a browser: never the scrambled EIN itself
  const safe = app => { const { einEnc, ein, ...rest } = app || {}; return rest; };
  const saveCert = (app, custId, name, data) => {
    const buf = Buffer.from(String(data).split(',').pop(), 'base64');
    if (!buf.length) return 'That file is empty.';
    if (buf.length > 6e6) return 'The certificate file is too big (6 MB max).';
    const dir = path.join(dataDir, 'dealer-docs'); fs.mkdirSync(dir, { recursive: true });
    const f = `${custId}-${Date.now()}${path.extname(String(name)).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 6) || '.pdf'}`;
    fs.writeFileSync(path.join(dir, f), buf); app.cert = f; app.certName = String(name).replace(/[^\w .()-]/g, '').slice(0, 120) || f; app.certAt = new Date().toISOString(); return '';
  };
  const certFile = app => { if (!app || !app.cert) return null; const p = path.join(dataDir, 'dealer-docs', path.basename(app.cert)); return fs.existsSync(p) ? { name: app.certName || app.cert, data: fs.readFileSync(p).toString('base64') } : null; };
  return { setEin, einOf, safe, saveCert, certFile };
}
