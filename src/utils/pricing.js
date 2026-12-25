// Rental price from daily / weekly / monthly rates. Shared by the server (what we charge) and
// the listing page (what we show), so the two always agree.
//
// Picks the cheapest mix of months (30 days), weeks (7 days) and days that covers the rental.
// It may cover a few extra days when that's cheaper (6 days at $30 = $180, but a $150 week covers it).

const round = (n) => Math.round(n * 100) / 100
const MONTH = 30
const WEEK = 7

export function priceRental({ days, daily, weekly, monthly, qty = 1 }) {
    days = Math.max(1, Math.floor(Number(days) || 1))
    daily = Number(daily) || 0
    weekly = Number(weekly) > 0 ? Number(weekly) : null
    monthly = Number(monthly) > 0 ? Number(monthly) : null
    const limit = days + (monthly ? MONTH : weekly ? WEEK : 0)

    // cost[d] = cheapest way to cover exactly d days; how[d] = the last unit used
    const cost = new Array(limit + 1).fill(Infinity)
    const how = new Array(limit + 1).fill(null)
    cost[0] = 0
    for (let d = 1; d <= limit; d++) {
        const tryUnit = (len, price, unit) => {
            if (price == null || d < len) return
            const c = cost[d - len] + price
            if (c < cost[d] - 1e-9) { cost[d] = c; how[d] = unit }
        }
        tryUnit(1, daily, 'day')
        tryUnit(WEEK, weekly, 'week')
        tryUnit(MONTH, monthly, 'month')
    }
    let best = days
    for (let d = days; d <= limit; d++) if (cost[d] < cost[best] - 1e-9) best = d

    const counts = { month: 0, week: 0, day: 0 }
    for (let d = best; d > 0;) {
        const unit = how[d]
        counts[unit]++
        d -= unit === 'month' ? MONTH : unit === 'week' ? WEEK : 1
    }
    const lines = []
    if (counts.month) lines.push({ unit: 'month', count: counts.month, price: monthly, amount: round(counts.month * monthly * qty) })
    if (counts.week) lines.push({ unit: 'week', count: counts.week, price: weekly, amount: round(counts.week * weekly * qty) })
    if (counts.day) lines.push({ unit: 'day', count: counts.day, price: daily, amount: round(counts.day * daily * qty) })
    const total = round(cost[best] * qty)
    const allDaily = round(days * daily * qty)
    return { total, lines, savings: round(Math.max(0, allDaily - total)), qty }
}

// "2 weeks × $150 + 3 days × $30"
export function describePrice(result) {
    const unit = (l) => `${l.count} ${l.unit}${l.count === 1 ? '' : 's'} × $${l.price}`
    return result.lines.map(unit).join(' + ') + (result.qty > 1 ? ` × ${result.qty}` : '')
}
