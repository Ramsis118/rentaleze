// Check of the ID check flow with Stripe switched on, using a stand-in for Stripe's API.
// Covers people who quit partway, results that arrive by webhook, and signature checks.
//   node server/scripts/smoke-identity.js
import fs from 'fs'
import os from 'os'
import path from 'path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rentaleze-identity-'))
const PORT = 3998
const BASE = `http://localhost:${PORT}/api`
const WEBHOOK_SECRET = 'whsec_smoke_test_only'
Object.assign(process.env, {
    PORT: String(PORT), NODE_ENV: 'development', SHOW_DEMO_LISTINGS: 'false',
    DB_PATH: path.join(tmp, 'test.db'), UPLOADS_DIR: path.join(tmp, 'uploads'), ADMIN_EMAILS: '',
    STRIPE_SECRET_KEY: 'sk_test_smoke_only', STRIPE_IDENTITY_WEBHOOK_SECRET: WEBHOOK_SECRET,
    TWILIO_ACCOUNT_SID: '', RESEND_API_KEY: '', BETA_PASSWORD: '', WAITLIST_HOSTS: '',
    FRONTEND_URL: 'http://localhost:5173'
})

// Stand-in for Stripe: sessions live in memory, nothing leaves this machine
const { identityStripe } = await import('../services/identity.js')
const stripe = identityStripe()
const sessions = new Map()
stripe.identity.verificationSessions.create = async (params) => {
    const id = `vs_smoke_${sessions.size + 1}`
    const session = {
        id, object: 'identity.verification_session', status: 'requires_input', last_error: null,
        metadata: params.metadata, client_reference_id: params.client_reference_id, url: `https://verify.example/${id}`
    }
    sessions.set(id, session)
    return session
}
stripe.identity.verificationSessions.retrieve = async (id) => sessions.get(id)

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
    return { status: res.status, data: await res.json().catch(() => null) }
}
const signup = async (email) => {
    const r = await call('POST', '/auth/signup', { body: { email, password: 'password123', firstName: 'Test', lastName: 'Person', role: 'both' } })
    if (r.status !== 201) throw new Error(`signup ${email}: ${JSON.stringify(r.data)}`)
    return r.data.accessToken
}
const status = async (token) => (await call('GET', '/verification/status', { token })).data
const start = (token) => call('POST', '/verification/identity/start', { token })
async function webhook(type, session, secret = WEBHOOK_SECRET) {
    const payload = JSON.stringify({ id: 'evt_smoke', object: 'event', type, data: { object: session } })
    const res = await fetch(`${BASE}/webhooks/identity`, {
        method: 'POST', body: payload,
        headers: { 'Content-Type': 'application/json', 'stripe-signature': stripe.webhooks.generateTestHeaderString({ payload, secret }) }
    })
    return res.status
}
const latest = () => [...sessions.values()].at(-1)

async function main() {
    await import('../index.js')
    for (let i = 0; i < 40; i++) {
        try { if ((await fetch(`${BASE}/health`)).ok) break } catch { /* not up yet */ }
        await new Promise(r => setTimeout(r, 250))
    }

    console.log('Quitting partway')
    const ann = await signup('ann@smoke.test')
    let s = await status(ann)
    check('starts with no check and nothing unfinished', s.idStatus === 'none' && s.idUnfinished === false, JSON.stringify(s))
    let r = await start(ann)
    check('start returns a Stripe link', r.status === 200 && r.data.url.includes('vs_smoke_'), JSON.stringify(r))
    s = await status(ann)
    check('leaving without finishing shows as unfinished', s.idStatus === 'pending' && s.idUnfinished === true, JSON.stringify(s))
    const first = latest()
    r = await start(ann)
    check('can start again with a new link', r.status === 200 && latest().id !== first.id, JSON.stringify(r))

    console.log('Results')
    const second = latest()
    second.status = 'processing'
    s = await status(ann)
    check('a check in progress is not unfinished', s.idStatus === 'pending' && s.idUnfinished === false, JSON.stringify(s))
    r = await start(ann)
    check('cannot replace a check in progress', r.status === 409 && latest().id === second.id, JSON.stringify(r))
    check('wrong signature refused', await webhook('identity.verification_session.verified', { ...second, status: 'verified' }, 'whsec_wrong') === 400)
    check('refused event changed nothing', (await status(ann)).idStatus === 'pending')
    check('result from a replaced check is accepted but ignored',
        await webhook('identity.verification_session.verified', { ...first, status: 'verified' }) === 200 && (await status(ann)).idStatus === 'pending')
    second.status = 'verified'
    check('verified event accepted', await webhook('identity.verification_session.verified', second) === 200)
    s = await status(ann)
    check('user becomes verified', s.idStatus === 'verified' && s.idUnfinished === false, JSON.stringify(s))
    check('verified user cannot start again', (await start(ann)).status === 400)

    console.log('Other endings')
    const ben = await signup('ben@smoke.test')
    await start(ben)
    latest().status = 'verified'
    r = await start(ben)
    check('finished on another device: the result is kept', r.status === 400 && (await status(ben)).idStatus === 'verified', JSON.stringify(r))

    const cat = await signup('cat@smoke.test')
    await start(cat)
    latest().last_error = { code: 'document_expired', reason: 'expired' }
    await webhook('identity.verification_session.requires_input', latest())
    s = await status(cat)
    check('failed check shows the reason and is not unfinished', s.idStatus === 'failed' && !!s.idError && s.idUnfinished === false, JSON.stringify(s))
    check('failed check can be tried again', (await start(cat)).status === 200)
    await webhook('identity.verification_session.canceled', { ...latest(), status: 'canceled' })
    check('canceled check goes back to the start', (await status(cat)).idStatus === 'none')
}

main()
    .catch(err => { failures.push(`crashed: ${err.message}`); console.error(err) })
    .finally(() => {
        console.log(`\n${passed} passed, ${failures.length} failed`)
        try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* temp folder; safe to leave */ }
        process.exit(failures.length ? 1 : 0)
    })
