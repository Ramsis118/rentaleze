# Launch features

Branch `feature/launch-features`. Covers pricing, availability, search, money rules, owner plans,
business invoicing, sales tax, operations (backups, errors, SEO, home-screen app) and CI.
Legal pages are not included yet.

## Pricing: day, week, month

Owners set a daily price and, optionally, a weekly (7 days) and monthly (30 days) price.
`src/utils/pricing.js` is shared by the server and the site: it picks the cheapest mix of days,
weeks and months for the rental length (it may price a few extra days as a week when that is
cheaper). The booking stores the breakdown in `price_breakdown`. Rules: weekly must be under 7×
daily, monthly under 30× daily and under the weekly rate scaled to 30 days.

## Availability calendar

- Booked dates come from confirmed bookings (`accepted`, `active`).
- Owners block dates on the listing's Edit page (`listing_blocks`). A block can't overlap a
  confirmed booking, can't be in the past, and can't be longer than 366 days.
- Ranges are `[start, end)`: `end` is the first free day. The calendar handles this for people;
  only API callers need to know it.
- Renters see the calendar on the listing page and can pick dates on it.
- `GET /api/listings/:id/availability`, `POST /api/listings/:id/blocks`, `DELETE /api/listings/:id/blocks/:blockId`.

## Search by distance

Listings need a pickup ZIP (offline lookup with the `zipcodes` package; only the city and state
are shown publicly). Search takes `near=<ZIP>&radius=<miles>` (1–250, default 25); results show
distance, Boosted listings first, then closest. The site remembers the renter's ZIP in the browser.

## Money rules (`server/services/moneyRules.js`)

| Rule | Value | Env override |
|---|---|---|
| Damage deposit | 20% of the item's replacement value; if none is set, 5 days of rent. **Not charged up front**: the card is saved at checkout and charged only if a damage claim is approved. | `DEPOSIT_PERCENT`, `DEPOSIT_FALLBACK_DAYS` |
| Late fee | 1.5× the daily price per late day, at most 14 days. Counted in Atlanta time from the return label's first scan (or the "returned" mark). Charged to the saved card; if that fails, an invoice is emailed. The owner gets their share. | `LATE_FEE_MULTIPLIER`, `LATE_FEE_MAX_DAYS` |
| Damage claims | When support approves an owner's claim: charge the saved card up to the deposit, invoice the rest, pay the owner. A renter's approved claim is refunded and taken off the owner's payout. | `FEE_INVOICE_DUE_DAYS` (invoice due days) |

### Cancellation policies (owner picks per listing; default Moderate)

| Policy | Renter cancels |
|---|---|
| Flexible | Full refund until 24 hours before the start |
| Moderate | Full refund until 5 days before, then 50% of the rental |
| Strict | 50% until 7 days before, then nothing |

The service fee is refunded only on a full refund; unused shipping is always refunded; tax is
refunded in proportion. If the owner or Rentaleze cancels, the renter gets everything back. If the
booking was never charged (still a request), the card hold is simply released. Renters see the
exact refund before they confirm (`GET /api/bookings/:id/cancel-preview`). Start time is midnight
Eastern on the start date.

## Owner plans (`server/services/plans.js`, `ownerPlans.js`)

| Plan | Price | What it does | Env override |
|---|---|---|---|
| Boost | $5 per week (1–4 weeks, stacks) | Listing shows first in search and is marked Featured | `BOOST_PRICE_WEEKLY` |
| Pro | $15 per month (Stripe subscription) | Owner fee 7% instead of 10%, unlimited live listings, Pro badge | `PRO_PRICE_MONTHLY`, `PRO_OWNER_FEE` |
| Free | – | Up to 10 live listings | `FREE_LISTING_LIMIT` |

Boost is on My Listings; Pro is on Payments & Payouts. Pro can be cancelled at the end of the
paid month. Admins are exempt from the listing limit.

## Business invoicing

An admin turns it on per person (Admin → Users → Allow invoicing: company name and terms of 7, 15,
30, 45 or 60 days). That person then sees "Pay by invoice" when booking. No card is taken; a
Stripe invoice is emailed to the company when the owner confirms (or right away for Instant
Book). Cancelling voids an unpaid invoice. If an invoice was already paid, the booking is marked
for support to refund by hand. No deposit applies to invoice bookings.

## Sales tax

Built but **off**. With `STRIPE_TAX=on`, checkout uses Stripe Tax (Stripe needs your tax
registrations set up first; get advice from an accountant on where Rentaleze must collect).
Optional product tax codes: `STRIPE_TAX_CODE_RENTAL`, `STRIPE_TAX_CODE_FEE`, `STRIPE_TAX_CODE_SHIPPING`.

## Operations (`server/services/ops.js`)

- **Backups:** a copy of the database is made every day and the newest 14 are kept (in a `backups`
  folder next to the database, on Render's disk). Admin → Backups & errors: back up now and
  download. Env: `BACKUP_DIR`, `BACKUP_KEEP`, `DISABLE_BACKUPS=true` to turn off.
  Downloading a backup now and then and keeping it off Render is still a good habit.
- **Error log:** server errors and browser errors (sent from `src/main.jsx`) are grouped in
  Admin → Backups & errors. In production, `ADMIN_EMAILS` get an email when a new error appears
  (at most one every 10 minutes).
- **Message alerts:** a new chat message notifies the other person unless they already have
  unread messages from that sender.
- **Search engines:** `/robots.txt` blocks all crawling until `SITE_INDEXABLE=true` (set it on
  launch day); `/sitemap.xml` lists live listings. Listing pages get their own title, description,
  share preview and structured data.
- **Home-screen app:** `/manifest.webmanifest` plus icons in `public/` (`icon-192.png`,
  `icon-512.png`, `icon-512-maskable.png`, `apple-touch-icon.png`, made from `favicon.svg`).

## CI

`.github/workflows/ci.yml` runs on every push and pull request: `npm ci`, the site build, and
the shipping, trust, help desk and records smoke tests. The Stripe suites (`smoke-payments`,
`smoke-launch`) run only if the repository has a `STRIPE_TEST_SECRET_KEY` secret holding an
`sk_test_` key; otherwise they are skipped.

## Tests

`node server/scripts/smoke-launch.js` (71 checks, Stripe test mode, throwaway database) covers
pricing, blocks, distance search, listing limit, deposits, cancellation refunds, late fees,
claims, invoicing, Boost, Pro, backups, errors and the SEO routes.

## Env vars added

`DEPOSIT_PERCENT`, `DEPOSIT_FALLBACK_DAYS`, `LATE_FEE_MULTIPLIER`, `LATE_FEE_MAX_DAYS`,
`FEE_INVOICE_DUE_DAYS`, `PRO_PRICE_MONTHLY`, `PRO_OWNER_FEE`, `BOOST_PRICE_WEEKLY`,
`FREE_LISTING_LIMIT`, `STRIPE_TAX`, `STRIPE_TAX_CODE_*`, `SITE_INDEXABLE`, `BACKUP_DIR`,
`BACKUP_KEEP`, `DISABLE_BACKUPS`. All are optional; the defaults are the values above.
