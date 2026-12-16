// Protection: backups on the server's disk, a weekly restore test, an owner "restore from a backup file" button,
// and email alerts when something that protects the data stops working. Google Drive (gdrive.js) is the off-site copy.
// Same design as ADS Command / Ballistic HQ, adapted to better-sqlite3.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import express from 'express';
import crypto from 'node:crypto';

const PREFIX = 'ballistic-store';
// tiers: every 5 minutes (6 kept, about 30 minutes), hourly (12 kept, half a day), nightly at 2 AM Arizona (14 kept), manual (4 kept)
const KEEP = { '5min': 6, hourly: 12, nightly: 14, manual: 4 };
// emergency (low disk) retention: newest 3 / 6 / 3 / 3
const KEEP_LOW = { '5min': 3, hourly: 6, nightly: 3, manual: 3 };
const FULL_RE = /database or disk is full|SQLITE_FULL|ENOSPC|no space left/i;
const NAME_RE = new RegExp(`^${PREFIX}-(5min|hourly|nightly|manual)-[\\d-]+\\.db$`);
// Tables whose row counts are compared between a backup and the live database.
const CHECK_TABLES = ['orders', 'products', 'categories', 'users', 'settings'];
const azNow = () => new Date(Date.now() - 7 * 3600000); // Arizona: UTC-7, no daylight saving

// Runs before the database is opened: if the owner uploaded a backup to restore, swap it in now.
export function finishPendingRestore(dbFile) {
  const next = dbFile + '.restore';
  if (!fs.existsSync(next)) return;
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  try {
    if (fs.existsSync(dbFile)) fs.renameSync(dbFile, `${dbFile}.before-restore-${stamp}`);
    for (const x of ['-wal', '-shm']) if (fs.existsSync(dbFile + x)) fs.renameSync(dbFile + x, `${dbFile}.before-restore-${stamp}${x}`);
    fs.renameSync(next, dbFile);
    console.log(`RESTORED the database from an uploaded backup. The old one is kept as ${path.basename(dbFile)}.before-restore-${stamp}`);
  } catch (e) { console.error('Restore swap failed, keeping the current database:', e.message); }
}

// What a usable backup must contain: a sound file, the board tables, and a way for the owner to sign in.
function inspect(file) {
  const b = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const ic = b.prepare('PRAGMA integrity_check').all().map(r => Object.values(r)[0]);
    const has = t => !!b.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
    const counts = {};
    for (const t of CHECK_TABLES) counts[t] = has(t) ? b.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c : null;
    // an owner login in the file, or ADMIN_EMAIL/ADMIN_PASSWORD on the server (creates one on start)
    const ownerLogin = !!(process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) || (has('users') && !!b.prepare("SELECT COUNT(*) c FROM users WHERE active = 1 AND role = 'owner'").get().c);
    return { integrity: ic.join() === 'ok' ? 'ok' : ic.slice(0, 3).join('; '), hasOrders: has('orders') && has('products'), ownerLogin, counts };
  } finally { b.close(); }
}

export function mountProtection(app, { db, cfg, mail, logEvent: log4, getSetting, setSetting, driveOn = false }) {
  const logEvent = (a, b, who, kind, msg) => log4(who, kind, msg);
  const dir = path.join(path.dirname(path.resolve(cfg.dbFile)), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const getJ = (k, d = null) => { try { return JSON.parse(getSetting(k)) ?? d; } catch { return d; } };
  const setJ = (k, v) => setSetting(k, JSON.stringify(v));
  const ownerEmail = process.env.OWNER_EMAIL || cfg.staffEmail;
  const files = () => fs.readdirSync(dir).filter(f => NAME_RE.test(f)).sort();
  const tierOf = f => (f.match(NAME_RE) || [])[1];

  // Only ever deletes files directly inside the backups folder, never the live database or its -wal/-shm.
  const liveDb = path.resolve(cfg.dbFile), liveSet = new Set(['', '-wal', '-shm', '-journal'].map(x => liveDb + x));
  function rm(name) {
    const fp = path.join(dir, path.basename(name));
    if (path.dirname(fp) !== dir || liveSet.has(path.resolve(fp))) return 0;
    try { const sz = fs.statSync(fp).size; fs.unlinkSync(fp); return sz; } catch { return 0; }
  }
  const MB = b => Math.round(b / 1048576);
  const freeBytes = () => { try { const s = fs.statfsSync(dir); return s.bavail * s.bsize; } catch { return Infinity; } };
  const dbBytes = () => { let n = 0; for (const x of ['', '-wal']) { try { n += fs.statSync(liveDb + x).size; } catch { } } return n; };

  function prune(keep = KEEP) {
    const all = files(); let n = 0, freed = 0;
    for (const [tier, k] of Object.entries(keep)) {
      const t = all.filter(f => tierOf(f) === tier);
      for (const f of t.slice(0, Math.max(0, t.length - k))) { freed += rm(f); n++; }
    }
    return { n, freed };
  }
  // Leftovers in the backups folder: half-written backups (empty, not a SQLite file, or a stray -journal/-wal/.tmp).
  // Never called while a backup is being written. The .before-restore-* copies (next to the live database) are never deleted here.
  function cleanLeftovers() {
    let n = 0, freed = 0;
    for (const f of fs.readdirSync(dir)) {
      const fp = path.join(dir, f); let st; try { st = fs.statSync(fp); } catch { continue; } if (!st.isFile()) continue;
      let bad = false;
      if (f.startsWith(PREFIX + '-')) {
        if (!NAME_RE.test(f)) bad = /\.db(-journal|-wal|-shm|\.tmp|\.part)$|\.tmp$/.test(f);
        else if (st.size < 100) bad = true;
        else { try { const h = Buffer.alloc(16), fd = fs.openSync(fp, 'r'); fs.readSync(fd, h, 0, 16, 0); fs.closeSync(fd); bad = h.toString('latin1', 0, 15) !== 'SQLite format 3'; } catch { } }
      }
      if (bad) { freed += rm(f); n++; }
    }
    return { n, freed };
  }
  let lastPruneLog = 0;
  function emergencyPrune(why) {
    const a = prune(KEEP_LOW), b = cleanLeftovers();
    if (!(a.n + b.n) && Date.now() - lastPruneLog < 15 * 60000) return; // nothing left to delete: stay quiet (at most every 15 min)
    lastPruneLog = Date.now();
    console.log(`Backups: emergency prune (${why}): removed ${a.n + b.n} files, freed ${MB(a.freed + b.freed)} MB; now ${MB(freeBytes())} MB free, database ${MB(dbBytes())} MB`);
    try { logEvent(null, null, 'system', 'backup', `Emergency backup prune (${why}): removed ${a.n + b.n} files, freed ${MB(a.freed + b.freed)} MB`); } catch { }
  }
  // Before every backup: normal prune, then a harder one if there isn't room for about two more copies.
  function makeRoom() {
    try { prune(); } catch (e) { console.error('Backup prune failed:', e.message); }
    try { const need = 2 * dbBytes(); if (freeBytes() < need) emergencyPrune(`low disk: ${MB(freeBytes())} MB free, need ${MB(need)} MB`); } catch (e) { console.error('Backup prune failed:', e.message); }
  }
  let lastFailLog = 0, quiet = 0;
  function logFail(msg) { // at most once every 15 minutes
    if (Date.now() - lastFailLog < 15 * 60000) { quiet++; return; }
    console.error(`Backup failed: ${msg} (free ${MB(freeBytes())} MB, database ${MB(dbBytes())} MB${quiet ? `, ${quiet} more failures not logged` : ''})`);
    lastFailLog = Date.now(); quiet = 0;
  }
  let busy = false;
  async function backupNow(tier = 'manual') {
    if (busy) return null; busy = true;
    try {
      makeRoom();
      for (let attempt = 0; ; attempt++) {
        const name = `${PREFIX}-${tier}-${new Date().toISOString().slice(0, 23).replace(/[:T.]/g, '-')}.db`, f = path.join(dir, name);
        try {
          await db.backup(f);
          const info = { at: Date.now(), file: name, size: fs.statSync(f).size, tier };
          try { setJ('last_backup', info); setSetting('last_backup_error', ''); } catch (e) { console.error('Backup made but its record could not be saved:', e.message); }
          // Google Drive (off-site) gets about 2 a day: the nightly, the noon hourly, and any manual one; ~60 kept = a month
          try { if (tier === 'nightly' || tier === 'manual' || (tier === 'hourly' && azNow().getUTCHours() === 12)) setJ('last_backup_offsite', info); } catch { }
          if (lastFailLog) { console.log(`Backups working again: ${name} (${MB(freeBytes())} MB free)`); lastFailLog = 0; quiet = 0; }
          try { prune(); } catch { } return info;
        } catch (e) {
          rm(name); // never leave a half-written backup behind
          if (attempt === 0 && FULL_RE.test(e.message)) { // one retry after making room (still retried if the cleanup itself fails)
            try { emergencyPrune('disk full during backup'); } catch (e2) { console.error('Backup prune failed:', e2.message); }
            continue;
          }
          logFail(e.message);
          try { setJ('last_backup_error', { at: Date.now(), error: e.message, freeMB: MB(freeBytes()) }); } catch { }
          return null;
        }
      }
    } finally { busy = false; }
  }
  async function tick() { // runs on a timer, so nothing may escape: an unhandled rejection would stop the server
    try {
      const last = getJ('last_backup'), lh = +getSetting('last_hourly') || 0, ln = +getSetting('last_nightly') || 0;
      if (azNow().getUTCHours() === 2 && Date.now() - ln > 20 * 3600000) { if (await backupNow('nightly')) setSetting('last_nightly', Date.now()); return; }
      if (Date.now() - lh >= 59 * 60000) { if (await backupNow('hourly')) setSetting('last_hourly', Date.now()); return; }
      if (!last || Date.now() - last.at >= 5 * 60000 - 5000) await backupNow('5min');
    } catch (e) { console.error('Backup timer error:', e.message); }
  }

  // Restore test: open the newest backup exactly as we would in an emergency and compare it with the live data.
  function restoreTest(who = 'Weekly check', file) {
    const t0 = Date.now(), out = { at: Date.now(), who, problems: [] };
    const list = files().sort((a, b) => fs.statSync(path.join(dir, b)).mtimeMs - fs.statSync(path.join(dir, a)).mtimeMs);
    const f = file && list.includes(path.basename(file)) ? path.basename(file) : list[0];
    out.file = f || null;
    if (!f) out.problems.push('No backup files found');
    else {
      try {
        const r = inspect(path.join(dir, f));
        if (r.integrity !== 'ok') out.problems.push('Integrity check: ' + r.integrity);
        if (!r.hasOrders) out.problems.push('The orders/products tables are missing');
        if (!r.ownerLogin) out.problems.push('No owner could sign in');
        out.counts = {};
        for (const t of CHECK_TABLES) {
          const live = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t) ? db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c : null;
          out.counts[t] = { backup: r.counts[t], live };
          if (live != null && r.counts[t] == null) out.problems.push(`Table ${t} is missing`);
          else if (live > 20 && r.counts[t] < live * 0.8) out.problems.push(`${t}: backup has ${r.counts[t]} rows, live has ${live}`);
        }
        out.ageHours = Math.round((Date.now() - fs.statSync(path.join(dir, f)).mtimeMs) / 360000) / 10;
        out.size = fs.statSync(path.join(dir, f)).size;
      } catch (e) { out.problems.push('Could not open it: ' + e.message); }
    }
    out.ms = Date.now() - t0; out.ok = !out.problems.length;
    setJ('restore_test', out);
    logEvent(null, null, who, 'admin', `Restore test on ${f || '(none)'}: ${out.ok ? 'passed' : 'FAILED: ' + out.problems.join('; ')}`);
    if (!out.ok) alert('restore', 'Backup restore test FAILED', `The test of ${f || 'the newest backup'} found:\n- ${out.problems.join('\n- ')}`);
    return out;
  }

  // Watchdog: email the owner (at most every 12 hours per problem) when protection stops working.
  function alert(kind, subject, text) {
    const seen = getJ('alerts', {}) || {};
    if (Date.now() - (seen[kind] || 0) < 12 * 3600000) return;
    seen[kind] = Date.now(); setJ('alerts', seen);
    console.error('PROTECTION ALERT:', subject);
    logEvent(null, null, 'system', 'admin', 'Alert: ' + subject);
    mail.send(ownerEmail, `[Ballistic store] ${subject}`, `${text}\n\nOpen Admin → Backups: ${cfg.publicUrl || ''}/admin#backups`);
  }
  function watch() { // runs on a timer too: an error here is logged and must not stop the server
    try {
      const started = +getSetting('protect_started') || (setSetting('protect_started', Date.now()), Date.now());
      const last = getJ('last_backup'), err = getJ('last_backup_error');
      if (Date.now() - started > 30 * 60000 && (!last || Date.now() - last.at > 30 * 60000))
        alert('backup', 'Backups have stopped', `The last on-server backup was ${last ? Math.round((Date.now() - last.at) / 60000) + ' minutes ago' : 'never'}.${err?.error ? ' Last error: ' + err.error : ''}`);
      const off = getJ('offsite_db');
      if (!driveOn && off && Date.now() - off.at > 30 * 3600000)
        alert('offsite', 'The Google Drive backup copy has stopped', `Google Drive last pulled a copy ${Math.round((Date.now() - off.at) / 3600000)} hours ago. The "Ballistic store backup" script in Google Drive may need its key re-pasted or re-authorizing.`);
      if (driveOn && Date.now() - started > 30 * 3600000) {
        const ok = Date.parse(getSetting('drive_last_ok') || '') || 0;
        if (Date.now() - ok > 30 * 3600000) alert('offsite', 'The Google Drive backup copy has stopped', `Google Drive last got a copy ${ok ? Math.round((Date.now() - ok) / 3600000) + ' hours ago' : 'never'}. ${getSetting('drive_error') || ''}`);
      }
      try {
        const s = fs.statfsSync(dir), free = s.bavail / s.blocks;
        setJ('disk', { free: Math.round(free * 1000) / 10, freeMB: Math.round(s.bavail * s.bsize / 1048576) });
        if (free < 0.12) alert('disk', 'The server disk is almost full', `Only ${Math.round(free * 100)}% of the disk is free. Increase the disk size in Render (Disks) before backups and orders start failing.`);
      } catch { }
      const rt = getJ('restore_test'), az = azNow();
      if (!rt || (az.getUTCDay() === 0 && az.getUTCHours() === 3 && Date.now() - rt.at > 20 * 3600000) || Date.now() - rt.at > 8 * 864e5) restoreTest('Weekly check');
    } catch (e) { console.error('Backup watchdog error:', e.message); }
  }

  // ---------- owner screens (People & permissions access) ----------
  // Personal accounts only: the shared team PIN can never back up, download or restore data.
  let owner = (req, res) => res.status(503).json({ error: 'Starting up' });
  const ownerMw = (req, res, next) => owner(req, res, next);
  app.get('/admin/api/protection', ownerMw, (req, res) => {
    res.json({
      lastBackup: getJ('last_backup'), backupError: getJ('last_backup_error'), restoreTest: getJ('restore_test'), disk: getJ('disk'),
      drive: { enabled: driveOn, lastOk: getSetting('drive_last_ok'), error: getSetting('drive_error') }, alertsTo: ownerEmail || '', mailOn: mail.enabled,
      backups: files().reverse().map(f => ({ file: f, tier: tierOf(f), size: fs.statSync(path.join(dir, f)).size, at: fs.statSync(path.join(dir, f)).mtime.toISOString() }))
    });
  });
  app.post('/admin/api/protection/backup', ownerMw, async (req, res) => {
    const r = await backupNow('manual');
    if (!r) return res.status(500).json({ error: 'The backup failed. ' + (getJ('last_backup_error')?.error || '') });
    logEvent(null, null, req.who, 'admin', 'Made a backup now: ' + r.file); res.json(r);
  });
  app.post('/admin/api/protection/restore-test', ownerMw, (req, res) => res.json(restoreTest(req.who, req.body?.file)));
  app.get('/admin/api/protection/download/:file', ownerMw, (req, res) => {
    const f = path.basename(req.params.file);
    if (!NAME_RE.test(f) || !fs.existsSync(path.join(dir, f))) return res.status(404).json({ error: 'Not found' });
    logEvent(null, null, req.who, 'admin', 'Downloaded backup ' + f);
    res.download(path.join(dir, f), f);
  });
  // Restore: upload a .db or .db.gz (from this list or Google Drive). It's checked, the current data is backed up,
  // then the app restarts and swaps the file in. The replaced database is kept as .before-restore-<date>.
  app.post('/admin/api/protection/restore', ownerMw, express.raw({ type: () => true, limit: '500mb' }), async (req, res) => {
    if (req.query.confirm !== 'RESTORE') return res.status(400).json({ error: 'Type RESTORE to confirm.' });
    let buf = req.body;
    if (!Buffer.isBuffer(buf) || buf.length < 100) return res.status(400).json({ error: 'Choose a backup file first.' });
    try { if (buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf); } catch { return res.status(400).json({ error: 'That .gz file is damaged.' }); }
    if (buf.subarray(0, 15).toString() !== 'SQLite format 3') return res.status(400).json({ error: 'That isn’t a database backup file.' });
    const tmp = cfg.dbFile + '.restore.tmp'; fs.writeFileSync(tmp, buf);
    let r; try { r = inspect(tmp); } catch (e) { for (const x of ['', '-wal', '-shm']) fs.rmSync(tmp + x, { force: true }); return res.status(400).json({ error: 'Can’t open that file: ' + e.message }); }
    const bad = [r.integrity !== 'ok' && 'it failed the integrity check', !r.hasOrders && 'it has no orders/products tables', !r.ownerLogin && 'no owner could sign in'].filter(Boolean);
    if (bad.length) { for (const x of ['', '-wal', '-shm']) fs.rmSync(tmp + x, { force: true }); return res.status(400).json({ error: 'Not restored: ' + bad.join(', ') + '.' }); }
    const pre = await backupNow('manual');
    for (const x of ['-wal', '-shm']) fs.rmSync(tmp + x, { force: true });
    fs.renameSync(tmp, cfg.dbFile + '.restore');
    logEvent(null, null, req.who, 'admin', `Restoring from an uploaded backup (${r.counts.orders} orders). Current data saved first as ${pre?.file || '(backup failed)'}; restarting.`);
    res.json({ ok: true, counts: r.counts, savedAs: pre?.file || null });
    setTimeout(() => { console.log('Restarting to finish the restore'); process.exit(0); }, 1500);
  });

  // ---------- off-site copy: a Google Apps Script in the company Drive pulls backups and customer files ----------
  // It proves itself with a long key the owner copies from HQ → People → Protection. Nothing about Google is stored here.
  const offKey = () => { let k = getSetting('offsite_key'); if (!k) { k = crypto.randomBytes(32).toString('base64url'); setSetting('offsite_key', k); } return k; };
  const offHits = new Map();
  function offsiteOK(req, res) {
    const ip = req.ip, h = offHits.get(ip) || { n: 0, t: Date.now() };
    if (Date.now() - h.t > 3600000) { h.n = 0; h.t = Date.now(); }
    if (++h.n > 600) { offHits.set(ip, h); res.status(429).json({ error: 'Slow down' }); return false; }
    offHits.set(ip, h);
    const k = String(req.headers['x-backup-key'] || ''), good = offKey();
    if (k.length !== good.length || !crypto.timingSafeEqual(Buffer.from(k), Buffer.from(good))) {
      logEvent(null, null, 'Off-site copy', 'admin', 'Rejected: wrong backup key from ' + ip); res.status(401).json({ error: 'Wrong key' }); return false;
    }
    setJ('offsite_seen', { at: Date.now() }); return true;
  }
  const upRoot = path.resolve(cfg.uploadDir || '.');
  app.get('/api/offsite/manifest', (req, res) => {
    if (!offsiteOK(req, res)) return;
    const since = Math.max(0, +req.query.since || 0);
    const files = db.prepare('SELECT rowid AS id, name, created FROM files WHERE rowid > ? ORDER BY rowid LIMIT 400').all(since);
    res.json({ db: getJ('last_backup_offsite') || getJ('last_backup'), files, more: files.length === 400 });
  });
  app.get('/api/offsite/db', (req, res) => {
    if (!offsiteOK(req, res)) return;
    const last = getJ('last_backup_offsite') || getJ('last_backup'), fp = last && path.join(dir, last.file);
    if (!fp || !fs.existsSync(fp)) return res.status(404).json({ error: 'No backup yet' });
    const gz = zlib.gzipSync(fs.readFileSync(fp), { level: 6 });
    setJ('offsite_db', { at: Date.now(), file: last.file, gz: gz.length });
    logEvent(null, null, 'Off-site copy', 'backup', 'Google Drive copied backup ' + last.file);
    res.set({ 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="${last.file}.gz"`, 'Cache-Control': 'no-store' }).send(gz);
  });
  app.get('/api/offsite/file/:id', (req, res) => {
    if (!offsiteOK(req, res)) return;
    const f = db.prepare('SELECT rowid AS id, path, name FROM files WHERE rowid = ?').get(+req.params.id);
    const fp = f && path.resolve(f.path);
    if (!fp || !fp.startsWith(upRoot + path.sep) || !fs.existsSync(fp)) return res.status(404).json({ error: 'Not found' });
    setJ('offsite_files', { at: Date.now(), upTo: f.id });
    res.set('Cache-Control', 'no-store').sendFile(fp);
  });
  app.get('/admin/api/protection/offsite', ownerMw, (req, res) => {
    const upTo = getJ('offsite_files')?.upTo || 0;
    res.json({ key: offKey(), seen: getJ('offsite_seen'), db: getJ('offsite_db'), files: getJ('offsite_files'), pending: db.prepare('SELECT COUNT(*) c FROM files WHERE rowid > ?').get(upTo).c });
  });
  app.post('/admin/api/protection/offsite/rotate', ownerMw, (req, res) => {
    setSetting('offsite_key', crypto.randomBytes(32).toString('base64url'));
    logEvent(null, null, req.who, 'admin', 'Changed the off-site backup key'); res.json({ ok: true });
  });

  return {
    setOwner(mw) { owner = mw; },
    start() {
      setTimeout(tick, 30000); setInterval(tick, 60000);
      setTimeout(watch, 5 * 60000); setInterval(watch, 15 * 60000);
      console.log(`Backups on the server every 5 min / hourly / nightly in ${dir}; weekly restore test; alerts to ${ownerEmail || 'nobody (set OWNER_EMAIL)'}`);
    },
    backupNow, restoreTest, watch
  };
}
