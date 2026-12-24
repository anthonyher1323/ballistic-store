// The one-time removal of another storefront's customers and orders: only the marked rows go, a backup is written first,
// and nothing goes when there are more rows than were approved.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import Database from 'better-sqlite3';
import { openDb } from '../lib/db.js';
import { removeOtherStorefronts } from '../lib/cleanup.js';
let failed = 0; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) failed++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-'));
try {
  const db = openDb(path.join(tmp, 'store.db'));
  const cust = db.prepare("INSERT INTO customers (id, email, name, bc_id, bc_origin, on_live, created) VALUES (?, ?, ?, ?, ?, ?, '2026-01-01')");
  cust.run(1, 'live@test.com', 'Live Buyer', 101, 1, 1);      // signed up on the live storefront
  cust.run(2, 'other@test.com', 'Other Only', 102, 2, 0);     // other storefront only
  cust.run(3, 'both@test.com', 'Signed Up Elsewhere', 103, 2, 1); // signed up elsewhere, bought on live
  cust.run(4, 'ebay@test.com', 'Other With Marketplace Order', 104, 2, 0); // other storefront, but has an order that stays
  cust.run(5, 'here@test.com', 'Made Here', null, null, null); // an account made on this store
  const ord = db.prepare("INSERT INTO orders (id, created, email, name, total, source, bc_channel, customer_id) VALUES (?, '2026-01-02', ?, ?, 10, ?, ?, ?)");
  ord.run(9001, 'live@test.com', 'Live Buyer', 'bigcommerce', 1, 1);
  ord.run(9002, 'other@test.com', 'Other Only', 'bigcommerce', 2, 2);
  ord.run(9003, 'both@test.com', 'Signed Up Elsewhere', 'bigcommerce', 1, 3);
  ord.run(9004, 'ebay@test.com', 'Other With Marketplace Order', 'bigcommerce', 7, 4);
  ord.run(9005, 'live@test.com', 'Live Buyer', 'bigcommerce', 2, 1); // a live customer's order on the other storefront
  ord.run(9006, 'here@test.com', 'Made Here', 'store', null, 5);
  db.prepare("INSERT INTO returns (order_id, customer_id, email, created, updated) VALUES (9002, 2, 'other@test.com', '2026-01-03', '2026-01-03')").run();

  const keepDir = path.join(tmp, 'kept');
  const no = await removeOtherStorefronts({ db, channels: [2], maxOrders: 1, maxCustomers: 5, keepDir });
  ok(no.ok === false && db.prepare('SELECT COUNT(*) n FROM orders').get().n === 6 && !fs.existsSync(keepDir), 'more rows than approved: nothing is removed and no backup is written');

  const r = await removeOtherStorefronts({ db, channels: [2], maxOrders: 2, maxCustomers: 2, keepDir });
  ok(r.ok && r.removed.orders === 2 && r.removed.customers === 1 && r.removed.returns === 1 && r.customersKept === 1, `the other storefront's 2 orders and 1 customer are removed; a customer with an order that stays is kept (${JSON.stringify(r.removed)})`);
  ok(db.prepare('SELECT id FROM orders ORDER BY id').all().map(r => r.id).join() === '9001,9003,9004,9006', 'live, marketplace and this store’s own orders stay');
  ok(db.prepare('SELECT id FROM customers ORDER BY id').all().map(r => r.id).join() === '1,3,4,5', 'live customers, a buyer who signed up elsewhere and accounts made here stay');
  const b = new Database(path.join(keepDir, r.backup), { readonly: true });
  ok(b.prepare('SELECT COUNT(*) n FROM orders').get().n === 6 && b.prepare('SELECT COUNT(*) n FROM customers').get().n === 5 && r.backupBytes > 0, 'the backup written first still holds every row');
  b.close();
  ok(!JSON.stringify(r).match(/@|Buyer|Only/), 'the result holds counts and the backup name only');
  const again = await removeOtherStorefronts({ db, channels: [2], maxOrders: 2, maxCustomers: 2, keepDir });
  ok(again.ok && again.removed.orders === 0 && again.removed.customers === 0, 'running it again removes nothing more');
  db.close();
} catch (e) { ok(false, 'crashed: ' + (e.stack || e.message)); }
finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
