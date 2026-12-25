import { Router } from 'express'
import db from '../db/database.js'
import { authenticate } from '../middleware/auth.js'
import { stripe, paymentsEnabled, appUrl, OWNER_FEE } from '../utils/stripe.js'
import { createCheckout, syncCheckout, payWaiting } from '../services/bookingPayments.js'

const router = Router()

const off = (res) => res.status(503).json({ error: 'Payments are not turned on yet.' })

// Is Stripe on? (the frontend uses this to show the right wording)
router.get('/config', (req, res) => {
    res.json({ enabled: paymentsEnabled, ownerFeeRate: OWNER_FEE })
})

// ─── Owner payouts (Stripe Connect) ─────────────────────────────────────────

function payoutSummary(userId) {
    return db.prepare(`
        SELECT
          COALESCE(SUM(CASE WHEN b.payout_status = 'paid' THEN b.owner_payout END), 0) AS paid,
          COALESCE(SUM(CASE WHEN b.status = 'completed' AND b.payment_status = 'captured' AND b.transfer_id IS NULL THEN b.owner_payout END), 0) AS waiting,
          COALESCE(SUM(CASE WHEN b.status IN ('accepted','active') AND b.payment_status = 'captured' THEN b.owner_payout END), 0) AS upcoming
        FROM bookings b JOIN listings l ON l.id = b.listing_id WHERE l.owner_id = ?
    `).get(userId)
}

router.get('/connect/status', authenticate, async (req, res) => {
    try {
        const user = db.prepare('SELECT stripe_account_id FROM users WHERE id = ?').get(req.user.id)
        const summary = payoutSummary(req.user.id)
        if (!paymentsEnabled || !user.stripe_account_id) {
            return res.json({ enabled: paymentsEnabled, connected: false, ready: false, ...summary })
        }
        const account = await stripe.accounts.retrieve(user.stripe_account_id)
        const ready = account.capabilities?.transfers === 'active'
        // Pay anything that was waiting for setup to finish
        if (ready && summary.waiting > 0) {
            await payWaiting(req.user.id)
            Object.assign(summary, payoutSummary(req.user.id))
        }
        res.json({
            enabled: true,
            connected: true,
            ready,
            detailsSubmitted: account.details_submitted,
            payoutsEnabled: account.payouts_enabled,
            needsInfo: (account.requirements?.currently_due || []).length > 0,
            ...summary
        })
    } catch (error) {
        console.error('Connect status error:', error.message)
        res.status(500).json({ error: 'Could not load payout status.' })
    }
})

// Create (once) the owner's connected account and send them to Stripe's onboarding
router.post('/connect/onboard', authenticate, async (req, res) => {
    if (!paymentsEnabled) return off(res)
    try {
        const user = db.prepare('SELECT id, email, stripe_account_id FROM users WHERE id = ?').get(req.user.id)
        let accountId = user.stripe_account_id
        if (!accountId) {
            const account = await stripe.accounts.create({
                country: 'US',
                email: user.email,
                // Platform-owned pricing and losses, owners use the Express Dashboard
                controller: {
                    fees: { payer: 'application' },
                    losses: { payments: 'application' },
                    stripe_dashboard: { type: 'express' }
                },
                capabilities: { transfers: { requested: true } },
                business_profile: {
                    product_description: 'Rents out personal items to other people on Rentaleze.com',
                    url: 'https://rentaleze.com'
                },
                metadata: { user_id: user.id }
            }, { idempotencyKey: `connect_account_${user.id}` })
            accountId = account.id
            db.prepare('UPDATE users SET stripe_account_id = ? WHERE id = ?').run(accountId, user.id)
        }
        const app = appUrl(req)
        const link = await stripe.accountLinks.create({
            account: accountId,
            type: 'account_onboarding',
            refresh_url: `${app}/dashboard/payments?connect=refresh`,
            return_url: `${app}/dashboard/payments?connect=done`
        })
        res.json({ url: link.url })
    } catch (error) {
        console.error('Connect onboard error:', error.message)
        res.status(500).json({ error: 'Could not start payout setup. Please try again.' })
    }
})

// One-time link into the owner's Stripe Express Dashboard (payouts, bank account, tax forms)
router.post('/connect/dashboard', authenticate, async (req, res) => {
    if (!paymentsEnabled) return off(res)
    try {
        const user = db.prepare('SELECT stripe_account_id FROM users WHERE id = ?').get(req.user.id)
        if (!user.stripe_account_id) return res.status(400).json({ error: 'Set up payouts first.' })
        const link = await stripe.accounts.createLoginLink(user.stripe_account_id)
        res.json({ url: link.url })
    } catch (error) {
        console.error('Connect dashboard error:', error.message)
        res.status(500).json({ error: 'Finish payout setup first, then try again.' })
    }
})

// ─── Renter checkout ────────────────────────────────────────────────────────

const ownBooking = (id, userId) => db.prepare(`SELECT b.*, l.title FROM bookings b JOIN listings l ON l.id = b.listing_id
    WHERE b.id = ? AND b.user_id = ?`).get(id, userId)

// New Checkout page for a booking that hasn't been paid yet ("Pay now")
router.post('/bookings/:id/checkout', authenticate, async (req, res) => {
    if (!paymentsEnabled) return off(res)
    try {
        const booking = ownBooking(req.params.id, req.user.id)
        if (!booking) return res.status(404).json({ error: 'Booking not found' })
        await syncCheckout(booking.id).catch(() => {})   // maybe they already paid
        const fresh = ownBooking(booking.id, req.user.id)
        if (fresh.status !== 'awaiting_payment') return res.status(400).json({ error: 'This booking is already paid.' })
        res.json({ url: await createCheckout(fresh, req) })
    } catch (error) {
        console.error('Checkout error:', error.message)
        res.status(500).json({ error: 'Could not open checkout. Please try again.' })
    }
})

// Called when Stripe sends the renter back
router.post('/bookings/:id/sync', authenticate, async (req, res) => {
    if (!paymentsEnabled) return off(res)
    try {
        const booking = ownBooking(req.params.id, req.user.id)
        if (!booking) return res.status(404).json({ error: 'Booking not found' })
        await syncCheckout(booking.id)
        const fresh = ownBooking(booking.id, req.user.id)
        res.json({ id: fresh.id, status: fresh.status, paymentStatus: fresh.payment_status })
    } catch (error) {
        console.error('Sync error:', error.message)
        res.status(500).json({ error: 'Could not confirm payment yet. Refresh in a moment.' })
    }
})

// ─── Webhook (mounted in index.js with the raw body, before express.json) ──
export async function stripeWebhook(req, res) {
    const secret = process.env.STRIPE_WEBHOOK_SECRET
    if (!paymentsEnabled || !secret) return res.status(503).send('Webhooks not configured')
    let event
    try {
        event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], secret)
    } catch (err) {
        return res.status(400).send('Webhook signature check failed')
    }
    try {
        const obj = event.data.object
        switch (event.type) {
            case 'checkout.session.completed':
            case 'checkout.session.expired':
                if (obj.metadata?.booking_id) await syncCheckout(obj.metadata.booking_id)
                break
            case 'account.updated': {
                const owner = db.prepare('SELECT id FROM users WHERE stripe_account_id = ?').get(obj.id)
                if (owner && obj.capabilities?.transfers === 'active') await payWaiting(owner.id)
                break
            }
        }
        res.json({ received: true })
    } catch (err) {
        console.error('Webhook handling error:', err.message)
        res.status(500).send('Webhook handler error')   // Stripe will retry
    }
}

export default router
