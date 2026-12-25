// End-to-end check of rental records: booking/item numbers, one combined record per rental,
// who sees what (renter / owner / staff), lookups by any number, insurance, and the CSV export.
// Runs on a throwaway database with payments, email, SMS and ShipStation off (mock labels).
//   node server/scripts/smoke-records.js
import { spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import Database from 'better-sqlite3'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rentaleze-rec-'))
const PORT = 3995
const BASE = `http://localhost:${PORT}/api`
const DB_PATH = path.join(tmp, 'test.db')
const env = {
    ...process.env, PORT: String(PORT), NODE_ENV: 'development', SHOW_DEMO_LISTINGS: 'false', DB_PATH,
    UPLOADS_DIR: path.join(tmp, 'uploads'), BETA_PASSWORD: '', WAITLIST_HOSTS: '', ADMIN_EMAILS: 'admin@rec.test', SUPPORT_EMAILS: 'agent@rec.test',
    STRIPE_SECRET_KEY: '', TWILIO_ACCOUNT_SID: '', RESEND_API_KEY: '', SHIPSTATION_API_KEY: '', SHIPSTATION_WEBHOOK_TOKEN: 'hook-1234',
    DISABLE_SCHEDULER: 'true', LOG_EMAILS: 'false'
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
async function call(method, url, { token, body } = {}) {
    const headers = {}
    if (token) headers.Authorization = `Bearer ${token}`
    if (body) headers['Content-Type'] = 'application/json'
    const res = await fetch(BASE + url, { method, headers, body: body ? JSON.stringify(body) : undefined })
    const text = await res.text()
    let data; try { data = JSON.parse(text) } catch { data = text }
    return { status: res.status, data, type: res.headers.get('content-type') || '' }
}
const signup = async (email, firstName) => {
    const r = await call('POST', '/auth/signup', { body: { email, password: 'password123', firstName, lastName: 'Tester', role: 'both' } })
    if (r.status !== 201) throw new Error(`signup ${email}: ${JSON.stringify(r.data)}`)
    return { token: r.data.accessToken, user: r.data.user }
}
const isoDay = (offset) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10)
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

const shipFrom = { name: 'Olivia Owner', phone: '4045550100', line1: '100 Peachtree St NW', city: 'Atlanta', state: 'GA', zip: '30303' }
const pkg = { lengthIn: 24, widthIn: 14, heightIn: 12, weightLb: 18 }
const deliver = { fulfillment: 'shipping', shippingName: 'Ray Renter', shippingAddress: '1 Main St', shippingCity: 'Decatur', shippingState: 'GA', shippingZip: '30030' }

async function main() {
    for (let i = 0; i < 60; i++) {
        try { if ((await fetch(`${BASE}/health`)).ok) break } catch { /* not up yet */ }
        await sleep(250)
    }
    const db = new Database(DB_PATH)
    const owner = await signup('owner@rec.test', 'Olivia')
    const renter = await signup('renter@rec.test', 'Ray')
    const stranger = await signup('stranger@rec.test', 'Sam')
    const admin = await signup('admin@rec.test', 'Ada')
    const agent = await signup('agent@rec.test', 'Aaron')
    let phone = 4045551100
    for (const u of [owner, renter, stranger, admin, agent]) {
        db.prepare('UPDATE users SET is_verified = 1, phone_verified = 1, phone = ? WHERE id = ?').run(`+1${phone++}`, u.user.id)
    }

    console.log('Item numbers and private item details')
    let r = await call('POST', '/listings', { token: owner.token, body: {
        title: 'Pressure washer', category: 'tools', pricePerDay: 30, location: 'Atlanta, GA', pickupZip: '30303', images: ['https://example.com/a.jpg'],
        shipping: true, status: 'active', package: pkg, shipFrom, serialNumber: 'PW-88213-X', itemValue: 450 } })
    check('listing created', r.status === 201, JSON.stringify(r.data))
    const listing = r.data
    check('listing gets an item number', /^RZI-\d{6}$/.test(listing.itemNumber || ''), listing.itemNumber)
    check('owner sees serial number and value', listing.serialNumber === 'PW-88213-X' && listing.itemValue === 450)
    r = await call('GET', `/listings/${listing.id}`, { token: renter.token })
    check('renters see the item number but not serial or value', r.data.itemNumber === listing.itemNumber && r.data.serialNumber === undefined && r.data.itemValue === undefined)
    r = await call('POST', '/listings', { token: owner.token, body: {
        title: 'Ladder', category: 'tools', pricePerDay: 15, location: 'Atlanta, GA', pickupZip: '30303', images: ['https://example.com/b.jpg'], status: 'active' } })
    const ladder = r.data
    const n1 = Number(listing.itemNumber.slice(4)); const n2 = Number(String(r.data.itemNumber).slice(4))
    check('item numbers count up', n2 === n1 + 1, `${listing.itemNumber} → ${r.data.itemNumber}`)
    r = await call('PUT', `/listings/${listing.id}`, { token: owner.token, body: { itemValue: -5 } })
    check('negative value is rejected', r.status === 400)
    r = await call('PUT', `/listings/${listing.id}`, { token: owner.token, body: { serialNumber: '=HYPERLINK("x")' } })
    check('owner can change the serial number', r.status === 200 && r.data.serialNumber === '=HYPERLINK("x")')

    console.log('Booking number and the combined record')
    r = await call('POST', '/bookings', { token: renter.token, body: { listingId: listing.id, startDate: isoDay(3), endDate: isoDay(6), ...deliver } })
    check('booking created', r.status === 201, JSON.stringify(r.data))
    const booking = r.data
    check('booking gets a booking number', /^RZB-\d{6}$/.test(booking.bookingNumber || ''), booking.bookingNumber)
    r = await call('PUT', `/bookings/${booking.id}/accept`, { token: owner.token })
    check('owner accepts (labels bought)', r.status === 200 && r.data.status === 'accepted', JSON.stringify(r.data))
    const tracking = db.prepare(`SELECT tracking_number FROM shipments WHERE booking_id = ? AND direction = 'outbound'`).get(booking.id)?.tracking_number
    // Test labels have no PDF; give them one so we can check who is allowed to see which label
    db.prepare(`UPDATE shipments SET label_url = 'https://example.com/' || direction || '.pdf' WHERE booking_id = ?`).run(booking.id)

    r = await call('GET', `/bookings/${booking.id}/record`, { token: owner.token })
    const ownerRec = r.data
    check('owner opens the record', r.status === 200 && ownerRec.view === 'owner', JSON.stringify(r.data).slice(0, 200))
    check('record ties booking #, item # and item together', ownerRec.bookingNumber === booking.bookingNumber && ownerRec.item.number === listing.itemNumber && ownerRec.item.title === 'Pressure washer')
    check('owner sees serial, value and payout', ownerRec.item.serialNumber === '=HYPERLINK("x")' && ownerRec.item.value === 450 && ownerRec.money.ownerPayout > 0)
    check('owner sees both labels with tracking', !!ownerRec.shipping.outbound?.trackingNumber && !!ownerRec.shipping.return?.trackingNumber && !!ownerRec.shipping.outbound.labelUrl)
    check("owner doesn't see renter's contact details or street", !ownerRec.renter.email && !ownerRec.renter.phone && !ownerRec.delivery.line1 && ownerRec.delivery.city === 'Decatur')
    check('owner record has no staff-only fields', ownerRec.money.stripePaymentId === undefined && ownerRec.money.total === undefined)

    r = await call('GET', `/bookings/${booking.id}/record`, { token: renter.token })
    const renterRec = r.data
    check('renter opens the record', r.status === 200 && renterRec.view === 'renter')
    check("renter never sees owner's serial or value", renterRec.item.serialNumber === undefined && renterRec.item.value === undefined)
    check('renter sees what they paid and their address', renterRec.money.total === booking.total && renterRec.delivery.line1 === '1 Main St')
    check('renter tracks both legs, gets only the return label', renterRec.shipping.outbound.trackingNumber === tracking && !renterRec.shipping.outbound.labelUrl && !!renterRec.shipping.return.labelUrl)
    check("renter doesn't see owner's email or phone", !renterRec.owner.email && !renterRec.owner.phone && renterRec.renter.email === 'renter@rec.test')
    check('timeline shows booking and labels', renterRec.timeline[0]?.what === 'Booking created' && renterRec.timeline.some(t => /Send label bought/.test(t.what)), JSON.stringify(renterRec.timeline))
    r = await call('GET', `/bookings/${booking.id}/record`, { token: stranger.token })
    check('strangers are refused', r.status === 403)

    console.log('Help desk: one record, found by any number')
    r = await call('GET', `/helpdesk/records/${booking.bookingNumber}`, { token: agent.token })
    const staffRec = r.data
    check('support opens the record by booking #', r.status === 200 && staffRec.view === 'staff' && staffRec.id === booking.id, JSON.stringify(r.data).slice(0, 200))
    check('staff see everyone’s contact details', staffRec.renter.phone && staffRec.owner.phone && staffRec.owner.email === 'owner@rec.test')
    check('staff see label costs and Stripe fields', 'labelCost' in staffRec.money && 'stripePaymentId' in staffRec.money && 'cost' in staffRec.shipping.outbound)
    r = await call('GET', `/helpdesk/records/${encodeURIComponent(booking.bookingNumber.toLowerCase())}`, { token: agent.token })
    check('booking # works in lower case', r.status === 200 && r.data.id === booking.id)
    r = await call('GET', `/helpdesk/records/${tracking}`, { token: agent.token })
    check('found by tracking number', r.status === 200 && r.data.id === booking.id)
    r = await call('GET', '/helpdesk/records/RZB-999999', { token: agent.token })
    check('unknown number → 404', r.status === 404)
    r = await call('GET', `/helpdesk/records/${booking.bookingNumber}`, { token: renter.token })
    check('customers cannot use the help desk lookup', r.status === 403)

    console.log('Insurance')
    r = await call('PUT', `/helpdesk/bookings/${booking.id}/insurance`, { token: agent.token, body: { provider: 'Acme Mutual', status: 'active' } })
    check('active policy needs a policy number', r.status === 400 && /policy number/i.test(r.data.error))
    r = await call('PUT', `/helpdesk/bookings/${booking.id}/insurance`, { token: agent.token, body: { provider: 'Acme Mutual', policyNumber: 'POL-55-1234', status: 'active', certificateUrl: 'http://x' } })
    check('certificate must be https', r.status === 400)
    r = await call('PUT', `/helpdesk/bookings/${booking.id}/insurance`, { token: agent.token, body: {
        provider: 'Acme Mutual', policyNumber: 'POL-55-1234', status: 'active', coverageAmount: 450, deductible: 50, premium: 12.5,
        paidBy: 'renter', startsOn: isoDay(3), endsOn: isoDay(6), notes: 'Underwriter: J. Smith' } })
    check('policy saved', r.status === 200 && r.data.insurance.policyNumber === 'POL-55-1234' && r.data.insurance.coverageAmount === 450, JSON.stringify(r.data.insurance || r.data))
    r = await call('GET', '/helpdesk/records/POL-55-1234', { token: agent.token })
    check('found by policy number', r.status === 200 && r.data.id === booking.id)
    r = await call('PUT', `/helpdesk/bookings/${booking.id}/insurance`, { token: agent.token, body: {
        provider: 'Acme Mutual', policyNumber: 'POL-55-1234', status: 'active', coverageAmount: 450, claimNumber: 'CLM-7781', claimStatus: 'filed', notes: 'Underwriter: J. Smith' } })
    check('insurance claim added', r.status === 200 && r.data.insurance.claimNumber === 'CLM-7781' && r.data.insurance.claimStatus === 'filed')
    r = await call('GET', '/helpdesk/records/CLM-7781', { token: agent.token })
    check('found by insurance claim number', r.status === 200 && r.data.id === booking.id)
    r = await call('GET', `/bookings/${booking.id}/record`, { token: renter.token })
    check('renter sees the policy number but not staff notes', r.data.insurance.policyNumber === 'POL-55-1234' && r.data.insurance.notes === undefined)
    check('policy shows on the timeline', r.data.timeline.some(t => /Insurance added/.test(t.what)))
    check('insurance change is in the activity log', db.prepare(`SELECT COUNT(*) n FROM admin_actions WHERE action = 'support_update_insurance' AND target_id = ?`).get(booking.id).n === 2)

    console.log('Renter ↔ owner chat on the record')
    r = await call('POST', '/messages', { token: renter.token, body: { listingId: listing.id, recipientId: owner.user.id, text: 'Hi! Is the hose included?' } })
    check('renter messages the owner', r.status === 201, JSON.stringify(r.data))
    const convoId = r.data.conversationId
    r = await call('POST', `/messages/${convoId}`, { token: owner.token, body: { text: 'Yes, 25 ft hose and two nozzles.' } })
    check('owner replies in the same conversation', r.status === 201 && r.data.conversationId === convoId, JSON.stringify(r.data))
    r = await call('POST', `/messages/${convoId}`, { token: stranger.token, body: { text: 'hello' } })
    check('outsiders cannot post in the chat', r.status === 404)
    r = await call('POST', `/messages/${convoId}`, { token: renter.token, body: { text: '   ' } })
    check('empty messages are rejected', r.status === 400)
    r = await call('POST', '/messages', { token: renter.token, body: { listingId: listing.id, recipientId: stranger.user.id, text: 'hey' } })
    check('chats about an item must include its owner', r.status === 400)
    r = await call('GET', `/bookings/${booking.id}/record`, { token: renter.token })
    const people = (c) => c.messages.filter(m => m.from !== 'system')
    check('chat is on the renter’s record', r.data.chat?.conversationId === convoId && r.data.chat.total === 3 && people(r.data.chat)[0].from === 'renter' && people(r.data.chat)[1].from === 'owner',
        JSON.stringify(r.data.chat))
    r = await call('GET', `/helpdesk/records/${booking.bookingNumber}`, { token: agent.token })
    check('support sees the full chat log', r.data.chat.total === 3 && people(r.data.chat)[1].text === 'Yes, 25 ft hose and two nozzles.')
    const readBefore = db.prepare('SELECT COUNT(*) n FROM messages WHERE conversation_id = ? AND is_read = 1').get(convoId).n

    r = await call('POST', `/helpdesk/bookings/${booking.id}/messages`, { token: agent.token, body: { text: 'Hi both, Aaron from Rentaleze here. The washer ships tomorrow.' } })
    check('support writes into the chat', r.status === 201 && r.data.chat.total === 4 && r.data.chat.messages.at(-1).from === 'support', JSON.stringify(r.data.chat || r.data).slice(0, 300))
    check('support reading the chat doesn’t mark it read for them', db.prepare('SELECT COUNT(*) n FROM messages WHERE conversation_id = ? AND is_read = 1').get(convoId).n === readBefore)
    r = await call('POST', `/helpdesk/bookings/${booking.id}/messages`, { token: renter.token, body: { text: 'pretending to be support' } })
    check('customers cannot post as support', r.status === 403)
    r = await call('GET', `/messages/${convoId}`, { token: renter.token })
    const sup = r.data.messages?.find(m => m.sender_role === 'support')
    check('renter sees it labelled Rentaleze Support', sup?.sender_name === 'Rentaleze Support' && sup.support_agent === 'Aaron' && !sup.sender_avatar, JSON.stringify(sup))
    r = await call('GET', '/messages', { token: owner.token })
    const ownerConvo = r.data.find(c => c.id === convoId)
    check('owner’s inbox flags support and has the item id', ownerConvo?.has_support === true && ownerConvo.listing_id === listing.id && ownerConvo.unread >= 1, JSON.stringify(ownerConvo))
    await sleep(200)
    const supNotes = db.prepare(`SELECT user_id, link FROM notifications WHERE type = 'support_message'`).all()
    check('renter and owner are both notified', supNotes.some(n => n.user_id === renter.user.id) && supNotes.some(n => n.user_id === owner.user.id) && supNotes.every(n => n.link === `/dashboard/messages?c=${convoId}`))
    check('support message is logged', db.prepare(`SELECT COUNT(*) n FROM admin_actions WHERE action = 'support_chat_message' AND target_id = ?`).get(booking.id).n === 1)
    r = await call('GET', `/bookings/${booking.id}/record`, { token: owner.token })
    check('support message shows on the timeline', r.data.timeline.some(t => /Rentaleze Support \(Aaron\) wrote in the chat/.test(t.what)))

    r = await call('POST', '/bookings', { token: renter.token, body: { listingId: ladder.id, startDate: isoDay(10), endDate: isoDay(12), fulfillment: 'pickup' } })
    check('second (pickup) booking created', r.status === 201, JSON.stringify(r.data))
    const b2 = r.data
    r = await call('POST', `/helpdesk/bookings/${b2.id}/messages`, { token: agent.token, body: { text: 'Starting a thread so you two can plan pickup.' } })
    check('support writes into the pickup rental’s chat', r.status === 201 && !!r.data.chat.conversationId && r.data.chat.messages.at(-1).from === 'support')
    check('pickup rental’s placed update says local pickup', /^Rental placed: RZB-\d+ · Ladder .*local pickup\. Waiting for Olivia to accept\.$/.test(r.data.chat.messages[0].text), r.data.chat.messages[0]?.text)
    r = await call('GET', '/messages', { token: renter.token })
    check('new chat appears in the renter’s inbox', r.data.some(c => c.listing_id === ladder.id && c.has_support))
    r = await call('POST', `/messages/${r.data.find(c => c.listing_id === ladder.id).id}`, { token: renter.token, body: { text: 'Thanks! Saturday works.' } })
    check('renter can reply to it', r.status === 201)

    console.log('Search box')
    for (const [label, q] of [['booking #', booking.bookingNumber], ['item #', listing.itemNumber], ['serial #', '=HYPERLINK("x")'], ['policy #', 'POL-55-1234'], ['tracking #', tracking]]) {
        r = await call('GET', `/helpdesk/search?q=${encodeURIComponent(q)}`, { token: agent.token })
        check(`search by ${label}`, r.status === 200 && r.data.bookings[0]?.id === booking.id && r.data.bookings[0]?.bookingNumber === booking.bookingNumber, JSON.stringify(r.data.bookings?.map(b => b.bookingNumber)))
    }

    console.log('Automatic rental updates in the chat')
    const updates = (bookingId) => db.prepare(`SELECT m.text FROM messages m JOIN conversations c ON c.id = m.conversation_id
        JOIN bookings b ON b.listing_id = c.listing_id AND b.id = ?
        WHERE m.sender_role = 'system' ORDER BY m.created_at, m.rowid`).all(bookingId).map(m => m.text)
    let u = updates(booking.id)
    check('"placed" update was posted when the rental was booked', /^Rental placed: RZB-\d+ · Pressure washer · .* shipping to Decatur, GA\. Waiting for Olivia to accept\.$/.test(u[0] || ''), u[0])
    r = await call('GET', `/messages/${convoId}`, { token: owner.token })
    check('it shows as "Rentaleze" in the Messages page', r.data.messages[0].sender_role === 'system' && r.data.messages[0].sender_name === 'Rentaleze' && !r.data.messages[0].sender_avatar)
    const hook = (tn, code) => call('POST', '/shipping/webhook?token=hook-1234', { body: { resource_type: 'API_TRACK', data: { tracking_number: tn, status_code: code } } })
    await hook(tracking, 'AC')
    await hook(tracking, 'IT')
    u = updates(booking.id)
    check('"shipped" update when the carrier scans the send label', u.filter(t => /^Shipped: the Pressure washer is on its way to Ray/.test(t)).length === 1 && u.some(t => t.includes(tracking)), JSON.stringify(u))
    await hook(tracking, 'DE')
    u = updates(booking.id)
    check('delivery doesn’t post a second shipped update', u.filter(t => /^(Shipped|Delivered):/.test(t)).length === 1)
    check('rental is now in progress', db.prepare('SELECT status FROM bookings WHERE id = ?').get(booking.id).status === 'active')

    // "Time to send it back" goes out with the due-tomorrow reminders (scheduler job)
    db.prepare('UPDATE bookings SET end_date = ? WHERE id = ?').run(isoDay(1), booking.id)
    process.env.DB_PATH = DB_PATH; process.env.LOG_EMAILS = 'false'; process.env.RESEND_API_KEY = ''; process.env.TWILIO_ACCOUNT_SID = ''
    const { runScheduledJobs } = await import('../services/notify.js')
    const counts = runScheduledJobs()
    u = updates(booking.id)
    const returnTracking = db.prepare(`SELECT tracking_number FROM shipments WHERE booking_id = ? AND direction = 'return'`).get(booking.id).tracking_number
    check('"send it back" update the day before it’s due, with the return label', counts.chat_mail_back === 1 && u.some(t => /^Time to send it back: Ray, please put the Pressure washer in the mail by .* prepaid return label/.test(t) && t.includes(returnTracking)), JSON.stringify(u))
    runScheduledJobs()
    check('reminder isn’t repeated on the next run', updates(booking.id).filter(t => t.startsWith('Time to send it back')).length === 1)

    await hook(returnTracking, 'IT')
    await hook(returnTracking, 'DE')
    u = updates(booking.id)
    check('"returned" update when the return label is delivered', u.filter(t => /^Returned: the Pressure washer was delivered back to Olivia/.test(t)).length === 1 && u.some(t => t.includes(returnTracking)), JSON.stringify(u))
    r = await call('PUT', `/bookings/${booking.id}/return`, { token: owner.token })
    check('owner marks it returned', r.status === 200 && r.data.status === 'completed', JSON.stringify(r.data))
    u = updates(booking.id)
    check('no second "returned" update', u.filter(t => t.startsWith('Returned:')).length === 1)
    check('all four updates, in order', ['Rental placed', 'Shipped', 'Time to send it back', 'Returned'].every((p, i) => u[i]?.startsWith(p)), JSON.stringify(u))
    r = await call('GET', `/bookings/${booking.id}/record`, { token: renter.token })
    check('updates appear on the rental record chat', r.data.chat.messages.filter(m => m.from === 'system').length === 4 && r.data.chat.messages.find(m => m.from === 'system').name === 'Rentaleze update')

    r = await call('PUT', `/bookings/${b2.id}/accept`, { token: owner.token })
    r = await call('PUT', `/bookings/${b2.id}/pickup`, { token: owner.token })
    r = await call('PUT', `/bookings/${b2.id}/return`, { token: owner.token })
    check('pickup rental: "returned" when the owner marks it back', updates(b2.id).some(t => /^Returned: Olivia confirmed the Ladder is back/.test(t)), JSON.stringify(updates(b2.id)))

    r = await call('POST', '/auth/login', { body: { email: 'system@rentaleze.invalid', password: 'anything' } })
    check('the "Rentaleze" sender account cannot sign in', r.status >= 400 && r.status < 500, String(r.status))
    r = await call('GET', '/helpdesk/search?q=Rentaleze', { token: agent.token })
    check('it doesn’t show up as a customer', !r.data.users.some(x => x.id === 'rentaleze-system'))
    check('nobody was notified about the system account', db.prepare(`SELECT COUNT(*) n FROM notifications WHERE user_id = 'rentaleze-system'`).get().n === 0)

    console.log('Spreadsheet export')
    r = await call('GET', '/helpdesk/records.csv', { token: agent.token })
    check('support agents cannot export everyone', r.status === 403)
    r = await call('GET', '/helpdesk/records.csv', { token: admin.token })
    check('admin downloads a CSV', r.status === 200 && r.type.startsWith('text/csv'), `${r.status} ${r.type}`)
    const lines = String(r.data).replace(/^\uFEFF/, '').trim().split(/\r?\n/)
    check('one header row + two rentals', lines.length === 3, String(lines.length))
    check('chat counts are in the export', lines[0].includes('Chat messages') && lines[0].includes('Support messages'))
    check('row has booking #, item #, tracking, policy and claim', [booking.bookingNumber, listing.itemNumber, tracking, 'POL-55-1234', 'CLM-7781'].every(v => lines[1].includes(v)))
    check('formula-looking values are made safe', lines[1].includes(`"'=HYPERLINK(""x"")"`), lines[1].slice(0, 300))
    r = await call('GET', `/helpdesk/records.csv?status=cancelled`, { token: admin.token })
    check('status filter works', String(r.data).replace(/^\uFEFF/, '').trim().split(/\r?\n/).length === 1)
    check('exports are logged', db.prepare(`SELECT COUNT(*) n FROM admin_actions WHERE action = 'support_export_records'`).get().n === 2)
    db.close()
}

main()
    .catch(err => { failures.push(`crashed: ${err.message}`); console.error(err) })
    .finally(() => {
        server.kill()
        try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
        console.log(`\n${passed} passed, ${failures.length} failed`)
        if (failures.length) {
            console.log('Server log (last 30 lines):\n' + log.split('\n').slice(-30).join('\n'))
            process.exit(1)
        }
    })
