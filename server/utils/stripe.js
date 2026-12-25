import Stripe from 'stripe'

// Stripe is optional: without STRIPE_SECRET_KEY the app runs with payments off
// (bookings work exactly as before, no money moves).
const key = process.env.STRIPE_SECRET_KEY || ''

// Safety: refuse live keys unless explicitly allowed (we build and test in the sandbox)
if (key.startsWith('sk_live_') && process.env.STRIPE_ALLOW_LIVE !== 'true') {
    throw new Error('A live Stripe key is set but STRIPE_ALLOW_LIVE is not "true". Use sandbox (sk_test_) keys.')
}

export const stripe = key ? new Stripe(key, { maxNetworkRetries: 2, appInfo: { name: 'Rentaleze' } }) : null
export const paymentsEnabled = !!stripe

// Owner fee: the platform keeps this share of the rental price (renters also pay a 12% service fee)
export const OWNER_FEE = Number(process.env.OWNER_FEE_RATE || 0.10)

export const toCents = (dollars) => Math.round(Number(dollars) * 100)

// Where Stripe sends people back to (beta site in production, Vite dev server locally)
export function appUrl(req) {
    if (process.env.FRONTEND_URL) return process.env.FRONTEND_URL.replace(/\/$/, '')
    const origin = req.get('origin')
    if (origin && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin
    return 'http://localhost:5173'
}
