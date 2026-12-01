// Catalog reads, prices, stock and the server-side cart. Every total the customer pays is computed here,
// never trusted from the browser.
export function catalog(db, getJSON) {
  const J = (s, d) => { try { return JSON.parse(s); } catch { return d; } };
  const round = v => Math.round(v * 100) / 100;
  const q = {
    product: db.prepare('SELECT * FROM products WHERE id = ?'),
    byUrl: db.prepare('SELECT * FROM products WHERE url = ? COLLATE NOCASE'),
    images: db.prepare('SELECT * FROM images WHERE product_id = ? ORDER BY is_thumb DESC, sort, id'),
    variants: db.prepare('SELECT * FROM variants WHERE product_id = ? ORDER BY id'),
    variant: db.prepare('SELECT * FROM variants WHERE id = ? AND product_id = ?'),
    options: db.prepare('SELECT * FROM options WHERE product_id = ? ORDER BY sort, id'),
    modifiers: db.prepare('SELECT * FROM modifiers WHERE product_id = ? ORDER BY sort, id'),
    fields: db.prepare('SELECT name, value FROM custom_fields WHERE product_id = ? ORDER BY id'),
    brand: db.prepare('SELECT * FROM brands WHERE id = ?'),
    cats: db.prepare('SELECT c.* FROM product_categories pc JOIN categories c ON c.id = pc.category_id WHERE pc.product_id = ? AND c.is_visible = 1'),
    videos: db.prepare('SELECT * FROM videos WHERE product_id = ?'),
    reviews: db.prepare("SELECT * FROM reviews WHERE product_id = ? AND status = 'approved' ORDER BY date DESC"),
    thumb: db.prepare('SELECT COALESCE(NULLIF(local, \'\'), url) u FROM images WHERE product_id = ? ORDER BY is_thumb DESC, sort, id LIMIT 1'),
    bulk: db.prepare('SELECT qmin, qmax, type, amount FROM bulk_pricing WHERE product_id = ? ORDER BY qmin'),
    rating: db.prepare("SELECT COUNT(*) n, AVG(rating) avg FROM reviews WHERE product_id = ? AND status = 'approved'"),
    questions: db.prepare('SELECT * FROM questions WHERE product_id = ? AND public = 1 AND answer != \'\' ORDER BY id DESC')
  };
  // Quantity-break price ("buy 10+, save 10%") from the BigCommerce bulk pricing rules.
  function tierPrice(pid, unit, qty) {
    const rules = q.bulk.all(pid);
    const r = rules.filter(x => qty >= x.qmin && (!x.qmax || qty <= x.qmax)).pop();
    const next = rules.find(x => x.qmin > qty);
    const apply = x => x.type === 'fixed' ? x.amount : x.type === 'price' ? Math.max(0, unit - x.amount) : unit * (1 - x.amount / 100);
    return { unit: r ? round(apply(r)) : unit, rule: r || null, next: next ? { qty: next.qmin, unit: round(apply(next)), label: next.type === 'percent' ? `${+next.amount}% off` : null } : null };
  }
  const tierLabel = x => x.type === 'percent' ? `${+x.amount}% off` : x.type === 'price' ? `$${(+x.amount).toFixed(2)} off each` : `$${(+x.amount).toFixed(2)} each`;
  const settings = () => getJSON('store_settings', {});

  const imgUrl = im => (im ? im.local || im.url : '');
  const thumb = pid => q.thumb.get(pid)?.u || '';

  // price range + stock summary for listings
  function summary(p) {
    const vs = q.variants.all(p.id);
    const prices = vs.length > 1 ? vs.map(v => unitPrice(p, v)) : [unitPrice(p, vs[0])];
    const was = vs.length > 1 ? null : (p.sale_price > 0 && p.sale_price < p.price ? p.price : (p.retail_price > unitPrice(p, vs[0]) ? p.retail_price : null));
    return { id: p.id, name: p.name, url: p.url, sku: p.sku, img: thumb(p.id), min: Math.min(...prices), max: Math.max(...prices), was,
      inStock: stockOf(p, vs.length > 1 ? null : vs[0]) > 0 || vs.some(v => stockOf(p, v) > 0), hasOptions: vs.length > 1 || q.options.all(p.id).length > 0 || q.modifiers.all(p.id).some(m => m.required),
      brand: p.brand_id ? q.brand.get(p.brand_id)?.name : '', rating: (() => { const r = q.rating.get(p.id); return r.n ? { n: r.n, avg: Math.round(r.avg * 10) / 10 } : null; })(),
      low: (() => { if (p.inventory_tracking !== 'product') return 0; return p.inventory_level > 0 && p.inventory_level <= Math.max(3, p.inventory_warning || 0) ? p.inventory_level : 0; })(),
      mto: !!p.made_to_order, bulk: q.bulk.all(p.id).length > 0, sale: !!(vs.length <= 1 && p.sale_price > 0 && p.sale_price < p.price), weight: p.weight };
  }

  function unitPrice(p, v) {
    if (v && v.sale_price > 0) return v.sale_price;
    if (v && v.price != null && v.price > 0) return (p.sale_price > 0 && p.sale_price < p.price && v.price === p.price) ? p.sale_price : v.price;
    return p.sale_price > 0 && p.sale_price < p.price ? p.sale_price : p.price;
  }
  function stockOf(p, v) {
    if (p.availability === 'disabled') return 0;
    if (v && v.purchasing_disabled) return 0;
    if (p.inventory_tracking === 'none') return 1e9;
    if (p.inventory_tracking === 'variant') return v ? v.inventory_level : 0;
    return p.inventory_level;
  }

  function full(p) {
    const vs = q.variants.all(p.id), opts = q.options.all(p.id).map(o => ({ ...o, vals: J(o.vals, []).sort((a, b) => a.sort - b.sort) }));
    return {
      ...p, images: q.images.all(p.id).map(im => ({ src: imgUrl(im), alt: im.alt || p.name })), brand: p.brand_id ? q.brand.get(p.brand_id) : null,
      categories: q.cats.all(p.id), fields: q.fields.all(p.id), videos: q.videos.all(p.id), reviews: q.reviews.all(p.id),
      options: opts, modifiers: q.modifiers.all(p.id).map(m => ({ ...m, config: J(m.config, {}), vals: J(m.vals, []).sort((a, b) => a.sort - b.sort) })),
      variants: vs.map(v => ({ id: v.id, sku: v.sku || p.sku, price: unitPrice(p, v), was: v.sale_price > 0 && v.price > v.sale_price ? v.price : (p.sale_price > 0 && v.price == null ? p.price : null),
        stock: Math.min(stockOf(p, v), 9999), img: v.image_url, ov: J(v.option_values, []).map(o => o.id) })),
      bulk: q.bulk.all(p.id).map(x => ({ ...x, label: tierLabel(x) })), questions: q.questions.all(p.id),
      summary: summary(p)
    };
  }

  // A cart line from the browser: { pid, vid, mods: { [modifierId]: valueId | text }, qty }
  // Dealer price for one unit: the BigCommerce price-list price when there is one, else the tier discount.
  const plRec = db.prepare('SELECT price, sale_price FROM price_records WHERE price_list = ? AND variant_id = ?');
  function dealerUnit(p, v, retail, ctx) {
    if (!ctx) return null;
    if (ctx.priceList && v) { const r = plRec.get(ctx.priceList, v.id); if (r) { const x = r.sale_price > 0 ? r.sale_price : r.price; if (x > 0) return round(Math.min(x, retail)); } }
    const pct = (p.brand_id && ctx.brandPct?.[p.brand_id] != null) ? ctx.brandPct[p.brand_id] : ctx.pct || 0;
    return pct > 0 ? round(retail * (1 - pct / 100)) : null;
  }
  function priceLine(line, ctx = null) {
    const p = q.product.get(+line.pid);
    if (!p || !p.is_visible) return { error: 'This item is no longer available.', pid: line.pid };
    const vs = q.variants.all(p.id);
    let v = null;
    if (line.vid) v = q.variant.get(+line.vid, p.id);
    else if (vs.length === 1) v = vs[0];
    if (!v && vs.length > 1) return { error: 'Choose options for ' + p.name, pid: p.id };
    const base = unitPrice(p, v);
    let unit = base;
    const chosen = [];
    for (const o of J(v?.option_values, [])) chosen.push({ name: o.name, value: o.label });
    const mods = q.modifiers.all(p.id), lm = line.mods || {};
    for (const m of mods) {
      const vals = J(m.vals, []), raw = lm[m.id];
      if (['text', 'multi_line_text', 'numbers_only_text', 'date'].includes(m.type)) {
        const t = String(raw ?? '').trim().slice(0, 300);
        if (!t && m.required) return { error: `${p.name}: "${m.display_name}" is required.`, pid: p.id };
        if (t) chosen.push({ name: m.display_name, value: t, mid: m.id, raw: t });
        continue;
      }
      if (m.type === 'checkbox') {
        const on = raw === true || raw === 'on' || raw === 1 || raw === '1' || vals.some(x => String(x.id) === String(raw) && /yes|on|true/i.test(x.label));
        const yes = vals.find(x => /yes|on|true/i.test(x.label)) || vals[0];
        if (on) { chosen.push({ name: m.display_name, value: 'Yes', mid: m.id, raw: 1 }); if (yes?.adj) unit += yes.adj.type === 'percentage' ? base * yes.adj.value / 100 : yes.adj.value; }
        else if (m.required) return { error: `${p.name}: "${m.display_name}" must be checked.`, pid: p.id };
        continue;
      }
      const val = vals.find(x => String(x.id) === String(raw)) || (raw == null && m.required ? vals.find(x => x.is_default) : null);
      if (!val) { if (m.required) return { error: `${p.name}: choose "${m.display_name}".`, pid: p.id }; continue; }
      chosen.push({ name: m.display_name, value: val.label, mid: m.id, raw: val.id });
      if (val.adj) unit += val.adj.type === 'percentage' ? base * val.adj.value / 100 : val.adj.value;
    }
    unit = round(unit);
    const st = settings(), stock = stockOf(p, v);
    let qty = Math.max(1, Math.min(999, Math.round(+line.qty || 1)));
    if (p.min_qty && qty < p.min_qty) qty = p.min_qty;
    if (p.max_qty && qty > p.max_qty) qty = p.max_qty;
    const listUnit = unit, tier = tierPrice(p.id, unit, qty);
    unit = tier.unit;
    const du = dealerUnit(p, v, listUnit, ctx);
    if (du != null && du < unit) { unit = du; tier.rule = null; tier.next = null; }
    const backorder = !!st.allowBackorders || !!p.made_to_order; // parts we build can always be ordered
    let error = null;
    if (stock <= 0 && !backorder) error = `${p.name} is out of stock.`;
    else if (stock < qty && !backorder) { qty = stock; error = `Only ${stock} of ${p.name} left — quantity updated.`; }
    const weight = (v && v.weight != null ? v.weight : p.weight) || 0;
    const key = [p.id, v?.id || 0, ...chosen.filter(c => c.mid).map(c => c.mid + ':' + c.raw)].join('|');
    return { key, pid: p.id, vid: v?.id || null, mods: lm, name: p.name, sku: v?.sku || p.sku, url: p.url, img: (v?.image_url) || thumb(p.id),
      options: chosen.map(({ name, value }) => ({ name, value })), unit, qty, line: round(unit * qty), weight, stock: Math.min(stock, 9999),
      freeShip: !!p.free_shipping, fixedShip: p.fixed_shipping || 0, error, blocked: stock <= 0 && !backorder,
      listUnit, saved: tier.rule ? round((listUnit - unit) * qty) : 0, nextTier: tier.next, dealer: du != null && du <= unit };
  }

  function priceCart(lines, ctx = null) {
    const merged = new Map();
    for (const l of (Array.isArray(lines) ? lines : []).slice(0, 100)) {
      const r = priceLine(l, ctx);
      if (r.key && merged.has(r.key)) { const m = merged.get(r.key); const again = priceLine({ ...l, qty: m.qty + r.qty }, ctx); merged.set(r.key, again); }
      else merged.set(r.key || 'err' + merged.size, r);
    }
    const items = [...merged.values()];
    const ok = items.filter(i => !i.blocked && i.key);
    const subtotal = round(ok.reduce((s, i) => s + i.line, 0));
    const cart = { items, subtotal, count: ok.reduce((s, i) => s + i.qty, 0), weight: ok.reduce((s, i) => s + (i.freeShip || i.fixedShip ? 0 : i.weight * i.qty), 0),
      fixedShip: round(ok.reduce((s, i) => s + i.fixedShip * i.qty, 0)), allFree: ok.length > 0 && ok.every(i => i.freeShip) };
    cart.shipping = ok.length ? shippingOptions(cart) : [];
    const freeOver = (settings().shipping || DEFAULT_SHIPPING).methods?.find(m => m.free_over > 0)?.free_over || 0;
    cart.freeOver = freeOver;
    return cart;
  }

  // Shipping choices for a priced cart, from the owner's settings (Admin → Settings → Shipping).
  function shippingOptions(cart) {
    const s = settings().shipping || DEFAULT_SHIPPING, out = [];
    const lb = Math.max(0, cart.weight);
    if (s.pickup?.enabled) out.push({ id: 'pickup', name: s.pickup.label || 'Local pickup', amount: 0, days: s.pickup.days || 'Usually ready same or next business day', pickup: true });
    for (const m of s.methods || []) {
      if (!m.enabled && m.enabled !== undefined) continue;
      if (m.max_lb && lb > m.max_lb) continue;
      let amt = (+m.base || 0) + (+m.per_lb || 0) * Math.ceil(lb) + cart.fixedShip;
      if (cart.allFree || (m.free_over && cart.subtotal >= m.free_over)) amt = cart.fixedShip;
      out.push({ id: m.id, name: m.name, amount: round(amt), days: m.days || '' });
    }
    return out;
  }

  return { q, full, summary, unitPrice, stockOf, priceLine, priceCart, shippingOptions, thumb, imgUrl, J, tierPrice, dealerUnit };
}

export const DEFAULT_SHIPPING = {
  pickup: { enabled: true, label: 'Local pickup — 2010 W. McMillan St, Tucson AZ', days: 'Free · we’ll email when it’s ready' },
  methods: [
    { id: 'ground', name: 'Standard Ground', base: 9.95, per_lb: 0.55, free_over: 0, days: '3–7 business days', enabled: true },
    { id: 'expedited', name: 'Expedited', base: 29.95, per_lb: 1.25, free_over: 0, days: '2–3 business days', max_lb: 70, enabled: true }
  ]
};
