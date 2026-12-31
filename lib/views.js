// Server-rendered storefront pages. Fast first paint, real HTML for Google, small JS on top (public/store.js).
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const money = n => '$' + (+n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const strip = h => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const clean = h => String(h || '').replace(/<script[\s\S]*?<\/script>/gi, '').replace(/\son\w+=("[^"]*"|'[^']*')/gi, '');
const jsonSafe = o => JSON.stringify(o).replace(/</g, '\\u003c');

const ICON = {
  user: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>',
  garage: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21V9l9-6 9 6v12"/><path d="M7 21v-6h10v6M7 18h10"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7"/></svg>',
  search: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  cart: '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4h2.2l2.3 11.2a1.5 1.5 0 0 0 1.5 1.2h8.6a1.5 1.5 0 0 0 1.5-1.1L21 8H6.1"/><circle cx="9.5" cy="20" r="1.3"/><circle cx="17.5" cy="20" r="1.3"/></svg>',
  menu: '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
  phone: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A17 17 0 0 1 3 5a2 2 0 0 1 2-2"/></svg>',
  pin: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg>',
  truck: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 6h12v10H2zM14 9h4l3 3.5V16h-7"/><circle cx="6" cy="17.5" r="1.8"/><circle cx="17.5" cy="17.5" r="1.8"/></svg>',
  tool: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.2L3 17.8 6.2 21l6.3-6.3a4 4 0 0 0 5.2-5.4l-2.6 2.6-2.7-.6-.6-2.7z"/></svg>',
  shield: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4 6v6c0 4.5 3.4 8.3 8 9 4.6-.7 8-4.5 8-9V6z"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg>',
  x: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  chev: '<svg class="chev" viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m2.5 4.5 3.5 3.5 3.5-3.5"/></svg>',
  go: '<svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m4.5 2.5 3.5 3.5-3.5 3.5"/></svg>',
  bookmark: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4h12v17l-6-4.5L6 21z"/></svg>',
  star: '<svg viewBox="0 0 20 20" width="15" height="15"><path fill="currentColor" d="m10 1.5 2.6 5.5 6 .7-4.4 4.1 1.1 6L10 14.9l-5.3 2.9 1.1-6L1.4 7.7l6-.7z"/></svg>'
};

export function views({ st, nav, pages, brands, axles = () => [], more = () => [], axleSvg = () => '', news = () => false }) {
  // st = store settings, nav = category tree, pages = footer pages, brands = brand list
  const S = st();
  function header(q = '', at = '') {
    const tree = nav(), S = st(), ax = axles(), extra = more();
    const tel = esc(S.phone.replace(/[^\d+]/g, ''));
    const megaCat = c => `<li class="nav-i${c.children.length ? ' has' : ''}"><a href="${esc(c.url)}">${esc(c.name)}${c.children.length ? ICON.chev : ''}</a>${c.children.length ? `<div class="mega"><div class="mega-in">
      <a class="mega-all" href="${esc(c.url)}">All ${esc(c.name)}</a>
      <div class="mega-cols">${c.children.map(k => `<div class="mega-col"><a class="mega-h" href="${esc(k.url)}">${esc(k.name)}</a>${k.children.slice(0, 8).map(g => `<a href="${esc(g.url)}">${esc(g.name)}</a>`).join('')}${k.children.length > 8 ? `<a class="more" href="${esc(k.url)}">More in ${esc(k.name)}</a>` : ''}</div>`).join('')}</div></div></div>` : ''}</li>`;
    const megaAxle = ax.length ? `<li class="nav-i has${at === 'axle' ? ' on' : ''}"><a href="/axle-builder/">Shop by axle${ICON.chev}</a><div class="mega"><div class="mega-in">
      <a class="mega-all" href="/axle-builder/">Open the axle builder</a>
      <div class="mega-ax">${ax.map(a => `<a href="${esc(a.url)}"><b>${esc(a.name)}</b><small>${a.count} part${a.count === 1 ? '' : 's'}</small></a>`).join('')}</div></div></div></li>` : '';
    const megaMore = extra.length ? `<li class="nav-i has"><a href="/more-parts/">More parts${ICON.chev}</a><div class="mega"><div class="mega-in">
      <a class="mega-all" href="/brands/">All brands</a>
      <div class="mega-cols">${extra.map(g => `<div class="mega-col"><span class="mega-h">${esc(g.name)}</span>${g.items.map(c => `<a href="${esc(c.url)}">${esc(c.name)}</a>`).join('')}</div>`).join('')}</div></div></div></li>` : '';
    return `<div class="strip"><div class="wrap strip-in"><span>${esc(S.announcement || '')}</span><span class="only-d"><a href="/dealer">Dealers</a> · <a href="/order-status">Order status</a> · Call <a href="tel:${tel}">${esc(S.phone)}</a>${S.hours ? ` · ${esc(S.hours)}` : ''}</span></div></div>
<header class="top">
  <div class="top-in wrap">
    <button class="icon-btn only-m" id="menuBtn" aria-label="Open menu">${ICON.menu}</button>
    <a class="logo" href="/" aria-label="${esc(S.name)} home">${S.logo ? `<img src="${esc(S.logo)}" alt="${esc(S.name)}" width="198" height="52">` : `<span class="wordmark">BALLISTIC<small>FABRICATION</small></span>`}</a>
    <form class="search" action="/search" method="get" role="search">
      <span class="search-i">${ICON.search}</span>
      <input name="q" id="q" value="${esc(q)}" placeholder="Search parts or SKU" autocomplete="off" aria-label="Search products">
      <button aria-label="Search">${ICON.search}</button>
      <div class="suggest" id="suggest" hidden></div>
    </form>
    <a class="tool only-d" href="#ymm" data-garage-open>${ICON.garage}<span>Garage</span></a>
    <a class="tool acct-btn" href="/account" id="acctBtn" aria-label="Your account">${ICON.user}<span class="only-d" id="acctLabel">Sign in</span></a>
    <a class="tool cart-btn" href="/cart" id="cartBtn" aria-label="Cart">${ICON.cart}<span class="only-d">Cart</span><span class="count" id="cartCount" hidden>0</span></a>
  </div>
  <nav class="nav" id="nav" aria-label="Shop by category"><div class="wrap"><ul class="nav-l">${megaAxle}${tree.map(megaCat).join('')}${megaMore || '<li class="nav-i"><a href="/brands/">Brands</a></li>'}${S.hasKits ? '<li class="nav-i"><a href="/builds/">Build kits</a></li>' : ''}${S.hasDeals ? '<li class="nav-i"><a class="deals" href="/deals/">Deals</a></li>' : ''}</ul></div></nav>
</header>
<div class="ymm" id="ymm"><div class="wrap ymm-in">
  <span class="ymm-l">My rig</span>
  <form class="ymm-f" id="ymmForm" action="/vehicle/" method="get" aria-label="Shop by vehicle">
    <select name="year" aria-label="Year"><option value="">Year</option></select><select name="make" aria-label="Make" disabled><option value="">Make</option></select><select name="model" aria-label="Model" disabled><option value="">Model</option></select><select name="submodel" aria-label="Sub model" disabled><option value="">Sub model (optional)</option></select>
    <button class="btn-sm ymm-go">Shop parts</button>
  </form>
  <button type="button" class="garage-btn" id="garageBtn" aria-expanded="false">${ICON.garage}<span id="garageLabel">My Garage</span><small id="garageCount" hidden></small></button>
  <div class="garage-p" id="garagePanel" hidden></div>
</div></div>`;
  }

  function footer() {
    const S = st(), pg = pages();
    return `<footer class="foot">
  <div class="wrap foot-grid">
    <div class="foot-about">
      <a class="foot-logo" href="/"><img src="${esc(S.logo || '/s/logo-96.png')}" alt="${esc(S.name)}" width="214" height="56" loading="lazy"></a>
      <p>${esc(S.footerText || 'Forged joints, steering, axle and suspension parts — designed and machined in our 9,000 sq ft shop in Tucson, Arizona since 2005.')}</p>
      <p class="foot-c">${ICON.pin}<span>${esc(S.address)}</span></p>
      <p class="foot-c">${ICON.phone}<a href="tel:${esc(S.phone.replace(/[^\d+]/g, ''))}">${esc(S.phone)}</a></p>
      ${S.hours ? `<p class="foot-c muted">${esc(S.hours)}</p>` : ''}
    </div>
    <div><h4>Shop</h4>${nav().map(c => `<a href="${esc(c.url)}">${esc(c.name)}</a>`).join('')}<a href="/brands/">All brands</a></div>
    <div><h4>Help</h4><a href="/order-status">Order status</a><a href="/contact">Contact us</a>${news() ? '<a href="/blog/">News</a>' : ''}${pg.map(p => `<a href="${esc(p.url)}">${esc(p.name)}</a>`).join('')}</div>
    <div class="foot-news"><h4>New parts, first</h4><p>Product drops and shop news. About one email a month.</p>
      <form class="news" id="newsForm"><input type="email" name="email" required placeholder="you@email.com" aria-label="Email address"><button>Sign up</button></form>
      <div class="social">${['facebook', 'instagram', 'youtube'].filter(k => S.social?.[k]).map(k => `<a href="${esc(S.social[k])}" rel="noopener" target="_blank">${k[0].toUpperCase() + k.slice(1)}</a>`).join('')}</div>
    </div>
  </div>
  <div class="wrap foot-b"><span>© ${new Date().getFullYear()} ${esc(S.legalName || 'Ballistic Fabrication')} · Tucson, Arizona</span>${S.payWith?.length ? `<span>Secure checkout: ${esc(S.payWith.join(', '))}</span>` : ''}</div>
</footer>
<div class="drawer" id="drawer" aria-hidden="true"><div class="drawer-bg" data-close></div><aside class="drawer-p" role="dialog" aria-label="Your cart"><div class="drawer-h"><b>Your cart</b><button class="icon-btn" data-close aria-label="Close cart">${ICON.x}</button></div><div class="drawer-b" id="drawerBody"></div></aside></div>
<div class="mnav" id="mnav" aria-hidden="true"><div class="drawer-bg" data-close></div><aside class="mnav-p"><div class="drawer-h"><b>Shop</b><button class="icon-btn" data-close aria-label="Close menu">${ICON.x}</button></div><div class="mnav-b">${axles().length ? `<details open><summary><a href="/axle-builder/">Shop by axle</a></summary>${axles().map(a => `<a href="${esc(a.url)}">${esc(a.name)}</a>`).join('')}</details>` : ''}${nav().map(c => `<details><summary><a href="${esc(c.url)}">${esc(c.name)}</a></summary>${c.children.map(k => `<a href="${esc(k.url)}">${esc(k.name)}</a>`).join('')}</details>`).join('')}${more().map(g => `<details><summary><span>${esc(g.name)}</span></summary>${g.items.map(c => `<a href="${esc(c.url)}">${esc(c.name)}</a>`).join('')}</details>`).join('')}<a class="mnav-x" href="/brands/">Brands</a><a class="mnav-x" href="/dealer">Dealers</a>${S.hasKits ? '<a class="mnav-x" href="/builds/">Build kits</a>' : ''}${S.hasDeals ? '<a class="mnav-x" href="/deals/">Deals</a>' : ''}<a class="mnav-x" href="/quick-order">Quick order by part number</a><a class="mnav-x" href="/order-status">Order status</a><a class="mnav-x" href="/contact">Contact</a><a class="mnav-x" href="tel:${esc(S.phone.replace(/[^\d+]/g, ''))}">Call ${esc(S.phone)}</a></div></aside></div>`;
  }

  function layout({ title, desc = '', canonical = '', body, q = '', jsonld = null, og = {}, noindex = false, cls = '', at = '' }) {
    const S = st();
    const full = title ? `${title} | ${S.name}` : `${S.name} — ${S.tagline || 'Off-road suspension, steering & axle parts'}`;
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(full)}</title>${desc ? `<meta name="description" content="${esc(strip(desc).slice(0, 300))}">` : ''}
${canonical ? `<link rel="canonical" href="${esc(S.publicUrl + canonical)}">` : ''}${noindex ? '<meta name="robots" content="noindex">' : ''}
<meta property="og:site_name" content="${esc(S.name)}"><meta property="og:title" content="${esc(title || S.name)}"><meta property="og:type" content="${og.type || 'website'}">
${og.image ? `<meta property="og:image" content="${esc(/^http/.test(og.image) ? og.image : S.publicUrl + og.image)}">` : ''}${canonical ? `<meta property="og:url" content="${esc(S.publicUrl + canonical)}">` : ''}
<meta name="theme-color" content="#222021"><link rel="icon" href="${esc(S.favicon || '/favicon.png')}"><link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="preload" href="/s/fonts/archivo-wdth.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/s/fonts/archivo-wdth-italic.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/s/store.css?v=${S.assetV}"><link rel="stylesheet" href="/s/bf2.css?v=${S.assetV}">
${jsonld ? `<script type="application/ld+json">${jsonSafe(jsonld)}</script>` : ''}
${S.headHtml || ''}
</head><body class="bf2 ${cls}">
<a class="skip" href="#main">Skip to content</a>
${header(q, at)}
<main id="main">${body}</main>
${footer()}
<script src="/s/store.js?v=${S.assetV}" defer></script>${S.counting ? `
<script src="/s/hm.js?v=${S.assetV}" defer></script>` : ''}
${S.chatWidget ? `<script src="${esc(S.chatWidget)}" async></script>` : ''}
</body></html>`;
  }

  // ---------- pieces ----------
  function priceHtml(s) {
    if (!s) return '';
    const rng = s.max > s.min;
    return `<span class="price">${rng ? `<span class="pfrom">From</span>${money(s.min)}<span class="dash">–</span><span class="pmax">${money(s.max)}</span>` : money(s.min)}</span>${s.was && !rng ? `<s class="was">${money(s.was)}</s>` : ''}`;
  }
  const stars = (avg, n, cls = '') => `<span class="rate ${cls}" aria-label="Rated ${avg} out of 5 from ${n} review${n === 1 ? '' : 's'}"><span class="stars">${ICON.star.repeat(Math.round(avg))}</span><small>${n}</small></span>`;
  function card(s) {
    return `<article class="card" data-pid="${s.id}">
  <a class="card-img" href="${esc(s.url)}">${s.img ? `<img src="${esc(s.img)}" alt="${esc(s.name)}" loading="lazy" width="400" height="400">` : '<span class="noimg">No photo yet</span>'}${s.was && s.max === s.min ? '<span class="tag sale">Sale</span>' : ''}${s.fits ? `<span class="tag fits">Fits ${esc(s.fits)}</span>` : ''}</a>
  <button class="wish" type="button" data-wish="${s.id}" aria-label="Save ${esc(s.name)}" title="Save for later">♥</button>
  <label class="cmp-c" title="Compare"><input type="checkbox" data-cmp="${s.id}" aria-label="Compare ${esc(s.name)}"><span>Compare</span></label>
  <div class="card-b">
    ${s.brand ? `<div class="card-brand">${esc(s.brand)}</div>` : ''}
    <a class="card-n" href="${esc(s.url)}">${esc(s.name)}</a>
    <div class="card-sku">${s.sku ? 'SKU ' + esc(s.sku) : ''}${s.rating ? stars(s.rating.avg, s.rating.n) : ''}</div>
    ${s.low ? `<div class="card-low">Only ${s.low} left</div>` : s.bulk ? '<div class="card-bulk">Quantity discounts</div>' : ''}
    <div class="card-st">${s.inStock ? '<span class="ok">In stock</span>' : `<span class="warn">${s.mto ? 'Built to order' : 'Ships when restocked'}</span>`}</div><div class="card-f">${priceHtml(s)}${true ? (s.hasOptions ? `<a class="btn-sm" href="${esc(s.url)}">Choose</a>` : `<button class="btn-sm" data-quick="${s.id}">Add</button>`) : ''}</div>
  </div>
</article>`;
  }
  const grid = list => list.length ? `<div class="grid">${list.map(card).join('')}</div>` : '';
  const crumbs = list => `<nav class="crumbs wrap" aria-label="Breadcrumb"><a href="/">Home</a>${list.map(c => c.url ? `<span>/</span><a href="${esc(c.url)}">${esc(c.name)}</a>` : `<span>/</span><b>${esc(c.name)}</b>`).join('')}</nav>`;
  const crumbLd = list => ({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ name: 'Home', url: '/' }, ...list].map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: c.url ? st().publicUrl + c.url : undefined })) });

  // ---------- pages ----------
  function home({ featured, newest, best, platforms, tiles, brandList, reviews, kits = [] }) {
    const S = st();
    const tabs = [['Featured', featured], ['Best sellers', best], ['New', newest]].filter(t => t[1].length), ax = axles();
    const body = `
<section class="hero">
  <div class="wrap hero-in">
    <div class="hero-t">
      <p class="label red">Est. 2005 · Tucson, Arizona</p>
      <h1 class="shout">${esc(S.heroTitle || 'Start with your axle.')}</h1>
      <p>${esc(S.heroText || 'Joints, steering, trusses and brackets, cut, machined and welded in our own shop. Pick your axle or your truck and see the parts that go on it.')}</p>
      <div class="hero-cta">${ax.length ? `<a class="btn" href="/axle-builder/">Open the axle builder</a>` : ''}<a class="btn btn-line" href="#shop">Shop all parts</a></div>
      <form class="hero-s" action="/search" role="search"><input name="q" placeholder="Part number or what you’re building" aria-label="Search products"><button class="btn">Find parts</button></form>
      <div class="hero-pop">${(S.popular || ['Ballistic Joint', 'High steer', 'Diff cover', 'Truss', 'Rod ends']).map(t => `<a href="/search?q=${encodeURIComponent(t)}">${esc(t)}</a>`).join('')}</div>
    </div>
    <div class="hero-r">
    ${ax.length ? `<div class="pick" aria-label="Shop by axle or platform">
      <div class="pick-h"><span class="shout">Shop by axle</span><a href="/axle-builder/">Axle builder</a></div>
      <a class="pick-art" href="/axle-builder/" aria-hidden="true" tabindex="-1">${axleSvg('front')}</a>
      <div class="pick-g">${ax.map(a => `<a href="${esc(a.url)}" data-rig="${a.id}" data-rig-name="${esc(a.name)}"><b>${esc(a.name)}</b><span>${a.count} part${a.count === 1 ? '' : 's'}</span>${ICON.go}</a>`).join('')}</div>
    </div>` : ''}
    <form class="ymm-f hero-ymm" action="/vehicle/" method="get" aria-label="Shop by vehicle">
      <b class="shout">Shop by vehicle</b>
      <select name="year" aria-label="Year"><option value="">Year</option></select><select name="make" aria-label="Make" disabled><option value="">Make</option></select><select name="model" aria-label="Model" disabled><option value="">Model</option></select><select name="submodel" aria-label="Sub model" disabled><option value="">Sub model (optional)</option></select>
      <button class="btn">Shop parts that fit</button>
    </form>
    </div>
  </div>
</section>
<section class="proof"><div class="wrap proof-in">
  <div>${ICON.tool}<p><b>Made in Tucson</b>Most parts are cut, machined and welded in our own shop.</p></div>
  <div>${ICON.truck}<p><b>${esc(S.shipLine || 'In stock, ready to ship')}</b>${esc(S.shipSub || 'Orders placed by 2 PM Arizona time usually ship same day.')}</p></div>
  <div>${ICON.shield}<p><b>Rebuildable by design</b>Ballistic Joints take rebuild kits instead of a whole new joint.</p></div>
</div></section>
${tiles.length ? `<section class="wrap sec" id="shop"><div class="sec-h"><h2>Shop by category</h2></div><div class="tiles">${tiles.map(c => `<a class="tile" href="${esc(c.url)}">${c.img ? `<img src="${esc(c.img)}" alt="" loading="lazy">` : ''}<span>${esc(c.name)}</span><small>${c.count} part${c.count === 1 ? '' : 's'}</small></a>`).join('')}</div></section>` : ''}
${kits.length ? `<section class="wrap sec"><div class="sec-h"><h2>Start a build</h2><a href="/builds/">All build kits</a></div><div class="kits">${kits.slice(0, 4).map(k => kitCard(k)).join('')}</div></section>` : ''}
${tabs.length ? `<section class="wrap sec"><div class="sec-h tabs" role="tablist">${tabs.map((t, i) => `<button role="tab" class="tab${i ? '' : ' on'}" data-tab="${i}" aria-selected="${!i}">${t[0]}</button>`).join('')}</div>
${tabs.map((t, i) => `<div class="tabp" data-panel="${i}"${i ? ' hidden' : ''}>${grid(t[1])}</div>`).join('')}</section>` : ''}
${S.promo?.title ? `<section class="promo"><div class="wrap promo-in"><div><h2>${esc(S.promo.title)}</h2><p>${esc(S.promo.text || '')}</p></div>${S.promo.url ? `<a class="btn btn-light" href="${esc(S.promo.url)}">${esc(S.promo.button || 'Shop now')}</a>` : ''}</div></section>` : ''}
${reviews.length ? `<section class="wrap sec"><div class="sec-h"><h2>From the trail</h2></div><div class="quotes">${reviews.map(r => `<figure><div class="stars" aria-label="${r.rating} out of 5">${ICON.star.repeat(r.rating)}</div><blockquote>${esc(strip(r.text).slice(0, 220))}</blockquote><figcaption>${esc(r.name)} · <a href="${esc(r.url)}">${esc(r.product)}</a></figcaption></figure>`).join('')}</div></section>` : ''}
${brandList.length ? `<section class="wrap sec brands-strip"><div class="sec-h"><h2>Brands we carry</h2><a href="/brands/">See all</a></div><div class="bstrip">${brandList.map(b => `<a href="${esc(b.url)}">${b.image_url ? `<img src="${esc(b.image_url)}" alt="${esc(b.name)}" loading="lazy">` : esc(b.name)}</a>`).join('')}</div></section>` : ''}
<section class="visit"><div class="wrap visit-in"><div><h2>Come by the shop</h2><p>Order online and pick up free at our Tucson shop, or call to talk through your build with someone who’s done it.</p></div>
<div class="visit-c"><p>${ICON.pin}${esc(S.address)}</p><p>${ICON.phone}<a href="tel:${esc(S.phone.replace(/[^\d+]/g, ''))}">${esc(S.phone)}</a></p>${S.hours ? `<p class="muted">${esc(S.hours)}</p>` : ''}</div></div></section>`;
    return layout({ title: '', desc: S.metaDesc || 'Ballistic Fabrication makes forged suspension joints, steering kits, axle trusses, brackets and off-road fabrication parts in Tucson, AZ.', canonical: '/', body, cls: 'home',
      jsonld: { '@context': 'https://schema.org', '@type': 'Organization', name: S.name, url: S.publicUrl, telephone: S.phone, logo: S.logo ? S.publicUrl + S.logo : undefined,
        address: { '@type': 'PostalAddress', streetAddress: '2010 W. McMillan St', addressLocality: 'Tucson', addressRegion: 'AZ', postalCode: '85705', addressCountry: 'US' } } });
  }

  function listing({ kind, title, desc, url, trail, subs = [], items, total, page, per, f, facets, canonical, image, head = '' }) {
    const pages = Math.max(1, Math.ceil(total / per));
    const qs = o => { const p = new URLSearchParams(); for (const [k, v] of Object.entries({ ...f, ...o })) if (v !== '' && v != null && v !== false && !(k === 'page' && v === 1)) p.set(k, v); const s = p.toString(); return s ? '?' + s : ''; };
    const sorts = [['featured', 'Featured'], ['best', 'Best selling'], ['new', 'Newest'], ['price-asc', 'Price: low to high'], ['price-desc', 'Price: high to low'], ['name', 'Name A–Z']];
    const active = [f.brand && facets.brands.find(b => String(b.id) === String(f.brand)) && { label: facets.brands.find(b => String(b.id) === String(f.brand)).name, clear: qs({ brand: '', page: 1 }) },
      f.stock && { label: 'In stock', clear: qs({ stock: '', page: 1 }) }, (f.min || f.max) && { label: `${f.min ? money(f.min) : '$0'} – ${f.max ? money(f.max) : 'any'}`, clear: qs({ min: '', max: '', page: 1 }) }].filter(Boolean);
    const body = `${crumbs(trail)}
<div class="wrap list-h">${head || `<h1>${esc(title)}</h1>${desc && strip(desc) ? `<div class="list-d rich">${clean(desc)}</div>` : ''}`}</div>
${subs.length ? `<div class="wrap chips">${subs.map(s => `<a href="${esc(s.url)}">${esc(s.name)}<small>${s.count}</small></a>`).join('')}</div>` : ''}
<div class="wrap list">
  <aside class="filters" id="filters"><form method="get" id="filterForm">
    <div class="f-h"><b>Filter</b><button type="button" class="icon-btn only-m" data-close-filters aria-label="Close filters">${ICON.x}</button></div>
    <input type="hidden" name="sort" value="${esc(f.sort)}">${f.q ? `<input type="hidden" name="q" value="${esc(f.q)}">` : ''}${f.type ? `<input type="hidden" name="type" value="${esc(f.type)}">` : ''}
    <label class="chk"><input type="checkbox" name="stock" value="1"${f.stock ? ' checked' : ''} data-auto> In stock only</label>
    ${facets.brands.length > 1 && kind !== 'brand' ? `<fieldset><legend>Brand</legend>${facets.brands.map(b => `<label class="chk"><input type="radio" name="brand" value="${b.id}"${String(f.brand) === String(b.id) ? ' checked' : ''} data-auto> ${esc(b.name)} <small>${b.n}</small></label>`).join('')}${f.brand ? `<a class="clear" href="${qs({ brand: '', page: 1 })}">Any brand</a>` : ''}</fieldset>` : ''}
    <fieldset><legend>Price</legend><div class="price-in"><input name="min" inputmode="decimal" placeholder="Min" value="${esc(f.min || '')}" aria-label="Minimum price"><span>to</span><input name="max" inputmode="decimal" placeholder="Max" value="${esc(f.max || '')}" aria-label="Maximum price"></div><button class="btn-sm">Apply</button></fieldset>
  </form></aside>
  <section class="results">
    <div class="bar"><span class="muted">${total} ${total === 1 ? 'part' : 'parts'}</span>
      <button class="btn-ghost only-m" id="openFilters" type="button">Filter${active.length ? ` (${active.length})` : ''}</button>
      <label class="sort">Sort <select id="sortSel">${sorts.map(([v, l]) => `<option value="${v}"${f.sort === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label></div>
    ${active.length ? `<div class="active">${active.map(a => `<a href="${a.clear}">${esc(a.label)} ${ICON.x}</a>`).join('')}</div>` : ''}
    ${items.length ? grid(items) : `<div class="empty"><h2>Nothing matches those filters</h2><p>Try removing a filter${f.q ? ' or searching for a part number' : ''}, or call us at <a href="tel:${esc(st().phone.replace(/[^\d+]/g, ''))}">${esc(st().phone)}</a> — if we don’t list it, we may be able to make it.</p>${active.length ? `<a class="btn" href="${esc(url)}${f.q ? '?q=' + encodeURIComponent(f.q) : ''}">Clear filters</a>` : ''}</div>`}
    ${pages > 1 ? `<nav class="pager" aria-label="Pages">${page > 1 ? `<a href="${qs({ page: page - 1 })}" rel="prev">Previous</a>` : ''}${Array.from({ length: pages }, (_, i) => i + 1).filter(n => n === 1 || n === pages || Math.abs(n - page) <= 2).map((n, i, a) => `${i && n - a[i - 1] > 1 ? '<span>…</span>' : ''}${n === page ? `<b aria-current="page">${n}</b>` : `<a href="${qs({ page: n })}">${n}</a>`}`).join('')}${page < pages ? `<a href="${qs({ page: page + 1 })}" rel="next">Next</a>` : ''}</nav>` : ''}
  </section>
</div>`;
    return layout({ title, desc: desc || `${title} from ${st().name}`, canonical: canonical === null ? '' : (url + (page > 1 ? `?page=${page}` : '')), body, q: f.q || '', og: { image },
      noindex: kind === 'search', jsonld: kind === 'search' ? null : crumbLd(trail) });
  }

  function product(p, { related, trail, delivery, bundle = [], fit = null }) {
    const S = st(), s = p.summary, first = p.variants[0] || {};
    const single = p.variants.length <= 1;
    const stock = single ? (first.stock != null ? first.stock : p.availability === 'disabled' ? 0 : p.inventory_tracking === 'none' || +p.inventory_level > 0 ? 1 : 0) : null;
    const avg = p.reviews.length ? p.reviews.reduce((a, r) => a + r.rating, 0) / p.reviews.length : 0;
    const pdata = { id: p.id, name: p.name, url: p.url, sku: p.sku, img: s.img, variants: p.variants, options: p.options.map(o => ({ id: o.id, name: o.display_name, type: o.type, vals: o.vals.map(v => ({ id: v.id, label: v.label, def: v.is_default, color: v.data?.colors?.[0] || null })) })),
      mods: p.modifiers.map(m => ({ id: m.id, name: m.display_name, type: m.type, req: !!m.required, vals: m.vals.map(v => ({ id: v.id, label: v.label, def: v.is_default, adj: v.adj })), cfg: m.config })), low: p.inventory_warning || 0, min: p.min_qty || 1, max: p.max_qty || 0, backorder: p.availability !== 'disabled', mto: !!p.made_to_order, buildDays: +S.buildDays || 5 };
    const optHtml = pdata.options.map(o => `<fieldset class="opt" data-opt="${o.id}"><legend>${esc(o.name)}<span class="opt-v" data-optv="${o.id}"></span></legend>
      ${o.vals.length <= 8 && !/dropdown/.test(o.type) ? `<div class="pills">${o.vals.map(v => `<label class="pill"><input type="radio" name="o${o.id}" value="${v.id}"${v.def ? ' checked' : ''}><span>${o.type === 'swatch' && v.color ? `<i style="background:${esc(v.color)}"></i>` : ''}${esc(v.label)}</span></label>`).join('')}</div>`
        : `<select name="o${o.id}"><option value="">Choose ${esc(o.name)}</option>${o.vals.map(v => `<option value="${v.id}"${v.def ? ' selected' : ''}>${esc(v.label)}</option>`).join('')}</select>`}</fieldset>`).join('');
    const adjTxt = a => a && a.value ? ` (${a.value > 0 ? '+' : '−'}${a.type === 'percentage' ? Math.abs(a.value) + '%' : money(Math.abs(a.value))})` : '';
    const modHtml = pdata.mods.map(m => {
      if (['text', 'multi_line_text', 'numbers_only_text', 'date'].includes(m.type)) return `<label class="mod"><span>${esc(m.name)}${m.req ? ' *' : ''}</span>${m.type === 'multi_line_text' ? `<textarea name="m${m.id}" rows="3"${m.req ? ' required' : ''}></textarea>` : `<input name="m${m.id}" type="${m.type === 'date' ? 'date' : m.type === 'numbers_only_text' ? 'number' : 'text'}"${m.req ? ' required' : ''}>`}</label>`;
      if (m.type === 'checkbox') return `<label class="chk mod-c"><input type="checkbox" name="m${m.id}" value="1"> ${esc(m.cfg.checkbox_label || m.name)}${adjTxt(m.vals.find(v => /yes|on|true/i.test(v.label))?.adj)}</label>`;
      if (m.type === 'file') return '';
      return `<fieldset class="opt"><legend>${esc(m.name)}${m.req ? ' *' : ''}</legend>${m.vals.length <= 6 && m.type !== 'dropdown' ? `<div class="pills">${m.vals.map(v => `<label class="pill"><input type="radio" name="m${m.id}" value="${v.id}"${v.def ? ' checked' : ''}><span>${esc(v.label)}${adjTxt(v.adj)}</span></label>`).join('')}</div>` : `<select name="m${m.id}"${m.req ? ' required' : ''}><option value="">${m.req ? 'Choose…' : 'None'}</option>${m.vals.map(v => `<option value="${v.id}"${v.def ? ' selected' : ''}>${esc(v.label)}${adjTxt(v.adj)}</option>`).join('')}</select>`}</fieldset>`;
    }).join('');
    const specs = [p.brand && ['Brand', `<a href="${esc(p.brand.url)}">${esc(p.brand.name)}</a>`], p.sku && ['SKU', esc(p.sku)], p.mpn && ['Part number', esc(p.mpn)], p.weight && ['Shipping weight', `${p.weight} lb`],
      ...p.fields.map(f => [esc(f.name), esc(f.value)]), p.warranty && ['Warranty', esc(strip(p.warranty))], p.upc && ['UPC', esc(p.upc)]].filter(Boolean);
    const ld = { '@context': 'https://schema.org', '@type': 'Product', name: p.name, sku: p.sku || undefined, mpn: p.mpn || undefined, gtin12: p.upc || undefined, image: p.images.map(i => /^http/.test(i.src) ? i.src : S.publicUrl + i.src).slice(0, 6),
      description: strip(p.meta_desc || p.description).slice(0, 500), brand: p.brand ? { '@type': 'Brand', name: p.brand.name } : undefined,
      offers: { '@type': s.max > s.min ? 'AggregateOffer' : 'Offer', priceCurrency: 'USD', ...(s.max > s.min ? { lowPrice: s.min, highPrice: s.max, offerCount: p.variants.length } : { price: s.min }), availability: s.inStock ? 'https://schema.org/InStock' : p.made_to_order ? 'https://schema.org/BackOrder' : 'https://schema.org/OutOfStock', url: S.publicUrl + p.url, itemCondition: 'https://schema.org/NewCondition' },
      aggregateRating: p.reviews.length ? { '@type': 'AggregateRating', ratingValue: avg.toFixed(1), reviewCount: p.reviews.length } : undefined };
    const body = `${crumbs(trail)}
<div class="wrap pdp">
  <div class="gallery" id="gallery">
    <div class="g-main">${p.images[0] ? `<img id="gMain" src="${esc(p.images[0].src)}" alt="${esc(p.images[0].alt)}" width="800" height="800" fetchpriority="high">` : '<span class="noimg big">Photo coming soon</span>'}</div>
    ${p.images.length > 1 ? `<div class="g-thumbs">${p.images.map((im, i) => `<button class="g-t${i ? '' : ' on'}" data-src="${esc(im.src)}" aria-label="Photo ${i + 1}"><img src="${esc(im.src)}" alt="" loading="lazy" width="90" height="90"></button>`).join('')}</div>` : ''}
  </div>
  <div class="buy">
    ${p.brand ? `<a class="buy-brand" href="${esc(p.brand.url)}">${esc(p.brand.name)}</a>` : ''}
    <h1>${esc(p.name)}</h1>
    <div class="buy-meta"><span>SKU <b id="pSku">${esc(first.sku || p.sku)}</b></span><span class="dl-yp" id="skuPrice" hidden></span>${p.reviews.length ? `<a href="#reviews" class="stars-l"><span class="stars">${ICON.star.repeat(Math.round(avg))}</span> ${p.reviews.length} review${p.reviews.length > 1 ? 's' : ''}</a>` : ''}</div>
    ${fit ? `<div class="fitbox" id="fitBox" data-fit="${p.id}"><span class="fit-q">${ICON.garage}<span>Fits ${fit.vehicles} vehicle${fit.vehicles === 1 ? '' : 's'}. <button type="button" class="linkish" data-garage-open>Check your vehicle</button></span></span></div>` : ''}
    <div class="buy-price"><span id="pPrice">${priceHtml(s)}</span><div class="dealer-p" id="dealerPrice" hidden></div>${S.financing && s.max >= 250 ? `<div class="fin">Pay over time with Affirm at checkout</div>` : ''}</div>
    ${p.bulk.length ? `<div class="bulk"><b>Buy more, save</b><table>${p.bulk.map(b => `<tr><td>${b.qmin}${b.qmax ? '–' + b.qmax : '+'}</td><td>${esc(b.label)}</td></tr>`).join('')}</table></div>` : ''}
    <form id="buyForm" class="buy-f" novalidate>
      ${optHtml}${modHtml}
      <div class="stock" id="pStock">${single ? stockLine(stock, pdata) : (s.inStock ? '' : stockLine(0, pdata))}</div>
      <div class="buy-row">
        <div class="qty"><button type="button" data-q="-1" aria-label="Less">−</button><input id="pQty" name="qty" type="number" min="1" value="${pdata.min}" inputmode="numeric" aria-label="Quantity"><button type="button" data-q="1" aria-label="More">+</button></div>
        <button class="wish-pdp" type="button" data-wish="${p.id}" aria-label="Save for later" title="Save for later">♥</button>
        <button class="btn btn-buy" id="addBtn" type="submit"${p.availability !== 'disabled' ? '' : ' disabled'}>${p.availability !== 'disabled' ? 'Add to cart' : 'Not available online'}</button>
      </div>
      <div class="form-err" id="buyErr" role="alert"></div>
    </form>
    ${delivery ? `<div class="deliv" id="deliv">
      ${delivery.today ? `<p class="cut" data-cutoff="${delivery.cutoffAt}">${ICON.truck}<span>Order in <b data-left>${esc(delivery.left)}</b> and it ships <b>today</b></span></p>` : `<p class="cut">${ICON.truck}<span>Ships <b>${esc(delivery.shipDay)}</b></span></p>`}
      <ul>${delivery.options.map(o => `<li><span>${esc(o.name)}</span><b>${o.amount ? money(o.amount) : 'Free'}</b><small>${o.pickup ? esc(o.days || 'Ready to pick up in Tucson') : o.arrive ? 'Arrives ' + esc(o.arrive) : esc(o.days)}</small></li>`).join('')}</ul>
      ${delivery.freeOver ? `<p class="muted fs">Free shipping on orders over ${money(delivery.freeOver)}</p>` : ''}
      ${delivery.freight ? '<p class="muted fs">Large item: we’ll confirm freight cost before shipping. Call for a quote.</p>' : ''}
    </div>` : ''}
    <ul class="perks"><li>${ICON.tool}<span>Made by Ballistic in Tucson, AZ</span></li><li>${ICON.phone}<span>Not sure it fits your build? <a href="tel:${esc(S.phone.replace(/[^\d+]/g, ''))}">Talk to a builder: ${esc(S.phone)}</a></span></li><li><a href="#qa">Ask a question about this part</a></li></ul>
  </div>
</div>
<div class="wrap pdp-more">
  <section class="desc"><h2>Details</h2><div class="rich">${clean(p.description) || '<p>Call us for details on this part.</p>'}</div>
  ${p.videos.length ? `<div class="videos">${p.videos.map(v => `<div class="vid"><iframe loading="lazy" src="https://www.youtube-nocookie.com/embed/${esc(v.video_id)}" title="${esc(v.title || p.name)}" allow="encrypted-media; picture-in-picture" allowfullscreen></iframe></div>`).join('')}</div>` : ''}</section>
  ${fit ? `<section class="fitlist" id="fitment"><h2>Vehicle fitment</h2><table><thead><tr><th>Years</th><th>Vehicle</th><th>Notes</th></tr></thead><tbody>${fit.lines.map((l, i) => `<tr${i >= 12 ? ' class="more" hidden' : ''}><td>${esc(l.years)}</td><td>${esc(l.make)} ${esc(l.model)}${l.submodel && l.submodel !== 'All' ? ' ' + esc(l.submodel) : ''}</td><td>${esc(l.notes)}</td></tr>`).join('')}</tbody></table>${fit.lines.length > 12 ? `<button type="button" class="btn-ghost" data-showall>Show all ${fit.lines.length} vehicles</button>` : ''}</section>` : ''}
  ${specs.length ? `<aside class="specs"><h2>Specs</h2><dl>${specs.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl></aside>` : ''}
</div>
${bundle.length > 1 ? `<section class="wrap sec" id="fbt"><div class="sec-h"><h2>Built together</h2></div><div class="fbt">
  <div class="fbt-items">${bundle.map((b, i) => `<label class="fbt-i"><input type="checkbox" data-fbt="${b.id}" data-price="${b.min}" ${i === 0 ? 'checked disabled' : !b.hasOptions ? 'checked' : 'disabled'}><img src="${esc(b.img)}" alt="" loading="lazy" width="90" height="90"><span>${i === 0 ? '<b>This part:</b> ' : ''}${esc(b.name)}<small>${b.hasOptions && i ? 'Choose options on its page — ' : ''}${money(b.min)}${b.max > b.min ? '+' : ''}</small></span></label>`).join('')}</div>
  <div class="fbt-buy"><span>Total for selected</span><b id="fbtTotal"></b><button class="btn" id="fbtAdd" type="button">Add selected to cart</button><small class="muted">Options for this part use your choices above.</small></div></div></section>` : ''}
<section class="wrap sec" id="reviews"><div class="sec-h"><h2>Reviews${p.reviews.length ? ` <span class="muted">${avg.toFixed(1)} / 5 · ${p.reviews.length}</span>` : ''}</h2><button class="btn-ghost" type="button" data-open="#revForm">Write a review</button></div>
  ${p.reviews.length ? `<div class="quotes">${p.reviews.slice(0, 12).map(r => `<figure><div class="stars">${ICON.star.repeat(r.rating)}</div>${r.title ? `<b>${esc(r.title)}</b>` : ''}<blockquote>${esc(strip(r.text))}</blockquote><figcaption>${esc(r.name)}${r.verified ? ' · <span class="ok">Verified buyer</span>' : ''}${r.date ? ' · ' + new Date(r.date).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : ''}</figcaption></figure>`).join('')}</div>` : '<p class="muted">No reviews yet. Run this part? Tell other builders how it held up.</p>'}
  <form class="stack sub-f" id="revForm" hidden data-post="/api/review" data-done="Thanks — your review shows up once we’ve checked it."><input type="hidden" name="pid" value="${p.id}">
    <fieldset class="rate-in"><legend>Your rating</legend>${[5, 4, 3, 2, 1].map(n => `<label><input type="radio" name="rating" value="${n}" required${n === 5 ? ' checked' : ''}> ${n} star${n > 1 ? 's' : ''}</label>`).join('')}</fieldset>
    <label>Headline<input name="title" maxlength="120"></label><label>How did it hold up? What did you build?<textarea name="text" rows="4" required minlength="20"></textarea></label>
    <div class="grid2f"><label>Name<input name="name" required maxlength="60"></label><label>Email (not shown)<input name="email" type="email" required></label></div><input name="website" class="hp" tabindex="-1" autocomplete="off"><button class="btn">Submit review</button></form>
</section>
<section class="wrap sec" id="qa"><div class="sec-h"><h2>Questions &amp; answers</h2><button class="btn-ghost" type="button" data-open="#qaForm">Ask a question</button></div>
  ${p.questions.length ? `<dl class="qa">${p.questions.map(x => `<div><dt>Q: ${esc(x.question)}</dt><dd>A: ${esc(x.answer)}<small>${esc(st().name)}</small></dd></div>`).join('')}</dl>` : '<p class="muted">Ask about fitment, mounting width, thread, or what else you’ll need. A builder from our shop answers, usually within one business day.</p>'}
  <form class="stack sub-f" id="qaForm" hidden data-post="/api/question" data-done="Got it — we’ll email you the answer."><input type="hidden" name="pid" value="${p.id}"><label>Your question<textarea name="question" rows="3" required minlength="8" placeholder="e.g. Will this fit a 2.5 in. tube with .250 wall?"></textarea></label>
    <div class="grid2f"><label>Name<input name="name" required maxlength="60"></label><label>Email<input name="email" type="email" required></label></div><input name="website" class="hp" tabindex="-1" autocomplete="off"><button class="btn">Send question</button></form>
</section>
${related.length ? `<section class="wrap sec"><div class="sec-h"><h2>Goes with this</h2></div>${grid(related)}</section>` : ''}
<div class="sticky-buy only-m" id="stickyBuy"><span id="sPrice">${priceHtml(s)}</span><button class="btn" data-scroll-buy>${p.availability !== 'disabled' ? 'Add to cart' : 'Not available online'}</button></div>
<script type="application/json" id="pdata">${jsonSafe(pdata)}</script>`;
    return layout({ title: p.meta_title || p.name, desc: p.meta_desc || p.description, canonical: p.url, body, og: { type: 'product', image: p.images[0]?.src }, jsonld: [ld, crumbLd(trail)], cls: 'pdp-page' });
  }
  function stockLine(n, pd) { // never a count — just in stock, or when it ships
    if (n > 0) return '<span class="ok">In stock — ready to ship</span>';
    return pd?.mto ? `<span class="warn">Built to order — ships in about ${pd?.buildDays || 5} business days</span>` : '<span class="warn">Available to order — ships as soon as it’s back in stock</span>';
  }

  function cartPage() {
    return layout({ title: 'Cart', noindex: true, body: `<div class="wrap narrow"><h1 class="page-h">Your cart</h1><div id="cartPage" class="cart-page"><p class="muted">Loading your cart…</p></div></div>` });
  }
  function checkoutPage(pk, stripeJs, ppc) {
    const S = st();
    if (!pk && !ppc) return layout({ title: 'Checkout', noindex: true, body: `<div class="wrap narrow"><h1 class="page-h">Checkout</h1><p>Online payment isn’t switched on in this preview yet. Your cart is saved — call <a href="tel:${esc(S.phone.replace(/[^\d+]/g, ''))}">${esc(S.phone)}</a> and we’ll take the order over the phone.</p><p><a class="btn" href="/cart">Back to cart</a></p></div>` });
    const ppBlock = ppc ? `<div class="pp-box" id="ppBox"><div id="paypal"></div>${pk ? '<div class="pp-or"><span>or pay with card or Affirm</span></div>' : ''}</div>` : '';
    return layout({ title: 'Checkout', noindex: true, cls: 'checkout', body: `<div class="wrap co"><div class="co-main"><h1 class="page-h">Checkout</h1><div id="coMsg" class="form-err" role="alert"></div>${ppBlock}<div id="checkout"${pk ? '' : ' data-off="1"'}>${pk ? '<p class="muted">Loading secure payment…</p>' : ''}</div></div><aside class="co-side" id="coSide"></aside></div>
${pk ? `<script src="${esc(stripeJs)}"></script>` : ''}<script>window.STRIPE_PK=${jsonSafe(pk || '')}</script>${ppc ? `<script src="${esc(ppc.js)}?client-id=${encodeURIComponent(ppc.clientId)}&currency=USD&intent=capture&components=buttons&enable-funding=paylater,venmo" async id="ppSdk"></script>` : ''}` });
  }
  function orderView(o, { fresh } = {}) {
    const items = JSON.parse(o.items || '[]'), ship = JSON.parse(o.ship || '{}');
    const steps = o.pickup ? ['Paid', 'Being pulled', 'Ready for pickup', 'Picked up'] : ['Paid', 'Being packed', 'Shipped', 'Delivered'];
    if (o.payment === 'terms' && !o.paid) steps[0] = 'On account'; // an order on terms is not paid yet
    const inReview = o.review === 'pending' && !['Cancelled', 'Refunded', 'Shipped', 'Completed'].includes(o.status); if (inReview) steps[0] = 'PO received';
    const at = { 'Awaiting Fulfillment': 1, 'Awaiting Pickup': 1, 'Ready for Pickup': 2, 'Partially Shipped': 2, Shipped: 2, Completed: 3 }[o.status] ?? (o.status === 'Cancelled' || o.status === 'Refunded' ? -1 : 0);
    const at2 = inReview ? 0 : at;
    return `<div class="wrap narrow order">
  ${fresh ? `<div class="thanks"><h1 class="page-h">Thanks, ${esc((o.name || '').split(' ')[0] || 'friend')} — order #${o.id} is in.</h1><p>A receipt is on its way to <b>${esc(o.email)}</b>. ${o.pickup ? 'We’ll email you when it’s ready to pick up.' : 'You’ll get tracking as soon as it ships.'}</p></div>` : `<h1 class="page-h">Order #${o.id}</h1>`}
  ${at >= 0 ? `<ol class="track">${steps.map((s, i) => `<li class="${i <= at2 ? 'done' : ''}${i === at2 ? ' now' : ''}">${esc(s)}</li>`).join('')}</ol>${inReview ? '<p class="note"><b>We have your PO.</b> Ballistic reviews orders on account before they are packed. You’ll get an email when it ships' + (o.pickup ? ' or is ready' : '') + '.</p>' : ''}` : `<p class="note">${o.review === 'declined' ? 'This order was not accepted, so nothing ships and nothing is owed. Call us with any questions.' : 'This order was ' + esc(o.status.toLowerCase()) + '.'}</p>`}
  ${o.tracking ? `<p class="note">Tracking: <b>${esc(o.tracking)}</b> ${o.trackUrl ? `<a href="${esc(o.trackUrl)}" target="_blank" rel="noopener">Track package</a>` : ''}</p>` : ''}
  <div class="o-items">${items.map(i => `<div class="o-i">${i.img ? `<img src="${esc(i.img)}" alt="" width="64" height="64">` : '<span class="noimg sm"></span>'}<div><a href="${esc(i.url)}">${esc(i.name)}</a><small>${[...(i.options || []).map(x => esc(x.name + ': ' + x.value)), 'SKU ' + esc(i.sku)].join(' · ')}</small></div><span>${i.qty} × ${money(i.unit)}</span></div>`).join('')}</div>
  <dl class="o-tot"><div><dt>Subtotal</dt><dd>${money(o.subtotal)}</dd></div>${o.discount ? `<div><dt>Discount</dt><dd>−${money(o.discount)}</dd></div>` : ''}<div><dt>${esc(o.shipping_method)}</dt><dd>${money(o.shipping)}</dd></div>${o.tax ? `<div><dt>Tax</dt><dd>${money(o.tax)}</dd></div>` : ''}<div class="t"><dt>Total</dt><dd>${money(o.total)}</dd></div></dl>
  ${o.dropship && !o.pickup ? `<p class="note"><b>Drop ship order.</b> It ships straight to your customer with a blind packing slip${o.po ? ', PO ' + esc(o.po) : ''}.</p>` : ''}${o.need_by ? `<p class="note"><b>Needed by ${esc(new Date(o.need_by + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }))}.</b> We’ll call if we can’t make that date.</p>` : ''}${o.payment === 'terms' && !o.paid && o.due_date ? `<p class="muted">On account. Payment due ${esc(o.due_date)}.</p>` : ''}
  ${!o.pickup && ship.line1 ? `<p class="muted">Shipping to ${esc(ship.name)}, ${esc(ship.line1)}${ship.line2 ? ', ' + esc(ship.line2) : ''}, ${esc(ship.city)}, ${esc(ship.state)} ${esc(ship.postal_code)}</p>` : o.pickup ? `<p class="muted">Pickup at ${esc(st().address)}</p>` : ''}
  <p><a class="btn" href="/">Keep shopping</a></p>
</div>`;
  }
  function orderStatusForm(err = '', vals = {}) {
    return `<div class="wrap narrow"><h1 class="page-h">Order status</h1><p>Enter your order number and the email you used at checkout.</p>
<form class="stack" method="get" action="/order-status"><label>Order number<input name="o" required inputmode="numeric" value="${esc(vals.o || '')}"></label><label>Email<input name="email" type="email" required value="${esc(vals.email || '')}"></label>${err ? `<div class="form-err">${esc(err)}</div>` : ''}<button class="btn">Look up order</button></form>
<p class="muted">Ordered before ${esc(st().switchDate || 'our new site')}? Call us at ${esc(st().phone)} and we’ll check it for you.</p></div>`;
  }
  function contactPage(sent) {
    const S = st();
    return layout({ title: 'Contact us', canonical: '/contact', body: `<div class="wrap narrow"><h1 class="page-h">Contact us</h1>
${sent ? '<div class="note ok">Thanks — your message is in. We usually answer within one business day.</div>' : ''}
<div class="contact"><form class="stack" method="post" action="/contact"><label>Name<input name="name" required></label><label>Email<input name="email" type="email" required></label><label>Phone (optional)<input name="phone" type="tel"></label><label>What are you building?<textarea name="body" rows="5" required placeholder="Vehicle, axle, the part you need, or an order number"></textarea></label><input name="website" class="hp" tabindex="-1" autocomplete="off"><button class="btn">Send message</button></form>
<div class="contact-i"><p>${ICON.phone}<a href="tel:${esc(S.phone.replace(/[^\d+]/g, ''))}">${esc(S.phone)}</a></p><p>${ICON.pin}${esc(S.address)}</p>${S.hours ? `<p class="muted">${esc(S.hours)}</p>` : ''}${S.email ? `<p><a href="mailto:${esc(S.email)}">${esc(S.email)}</a></p>` : ''}</div></div></div>` });
  }
  const day = iso => { const d = new Date(iso || ''); return isNaN(d) ? '' : d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'America/Phoenix' }); };
  // a post's short text comes from HTML: turn its entities back into characters and end on a whole word
  const ENT = { mdash: '\u2014', ndash: '\u2013', amp: '&', rsquo: '\u2019', lsquo: '\u2018', rdquo: '\u201d', ldquo: '\u201c', quot: '"', hellip: '\u2026', nbsp: ' ', apos: "'", lt: '<', gt: '>' };
  const plain = (t, max = 240) => { let x = String(t || '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()] ?? m).replace(/\s+/g, ' ').trim(); if (x.length > max) x = x.slice(0, max).replace(/\s+\S*$/, '') + '\u2026'; return x; };
  function newsIndex(posts) {
    return layout({ title: 'News', desc: 'News from the Ballistic Fabrication shop in Tucson, Arizona.', canonical: '/blog/', body: `${crumbs([{ name: 'News' }])}<div class="wrap narrow"><p class="label red">From the shop</p><h1 class="page-h">News</h1>
      <div class="news-l">${posts.map(p => `<a class="news-i" href="${esc(p.url)}"><span class="label">${esc(day(p.published))}</span><b>${esc(p.name)}</b><span>${esc(plain(p.meta_desc))}</span></a>`).join('') || '<p class="muted">No news yet.</p>'}</div></div>` });
  }
  function staticPage(pg) {
    if (pg.type === 'post') return layout({ title: pg.name, desc: plain(pg.meta_desc, 160) || pg.body, canonical: pg.url, body: `${crumbs([{ name: 'News', url: '/blog/' }, { name: pg.name }])}<div class="wrap narrow"><p class="label red">${esc(day(pg.published) || 'News')}</p><h1 class="page-h">${esc(pg.name)}</h1><div class="rich">${clean(pg.body)}</div><p class="news-back"><a href="/blog/">All news</a></p></div>` });
    return layout({ title: pg.meta_title || pg.name, desc: pg.meta_desc || pg.body, canonical: pg.url, body: `${crumbs([{ name: pg.name }])}<div class="wrap narrow"><h1 class="page-h">${esc(pg.name)}</h1><div class="rich">${clean(pg.body)}</div></div>` });
  }
  function brandsPage(list) {
    return layout({ title: 'Brands', canonical: '/brands/', body: `${crumbs([{ name: 'Brands' }])}<div class="wrap"><h1 class="page-h">Brands</h1><div class="brand-grid">${list.map(b => `<a href="${esc(b.url)}">${b.image_url ? `<img src="${esc(b.image_url)}" alt="" loading="lazy">` : ''}<b>${esc(b.name)}</b><small>${b.n} part${b.n === 1 ? '' : 's'}</small></a>`).join('')}</div></div>` });
  }
  function notFound(q = '') {
    return layout({ title: 'Page not found', noindex: true, body: `<div class="wrap narrow nf"><h1 class="page-h">That page moved or doesn’t exist.</h1><p>Our store just moved to a new system, so some old links changed. Search for the part instead:</p><form class="hero-s" action="/search"><input name="q" value="${esc(q)}" placeholder="Part number or name" aria-label="Search"><button class="btn">Search</button></form><p><a href="/">Go to the home page</a> or call ${esc(st().phone)}.</p></div>` });
  }

  // ---------- axle builder ----------
  const fitWord = a => a.view === 'none' ? `Made for ${a.name}` : `Fits ${a.name}`;
  function axleIndex(list) {
    const body = `${crumbs([{ name: 'Axle builder' }])}
<div class="wrap ab-h"><div><p class="label red">Axle builder</p><h1 class="shout">Pick your axle</h1></div></div>
<div class="wrap"><p class="lead">Choose the axle under your rig. You’ll see it laid out with the Ballistic parts made for it, spot by spot.</p>
${list.length ? `<div class="ab-pick">${[...list].sort((x, y) => (x.view === 'none') - (y.view === 'none')).map(a => `<a href="${esc(a.url)}" data-rig="${a.id}" data-rig-name="${esc(a.name)}"><span class="ab-pick-art">${a.photo ? `<img src="${esc(a.photo)}" alt="" loading="lazy">` : a.view === 'none' ? '' : axleSvg(a.view)}</span><b class="shout">${esc(a.name)}</b><small>${a.count} part${a.count === 1 ? '' : 's'}</small></a>`).join('')}</div>` : '<p class="muted">Axle pages are being set up. Use the search or the menu for now.</p>'}
<div class="ab-alt"><b class="shout">Or shop by vehicle</b>
  <form class="ymm-f ab-ymm" action="/vehicle/" method="get" aria-label="Shop by vehicle"><select name="year" aria-label="Year"><option value="">Year</option></select><select name="make" aria-label="Make" disabled><option value="">Make</option></select><select name="model" aria-label="Model" disabled><option value="">Model</option></select><select name="submodel" aria-label="Sub model" disabled><option value="">Sub model (optional)</option></select><button class="btn">Shop parts that fit</button></form></div></div>`;
    return layout({ title: 'Axle builder', desc: 'Pick your axle (Dana 44, Dana 60, 14 Bolt and more) and see the Ballistic Fabrication trusses, diff covers, steering and brackets made for it.', canonical: '/axle-builder/', body, at: 'axle', cls: 'ab-page' });
  }
  function axlePage({ axle: a, all, build: b, end, zone, pick, full, canonical }) {
    const S = st(), { zones, total } = b, endQ = end ? `end=${end}&amp;` : '', endWord = end === 'front' ? ' Front' : end === 'rear' ? ' Rear' : '';
    const here = k => `${a.url}?${endQ}part=${k}#builder`;
    const specs = full ? [...full.fields.slice(0, 4).map(f => [f.name, f.value]), ...(full.fields.length < 2 && full.weight ? [['Shipping weight', `${full.weight} lb`]] : [])].slice(0, 4) : [];
    const stage = a.photo ? `<img class="ab-photo" src="${esc(a.photo)}" alt="${esc(a.name)} axle">` : b.view === 'none' ? '' : axleSvg(b.view);
    const spots = zones.filter(z => z.spot && stage).map(z => `<a class="spot${z.key === zone.key ? ' on' : ''} ${z.spot[2] === 'up' ? 'up' : 'down'}${z.spot[0] > 84 ? ' edge-r' : z.spot[0] < 16 ? ' edge-l' : ''}" style="left:${z.spot[0]}%;top:${z.spot[1]}%" href="${here(z.key)}" aria-label="${esc(z.label)}: ${z.items.length} part${z.items.length === 1 ? '' : 's'}"${z.key === zone.key ? ' aria-current="true"' : ''}><i></i><span>${esc(z.label)}</span></a>`).join('');
    const body = `${crumbs([{ name: 'Axle builder', url: '/axle-builder/' }, { name: a.name }])}
<div class="wrap ab-h"><h1 class="shout">${esc(a.name + endWord)}</h1><a class="btn btn-line btn-save" href="${esc(a.url)}" data-rig="${a.id}" data-rig-name="${esc(a.name)}">${ICON.bookmark}<span>Save to my garage</span></a></div>
<div class="wrap"><div class="myaxle${b.hasEnds ? ' three' : ''}"><b class="shout">My axle</b>
  <label><span class="sr">Axle</span><select data-go aria-label="Axle">${all.map(x => `<option value="${esc(x.url)}"${x.id === a.id ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
  ${b.hasEnds ? `<label><span class="sr">Front or rear</span><select data-go aria-label="Front or rear">${[['', 'Front and rear'], ['front', 'Front'], ['rear', 'Rear']].map(([v, l]) => `<option value="${esc(a.url)}${v ? `?end=${v}` : ''}#builder"${v === end ? ' selected' : ''}>${l}</option>`).join('')}</select></label>` : ''}
  <label><span class="sr">Part of the axle</span><select data-go aria-label="Part of the axle">${zones.map(z => `<option value="${here(z.key)}"${z.key === zone.key ? ' selected' : ''}>${esc(z.label)} (${z.items.length})</option>`).join('')}</select></label>
  <a class="myaxle-e" href="${esc(a.catUrl)}">Shop the ${esc(a.name)} list</a></div></div>
<div class="wrap ab" id="builder">
  <div class="ab-main"><div class="ab-stage${stage ? '' : ' none'}">${stage ? `<div class="ab-canvas">${stage}${spots}</div><p class="ab-note">Tap a red marker to see the parts for that spot.</p>` : `<div class="ab-zl">${zones.map(z => `<a href="${here(z.key)}"${z.key === zone.key ? ' class="on"' : ''}><b>${esc(z.label)}</b><small>${z.items.length} part${z.items.length === 1 ? '' : 's'}</small></a>`).join('')}</div>`}
    ${zone.items.length > 1 ? `<div class="ab-alts"><p class="label">${zone.items.length} parts for this spot</p>${zone.items.slice(0, 8).map(i => `<a href="${a.url}?${endQ}part=${zone.key}&amp;p=${i.id}#builder"${i.id === pick.id ? ' class="on"' : ''}>${i.img ? `<img src="${esc(i.img)}" alt="" loading="lazy" width="48" height="48">` : '<span class="noimg sm"></span>'}<span>${esc(i.name)}</span><b>${money(i.min)}${i.max > i.min ? '+' : ''}</b></a>`).join('')}${zone.items.length > 8 ? `<a class="ab-more" href="#spot-parts"><span></span><span>See all ${zone.items.length} below</span><b></b></a>` : ''}</div>` : ''}</div>
  <section class="ab-explore"><div class="lines"><i></i><i></i><i></i></div><h2 class="shout ab-x">Explore this axle</h2>
  <div class="ab-tiles">${zones.map(z => `<a href="${here(z.key)}"${z.key === zone.key ? ' class="on"' : ''}>${z.items[0].img ? `<img src="${esc(z.items[0].img)}" alt="" loading="lazy" width="120" height="120">` : '<span class="noimg sm"></span>'}<span><b class="shout">${esc(z.label)}</b><small>${z.items.length} part${z.items.length === 1 ? '' : 's'} · from ${money(Math.min(...z.items.map(i => i.min)))}</small></span>${ICON.go}</a>`).join('')}</div></section></div>
  <aside class="ab-sel" aria-live="polite">
    <p class="label red">Selected component · ${esc(zone.label)}</p>
    <h2><a href="${esc(pick.url)}">${esc(pick.name)}</a></h2>
    <p class="label ab-pn">${pick.sku ? `PN ${esc(pick.sku)} · ` : ''}${pick.inStock ? 'In stock' : pick.mto ? 'Built to order' : 'Ships when restocked'}</p>
    <a class="ab-img" href="${esc(pick.url)}">${pick.img ? `<img src="${esc(pick.img)}" alt="${esc(pick.name)}" width="400" height="400">` : '<span class="noimg">No photo yet</span>'}</a>
    <div class="ab-price">${priceHtml(pick)}</div>
    <p class="ab-fit">${ICON.check}<span>${esc(fitWord(a))}${pick.end === 'front' ? ' · front' : pick.end === 'rear' ? ' · rear' : ''}</span></p>
    ${specs.length ? `<dl class="ab-specs">${specs.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''}
    <div class="ab-buy">${pick.hasOptions ? `<a class="btn" href="${esc(pick.url)}">Choose options</a>` : `<button class="btn" type="button" data-quick="${pick.id}">${ICON.cart}<span>Add to cart</span></button>`}<a class="btn btn-line" href="${esc(pick.url)}">Full details</a></div>
  </aside>
</div>
<section class="wrap sec" id="spot-parts"><div class="sec-h"><h2>${esc(zone.label)} for ${esc(a.name + endWord)}</h2><a href="${esc(a.catUrl)}">Shop the ${esc(a.name)} list</a></div>${grid(zone.items.map(i => ({ ...i, fits: a.name })))}</section>
<section class="wrap ab-help"><p>Not sure which axle you have, or what else the job needs? <a href="tel:${esc(S.phone.replace(/[^\d+]/g, ''))}">Call ${esc(S.phone)}</a> and talk to the shop that makes the parts.</p></section>`;
    return layout({ title: `${a.name} axle builder`, desc: `Ballistic Fabrication parts for the ${a.name}: ${zones.slice(0, 5).map(z => z.label.toLowerCase()).join(', ')}. See where each part goes and add it to your build.`,
      canonical: canonical ? a.url : '', noindex: !canonical, body, at: 'axle', cls: 'ab-page', jsonld: crumbLd([{ name: 'Axle builder', url: '/axle-builder/' }, { name: a.name }]) });
  }
  function morePage(groups) {
    return layout({ title: 'More parts', canonical: '/more-parts/', body: `${crumbs([{ name: 'More parts' }])}<div class="wrap"><h1 class="page-h">More parts</h1>
<div class="more-g">${groups.map(g => `<div><h3>${esc(g.name)}</h3>${g.items.map(c => `<a href="${esc(c.url)}">${esc(c.name)}</a>`).join('')}</div>`).join('')}</div></div>` });
  }

  function kitCard(k) {
    return `<a class="kit" href="/builds/${esc(k.slug)}/">${k.img ? `<img src="${esc(k.img)}" alt="" loading="lazy">` : ''}<span class="kit-b"><b>${esc(k.title)}</b><small>${k.items.length} parts · from ${money(k.total)}</small><span class="kit-t">${esc(strip(k.text).slice(0, 110))}</span></span></a>`;
  }
  function buildsIndex(kits) {
    return layout({ title: 'Build kits', canonical: '/builds/', desc: 'Everything you need for a 4-link, steering or axle build, picked by the Ballistic shop.',
      body: `${crumbs([{ name: 'Build kits' }])}<div class="wrap"><h1 class="page-h">Build kits</h1><p class="lead">Parts lists our shop uses for common builds. Add the whole list in one click, then change what you don’t need.</p>
      ${kits.length ? `<div class="kits">${kits.map(kitCard).join('')}</div>` : '<p class="muted">Build kits are coming soon. Call us and we’ll put a list together for your rig.</p>'}</div>` });
  }
  function buildPage(k) {
    const body = `${crumbs([{ name: 'Build kits', url: '/builds/' }, { name: k.title }])}
<div class="wrap kitp"><div><h1 class="page-h">${esc(k.title)}</h1><div class="rich lead">${k.text.includes('<') ? clean(k.text) : `<p>${esc(k.text)}</p>`}</div></div>
<form class="kit-list" id="kitForm">
  ${k.items.map(i => `<label class="kit-row"><input type="checkbox" data-kit="${i.id}" data-price="${i.min}" data-qty="${i.qty}" ${!i.hasOptions ? 'checked' : ''}${i.inStock ? '' : ' disabled'}><img src="${esc(i.img)}" alt="" loading="lazy" width="72" height="72"><span><a href="${esc(i.url)}">${esc(i.name)}</a><small>SKU ${esc(i.sku)}${i.hasOptions ? ' · choose options on its page' : ''}${i.inStock ? '' : ' · ships when made'}</small></span><b>${i.qty > 1 ? i.qty + ' × ' : ''}${money(i.min)}${i.max > i.min ? '+' : ''}</b></label>`).join('')}
  <div class="kit-buy"><span>Selected total</span><b id="kitTotal"></b><button class="btn" type="submit">Add selected to cart</button><small class="muted">Parts with options (size, thread) open on their own page so you can pick.</small></div>
</form></div>`;
    return layout({ title: k.title, desc: k.text, canonical: `/builds/${k.slug}/`, body });
  }
  function quickOrder() {
    return layout({ title: 'Quick order by part number', canonical: '/quick-order', body: `${crumbs([{ name: 'Quick order' }])}<div class="wrap narrow"><h1 class="page-h">Quick order</h1>
<p class="lead">Know your part numbers? Type them in, set quantities, and add everything to your cart at once. Paste a list from a spreadsheet as <code>SKU, qty</code> on each line.</p>
<form id="qoForm" class="qo-f"><div id="qoRows"></div><button class="btn-ghost" type="button" id="qoMore">Add more lines</button>
<details class="qo-paste"><summary>Paste a list</summary><textarea id="qoPaste" rows="6" placeholder="BF-BJ263, 8&#10;BF-JN-78-14-RH, 8"></textarea><button class="btn-sm" type="button" id="qoParse">Fill lines</button></details>
<div class="qo-sum"><span id="qoTotal"></span><button class="btn">Add to cart</button></div><div class="form-err" id="qoErr" role="alert"></div></form></div>` });
  }
  function comparePage(items) {
    const rows = [...new Set(items.flatMap(i => i.fields.map(f => f.name)))];
    const cell = (i, n) => esc(i.fields.find(f => f.name === n)?.value || '—');
    return layout({ title: 'Compare parts', noindex: true, body: `${crumbs([{ name: 'Compare' }])}<div class="wrap"><h1 class="page-h">Compare parts</h1>
${items.length < 2 ? '<p>Tick “Compare” on two to four parts in any list to see them side by side.</p>' : `<div class="cmp-wrap"><table class="cmp"><thead><tr><th></th>${items.map(i => `<th><a href="${esc(i.url)}"><img src="${esc(i.summary.img)}" alt="" width="140" height="140"><span>${esc(i.name)}</span></a><button class="ci-x" data-uncmp="${i.id}">Remove</button></th>`).join('')}</tr></thead><tbody>
<tr><th>Price</th>${items.map(i => `<td><b>${money(i.summary.min)}${i.summary.max > i.summary.min ? '–' + money(i.summary.max) : ''}</b></td>`).join('')}</tr>
<tr><th>Availability</th>${items.map(i => `<td>${i.summary.inStock ? '<span class="ok">In stock</span>' : i.summary.mto ? 'Built to order' : 'Ships when restocked'}</td>`).join('')}</tr>
<tr><th>Brand</th>${items.map(i => `<td>${esc(i.brand?.name || '—')}</td>`).join('')}</tr>
<tr><th>SKU</th>${items.map(i => `<td>${esc(i.sku)}</td>`).join('')}</tr>
<tr><th>Weight</th>${items.map(i => `<td>${i.weight ? i.weight + ' lb' : '—'}</td>`).join('')}</tr>
<tr><th>Reviews</th>${items.map(i => `<td>${i.summary.rating ? i.summary.rating.avg + ' / 5 (' + i.summary.rating.n + ')' : '—'}</td>`).join('')}</tr>
${rows.map(n => `<tr><th>${esc(n)}</th>${items.map(i => `<td>${cell(i, n)}</td>`).join('')}</tr>`).join('')}
<tr><th></th>${items.map(i => `<td><a class="btn-sm" href="${esc(i.url)}">View part</a></td>`).join('')}</tr></tbody></table></div>`}</div>` });
  }

  function vehiclePage({ v, label, types, r, f, url }) {
    const head = `<div class="veh-h"><span class="veh-tag">${ICON.garage} Parts that fit</span><h1>${esc(label)}</h1>
      <div class="veh-act"><button class="btn-sm" type="button" data-save-vehicle='${esc(JSON.stringify(v))}'>Save to My Garage</button><a class="linkish" href="#" data-garage-open>Change vehicle</a></div></div>
      ${types.length > 1 ? `<div class="chips">${types.map(t => `<a href="${esc(url)}?type=${encodeURIComponent(t.t)}"${f.type === t.t ? ' class="on"' : ''}>${esc(t.t || 'Other')}<small>${t.n}</small></a>`).join('')}${f.type ? `<a href="${esc(url)}">All parts</a>` : ''}</div>` : ''}`;
    return listing({ kind: 'vehicle', title: `${label} parts`, desc: `Suspension and off-road parts that fit the ${label}, in stock and shipping from Tucson, AZ.`, url, trail: [{ name: 'Shop by vehicle' }, { name: label }], ...r, page: f.page, per: 24, head });
  }
  function accountPage() {
    return layout({ title: 'Your account', noindex: true, body: `<div class="wrap acct" id="acct"><p class="muted">Loading…</p></div>` });
  }
  function dealerPage(S) {
    return layout({ title: 'Dealers', canonical: '/dealer', desc: 'Become a Ballistic Fabrication dealer: wholesale pricing, quick reorder, drop-ship, price sheets and a product data feed.',
      body: `<div class="wrap" id="dealer"><section class="dl-hero"><h1 class="page-h">Sell Ballistic parts</h1><p class="lead">Dealer pricing on 600+ parts machined in Tucson, plus the tools to order fast and list our catalog on your site.</p></section>
<div class="dl-grid"><div><h3>Wholesale pricing</h3><p>Your price shows on every part once you’re signed in — no price sheets to cross-reference.</p></div>
<div><h3>Order the way you work</h3><p>Quick order by part number, paste a parts list, reorder past orders, add your PO number.</p></div>
<div><h3>Drop-ship, blind</h3><p>Ship straight to your customer with your PO on a packing slip that shows no Ballistic prices.</p></div>
<div><h3>Net terms &amp; tax-exempt</h3><p>Approved accounts can order on terms. Send your resale certificate, EIN and sales tax license number once; orders are tax-exempt after we have checked them.</p><p class="dl-note">Net 30 accounts: accounting approval may take up to 1 business week.</p></div>
<div><h3>Price sheet &amp; data feed</h3><p>Download current prices, availability, weights and UPCs, or plug our live feed into your store.</p></div>
<div><h3>A real person</h3><p>Call ${esc(S.phone)} and talk to the shop that makes the parts.</p></div></div>
<div id="dealerAct" class="dl-act"><p class="muted">Loading…</p></div></div>` });
  }
  // the page behind the emailed papers link. The link itself is read by the page's script; nothing about the dealer is in this HTML.
  function papersPage(S) {
    return layout({ title: 'Your tax papers', noindex: true, body: `<div class="wrap narrow" id="papersLink"><h1 class="page-h">Your tax papers</h1><div id="plAct"><p class="muted">Loading…</p></div><p class="muted">Questions? Call ${esc(S.phone)}.</p></div>` });
  }
  return { papersPage, axleIndex, axlePage, morePage, vehiclePage, accountPage, dealerPage, buildsIndex, buildPage, quickOrder, comparePage, kitCard, layout, home, listing, product, cartPage, checkoutPage, orderView, orderStatusForm, contactPage, staticPage, newsIndex, brandsPage, notFound, card, stockLine };
}
