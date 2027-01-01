// Reminder emails and study time, with the clock passed in
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.COSTUDY_DB = join(mkdtempSync(join(tmpdir(), 'costudy-')), 't.db')
const { db } = await import('../db.js')
const { sendDueReminders } = await import('../reminders.js')
const { touchStudy, studyStats } = await import('../study.js')

const MIN = 60 * 1000
const LA = 'America/Los_Angeles'
const iso = (ms) => new Date(ms).toISOString()
let n = 0
function person(email = true) {
  n += 1
  return Number(
    db.prepare("INSERT INTO users(username,pass_hash,salt,created_at,email,tz) VALUES(?,'','','',?,?)")
      .run(`p${n}`, email ? `p${n}@example.com` : null, LA).lastInsertRowid,
  )
}
function room(host, guest, startsAt, stage = 'lobby') {
  return Number(
    db.prepare(
      "INSERT INTO rooms(code,topic_id,chapter,starts_at,host_id,guest_id,stage,created_at) VALUES('1234','operating-systems',1,?,?,?,?,'')",
    ).run(startsAt, host, guest, stage).lastInsertRowid,
  )
}

test('both get one reminder, ten minutes before', async () => {
  const at = Date.parse('2027-01-09T03:00:00Z')
  const a = person(), b = person()
  room(a, b, iso(at))
  room(a, null, iso(at)) // nobody took the seat
  room(person(false), person(false), iso(at)) // no address on file
  const out = []
  const send = async (m) => out.push(m)
  assert.equal(await sendDueReminders({ t: at - 11 * MIN, send }), 0)
  await Promise.all([sendDueReminders({ t: at - 10 * MIN, send }), sendDueReminders({ t: at - 10 * MIN, send })])
  await sendDueReminders({ t: at - 9 * MIN, send })
  assert.deepEqual(out.map((m) => m.to), ['p1@example.com', 'p2@example.com'])
  assert.match(out[0].subject, /^7:00\sPM PST with p2: /)
  assert.match(out[0].text, /Friday, January 8/)
})

test('failed sends are tried three times; people already here and old rooms are skipped', async () => {
  const at = Date.parse('2027-02-01T03:00:00Z')
  const a = person(), b = person()
  const id = room(a, b, iso(at))
  db.prepare('UPDATE rooms SET guest_here=? WHERE id=?').run(iso(at - 10 * MIN), id)
  let tries = 0
  const send = async () => {
    tries += 1
    throw new Error('down')
  }
  for (let i = 9; i > 3; i--) await sendDueReminders({ t: at - i * MIN, send })
  assert.equal(tries, 3)
  room(person(), person(), iso(at))
  assert.equal(await sendDueReminders({ t: at + 6 * MIN, send }), 0)
})

// Both people poll every ten seconds from one time to another
function together(id, people, from, to) {
  for (let t = from; t <= to; t += 10 * 1000)
    for (const p of people) touchStudy(db.prepare('SELECT * FROM rooms WHERE id=?').get(id), p, t)
}

test('time counts only while both are there, and splits at local midnight', () => {
  const a = person(), b = person()
  const id = room(a, b, null, 'read')
  // Thursday 23:50 to Friday 00:20 in Los Angeles
  const from = Date.parse('2027-01-08T07:50:00Z')
  together(id, [a], from - 60 * MIN, from - 5 * MIN)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM study_log').get().n, 0, 'alone does not count')
  together(id, [a, b], from, from + 30 * MIN)
  together(id, [a], from + 30 * MIN, from + 90 * MIN) // the partner left
  const now = Date.parse('2027-01-08T20:00:00Z')
  const s = studyStats(a, LA, now)
  assert.deepEqual(s.days.map((d) => d.day), ['2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08'])
  assert.ok(Math.abs(s.days[5].seconds - 600) <= 20, `${s.days[5].seconds}`)
  assert.ok(Math.abs(s.today - 1200) <= 110, `${s.today}`)
  assert.equal(s.week, s.days[5].seconds + s.today)
  assert.equal(s.weeks[0].start, '2027-01-04')
  assert.deepEqual(s.weeks[0].days.slice(3, 5), [s.days[5].seconds, s.today])
  assert.deepEqual([s.sessions[0].from, s.sessions[0].to], ['2027-01-07', '2027-01-08'])
  assert.equal(s.sessions.length, 1)
  assert.equal(s.sessions[0].peer, `p${b}`)
  assert.equal(studyStats(b, 'UTC', now).days[5].seconds, 0, 'in UTC it was all Friday')
})

test('a short break is one session, a long one starts another, and weeks stay apart', () => {
  const a = person(), b = person()
  const id = room(a, b, null, 'duel')
  const mon = Date.parse('2027-01-11T18:00:00Z')
  together(id, [a, b], mon - 24 * 60 * MIN, mon - 24 * 60 * MIN + 5 * MIN)
  together(id, [a, b], mon, mon + 10 * MIN)
  together(id, [a, b], mon + 20 * MIN, mon + 30 * MIN)
  together(id, [a, b], mon + 120 * MIN, mon + 130 * MIN)
  db.prepare("UPDATE rooms SET stage='done' WHERE id=?").run(id)
  together(id, [a, b], mon + 140 * MIN, mon + 150 * MIN)
  const s = studyStats(a, LA, mon + 200 * MIN)
  assert.equal(s.sessions.length, 3)
  assert.ok(Math.abs(s.week - 1800) <= 60, `${s.week}`)
  assert.ok(Math.abs(s.weeks[1].seconds - 300) <= 20)
  assert.ok(Math.abs(s.sessions[1].seconds - 1200) <= 40)
})
