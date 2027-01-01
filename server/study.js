// Study time. Room and duel pages poll the server; while both people do, the time counts.
import express from 'express'
import { db } from './db.js'
import { auth } from './lib.js'
import { validZone } from './mail.js'
import { loadPresets } from './presets.js'

export const studyRouter = express.Router()

const GAP_MS = 90 * 1000 // background tabs may poll only once a minute
const WRITE_MS = 5 * 1000
const SESSION_GAP_MS = 30 * 60 * 1000
const DAY_MS = 24 * 3600 * 1000
const WEEKS = 8

// Called on every poll from inside a room
export function touchStudy(room, userId, t = Date.now()) {
  if (!room.guest_id || !['read', 'pick', 'duel'].includes(room.stage)) return
  const host = room.host_id === userId
  const seen = host ? room.host_seen : room.guest_seen
  if (seen && t - seen < WRITE_MS) return
  db.prepare(`UPDATE rooms SET ${host ? 'host_seen' : 'guest_seen'}=? WHERE id=?`).run(t, room.id)
  const peerSeen = host ? room.guest_seen : room.host_seen
  if (!peerSeen || t - peerSeen > GAP_MS) return
  const span = db
    .prepare('SELECT * FROM study_log WHERE user_id=? AND room_id=? ORDER BY id DESC LIMIT 1')
    .get(userId, room.id)
  if (span && t - span.last_at <= GAP_MS) {
    db.prepare('UPDATE study_log SET last_at=? WHERE id=?').run(t, span.id)
    if (span.chapter === room.chapter) return
  }
  db.prepare('INSERT INTO study_log(user_id,room_id,chapter,start_at,last_at) VALUES(?,?,?,?,?)').run(
    userId, room.id, room.chapter, t, t,
  )
}

// Calendar days as YYYY-MM-DD strings; moving between them is plain UTC arithmetic
const shift = (day, n) => new Date(Date.parse(day) + n * DAY_MS).toISOString().slice(0, 10)
const monday = (day) => shift(day, -((new Date(day).getUTCDay() + 6) % 7))

export function studyStats(userId, tz, t = Date.now()) {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
  const dayOf = (ms) => fmt.format(new Date(ms))
  const today = dayOf(t)
  const thisWeek = monday(today)
  const spans = db
    .prepare('SELECT * FROM study_log WHERE user_id=? AND last_at>=? AND last_at>start_at ORDER BY start_at, id')
    .all(userId, t - (WEEKS + 1) * 7 * DAY_MS)

  const perDay = new Map()
  const add = (day, ms) => perDay.set(day, (perDay.get(day) || 0) + ms)
  for (const s of spans) {
    let from = s.start_at
    // A span over midnight is split at the exact local midnight
    while (dayOf(from) !== dayOf(s.last_at)) {
      const day = dayOf(from)
      let lo = from, hi = s.last_at
      while (hi - lo > 1) {
        const mid = Math.floor((lo + hi) / 2)
        if (dayOf(mid) === day) lo = mid
        else hi = mid
      }
      add(day, hi - from)
      from = hi
    }
    add(dayOf(from), s.last_at - from)
  }

  const sec = (ms) => Math.round(ms / 1000)
  const days = Array.from({ length: 7 }, (_, i) => {
    const day = shift(today, i - 6)
    return { day, seconds: sec(perDay.get(day) || 0) }
  })
  const weeks = Array.from({ length: WEEKS }, (_, i) => {
    const start = shift(thisWeek, -7 * i)
    const ms = Array.from({ length: 7 }, (_, d) => perDay.get(shift(start, d)) || 0)
    return { start, seconds: sec(ms.reduce((a, b) => a + b, 0)), days: ms.map(sec) }
  })

  // One sitting in one room is a session, even with a short break in it
  const topics = new Map(loadPresets().map((p) => [p.id, p]))
  const open = new Map()
  const sessions = []
  for (const s of spans) {
    let x = open.get(s.room_id)
    if (!x || s.start_at - x.end > SESSION_GAP_MS) {
      const r = db.prepare('SELECT * FROM rooms WHERE id=?').get(s.room_id)
      const topic = topics.get(r?.topic_id)
      const peer = r && db.prepare('SELECT username FROM users WHERE id=?').get(r.host_id === userId ? r.guest_id : r.host_id)
      x = {
        room: s.room_id,
        topic: topic?.title || r?.topic_id || '',
        chapter: topic?.chunks[s.chapter]?.title || `Chapter ${s.chapter + 1}`,
        peer: peer?.username || 'Guest',
        start: s.start_at, end: s.last_at, ms: 0,
      }
      open.set(s.room_id, x)
      sessions.push(x)
    }
    x.ms += s.last_at - s.start_at
    x.end = s.last_at
  }
  return {
    today: days[6].seconds,
    week: weeks[0].seconds,
    days,
    weeks,
    sessions: sessions
      .sort((a, b) => b.start - a.start)
      .map(({ start, end, ms, ...x }) => ({
        ...x, start: new Date(start).toISOString(), end: new Date(end).toISOString(), seconds: sec(ms),
        from: dayOf(start), to: dayOf(end), // calendar days, two when it ran past midnight
      })),
  }
}

studyRouter.get('/study', auth, (req, res) => {
  const saved = db.prepare('SELECT tz FROM users WHERE id=?').get(req.userId)?.tz
  const tz = [req.query.tz, saved].find(validZone) || 'UTC'
  res.json(studyStats(req.userId, tz))
})
