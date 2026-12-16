// How many backups are kept: normal 6 / 12 / 14 / 4, emergency 3 / 6 / 3 / 3 (5min / hourly / nightly / manual), always the newest.
// Run: node test/protect-retention.js   (uses a temp folder; free disk space is faked so it behaves the same on any machine)
import Database from 'better-sqlite3';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mountProtection } from '../lib/protect.js';

let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const TIERS = ['5min', 'hourly', 'nightly', 'manual'], NORMAL = [6, 12, 14, 4], LOW = [3, 6, 3, 3], MADE = 20;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'retention-'));
const realStat = fs.statfsSync; let freeMB = 100000;
fs.statfsSync = () => ({ bsize: 1048576, blocks: 200000, bavail: freeMB });

async function run(label, free, want) {
  console.log(`\n${label}`);
  freeMB = free;
  const data = path.join(root, label.replace(/\W+/g, '-')), bdir = path.join(data, 'backups'); fs.mkdirSync(bdir, { recursive: true });
  const dbFile = path.join(data, 'store.db'), db = new Database(dbFile); db.pragma('journal_mode = WAL');
  db.exec("CREATE TABLE orders(id INTEGER PRIMARY KEY, body TEXT); INSERT INTO orders(body) VALUES ('one'), ('two')"); // stays in the -wal
  // 20 old backups in every tier, written in shuffled order so "newest" has to come from the name
  const name = (t, i) => `ballistic-store-${t}-2026-11-${String(i + 1).padStart(2, '0')}-09-00-00-000.db`;
  const valid = Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(200)]);
  for (let i = 0; i < MADE; i++) for (const t of TIERS) fs.writeFileSync(path.join(bdir, name(t, (i * 7) % MADE)), valid);
  // must never be deleted: database side files, before-restore copies (with their -wal/-shm), files that only look like backups
  const keep = {};
  const put = (f, txt) => { fs.writeFileSync(f, txt); fs.utimesSync(f, new Date('2026-01-01'), new Date('2026-01-01')); keep[f] = txt; };
  for (const x of ['', '-wal', '-shm']) { put(`${dbFile}.before-restore-2026-01-01-10-00${x}`, 'old copy' + x); put(path.join(bdir, `store.db.before-restore-2026-01-01-10-00${x}`), 'old copy' + x); }
  for (const f of ['notes.txt', 'ballistic-store-weekly-2026-01-01.db', 'copy-of-ballistic-store-5min-2026-01-01.db', 'ballistic-store-5min-2026-01-01.db.gz']) put(path.join(bdir, f), 'not ours');
  put(path.join(data, 'ballistic-store-5min-2026-01-01-00-00-00-000.db'), 'right name, wrong folder');
  const ino = Object.fromEntries(['', '-wal', '-shm'].map(x => [x, fs.statSync(dbFile + x).ino]));

  // Every file the code tries to delete
  const deleted = [], realUnlink = fs.unlinkSync; fs.unlinkSync = f => { deleted.push(path.resolve(String(f))); return realUnlink(f); };
  const S = new Map(), logs = [], oLog = console.log; console.log = (...a) => logs.push(a.join(' '));
  let r; try {
    const P = mountProtection(express(), { db, cfg: { dbFile, staffEmail: '', uploadDir: data }, mail: { send() { }, enabled: false },
      logEvent() { }, getSetting: k => S.get(k) ?? null, setSetting: (k, v) => S.set(k, String(v)) });
    // journal appears while the database is being written to; stand in for one during the prune
    put(dbFile + '-journal', ''); r = await P.backupNow('5min');
  } finally { console.log = oLog; fs.unlinkSync = realUnlink; }

  ok(!!r, 'a 5min backup was made');
  const left = fs.readdirSync(bdir);
  TIERS.forEach((t, n) => {
    const got = left.filter(f => new RegExp(`^ballistic-store-${t}-[\\d-]+\\.db$`).test(f)).sort();
    const old = Array.from({ length: MADE }, (_, i) => name(t, i));
    // emergency runs before the new backup is written, so 5min ends as its 3 plus the new one; normal runs again afterwards
    const expect = t !== '5min' ? old.slice(-want[n]) : free > 1000 ? [...old.slice(-(want[n] - 1)), r?.file] : [...old.slice(-want[n]), r?.file];
    ok(JSON.stringify(got) === JSON.stringify(expect), `${t}: ${got.length} left${t === '5min' && free <= 1000 ? ` (${want[n]} + the new one)` : ''}, the newest ones`);
  });
  ok(logs.some(l => /emergency prune/.test(l)) === (free <= 1000), free <= 1000 ? 'the emergency prune ran' : 'the emergency prune did not run');
  ok(Object.entries(keep).every(([f, txt]) => fs.existsSync(f) && fs.readFileSync(f, 'utf8') === txt), 'before-restore copies, -journal and files that are not backups untouched');
  ok(['', '-wal', '-shm'].every(x => fs.existsSync(dbFile + x) && fs.statSync(dbFile + x).ino === ino[x]) && db.prepare('SELECT COUNT(*) c FROM orders').get().c === 2, 'live database, -wal and -shm untouched');
  ok(deleted.length > 0 && deleted.every(f => path.dirname(f) === bdir && /^ballistic-store-(5min|hourly|nightly|manual)-[\d-]+\.db$/.test(path.basename(f))), `all ${deleted.length} deleted files were backups by name, inside the backups folder`);
  db.close();
}

await run('normal prune', 100000, NORMAL);
await run('emergency prune', 0, LOW);

fs.statfsSync = realStat; fs.rmSync(root, { recursive: true, force: true });
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
