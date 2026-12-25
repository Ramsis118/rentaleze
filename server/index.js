import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import rateLimit from 'express-rate-limit'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import 'dotenv/config'

import { initDatabase, seedDatabase } from './db/database.js'
import authRoutes from './routers/auth.js'
import listingsRoutes from './routers/listings.js'
import bookingsRoutes from './routers/bookings.js'
import usersRoutes from './routers/users.js'
import paymentsRoutes, { stripeWebhook } from './routers/payments.js'
import messagesRoutes from './routers/messages.js'
import waitlistRoutes from './routers/waitlist.js'
import verificationRoutes, { identityWebhook } from './routers/verification.js'
import bookingTrustRoutes from './routers/bookingTrust.js'
import adminRoutes from './routers/admin.js'
import shippingRoutes from './routers/shipping.js'
import notificationsRoutes from './routers/notifications.js'
import supportRoutes from './routers/support.js'
import helpdeskRoutes from './routers/helpdesk.js'
import { startScheduler } from './services/notify.js'
import { siteRouting } from './middleware/siteRouting.js'
import { UPLOADS_DIR } from './utils/paths.js'
import { logError, startBackups, sitemapXml, robotsTxt, listingMeta, injectMeta, MANIFEST } from './services/ops.js'
import fs from 'fs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

const app = express()
const PORT = process.env.PORT || 3001

// Render (and most hosts) sit behind one proxy; this makes req.hostname,
// req.secure and rate-limit IPs reflect the real visitor
app.set('trust proxy', 1)

// Security middleware
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            // Listing photos and avatars can come from secure (https) image hosts
            'img-src': ["'self'", 'data:', 'blob:', 'https:']
        }
    }
}))
// rentaleze.com → coming-soon page; beta host → password gate (see middleware/siteRouting.js)
app.use(siteRouting())

app.use(cors({
    origin: process.env.FRONTEND_URL || 'http://localhost:5173',
    credentials: true
}))

// Rate limiting
const limiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 500 // per IP per window; browsing with filters makes many small requests
})
app.use('/api/', limiter)

// Stripe webhooks need the raw (unparsed) body, so they go before express.json()
app.post('/api/webhooks/identity', ...identityWebhook)
app.post('/api/payments/webhook', express.raw({ type: 'application/json' }), stripeWebhook)

// Body parsing
app.use(express.json({ limit: '1mb' }))

// API Routes
app.use('/api/auth', authRoutes)
app.use('/api/listings', listingsRoutes)
app.use('/api/bookings', bookingTrustRoutes)   // photos, reviews, claims
app.use('/api/bookings', bookingsRoutes)
app.use('/api/users', usersRoutes)
app.use('/api/payments', paymentsRoutes)
app.use('/api/messages', messagesRoutes)
app.use('/api/waitlist', waitlistRoutes)
app.use('/api/verification', verificationRoutes)
app.use('/api/admin', adminRoutes)
app.use('/api/shipping', shippingRoutes)
app.use('/api/notifications', notificationsRoutes)
app.use('/api/support', supportRoutes)
app.use('/api/helpdesk', helpdeskRoutes)

// Serve avatars and listing photos publicly. Rental check-in photos are private
// (signed links via /api/bookings/:id/photos/...), and ID photos are never stored.
app.use('/uploads/avatars', express.static(join(UPLOADS_DIR, 'avatars')))
app.use('/uploads/listings', express.static(join(UPLOADS_DIR, 'listings')))

// Health check
app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() })
})

// Errors from people's browsers (window.onerror) go into the same error log as server errors
const clientErrorLimiter = rateLimit({ windowMs: 60 * 1000, max: 20 })
app.post('/api/errors', clientErrorLimiter, (req, res) => {
    const { message, stack, path } = req.body || {}
    if (message) logError({ source: 'client', message: String(message).slice(0, 500), stack: String(stack || '').slice(0, 4000), path: String(path || '').slice(0, 300) })
    res.status(204).end()
})

// Search engines and "add to home screen". Indexing stays off until SITE_INDEXABLE=true (launch day).
const siteBase = (req) => (process.env.APP_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '')
app.get('/robots.txt', (req, res) => res.type('text/plain').send(robotsTxt(siteBase(req), { indexable: process.env.SITE_INDEXABLE === 'true' })))
app.get('/sitemap.xml', (req, res) => res.type('application/xml').send(sitemapXml(siteBase(req))))
app.get('/manifest.webmanifest', (req, res) => res.type('application/manifest+json').send(JSON.stringify(MANIFEST)))

// Unknown API routes return JSON 404 (not the website's HTML)
app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found' })
})

// Serve static files in production
if (process.env.NODE_ENV === 'production') {
    app.use(express.static(join(__dirname, '../dist'), { index: false }))
    let indexHtml = null
    const page = () => (indexHtml ??= fs.readFileSync(join(__dirname, '../dist/index.html'), 'utf8'))
    // Listing pages get their own title, description and preview image for link sharing
    app.get('/listing/:id', (req, res) => {
        res.type('html').send(injectMeta(page(), listingMeta(req.params.id, siteBase(req))))
    })
    app.get('*', (req, res) => res.type('html').send(page()))
}

// Error handler: logged (admin page → Errors), the visitor gets a plain message
app.use((err, req, res, next) => {
    console.error('Server error:', err)
    logError({ source: 'server', message: err.message, stack: err.stack, path: `${req.method} ${req.originalUrl}`, userId: req.user?.id })
    res.status(500).json({ error: 'Internal server error' })
})
process.on('unhandledRejection', (reason) => {
    console.error('Unhandled rejection:', reason)
    logError({ source: 'server', message: `Unhandled rejection: ${reason?.message || reason}`, stack: reason?.stack })
})
process.on('uncaughtException', (err) => {
    console.error('Uncaught exception:', err)
    logError({ source: 'server', message: `Crash: ${err.message}`, stack: err.stack })
    process.exit(1)   // let Render restart a clean process
})

// Initialize database and start server
initDatabase()
seedDatabase()
startScheduler()   // reminders: pickup tomorrow, time to ship, return due/overdue, finish verification
startBackups()     // a copy of the database once a day (admin page → Backups)

app.listen(PORT, () => {
    console.log(`🚀 Server running on http://localhost:${PORT}`)
    console.log(`📡 API: http://localhost:${PORT}/api`)
})
