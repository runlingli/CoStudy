// Email code sign-up and log-in
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const PORT = 4100 + Math.floor(Math.random() * 90)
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
    env: { ...process.env, PORT: String(PORT), MAIL_ECHO: '1', COSTUDY_DB: join(mkdtempSync(join(tmpdir(), 'costudy-')), 't.db') },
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

test('sign up with an email code, then log in with a new one', async () => {
  let r = await call(null, '/auth/code', { email: 'Fish@Example.com' })
  assert.equal(r.status, 400, 'a new address needs a name')
  r = await call(null, '/auth/code', { email: 'fish@example.com', name: 'fish' })
  assert.equal(r.status, 400, 'and the 18+ box')
  r = await call(null, '/auth/code', { email: 'fish@example.com', name: 'fish', adult: true })
  assert.equal(r.status, 200)
  assert.equal(r.isNew, true)
  assert.match(r.devCode, /^\d{6}$/)
  const code = r.devCode

  r = await call(null, '/auth/code', { email: 'fish@example.com', name: 'fish', adult: true })
  assert.equal(r.status, 429, 'no resend within 30 seconds')

  const wrong = code === '000000' ? '111111' : '000000'
  r = await call(null, '/auth/verify', { email: 'fish@example.com', code: wrong })
  assert.equal(r.status, 400)
  r = await call(null, '/auth/verify', { email: 'FISH@example.com ', code })
  assert.equal(r.status, 200)
  assert.equal(r.username, 'fish')
  const me = await call(r.token, '/me')
  assert.equal(me.status, 200)

  r = await call(null, '/auth/verify', { email: 'fish@example.com', code })
  assert.equal(r.status, 400, 'a code works once')

  r = await call(null, '/auth/code', { email: 'other@example.com', name: 'fish', adult: true })
  assert.equal(r.status, 400, 'name taken')
})

test('five wrong tries lock the code', async () => {
  const r = await call(null, '/auth/code', { email: 'lock@example.com', name: 'lock', adult: true })
  const wrong = r.devCode === '000000' ? '111111' : '000000'
  for (let i = 0; i < 5; i++) await call(null, '/auth/verify', { email: 'lock@example.com', code: wrong })
  const v = await call(null, '/auth/verify', { email: 'lock@example.com', code: r.devCode })
  assert.equal(v.status, 400)
})
