import { Router } from 'express'
import { v4 as uuidv4 } from 'uuid'
import db from '../db/database.js'
import { authenticate, isStaff } from '../middleware/auth.js'
import { getRentalRecord, bookingNo } from '../services/rentalRecord.js'
import {
    quoteShipping, validateAddress, generateLabelsForBooking, voidLabelsForBooking, getShipments
} from '../services/shipping.js'
import { bookingEvent } from '../services/notify.js'
import { paymentsEnabled } from '../utils/stripe.js'
import { priceRental } from '../../src/utils/pricing.js'
import { isUnavailable } from '../services/calendar.js'
import { ownerFeeFor } from '../services/plans.js'
import { cancellationQuote, depositFor, assessLateFee, invoiceTerms, issueBookingInvoice, cancelBookingInvoice, POLICIES } from '../services/moneyRules.js'
import { createCheckout, capturePayment, releasePayment, refundPayment, expireCheckout, payOwner } from '../services/bookingPayments.js'

const router = Router()

// With Stripe on, every booking starts as "awaiting_payment" until the renter's card is held
// at Checkout (see services/bookingPayments.js). Owners never see unpaid bookings.
const HIDDEN_FROM_OWNER = ['awaiting_payment', 'expired']

// ─── Booking lifecycle ──────────────────────────────────────────────────────
//   requested ──accept──▶ accepted ──pickup──▶ active ──return──▶ completed
//       │                    │
//       ├──decline──▶ declined
//       └──cancel───▶ cancelled ◀──cancel── (before pickup)
//
// Instant Book listings skip "requested" and start as "accepted".
// Dates are YYYY-MM-DD. start = pickup day, end = return day; days = end - start.
//
// Shipped rentals: the renter pays a round-trip shipping price estimated from the
// item's packed size. Once the booking is accepted, Rentaleze buys a send label and
// a return label through ShipStation (services/shipping.js). Cancelling voids them.

const RENTER_SERVICE_FEE = 0.12   // platform fee charged to the renter
const MAX_DAYS = 90
const BLOCKING = ['accepted', 'active']   // statuses that hold the item's calendar

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const toDay = (s) => Date.parse(`${s}T00:00:00Z`)
const todayUTC = () => new Date().toISOString().slice(0, 10)
const money = (n) => Math.round(n * 100) / 100

function validateDates(startDate, endDate) {
    if (!DATE_RE.test(startDate || '') || !DATE_RE.test(endDate || '')) return { error: 'Choose a start and end date.' }
    const start = toDay(startDate), end = toDay(endDate)
    if (Number.isNaN(start) || Number.isNaN(end)) return { error: 'Those dates are not valid.' }
    // Allow "today" in any US time zone (server runs on UTC)
    if (start < toDay(todayUTC()) - 86400000) return { error: 'The start date is in the past.' }
    const days = Math.round((end - start) / 86400000)
    if (days < 1) return { error: 'The end date must be after the start date.' }
    if (days > MAX_DAYS) return { error: `Rentals can be at most ${MAX_DAYS} days.` }
    return { days }
}

// Are these dates taken by a confirmed booking or blocked by the owner? Returns 'booked' | 'blocked' | null
function hasConflict(listingId, startDate, endDate, ignoreBookingId = '') {
    return isUnavailable(listingId, startDate, endDate, ignoreBookingId)
}
const conflictMessage = (why) => (why === 'blocked'
    ? "The owner isn't renting this out on some of those dates. Please choose different dates."
    : 'Those dates are already booked. Please choose different dates.')

const BOOKING_SELECT = `
    SELECT b.*, l.title, l.image, l.location, l.owner_id, l.owner_name, l.owner_avatar,
           r.first_name AS renter_first_name, r.last_name AS renter_last_name, r.avatar AS renter_avatar,
           o.first_name AS owner_first_name, o.last_name AS owner_last_name
    FROM bookings b
    JOIN listings l ON l.id = b.listing_id
    JOIN users r ON r.id = b.user_id
    JOIN users o ON o.id = l.owner_id
`

function toBooking(row, viewerId) {
    const role = row.owner_id === viewerId ? 'owner' : 'renter'
    const isDemo = row.owner_id?.startsWith('demo-')
    return {
        id: row.id,
        bookingNumber: bookingNo(row.number),
        listingId: row.listing_id,
        title: row.title,
        image: row.image,
        location: row.location,
        startDate: row.start_date,
        endDate: row.end_date,
        days: row.days,
        qty: row.qty,
        baseTotal: row.base_total,
        serviceFee: row.service_fee,
        shippingFee: row.shipping_fee,
        shippingEstimated: !!row.shipping_estimated,
        total: row.total,
        fulfillment: row.fulfillment,
        shipments: row.fulfillment === 'shipping' ? getShipments(row.id, role) : [],
        status: row.status === 'pending' ? 'requested' : row.status,
        intendedUse: row.intended_use,
        ownerNote: row.owner_note || null,
        cancelledBy: row.cancelled_by || null,
        createdAt: row.created_at,
        updatedAt: row.updated_at || row.created_at,
        role,
        ownerName: isDemo ? row.owner_name : `${row.owner_first_name} ${row.owner_last_name?.[0] || ''}.`,
        renterName: `${row.renter_first_name} ${row.renter_last_name?.[0] || ''}.`,
        renterAvatar: row.renter_avatar || null,
        renterId: row.user_id,
        ownerId: row.owner_id,
        actions: allowedActions(row, viewerId),
        pickedUpAt: row.picked_up_at || null,
        returnedAt: row.returned_at || null,
        // Trust: shown as badges on the bookings list
        openClaims: db.prepare(`SELECT COUNT(*) AS n FROM claims WHERE booking_id = ? AND status IN ('open','under_review')`).get(row.id).n,
        reviewed: !!db.prepare('SELECT 1 FROM reviews WHERE booking_id = ? AND user_id = ?').get(row.id, viewerId),
        paymentStatus: row.payment_status || 'none',
        priceBreakdown: (() => { try { return row.price_breakdown ? JSON.parse(row.price_breakdown) : null } catch { return null } })(),
        cancellationPolicy: row.cancellation_policy || 'moderate',
        depositAmount: row.deposit_amount || 0,
        taxAmount: row.tax_amount || 0,
        refundAmount: row.refund_amount ?? null,
        lateDays: row.late_days ?? null,
        lateFee: row.late_fee ?? null,
        lateFeeStatus: row.late_fee_status || null,
        payMethod: row.pay_method || 'card',
        invoiceStatus: row.invoice_status || null,
        ownerPayout: role === 'owner' ? (row.owner_payout ?? row.base_total) : undefined,
        payoutStatus: role === 'owner' ? (row.payout_status || null) : undefined
    }
}

// Which buttons each side may press right now
function allowedActions(row, viewerId) {
    const isOwner = row.owner_id === viewerId
    const isRenter = row.user_id === viewerId
    const status = row.status === 'pending' ? 'requested' : row.status
    const started = todayUTC() >= row.start_date
    const out = []
    if (status === 'awaiting_payment') return isRenter ? ['pay', 'cancel'] : []
    if (isOwner && status === 'requested') out.push('accept', 'decline')
    if ((isOwner || isRenter) && (status === 'requested' || (status === 'accepted' && !started))) out.push('cancel')
    if (isOwner && status === 'accepted') out.push('pickup')
    if (isOwner && status === 'active') out.push('return')
    return out
}

const getBookingRow = (id) => db.prepare(`${BOOKING_SELECT} WHERE b.id = ?`).get(id)

// ─── Routes ─────────────────────────────────────────────────────────────────

// Create a booking request (or an instant booking)
router.post('/', authenticate, async (req, res) => {
    try {
        const { listingId, startDate, endDate, qty, fulfillment, intendedUse, shippingName, shippingPhone, shippingAddress, shippingCity, shippingState, shippingZip } = req.body || {}
        if (!listingId) return res.status(400).json({ error: 'Missing listing.' })

        const userStatus = db.prepare('SELECT is_verified, phone_verified FROM users WHERE id = ?').get(req.user.id)
        if (!userStatus.is_verified || !userStatus.phone_verified) {
            return res.status(403).json({ error: 'You must complete ID and Phone Verification before renting items.' })
        }

        const listing = db.prepare('SELECT * FROM listings WHERE id = ?').get(listingId)
        if (!listing || listing.status !== 'active') return res.status(404).json({ error: 'Listing not found' })
        if (listing.owner_id === req.user.id) return res.status(400).json({ error: "You can't book your own item." })

        const { error, days } = validateDates(startDate, endDate)
        if (error) return res.status(400).json({ error })

        const taken = hasConflict(listing.id, startDate, endDate)
        if (taken) return res.status(409).json({ error: conflictMessage(taken) })

        // Approved business renters can pay by invoice instead of card
        const payByInvoice = req.body?.payMethod === 'invoice'
        if (payByInvoice && !invoiceTerms(req.user.id)) {
            return res.status(403).json({ error: 'Invoice billing is for approved business accounts. Contact Rentaleze Support to apply.' })
        }

        // One open request per renter per item at a time
        const open = db.prepare(`
            SELECT 1 FROM bookings WHERE listing_id = ? AND user_id = ? AND status IN ('requested','pending') AND start_date < ? AND end_date > ?
        `).get(listing.id, req.user.id, endDate, startDate)
        if (open) return res.status(409).json({ error: 'You already have a request for these dates.' })

        // An earlier unfinished checkout for the same item and dates is replaced by this one
        const stale = db.prepare(`SELECT * FROM bookings WHERE listing_id = ? AND user_id = ? AND status = 'awaiting_payment'
            AND start_date < ? AND end_date > ?`).all(listing.id, req.user.id, endDate, startDate)
        for (const s of stale) {
            await expireCheckout(s)
            db.prepare(`UPDATE bookings SET status = 'expired', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'awaiting_payment'`).run(s.id)
        }

        const quantity = Math.min(Math.max(parseInt(qty, 10) || 1, 1), 20)
        if (fulfillment === 'shipping' && !listing.shipping) return res.status(400).json({ error: 'This item is pickup only.' })
        const ship = fulfillment === 'shipping' ? 'shipping' : 'pickup'

        // Shipped rentals need a full delivery address (also used as the return label's sender)
        let shipTo = null
        let quote = { fee: 0, estimated: false }
        if (ship === 'shipping') {
            const renter = db.prepare('SELECT first_name, last_name, phone FROM users WHERE id = ?').get(req.user.id)
            const addr = validateAddress({
                name: shippingName || `${renter.first_name} ${renter.last_name}`,
                phone: shippingPhone || renter.phone,
                line1: shippingAddress, city: shippingCity, state: shippingState, zip: shippingZip
            }, 'Delivery address')
            if (addr.errors.length) return res.status(400).json({ error: addr.errors[0], errors: addr.errors })
            shipTo = addr.data
            quote = await quoteShipping(listing, shipTo)
        }

        // Cheapest mix of the daily / weekly / monthly prices (src/utils/pricing.js, same as the listing page)
        const price = priceRental({ days, daily: listing.price_per_day, weekly: listing.price_per_week, monthly: listing.price_per_month, qty: quantity })
        const baseTotal = price.total
        const serviceFee = money(baseTotal * RENTER_SERVICE_FEE)
        const shippingFee = money(quote.fee)
        const total = money(baseTotal + serviceFee + shippingFee)
        // Owner gets the rental price minus the owner fee (7% on Pro, 10% otherwise). The shipping
        // fee stays with Rentaleze, which pays for the prepaid ShipStation labels.
        const ownerPayout = money(baseTotal * (1 - ownerFeeFor(listing.owner_id)))
        const deposit = payByInvoice ? 0 : depositFor(listing)
        const viaCheckout = paymentsEnabled && !payByInvoice
        const status = viaCheckout ? 'awaiting_payment' : (listing.instant_book ? 'accepted' : 'requested')

        // Dates may have been taken while the shipping quote was loading
        const takenNow = hasConflict(listing.id, startDate, endDate)
        if (takenNow) return res.status(409).json({ error: conflictMessage(takenNow) })

        const bookingId = uuidv4()
        db.prepare(`
            INSERT INTO bookings (id, listing_id, user_id, start_date, end_date, days, qty, fulfillment, base_total, insurance,
                service_fee, shipping_fee, total, status, intended_use, shipping_name, shipping_phone, shipping_address,
                shipping_city, shipping_state, shipping_zip, shipping_estimated, owner_payout, payment_status, updated_at,
                price_breakdown, cancellation_policy, deposit_amount, pay_method)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'none', CURRENT_TIMESTAMP, ?, ?, ?, ?)
        `).run(bookingId, listing.id, req.user.id, startDate, endDate, days, quantity, ship, baseTotal, serviceFee, shippingFee,
            total, status, String(intendedUse || '').slice(0, 500), shipTo?.name || null, shipTo?.phone || null,
            shipTo?.line1 || '', shipTo?.city || '', shipTo?.state || '', shipTo?.zip || '', quote.estimated ? 1 : 0, ownerPayout,
            JSON.stringify(price), listing.cancellation_policy || 'moderate', deposit, payByInvoice ? 'invoice' : 'card')

        // Business renter on invoice terms: Instant Book is billed right away, requests when accepted
        if (payByInvoice) {
            if (status === 'accepted') {
                await issueBookingInvoice(bookingId)
                if (ship === 'shipping') await generateLabelsForBooking(bookingId).catch(err => console.error('Label generation error:', err))
            }
            bookingEvent(bookingId, 'created', { actorId: req.user.id })
            return res.status(201).json({ ...toBooking(getBookingRow(bookingId), req.user.id), checkoutUrl: null })
        }

        // Payments on: nothing happens (no owner alert, no labels) until the renter's card is held.
        // services/bookingPayments.js → syncCheckout() takes it from there.
        if (paymentsEnabled) {
            let checkoutUrl
            try {
                checkoutUrl = await createCheckout({ ...db.prepare('SELECT * FROM bookings WHERE id = ?').get(bookingId), title: listing.title }, req)
            } catch (err) {
                console.error('Checkout create error:', err.message)
                db.prepare('DELETE FROM bookings WHERE id = ?').run(bookingId)
                return res.status(502).json({ error: "We couldn't open the payment page. Please try again." })
            }
            return res.status(201).json({ ...toBooking(getBookingRow(bookingId), req.user.id), checkoutUrl })
        }

        // Payments off (local development): Instant Book + shipping buys labels right away
        if (ship === 'shipping' && status === 'accepted') {
            await generateLabelsForBooking(bookingId).catch(err => console.error('Label generation error:', err))
        }
        bookingEvent(bookingId, 'created', { actorId: req.user.id })
        res.status(201).json({ ...toBooking(getBookingRow(bookingId), req.user.id), checkoutUrl: null })
    } catch (error) {
        console.error('Create booking error:', error)
        res.status(500).json({ error: 'Failed to create booking' })
    }
})

// Bookings I made (as renter)
router.get('/my', authenticate, (req, res) => {
    try {
        const rows = db.prepare(`${BOOKING_SELECT} WHERE b.user_id = ? AND b.status != 'expired' ORDER BY b.start_date DESC, b.created_at DESC`).all(req.user.id)
        res.json(rows.map(r => toBooking(r, req.user.id)))
    } catch (error) {
        console.error('Get bookings error:', error)
        res.status(500).json({ error: 'Failed to fetch bookings' })
    }
})

// Bookings on my items (as owner)
router.get('/rentals', authenticate, (req, res) => {
    try {
        // Also hide bookings the renter dropped before paying (they never reached the owner)
        const rows = db.prepare(`${BOOKING_SELECT} WHERE l.owner_id = ? AND b.status NOT IN (${HIDDEN_FROM_OWNER.map(() => '?').join(',')})
            AND NOT (b.status = 'cancelled' AND b.checkout_session_id IS NOT NULL AND b.payment_intent_id IS NULL)
            ORDER BY CASE WHEN b.status IN ('requested','pending') THEN 0 ELSE 1 END, b.start_date DESC`).all(req.user.id, ...HIDDEN_FROM_OWNER)
        res.json(rows.map(r => toBooking(r, req.user.id)))
    } catch (error) {
        console.error('Get rentals error:', error)
        res.status(500).json({ error: 'Failed to fetch rentals' })
    }
})

// What cancelling right now would refund (shown before the renter or owner confirms)
router.get('/:id/cancel-preview', authenticate, (req, res) => {
    const row = getBookingRow(req.params.id)
    if (!row) return res.status(404).json({ error: 'Booking not found' })
    if (row.user_id !== req.user.id && row.owner_id !== req.user.id) return res.status(403).json({ error: 'Not authorized' })
    const by = row.owner_id === req.user.id ? 'owner' : 'renter'
    const q = cancellationQuote(row, by)
    const policy = POLICIES[q.policy] || POLICIES.moderate
    res.json({ ...q, by, policyLabel: policy.label, policySummary: policy.summary, ownerShare: by === 'owner' ? q.ownerShare : undefined })
})

// One booking (renter or owner only)
// The full rental record for the renter or owner (staff use the help desk version)
router.get('/:id/record', authenticate, (req, res) => {
    const row = db.prepare('SELECT b.user_id, l.owner_id FROM bookings b JOIN listings l ON l.id = b.listing_id WHERE b.id = ?').get(req.params.id)
    if (!row) return res.status(404).json({ error: 'Booking not found' })
    const view = row.owner_id === req.user.id ? 'owner' : row.user_id === req.user.id ? 'renter' : isStaff(req.user) ? 'staff' : null
    if (!view) return res.status(403).json({ error: 'Not authorized' })
    res.json(getRentalRecord(req.params.id, view))
})

router.get('/:id', authenticate, (req, res) => {
    try {
        const row = getBookingRow(req.params.id)
        if (!row) return res.status(404).json({ error: 'Booking not found' })
        if (row.user_id !== req.user.id && row.owner_id !== req.user.id) return res.status(403).json({ error: 'Not authorized' })
        res.json(toBooking(row, req.user.id))
    } catch (error) {
        console.error('Get booking error:', error)
        res.status(500).json({ error: 'Failed to fetch booking' })
    }
})

// Status changes: accept | decline | cancel | pickup | return
const TRANSITIONS = {
    accept: 'accepted',
    decline: 'declined',
    cancel: 'cancelled',
    pickup: 'active',
    return: 'completed'
}

router.put('/:id/:action', authenticate, async (req, res) => {
    try {
        const { action } = req.params
        if (!TRANSITIONS[action]) return res.status(404).json({ error: 'Not found' })

        const row = getBookingRow(req.params.id)
        if (!row) return res.status(404).json({ error: 'Booking not found' })
        if (row.user_id !== req.user.id && row.owner_id !== req.user.id) return res.status(403).json({ error: 'Not authorized' })

        if (!allowedActions(row, req.user.id).includes(action)) {
            return res.status(400).json({ error: `This booking can't be ${TRANSITIONS[action]} right now.` })
        }
        if (action === 'accept') {
            const why = hasConflict(row.listing_id, row.start_date, row.end_date, row.id)
            if (why) return res.status(409).json({ error: why === 'blocked' ? 'You blocked some of these dates on your calendar. Unblock them first, or decline.' : 'You already accepted another booking for these dates.' })
        }
        // Cancellation policy: worked out before the status changes
        const cancelQuote = action === 'cancel'
            ? cancellationQuote(row, row.owner_id === req.user.id ? 'owner' : 'renter')
            : action === 'decline' ? cancellationQuote(row, 'owner') : null

        const note = String(req.body?.note || '').trim().slice(0, 300) || null
        const cancelledBy = action === 'cancel' ? (row.owner_id === req.user.id ? 'owner' : 'renter') : row.cancelled_by

        // Guard against two clicks racing: only update if the status is still what we checked
        const result = db.prepare(`
            UPDATE bookings SET status = ?, cancelled_by = ?, owner_note = COALESCE(?, owner_note), updated_at = CURRENT_TIMESTAMP,
                picked_up_at = CASE WHEN ? = 'active' THEN CURRENT_TIMESTAMP ELSE picked_up_at END,
                returned_at = CASE WHEN ? = 'completed' THEN CURRENT_TIMESTAMP ELSE returned_at END
            WHERE id = ? AND status = ?
        `).run(TRANSITIONS[action], cancelledBy, note, TRANSITIONS[action], TRANSITIONS[action], row.id, row.status)
        if (result.changes === 0) return res.status(409).json({ error: 'This booking was just updated. Please refresh.' })

        // 1. Money follows the status change (the status was claimed above, so this runs once)
        if (action === 'accept') {
            const charged = await capturePayment(row)
            if (!charged.ok) {
                // Undo the accept: an expired hold ends the request, any other error lets the owner retry
                db.prepare(`UPDATE bookings SET status = ?, cancelled_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
                    .run(charged.expired ? 'cancelled' : row.status, charged.expired ? 'system' : row.cancelled_by, row.id)
                if (charged.expired) bookingEvent(row.id, 'cancel', { bySupport: true, reason: 'The card hold expired before the request was accepted.' })
                return res.status(402).json({ error: charged.error, booking: toBooking(getBookingRow(row.id), req.user.id) })
            }
            if (row.pay_method === 'invoice') await issueBookingInvoice(row.id)   // business renter: bill now
        } else if (action === 'decline' || action === 'cancel') {
            if (row.status === 'awaiting_payment') await expireCheckout(row)
            if (row.pay_method === 'invoice') {
                await cancelBookingInvoice(row, cancelQuote)
            } else {
                await releasePayment(row)                     // a held (uncaptured) card: released in full
                await refundPayment(row, cancelQuote.refund)  // a captured payment: refunded per the policy
                // Part of the rental kept under the policy → the owner gets their share of it
                if (cancelQuote.charged && !cancelQuote.full && cancelQuote.ownerShare > 0) {
                    db.prepare('UPDATE bookings SET owner_payout = ? WHERE id = ?').run(cancelQuote.ownerShare, row.id)
                    await payOwner(row.id).catch(err => console.error('Payout error:', err.message))
                } else if (cancelQuote.charged && !cancelQuote.full) {
                    db.prepare('UPDATE bookings SET owner_payout = 0 WHERE id = ?').run(row.id)
                }
            }
        } else if (action === 'return') {
            await assessLateFee(row.id).catch(err => console.error('Late fee error:', err.message))   // before payout, so the owner's share is included
            await payOwner(row.id).catch(err => console.error('Payout error:', err.message))
        }

        // 2. Shipping labels: buy once the money is in, void on cancel/decline
        if (row.fulfillment === 'shipping') {
            if (action === 'accept') {
                await generateLabelsForBooking(row.id).catch(err => console.error('Label generation error:', err))
            } else if (action === 'cancel' || action === 'decline') {
                await voidLabelsForBooking(row.id).catch(err => console.error('Label void error:', err))
            }
        }

        // 3. Tell the other side (an unpaid checkout never reached the owner, so no alert for it)
        if (row.status !== 'awaiting_payment') bookingEvent(row.id, action, { actorId: req.user.id, reason: note })

        res.json(toBooking(getBookingRow(row.id), req.user.id))
    } catch (error) {
        console.error('Booking action error:', error)
        res.status(500).json({ error: 'Failed to update booking' })
    }
})

export default router
