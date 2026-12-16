// Backups on a full disk: they must clean up and start working again on their own.
// Run: node test/protect-disk.js <folder on a small disk, e.g. a 48 MB tmpfs>
// Without a folder it uses a temp dir and skips the "really full disk" part.
import Database from 'better-sqlite3';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mountProtection } from '../lib/protect.js';

const root = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'protect-'));
const realDisk = !!process.argv[2];
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const MB = b => Math.round(b / 1048576);
const freeB = d => { const s = fs.statfsSync(d); return s.bavail * s.bsize; };

const dataDir = path.join(root, 'data-' + Date.now()); fs.mkdirSync(dataDir, { recursive: true });
const dbFile = path.join(dataDir, 'ballistic-store.db');
const db = new Database(dbFile); db.pragma('journal_mode = WAL');
db.exec(`CREATE TABLE orders(id INTEGER PRIMARY KEY, body TEXT); CREATE TABLE products(id INTEGER PRIMARY KEY, body TEXT);
  CREATE TABLE categories(id INTEGER PRIMARY KEY); CREATE TABLE users(id INTEGER PRIMARY KEY, active INT, role TEXT); CREATE TABLE settings(k TEXT PRIMARY KEY, v TEXT);
  CREATE TABLE files(name TEXT, path TEXT, created TEXT); INSERT INTO users(active, role) VALUES (1, 'owner');`);
const ins = db.prepare('INSERT INTO orders(body) VALUES (?)'), pad = 'x'.repeat(2000);
db.transaction(() => { for (let i = 0; i < 2500; i++) ins.run(pad + i); })(); // ~5 MB
db.pragma('wal_checkpoint(TRUNCATE)');

const S = new Map(), events = [];
const lines = []; const oErr = console.error, oLog = console.log;
console.error = (...a) => { lines.push(['err', a.join(' ')]); }; console.log = (...a) => { lines.push(['log', a.join(' ')]); oLog(...a); };
const real = db.backup.bind(db); let mode = 'real', thrown = 0;
const dbx = new Proxy(db, { get(t, k) { if (k === 'backup') return async f => { if (mode === 'failOnce' && !thrown++) throw new Error('database or disk is full'); if (mode === 'always') throw new Error('database or disk is full'); return real(f); }; const v = t[k]; return typeof v === 'function' ? v.bind(t) : v; } });
const P = mountProtection(express(), { db: dbx, cfg: { dbFile, staffEmail: '', publicUrl: '', uploadDir: dataDir }, mail: { send() { }, enabled: false },
  logEvent: (who, kind, msg) => events.push(msg), getSetting: k => S.get(k) ?? null, setSetting: (k, v) => S.set(k, String(v)) });
const bdir = path.join(dataDir, 'backups');
const dbSize = fs.statSync(dbFile).size;
console.log(`database ${MB(dbSize)} MB, disk free ${MB(freeB(bdir))} MB`);

// 1) Fill the backups folder with old backups until the disk is full (or 40 files without a real small disk)
const stamp = i => `2026-12-${String(1 + (i % 9)).padStart(2, '0')}-00-${String(i).padStart(2, '0')}-00-000`;
const tiers = ['5min', 'hourly', 'nightly', 'manual'];
let made = 0;
for (let i = 0; i < 60; i++) {
  const f = path.join(bdir, `ballistic-store-${tiers[i % 4]}-${stamp(i)}.db`);
  try { fs.copyFileSync(dbFile, f); made++; } catch { fs.rmSync(f, { force: true }); break; }
  if (!realDisk && made >= 40) break;
}
// leftovers that must go, and files that must stay
fs.writeFileSync(path.join(bdir, 'ballistic-store-5min-2026-12-09-23-59-00-000.db'), ''); // empty partial
fs.writeFileSync(path.join(bdir, 'ballistic-store-hourly-2026-12-09-23-58-00-000.db.tmp'), 'x');
const oldBR = path.join(bdir, 'ballistic-store.db.before-restore-2026-11-01-10-00'); try { fs.writeFileSync(oldBR, 'old'); fs.utimesSync(oldBR, new Date('2026-11-01'), new Date('2026-11-01')); } catch { }
const newBR = path.join(bdir, 'ballistic-store.db.before-restore-2026-12-15-10-00'); try { fs.writeFileSync(newBR, 'new'); } catch { }
const keepMe = path.join(bdir, 'notes.txt'); try { fs.writeFileSync(keepMe, 'not ours'); } catch { }
console.log(`filled: ${made} old backups, ${MB(freeB(bdir))} MB free`);
if (realDisk) ok(freeB(bdir) < 2 * dbSize, 'disk is too full for a normal backup before the fix runs');

// 2) The next backup cleans up first and succeeds
const r1 = await P.backupNow('5min');
ok(!!r1, 'backup succeeded after the emergency prune' + (r1 ? ` (${r1.file})` : ''));
if (realDisk) ok(lines.some(([, l]) => /emergency prune/.test(l)), 'emergency prune ran');
const left = fs.readdirSync(bdir), count = t => left.filter(f => new RegExp(`^ballistic-store-${t}-[\\d-]+\\.db$`).test(f)).length;
if (realDisk) ok(count('5min') <= 4 && count('hourly') <= 6 && count('nightly') <= 3 && count('manual') <= 3, `kept 5min ${count('5min')} (3 + the new one), hourly ${count('hourly')}, nightly ${count('nightly')}, manual ${count('manual')}`);
if (realDisk) ok(!left.includes('ballistic-store-5min-2026-12-09-23-59-00-000.db') && !left.some(f => f.endsWith('.db.tmp')), 'partial backup files removed');
if (realDisk) ok(!fs.existsSync(oldBR), 'before-restore file older than 7 days removed');
ok(fs.existsSync(newBR), 'recent before-restore file kept');
ok(fs.existsSync(keepMe), 'unrelated file in the backups folder kept');
ok(fs.existsSync(dbFile) && fs.existsSync(dbFile + '-wal') && fs.existsSync(dbFile + '-shm'), 'live database, -wal and -shm untouched');
if (r1) ok(new Database(path.join(bdir, r1.file), { readonly: true }).prepare('SELECT COUNT(*) c FROM orders').get().c === 2500, 'new backup opens and has all 2500 orders');

// 3) A backup that hits "disk full" prunes once and retries once
mode = 'failOnce'; thrown = 0; lines.length = 0;
const r2 = await P.backupNow('hourly');
ok(!!r2 && thrown === 2, 'disk-full error → emergency prune → one retry succeeded');
if (!realDisk) { const l2 = fs.readdirSync(bdir); ok(!l2.some(f => f.endsWith('.db.tmp')) && !fs.existsSync(oldBR) && fs.existsSync(newBR) && fs.existsSync(keepMe), 'emergency prune removed partials + old before-restore, kept the rest'); }

// 4) Failures are logged at most once per 15 minutes, with free MB
mode = 'always'; lines.length = 0;
for (let i = 0; i < 5; i++) await P.backupNow('5min');
const fl = lines.filter(([k, l]) => k === 'err' && /^Backup failed/.test(l));
ok(fl.length === 1, `5 failures → ${fl.length} "Backup failed" line`);
ok(fl[0] && /free \d+ MB/.test(fl[0][1]), 'the line includes free MB: ' + (fl[0] ? fl[0][1] : ''));
ok(!fs.readdirSync(bdir).some(f => /\.db$/.test(f) && fs.statSync(path.join(bdir, f)).size === 0), 'no half-written backups left after failures');
mode = 'real'; lines.length = 0;
const r3 = await P.backupNow('5min');
ok(!!r3 && lines.some(([, l]) => /Backups working again/.test(l)), 'backups resume and say so');

console.error = oErr; db.close();
if (!realDisk) fs.rmSync(root, { recursive: true, force: true });
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
