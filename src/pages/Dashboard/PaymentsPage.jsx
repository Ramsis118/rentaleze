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

            <p className="text-xs text-rl-gray mt-4">
                See each rental's payment on your <Link to="/dashboard/bookings" className="underline">Bookings</Link> page.
            </p>
        </div>
    )
}
