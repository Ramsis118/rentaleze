// One rental, everything in one place: people, item, dates, money, shipping labels + tracking,
// insurance, claims and a timeline. Used by the help desk (view "staff", can edit insurance)
// and on the renter's / owner's booking page (their part only).
import React, { useState } from 'react'

const currency = (n) => (n == null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n))
const day = (s) => (s ? new Date(`${String(s).slice(0, 10)}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—')
const when = (s) => {
    if (!s) return ''
    const d = new Date(s.includes('T') ? s : `${s.replace(' ', 'T')}Z`)
    return Number.isNaN(d.getTime()) ? s : d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
}
const cap = (s) => (s ? String(s).replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase()) : '—')

const PAYMENT = { none: 'Not paid', authorized: 'Card held', captured: 'Paid', released: 'Hold released', refunded: 'Refunded', partly_refunded: 'Partly refunded', refund_failed: 'Refund failed' }
const POLICY_CLS = { active: 'bg-emerald-100 text-emerald-700', quoted: 'bg-amber-100 text-amber-800', expired: 'bg-rl-gray-4 text-rl-dark-3', cancelled: 'bg-red-100 text-red-700', none: 'bg-rl-gray-4 text-rl-gray' }

const Pill = ({ cls, children }) => <span className={`inline-block text-[11px] font-bold px-2 py-0.5 rounded-full whitespace-nowrap ${cls}`}>{children}</span>
const Box = ({ title, right, children }) => (
    <section className="bg-white border border-rl-gray-3 rounded-xl p-4 break-inside-avoid">
        <div className="flex items-center justify-between mb-2"><h3 className="text-xs font-bold uppercase tracking-wide text-rl-gray">{title}</h3>{right}</div>
        {children}
    </section>
)
const Row = ({ k, v, mono }) => (v === undefined ? null : (
    <div className="flex justify-between gap-3 text-sm py-0.5">
        <span className="text-rl-gray shrink-0">{k}</span>
        <span className={`text-rl-dark text-right min-w-0 break-words ${mono ? 'font-mono text-xs' : ''}`}>{v === null || v === '' ? '—' : v}</span>
    </div>
))

function Leg({ title, leg }) {
    if (!leg) return <div className="text-sm"><p className="font-semibold text-rl-dark">{title}</p><p className="text-rl-gray text-xs">No label yet</p></div>
    return (
        <div className="text-sm">
            <p className="font-semibold text-rl-dark flex items-center gap-2">{title}{leg.test && <Pill cls="bg-amber-100 text-amber-800">TEST LABEL</Pill>}</p>
            {leg.status === 'error' ? <p className="text-red-600 text-xs">{leg.error || 'Label failed'}</p> : (
                <>
                    <Row k="Carrier" v={[leg.carrier?.toUpperCase(), leg.service?.replace(/_/g, ' ')].filter(Boolean).join(' · ')} />
                    <Row k="Tracking #" mono v={leg.trackingUrl
                        ? <a href={leg.trackingUrl} target="_blank" rel="noreferrer" className="text-rl-blue-600 underline">{leg.trackingNumber}</a>
                        : leg.trackingNumber} />
                    <Row k="Status" v={leg.trackingDescription} />
                    {leg.cost !== undefined && <Row k="Label cost" v={currency(leg.cost)} />}
                    {leg.labelUrl && <a href={leg.labelUrl} target="_blank" rel="noreferrer" className="text-xs font-semibold text-rl-blue-600 hover:underline print:hidden">Print label (PDF)</a>}
                </>
            )}
        </div>
    )
}

// Renter ↔ owner chat, with Rentaleze Support messages marked. onSend is optional.
function Chat({ record: r, onSend }) {
    const [text, setText] = useState('')
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const staff = r.view === 'staff'
    const msgs = r.chat?.messages || []
    const send = async (e) => {
        e.preventDefault()
        if (!text.trim()) return
        setBusy(true); setError('')
        try { await onSend(text.trim()); setText('') } catch (err) { setError(err.message) } finally { setBusy(false) }
    }
    const style = (m) => {
        if (m.from === 'support') return { box: 'bg-amber-50 border border-amber-200 mx-auto', align: 'justify-center' }
        if (m.from === 'system') return { box: 'bg-rl-gray-4 border border-rl-gray-3 mx-auto text-center', align: 'justify-center' }
        const mine = m.from === r.view
        if (staff) return m.from === 'owner' ? { box: 'bg-rl-blue-50', align: 'justify-end' } : { box: 'bg-white border border-rl-gray-3', align: 'justify-start' }
        return mine ? { box: 'bg-rl-blue text-white', align: 'justify-end' } : { box: 'bg-white border border-rl-gray-3', align: 'justify-start' }
    }
    return (
        <Box title={`Chat between renter and owner${r.chat?.total ? ` (${r.chat.total})` : ''}`}>
            {msgs.length === 0
                ? <p className="text-sm text-rl-gray">No messages yet.</p>
                : (
                    <div className="max-h-96 overflow-y-auto space-y-2 pr-1 print:max-h-none print:overflow-visible">
                        {r.chat.total > msgs.length && <p className="text-xs text-rl-gray text-center">Showing the latest {msgs.length} of {r.chat.total} messages</p>}
                        {msgs.map(m => {
                            const s = style(m)
                            const mine = !staff && m.from === r.view
                            return (
                                <div key={m.id} className={`flex ${s.align}`}>
                                    <div className={`max-w-[80%] rounded-xl px-3 py-2 ${s.box}`}>
                                        <p className={`text-[11px] font-semibold ${mine ? 'text-white/80' : m.from === 'support' ? 'text-amber-800' : 'text-rl-gray'}`}>
                                            {mine ? 'You' : m.name}{staff && !['support', 'system'].includes(m.from) ? ` · ${m.from}` : ''} · {when(m.at)}
                                        </p>
                                        <p className="text-sm whitespace-pre-line break-words">{m.text}</p>
                                    </div>
                                </div>
                            )
                        })}
                    </div>
                )}
            {onSend && (
                <form onSubmit={send} className="mt-3 flex gap-2 print:hidden">
                    <input className="input-field py-2 text-sm" value={text} onChange={e => setText(e.target.value)} maxLength={4000}
                        placeholder={staff ? 'Write to both the renter and the owner as Rentaleze Support…' : 'Message the other person…'} />
                    <button disabled={busy || !text.trim()} className="btn-primary text-sm shrink-0 disabled:opacity-60">{busy ? 'Sending…' : staff ? 'Send as Support' : 'Send'}</button>
                </form>
            )}
            {staff && onSend && <p className="text-xs text-rl-gray mt-1 print:hidden">Both people see this message in their chat and get a notification.</p>}
            {!staff && <p className="text-xs text-rl-gray mt-2">Rentaleze Support can read this chat and may join it to help with a problem.</p>}
            {error && <p className="text-xs text-red-600 mt-1">{error}</p>}
        </Box>
    )
}

const EMPTY_POLICY = { provider: '', policyNumber: '', status: 'active', coverageAmount: '', deductible: '', premium: '', paidBy: '', startsOn: '', endsOn: '', certificateUrl: '', claimNumber: '', claimStatus: '', notes: '' }

function InsuranceForm({ record, onSave, onDone }) {
    const p = record.insurance
    const [form, setForm] = useState(() => {
        if (p.status === 'none') return { ...EMPTY_POLICY, startsOn: record.rental.startDate, endsOn: record.rental.endDate, coverageAmount: record.item.value ?? '' }
        return Object.fromEntries(Object.keys(EMPTY_POLICY).map(k => [k, p[k] ?? '']))
    })
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const set = (k) => (e) => setForm(f => ({ ...f, [k]: e.target.value }))
    const submit = async (e) => {
        e.preventDefault()
        setBusy(true); setError('')
        try { await onSave(form); onDone() } catch (err) { setError(err.message) } finally { setBusy(false) }
    }
    const F = ({ label, k, type = 'text', ...rest }) => (
        <label className="block text-xs font-semibold text-rl-dark-3">{label}
            <input className="input-field py-1.5 text-sm mt-1" type={type} value={form[k]} onChange={set(k)} {...rest} />
        </label>
    )
    return (
        <form onSubmit={submit} className="space-y-2 mt-2">
            <div className="grid grid-cols-2 gap-2">
                {F({ label: 'Insurance company', k: 'provider', maxLength: 100 })}
                {F({ label: 'Policy number', k: 'policyNumber', maxLength: 100 })}
                <label className="block text-xs font-semibold text-rl-dark-3">Policy status
                    <select className="input-field py-1.5 text-sm mt-1" value={form.status} onChange={set('status')}>
                        {['active', 'quoted', 'expired', 'cancelled'].map(s => <option key={s} value={s}>{cap(s)}</option>)}
                    </select>
                </label>
                <label className="block text-xs font-semibold text-rl-dark-3">Paid by
                    <select className="input-field py-1.5 text-sm mt-1" value={form.paidBy} onChange={set('paidBy')}>
                        <option value="">—</option>{['renter', 'owner', 'rentaleze'].map(s => <option key={s} value={s}>{cap(s)}</option>)}
                    </select>
                </label>
                {F({ label: 'Coverage ($)', k: 'coverageAmount', type: 'number', min: 0, step: '0.01' })}
                {F({ label: 'Deductible ($)', k: 'deductible', type: 'number', min: 0, step: '0.01' })}
                {F({ label: 'Premium ($)', k: 'premium', type: 'number', min: 0, step: '0.01' })}
                {F({ label: 'Certificate link (https)', k: 'certificateUrl', maxLength: 500 })}
                {F({ label: 'Coverage starts', k: 'startsOn', type: 'date' })}
                {F({ label: 'Coverage ends', k: 'endsOn', type: 'date' })}
                {F({ label: 'Insurance claim #', k: 'claimNumber', maxLength: 100 })}
                <label className="block text-xs font-semibold text-rl-dark-3">Claim status
                    <select className="input-field py-1.5 text-sm mt-1" value={form.claimStatus} onChange={set('claimStatus')}>
                        <option value="">No claim</option>{['filed', 'approved', 'denied', 'paid'].map(s => <option key={s} value={s}>{cap(s)}</option>)}
                    </select>
                </label>
            </div>
            <label className="block text-xs font-semibold text-rl-dark-3">Staff notes (not shown to customers)
                <textarea className="input-field py-1.5 text-sm mt-1 min-h-[60px]" value={form.notes} onChange={set('notes')} maxLength={2000} />
            </label>
            {error && <p className="text-xs text-red-600">{error}</p>}
            <div className="flex gap-2">
                <button disabled={busy} className="btn-primary text-sm py-1.5 disabled:opacity-60">{busy ? 'Saving…' : 'Save insurance'}</button>
                <button type="button" onClick={onDone} className="btn-outline text-sm py-1.5">Cancel</button>
            </div>
        </form>
    )
}

// Plain-text version to paste into an email to an insurer or carrier
function recordText(r) {
    const lines = [
        `Rentaleze rental ${r.bookingNumber} (${cap(r.status)})`,
        `Item: ${r.item.title} — ${r.item.number}${r.item.serialNumber ? `, serial ${r.item.serialNumber}` : ''}${r.item.value != null ? `, value ${currency(r.item.value)}` : ''}`,
        `Dates: ${day(r.rental.startDate)} to ${day(r.rental.endDate)} (${r.rental.days} days, ${r.rental.fulfillment})`,
        `Renter: ${r.renter.name}${r.renter.email ? `, ${r.renter.email}` : ''}${r.renter.phone ? `, ${r.renter.phone}` : ''}`,
        `Owner: ${r.owner.name}${r.owner.email ? `, ${r.owner.email}` : ''}${r.owner.phone ? `, ${r.owner.phone}` : ''}`
    ]
    if (r.shipping?.outbound) lines.push(`Send: ${r.shipping.outbound.carrier?.toUpperCase() || ''} ${r.shipping.outbound.trackingNumber || ''} — ${r.shipping.outbound.trackingDescription || ''}`)
    if (r.shipping?.return) lines.push(`Return: ${r.shipping.return.carrier?.toUpperCase() || ''} ${r.shipping.return.trackingNumber || ''} — ${r.shipping.return.trackingDescription || ''}`)
    lines.push(r.insurance.status === 'none' ? 'Insurance: none on file'
        : `Insurance: ${r.insurance.provider || ''} policy ${r.insurance.policyNumber || '—'} (${r.insurance.status})${r.insurance.claimNumber ? `, claim ${r.insurance.claimNumber} ${r.insurance.claimStatus || ''}` : ''}`)
    return lines.join('\n')
}

export default function RentalRecord({ record: r, onSaveInsurance, onSendChat }) {
    const [editing, setEditing] = useState(false)
    const [copied, setCopied] = useState(false)
    const staff = r.view === 'staff'
    const p = r.insurance
    const copy = async () => {
        try { await navigator.clipboard.writeText(recordText(r)); setCopied(true); setTimeout(() => setCopied(false), 2000) } catch { /* clipboard blocked */ }
    }

    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <p className="text-xs font-bold uppercase tracking-wide text-rl-gray">Rental record</p>
                    <p className="text-xl font-extrabold text-rl-dark font-mono">{r.bookingNumber}</p>
                    <p className="text-xs text-rl-gray">Item {r.item.number} · {cap(r.status)} · created {when(r.createdAt)}</p>
                </div>
                <div className="flex gap-2 print:hidden">
                    <button onClick={copy} className="btn-outline text-xs py-1.5 px-3">{copied ? 'Copied' : 'Copy summary'}</button>
                    <button onClick={() => window.print()} className="btn-outline text-xs py-1.5 px-3">Print</button>
                </div>
            </div>

            <div className="grid md:grid-cols-2 gap-3">
                <Box title="Renter">
                    <Row k="Name" v={r.renter.name} />
                    <Row k="Email" v={r.renter.email} />
                    <Row k="Phone" v={r.renter.phone} />
                </Box>
                <Box title="Owner">
                    <Row k="Name" v={r.owner.name} />
                    <Row k="Email" v={r.owner.email} />
                    <Row k="Phone" v={r.owner.phone} />
                </Box>

                <Box title="Item">
                    <div className="flex gap-3">
                        {r.item.image && <img src={r.item.image} alt="" className="w-14 h-14 rounded-lg object-cover bg-rl-gray-4 shrink-0" />}
                        <div className="flex-1 min-w-0">
                            <p className="font-semibold text-rl-dark text-sm">{r.item.title}</p>
                            <Row k="Item #" mono v={r.item.number} />
                            <Row k="Category" v={cap(r.item.category)} />
                            <Row k="Condition" v={r.item.condition} />
                            <Row k="Serial #" mono v={r.item.serialNumber} />
                            <Row k="Replacement value" v={r.item.value === undefined ? undefined : currency(r.item.value)} />
                            {r.item.package && <Row k="Packed size" v={`${r.item.package.lengthIn}×${r.item.package.widthIn}×${r.item.package.heightIn} in · ${r.item.package.weightLb} lb`} />}
                        </div>
                    </div>
                </Box>

                <Box title="Rental">
                    <Row k="Dates" v={`${day(r.rental.startDate)} → ${day(r.rental.endDate)}`} />
                    <Row k="Days" v={r.rental.days} />
                    <Row k="Handoff" v={r.rental.fulfillment === 'shipping' ? 'Shipped' : 'Local pickup'} />
                    <Row k={r.rental.fulfillment === 'shipping' ? 'Received' : 'Picked up'} v={r.rental.pickedUpAt ? when(r.rental.pickedUpAt) : null} />
                    <Row k="Returned" v={r.rental.returnedAt ? when(r.rental.returnedAt) : null} />
                    {r.delivery && <Row k="Ships to" v={[r.delivery.name, r.delivery.line1, [r.delivery.city, r.delivery.state].filter(Boolean).join(', '), r.delivery.zip].filter(Boolean).join(' · ')} />}
                    {r.note && <Row k="Note" v={r.note} />}
                </Box>

                <Box title="Money">
                    <Row k="Rental" v={currency(r.money.rental)} />
                    <Row k="Service fee" v={currency(r.money.serviceFee)} />
                    <Row k="Shipping" v={currency(r.money.shippingFee)} />
                    {r.money.tax > 0 && <Row k="Sales tax" v={currency(r.money.tax)} />}
                    {r.money.priceBreakdown?.lines?.length > 1 && (
                        <Row k="Priced as" v={r.money.priceBreakdown.lines.map(x => `${x.count} ${x.unit}${x.count > 1 ? 's' : ''}`).join(' + ')} />
                    )}
                    {r.money.total !== undefined && <Row k="Total charged" v={<b>{currency(r.money.total)}</b>} />}
                    {r.money.payMethod === 'invoice' && <Row k="Billed by" v={`Invoice${r.money.invoiceStatus ? ` (${cap(r.money.invoiceStatus)})` : ''}`} />}
                    {r.money.cancellationPolicy && <Row k="Cancellation policy" v={cap(r.money.cancellationPolicy)} />}
                    {r.money.deposit > 0 && <Row k="Damage deposit (if needed)" v={currency(r.money.deposit)} />}
                    {r.money.refunded > 0 && <Row k="Refunded" v={currency(r.money.refunded)} />}
                    {r.money.lateFee > 0 && <Row k="Late fee" v={`${currency(r.money.lateFee)} · ${r.money.lateDays} day${r.money.lateDays === 1 ? '' : 's'} late${r.money.lateFeeStatus ? ` · ${cap(r.money.lateFeeStatus)}` : ''}`} />}
                    <Row k="Payment" v={PAYMENT[r.money.paymentStatus] || cap(r.money.paymentStatus)} />
                    {r.money.ownerPayout !== undefined && <Row k="Owner payout" v={`${currency(r.money.ownerPayout)}${r.money.payoutStatus ? ` · ${cap(r.money.payoutStatus)}` : ''}`} />}
                    {staff && <>
                        <Row k="Label cost" v={currency(r.money.labelCost)} />
                        <Row k="Stripe payment" mono v={r.money.stripePaymentId} />
                        <Row k="Stripe transfer" mono v={r.money.stripeTransferId} />
                    </>}
                </Box>

                <Box title="Insurance" right={staff && !editing && onSaveInsurance && (
                    <button onClick={() => setEditing(true)} className="text-xs font-semibold text-rl-blue-600 hover:underline print:hidden">{p.status === 'none' ? 'Add policy' : 'Edit'}</button>
                )}>
                    {editing
                        ? <InsuranceForm record={r} onSave={onSaveInsurance} onDone={() => setEditing(false)} />
                        : p.status === 'none'
                            ? <p className="text-sm text-rl-gray">No insurance policy on file for this rental.</p>
                            : <>
                                <Row k="Status" v={<Pill cls={POLICY_CLS[p.status] || POLICY_CLS.none}>{cap(p.status)}</Pill>} />
                                <Row k="Insurer" v={p.provider} />
                                <Row k="Policy #" mono v={p.policyNumber} />
                                <Row k="Coverage" v={currency(p.coverageAmount)} />
                                <Row k="Deductible" v={currency(p.deductible)} />
                                <Row k="Premium" v={p.premium == null ? null : `${currency(p.premium)}${p.paidBy ? ` · paid by ${p.paidBy}` : ''}`} />
                                <Row k="Covers" v={p.startsOn || p.endsOn ? `${day(p.startsOn)} → ${day(p.endsOn)}` : null} />
                                {(p.claimNumber || p.claimStatus) && <Row k="Insurance claim" v={`${p.claimNumber || ''} ${p.claimStatus ? `(${p.claimStatus})` : ''}`} />}
                                {p.certificateUrl && <a href={p.certificateUrl} target="_blank" rel="noreferrer" className="text-xs font-semibold text-rl-blue-600 hover:underline print:hidden">View certificate</a>}
                                {staff && p.notes && <p className="text-xs text-rl-gray mt-2 whitespace-pre-line">Notes: {p.notes}</p>}
                            </>}
                </Box>
            </div>

            {r.shipping && (
                <Box title="Shipping">
                    <div className="grid sm:grid-cols-2 gap-4">
                        <Leg title="Send (owner → renter)" leg={r.shipping.outbound} />
                        <Leg title="Return (renter → owner)" leg={r.shipping.return} />
                    </div>
                </Box>
            )}

            {r.chat && <Chat record={r} onSend={onSendChat} />}

            <div className="grid md:grid-cols-2 gap-3">
                <Box title="Claims & condition photos">
                    <Row k="Photos" v={`${r.photos.pickup} at pickup · ${r.photos.return} at return · ${r.photos.claim} evidence`} />
                    {r.claims.length === 0 ? <p className="text-sm text-rl-gray mt-1">No claims.</p> : r.claims.map(c => (
                        <Row key={c.id} k={`${cap(c.type)} (by ${c.filerRole})`}
                            v={`${cap(c.status)}${c.amountRequested ? ` · asked ${currency(c.amountRequested)}` : ''}${c.amountApproved != null ? ` · approved ${currency(c.amountApproved)}` : ''}`} />
                    ))}
                </Box>
                <Box title="Timeline">
                    <ol className="space-y-1">
                        {r.timeline.map((t, i) => (
                            <li key={i} className="text-sm flex gap-3">
                                <span className="text-xs text-rl-gray-2 w-32 shrink-0">{when(t.at)}</span>
                                <span className="text-rl-dark">{t.what}</span>
                            </li>
                        ))}
                    </ol>
                </Box>
            </div>
        </div>
    )
}
