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
      (c.checkoutOn ? '<a class="btn" href="/checkout" id="goCheckout">Check out securely</a>' : '<p class="note">Online checkout opens soon. Call <a href="tel:5208884441">(520) 888-4441</a> to order.</p>') +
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
  document.addEventListener('change', function (e) {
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
      } else if (P.options.length) {
        $('#pStock').innerHTML = ''; btn.disabled = false; btn.textContent = 'Add to cart';
      }
      return { v: v, mods: mv.mods };
    }
    form.addEventListener('change', update);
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
          return post('/api/checkout', { lines: load(), pickup: pickup }).then(function (r) { return r.clientSecret; })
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

  /* ---------- my rig (axle/platform) ---------- */
  function rigShow() {
    var r; try { r = JSON.parse(localStorage.getItem('bf_rig')); } catch (e) { }
    var pill = $('#rigPill'); if (!pill) return;
    if (!r) { pill.hidden = true; return; }
    pill.hidden = false; pill.href = r.url; pill.innerHTML = 'My rig: <b>' + esc(r.name) + '</b> <span data-rigclear aria-label="Clear">×</span>';
  }
  document.addEventListener('click', function (e) {
    var c = e.target.closest('[data-rigclear]');
    if (c) { e.preventDefault(); localStorage.removeItem('bf_rig'); document.cookie = 'bf_rig=; path=/; max-age=0'; rigShow(); return; }
    var a = e.target.closest('[data-rig]');
    if (a) { try { localStorage.setItem('bf_rig', JSON.stringify({ id: +a.dataset.rig, name: a.dataset.rigName, url: a.getAttribute('href') })); } catch (er) { } document.cookie = 'bf_rig=' + a.dataset.rig + '; path=/; max-age=31536000; samesite=lax'; }
  });
  rigShow();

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
