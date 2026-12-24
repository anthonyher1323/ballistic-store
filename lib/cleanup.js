// One-time clean-up of the test store, approved by Anthony on Dec 24, 2026: the Dec 1 copy read every storefront of the
// BigCommerce account, so it brought in customers and past orders of ADS and Ballistic Diesel. This removes exactly those
// rows from THIS store's own database. BigCommerce is not touched. A full copy of the database is written first and kept.
//
// What is removed:
//   orders     copied from BigCommerce whose storefront (bc_channel) is one of `channels`
//   customers  copied from BigCommerce who signed up on one of `channels`, never bought on the live storefront (on_live = 0)
//              and have no order left here after the orders above are gone
// Nothing is removed when there would be more rows than were approved (maxOrders / maxCustomers).
import fs from 'node:fs';
import path from 'node:path';

export async function removeOtherStorefronts({ db, channels, maxOrders, maxCustomers, keepDir, label = 'ads-diesel' }) {
  const at = new Date().toISOString();
  const ids = (channels || []).map(Number).filter(Boolean);
  if (!ids.length) return { ok: false, at, error: 'No storefronts named.' };
  const ph = ids.map(() => '?').join(',');
  const oWhere = `source = 'bigcommerce' AND bc_channel IN (${ph})`;
  const cWhere = `bc_id IS NOT NULL AND bc_origin IN (${ph}) AND COALESCE(on_live, 0) = 0`;
  const count = () => ({ orders: db.prepare(`SELECT COUNT(*) n FROM orders WHERE ${oWhere}`).get(...ids).n, customers: db.prepare(`SELECT COUNT(*) n FROM customers WHERE ${cWhere}`).get(...ids).n });
  const found = count();
  if (found.orders > maxOrders || found.customers > maxCustomers)
    return { ok: false, at, found, error: `More rows than were approved (${maxOrders} orders, ${maxCustomers} customers). Nothing was removed.` };
  if (!found.orders && !found.customers) return { ok: true, at, found, removed: { orders: 0, customers: 0, returns: 0 }, customersKept: 0, backup: null };

  fs.mkdirSync(keepDir, { recursive: true });
  const file = `before-removing-${label}-${at.slice(0, 19).replace(/[:T]/g, '-')}.db`, full = path.join(keepDir, file);
  await db.backup(full);
  const size = fs.statSync(full).size;
  if (!size) return { ok: false, at, found, error: 'The backup came out empty. Nothing was removed.' };

  const again = count(); // the backup takes a moment: only go on when the rows are still the ones counted
  if (again.orders !== found.orders || again.customers !== found.customers) return { ok: false, at, found, backup: file, error: 'The rows changed while the backup was written. Nothing was removed.' };
  const removed = { orders: 0, customers: 0, returns: 0 };
  db.transaction(() => {
    removed.returns = db.prepare(`DELETE FROM returns WHERE order_id IN (SELECT id FROM orders WHERE ${oWhere})`).run(...ids).changes;
    removed.orders = db.prepare(`DELETE FROM orders WHERE ${oWhere}`).run(...ids).changes;
    removed.customers = db.prepare(`DELETE FROM customers WHERE ${cWhere} AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = customers.id OR (customers.email != '' AND o.email = customers.email))`).run(...ids).changes;
  })();
  return { ok: true, at, found, removed, customersKept: found.customers - removed.customers, backup: file, backupBytes: size };
}
