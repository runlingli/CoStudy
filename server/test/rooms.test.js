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

  // Duel: both open the same play session
  const d = await call(a, `/rooms/${id}/duel`, {})
  assert.equal(d.k, 'duel')
  const again = await call(b, `/rooms/${id}/duel`, {})
  assert.equal(again.sessionId, d.sessionId)
  const s = await call(b, `/play/${d.sessionId}`)
  assert.equal(s.status, 'playing')

  // Finish the session, then both keep going to the next chapter
  for (let q = 0; q < 4; q++) {
    await call(a, `/play/${d.sessionId}/answer`, { qIndex: q, choice: 0 })
    await call(b, `/play/${d.sessionId}/answer`, { qIndex: q, choice: 0 })
  }
  const fin = await call(a, `/play/${d.sessionId}/finish`, {})
  assert.ok(fin.result, JSON.stringify(fin))
  const done = await call(a, `/rooms/${id}`)
  assert.equal(done.k, 'done')
  assert.equal((await call(a, `/rooms/${id}/keep`, {})).k, 'keep')
  const next = await call(b, `/rooms/${id}/keep`, {})
  assert.equal(next.chapter, 2)
  assert.equal(next.k, 'read')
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
