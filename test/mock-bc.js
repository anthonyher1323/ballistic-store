// Fake BigCommerce API with a catalog shaped like the real Ballistic store, for local testing.
// Run: node test/mock-bc.js  (port 9995, store hash "test")
import express from 'express';
const app = express();
const P = 9995, BASE = `http://localhost:${P}`;
const cats = [
  [10, 0, 'Tools', '/tools/'], [11, 10, 'Differential Tools', '/tools/differential-tools/'], [12, 10, 'Welding & Fixturing', '/tools/welding-fixturing/'],
  [20, 0, 'Axle', '/axle/'], [21, 20, 'Axle Trusses', '/axle-trusses/'], [22, 20, 'Differential Covers', '/differential-covers/'], [23, 20, 'Hub Kits', '/hub-kits/'], [24, 20, 'Pinion Guards', '/catalog/axle-wheel-tire-steering/pinion-guards/'],
  [25, 20, 'Vehicle / Platform Specific', '/catalog/vehicle-platform-specific/'], [26, 25, '14 Bolt Specific', '/14-bolt-specific/'], [27, 25, 'Dana 44 Specific', '/catalog/vehicle-platform-specific/dana-44-specific/'],
  [28, 25, 'Dana 60 Specific', '/dana-60-specific/'], [29, 25, 'Jeep Specific', '/catalog/vehicle-platform-specific/jeep-specific/'], [30, 25, 'Rockwell Specific', '/catalog/vehicle-platform-specific/rockwell-specific/'], [31, 25, 'Toyota Specific', '/catalog/vehicle-platform-specific/toyota-specific/'],
  [40, 0, 'Fabrication & Chassis', '/fabrication-chassis/'], [41, 40, 'Tube Adapters', '/catalog/fabrication-and-chassis/tube-adapters/'], [42, 40, 'Gussets', '/gussets/'], [43, 40, 'Weldable Flanges', '/weldable-flanges/'],
  [50, 0, 'Steering', '/steering/'], [51, 50, 'Complete Steering Kits', '/steering-kits/'], [52, 50, 'High Steer Kits', '/catalog/axle-wheel-tire-steering/steering/high-steer-kits/'], [53, 50, 'Steering Joints', '/steering-joints/'],
  [60, 0, 'Suspension', '/suspension/'], [61, 60, 'Suspension Joints', '/catalog/suspension/suspension-joints/'], [62, 61, 'Ballistic Joints', '/ballistic-joints/'], [63, 61, 'Ballistic Bushings', '/ballistic-bushings/'],
  [64, 61, 'Ballistic Joint Rebuild Kits and Tools', '/ballistic-joint-rebuild-kits-and-tools/'], [65, 60, 'Joint Accessories', '/joint-accessories/'], [66, 65, 'Jam Nuts', '/jam-nuts/'], [67, 65, 'Reducer Spacer', '/reducer-spacer/'],
  [68, 60, 'Brackets', '/brackets/'], [69, 68, 'Coilover & Shock Tabs', '/coilover-shock-tabs/'], [70, 60, 'Link Kits', '/link-kits/'], [71, 60, 'Shocks', '/suspension/shocks/'],
  [80, 0, 'Wheel', '/wheel/'], [81, 80, 'Beadlocks', '/beadlocks/'], [82, 80, 'Wheel Spacers', '/wheel-spacers/'],
  [90, 0, 'Apparel', '/apparel/'], [91, 90, 'Swag', '/apparel-and-swag/'],
  [95, 0, 'Drivetrain', '/drivetrain/'], [96, 95, 'Axles', '/drivetrain/axles/'] // 95 is hidden in BigCommerce, 96 is not: the real store has resale categories like this
].map(([id, parent_id, name, url], i) => ({ id, parent_id, name, description: id === 62 ? '<p>The original Ballistic Joint: a forged, greasable, <b>rebuildable</b> suspension joint for links and 4-links.</p>' : '', sort_order: i, image_url: '', is_visible: id !== 95, custom_url: { url }, page_title: '', meta_description: '' }));
const brands = [[1, 'Ballistic Fabrication', '/ballistic-fabrication-1/'], [2, 'ADS', '/ads/'], [3, 'Carli Suspension', '/brands/Carli-Suspension.html'], [4, 'Yukon Gear & Axle', '/brands/Yukon-Gear-&-Axle.html'], [5, 'Method Wheels', '/brands/Method-Wheels.html']]
  .map(([id, name, url]) => ({ id, name, custom_url: { url }, image_url: '', meta_description: '' }));
const colors = ['#5B6470', '#8B939B', '#A3463E', '#3E5A73', '#6E6A5C'];
const img = (pid, n) => ({ id: pid * 10 + n, url_zoom: `${BASE}/img/${pid}-${n}.svg`, url_standard: `${BASE}/img/${pid}-${n}.svg`, is_thumbnail: n === 0, sort_order: n, description: '' });
let vid = 1000, oid = 500, ovid = 5000;
function prod(id, name, sku, price, catsIn, o = {}) {
  const p = { id, name, sku, type: 'physical', price, sale_price: o.sale || 0, retail_price: 0, cost_price: 0, calculated_price: o.sale || price, description: o.desc || `<p>${name} — designed and machined by Ballistic Fabrication in Tucson, AZ.</p><ul><li>Made in USA</li><li>Ready to weld / bolt on</li></ul>`,
    brand_id: o.brand || 1, weight: o.weight || 2, width: 0, height: 0, depth: 0, inventory_level: o.stock ?? 25, inventory_tracking: o.track || 'product', inventory_warning_level: 3, is_visible: o.hidden ? false : true,
    is_featured: !!o.featured, total_sold: o.sold || 0, sort_order: 0, availability: 'available', availability_description: '', condition: 'New', upc: '', mpn: o.mpn || '', gtin: '', page_title: '', meta_description: '', search_keywords: o.kw || '', warranty: '',
    is_free_shipping: !!o.free, fixed_cost_shipping_price: 0, order_quantity_minimum: 0, order_quantity_maximum: 0, date_created: new Date(Date.now() - id * 864e5).toISOString(), date_modified: new Date().toISOString(),
    categories: catsIn, related_products: o.related || [-1], custom_url: { url: o.url }, reviews_count: o.reviews ? o.reviews.length : 0,
    images: Array.from({ length: o.imgs ?? 2 }, (_, n) => img(id, n)), custom_fields: o.fields || [], videos: o.videos || [], options: [], modifiers: [], variants: [] };
  if (o.options) {
    p.options = o.options.map(([name, vals], i) => ({ id: ++oid, display_name: name, type: 'rectangles', sort_order: i, option_values: vals.map((v, j) => ({ id: ++ovid, label: v, sort_order: j, is_default: false })) }));
    const combos = p.options.reduce((acc, op) => acc.flatMap(a => op.option_values.map(v => [...a, { o: op, v }])), [[]]);
    p.variants = combos.map((c, i) => ({ id: ++vid, sku: sku + '-' + c.map(x => x.v.label.replace(/\W+/g, '')).join('-'), price: price + (o.step || 0) * i, sale_price: null, weight: null, inventory_level: o.vstock ? o.vstock(i) : 10, purchasing_disabled: false, image_url: '',
      option_values: c.map(x => ({ id: x.v.id, label: x.v.label, option_id: x.o.id, option_display_name: x.o.display_name })) }));
    p.inventory_tracking = 'variant';
  } else p.variants = [{ id: ++vid, sku, price, sale_price: null, inventory_level: p.inventory_level, purchasing_disabled: false, image_url: '', option_values: [] }];
  if (o.modifiers) p.modifiers = o.modifiers;
  p.bulk_pricing_rules = o.bulk || [];
  p._reviews = o.reviews || [];
  return p;
}
const products = [
  prod(101, 'Offset Heim Steering Kit 7/8 in with High Misalignment Spacers', 'BF-OHSK', 348.99, [51, 29], { url: '/offset-heim-steering-kit-7-8-in-with-high-misalignment-spacers/', featured: true, sold: 140, weight: 14, options: [['Tie rod length', ['54"', '60"']], ['Tube', ['DOM', 'Chromoly']]], step: 6, kw: 'tie rod drag link', related: [104, 112],
    fields: [{ id: 1, name: 'Rod end', value: '7/8" offset heim' }, { id: 2, name: 'Tube', value: '1.5" x .250 wall' }],
    reviews: [{ id: 1, title: 'Bulletproof', text: 'Ran this on my TJ for two seasons of Moab and Johnson Valley. Zero slop, still tight. Instructions were simple.', rating: 5, name: 'Jake R.', status: 'approved', date_reviewed: '2026-08-11T00:00:00Z' }] }),
  prod(102, 'Universal Dana 44 Differential Cover', 'BF-D44C', 269.99, [22, 27], { url: '/universal-dana-44-differential-cover/', featured: true, sold: 210, weight: 16, kw: 'diff cover d44',
    modifiers: [{ id: 801, display_name: 'Finish', type: 'radio_buttons', required: true, sort_order: 0, config: {}, option_values: [{ id: 1, label: 'Bare steel', is_default: true, sort_order: 0, adjusters: {} }, { id: 2, label: 'Black powder coat', sort_order: 1, adjusters: { price: { adjuster: 'relative', adjuster_value: 45 } } }] },
      { id: 802, display_name: 'Add magnetic drain plug', type: 'checkbox', required: false, sort_order: 1, config: { checkbox_label: 'Add magnetic drain plug' }, option_values: [{ id: 3, label: 'Yes', adjusters: { price: { adjuster: 'relative', adjuster_value: 12.5 } } }, { id: 4, label: 'No' }] }],
    reviews: [{ id: 2, title: 'Takes a beating', text: 'Smashed it on every ledge at Sand Hollow. Dented the rock, not the cover. Fill plug placement is smart.', rating: 5, name: 'Marco T.', status: 'approved', date_reviewed: '2026-06-02T00:00:00Z' }] }),
  prod(103, 'Heavy Duty Ballistic Forged Poly Bushing 2.63 in', 'BF-BB263', 74.99, [63], { url: '/heavy-duty-ballistic-forged-poly-bushing-2-63-in/', featured: true, sold: 330, weight: 1.4 }),
  prod(104, 'Forged Chromoly 2.63 in Ballistic Joint', 'BF-BJ263', 99.99, [62], { url: '/forged-chromoly-2-63-in-ballistic-joint/', featured: true, sold: 900, weight: 1.6, related: [103, 108], kw: 'ball joint link joint',
    reviews: [{ id: 3, title: '', text: 'Best link joint on the market and the rebuild kits mean I never buy a new one. Ordered at noon, shipped same day.', rating: 5, name: 'Sam D.', status: 'approved', date_reviewed: '2026-10-20T00:00:00Z' }] }),
  prod(105, 'Adjustable Coil Buckets (Pair)', 'BF-ACB', 169.99, [68], { url: '/adjustable-coil-buckets-pair/', featured: true, sold: 80, weight: 9 }),
  prod(106, 'Carli 14-25 Ram 2500 Extended Rear Track Bar (CS-DATB-14-REAR)', 'CS-DATB-14-REAR', 569.99, [71], { url: '/carli-14-25-ram-2500-extended-rear-track-bar-cs-datb-14-rear/', brand: 3, weight: 22, track: 'none' }),
  prod(107, 'Jam Nut', 'BF-JN', 1.99, [66], { url: '/jam-nut/', sold: 2500, weight: .1, options: [['Thread', ['5/8"-18 RH', '5/8"-18 LH', '3/4"-16 RH', '3/4"-16 LH', '7/8"-14 RH', '7/8"-14 LH', '1-1/4"-12 RH']]], step: 1, vstock: i => (i === 3 ? 0 : 50), bulk: [{ quantity_min: 10, quantity_max: 24, type: 'percent', amount: 10 }, { quantity_min: 25, quantity_max: 0, type: 'percent', amount: 20 }] }),
  prod(108, 'Ballistic Joint Rebuild Kits (2.63" or 3.0")', 'BF-RBK', 15.99, [64], { url: '/ballistic-joint-rebuild-kits/', sold: 1200, weight: .4, options: [['Size', ['2.63"', '3.0"']]], step: 2 }),
  prod(109, 'Reducer Spacer/Weld Washer', 'BF-RS', 7.49, [67], { url: '/reducer-spacer-weld-washer/', sold: 700, weight: .1, stock: 2 }),
  prod(110, 'Axle Tube Shock Tabs (Flat Bottom)', 'BF-ATST', 11.99, [69], { url: '/axle-tube-shock-tabs-flat-bottom/', sold: 400, weight: .8, bulk: [{ quantity_min: 4, quantity_max: 0, type: 'price', amount: 1 }], options: [['Tube OD', ['3"', '3.5"']]], step: 3 }),
  prod(111, '14 Bolt Axle Truss', 'BF-14T', 289.99, [21, 26], { url: '/14-bolt-axle-truss/', sold: 60, weight: 28, sale: 249.99 }),
  prod(112, 'Dana 60 High Steer Arms', 'BF-D60HS', 419.99, [52, 28], { url: '/dana-60-high-steer-arms/', sold: 75, weight: 18 }),
  prod(113, 'Rockwell Steering Arm Kit', 'BF-RWSA', 599.99, [52, 30], { url: '/rockwell-steering-arm-kit/', sold: 22, weight: 30, stock: 0 }),
  prod(114, 'Toyota 8" Pinion Guard', 'BF-T8PG', 129.99, [24, 31], { url: '/toyota-8-pinion-guard/', sold: 50, weight: 6 }),
  prod(115, 'Weld-On Tube Adapter 1.75 x .250', 'BF-TA175', 12.99, [41], { url: '/weld-on-tube-adapter-175/', sold: 600, weight: .7, options: [['Thread', ['3/4"-16 RH', '3/4"-16 LH', '7/8"-14 RH', '7/8"-14 LH']]] }),
  prod(116, 'Ballistic Logo Tee', 'BF-TEE', 24.99, [91], { url: '/ballistic-logo-tee/', weight: .5, options: [['Size', ['S', 'M', 'L', 'XL', '2XL']]], free: true, imgs: 1 }),
  prod(117, 'ADS 2.5 Coilover Bump Stop', 'ADS-BS25', 389.99, [71], { url: '/ads-bump-stop-25/', brand: 2, weight: 7, imgs: 0 }),
  // more Dana 60 parts so the axle builder has something in every spot (test data only)
  prod(120, 'Dana 60 Front Truss', 'BF-D60FT', 199.99, [21, 28], { url: '/dana-60-front-truss/', sold: 90, weight: 24, fields: [{ id: 11, name: 'Material', value: '1/4 in. steel' }, { id: 12, name: 'Finish', value: 'Bare steel' }] }),
  prod(121, 'Dana 60 Rear Truss', 'BF-D60RT', 169.99, [21, 28], { url: '/dana-60-rear-truss/', sold: 70, weight: 22 }),
  prod(122, 'Universal Dana 60 Differential Cover', 'BF-D60C', 299.99, [22, 28], { url: '/universal-dana-60-differential-cover/', sold: 180, weight: 19, fields: [{ id: 13, name: 'Flange', value: '3/8 in. steel' }, { id: 14, name: 'Body', value: '1/4 in. steel' }] }),
  prod(123, 'Dana 60 Shave Kit', 'BF-D60SK', 499.99, [22, 28], { url: '/dana-60-shave-kit/', sold: 30, weight: 21, stock: 0 }),
  prod(124, 'Dana 60 Disc Brake Brackets (Pair)', 'BF-D60DB', 89.99, [28], { url: '/dana-60-disc-brake-brackets-pair/', sold: 55, weight: 5, options: [['Rotor', ['3/4 ton', '1 ton']]], step: 10 }),
  prod(125, 'Dana 60 Coil Bucket Kit', 'BF-D60CB', 189.99, [68, 28], { url: '/dana-60-coil-bucket-kit/', sold: 40, weight: 11 }),
  prod(126, 'Dana 60 Pinion Guard', 'BF-D60PG', 139.99, [24, 28], { url: '/dana-60-pinion-guard/', sold: 35, weight: 7 }),
  prod(127, 'Dana 60 Kingpin Spring Cap', 'BF-D60KP', 34.99, [28], { url: '/dana-60-kingpin-spring-cap/', sold: 25, weight: 1, imgs: 0 }),
  prod(128, 'Dana 60 Spacer Plate', 'BF-D60SP', 24.99, [28], { url: '/dana-60-spacer-plate/', sold: 12, weight: 1 }),
  prod(130, 'D60 Weld-On Axle Tube Seal Housing (test)', 'BF-D60TS', 44.99, [40], { url: '/d60-weld-on-axle-tube-seal-housing-test/', weight: 2 }),
  prod(131, 'Yukon Dana 60 Test Seal Not Filed', 'YUK-TEST-2', 9.99, [96], { url: '/yukon-dana-60-test-seal-not-filed/', brand: 4, weight: 1, track: 'none' }),
  prod(129, 'Yukon Chromoly Rear Axle Shaft (test)', 'YUK-TEST-1', 249.99, [96], { url: '/yukon-chromoly-rear-axle-shaft-test/', brand: 4, weight: 12, track: 'none' }),
  prod(118, 'Discontinued Old Bracket', 'BF-OLD', 9.99, [68], { url: '/old-bracket/', hidden: true })
];
const auth = (req, res, next) => req.get('x-auth-token') === 'test-token' ? next() : res.status(401).json({ title: 'Unauthorized' });
const page = (rows, req) => { const l = +req.query.limit || 50, pg = +req.query.page || 1; return { data: rows.slice((pg - 1) * l, pg * l), meta: { pagination: { total: rows.length, total_pages: Math.max(1, Math.ceil(rows.length / l)), current_page: pg } } }; };
const r = express.Router();
r.use(auth);
r.get('/v2/store', (req, res) => res.json({ name: 'Ballistic Fabrication', phone: '(520) 888-4441', address: '2010 W. McMillan St', domain: 'ballisticfabrication.com', currency: 'USD', logo: { url: '' } }));
r.get('/v3/catalog/categories', (req, res) => res.json(page(cats, req)));
r.get('/v3/catalog/brands', (req, res) => res.json(page(brands, req)));
// several storefronts share this BigCommerce account; channel 1 is the live Ballistic site (the test's fake live site), 2 is another brand's
r.get('/v3/channels', (req, res) => res.json({ data: [{ id: 1, name: 'Ballistic Fabrication', type: 'storefront', platform: 'bigcommerce', status: 'active' }, { id: 2, name: 'Other storefront (test)', type: 'storefront', platform: 'bigcommerce', status: 'active' }] }));
r.get('/v3/sites', (req, res) => res.json({ data: [{ id: 1000, channel_id: 1, url: process.env.MOCK_LIVE_URL || 'http://localhost:4392' }, { id: 1001, channel_id: 2, url: 'https://other-storefront.test' }] }));
r.get('/v3/catalog/products/channel-assignments', (req, res) => { const ch = String(req.query['channel_id:in'] || '1'); res.json(page(products.filter(p => ch === '1' ? p.id !== 131 : p.id === 131).map(p => ({ product_id: p.id, channel_id: +ch })), req)); });
r.get('/v3/catalog/products', (req, res) => { const want = req.query['id:in'] ? new Set(String(req.query['id:in']).split(',').map(Number)) : null; res.json(page(products.filter(p => !want || want.has(p.id)).map(({ _reviews, ...p }) => p), req)); });
r.get('/v3/catalog/products/:id/reviews', (req, res) => res.json(page(products.find(p => p.id === +req.params.id)?._reviews || [], req)));
r.get('/v2/blog/posts', (req, res) => res.json(+req.query.page > 1 ? [] : [{ id: 5, title: 'Test Driver Wins Again', url: '/blog/test-driver-wins-again/', body: '<p>Our test driver took first place on Ballistic joints.</p>', summary: '<p>First place on Ballistic joints&mdash;again.</p>', is_published: true, published_date_iso8601: '2025-03-09T18:00:00+0000' }]));
r.get('/v3/content/pages', (req, res) => res.json(page([
  { id: 1, name: 'Shipping & Returns', url: '/shipping-policy/', body: '<h2>Shipping</h2><p>Most in-stock orders ship within 1 business day from Tucson, AZ.</p><h2>Returns</h2><p>Unused parts can be returned within 30 days. Call us first for a return number.</p><p><img src="' + BASE + '/content/ship-map.png"></p>', is_visible: true, type: 'page', sort_order: 1 },
  { id: 2, name: 'About Us', url: '/about-us/', body: '<p>Ballistic Fabrication has built off-road parts in Tucson since 2005 — 9,000 square feet of laser, plasma, CNC and welding under one roof.</p>', is_visible: true, type: 'page', sort_order: 0 },
  { id: 3, name: 'Contact Us', url: '/contact-us/', body: '', is_visible: true, type: 'contact_form', sort_order: 2 },
  // hidden from BigCommerce's menu, but the live site still answers it by address
  { id: 6, name: 'Return & Refund Policy', url: '/return-and-refund-policies/', body: '<p>Unused parts can be returned within 30 days of delivery. Call us first for a return number and send the paperwork back with the parts.</p>', is_visible: false, type: 'page', sort_order: 4 },
  // another storefront in the same account has its own About Us at the same address, listed later
  { id: 4, name: 'About Us', url: '/about-us/', body: '<p>This is the other storefront (test) talking about itself.</p>', is_visible: true, type: 'page', sort_order: 0, channel_id: 2 },
  { id: 5, name: 'Other storefront warranty', url: '/other-storefront-warranty/', body: '<p>Warranty of the other storefront (test).</p>', is_visible: true, type: 'page', sort_order: 3, channel_id: 2 }].map(p => ({ channel_id: 1, ...p })), req)));
r.get('/v3/storefront/redirects', (req, res) => res.json(page([{ from_path: '/old-joint-page/', to_url: '/forged-chromoly-2-63-in-ballistic-joint/', site_id: 1000 },
  { from_path: '/old-joint-page/', to_url: 'https://other-storefront.test/their-page/', site_id: 1001 }, { from_path: '/other-storefront-old/', to_url: 'https://other-storefront.test/their-new/', site_id: 1001 }], req)));
r.get('/v2/customer_groups', (req, res) => res.json([{ id: 1, name: 'Retail', discount_rules: [] }, { id: 2, name: 'Dealer', discount_rules: [{ type: 'all', method: 'percent', amount: '22.0000' }] }]));
r.get('/v3/pricelists', (req, res) => res.json(page([{ id: 7, name: 'Dealer prices', active: true }], req)));
r.get('/v3/pricelists/assignments', (req, res) => res.json(page([{ price_list_id: 7, customer_group_id: 2 }], req)));
r.get('/v3/pricelists/:id/records', (req, res) => res.json(page([{ variant_id: products.find(p => p.id === 104).variants[0].id, product_id: 104, price: 69.5, sale_price: 0 }], req)));
r.get('/v3/customers', (req, res) => res.json(page([
  { id: 501, email: 'shop@desertrigs.com', first_name: 'Dana', last_name: 'Ruiz', company: 'Desert Rigs LLC', phone: '520-555-0100', customer_group_id: 2, tax_exempt_category: 'G', date_created: '2023-04-02T00:00:00Z', origin_channel_id: 2, addresses: [{ first_name: 'Dana', last_name: 'Ruiz', company: 'Desert Rigs LLC', address1: '400 E Speedway', city: 'Tucson', state_or_province: 'Arizona', postal_code: '85705', country_code: 'US', address_type: 'commercial' }] },
  { id: 502, email: 'jake@example.com', first_name: 'Jake', last_name: 'R', company: '', phone: '', customer_group_id: 1, addresses: [], origin_channel_id: 1 },
  { id: 503, email: 'other-storefront-buyer@example.com', first_name: 'Other', last_name: 'Storefront', company: '', phone: '', customer_group_id: 1, addresses: [], origin_channel_id: 2 }], req)));
r.get('/v2/orders', (req, res) => res.json(req.query.sort === 'id:desc' ? [{ id: 48211 }] : +req.query.page > 1 ? [] : [{ id: 48050, channel_id: 2, date_created: 'Mon, 02 Jun 2025 18:00:00 +0000', status: 'Shipped', customer_id: 503, billing_address: { first_name: 'Other', last_name: 'Storefront', email: 'other-storefront-buyer@example.com' }, subtotal_ex_tax: '10.00', shipping_cost_ex_tax: '0', total_tax: '0', total_inc_tax: '10.00', payment_method: 'Credit Card' }, { id: 48100, channel_id: 1, date_created: 'Tue, 03 Jun 2025 18:00:00 +0000', status: 'Shipped', customer_id: 501, billing_address: { first_name: 'Dana', last_name: 'Ruiz', email: 'shop@desertrigs.com', street_1: '400 E Speedway', city: 'Tucson', state: 'Arizona', zip: '85705', country_iso2: 'US' }, subtotal_ex_tax: '556.00', shipping_cost_ex_tax: '0.00', total_tax: '0.00', total_inc_tax: '556.00', payment_method: 'Credit Card', refunded_amount: '0' }, { id: 48211, channel_id: 1, date_created: 'Mon, 10 Nov 2025 18:00:00 +0000', status: 'Completed', customer_id: 502, billing_address: { first_name: 'Jake', last_name: 'R', email: 'jake@example.com' }, subtotal_ex_tax: '99.99', shipping_cost_ex_tax: '12', total_tax: '8', total_inc_tax: '119.99', payment_method: 'Credit Card' }].filter(o => !req.query.channel_id || +o.channel_id === +req.query.channel_id)));
r.get('/v2/orders/:id/products', (req, res) => res.json([{ product_id: 104, variant_id: products.find(p => p.id === 104).variants[0].id, name: 'Forged Chromoly 2.63 in Ballistic Joint', sku: 'BF-BJ263', quantity: +req.params.id === 48100 ? 8 : 1, price_inc_tax: '69.50', total_inc_tax: +req.params.id === 48100 ? '556.00' : '99.99', product_options: [] }]));
r.get('/v2/orders/:id/shipping_addresses', (req, res) => res.json([{ first_name: 'Dana', last_name: 'Ruiz', street_1: '400 E Speedway', city: 'Tucson', state: 'Arizona', zip: '85705', country_iso2: 'US', shipping_method: 'UPS Ground' }]));
// a stand-in ShipStation (rates only), for the UPS rate test: needs Basic auth, answers UPS services by weight
const ssAuth = (req, res) => { if (!/^Basic /.test(req.headers.authorization || '')) { res.status(401).json({ message: 'Unauthorized' }); return false; } return true; };
app.get('/ss/carriers', (req, res) => ssAuth(req, res) && res.json([{ code: 'ups', name: 'UPS' }, { code: 'stamps_com', name: 'USPS' }]));
app.get('/ss/warehouses', (req, res) => ssAuth(req, res) && res.json([{ isDefault: true, originAddress: { postalCode: '85705' } }]));
app.post('/ss/shipments/getrates', express.json(), (req, res) => {
  if (!ssAuth(req, res)) return;
  const q = req.body || {}, lb = (q.weight?.value || 0) / 16;
  if (q.toPostalCode === '00000') return res.status(400).json({ ExceptionMessage: 'Invalid postal code' });
  if (q.carrierCode !== 'ups') return res.json([{ serviceName: 'USPS Priority Mail', serviceCode: 'usps_priority_mail', shipmentCost: 9, otherCost: 0 }]);
  res.json([{ serviceName: 'UPS® Ground', serviceCode: 'ups_ground', shipmentCost: +(12 + lb * 0.4).toFixed(2), otherCost: q.residential ? 4.5 : 0 }, { serviceName: 'UPS 2nd Day Air®', serviceCode: 'ups_2nd_day_air', shipmentCost: +(28 + lb * 1.1).toFixed(2), otherCost: q.residential ? 4.5 : 0 }]);
});
app.use('/stores/test', r);
app.get('/img/:f', (req, res) => {
  const [pid, n] = req.params.f.replace('.svg', '').split('-').map(Number), c = colors[(pid + n) % colors.length];
  res.type('image/svg+xml').send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><rect width="400" height="400" fill="#fff"/><g transform="translate(200 200) rotate(${n * 25})"><rect x="-120" y="-34" width="240" height="68" rx="34" fill="${c}"/><circle cx="-120" cy="0" r="52" fill="${c}"/><circle cx="-120" cy="0" r="26" fill="#fff"/><circle cx="120" cy="0" r="40" fill="${c}"/><circle cx="120" cy="0" r="18" fill="#fff"/></g></svg>`);
});
app.get('/content/:f', (req, res) => res.type('image/svg+xml').send('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 120"><rect width="300" height="120" fill="#ddd"/><text x="20" y="66" font-size="20">Ship map</text></svg>'));
app.listen(P, () => console.log('mock BigCommerce on ' + P));
