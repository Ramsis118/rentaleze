import React, { useState, useEffect, useCallback } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import api from '../../api'

const STATUS = {
    awaiting_payment: { label: 'Not paid', className: 'bg-amber-100 text-amber-800' },
    requested: { label: 'Requested', className: 'bg-amber-100 text-amber-800' },
    accepted:  { label: 'Confirmed', className: 'bg-rl-blue-100 text-rl-blue-600' },
    active:    { label: 'In progress', className: 'bg-emerald-100 text-emerald-700' },
    completed: { label: 'Completed', className: 'bg-rl-gray-4 text-rl-dark-3' },
    declined:  { label: 'Declined', className: 'bg-red-100 text-red-700' },
    cancelled: { label: 'Cancelled', className: 'bg-red-100 text-red-700' },
}

const ACTIONS = {
    pay:     { label: 'Pay now', style: 'btn-primary', confirm: null },
    accept:  { label: 'Accept', style: 'btn-primary', confirm: null },
    decline: { label: 'Decline', style: 'btn-outline', confirm: 'Decline this request?' },
    pickup:  { label: 'Mark picked up', style: 'btn-primary', confirm: 'Confirm the renter has picked up the item?' },
    return:  { label: 'Mark returned', style: 'btn-primary', confirm: 'Confirm the item was returned?' },
    cancel:  { label: 'Cancel booking', style: 'btn-outline', confirm: 'Cancel this booking?' },
}

const currency = (n) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n || 0)
// Dates are calendar days ("2026-12-05"); show them without time-zone shifts
const day = (s) => new Date(`${s}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

// Shipped rentals use the same statuses; only the wording changes
const SHIP_ACTION_LABELS = {
    pickup: { label: 'Mark delivered', confirm: 'Confirm the renter has received the item?' },
    return: { label: 'Mark returned', confirm: 'Confirm the item came back and you checked it?' },
}
const actionFor = (b, a) => (b.fulfillment === 'shipping' && SHIP_ACTION_LABELS[a] ? { ...ACTIONS[a], ...SHIP_ACTION_LABELS[a] } : ACTIONS[a])

function statusLine(b) {
    const other = b.role === 'owner' ? b.renterName : b.ownerName
    if (b.fulfillment === 'shipping') {
        switch (b.status) {
            case 'accepted': return b.role === 'owner'
                ? `Confirmed. Print the send label below and ship it so it arrives by ${day(b.startDate)}.`
                : `Confirmed — ${other} is shipping it to arrive by ${day(b.startDate)}.`
            case 'active': return b.role === 'owner'
                ? `With ${other}. They'll ship it back with the prepaid return label by ${day(b.endDate)}.`
                : `Ship it back with your prepaid return label by ${day(b.endDate)}.`
            default: break
        }
    }
    switch (b.status) {
        case 'awaiting_payment': return 'Payment not finished. The owner sees your request once your card is confirmed.'
        case 'requested': return b.role === 'owner' ? `${other} wants to rent this. Accept or decline.` : `Waiting for ${other} to respond.`
        case 'accepted':  return b.role === 'owner' ? `Confirmed. Mark it picked up when ${other} has the item.` : `Confirmed — pick up on ${day(b.startDate)}.`
        case 'active':    return b.role === 'owner' ? `With ${other}. Due back ${day(b.endDate)}.` : `Return by ${day(b.endDate)}.`
        case 'completed': return 'Rental finished.'
        case 'declined':  return b.role === 'owner' ? 'You declined this request.' : `${other.replace(/\.$/, '')} declined this request.`
        case 'cancelled': return b.cancelledBy === 'system' ? 'Cancelled automatically.' : b.cancelledBy === (b.role === 'owner' ? 'owner' : 'renter') ? 'You cancelled this booking.' : `Cancelled by ${other.replace(/\.$/, '')}.`
        default: return ''
    }
}

const TRACK_STYLE = {
    DE: 'text-emerald-700',
    EX: 'text-red-600',
    AT: 'text-amber-700',
}

function ShippingPanel({ booking, onChanged }) {
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const shipments = booking.shipments || []
    const confirmed = ['accepted', 'active'].includes(booking.status)
    if (!confirmed && shipments.length === 0) return null

    const hasError = shipments.some(s => s.status === 'error')
    const missing = !shipments.some(s => s.direction === 'outbound' && s.status === 'created')
        || !shipments.some(s => s.direction === 'return' && s.status === 'created')
    const canRetry = booking.role === 'owner' && confirmed && (hasError || missing)

    const retry = async () => {
        setBusy(true)
        setError('')
        try {
            const { shipments: next } = await api.createShippingLabels(booking.id)
            onChanged({ ...booking, shipments: next })
        } catch (err) {
            setError(err.message)
        } finally {
            setBusy(false)
        }
    }

    const visible = booking.role === 'owner' ? shipments : shipments.filter(s => s.status === 'created')

    return (
        <div className="mt-3 border border-rl-gray-3 rounded-xl divide-y divide-rl-gray-3 text-sm">
            {visible.length === 0 && (
                <p className="px-3 py-2.5 text-rl-gray text-xs">
                    {booking.role === 'owner' ? 'Shipping labels have not been created yet.' : 'Shipping labels are being prepared.'}
                </p>
            )}
            {visible.map(s => (
                <div key={`${s.direction}-${s.createdAt}`} className="px-3 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-bold text-rl-dark w-16">{s.direction === 'outbound' ? 'Send' : 'Return'}</span>
                    {s.status === 'error' ? (
                        <span className="text-red-600 text-xs flex-1">Label not created: {s.error}</span>
                    ) : (
                        <>
                            <span className="text-xs text-rl-gray">
                                {(s.carrier || '').replace(/_/g, ' ').toUpperCase()}{' '}
                                {s.trackingUrl
                                    ? <a href={s.trackingUrl} target="_blank" rel="noreferrer" className="underline text-rl-blue-600">{s.trackingNumber}</a>
                                    : <span className="font-mono">{s.trackingNumber}</span>}
                            </span>
                            <span className={`text-xs font-semibold ${TRACK_STYLE[s.trackingStatus] || 'text-rl-dark-3'}`}>{s.trackingDescription}</span>
                            {s.mode === 'mock' && <span className="text-[10px] font-bold bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded">TEST</span>}
                            {s.labelUrl && (
                                <a href={s.labelUrl} target="_blank" rel="noreferrer" className="ml-auto text-xs font-semibold text-rl-blue-600 hover:underline">
                                    Print label (PDF)
                                </a>
                            )}
                        </>
                    )}
                </div>
            ))}
            {canRetry && (
                <div className="px-3 py-2.5 flex items-center gap-3">
                    <button disabled={busy} onClick={retry} className="btn-outline text-xs py-1.5 px-3 disabled:opacity-60">
                        {busy ? 'Creating labels…' : hasError ? 'Try creating labels again' : 'Create labels'}
                    </button>
                    {hasError && (
                        <Link to={`/dashboard/listings/${booking.listingId}/edit`} className="text-xs text-rl-gray hover:text-rl-blue-600">
                            Check package size & ship-from address
                        </Link>
                    )}
                </div>
            )}
            {error && <p className="px-3 py-2 text-xs text-red-600">{error}</p>}
        </div>
    )
}

// One line about the money, in plain words
function moneyLine(b) {
    const p = b.paymentStatus
    const extras = []
    if (b.lateFee > 0) {
        const how = b.lateFeeStatus === 'charged' ? 'charged to the card on file' : b.lateFeeStatus === 'invoiced' ? 'sent as an invoice' : b.lateFeeStatus === 'paid' ? 'paid' : 'due'
        extras.push(b.role === 'renter'
            ? `Late return fee ${currency(b.lateFee)} (${b.lateDays} day${b.lateDays === 1 ? '' : 's'}), ${how}.`
            : `${b.lateDays} day${b.lateDays === 1 ? '' : 's'} late; your share of the ${currency(b.lateFee)} late fee is included.`)
    }
    const main = (() => {
        if (b.payMethod === 'invoice') {
            if (b.role === 'owner') return b.invoiceStatus === 'paid' ? `Invoice paid. You'll get ${currency(b.ownerPayout)} after the item is returned.` : 'Business renter, billed by invoice.'
            if (b.invoiceStatus === 'open') return `Invoice for ${currency(b.total)} emailed to your company.`
            if (b.invoiceStatus === 'paid') return `Invoice paid (${currency(b.total)}).`
            if (b.invoiceStatus === 'void') return 'Invoice cancelled.'
            return 'You’ll be invoiced when the owner confirms.'
        }
        if (b.role === 'renter') {
            if (p === 'authorized') return `${currency(b.total)} is held on your card. You're only charged if the owner accepts.`
            if (p === 'captured') return `Paid ${currency(b.total)}.`
            if (p === 'released') return 'The hold on your card was released. You were not charged.'
            if (p === 'refunded') return `Refunded ${currency(b.refundAmount ?? b.total)} to your card (allow 5–10 days).`
            if (p === 'partly_refunded') return `Refunded ${currency(b.refundAmount)} under the ${b.cancellationPolicy} cancellation policy (allow 5–10 days).`
            if (p === 'refund_failed') return "Your refund is being handled by our team — you don't need to do anything."
            return ''
        }
        return null
    })()
    if (main !== null) return [main, ...extras].filter(Boolean).join(' ')
    return [ownerMoney(b, p), ...extras].filter(Boolean).join(' ')
}
function ownerMoney(b, p) {
    if (b.payoutStatus === 'paid') return `Sent ${currency(b.ownerPayout)} to your payout account. Stripe deposits it to your bank.`
    if (b.payoutStatus === 'waiting_for_owner') return `${currency(b.ownerPayout)} is ready for you — set up payouts to receive it.`
    if (b.payoutStatus === 'failed') return 'Your payout hit a problem. Open Payments to check your payout setup.'
    if (p === 'authorized') return "The renter's card is held. Accept to confirm the booking."
    if (p === 'captured') return `You'll get ${currency(b.ownerPayout)} after the item is returned.`
    return ''
}

function BookingRow({ booking, onChanged }) {
    const [busy, setBusy] = useState(null)
    const [confirming, setConfirming] = useState(null)
    const [error, setError] = useState('')
    const status = STATUS[booking.status] || STATUS.completed

    const run = async (action) => {
        setBusy(action)
        setError('')
        try {
            if (action === 'pay') {
                const { url } = await api.payBooking(booking.id)
                window.location.assign(url)   // Stripe-hosted payment page
                return
            }
            onChanged(await api.bookingAction(booking.id, action))
            setConfirming(null)
        } catch (err) {
            setError(err.message)
            if (err.data?.booking) onChanged(err.data.booking)
        }
        setBusy(null)
    }

    // Cancelling: show exactly what comes back under the cancellation policy before confirming
    const [preview, setPreview] = useState(null)
    const press = async (action) => {
        if (action === 'cancel' && booking.status !== 'awaiting_payment') {
            setPreview(null)
            setConfirming('cancel')
            try { setPreview(await api.request(`/bookings/${booking.id}/cancel-preview`)) } catch { /* fall back to the plain question */ }
            return
        }
        return actionFor(booking, action).confirm ? setConfirming(action) : run(action)
    }
    const confirmText = (a) => {
        if (a !== 'cancel' || !preview) return actionFor(booking, a).confirm
        if (preview.by === 'owner') return `Cancel? ${booking.renterName} gets a full refund${preview.charged ? ` of ${currency(preview.refund)}` : ''}.`
        if (!preview.charged) return `Cancel? ${preview.explanation}`
        return `Cancel? You'll get ${currency(preview.refund)} back${preview.full ? '' : ` of ${currency(preview.refund + preview.kept)}`}. ${preview.explanation}`
    }

    return (
        <div className="border border-rl-gray-3 rounded-xl p-4 sm:p-5 bg-white flex flex-col sm:flex-row gap-4 items-start">
            <Link to={`/listing/${booking.listingId}`} className="w-full sm:w-24 h-32 sm:h-24 rounded-xl overflow-hidden shrink-0 bg-rl-blue-50 flex items-center justify-center">
                {booking.image
                    ? <img src={booking.image} alt={booking.title} className="w-full h-full object-cover" />
                    : <span className="text-xs text-rl-blue-600 font-semibold">No photo</span>}
            </Link>
            <div className="flex-1 min-w-0 w-full">
                <div className="flex items-start justify-between gap-3">
                    <Link to={`/listing/${booking.listingId}`} className="font-bold text-rl-dark hover:text-rl-blue-600 truncate">{booking.title}</Link>
                    <span className={`shrink-0 text-xs font-bold px-2.5 py-1 rounded-full ${status.className}`}>{status.label}</span>
                </div>
                <p className="text-sm text-rl-gray mt-1">
                    {day(booking.startDate)} → {day(booking.endDate)} · {booking.days} day{booking.days === 1 ? '' : 's'}
                    {booking.fulfillment === 'shipping' ? ' · Shipping' : ' · Pickup'}
                </p>
                <p className="text-sm text-rl-dark-3 mt-2">{statusLine(booking)}</p>
                {moneyLine(booking) && <p className="text-xs text-rl-gray mt-1">💳 {moneyLine(booking)}</p>}
                {booking.ownerNote && <p className="text-xs text-rl-gray mt-1">Note: “{booking.ownerNote}”</p>}
                {booking.openClaims > 0 && (
                    <p className="text-xs font-bold text-amber-700 mt-2">⚠ A problem was reported on this rental</p>
                )}
                {booking.status === 'completed' && !booking.reviewed && (
                    <p className="text-xs font-semibold text-rl-blue-600 mt-2">★ Leave a review</p>
                )}

                <div className="flex flex-wrap items-center gap-3 mt-3 text-sm">
                    {!['declined', 'cancelled'].includes(booking.status) && <span className="bg-rl-gray-4 px-3 py-1.5 rounded-lg">
                        <span className="text-rl-gray text-xs">{booking.role === 'owner' ? 'You earn ' : 'Total '}</span>
                        <span className="font-bold text-rl-dark">{currency(booking.role === 'owner' ? booking.ownerPayout : booking.total)}</span>
                    </span>}
                    <span className="bg-rl-gray-4 px-3 py-1.5 rounded-lg">
                        <span className="text-rl-gray text-xs">{booking.role === 'owner' ? 'Renter ' : 'Owner '}</span>
                        {booking.role === 'owner' && booking.renterId ? (
                            <Link to={`/u/${booking.renterId}`} className="font-bold text-rl-dark hover:text-rl-blue-600">{booking.renterName}</Link>
                        ) : (
                            <span className="font-bold text-rl-dark">{booking.role === 'owner' ? booking.renterName : booking.ownerName}</span>
                        )}
                    </span>
                    {booking.fulfillment === 'shipping' && booking.shippingFee > 0 && (
                        <span className="bg-rl-gray-4 px-3 py-1.5 rounded-lg">
                            <span className="text-rl-gray text-xs">Shipping both ways </span>
                            <span className="font-bold text-rl-dark">{currency(booking.shippingFee)}</span>
                        </span>
                    )}
                    {!['requested', 'declined'].includes(booking.status) && (
                        <Link to={`/dashboard/bookings/${booking.id}`} className="text-sm font-semibold text-rl-blue-600 hover:text-rl-blue-500">
                            Photos, reviews & problems →
                        </Link>
                    )}
                </div>

                {booking.fulfillment === 'shipping' && <ShippingPanel booking={booking} onChanged={onChanged} />}

                {booking.actions.length > 0 && (
                    confirming ? (
                        <div className="flex flex-wrap items-center gap-2 mt-4">
                            <span className="text-sm text-rl-dark">{confirmText(confirming)}</span>
                            <button disabled={!!busy} onClick={() => run(confirming)} className="btn-primary text-xs py-1.5 px-3 disabled:opacity-60">
                                {busy ? 'Saving…' : 'Yes'}
                            </button>
                            <button onClick={() => setConfirming(null)} className="text-xs font-medium text-rl-gray hover:text-rl-dark px-2">No</button>
                        </div>
                    ) : (
                        <div className="flex flex-wrap items-center gap-2 mt-4">
                            {booking.actions.map(a => (
                                <button key={a} disabled={!!busy} onClick={() => press(a)}
                                    className={`${ACTIONS[a].style} text-xs py-1.5 px-3 disabled:opacity-60`}>
                                    {busy === a ? 'Saving…' : actionFor(booking, a).label}
                                </button>
                            ))}
                        </div>
                    )
                )}
                {error && <p className="text-xs text-red-600 mt-2">{error}</p>}
            </div>
        </div>
    )
}

export default function BookingsPage() {
    const [searchParams, setSearchParams] = useSearchParams()
    const tab = searchParams.get('tab') === 'owner' ? 'owner' : 'renter'
    const [bookings, setBookings] = useState([])
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState('')
    const [requestCount, setRequestCount] = useState(0)
    const [notice, setNotice] = useState('')
    const [payouts, setPayouts] = useState(null)

    const load = useCallback(async () => {
        setLoading(true)
        setError('')
        try {
            // Back from Stripe Checkout: confirm the card hold before showing the list
            const checkout = searchParams.get('checkout')
            const returned = searchParams.get('booking')
            if (checkout && returned) {
                setSearchParams({}, { replace: true })
                if (checkout === 'success') {
                    const r = await api.syncBookingPayment(returned).catch(() => null)
                    setNotice(r?.status === 'accepted' ? "You're booked! Your payment went through."
                        : r?.status === 'requested' ? 'Request sent! Your card is held, not charged, until the owner accepts.'
                        : r?.status === 'cancelled' ? 'Sorry — someone booked those dates first. Your card was not charged.'
                        : "We're still confirming your payment. Refresh in a moment.")
                } else {
                    setNotice("Payment wasn't finished. Press “Pay now” on the booking when you're ready.")
                }
            }
            const [mine, owner] = await Promise.all([api.getMyBookings(), api.getOwnerBookings()])
            setRequestCount(owner.filter(b => b.status === 'requested').length)
            setBookings(tab === 'owner' ? owner : mine)
        } catch (err) {
            setError(err.message)
        } finally {
            setLoading(false)
        }
    }, [tab])

    useEffect(() => { load() }, [load])
    useEffect(() => {
        if (tab === 'owner') api.getPayoutStatus().then(setPayouts).catch(() => {})
    }, [tab])

    const onChanged = (updated) => {
        setBookings(bs => bs.map(b => (b.id === updated.id ? updated : b)))
        if (tab === 'owner') setRequestCount(c => Math.max(0, c - (updated.status !== 'requested' ? 1 : 0)))
    }

    const tabBtn = (key, label) => (
        <button
            onClick={() => setSearchParams(key === 'owner' ? { tab: 'owner' } : {})}
            className={`px-4 py-2 text-sm font-semibold border-b-2 transition-colors flex items-center gap-2 ${tab === key ? 'border-rl-blue text-rl-blue' : 'border-transparent text-rl-gray hover:text-rl-dark'}`}
        >
            {label}
            {key === 'owner' && requestCount > 0 && (
                <span className="bg-amber-500 text-white text-[11px] font-bold rounded-full px-1.5 min-w-[18px] text-center">{requestCount}</span>
            )}
        </button>
    )

    return (
        <div>
            <h1 className="text-2xl font-extrabold text-rl-dark mb-6">Bookings</h1>

            <div className="flex gap-2 border-b border-rl-gray-3 mb-6">
                {tabBtn('renter', 'Items I’m renting')}
                {tabBtn('owner', 'Requests for my items')}
            </div>

            {notice && <div className="mb-4 bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm rounded-xl px-4 py-3">{notice}</div>}
            {error && <div className="mb-4 bg-red-50 border border-red-200 text-red-700 text-sm rounded-xl px-4 py-3">{error}</div>}
            {tab === 'owner' && payouts?.enabled && !payouts.ready && (
                <div className="mb-4 bg-rl-blue-50 border border-rl-blue-100 text-rl-dark text-sm rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                    <span>Set up payouts so you can get paid when rentals finish{payouts.waiting > 0 ? ` — ${currency(payouts.waiting)} is waiting for you` : ''}.</span>
                    <Link to="/dashboard/payments" className="btn-primary text-xs py-1.5 px-3">Set up payouts</Link>
                </div>
            )}

            {loading ? (
                <div className="py-12 flex justify-center">
                    <div className="animate-spin w-8 h-8 rounded-full border-4 border-rl-gray-3 border-t-rl-blue" />
                </div>
            ) : bookings.length === 0 ? (
                <div className="text-center py-12 bg-rl-gray-4 rounded-xl border border-dashed border-rl-gray-3">
                    <div className="text-4xl mb-3">{tab === 'renter' ? '🧳' : '📦'}</div>
                    <h3 className="font-bold text-rl-dark mb-1">No bookings yet</h3>
                    <p className="text-sm text-rl-gray mb-4">
                        {tab === 'renter' ? "You haven't rented anything yet." : 'No one has requested your items yet.'}
                    </p>
                    <Link to={tab === 'renter' ? '/browse' : '/dashboard/listings/new'} className="btn-primary text-sm">
                        {tab === 'renter' ? 'Browse items' : 'List an item'}
                    </Link>
                </div>
            ) : (
                <div className="space-y-4">
                    {bookings.map(b => <BookingRow key={b.id} booking={b} onChanged={onChanged} />)}
                </div>
            )}
        </div>
    )
}
