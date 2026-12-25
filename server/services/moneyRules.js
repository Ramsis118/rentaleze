// Rentaleze money rules (decided Dec 24, 2026):
//   Cancellation: the owner picks a policy per listing.
//     Flexible  full refund until 24 hours before the start, then nothing.
//     Moderate  full refund until 5 days before the start, then 50%.
//     Strict    50% refund until 7 days before the start, then nothing.
//     The service fee comes back only with a full refund. Unused shipping always comes back.
//     The owner, support or the system cancelling = full refund.
//   Deposit: Rentaleze sets it at 20% of the item's replacement value (5 days' rent if no value),
//     nothing is held — the saved card is charged only if a damage claim is approved.
//   Late return: 1.5 × the daily price per late day, charged to the saved card (invoice if that fails).
//   Approved damage claim: renter's card is charged up to the deposit, the rest is invoiced;
//     the owner is paid the approved amount as it's collected.
import db from '../db/database.js'
import { stripe, paymentsEnabled, toCents } from '../utils/stripe.js'
import { ownerFeeFor } from './plans.js'

const money = (n) => Math.round(n * 100) / 100
const num = (v, d) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d)

export const RULES = {
    depositPercent: num(process.env.DEPOSIT_PERCENT, 0.20),
    depositFallbackDays: num(process.env.DEPOSIT_FALLBACK_DAYS, 5),
    lateFeeMultiplier: num(process.env.LATE_FEE_MULTIPLIER, 1.5),
    lateFeeMaxDays: num(process.env.LATE_FEE_MAX_DAYS, 14),   // after that it's a missing-item claim
    invoiceDueDays: num(process.env.FEE_INVOICE_DUE_DAYS, 7)
}

export const POLICIES = {
    flexible: { label: 'Flexible', summary: 'Full refund until 24 hours before the rental starts. No refund after that.', fullUntilHours: 24, before: 1, after: 0 },
    moderate: { label: 'Moderate', summary: 'Full refund until 5 days before the rental starts. 50% back after that.', fullUntilHours: 120, before: 1, after: 0.5 },
    strict: { label: 'Strict', summary: '50% refund until 7 days before the rental starts. No refund after that.', fullUntilHours: 168, before: 0.5, after: 0 }
}
export const policyOf = (key) => POLICIES[key] || POLICIES.moderate

// Rentals start at the beginning of the start day, Atlanta time
const startsAt = (startDate) => Date.parse(`${startDate}T00:00:00-05:00`)

const setBooking = (id, fields) => {
    const keys = Object.keys(fields)
    if (!keys.length) return
    db.prepare(`UPDATE bookings SET ${keys.map(k => `${k} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(...keys.map(k => fields[k]), id)
}

// ─── Deposit ───
export function depositFor(listing) {
    const value = Number(listing.item_value) || 0
    const amount = value > 0 ? value * RULES.depositPercent : (Number(listing.price_per_day) || 0) * RULES.depositFallbackDays
    return Math.round(amount)
}

// ─── Cancellation ───
// What a cancellation refunds right now. `by` = renter | owner | support | system
export function cancellationQuote(b, by, at = Date.now()) {
    const paid = money((b.base_total || 0) + (b.service_fee || 0) + (b.shipping_fee || 0) + (b.tax_amount || 0))
    // Not charged yet (request not accepted, or unpaid): the hold is simply released
    if (['awaiting_payment', 'requested'].includes(b.status) || b.payment_status === 'authorized' || !b.payment_status || b.payment_status === 'none') {
        return { refund: paid, kept: 0, percent: 100, ownerShare: 0, policy: b.cancellation_policy || 'moderate', full: true, charged: false,
            explanation: b.status === 'requested' ? 'The owner hasn’t accepted yet, so your card hold is released in full.' : 'Nothing has been charged.' }
    }
    const policy = policyOf(b.cancellation_policy)
    let pct = 1
    if (by === 'renter') {
        const hoursLeft = (startsAt(b.start_date) - at) / 3600000
        pct = hoursLeft >= policy.fullUntilHours ? policy.before : policy.after
    }
    const full = pct >= 1
    const rentalBack = money((b.base_total || 0) * pct)
    const feeBack = full ? (b.service_fee || 0) : 0
    const shippingBack = b.shipping_fee || 0                // labels are voided, so shipping comes back
    const preTax = money(rentalBack + feeBack + shippingBack)
    const preTaxPaid = money(paid - (b.tax_amount || 0))
    const taxBack = b.tax_amount ? money((b.tax_amount || 0) * (preTaxPaid ? preTax / preTaxPaid : 0)) : 0
    const refund = money(preTax + taxBack)
    const keptRental = money((b.base_total || 0) - rentalBack)
    const fee = b.owner_payout != null && b.base_total ? 1 - b.owner_payout / b.base_total : ownerFeeFor(b.owner_id || '')
    const ownerShare = money(keptRental * (1 - fee))
    const pctLabel = Math.round(pct * 100)
    let explanation
    if (by !== 'renter') explanation = 'Cancelled by the owner or Rentaleze, so the renter gets everything back.'
    else if (full) explanation = `${policy.label} policy: you're cancelling early enough for a full refund.`
    else if (pct > 0) explanation = `${policy.label} policy: ${pctLabel}% of the rental comes back. The service fee isn't refunded; shipping is.`
    else explanation = `${policy.label} policy: it's too close to the start for a rental refund. Unused shipping still comes back.`
    return { refund, kept: money(paid - refund), percent: pctLabel, ownerShare, policy: b.cancellation_policy || 'moderate', full, charged: true, explanation }
}

// ─── Stripe helpers ───
async function customerFor(userId) {
    const { ensureCustomer } = await import('./bookingPayments.js')
    return ensureCustomer(userId)
}

// Charge the renter's saved card without them present. Returns { ok, id } or { ok: false, error }
export async function chargeSavedCard(b, amount, { description, metadata = {}, key }) {
    if (!paymentsEnabled || !b.payment_method_id || !(amount > 0)) return { ok: false, error: 'no saved card' }
    try {
        const customer = await customerFor(b.user_id)
        const pi = await stripe.paymentIntents.create({
            amount: toCents(amount), currency: 'usd', customer, payment_method: b.payment_method_id,
            off_session: true, confirm: true, description, transfer_group: `booking_${b.id}`,
            metadata: { booking_id: b.id, ...metadata }
        }, { idempotencyKey: key })
        return pi.status === 'succeeded' ? { ok: true, id: pi.id, chargeId: pi.latest_charge || null } : { ok: false, error: pi.status, id: pi.id }
    } catch (err) {
        return { ok: false, error: err.code || err.message }
    }
}

// Email the renter a Stripe invoice (card failed, no card, or business billing)
export async function sendInvoice(userId, items, { daysUntilDue = RULES.invoiceDueDays, metadata = {}, description } = {}) {
    if (!paymentsEnabled) return { ok: false, error: 'payments off' }
    try {
        const customer = await customerFor(userId)
        const invoice = await stripe.invoices.create({
            customer, collection_method: 'send_invoice', days_until_due: daysUntilDue, description,
            pending_invoice_items_behavior: 'exclude', metadata, auto_advance: true
        })
        for (const it of items) {
            if (!(it.amount > 0)) continue
            await stripe.invoiceItems.create({ customer, invoice: invoice.id, amount: toCents(it.amount), currency: 'usd', description: it.description.slice(0, 250), metadata })
        }
        const finalized = await stripe.invoices.finalizeInvoice(invoice.id)
        await stripe.invoices.sendInvoice(invoice.id).catch(() => {})   // test mode may not email
        return { ok: true, id: finalized.id, url: finalized.hosted_invoice_url || null, total: (finalized.total || 0) / 100 }
    } catch (err) {
        console.error('Invoice failed:', err.message)
        return { ok: false, error: err.message }
    }
}

// Pay an owner money collected from the renter (late fee share or approved claim)
export async function transferToOwner(ownerId, amount, { bookingId, key, description, sourceCharge }) {
    if (!paymentsEnabled || !(amount > 0)) return { ok: false, waiting: false }
    const owner = db.prepare('SELECT stripe_account_id FROM users WHERE id = ?').get(ownerId)
    if (!owner?.stripe_account_id) return { ok: false, waiting: true }
    try {
        const t = await stripe.transfers.create({
            amount: toCents(amount), currency: 'usd', destination: owner.stripe_account_id, transfer_group: `booking_${bookingId}`,
            description, metadata: { booking_id: bookingId }, ...(sourceCharge ? { source_transaction: sourceCharge } : {})
        }, { idempotencyKey: key })
        return { ok: true, id: t.id }
    } catch (err) {
        console.error('Owner transfer failed:', err.message)
        return { ok: false, waiting: /capabilit|payouts|account/i.test(err.message) }
    }
}

// ─── Late fees ───
// The day the item went back: the return label's first scan (shipped) or when the owner marked it returned
function returnedOn(b) {
    if (b.fulfillment === 'shipping') {
        const s = db.prepare(`SELECT first_scan_at FROM shipments WHERE booking_id = ? AND direction = 'return' AND first_scan_at IS NOT NULL ORDER BY first_scan_at LIMIT 1`).get(b.id)
        if (s) return s.first_scan_at
    }
    return b.returned_at || null
}
const easternDay = (ts) => new Date(Date.parse(String(ts).replace(' ', 'T') + (String(ts).includes('Z') || String(ts).includes('+') ? '' : 'Z')) - 5 * 3600000).toISOString().slice(0, 10)

export function lateDaysFor(b) {
    const back = returnedOn(b)
    if (!back) return null
    const day = easternDay(back)
    const late = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${b.end_date}T00:00:00Z`)) / 864e5)
    return Math.max(0, late)
}

// Charge the late fee once the return is known. Safe to call more than once.
export async function assessLateFee(bookingId) {
    const b = db.prepare('SELECT b.*, l.price_per_day, l.owner_id, l.title FROM bookings b JOIN listings l ON l.id = b.listing_id WHERE b.id = ?').get(bookingId)
    if (!b || b.late_fee_status) return null
    const days = lateDaysFor(b)
    if (days == null) return null
    if (days === 0) { setBooking(b.id, { late_days: 0 }); return { days: 0, fee: 0 } }
    const charged = Math.min(days, RULES.lateFeeMaxDays)
    const fee = money(charged * b.price_per_day * RULES.lateFeeMultiplier * (b.qty || 1))
    const claimed = db.prepare(`UPDATE bookings SET late_days = ?, late_fee = ?, late_fee_status = 'pending', updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND late_fee_status IS NULL`).run(days, fee, b.id)
    if (!claimed.changes) return null

    const description = `Late return: ${b.title}, ${days} day${days === 1 ? '' : 's'} late (RZB-${b.number})`
    let status = 'unpaid'
    let ref = null
    if (paymentsEnabled) {
        const card = await chargeSavedCard(b, fee, { description, metadata: { kind: 'late_fee' }, key: `late_${b.id}` })
        if (card.ok) { status = 'charged'; ref = card.id; await payOwnerLateShare(b, fee, card.chargeId) }
        else {
            const inv = await sendInvoice(b.user_id, [{ description, amount: fee }], { metadata: { booking_id: b.id, kind: 'late_fee' }, description })
            if (inv.ok) { status = 'invoiced'; ref = inv.id } else status = 'failed'
        }
    }
    setBooking(b.id, { late_fee_status: status, late_fee_ref: ref })
    const { postRentalUpdate } = await import('./chatUpdates.js')
    postRentalUpdate(b.id, 'late_fee')
    const { safeNotify } = await import('./notify.js')
    safeNotify(b.user_id, 'late_fee', { ...b, late_days: days, late_fee: fee, late_fee_status: status })
    return { days, fee, status }
}

export async function payOwnerLateShare(b, fee, sourceCharge) {
    const share = money(fee * (1 - ownerFeeFor(b.owner_id)))
    const fresh = db.prepare('SELECT transfer_id, owner_payout FROM bookings WHERE id = ?').get(b.id)
    if (!fresh.transfer_id) {
        // Not paid out yet: add it to the owner's payout for this rental
        setBooking(b.id, { owner_payout: money((fresh.owner_payout || 0) + share) })
        return
    }
    await transferToOwner(b.owner_id, share, { bookingId: b.id, key: `transfer_late_${b.id}`, description: `Late fee share for RZB-${b.number}`, sourceCharge })
}

// ─── Approved claims ───
// Owner's claim against the renter: card up to the deposit, invoice for the rest, owner paid as collected.
// Renter's claim against the owner: refund the renter from what they paid, taken out of the owner's payout.
export async function collectClaim(claimId) {
    const c = db.prepare('SELECT * FROM claims WHERE id = ?').get(claimId)
    if (!c || c.status !== 'resolved' || !(c.amount_approved > 0) || c.charge_status) return null
    const b = db.prepare('SELECT b.*, l.owner_id, l.title FROM bookings b JOIN listings l ON l.id = b.listing_id WHERE b.id = ?').get(c.booking_id)
    const setClaim = (f) => {
        const k = Object.keys(f)
        db.prepare(`UPDATE claims SET ${k.map(x => `${x} = ?`).join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(...k.map(x => f[x]), c.id)
    }
    if (!paymentsEnabled) { setClaim({ charge_status: 'not_collected' }); return { status: 'not_collected' } }
    const amount = c.amount_approved
    const label = `${c.type.replace(/_/g, ' ')} claim — ${b.title} (RZB-${b.number})`

    if (c.filer_role === 'renter') {
        const paidSoFar = money((b.base_total || 0) + (b.service_fee || 0) + (b.shipping_fee || 0) + (b.tax_amount || 0) - (b.refund_amount || 0))
        const refund = Math.min(amount, paidSoFar)
        try {
            const r = await stripe.refunds.create({ payment_intent: b.payment_intent_id, amount: toCents(refund), metadata: { booking_id: b.id, claim_id: c.id } }, { idempotencyKey: `claim_refund_${c.id}` })
            setBooking(b.id, { refund_amount: money((b.refund_amount || 0) + refund) })
            // Comes out of the owner's share: lower the pending payout, or pull it back if already paid
            if (!b.transfer_id) setBooking(b.id, { owner_payout: Math.max(0, money((b.owner_payout || 0) - refund)) })
            else await stripe.transfers.createReversal(b.transfer_id, { amount: Math.min(toCents(refund), toCents(b.owner_payout || 0)), metadata: { claim_id: c.id } }, { idempotencyKey: `claim_reversal_${c.id}` }).catch(err => console.error('Reversal failed:', err.message))
            setClaim({ charge_status: 'refunded', charge_ref: r.id })
            return { status: 'refunded', amount: refund }
        } catch (err) {
            console.error('Claim refund failed:', err.message)
            setClaim({ charge_status: 'failed' })
            return { status: 'failed' }
        }
    }

    // Owner's claim → collect from the renter
    const onCard = Math.min(amount, b.deposit_amount || 0)
    const rest = money(amount - onCard)
    let cardOk = false
    if (onCard > 0) {
        const card = await chargeSavedCard(b, onCard, { description: `Deposit: ${label}`, metadata: { kind: 'claim', claim_id: c.id }, key: `claim_${c.id}` })
        if (card.ok) {
            cardOk = true
            setClaim({ charge_ref: card.id })
            const t = await transferToOwner(b.owner_id, onCard, { bookingId: b.id, key: `transfer_claim_card_${c.id}`, description: `Damage claim payout (${label})`, sourceCharge: card.chargeId })
            if (t.ok) setClaim({ transfer_id: t.id })
        }
    }
    const toInvoice = cardOk ? rest : amount
    if (toInvoice > 0) {
        const inv = await sendInvoice(b.user_id, [{ description: label, amount: toInvoice }], { metadata: { booking_id: b.id, claim_id: c.id, kind: 'claim' }, description: label })
        if (inv.ok) { setClaim({ invoice_ref: inv.id, charge_status: cardOk ? 'partly_paid' : 'invoiced' }); return { status: cardOk ? 'partly_paid' : 'invoiced', card: cardOk ? onCard : 0, invoiced: toInvoice } }
        setClaim({ charge_status: cardOk ? 'partly_paid' : 'failed' })
        return { status: cardOk ? 'partly_paid' : 'failed' }
    }
    setClaim({ charge_status: 'paid' })
    return { status: 'paid', card: onCard }
}

// A Stripe invoice was paid (webhook): finish whatever it was for
export async function invoicePaid(invoice) {
    const meta = invoice.metadata || {}
    const amount = (invoice.amount_paid || invoice.total || 0) / 100
    if (meta.kind === 'claim' && meta.claim_id) {
        const c = db.prepare('SELECT c.*, b.number, l.owner_id FROM claims c JOIN bookings b ON b.id = c.booking_id JOIN listings l ON l.id = b.listing_id WHERE c.id = ?').get(meta.claim_id)
        if (!c || c.charge_status === 'paid') return
        db.prepare(`UPDATE claims SET charge_status = 'paid', updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(c.id)
        const t = await transferToOwner(c.owner_id, amount, { bookingId: c.booking_id, key: `transfer_claim_inv_${c.id}`, description: `Damage claim payout (RZB-${c.number})` })
        if (t.ok) db.prepare('UPDATE claims SET transfer_id = ? WHERE id = ?').run(t.id, c.id)
    } else if (meta.kind === 'late_fee' && meta.booking_id) {
        const b = db.prepare('SELECT b.*, l.owner_id FROM bookings b JOIN listings l ON l.id = b.listing_id WHERE b.id = ?').get(meta.booking_id)
        if (!b || b.late_fee_status === 'paid') return
        setBooking(b.id, { late_fee_status: 'paid' })
        await payOwnerLateShare(b, b.late_fee || amount)
    } else if (meta.kind === 'booking' && meta.booking_id) {
        // Business renter paid their rental invoice
        const b = db.prepare('SELECT * FROM bookings WHERE id = ?').get(meta.booking_id)
        if (!b) return
        setBooking(b.id, { invoice_status: 'paid', payment_status: 'captured' })
        if (b.status === 'completed') {
            const { payOwner } = await import('./bookingPayments.js')
            await payOwner(b.id)
        }
    }
}

// ─── Business renters paying by invoice ───
// Approved business accounts (users.invoice_terms_days set by an admin) skip the card and get a
// Stripe invoice when the owner accepts, due in their terms (e.g. 30 days).
export function invoiceTerms(userId) {
    const u = db.prepare('SELECT invoice_terms_days, company_name FROM users WHERE id = ?').get(userId)
    return u?.invoice_terms_days > 0 ? { days: u.invoice_terms_days, company: u.company_name || null } : null
}

export async function issueBookingInvoice(bookingId) {
    const b = db.prepare('SELECT b.*, l.title FROM bookings b JOIN listings l ON l.id = b.listing_id WHERE b.id = ?').get(bookingId)
    if (!b || b.pay_method !== 'invoice' || b.invoice_id) return null
    const terms = invoiceTerms(b.user_id) || { days: 30 }
    if (!paymentsEnabled) { setBooking(b.id, { invoice_status: 'open', payment_status: 'invoiced' }); return { ok: true } }
    const ref = `RZB-${b.number}`
    const inv = await sendInvoice(b.user_id, [
        { description: `${b.title}: ${b.start_date} to ${b.end_date} (${b.days} days), ${ref}`, amount: b.base_total },
        { description: 'Rentaleze service fee', amount: b.service_fee },
        { description: 'Shipping (round trip)', amount: b.shipping_fee || 0 }
    ], { daysUntilDue: terms.days, metadata: { booking_id: b.id, kind: 'booking' }, description: `Rentaleze rental ${ref}` })
    if (inv.ok) setBooking(b.id, { invoice_id: inv.id, invoice_status: 'open', payment_status: 'invoiced' })
    else setBooking(b.id, { invoice_status: 'failed' })
    return inv
}

// Cancelling an invoiced rental: void the open invoice (re-bill what the policy keeps),
// or flag a paid one for Support to refund in the Stripe Dashboard.
export async function cancelBookingInvoice(b, quote) {
    if (b.pay_method !== 'invoice') return
    if (!b.invoice_id || !paymentsEnabled) { setBooking(b.id, { invoice_status: b.invoice_id ? 'void' : null, refund_amount: quote.refund }); return }
    if (b.invoice_status === 'paid') {
        setBooking(b.id, { payment_status: 'refund_failed', refund_amount: quote.refund })   // Support refunds it by hand
        return
    }
    try { await stripe.invoices.voidInvoice(b.invoice_id) } catch (err) { console.error('Void invoice failed:', err.message) }
    setBooking(b.id, { invoice_status: 'void', refund_amount: quote.refund })
    if (quote.kept > 0) {
        const inv = await sendInvoice(b.user_id, [{ description: `Cancellation (${policyOf(b.cancellation_policy).label} policy), RZB-${b.number}`, amount: quote.kept }],
            { daysUntilDue: invoiceTerms(b.user_id)?.days || 30, metadata: { booking_id: b.id, kind: 'booking' } })
        if (inv.ok) setBooking(b.id, { invoice_id: inv.id, invoice_status: 'open' })
    }
}
