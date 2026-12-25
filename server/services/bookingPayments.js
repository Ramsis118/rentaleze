import db from '../db/database.js'
import { stripe, paymentsEnabled, toCents, appUrl } from '../utils/stripe.js'
import { generateLabelsForBooking } from './shipping.js'
import { bookingEvent } from './notify.js'

// ─── How money moves (separate charges and transfers) ───────────────────────
//  1. Booking created  → status "awaiting_payment", renter sent to Stripe Checkout.
//     The card is only AUTHORIZED (held), not charged. Card saved for damage fees later.
//  2. Checkout done    → status "requested" (or "accepted" + captured for Instant Book).
//  3. Owner accepts    → hold is CAPTURED (money lands in the Rentaleze balance).
//     Owner declines / anyone cancels before capture → hold RELEASED.
//     Cancel after capture → REFUNDED.
//  4. Item returned    → Transfer of the owner's share to the owner's connected account
//     (or queued until the owner finishes payout setup).

const setBooking = (id, fields) => {
    const keys = Object.keys(fields)
    db.prepare(`UPDATE bookings SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
        .run(...keys.map(k => fields[k]), id)
}

export async function ensureCustomer(userId) {
    const user = db.prepare('SELECT id, email, first_name, last_name, stripe_customer_id FROM users WHERE id = ?').get(userId)
    if (user.stripe_customer_id) return user.stripe_customer_id
    const customer = await stripe.customers.create({
        email: user.email,
        name: `${user.first_name || ''} ${user.last_name || ''}`.trim() || undefined,
        metadata: { user_id: user.id }
    }, { idempotencyKey: `customer_${user.id}` })
    db.prepare('UPDATE users SET stripe_customer_id = ? WHERE id = ?').run(customer.id, user.id)
    return customer.id
}

// Create a Stripe-hosted Checkout page that holds (authorizes) the booking total
export async function createCheckout(booking, req) {
    const customer = await ensureCustomer(booking.user_id)
    const app = appUrl(req)
    const lines = [
        { name: `${booking.title} — ${booking.days} day${booking.days === 1 ? '' : 's'} (${booking.start_date} to ${booking.end_date})`, amount: booking.base_total },
        { name: 'Rentaleze service fee', amount: booking.service_fee },
        ...(booking.shipping_fee > 0 ? [{ name: 'Shipping', amount: booking.shipping_fee }] : [])
    ]
    const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        customer,
        client_reference_id: booking.id,
        // Payment methods come from Dashboard settings; Stripe hides any that can't do a hold
        line_items: lines.map(l => ({
            quantity: 1,
            price_data: { currency: 'usd', unit_amount: toCents(l.amount), product_data: { name: l.name.slice(0, 250) } }
        })),
        payment_intent_data: {
            capture_method: 'manual',            // hold now, charge when the owner accepts
            setup_future_usage: 'off_session',   // keep the card for damage / late fees
            transfer_group: `booking_${booking.id}`,
            description: `Rentaleze booking ${booking.id}`,
            metadata: { booking_id: booking.id, listing_id: booking.listing_id }
        },
        metadata: { booking_id: booking.id },
        expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
        success_url: `${app}/dashboard/bookings?checkout=success&booking=${booking.id}&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${app}/dashboard/bookings?checkout=cancelled&booking=${booking.id}`
    })
    setBooking(booking.id, { checkout_session_id: session.id })
    return session.url
}

// After Checkout (redirect or webhook): move the booking forward if the card hold succeeded.
// Safe to call more than once.
export async function syncCheckout(bookingId) {
    const booking = db.prepare('SELECT b.*, l.instant_book FROM bookings b JOIN listings l ON l.id = b.listing_id WHERE b.id = ?').get(bookingId)
    if (!booking || !booking.checkout_session_id) return booking
    const abandoned = ['cancelled', 'expired'].includes(booking.status) && !booking.payment_intent_id
    if (booking.status !== 'awaiting_payment' && !abandoned) return booking

    const session = await stripe.checkout.sessions.retrieve(booking.checkout_session_id, { expand: ['payment_intent'] })
    if (abandoned) {
        // Paid after the booking was cancelled/replaced: let go of the card hold
        if (session.payment_intent?.status === 'requires_capture') {
            await stripe.paymentIntents.cancel(session.payment_intent.id).catch(() => {})
            setBooking(booking.id, { payment_intent_id: session.payment_intent.id, payment_status: 'released' })
        }
        return booking
    }
    if (session.status === 'expired') {
        setBooking(booking.id, { status: 'expired', payment_status: 'none' })
        return booking
    }
    const pi = session.payment_intent
    if (!pi || pi.status !== 'requires_capture') return booking   // not finished yet

    // Claim the transition first so two syncs can't both run
    const next = booking.instant_book ? 'accepted' : 'requested'
    const claimed = db.prepare(`UPDATE bookings SET status = ?, payment_intent_id = ?, charge_id = ?, payment_status = 'authorized',
        updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'awaiting_payment'`)
        .run(next, pi.id, pi.latest_charge || null, booking.id)
    if (claimed.changes === 0) return booking

    if (booking.instant_book) {
        // Someone else may have booked these dates while this renter was paying
        const clash = db.prepare(`SELECT 1 FROM bookings WHERE listing_id = ? AND id != ? AND status IN ('accepted','active')
            AND start_date < ? AND end_date > ? LIMIT 1`).get(booking.listing_id, booking.id, booking.end_date, booking.start_date)
        if (clash) {
            await releasePayment({ ...booking, payment_intent_id: pi.id, payment_status: 'authorized' })
            setBooking(booking.id, { status: 'cancelled', cancelled_by: 'system', owner_note: 'Those dates were booked by someone else first. Your card was not charged.' })
            return booking
        }
        const charged = await capturePayment({ ...booking, payment_intent_id: pi.id, payment_status: 'authorized' })
        if (!charged.ok) {
            await releasePayment({ ...booking, payment_intent_id: pi.id, payment_status: 'authorized' })
            setBooking(booking.id, { status: 'cancelled', cancelled_by: 'system', owner_note: "We couldn't complete the payment, so the booking wasn't made. You were not charged." })
            return booking
        }
        // Instant Book + shipping: the money is in, so buy the send and return labels now
        if (booking.fulfillment === 'shipping') {
            await generateLabelsForBooking(booking.id).catch(err => console.error('Label generation error:', err))
        }
    }

    // The booking is real now: tell the owner (request or Instant Book) and the renter
    bookingEvent(booking.id, 'created', { actorId: booking.user_id })
    return booking
}

export async function capturePayment(booking) {
    if (!paymentsEnabled || booking.payment_status !== 'authorized') return { ok: true }
    try {
        const pi = await stripe.paymentIntents.capture(booking.payment_intent_id)
        setBooking(booking.id, { payment_status: 'captured', charge_id: pi.latest_charge || booking.charge_id })
        return { ok: true }
    } catch (err) {
        // Holds expire after about 7 days; Stripe then cancels the PaymentIntent
        const pi = await stripe.paymentIntents.retrieve(booking.payment_intent_id).catch(() => null)
        if (pi?.status === 'canceled') {
            setBooking(booking.id, { payment_status: 'released' })
            return { ok: false, expired: true, error: "The renter's card hold expired, so this request can't be accepted anymore." }
        }
        console.error('Capture failed:', err.message)
        return { ok: false, error: "We couldn't charge the renter's card. Please try again in a minute." }
    }
}

export async function releasePayment(booking) {
    if (!paymentsEnabled || booking.payment_status !== 'authorized') return
    try {
        await stripe.paymentIntents.cancel(booking.payment_intent_id)
    } catch (err) {
        if (err.code !== 'payment_intent_unexpected_state') console.error('Release failed:', err.message)
    }
    setBooking(booking.id, { payment_status: 'released' })
}

export async function refundPayment(booking) {
    if (!paymentsEnabled || booking.payment_status !== 'captured') return
    try {
        await stripe.refunds.create({ payment_intent: booking.payment_intent_id, metadata: { booking_id: booking.id } })
        setBooking(booking.id, { payment_status: 'refunded' })
    } catch (err) {
        console.error('Refund failed:', err.message)
        setBooking(booking.id, { payment_status: 'refund_failed' })   // needs a manual look in the Stripe Dashboard
    }
}

// Abandoned Checkout: stop the page from being usable
export async function expireCheckout(booking) {
    if (!paymentsEnabled || !booking.checkout_session_id) return
    try { await stripe.checkout.sessions.expire(booking.checkout_session_id) } catch { /* already finished or expired */ }
}

async function transfersActive(accountId) {
    const account = await stripe.accounts.retrieve(accountId)
    return account.capabilities?.transfers === 'active'
}

// Send the owner their share once the rental is complete
export async function payOwner(bookingId) {
    if (!paymentsEnabled) return
    const b = db.prepare(`SELECT b.*, u.stripe_account_id FROM bookings b JOIN listings l ON l.id = b.listing_id
        JOIN users u ON u.id = l.owner_id WHERE b.id = ?`).get(bookingId)
    if (!b || b.status !== 'completed' || b.payment_status !== 'captured' || b.transfer_id || !(b.owner_payout > 0)) return

    if (!b.stripe_account_id || !(await transfersActive(b.stripe_account_id))) {
        setBooking(b.id, { payout_status: 'waiting_for_owner' })
        return
    }
    try {
        const transfer = await stripe.transfers.create({
            amount: toCents(b.owner_payout),
            currency: 'usd',
            destination: b.stripe_account_id,
            transfer_group: `booking_${b.id}`,
            source_transaction: b.charge_id || undefined,   // waits for the charge's funds to be available
            description: `Rentaleze payout for booking ${b.id}`,
            metadata: { booking_id: b.id }
        }, { idempotencyKey: b.payout_status === 'failed' ? `transfer_${b.id}_${Date.now()}` : `transfer_${b.id}` })
        setBooking(b.id, { transfer_id: transfer.id, payout_status: 'paid' })
    } catch (err) {
        console.error('Transfer failed:', err.message)
        setBooking(b.id, { payout_status: 'failed' })
    }
}

// After an owner finishes payout setup, pay everything that was waiting
export async function payWaiting(ownerId) {
    const rows = db.prepare(`SELECT b.id FROM bookings b JOIN listings l ON l.id = b.listing_id
        WHERE l.owner_id = ? AND b.status = 'completed' AND b.payment_status = 'captured' AND b.transfer_id IS NULL
          AND (b.payout_status IS NULL OR b.payout_status IN ('waiting_for_owner','failed'))`).all(ownerId)
    for (const r of rows) await payOwner(r.id)
    return rows.length
}

// Card holds expire after about 7 days. A request the owner hasn't answered in 6 days is
// declined automatically: the hold is released and the renter is told. Runs with the reminders.
export async function expireStaleRequests() {
    if (!paymentsEnabled) return 0
    const rows = db.prepare(`SELECT * FROM bookings WHERE status = 'requested' AND payment_status = 'authorized'
        AND COALESCE(updated_at, created_at) < datetime('now', '-6 days')`).all()
    let n = 0
    for (const b of rows) {
        const claimed = db.prepare(`UPDATE bookings SET status = 'declined', cancelled_by = 'system',
            owner_note = 'The owner didn''t respond in time. The hold on your card was released.', updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND status = 'requested'`).run(b.id)
        if (!claimed.changes) continue
        await releasePayment(b)
        bookingEvent(b.id, 'decline')
        n++
    }
    return n
}
