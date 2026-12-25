// A listing's calendar: confirmed bookings plus dates the owner blocked.
// Dates are YYYY-MM-DD; a range is [start, end) — end is the day the item is free again.
import { v4 as uuidv4 } from 'uuid'
import db from '../db/database.js'

export const BLOCKING = ['accepted', 'active']   // booking statuses that hold the calendar
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const MAX_BLOCK_DAYS = 366

// Is any part of [start, end) taken by a confirmed booking or an owner block?
export function isUnavailable(listingId, start, end, ignoreBookingId = '') {
    const booked = db.prepare(`SELECT 1 FROM bookings WHERE listing_id = ? AND id != ?
        AND status IN (${BLOCKING.map(() => '?').join(',')}) AND start_date < ? AND end_date > ? LIMIT 1`)
        .get(listingId, ignoreBookingId, ...BLOCKING, end, start)
    if (booked) return 'booked'
    const blocked = db.prepare('SELECT 1 FROM listing_blocks WHERE listing_id = ? AND start_date < ? AND end_date > ? LIMIT 1').get(listingId, end, start)
    return blocked ? 'blocked' : null
}

// What renters see: just the unavailable ranges (no booking details)
export function unavailableRanges(listingId, { includeBlockIds = false } = {}) {
    const today = new Date().toISOString().slice(0, 10)
    const booked = db.prepare(`SELECT start_date, end_date FROM bookings WHERE listing_id = ? AND end_date > ?
        AND status IN (${BLOCKING.map(() => '?').join(',')}) ORDER BY start_date`).all(listingId, today, ...BLOCKING)
        .map(b => ({ start: b.start_date, end: b.end_date, kind: 'booked' }))
    const blocked = db.prepare('SELECT id, start_date, end_date, note FROM listing_blocks WHERE listing_id = ? AND end_date > ? ORDER BY start_date')
        .all(listingId, today)
        .map(b => ({ start: b.start_date, end: b.end_date, kind: 'blocked', ...(includeBlockIds ? { id: b.id, note: b.note || null } : {}) }))
    return [...booked, ...blocked].sort((a, b) => a.start.localeCompare(b.start))
}

export function addBlock(listingId, { startDate, endDate, note }) {
    if (!DATE_RE.test(startDate || '') || !DATE_RE.test(endDate || '')) return { error: 'Choose the first and last unavailable days.' }
    if (endDate <= startDate) return { error: 'The end date must be after the start date.' }
    const days = Math.round((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 864e5)
    if (days > MAX_BLOCK_DAYS) return { error: 'You can block up to a year at a time.' }
    const today = new Date(Date.now() - 864e5).toISOString().slice(0, 10)
    if (endDate <= today) return { error: 'Those dates are in the past.' }
    const clash = db.prepare(`SELECT number FROM bookings WHERE listing_id = ? AND status IN (${BLOCKING.map(() => '?').join(',')})
        AND start_date < ? AND end_date > ? LIMIT 1`).get(listingId, ...BLOCKING, endDate, startDate)
    if (clash) return { error: `A confirmed rental (RZB-${clash.number}) is booked during those dates. Cancel it first if you can't honor it.` }
    const id = uuidv4()
    db.prepare('INSERT INTO listing_blocks (id, listing_id, start_date, end_date, note) VALUES (?, ?, ?, ?, ?)')
        .run(id, listingId, startDate, endDate, String(note || '').trim().slice(0, 200) || null)
    return { id }
}

export function removeBlock(listingId, blockId) {
    return db.prepare('DELETE FROM listing_blocks WHERE id = ? AND listing_id = ?').run(blockId, listingId).changes > 0
}
