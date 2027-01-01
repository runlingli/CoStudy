// Deleting an account. The user row stays, emptied and renamed, because rounds belong to two people:
// the partner keeps theirs, under a name that no longer says who it was.
import express from 'express'
import { randomBytes } from 'node:crypto'
import { db } from './db.js'
import { auth, now } from './lib.js'
import { leaveAll } from './rooms.js'

export const accountRouter = express.Router()

accountRouter.post('/me/delete', auth, (req, res) => {
  const id = req.userId
  if (req.body?.confirm !== true) return res.status(400).json({ error: 'Please confirm' })
  leaveAll(id) // tells partners of booked rooms while the name is still there
  const { email } = db.prepare('SELECT email FROM users WHERE id=?').get(id)
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const t of ['tokens', 'study_log', 'hour_seats', 'watches', 'missed_done', 'room_mail', 'reliability_log', 'duel_events', 'session_presence'])
      db.prepare(`DELETE FROM ${t} WHERE user_id=?`).run(id)
    for (const t of ['friends', 'blocks']) db.prepare(`DELETE FROM ${t} WHERE user_id=? OR other_id=?`).run(id, id)
    db.prepare("UPDATE plans SET status='cancelled', updated_at=? WHERE status='open' AND (from_id=? OR to_id=?)").run(now(), id, id)
    if (email) db.prepare('DELETE FROM email_codes WHERE email=?').run(email)
    db.prepare("UPDATE users SET username=?, email=NULL, tz=NULL, pass_hash=?, salt=?, reliability=100, adult=0 WHERE id=?").run(
      `Deleted user ${randomBytes(4).toString('hex')}`, randomBytes(64).toString('hex'), randomBytes(16).toString('hex'), id,
    )
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  res.json({ ok: true })
})
