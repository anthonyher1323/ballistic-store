// Database: one SQLite file. Catalog tables mirror what BigCommerce had so nothing is lost in the move.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export function openDb(file) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY, parent_id INTEGER DEFAULT 0, name TEXT NOT NULL, description TEXT DEFAULT '',
    url TEXT UNIQUE, sort_order INTEGER DEFAULT 0, image_url TEXT DEFAULT '', is_visible INTEGER DEFAULT 1,
    meta_title TEXT DEFAULT '', meta_desc TEXT DEFAULT '');
  CREATE TABLE IF NOT EXISTS brands (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, url TEXT UNIQUE, image_url TEXT DEFAULT '', meta_desc TEXT DEFAULT '');
  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, sku TEXT DEFAULT '', url TEXT UNIQUE, type TEXT DEFAULT 'physical',
    price REAL DEFAULT 0, sale_price REAL DEFAULT 0, retail_price REAL DEFAULT 0, cost_price REAL DEFAULT 0,
    description TEXT DEFAULT '', brand_id INTEGER, weight REAL DEFAULT 0, width REAL DEFAULT 0, height REAL DEFAULT 0, depth REAL DEFAULT 0,
    inventory_level INTEGER DEFAULT 0, inventory_tracking TEXT DEFAULT 'none', inventory_warning INTEGER DEFAULT 0,
    is_visible INTEGER DEFAULT 1, is_featured INTEGER DEFAULT 0, total_sold INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0,
    availability TEXT DEFAULT 'available', availability_desc TEXT DEFAULT '', condition TEXT DEFAULT 'New',
    upc TEXT DEFAULT '', mpn TEXT DEFAULT '', gtin TEXT DEFAULT '', meta_title TEXT DEFAULT '', meta_desc TEXT DEFAULT '',
    search_keywords TEXT DEFAULT '', warranty TEXT DEFAULT '', free_shipping INTEGER DEFAULT 0, fixed_shipping REAL DEFAULT 0,
    min_qty INTEGER DEFAULT 0, max_qty INTEGER DEFAULT 0, date_created TEXT, date_modified TEXT, views INTEGER DEFAULT 0);
  CREATE INDEX IF NOT EXISTS products_brand ON products(brand_id);
  CREATE TABLE IF NOT EXISTS product_categories (product_id INTEGER, category_id INTEGER, PRIMARY KEY (product_id, category_id));
  CREATE INDEX IF NOT EXISTS pc_cat ON product_categories(category_id);
  CREATE TABLE IF NOT EXISTS images (
    id INTEGER PRIMARY KEY, product_id INTEGER, url TEXT, local TEXT DEFAULT '', sort INTEGER DEFAULT 0, is_thumb INTEGER DEFAULT 0, alt TEXT DEFAULT '');
  CREATE INDEX IF NOT EXISTS images_p ON images(product_id);
  CREATE TABLE IF NOT EXISTS variants (
    id INTEGER PRIMARY KEY, product_id INTEGER, sku TEXT DEFAULT '', price REAL, sale_price REAL, weight REAL,
    inventory_level INTEGER DEFAULT 0, purchasing_disabled INTEGER DEFAULT 0, image_url TEXT DEFAULT '', option_values TEXT DEFAULT '[]');
  CREATE INDEX IF NOT EXISTS variants_p ON variants(product_id);
  CREATE TABLE IF NOT EXISTS options (
    id INTEGER PRIMARY KEY, product_id INTEGER, display_name TEXT, type TEXT, sort INTEGER DEFAULT 0, vals TEXT DEFAULT '[]');
  CREATE TABLE IF NOT EXISTS modifiers (
    id INTEGER PRIMARY KEY, product_id INTEGER, display_name TEXT, type TEXT, required INTEGER DEFAULT 0, sort INTEGER DEFAULT 0,
    config TEXT DEFAULT '{}', vals TEXT DEFAULT '[]');
  CREATE TABLE IF NOT EXISTS custom_fields (id INTEGER PRIMARY KEY, product_id INTEGER, name TEXT, value TEXT);
  CREATE TABLE IF NOT EXISTS related (product_id INTEGER, related_id INTEGER, PRIMARY KEY (product_id, related_id));
  CREATE TABLE IF NOT EXISTS videos (id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER, video_id TEXT, title TEXT DEFAULT '');
  CREATE TABLE IF NOT EXISTS reviews (
    id INTEGER PRIMARY KEY, product_id INTEGER, title TEXT, text TEXT, rating INTEGER, name TEXT, email TEXT DEFAULT '',
    status TEXT DEFAULT 'approved', date TEXT);
  CREATE TABLE IF NOT EXISTS pages (
    id INTEGER PRIMARY KEY, name TEXT, url TEXT UNIQUE, body TEXT DEFAULT '', is_visible INTEGER DEFAULT 1, in_menu INTEGER DEFAULT 1,
    sort INTEGER DEFAULT 0, meta_title TEXT DEFAULT '', meta_desc TEXT DEFAULT '', type TEXT DEFAULT 'page');
  CREATE TABLE IF NOT EXISTS redirects (from_path TEXT PRIMARY KEY, to_url TEXT);
  CREATE TABLE IF NOT EXISTS checkouts (
    session_id TEXT PRIMARY KEY, created TEXT, cart TEXT, totals TEXT, order_id INTEGER);
  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY, created TEXT, status TEXT DEFAULT 'Awaiting Fulfillment', email TEXT, name TEXT, phone TEXT DEFAULT '',
    ship TEXT DEFAULT '{}', bill TEXT DEFAULT '{}', items TEXT DEFAULT '[]', subtotal REAL, shipping REAL, tax REAL, discount REAL DEFAULT 0, total REAL,
    shipping_method TEXT DEFAULT '', pickup INTEGER DEFAULT 0, stripe_session TEXT UNIQUE, stripe_pi TEXT DEFAULT '',
    carrier TEXT DEFAULT '', tracking TEXT DEFAULT '', notes TEXT DEFAULT '', customer_note TEXT DEFAULT '',
    paid_at TEXT, shipped_at TEXT, refunded REAL DEFAULT 0, lookup TEXT);
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE, name TEXT, pass TEXT, role TEXT DEFAULT 'staff', active INTEGER DEFAULT 1, created TEXT);
  CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, who TEXT, kind TEXT, message TEXT, ip TEXT DEFAULT '');
  CREATE TABLE IF NOT EXISTS files (name TEXT, path TEXT, created TEXT);
  CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, created TEXT, name TEXT, email TEXT, phone TEXT, subject TEXT, body TEXT, handled INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS subscribers (email TEXT PRIMARY KEY, created TEXT);
  CREATE TABLE IF NOT EXISTS bulk_pricing (id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER, qmin INTEGER, qmax INTEGER, type TEXT, amount REAL);
  CREATE INDEX IF NOT EXISTS bulk_p ON bulk_pricing(product_id);
  CREATE TABLE IF NOT EXISTS questions (id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER, name TEXT, email TEXT, question TEXT, answer TEXT DEFAULT '', created TEXT, answered_at TEXT, public INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS mail_log (kind TEXT, ref TEXT, sent TEXT, PRIMARY KEY (kind, ref));
  CREATE TABLE IF NOT EXISTS fitment (id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER, year INTEGER, make TEXT, model TEXT, submodel TEXT DEFAULT 'All',
    drive TEXT DEFAULT 'All', doors TEXT DEFAULT 'All', body TEXT DEFAULT 'All', engine TEXT DEFAULT 'All', parttype TEXT DEFAULT '', notes TEXT DEFAULT '', source TEXT DEFAULT 'apa');
  CREATE INDEX IF NOT EXISTS fit_ymm ON fitment(year, make, model);
  CREATE INDEX IF NOT EXISTS fit_p ON fitment(product_id);
  CREATE TABLE IF NOT EXISTS customers (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE, name TEXT DEFAULT '', company TEXT DEFAULT '', phone TEXT DEFAULT '',
    bc_id INTEGER, bc_group TEXT DEFAULT '', type TEXT DEFAULT 'retail', dealer_status TEXT DEFAULT 'none', tier TEXT DEFAULT '', terms TEXT DEFAULT 'card', terms_days INTEGER DEFAULT 30,
    credit_limit REAL DEFAULT 0, tax_exempt INTEGER DEFAULT 0, price_list INTEGER, application TEXT DEFAULT '{}', addresses TEXT DEFAULT '[]', garage TEXT DEFAULT '[]',
    notes TEXT DEFAULT '', created TEXT, last_login TEXT, accepts_marketing INTEGER DEFAULT 0);
  CREATE TABLE IF NOT EXISTS price_records (price_list INTEGER, variant_id INTEGER, product_id INTEGER, price REAL, sale_price REAL, PRIMARY KEY (price_list, variant_id));
  CREATE TABLE IF NOT EXISTS price_lists (id INTEGER PRIMARY KEY, name TEXT, active INTEGER DEFAULT 1);
  CREATE TABLE IF NOT EXISTS returns (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER, customer_id INTEGER, email TEXT, items TEXT DEFAULT '[]', reason TEXT, note TEXT DEFAULT '',
    status TEXT DEFAULT 'Requested', created TEXT, updated TEXT, admin_note TEXT DEFAULT '', refund REAL DEFAULT 0);
  CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(name, sku, brand, cats, keywords, body, tokenize='porter unicode61');
  `);
  for (const sql of ["ALTER TABLE products ADD COLUMN made_to_order INTEGER DEFAULT 0", "ALTER TABLE products ADD COLUMN hq_at TEXT", "ALTER TABLE reviews ADD COLUMN verified INTEGER DEFAULT 0", "ALTER TABLE reviews ADD COLUMN source TEXT DEFAULT 'bigcommerce'", "ALTER TABLE reviews ADD COLUMN order_id INTEGER", "ALTER TABLE orders ADD COLUMN customer_id INTEGER", "ALTER TABLE orders ADD COLUMN po TEXT DEFAULT ''", "ALTER TABLE orders ADD COLUMN dropship INTEGER DEFAULT 0", "ALTER TABLE orders ADD COLUMN source TEXT DEFAULT 'web'", "ALTER TABLE orders ADD COLUMN payment TEXT DEFAULT 'card'", "ALTER TABLE orders ADD COLUMN due_date TEXT", "ALTER TABLE orders ADD COLUMN paid INTEGER DEFAULT 1", "ALTER TABLE orders ADD COLUMN dealer INTEGER DEFAULT 0", "ALTER TABLE checkouts ADD COLUMN meta TEXT DEFAULT '{}'", "ALTER TABLE customers ADD COLUMN wishlist TEXT DEFAULT '[]'", "ALTER TABLE pages ADD COLUMN published TEXT", "ALTER TABLE orders ADD COLUMN bc_channel INTEGER", "ALTER TABLE customers ADD COLUMN bc_origin INTEGER", "ALTER TABLE customers ADD COLUMN on_live INTEGER",
    "ALTER TABLE orders ADD COLUMN changed INTEGER DEFAULT 0", "ALTER TABLE customers ADD COLUMN changed INTEGER DEFAULT 0", "ALTER TABLE orders ADD COLUMN need_by TEXT", "ALTER TABLE orders ADD COLUMN review TEXT DEFAULT ''", "ALTER TABLE orders ADD COLUMN refund_log TEXT DEFAULT '[]'"]) { try { db.exec(sql); } catch { } }
  // "changed" is stamped by the database itself whenever an order or a customer row is written, whatever code wrote it.
  // Ballistic HQ reads "everything changed since my last read" from it (lib/hq-link.js), so a cancel, a refund or a new level is never missed.
  const NOW_MS = "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)";
  for (const t of ['orders', 'customers']) db.exec(`
    CREATE TRIGGER IF NOT EXISTS ${t}_changed_ins AFTER INSERT ON ${t} BEGIN UPDATE ${t} SET changed = ${NOW_MS} WHERE id = NEW.id; END;
    CREATE TRIGGER IF NOT EXISTS ${t}_changed_upd AFTER UPDATE ON ${t} WHEN NEW.changed IS OLD.changed BEGIN UPDATE ${t} SET changed = ${NOW_MS} WHERE id = NEW.id; END;
    CREATE INDEX IF NOT EXISTS ${t}_changed ON ${t} (changed, id);`);
  return db;
}

// Rebuild the search index (fast; a few thousand products takes well under a second).
export function reindex(db) {
  const rows = db.prepare(`SELECT p.id, p.name, p.sku, p.search_keywords, p.description, b.name brand,
    (SELECT group_concat(v.sku, ' ') FROM variants v WHERE v.product_id = p.id) vskus,
    (SELECT group_concat(c.name, ' ') FROM product_categories pc JOIN categories c ON c.id = pc.category_id WHERE pc.product_id = p.id) cats
    FROM products p LEFT JOIN brands b ON b.id = p.brand_id WHERE p.is_visible = 1`).all();
  const strip = h => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').slice(0, 4000);
  const ins = db.prepare('INSERT INTO search (rowid, name, sku, brand, cats, keywords, body) VALUES (?, ?, ?, ?, ?, ?, ?)');
  db.transaction(() => {
    db.prepare('DELETE FROM search').run();
    for (const r of rows) ins.run(r.id, r.name, [r.sku, r.vskus].filter(Boolean).join(' '), r.brand || '', r.cats || '', r.search_keywords || '', strip(r.description));
  })();
  return rows.length;
}
