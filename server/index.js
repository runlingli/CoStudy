import express from 'express'
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import os from 'node:os'
import { db } from './db.js'
import {
  now,
  auth,
  myPartnership,
  ensureParsed,
  completePiece,
  addPoints,
  getPoints,
} from './lib.js'
import { playRouter } from './play.js'
import { roomsRouter } from './rooms.js'
import { emailAuthRouter } from './email-auth.js'
import { peopleRouter, isBlocked } from './people.js'
import { plansRouter } from './plans.js'
import { studyRouter } from './study.js'
import { hourRouter } from './study-hour.js'
import { watchRouter } from './watch.js'
import { accountRouter } from './account.js'
import { startReminders } from './reminders.js'
import { validZone } from './mail.js'
import { safeFetchText } from './safe-fetch.js'
import { listPresets, importPreset } from './presets.js'

const here = dirname(fileURLToPath(import.meta.url))
const app = express()
app.use(express.json({ limit: '2mb' }))

// API request log: method path → status (ms)
app.use('/api', (req, res, next) => {
  const t0 = Date.now()
  res.on('finish', () => {
    const ms = Date.now() - t0
    const tag = res.statusCode >= 500 ? '✖' : res.statusCode >= 400 ? '·' : '✓'
    console.log(`${tag} ${req.method} ${req.originalUrl} → ${res.statusCode} (${ms}ms)`)
  })
  next()
})

function hash(pw, salt) {
  return scryptSync(pw, salt, 64).toString('hex')
}

// ---- Link fetching: get the page HTML, extract TOC links, headings and body text ----
async function fetchLinkContent(url) {
  try {
    const r = await safeFetchText(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) CoStudy/0.1',
        Accept: 'text/html,*/*',
      },
    })
    if (!r.ok) return { ok: false, reason: r.reason }
    const html = r.text
    const cleaned = html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
    const headings = [
      ...cleaned.matchAll(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi),
    ]
      .map((m) =>
        m[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(),
      )
      .filter((t) => t.length > 1 && t.length < 80)
    const links = extractInternalLinks(cleaned, url)
    const text = cleaned
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    return { ok: true, headings, links, text }
  } catch (e) {
    return { ok: false, reason: e.message }
  }
}

// Extract every same-origin <a> as {href,label} (document order, deduplicated)
function extractInternalLinks(html, baseUrl) {
  let baseHost
  try {
    baseHost = new URL(baseUrl).host
  } catch {
    return []
  }
  const out = []
  const seen = new Set()
  const aRe = /<a\b[^>]*\bhref\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi
  let m
  while ((m = aRe.exec(html)) !== null) {
    let href = m[1]
    const label = m[2]
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (!label || label.length > 80) continue
    if (/^(#|javascript:|mailto:|tel:)/i.test(href)) continue
    try {
      const u = new URL(href, baseUrl)
      if (u.host !== baseHost) continue
      href = u.pathname + u.search
    } catch {
      continue
    }
    if (href === '/' || href === '') continue
    const k = label + '|' + href
    if (seen.has(k)) continue
    seen.add(k)
    out.push({ href, label })
    if (out.length >= 500) break
  }
  return out
}

// Find the "table of contents cluster": group by first path segment and take the largest group as the TOC
function pickTocCluster(links) {
  const groups = new Map()
  for (const l of links) {
    const seg = (l.href.split('/').filter(Boolean)[0] || '').toLowerCase()
    if (!seg) continue
    if (!groups.has(seg)) groups.set(seg, [])
    groups.get(seg).push(l)
  }
  let best = []
  for (const [, arr] of groups) if (arr.length > best.length) best = arr
  return best
}

// ---- "AI rough split" stub: returns chunks=[{title, pieces:[{title, source_url?, content_text?}]}] ----
function splitMaterial({ sourceType, sourceValue, fetched, materialTitle }) {
  // 1) Link with TOC: group into chunks by the second URL segment (chapter name)
  if (sourceType === 'link' && fetched?.links?.length) {
    const cluster = pickTocCluster(fetched.links)
    if (cluster.length >= 5) {
      const seenLabel = new Set()
      const byChunk = new Map() // Keep first-seen order
      let total = 0
      for (const l of cluster) {
        if (seenLabel.has(l.label)) continue
        seenLabel.add(l.label)
        const segs = l.href.split('/').filter(Boolean)
        let chunkKey = ''
        if (segs.length >= 3) {
          try {
            chunkKey = decodeURIComponent(segs[1])
          } catch {
            chunkKey = segs[1]
          }
        }
        if (!chunkKey) chunkKey = materialTitle
        let abs = null
        try {
          abs = new URL(l.href, sourceValue).toString()
        } catch {}
        if (!byChunk.has(chunkKey)) byChunk.set(chunkKey, [])
        byChunk.get(chunkKey).push({ title: l.label, source_url: abs })
        total++
        if (total >= 100) break
      }
      return [...byChunk.entries()].map(([title, pieces]) => ({ title, pieces }))
    }
  }
  // 2) Text: multi-level Markdown headings, # becomes a chunk and ## a piece
  if (sourceValue) {
    const lines = sourceValue.split(/\r?\n/)
    const heads = []
    lines.forEach((l, i) => {
      const m = l.match(/^(#{1,6})\s+(.+)$/)
      if (m) heads.push({ level: m[1].length, title: m[2].trim(), idx: i })
    })
    const haveH1 = heads.some((h) => h.level === 1)
    const haveH2 = heads.some((h) => h.level === 2)
    if (haveH1 && haveH2) {
      const chunks = []
      let cur = null
      for (let k = 0; k < heads.length; k++) {
        const h = heads[k]
        if (h.level === 1) {
          cur = { title: h.title, pieces: [] }
          chunks.push(cur)
        } else if (h.level === 2 && cur) {
          const start = h.idx + 1
          const end = k + 1 < heads.length ? heads[k + 1].idx : lines.length
          const body = lines.slice(start, end).join('\n').trim()
          cur.pieces.push({ title: h.title.slice(0, 80), content_text: body })
        }
      }
      const filtered = chunks.filter((c) => c.pieces.length)
      if (filtered.length) return filtered
    }
    if (heads.length >= 1) {
      // Single-level headings: each heading is a piece, all in one default chunk
      const pieces = []
      for (let k = 0; k < heads.length; k++) {
        const h = heads[k]
        const start = h.idx + 1
        const end = k + 1 < heads.length ? heads[k + 1].idx : lines.length
        const body = lines.slice(start, end).join('\n').trim()
        pieces.push({ title: h.title.slice(0, 80), content_text: body })
      }
      return [{ title: materialTitle, pieces }]
    }
    // No headings: split by length
    if (sourceValue.length > 200) {
      const n = Math.min(6, Math.max(2, Math.ceil(sourceValue.length / 1500)))
      const per = Math.ceil(sourceValue.length / n)
      const pieces = []
      for (let i = 0; i < n; i++) {
        const chunk = sourceValue.slice(i * per, (i + 1) * per)
        const first =
          chunk.split(/[。.!?！？\n]/)[0].slice(0, 40).trim() ||
          `部分 ${i + 1}`
        pieces.push({ title: first, content_text: chunk })
      }
      return [{ title: materialTitle, pieces }]
    }
  }
  // 3) Fallback: one chunk with one piece
  return [
    {
      title: materialTitle,
      pieces: [
        {
          title: materialTitle,
          source_url: sourceType === 'link' ? sourceValue : null,
          content_text: sourceType === 'text' ? sourceValue : null,
        },
      ],
    },
  ]
}

// ================= API =================

app.post('/api/register', (req, res) => {
  const { username, password } = req.body || {}
  if (!username || !password)
    return res.status(400).json({ error: '用户名/密码必填' })
  if (db.prepare('SELECT 1 FROM users WHERE username=?').get(username))
    return res.status(400).json({ error: '用户名已存在' })
  const salt = randomBytes(16).toString('hex')
  const r = db
    .prepare(
      'INSERT INTO users(username,pass_hash,salt,created_at) VALUES(?,?,?,?)',
    )
    .run(username, hash(password, salt), salt, now())
  const token = randomBytes(24).toString('hex')
  db.prepare('INSERT INTO tokens(token,user_id,created_at) VALUES(?,?,?)').run(
    token,
    r.lastInsertRowid,
    now(),
  )
  res.json({ token, username })
})

// Local demo login: only when started with DEMO_LOGIN=1, and only from this machine (the server listens on the LAN too).
// Lets you open any existing account without its password, e.g. two windows as two partners.
const isLocal = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)
app.get('/api/demo', (req, res) => {
  if (process.env.DEMO_LOGIN !== '1' || !isLocal(req)) return res.json({ enabled: false, users: [] })
  const users = db.prepare('SELECT username FROM users ORDER BY id').all().map((u) => u.username)
  res.json({ enabled: true, users })
})
app.post('/api/demo-login', (req, res) => {
  if (process.env.DEMO_LOGIN !== '1' || !isLocal(req)) return res.status(403).json({ error: '演示登录未开启' })
  const u = db.prepare('SELECT * FROM users WHERE username=?').get((req.body || {}).username)
  if (!u) return res.status(400).json({ error: '用户不存在' })
  const token = randomBytes(24).toString('hex')
  db.prepare('INSERT INTO tokens(token,user_id,created_at) VALUES(?,?,?)').run(token, u.id, now())
  res.json({ token, username: u.username })
})

app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {}
  const u = db.prepare('SELECT * FROM users WHERE username=?').get(username)
  if (!u) return res.status(400).json({ error: '用户不存在' })
  const ok =
    Buffer.from(hash(password, u.salt)).length ===
      Buffer.from(u.pass_hash).length &&
    timingSafeEqual(Buffer.from(hash(password, u.salt)), Buffer.from(u.pass_hash))
  if (!ok) return res.status(400).json({ error: '密码错误' })
  const token = randomBytes(24).toString('hex')
  db.prepare('INSERT INTO tokens(token,user_id,created_at) VALUES(?,?,?)').run(
    token,
    u.id,
    now(),
  )
  res.json({ token, username: u.username })
})

// Logout: invalidate the current token and close every playing session in this user's partnership
app.post('/api/logout', auth, (req, res) => {
  const p = myPartnership(req.userId)
  if (p && p.status === 'active') {
    const playings = db
      .prepare(
        "SELECT id FROM play_sessions WHERE partnership_id=? AND status='playing'",
      )
      .all(p.id)
    for (const s of playings) {
      // Clear this user's presence in the session right away and mark the session abandoned
      db.prepare(
        'DELETE FROM session_presence WHERE session_id=? AND user_id=?',
      ).run(s.id, req.userId)
      db.prepare(
        "UPDATE play_sessions SET status='finished', result_json=? WHERE id=?",
      ).run(
        JSON.stringify({
          mode: '',
          total: 0,
          abandoned: true,
          grade: 'C',
          message: '一方退出登录，对局已关闭',
        }),
        s.id,
      )
    }
  }
  // Invalidate the token on the server immediately as well
  const t = (req.headers.authorization || '').replace('Bearer ', '')
  if (t) db.prepare('DELETE FROM tokens WHERE token=?').run(t)
  res.json({ ok: true })
})

app.get('/api/me', auth, (req, res) => {
  const u = db.prepare('SELECT id,username,reliability,adult,email IS NOT NULL AS mail FROM users WHERE id=?').get(req.userId)
  const p = myPartnership(req.userId)
  let partner = null
  if (p && p.status === 'active') {
    const otherId = p.user_a === req.userId ? p.user_b : p.user_a
    partner = db.prepare('SELECT username FROM users WHERE id=?').get(otherId)
  }
  res.json({
    user: u,
    partnership: p
      ? {
          id: p.id,
          status: p.status,
          invite_code: p.invite_code,
          points: p.points ?? 0,
        }
      : null,
    partner,
    points: p?.points ?? 0,
  })
})

// The browser's time zone, for the times in emails
app.post('/api/me/tz', auth, (req, res) => {
  if (!validZone(req.body?.tz)) return res.status(400).json({ error: 'Bad time zone' })
  db.prepare('UPDATE users SET tz=? WHERE id=?').run(req.body.tz, req.userId)
  res.json({ ok: true })
})

app.post('/api/partner/create', auth, (req, res) => {
  if (myPartnership(req.userId))
    return res.status(400).json({ error: '已有搭档关系' })
  const code = randomBytes(3).toString('hex').toUpperCase()
  db.prepare(
    'INSERT INTO partnerships(user_a,invite_code,status,created_at) VALUES(?,?,?,?)',
  ).run(req.userId, code, 'pending', now())
  res.json({ invite_code: code })
})

// Cancel my own invite that is still pending (the way out when it gets stuck)
app.post('/api/partner/cancel', auth, (req, res) => {
  const mine = myPartnership(req.userId)
  if (!mine || mine.status !== 'pending')
    return res.status(400).json({ error: '没有待确认的邀请可取消' })
  if (mine.user_a !== req.userId)
    return res.status(400).json({ error: '只有发起方能取消' })
  db.prepare('DELETE FROM partnerships WHERE id=?').run(mine.id)
  res.json({ ok: true })
})

app.post('/api/partner/join', auth, (req, res) => {
  const { code } = req.body || {}
  // One case is allowed: my own invite is also only pending, so cancel mine and join theirs
  const mine = myPartnership(req.userId)
  if (mine && mine.status === 'pending' && mine.user_a === req.userId) {
    db.prepare('DELETE FROM partnerships WHERE id=?').run(mine.id)
  } else if (mine) {
    return res.status(400).json({ error: '已有搭档关系' })
  }
  const p = db
    .prepare("SELECT * FROM partnerships WHERE invite_code=? AND status='pending'")
    .get((code || '').toUpperCase())
  if (!p || isBlocked(p.user_a, req.userId)) return res.status(400).json({ error: '邀请码无效' })
  if (p.user_a === req.userId)
    return res.status(400).json({ error: '不能和自己绑定' })
  db.prepare("UPDATE partnerships SET user_b=?, status='active' WHERE id=?").run(
    req.userId,
    p.id,
  )
  res.json({ ok: true })
})

// Pending game invites for the global notice: incoming and the ones I sent
app.get('/api/invites', auth, (req, res) => {
  const p = myPartnership(req.userId)
  if (!p || p.status !== 'active')
    return res.json({ incoming: [], outgoing: [] })
  const rows = db
    .prepare(
      `SELECT s.id AS session_id, s.mode, s.invited_by, s.piece_id,
              pc.title AS piece_title, pc.material_id
         FROM play_sessions s
         JOIN pieces pc ON pc.id = s.piece_id
        WHERE s.partnership_id=? AND s.status='invited'
        ORDER BY s.id DESC`,
    )
    .all(p.id)
  const incoming = []
  const outgoing = []
  for (const r of rows) {
    const item = {
      session_id: r.session_id,
      mode: r.mode,
      piece_title: r.piece_title,
      material_id: r.material_id,
      inviter_name: db
        .prepare('SELECT username FROM users WHERE id=?')
        .get(r.invited_by)?.username,
    }
    if (r.invited_by === req.userId) outgoing.push(item)
    else incoming.push(item)
  }
  res.json({ incoming, outgoing })
})

app.get('/api/materials', auth, (req, res) => {
  const p = myPartnership(req.userId)
  if (!p || p.status !== 'active') return res.json({ materials: [] })
  const list = db
    .prepare(
      'SELECT id,title,source_type,user_note,created_at FROM materials WHERE partnership_id=? ORDER BY id DESC',
    )
    .all(p.id)
  res.json({ materials: list })
})

app.get('/api/presets', auth, (req, res) => {
  res.json({ presets: listPresets() })
})

app.post('/api/presets/:id/import', auth, (req, res, next) => {
  try {
    const p = myPartnership(req.userId)
    if (!p || p.status !== 'active')
      return res.status(400).json({ error: '请先绑定固定搭档' })
    const id = importPreset(req.params.id, p.id, req.userId)
    if (!id) return res.status(404).json({ error: '没有这个学习包' })
    res.json({ id })
  } catch (e) {
    next(e)
  }
})

app.post('/api/materials', auth, async (req, res, next) => {
  try {
    const p = myPartnership(req.userId)
    if (!p || p.status !== 'active')
      return res.status(400).json({ error: '请先绑定固定搭档' })
    const { title, sourceType, sourceValue, note } = req.body || {}
    if (!title || !sourceValue)
      return res.status(400).json({ error: '标题与内容/链接必填' })
    const r = db
      .prepare(
        'INSERT INTO materials(partnership_id,owner_id,title,source_type,source_value,user_note,created_at) VALUES(?,?,?,?,?,?,?)',
      )
      .run(
        p.id,
        req.userId,
        title,
        sourceType === 'link' ? 'link' : 'text',
        sourceValue,
        note || '',
        now(),
      )
    const materialId = r.lastInsertRowid

    // Links fetch the first page for the TOC; text uses the original content directly
    let fetched = null
    if (sourceType === 'link') {
      const got = await fetchLinkContent(sourceValue)
      if (got.ok) fetched = got
      else console.log('[material] 抓取失败：', got.reason)
    }
    const chunks = splitMaterial({
      sourceType,
      sourceValue,
      fetched,
      materialTitle: title,
    })

    let pieceSeq = 1
    for (let ci = 0; ci < chunks.length; ci++) {
      const ch = chunks[ci]
      const cr = db
        .prepare(
          'INSERT INTO chunks(material_id,seq,title,created_at) VALUES(?,?,?,?)',
        )
        .run(materialId, ci + 1, ch.title.slice(0, 80), now())
      for (const pc of ch.pieces) {
        const pr2 = db
          .prepare(
            'INSERT INTO pieces(material_id,chunk_id,seq,title,source_url,content_text,parse_status,created_at) VALUES(?,?,?,?,?,?,?,?)',
          )
          .run(
            materialId,
            cr.lastInsertRowid,
            pieceSeq,
            pc.title.slice(0, 120),
            pc.source_url || null,
            pc.content_text || null,
            'pending',
            now(),
          )
        db.prepare(
          'INSERT INTO progress(partnership_id,piece_id,state,updated_at) VALUES(?,?,?,?)',
        ).run(p.id, pr2.lastInsertRowid, pieceSeq === 1 ? 'available' : 'locked', now())
        pieceSeq++
      }
    }
    res.json({ id: materialId })
  } catch (e) {
    next(e)
  }
})

app.get('/api/materials/:id', auth, (req, res) => {
  const p = myPartnership(req.userId)
  if (!p || p.status !== 'active')
    return res.status(400).json({ error: '请先绑定固定搭档' })
  const m = db
    .prepare('SELECT * FROM materials WHERE id=? AND partnership_id=?')
    .get(req.params.id, p.id)
  if (!m) return res.status(404).json({ error: '资料不存在' })
  const chunks = db
    .prepare('SELECT id,seq,title FROM chunks WHERE material_id=? ORDER BY seq')
    .all(m.id)
  const pieces = db
    .prepare(
      'SELECT id,chunk_id,seq,title,parse_status FROM pieces WHERE material_id=? ORDER BY seq',
    )
    .all(m.id)
    .map((pc) => {
      const pr = db
        .prepare(
          'SELECT state FROM progress WHERE partnership_id=? AND piece_id=?',
        )
        .get(p.id, pc.id)
      // Whether this piece has a pending game invite in the partnership (from me or the partner)
      const invited = db
        .prepare(
          "SELECT id, invited_by, mode FROM play_sessions WHERE partnership_id=? AND piece_id=? AND status='invited' ORDER BY id DESC LIMIT 1",
        )
        .get(p.id, pc.id)
      // Whether there is an in-progress session to resume (either side can come back if they left before both finished)
      const playing = db
        .prepare(
          "SELECT id, mode, deadline_at, cur_q, cur_revealed FROM play_sessions WHERE partnership_id=? AND piece_id=? AND status='playing' ORDER BY id DESC LIMIT 1",
        )
        .get(p.id, pc.id)
      let resume = null
      if (playing) {
        // Close only when both sides entered the session and both expired, so a fresh invite nobody has opened is not killed by mistake
        const STALE_MS = 30000
        const lastSeen = (uid) =>
          db
            .prepare(
              'SELECT last_seen FROM session_presence WHERE session_id=? AND user_id=?',
            )
            .get(playing.id, uid)?.last_seen || null
        const seenA = lastSeen(p.user_a)
        const seenB = lastSeen(p.user_b)
        const isStale = (t) =>
          !t || Date.now() - new Date(t).getTime() >= STALE_MS
        // At least one side entered at some point, and both are expired or offline, so treat it as both having left
        const bothOffline = (seenA || seenB) && isStale(seenA) && isStale(seenB)
        const dl = playing.deadline_at
          ? new Date(playing.deadline_at).getTime()
          : null
        if (bothOffline) {
          db.prepare(
            "UPDATE play_sessions SET status='finished', result_json=? WHERE id=?",
          ).run(
            JSON.stringify({
              mode: playing.mode,
              total: 0,
              abandoned: true,
              grade: 'C',
              message: '双方都离开了，对局已关闭',
            }),
            playing.id,
          )
        } else if (!dl || dl > Date.now()) {
          const totalQ = db
            .prepare('SELECT COUNT(*) n FROM questions WHERE piece_id=?')
            .get(pc.id).n
          if (playing.mode === 'asymmetric_choice' || playing.mode === 'buzzer') {
            // Advance in sync: both share cur_q; questions done = cur_q (+1 if the current one is revealed)
            const progress = playing.cur_q + (playing.cur_revealed ? 1 : 0)
            resume = {
              session_id: playing.id,
              mode: playing.mode,
              total: totalQ,
              progress,
            }
          } else {
            // co_choice: each player counts separately
            const peerId = req.userId === p.user_a ? p.user_b : p.user_a
            const mineDone = db
              .prepare(
                'SELECT COUNT(DISTINCT q_index) n FROM play_answers WHERE session_id=? AND user_id=?',
              )
              .get(playing.id, req.userId).n
            const peerDone = db
              .prepare(
                'SELECT COUNT(DISTINCT q_index) n FROM play_answers WHERE session_id=? AND user_id=?',
              )
              .get(playing.id, peerId).n
            resume = {
              session_id: playing.id,
              mode: playing.mode,
              total: totalQ,
              mine_done: mineDone,
              peer_done: peerDone,
            }
          }
        }
      }
      const skip = db
        .prepare(
          'SELECT requester_id FROM skip_requests WHERE partnership_id=? AND piece_id=?',
        )
        .get(p.id, pc.id)
      // History: how many questions this pair has answered on this section before
      const totalQ = db
        .prepare('SELECT COUNT(*) n FROM questions WHERE piece_id=?')
        .get(pc.id).n
      const attempted = db
        .prepare(
          `SELECT COUNT(DISTINCT a.q_index) AS n FROM play_answers a
             JOIN play_sessions s ON s.id = a.session_id
            WHERE s.partnership_id=? AND s.piece_id=?`,
        )
        .get(p.id, pc.id).n
      return {
        ...pc,
        state: pr?.state || 'locked',
        progress:
          totalQ > 0 && attempted > 0
            ? { attempted, total: totalQ }
            : null,
        pending_invite: invited
          ? {
              session_id: invited.id,
              invited_by: invited.invited_by,
              mode: invited.mode,
              from_me: invited.invited_by === req.userId,
            }
          : null,
        pending_skip: skip
          ? {
              requester_id: skip.requester_id,
              from_me: skip.requester_id === req.userId,
            }
          : null,
        pending_resume: resume,
      }
    })
  const grouped = chunks.map((c) => ({
    ...c,
    pieces: pieces.filter((pc) => pc.chunk_id === c.id),
  }))
  // Seq that is currently available (the frontend uses it to price "jump here")
  const cur = db
    .prepare(
      "SELECT seq FROM pieces JOIN progress ON progress.piece_id = pieces.id WHERE progress.partnership_id=? AND progress.state='available' AND pieces.material_id=?",
    )
    .get(p.id, m.id)
  // A pair can have only one pending jump at a time
  const jump = db
    .prepare(
      'SELECT id, target_piece_id, requester_id, cost FROM jump_requests WHERE partnership_id=?',
    )
    .get(p.id)
  res.json({
    material: {
      id: m.id,
      title: m.title,
      source_type: m.source_type,
      source_value: m.source_value,
      user_note: m.user_note,
    },
    chunks: grouped,
    currentSeq: cur?.seq ?? null,
    points: getPoints(p.id),
    pending_jump: jump
      ? {
          id: jump.id,
          target_piece_id: jump.target_piece_id,
          cost: jump.cost,
          requester_id: jump.requester_id,
          from_me: jump.requester_id === req.userId,
        }
      : null,
  })
})

// Delete material: cascade through pieces, questions, progress, sessions, skip requests and chunks
app.delete('/api/materials/:id', auth, (req, res) => {
  const p = myPartnership(req.userId)
  if (!p || p.status !== 'active')
    return res.status(400).json({ error: '请先绑定固定搭档' })
  const m = db
    .prepare('SELECT id FROM materials WHERE id=? AND partnership_id=?')
    .get(req.params.id, p.id)
  if (!m) return res.status(404).json({ error: '资料不存在' })
  const pieceIds = db
    .prepare('SELECT id FROM pieces WHERE material_id=?')
    .all(m.id)
    .map((x) => x.id)
  if (pieceIds.length) {
    const ph = pieceIds.map(() => '?').join(',')
    const sessionIds = db
      .prepare(`SELECT id FROM play_sessions WHERE piece_id IN (${ph})`)
      .all(...pieceIds)
      .map((x) => x.id)
    if (sessionIds.length) {
      const sp = sessionIds.map(() => '?').join(',')
      db.prepare(`DELETE FROM play_answers WHERE session_id IN (${sp})`).run(
        ...sessionIds,
      )
      db.prepare(`DELETE FROM play_sessions WHERE id IN (${sp})`).run(
        ...sessionIds,
      )
    }
    db.prepare(`DELETE FROM questions WHERE piece_id IN (${ph})`).run(
      ...pieceIds,
    )
    db.prepare(`DELETE FROM progress WHERE piece_id IN (${ph})`).run(
      ...pieceIds,
    )
    db.prepare(`DELETE FROM skip_requests WHERE piece_id IN (${ph})`).run(
      ...pieceIds,
    )
  }
  db.prepare('DELETE FROM pieces WHERE material_id=?').run(m.id)
  db.prepare('DELETE FROM chunks WHERE material_id=?').run(m.id)
  db.prepare('DELETE FROM materials WHERE id=?').run(m.id)
  res.json({ ok: true })
})

// Lazy parse (for a future "study one section without a game" flow; games already parse lazily)
app.post('/api/pieces/:id/start', auth, async (req, res, next) => {
  try {
    const p = myPartnership(req.userId)
    if (!p || p.status !== 'active')
      return res.status(400).json({ error: '请先绑定固定搭档' })
    const piece = db
      .prepare('SELECT * FROM pieces WHERE id=?')
      .get(req.params.id)
    if (!piece) return res.status(404).json({ error: '不存在' })
    const pr = db
      .prepare(
        'SELECT state FROM progress WHERE partnership_id=? AND piece_id=?',
      )
      .get(p.id, piece.id)
    if (!pr || pr.state === 'locked')
      return res.status(403).json({ error: '请先学完前面的部分' })
    const qs = await ensureParsed(piece)
    res.json({ questions: qs })
  } catch (e) {
    next(e)
  }
})

app.post('/api/pieces/:id/complete', auth, (req, res) => {
  const p = myPartnership(req.userId)
  if (!p || p.status !== 'active')
    return res.status(400).json({ error: '请先绑定固定搭档' })
  const piece = db.prepare('SELECT * FROM pieces WHERE id=?').get(req.params.id)
  if (!piece) return res.status(404).json({ error: '不存在' })
  const nextUnlocked = completePiece(p.id, piece, false)
  res.json({ ok: true, nextUnlocked })
})

// ============ Skip vote ============
// One side asks, which writes to skip_requests
app.post('/api/pieces/:id/skip/request', auth, (req, res) => {
  const p = myPartnership(req.userId)
  if (!p || p.status !== 'active')
    return res.status(400).json({ error: '请先绑定固定搭档' })
  const piece = db.prepare('SELECT * FROM pieces WHERE id=?').get(req.params.id)
  if (!piece) return res.status(404).json({ error: '不存在' })
  const pr = db
    .prepare('SELECT state FROM progress WHERE partnership_id=? AND piece_id=?')
    .get(p.id, piece.id)
  if (pr?.state === 'done' || pr?.state === 'skipped')
    return res.status(400).json({ error: '本节已完成，无需跳过' })
  db.prepare(
    'INSERT OR REPLACE INTO skip_requests(partnership_id,piece_id,requester_id,created_at) VALUES(?,?,?,?)',
  ).run(p.id, piece.id, req.userId, now())
  res.json({ ok: true })
})

// The requester cancels their own request
app.post('/api/pieces/:id/skip/cancel', auth, (req, res) => {
  const p = myPartnership(req.userId)
  if (!p) return res.status(400).json({ error: '无搭档' })
  db.prepare(
    'DELETE FROM skip_requests WHERE partnership_id=? AND piece_id=? AND requester_id=?',
  ).run(p.id, req.params.id, req.userId)
  res.json({ ok: true })
})

// The partner agrees: mark skipped and unlock the next one
app.post('/api/pieces/:id/skip/approve', auth, (req, res) => {
  const p = myPartnership(req.userId)
  if (!p) return res.status(400).json({ error: '无搭档' })
  const piece = db.prepare('SELECT * FROM pieces WHERE id=?').get(req.params.id)
  if (!piece) return res.status(404).json({ error: '不存在' })
  const sr = db
    .prepare(
      'SELECT requester_id FROM skip_requests WHERE partnership_id=? AND piece_id=?',
    )
    .get(p.id, piece.id)
  if (!sr) return res.status(400).json({ error: '没有跳过申请' })
  if (sr.requester_id === req.userId)
    return res.status(400).json({ error: '不能同意自己发起的申请' })
  db.prepare(
    'DELETE FROM skip_requests WHERE partnership_id=? AND piece_id=?',
  ).run(p.id, piece.id)
  const nextUnlocked = completePiece(p.id, piece, true)
  res.json({ ok: true, nextUnlocked })
})

// The partner declines: delete the request
app.post('/api/pieces/:id/skip/decline', auth, (req, res) => {
  const p = myPartnership(req.userId)
  if (!p) return res.status(400).json({ error: '无搭档' })
  db.prepare(
    'DELETE FROM skip_requests WHERE partnership_id=? AND piece_id=?',
  ).run(p.id, req.params.id)
  res.json({ ok: true })
})

// ============ Fast forward (spend points to skip several sections) ============
const JUMP_FLAT_COST = 100   // Same fixed price whether you jump one section or ten

function currentAvailableSeq(partnershipId, materialId) {
  return (
    db
      .prepare(
        "SELECT seq FROM pieces JOIN progress ON progress.piece_id = pieces.id WHERE progress.partnership_id=? AND progress.state='available' AND pieces.material_id=?",
      )
      .get(partnershipId, materialId)?.seq ?? null
  )
}

// Request a fast forward to a section (the target must be locked; after approval every locked section before T unlocks too)
app.post('/api/jump/request', auth, (req, res) => {
  const p = myPartnership(req.userId)
  if (!p || p.status !== 'active')
    return res.status(400).json({ error: '请先绑定固定搭档' })
  const { targetPieceId } = req.body || {}
  const target = db.prepare('SELECT * FROM pieces WHERE id=?').get(targetPieceId)
  if (!target) return res.status(404).json({ error: '目标节不存在' })
  const tgtState = db
    .prepare('SELECT state FROM progress WHERE partnership_id=? AND piece_id=?')
    .get(p.id, target.id)?.state
  if (tgtState !== 'locked')
    return res.status(400).json({ error: '只能跳到尚未解锁的节' })
  const cost = JUMP_FLAT_COST
  if (getPoints(p.id) < cost)
    return res.status(400).json({ error: `积分不够：需要 ${cost} 分` })
  db.prepare(
    `INSERT INTO jump_requests(partnership_id,target_piece_id,requester_id,cost,created_at)
     VALUES(?,?,?,?,?)
     ON CONFLICT(partnership_id) DO UPDATE SET
       target_piece_id=excluded.target_piece_id,
       requester_id=excluded.requester_id,
       cost=excluded.cost,
       created_at=excluded.created_at`,
  ).run(p.id, target.id, req.userId, cost, now())
  res.json({ ok: true, cost })
})

app.post('/api/jump/:reqId/approve', auth, (req, res) => {
  const p = myPartnership(req.userId)
  if (!p) return res.status(400).json({ error: '无搭档' })
  const jr = db
    .prepare('SELECT * FROM jump_requests WHERE id=? AND partnership_id=?')
    .get(req.params.reqId, p.id)
  if (!jr) return res.status(404).json({ error: '申请不存在' })
  if (jr.requester_id === req.userId)
    return res.status(400).json({ error: '不能同意自己的申请' })
  const target = db
    .prepare('SELECT * FROM pieces WHERE id=?')
    .get(jr.target_piece_id)
  const tgtState = db
    .prepare('SELECT state FROM progress WHERE partnership_id=? AND piece_id=?')
    .get(p.id, target.id)?.state
  if (tgtState !== 'locked') {
    db.prepare('DELETE FROM jump_requests WHERE id=?').run(jr.id)
    return res.status(400).json({ error: '目标已解锁，申请失效' })
  }
  if (getPoints(p.id) < jr.cost)
    return res.status(400).json({ error: '积分不够，申请失效' })
  // Deduct points; unlock only the target, sections in between stay locked
  addPoints(p.id, -jr.cost)
  db.prepare(
    `UPDATE progress SET state='available', updated_at=?
       WHERE partnership_id=? AND state='locked' AND piece_id=?`,
  ).run(now(), p.id, target.id)
  db.prepare('DELETE FROM jump_requests WHERE id=?').run(jr.id)
  res.json({ ok: true, remainingPoints: getPoints(p.id) })
})

// Requester withdraws / partner declines (same endpoint)
app.post('/api/jump/:reqId/cancel', auth, (req, res) => {
  const p = myPartnership(req.userId)
  if (!p) return res.status(400).json({ error: '无搭档' })
  db.prepare(
    'DELETE FROM jump_requests WHERE id=? AND partnership_id=?',
  ).run(req.params.reqId, p.id)
  res.json({ ok: true })
})

// Game mode routes
app.use('/api', playRouter)
app.use('/api', roomsRouter)
app.use('/api', emailAuthRouter())
app.use('/api', peopleRouter)
app.use('/api', plansRouter)
app.use('/api', studyRouter)
app.use('/api', hourRouter)
app.use('/api', watchRouter)
app.use('/api', accountRouter)

// Turn any uncaught error into readable JSON and log the request context and stack
app.use('/api', (err, req, res, _next) => {
  console.error(`[API ERROR] ${req.method} ${req.originalUrl}`)
  console.error('  body:', JSON.stringify(req.body))
  console.error(err?.stack || err)
  res.status(500).json({ error: err?.message || '服务器内部错误' })
})

// ---- serve built frontend (single port, LAN reachable) ----
const dist = join(here, '..', 'frontend', 'dist')
if (existsSync(dist)) {
  app.use(express.static(dist))
  app.get('*', (_req, res) => res.sendFile(join(dist, 'index.html')))
}

startReminders()

const PORT = process.env.PORT || 3000
app.listen(PORT, '0.0.0.0', () => {
  const ips = Object.values(os.networkInterfaces())
    .flat()
    .filter((n) => n && n.family === 'IPv4' && !n.internal)
    .map((n) => n.address)
  console.log(`\nCoStudy server running (db: ${process.env.COSTUDY_DB || 'server/data/costudy.db'})`)
  console.log(`  Local:    http://localhost:${PORT}`)
  ips.forEach((ip) => console.log(`  Network:  http://${ip}:${PORT}`))
  console.log()
})
