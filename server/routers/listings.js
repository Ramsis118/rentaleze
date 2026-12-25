import { Router } from 'express'
import { v4 as uuidv4 } from 'uuid'
import multer from 'multer'
import path from 'path'
import db, { demoListingsEnabled } from '../db/database.js'
import { UPLOADS_DIR } from '../utils/paths.js'
import { authenticate, optionalAuth } from '../middleware/auth.js'
import { CATEGORIES } from '../../src/data/listings.js'
import { validatePackage, validateAddress, publicPackage, listingShipFrom } from '../services/shipping.js'
import { itemNo } from '../services/rentalRecord.js'
import { lookupZip, milesBetween, boundingBox } from '../services/geo.js'
import { unavailableRanges, addBlock, removeBlock } from '../services/calendar.js'
import { isProUser, listingLimitError, nowIso } from '../services/plans.js'
import { depositFor } from '../services/moneyRules.js'

export const CANCELLATION_POLICIES = ['flexible', 'moderate', 'strict']

const router = Router()

const VALID_CATEGORIES = CATEGORIES.filter(c => c.id !== 'all').map(c => c.id)
const VALID_CONDITIONS = ['New', 'Like New', 'Good', 'Fair']
const OWNER_STATUSES = ['active', 'paused', 'draft']
const MAX_IMAGES = 10

// ─── Photo uploads ──────────────────────────────────────────────────────────
const listingUploadDir = path.join(UPLOADS_DIR, 'listings')

const IMAGE_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' }

const photoUpload = multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => cb(null, listingUploadDir),
        filename: (req, file, cb) => {
            cb(null, `${req.user.id}-${Date.now()}-${Math.round(Math.random() * 1e9)}${IMAGE_TYPES[file.mimetype]}`)
        }
    }),
    limits: { fileSize: 8 * 1024 * 1024, files: MAX_IMAGES },
    fileFilter: (req, file, cb) => {
        if (IMAGE_TYPES[file.mimetype]) cb(null, true)
        else cb(new Error('Only JPG, PNG or WebP images are allowed'))
    }
})

// ─── Helpers ────────────────────────────────────────────────────────────────
const parseJSON = (value, fallback) => {
    if (!value) return fallback
    try { return JSON.parse(value) } catch { return fallback }
}

export const BASE_SELECT = `
    SELECT l.*, u.first_name AS u_first, u.last_name AS u_last, u.avatar AS u_avatar,
           u.is_verified AS u_verified, u.created_at AS u_created, u.pro_status AS u_pro_status, u.pro_period_end AS u_pro_period_end
    FROM listings l
    JOIN users u ON u.id = l.owner_id
`

// Owner verification: demo listings keep their sample flag, real listings use the owner's account
const VERIFIED_SQL = `(CASE WHEN l.is_demo = 1 THEN l.verified ELSE (COALESCE(u.is_verified, 0) > 0) END)`

export function toListing(row) {
    const isDemo = !!row.is_demo
    const ownerName = isDemo
        ? row.owner_name
        : `${row.u_first} ${row.u_last ? row.u_last[0] + '.' : ''}`.trim()
    return {
        id: row.id,
        itemNumber: itemNo(row.number),
        ownerId: row.owner_id,
        title: row.title,
        description: row.description || '',
        category: row.category,
        pricePerDay: row.price_per_day,
        pricePerWeek: row.price_per_week || null,
        pricePerMonth: row.price_per_month || null,
        cancellationPolicy: row.cancellation_policy || 'moderate',
        deposit: depositFor(row),   // what a renter's card could be charged if a damage claim is approved
        boosted: !!row.boosted_until && row.boosted_until > nowIso(),
        boostedUntil: row.boosted_until && row.boosted_until > nowIso() ? row.boosted_until : null,
        ownerPro: isProUser({ pro_status: row.u_pro_status, pro_period_end: row.u_pro_period_end }),
        hasLocation: row.lat != null,
        rating: row.rating || 0,
        reviewCount: row.review_count || 0,
        location: row.location || '',
        distance: row.distance || null,
        image: row.image || null,
        ownerName,
        ownerAvatar: isDemo ? row.owner_avatar : (row.u_avatar || null),
        badges: parseJSON(row.badges, []),
        verified: isDemo ? !!row.verified : (row.u_verified || 0) > 0,
        shipping: !!row.shipping,
        package: publicPackage(row),   // packed size + weight (no address)
        instantBook: !!row.instant_book,
        condition: row.item_condition || null,
        status: row.status,
        moderationNote: row.moderation_note || null,
        isDemo,
        createdAt: row.created_at
    }
}

function withDetails(listing, row) {
    const d = db.prepare('SELECT * FROM listing_details WHERE listing_id = ?').get(listing.id) || {}
    const reviews = db.prepare(`
        SELECT user_name AS name, user_avatar AS avatar, rating, text, date, created_at
        FROM reviews WHERE listing_id = ? AND COALESCE(reviewer_role, 'renter') = 'renter' ORDER BY created_at DESC
    `).all(listing.id)
    const images = parseJSON(d.images, [])
    return {
        ...listing,
        images: images.length ? images : (listing.image ? [listing.image] : []),
        includes: parseJSON(d.includes, []),
        specs: parseJSON(d.specs, {}),
        rules: parseJSON(d.rules, []),
        ownerSince: d.owner_since || (row.u_created ? new Date(row.u_created).getFullYear() : new Date().getFullYear()),
        ownerResponseRate: d.owner_response_rate ?? null,
        ownerResponseTime: d.owner_response_time || null,
        ownerTotalReviews: d.owner_total_reviews || 0,
        ownerBio: d.owner_bio || '',
        reviews: reviews.map(r => ({ ...r, date: r.date || (r.created_at ? new Date(r.created_at).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : '') }))
    }
}

const cleanList = (arr, max = 30, len = 200) =>
    Array.isArray(arr) ? arr.map(s => String(s).trim()).filter(Boolean).slice(0, max).map(s => s.slice(0, len)) : []

const isAllowedImage = (url) =>
    typeof url === 'string' && (url.startsWith('/uploads/listings/') || /^https:\/\/[^\s]+$/.test(url))

// Validate create/update input. `partial` allows missing fields on update.
function validateListing(body, { partial = false } = {}) {
    const errors = []
    const out = {}
    const has = (k) => body[k] !== undefined

    if (!partial || has('title')) {
        const title = String(body.title || '').trim()
        if (title.length < 3 || title.length > 100) errors.push('Title must be 3–100 characters')
        out.title = title
    }
    if (!partial || has('description')) {
        const description = String(body.description || '').trim()
        if (description.length > 5000) errors.push('Description must be under 5,000 characters')
        out.description = description
    }
    if (!partial || has('category')) {
        if (!VALID_CATEGORIES.includes(body.category)) errors.push('Choose a valid category')
        out.category = body.category
    }
    if (!partial || has('pricePerDay')) {
        const price = Number(body.pricePerDay)
        if (!Number.isFinite(price) || price < 1 || price > 10000) errors.push('Daily price must be between $1 and $10,000')
        out.price_per_day = Math.round(price * 100) / 100
    }
    if (!partial || has('location')) {
        out.location = String(body.location || '').trim().slice(0, 120)
    }
    if (!partial || has('condition')) {
        if (body.condition && !VALID_CONDITIONS.includes(body.condition)) errors.push('Choose a valid condition')
        out.item_condition = body.condition || null
    }
    if (!partial || has('shipping')) out.shipping = body.shipping ? 1 : 0
    if (!partial || has('package')) {
        const pkg = validatePackage(body.package || {})
        errors.push(...pkg.errors)
        out.package = pkg.data   // null clears it
    }
    if (!partial || has('shipFrom')) {
        if (body.shipFrom) {
            const addr = validateAddress(body.shipFrom, 'Ship-from address')
            errors.push(...addr.errors)
            out.ship_from = addr.data ? JSON.stringify(addr.data) : null
        } else {
            out.ship_from = null
        }
    }
    if (!partial || has('instantBook')) out.instant_book = body.instantBook ? 1 : 0
    for (const [key, col, label] of [['pricePerWeek', 'price_per_week', 'Weekly'], ['pricePerMonth', 'price_per_month', 'Monthly']]) {
        if (!partial || has(key)) {
            if (body[key] === '' || body[key] == null) out[col] = null
            else {
                const v = Number(body[key])
                if (!Number.isFinite(v) || v < 1 || v > 100000) errors.push(`${label} price must be between $1 and $100,000`)
                out[col] = Math.round(v * 100) / 100
            }
        }
    }
    if (!partial || has('pickupZip')) {
        if (body.pickupZip === '' || body.pickupZip == null) { out.pickup_zip = null; out.lat = null; out.lng = null }
        else {
            const z = lookupZip(body.pickupZip)
            if (!z) errors.push('Enter a valid 5-digit US ZIP code for pickup')
            else { out.pickup_zip = z.zip; out.lat = z.lat; out.lng = z.lng; out._zipPlace = `${z.city}, ${z.state}` }
        }
    }
    if (!partial || has('cancellationPolicy')) {
        const p = body.cancellationPolicy || 'moderate'
        if (!CANCELLATION_POLICIES.includes(p)) errors.push('Choose a cancellation policy')
        out.cancellation_policy = p
    }
    if (!partial || has('serialNumber')) {
        const serial = String(body.serialNumber ?? '').trim()
        if (serial.length > 100) errors.push('Serial number must be under 100 characters')
        out.serial_number = serial || null
    }
    if (!partial || has('itemValue')) {
        if (body.itemValue === '' || body.itemValue == null) out.item_value = null
        else {
            const v = Number(body.itemValue)
            if (!Number.isFinite(v) || v < 0 || v > 100000) errors.push('Replacement value must be between $0 and $100,000')
            out.item_value = Math.round(v * 100) / 100
        }
    }
    if (!partial || has('images')) {
        const images = Array.isArray(body.images) ? body.images : []
        if (images.length > MAX_IMAGES) errors.push(`Up to ${MAX_IMAGES} photos allowed`)
        if (images.some(u => !isAllowedImage(u))) errors.push('One or more photos are invalid')
        out.images = images.slice(0, MAX_IMAGES)
    }
    if (!partial || has('includes')) out.includes = cleanList(body.includes)
    if (!partial || has('rules')) out.rules = cleanList(body.rules)
    if (!partial || has('specs')) {
        const specs = {}
        if (body.specs && typeof body.specs === 'object' && !Array.isArray(body.specs)) {
            for (const [k, v] of Object.entries(body.specs).slice(0, 20)) {
                const key = String(k).trim().slice(0, 50)
                const val = String(v).trim().slice(0, 100)
                if (key && val) specs[key] = val
            }
        }
        out.specs = specs
    }
    if (!partial || has('status')) {
        const status = body.status || 'active'
        if (!OWNER_STATUSES.includes(status)) errors.push('Invalid status')
        out.status = status
    }
    return { errors, data: out }
}

// A listing can only go live with at least one photo and a location
function publishErrors(merged) {
    const errors = []
    if (merged.status === 'active') {
        if (!merged.images || merged.images.length === 0) errors.push('Add at least one photo before publishing')
        if (!merged.location) errors.push('Add a pickup location before publishing')
        if (merged.shipping) {
            if (!merged.hasPackage) errors.push('Add the packed size and weight so renters get an accurate shipping price')
            if (!merged.hasShipFrom) errors.push('Add a ship-from address so shipping labels can be created')
        }
    }
    return errors
}

const PACKAGE_COLS = ['ship_weight_oz', 'ship_length_in', 'ship_width_in', 'ship_height_in']
// Columns the owner can set directly (validated in validateListing)
const DIRECT_COLS = ['title', 'description', 'category', 'price_per_day', 'location', 'shipping', 'instant_book', 'item_condition', 'status',
    'serial_number', 'item_value', 'price_per_week', 'price_per_month', 'pickup_zip', 'lat', 'lng', 'cancellation_policy']

// Weekly / monthly prices only make sense if they're a discount on the daily price
function rateErrors(daily, weekly, monthly) {
    const errors = []
    if (weekly != null && daily && weekly >= daily * 7) errors.push(`The weekly price should be less than 7 days at the daily price ($${Math.round(daily * 7)})`)
    if (monthly != null && daily && monthly >= daily * 30) errors.push(`The monthly price should be less than 30 days at the daily price ($${Math.round(daily * 30)})`)
    if (monthly != null && weekly != null && monthly >= weekly * (30 / 7)) errors.push('The monthly price should be less than about 4.3 weeks at the weekly price')
    return errors
}

// Private to the owner: ship-from address, pickup ZIP, serial number, replacement value
const forOwner = (listing, row) => ({
    ...listing, shipFrom: listingShipFrom(row), pickupZip: row.pickup_zip || null,
    serialNumber: row.serial_number || null, itemValue: row.item_value ?? null
})

// ─── Routes ─────────────────────────────────────────────────────────────────

// Categories
router.get('/meta/categories', (req, res) => {
    res.json(CATEGORIES)
})

// Search / browse
router.get('/', optionalAuth, (req, res) => {
    try {
        const { category, q, minPrice, maxPrice, instantBook, shipping, verified, sort, owner } = req.query
        const where = [`l.status = 'active'`]
        const params = []

        if (!demoListingsEnabled) where.push('l.is_demo = 0')
        if (category && category !== 'all') { where.push('l.category = ?'); params.push(category) }
        if (q) {
            const like = `%${String(q).trim().slice(0, 100)}%`
            where.push('(l.title LIKE ? OR l.description LIKE ? OR l.location LIKE ? OR l.category LIKE ?)')
            params.push(like, like, like, like)
        }
        if (minPrice !== undefined && minPrice !== '') { where.push('l.price_per_day >= ?'); params.push(Number(minPrice) || 0) }
        if (maxPrice !== undefined && maxPrice !== '') { where.push('l.price_per_day <= ?'); params.push(Number(maxPrice) || 0) }
        if (instantBook === 'true') where.push('l.instant_book = 1')
        if (shipping === 'true') where.push('l.shipping = 1')
        if (verified === 'true') where.push(`${VERIFIED_SQL} = 1`)
        if (owner) { where.push('l.owner_id = ?'); params.push(owner) }

        // Boosted listings go first in the default and distance orders
        const now = nowIso()
        const boostFirst = `(CASE WHEN l.boosted_until > '${now}' THEN 0 ELSE 1 END)`
        const SORTS = {
            price_asc: 'l.price_per_day ASC',
            price_desc: 'l.price_per_day DESC',
            rating: 'l.rating DESC, l.review_count DESC',
            newest: 'l.created_at DESC',
            relevance: `${boostFirst}, l.is_demo ASC, l.review_count DESC, l.created_at DESC`
        }
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 24, 1), 100)
        const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0)

        // Near a ZIP: pre-filter with a box in SQL, then exact distance in JS
        const near = req.query.near ? lookupZip(req.query.near) : null
        if (req.query.near && !near) return res.status(400).json({ error: 'Enter a valid 5-digit US ZIP code.' })
        if (near) {
            const radius = Math.min(Math.max(Number(req.query.radius) || 25, 1), 250)
            const box = boundingBox(near.lat, near.lng, radius)
            const whereSql = `WHERE ${[...where, 'l.lat BETWEEN ? AND ?', 'l.lng BETWEEN ? AND ?'].join(' AND ')}`
            const rows = db.prepare(`${BASE_SELECT} ${whereSql} ORDER BY ${SORTS[sort] || SORTS.relevance} LIMIT 2000`)
                .all(...params, box.minLat, box.maxLat, box.minLng, box.maxLng)
                .map(r => ({ r, miles: milesBetween(near.lat, near.lng, r.lat, r.lng) }))
                .filter(x => x.miles <= radius)
            // Default order near a ZIP: Boosted first, then closest
            if (!SORTS[sort] || sort === 'relevance' || sort === 'distance') {
                rows.sort((a, b) => ((b.r.boosted_until > now) - (a.r.boosted_until > now)) || a.miles - b.miles)
            }
            const page = rows.slice(offset, offset + limit).map(({ r, miles }) => ({
                ...toListing(r), distance: `${miles < 10 ? miles.toFixed(1) : Math.round(miles)} mi`, distanceMiles: Math.round(miles * 10) / 10
            }))
            return res.json({ listings: page, total: rows.length, limit, offset, near: { zip: near.zip, city: near.city, state: near.state, radius } })
        }

        const orderBy = SORTS[sort] || SORTS.relevance
        const whereSql = `WHERE ${where.join(' AND ')}`
        const total = db.prepare(`SELECT COUNT(*) AS n FROM listings l JOIN users u ON u.id = l.owner_id ${whereSql}`).get(...params).n
        const rows = db.prepare(`${BASE_SELECT} ${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`).all(...params, limit, offset)

        res.json({ listings: rows.map(toListing), total, limit, offset })
    } catch (error) {
        console.error('Get listings error:', error)
        res.status(500).json({ error: 'Failed to fetch listings' })
    }
})

// The signed-in owner's own listings (all statuses except deleted)
router.get('/mine', authenticate, (req, res) => {
    try {
        const rows = db.prepare(`${BASE_SELECT} WHERE l.owner_id = ? AND l.status != 'deleted' ORDER BY l.created_at DESC`).all(req.user.id)
        const counts = db.prepare(`
            SELECT listing_id, COUNT(*) AS n FROM bookings
            WHERE listing_id IN (SELECT id FROM listings WHERE owner_id = ?) AND status NOT IN ('cancelled', 'declined')
            GROUP BY listing_id
        `).all(req.user.id)
        const byId = Object.fromEntries(counts.map(c => [c.listing_id, c.n]))
        res.json(rows.map(r => ({ ...toListing(r), bookingCount: byId[r.id] || 0 })))
    } catch (error) {
        console.error('Get my listings error:', error)
        res.status(500).json({ error: 'Failed to fetch your listings' })
    }
})

// Upload listing photos → returns URLs to include in create/update
router.post('/photos', authenticate, (req, res) => {
    photoUpload.array('photos', MAX_IMAGES)(req, res, (err) => {
        if (err) return res.status(400).json({ error: err.message || 'Upload failed' })
        if (!req.files || req.files.length === 0) return res.status(400).json({ error: 'No photos uploaded' })
        res.status(201).json({ urls: req.files.map(f => `/uploads/listings/${f.filename}`) })
    })
})

// Single listing with details and reviews
router.get('/:id', optionalAuth, (req, res) => {
    try {
        const row = db.prepare(`${BASE_SELECT} WHERE l.id = ?`).get(req.params.id)
        const isOwner = row && req.user && row.owner_id === req.user.id
        if (!row || row.status === 'deleted' || (row.status !== 'active' && !isOwner) || (row.is_demo && !demoListingsEnabled)) {
            return res.status(404).json({ error: 'Listing not found' })
        }
        const listing = withDetails(toListing(row), row)
        res.json(isOwner ? forOwner(listing, row) : listing)
    } catch (error) {
        console.error('Get listing error:', error)
        res.status(500).json({ error: 'Failed to fetch listing' })
    }
})

// ─── Calendar ───
// Unavailable dates for the booking calendar (anyone can see these; no booking details)
router.get('/:id/availability', optionalAuth, (req, res) => {
    const l = db.prepare('SELECT id, owner_id, status FROM listings WHERE id = ?').get(req.params.id)
    if (!l || l.status === 'deleted') return res.status(404).json({ error: 'Listing not found' })
    const isOwner = req.user?.id === l.owner_id
    res.json({ ranges: unavailableRanges(l.id, { includeBlockIds: isOwner }) })
})

const ownListing = (req, res) => {
    const l = db.prepare('SELECT id, owner_id, status FROM listings WHERE id = ?').get(req.params.id)
    if (!l || l.status === 'deleted') { res.status(404).json({ error: 'Listing not found' }); return null }
    if (l.owner_id !== req.user.id) { res.status(403).json({ error: 'Not authorized' }); return null }
    return l
}

// Owner blocks dates (vacation, repairs, personal use)
router.post('/:id/blocks', authenticate, (req, res) => {
    const l = ownListing(req, res); if (!l) return
    const out = addBlock(l.id, req.body || {})
    if (out.error) return res.status(400).json({ error: out.error })
    res.status(201).json({ ranges: unavailableRanges(l.id, { includeBlockIds: true }) })
})

router.delete('/:id/blocks/:blockId', authenticate, (req, res) => {
    const l = ownListing(req, res); if (!l) return
    if (!removeBlock(l.id, req.params.blockId)) return res.status(404).json({ error: 'Not found' })
    res.json({ ranges: unavailableRanges(l.id, { includeBlockIds: true }) })
})

// Create listing
router.post('/', authenticate, (req, res) => {
    try {
        const { errors, data } = validateListing(req.body)
        if (!data.location && data._zipPlace) data.location = data._zipPlace
        errors.push(...publishErrors({ ...data, hasPackage: !!data.package, hasShipFrom: !!data.ship_from }))
        errors.push(...rateErrors(data.price_per_day, data.price_per_week, data.price_per_month))
        if (data.status === 'active' && !data.pickup_zip) errors.push('Add the pickup ZIP code so renters nearby can find your item')
        if (data.status === 'active') { const limit = listingLimitError(req.user.id); if (limit) errors.push(limit) }
        if (errors.length) return res.status(400).json({ error: errors[0], errors })

        const id = uuidv4()
        const badges = data.instant_book ? ['Instant Book'] : []
        const ownerSince = db.prepare('SELECT created_at FROM users WHERE id = ?').get(req.user.id)?.created_at

        db.transaction(() => {
            db.prepare(`
                INSERT INTO listings (id, owner_id, title, description, category, price_per_day, location, image,
                    owner_name, owner_avatar, badges, verified, shipping, instant_book, item_condition, status, is_demo,
                    ship_weight_oz, ship_length_in, ship_width_in, ship_height_in, ship_from, serial_number, item_value,
                    price_per_week, price_per_month, pickup_zip, lat, lng, cancellation_policy)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(id, req.user.id, data.title, data.description, data.category, data.price_per_day, data.location,
                data.images[0] || null, `${req.user.first_name} ${req.user.last_name?.[0] || ''}.`, req.user.avatar || null,
                JSON.stringify(badges), data.shipping, data.instant_book, data.item_condition, data.status,
                ...PACKAGE_COLS.map(c => data.package?.[c] ?? null), data.ship_from, data.serial_number, data.item_value,
                data.price_per_week, data.price_per_month, data.pickup_zip, data.lat, data.lng, data.cancellation_policy)

            db.prepare(`
                INSERT INTO listing_details (id, listing_id, images, includes, specs, rules, owner_since)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            `).run(uuidv4(), id, JSON.stringify(data.images), JSON.stringify(data.includes), JSON.stringify(data.specs),
                JSON.stringify(data.rules), ownerSince ? new Date(ownerSince).getFullYear() : new Date().getFullYear())
        })()

        const row = db.prepare(`${BASE_SELECT} WHERE l.id = ?`).get(id)
        res.status(201).json(forOwner(withDetails(toListing(row), row), row))
    } catch (error) {
        console.error('Create listing error:', error)
        res.status(500).json({ error: 'Failed to create listing' })
    }
})

// Update listing (owner only)
router.put('/:id', authenticate, (req, res) => {
    try {
        const existing = db.prepare('SELECT * FROM listings WHERE id = ?').get(req.params.id)
        if (!existing || existing.status === 'deleted') return res.status(404).json({ error: 'Listing not found' })
        if (existing.owner_id !== req.user.id) return res.status(403).json({ error: 'Not authorized' })
        // Removed by Rentaleze Support: the owner can't edit or re-publish it
        if (existing.status === 'removed') {
            return res.status(403).json({ error: `This listing was removed by Rentaleze Support${existing.moderation_note ? `: ${existing.moderation_note}` : '.'}` })
        }

        const { errors, data } = validateListing(req.body, { partial: true })
        const details = db.prepare('SELECT * FROM listing_details WHERE listing_id = ?').get(existing.id) || {}
        const merged = {
            status: data.status ?? existing.status,
            location: data.location ?? existing.location,
            images: data.images ?? parseJSON(details.images, existing.image ? [existing.image] : []),
            shipping: data.shipping ?? existing.shipping,
            hasPackage: data.package !== undefined ? !!data.package : existing.ship_weight_oz != null,
            hasShipFrom: data.ship_from !== undefined ? !!data.ship_from : !!existing.ship_from
        }
        errors.push(...publishErrors(merged))
        errors.push(...rateErrors(data.price_per_day ?? existing.price_per_day,
            data.price_per_week !== undefined ? data.price_per_week : existing.price_per_week,
            data.price_per_month !== undefined ? data.price_per_month : existing.price_per_month))
        if (merged.status === 'active' && existing.status !== 'active') {
            const limit = listingLimitError(req.user.id, { excludeListingId: existing.id })
            if (limit) errors.push(limit)
        }
        if (errors.length) return res.status(400).json({ error: errors[0], errors })

        const sets = []
        const vals = []
        for (const col of DIRECT_COLS) {
            if (data[col] !== undefined) { sets.push(`${col} = ?`); vals.push(data[col]) }
        }
        if (data.instant_book !== undefined) { sets.push('badges = ?'); vals.push(JSON.stringify(data.instant_book ? ['Instant Book'] : [])) }
        if (data.images !== undefined) { sets.push('image = ?'); vals.push(data.images[0] || null) }
        if (data.package !== undefined) {
            for (const c of PACKAGE_COLS) { sets.push(`${c} = ?`); vals.push(data.package?.[c] ?? null) }
        }
        if (data.ship_from !== undefined) { sets.push('ship_from = ?'); vals.push(data.ship_from) }

        db.transaction(() => {
            if (sets.length) {
                db.prepare(`UPDATE listings SET ${sets.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(...vals, existing.id)
            }
            const detailCols = ['images', 'includes', 'specs', 'rules'].filter(k => data[k] !== undefined)
            if (detailCols.length) {
                if (!details.id) {
                    db.prepare('INSERT INTO listing_details (id, listing_id) VALUES (?, ?)').run(uuidv4(), existing.id)
                }
                db.prepare(`UPDATE listing_details SET ${detailCols.map(c => `${c} = ?`).join(', ')} WHERE listing_id = ?`)
                    .run(...detailCols.map(c => JSON.stringify(data[c])), existing.id)
            }
        })()

        const row = db.prepare(`${BASE_SELECT} WHERE l.id = ?`).get(existing.id)
        res.json(forOwner(withDetails(toListing(row), row), row))
    } catch (error) {
        console.error('Update listing error:', error)
        res.status(500).json({ error: 'Failed to update listing' })
    }
})

// Delete listing (owner only) — soft delete, blocked while rentals are upcoming
router.delete('/:id', authenticate, (req, res) => {
    try {
        const existing = db.prepare('SELECT * FROM listings WHERE id = ?').get(req.params.id)
        if (!existing || existing.status === 'deleted') return res.status(404).json({ error: 'Listing not found' })
        if (existing.owner_id !== req.user.id) return res.status(403).json({ error: 'Not authorized' })

        const today = new Date().toISOString().slice(0, 10)
        const upcoming = db.prepare(`
            SELECT COUNT(*) AS n FROM bookings
            WHERE listing_id = ? AND status IN ('requested', 'pending', 'accepted', 'active') AND end_date >= ?
        `).get(existing.id, today).n
        if (upcoming > 0) {
            return res.status(409).json({ error: 'This item has upcoming rentals. Pause it instead, or wait until they finish.' })
        }

        db.prepare(`UPDATE listings SET status = 'deleted', updated_at = CURRENT_TIMESTAMP WHERE id = ?`).run(existing.id)
        res.json({ message: 'Listing deleted' })
    } catch (error) {
        console.error('Delete listing error:', error)
        res.status(500).json({ error: 'Failed to delete listing' })
    }
})

export default router
