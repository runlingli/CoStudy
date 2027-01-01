// Sign up and log in with a 6-digit code sent by email, no password.
// POST /auth/code   {email, name?, adult?}  sends a code; a new address also needs name and adult=true
// POST /auth/verify {email, code}           checks the code, creates the account if needed, returns a token
import { Router } from 'express'
import { randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto'
import { db } from './db.js'
import { now } from './lib.js'
import { letter, sendMail } from './mail.js'

const CODE_TTL_MS = 10 * 60 * 1000
const RESEND_GAP_MS = 30 * 1000
const MAX_SENDS_PER_HOUR = 5
const MAX_TRIES = 5
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/

const hashCode = (code, salt) => scryptSync(code, salt, 32).toString('hex')
const norm = (e) => String(e || '').trim().toLowerCase()

export function emailAuthRouter() {
  const r = Router()

  r.post('/auth/code', async (req, res, next) => {
    try {
      const email = norm(req.body?.email)
      if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Enter a valid email' })
      const user = db.prepare('SELECT id FROM users WHERE email=?').get(email)
      const name = String(req.body?.name || '').trim().slice(0, 40)
      if (!user) {
        if (!name) return res.status(400).json({ error: 'Enter your name' })
        if (req.body?.adult !== true) return res.status(400).json({ error: 'You need to be 18 or older' })
        if (db.prepare('SELECT 1 FROM users WHERE username=?').get(name))
          return res.status(400).json({ error: 'That name is taken' })
      }
      const t = Date.now()
      const row = db.prepare('SELECT * FROM email_codes WHERE email=?').get(email)
      if (row && t - Date.parse(row.sent_at) < RESEND_GAP_MS)
        return res.status(429).json({ error: 'Wait a few seconds before asking again' })
      const inWindow = row && t - Date.parse(row.window_start) < 3600 * 1000
      const sends = inWindow ? row.sends + 1 : 1
      if (sends > MAX_SENDS_PER_HOUR) return res.status(429).json({ error: 'Too many codes. Try again later' })

      const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
      const salt = randomBytes(16).toString('hex')
      const iso = new Date(t).toISOString()
      db.prepare(
        `INSERT INTO email_codes(email,code_hash,salt,name,expires_at,tries,sent_at,sends,window_start)
         VALUES(?,?,?,?,?,0,?,?,?)
         ON CONFLICT(email) DO UPDATE SET code_hash=excluded.code_hash, salt=excluded.salt, name=excluded.name,
           expires_at=excluded.expires_at, tries=0, sent_at=excluded.sent_at, sends=excluded.sends,
           window_start=excluded.window_start`,
      ).run(email, hashCode(code, salt), salt, user ? null : name, new Date(t + CODE_TTL_MS).toISOString(),
        iso, sends, inWindow ? row.window_start : iso)

      await sendMail({
        to: email,
        subject: `${code} is your CoStudy code`,
        text: `Your CoStudy code is ${code}. It works for 10 minutes.\n\nIf you did not ask for it, you can ignore this email.`,
        html: letter({
          title: code, code: true, lines: ['Enter this code to continue. It works for 10 minutes.'],
          foot: 'Didn’t ask for this? You can ignore it.',
        }),
      })
      const out = { sent: true, isNew: !user }
      if (process.env.MAIL_ECHO === '1') out.devCode = code // tests and local runs only
      res.json(out)
    } catch (e) {
      next(e)
    }
  })

  r.post('/auth/verify', (req, res) => {
    const email = norm(req.body?.email)
    const code = String(req.body?.code || '').trim()
    const row = db.prepare('SELECT * FROM email_codes WHERE email=?').get(email)
    if (!row) return res.status(400).json({ error: 'Ask for a new code' })
    if (Date.now() > Date.parse(row.expires_at)) return res.status(400).json({ error: 'This code has expired. Send again' })
    if (row.tries >= MAX_TRIES) return res.status(400).json({ error: 'Too many tries. Send again' })
    const a = Buffer.from(hashCode(code, row.salt))
    const b = Buffer.from(row.code_hash)
    if (!/^\d{6}$/.test(code) || a.length !== b.length || !timingSafeEqual(a, b)) {
      db.prepare('UPDATE email_codes SET tries=tries+1 WHERE email=?').run(email)
      return res.status(400).json({ error: 'That code is not right' })
    }
    db.prepare('DELETE FROM email_codes WHERE email=?').run(email)

    let user = db.prepare('SELECT id, username FROM users WHERE email=?').get(email)
    if (!user) {
      if (!row.name) return res.status(400).json({ error: 'Ask for a new code' })
      if (db.prepare('SELECT 1 FROM users WHERE username=?').get(row.name))
        return res.status(400).json({ error: 'That name is taken' })
      // No password: store a random one nobody knows, so the password login never matches
      const salt = randomBytes(16).toString('hex')
      const pass = scryptSync(randomBytes(32).toString('hex'), salt, 64).toString('hex')
      const ins = db
        .prepare('INSERT INTO users(username,pass_hash,salt,created_at,email,adult) VALUES(?,?,?,?,?,1)') // a code for a new address needs the 18+ box
        .run(row.name, pass, salt, now(), email)
      user = { id: ins.lastInsertRowid, username: row.name }
    }
    const token = randomBytes(24).toString('hex')
    db.prepare('INSERT INTO tokens(token,user_id,created_at) VALUES(?,?,?)').run(token, user.id, now())
    res.json({ token, username: user.username })
  })

  return r
}
