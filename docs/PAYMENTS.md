# Payments (Stripe)

Renters pay once, through Stripe Checkout. That one charge covers **rental + Rentaleze service fee + round-trip shipping**.

## How a booking moves

| Step | What happens to the money | Who hears about it |
|---|---|---|
| Renter clicks Book | Booking is `awaiting_payment`; renter goes to Stripe's payment page | Nobody yet. Owner can't see it |
| Renter finishes payment | Card is **held**, not charged (`authorized`) | Owner gets the request (or Instant Book alert) |
| Owner accepts | Hold is **captured**; send + return labels are bought | Renter |
| Owner declines / renter cancels before accepting | Hold **released**, nothing charged | Renter / owner |
| Cancelled after it was paid (renter, owner or help desk) | **Refunded** in full; unused labels voided | Both |
| Owner ignores a request for 6 days | Auto-declined, hold released (card holds expire after ~7 days) | Renter |
| Renter abandons the payment page | Page expires; dates free up again | Nobody |
| Rental completed | Owner is sent their share via Stripe Connect | Owner |

Instant Book listings are captured as soon as the renter pays. If the item ships, labels are bought right away.

**Owner payout** = rental × (1 − `OWNER_FEE`, default 10%). The service fee and the shipping money stay with Rentaleze. The shipping money pays for the ShipStation labels.

The help desk booking card shows the payment status (Card held / Paid / Released / Refunded / **Refund failed**), the owner payout and the Stripe payment ID. A support cancel releases or refunds automatically. "Refund failed" means someone has to look in the Stripe Dashboard.

## Settings (Render → Environment)

| Variable | What |
|---|---|
| `STRIPE_SECRET_KEY` | `sk_test_…` until launch. Live keys are refused unless `STRIPE_ALLOW_LIVE=true` |
| `VITE_STRIPE_PUBLISHABLE_KEY` | `pk_test_…` |
| `STRIPE_WEBHOOK_SECRET` | `whsec_…` from the webhook below |
| `OWNER_FEE` | Optional, default `0.10` |

## Webhook setup (one time, per mode)

1. Stripe Dashboard (Test mode on) → Developers → Webhooks → **Add endpoint**
2. URL: `https://beta.rentaleze.com/api/payments/webhook`
3. Events: `checkout.session.completed`, `checkout.session.expired`, `account.updated`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.voided`, `invoice.marked_uncollectible` (the subscription events keep Rentaleze Pro in sync; the invoice events track business invoices, late-fee invoices and damage invoices; see `docs/LAUNCH_FEATURES.md`)
4. Copy the **Signing secret** (`whsec_…`) into Render as `STRIPE_WEBHOOK_SECRET`

The beta password gate lets this URL through. Without the webhook, payments still work when the renter comes back to the site after paying. The webhook covers renters who close the tab, expired pages, and owners finishing payout setup.

## Testing

```
node server/scripts/smoke-payments.js
```

This runs 35 checks against Stripe **test mode** on a throwaway database: the charge amount and line items, hold, capture on accept, release on decline, refund on cancel, help desk refund, expired pages, and a signed and an unsigned webhook. It reads the test key from `STRIPE_SECRET_KEY` or a `.env` file, refuses live keys, and never prints the key.

To try the real payment page by hand, book something on the site and pay with Stripe's test card **4242 4242 4242 4242**, any future date, any CVC.
