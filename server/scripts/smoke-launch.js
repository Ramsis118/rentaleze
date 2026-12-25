// End-to-end check of the launch features, against Stripe TEST mode (no real money):
// weekly/monthly pricing, owner calendar blocks, ZIP distance search, free-plan listing limit,
// new-message alerts, cancellation policies (partial refunds), deposits, late fees, approved-claim
// collection, business invoice billing, Boost, Pro, backups, error log, robots/sitemap/manifest.
//
//   node server/scripts/smoke-launch.js
//
// Needs a Stripe test secret key (sk_test_...) in STRIPE_SECRET_KEY or a .env file. Never printed.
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
if (!KEY.startsWith('sk_test_')) { console.log('This test needs a Stripe TEST secret key (sk_test_...).'); process.exit(1) }
const stripe = new Stripe(KEY)
const WHSEC = `whsec_${crypto.randomBytes(18).toString('hex')}`

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rentaleze-launch-'))
const PORT = 3994
const BASE = `http://localhost:${PORT}`
const DB_PATH = path.join(tmp, 'test.db')
const env = {
    ...process.env, PORT: String(PORT), NODE_ENV: 'development', SHOW_DEMO_LISTINGS: 'false', DB_PATH,
    UPLOADS_DIR: path.join(tmp, 'uploads'), BETA_PASSWORD: '', WAITLIST_HOSTS: '', ADMIN_EMAILS: 'admin@launch.test', SUPPORT_EMAILS: '',
    STRIPE_SECRET_KEY: KEY, STRIPE_WEBHOOK_SECRET: WHSEC, STRIPE_ALLOW_LIVE: '', STRIPE_TAX: '',
    TWILIO_ACCOUNT_SID: '', RESEND_API_KEY: '', SHIPSTATION_API_KEY: '', SHIPSTATION_WEBHOOK_TOKEN: 'hook-1234',
    DISABLE_SCHEDULER: 'true', DISABLE_BACKUPS: 'true', LOG_EMAILS: 'false', APP_URL: BASE, FREE_LISTING_LIMIT: '5', SITE_INDEXABLE: ''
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
    const res = await fetch((url.startsWith('/api') || url.startsWith('/robots') || url.startsWith('/sitemap') || url.startsWith('/manifest') ? BASE : `${BASE}/api`) + url,
        { method, headers, body: raw ?? (body ? JSON.stringify(body) : undefined) })
    const buf = Buffer.from(await res.arrayBuffer())
    const text = buf.toString('utf8')
    let data; try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data, bytes: buf.length, type: res.headers.get('content-type') || '' }
}
const signup = async (email, firstName) => {
    const r = await call('POST', '/auth/signup', { body: { email, password: 'password123', firstName, lastName: 'Tester', role: 'both' } })
    if (r.status !== 201) throw new Error(`signup ${email}: ${JSON.stringify(r.data)}`)
    return { token: r.data.accessToken, user: r.data.user }
}
const isoDay = (offset) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10)
const cents = (n) => Math.round(Number(n) * 100)
const sleep = (ms) => new Promise(r => setTimeout(r, ms))
let db
const row = (id) => db.prepare('SELECT * FROM bookings WHERE id = ?').get(id)
const webhook = async (type, object) => {
    const payload = JSON.stringify({ id: `evt_${crypto.randomBytes(6).toString('hex')}`, object: 'event', type, data: { object } })
    return call('POST', '/payments/webhook', { raw: payload, headers: { 'Content-Type': 'application/json', 'stripe-signature': stripe.webhooks.generateTestHeaderString({ payload, secret: WHSEC }) } })
}

// Stand-in for the renter finishing Stripe Checkout: a real hold with Stripe's test card, saved for later charges
async function holdCard(bookingId) {
    const b = row(bookingId)
    const customer = db.prepare('SELECT stripe_customer_id FROM users WHERE id = ?').get(b.user_id).stripe_customer_id
    const pi = await stripe.paymentIntents.create({
        amount: cents(b.total), currency: 'usd', capture_method: 'manual', customer, setup_future_usage: 'off_session',
        payment_method: 'pm_card_visa', confirm: true, automatic_payment_methods: { enabled: true, allow_redirects: 'never' },
        metadata: { booking_id: b.id, smoke_test: 'rentaleze' }
    })
    db.prepare(`UPDATE bookings SET status = ?, payment_intent_id = ?, charge_id = ?, payment_status = 'authorized', payment_method_id = ? WHERE id = ?`)
        .run(b.status === 'awaiting_payment' ? 'requested' : b.status, pi.id, pi.latest_charge || null, pi.payment_method, b.id)
    return pi
}
const listingBody = (over = {}) => ({
    title: 'Pressure washer', category: 'tools', pricePerDay: 30, location: 'Atlanta, GA', pickupZip: '30303',
    images: ['https://example.com/a.jpg'], status: 'active', ...over
})

async function main() {
    for (let i = 0; i < 60; i++) {
        try { if ((await fetch(`${BASE}/api/health`)).ok) break } catch { /* not up yet */ }
        await sleep(250)
    }
    db = new Database(DB_PATH)
    const owner = await signup('owner@launch.test', 'Olivia')
    const renter = await signup('renter@launch.test', 'Ray')
    const biz = await signup('biz@launch.test', 'Bea')
    const admin = await signup('admin@launch.test', 'Ada')
    let phone = 4045552200
    for (const u of [owner, renter, biz, admin]) db.prepare('UPDATE users SET is_verified = 1, phone_verified = 1, phone = ? WHERE id = ?').run(`+1${phone++}`, u.user.id)

    console.log('Weekly / monthly pricing')
    let r = await call('POST', '/listings', { token: owner.token, body: listingBody({ pricePerWeek: 250 }) })
    check('weekly price must beat 7 daily days', r.status === 400 && /weekly price should be less/i.test(r.data.error), JSON.stringify(r.data))
    r = await call('POST', '/listings', { token: owner.token, body: listingBody({ pickupZip: '00000' }) })
    check('bad pickup ZIP is rejected', r.status === 400 && /ZIP/.test(r.data.error))
    r = await call('POST', '/listings', { token: owner.token, body: listingBody({ location: '', pricePerWeek: 150, pricePerMonth: 500, itemValue: 500, cancellationPolicy: 'moderate' }) })
    check('listing with weekly + monthly price created', r.status === 201 && r.data.pricePerWeek === 150 && r.data.pricePerMonth === 500, JSON.stringify(r.data).slice(0, 300))
    const washer = r.data
    check('location filled in from the ZIP', washer.location === 'Atlanta, GA' && washer.pickupZip === '30303')
    r = await call('POST', '/bookings', { token: renter.token, body: { listingId: washer.id, startDate: isoDay(40), endDate: isoDay(46), fulfillment: 'pickup' } })
    check('6-day rental priced as one week', r.status === 201 && r.data.baseTotal === 150 && r.data.priceBreakdown?.lines?.[0]?.unit === 'week', JSON.stringify(r.data).slice(0, 300))
    const weekBooking = r.data
    check('deposit = 20% of the $500 item value', weekBooking.depositAmount === 100)
    check('booking keeps the listing’s cancellation policy', weekBooking.cancellationPolicy === 'moderate')
    check('renter is sent to Stripe Checkout', /^https:\/\/checkout\.stripe\.com\//.test(weekBooking.checkoutUrl || ''))
    const s = await stripe.checkout.sessions.retrieve(row(weekBooking.id).checkout_session_id)
    check('Stripe page explains the deposit, late fees and policy', /Damage deposit: \$100 is NOT charged now/.test(s.custom_text?.submit?.message || '') && /Moderate/.test(s.custom_text.submit.message))
    await call('PUT', `/bookings/${weekBooking.id}/cancel`, { token: renter.token })

    console.log('Owner calendar')
    r = await call('POST', `/listings/${washer.id}/blocks`, { token: owner.token, body: { startDate: isoDay(20), endDate: isoDay(25), note: 'Out of town' } })
    check('owner blocks dates', r.status === 201 && r.data.ranges.some(x => x.kind === 'blocked' && x.note === 'Out of town'), JSON.stringify(r.data))
    const blockId = r.data.ranges.find(x => x.kind === 'blocked').id
    r = await call('GET', `/listings/${washer.id}/availability`, { token: renter.token })
    check('renters see the blocked range (no note)', r.data.ranges.some(x => x.start === isoDay(20) && x.kind === 'blocked' && x.note === undefined))
    r = await call('POST', '/bookings', { token: renter.token, body: { listingId: washer.id, startDate: isoDay(22), endDate: isoDay(27), fulfillment: 'pickup' } })
    check('booking over blocked dates is refused', r.status === 409 && /isn't renting this out/.test(r.data.error), JSON.stringify(r.data))
    r = await call('POST', `/listings/${washer.id}/blocks`, { token: renter.token, body: { startDate: isoDay(30), endDate: isoDay(31) } })
    check('only the owner can block dates', r.status === 403)
    r = await call('DELETE', `/listings/${washer.id}/blocks/${blockId}`, { token: owner.token })
    check('owner removes the block', r.status === 200 && !r.data.ranges.some(x => x.kind === 'blocked'))

    console.log('Search by distance')
    const near = (await call('POST', '/listings', { token: owner.token, body: listingBody({ title: 'Ladder', pickupZip: '30030', location: '' }) })).data
    const far = (await call('POST', '/listings', { token: owner.token, body: listingBody({ title: 'Tent', pickupZip: '30501', location: '' }) })).data
    r = await call('GET', '/listings?near=30303&radius=25')
    const ids = r.data.listings?.map(l => l.id) || []
    check('ZIP search finds nearby items, not far ones', ids.includes(washer.id) && ids.includes(near.id) && !ids.includes(far.id), JSON.stringify(r.data).slice(0, 300))
    check('closest first, with real distances', ids[0] === washer.id && /mi$/.test(r.data.listings[1].distance) && r.data.listings[1].distanceMiles > 4 && r.data.listings[1].distanceMiles < 9, JSON.stringify(r.data.listings.map(l => l.distance)))
    r = await call('GET', '/listings?near=30303&radius=100')
    check('wider radius reaches Gainesville', r.data.listings.some(l => l.id === far.id))
    r = await call('GET', '/listings?near=abc')
    check('bad search ZIP → 400', r.status === 400)

    console.log('Free plan listing limit')
    await call('POST', '/listings', { token: owner.token, body: listingBody({ title: 'Drill' }) })
    await call('POST', '/listings', { token: owner.token, body: listingBody({ title: 'Sander' }) })
    r = await call('POST', '/listings', { token: owner.token, body: listingBody({ title: 'Saw' }) })
    check('6th live listing on the free plan is refused (limit 5 in this test)', r.status === 400 && /Free accounts can have 5 active listings/.test(r.data.error), JSON.stringify(r.data))
    r = await call('POST', '/listings', { token: owner.token, body: listingBody({ title: 'Saw', status: 'draft' }) })
    check('drafts don’t count', r.status === 201)

    console.log('New-message alerts')
    r = await call('POST', '/messages', { token: renter.token, body: { listingId: near.id, recipientId: owner.user.id, text: 'Is the ladder 20 ft?' } })
    const convo = r.data.conversationId
    await call('POST', `/messages/${convo}`, { token: renter.token, body: { text: 'Also, does it fold?' } })
    await sleep(150)
    const alerts = () => db.prepare(`SELECT COUNT(*) n FROM notifications WHERE user_id = ? AND type = 'new_message'`).get(owner.user.id).n
    check('owner alerted once for two quick messages', alerts() === 1, String(alerts()))
    await call('GET', `/messages/${convo}`, { token: owner.token })
    await call('POST', `/messages/${convo}`, { token: renter.token, body: { text: 'Never mind, found the specs.' } })
    await sleep(150)
    check('alerted again after reading', alerts() === 2, String(alerts()))

    console.log('Cancellation policies (Stripe)')
    const policyItem = async (policy, title) => (await call('POST', '/listings', { token: owner.token, body: listingBody({ title, cancellationPolicy: policy, status: 'draft' }) })).data
    const moderate = await policyItem('moderate', 'Generator')
    await call('PUT', `/listings/${moderate.id}`, { token: owner.token, body: { status: 'paused' } })
    db.prepare(`UPDATE listings SET status = 'active' WHERE id = ?`).run(moderate.id)   // bypass the free-plan limit for this test item
    r = await call('POST', '/bookings', { token: renter.token, body: { listingId: moderate.id, startDate: isoDay(3), endDate: isoDay(5), fulfillment: 'pickup' } })
    const late = r.data
    await holdCard(late.id)
    await call('PUT', `/bookings/${late.id}/accept`, { token: owner.token })
    r = await call('GET', `/bookings/${late.id}/cancel-preview`, { token: renter.token })
    check('preview: moderate, 3 days out → 50% of the rental, no service fee', r.data.percent === 50 && r.data.refund === Math.round(late.baseTotal * 50) / 100 && !r.data.full, JSON.stringify(r.data))
    const preview = r.data
    r = await call('PUT', `/bookings/${late.id}/cancel`, { token: renter.token })
    check('renter cancels', r.status === 200 && r.data.status === 'cancelled', JSON.stringify(r.data).slice(0, 200))
    const refunds = await stripe.refunds.list({ payment_intent: row(late.id).payment_intent_id })
    check('Stripe refunded exactly the policy amount', refunds.data[0]?.amount === cents(preview.refund), `${refunds.data[0]?.amount} vs ${cents(preview.refund)}`)
    check('booking marked partly refunded', row(late.id).payment_status === 'partly_refunded' && row(late.id).refund_amount === preview.refund)
    check('owner keeps their share of the kept half', Math.abs(row(late.id).owner_payout - Math.round(late.baseTotal * 0.5 * 0.9 * 100) / 100) < 0.01 && row(late.id).payout_status === 'waiting_for_owner', JSON.stringify(row(late.id)).slice(0, 200))

    r = await call('POST', '/bookings', { token: renter.token, body: { listingId: moderate.id, startDate: isoDay(12), endDate: isoDay(14), fulfillment: 'pickup' } })
    const early = r.data
    await holdCard(early.id)
    await call('PUT', `/bookings/${early.id}/accept`, { token: owner.token })
    r = await call('GET', `/bookings/${early.id}/cancel-preview`, { token: renter.token })
    check('12 days out → full refund including the service fee', r.data.full && r.data.refund === early.total, JSON.stringify(r.data))
    r = await call('GET', `/bookings/${early.id}/cancel-preview`, { token: owner.token })
    check('owner cancelling always refunds in full', r.data.full && r.data.refund === early.total)
    await call('PUT', `/bookings/${early.id}/cancel`, { token: owner.token })
    check('owner cancel → full refund', row(early.id).payment_status === 'refunded')

    console.log('Deposit fallback, late fee (Stripe)')
    r = await call('POST', '/bookings', { token: renter.token, body: { listingId: moderate.id, startDate: isoDay(0), endDate: isoDay(2), fulfillment: 'pickup' } })
    const lateRet = r.data
    check('no item value → deposit is 5 days of rent ($150)', lateRet.depositAmount === 150, String(lateRet.depositAmount))
    await holdCard(lateRet.id)
    await call('PUT', `/bookings/${lateRet.id}/accept`, { token: owner.token })
    await call('PUT', `/bookings/${lateRet.id}/pickup`, { token: owner.token })
    // Late days count in Atlanta time: due 2 Atlanta-days ago
    const atlToday = new Date(Date.now() - 5 * 3600000).toISOString().slice(0, 10)
    db.prepare('UPDATE bookings SET end_date = ? WHERE id = ?').run(new Date(Date.parse(atlToday + 'T00:00:00Z') - 2 * 864e5).toISOString().slice(0, 10), lateRet.id)
    const payoutBefore = row(lateRet.id).owner_payout
    r = await call('PUT', `/bookings/${lateRet.id}/return`, { token: owner.token })
    check('owner marks it returned', r.status === 200 && r.data.status === 'completed', JSON.stringify(r.data).slice(0, 200))
    const lr = row(lateRet.id)
    check('2 days late × $30 × 1.5 = $90 late fee, charged to the saved card', lr.late_days === 2 && lr.late_fee === 90 && lr.late_fee_status === 'charged', JSON.stringify({ d: lr.late_days, f: lr.late_fee, s: lr.late_fee_status }))
    const lfPi = lr.late_fee_ref ? await stripe.paymentIntents.retrieve(lr.late_fee_ref) : null
    check('Stripe charged $90 off-session', lfPi?.status === 'succeeded' && lfPi.amount === 9000)
    check('owner’s share of the late fee added to their payout', Math.abs(lr.owner_payout - (payoutBefore + 81)) < 0.01, `${payoutBefore} → ${lr.owner_payout}`)
    await sleep(150)
    check('renter told about the late fee', db.prepare(`SELECT COUNT(*) n FROM notifications WHERE user_id = ? AND type = 'late_fee'`).get(renter.user.id).n === 1)
    check('late fee posted in the chat', db.prepare(`SELECT COUNT(*) n FROM messages WHERE sender_role = 'system' AND text LIKE 'Late return:%$90.00%'`).get().n === 1)

    console.log('Approved claims (Stripe)')
    r = await call('POST', `/bookings/${lateRet.id}/claims`, { token: owner.token, body: { type: 'damage', description: 'The pull cord snapped and the housing is cracked.', amountRequested: 250 } })
    check('owner files a damage claim', r.status === 201 || r.status === 200, JSON.stringify(r.data).slice(0, 200))
    const claimId = db.prepare('SELECT id FROM claims WHERE booking_id = ? AND filer_role = ?').get(lateRet.id, 'owner').id
    r = await call('PUT', `/admin/claims/${claimId}`, { token: admin.token, body: { status: 'resolved', amountApproved: 250, note: 'Photos show new damage. Approved.' } })
    check('admin approves $250', r.status === 200 && r.data.collection?.status === 'partly_paid', JSON.stringify(r.data.collection))
    const cl = db.prepare('SELECT * FROM claims WHERE id = ?').get(claimId)
    const claimPi = cl.charge_ref ? await stripe.paymentIntents.retrieve(cl.charge_ref) : null
    check('deposit ($150) charged to the card', claimPi?.status === 'succeeded' && claimPi.amount === 15000)
    const inv = cl.invoice_ref ? await stripe.invoices.retrieve(cl.invoice_ref) : null
    check('rest ($100) sent as a Stripe invoice', inv?.amount_due === 10000 && inv.status === 'open', `${inv?.amount_due} ${inv?.status}`)
    r = await webhook('invoice.paid', { ...inv, status: 'paid', amount_paid: inv.amount_due })
    check('invoice paid → claim marked paid', r.status === 200 && db.prepare('SELECT charge_status FROM claims WHERE id = ?').get(claimId).charge_status === 'paid')
    check('claim thread explains what was collected', db.prepare(`SELECT COUNT(*) n FROM claim_events WHERE claim_id = ? AND body LIKE 'Charged $150.00%'`).get(claimId).n === 1)

    r = await call('POST', `/bookings/${lateRet.id}/claims`, { token: renter.token, body: { type: 'not_as_described', description: 'It came without the nozzle set shown in the photos.', amountRequested: 20 } })
    const rClaim = db.prepare('SELECT id FROM claims WHERE booking_id = ? AND filer_role = ?').get(lateRet.id, 'renter')?.id
    const payoutBeforeRefund = row(lateRet.id).owner_payout
    r = await call('PUT', `/admin/claims/${rClaim}`, { token: admin.token, body: { status: 'resolved', amountApproved: 20, note: 'Nozzles were missing. Partial refund.' } })
    check('renter’s claim → $20 refunded', r.data.collection?.status === 'refunded', JSON.stringify(r.data.collection))
    check('taken out of the owner’s payout', Math.abs(row(lateRet.id).owner_payout - (payoutBeforeRefund - 20)) < 0.01)

    console.log('Business invoice billing (Stripe)')
    r = await call('POST', '/bookings', { token: renter.token, body: { listingId: near.id, startDate: isoDay(50), endDate: isoDay(52), fulfillment: 'pickup', payMethod: 'invoice' } })
    check('invoice billing needs approval', r.status === 403)
    r = await call('PUT', `/admin/users/${biz.user.id}/billing`, { token: admin.token, body: { invoiceTermsDays: 30 } })
    check('company name required', r.status === 400)
    r = await call('PUT', `/admin/users/${biz.user.id}/billing`, { token: admin.token, body: { invoiceTermsDays: 30, companyName: 'Peach State Builders' } })
    check('admin approves Net 30 billing', r.status === 200 && r.data.invoiceTermsDays === 30)
    r = await call('POST', '/bookings', { token: biz.token, body: { listingId: near.id, startDate: isoDay(50), endDate: isoDay(52), fulfillment: 'pickup', payMethod: 'invoice' } })
    const bizB = r.data
    check('business booking skips the card', r.status === 201 && bizB.status === 'requested' && !bizB.checkoutUrl && bizB.payMethod === 'invoice' && bizB.depositAmount === 0, JSON.stringify(bizB).slice(0, 250))
    r = await call('PUT', `/bookings/${bizB.id}/accept`, { token: owner.token })
    const bi = row(bizB.id)
    check('owner accepts → Stripe invoice sent', r.status === 200 && !!bi.invoice_id && bi.invoice_status === 'open' && bi.payment_status === 'invoiced', JSON.stringify({ i: bi.invoice_id, s: bi.invoice_status, p: bi.payment_status }))
    const bizInv = await stripe.invoices.retrieve(bi.invoice_id)
    check('invoice is Net 30 for the full rental', bizInv.amount_due === cents(bizB.total) && bizInv.collection_method === 'send_invoice' && bizInv.due_date - bizInv.created >= 29 * 86400, `${bizInv.amount_due} vs ${cents(bizB.total)}`)
    await webhook('invoice.paid', { ...bizInv, status: 'paid', amount_paid: bizInv.amount_due })
    check('paid invoice marks the rental paid', row(bizB.id).payment_status === 'captured' && row(bizB.id).invoice_status === 'paid')

    console.log('Boost')
    r = await call('POST', '/payments/boost', { token: owner.token, body: { listingId: far.id, weeks: 2 } })
    check('Boost opens Stripe Checkout ($10 for 2 weeks)', r.status === 200 && /^https:\/\/checkout\.stripe\.com\//.test(r.data.url || ''), JSON.stringify(r.data))
    const boostId = r.data.boostId
    const bs = await stripe.checkout.sessions.retrieve(db.prepare('SELECT checkout_session_id FROM boosts WHERE id = ?').get(boostId).checkout_session_id)
    check('Boost checkout amount is $10', bs.amount_total === 1000)
    await webhook('checkout.session.completed', { ...bs, payment_status: 'paid', status: 'complete' })
    r = await call('GET', '/listings?near=30303&radius=100')
    check('boosted listing goes first, even though it’s farthest', r.data.listings[0]?.id === far.id && r.data.listings[0].boosted === true, JSON.stringify(r.data.listings.map(l => l.title)))
    const until = db.prepare('SELECT boosted_until FROM listings WHERE id = ?').get(far.id).boosted_until
    check('Boost lasts 14 days', Math.abs(Date.parse(until.replace(' ', 'T') + 'Z') - Date.now() - 14 * 864e5) < 120000, until)

    console.log('Pro')
    r = await call('POST', '/payments/pro', { token: owner.token })
    check('Pro opens a Stripe subscription checkout', r.status === 200 && /^https:\/\/checkout\.stripe\.com\//.test(r.data.url || ''))
    await webhook('customer.subscription.updated', { id: 'sub_test_launch', object: 'subscription', status: 'active', customer: 'cus_x', metadata: { kind: 'pro', user_id: owner.user.id }, current_period_end: Math.floor(Date.now() / 1000) + 30 * 86400 })
    r = await call('GET', '/payments/plans', { token: owner.token })
    check('owner is now Pro', r.data.pro === true && r.data.status === 'active', JSON.stringify(r.data))
    r = await call('POST', '/listings', { token: owner.token, body: listingBody({ title: 'Saw 2' }) })
    check('Pro removes the listing limit', r.status === 201, JSON.stringify(r.data).slice(0, 200))
    check('Pro badge on listings', r.data.ownerPro === true)
    r = await call('POST', '/bookings', { token: renter.token, body: { listingId: near.id, startDate: isoDay(60), endDate: isoDay(62), fulfillment: 'pickup' } })
    check('Pro owner keeps 93% (7% fee)', Math.abs(row(r.data.id).owner_payout - r.data.baseTotal * 0.93) < 0.01, `${row(r.data.id).owner_payout} vs ${r.data.baseTotal * 0.93}`)
    await webhook('customer.subscription.deleted', { id: 'sub_test_launch', object: 'subscription', status: 'canceled', customer: 'cus_x', metadata: { kind: 'pro', user_id: owner.user.id }, current_period_end: Math.floor(Date.now() / 1000) })
    r = await call('GET', '/payments/plans', { token: owner.token })
    check('cancelled subscription ends Pro', r.data.pro === false)

    console.log('Backups, errors, SEO')
    r = await call('GET', '/payments/config')
    check('sales tax is off until turned on', r.data.salesTax === false && r.data.boostWeekly === 5 && r.data.proPrice === 15)
    r = await call('POST', '/admin/backups', { token: admin.token })
    check('admin makes a backup', r.status === 201 && /^rentaleze-.*\.db$/.test(r.data.backup?.name || ''), JSON.stringify(r.data))
    const bName = r.data.backup?.name
    r = await call('GET', `/admin/backups/${bName}`, { token: admin.token })
    check('backup downloads and is a real SQLite file', r.status === 200 && r.bytes > 10000 && r.data.startsWith('SQLite format 3'))
    r = await call('GET', `/admin/backups/${encodeURIComponent('../test.db')}`, { token: admin.token })
    check('backup download can’t reach other files', r.status === 404)
    r = await call('GET', '/admin/backups', { token: owner.token })
    check('non-admins can’t see backups', r.status === 403)
    await call('POST', '/errors', { body: { message: 'TypeError: x is undefined', stack: 'at Foo (app.js:1:2)', path: '/browse' } })
    await call('POST', '/errors', { body: { message: 'TypeError: x is undefined', stack: 'at Foo (app.js:1:2)', path: '/browse' } })
    r = await call('GET', '/admin/errors', { token: admin.token })
    check('browser errors land in the error log, grouped', r.data.errors?.some(e => e.source === 'client' && e.count === 2), JSON.stringify(r.data).slice(0, 300))
    r = await call('GET', '/robots.txt')
    check('robots.txt blocks crawlers until launch', r.data.includes('Disallow: /') && !r.data.includes('Sitemap'))
    r = await call('GET', '/sitemap.xml')
    check('sitemap lists live listings', r.type.includes('xml') && r.data.includes(`/listing/${washer.id}`))
    r = await call('GET', '/manifest.webmanifest')
    check('home-screen app manifest', r.data.name === 'Rentaleze' && r.data.icons?.length >= 2)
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
