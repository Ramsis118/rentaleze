// Renter ↔ owner chats, one per item and pair of people. Rentaleze Support can write into a
// chat from the help desk (sender_role = 'support'); those messages show to both people.
import { Router } from 'express'
import { v4 as uuidv4 } from 'uuid'
import db from '../db/database.js'
import { authenticate } from '../middleware/auth.js'
import { MAX_MESSAGE } from '../services/rentalChat.js'
import { safeNotify } from '../services/notify.js'

const router = Router()

const cleanText = (t) => String(t ?? '').trim()

function addMessage(convoId, senderId, text) {
    const messageId = uuidv4()
    // Was the other person already sitting on unread messages from this sender? Then they've been told.
    const alreadyUnread = db.prepare('SELECT COUNT(*) n FROM messages WHERE conversation_id = ? AND sender_id = ? AND is_read = 0').get(convoId, senderId).n
    db.transaction(() => {
        db.prepare('INSERT INTO messages (id, conversation_id, sender_id, text) VALUES (?, ?, ?, ?)').run(messageId, convoId, senderId, text)
        db.prepare('UPDATE conversations SET last_message = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(text.slice(0, 500), convoId)
    })()
    if (!alreadyUnread) {
        const c = db.prepare(`SELECT c.user1_id, c.user2_id, l.title, u.first_name FROM conversations c JOIN listings l ON l.id = c.listing_id
            JOIN users u ON u.id = ? WHERE c.id = ?`).get(senderId, convoId)
        const to = c && (c.user1_id === senderId ? c.user2_id : c.user1_id)
        if (to) safeNotify(to, 'new_message', { conversationId: convoId, senderName: c.first_name || 'Someone', title: c.title, text })
    }
    return messageId
}

// All conversations for the signed-in person
router.get('/', authenticate, (req, res) => {
    try {
        const userId = req.user.id
        const convos = db.prepare(`
            SELECT
                c.id,
                c.listing_id,
                c.last_message,
                c.updated_at,
                l.title AS listing_title,
                l.image AS listing_image,
                u.id AS other_user_id,
                u.first_name AS other_first_name,
                u.last_name AS other_last_name,
                u.avatar AS other_avatar,
                (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id AND m.sender_id != ? AND m.is_read = 0) AS unread,
                EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.sender_role = 'support') AS has_support
            FROM conversations c
            JOIN listings l ON c.listing_id = l.id
            JOIN users u ON (u.id = CASE WHEN c.user1_id = ? THEN c.user2_id ELSE c.user1_id END)
            WHERE c.user1_id = ? OR c.user2_id = ?
            ORDER BY c.updated_at DESC
        `).all(userId, userId, userId, userId)
        res.json(convos.map(c => ({ ...c, has_support: !!c.has_support })))
    } catch (error) {
        console.error('Get conversations error:', error)
        res.status(500).json({ error: 'Failed to fetch conversations' })
    }
})

// Messages in one conversation (participants only)
router.get('/:id', authenticate, (req, res) => {
    try {
        const convo = db.prepare('SELECT * FROM conversations WHERE id = ? AND (user1_id = ? OR user2_id = ?)').get(req.params.id, req.user.id, req.user.id)
        if (!convo) return res.status(404).json({ error: 'Conversation not found' })

        const messages = db.prepare(`
            SELECT m.id, m.conversation_id, m.sender_id, m.text, m.is_read, m.created_at, m.sender_role,
                   CASE WHEN m.sender_role = 'support' THEN 'Rentaleze Support' WHEN m.sender_role = 'system' THEN 'Rentaleze' ELSE u.first_name END AS sender_name,
                   CASE WHEN m.sender_role = 'support' THEN u.first_name END AS support_agent,
                   CASE WHEN m.sender_role IN ('support', 'system') THEN NULL ELSE u.avatar END AS sender_avatar
            FROM messages m
            JOIN users u ON m.sender_id = u.id
            WHERE m.conversation_id = ?
            ORDER BY m.created_at ASC, m.rowid ASC
        `).all(req.params.id)

        db.prepare('UPDATE messages SET is_read = 1 WHERE conversation_id = ? AND sender_id != ? AND is_read = 0').run(req.params.id, req.user.id)
        res.json({ conversation: convo, messages })
    } catch (error) {
        console.error('Get messages error:', error)
        res.status(500).json({ error: 'Failed to fetch messages' })
    }
})

// Reply in an existing conversation (participants only)
router.post('/:id', authenticate, (req, res) => {
    try {
        const text = cleanText(req.body?.text)
        if (!text) return res.status(400).json({ error: 'Write a message first.' })
        if (text.length > MAX_MESSAGE) return res.status(400).json({ error: `Messages must be under ${MAX_MESSAGE} characters.` })
        const convo = db.prepare('SELECT id FROM conversations WHERE id = ? AND (user1_id = ? OR user2_id = ?)').get(req.params.id, req.user.id, req.user.id)
        if (!convo) return res.status(404).json({ error: 'Conversation not found' })
        const messageId = addMessage(convo.id, req.user.id, text)
        res.status(201).json({ conversationId: convo.id, messageId })
    } catch (error) {
        console.error('Reply error:', error)
        res.status(500).json({ error: 'Failed to send message' })
    }
})

// Start (or continue) a conversation about a listing
router.post('/', authenticate, (req, res) => {
    try {
        const { listingId, recipientId } = req.body || {}
        const text = cleanText(req.body?.text)
        const senderId = req.user.id
        if (!listingId || !recipientId || !text) return res.status(400).json({ error: 'Missing fields' })
        if (text.length > MAX_MESSAGE) return res.status(400).json({ error: `Messages must be under ${MAX_MESSAGE} characters.` })
        if (recipientId === senderId) return res.status(400).json({ error: "You can't message yourself." })

        // Only about a real listing, and only between its owner and someone else
        const listing = db.prepare('SELECT id, owner_id FROM listings WHERE id = ?').get(listingId)
        if (!listing) return res.status(404).json({ error: 'Listing not found' })
        if (listing.owner_id !== senderId && listing.owner_id !== recipientId) return res.status(400).json({ error: 'Messages go to the item’s owner.' })
        if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(recipientId)) return res.status(404).json({ error: 'Person not found' })

        let convoId = db.prepare(`
            SELECT id FROM conversations
            WHERE listing_id = ? AND ((user1_id = ? AND user2_id = ?) OR (user1_id = ? AND user2_id = ?))
        `).get(listingId, senderId, recipientId, recipientId, senderId)?.id

        if (!convoId) {
            convoId = uuidv4()
            db.prepare('INSERT INTO conversations (id, listing_id, user1_id, user2_id, last_message) VALUES (?, ?, ?, ?, ?)')
                .run(convoId, listingId, senderId, recipientId, text.slice(0, 500))
        }
        const messageId = addMessage(convoId, senderId, text)
        res.status(201).json({ conversationId: convoId, messageId })
    } catch (error) {
        console.error('Send message error:', error)
        res.status(500).json({ error: 'Failed to send message' })
    }
})

export default router
