// Study hour: every day at 8 PM, one per topic. People save a seat for a chapter, and ten minutes
// before it starts they are paired, same chapter first, then the nearest one.
import express from 'express'
import { db } from './db.js'
import { auth, now } from './lib.js'
import { validZone } from './mail.js'
import { isBlocked } from './people.js'
import { gate, hourRoom, topicById } from './rooms.js'

export const hourRouter = express.Router()

const MIN = 60 * 1000
const PAIR_MS = 10 * MIN
const FAR_MS = 7 * 24 * 60 * MIN

// 8 PM sharp where this person is
function isEight(ms, tz) {
  const s = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: validZone(tz) ? tz : 'UTC' }).format(ms)
  return s === '20:00' && ms % MIN === 0
}
function readAt(raw, userId) {
  const ms = typeof raw === 'string' ? Date.parse(raw) : NaN
  const tz = db.prepare('SELECT tz FROM users WHERE id=?').get(userId).tz
  const t = Date.now()
  return ms > t + PAIR_MS && ms < t + FAR_MS && isEight(ms, tz) ? new Date(ms).toISOString() : null
}
const going = (topicId, at) =>
  db.prepare('SELECT COUNT(*) AS n FROM hour_seats WHERE topic_id=? AND starts_at=?').get(topicId, at).n

// Seats I saved, for Home
hourRouter.get('/hours/mine', auth, (req, res) => {
  const rows = db
    .prepare('SELECT * FROM hour_seats WHERE user_id=? AND starts_at>=? ORDER BY starts_at')
    .all(req.userId, now())
  res.json({
    hours: rows.flatMap((r) => {
      const t = topicById(r.topic_id)
      if (!t?.chunks[r.chapter]) return []
      return [{
        at: r.starts_at, topic: { id: t.id, title: t.title }, chapter: r.chapter,
        chapterTitle: t.chunks[r.chapter].title, going: going(r.topic_id, r.starts_at),
      }]
    }),
  })
})

// One topic's study hour; at is null when it can no longer be joined
hourRouter.get('/hours/:topic', auth, (req, res) => {
  const at = readAt(req.query.at, req.userId)
  const mine = at && db.prepare('SELECT topic_id,chapter FROM hour_seats WHERE user_id=? AND starts_at=?').get(req.userId, at)
  res.json({
    at, going: at ? going(req.params.topic, at) : 0,
    mine: mine?.topic_id === req.params.topic ? mine.chapter : null, // the chapter I saved a seat for
  })
})

hourRouter.post('/hours', auth, (req, res) => {
  const topic = topicById(req.body?.topic)
  const chapter = Number(req.body?.chapter)
  if (!topic || !Number.isInteger(chapter) || !topic.chunks[chapter])
    return res.status(400).json({ error: 'Pick a topic and chapter' })
  const at = readAt(req.body?.at, req.userId)
  if (!at) return res.status(400).json({ error: 'This study hour is closed' })
  // Changing topic or chapter moves the seat, so it does not count as a second booking
  const had = db.prepare('SELECT 1 FROM hour_seats WHERE user_id=? AND starts_at=?').get(req.userId, at)
  if (!had && !gate(req, res)) return
  db.prepare(
    `INSERT INTO hour_seats(user_id,starts_at,topic_id,chapter,created_at) VALUES(?,?,?,?,?)
     ON CONFLICT(user_id,starts_at) DO UPDATE SET topic_id=excluded.topic_id, chapter=excluded.chapter`,
  ).run(req.userId, at, topic.id, chapter, now())
  res.json({ at, going: going(topic.id, at) })
})

hourRouter.post('/hours/cancel', auth, (req, res) => {
  db.prepare('DELETE FROM hour_seats WHERE user_id=? AND starts_at=?').run(req.userId, String(req.body?.at))
  res.json({ ok: true })
})

// Turn the seats of every hour about to start into rooms. Someone left over gets an open room.
export function pairHours(t = Date.now()) {
  const due = db
    .prepare('SELECT * FROM hour_seats WHERE starts_at<=? ORDER BY starts_at, topic_id, chapter, created_at')
    .all(new Date(t + PAIR_MS).toISOString())
  const groups = new Map()
  for (const s of due) {
    const k = `${s.starts_at} ${s.topic_id}`
    groups.set(k, [...(groups.get(k) || []), s])
  }
  const made = []
  const seat = (a, b) => {
    for (const s of b ? [a, b] : [a])
      db.prepare('DELETE FROM hour_seats WHERE user_id=? AND starts_at=?').run(s.user_id, s.starts_at)
    // Missed while the server was down, or the topic is gone
    if (Date.parse(a.starts_at) < t - 5 * MIN || !topicById(a.topic_id)?.chunks[a.chapter]) return
    hourRoom(a.topic_id, a.chapter, a.starts_at, a.user_id, b?.user_id ?? null)
    made.push([a.user_id, b?.user_id ?? null])
  }
  for (const all of groups.values()) {
    let rest = all
    for (const same of [true, false]) {
      const left = []
      while (rest.length) {
        const [a, ...others] = rest
        // Sorted by chapter, so the first match is the nearest and a has the earlier chapter
        const b = others.find((x) => (!same || x.chapter === a.chapter) && !isBlocked(a.user_id, x.user_id))
        if (b) seat(a, b)
        else left.push(a)
        rest = others.filter((x) => x !== b)
      }
      rest = left
    }
    rest.forEach((s) => seat(s))
  }
  return made
}
