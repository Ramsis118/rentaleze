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
| Chat | The full renter â†” owner conversation about the item, with Rentaleze Support's messages marked |
| Timeline | Created, labels bought, tracking updates, received, returned, claims, insurance, cancellations, staff actions |

## Who sees what

- **Staff** (help desk â†’ open a booking): everything. They can add or edit the insurance policy, and every change is logged on the booking and noted on its open tickets.
- **Owner** (booking page): their item's serial number and value, their payout, both labels. The renter appears by first name and city only.
- **Renter** (booking page): what they paid, their address, tracking for both legs, the return label, the policy number. Never the owner's serial number, value or contact details.
- Staff notes on the policy are never shown to customers.

## Chat and Support

- Chats are kept per item and per pair of people, so a rental's chat is the renterâ€“owner conversation about that item. If the same two people rent the same item more than once, it's one ongoing thread.
- Staff read the whole log on the record, and can **Send as Support** into it. The message shows in both people's Messages page (highlighted, "Rentaleze Support Â· name"), both get an in-app notification and email, and the post is logged. If the two have never messaged, sending starts the conversation.
- Staff reading a chat doesn't mark messages read for the renter or owner.
- Renters and owners can read and reply to the chat from the rental record or the Messages page. Both places tell them Rentaleze Support can read the chat.
- Fixed in this change: replies on the Messages page used to fail ("Failed to send message"), because the page sent the conversation ID where the item ID belonged. Replies now go through `POST /api/messages/:conversationId`.

## Finding a record

The help desk search box and `GET /api/helpdesk/records/:ref` accept a booking # (RZB-â€¦), item # (RZI-â€¦), booking ID, tracking number, serial number, insurance policy # or insurance claim #.

## Spreadsheet

Admins: help desk â†’ **Export rentals** (optional date range and status). The file has one row per rental with every field above and opens in Excel or Google Sheets. Exports are logged. Values that look like spreadsheet formulas are made safe.

## Insurance today

Policies are entered by staff from the insurer's paperwork. There's no insurer connected yet, and the site still says "Damage protection coming soon". Once an insurer is chosen, its API can write policies through `savePolicy()` in `server/services/rentalRecord.js` at checkout.

## Test

```
node server/scripts/smoke-records.js   # 71 checks
```
