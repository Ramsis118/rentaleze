// One record per rental: who rented what from whom, when, for how much, how it shipped
// (labels + tracking), the insurance policy, claims and a timeline — all in one place.
//
// view = 'staff'  everything (help desk, exports)
//        'owner'  their item's private details (serial, value), payout; renter's city only
//        'renter' their address, what they paid; never the owner's private item details
import { v4 as uuidv4 } from 'uuid'
import db from '../db/database.js'
import { getShipments } from './shipping.js'
import { chatForBooking } from './rentalChat.js'

export const bookingNo = (n) => (n ? `RZB-${n}` : null)
export const itemNo = (n) => (n ? `RZI-${n}` : null)
const parseNo = (q, prefix) => {
    const m = new RegExp(`^#?${prefix}-?(\\d{4,9})$`, 'i').exec(String(q || '').trim())
    return m ? Number(m[1]) : null
}
export const parseBookingNo = (q) => parseNo(q, 'RZB')
export const parseItemNo = (q) => parseNo(q, 'RZI')

const RECORD_SELECT = `
    SELECT b.*, l.number AS item_number, l.title, l.category, l.item_condition, l.serial_number, l.item_value, l.image,
           l.owner_id, l.instant_book, l.ship_weight_oz, l.ship_length_in, l.ship_width_in, l.ship_height_in,
           r.first_name AS r_first, r.last_name AS r_last, r.email AS r_email, r.phone AS r_phone,
           o.first_name AS o_first, o.last_name AS o_last, o.email AS o_email, o.phone AS o_phone
    FROM bookings b
    JOIN listings l ON l.id = b.listing_id
    JOIN users r ON r.id = b.user_id
    JOIN users o ON o.id = l.owner_id`

const fullName = (f, l) => `${f || ''} ${l || ''}`.trim()
const shortName = (f, l) => `${f || ''}${l ? ` ${l[0]}.` : ''}`.trim()
const round2 = (n) => (n == null ? null : Math.round(n * 100) / 100)

// Find a booking from anything staff might paste: RZB number, booking id, tracking number,
// insurance policy or claim number
export function findBookingId(q) {
    q = String(q || '').trim()
    if (!q) return null
    const n = parseBookingNo(q)
    if (n) return db.prepare('SELECT id FROM bookings WHERE number = ?').get(n)?.id || null
    return db.prepare('SELECT id FROM bookings WHERE id = ?').get(q)?.id
        || db.prepare('SELECT booking_id AS id FROM shipments WHERE tracking_number = ? ORDER BY created_at DESC').get(q)?.id
        || db.prepare('SELECT booking_id AS id FROM insurance_policies WHERE policy_number = ? OR claim_number = ?').get(q, q)?.id
        || null
}

export function toPolicy(p) {
    if (!p) return { status: 'none' }
    return {
        provider: p.provider, policyNumber: p.policy_number, coverageAmount: p.coverage_amount, deductible: p.deductible,
        premium: p.premium, paidBy: p.paid_by, status: p.status, startsOn: p.starts_on, endsOn: p.ends_on,
        certificateUrl: p.certificate_url, claimNumber: p.claim_number, claimStatus: p.claim_status,
        notes: p.notes, updatedAt: p.updated_at
    }
}

// Sortable key for mixed SQLite ("2026-12-24 21:00:00") and ISO timestamps
const tkey = (s) => String(s || '').replace('T', ' ').slice(0, 19)

export function getRentalRecord(bookingId, view = 'staff') {
    const b = db.prepare(`${RECORD_SELECT} WHERE b.id = ?`).get(bookingId)
    if (!b) return null
    const staff = view === 'staff'
    const isOwner = view === 'owner'
    const isRenter = view === 'renter'

    // Shipping: owners and staff see both labels; renters see tracking for both and the return label PDF
    const shipRows = db.prepare(`SELECT * FROM shipments WHERE booking_id = ? AND status != 'voided' ORDER BY created_at`).all(b.id)
    const shown = b.fulfillment === 'shipping' ? getShipments(b.id, isRenter ? 'renter' : 'owner') : []
    const leg = (dir) => {
        const s = shown.filter(x => x.direction === dir).pop()
        if (!s) return null
        const raw = shipRows.filter(x => x.direction === dir).pop()
        return {
            carrier: s.carrier, service: s.service, trackingNumber: s.trackingNumber, trackingUrl: s.trackingUrl,
            trackingStatus: s.trackingStatus, trackingDescription: s.trackingDescription, labelUrl: s.labelUrl,
            status: s.status, test: s.mode === 'mock', createdAt: s.createdAt,
            ...(staff ? { cost: raw?.cost ?? null, labelId: raw?.label_id || null, error: raw?.error || null, updatedAt: raw?.updated_at } : {})
        }
    }

    const policy = db.prepare('SELECT * FROM insurance_policies WHERE booking_id = ?').get(b.id)
    const claims = db.prepare('SELECT * FROM claims WHERE booking_id = ? ORDER BY created_at').all(b.id)
    const photoCounts = Object.fromEntries(db.prepare('SELECT stage, COUNT(*) n FROM booking_photos WHERE booking_id = ? GROUP BY stage').all(b.id).map(r => [r.stage, r.n]))

    // Timeline from what's already stored
    const timeline = [{ at: b.created_at, what: 'Booking created' }]
    if (b.payment_intent_id) timeline.push({ at: b.created_at, what: 'Card held at checkout', approx: true })
    for (const s of shipRows) {
        const label = s.direction === 'outbound' ? 'Send label' : 'Return label'
        timeline.push({ at: s.created_at, what: s.status === 'error' ? `${label} failed` : `${label} bought${s.tracking_number ? ` (${(s.carrier_code || '').toUpperCase()} ${s.tracking_number})` : ''}` })
        if (s.tracking_description && s.updated_at && s.updated_at !== s.created_at) timeline.push({ at: s.updated_at, what: `${label}: ${s.tracking_description}` })
    }
    if (b.picked_up_at) timeline.push({ at: b.picked_up_at, what: b.fulfillment === 'shipping' ? 'Item received by renter' : 'Item picked up' })
    if (b.returned_at) timeline.push({ at: b.returned_at, what: 'Item returned' })
    for (const c of claims) {
        timeline.push({ at: c.created_at, what: `Claim filed by ${c.filer_role}: ${c.type.replace(/_/g, ' ')}` })
        if (c.resolved_at) timeline.push({ at: c.resolved_at, what: `Claim ${c.status}${c.amount_approved ? ` ($${c.amount_approved})` : ''}` })
    }
    if (policy) timeline.push({ at: policy.created_at, what: `Insurance added${policy.policy_number ? ` (${policy.policy_number})` : ''}` })
    if (['cancelled', 'declined', 'expired', 'completed'].includes(b.status) && b.updated_at) {
        timeline.push({ at: b.updated_at, what: `Booking ${b.status}${b.cancelled_by ? ` by ${b.cancelled_by}` : ''}` })
    }
    const chat = chatForBooking(b.id)
    for (const m of chat.messages) if (m.from === 'support') timeline.push({ at: m.at, what: `${m.name} wrote in the chat` })
    if (staff) {
        const acts = db.prepare(`SELECT a.action, a.created_at, u.first_name FROM admin_actions a LEFT JOIN users u ON u.id = a.admin_id
            WHERE a.target_id = ? ORDER BY a.created_at`).all(b.id)
        for (const a of acts) timeline.push({ at: a.created_at, what: `Staff: ${a.action.replace(/_/g, ' ')}${a.first_name ? ` (${a.first_name})` : ''}` })
    }
    timeline.sort((x, y) => tkey(x.at).localeCompare(tkey(y.at)))

    const person = (id, f, l, email, phone, isMe) => ({
        id,
        name: staff || isMe ? fullName(f, l) : shortName(f, l),
        ...(staff || isMe ? { email } : {}),
        ...(staff ? { phone: phone || null } : {})
    })

    return {
        view,
        id: b.id,
        bookingNumber: bookingNo(b.number),
        status: b.status,
        createdAt: b.created_at,
        updatedAt: b.updated_at,
        cancelledBy: b.cancelled_by || null,
        note: b.owner_note || null,
        rental: {
            startDate: b.start_date, endDate: b.end_date, days: b.days, qty: b.qty || 1,
            fulfillment: b.fulfillment, instantBook: !!b.instant_book, pickedUpAt: b.picked_up_at, returnedAt: b.returned_at
        },
        item: {
            id: b.listing_id, number: itemNo(b.item_number), title: b.title, category: b.category, condition: b.item_condition,
            image: b.image,
            package: b.ship_weight_oz ? { weightLb: round2(b.ship_weight_oz / 16), lengthIn: b.ship_length_in, widthIn: b.ship_width_in, heightIn: b.ship_height_in } : null,
            ...(staff || isOwner ? { serialNumber: b.serial_number || null, value: b.item_value ?? null } : {})
        },
        renter: person(b.user_id, b.r_first, b.r_last, b.r_email, b.r_phone, isRenter),
        owner: person(b.owner_id, b.o_first, b.o_last, b.o_email, b.o_phone, isOwner),
        delivery: b.fulfillment === 'shipping'
            ? (staff || isRenter
                ? { name: b.shipping_name, phone: b.shipping_phone || null, line1: b.shipping_address, city: b.shipping_city, state: b.shipping_state, zip: b.shipping_zip }
                : { city: b.shipping_city, state: b.shipping_state })
            : null,
        money: {
            rental: b.base_total, serviceFee: b.service_fee, shippingFee: b.shipping_fee || 0,
            tax: b.tax_amount || 0,
            priceBreakdown: (() => { try { return b.price_breakdown ? JSON.parse(b.price_breakdown) : null } catch { return null } })(),
            deposit: b.deposit_amount || 0,
            cancellationPolicy: b.cancellation_policy || 'moderate',
            refunded: b.refund_amount ?? null,
            lateDays: b.late_days ?? null, lateFee: b.late_fee ?? null, lateFeeStatus: b.late_fee_status || null,
            payMethod: b.pay_method || 'card', invoiceStatus: b.invoice_status || null,
            ...(staff || isRenter ? { total: b.total } : {}),
            ...(staff || isOwner ? { ownerPayout: b.owner_payout ?? null, payoutStatus: b.payout_status || null } : {}),
            paymentStatus: b.payment_status || 'none',
            ...(staff ? {
                stripePaymentId: b.payment_intent_id || null, stripeChargeId: b.charge_id || null,
                stripeTransferId: b.transfer_id || null, labelCost: round2(shipRows.filter(s => s.status === 'created').reduce((t, s) => t + (s.cost || 0), 0))
            } : {})
        },
        shipping: b.fulfillment === 'shipping' ? { outbound: leg('outbound'), return: leg('return') } : null,
        insurance: (() => {
            const p = toPolicy(policy)
            if (!staff && p.status !== 'none') delete p.notes   // internal notes stay with staff
            return p
        })(),
        claims: claims.map(c => ({
            id: c.id, type: c.type, status: c.status, filerRole: c.filer_role,
            amountRequested: c.amount_requested, amountApproved: c.amount_approved, createdAt: c.created_at, resolvedAt: c.resolved_at
        })),
        photos: { pickup: photoCounts.pickup || 0, return: photoCounts.return || 0, claim: photoCounts.claim || 0 },
        chat,
        timeline
    }
}

// ─── Insurance (entered by staff today; a provider integration can call savePolicy later) ───
const POLICY_STATUSES = ['quoted', 'active', 'expired', 'cancelled']
const CLAIM_STATUSES = ['filed', 'approved', 'denied', 'paid']
const PAID_BY = ['renter', 'owner', 'rentaleze']
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s))

export function validatePolicy(body = {}) {
    const errors = []
    const text = (k, max) => {
        const v = body[k] == null ? null : String(body[k]).trim()
        if (v && v.length > max) errors.push(`${k} is too long`)
        return v || null
    }
    const money = (k, label) => {
        if (body[k] === '' || body[k] == null) return null
        const n = Number(body[k])
        if (!Number.isFinite(n) || n < 0 || n > 1_000_000) { errors.push(`${label} must be between $0 and $1,000,000`); return null }
        return round2(n)
    }
    const data = {
        provider: text('provider', 100),
        policy_number: text('policyNumber', 100),
        coverage_amount: money('coverageAmount', 'Coverage'),
        deductible: money('deductible', 'Deductible'),
        premium: money('premium', 'Premium'),
        paid_by: body.paidBy || null,
        status: body.status || 'active',
        starts_on: body.startsOn || null,
        ends_on: body.endsOn || null,
        certificate_url: text('certificateUrl', 500),
        claim_number: text('claimNumber', 100),
        claim_status: body.claimStatus || null,
        notes: text('notes', 2000)
    }
    if (!POLICY_STATUSES.includes(data.status)) errors.push('Choose a valid policy status')
    if (data.paid_by && !PAID_BY.includes(data.paid_by)) errors.push('Choose who paid for the policy')
    if (data.claim_status && !CLAIM_STATUSES.includes(data.claim_status)) errors.push('Choose a valid claim status')
    if (data.status === 'active' && !data.policy_number) errors.push('An active policy needs a policy number')
    if (data.status === 'active' && !data.provider) errors.push('An active policy needs the insurance company')
    for (const k of ['starts_on', 'ends_on']) if (data[k] && !isDay(data[k])) errors.push('Dates must be YYYY-MM-DD')
    if (data.starts_on && data.ends_on && data.ends_on < data.starts_on) errors.push('Coverage end date is before the start date')
    if (data.certificate_url && !/^https:\/\/\S+$/.test(data.certificate_url)) errors.push('Certificate link must start with https://')
    if (data.claim_status && !data.claim_number) errors.push('Add the insurance claim number')
    return { errors, data }
}

export function savePolicy(bookingId, data, userId) {
    const existing = db.prepare('SELECT id FROM insurance_policies WHERE booking_id = ?').get(bookingId)
    const cols = Object.keys(data)
    if (existing) {
        db.prepare(`UPDATE insurance_policies SET ${cols.map(c => `${c} = ?`).join(', ')}, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`)
            .run(...cols.map(c => data[c]), userId, existing.id)
    } else {
        db.prepare(`INSERT INTO insurance_policies (id, booking_id, ${cols.join(', ')}, updated_by) VALUES (?, ?, ${cols.map(() => '?').join(', ')}, ?)`)
            .run(uuidv4(), bookingId, ...cols.map(c => data[c]), userId)
    }
    return toPolicy(db.prepare('SELECT * FROM insurance_policies WHERE booking_id = ?').get(bookingId))
}

// ─── Spreadsheet export: one row per rental ───
const CSV_COLUMNS = [
    ['Booking #', r => r.bookingNumber], ['Booking ID', r => r.id], ['Status', r => r.status], ['Created', r => r.createdAt],
    ['Start', r => r.rental.startDate], ['End', r => r.rental.endDate], ['Days', r => r.rental.days], ['Fulfillment', r => r.rental.fulfillment],
    ['Item #', r => r.item.number], ['Item', r => r.item.title], ['Category', r => r.item.category], ['Condition', r => r.item.condition],
    ['Serial number', r => r.item.serialNumber], ['Item value', r => r.item.value],
    ['Renter', r => r.renter.name], ['Renter email', r => r.renter.email], ['Renter phone', r => r.renter.phone],
    ['Owner', r => r.owner.name], ['Owner email', r => r.owner.email], ['Owner phone', r => r.owner.phone],
    ['Ship to', r => r.delivery ? [r.delivery.name, r.delivery.line1, r.delivery.city, r.delivery.state, r.delivery.zip].filter(Boolean).join(', ') : ''],
    ['Rental', r => r.money.rental], ['Service fee', r => r.money.serviceFee], ['Shipping', r => r.money.shippingFee], ['Total charged', r => r.money.total],
    ['Sales tax', r => r.money.tax], ['Paid by', r => r.money.payMethod], ['Invoice status', r => r.money.invoiceStatus],
    ['Cancellation policy', r => r.money.cancellationPolicy], ['Refunded', r => r.money.refunded], ['Deposit', r => r.money.deposit],
    ['Late days', r => r.money.lateDays], ['Late fee', r => r.money.lateFee], ['Late fee status', r => r.money.lateFeeStatus],
    ['Payment status', r => r.money.paymentStatus], ['Stripe payment', r => r.money.stripePaymentId],
    ['Owner payout', r => r.money.ownerPayout], ['Payout status', r => r.money.payoutStatus], ['Label cost', r => r.money.labelCost],
    ['Send carrier', r => r.shipping?.outbound?.carrier], ['Send tracking', r => r.shipping?.outbound?.trackingNumber], ['Send status', r => r.shipping?.outbound?.trackingDescription],
    ['Return carrier', r => r.shipping?.return?.carrier], ['Return tracking', r => r.shipping?.return?.trackingNumber], ['Return status', r => r.shipping?.return?.trackingDescription],
    ['Insurer', r => r.insurance.provider], ['Policy #', r => r.insurance.policyNumber], ['Policy status', r => r.insurance.status],
    ['Coverage', r => r.insurance.coverageAmount], ['Deductible', r => r.insurance.deductible], ['Premium', r => r.insurance.premium],
    ['Insurance claim #', r => r.insurance.claimNumber], ['Insurance claim status', r => r.insurance.claimStatus],
    ['Chat messages', r => r.chat.total], ['Support messages', r => r.chat.messages.filter(m => m.from === 'support').length],
    ['Rentaleze claims', r => r.claims.length], ['Open claims', r => r.claims.filter(c => ['open', 'under_review'].includes(c.status)).length]
]
const csvCell = (v) => {
    if (v == null) return ''
    let s = String(v)
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`   // keep spreadsheets from running it as a formula
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function recordsCsv({ from, to, status } = {}) {
    const where = []
    const args = []
    if (from && isDay(from)) { where.push('date(b.created_at) >= ?'); args.push(from) }
    if (to && isDay(to)) { where.push('date(b.created_at) <= ?'); args.push(to) }
    if (status) { where.push('b.status = ?'); args.push(status) }
    const ids = db.prepare(`SELECT b.id FROM bookings b JOIN listings l ON l.id = b.listing_id
        WHERE COALESCE(l.is_demo, 0) = 0 ${where.length ? `AND ${where.join(' AND ')}` : ''} ORDER BY b.number LIMIT 10000`).all(...args)
    const lines = [CSV_COLUMNS.map(c => csvCell(c[0])).join(',')]
    for (const { id } of ids) {
        const r = getRentalRecord(id, 'staff')
        lines.push(CSV_COLUMNS.map(c => csvCell(c[1](r))).join(','))
    }
    return { csv: lines.join('\r\n') + '\r\n', count: ids.length }
}
