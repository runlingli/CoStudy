// Topics, chapters and rooms: pick a chapter, meet someone now or at a booked time,
// read the chapter together, pick a scene, then play the duel.
import express from 'express'
import { db } from './db.js'
import { auth, now } from './lib.js'
import { loadPresets, importPreset } from './presets.js'
import { areFriends, befriend, isBlocked } from './people.js'
import { touchStudy } from './study.js'
import { letter, mailTime, oneLine, sendMail, siteUrl } from './mail.js'
import { isWatching, tellWatchers } from './watch.js'

export const roomsRouter = express.Router()

export const FIELDS = [
  ['cs', 'Computer Science'],
  ['math', 'Math'],
  ['sci', 'Science'],
  ['lang', 'Languages'],
  ['music', 'Music'],
  ['art', 'Art'],
  ['hist', 'History'],
  ['biz', 'Business'],
]
export const SCENES = ['Arcane Hall', 'Sword Field', 'Cockpit', 'Old Scroll', 'Observatory']

const MIN = 60 * 1000
const SEEN_MS = 15 * 1000 // a host who polled within this window counts as present
const NO_SHOW_MS = 10 * MIN // a booked partner this late counts as a no-show
const LOW_SCORE = 60

const topics = () => loadPresets().map((p) => ({ ...p, field: p.field || 'cs' }))
export const topicById = (id) => topics().find((t) => t.id === id)
const ts = (s) => (s ? new Date(s).getTime() : 0)
const user = (id) =>
  id ? db.prepare('SELECT id,username,reliability FROM users WHERE id=?').get(id) : null

function freshCode() {
  for (;;) {
    const code = String(Math.floor(1000 + Math.random() * 9000))
    const used = db.prepare("SELECT 1 FROM rooms WHERE code=? AND stage!='closed'").get(code)
    if (!used) return code
  }
}

// Change a user's reliability once per room and reason, kept between 0 and 100
export function adjustReliability(userId, roomId, delta, reason) {
  const r = db
    .prepare(
      'INSERT OR IGNORE INTO reliability_log(user_id,room_id,delta,reason,created_at) VALUES(?,?,?,?,?)',
    )
    .run(userId, roomId, delta, reason, now())
  if (!r.changes) return
  db.prepare(
    'UPDATE users SET reliability = MAX(0, MIN(100, reliability + ?)) WHERE id=?',
  ).run(delta, userId)
}

// Rooms the user still has ahead of them (not closed, not finished)
function activeRooms(userId) {
  return db
    .prepare(
      "SELECT * FROM rooms WHERE (host_id=? OR guest_id=?) AND stage NOT IN ('closed') ORDER BY id DESC",
    )
    .all(userId, userId)
}

// Rooms hosted by someone you blocked, or who blocked you, stay out of sight (binds the user twice)
const NOT_BLOCKED =
  'NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.user_id=? AND b.other_id=host_id) OR (b.user_id=host_id AND b.other_id=?))'

function liveRoom(topicId, chapter, excludeUser) {
  const since = new Date(Date.now() - SEEN_MS).toISOString()
  return db
    .prepare(
      `SELECT * FROM rooms WHERE topic_id=? AND chapter=? AND starts_at IS NULL AND guest_id IS NULL AND friend=0 AND stage='lobby' AND host_here>=? AND host_id!=? AND ${NOT_BLOCKED} ORDER BY id LIMIT 1`,
    )
    .get(topicId, chapter, since, excludeUser || 0, excludeUser || 0, excludeUser || 0)
}

function bookedRooms(topicId, chapter, fromMs, toMs, excludeUser) {
  return db
    .prepare(
      `SELECT * FROM rooms WHERE topic_id=? AND chapter=? AND starts_at IS NOT NULL AND guest_id IS NULL AND friend=0 AND stage='lobby' AND starts_at>=? AND starts_at<? AND host_id!=? AND ${NOT_BLOCKED} ORDER BY starts_at`,
    )
    .all(
      topicId,
      chapter,
      new Date(fromMs).toISOString(),
      new Date(toMs).toISOString(),
      excludeUser || 0,
      excludeUser || 0,
      excludeUser || 0,
    )
}

// Pair the two people: a room pairing gets its own copy of the topic, every round open.
// `met` is true when the app brought them together, not a link, a number or a plan.
function pair(room, met = false) {
  const r = db
    .prepare(
      "INSERT INTO partnerships(user_a,user_b,invite_code,status,kind,created_at) VALUES(?,?,NULL,'active','room',?)",
    )
    .run(room.host_id, room.guest_id, now())
  const pid = Number(r.lastInsertRowid)
  importPreset(room.topic_id, pid, room.host_id)
  db.prepare("UPDATE progress SET state='available' WHERE partnership_id=?").run(pid)
  const strangers = met && !areFriends(room.host_id, room.guest_id)
  db.prepare('UPDATE rooms SET partnership_id=?, strangers=? WHERE id=?').run(pid, strangers ? 1 : 0, room.id)
}

// Book a room for two people who agreed on a time in a plan
export function bookFor(plan, hostId, guestId, startsAt) {
  const r = db
    .prepare(
      'INSERT INTO rooms(code,topic_id,chapter,starts_at,host_id,guest_id,plan_id,created_at) VALUES(?,?,?,?,?,?,?,?)',
    )
    .run(freshCode(), plan.topic_id, plan.chapter, startsAt, hostId, guestId, plan.id, now())
  const id = Number(r.lastInsertRowid)
  pair(db.prepare('SELECT * FROM rooms WHERE id=?').get(id))
  return id
}

// A room from a study hour; without a guest it stays open for others to join
export function hourRoom(topicId, chapter, startsAt, hostId, guestId) {
  const r = db
    .prepare('INSERT INTO rooms(code,topic_id,chapter,starts_at,host_id,guest_id,hour,created_at) VALUES(?,?,?,?,?,?,1,?)')
    .run(freshCode(), topicId, chapter, startsAt, hostId, guestId, now())
  if (guestId) pair(reload(r.lastInsertRowid), true)
}

// The piece (round) of the room's chapter, in the room's own pairing
function pieceFor(room) {
  const m = db
    .prepare('SELECT id FROM materials WHERE partnership_id=? ORDER BY id LIMIT 1')
    .get(room.partnership_id)
  if (!m) return null
  const ch = db
    .prepare('SELECT id FROM chunks WHERE material_id=? ORDER BY seq LIMIT 1 OFFSET ?')
    .get(m.id, room.chapter)
  if (!ch) return null
  return db
    .prepare('SELECT * FROM pieces WHERE chunk_id=? ORDER BY seq LIMIT 1 OFFSET ?')
    .get(ch.id, room.round)
}

function roundsIn(topic, chapter) {
  return topic.chunks[chapter]?.pieces.length || 1
}

// Settle what time alone decides: no-shows and abandoned live rooms
function settle(room) {
  if (room.stage !== 'lobby') return room
  const t = Date.now()
  if (room.starts_at && room.guest_id && t > ts(room.starts_at) + NO_SHOW_MS) {
    const hostIn = !!room.host_here
    const guestIn = !!room.guest_here
    if (!hostIn || !guestIn) {
      if (!hostIn) adjustReliability(room.host_id, room.id, -20, 'No-show')
      if (!guestIn) adjustReliability(room.guest_id, room.id, -20, 'No-show')
      db.prepare("UPDATE rooms SET stage='closed', closed_reason='late' WHERE id=?").run(room.id)
      return db.prepare('SELECT * FROM rooms WHERE id=?').get(room.id)
    }
  }
  if (room.starts_at && !room.guest_id && t > ts(room.starts_at) + 30 * MIN) {
    db.prepare("UPDATE rooms SET stage='closed', closed_reason='empty' WHERE id=?").run(room.id)
    return db.prepare('SELECT * FROM rooms WHERE id=?').get(room.id)
  }
  return room
}

function lateDelta(room, atMs) {
  const late = atMs - ts(room.starts_at)
  if (late <= 0) return null
  if (late <= 5 * MIN) return [-2, 'Up to 5 minutes late']
  return [-5, '5 to 10 minutes late']
}

// What this user sees in the room right now
function view(room, userId) {
  room = settle(room)
  const topic = topicById(room.topic_id)
  const host = room.host_id === userId
  const peerId = host ? room.guest_id : room.host_id
  const peer = user(peerId)
  const meHere = host ? room.host_here : room.guest_here
  const peerHere = host ? room.guest_here : room.host_here
  const t = Date.now()
  const rounds = roundsIn(topic, room.chapter)
  const ahead = room.round + 1 < rounds || room.chapter + 1 < topic.chunks.length
  const result = parse(room.result, null)
  // One stranger passed and the other did not; it stays that way after either of them leaves
  const gone = room.stage === 'closed'
  const solo = !!result?.solo && (room.stage === 'solo' || (gone && room.closed_reason === 'stopped'))
  let k
  if (solo) k = !gone && (host ? room.host_keep : room.guest_keep) ? 'keep' : 'solo'
  else if (gone)
    k = room.closed_reason === 'late' ? 'late' : room.closed_reason === 'stopped' && peer && ahead ? 'bye' : 'closed'
  else if (room.stage === 'lobby') {
    if (room.starts_at && t < ts(room.starts_at) - 10 * MIN && !meHere) k = 'booked'
    else if (room.starts_at && !meHere) k = 'soon'
    else if (peer && peerHere && meHere) k = 'both'
    else if (!room.starts_at && !peer && t - ts(room.created_at) > 3 * MIN)
      k = 'none'
    else k = 'wait'
  } else if (room.stage === 'done') {
    const mine = host ? room.host_keep : room.guest_keep
    k = mine ? 'keep' : 'done'
  } else if (room.stage === 'duel' && (host ? room.host_end : room.guest_end)) {
    k = 'keep' // finished the duel, the partner is still playing
  } else k = room.stage // read | pick | duel

  const out = {
    id: room.id,
    code: room.code,
    k,
    host,
    peer: peer ? { id: peer.id, name: peer.username, reliability: peer.reliability } : null,
    topic: { id: topic.id, title: topic.title, field: topic.field, chapters: topic.chunks.length },
    chapter: room.chapter,
    chapterTitle: topic.chunks[room.chapter]?.title || '',
    nextTitle: topic.chunks[room.chapter + 1]?.title || null,
    round: room.round,
    rounds,
    startsAt: room.starts_at,
    createdAt: room.created_at,
    waited: Math.max(0, Math.floor((t - ts(room.starts_at || room.created_at)) / 1000)),
    sessionId: room.session_id,
    friend: !!room.friend,
    watching: k === 'none' && isWatching(userId, room.topic_id, room.chapter),
  }
  if (k === 'read') {
    const pc = topic.chunks[room.chapter]?.pieces[room.round]
    out.reading = { title: pc?.title || out.chapterTitle, text: pc?.content_text || '' }
    out.meReady = !!(host ? room.host_ready : room.guest_ready)
    out.peerReady = !!(host ? room.guest_ready : room.host_ready)
  }
  if (k === 'pick' || k === 'duel') {
    out.scenes = SCENES
    out.myPick = host ? room.host_pick : room.guest_pick
    out.peerPick = host ? room.guest_pick : room.host_pick
    out.scene = room.scene
  }
  if (solo) {
    const n = host ? result.host : result.guest
    out.solo = { passed: n >= PASS, need: Math.max(0, PASS - n), gone }
  }
  if (k === 'done' || k === 'keep' || k === 'solo') {
    out.lastRound = room.round + 1 >= rounds
    out.lastChapter = out.lastRound && room.chapter + 1 >= topic.chunks.length
  }
  return out
}

function mine(req, res) {
  const room = db.prepare('SELECT * FROM rooms WHERE id=?').get(req.params.id)
  if (!room) {
    res.status(404).json({ error: 'Room not found' })
    return null
  }
  if (room.host_id !== req.userId && room.guest_id !== req.userId) {
    res.status(403).json({ error: 'Not your room' })
    return null
  }
  return room
}
const reload = (id) => db.prepare('SELECT * FROM rooms WHERE id=?').get(id)

// ============ Catalog ============
roomsRouter.get('/catalog', auth, (req, res) => {
  const all = topics()
  res.json({
    fields: FIELDS.map(([id, title]) => ({
      id,
      title,
      topics: all
        .filter((t) => t.field === id)
        .map((t) => ({ id: t.id, title: t.title, chapters: t.chunks.length })),
    })),
  })
})

roomsRouter.get('/topics/:id', auth, (req, res) => {
  const t = topicById(req.params.id)
  if (!t) return res.status(404).json({ error: 'Topic not found' })
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  const days = 5
  res.json({
    id: t.id,
    title: t.title,
    field: t.field,
    chapters: t.chunks.map((c, i) => {
      const live = liveRoom(t.id, i, req.userId)
      const lu = live && user(live.host_id)
      return {
        title: c.title,
        rounds: c.pieces.length,
        live: lu ? { room: live.id, name: lu.username, reliability: lu.reliability } : null,
        watching: isWatching(req.userId, t.id, i),
        booked: bookedRooms(t.id, i, Date.now(), start.getTime() + days * 24 * 60 * MIN, req.userId)
          .length,
      }
    }),
  })
})

// Booked rooms with an empty seat on one day (day 0 is today, local server time)
roomsRouter.get('/topics/:id/rooms', auth, (req, res) => {
  const t = topicById(req.params.id)
  if (!t) return res.status(404).json({ error: 'Topic not found' })
  const chapter = Number(req.query.chapter) || 0
  const day = Math.max(0, Math.min(6, Number(req.query.day) || 0))
  const from = new Date()
  from.setHours(0, 0, 0, 0)
  from.setDate(from.getDate() + day)
  const to = new Date(from)
  to.setDate(to.getDate() + 1)
  const list = bookedRooms(t.id, chapter, Math.max(from.getTime(), Date.now()), to.getTime(), req.userId)
  res.json({
    rooms: list.map((r) => {
      const h = user(r.host_id)
      return { id: r.id, startsAt: r.starts_at, name: h.username, reliability: h.reliability }
    }),
  })
})

// ============ My bookings ============
roomsRouter.get('/rooms/mine', auth, (req, res) => {
  const list = activeRooms(req.userId)
    .map((r) => settle(r))
    .filter((r) => r.stage !== 'closed')
  res.json({ rooms: list.map((r) => view(r, req.userId)) })
})

// ============ Create, take a seat, join by number ============
export function gate(req, res) {
  const u = db.prepare('SELECT adult,reliability FROM users WHERE id=?').get(req.userId)
  if (!u.adult) {
    if (req.body?.adult !== true) {
      res.status(400).json({ error: 'Please confirm you are 18 or older' })
      return false
    }
    db.prepare('UPDATE users SET adult=1 WHERE id=?').run(req.userId)
  }
  if (u.reliability < LOW_SCORE) {
    const upcoming = activeRooms(req.userId).some((r) => r.stage === 'lobby' && r.starts_at)
    if (upcoming || db.prepare('SELECT 1 FROM hour_seats WHERE user_id=?').get(req.userId)) {
      res.status(400).json({ error: 'Below 60 reliability you can hold one booking at a time' })
      return false
    }
  }
  return true
}

roomsRouter.post('/rooms', auth, (req, res) => {
  const t = topicById(req.body?.topic)
  const chapter = Number(req.body?.chapter)
  if (!t || !(chapter >= 0 && chapter < t.chunks.length))
    return res.status(400).json({ error: 'Pick a topic and chapter' })
  const at = req.body?.at ? new Date(req.body.at) : null
  if (at && (isNaN(at) || at.getTime() < Date.now() - MIN))
    return res.status(400).json({ error: 'Pick a time in the future' })
  if (!gate(req, res)) return
  const friend = req.body?.friend === true // a room to share by link, out of everyone else's sight
  // "Now": sit in someone's live room if there is one, otherwise open a new one
  if (!at && !friend) {
    const live = liveRoom(t.id, chapter, req.userId)
    if (live) {
      db.prepare('UPDATE rooms SET guest_id=?, guest_here=? WHERE id=?').run(req.userId, now(), live.id)
      pair(reload(live.id), true)
      return res.json({ id: live.id })
    }
  }
  const r = db
    .prepare(
      'INSERT INTO rooms(code,topic_id,chapter,starts_at,host_id,host_here,friend,created_at) VALUES(?,?,?,?,?,?,?,?)',
    )
    .run(freshCode(), t.id, chapter, at ? at.toISOString() : null, req.userId, at ? null : now(), friend ? 1 : 0, now())
  if (!at && !friend) tellWatchers(t, chapter, req.userId)
  res.json({ id: Number(r.lastInsertRowid) })
})

roomsRouter.post('/rooms/:id/take', auth, (req, res) => {
  const room = db.prepare('SELECT * FROM rooms WHERE id=?').get(req.params.id)
  if (!room || room.stage !== 'lobby' || (room.friend && room.host_id !== req.userId) || isBlocked(room.host_id, req.userId)) return res.status(404).json({ error: 'This room is gone' })
  if (room.host_id === req.userId) return res.json({ id: room.id })
  if (room.guest_id) return res.status(409).json({ error: 'Someone just took this seat' })
  if (!gate(req, res)) return
  db.prepare('UPDATE rooms SET guest_id=?, guest_here=? WHERE id=?').run(
    req.userId,
    room.starts_at ? null : now(),
    room.id,
  )
  pair(reload(room.id), true)
  res.json({ id: room.id })
})

roomsRouter.post('/rooms/join', auth, (req, res) => {
  const code = String(req.body?.code || '').replace(/\D/g, '')
  const room = db
    .prepare("SELECT * FROM rooms WHERE code=? AND stage!='closed' ORDER BY id DESC LIMIT 1")
    .get(code)
  if (!room || isBlocked(room.host_id, req.userId)) return res.status(404).json({ error: 'No room with that number' })
  if (room.host_id === req.userId || room.guest_id === req.userId) return res.json({ id: room.id })
  if (room.guest_id || room.stage !== 'lobby')
    return res.status(409).json({ error: 'That room is full' })
  if (!gate(req, res)) return
  db.prepare('UPDATE rooms SET guest_id=?, guest_here=? WHERE id=?').run(
    req.userId,
    room.starts_at ? null : now(),
    room.id,
  )
  pair(reload(room.id))
  res.json({ id: room.id })
})

// ============ Inside the room ============
roomsRouter.get('/rooms/:id', auth, (req, res) => {
  let room = mine(req, res)
  if (!room) return
  touchStudy(room, req.userId)
  // Heartbeat for a host waiting in a live room, so the room shows as "here now"
  if (room.stage === 'lobby' && !room.starts_at && room.host_id === req.userId)
    db.prepare('UPDATE rooms SET host_here=? WHERE id=?').run(now(), room.id)
  room = reload(room.id)
  res.json(view(room, req.userId))
})

roomsRouter.post('/rooms/:id/here', auth, (req, res) => {
  const room = mine(req, res)
  if (!room) return
  const host = room.host_id === req.userId
  const col = host ? 'host_here' : 'guest_here'
  if (!room[col]) {
    db.prepare(`UPDATE rooms SET ${col}=? WHERE id=?`).run(now(), room.id)
    if (room.starts_at) {
      const d = lateDelta(room, Date.now())
      if (d) adjustReliability(req.userId, room.id, d[0], d[1])
    }
  }
  res.json(view(reload(room.id), req.userId))
})

// Both here: read first if the round has reading, otherwise straight to scenes
roomsRouter.post('/rooms/:id/begin', auth, (req, res) => {
  const room = mine(req, res)
  if (!room) return
  if (room.stage === 'lobby' && room.host_here && room.guest_here) {
    const t = topicById(room.topic_id)
    const hasText = !!t.chunks[room.chapter]?.pieces[room.round]?.content_text
    db.prepare(
      'UPDATE rooms SET stage=?, host_ready=0, guest_ready=0, host_pick=NULL, guest_pick=NULL, scene=NULL WHERE id=?',
    ).run(hasText ? 'read' : 'pick', room.id)
  }
  res.json(view(reload(room.id), req.userId))
})

// Keep waiting in an empty live room: restart the 3 minute timer
roomsRouter.post('/rooms/:id/wait', auth, (req, res) => {
  const room = mine(req, res)
  if (!room) return
  if (room.stage === 'lobby' && !room.guest_id)
    db.prepare('UPDATE rooms SET created_at=?, host_here=? WHERE id=?').run(now(), now(), room.id)
  res.json(view(reload(room.id), req.userId))
})

roomsRouter.post('/rooms/:id/ready', auth, (req, res) => {
  const room = mine(req, res)
  if (!room) return
  if (room.stage === 'read') {
    const col = room.host_id === req.userId ? 'host_ready' : 'guest_ready'
    db.prepare(`UPDATE rooms SET ${col}=1 WHERE id=?`).run(room.id)
    const r = reload(room.id)
    if (r.host_ready && r.guest_ready) db.prepare("UPDATE rooms SET stage='pick' WHERE id=?").run(room.id)
  }
  res.json(view(reload(room.id), req.userId))
})

// Each picks a scene. Same pick: use it. Different: the server draws one of the two.
roomsRouter.post('/rooms/:id/pick', auth, (req, res) => {
  const room = mine(req, res)
  if (!room) return
  const i = Number(req.body?.scene)
  if (room.stage === 'pick' && i >= 0 && i < SCENES.length && room.scene === null) {
    const col = room.host_id === req.userId ? 'host_pick' : 'guest_pick'
    db.prepare(`UPDATE rooms SET ${col}=? WHERE id=? AND ${col} IS NULL`).run(i, room.id)
    const r = reload(room.id)
    if (r.host_pick !== null && r.guest_pick !== null) {
      const win = r.host_pick === r.guest_pick ? r.host_pick : Math.random() < 0.5 ? r.host_pick : r.guest_pick
      db.prepare('UPDATE rooms SET scene=? WHERE id=? AND scene IS NULL').run(win, room.id)
    }
  }
  res.json(view(reload(room.id), req.userId))
})

// Start the duel for this round: both sides open the duel page for this attempt
roomsRouter.post('/rooms/:id/duel', auth, (req, res) => {
  const room = mine(req, res)
  if (!room) return
  if (room.stage === 'pick' && room.scene !== null) {
    if (!pieceFor(room)) return res.status(500).json({ error: 'This chapter has no questions yet' })
    db.prepare(
      "UPDATE rooms SET stage='duel', host_end=NULL, guest_end=NULL WHERE id=? AND stage='pick'",
    ).run(room.id)
  }
  res.json(view(reload(room.id), req.userId))
})

// ============ The duel ============
const PASS = 7
const ROUND = 8
const attemptOf = (room) => `${room.chapter}.${room.round}.${room.duel_n}`
const parse = (s, d) => {
  try {
    return s ? JSON.parse(s) : d
  } catch {
    return d
  }
}

// A piece's text as sections: [title, [[text, marked], ...]]
function sections(title, text) {
  const out = []
  let cur = [title, []]
  for (const line of (text || '').split('\n')) {
    const h = line.match(/^##\s+(.*)/)
    if (h) {
      if (cur[1].length) out.push(cur)
      cur = [h[1].trim(), []]
      continue
    }
    if (!line.trim()) continue
    if (cur[1].length) cur[1].push([' ', 0])
    line.split(/(==[^=]+==)/).forEach((p) => {
      if (!p) return
      const m = p.match(/^==([^=]+)==$/)
      cur[1].push(m ? [m[1], 1] : [p, 0])
    })
  }
  if (cur[1].length) out.push(cur)
  return out.length ? out : [[title, [['', 0]]]]
}
const plain = (sec) => sec[1].map((x) => x[0]).join('')

// Eight questions for the round, in the duel's own format. Rounds with fewer
// questions take the rest of the chapter, then repeat with the options turned.
function duelRound(room) {
  const piece = pieceFor(room)
  const chunk = db.prepare('SELECT chunk_id FROM pieces WHERE id=?').get(piece.id)
  const pieces = db
    .prepare('SELECT * FROM pieces WHERE chunk_id=? ORDER BY seq')
    .all(chunk.chunk_id)
  pieces.sort((x, y) => (x.id === piece.id ? -1 : y.id === piece.id ? 1 : 0))
  const md = sections(piece.title, piece.content_text)
  const raw = []
  for (const p of pieces)
    for (const q of db.prepare('SELECT qjson FROM questions WHERE piece_id=? ORDER BY id').all(p.id))
      raw.push(parse(q.qjson, null))
  const pool = raw.filter((q) => q && Array.isArray(q.options) && q.options.length === 4)
  if (!pool.length) return null
  const qs = []
  for (let i = 0; qs.length < ROUND; i += 1) {
    const q = pool[i % pool.length]
    const turn = Math.floor(i / pool.length)
    const o = q.options.map((_, k) => q.options[(k + turn) % 4])
    const a = (q.answer - turn + 4 * 4) % 4
    const g = Number.isInteger(q.g) && q.g < md.length ? q.g : i % md.length
    const hasN = q.followup && Array.isArray(q.followup.options) && q.followup.options.length === 4
    qs.push({
      g,
      q: q.stem,
      o,
      a,
      n: hasN ? q.followup.stem : q.stem,
      m: hasN ? q.followup.options : o.map((_, k) => o[(k + 1) % 4]),
      b: hasN ? q.followup.answer : (a + 3) % 4,
      w: q.explanation || '',
      h: q.hint || q.explanation || '',
      s: q.source || plain(md[g]),
      x: Array.isArray(q.leak) ? q.leak : [],
      y: q.sample_hint || '',
    })
  }
  return { md, qs }
}

function duelView(room, userId) {
  const host = room.host_id === userId
  const t = topicById(room.topic_id)
  const ch = t.chunks[room.chapter]
  const data = duelRound(room)
  const me = user(userId)
  const peer = user(host ? room.guest_id : room.host_id)
  const got = (s) => Object.fromEntries((parse(s, []) || []).map((x) => [x[0], x[1]]))
  return {
    id: room.id,
    attempt: attemptOf(room),
    side: host ? 0 : 1,
    stage: room.stage,
    scene: room.scene,
    topic: t.title,
    chapter: room.chapter + 1,
    chapterTitle: ch?.title || '',
    strangers: !!room.strangers,
    chapters: t.chunks.length,
    names: [me?.username || 'You', peer?.username || 'Partner'],
    fails: room.fails || 0,
    keep: {
      me: got(host ? room.host_got : room.guest_got),
      he: got(host ? room.guest_got : room.host_got),
    },
    md: data?.md || [],
    qs: data?.qs || [],
    ended: !!(host ? room.host_end : room.guest_end),
    result: room.stage === 'duel' ? null : parse(room.result, null),
  }
}

roomsRouter.get('/rooms/:id/play', auth, (req, res) => {
  const room = mine(req, res)
  if (!room) return
  res.json(duelView(room, req.userId))
})

// The partner's moves in this attempt
roomsRouter.get('/rooms/:id/moves', auth, (req, res) => {
  const room = mine(req, res)
  if (!room) return
  touchStudy(room, req.userId)
  const peer = room.host_id === req.userId ? room.guest_id : room.host_id
  const rows = db
    .prepare('SELECT k,v FROM duel_events WHERE room_id=? AND attempt=? AND user_id=?')
    .all(room.id, req.query.attempt || attemptOf(room), peer)
  const moves = Object.fromEntries(rows.map((r) => [r.k, parse(r.v, null)]))
  res.json({ stage: room.stage, attempt: attemptOf(room), moves })
})

roomsRouter.post('/rooms/:id/moves', auth, (req, res) => {
  const room = mine(req, res)
  if (!room) return
  const { attempt, k, v } = req.body || {}
  if (typeof k !== 'string' || !/^[a-z]+:\d+(:\d+)?$/.test(k) || attempt !== attemptOf(room))
    return res.status(400).json({ error: 'Bad move' })
  const val = JSON.stringify(v ?? null)
  if (val.length > 2000) return res.status(400).json({ error: 'Too long' })
  db.prepare(
    'INSERT OR IGNORE INTO duel_events(room_id,attempt,user_id,k,v,created_at) VALUES(?,?,?,?,?,?)',
  ).run(room.id, attempt, req.userId, k, val, now())
  res.json({ ok: true })
})

// One side finished the round. got: { question index: 1 own | 2 rescued }
roomsRouter.post('/rooms/:id/end', auth, (req, res) => {
  const room = mine(req, res)
  if (!room) return
  const { attempt, got, score } = req.body || {}
  if (room.stage !== 'duel' || attempt !== attemptOf(room)) return res.json(duelView(room, req.userId))
  const host = room.host_id === req.userId
  if (Number.isFinite(score) && score >= 0 && score < 100000)
    db.prepare(
      'INSERT OR REPLACE INTO duel_events(room_id,attempt,user_id,k,v,created_at) VALUES(?,?,?,?,?,?)',
    ).run(room.id, attempt, req.userId, 'score:0', JSON.stringify(Math.round(score)), now())
  const list = Object.entries(got || {})
    .map(([i, x]) => [Number(i), x === 2 ? 2 : 1])
    .filter(([i]) => Number.isInteger(i) && i >= 0 && i < ROUND)
  db.prepare(`UPDATE rooms SET ${host ? 'host_end' : 'guest_end'}=? WHERE id=?`).run(
    JSON.stringify(list),
    room.id,
  )
  adjustReliability(req.userId, room.id, 1, `Finish on time ${room.chapter}.${room.round}`)
  db.exec('BEGIN IMMEDIATE')
  try {
    const r = reload(room.id)
    if (r.stage === 'duel' && r.host_end && r.guest_end) {
      const a = parse(r.host_end, []), b = parse(r.guest_end, [])
      const pass = a.length >= PASS && b.length >= PASS
      const fails = pass ? 0 : (r.fails || 0) + 1
      // Friends pass together and part after two tries; strangers each go at their own pace
      const solo = !!r.strangers && !pass && (a.length >= PASS || b.length >= PASS)
      const apart = !r.strangers && !pass && fails >= 2
      const result = JSON.stringify({ pass, apart, solo, host: a.length, guest: b.length })
      logRound(r, a, b, pass, solo)
      if (pass) {
        db.prepare(
          "UPDATE rooms SET stage='done', fails=0, host_got=NULL, guest_got=NULL, result=?, host_keep=0, guest_keep=0 WHERE id=?",
        ).run(result, r.id)
        if (r.partnership_id) {
          const p = pieceFor(r)
          if (p)
            db.prepare(
              "INSERT INTO progress(partnership_id,piece_id,state,updated_at) VALUES(?,?,'done',?) ON CONFLICT(partnership_id,piece_id) DO UPDATE SET state='done', updated_at=excluded.updated_at",
            ).run(r.partnership_id, p.id, now())
        }
      } else if (apart) {
        db.prepare(
          "UPDATE rooms SET stage='closed', closed_reason='apart', fails=?, result=? WHERE id=?",
        ).run(fails, result, r.id)
      } else {
        // Keep what each side mastered for the next try
        db.prepare('UPDATE rooms SET fails=?, result=?, host_got=?, guest_got=? WHERE id=?').run(
          fails, result, r.host_end, r.guest_end, r.id,
        )
        if (solo) db.prepare("UPDATE rooms SET stage='solo', host_keep=0, guest_keep=0 WHERE id=?").run(r.id)
        else playAgain(r.id)
      }
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  res.json(duelView(reload(room.id), req.userId))
})

// The same round once more, back at the scenes
function playAgain(id) {
  db.prepare(
    "UPDATE rooms SET stage='pick', duel_n=duel_n+1, host_keep=0, guest_keep=0, host_ready=0, guest_ready=0, host_pick=NULL, guest_pick=NULL, scene=NULL WHERE id=?",
  ).run(id)
}

// Saves a finished attempt for History, with the questions as they were played
function logRound(r, a, b, pass, solo) {
  const sc = (uid) => {
    const e = db.prepare("SELECT v FROM duel_events WHERE room_id=? AND attempt=? AND user_id=? AND k='score:0'").get(r.id, attemptOf(r), uid)
    return e ? parse(e.v, null) : null
  }
  const qs = (duelRound(r)?.qs || []).map((q) => [q.q, q.o[q.a], q.w])
  db.prepare(
    'INSERT OR IGNORE INTO round_log(room_id,attempt,topic_id,chapter,host_id,guest_id,host_got,guest_got,host_score,guest_score,pass,solo,qs,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(r.id, attemptOf(r), r.topic_id, r.chapter, r.host_id, r.guest_id, JSON.stringify(a), JSON.stringify(b), sc(r.host_id), sc(r.guest_id), pass ? 1 : 0, solo ? 1 : 0, JSON.stringify(qs), now())
  befriend(r.host_id, r.guest_id)
}

// ============ History ============
const qkey = (stem) => stem.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 200)

// Every finished round of mine, newest first, from my side: 8 cells (0 missed, 1 own, 2 rescued)
roomsRouter.get('/history', auth, (req, res) => {
  const rows = db.prepare('SELECT * FROM round_log WHERE host_id=? OR guest_id=? ORDER BY created_at DESC, id DESC LIMIT 500').all(req.userId, req.userId)
  const names = {}
  const name = (id) => id == null ? 'Guest' : (names[id] ??= db.prepare('SELECT username FROM users WHERE id=?').get(id)?.username || 'Guest')
  const done = new Set(db.prepare('SELECT qkey FROM missed_done WHERE user_id=?').all(req.userId).map((x) => x.qkey))
  const missed = new Map()
  const rounds = rows.map((r) => {
    const host = r.host_id === req.userId
    const t = topicById(r.topic_id)
    const mine = Object.fromEntries(parse(host ? r.host_got : r.guest_got, []))
    const cells = Array.from({ length: ROUND }, (_, i) => mine[i] || 0)
    const qs = parse(r.qs, [])
    const at = { topicId: r.topic_id, c: r.chapter, nextTitle: t?.chunks[r.chapter + 1]?.title || null }
    const where = [t?.title || r.topic_id, t?.chunks?.[r.chapter]?.title || `Chapter ${r.chapter + 1}`]
    cells.forEach((c, i) => {
      if (c || !qs[i]) return
      const k = qkey(qs[i][0])
      if (done.has(k)) return
      const m = missed.get(k)
      if (m) m.times += 1
      else missed.set(k, { key: k, topic: where[0], chapter: where[1], q: qs[i][0], a: qs[i][1], why: qs[i][2], times: 1 })
    })
    const me = host ? r.host_score : r.guest_score, he = host ? r.guest_score : r.host_score
    return {
      id: r.id, room: r.room_id, ...at, topic: where[0], chapter: where[1],
      peer: name(host ? r.guest_id : r.host_id), peerId: host ? r.guest_id : r.host_id, cells, me, he,
      pass: !!r.pass || (!!r.solo && cells.filter(Boolean).length >= PASS), // mine, when strangers part
      win: me != null && he != null ? (me > he ? 1 : me < he ? -1 : 0) : null,
      at: r.created_at,
    }
  })
  res.json({ rounds, missed: [...missed.values()] })
})

// I know this one now: it leaves the Missed list
roomsRouter.post('/history/got', auth, (req, res) => {
  const k = typeof req.body?.key === 'string' ? req.body.key.slice(0, 200) : ''
  if (!k) return res.status(400).json({ error: 'Bad key' })
  db.prepare('INSERT OR IGNORE INTO missed_done(user_id,qkey) VALUES(?,?)').run(req.userId, k)
  res.json({ ok: true })
})

// After a round: both press Keep going to move to the next round or chapter,
// or Try again together when only one stranger passed
roomsRouter.post('/rooms/:id/keep', auth, (req, res) => {
  const room = mine(req, res)
  if (!room) return
  if (room.stage === 'done' || room.stage === 'solo') {
    const col = room.host_id === req.userId ? 'host_keep' : 'guest_keep'
    db.prepare(`UPDATE rooms SET ${col}=1 WHERE id=?`).run(room.id)
    const r = reload(room.id)
    if (r.host_keep && r.guest_keep && r.stage === 'solo') playAgain(r.id)
    else if (r.host_keep && r.guest_keep) {
      const t = topicById(r.topic_id)
      const more = r.round + 1 < roundsIn(t, r.chapter)
      const chapter = more ? r.chapter : r.chapter + 1
      const round = more ? r.round + 1 : 0
      if (chapter >= t.chunks.length) {
        db.prepare("UPDATE rooms SET stage='closed', closed_reason='finished' WHERE id=?").run(r.id)
      } else {
        const hasText = !!t.chunks[chapter]?.pieces[round]?.content_text
        db.prepare(
          'UPDATE rooms SET chapter=?, round=?, stage=?, host_keep=0, guest_keep=0, host_ready=0, guest_ready=0, host_pick=NULL, guest_pick=NULL, scene=NULL, session_id=NULL WHERE id=?',
        ).run(chapter, round, hasText ? 'read' : 'pick', r.id)
      }
    }
  }
  res.json(view(reload(room.id), req.userId))
})

// Leave or cancel. Cancelling a booked, paired room in its last hour costs reliability, unless it is free.
function leaveRoom(room, userId, free = false) {
  const host = room.host_id === userId
  const close = (why) => db.prepare("UPDATE rooms SET stage='closed', closed_reason=? WHERE id=?").run(why, room.id)
  if (room.stage === 'lobby') {
    if (!free && room.starts_at && room.guest_id && ts(room.starts_at) - Date.now() < 60 * MIN)
      adjustReliability(userId, room.id, -10, 'Cancel in the last hour')
    // A guest steps out and the host keeps the room, except a planned room, which is for these two only
    if (!host && !room.plan_id)
      return void db.prepare('UPDATE rooms SET guest_id=NULL, guest_here=NULL, partnership_id=NULL WHERE id=?').run(room.id)
    close('left')
    const to = room.starts_at && db.prepare('SELECT email,tz FROM users WHERE id=?').get(host ? room.guest_id : room.host_id)
    if (to?.email) {
      const title = `${oneLine(user(userId).username)} cancelled`
      const lines = [mailTime(room.starts_at, to.tz), `${topicById(room.topic_id).title}, chapter ${room.chapter + 1}`]
      sendMail({
        to: to.email,
        subject: title,
        text: lines.join('\n'),
        html: letter({ title, lines, buttons: [['Find another time', `${siteUrl()}/t/${room.topic_id}?c=${room.chapter}`]] }),
      }).catch((e) => console.error('[mail]', e.message))
    }
  } else if (['read', 'pick', 'duel'].includes(room.stage)) {
    if (!free) adjustReliability(userId, room.id, -10, 'Leave halfway')
    close('left')
  } else {
    close('stopped')
  }
}
export const leaveAll = (userId) => activeRooms(userId).forEach((r) => leaveRoom(r, userId, true))

roomsRouter.post('/rooms/:id/leave', auth, (req, res) => {
  const room = mine(req, res)
  if (!room) return
  if (room.stage !== 'closed') leaveRoom(room, req.userId)
  res.json({ ok: true })
})

roomsRouter.get('/reliability', auth, (req, res) => {
  const u = db.prepare('SELECT reliability FROM users WHERE id=?').get(req.userId)
  res.json({ score: u.reliability })
})
