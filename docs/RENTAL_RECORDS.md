# Rental records

Every rental has one record that ties everything together:

| Part | What's in it |
|---|---|
| Numbers | Booking **RZB-100001**, item **RZI-100001** (given out in order, never reused; old rows numbered on first start) |
| People | Renter and owner: name, email, phone |
| Item | Title, category, condition, serial number, replacement value, packed size |
| Rental | Dates, days, pickup or shipped, received / returned times, ship-to address |
| Money | Rental, service fee, shipping, total, payment status, owner payout, Stripe IDs, label cost |
| Shipping | Send and return labels: carrier, service, tracking number + link, live status, label PDF |
| Insurance | Insurer, policy #, status, coverage, deductible, premium, who paid, dates, certificate, insurance claim # + status |
| Claims | Rentaleze damage/late claims and condition-photo counts |
| Timeline | Created, labels bought, tracking updates, received, returned, claims, insurance, cancellations, staff actions |

## Who sees what

- **Staff** (help desk → open a booking): everything. They can add or edit the insurance policy, and every change is logged on the booking and noted on its open tickets.
- **Owner** (booking page): their item's serial number and value, their payout, both labels. The renter appears by first name and city only.
- **Renter** (booking page): what they paid, their address, tracking for both legs, the return label, the policy number. Never the owner's serial number, value or contact details.
- Staff notes on the policy are never shown to customers.

## Finding a record

The help desk search box and `GET /api/helpdesk/records/:ref` accept a booking # (RZB-…), item # (RZI-…), booking ID, tracking number, serial number, insurance policy # or insurance claim #.

## Spreadsheet

Admins: help desk → **Export rentals** (optional date range and status). The file has one row per rental with every field above and opens in Excel or Google Sheets. Exports are logged. Values that look like spreadsheet formulas are made safe.

## Insurance today

Policies are entered by staff from the insurer's paperwork. There's no insurer connected yet, and the site still says "Damage protection coming soon". Once an insurer is chosen, its API can write policies through `savePolicy()` in `server/services/rentalRecord.js` at checkout.

## Test

```
node server/scripts/smoke-records.js   # 51 checks
```
