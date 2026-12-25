// Automatic rental updates posted into the renter ↔ owner chat as "Rentaleze":
//   placed    – the rental is booked (after payment when Stripe is on)
//   shipped   – the send label is scanned by the carrier (or delivered, if no scan came first)
//   mail_back – the day before it's due: put it in the mail with the return label (or return it, for pickups)
//   returned  – the return label is delivered, or the owner marks it returned
// Each update is posted once per rental (booking_chat_updates).
import { v4 as uuidv4 } from 'uuid'
import db from '../db/database.js'

export const SYSTEM_USER_ID = 'rentaleze-system'

const day = (s) => (s ? new Date(`${s}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '')
const TRACK_URLS = {
    usps: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=',
    ups: 'https://www.ups.com/track?tracknum=',
    fedex: 'https://www.fedex.com/fedextrack/?trknbr=',
    fedex_walleted: 'https://www.fedex.com/fedextrack/?trknbr='
}

function load(bookingId) {
    return db.prepare(`
        SELECT b.*, l.title, l.owner_id, l.instant_book, r.first_name AS r_first, o.first_name AS o_first
        FROM bookings b JOIN listings l ON l.id = b.listing_id JOIN users r ON r.id = b.user_id JOIN users o ON o.id = l.owner_id
        WHERE b.id = ?`).get(bookingId)
}
function label(bookingId, direction) {
    const s = db.prepare(`SELECT * FROM shipments WHERE booking_id = ? AND direction = ? AND status = 'created' ORDER BY created_at DESC LIMIT 1`).get(bookingId, direction)
    if (!s) return null
    const carrier = (s.carrier_code || '').replace('_walleted', '').toUpperCase()
    const url = s.mode === 'live' && s.tracking_number && TRACK_URLS[s.carrier_code] ? TRACK_URLS[s.carrier_code] + encodeURIComponent(s.tracking_number) : null
    return { text: [carrier, s.tracking_number].filter(Boolean).join(' '), url, status: s.tracking_status }
}

function message(kind, b, opts = {}) {
    const ref = b.number ? `RZB-${b.number}` : 'Your rental'
    const shipped = b.fulfillment === 'shipping'
    switch (kind) {
        case 'placed': {
            const how = shipped ? `shipping to ${[b.shipping_city, b.shipping_state].filter(Boolean).join(', ') || 'the renter'}` : 'local pickup'
            const next = b.status === 'requested' ? ` Waiting for ${b.o_first} to accept.` : ' Confirmed.'
            return `Rental placed: ${ref} · ${b.title} · ${day(b.start_date)} – ${day(b.end_date)} (${b.days} day${b.days === 1 ? '' : 's'}), ${how}.${next}`
        }
        case 'shipped': {
            const l = label(b.id, 'outbound')
            const track = l?.text ? ` (${l.text})` : ''
            if (opts.delivered) return `Delivered: the ${b.title} arrived at ${b.r_first}'s address${track}. Enjoy the rental!`
            return `Shipped: the ${b.title} is on its way to ${b.r_first}${track}.${l?.url ? ` Track it: ${l.url}` : ''}`
        }
        case 'mail_back': {
            if (!shipped) return `Due back tomorrow (${day(b.end_date)}): ${b.r_first}, please return the ${b.title} to ${b.o_first} as arranged.`
            const l = label(b.id, 'return')
            return `Time to send it back: ${b.r_first}, please put the ${b.title} in the mail by ${day(b.end_date)} using the prepaid return label${l?.text ? ` (${l.text})` : ''}. You'll find the label on the rental page.`
        }
        case 'returned': {
            if (shipped && opts.viaTracking) {
                const l = label(b.id, 'return')
                return `Returned: the ${b.title} was delivered back to ${b.o_first}${l?.text ? ` (${l.text})` : ''}. Thanks, both!`
            }
            return `Returned: ${b.o_first} confirmed the ${b.title} is back. This rental is complete. Thanks, both!`
        }
        case 'late_fee': {
            if (!(b.late_fee > 0)) return null
            const how = b.late_fee_status === 'charged' ? 'charged to the card on file' : b.late_fee_status === 'invoiced' ? 'sent as an invoice' : 'due'
            return `Late return: the ${b.title} came back ${b.late_days} day${b.late_days === 1 ? '' : 's'} after ${day(b.end_date)}. Late fee of $${Number(b.late_fee).toFixed(2)} (1.5× the daily price per day) ${how}.`
        }
        default: return null
    }
}

// Post one update into the rental's chat (creates the chat if the two never messaged). Safe to call twice.
export function postRentalUpdate(bookingId, kind, opts = {}) {
    try {
        const b = load(bookingId)
        if (!b || b.owner_id?.startsWith('demo-')) return false
        const claimed = db.prepare('INSERT OR IGNORE INTO booking_chat_updates (booking_id, kind) VALUES (?, ?)').run(b.id, kind)
        if (!claimed.changes) return false
        const text = message(kind, b, opts)
        if (!text) return false

        let convo = db.prepare(`SELECT id FROM conversations WHERE listing_id = ?
            AND ((user1_id = ? AND user2_id = ?) OR (user1_id = ? AND user2_id = ?)) ORDER BY created_at LIMIT 1`)
            .get(b.listing_id, b.user_id, b.owner_id, b.owner_id, b.user_id)
        db.transaction(() => {
            if (!convo) {
                convo = { id: uuidv4() }
                db.prepare('INSERT INTO conversations (id, listing_id, user1_id, user2_id, last_message) VALUES (?, ?, ?, ?, ?)')
                    .run(convo.id, b.listing_id, b.user_id, b.owner_id, text.slice(0, 500))
            } else {
                db.prepare('UPDATE conversations SET last_message = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(text.slice(0, 500), convo.id)
            }
            db.prepare(`INSERT INTO messages (id, conversation_id, sender_id, text, sender_role) VALUES (?, ?, ?, ?, 'system')`)
                .run(uuidv4(), convo.id, SYSTEM_USER_ID, text)
        })()
        return true
    } catch (err) {
        console.error(`Chat update (${kind}) failed:`, err.message)
        return false
    }
}
