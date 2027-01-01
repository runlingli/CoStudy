// Plans (agree on a time), deleting a friend, blocking and reporting, over HTTP
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const PORT = 4300 + Math.floor(Math.random() * 90)
const base = `http://127.0.0.1:${PORT}/api`
const OS = 'operating-systems'
const HOUR = 3600 * 1000
const inHours = (h) => new Date(Date.now() + h * HOUR).toISOString()
let srv
let log = ''

async function call(token, path, body) {
  const r = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: r.status, ...(await r.json()) }
}
async function signUp(name) {
  const email = `${name}@example.com`
  const { devCode } = await call(null, '/auth/code', { email, name, adult: true })
  const token = (await call(null, '/auth/verify', { email, code: devCode })).token
  return { token, name, id: (await call(token, '/me')).user.id }
}
// Two people agree on a time through a link, which also makes them friends
async function friends(a, b, h = 48) {
  const p = await call(a.token, '/plans', { topic: OS, chapter: 0, times: [inHours(h)], adult: true })
  const r = await call(b.token, `/plans/${p.id}/agree`, { token: p.token, time: p.times[0], adult: true })
  assert.equal(r.status, 200)
  return r.room
}
async function mailed(text) {
  for (let i = 0; i < 20; i++) {
    if (log.includes(text)) return true
    await new Promise((r) => setTimeout(r, 50))
  }
  return false
}

before(async () => {
  srv = spawn(process.execPath, [join(here, '..', 'index.js')], {
    env: {
      ...process.env, PORT: String(PORT), MAIL_ECHO: '1', RESEND_API_KEY: '', REPORT_TO: 'team@example.com',
      COSTUDY_DB: join(mkdtempSync(join(tmpdir(), 'costudy-')), 't.db'),
    },
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  srv.stdout.on('data', (d) => (log += d))
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(base + '/me')
      return
    } catch {
      await new Promise((r) => setTimeout(r, 100))
    }
  }
})
after(() => srv.kill())

test('a shared link: another time, then agreed, and a private room is booked', async () => {
  const a = await signUp('ann'), b = await signUp('bo'), c = await signUp('cy')
  await call(b.token, '/me/tz', { tz: 'America/Los_Angeles' })
  assert.equal((await call(b.token, '/me/tz', { tz: 'Mars/Base' })).status, 400)

  const bad = { topic: OS, chapter: 1, adult: true }
  for (const times of [undefined, [], [inHours(-1)], ['soon'], [1, 2, 3, 4].map(inHours), [inHours(24 * 90)]])
    assert.equal((await call(a.token, '/plans', { ...bad, times })).status, 400)
  assert.equal((await call(a.token, '/plans', { ...bad, to: b.id, times: [inHours(5)] })).status, 404, 'not friends yet')

  const p = await call(a.token, '/plans', { ...bad, times: [inHours(30), inHours(5)] })
  assert.ok(p.token)
  assert.ok(p.times[0] < p.times[1], 'times come back sorted')
  const seen = await call(b.token, `/plans/link/${p.token}`)
  assert.equal(seen.peer.name, 'ann')
  assert.equal(seen.myTurn, true)
  assert.equal(seen.token, null)
  assert.equal((await call(a.token, `/plans/${p.id}/agree`, { time: p.times[0] })).status, 409, 'not your own times')
  assert.equal((await call(b.token, `/plans/${p.id}/agree`, { token: 'x', time: p.times[0], adult: true })).status, 404)

  const other = inHours(7)
  const back = await call(b.token, `/plans/${p.id}/times`, { token: p.token, times: [other], adult: true })
  assert.equal(back.myTurn, false)
  assert.equal((await call(c.token, `/plans/link/${p.token}`)).status, 409, 'the link belongs to whoever answered')
  assert.ok(await mailed('to ann@example.com: bo suggested another time'))

  const mine = (await call(a.token, '/plans')).plans
  assert.equal(mine.length, 1)
  assert.equal(mine[0].myTurn, true)
  assert.equal((await call(a.token, `/plans/${p.id}/agree`, { time: p.times[0] })).status, 400, 'the old time is off')
  const { room } = await call(a.token, `/plans/${p.id}/agree`, { time: other })
  const ra = await call(a.token, `/rooms/${room}`)
  assert.equal(ra.k, 'booked')
  assert.equal(ra.startsAt, other)
  assert.equal(ra.peer.name, 'bo')
  assert.ok(await mailed('to bo@example.com: ann said yes'))
  assert.match(log, /P[SD]T/, 'times in mail use the reader’s zone')
  assert.equal((await call(a.token, '/plans')).plans.length, 0)
  assert.equal((await call(a.token, `/plans/${p.id}/agree`, { time: other })).status, 404, 'only once')
  assert.deepEqual((await call(b.token, '/people')).people.map((x) => x.name), ['ann'])

  // When one cancels, the room closes instead of opening up to strangers
  await call(b.token, `/rooms/${room}/leave`, {})
  assert.equal((await call(a.token, `/rooms/${room}`)).k, 'closed')
  assert.ok(await mailed('to ann@example.com: bo cancelled'))

  // Now friends: ask directly, one open invite at a time, and say no
  const q = await call(a.token, '/plans', { topic: OS, chapter: 2, to: b.id, times: [inHours(9)] })
  assert.equal(q.status, 200)
  assert.ok(await mailed('to bo@example.com: ann wants to study with you'))
  assert.equal((await call(b.token, '/plans', { topic: OS, chapter: 2, to: a.id, times: [inHours(9)] })).status, 409)
  assert.equal((await call(c.token, `/plans/${q.id}/close`, {})).status, 404)
  await call(b.token, `/plans/${q.id}/close`, {})
  assert.ok(await mailed('to ann@example.com: bo can’t make it'))
  assert.equal((await call(a.token, '/plans')).plans.length, 0)
})

test('deleting a friend works both ways and keeps the booking', async () => {
  const a = await signUp('dee'), b = await signUp('eli'), c = await signUp('fay')
  const room = await friends(a, b)
  await call(a.token, '/plans', { topic: OS, chapter: 1, to: b.id, times: [inHours(9)] })
  assert.equal((await call(c.token, `/people/${a.id}/remove`, {})).status, 404)
  await call(a.token, `/people/${b.id}/remove`, {})
  for (const x of [a, b]) {
    assert.deepEqual((await call(x.token, '/people')).people, [])
    assert.deepEqual((await call(x.token, '/plans')).plans, [])
  }
  assert.equal((await call(b.token, '/plans', { topic: OS, chapter: 1, to: a.id, times: [inHours(9)] })).status, 404)
  assert.equal((await call(b.token, `/rooms/${room}`)).k, 'booked')
})

test('blocking hides the two from each other, closes shared rooms and can be undone', async () => {
  const a = await signUp('gus'), b = await signUp('hal'), c = await signUp('ivy')
  const room = await friends(a, b, 0.5)
  assert.equal((await call(c.token, `/people/${a.id}/block`, {})).status, 404, 'strangers cannot be looked up')
  await call(a.token, `/people/${b.id}/block`, {})
  assert.equal((await call(b.token, `/rooms/${room}`)).k, 'closed')
  assert.equal((await call(a.token, '/reliability')).score, 100)
  assert.deepEqual((await call(a.token, '/people')).blocked.map((x) => x.name), ['hal'])
  const hal = await call(b.token, '/people')
  assert.deepEqual([hal.people, hal.blocked], [[], []], 'the other one is not told')

  // Live rooms, booked rooms, room numbers and links, in both directions
  for (const [x, y] of [[a, b], [b, a]]) {
    const live = await call(x.token, '/rooms', { topic: OS, chapter: 3 })
    const t = await call(y.token, `/topics/${OS}`)
    assert.equal(t.chapters[3].live, null)
    assert.equal((await call(c.token, `/topics/${OS}`)).chapters[3].live.name, x.name)
    const { code } = await call(x.token, `/rooms/${live.id}`)
    assert.equal((await call(y.token, '/rooms/join', { code })).status, 404)
    assert.equal((await call(y.token, `/rooms/${live.id}/take`, {})).status, 404)
    const own = await call(y.token, '/rooms', { topic: OS, chapter: 3 })
    assert.notEqual(own.id, live.id, 'Play now does not pair them')
    await call(x.token, `/rooms/${live.id}/leave`, {})
    await call(y.token, `/rooms/${own.id}/leave`, {})
    const booked = await call(x.token, '/rooms', { topic: OS, chapter: 4, at: inHours(0.01) })
    assert.equal((await call(y.token, `/topics/${OS}`)).chapters[4].booked, 0)
    assert.equal((await call(c.token, `/topics/${OS}`)).chapters[4].booked, 1)
    await call(x.token, `/rooms/${booked.id}/leave`, {})
    const p = await call(x.token, '/plans', { topic: OS, chapter: 0, times: [inHours(3)] })
    assert.equal((await call(y.token, `/plans/link/${p.token}`)).status, 404)
    assert.equal((await call(y.token, `/plans/${p.id}/agree`, { token: p.token, time: p.times[0] })).status, 404)
  }

  assert.equal((await call(b.token, `/people/${a.id}/unblock`, {})).status, 200)
  assert.equal((await call(a.token, '/people')).blocked.length, 1, 'only the blocker can undo it')
  await call(a.token, `/people/${b.id}/unblock`, {})
  assert.deepEqual((await call(a.token, '/people')).people.map((x) => x.name), ['hal'])
})

test('reports need a reason, reach the team, and block too', async () => {
  const a = await signUp('jo'), b = await signUp('kit'), c = await signUp('lou')
  await friends(a, b)
  assert.equal((await call(a.token, `/people/${b.id}/report`, { reason: 'because' })).status, 400)
  assert.equal((await call(c.token, `/people/${b.id}/report`, { reason: 'Left on purpose' })).status, 404)
  assert.equal((await call(a.token, `/people/${b.id}/report`, { reason: 'Left on purpose', note: 'bots' })).status, 200)
  assert.ok(await mailed('to team@example.com: CoStudy report 1: Left on purpose'))
  assert.equal((await call(a.token, '/people')).blocked.length, 1)
  for (let i = 0; i < 9; i++) await call(a.token, `/people/${b.id}/report`, { reason: 'Left on purpose' })
  assert.equal((await call(a.token, `/people/${b.id}/report`, { reason: 'Left on purpose' })).status, 429)
})

test('a room for a friend is never listed and opens by number only', async () => {
  const a = await signUp('mo'), b = await signUp('nia')
  const own = await call(a.token, '/rooms', { topic: OS, chapter: 5, friend: true })
  assert.equal((await call(b.token, `/topics/${OS}`)).chapters[5].live, null)
  assert.equal((await call(b.token, `/rooms/${own.id}/take`, {})).status, 404)
  const other = await call(b.token, '/rooms', { topic: OS, chapter: 5 })
  assert.notEqual(other.id, own.id)
  await call(b.token, `/rooms/${other.id}/leave`, {})
  const { code } = await call(a.token, `/rooms/${own.id}`)
  assert.equal((await call(b.token, '/rooms/join', { code })).id, own.id)
})

test('after an agreement the link shows the booking to the two and a taken seat to others', async () => {
  const a = await signUp('ora'), b = await signUp('pam'), c = await signUp('quin')
  const p = await call(a.token, '/plans', { topic: OS, chapter: 0, times: [inHours(20)] })
  await call(b.token, `/plans/${p.id}/times`, { token: p.token, times: [inHours(22), inHours(23)] })
  const back = await call(a.token, `/plans/link/${p.token}`)
  assert.equal(back.prev, p.times[0])
  assert.equal(back.myTurn, true)
  await call(a.token, `/plans/${p.id}/agree`, { time: back.times[1] })
  for (const x of [a, b]) {
    const v = await call(x.token, `/plans/link/${p.token}`)
    assert.deepEqual([v.state, v.startsAt], ['agreed', back.times[1]])
  }
  assert.equal((await call(c.token, `/plans/link/${p.token}`)).error, 'This seat is taken')
  const { rooms } = await call(b.token, '/rooms/mine')
  await call(b.token, `/rooms/${rooms[0].id}/leave`, {})
  assert.equal((await call(a.token, `/plans/link/${p.token}`)).error, 'This invite is gone')
})

test('watching a chapter mails once when a stranger opens a room there', async () => {
  const a = await signUp('ray'), b = await signUp('sky')
  const on = (x, v) => call(x.token, '/watch', { topic: OS, chapter: 6, on: v })
  assert.equal((await call(a.token, '/watch', { topic: OS, chapter: 99, on: true })).status, 400)
  await on(a, true)
  assert.equal((await call(a.token, `/topics/${OS}`)).chapters[6].watching, true)
  const count = () => log.split('to ray@example.com: Someone’s waiting').length - 1
  const open = async (body) => {
    const r = await call(b.token, '/rooms', { topic: OS, chapter: 6, ...body })
    await call(b.token, `/rooms/${r.id}/leave`, {})
  }
  await open({ friend: true })
  await open({ at: inHours(3) })
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(count(), 0, 'private and booked rooms do not count')
  await open({})
  assert.ok(await mailed('to ray@example.com: Someone’s waiting'))
  await open({})
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(count(), 1)
  await on(a, false)
  assert.equal((await call(a.token, `/topics/${OS}`)).chapters[6].watching, false)
})

test('deleting an account frees the partner, signs out everywhere and lets the address start over', async () => {
  const a = await signUp('tess'), b = await signUp('uma')
  const room = await friends(a, b, 0.5)
  await call(a.token, '/plans', { topic: OS, chapter: 1, to: b.id, times: [inHours(9)] })
  assert.equal((await call(a.token, '/me/delete', {})).status, 400)
  assert.equal((await call(a.token, '/me/delete', { confirm: true })).status, 200)
  assert.equal((await call(a.token, '/me')).status, 401)
  assert.ok(await mailed('to uma@example.com: tess cancelled'))
  const r = await call(b.token, `/rooms/${room}`)
  assert.equal(r.k, 'closed')
  assert.match(r.peer.name, /^Deleted user /)
  assert.deepEqual((await call(b.token, '/people')).people, [])
  assert.deepEqual((await call(b.token, '/plans')).plans, [])
  const again = await signUp('tess')
  assert.notEqual(again.id, a.id)
  assert.deepEqual((await call(again.token, '/rooms/mine')).rooms, [])
})
