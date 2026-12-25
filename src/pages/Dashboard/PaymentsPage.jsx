import React, { useState, useEffect } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import api from '../../api'

const currency = (n) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n || 0)

export default function PaymentsPage() {
    const [searchParams, setSearchParams] = useSearchParams()
    const [status, setStatus] = useState(null)
    const [loading, setLoading] = useState(true)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const [notice, setNotice] = useState('')

    useEffect(() => {
        const from = searchParams.get('connect')
        if (from) {
            setSearchParams({}, { replace: true })
            if (from === 'done') setNotice('Thanks! Stripe is checking your details. This page shows when payouts are ready.')
            if (from === 'refresh') setNotice('That setup link expired. Press the button to continue where you left off.')
        }
        api.getPayoutStatus()
            .then(setStatus)
            .catch(err => setError(err.message))
            .finally(() => setLoading(false))
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    const go = async (fn) => {
        setBusy(true)
        setError('')
        try {
            const { url } = await fn()
            window.location.assign(url)   // Stripe-hosted page
        } catch (err) {
            setError(err.message)
            setBusy(false)
        }
    }

    if (loading) {
        return (
            <div className="py-12 flex justify-center">
                <div className="animate-spin w-8 h-8 rounded-full border-4 border-rl-gray-3 border-t-rl-blue" />
            </div>
        )
    }

    return (
        <div className="max-w-2xl">
            <h1 className="text-2xl font-extrabold text-rl-dark mb-6">Payments &amp; Payouts</h1>

            {notice && <div className="mb-4 bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm rounded-xl px-4 py-3">{notice}</div>}
            {error && <div className="mb-4 bg-red-50 border border-red-200 text-red-700 text-sm rounded-xl px-4 py-3">{error}</div>}

            {/* Renting */}
            <section className="border border-rl-gray-3 rounded-xl p-5 bg-white mb-6">
                <h2 className="font-bold text-rl-dark mb-1">💳 Paying for rentals</h2>
                <p className="text-sm text-rl-gray">
                    You enter your card on Stripe's secure checkout page when you book. Rentaleze never sees or stores
                    your full card number. For requests, your card is only held until the owner accepts.
                </p>
            </section>

            {/* Owning */}
            <section className="border border-rl-gray-3 rounded-xl p-5 bg-white">
                <h2 className="font-bold text-rl-dark mb-1">🏦 Getting paid for your items</h2>

                {!status?.enabled ? (
                    <p className="text-sm text-rl-gray">Payouts aren't turned on yet.</p>
                ) : (
                    <>
                        <p className="text-sm text-rl-gray mb-4">
                            Payouts are handled by Stripe. When a rental is returned, your share goes to your payout
                            account and Stripe deposits it to your bank.
                        </p>

                        <div className="grid grid-cols-3 gap-3 mb-5">
                            {[['Coming up', status.upcoming], ['Waiting for setup', status.waiting], ['Paid out', status.paid]].map(([label, value]) => (
                                <div key={label} className="bg-rl-gray-4 rounded-lg px-3 py-2">
                                    <div className="text-[11px] text-rl-gray">{label}</div>
                                    <div className="font-bold text-rl-dark">{currency(value)}</div>
                                </div>
                            ))}
                        </div>

                        {status.ready ? (
                            <div className="flex flex-wrap items-center gap-3">
                                <span className="text-sm font-semibold text-emerald-700">✓ Payouts are set up</span>
                                <button disabled={busy} onClick={() => go(() => api.openPayoutDashboard())} className="btn-outline text-sm disabled:opacity-60">
                                    {busy ? 'Opening…' : 'View payouts & bank account'}
                                </button>
                            </div>
                        ) : (
                            <div>
                                <p className="text-sm text-rl-dark mb-3">
                                    {status.connected
                                        ? (status.needsInfo ? 'Stripe needs a bit more information before you can get paid.' : 'Stripe is reviewing your details. This usually takes a few minutes.')
                                        : 'Takes about 5 minutes. Stripe asks for your name, date of birth, the last 4 of your SSN, and your bank account.'}
                                </p>
                                <button disabled={busy} onClick={() => go(() => api.startPayoutSetup())} className="btn-primary text-sm disabled:opacity-60">
                                    {busy ? 'Opening Stripe…' : status.connected ? 'Continue payout setup' : 'Set up payouts'}
                                </button>
                            </div>
                        )}
                    </>
                )}
            </section>

            <ProPlanCard />

            <p className="text-xs text-rl-gray mt-4">
                See each rental's payment on your <Link to="/dashboard/bookings" className="underline">Bookings</Link> page.
            </p>
        </div>
    )
}


// Rentaleze Pro: $15/month, lower owner fee, unlimited listings, Pro badge
function ProPlanCard() {
    const [searchParams, setSearchParams] = useSearchParams()
    const [plan, setPlan] = useState(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const [notice, setNotice] = useState('')

    useEffect(() => {
        const result = searchParams.get('pro')
        const sessionId = searchParams.get('session_id')
        if (result) setSearchParams({}, { replace: true })
        const load = result === 'success'
            ? api.request('/payments/pro/sync', { method: 'POST', body: JSON.stringify({ sessionId }) })
            : api.request('/payments/plans')
        load.then(p => {
            setPlan(p)
            if (result === 'success') setNotice(p.pro ? 'Welcome to Rentaleze Pro! Your lower fee applies to new bookings.' : 'Payment received. Pro turns on in a moment, refresh shortly.')
            if (result === 'cancelled') setNotice('No changes made. You were not charged.')
        }).catch(err => setError(err.message))
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    const pct = (n) => `${Math.round(n * 100)}%`
    const endDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '')

    const subscribe = async () => {
        setBusy(true); setError('')
        try { window.location.assign((await api.request('/payments/pro', { method: 'POST' })).url) }
        catch (err) { setError(err.message); setBusy(false) }
    }
    const toggleCancel = async (cancel) => {
        setBusy(true); setError('')
        try { setPlan(await api.request('/payments/pro/cancel', { method: 'POST', body: JSON.stringify({ cancel }) })) }
        catch (err) { setError(err.message) }
        setBusy(false)
    }

    if (!plan && !error) return null
    return (
        <section className="border border-rl-gray-3 rounded-xl p-5 bg-white mt-6">
            <div className="flex items-center gap-2 mb-1">
                <h2 className="font-bold text-rl-dark">⭐ Rentaleze Pro</h2>
                {plan?.pro && <span className="text-[10px] font-bold text-white bg-rl-dark rounded px-1.5 py-0.5">PRO</span>}
            </div>
            {notice && <p className="text-sm text-emerald-700 mb-2">{notice}</p>}
            {error && <p className="text-sm text-red-600 mb-2">{error}</p>}
            {plan && (plan.pro ? (
                <>
                    <p className="text-sm text-rl-gray mb-3">
                        You pay a {pct(plan.proFee)} fee instead of {pct(plan.standardFee)}, can list as many items as you like, and show a Pro badge.
                        {' '}{plan.cancelAtPeriodEnd ? `Pro ends on ${endDate(plan.periodEnd)}.` : `Renews ${endDate(plan.periodEnd)} for $${plan.price}.`}
                    </p>
                    <button disabled={busy} onClick={() => toggleCancel(!plan.cancelAtPeriodEnd)} className="btn-outline text-sm disabled:opacity-60">
                        {busy ? 'Saving…' : plan.cancelAtPeriodEnd ? 'Keep Pro' : 'Cancel at end of month'}
                    </button>
                </>
            ) : (
                <>
                    <ul className="text-sm text-rl-dark-3 space-y-1 mb-3">
                        <li>✓ Owner fee {pct(plan.proFee)} instead of {pct(plan.standardFee)}</li>
                        <li>✓ Unlimited live listings (free accounts: {plan.freeListingLimit}; you have {plan.activeListings})</li>
                        <li>✓ Pro badge on your listings</li>
                    </ul>
                    <button disabled={busy} onClick={subscribe} className="btn-primary text-sm disabled:opacity-60">
                        {busy ? 'Opening Stripe…' : `Get Pro for $${plan.price}/month`}
                    </button>
                    <p className="text-xs text-rl-gray mt-2">Cancel any time; Pro stays on until the end of the month you paid for.</p>
                </>
            ))}
        </section>
    )
}
