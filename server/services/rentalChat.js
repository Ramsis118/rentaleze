// The renter ↔ owner chat for a rental, and Rentaleze Support joining it when needed.
// Chats are kept per item and per pair of people (server/routers/messages.js), so a rental's
// chat is the conversation between its renter and owner about that item.
import { v4 as uuidv4 } from 'uuid'
import db from '../db/database.js'
import { safeNotify } from './notify.js'

export const MAX_MESSAGE = 4000

export function findChat(listingId, userA, userB) {
    return db.prepare(`SELECT * FROM conversations WHERE listing_id = ?
        AND ((user1_id = ? AND user2_id = ?) OR (user1_id = ? AND user2_id = ?))
        ORDER BY created_at LIMIT 1`).get(listingId, userA, userB, userB, userA) || null
}

const bookingParties = (bookingId) => db.prepare(`SELECT b.id, b.number, b.user_id AS renter_id, l.id AS listing_id, l.owner_id, l.title
    FROM bookings b JOIN listings l ON l.id = b.listing_id WHERE b.id = ?`).get(bookingId)

export function chatForBooking(bookingId, { limit = 500 } = {}) {
    const b = bookingParties(bookingId)
    if (!b) return null
    const convo = findChat(b.listing_id, b.renter_id, b.owner_id)
    if (!convo) return { conversationId: null, total: 0, messages: [] }
    const total = db.prepare('SELECT COUNT(*) n FROM messages WHERE conversation_id = ?').get(convo.id).n
    const rows = db.prepare(`SELECT * FROM (
            SELECT m.id, m.sender_id, m.sender_role, m.text, m.created_at, m.rowid AS rid, u.first_name, u.last_name
            FROM messages m JOIN users u ON u.id = m.sender_id
            WHERE m.conversation_id = ? ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?
        ) ORDER BY created_at, rid`).all(convo.id, limit)
    return {
        conversationId: convo.id,
        total,
        messages: rows.map(m => {
            const from = m.sender_role === 'support' ? 'support' : m.sender_role === 'system' ? 'system'
                : m.sender_id === b.renter_id ? 'renter' : m.sender_id === b.owner_id ? 'owner' : 'other'
            const name = from === 'support' ? `Rentaleze Support${m.first_name ? ` (${m.first_name})` : ''}`
                : from === 'system' ? 'Rentaleze update'
                : `${m.first_name || ''}${m.last_name ? ` ${m.last_name[0]}.` : ''}`.trim()
            return { id: m.id, from, text: m.text, at: m.created_at, name }
        })
    }
}

// Staff write into the rental's chat. Starts the chat if the two have never messaged.
export function postSupportMessage(bookingId, staff, rawText) {
    const text = String(rawText || '').trim()
    if (!text) return { error: 'Write a message first.' }
    if (text.length > MAX_MESSAGE) return { error: `Messages must be under ${MAX_MESSAGE} characters.` }
    const b = bookingParties(bookingId)
    if (!b) return { error: 'Booking not found', status: 404 }

    let convo = findChat(b.listing_id, b.renter_id, b.owner_id)
    const preview = `Rentaleze Support: ${text}`.slice(0, 500)
    db.transaction(() => {
        if (!convo) {
            convo = { id: uuidv4() }
            db.prepare('INSERT INTO conversations (id, listing_id, user1_id, user2_id, last_message) VALUES (?, ?, ?, ?, ?)')
                .run(convo.id, b.listing_id, b.renter_id, b.owner_id, preview)
        } else {
            db.prepare('UPDATE conversations SET last_message = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(preview, convo.id)
        }
        db.prepare(`INSERT INTO messages (id, conversation_id, sender_id, text, sender_role) VALUES (?, ?, ?, ?, 'support')`)
            .run(uuidv4(), convo.id, staff.id, text)
    })()

    const data = { conversationId: convo.id, title: b.title, text, staffName: staff.first_name || 'Someone', bookingNumber: b.number ? `RZB-${b.number}` : null }
    for (const uid of [b.renter_id, b.owner_id]) safeNotify(uid, 'support_message', data)
    return { conversationId: convo.id }
}
