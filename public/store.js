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
      (c.dealer ? '<div class="dl-cart"><b>Dealer order · ' + esc(c.dealer.tier) + ' pricing</b><label>Your PO number<input id="poIn" maxlength="60" value="' + esc(sessionStorage.getItem('bf_po') || '') + '"></label><label class="chk"><input type="checkbox" id="dsIn"' + (sessionStorage.getItem('bf_ds') === '1' ? ' checked' : '') + '> Drop-ship to my customer (blind packing slip)</label>' + (c.dealer.taxExempt ? '<small class="ok">Tax-exempt</small>' : '') + '</div>' : '') +
      (c.dealer && c.dealer.terms ? '<button class="btn btn-dark" type="button" id="termsBtn">Place order on account (Net ' + c.dealer.terms + ')</button><div id="termsBox"></div>' : '') +
      (c.checkoutOn ? '<a class="btn" href="/checkout" id="goCheckout">' + (c.dealer ? 'Pay by card' : 'Check out securely') + '</a>' : '<p class="note">Online checkout opens soon. Call <a href="tel:5208884441">(520) 888-4441</a> to order.</p>') +
      (page ? '' : '<p style="text-align:center;margin:10px 0 0"><a href="/cart">View full cart</a></p>') + '</div>';
  }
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
  document.addEventListener('input', function (e) { if (e.target.id === 'poIn') sessionStorage.setItem('bf_po', e.target.value); });
  document.addEventListener('click', function (e) {
    if (e.target.id !== 'termsBtn') return;
    var box = $('#termsBox'), c = priced, how = sessionStorage.getItem('bf_how') || 'ship', ships = (c.shipping || []).filter(function (x) { return !x.pickup; }), addrs = c.addresses || [];
    box.innerHTML = '<form class="stack terms-f" id="tf">' + (how === 'pickup' ? '<p><b>Pickup in Tucson</b></p>' :
      (addrs.length ? '<label>Ship to<select name="saved"><option value="">New address…</option>' + addrs.map(function (a, i) { return '<option value="' + i + '">' + esc([a.label || a.company || a.name, a.line1, a.city].filter(Boolean).join(', ')) + '</option>'; }).join('') + '</select></label>' : '') +
      '<div class="newaddr"><div class="grid2f"><label>Name<input name="name"></label><label>Company<input name="company"></label></div><label>Street<input name="line1"></label><label>Apt / suite<input name="line2"></label><div class="grid2f"><label>City<input name="city"></label><label>State<input name="state" maxlength="20"></label></div><div class="grid2f"><label>ZIP<input name="postal_code"></label><label>Phone<input name="phone"></label></div></div>' +
      '<label>Shipping<select name="method">' + ships.map(function (x) { return '<option value="' + esc(x.id) + '">' + esc(x.name) + ' — ' + money(x.amount) + '</option>'; }).join('') + '</select></label>') +
      '<label>Notes for the shop<input name="note"></label><button class="btn">Place order on account</button><div class="form-err" id="tfe"></div></form>';
    var tf = $('#tf'), sv = tf.saved;
    if (sv) { var tog = function () { $('.newaddr', tf).hidden = !!sv.value; }; sv.value = addrs.length ? '0' : ''; tog(); sv.onchange = tog; }
    tf.onsubmit = function (ev) {
      ev.preventDefault(); var a = sv && sv.value !== '' ? addrs[+sv.value] : { name: tf.name && tf.name.value, company: tf.company && tf.company.value, line1: tf.line1 && tf.line1.value, line2: tf.line2 && tf.line2.value, city: tf.city && tf.city.value, state: tf.state && tf.state.value, postal_code: tf.postal_code && tf.postal_code.value, phone: tf.phone && tf.phone.value };
      post('/api/checkout/terms', { lines: load(), pickup: how === 'pickup', method: tf.method && tf.method.value, address: a, po: sessionStorage.getItem('bf_po') || '', dropship: sessionStorage.getItem('bf_ds') === '1', note: tf.note.value })
        .then(function (r) { localStorage.removeItem(KEY); sessionStorage.removeItem('bf_po'); location.href = r.url; }).catch(function (er) { $('#tfe').textContent = er.message; });
    };
  });
  document.addEventListener('change', function (e) {
    if (e.target.id === 'dsIn') sessionStorage.setItem('bf_ds', e.target.checked ? '1' : '0');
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
        s.innerHTML = v.stock >= 9999 ? '<span class="ok">In stock — ready to ship</span>' : v.stock <= 0 ? (P.backorder ? '<span class="warn">Backordered — ships when made</span>' : '<span class="no">Out of stock</span>') : v.stock <= Math.max(5, P.low || 0) ? '<span class="warn">Only ' + v.stock + ' left</span>' : '<span class="ok">In stock (' + v.stock + ')</span>';
        btn.disabled = v.stock <= 0 && !P.backorder; btn.textContent = btn.disabled ? 'Out of stock' : 'Add to cart';
        if (main && v.img) main.src = v.img; else if (main && P.options.length) main.src = defaultImg;
        var dp = window.BF_DEALER && window.BF_DEALER.variants && window.BF_DEALER.variants[v.id], dpe = $('#dealerPrice');
        if (dp && dpe) { dpe.hidden = false; dpe.innerHTML = 'Your ' + esc(window.BF_DEALER.tier) + ' price: <b>' + money(dp.dealer + adjAmt(dp.dealer)) + '</b> <small>MSRP ' + money(amt) + '</small>'; }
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
      if (!window.Stripe || !window.STRIPE_PK) { co.innerHTML = '<p class="note">Online payment isn’t switched on yet. Call <a href="tel:5208884441">(520) 888-4441</a> to place this order.</p>'; return; }
      var stripe = window.Stripe(window.STRIPE_PK);
      stripe.initEmbeddedCheckout({
        fetchClientSecret: function () {
          return post('/api/checkout', { lines: load(), pickup: pickup, po: sessionStorage.getItem('bf_po') || '', dropship: sessionStorage.getItem('bf_ds') === '1' }).then(function (r) { return r.clientSecret; })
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
        el.innerHTML = '<small class="dl-lab">Your price</small>' + money(p.min) + (p.max > p.min ? '<span class="dash">–</span>' + money(p.max) : ''); var w = $('.was', c); w && w.remove(); });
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
  var yf = $('#ymmForm');
  if (yf) {
    var sel = function (n) { return $('select[name=' + n + ']', yf); }, order = ['year', 'make', 'model', 'submodel'];
    var fill = function (n, list, ph) { var s = sel(n); s.innerHTML = '<option value="">' + ph + '</option>' + list.map(function (v) { return '<option>' + esc(v) + '</option>'; }).join(''); s.disabled = !list.length; };
    var get = function (q) { return fetch('/api/ymm?' + new URLSearchParams(q)).then(function (r) { return r.json(); }); };
    get({}).then(function (ys) { if (!ys.length) { $('#ymm').classList.add('no-ymm'); return; } fill('year', ys, 'Year'); var a = active(); if (a && !a.rigId) { sel('year').value = a.year; get({ year: a.year }).then(function (m) { fill('make', m, 'Make'); sel('make').value = a.make; return get({ year: a.year, make: a.make }); }).then(function (m) { fill('model', m, 'Model'); sel('model').value = a.model; return get({ year: a.year, make: a.make, model: a.model }); }).then(function (m) { fill('submodel', m, m.length ? 'Sub model (optional)' : 'Sub model'); if (a.submodel) sel('submodel').value = a.submodel; }); } });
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
  }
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

  /* ---------- account page ---------- */
  var ac = $('#acct');
  if (ac) acctReady.then(function (a) {
    if (!a.customer) {
      ac.innerHTML = '<div class="narrow"><h1 class="page-h">Sign in</h1><p class="lead">No password needed. We’ll email you a 6-digit code.</p><form class="stack" id="sf"><label>Email<input type="email" name="email" required autocomplete="email"></label><button class="btn">Email me a code</button><div class="form-err" id="se"></div></form><p class="muted">Dealer? Sign in with the email on your dealer account to see your pricing. New dealers can <a href="/dealer">apply here</a>.</p></div>';
      var sf = $('#sf');
      sf.addEventListener('submit', function (e) {
        e.preventDefault(); var email = sf.email.value; $('#se').textContent = '';
        post('/api/account/code', { email: email }).then(function (r) {
          sf.innerHTML = '<p>We sent a code to <b>' + esc(email) + '</b>.</p><label>6-digit code<input name="code" inputmode="numeric" autocomplete="one-time-code" required autofocus></label><button class="btn">Sign in</button><div class="form-err" id="se"></div>';
          sf.onsubmit = function (ev) { ev.preventDefault(); ev.stopImmediatePropagation(); post('/api/account/verify', { ticket: r.ticket, code: sf.code.value }).then(function () { location.href = new URLSearchParams(location.search).get('next') || '/account'; }).catch(function (er) { $('#se').textContent = er.message; }); };
        }).catch(function (er) { $('#se').textContent = er.message; });
      });
      return;
    }
    var c = a.customer, g = garage();
    ac.innerHTML = '<div class="acct-h"><h1 class="page-h">' + esc(c.company || c.name || 'Your account') + '</h1><button class="btn-ghost" id="lo">Sign out</button></div>' +
      (a.dealer ? '<p class="note ok">Dealer account · ' + esc(a.dealer.tier) + ' pricing' + (a.dealer.terms ? ' · Net ' + a.dealer.terms + ' terms' : '') + (a.dealer.taxExempt ? ' · tax-exempt' : '') + ' · <a href="/dealer">Open the dealer portal</a></p>' : c.dealer_status === 'pending' ? '<p class="note">Your dealer application is being reviewed.</p>' : '') +
      '<div class="acct-g"><section><h2>Orders</h2>' + (a.orders.length ? '<table class="otab"><tr><th>Order</th><th>Date</th><th>Status</th><th>Total</th></tr>' + a.orders.map(function (o) { return '<tr><td><a href="/account/orders/' + o.id + '">#' + o.id + '</a>' + (o.po ? '<small>PO ' + esc(o.po) + '</small>' : '') + '</td><td>' + new Date(o.created).toLocaleDateString() + '</td><td>' + esc(o.status) + (o.payment === 'terms' && !o.paid ? '<small class="warn">Invoice due ' + esc(o.due_date) + '</small>' : '') + '</td><td>' + money(o.total) + '</td></tr>'; }).join('') + '</table>' : '<p class="muted">No orders yet.</p>') + '</section>' +
      '<section><h2>My Garage</h2>' + (g.length ? '<ul class="glist">' + g.map(function (v) { return '<li><a href="' + esc(vSlugUrl(v)) + '">' + esc(vLabel(v)) + '</a>' + (v.active ? ' <small class="ok">current</small>' : '') + '</li>'; }).join('') + '</ul>' : '<p class="muted">Add your vehicle with the Year / Make / Model boxes at the top of any page.</p>') +
      '<h2>Details</h2><form class="stack" id="pf"><label>Name<input name="name" value="' + esc(c.name) + '"></label><label>Company<input name="company" value="' + esc(c.company) + '"></label><label>Phone<input name="phone" value="' + esc(c.phone) + '"></label><button class="btn-sm">Save</button></form>' +
      (c.addresses.length ? '<h2>Saved addresses</h2>' + c.addresses.map(function (x) { return '<p class="addr">' + esc([x.name, x.company, x.line1, x.line2, x.city + ', ' + x.state + ' ' + x.postal_code].filter(Boolean).join(' · ')) + '</p>'; }).join('') : '') + '</section></div>';
    $('#lo').onclick = function () { post('/api/account/logout').then(function () { location.href = '/'; }); };
    $('#pf').onsubmit = function (e) { e.preventDefault(); var f = e.target; post2('PUT', '/api/account', { name: f.name.value, company: f.company.value, phone: f.phone.value }).then(function () { toast('Saved'); }); };
  });
  function post2(m, url, body) { return fetch(url, { method: m, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(function (r) { return r.json(); }); }

  /* ---------- dealer portal ---------- */
  var da = $('#dealerAct');
  if (da) Promise.all([acctReady, fetch('/api/dealer/info').then(function (r) { return r.json(); })]).then(function (x) {
    var a = x[0], d = x[1];
    if (d.dealer) {
      da.innerHTML = '<div class="dl-portal"><h2>' + esc(d.company || 'Your dealer account') + '</h2><div class="kp"><div><b>' + esc(d.tier) + '</b><span>Pricing tier</span></div><div><b>' + (d.terms ? 'Net ' + d.terms : 'Card') + '</b><span>Payment</span></div><div><b>' + (d.taxExempt ? 'Exempt' : 'Taxable') + '</b><span>Sales tax</span></div><div><b>' + money(d.open.reduce(function (t, o) { return t + o.total; }, 0)) + '</b><span>Open invoices' + (d.creditLimit ? ' · limit ' + money(d.creditLimit) : '') + '</span></div></div>' +
        '<div class="dl-btns"><a class="btn" href="/quick-order">Quick order</a><a class="btn-ghost" href="/dealer/price-sheet.csv">Download price sheet (CSV)</a><a class="btn-ghost" href="/account">Order history &amp; reorder</a></div>' +
        (d.open.length ? '<h3>Open invoices</h3><table class="otab"><tr><th>Order</th><th>PO</th><th>Due</th><th>Amount</th></tr>' + d.open.map(function (o) { return '<tr><td><a href="/account/orders/' + o.id + '">#' + o.id + '</a></td><td>' + esc(o.po) + '</td><td>' + esc(o.due_date) + '</td><td>' + money(o.total) + '</td></tr>'; }).join('') + '</table>' : '') +
        '<h3>Product data feed</h3><p class="muted">Live prices, stock, weights, UPCs and images in JSON for your website or POS. Keep this link private.</p><input class="feed" readonly value="' + esc(d.feed) + '" onclick="this.select()">' +
        '<h3>Drop-ship &amp; PO numbers</h3><p class="muted">Add your PO and tick “Drop-ship to my customer” in the cart. We ship with a blind packing slip — no Ballistic prices.</p></div>';
      return;
    }
    if (!a.customer) { da.innerHTML = '<div class="dl-cta"><h2>Apply in two minutes</h2><p>Sign in with your business email first — no password, we email you a code.</p><a class="btn" href="/account?next=/dealer">Sign in to apply</a></div>'; return; }
    if (d.status === 'pending') { da.innerHTML = '<p class="note">Thanks — your application is being reviewed. We usually answer within 2 business days.</p>'; return; }
    da.innerHTML = '<form class="stack dl-form" id="apf"><h2>Dealer application</h2>' +
      '<div class="grid2f"><label>Business name<input name="company" required value="' + esc(a.customer.company || '') + '"></label><label>Contact name<input name="contact" required value="' + esc(a.customer.name || '') + '"></label></div>' +
      '<div class="grid2f"><label>Phone<input name="phone" required value="' + esc(a.customer.phone || '') + '"></label><label>Website or social page<input name="website"></label></div>' +
      '<label>Business address<textarea name="address" rows="2" required></textarea></label>' +
      '<div class="grid2f"><label>Type of business<select name="type"><option>Off-road shop / installer</option><option>Online retailer</option><option>Fabrication shop</option><option>Distributor</option><option>Race team</option><option>Other</option></select></label><label>Expected yearly purchases<select name="volume"><option>Under $5,000</option><option>$5,000–$25,000</option><option>$25,000–$100,000</option><option>Over $100,000</option></select></label></div>' +
      '<div class="grid2f"><label>Sales tax / reseller permit number<input name="taxId"></label><label>Permit state<input name="resaleState" maxlength="20"></label></div>' +
      '<label>Resale certificate (PDF or photo, optional)<input type="file" name="cert" accept=".pdf,image/*"></label>' +
      '<label>Anything else? Brands you carry, what you build<textarea name="message" rows="3"></textarea></label><button class="btn">Send application</button><div class="form-err" id="ape"></div></form>';
    $('#apf').addEventListener('submit', function (e) {
      e.preventDefault(); var f = e.target, b = {}; ['company', 'contact', 'phone', 'website', 'address', 'type', 'volume', 'taxId', 'resaleState', 'message'].forEach(function (k) { b[k] = f[k].value; });
      var file = f.cert.files[0], go = function () { post('/api/dealer/apply', b).then(function () { da.innerHTML = '<p class="note ok">Application sent. We’ll email you when your dealer pricing is on.</p>'; }).catch(function (er) { $('#ape').textContent = er.message; }); };
      if (file) { if (file.size > 6e6) { $('#ape').textContent = 'That file is over 6 MB.'; return; } var rd = new FileReader(); rd.onload = function () { b.certName = file.name; b.certData = rd.result; go(); }; rd.readAsDataURL(file); } else go();
    });
  });

  /* ---------- built together (product page) ---------- */
  var fb = $('#fbtAdd');
  if (fb) {
    var fbs = $$('[data-fbt]');
    var fbtTotal = function () { $('#fbtTotal').textContent = money(fbs.filter(function (c) { return c.checked; }).reduce(function (t, c) { return t + +c.dataset.price; }, 0)); };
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
        if (m) { found[v.toLowerCase()] = m; d.dataset.ok = '1'; info.innerHTML = esc(m.name) + ' · <b>' + money(m.price) + '</b>' + (m.stock <= 0 ? ' · <span class="bad">out of stock</span>' : ''); }
        else { d.dataset.ok = ''; info.textContent = list.length ? 'Pick a part number from the list' : 'No part with that number'; }
        total();
      });
    }
    function total() { var t = 0; $$('.qo-row', rows).forEach(function (d) { var m = found[$('.qo-sku', d).value.trim().toLowerCase()]; if (d.dataset.ok && m) t += m.price * (parseInt($('.qo-q', d).value, 10) || 0); }); $('#qoTotal').textContent = t ? 'Total ' + money(t) : ''; }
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

  /* ---------- start ---------- */
  if (load().length) price().then(renderAll).catch(function () { });
})();
