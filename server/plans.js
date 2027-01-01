// Plans: ask someone to study a chapter with up to three times to choose from. They pick one,
// offer other times, or say no. Agreeing books a room for the two, and reminders.js mails both.
import express from 'express'
import { randomBytes } from 'node:crypto'
import { db } from './db.js'
import { auth, now } from './lib.js'
import { letter, mailTime, oneLine, sendMail, siteUrl } from './mail.js'
import { areFriends, befriend, isBlocked } from './people.js'
import { bookFor, gate, topicById } from './rooms.js'

export const plansRouter = express.Router()

const MAX_TIMES = 3
const MAX_OPEN = 20
const MAX_PER_PERSON_A_DAY = 5
const HOUR = 3600 * 1000
const FAR_MS = 60 * 24 * HOUR
const STALE_MS = 3 * 24 * HOUR // with every time in the past, a plan waits this long for a new one

const person = (id) => (id ? db.prepare('SELECT id,username,email,tz,reliability FROM users WHERE id=?').get(id) : null)
const reload = (id) => db.prepare('SELECT * FROM plans WHERE id=?').get(id)
const ahead = (plan) => JSON.parse(plan.times).filter((x) => Date.parse(x) > Date.now())
const alive = (plan) =>
  plan.status === 'open' &&
  !!topicById(plan.topic_id)?.chunks[plan.chapter] &&
  (ahead(plan).length > 0 || Date.now() - Date.parse(plan.updated_at) < STALE_MS)

function openPlans(userId) {
  return db
    .prepare("SELECT * FROM plans WHERE status='open' AND (from_id=? OR to_id=?) ORDER BY updated_at DESC")
    .all(userId, userId)
    .filter(alive)
}

// Clean, sorted future times, or null when the input is not usable
function readTimes(raw) {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_TIMES) return null
  const t = Date.now()
  const ms = [...new Set(raw.map((x) => (typeof x === 'string' ? Date.parse(x) : NaN)))].sort((a, b) => a - b)
  if (ms.some((x) => !(x > t && x < t + FAR_MS))) return null
  return ms.map((x) => new Date(x).toISOString())
}

const playedTogether = (a, b) =>
  !!db.prepare('SELECT 1 FROM round_log WHERE (host_id=? AND guest_id=?) OR (host_id=? AND guest_id=?)').get(a, b, b, a)

function view(plan, userId) {
  const topic = topicById(plan.topic_id)
  const mine = plan.from_id === userId
  const peer = person(mine ? plan.to_id : plan.from_id)
  return {
    id: plan.id,
    mine,
    peer: peer ? { id: peer.id, name: peer.username, reliability: peer.reliability } : null,
    topic: { id: topic.id, title: topic.title },
    chapter: plan.chapter,
    chapterTitle: topic.chunks[plan.chapter].title,
    times: ahead(plan),
    prev: plan.prev,
    again: !!peer && playedTogether(userId, peer.id),
    state: plan.status,
    linked: !!plan.to_id, // the seat has a name on it, so the two can block or report each other
    room: plan.room_id,
    startsAt: plan.room_id ? db.prepare('SELECT starts_at FROM rooms WHERE id=?').get(plan.room_id)?.starts_at : null,
    myTurn: plan.to_id ? plan.turn_id === userId : !mine,
    token: mine ? plan.token : null,
  }
}

// Mail never holds up or fails the request. build(to) returns { lines, title?, ...letter options }
function tell(toId, subject, build) {
  const to = person(toId)
  if (!to?.email) return
  const { lines, title = subject, ...rest } = build(to)
  const text = [...lines, '', ...(rest.buttons || []).map(([t, u]) => `${t}: ${u}`)].join('\n')
  sendMail({ to: to.email, subject, text, html: letter({ title, lines, ...rest }) }).catch((e) =>
    console.error('[mail]', e.message),
  )
}
const about = (plan) => {
  const t = topicById(plan.topic_id)
  return [t.title, `Chapter ${plan.chapter + 1}, ${t.chunks[plan.chapter].title}`]
}
// Each time is a button. It only opens the plan with that time picked: the answer itself is a tap on the page.
function mailAsk(plan, fromId, toId, again) {
  const name = oneLine(person(fromId).username)
  const url = `${siteUrl()}${plan.token ? `/plan/${plan.token}?` : `/?ask=${plan.id}&`}`
  tell(toId, again ? `${name} suggested another time` : `${name} wants to study with you`, (to) => ({
    art: 'ask',
    title: again ? `${name} suggested another time` : playedTogether(fromId, toId) ? `${name} wants to keep going` : `${name} wants to study with you`,
    lines: [...about(plan), 'Pick the time that works'],
    buttons: JSON.parse(plan.times).map((x) => [mailTime(x, to.tz), `${url}t=${encodeURIComponent(x)}`]),
    foot: ['No reply needed if you can’t.', `Block ${name}`, `${url}who=1`],
  }))
}

plansRouter.get('/plans', auth, (req, res) => {
  res.json({ plans: openPlans(req.userId).map((p) => view(p, req.userId)) })
})

// With `to`, ask a friend. Without it, get a link to send yourself.
plansRouter.post('/plans', auth, (req, res) => {
  const topic = topicById(req.body?.topic)
  const chapter = Number(req.body?.chapter)
  if (!topic || !Number.isInteger(chapter) || !topic.chunks[chapter])
    return res.status(400).json({ error: 'Pick a topic and chapter' })
  const times = readTimes(req.body?.times)
  if (!times) return res.status(400).json({ error: 'Pick one to three times in the future' })
  const to = req.body?.to == null ? null : Number(req.body.to)
  if (to !== null && (!areFriends(req.userId, to) || isBlocked(req.userId, to)))
    return res.status(404).json({ error: 'Person not found' })
  const open = openPlans(req.userId)
  if (to !== null && open.some((p) => p.from_id === to || p.to_id === to))
    return res.status(409).json({ error: 'You two already have an open invite' })
  if (open.length >= MAX_OPEN) return res.status(429).json({ error: 'Too many open invites' })
  if (to !== null) {
    const since = new Date(Date.now() - 24 * HOUR).toISOString()
    const { n } = db
      .prepare('SELECT COUNT(*) AS n FROM plans WHERE from_id=? AND to_id=? AND created_at>=?')
      .get(req.userId, to, since)
    if (n >= MAX_PER_PERSON_A_DAY) return res.status(429).json({ error: 'That’s enough invites for today' })
  }
  if (!gate(req, res)) return
  const token = to === null ? randomBytes(12).toString('base64url') : null
  const r = db
    .prepare(
      'INSERT INTO plans(from_id,to_id,token,topic_id,chapter,times,turn_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
    )
    .run(req.userId, to, token, topic.id, chapter, JSON.stringify(times), to, now(), now())
  const plan = reload(r.lastInsertRowid)
  if (to !== null) mailAsk(plan, req.userId, to, false)
  res.json(view(plan, req.userId))
})

// The plan behind a shared link, for whoever holds it
plansRouter.get('/plans/link/:token', auth, (req, res) => {
  const plan = db.prepare('SELECT * FROM plans WHERE token=?').get(req.params.token)
  const inIt = plan && (plan.to_id === req.userId || plan.from_id === req.userId)
  // Once agreed, the two still see it until their room is over
  const booked =
    plan?.status === 'agreed' &&
    !!db.prepare("SELECT 1 FROM rooms WHERE id=? AND stage!='closed'").get(plan.room_id)
  const ok = plan && (alive(plan) || booked) && !isBlocked(plan.from_id, inIt ? plan.to_id : req.userId)
  if (ok && plan.to_id && !inIt) return res.status(409).json({ error: 'This seat is taken' })
  if (!ok) return res.status(404).json({ error: 'This invite is gone' })
  res.json(view(plan, req.userId))
})

// An open plan this user may act on. A link belongs to the first person who answers it.
function answering(req, res) {
  const plan = reload(Number(req.params.id))
  const viaLink = plan && !plan.to_id && plan.from_id !== req.userId && !!plan.token && plan.token === req.body?.token
  const inIt = plan && (plan.from_id === req.userId || plan.to_id === req.userId)
  if (!plan || !alive(plan) || !(viaLink || inIt) || isBlocked(plan.from_id, viaLink ? req.userId : plan.to_id)) {
    res.status(404).json({ error: 'This invite is gone' })
    return null
  }
  if (!viaLink && plan.turn_id !== req.userId) {
    res.status(409).json({ error: 'Waiting for their answer' })
    return null
  }
  return plan
}
const peerOf = (plan, userId) => (plan.from_id === userId ? plan.to_id : plan.from_id)

plansRouter.post('/plans/:id/agree', auth, (req, res) => {
  const plan = answering(req, res)
  if (!plan) return
  const time = ahead(plan).find((x) => x === req.body?.time)
  if (!time) return res.status(400).json({ error: 'That time is no longer open' })
  if (!gate(req, res)) return
  const peer = peerOf(plan, req.userId)
  const roomId = bookFor(plan, plan.from_id, plan.to_id || req.userId, time)
  db.prepare("UPDATE plans SET status='agreed', to_id=COALESCE(to_id,?), turn_id=NULL, room_id=?, updated_at=? WHERE id=?").run(
    req.userId, roomId, now(), plan.id,
  )
  befriend(req.userId, peer)
  const name = oneLine(person(req.userId).username)
  tell(peer, `${name} said yes`, (to) => ({
    title: `${name} is coming`,
    lines: [mailTime(time, to.tz), ...about(plan), 'We’ll email you 10 minutes before.'],
    buttons: [['See your booking', `${siteUrl()}/`]],
  }))
  res.json({ room: roomId })
})

// None of these work: offer other times, and the turn goes back
plansRouter.post('/plans/:id/times', auth, (req, res) => {
  const plan = answering(req, res)
  if (!plan) return
  const times = readTimes(req.body?.times)
  if (!times) return res.status(400).json({ error: 'Pick one to three times in the future' })
  if (!gate(req, res)) return
  const peer = peerOf(plan, req.userId)
  const old = JSON.parse(plan.times)
  db.prepare('UPDATE plans SET prev=?, times=?, turn_id=?, to_id=COALESCE(to_id,?), updated_at=? WHERE id=?').run(
    old.length === 1 ? old[0] : null, JSON.stringify(times), peer, req.userId, now(), plan.id,
  )
  const next = reload(plan.id)
  mailAsk(next, req.userId, peer, true)
  res.json(view(next, req.userId))
})

// Say no, or take your own invite back
plansRouter.post('/plans/:id/close', auth, (req, res) => {
  const plan = reload(Number(req.params.id))
  if (!plan || plan.status !== 'open' || (plan.from_id !== req.userId && plan.to_id !== req.userId))
    return res.status(404).json({ error: 'This invite is gone' })
  const no = plan.turn_id === req.userId
  db.prepare('UPDATE plans SET status=?, updated_at=? WHERE id=?').run(no ? 'declined' : 'cancelled', now(), plan.id)
  if (no && topicById(plan.topic_id)?.chunks[plan.chapter])
    tell(peerOf(plan, req.userId), `${oneLine(person(req.userId).username)} can’t make it`, () => ({ lines: about(plan), buttons: [['Open CoStudy', `${siteUrl()}/`]] }))
  res.json({ ok: true })
})
