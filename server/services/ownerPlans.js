// Stripe side of the owner plans: Boost ($5/week, one-time Checkout) and Pro ($15/month subscription).
import { v4 as uuidv4 } from 'uuid'
import db from '../db/database.js'
import { stripe, paymentsEnabled, toCents, appUrl } from '../utils/stripe.js'
import { PLAN, isProUser, nowIso } from './plans.js'
import { ensureCustomer } from './bookingPayments.js'

const iso = (d) => d.toISOString().replace('T', ' ').slice(0, 19)

// ─── Boost ───
export async function createBoostCheckout(userId, listingId, weeks, req) {
    const l = db.prepare('SELECT id, owner_id, title, status FROM listings WHERE id = ?').get(listingId)
    if (!l || l.owner_id !== userId) return { error: 'Listing not found', status: 404 }
    if (l.status !== 'active') return { error: 'Only live listings can be boosted. Publish it first.' }
    weeks = Math.min(Math.max(parseInt(weeks, 10) || 1, 1), 4)
    const amount = PLAN.boostWeekly * weeks
    const id = uuidv4()
    db.prepare('INSERT INTO boosts (id, listing_id, owner_id, weeks, amount) VALUES (?, ?, ?, ?, ?)').run(id, l.id, userId, weeks, amount)
    const app = appUrl(req)
    const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        customer: await ensureCustomer(userId),
        line_items: [{ quantity: 1, price_data: { currency: 'usd', unit_amount: toCents(amount), product_data: { name: `Boost: ${l.title}`.slice(0, 250), description: `Shown first in Rentaleze search for ${weeks} week${weeks === 1 ? '' : 's'}` } } }],
        metadata: { kind: 'boost', boost_id: id, listing_id: l.id },
        payment_intent_data: { description: `Rentaleze Boost (${weeks} wk)`, metadata: { kind: 'boost', boost_id: id } },
        success_url: `${app}/dashboard/listings?boost=success&boost_id=${id}`,
        cancel_url: `${app}/dashboard/listings?boost=cancelled`
    })
    db.prepare('UPDATE boosts SET checkout_session_id = ? WHERE id = ?').run(session.id, id)
    return { url: session.url, boostId: id }
}

// Turn a paid Boost on (stacks on top of any Boost still running). Safe to call twice.
export function activateBoost(boostId) {
    const b = db.prepare('SELECT * FROM boosts WHERE id = ?').get(boostId)
    if (!b || b.status !== 'pending') return b
    const l = db.prepare('SELECT boosted_until FROM listings WHERE id = ?').get(b.listing_id)
    const now = nowIso()
    const start = l?.boosted_until && l.boosted_until > now ? new Date(l.boosted_until.replace(' ', 'T') + 'Z') : new Date()
    const end = new Date(start.getTime() + b.weeks * 7 * 864e5)
    const claimed = db.prepare(`UPDATE boosts SET status = 'active', starts_at = ?, ends_at = ? WHERE id = ? AND status = 'pending'`).run(iso(start), iso(end), b.id)
    if (claimed.changes) db.prepare('UPDATE listings SET boosted_until = ? WHERE id = ?').run(iso(end), b.listing_id)
    return db.prepare('SELECT * FROM boosts WHERE id = ?').get(b.id)
}

export async function syncBoost(boostId, userId) {
    const b = db.prepare('SELECT * FROM boosts WHERE id = ? AND owner_id = ?').get(boostId, userId)
    if (!b) return null
    if (b.status === 'pending' && b.checkout_session_id && paymentsEnabled) {
        const s = await stripe.checkout.sessions.retrieve(b.checkout_session_id)
        if (s.payment_status === 'paid') return activateBoost(b.id)
    }
    return b
}

// ─── Pro ───
export async function createProCheckout(userId, req) {
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(userId)
    if (isProUser(u)) return { error: 'You already have Rentaleze Pro.' }
    const app = appUrl(req)
    const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer: await ensureCustomer(userId),
        line_items: [{
            quantity: 1,
            price_data: {
                currency: 'usd', unit_amount: toCents(PLAN.proMonthly), recurring: { interval: 'month' },
                product_data: { name: 'Rentaleze Pro', description: `${Math.round(PLAN.proOwnerFee * 100)}% owner fee instead of ${Math.round(PLAN.standardOwnerFee * 100)}%, unlimited listings, Pro badge` }
            }
        }],
        subscription_data: { metadata: { kind: 'pro', user_id: userId } },
        metadata: { kind: 'pro', user_id: userId },
        success_url: `${app}/dashboard/payments?pro=success&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${app}/dashboard/payments?pro=cancelled`
    })
    return { url: session.url }
}

const PRO_STATUS = { active: 'active', trialing: 'active', past_due: 'past_due', unpaid: 'canceled', canceled: 'canceled', incomplete_expired: 'canceled', incomplete: null, paused: 'canceled' }

// Mirror a Stripe subscription onto the user (webhook or after Checkout)
export function applySubscription(sub) {
    if (!sub) return null
    const userId = sub.metadata?.user_id || db.prepare('SELECT id FROM users WHERE stripe_customer_id = ?').get(typeof sub.customer === 'string' ? sub.customer : sub.customer?.id)?.id
    if (!userId) return null
    const status = PRO_STATUS[sub.status]
    if (status === null || status === undefined) return userId   // still being set up
    const periodEnd = sub.current_period_end || sub.items?.data?.[0]?.current_period_end
    db.prepare('UPDATE users SET pro_status = ?, pro_subscription_id = ?, pro_period_end = ? WHERE id = ?')
        .run(status, sub.id, periodEnd ? new Date(periodEnd * 1000).toISOString().slice(0, 10) : null, userId)
    return userId
}

export async function syncProSession(sessionId, userId) {
    const s = await stripe.checkout.sessions.retrieve(sessionId, { expand: ['subscription'] })
    if (s.metadata?.kind !== 'pro' || (userId && s.metadata?.user_id !== userId)) return null
    if (s.subscription && typeof s.subscription === 'object') applySubscription(s.subscription)
    return s
}

export async function proSummary(userId) {
    const u = db.prepare('SELECT pro_status, pro_subscription_id, pro_period_end FROM users WHERE id = ?').get(userId)
    let cancelAtPeriodEnd = false
    if (paymentsEnabled && u?.pro_subscription_id && isProUser(u)) {
        try { cancelAtPeriodEnd = !!(await stripe.subscriptions.retrieve(u.pro_subscription_id)).cancel_at_period_end } catch { /* ignore */ }
    }
    const active = db.prepare(`SELECT COUNT(*) n FROM listings WHERE owner_id = ? AND status = 'active'`).get(userId).n
    return {
        pro: isProUser(u), status: u?.pro_status || null, periodEnd: u?.pro_period_end || null, cancelAtPeriodEnd,
        price: PLAN.proMonthly, proFee: PLAN.proOwnerFee, standardFee: PLAN.standardOwnerFee,
        freeListingLimit: PLAN.freeListingLimit, activeListings: active, boostWeekly: PLAN.boostWeekly
    }
}

// Cancel at the end of the paid month (or undo that)
export async function setProCancel(userId, cancel) {
    const u = db.prepare('SELECT pro_subscription_id FROM users WHERE id = ?').get(userId)
    if (!u?.pro_subscription_id) return { error: 'You don’t have Rentaleze Pro.' }
    const sub = await stripe.subscriptions.update(u.pro_subscription_id, { cancel_at_period_end: !!cancel })
    applySubscription(sub)
    return { ok: true }
}
