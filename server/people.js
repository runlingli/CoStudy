// People you study with: the friend list, deleting a friend, blocking and reporting
import express from 'express'
import { db } from './db.js'
import { auth, now } from './lib.js'
import { oneLine, sendMail } from './mail.js'

export const peopleRouter = express.Router()

export const REASONS = ['Offensive name', 'Rude or useless hints', 'Left on purpose', 'Something else']
const MAX_REPORTS_PER_DAY = 10

// True when either one blocked the other
export function isBlocked(a, b) {
  if (!a || !b) return false
  return !!db
    .prepare('SELECT 1 FROM blocks WHERE (user_id=? AND other_id=?) OR (user_id=? AND other_id=?)')
    .get(a, b, b, a)
}

export function areFriends(a, b) {
  return !!db.prepare('SELECT 1 FROM friends WHERE user_id=? AND other_id=?').get(a, b)
}

export function befriend(a, b) {
  if (!a || !b || a === b || isBlocked(a, b)) return
  const ins = db.prepare('INSERT OR IGNORE INTO friends(user_id,other_id,created_at) VALUES(?,?,?)')
  ins.run(a, b, now())
  ins.run(b, a, now())
}

// Only people you actually met can be blocked or reported
function met(a, b) {
  return (
    areFriends(a, b) ||
    !!db
      .prepare('SELECT 1 FROM partnerships WHERE (user_a=? AND user_b=?) OR (user_a=? AND user_b=?)')
      .get(a, b, b, a) ||
    !!db
      .prepare('SELECT 1 FROM plans WHERE (from_id=? AND to_id=?) OR (from_id=? AND to_id=?)')
      .get(a, b, b, a)
  )
}

function endPlans(a, b) {
  db.prepare(
    "UPDATE plans SET status='cancelled', updated_at=? WHERE status='open' AND ((from_id=? AND to_id=?) OR (from_id=? AND to_id=?))",
  ).run(now(), a, b, b, a)
}

function other(req, res) {
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id === req.userId || !met(req.userId, id)) {
    res.status(404).json({ error: 'Person not found' })
    return null
  }
  return id
}

// Blocking also closes the rooms the two share, at no cost to either score
function block(userId, id) {
  db.prepare('INSERT OR IGNORE INTO blocks(user_id,other_id,created_at) VALUES(?,?,?)').run(userId, id, now())
  endPlans(userId, id)
  db.prepare(
    "UPDATE rooms SET stage='closed', closed_reason='blocked' WHERE stage!='closed' AND ((host_id=? AND guest_id=?) OR (host_id=? AND guest_id=?))",
  ).run(userId, id, id, userId)
}

peopleRouter.get('/people', auth, (req, res) => {
  const people = db
    .prepare(
      `SELECT u.id, u.username AS name, u.reliability FROM friends f JOIN users u ON u.id=f.other_id
        WHERE f.user_id=? AND NOT EXISTS (
          SELECT 1 FROM blocks b WHERE (b.user_id=f.user_id AND b.other_id=f.other_id)
             OR (b.user_id=f.other_id AND b.other_id=f.user_id))
        ORDER BY f.created_at DESC`,
    )
    .all(req.userId)
  const blocked = db
    .prepare(
      'SELECT u.id, u.username AS name, u.reliability FROM blocks b JOIN users u ON u.id=b.other_id WHERE b.user_id=? ORDER BY b.created_at DESC',
    )
    .all(req.userId)
  res.json({ people, blocked, reasons: REASONS })
})

// Deleting a friend works both ways and ends open plans. Booked rooms stay until someone cancels them.
peopleRouter.post('/people/:id/remove', auth, (req, res) => {
  const id = other(req, res)
  if (!id) return
  db.prepare('DELETE FROM friends WHERE (user_id=? AND other_id=?) OR (user_id=? AND other_id=?)').run(
    req.userId, id, id, req.userId,
  )
  endPlans(req.userId, id)
  res.json({ ok: true })
})

peopleRouter.post('/people/:id/block', auth, (req, res) => {
  const id = other(req, res)
  if (!id) return
  block(req.userId, id)
  res.json({ ok: true })
})

peopleRouter.post('/people/:id/unblock', auth, (req, res) => {
  db.prepare('DELETE FROM blocks WHERE user_id=? AND other_id=?').run(req.userId, Number(req.params.id))
  res.json({ ok: true })
})

// A report also blocks. Reports are stored, and mailed to REPORT_TO when that is set. The other person is not told.
peopleRouter.post('/people/:id/report', auth, (req, res) => {
  const id = other(req, res)
  if (!id) return
  const reason = req.body?.reason
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 1000) : ''
  if (!REASONS.includes(reason)) return res.status(400).json({ error: 'Pick a reason' })
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM reports WHERE user_id=? AND created_at>=?').get(req.userId, since)
  if (n >= MAX_REPORTS_PER_DAY) return res.status(429).json({ error: 'Too many reports today' })
  const r = db
    .prepare('INSERT INTO reports(user_id,other_id,reason,note,created_at) VALUES(?,?,?,?,?)')
    .run(req.userId, id, reason, note, now())
  block(req.userId, id)
  if (process.env.REPORT_TO) {
    const name = (x) => oneLine(db.prepare('SELECT username FROM users WHERE id=?').get(x)?.username)
    sendMail({
      to: process.env.REPORT_TO,
      subject: `CoStudy report ${r.lastInsertRowid}: ${reason}`,
      text: `${name(req.userId)} (user ${req.userId}) reported ${name(id)} (user ${id}).\nReason: ${reason}\n\n${note}`,
    }).catch((e) => console.error('[mail]', e.message))
  }
  res.json({ ok: true })
})
