// Study hour: saving a seat at 8 PM local time, and pairing by chapter
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'

process.env.COSTUDY_DB = join(mkdtempSync(join(tmpdir(), 'costudy-')), 't.db')
const { db } = await import('../db.js')
const { hourRouter, pairHours } = await import('../study-hour.js')
const { sendDueReminders } = await import('../reminders.js')

const MIN = 60 * 1000
const OS = 'operating-systems'
const person = (name, tz = 'UTC') => {
  const id = Number(
    db.prepare("INSERT INTO users(username,pass_hash,salt,created_at,email,tz,adult) VALUES(?,'','','',?,?,1)")
      .run(name, `${name}@example.com`, tz).lastInsertRowid,
  )
  db.prepare("INSERT INTO tokens(token,user_id,created_at) VALUES(?,?,'')").run(name, id)
  return id
}
const sit = (id, chapter, at, topic = OS) =>
  db.prepare("INSERT INTO hour_seats(user_id,starts_at,topic_id,chapter,created_at) VALUES(?,?,?,?,'')").run(id, at, topic, chapter)

test('pairs the same chapter first, then the nearest; blocked people never meet', async () => {
  const at = Date.parse('2027-03-01T20:00:00Z'), iso = new Date(at).toISOString()
  const [a, b, c, d, e, f, g] = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((x) => person(x))
  sit(a, 2, iso); sit(b, 0, iso); sit(c, 2, iso); sit(d, 5, iso); sit(e, 1, iso)
  sit(f, 3, iso, 'data-structures'); sit(g, 3, iso, 'data-structures')
  db.prepare("INSERT INTO blocks(user_id,other_id,created_at) VALUES(?,?,'')").run(f, g)
  assert.deepEqual(pairHours(at - 11 * MIN), [], 'not before check-in opens')
  const made = pairHours(at - 10 * MIN)
  const os = made.filter(([x]) => ![f, g].includes(x))
  assert.deepEqual(os, [[a, c], [b, e], [d, null]])
  assert.deepEqual(pairHours(at - 9 * MIN), [], 'seats are used up')
  const rooms = db.prepare('SELECT * FROM rooms WHERE topic_id=? ORDER BY id').all(OS)
  assert.deepEqual(rooms.map((r) => [r.chapter, r.starts_at]), [[2, iso], [0, iso], [5, iso]])
  const out = []
  await sendDueReminders({ t: at - 10 * MIN, send: async (m) => out.push(m) })
  const mail = out.find((m) => m.to === 'd@example.com')
  assert.match(mail.subject, /waiting for a partner/)
  assert.match(mail.html, /Starts in 10 minutes/)
  assert.equal(out.length, 5 + made.length - os.length)
})

test('seats missed while the server was down are dropped', () => {
  const at = Date.parse('2027-03-02T20:00:00Z')
  sit(person('late1'), 0, new Date(at).toISOString())
  assert.deepEqual(pairHours(at + 30 * MIN), [])
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM hour_seats').get().n, 0)
})

test('a seat is for 8 PM where you are, one per evening', async () => {
  person('la', 'America/Los_Angeles')
  const app = express().use(express.json()).use('/api', hourRouter)
  const srv = app.listen(0)
  const call = async (path, body) => {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/api${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer la' },
      body: body && JSON.stringify(body),
    })
    return { code: r.status, ...(await r.json()) }
  }
  // The next 8 PM in Los Angeles that is at least a day away
  const hm = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Los_Angeles' })
  let ms = Math.ceil(Date.now() / (60 * MIN)) * 60 * MIN + 24 * 60 * MIN
  while (hm.format(ms) !== '20:00') ms += 60 * MIN
  const at = new Date(ms).toISOString()
  try {
    assert.equal((await call('/hours', { topic: OS, chapter: 0, at: new Date(ms + 60 * MIN).toISOString() })).code, 400)
    assert.equal((await call('/hours', { topic: OS, chapter: 0, at })).going, 1)
    assert.equal((await call('/hours', { topic: OS, chapter: 3, at })).going, 1, 'moves the seat')
    const { hours } = await call('/hours/mine')
    assert.deepEqual(hours.map((h) => [h.at, h.chapter, h.going]), [[at, 3, 1]])
    assert.equal((await call(`/hours/${OS}?at=${at}`)).going, 1)
    await call('/hours/cancel', { at })
    assert.equal((await call(`/hours/${OS}?at=${at}`)).going, 0)
  } finally {
    srv.close()
  }
})
