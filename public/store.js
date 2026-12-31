/* Ballistic Fabrication storefront script: cart, product options, search suggestions, filters, checkout. */
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var money = function (n) { return '$' + (+n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var KEY = 'bf_cart';
  function load() { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch (e) { return []; } }
  function save(c) { try { localStorage.setItem(KEY, JSON.stringify(c)); } catch (e) { } }
  function post(url, body) {
    return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Something went wrong'); return j; }); });
  }
  function toast(msg) { var t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); t.textContent = msg; document.body.appendChild(t); setTimeout(function () { t.remove(); }, 2600); }

  /* ---------- our own visitor counting (lib/visits.js): a real browser checked in, its time zone, what is in the cart. No names, nothing typed. ---------- */
  var counted = !/[?&]hm=1/.test(location.search);
  function trk(b) { if (counted) try { fetch('/api/e', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b), keepalive: true }).catch(function () { }); } catch (e) { } }
  trk({ kind: 'hi' });
  try { if (!sessionStorage.getItem('bf_tz')) { sessionStorage.setItem('bf_tz', '1'); setTimeout(function () { trk({ kind: 'tz', tz: Intl.DateTimeFormat().resolvedOptions().timeZone }); }, 1500); } } catch (e) { }
  function cartNow() { // once per change: which parts and how many
    var lines = load().map(function (l) { return { pid: l.pid, vid: l.vid, mods: l.mods, qty: l.qty }; }), sig = JSON.stringify(lines), last = null;
    try { last = localStorage.getItem('bf_cart_sent'); } catch (e) { }
    if (sig === last || (last === null && !lines.length)) return;
    try { localStorage.setItem('bf_cart_sent', sig); } catch (e) { }
    trk({ kind: 'cart_now', items: lines });
  }
  window.addEventListener('pagehide', cartNow); document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') cartNow(); });

  /* ---------- cart ---------- */
  var priced = null;
  function setCount(n) {
    var c = $('#cartCount'); if (!c) return;
    c.textContent = n; c.hidden = !n;
    c.classList.remove('bump'); void c.offsetWidth; if (n) c.classList.add('bump');
  }
  function price() {
    var lines = load();
    if (!lines.length) { priced = { items: [], subtotal: 0, count: 0, shipping: [] }; setCount(0); return Promise.resolve(priced); }
    return post('/api/cart', { lines: lines }).then(function (c) {
      priced = c;
      // keep the browser cart in step with what the server accepted (removed / capped items)
      save(c.items.filter(function (i) { return i.key && !i.blocked; }).map(function (i) { return { pid: i.pid, vid: i.vid, mods: i.mods, qty: i.qty }; })
        .concat(c.items.filter(function (i) { return i.blocked && i.key; }).map(function (i) { return { pid: i.pid, vid: i.vid, mods: i.mods, qty: i.qty }; })));
      setCount(c.count); return c;
    });
  }
  function add(line) {
    trk({ kind: 'cart', pid: line.pid, qty: line.qty });
    var c = load(), same = c.find(function (x) { return x.pid === line.pid && (x.vid || null) === (line.vid || null) && JSON.stringify(x.mods || {}) === JSON.stringify(line.mods || {}); });
    if (same) same.qty += line.qty; else c.push(line);
    save(c);
    return price().then(function (p) { openDrawer(); return p; });
  }
  function setQty(idx, q) {
    var c = load(); if (!c[idx]) return;
    if (q <= 0) c.splice(idx, 1); else c[idx].qty = q;
    save(c); return price().then(renderAll);
  }
  function lineHtml(i, idx, big) {
    return '<div class="ci">' + (i.img ? '<img src="' + esc(i.img) + '" alt="" width="72" height="72">' : '<span class="noimg"></span>') +
      '<div><a class="ci-n" href="' + esc(i.url || '#') + '">' + esc(i.name) + '</a>' +
      '<small>' + (i.options || []).map(function (o) { return esc(o.name) + ': ' + esc(o.value); }).join(' · ') + (i.sku ? ((i.options || []).length ? ' · ' : '') + 'SKU ' + esc(i.sku) : '') + '</small>' +
      (i.error ? '<div class="ci-e">' + esc(i.error) + '</div>' : '') +
      (i.saved ? '<div class="ci-s">Quantity price: you save ' + money(i.saved) + '</div>' : i.nextTier ? '<div class="ci-s">Buy ' + i.nextTier.qty + ' for ' + money(i.nextTier.unit) + ' each</div>' : '') +
      '<div style="margin-top:8px" class="qty sm"><button type="button" data-qi="' + idx + '" data-d="-1" aria-label="Less">−</button><input value="' + i.qty + '" data-qv="' + idx + '" inputmode="numeric" aria-label="Quantity"><button type="button" data-qi="' + idx + '" data-d="1" aria-label="More">+</button></div></div>' +
      '<div class="ci-r"><b>' + money(i.line) + '</b>' + (i.qty > 1 ? '<small>' + money(i.unit) + ' each</small>' : '') + '<button class="ci-x" data-rm="' + idx + '">Remove</button></div></div>';
  }
  function shipBar(c) {
    if (!c.freeOver) return '';
    var left = c.freeOver - c.subtotal;
    return '<div class="ship-bar">' + (left > 0 ? 'Add <b>' + money(left) + '</b> for free shipping' : '<b>Free shipping unlocked</b>') + '<div class="bar-t"><i style="width:' + Math.min(100, c.subtotal / c.freeOver * 100) + '%"></i></div></div>';
  }
  function cartBody(c, page) {
    var items = (c.items || []).filter(function (i) { return i.key; });
    if (!items.length) return '<div class="empty-cart"><h2>Your cart is empty</h2><p>Find the part you need by axle, category or part number.</p><a class="btn" href="/">Shop parts</a></div>';
    var pickupOn = (c.shipping || []).some(function (s) { return s.pickup; }), ships = (c.shipping || []).filter(function (s) { return !s.pickup; });
    var how = sessionStorage.getItem('bf_how') || 'ship';
    if (how === 'pickup' && !pickupOn) how = 'ship';
    var est = how === 'pickup' ? 0 : (ships[0] ? ships[0].amount : null);
    return shipBar(c) + items.map(function (i) { return lineHtml(i, load().findIndex(function (x) { return x.pid === i.pid && (x.vid || null) === (i.vid || null) && JSON.stringify(x.mods || {}) === JSON.stringify(i.mods || {}); }), page); }).join('') +
      '<div class="sum">' +
      (pickupOn ? '<div class="how" role="radiogroup" aria-label="Delivery"><label><input type="radio" name="how" value="ship"' + (how === 'ship' ? ' checked' : '') + '><b>Ship it</b>' + (ships[0] ? 'From ' + money(Math.min.apply(null, ships.map(function (s) { return s.amount; }))) : 'Call for freight') + '</label><label><input type="radio" name="how" value="pickup"' + (how === 'pickup' ? ' checked' : '') + '><b>Pick up in Tucson</b>Free</label></div>' : '') +
      '<div class="sum-r"><span>Subtotal (' + c.count + ' item' + (c.count === 1 ? '' : 's') + ')</span><b>' + money(c.subtotal) + '</b></div>' +
      '<div class="sum-r"><span>' + (how === 'pickup' ? 'Pickup' : 'Shipping') + '</span><span>' + (est === null ? 'Call for quote' : est === 0 ? 'Free' : 'from ' + money(est)) + '</span></div>' +
      '<div class="sum-r muted"><span>Tax</span><span>Calculated at checkout</span></div>' +
      '<div class="sum-r t"><span>Estimated total</span><span>' + money(c.subtotal + (est || 0)) + '</span></div>' +
      (c.dealer ? '<div class="dl-cart"><b>Dealer order · ' + esc(c.dealer.tier) + ' pricing</b><label>Your PO number<input id="poIn" maxlength="60" value="' + esc(sessionStorage.getItem('bf_po') || '') + '"></label><label>Need it by <small class="muted">(optional)</small><input type="date" id="needIn" value="' + esc(sessionStorage.getItem('bf_need') || '') + '"></label><label class="chk"><input type="checkbox" id="dsIn"' + (sessionStorage.getItem('bf_ds') === '1' ? ' checked' : '') + '> Drop-ship to my customer (blind packing slip)</label>' + (c.dealer.taxExempt ? '<small class="ok">Tax-exempt</small>' : '<small class="dl-taxnote">Sales tax is on because we don’t have your resale certificate on file and checked yet. <a href="/dealer#taxPapers">Upload it</a></small>') + dsBox(c, how, ships) + '</div>' : '') +
      (c.dealer && c.dealer.terms ? '<button class="btn btn-dark" type="button" id="termsBtn">Place order on account (Net ' + c.dealer.terms + ')</button><div id="termsBox"></div>' : '') +
      (c.checkoutOn ? '<a class="btn" href="/checkout" id="goCheckout">' + (c.dealer ? 'Pay by card' : 'Check out securely') + '</a>' : '<p class="note">Online checkout opens soon. Call <a href="tel:5208884441">(520) 888-4441</a> to order.</p>') +
      (page ? '' : '<p style="text-align:center;margin:10px 0 0"><a href="/cart">View full cart</a></p>') + '</div>';
  }
  /* dealer drop ship: the dealer's own customer, where it ships, and what shipping costs */
  var DSF = [['name', 'Customer name', 1], ['company', 'Company'], ['line1', 'Street address', 1], ['line2', 'Apt / suite'], ['city', 'City', 1], ['state', 'State', 1], ['postal_code', 'ZIP', 1], ['phone', 'Customer phone']];
  function dsAddr() { try { return JSON.parse(sessionStorage.getItem('bf_dsaddr') || '{}') || {}; } catch (e) { return {}; } }
  function dsOn(how) { return sessionStorage.getItem('bf_ds') === '1' && (how || sessionStorage.getItem('bf_how') || 'ship') !== 'pickup'; }
  function dsMethod(ships) { var id = sessionStorage.getItem('bf_dsm'); return ships.filter(function (x) { return x.id === id; })[0] || ships[0] || null; }
  function dsMissing() { var a = dsAddr(); return DSF.filter(function (f) { return f[2] && !String(a[f[0]] || '').trim(); }).map(function (f) { return f[1]; }); }
  var dsLive = { key: '', live: false, options: null }, dsTimer;
  function dsKey() { var a = dsAddr(); return [String(a.postal_code || '').trim(), String(a.state || '').trim().toUpperCase(), a.company ? 'c' : 'r', JSON.stringify(load())].join('|'); }
  function dsShips(ships) { return dsLive.options && dsLive.key === dsKey() ? dsLive.options : ships; }
  function dsRatesHtml(c, ships) {
    var live = dsLive.live && dsLive.key === dsKey(), list = dsShips(ships), m = dsMethod(list), zip = String(dsAddr().postal_code || '').trim();
    return '<b class="ds-h">Shipping charges' + (live ? ' <span class="ds-live">UPS rates to ' + esc(zip.slice(0, 5)) + '</span>' : '') + '</b>' +
      (list.length ? '<div class="ds-ship" role="radiogroup" aria-label="Shipping">' + list.map(function (x) { return '<label><input type="radio" name="dsm" value="' + esc(x.id) + '"' + (m && m.id === x.id ? ' checked' : '') + '><span><b>' + esc(x.name) + '</b>' + (x.days ? '<small>' + esc(x.days) + '</small>' : '') + '</span><b>' + (x.amount ? money(x.amount) : 'Free') + '</b></label>'; }).join('') + '</div>' : '<p class="note">This order ships by freight. Call us for the charge.</p>') +
      (live ? '' : '<small class="muted">' + (c.upsOn ? 'Enter the ZIP and state to see UPS rates for this address.' : 'Estimated from the order’s weight.') + '</small>') +
      '<div class="sum-r"><span>Parts at your price</span><b>' + money(c.subtotal) + '</b></div>' + (m ? '<div class="sum-r"><span>Shipping to your customer</span><b>' + (m.amount ? money(m.amount) : 'Free') + '</b></div><div class="sum-r t"><span>Order total</span><span>' + money(c.subtotal + m.amount) + '</span></div>' : '');
  }
  function dsRefresh() { // ask for UPS rates once the ZIP and state are in; only the rates part of the box is redrawn
    var a = dsAddr(), k = dsKey();
    if (!priced || !priced.upsOn || !dsOn() || !/^\d{5}/.test(String(a.postal_code || '').trim()) || !String(a.state || '').trim() || dsLive.key === k) return;
    post('/api/ship/rates', { lines: load(), address: a }).then(function (r) {
      if (k !== dsKey()) return; dsLive = { key: k, live: !!r.live, options: r.options || null };
      var el = $('#dsRates'), ships = (priced.shipping || []).filter(function (s) { return !s.pickup; }); if (el) el.innerHTML = dsRatesHtml(priced, ships);
    }).catch(function () {});
  }
  function dsBox(c, how, ships) {
    if (!dsOn(how)) return '';
    var a = dsAddr(), f = function (k) { var d = DSF.filter(function (x) { return x[0] === k; })[0]; return '<label><span>' + d[1] + (d[2] ? ' <i>*</i>' : '') + '</span><input data-ds="' + k + '" value="' + esc(a[k] || '') + '"' + (k === 'state' ? ' maxlength="20"' : '') + (k === 'postal_code' ? ' inputmode="numeric" maxlength="10"' : '') + '></label>'; };
    setTimeout(dsRefresh, 0);
    var saved = ((c && c.addresses) || []).filter(function (x) { return x.dropship; });
    return '<div class="ds-box"><b class="ds-h">Ship to your customer</b>' +
      (saved.length ? '<label><span>Customers you shipped to before</span><select id="dsSaved"><option value="">New customer…</option>' + saved.map(function (x, i) { return '<option value="' + i + '"' + (a.line1 && x.line1 === a.line1 && (x.name || '') === (a.name || '') && x.postal_code === a.postal_code ? ' selected' : '') + '>' + esc([x.name || x.company, x.city, x.state].filter(Boolean).join(', ')) + '</option>'; }).join('') + '</select></label>' : '') +
      '<div class="grid2f">' + f('name') + f('company') + '</div>' + f('line1') + f('line2') + '<div class="grid2f">' + f('city') + f('state') + '</div><div class="grid2f">' + f('postal_code') + f('phone') + '</div>' +
      '<div id="dsRates" class="ds-rates">' + dsRatesHtml(c, ships) + '</div>' +
      '<small class="muted">Packing slip shows your PO and your customer’s name. No Ballistic prices are in the box.</small></div>';
  }
  document.addEventListener('input', function (e) { var k = e.target.dataset && e.target.dataset.ds; if (!k) return; var a = dsAddr(); a[k] = e.target.value; sessionStorage.setItem('bf_dsaddr', JSON.stringify(a)); if (k === 'postal_code' || k === 'state' || k === 'company') { clearTimeout(dsTimer); dsTimer = setTimeout(dsRefresh, 700); } });
  function renderAll() {
    var d = $('#drawerBody'); if (d && priced) d.innerHTML = cartBody(priced, false);
    var p = $('#cartPage'); if (p && priced) p.innerHTML = cartBody(priced, true);
  }
  function openDrawer() {
    if ($('#cartPage')) { renderAll(); return; }
    var dr = $('#drawer'); renderAll(); dr.classList.add('open'); dr.setAttribute('aria-hidden', 'false');
    var x = $('[data-close]', $('.drawer-p', dr)); x && x.focus();
  }
  function closeAll() { $$('.drawer.open,.mnav.open').forEach(function (d) { d.classList.remove('open'); d.setAttribute('aria-hidden', 'true'); }); var f = $('#filters'); f && f.classList.remove('open'); }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeAll(); });
  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-close],[data-close-filters]'); if (t) { closeAll(); return; }
    var cb = e.target.closest('#cartBtn'); if (cb && !$('#cartPage')) { e.preventDefault(); price().then(openDrawer); return; }
    var rm = e.target.closest('[data-rm]'); if (rm) { setQty(+rm.dataset.rm, 0); return; }
    var qi = e.target.closest('[data-qi]'); if (qi) { var c = load()[+qi.dataset.qi]; if (c) setQty(+qi.dataset.qi, c.qty + +qi.dataset.d); return; }
    var qk = e.target.closest('[data-quick]');
    if (qk) { qk.disabled = true; post('/api/quick/' + qk.dataset.quick).then(function (r) { return add({ pid: r.pid, vid: r.vid, qty: 1 }); }).catch(function (er) { toast(er.message); }).then(function () { qk.disabled = false; }); return; }
    if (e.target.closest('#menuBtn')) { var m = $('#mnav'); m.classList.add('open'); m.setAttribute('aria-hidden', 'false'); }
  });
  document.addEventListener('input', function (e) { if (e.target.id === 'poIn') sessionStorage.setItem('bf_po', e.target.value); if (e.target.id === 'needIn') sessionStorage.setItem('bf_need', e.target.value); });
  document.addEventListener('click', function (e) {
    if (e.target.id !== 'termsBtn') return;
    var box = $('#termsBox'), c = priced, how = sessionStorage.getItem('bf_how') || 'ship', ships = (c.shipping || []).filter(function (x) { return !x.pickup; }), addrs = (c.addresses || []).filter(function (x) { return !x.dropship; });
    var ds = dsOn(how), dsa = dsAddr(), dsm = dsMethod(dsShips(ships));
    if (ds && dsMissing().length) { box.innerHTML = '<div class="form-err" role="alert">For a drop ship order, fill in: ' + esc(dsMissing().join(', ')) + '.</div>'; return; }
    box.innerHTML = '<form class="stack terms-f" id="tf">' + (how === 'pickup' ? '<p><b>Pickup in Tucson</b></p>' : ds ? '<p><b>Drop ship to ' + esc(dsa.name) + '</b><br>' + esc([dsa.line1, dsa.city, dsa.state, dsa.postal_code].filter(Boolean).join(', ')) + '<br>' + (dsm ? esc(dsm.name) + ' — ' + (dsm.amount ? money(dsm.amount) : 'Free') : '') + '</p>' :
      (addrs.length ? '<label>Ship to<select name="saved"><option value="">New address…</option>' + addrs.map(function (a, i) { return '<option value="' + i + '">' + esc([a.label || a.company || a.name, a.line1, a.city].filter(Boolean).join(', ')) + '</option>'; }).join('') + '</select></label>' : '') +
      '<div class="newaddr"><div class="grid2f"><label>Name<input name="name"></label><label>Company<input name="company"></label></div><label>Street<input name="line1"></label><label>Apt / suite<input name="line2"></label><div class="grid2f"><label>City<input name="city"></label><label>State<input name="state" maxlength="20"></label></div><div class="grid2f"><label>ZIP<input name="postal_code"></label><label>Phone<input name="phone"></label></div></div>' +
      '<label>Shipping<select name="method">' + ships.map(function (x) { return '<option value="' + esc(x.id) + '">' + esc(x.name) + ' — ' + money(x.amount) + '</option>'; }).join('') + '</select></label>') +
      (c.dealer && !c.dealer.taxExempt ? '<p class="dl-note">Sales tax for the ship-to state is added to this order, because we don’t have your resale certificate on file and checked yet. The total shows on your order page.</p>' : '') +
      '<label>Notes for the shop<input name="note"></label><button class="btn">Place order on account</button><div class="form-err" id="tfe"></div></form>';
    var tf = $('#tf'), sv = tf.saved;
    if (sv) { var tog = function () { $('.newaddr', tf).hidden = !!sv.value; }; sv.value = addrs.length ? '0' : ''; tog(); sv.onchange = tog; }
    tf.onsubmit = function (ev) {
      ev.preventDefault(); var a = ds ? dsa : sv && sv.value !== '' ? addrs[+sv.value] : { name: tf.name && tf.name.value, company: tf.company && tf.company.value, line1: tf.line1 && tf.line1.value, line2: tf.line2 && tf.line2.value, city: tf.city && tf.city.value, state: tf.state && tf.state.value, postal_code: tf.postal_code && tf.postal_code.value, phone: tf.phone && tf.phone.value };
      post('/api/checkout/terms', { lines: load(), pickup: how === 'pickup', method: ds ? dsm && dsm.id : tf.method && tf.method.value, address: a, po: sessionStorage.getItem('bf_po') || '', needBy: sessionStorage.getItem('bf_need') || '', dropship: sessionStorage.getItem('bf_ds') === '1', note: tf.note.value })
        .then(function (r) { localStorage.removeItem(KEY); sessionStorage.removeItem('bf_po'); sessionStorage.removeItem('bf_need'); sessionStorage.removeItem('bf_dsaddr'); sessionStorage.removeItem('bf_ds'); location.href = r.url; }).catch(function (er) { $('#tfe').textContent = er.message; });
    };
  });
  document.addEventListener('change', function (e) {
    if (e.target.id === 'dsIn') { sessionStorage.setItem('bf_ds', e.target.checked ? '1' : '0'); renderAll(); }
    if (e.target.id === 'dsSaved' && e.target.value !== '') { var sv2 = ((priced && priced.addresses) || []).filter(function (x) { return x.dropship; })[+e.target.value]; if (sv2) { var na = {}; DSF.forEach(function (f) { na[f[0]] = sv2[f[0]] || ''; }); sessionStorage.setItem('bf_dsaddr', JSON.stringify(na)); sessionStorage.removeItem('bf_dsm'); renderAll(); } }
    if (e.target.name === 'dsm') { sessionStorage.setItem('bf_dsm', e.target.value); var dr = $('#dsRates'); if (dr && priced) dr.innerHTML = dsRatesHtml(priced, (priced.shipping || []).filter(function (x) { return !x.pickup; })); else renderAll(); }
    if (e.target.matches('[data-qv]')) setQty(+e.target.dataset.qv, Math.max(0, parseInt(e.target.value, 10) || 0));
    if (e.target.name === 'how') { sessionStorage.setItem('bf_how', e.target.value); renderAll(); }
  });

  /* ---------- search suggestions ---------- */
  var q = $('#q'), sug = $('#suggest'), timer, last = '', idx = -1;
  if (q && sug) {
    q.addEventListener('input', function () {
      clearTimeout(timer); var v = q.value.trim();
      if (v.length < 2) { sug.hidden = true; return; }
      timer = setTimeout(function () {
        if (v === last) return; last = v;
        fetch('/api/suggest?q=' + encodeURIComponent(v)).then(function (r) { return r.json(); }).then(function (d) {
          if (q.value.trim() !== v) return;
          if (!d.products.length && !d.categories.length) { sug.innerHTML = '<div class="s-c">No parts match “' + esc(v) + '”. Press Enter to search descriptions too.</div>'; sug.hidden = false; return; }
          idx = -1;
          sug.innerHTML = (d.categories.length ? '<div class="s-c">Categories: ' + d.categories.map(function (c) { return '<a href="' + esc(c.url) + '">' + esc(c.name) + '</a>'; }).join('') + '</div>' : '') +
            d.products.map(function (p) { return '<a href="' + esc(p.url) + '">' + (p.img ? '<img src="' + esc(p.img) + '" alt="">' : '<span class="ph"></span>') + '<span class="s-n">' + esc(p.name) + '<small>' + (p.sku ? 'SKU ' + esc(p.sku) : '') + '</small></span><span class="s-p">' + money(p.price) + (p.max > p.price ? '+' : '') + '</span></a>'; }).join('') +
            '<a class="s-all" href="/search?q=' + encodeURIComponent(v) + '">See all results for “' + esc(v) + '”</a>';
          sug.hidden = false;
        });
      }, 160);
    });
    q.addEventListener('keydown', function (e) {
      var links = $$('a', sug); if (sug.hidden || !links.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); idx = (idx + (e.key === 'ArrowDown' ? 1 : -1) + links.length) % links.length; links.forEach(function (l, i) { l.classList.toggle('on', i === idx); }); }
      else if (e.key === 'Enter' && idx >= 0) { e.preventDefault(); location.href = links[idx].href; }
    });
    document.addEventListener('click', function (e) { if (!e.target.closest('.search')) sug.hidden = true; });
  }

  /* ---------- home tabs ---------- */
  $$('[data-tab]').forEach(function (b) {
    b.addEventListener('click', function () {
      $$('[data-tab]').forEach(function (x) { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); });
      $$('[data-panel]').forEach(function (p) { p.hidden = p.dataset.panel !== b.dataset.tab; });
    });
  });

  /* ---------- listing filters ---------- */
  var ff = $('#filterForm');
  if (ff) {
    $$('[data-auto]', ff).forEach(function (i) { i.addEventListener('change', function () { ff.submit(); }); });
    var ss = $('#sortSel'); ss && ss.addEventListener('change', function () { var u = new URL(location.href); u.searchParams.set('sort', ss.value); u.searchParams.delete('page'); location.href = u; });
    var of = $('#openFilters'); of && of.addEventListener('click', function () { $('#filters').classList.add('open'); });
  }

  /* ---------- product page ---------- */
  var pd = $('#pdata');
  if (pd) (function () {
    var P = JSON.parse(pd.textContent), form = $('#buyForm'), err = $('#buyErr'), btn = $('#addBtn');
    var main = $('#gMain'), defaultImg = main && main.getAttribute('src');
    $$('.g-t').forEach(function (t) { t.addEventListener('click', function () { $$('.g-t').forEach(function (x) { x.classList.toggle('on', x === t); }); main.src = t.dataset.src; }); });
    var gm = $('.g-main'); gm && main && gm.addEventListener('click', function (e) {
      if (window.matchMedia('(max-width:900px)').matches) return;
      gm.classList.toggle('zoom'); var r = gm.getBoundingClientRect(); main.style.transformOrigin = ((e.clientX - r.left) / r.width * 100) + '% ' + ((e.clientY - r.top) / r.height * 100) + '%';
    });
    gm && main && gm.addEventListener('mousemove', function (e) { if (!gm.classList.contains('zoom')) return; var r = gm.getBoundingClientRect(); main.style.transformOrigin = ((e.clientX - r.left) / r.width * 100) + '% ' + ((e.clientY - r.top) / r.height * 100) + '%'; });

    var qty = $('#pQty');
    $$('[data-q]').forEach(function (b) { b.addEventListener('click', function () { qty.value = Math.max(P.min || 1, (parseInt(qty.value, 10) || 1) + +b.dataset.q); }); });

    function chosen() { var out = {}; P.options.forEach(function (o) { var el = form.querySelector('[name="o' + o.id + '"]:checked') || form.querySelector('select[name="o' + o.id + '"]'); if (el && el.value) out[o.id] = +el.value; }); return out; }
    function match(sel) {
      var ids = Object.keys(sel).map(function (k) { return sel[k]; });
      if (!P.options.length) return P.variants[0] || null;
      if (ids.length < P.options.length) return null;
      return P.variants.find(function (v) { return ids.every(function (id) { return v.ov.indexOf(id) >= 0; }); }) || null;
    }
    function modsVal() {
      var out = {}, adj = 0;
      P.mods.forEach(function (m) {
        var el = form.querySelector('[name="m' + m.id + '"]');
        if (!el) return;
        if (m.type === 'checkbox') { if (el.checked) { out[m.id] = 1; var y = m.vals.find(function (v) { return /yes|on|true/i.test(v.label); }); if (y && y.adj) adj += y.adj; } return; }
        var r = form.querySelector('[name="m' + m.id + '"]:checked'), val = el.tagName === 'INPUT' && el.type === 'radio' ? (r && r.value) : el.value;
        if (val) { out[m.id] = val; var mv = m.vals.find(function (v) { return String(v.id) === String(val); }); if (mv && mv.adj) adj += mv.adj; }
      });
      return { mods: out, adj: adj };
    }
    function update() {
      var sel = chosen(), v = match(sel), mv = modsVal();
      P.options.forEach(function (o) {
        var lab = $('[data-optv="' + o.id + '"]'), val = o.vals.find(function (x) { return x.id === sel[o.id]; });
        if (lab) lab.textContent = val ? val.label : '';
        // grey out values that can't be bought with the other current choices
        o.vals.forEach(function (x) {
          var test = Object.assign({}, sel); test[o.id] = x.id;
          var ids = Object.keys(test).map(function (k) { return test[k]; });
          var ok = P.variants.some(function (vv) { return ids.every(function (id) { return vv.ov.indexOf(id) >= 0; }) && (vv.stock > 0 || P.backorder); });
          var inp = form.querySelector('[name="o' + o.id + '"][value="' + x.id + '"]'); if (inp && inp.parentNode.classList) inp.parentNode.classList.toggle('na', !ok);
        });
      });
      var base = v ? v.price : null;
      function adjAmt(b) { var a = 0; P.mods.forEach(function (m) { var val = mv.mods[m.id]; if (val == null) return; var x = m.type === 'checkbox' ? m.vals.find(function (z) { return /yes|on|true/i.test(z.label); }) : m.vals.find(function (z) { return String(z.id) === String(val); }); if (x && x.adj) a += x.adj.type === 'percentage' ? b * x.adj.value / 100 : x.adj.value; }); return a; }
      var pp = $('#pPrice'), sp = $('#sPrice');
      if (v) {
        var amt = Math.round((base + adjAmt(base)) * 100) / 100;
        var h = '<span class="price">' + money(amt) + '</span>' + (v.was && v.was > v.price ? '<s class="was">' + money(v.was) + '</s>' : '');
        pp.innerHTML = h; if (sp) sp.innerHTML = h;
        $('#pSku').textContent = v.sku || P.sku;
        var s = $('#pStock');
        s.innerHTML = v.stock > 0 ? '<span class="ok">In stock — ready to ship</span>' : P.mto ? '<span class="warn">Built to order — ships in about ' + (P.buildDays || 5) + ' business days</span>' : '<span class="warn">Available to order — ships as soon as it’s back in stock</span>';
        btn.disabled = !P.backorder; btn.textContent = btn.disabled ? 'Not available online' : 'Add to cart';
        if (main && v.img) main.src = v.img; else if (main && P.options.length) main.src = defaultImg;
        var dp = window.BF_DEALER && window.BF_DEALER.variants && window.BF_DEALER.variants[v.id], dpe = $('#dealerPrice');
        if (dp && dpe) { dpe.hidden = false; dpe.innerHTML = 'Your ' + esc(window.BF_DEALER.tier) + ' price: <b>' + money(dp.dealer + adjAmt(dp.dealer)) + '</b> <small>MSRP ' + money(amt) + '</small>'; var sp = $('#skuPrice'); if (sp) { sp.hidden = false; sp.textContent = 'Your ' + window.BF_DEALER.tier + ' price ' + money(dp.dealer + adjAmt(dp.dealer)); } }
      } else if (P.options.length) {
        $('#pStock').innerHTML = ''; btn.disabled = false; btn.textContent = 'Add to cart';
      }
      return { v: v, mods: mv.mods };
    }
    form.addEventListener('change', update);
    document.addEventListener('bf:dealer', function () { var dv = window.BF_DEALER && window.BF_DEALER.variants; if (dv && !P.options.length && P.variants[0]) update(); else update(); });
    form.addEventListener('input', function (e) { if (e.target.matches('input[type=text],textarea')) err.textContent = ''; });
    form.addEventListener('submit', function (e) {
      e.preventDefault(); err.textContent = '';
      var st = update();
      var missing = P.options.filter(function (o) { return !chosen()[o.id]; }).map(function (o) { return o.name; })
        .concat(P.mods.filter(function (m) { return m.req && st.mods[m.id] == null; }).map(function (m) { return m.name; }));
      if (missing.length) { err.textContent = 'Choose ' + missing.join(', ') + ' first.'; return; }
      if (P.options.length && !st.v) { err.textContent = 'That combination isn’t available. Try a different option.'; return; }
      btn.disabled = true; var t = btn.textContent; btn.textContent = 'Adding…';
      add({ pid: P.id, vid: st.v ? st.v.id : null, mods: st.mods, qty: Math.max(1, parseInt(qty.value, 10) || 1) })
        .then(function (c) { var bad = c.items.find(function (i) { return i.pid === P.id && i.error; }); if (bad) err.textContent = bad.error; })
        .catch(function (er) { err.textContent = er.message; })
        .then(function () { btn.disabled = false; btn.textContent = t; update(); });
    });
    update();
    // recently viewed (for future "recently viewed" strip)
    try { var rv = JSON.parse(localStorage.getItem('bf_rv') || '[]').filter(function (x) { return x !== P.id; }); rv.unshift(P.id); localStorage.setItem('bf_rv', JSON.stringify(rv.slice(0, 12))); } catch (e) { }
    // mobile sticky add-to-cart once the real button scrolls away
    var sb = $('#stickyBuy');
    if (sb && 'IntersectionObserver' in window) {
      new IntersectionObserver(function (en) { sb.classList.toggle('show', !en[0].isIntersecting && en[0].boundingClientRect.top < 0); }).observe(btn);
      $('[data-scroll-buy]', sb).addEventListener('click', function () { btn.scrollIntoView({ behavior: 'smooth', block: 'center' }); setTimeout(function () { form.requestSubmit ? form.requestSubmit() : btn.click(); }, 350); });
    }
  })();

  /* ---------- newsletter ---------- */
  var nf = $('#newsForm');
  nf && nf.addEventListener('submit', function (e) {
    e.preventDefault();
    post('/api/subscribe', { email: nf.email.value }).then(function () { nf.innerHTML = '<p><b>You’re on the list.</b></p>'; }).catch(function (er) { toast(er.message); });
  });

  /* ---------- checkout ---------- */
  var co = $('#checkout');
  if (co) {
    var msg = $('#coMsg');
    price().then(function (c) {
      var items = c.items.filter(function (i) { return i.key && !i.blocked; });
      if (!items.length) { location.href = '/cart'; return; }
      var pickup = sessionStorage.getItem('bf_how') === 'pickup' && c.shipping.some(function (s) { return s.pickup; });
      $('#coSide').innerHTML = '<h2 style="font-size:24px;margin-bottom:6px">' + (pickup ? 'Pickup order' : 'Ship order') + '</h2><p class="muted" style="margin:0 0 6px">' + (pickup ? 'Free pickup at our Tucson shop.' : 'Choose your shipping speed on the payment form.') + ' <a href="/cart">Change</a></p>' +
        items.map(function (i) { return '<div class="ci" style="grid-template-columns:56px 1fr auto">' + (i.img ? '<img src="' + esc(i.img) + '" alt="" style="width:56px;height:56px">' : '<span class="noimg" style="width:56px;height:56px"></span>') + '<div><span class="ci-n">' + esc(i.name) + '</span><small>Qty ' + i.qty + '</small></div><b>' + money(i.line) + '</b></div>'; }).join('') +
        '<div class="sum-r t" style="margin-top:12px"><span>Subtotal</span><span>' + money(c.subtotal) + '</span></div>';
      var extra = function () { return { lines: load(), pickup: pickup, po: sessionStorage.getItem('bf_po') || '', needBy: sessionStorage.getItem('bf_need') || '', dropship: sessionStorage.getItem('bf_ds') === '1' }; };
      // PayPal / Pay Later / Venmo buttons
      var sdk = $('#ppSdk');
      if (sdk) {
        var ppTry = 0, ppOff = function () { var bx = $('#ppBox'); if (bx) bx.style.display = 'none'; if (!window.STRIPE_PK) co.innerHTML = '<p class="note">Online payment isn’t available right now. Call <a href="tel:5208884441">(520) 888-4441</a> to place this order.</p>'; };
        var ppGo = function () {
          if (!window.paypal || typeof window.paypal.Buttons !== 'function') { if (ppTry++ < 20) setTimeout(ppGo, 250); else ppOff(); return; }
          try { window.paypal.Buttons({
            style: { layout: 'vertical', shape: 'rect', height: 48, label: 'paypal' },
            createOrder: function () { msg.textContent = ''; return post('/api/paypal/order', extra()).then(function (r) { return r.id; }).catch(function (er) { msg.textContent = er.message; throw er; }); },
            onShippingAddressChange: pickup ? undefined : function (d, actions) {
              var a = d.shippingAddress || {};
              return post('/api/paypal/update', { id: d.orderID, state: a.state, country: a.countryCode }).catch(function (er) { return actions.reject(er.reject === 'COUNTRY_ERROR' ? d.errors.COUNTRY_ERROR : d.errors.ADDRESS_ERROR); });
            },
            onShippingOptionsChange: pickup ? undefined : function (d, actions) {
              return post('/api/paypal/update', { id: d.orderID, optionId: d.selectedShippingOption && d.selectedShippingOption.id }).catch(function () { return actions.reject(d.errors.METHOD_UNAVAILABLE); });
            },
            onApprove: function (d) {
              co.innerHTML = '<p class="muted">Finishing your PayPal payment…</p>';
              return post('/api/paypal/capture', { id: d.orderID }).then(function (r) { try { localStorage.removeItem('bf_cart'); } catch (e) {} location.href = r.url; })
                .catch(function (er) { msg.textContent = er.message + ' You were not charged twice — call (520) 888-4441 if you’re unsure.'; });
            },
            onError: function () { msg.textContent = 'PayPal had a problem. Try again, pay by card, or call (520) 888-4441.'; }
          }).render('#paypal'); } catch (e) { ppOff(); }
        };
        sdk.addEventListener('error', ppOff);
        if (window.paypal) ppGo(); else sdk.addEventListener('load', ppGo);
      }
      if (!window.Stripe || !window.STRIPE_PK) { if (!sdk) co.innerHTML = '<p class="note">Online payment isn’t switched on yet. Call <a href="tel:5208884441">(520) 888-4441</a> to place this order.</p>'; return; }
      var stripe = window.Stripe(window.STRIPE_PK);
      stripe.initEmbeddedCheckout({
        fetchClientSecret: function () {
          return post('/api/checkout', extra()).then(function (r) { return r.clientSecret; })
            .catch(function (er) { msg.textContent = er.message; co.innerHTML = '<p><a class="btn" href="/cart">Back to cart</a></p>'; throw er; });
        }
      }).then(function (ec) { co.innerHTML = ''; ec.mount('#checkout'); });
    }).catch(function (er) { msg.textContent = er.message; });
  }


  /* ---------- ship-today countdown ---------- */
  $$('[data-cutoff]').forEach(function (el) {
    var t = new Date(el.dataset.cutoff).getTime(), b = $('[data-left]', el);
    function tick() { var l = t - Date.now(); if (l <= 0) { el.innerHTML = el.innerHTML.replace(/Order in[\s\S]*today/, 'Ships next business day'); return; } b.textContent = Math.floor(l / 3600000) + ' hr ' + Math.floor(l % 3600000 / 60000) + ' min'; }
    tick(); setInterval(tick, 30000);
  });

  /* ---------- open review / question forms, post them ---------- */
  document.addEventListener('click', function (e) {
    var o = e.target.closest('[data-open]'); if (!o) return;
    var f = $(o.dataset.open); f.hidden = !f.hidden; if (!f.hidden) { var i = $('input:not([type=hidden]):not([type=radio]),textarea', f); i && i.focus(); }
  });
  $$('form[data-post]').forEach(function (f) {
    f.addEventListener('submit', function (e) {
      e.preventDefault(); var d = {}; new FormData(f).forEach(function (v, k) { d[k] = v; });
      var b = $('button', f); b.disabled = true;
      post(f.dataset.post, d).then(function () { f.innerHTML = '<p class="note ok">' + esc(f.dataset.done) + '</p>'; }).catch(function (er) { toast(er.message); b.disabled = false; });
    });
  });

  /* ---------- compare (up to 4) ---------- */
  function cmpGet() { try { return JSON.parse(localStorage.getItem('bf_cmp')) || []; } catch (e) { return []; } }
  function cmpSet(a) { try { localStorage.setItem('bf_cmp', JSON.stringify(a)); } catch (e) { } cmpBar(); }
  function cmpBar() {
    var a = cmpGet(), bar = $('#cmpBar');
    $$('[data-cmp]').forEach(function (c) { c.checked = a.indexOf(+c.dataset.cmp) >= 0; });
    if (!a.length) { if (bar) bar.remove(); return; }
    if (!bar) { bar = document.createElement('div'); bar.id = 'cmpBar'; bar.className = 'cmp-bar'; document.body.appendChild(bar); }
    bar.innerHTML = '<span>' + a.length + ' selected to compare</span><button class="ci-x" data-cmpclear>Clear</button><a class="btn-sm" href="/compare?ids=' + a.join(',') + '"' + (a.length < 2 ? ' aria-disabled="true"' : '') + '>Compare</a>';
  }
  document.addEventListener('change', function (e) {
    if (!e.target.matches('[data-cmp]')) return;
    var a = cmpGet(), id = +e.target.dataset.cmp;
    if (e.target.checked) { if (a.length >= 4) { e.target.checked = false; toast('Compare up to 4 parts at a time'); return; } a.push(id); } else a = a.filter(function (x) { return x !== id; });
    cmpSet(a);
  });
  document.addEventListener('click', function (e) {
    if (e.target.closest('[data-cmpclear]')) cmpSet([]);
    var u = e.target.closest('[data-uncmp]'); if (u) { var a = cmpGet().filter(function (x) { return x !== +u.dataset.uncmp; }); cmpSet(a); location.href = '/compare?ids=' + a.join(','); }
  });
  if (!$('.cmp')) cmpBar();


  /* ---------- account (who is signed in, dealer pricing) ---------- */
  var ACCT = null;
  var acctReady = fetch('/api/account', { credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(function (a) {
    ACCT = a; var l = $('#acctLabel');
    if (a.customer && l) l.textContent = a.dealer ? (a.customer.company || 'Dealer') : (a.customer.name ? a.customer.name.split(' ')[0] : 'Account');
    if (a.customer && a.customer.garage && a.customer.garage.length && !garage().length) { garageSet(a.customer.garage, true); }
    if (a.dealer) dealerPrices();
    return a;
  }).catch(function () { return {}; });

  function dealerPrices() {
    var ids = $$('[data-pid]').map(function (c) { return c.dataset.pid; });
    if (ids.length) fetch('/api/prices?ids=' + ids.join(',')).then(function (r) { return r.json(); }).then(function (d) {
      $$('[data-pid]').forEach(function (c) { var p = d.prices && d.prices[c.dataset.pid], el = $('.price', c); if (!p || !el) return;
        el.innerHTML = '<small class="dl-lab">Your price</small>' + money(p.min) + (p.max > p.min ? '<span class="dash">–</span><span class="pmax">' + money(p.max) + '</span>' : ''); var w = $('.was', c); w && w.remove(); var sk = $('.card-sku', c); if (sk) { var y = $('.dl-yp', sk) || sk.insertBefore(document.createElement('b'), sk.firstElementChild); y.className = 'dl-yp'; y.textContent = 'Your price ' + money(p.min) + (p.max > p.min ? '–' + money(p.max) : ''); } });
    });
    var pd = $('#pdata');
    if (pd) fetch('/api/prices?pid=' + JSON.parse(pd.textContent).id).then(function (r) { return r.json(); }).then(function (d) { window.BF_DEALER = d; document.dispatchEvent(new Event('bf:dealer')); });
  }

  /* ---------- My Garage + Year/Make/Model ---------- */
  function garage() { try { return JSON.parse(localStorage.getItem('bf_garage')) || []; } catch (e) { return []; } }
  function vLabel(v) { return v.rigId ? v.name + ' (axle)' : [v.year, v.make, v.model, v.submodel].filter(Boolean).join(' '); }
  function vSlugUrl(v) { return v.rigId ? v.url : '/vehicle/?year=' + v.year + '&make=' + encodeURIComponent(v.make) + '&model=' + encodeURIComponent(v.model) + (v.submodel ? '&submodel=' + encodeURIComponent(v.submodel) : ''); }
  function active() { return garage().find(function (v) { return v.active; }) || null; }
  function garageSet(g, noSync) {
    try { localStorage.setItem('bf_garage', JSON.stringify(g)); } catch (e) { }
    var a = g.find(function (v) { return v.active; });
    document.cookie = 'bf_veh=' + (a && !a.rigId ? encodeURIComponent([a.year, a.make, a.model, a.submodel || ''].join('|')) : '') + '; path=/; max-age=' + (a && !a.rigId ? 31536000 : 0) + '; samesite=lax';
    document.cookie = 'bf_rig=' + (a && a.rigId ? a.rigId : '') + '; path=/; max-age=' + (a && a.rigId ? 31536000 : 0) + '; samesite=lax';
    garageUi();
    if (!noSync && ACCT && ACCT.customer) fetch('/api/account/garage', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ garage: g }) });
  }
  function garageAdd(v) {
    var g = garage().map(function (x) { return Object.assign({}, x, { active: false }); });
    var same = g.find(function (x) { return vLabel(x) === vLabel(v); });
    if (same) same.active = true; else g.unshift(Object.assign({}, v, { active: true }));
    garageSet(g.slice(0, 12));
  }
  try { var oldRig = JSON.parse(localStorage.getItem('bf_rig')); if (oldRig && !garage().length) { garageAdd({ rigId: oldRig.id, name: oldRig.name, url: oldRig.url }); localStorage.removeItem('bf_rig'); } } catch (e) { }
  function garageUi() {
    var g = garage(), a = active(), lab = $('#garageLabel'), cnt = $('#garageCount'), p = $('#garagePanel');
    if (lab) lab.textContent = a ? vLabel(a) : 'My Garage';
    if (cnt) { cnt.textContent = g.length; cnt.hidden = !g.length; }
    if (p) p.innerHTML = '<div class="gp-h"><b>My Garage</b><button type="button" class="icon-btn" data-gclose aria-label="Close">×</button></div>' +
      (g.length ? '<ul>' + g.map(function (v, i) { return '<li class="' + (v.active ? 'on' : '') + '"><button type="button" data-gpick="' + i + '">' + (v.active ? '<b>✓</b> ' : '') + esc(vLabel(v)) + '</button><a href="' + esc(vSlugUrl(v)) + '">Shop parts</a><button type="button" class="ci-x" data-gdel="' + i + '" aria-label="Remove">Remove</button></li>'; }).join('') + '</ul>' : '<p class="muted">Save your rig and we’ll show which parts fit it everywhere you shop.</p>') +
      '<p class="gp-add">Add a vehicle with the Year / Make / Model boxes' + ($('.plate-g') ? ', or pick an axle on the home page' : '') + '.</p>' + (ACCT && ACCT.customer ? '' : '<p class="muted gp-sync"><a href="/account">Sign in</a> to keep your garage on every device.</p>');
    $$('.ymm-f select[name=year]').forEach(function () { });
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('#garageBtn,[data-garage-open]');
    if (b) { e.preventDefault(); $('#ymm').classList.add('open'); var p = $('#garagePanel'); p.hidden = !p.hidden || !!e.target.closest('[data-garage-open]') && false; if (e.target.closest('[data-garage-open]')) { p.hidden = false; window.scrollTo({ top: 0, behavior: 'smooth' }); var y = $('#ymmForm select'); y && y.focus(); } $('#garageBtn').setAttribute('aria-expanded', String(!p.hidden)); return; }
    if (e.target.closest('[data-gclose]')) { $('#garagePanel').hidden = true; return; }
    var pk = e.target.closest('[data-gpick]'); if (pk) { var g = garage().map(function (v, i) { return Object.assign({}, v, { active: i === +pk.dataset.gpick ? !v.active : false }); }); garageSet(g); location.reload(); return; }
    var dl = e.target.closest('[data-gdel]'); if (dl) { var g2 = garage(); g2.splice(+dl.dataset.gdel, 1); garageSet(g2); return; }
    var rg = e.target.closest('[data-rig]'); if (rg) garageAdd({ rigId: +rg.dataset.rig, name: rg.dataset.rigName, url: rg.getAttribute('href') });
    var sv = e.target.closest('[data-save-vehicle]'); if (sv) { garageAdd(JSON.parse(sv.dataset.saveVehicle)); sv.textContent = 'Saved to My Garage'; sv.disabled = true; }
    var sa = e.target.closest('[data-showall]'); if (sa) { $$('#fitment tr.more').forEach(function (r) { r.hidden = false; }); sa.remove(); }
    var ro = e.target.closest('[data-reorder]'); if (ro) { var c = load(); JSON.parse(ro.dataset.reorder).forEach(function (l) { c.push(l); }); save(c); price().then(openDrawer); }
  });
  var ymmGet = function (q) { return fetch('/api/ymm?' + new URLSearchParams(q)).then(function (r) { return r.json(); }); };
  $$('form.ymm-f').forEach(function (yf) {
    var sel = function (n) { return $('select[name=' + n + ']', yf); }, order = ['year', 'make', 'model', 'submodel'];
    var fill = function (n, list, ph) { var s = sel(n); s.innerHTML = '<option value="">' + ph + '</option>' + list.map(function (v) { return '<option>' + esc(v) + '</option>'; }).join(''); s.disabled = !list.length; };
    var get = ymmGet;
    get({}).then(function (ys) { if (!ys.length) { var bar = $('#ymm'); bar && bar.classList.add('no-ymm'); var h = $('.hero-ymm'); h && h.remove(); return; } fill('year', ys, 'Year'); var a = active(); if (a && !a.rigId) { sel('year').value = a.year; get({ year: a.year }).then(function (m) { fill('make', m, 'Make'); sel('make').value = a.make; return get({ year: a.year, make: a.make }); }).then(function (m) { fill('model', m, 'Model'); sel('model').value = a.model; return get({ year: a.year, make: a.make, model: a.model }); }).then(function (m) { fill('submodel', m, m.length ? 'Sub model (optional)' : 'Sub model'); if (a.submodel) sel('submodel').value = a.submodel; }); } });
    yf.addEventListener('change', function (e) {
      var i = order.indexOf(e.target.name); order.slice(i + 1).forEach(function (n, k) { fill(n, [], ['Make', 'Model', 'Sub model (optional)'][i + k]); });
      var q = {}; order.slice(0, i + 1).forEach(function (n) { q[n] = sel(n).value; });
      if (!e.target.value || i >= 3) return;
      get(q).then(function (list) { fill(order[i + 1], list, ['Make', 'Model', 'Sub model (optional)'][i]); if (i < 2) sel(order[i + 1]).focus(); });
    });
    yf.addEventListener('submit', function (e) {
      var v = { year: sel('year').value, make: sel('make').value, model: sel('model').value, submodel: sel('submodel').value };
      if (!v.year || !v.make || !v.model) { e.preventDefault(); toast('Pick year, make and model'); return; }
      garageAdd({ year: +v.year, make: v.make, model: v.model, submodel: v.submodel });
    });
  });
  garageUi();

  /* ---------- fit check on product pages ---------- */
  var fb2 = $('#fitBox');
  if (fb2) {
    var a2 = active();
    if (a2 && !a2.rigId) fetch('/api/fit/' + fb2.dataset.fit + '?' + new URLSearchParams({ year: a2.year, make: a2.make, model: a2.model, submodel: a2.submodel || '' })).then(function (r) { return r.json(); }).then(function (r) {
      if (!r.hasFitment) return;
      fb2.className = 'fitbox ' + (r.fits ? 'yes' : 'no');
      fb2.innerHTML = r.fits ? '<span>✓ Fits your <b>' + esc(r.label) + '</b>' + (r.notes.length ? '<small>' + esc(r.notes.join(' · ')) + '</small>' : '') + '</span>'
        : '<span>✕ Doesn’t fit your <b>' + esc(r.label) + '</b> <a href="' + esc(r.url) + '">See parts that do</a></span>';
    });
  }


  /* ---------- saved parts (♥) ---------- */
  function wishGet() { try { return JSON.parse(localStorage.getItem('bf_wish')) || []; } catch (e) { return []; } }
  function wishSet(a) { try { localStorage.setItem('bf_wish', JSON.stringify(a)); } catch (e) { } wishUi(); if (ACCT && ACCT.customer) post2('PUT', '/api/account/wishlist', { ids: a }); }
  function wishUi() { var a = wishGet(); $$('[data-wish]').forEach(function (b) { var on = a.indexOf(+b.dataset.wish) >= 0; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }); }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-wish]'); if (!b) return; e.preventDefault();
    var a = wishGet(), id = +b.dataset.wish, i = a.indexOf(id);
    if (i >= 0) a.splice(i, 1); else { a.unshift(id); toast(ACCT && ACCT.customer ? 'Saved to your account' : 'Saved — sign in to keep it on every device'); }
    wishSet(a.slice(0, 200));
    if (b.closest('.sv') && i >= 0) b.closest('.sv').remove();
  });
  acctReady.then(function (a) { if (a.customer && a.customer.wishlist) { var m = a.customer.wishlist.concat(wishGet().filter(function (x) { return a.customer.wishlist.indexOf(x) < 0; })); try { localStorage.setItem('bf_wish', JSON.stringify(m)); } catch (e) { } } wishUi(); });

  /* ---------- account page (customer portal) ---------- */
  var ac = $('#acct');
  if (ac) acctReady.then(function (a) {
    if (!a.customer) {
      ac.innerHTML = '<div class="narrow signin"><h1 class="page-h">Sign in</h1><p class="lead">No password needed — we’ll email you a 6-digit code.</p><form class="stack" id="sf"><label>Email<input type="email" name="email" required autocomplete="email"></label><button class="btn">Email me a code</button><div class="form-err" id="se"></div></form>' +
        '<ul class="why"><li>Track every order and reorder in one click</li><li>Keep your rigs in My Garage on every device</li><li>Save parts for later, start returns, print receipts</li></ul><p class="muted">Dealer? Use the email on your dealer account. New dealers can <a href="/dealer">apply here</a>.</p></div>';
      var sf = $('#sf');
      sf.addEventListener('submit', function (e) {
        e.preventDefault(); var email = sf.email.value; $('#se').textContent = '';
        post('/api/account/code', { email: email }).then(function (r) {
          sf.innerHTML = '<p>We sent a code to <b>' + esc(email) + '</b>. It can take a minute; check spam too.</p><label>6-digit code<input name="code" inputmode="numeric" autocomplete="one-time-code" required autofocus></label><button class="btn">Sign in</button><div class="form-err" id="se"></div>';
          sf.onsubmit = function (ev) { ev.preventDefault(); ev.stopImmediatePropagation(); post('/api/account/verify', { ticket: r.ticket, code: sf.code.value }).then(function () { location.href = new URLSearchParams(location.search).get('next') || '/account'; }).catch(function (er) { $('#se').textContent = er.message; }); };
        }).catch(function (er) { $('#se').textContent = er.message; });
      });
      return;
    }
    var c = a.customer;
    // merge saved parts from this device into the account
    var localW = wishGet(); if (localW.length) { var m = c.wishlist.concat(localW.filter(function (x) { return c.wishlist.indexOf(x) < 0; })); if (m.length !== c.wishlist.length) { c.wishlist = m; post2('PUT', '/api/account/wishlist', { ids: m }); } }
    var tabs = [['overview', 'Overview'], ['orders', 'Orders'], ['garage', 'My Garage'], ['saved', 'Saved parts'], ['returns', 'Returns'], ['addresses', 'Addresses'], ['settings', 'Settings']];
    if (a.dealer) tabs.splice(1, 0, ['dealer', 'Dealer portal']);
    ac.innerHTML = '<div class="acct-h"><div><h1 class="page-h">' + esc(c.company || c.name || 'Your account') + '</h1><p class="muted">' + esc(c.email) + (a.dealer ? ' · ' + esc(a.dealer.tier) + ' pricing' : '') + '</p></div><button class="btn-ghost" id="lo">Sign out</button></div>' +
      '<nav class="acct-tabs" role="tablist">' + tabs.map(function (t) { return '<a href="#' + t[0] + '" data-at="' + t[0] + '">' + t[1] + '</a>'; }).join('') + '</nav><div id="acctBody"></div>';
    $('#lo').onclick = function () { post('/api/account/logout').then(function () { location.href = '/'; }); };
    var body = $('#acctBody');
    var orderRows = function (list) { return list.length ? '<table class="otab"><tr><th>Order</th><th>Date</th><th>Status</th><th>Items</th><th>Total</th><th></th></tr>' + list.map(function (o) { return '<tr><td><a href="/account/orders/' + o.id + '">#' + o.id + '</a>' + (o.po ? '<small>PO ' + esc(o.po) + '</small>' : '') + '</td><td>' + new Date(o.created).toLocaleDateString() + '</td><td>' + esc(o.review === 'pending' && /Awaiting/.test(o.status) ? 'In review' : o.review === 'declined' ? 'Not accepted' : o.status) + (o.need_by ? '<small>Need by ' + esc(o.need_by) + '</small>' : '') + (o.tracking ? '<small>Tracking ' + esc(o.tracking) + '</small>' : '') + (o.payment === 'terms' && !o.paid ? '<small class="warn">Invoice due ' + esc(o.due_date) + '</small>' : '') + '</td><td>' + o.items + '</td><td>' + money(o.total) + '</td><td class="o-act"><a href="/account/orders/' + o.id + '">View</a><a href="/account/orders/' + o.id + '/receipt" target="_blank">Receipt</a><a href="#returns/' + o.id + '">Return</a></td></tr>'; }).join('') + '</table>' : '<div class="empty-s"><p>No orders yet.</p><a class="btn" href="/">Shop parts</a></div>'; };
    var views = {
      overview: function () {
        var open = a.orders.filter(function (o) { return /Awaiting|Ready|Partially/.test(o.status); }), g = garage(), act = active();
        body.innerHTML = '<div class="ov">' +
          '<section class="ov-c"><h2>Orders in progress</h2>' + (open.length ? orderRows(open.slice(0, 5)) : '<p class="muted">Nothing on the way right now.</p>') + (a.orders.length ? '<a href="#orders">All orders (' + a.orders.length + ')</a>' : '') + '</section>' +
          '<section class="ov-c"><h2>My Garage</h2>' + (act ? '<p>Shopping for <b>' + esc(vLabel(act)) + '</b></p><a class="btn-sm" href="' + esc(vSlugUrl(act)) + '">Parts that fit</a>' : '<p class="muted">Add your rig and we’ll show what fits on every page.</p>') + ' <a href="#garage">Manage (' + g.length + ')</a></section>' +
          (a.toReview.length ? '<section class="ov-c ov-w"><h2>How did these hold up?</h2><div class="rv-list">' + a.toReview.map(function (p) { return '<a href="' + esc(p.url) + '#reviews">' + (p.img ? '<img src="' + esc(p.img) + '" alt="" width="64" height="64">' : '') + '<span>' + esc(p.name) + '</span><b>Write a review</b></a>'; }).join('') + '</div></section>' : '') +
          '<section class="ov-c"><h2>Saved parts</h2><p>' + c.wishlist.length + ' saved</p><a href="#saved">See saved parts</a></section>' +
          '<section class="ov-c"><h2>Need help?</h2><p>Call <a href="tel:5208884441">(520) 888-4441</a> or <a href="/contact">send a message</a>. Returns start from the order.</p></section></div>';
      },
      orders: function () { body.innerHTML = '<h2>Orders</h2>' + orderRows(a.orders) + '<p class="muted">Orders from our old website are included when they used this email.</p>'; },
      dealer: function () { location.href = '/dealer'; },
      garage: function () {
        var g = garage();
        body.innerHTML = '<h2>My Garage</h2><p class="muted">Pick your current rig — product pages check fitment against it and lists show what fits.</p>' + (g.length ? '<ul class="gcards">' + g.map(function (v, i) { return '<li class="' + (v.active ? 'on' : '') + '"><b>' + esc(vLabel(v)) + '</b>' + (v.active ? '<small class="ok">Current rig</small>' : '<button class="btn-sm" data-gset="' + i + '">Make current</button>') + '<input placeholder="Nickname (e.g. Trail rig)" value="' + esc(v.nick || '') + '" data-gnick="' + i + '"><div><a href="' + esc(vSlugUrl(v)) + '">Shop parts that fit</a> <button class="ci-x" data-gdel2="' + i + '">Remove</button></div></li>'; }).join('') + '</ul>' : '') +
          '<h3>Add a vehicle</h3><p>Use the Year / Make / Model boxes at the top of the page' + ' <button class="linkish" data-garage-open>Open them</button>, or pick an axle on the <a href="/">home page</a>.</p>';
        $$('[data-gset]', body).forEach(function (b) { b.onclick = function () { garageSet(garage().map(function (v, i) { return Object.assign({}, v, { active: i === +b.dataset.gset }); })); views.garage(); }; });
        $$('[data-gdel2]', body).forEach(function (b) { b.onclick = function () { var g2 = garage(); g2.splice(+b.dataset.gdel2, 1); garageSet(g2); views.garage(); }; });
        $$('[data-gnick]', body).forEach(function (inp) { inp.onchange = function () { var g2 = garage(); g2[+inp.dataset.gnick].nick = inp.value; garageSet(g2); }; });
      },
      saved: function () {
        body.innerHTML = '<h2>Saved parts</h2><div id="savedGrid"><p class="muted">Loading…</p></div>';
        if (!c.wishlist.length) { $('#savedGrid').innerHTML = '<p class="muted">Tap ♥ on any part to save it here.</p>'; return; }
        fetch('/api/products?ids=' + c.wishlist.join(',')).then(function (r) { return r.json(); }).then(function (list) {
          $('#savedGrid').innerHTML = '<div class="saved">' + list.map(function (p) { return '<div class="sv"><a href="' + esc(p.url) + '">' + (p.img ? '<img src="' + esc(p.img) + '" alt="" width="80" height="80">' : '') + '<span>' + esc(p.name) + '<small>SKU ' + esc(p.sku) + ' · ' + (p.inStock ? '<span class="ok">In stock</span>' : 'Out of stock') + '</small></span></a><b>' + money(p.min) + (p.max > p.min ? '+' : '') + '</b>' + (p.inStock && !p.hasOptions ? '<button class="btn-sm" data-quick="' + p.id + '">Add to cart</button>' : '<a class="btn-sm" href="' + esc(p.url) + '">Choose</a>') + '<button class="ci-x" data-wish="' + p.id + '">Remove</button></div>'; }).join('') + '</div>';
          wishUi();
        });
      },
      returns: function (orderId) {
        var rets = a.returns;
        body.innerHTML = '<h2>Returns</h2>' + (rets.length ? '<table class="otab"><tr><th>Return</th><th>Order</th><th>Parts</th><th>Status</th></tr>' + rets.map(function (r) { return '<tr><td>R' + r.id + '<small>' + new Date(r.created).toLocaleDateString() + '</small></td><td><a href="/account/orders/' + r.order_id + '">#' + r.order_id + '</a></td><td>' + r.items.map(function (i) { return i.qty + ' × ' + esc(i.name); }).join('<br>') + '</td><td><b>' + esc(r.status) + '</b>' + (r.admin_note ? '<small>' + esc(r.admin_note) + '</small>' : '') + '</td></tr>'; }).join('') + '</table>' : '<p class="muted">No returns.</p>') +
          '<h3>Start a return</h3><form class="stack ret-f" id="rf"><label>Order<select name="o"><option value="">Choose an order</option>' + a.orders.filter(function (o) { return /Shipped|Completed|Pickup/.test(o.status); }).map(function (o) { return '<option value="' + o.id + '"' + (+orderId === o.id ? ' selected' : '') + '>#' + o.id + ' · ' + new Date(o.created).toLocaleDateString() + ' · ' + money(o.total) + '</option>'; }).join('') + '</select></label><div id="rItems"></div>' +
          '<label>Reason<select name="reason" required><option value="">Choose…</option><option>Doesn’t fit my vehicle</option><option>Ordered the wrong part</option><option>Arrived damaged</option><option>Defective / not working</option><option>No longer needed</option><option>Other</option></select></label><label>Details (optional)<textarea name="note" rows="3"></textarea></label><button class="btn">Request return</button><div class="form-err" id="re"></div></form>' +
          '<p class="muted">Unused parts can be returned within 30 days. We email instructions after we review the request.</p>';
        var rf = $('#rf');
        var showItems = function () {
          var id = rf.o.value; $('#rItems').innerHTML = '';
          if (!id) return;
          fetch('/api/account/order-items/' + id).then(function (r) { return r.json(); }).then(function (items) {
            $('#rItems').innerHTML = '<fieldset class="ret-items"><legend>Parts to return</legend>' + items.map(function (i, k) { return '<label class="chk"><input type="checkbox" value="' + k + '"> <span>' + esc(i.name) + ' <small>SKU ' + esc(i.sku) + '</small></span> <input type="number" min="1" max="' + i.qty + '" value="' + i.qty + '" class="rq" aria-label="Quantity"></label>'; }).join('') + '</fieldset>';
          });
        };
        rf.o.onchange = showItems; if (orderId) showItems();
        rf.onsubmit = function (e) {
          e.preventDefault();
          var items = $$('.ret-items input[type=checkbox]:checked', rf).map(function (cb) { return { i: +cb.value, qty: +cb.parentNode.querySelector('.rq').value }; });
          post('/api/returns', { order_id: +rf.o.value, items: items, reason: rf.reason.value, note: rf.note.value }).then(function (r) { toast('Return R' + r.id + ' requested'); location.hash = 'returns'; location.reload(); }).catch(function (er) { $('#re').textContent = er.message; });
        };
      },
      addresses: function () {
        var list = c.addresses.slice();
        var draw = function () {
          body.innerHTML = '<h2>Addresses</h2><div class="addrs">' + list.map(function (x, i) { return '<div class="addr-c"><b>' + esc(x.label || (i ? 'Address ' + (i + 1) : 'Default')) + '</b>' + (x.dropship ? ' <small class="muted">Drop ship customer</small>' : '') + '<p>' + esc([x.name, x.company, x.line1, x.line2].filter(Boolean).join(', ')) + '<br>' + esc(x.city + ', ' + x.state + ' ' + x.postal_code) + '</p><button class="ci-x" data-ae="' + i + '">Edit</button> <button class="ci-x" data-ad="' + i + '">Delete</button>' + (i ? ' <button class="ci-x" data-adef="' + i + '">Make default</button>' : '') + '</div>'; }).join('') + '</div><button class="btn-ghost" data-ae="-1">Add an address</button><div id="aForm"></div>';
          $$('[data-ad]', body).forEach(function (b) { b.onclick = function () { list.splice(+b.dataset.ad, 1); savA(); }; });
          $$('[data-adef]', body).forEach(function (b) { b.onclick = function () { list.unshift(list.splice(+b.dataset.adef, 1)[0]); savA(); }; });
          $$('[data-ae]', body).forEach(function (b) { b.onclick = function () {
            var i = +b.dataset.ae, x = list[i] || { country: 'US' };
            $('#aForm').innerHTML = '<form class="stack af"><div class="grid2f"><label>Label<input name="label" value="' + esc(x.label || '') + '" placeholder="Home, Shop…"></label><label>Name<input name="name" value="' + esc(x.name || '') + '"></label></div><label>Company<input name="company" value="' + esc(x.company || '') + '"></label><label>Street<input name="line1" required value="' + esc(x.line1 || '') + '"></label><label>Apt / suite<input name="line2" value="' + esc(x.line2 || '') + '"></label><div class="grid2f"><label>City<input name="city" required value="' + esc(x.city || '') + '"></label><label>State<input name="state" required value="' + esc(x.state || '') + '"></label></div><div class="grid2f"><label>ZIP<input name="postal_code" required value="' + esc(x.postal_code || '') + '"></label><label>Phone<input name="phone" value="' + esc(x.phone || '') + '"></label></div><button class="btn">Save address</button></form>';
            var f = $('.af'); f.onsubmit = function (e) { e.preventDefault(); var n = {}; ['label', 'name', 'company', 'line1', 'line2', 'city', 'state', 'postal_code', 'phone'].forEach(function (k) { n[k] = f[k].value; }); n.country = 'US'; if (x.dropship) n.dropship = true; if (i >= 0) list[i] = n; else list.push(n); savA(); };
          }; });
        };
        var savA = function () { post2('PUT', '/api/account', { addresses: list }).then(function () { c.addresses = list; toast('Saved'); draw(); }); };
        draw();
      },
      settings: function () {
        body.innerHTML = '<h2>Settings</h2><form class="stack" id="pf"><label>Name<input name="name" value="' + esc(c.name) + '"></label><label>Company (optional)<input name="company" value="' + esc(c.company) + '"></label><label>Phone<input name="phone" value="' + esc(c.phone) + '"></label><label class="chk"><input type="checkbox" name="mk"' + (c.accepts_marketing ? ' checked' : '') + '> Email me new parts and shop news (about once a month)</label><button class="btn">Save</button></form>' +
          (a.dealer ? '' : c.dealer_status === 'pending' ? '<p class="note">Your dealer application is being reviewed.</p>' : '<p class="muted">Own a shop or sell parts? <a href="/dealer">Apply for a dealer account</a>.</p>');
        $('#pf').onsubmit = function (e) { e.preventDefault(); var f = e.target; post2('PUT', '/api/account', { name: f.name.value, company: f.company.value, phone: f.phone.value, accepts_marketing: f.mk.checked }).then(function () { toast('Saved'); }); };
      }
    };
    var go = function () { var h = (location.hash || '#overview').slice(1).split('/'), t = views[h[0]] ? h[0] : 'overview'; $$('[data-at]').forEach(function (x) { x.classList.toggle('on', x.dataset.at === t); }); views[t](h[1]); };
    window.addEventListener('hashchange', go); go();
  });
  function post2(m, url, body) { return fetch(url, { method: m, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(function (r) { return r.json(); }); }

  /* ---------- dealer portal ---------- */
  // tax papers: what we have, and a way to send the certificate (or a missing detail) later
  function papersBox(d) {
    var p = d.papers || {}, need = [];
    if (!p.cert) need.push('resale certificate'); if (!p.ein) need.push('EIN'); if (!p.licNo) need.push('state sales tax license number'); if (!p.legalName) need.push('legal business name');
    return '<div id="taxPapers"><h3>Tax papers</h3><p class="' + (d.taxExempt ? 'note ok' : 'note') + '">' + (d.taxExempt ? 'Your orders are tax-exempt.' : need.length ? 'Sales tax is on your orders because we don’t have your ' + need.join(', ') + ' yet.' : 'We have your papers and are checking them. Sales tax stays on your orders until that is done.') + '</p>' +
      '<p class="muted">On file: ' + ['Legal name ' + (p.legalName ? esc(p.legalName) : 'missing'), 'EIN ' + (p.ein ? 'ending ' + esc(p.ein4) : 'missing'), 'License ' + (p.licNo ? esc(p.licNo) + (p.licState ? ' (' + esc(p.licState) + ')' : '') : 'missing'), 'Certificate ' + (p.cert ? esc(p.certName || 'on file') : 'missing')].join(' · ') + '</p>' +
      '<form class="stack dl-form" id="tpf">' + (p.legalName ? '' : '<label>Legal business name<input name="legalName"></label>') + (p.ein ? '' : '<label>EIN<input name="ein" inputmode="numeric" autocomplete="off" placeholder="12-3456789"></label>') + (p.licNo ? '' : '<div class="grid2f"><label>State sales tax license number<input name="taxId"></label><label>License state<input name="resaleState" maxlength="20" placeholder="AZ"></label></div>') +
      '<label>' + (p.cert ? 'Send a new resale certificate' : 'Resale certificate (Arizona Form 5000A)') + ', PDF or photo<input type="file" name="cert" accept=".pdf,image/*"></label><button class="btn">Send to Ballistic</button><div class="form-err" id="tpe"></div></form></div>';
  }
  function papersWire() {
    var f = $('#tpf'); if (!f) return;
    f.addEventListener('submit', function (e) {
      e.preventDefault(); var b = {}; ['legalName', 'ein', 'taxId', 'resaleState'].forEach(function (k) { if (f[k] && f[k].value.trim()) b[k] = f[k].value; });
      var file = f.cert.files[0], go = function () { post('/api/dealer/papers', b).then(function () { $('#taxPapers').innerHTML = '<h3>Tax papers</h3><p class="note ok">Got it. We’ll check it and email you. Sales tax stays on your orders until then.</p>'; }).catch(function (er) { $('#tpe').textContent = er.message; }); };
      if (file) { if (file.size > 6e6) { $('#tpe').textContent = 'That file is over 6 MB.'; return; } var rd = new FileReader(); rd.onload = function () { b.certName = file.name; b.certData = rd.result; go(); }; rd.readAsDataURL(file); } else go();
    });
  }
  var da = $('#dealerAct');
  if (da) Promise.all([acctReady, fetch('/api/dealer/info').then(function (r) { return r.json(); })]).then(function (x) {
    var a = x[0], d = x[1];
    if (d.dealer) {
      da.innerHTML = '<div class="dl-portal"><h2>' + esc(d.company || 'Your dealer account') + '</h2><div class="kp"><div><b>' + esc(d.tier) + '</b><span>Pricing tier</span></div><div><b>' + (d.terms ? 'Net ' + d.terms : 'Card') + '</b><span>Payment</span></div><div><b>' + (d.taxExempt ? 'Exempt' : 'Taxable') + '</b><span>Sales tax</span></div><div><b>' + money(d.open.reduce(function (t, o) { return t + o.total; }, 0)) + '</b><span>Open invoices' + (d.creditLimit ? ' · limit ' + money(d.creditLimit) : '') + '</span></div></div>' +
        '<div class="dl-btns"><a class="btn" href="/quick-order">Quick order</a><a class="btn-ghost" href="/dealer/price-sheet.csv">Download price sheet (CSV)</a><a class="btn-ghost" href="/account">Order history &amp; reorder</a></div>' +
        (d.open.length ? '<h3>Open invoices</h3><table class="otab"><tr><th>Order</th><th>PO</th><th>Due</th><th>Amount</th></tr>' + d.open.map(function (o) { return '<tr><td><a href="/account/orders/' + o.id + '">#' + o.id + '</a></td><td>' + esc(o.po) + '</td><td>' + esc(o.due_date) + '</td><td>' + money(o.total) + '</td></tr>'; }).join('') + '</table>' : '') +
        '<h3>Product data feed</h3><p class="muted">Live prices, availability (in stock yes/no), weights, UPCs and images in JSON for your website or POS. Keep this link private.</p><input class="feed" readonly value="' + esc(d.feed) + '" onclick="this.select()">' +
        '<h3>Drop-ship &amp; PO numbers</h3><p class="muted">Add your PO and tick “Drop-ship to my customer” in the cart. We ship with a blind packing slip — no Ballistic prices.</p>' + papersBox(d) + '</div>';
      papersWire();
      return;
    }
    if (!a.customer) { da.innerHTML = '<div class="dl-cta"><h2>Apply in two minutes</h2><p>Sign in with your business email first — no password, we email you a code.</p><a class="btn" href="/account?next=/dealer">Sign in to apply</a></div>'; return; }
    if (d.status === 'pending') { da.innerHTML = '<p class="note">Thanks — your application is being reviewed. We usually answer within 2 business days. Net 30 accounts: accounting approval may take up to 1 business week.</p>' + papersBox(d); papersWire(); return; }
    da.innerHTML = '<form class="stack dl-form" id="apf"><h2>Dealer application</h2>' +
      '<div class="grid2f"><label>Business name<input name="company" required value="' + esc(a.customer.company || '') + '"></label><label>Contact name<input name="contact" required value="' + esc(a.customer.name || '') + '"></label></div>' +
      '<div class="grid2f"><label>Phone<input name="phone" required value="' + esc(a.customer.phone || '') + '"></label><label>Website or social page<input name="website"></label></div>' +
      '<label>Business address<textarea name="address" rows="2" required></textarea></label>' +
      '<div class="grid2f"><label>Type of business<select name="type"><option>Off-road shop / installer</option><option>Online retailer</option><option>Fabrication shop</option><option>Distributor</option><option>Race team</option><option>Other</option></select></label><label>Expected yearly purchases<select name="volume"><option>Under $5,000</option><option>$5,000–$25,000</option><option>$25,000–$100,000</option><option>Over $100,000</option></select></label></div>' +
      '<p class="dl-note">Want tax-free orders? Once you’re approved we email you a button to send your resale certificate, EIN and sales tax license number. Orders include sales tax until we have checked them.</p>' +
      '<label>Anything else? Brands you carry, what you build<textarea name="message" rows="3"></textarea></label><p class="dl-note">Asking for a Net 30 account? Accounting approval may take up to 1 business week.</p><button class="btn">Send application</button><div class="form-err" id="ape"></div></form>';
    $('#apf').addEventListener('submit', function (e) {
      e.preventDefault(); var f = e.target, b = {}; ['company', 'contact', 'phone', 'website', 'address', 'type', 'volume', 'message'].forEach(function (k) { b[k] = f[k].value; });
      post('/api/dealer/apply', b).then(function () { da.innerHTML = '<p class="note ok">Application sent. We’ll email you when your dealer pricing is on.</p>'; }).catch(function (er) { $('#ape').textContent = er.message; });
    });
  });

  /* ---------- tax papers from the emailed link (no sign-in) ---------- */
  // The link in the address names one dealer. This page can only send papers in: the server tells it the company's name and
  // which papers are already on file (yes or no), never an EIN, a license number or a file.
  var pl = $('#plAct');
  if (pl) {
    var plT = (location.search.match(/[?&]t=([^&]+)/) || [])[1] || '', plUrl = '/api/dealer/papers-link?t=' + plT;
    var plGone = function (m) { pl.innerHTML = '<p class="note">' + esc(m || 'This link has run out. Ask us for a new one, or sign in and send your papers from the Dealers page.') + '</p><p><a class="btn-ghost" href="/dealer">Go to the Dealers page</a></p>'; };
    fetch(plUrl).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || ''); return j; }); }).then(function (d) {
      var h = d.have || {}, all = h.legalName && h.ein && h.license && h.cert, on = function (x) { return x ? ' <span class="muted">(on file, fill in only to replace)</span>' : ''; }, rq = function (x) { return x ? '' : ' required'; };
      pl.innerHTML = '<h2>' + esc(d.company || 'Your dealer account') + '</h2><p class="' + (d.taxExempt ? 'note ok' : 'note') + '">' + (d.taxExempt ? 'Your orders are tax-exempt. Use this page to send a newer certificate.' : all ? 'We have your papers and are checking them. Send a newer one here if you need to.' : 'Send these once and your orders can go out tax-free after we’ve checked them.') + '</p>' +
        '<form class="stack dl-form" id="plf"><label>Legal business name' + on(h.legalName) + '<input name="legalName"' + rq(h.legalName) + '></label>' +
        '<div class="grid2f"><label>EIN' + on(h.ein) + '<input name="ein" inputmode="numeric" autocomplete="off" placeholder="12-3456789"' + rq(h.ein) + '></label><label>State sales tax license number' + on(h.license) + '<input name="taxId"' + rq(h.license) + '></label></div>' +
        '<label>License state<input name="resaleState" maxlength="20" placeholder="AZ" style="max-width:120px"></label>' +
        '<label>Resale certificate (Arizona Form 5000A), PDF or photo' + on(h.cert) + '<input type="file" name="cert" accept=".pdf,image/*"' + rq(h.cert) + '></label>' +
        '<button class="btn">Send to Ballistic</button><div class="form-err" id="ple"></div>' +
        '<p class="muted">This page only sends papers in. It never shows an EIN or a file back. Outside Arizona? Call us and we’ll tell you which form we need.</p></form>';
      var f = $('#plf');
      f.addEventListener('submit', function (e) {
        e.preventDefault(); var b = {}, el = f.elements; ['legalName', 'ein', 'taxId', 'resaleState'].forEach(function (k) { if (el[k].value.trim()) b[k] = el[k].value; });
        var file = (el.cert.files || [])[0], go = function () { post(plUrl, b).then(function () { pl.innerHTML = '<p class="note ok">Got them. We’ll check your papers and email you when your orders are tax-free.</p>'; }).catch(function (er) { $('#ple').textContent = er.message; }); };
        if (file) { if (file.size > 6e6) { $('#ple').textContent = 'That file is over 6 MB.'; return; } var rd = new FileReader(); rd.onload = function () { b.certName = file.name; b.certData = rd.result; go(); }; rd.readAsDataURL(file); } else go();
      });
    }).catch(function (er) { plGone(er.message); });
  }

  /* ---------- built together (product page) ---------- */
  var fb = $('#fbtAdd');
  if (fb) {
    var fbs = $$('[data-fbt]');
    var fbtTotal = function () { var pe = $('#pPrice .price'), txt = pe ? pe.textContent : '', now = parseFloat(txt.replace(/[^0-9.]/g, '')); if (fbs[0] && now > 0 && !/[–-]/.test(txt)) fbs[0].dataset.price = now; $('#fbtTotal').textContent = money(fbs.filter(function (c) { return c.checked; }).reduce(function (t, c) { return t + +c.dataset.price; }, 0)); };
    document.addEventListener('change', function (e) { if (e.target.closest && e.target.closest('#buyForm')) setTimeout(fbtTotal, 50); });
    fbs.forEach(function (c) { c.addEventListener('change', fbtTotal); }); fbtTotal();
    fb.addEventListener('click', function () {
      var main = fbs[0], others = fbs.slice(1).filter(function (c) { return c.checked; });
      var c = load();
      others.forEach(function (o) { c.push({ pid: +o.dataset.fbt, vid: null, qty: 1 }); });
      save(c);
      if (main.checked) { var f = $('#buyForm'); f.requestSubmit ? f.requestSubmit() : $('#addBtn').click(); } else price().then(openDrawer);
    });
  }

  /* ---------- build kit page ---------- */
  var kf = $('#kitForm');
  if (kf) {
    var ks = $$('[data-kit]', kf);
    var kt = function () { $('#kitTotal').textContent = money(ks.filter(function (c) { return c.checked; }).reduce(function (t, c) { return t + c.dataset.price * c.dataset.qty; }, 0)); };
    ks.forEach(function (c) { c.addEventListener('change', kt); }); kt();
    kf.addEventListener('submit', function (e) {
      e.preventDefault();
      post('/api/kit/' + location.pathname.split('/')[2], { ids: ks.filter(function (c) { return c.checked; }).map(function (c) { return +c.dataset.kit; }) })
        .then(function (r) { var c = load(); r.lines.forEach(function (l) { c.push(l); }); save(c); return price(); }).then(openDrawer).catch(function (er) { toast(er.message); });
    });
  }

  /* ---------- quick order ---------- */
  var qo = $('#qoForm');
  if (qo) {
    var rows = $('#qoRows'), dl = document.createElement('datalist'); dl.id = 'qoList'; document.body.appendChild(dl);
    var found = {};
    function row(sku, q) {
      var d = document.createElement('div'); d.className = 'qo-row';
      d.innerHTML = '<input class="qo-sku" list="qoList" placeholder="Part number (SKU)" value="' + esc(sku || '') + '" aria-label="Part number"><input class="qo-q" type="number" min="1" value="' + (q || 1) + '" aria-label="Quantity"><span class="qo-i muted"></span>';
      rows.appendChild(d); if (sku) check(d);
      return d;
    }
    function check(d) {
      var v = $('.qo-sku', d).value.trim(), info = $('.qo-i', d);
      if (!v) { info.textContent = ''; d.dataset.ok = ''; total(); return; }
      fetch('/api/sku?q=' + encodeURIComponent(v)).then(function (r) { return r.json(); }).then(function (list) {
        dl.innerHTML = list.map(function (x) { return '<option value="' + esc(x.sku) + '">' + esc(x.name) + '</option>'; }).join('');
        var m = list.find(function (x) { return x.sku.toLowerCase() === v.toLowerCase(); });
        if (m) { found[v.toLowerCase()] = m; d.dataset.ok = '1'; info.innerHTML = esc(m.name) + ' · ' + (m.dealer != null ? '<b class="dl-yp">Your price ' + money(m.dealer) + '</b> <small>MSRP ' + money(m.price) + '</small>' : '<b>' + money(m.price) + '</b>') + (m.stock <= 0 ? ' · <span class="warn">ships when made</span>' : ''); }
        else { d.dataset.ok = ''; info.textContent = list.length ? 'Pick a part number from the list' : 'No part with that number'; }
        total();
      });
    }
    function total() { var t = 0; $$('.qo-row', rows).forEach(function (d) { var m = found[$('.qo-sku', d).value.trim().toLowerCase()]; if (d.dataset.ok && m) t += (m.dealer != null ? m.dealer : m.price) * (parseInt($('.qo-q', d).value, 10) || 0); }); $('#qoTotal').textContent = t ? 'Total ' + money(t) : ''; }
    for (var i = 0; i < 5; i++) row();
    rows.addEventListener('input', function (e) { var d = e.target.closest('.qo-row'); if (e.target.matches('.qo-q')) return total(); clearTimeout(d._t); d._t = setTimeout(function () { check(d); }, 250); });
    $('#qoMore').onclick = function () { for (var i = 0; i < 5; i++) row(); };
    $('#qoParse').onclick = function () {
      var lines = $('#qoPaste').value.split(/\n+/).map(function (l) { return l.split(/[,\t;]+|\s{2,}/).map(function (x) { return x.trim(); }); }).filter(function (x) { return x[0]; });
      rows.innerHTML = ''; lines.forEach(function (l) { row(l[0], parseInt(l[1], 10) || 1); }); if (lines.length < 3) row();
    };
    qo.addEventListener('submit', function (e) {
      e.preventDefault(); var c = load(), n = 0, bad = [];
      $$('.qo-row', rows).forEach(function (d) { var v = $('.qo-sku', d).value.trim(); if (!v) return; var m = found[v.toLowerCase()]; if (!d.dataset.ok || !m) { bad.push(v); return; } c.push({ pid: m.pid, vid: m.vid, qty: Math.max(1, parseInt($('.qo-q', d).value, 10) || 1) }); n++; });
      $('#qoErr').textContent = bad.length ? 'Not found: ' + bad.join(', ') : '';
      if (!n) return; save(c); price().then(openDrawer);
    });
  }

  /* axle builder: the My axle pickers go straight to the axle or part picked */
  document.addEventListener('change', function (e) { var g = e.target.closest && e.target.closest('select[data-go]'); if (g && g.value) location.href = g.value; });

  /* ---------- start ---------- */
  if (load().length) price().then(renderAll).catch(function () { });
})();
