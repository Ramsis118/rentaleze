// End-to-end check of booking payments against Stripe TEST mode (sandbox; no real money).
// One Stripe charge covers rental + service fee + shipping; the card is held until the owner
// accepts, captured on accept, released on decline, refunded on a later cancel.
//
//   node server/scripts/smoke-payments.js
//
// Needs a Stripe test secret key (sk_test_...) in STRIPE_SECRET_KEY, or in the .env file next to
// this repo (../rentaleze-app/.env) or in this repo's .env. The key is never printed.
// Stripe's hosted card page can't be filled in from a script, so the test makes the card hold
// directly with Stripe's test card (pm_card_visa) — exactly what the hosted page produces.
import { spawn } from 'child_process'
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import Database from 'better-sqlite3'
import Stripe from 'stripe'

function findKey() {
    if (process.env.STRIPE_SECRET_KEY) return process.env.STRIPE_SECRET_KEY.trim()
    for (const f of ['.env', path.join('..', 'rentaleze-app', '.env')]) {
        if (!fs.existsSync(f)) continue
        const m = /^STRIPE_SECRET_KEY\s*=\s*(.*)$/m.exec(fs.readFileSync(f, 'utf8'))
        const v = m?.[1]?.trim().replace(/^["']|["']$/g, '')
        if (v) return v
    }
    return ''
}
const KEY = findKey()
if (!KEY.startsWith('sk_test_')) {
    console.log('This test needs a Stripe TEST secret key (sk_test_...). Live keys are refused.')
    process.exit(1)
}
const stripe = new Stripe(KEY)
const WHSEC = `whsec_${crypto.randomBytes(18).toString('hex')}`   // local only; signs our fake webhook events

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rentaleze-pay-'))
const PORT = 3996
const BASE = `http://localhost:${PORT}/api`
const DB_PATH = path.join(tmp, 'test.db')
const env = {
    ...process.env, PORT: String(PORT), NODE_ENV: 'development', SHOW_DEMO_LISTINGS: 'false', DB_PATH,
    UPLOADS_DIR: path.join(tmp, 'uploads'), BETA_PASSWORD: '', WAITLIST_HOSTS: '', ADMIN_EMAILS: 'admin@pay.test', SUPPORT_EMAILS: '',
    STRIPE_SECRET_KEY: KEY, STRIPE_WEBHOOK_SECRET: WHSEC, STRIPE_ALLOW_LIVE: '',
    TWILIO_ACCOUNT_SID: '', RESEND_API_KEY: '', SHIPSTATION_API_KEY: '', SHIPSTATION_WEBHOOK_TOKEN: 'hook-1234',
    DISABLE_SCHEDULER: 'true', LOG_EMAILS: 'false', APP_URL: `http://localhost:${PORT}`
}
fs.mkdirSync(path.join(tmp, 'uploads', 'listings'), { recursive: true })
fs.mkdirSync(path.join(tmp, 'uploads', 'avatars'), { recursive: true })
const server = spawn(process.execPath, ['server/index.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
let log = ''
server.stdout.on('data', d => { log += d })
server.stderr.on('data', d => { log += d })

let passed = 0
const failures = []
const check = (name, ok, extra = '') => {
    if (ok) { passed++; console.log(`  ✓ ${name}`) } else { failures.push(name); console.log(`  ✗ ${name} ${extra}`) }
}
async function call(method, url, { token, body, raw, headers: extra } = {}) {
    const headers = { ...extra }
    if (token) headers.Authorization = `Bearer ${token}`
    if (body) headers['Content-Type'] = 'application/json'
    const res = await fetch(BASE + url, { method, headers, body: raw ?? (body ? JSON.stringify(body) : undefined) })
    const text = await res.text()
    let data; try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data }
}
const signup = async (email, firstName) => {
    const r = await call('POST', '/auth/signup', { body: { email, password: 'password123', firstName, lastName: 'Tester', role: 'both' } })
    if (r.status !== 201) throw new Error(`signup ${email}: ${JSON.stringify(r.data)}`)
    return { token: r.data.accessToken, user: r.data.user }
}
const isoDay = (offset) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10)
const cents = (n) => Math.round(Number(n) * 100)
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

const shipFrom = { name: 'Olivia Owner', phone: '4045550100', line1: '100 Peachtree St NW', city: 'Atlanta', state: 'GA', zip: '30303' }
const pkg = { lengthIn: 24, widthIn: 14, heightIn: 12, weightLb: 18 }
const deliver = { fulfillment: 'shipping', shippingAddress: '1 Main St', shippingCity: 'Decatur', shippingState: 'GA', shippingZip: '30030' }

let db
const row = (id) => db.prepare('SELECT * FROM bookings WHERE id = ?').get(id)

// Stand-in for the renter finishing Stripe's hosted page: a real card hold with Stripe's test card
async function holdCard(bookingId) {
    const b = row(bookingId)
    const pi = await stripe.paymentIntents.create({
        amount: cents(b.total), currency: 'usd', capture_method: 'manual',
        payment_method: 'pm_card_visa', confirm: true,
        automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
        metadata: { booking_id: b.id, smoke_test: 'rentaleze' }
    })
    db.prepare(`UPDATE bookings SET status = 'requested', payment_intent_id = ?, charge_id = ?, payment_status = 'authorized' WHERE id = ?`)
        .run(pi.id, pi.latest_charge || null, b.id)
    return pi
}
async function book(renter, listingId, from, to) {
    const r = await call('POST', '/bookings', { token: renter.token, body: { listingId, startDate: isoDay(from), endDate: isoDay(to), ...deliver } })
    if (r.status !== 201) throw new Error(`booking: ${JSON.stringify(r.data)}`)
    return r.data
}

async function main() {
    for (let i = 0; i < 60; i++) {
        try { if ((await fetch(`${BASE}/health`)).ok) break } catch { /* not up yet */ }
        await sleep(250)
    }
    db = new Database(DB_PATH)
    const owner = await signup('owner@pay.test', 'Olivia')
    const renter = await signup('renter@pay.test', 'Ray')
    const admin = await signup('admin@pay.test', 'Ada')
    for (const u of [owner, renter, admin]) {
        db.prepare('UPDATE users SET is_verified = 1, phone_verified = 1, phone = ? WHERE id = ?').run(`+1404555${String(Math.floor(Math.random() * 9000) + 1000)}`, u.user.id)
    }
    try { db.prepare(`UPDATE users SET id_verified = 1 WHERE id IN (?, ?, ?)`).run(owner.user.id, renter.user.id, admin.user.id) } catch { /* column may not exist */ }

    console.log('Setup')
    let r = await call('GET', '/payments/config')
    check('payments are on with a test key', r.status === 200 && r.data.enabled === true, JSON.stringify(r.data))
    r = await call('POST', '/listings', { token: owner.token, body: {
        title: 'Pressure washer', category: 'tools', pricePerDay: 30, location: 'Atlanta, GA', pickupZip: '30303',
        images: ['https://example.com/a.jpg'], shipping: true, status: 'active', package: pkg, shipFrom, cancellationPolicy: 'flexible' } })
    check('shipping listing created', r.status === 201, JSON.stringify(r.data))
    const listing = r.data

    console.log('Checkout: one charge for rental + fee + shipping')
    const b1 = await book(renter, listing.id, 3, 6)
    check('booking waits for payment', b1.status === 'awaiting_payment', b1.status)
    check('renter is sent to Stripe Checkout', /^https:\/\/checkout\.stripe\.com\//.test(b1.checkoutUrl || ''))
    check('total = rental + service fee + shipping', Math.abs(b1.total - (b1.baseTotal + b1.serviceFee + b1.shippingFee)) < 0.01 && b1.shippingFee > 0,
        `${b1.total} vs ${b1.baseTotal}+${b1.serviceFee}+${b1.shippingFee}`)
    const s1 = await stripe.checkout.sessions.retrieve(row(b1.id).checkout_session_id)
    check('Stripe charge amount = booking total', s1.amount_total === cents(b1.total), `${s1.amount_total} vs ${cents(b1.total)}`)
    check('Stripe session is tagged with the booking', s1.metadata?.booking_id === b1.id)
    const items = await stripe.checkout.sessions.listLineItems(s1.id)
    const ship = items.data.find(i => /shipping/i.test(i.description))
    check('Stripe page shows rental, fee and shipping lines', items.data.length === 3 && ship?.amount_total === cents(b1.shippingFee),
        items.data.map(i => `${i.description}=${i.amount_total}`).join(', '))
    r = await call('GET', '/bookings/rentals', { token: owner.token })
    const ownerList = r.data.bookings || r.data
    check('owner does not see an unpaid request', Array.isArray(ownerList) && !ownerList.some(b => b.id === b1.id))
    const ownerBookingNotes = () => db.prepare(`SELECT type FROM notifications WHERE user_id = ? AND type LIKE 'booking%'`).all(owner.user.id).map(n => n.type)
    check('owner is not notified before payment', ownerBookingNotes().length === 0,
        JSON.stringify(db.prepare('SELECT type FROM notifications WHERE user_id = ?').all(owner.user.id).map(n => n.type)))
    check('no labels bought before payment', db.prepare('SELECT COUNT(*) n FROM shipments WHERE booking_id = ?').get(b1.id).n === 0)
    r = await call('POST', `/payments/bookings/${b1.id}/checkout`, { token: renter.token })
    check('renter can reopen the payment page', r.status === 200 && /^https:\/\/checkout\.stripe\.com\//.test(r.data.url || ''), JSON.stringify(r.data))

    console.log('Card hold → owner accepts → charged, labels bought')
    const pi1 = await holdCard(b1.id)
    check('test card is held, not charged', pi1.status === 'requires_capture' && pi1.amount === cents(b1.total))
    r = await call('PUT', `/bookings/${b1.id}/accept`, { token: owner.token })
    check('owner accepts', r.status === 200 && r.data.status === 'accepted', JSON.stringify(r.data))
    let pi = await stripe.paymentIntents.retrieve(pi1.id)
    check('Stripe captured the full amount', pi.status === 'succeeded' && pi.amount_received === cents(b1.total), `${pi.status} ${pi.amount_received}`)
    check('booking marked paid', row(b1.id).payment_status === 'captured')
    const labels = db.prepare(`SELECT * FROM shipments WHERE booking_id = ? AND status = 'created'`).all(b1.id)
    check('send + return labels bought after payment', labels.length === 2, String(labels.length))
    const expectPayout = Math.round(b1.baseTotal * 0.9 * 100) / 100
    check('owner payout = rental minus 10%, shipping kept for labels', Math.abs(row(b1.id).owner_payout - expectPayout) < 0.01, `${row(b1.id).owner_payout} vs ${expectPayout}`)

    console.log('Cancel after paying → refund')
    r = await call('PUT', `/bookings/${b1.id}/cancel`, { token: renter.token })
    check('renter cancels before the start date', r.status === 200 && r.data.status === 'cancelled', JSON.stringify(r.data))
    const refunds = await stripe.refunds.list({ payment_intent: pi1.id })
    check('Stripe refunded the full amount', refunds.data[0]?.amount === cents(b1.total), JSON.stringify(refunds.data.map(x => x.amount)))
    check('booking marked refunded', row(b1.id).payment_status === 'refunded')
    check('unused labels voided', db.prepare(`SELECT COUNT(*) n FROM shipments WHERE booking_id = ? AND status = 'created'`).get(b1.id).n === 0)

    console.log('Owner declines → hold released')
    const b2 = await book(renter, listing.id, 10, 13)
    const pi2 = await holdCard(b2.id)
    r = await call('PUT', `/bookings/${b2.id}/decline`, { token: owner.token })
    check('owner declines', r.status === 200 && r.data.status === 'declined', JSON.stringify(r.data))
    pi = await stripe.paymentIntents.retrieve(pi2.id)
    check('Stripe released the hold (nothing charged)', pi.status === 'canceled' && !pi.amount_received, pi.status)
    check('booking marked released', row(b2.id).payment_status === 'released')

    console.log('Help desk cancels a paid booking → refund')
    const b3 = await book(renter, listing.id, 17, 20)
    const pi3 = await holdCard(b3.id)
    await call('PUT', `/bookings/${b3.id}/accept`, { token: owner.token })
    r = await call('POST', `/helpdesk/bookings/${b3.id}/cancel`, { token: admin.token, body: { reason: 'Item damaged before pickup' } })
    check('support agent cancels', r.status === 200 && r.data.status === 'cancelled', JSON.stringify(r.data))
    check('help desk shows the payment as refunded', r.data.payment?.status === 'refunded', JSON.stringify(r.data.payment))
    const refunds3 = await stripe.refunds.list({ payment_intent: pi3.id })
    check('Stripe refunded it', refunds3.data[0]?.amount === cents(b3.total))

    console.log('Unpaid request cancelled → payment page closed, owner never told')
    const b4 = await book(renter, listing.id, 24, 27)
    r = await call('PUT', `/bookings/${b4.id}/cancel`, { token: renter.token })
    check('renter cancels an unpaid request', r.status === 200 && r.data.status === 'cancelled', JSON.stringify(r.data))
    const s4 = await stripe.checkout.sessions.retrieve(row(b4.id).checkout_session_id)
    check('Stripe payment page expired', s4.status === 'expired', s4.status)

    console.log('Webhook')
    r = await call('POST', '/payments/webhook', { raw: '{}', headers: { 'Content-Type': 'application/json', 'stripe-signature': 't=1,v1=bad' } })
    check('unsigned webhook is rejected', r.status === 400, String(r.status))
    const b5 = await book(renter, listing.id, 31, 34)
    const s5 = await stripe.checkout.sessions.expire(row(b5.id).checkout_session_id)
    const payload = JSON.stringify({ id: 'evt_test_local', object: 'event', type: 'checkout.session.expired', data: { object: s5 } })
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: WHSEC })
    r = await call('POST', '/payments/webhook', { raw: payload, headers: { 'Content-Type': 'application/json', 'stripe-signature': signature } })
    check('signed webhook accepted', r.status === 200, JSON.stringify(r.data))
    check('expired payment page frees the dates', row(b5.id).status === 'expired', row(b5.id).status)

    console.log('Notifications')
    // Each booking alert's dedupe key and link carry the booking id
    const b4b5 = db.prepare(`SELECT COUNT(*) n FROM notifications WHERE user_id = ?
        AND (instr(COALESCE(dedupe_key,'') || COALESCE(link,''), ?) > 0 OR instr(COALESCE(dedupe_key,'') || COALESCE(link,''), ?) > 0)`)
        .get(owner.user.id, b4.id, b5.id).n
    check('owner never hears about requests that were never paid', b4b5 === 0, String(b4b5))
    const renterNotes = db.prepare(`SELECT type FROM notifications WHERE user_id = ? AND type LIKE 'booking%'`).all(renter.user.id).map(n => n.type)
    check('renter is told about accept, decline and cancellations', renterNotes.length >= 3, JSON.stringify(renterNotes))
}

main()
    .catch(err => { failures.push(`crashed: ${err.message}`); console.error(err) })
    .finally(() => {
        server.kill()
        try { db?.close() } catch { /* ignore */ }
        try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
        console.log(`\n${passed} passed, ${failures.length} failed`)
        if (failures.length) {
            console.log('Server log (last 40 lines):\n' + log.split('\n').slice(-40).join('\n').replaceAll(KEY, '[key]'))
            process.exit(1)
        }
    })
