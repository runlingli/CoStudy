// End to end: two people meet in a live room, read, pick a scene, duel, keep going
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const PORT = 3900 + Math.floor(Math.random() * 90)
const base = `http://127.0.0.1:${PORT}/api`
let srv

async function call(token, path, body) {
  const r = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const j = await r.json()
  return { status: r.status, ...j }
}

before(async () => {
  srv = spawn(process.execPath, [join(here, '..', 'index.js')], {
    env: { ...process.env, PORT: String(PORT), COSTUDY_DB: join(mkdtempSync(join(tmpdir(), 'costudy-')), 't.db') },
    stdio: 'ignore',
  })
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

test('two strangers play one chapter of Operating Systems', async () => {
  const a = (await call(null, '/register', { username: 'ann', password: 'pw' })).token
  const b = (await call(null, '/register', { username: 'bo', password: 'pw' })).token

  const cat = await call(a, '/catalog')
  const cs = cat.fields.find((f) => f.id === 'cs')
  assert.ok(cs.topics.some((t) => t.id === 'operating-systems'))

  // The age box is required the first time
  assert.equal((await call(a, '/rooms', { topic: 'operating-systems', chapter: 1 })).status, 400)
  const { id } = await call(a, '/rooms', { topic: 'operating-systems', chapter: 1, adult: true })
  assert.equal((await call(a, `/rooms/${id}`)).k, 'wait')

  // Bo sees Ann waiting on chapter 2 and walks in with Play now
  const topic = await call(b, '/topics/operating-systems')
  assert.equal(topic.chapters[1].live.name, 'ann')
  const joined = await call(b, '/rooms', { topic: 'operating-systems', chapter: 1, adult: true })
  assert.equal(joined.id, id)
  assert.equal((await call(a, `/rooms/${id}`)).k, 'both')

  // Read together, then pick scenes
  assert.equal((await call(a, `/rooms/${id}/begin`, {})).k, 'read')
  assert.equal((await call(a, `/rooms/${id}/ready`, {})).k, 'read')
  assert.equal((await call(b, `/rooms/${id}/ready`, {})).k, 'pick')
  await call(a, `/rooms/${id}/pick`, { scene: 3 })
  const picked = await call(b, `/rooms/${id}/pick`, { scene: 3 })
  assert.equal(picked.scene, 3)

  // Duel: both open the duel page for the same attempt, eight questions
  assert.equal((await call(a, `/rooms/${id}/duel`, {})).k, 'duel')
  assert.equal((await call(b, `/rooms/${id}/duel`, {})).k, 'duel')
  const pa = await call(a, `/rooms/${id}/play`)
  const pb = await call(b, `/rooms/${id}/play`)
  assert.equal(pa.qs.length, 8)
  assert.equal(pa.attempt, pb.attempt)
  assert.deepEqual(pa.names, ['ann', 'bo'])
  assert.deepEqual(pb.names, ['bo', 'ann'])
  assert.ok(pa.md.length > 0)

  // Moves reach the partner, once each
  await call(a, `/rooms/${id}/moves`, { attempt: pa.attempt, k: 'a:0', v: { k: 2, t: 3.4 } })
  await call(a, `/rooms/${id}/moves`, { attempt: pa.attempt, k: 'a:0', v: { k: 1, t: 9 } })
  assert.equal((await call(a, `/rooms/${id}/moves`, { attempt: 'x', k: 'a:1', v: 1 })).status, 400)
  const mv = await call(b, `/rooms/${id}/moves?attempt=${pa.attempt}`)
  assert.deepEqual(mv.moves, { 'a:0': { k: 2, t: 3.4 } })
  assert.deepEqual((await call(a, `/rooms/${id}/moves?attempt=${pa.attempt}`)).moves, {})

  // A failed attempt keeps what was mastered and goes back to the scene pick
  const some = { 0: 1, 1: 1, 2: 2 }
  await call(a, `/rooms/${id}/end`, { attempt: pa.attempt, got: some })
  // Ann waits for Bo, and is not sent back into the duel
  assert.equal((await call(a, `/rooms/${id}`)).k, 'keep')
  assert.equal((await call(a, `/rooms/${id}/play`)).ended, true)
  assert.equal((await call(b, `/rooms/${id}`)).k, 'duel')
  await call(b, `/rooms/${id}/end`, { attempt: pa.attempt, got: { 0: 1 } })
  assert.equal((await call(a, `/rooms/${id}`)).k, 'pick')
  await call(a, `/rooms/${id}/pick`, { scene: 1 })
  await call(b, `/rooms/${id}/pick`, { scene: 1 })
  await call(a, `/rooms/${id}/duel`, {})
  const p2 = await call(b, `/rooms/${id}/play`)
  assert.notEqual(p2.attempt, pa.attempt)
  assert.equal(p2.fails, 1)
  assert.deepEqual(p2.keep.he, { 0: 1, 1: 1, 2: 2 })

  // Both pass the second attempt
  const all = { 0: 1, 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 2 }
  await call(a, `/rooms/${id}/end`, { attempt: p2.attempt, got: all, score: 1012 })
  await call(b, `/rooms/${id}/end`, { attempt: p2.attempt, got: all, score: 968 })
  const done = await call(a, `/rooms/${id}`)
  assert.equal(done.k, 'done')

  // History keeps both attempts from each side, with the questions each one missed
  const h = await call(a, '/history')
  assert.equal(h.rounds.length, 2)
  assert.deepEqual(h.rounds[0].cells, [1, 1, 1, 1, 1, 1, 2, 0])
  assert.equal(h.rounds[0].me, 1012)
  assert.equal(h.rounds[0].win, 1)
  assert.equal(h.rounds[0].pass, true)
  assert.equal(h.rounds[1].pass, false)
  assert.equal((await call(b, '/history')).rounds[0].win, -1)
  const miss = h.missed.find((m) => m.times === 2)
  assert.ok(miss && miss.q && miss.a)
  await call(a, '/history/got', { key: miss.key })
  assert.ok(!(await call(a, '/history')).missed.some((m) => m.key === miss.key))
  assert.equal((await call(a, `/rooms/${id}/keep`, {})).k, 'keep')
  const next = await call(b, `/rooms/${id}/keep`, {})
  assert.equal(next.chapter, 2)
  assert.equal(next.k, 'read')
})

test('strangers: whoever passes moves on, friends pass together', async () => {
  const OS = 'operating-systems'
  const join = async (name) => (await call(null, '/register', { username: name, password: 'pw' })).token
  const [a, b, c] = [await join('sol'), await join('tam'), await join('uma')]
  const seven = { 0: 1, 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 2 }
  const five = { 0: 1, 1: 1, 2: 1, 3: 1, 4: 1 }
  // Play one attempt from wherever the room is
  const play = async (id, x, y, gx, gy) => {
    if ((await call(x, `/rooms/${id}`)).k === 'both') await call(x, `/rooms/${id}/begin`, {})
    for (const t of [x, y]) await call(t, `/rooms/${id}/ready`, {})
    for (const t of [x, y]) await call(t, `/rooms/${id}/pick`, { scene: 0 })
    await call(x, `/rooms/${id}/duel`, {})
    const p = await call(x, `/rooms/${id}/play`)
    await call(x, `/rooms/${id}/end`, { attempt: p.attempt, got: gx })
    await call(y, `/rooms/${id}/end`, { attempt: p.attempt, got: gy })
    return p
  }

  const { id } = await call(a, '/rooms', { topic: OS, chapter: 5, adult: true })
  await call(b, '/rooms', { topic: OS, chapter: 5, adult: true })
  // Both miss twice: strangers are not split up
  await play(id, a, b, five, five)
  assert.equal((await play(id, a, b, five, five)).strangers, true)
  assert.equal((await call(a, `/rooms/${id}`)).k, 'pick')

  await play(id, a, b, seven, five)
  let ra = await call(a, `/rooms/${id}`), rb = await call(b, `/rooms/${id}`)
  assert.equal(ra.k, 'solo')
  assert.deepEqual(ra.solo, { passed: true, need: 0, gone: false })
  assert.deepEqual(rb.solo, { passed: false, need: 2, gone: false })
  assert.equal((await call(a, '/history')).rounds[0].pass, true)
  assert.equal((await call(b, '/history')).rounds[0].pass, false)

  // Trying again takes both, and keeps what each one mastered
  assert.equal((await call(a, `/rooms/${id}/keep`, {})).k, 'keep')
  assert.equal((await call(b, `/rooms/${id}`)).k, 'solo')
  assert.equal((await call(b, `/rooms/${id}/keep`, {})).k, 'pick')
  const again = await play(id, a, b, seven, five)
  assert.deepEqual(again.keep.he, five)

  // One leaves at no cost; the other still sees the result, without a second try
  await call(a, `/rooms/${id}/leave`, {})
  rb = await call(b, `/rooms/${id}`)
  assert.equal(rb.k, 'solo')
  assert.equal(rb.solo.gone, true)

  // Invited by link: friends stay on the chapter together, then part after two tries
  const f = await call(a, '/rooms', { topic: OS, chapter: 5, friend: true })
  const { code } = await call(a, `/rooms/${f.id}`)
  await call(c, '/rooms/join', { code, adult: true })
  assert.equal((await play(f.id, a, c, seven, five)).strangers, false)
  assert.equal((await call(a, `/rooms/${f.id}`)).k, 'pick')
  await play(f.id, a, c, seven, five)
  assert.equal((await call(a, `/rooms/${f.id}`)).k, 'closed')

  // Once on each other's list, meeting in a public room is not a meeting of strangers
  const g = await call(a, '/rooms', { topic: OS, chapter: 6 })
  await call(c, '/rooms', { topic: OS, chapter: 6 })
  assert.equal((await play(g.id, a, c, seven, five)).strangers, false)
})

test('booked rooms, check in, and reliability', async () => {
  const c = (await call(null, '/register', { username: 'cy', password: 'pw' })).token
  const d = (await call(null, '/register', { username: 'di', password: 'pw' })).token
  const at = new Date(Date.now() + 5 * 60 * 1000).toISOString()
  const { id } = await call(c, '/rooms', { topic: 'operating-systems', chapter: 6, at, adult: true })
  const day = await call(d, '/topics/operating-systems/rooms?chapter=6&day=0')
  assert.ok(day.rooms.some((r) => r.id === id))
  await call(d, `/rooms/${id}/take`, { adult: true })
  assert.equal((await call(c, `/rooms/${id}`)).k, 'soon')
  assert.equal((await call(c, `/rooms/${id}/here`, {})).k, 'wait')
  assert.equal((await call(d, `/rooms/${id}/here`, {})).k, 'both')

  // Cancelling inside the last hour costs 10
  const e = (await call(null, '/register', { username: 'ed', password: 'pw' })).token
  const r2 = await call(c, '/rooms', { topic: 'operating-systems', chapter: 0, at, adult: true })
  await call(e, `/rooms/${r2.id}/take`, { adult: true })
  await call(e, `/rooms/${r2.id}/leave`, {})
  assert.equal((await call(e, '/reliability')).score, 90)
})
