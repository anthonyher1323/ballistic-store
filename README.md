# Ballistic Fabrication store

The ballisticfabrication.com online store, built to replace BigCommerce. One Node app and one SQLite database on a Render disk. No monthly platform fee — you pay Render (~$7/mo + disk) and Stripe's card fees.

**What it does**
- Same product, category, brand and page addresses as the BigCommerce store, so Google rankings and old links keep working. Old BigCommerce-only links (`/cart.php`, `/login.php`, `/brands/Name.html`, saved 301 redirects) are forwarded.
- Copies everything from BigCommerce: categories, brands, products with options/variants, modifiers (e.g. finish + price add-ons), stock, photos, specs, videos, related products, reviews, web pages and redirects. Photos (including pictures inside descriptions) are downloaded to our own disk so they survive closing BigCommerce.
- Store: mega-menu, shop-by-axle/platform, instant search with part-number jump, filters (brand, price, in stock), sorting, product pages with option pickers that grey out sold-out combinations, live stock, zoom, reviews, structured data for Google, slide-out cart, free-pickup or ship choice, mobile sticky "Add to cart".
- Checkout: Stripe's embedded payment form (cards, Apple Pay, Google Pay). Prices are recalculated on the server. Shipping rates and free local pickup are set in Admin → Settings. Orders continue BigCommerce's order numbers.
- Orders: email receipt, "ready for pickup" and "shipped with tracking" emails, customer order-status page, staff alert email.
- Admin (`/admin`): dashboard, orders (ship, pickup, notes, refunds), products (price, stock, visibility, description), messages from the contact form, pages, settings, BigCommerce copy, backups, people, activity log.
- Protection: backups every 5 min / hourly / nightly, weekly restore test, restore-from-file button, off-site copy key for Google Drive, alert emails. Owner sign-in uses an emailed code on new devices.
- `GET /api/feed/orders?since=<order#>` with header `X-Feed-Key: <FEED_KEY>` lets Ballistic HQ pull web orders.

## Settings (Render → ballistic-store → Environment)

| Key | What |
|---|---|
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Owner login for /admin (created on first start) |
| `BC_STORE_HASH`, `BC_ACCESS_TOKEN` | BigCommerce API account (same as Ballistic HQ). Needs Products, Content and Store info read access |
| `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY` | Stripe API keys. Use `sk_test_`/`pk_test_` first, then live keys at launch |
| `STRIPE_WEBHOOK_SECRET` | Optional. Stripe → Developers → Webhooks → endpoint `https://<site>/stripe/webhook`, event `checkout.session.completed`. Without it the store still checks Stripe every 5 minutes |
| `PAYPAL_CLIENT_ID`, `PAYPAL_SECRET` | PayPal (PayPal balance, Pay Later, Venmo). developer.paypal.com → Apps & Credentials → Live → your app. Add `PAYPAL_ENV=sandbox` to test with sandbox keys. Affirm needs no key: turn it on in Stripe → Settings → Payment methods |
| `STRIPE_AUTOMATIC_TAX=1` or `STRIPE_TAX_RATE=txr_…` | Sales tax: Stripe Tax, or one fixed Arizona tax rate made in Stripe |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD` | Email sending (Google Workspace app password, same as Ballistic HQ) |
| `STAFF_EMAIL`, `OWNER_EMAIL` | Who gets new-order alerts / backup alerts |
| `PUBLIC_URL` | The site's address. Change to `https://ballisticfabrication.com` at launch |

## Launch checklist
1. Copy the catalog (happens on first start when the BigCommerce keys are set), check products and prices.
2. Set shipping rates, hours and the home page text in Admin → Settings.
3. Place a test order with Stripe test keys, then switch to live keys.
4. In Render → Settings → Custom Domains add `ballisticfabrication.com` and `www.ballisticfabrication.com`; point DNS where Render says. Change `PUBLIC_URL`.
5. Admin → Settings → Launch: turn on "Site is live" so Google indexes it. Submit `https://ballisticfabrication.com/sitemap.xml` in Google Search Console.
6. Run one last BigCommerce copy (stock levels), then stop using BigCommerce for products. Keep the BigCommerce account open (not paying for a plan if possible) for ~30 days for old order lookups.

## Local testing
```
node test/mock-bc.js & node test/mock-stripe.js &
DATA_DIR=./data PORT=4100 ADMIN_EMAIL=me@test.com ADMIN_PASSWORD=supersecret123 BC_STORE_HASH=test BC_ACCESS_TOKEN=test-token BC_API_BASE=http://localhost:9995 \
STRIPE_SECRET_KEY=sk_test_mock STRIPE_PUBLISHABLE_KEY=pk_test_mock STRIPE_API_BASE=http://localhost:9996 STRIPE_JS=http://localhost:9996/stripe.js npm start
```
