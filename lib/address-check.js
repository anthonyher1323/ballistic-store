// Address check: reads the live store's public sitemap and reports which of its page addresses this store
// answers (same address, or a saved redirect) and which it does not. Read only: a handful of plain page requests
// to the live site, nothing written anywhere but this store's own settings. Used before the domain is switched,
// so every address Google and old links know keeps working.
const norm = u => { try { u = decodeURIComponent(u); } catch { } return u.toLowerCase().replace(/\/+$/, '') || '/'; };
const locs = xml => [...String(xml).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map(m => m[1].replace(/&amp;/g, '&'));

export function addressCheck({ db, liveBase, getJSON, setJSON, fetchImpl = fetch }) {
  let running = null;
  const get = async u => {
    const r = await fetchImpl(u, { headers: { 'User-Agent': 'StoreAddressCheck/1.0', Accept: 'application/xml,text/xml,*/*' }, signal: AbortSignal.timeout(45000) });
    if (!r.ok) throw new Error(`${new URL(u).pathname}${new URL(u).search} answered ${r.status}`);
    return r.text();
  };
  function known() {
    const set = sql => new Set(db.prepare(sql).all().map(r => norm(r.u || '')));
    return { product: set('SELECT url u FROM products WHERE is_visible = 1 AND url IS NOT NULL'), hiddenProduct: set('SELECT url u FROM products WHERE is_visible = 0 AND url IS NOT NULL'),
      category: set('SELECT url u FROM categories WHERE is_visible = 1 AND url IS NOT NULL'), hiddenCategory: set('SELECT url u FROM categories WHERE is_visible = 0 AND url IS NOT NULL'),
      brand: set('SELECT url u FROM brands WHERE url IS NOT NULL'), page: set("SELECT url u FROM pages WHERE is_visible = 1 AND url IS NOT NULL"), redirect: set('SELECT from_path u FROM redirects'),
      fixed: new Set(['/', '/brands', '/contact-us', '/contact', '/cart.php', '/login.php', '/account.php', '/search.php', '/sitemap.php', '/blog']) };
  }
  // Compare a list of live addresses (full URLs or paths) with what this store answers.
  function compare(live) {
    const k = known(), out = { same: 0, redirected: 0, missing: [], hidden: [] }, seen = new Set();
    for (const { url, kind } of live) {
      let path; try { path = norm(new URL(url, liveBase).pathname); } catch { continue; }
      if (seen.has(path)) continue; seen.add(path);
      if (k.product.has(path) || k.category.has(path) || k.brand.has(path) || k.page.has(path) || k.fixed.has(path)) out.same++;
      else if (k.redirect.has(path) || k.redirect.has(path + '/')) out.redirected++;
      else if (k.hiddenProduct.has(path) || k.hiddenCategory.has(path)) out.hidden.push({ path, kind });
      else out.missing.push({ path, kind });
    }
    // Why is a live product address missing here? Often the product is here under another address: its part number is the
    // tail of the live address (…-bf-250-t4006-a65). List those, so the fix is a redirect or an address change, not a new product.
    const slug = v => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const skus = [...db.prepare("SELECT sku, url, is_visible v, name FROM products WHERE COALESCE(sku, '') != ''").all(),
      ...db.prepare("SELECT v.sku, p.url, p.is_visible v, p.name FROM variants v JOIN products p ON p.id = v.product_id WHERE COALESCE(v.sku, '') != ''").all()]
      .map(r => ({ k: slug(r.sku), url: r.url, v: r.v, name: r.name })).filter(r => r.k.length >= 4).sort((x, y) => y.k.length - x.k.length);
    const names = new Map(db.prepare('SELECT name, url, is_visible v FROM products').all().map(r => [slug(r.name), r]));
    out.bySku = []; out.byName = [];
    for (const m of out.missing) {
      if (m.kind !== 'products') continue;
      const tail = m.path.replace(/^\//, '');
      const hit = skus.find(r => tail === r.k || tail.endsWith('-' + r.k));
      if (hit) { m.here = hit.url; m.why = hit.v ? 'here under another address' : 'here but hidden, under another address'; out.bySku.push(m); continue; }
      const n = names.get(tail);
      if (n) { m.here = n.url; m.why = n.v ? 'same name here, another address' : 'same name here but hidden'; out.byName.push(m); }
    }
    const here = new Set([...k.product, ...k.category, ...k.brand, ...k.page]);
    out.onlyHere = [...here].filter(p => !seen.has(p)).length;
    out.liveAddresses = seen.size;
    return out;
  }
  async function run() {
    if (running) return running;
    running = (async () => {
      const started = new Date().toISOString();
      try {
        const index = locs(await get(liveBase + '/xmlsitemap.php'));
        const live = [], byKind = {};
        for (const sm of index.length ? index : [liveBase + '/xmlsitemap.php']) {
          const kind = (sm.match(/type=([a-z]+)/i) || [])[1] || 'page';
          if (!sm.startsWith(liveBase)) continue; // only the live store's own sitemap files
          const list = locs(await get(sm));
          byKind[kind] = (byKind[kind] || 0) + list.length;
          for (const url of list) live.push({ url, kind });
        }
        const r = compare(live);
        const res = { ok: true, at: new Date().toISOString(), started, live: liveBase, liveAddresses: r.liveAddresses, liveByKind: byKind, answeredSame: r.same, answeredByRedirect: r.redirected,
          hiddenHere: r.hidden.length, missingHere: r.missing.length, onlyHere: r.onlyHere,
          missingByKind: r.missing.reduce((a, m) => (a[m.kind] = (a[m.kind] || 0) + 1, a), {}),
          missingButHereBySku: r.bySku.length, missingButHereByName: r.byName.length, missingNotHereAtAll: r.missing.filter(m => m.kind === 'products' && !m.here).length,
          examples: { bySku: r.bySku.slice(0, 6), byName: r.byName.slice(0, 4), notHere: r.missing.filter(m => m.kind === 'products' && !m.here).slice(0, 8) },
          missing: r.missing.slice(0, 60), hidden: r.hidden.slice(0, 200) };
        setJSON('address_check', res); return res;
      } catch (e) { const res = { ok: false, at: new Date().toISOString(), started, live: liveBase, error: e.message }; setJSON('address_check', res); return res; }
      finally { running = null; }
    })();
    return running;
  }
  return { run, compare, last: () => getJSON('address_check', null), running: () => !!running };
}
