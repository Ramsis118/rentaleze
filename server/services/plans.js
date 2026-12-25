// Owner plans: free vs Pro ($15/month: 7% owner fee, unlimited listings, Pro badge),
// and Boost ($5/week: listing shown first in search). Prices can be changed with env settings.
import db from '../db/database.js'

const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v) : d)

export const PLAN = {
    proMonthly: num(process.env.PRO_PRICE_MONTHLY, 15),
    proOwnerFee: num(process.env.PRO_OWNER_FEE, 0.07),
    boostWeekly: num(process.env.BOOST_PRICE_WEEKLY, 5),
    freeListingLimit: num(process.env.FREE_LISTING_LIMIT, 10),
    standardOwnerFee: num(process.env.OWNER_FEE, 0.10)
}

export const nowIso = () => new Date().toISOString().replace('T', ' ').slice(0, 19)

export function isProUser(user) {
    if (!user) return false
    if (user.pro_status !== 'active' && user.pro_status !== 'past_due') return false
    // Grace: keep Pro through the paid period even if a renewal is being retried
    return !user.pro_period_end || user.pro_period_end >= nowIso().slice(0, 10)
}

export function ownerFeeFor(ownerId) {
    const u = db.prepare('SELECT pro_status, pro_period_end FROM users WHERE id = ?').get(ownerId)
    return isProUser(u) ? PLAN.proOwnerFee : PLAN.standardOwnerFee
}

// Free owners can have up to FREE_LISTING_LIMIT active listings at once
export function listingLimitError(ownerId, { excludeListingId = '' } = {}) {
    const u = db.prepare('SELECT pro_status, pro_period_end, role FROM users WHERE id = ?').get(ownerId)
    if (isProUser(u) || u?.role === 'admin') return null
    const active = db.prepare(`SELECT COUNT(*) n FROM listings WHERE owner_id = ? AND status = 'active' AND id != ?`).get(ownerId, excludeListingId).n
    if (active >= PLAN.freeListingLimit) {
        return `Free accounts can have ${PLAN.freeListingLimit} active listings. Pause one, or upgrade to Rentaleze Pro for unlimited listings.`
    }
    return null
}
