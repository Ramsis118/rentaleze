// Keeping the site healthy: nightly database backups, an error log (with an email to the admins
// the first time a new error shows up), and the SEO bits (sitemap, robots.txt, link previews).
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import db from '../db/database.js'
import { sendEmail, renderEmail, appUrl } from './email.js'

// ─── Backups ───
// Copies of the SQLite database next to it (on Render: the persistent disk), one a day, last 14 kept.
// Render also snapshots the disk daily; these are a second line you can download from the admin page.
const dbFile = () => process.env.DB_PATH || path.join(process.cwd(), 'server', 'db', 'rentaleze.db')
export const BACKUP_DIR = () => process.env.BACKUP_DIR || path.join(path.dirname(dbFile()), 'backups')
const KEEP = Math.max(Number(process.env.BACKUP_KEEP) || 14, 1)
const NAME_RE = /^rentaleze-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.db$/

export function listBackups() {
    const dir = BACKUP_DIR()
    if (!fs.existsSync(dir)) return []
    return fs.readdirSync(dir).filter(n => NAME_RE.test(n)).sort().reverse()
        .map(name => { const st = fs.statSync(path.join(dir, name)); return { name, bytes: st.size, createdAt: st.mtime.toISOString() } })
}

export async function backupNow() {
    const dir = BACKUP_DIR()
    fs.mkdirSync(dir, { recursive: true })
    const name = `rentaleze-${new Date().toISOString().replace(/[:]/g, '-').replace(/\.\d+Z$/, 'Z')}.db`
    await db.backup(path.join(dir, name))   // consistent copy while the site keeps running
    for (const old of listBackups().slice(KEEP)) fs.rmSync(path.join(dir, old.name), { force: true })
    return listBackups()[0]
}

export const backupPath = (name) => (NAME_RE.test(name) ? path.join(BACKUP_DIR(), name) : null)

let backupTimer = null
export function startBackups() {
    if (backupTimer || process.env.DISABLE_BACKUPS === 'true') return
    const due = () => {
        const last = listBackups()[0]
        return !last || Date.now() - Date.parse(last.createdAt) > 23 * 3600 * 1000
    }
    const run = () => { if (due()) backupNow().then(b => console.log(`💾 Backup saved: ${b.name}`)).catch(err => logError({ source: 'server', message: `Backup failed: ${err.message}`, stack: err.stack })) }
    setTimeout(run, 60 * 1000).unref()
    backupTimer = setInterval(run, 60 * 60 * 1000)
    backupTimer.unref()
}

// ─── Error log ───
const adminEmails = () => (process.env.ADMIN_EMAILS || '').split(',').map(s => s.trim()).filter(Boolean)
let lastAlert = 0

export function logError({ source = 'server', message, stack, path: where, userId } = {}) {
    try {
        const msg = String(message || 'Unknown error').slice(0, 500)
        const top = String(stack || '').split('\n').slice(0, 2).join('\n')
        const fingerprint = crypto.createHash('sha1').update(`${source}|${msg.replace(/\d+/g, '#')}|${top.replace(/:\d+:\d+/g, '')}`).digest('hex')
        const existing = db.prepare('SELECT id FROM error_log WHERE fingerprint = ?').get(fingerprint)
        if (existing) {
            db.prepare('UPDATE error_log SET count = count + 1, last_seen = CURRENT_TIMESTAMP, path = COALESCE(?, path) WHERE id = ?').run(where || null, existing.id)
            return
        }
        db.prepare('INSERT INTO error_log (source, message, stack, path, user_id, fingerprint) VALUES (?, ?, ?, ?, ?, ?)')
            .run(source, msg, String(stack || '').slice(0, 4000) || null, where ? String(where).slice(0, 300) : null, userId || null, fingerprint)
        // First time we see this error: tell the admins (at most one email every 10 minutes)
        if (adminEmails().length && Date.now() - lastAlert > 10 * 60 * 1000 && process.env.NODE_ENV === 'production') {
            lastAlert = Date.now()
            const email = renderEmail({ heading: 'New error on Rentaleze', paragraphs: [`${source}: ${msg}`, where ? `Where: ${where}` : '', 'See all errors in the admin page → Errors.'].filter(Boolean),
                button: { label: 'Open the error log', url: `${appUrl()}/admin?tab=errors` } })
            for (const to of adminEmails()) sendEmail({ to, subject: `Rentaleze error: ${msg.slice(0, 80)}`, ...email }).catch(() => {})
        }
    } catch (err) {
        console.error('Could not log error:', err.message)
    }
}

export function listErrors(limit = 100) {
    return db.prepare('SELECT * FROM error_log ORDER BY last_seen DESC LIMIT ?').all(limit)
}

// ─── SEO ───
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

export function sitemapXml(base) {
    const listings = db.prepare(`SELECT id, updated_at, created_at FROM listings WHERE status = 'active' AND COALESCE(is_demo, 0) = 0 ORDER BY created_at DESC LIMIT 45000`).all()
    const urls = [
        `<url><loc>${esc(base)}/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>`,
        `<url><loc>${esc(base)}/browse</loc><changefreq>hourly</changefreq><priority>0.9</priority></url>`,
        ...listings.map(l => `<url><loc>${esc(base)}/listing/${esc(l.id)}</loc><lastmod>${String(l.updated_at || l.created_at).slice(0, 10)}</lastmod><priority>0.7</priority></url>`)
    ]
    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`
}

export function robotsTxt(base, { indexable }) {
    if (!indexable) return 'User-agent: *\nDisallow: /\n'
    return `User-agent: *\nDisallow: /dashboard\nDisallow: /admin\nDisallow: /helpdesk\nDisallow: /api/\nAllow: /\n\nSitemap: ${base}/sitemap.xml\n`
}

// Link previews (Facebook, iMessage, Slack, Google) for a listing page: put real tags into index.html
export function listingMeta(listingId, base) {
    const l = db.prepare(`SELECT id, title, description, price_per_day, image, location, status FROM listings WHERE id = ?`).get(listingId)
    if (!l || l.status !== 'active') return null
    const title = `${l.title} for rent${l.location ? ` in ${l.location}` : ''} — $${l.price_per_day}/day | Rentaleze`
    const desc = (l.description || `Rent ${l.title} from a neighbor on Rentaleze.`).replace(/\s+/g, ' ').slice(0, 200)
    const img = l.image ? (l.image.startsWith('http') ? l.image : `${base}${l.image}`) : `${base}/icon-512.png`
    const url = `${base}/listing/${l.id}`
    return [
        `<title>${esc(title)}</title>`,
        `<meta name="description" content="${esc(desc)}" />`,
        `<link rel="canonical" href="${esc(url)}" />`,
        `<meta property="og:type" content="product" />`,
        `<meta property="og:site_name" content="Rentaleze" />`,
        `<meta property="og:title" content="${esc(title)}" />`,
        `<meta property="og:description" content="${esc(desc)}" />`,
        `<meta property="og:image" content="${esc(img)}" />`,
        `<meta property="og:url" content="${esc(url)}" />`,
        `<meta name="twitter:card" content="summary_large_image" />`,
        `<script type="application/ld+json">${JSON.stringify({
            '@context': 'https://schema.org', '@type': 'Product', name: l.title, description: desc, image: img,
            offers: { '@type': 'Offer', priceCurrency: 'USD', price: l.price_per_day, availability: 'https://schema.org/InStock', url }
        }).replace(/</g, '\\u003c')}</script>`
    ].join('\n    ')
}

// Replace the default <title> and description in the built index.html with the page's own
export function injectMeta(html, tags) {
    if (!tags) return html
    return html
        .replace(/<title>[\s\S]*?<\/title>/, '')
        .replace(/<meta name="description"[^>]*>/, '')
        .replace(/<meta property="og:[^>]*>/g, '')
        .replace(/<meta name="twitter:[^>]*>/g, '')
        .replace('</head>', `    ${tags}\n  </head>`)
}

export const MANIFEST = {
    name: 'Rentaleze',
    short_name: 'Rentaleze',
    description: 'Rent anything. Easily.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#070D24',
    theme_color: '#1F5BFF',
    icons: [
        { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
        { src: '/icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
    ]
}
