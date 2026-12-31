/* Click heat map recorder (Ballistic HQ → Fab site and Mfg site → Heat map), the ADS website's own recorder carried over Dec 31 2026.
   Each click is saved as the exact button, link or part of the page that was clicked: where that element sits in the
   page's structure, plus where inside it the click landed. It is never saved as a spot on the screen, so a click on the
   header stays on the header whatever the screen size, however far the page was scrolled, and after the layout changes.
   Only real clicks and taps count (a swipe to scroll is not a click). No typing, no page text, no field values, no IP.
   One small note per page view to our own server. Off inside HQ's look at a page (?hm=1), the admin, accounts, order pages and checkout.
   HQ draws the map with the same rules (BHM in its website-ui.js): change them in both places or not at all. */
(function () {
  'use strict';
  var ACT = 'a[href],button,input,select,textarea,summary,label,[role="button"],[data-hm],[onclick]';
  function tagOf(el) { return String((el && (el.localName || el.nodeName)) || '').toLowerCase(); }
  function styleOf(el) { try { return el.ownerDocument.defaultView.getComputedStyle(el); } catch (e) { return null; } }
  // Where the element sits: from the nearest part of the page with its own id, then tag:nth-of-type steps down to it.
  function sel(el) {
    var parts = [], doc = el.ownerDocument;
    for (var n = el, d = 0; n && n.nodeType === 1 && d < 40; n = n.parentElement, d++) {
      var t = tagOf(n);
      if (t === 'body') { parts.unshift('body'); return parts.join(' > '); }
      if (!/^[a-z][a-z0-9-]{0,30}$/.test(t) || t === 'html') return '';
      var id = n.getAttribute('id');
      if (id && /^[A-Za-z][\w-]{0,60}$/.test(id)) { var same = 0; try { same = doc.querySelectorAll('#' + id).length; } catch (e) { } if (same === 1) { parts.unshift('#' + id); return parts.join(' > '); } }
      var i = 1, s = n; while ((s = s.previousElementSibling)) if (tagOf(s) === t) i++;
      parts.unshift(t + ':nth-of-type(' + i + ')');
    }
    return '';
  }
  // What kind of element it is, from its structure only (tag, type, name, first class). Used to check the map found the same thing.
  function fp(el) {
    var a = [tagOf(el)], ty = el.getAttribute('type'), nm = el.getAttribute('name'), c = String(el.getAttribute('class') || '').replace(/^\s+/, '').split(/\s+/)[0];
    if (ty) a.push('t=' + ty); if (nm) a.push('n=' + nm); if (c) a.push('c=' + c);
    return a.join('|').replace(/[^\w|=.-]/g, '').slice(0, 80);
  }
  // Where a link goes: the page path on our own site (no search words, no ?query), "ext:host" for another site, "tel:" / "mailto:" with no number or address.
  function link(el) {
    try {
      var base = el.ownerDocument.location, u = new URL(el.getAttribute('href'), base.href);
      if (!/^https?:$/.test(u.protocol)) return u.protocol.replace(/[^a-z:]/g, '').slice(0, 12);
      return (u.origin === base.origin ? u.pathname : 'ext:' + u.hostname).slice(0, 200);
    } catch (e) { return ''; }
  }
  // Which part of the page: o = pop-up, slide-out menu or bar that floats over the page, h = header, n = menu, f = footer, m = the page itself.
  function zone(el) {
    for (var n = el; n && n.nodeType === 1; n = n.parentElement) {
      var t = tagOf(n), cs = styleOf(n);
      if (t === 'dialog' || n.getAttribute('role') === 'dialog' || n.getAttribute('aria-modal') === 'true' || (cs && cs.position === 'fixed')) return 'o';
      if (t === 'header') return 'h'; if (t === 'nav') return 'n'; if (t === 'footer') return 'f';
    }
    return 'm';
  }
  // The thing a click counts for: the button, link or field it was on, otherwise the part of the page that was pressed.
  function target(t) {
    if (!t || t.nodeType !== 1) return null;
    if (tagOf(t) === 'html') t = t.ownerDocument.body;
    var act = t.closest ? t.closest(ACT) : null, el = act || (t.closest && t.closest('svg')) || t, tg = act ? tagOf(act) : '';
    return { el: el, k: !act ? 'x' : tg === 'a' ? 'a' : /^(input|select|textarea|label)$/.test(tg) ? 'f' : 'b' };
  }
  window.BHM = { sel: sel, fp: fp, link: link, zone: zone, target: target, tagOf: tagOf, styleOf: styleOf };

  if (/[?&]hm=1/.test(location.search) || /^\/(admin|account|checkout|order-status|dealer)(\/|$)/.test(location.pathname)) return;
  var C = [], sentN = 0, sentS = -1, maxY = 0, lastField = 0;
  var pv = Math.random().toString(36).slice(2, 12) + Date.now().toString(36).slice(-4);
  function pct(v) { return Math.max(0, Math.min(100, Math.round(v * 100))); }
  function size() { var d = document.documentElement; return { w: Math.max(1, d.clientWidth), h: Math.max(1, d.scrollHeight) }; }
  document.addEventListener('click', function (e) {
    try {
      if (C.length >= 60 || e.isTrusted === false) return;
      var T = target(e.target); if (!T) return;
      // pressing a field's label also "clicks" the field itself a moment later: count the press once
      if (T.k === 'f') { if (e.timeStamp - lastField < 60) return; lastField = e.timeStamp; }
      var s = sel(T.el); if (!s) return;
      var r = T.el.getBoundingClientRect(), key = !e.clientX && !e.clientY; // keyboard "clicks" have no place: use the middle
      C.push({ k: T.k, s: s, h: T.k === 'a' ? link(T.el) : '', g: fp(T.el), z: zone(T.el),
        x: key || !r.width ? 50 : pct((e.clientX - r.left) / r.width), y: key || !r.height ? 50 : pct((e.clientY - r.top) / r.height) });
    } catch (err) { }
  }, { passive: true, capture: true });
  function sc() { var D = size(), y = (window.scrollY + window.innerHeight) / D.h; if (y > maxY) maxY = y; }
  window.addEventListener('scroll', sc, { passive: true }); sc();
  // Sent when the page is left or hidden. If the visitor comes back to the tab and clicks more, only the new clicks go in a second note.
  function send() {
    sc(); var s = Math.min(1000, Math.round(maxY * 1000)), c = C.slice(sentN);
    if (sentS >= 0 && !c.length && s <= sentS) return;
    sentN = C.length; sentS = Math.max(sentS, s);
    try { fetch('/api/e', { method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
      body: JSON.stringify({ kind: 'hm', v: 2, pv: pv, path: location.pathname, dev: size().w < 768 ? 'm' : 'd', c: c, s: s }) }); } catch (e) { }
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') send(); });
  window.addEventListener('pagehide', send);
})();
