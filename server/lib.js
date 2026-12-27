import { db } from './db.js'
import { safeFetchText } from './safe-fetch.js'
import { generateQuestions } from './ai.js'

export const now = () => new Date().toISOString()

export function auth(req, res, next) {
  const t = (req.headers.authorization || '').replace('Bearer ', '')
  const row = db.prepare('SELECT user_id FROM tokens WHERE token=?').get(t)
  if (!row) return res.status(401).json({ error: '未登录' })
  req.userId = row.user_id
  next()
}

export function myPartnership(userId) {
  return db
    .prepare(
      'SELECT * FROM partnerships WHERE user_a=? OR user_b=? ORDER BY id DESC LIMIT 1',
    )
    .get(userId, userId)
}

// The pairing a play session belongs to, if this user is in it.
// Room pairings mean one user can be in several pairings, so sessions look up their own.
export function sessionPartnership(userId, session) {
  if (!session) return myPartnership(userId)
  const p = db.prepare('SELECT * FROM partnerships WHERE id=?').get(session.partnership_id)
  return p && (p.user_a === userId || p.user_b === userId) ? p : null
}

// Points: add and return the new total
export function addPoints(partnershipId, delta) {
  db.prepare('UPDATE partnerships SET points = points + ? WHERE id=?').run(
    delta,
    partnershipId,
  )
  return db
    .prepare('SELECT points FROM partnerships WHERE id=?')
    .get(partnershipId).points
}
export function getPoints(partnershipId) {
  return (
    db.prepare('SELECT points FROM partnerships WHERE id=?').get(partnershipId)
      ?.points || 0
  )
}

// Fetch the body text of one page (used when a link component is lazily parsed for this section)
export async function fetchSectionText(url) {
  const r = await safeFetchText(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (CoStudy/0.1)', Accept: 'text/html,*/*' },
  })
  if (!r.ok) return ''
  const html = r.text
  // Drop scripts, styles, nav, header and footer, then prefer <article>/<main>
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<nav[\s\S]*?<\/nav>/gi, '')
    .replace(/<header[\s\S]*?<\/header>/gi, '')
    .replace(/<footer[\s\S]*?<\/footer>/gi, '')
  const m = cleaned.match(/<(article|main)\b[^>]*>([\s\S]*?)<\/\1>/i)
  const body = m ? m[2] : cleaned
  return body
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// Stub questions (fallback): count scales with content length (about 100 characters per question, 3 to 20)
export function makeQuestions(componentTitle, contentText = '') {
  const len = (contentText || '').length
  const count = Math.max(4, Math.min(20, Math.ceil(len / 100)))
  return Array.from({ length: count }, (_, i) => ({
    stem: `关于「${componentTitle}」的第 ${i + 1} 题（占位，AI 未生成）`,
    options: ['选项 A', '选项 B', '选项 C', '选项 D'],
    answer: 1,
  }))
}

// Question generation lives in ai.js (pluggable provider: Claude CLI, Anthropic, OpenAI, OpenRouter, Ollama)
export { generateQuestions as generateQuestionsWithClaude } from './ai.js'

// Wait for the parse running elsewhere to finish; on timeout throw so the caller returns a 4xx
async function waitForParsed(pieceId, timeoutMs = 120000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const s = db
      .prepare('SELECT parse_status FROM pieces WHERE id=?')
      .get(pieceId)?.parse_status
    if (s === 'parsed') return
    if (s !== 'parsing')
      throw new Error('解析状态异常') // for example after a reset
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error('对方解析超时；请稍后重试')
}

// Lazy parse: the first time a piece is studied, fetch content and generate questions on demand; returns the questions
// Concurrency safe: parse_status='parsing' is an atomic claim; the loser waits for the result, so questions are never generated twice
export async function ensureParsed(piece) {
  // A link piece whose content was never fetched gets fetched now (only after the claim, so it is fetched once; see below)
  if (piece.parse_status === 'parsed') return loadQuestions(piece.id)
  if (piece.parse_status === 'parsing') {
    await waitForParsed(piece.id)
    return loadQuestions(piece.id)
  }
  // Try the atomic claim: pending → parsing
  const claim = db
    .prepare(
      "UPDATE pieces SET parse_status='parsing' WHERE id=? AND parse_status='pending'",
    )
    .run(piece.id)
  if (claim.changes !== 1) {
    // The other side claimed first; wait for its result
    await waitForParsed(piece.id)
    return loadQuestions(piece.id)
  }
  try {
    // Claim won: fetch content and run the AI
    if (!piece.content_text && piece.source_url) {
      const text = await fetchSectionText(piece.source_url)
      if (text) {
        db.prepare('UPDATE pieces SET content_text=? WHERE id=?').run(
          text,
          piece.id,
        )
        piece.content_text = text
      }
    }
    const len = (piece.content_text || '').length
    const count = Math.max(4, Math.min(20, Math.ceil(len / 100)))
    let qs = await generateQuestions(
      piece.title,
      piece.content_text || '',
      count,
    )
    if (!qs || qs.length === 0) {
      console.warn(
        `[ai] fallback to stub for "${piece.title}" (set COSTUDY_AI=off to silence)`,
      )
      qs = makeQuestions(piece.title, piece.content_text || '')
    }
    for (const q of qs)
      db.prepare('INSERT INTO questions(piece_id,qjson) VALUES(?,?)').run(
        piece.id,
        JSON.stringify(q),
      )
    db.prepare("UPDATE pieces SET parse_status='parsed' WHERE id=?").run(
      piece.id,
    )
  } catch (e) {
    // On error, return to pending so the next try is not stuck
    db.prepare("UPDATE pieces SET parse_status='pending' WHERE id=?").run(
      piece.id,
    )
    throw e
  }
  return loadQuestions(piece.id)
}

function loadQuestions(pieceId) {
  return db
    .prepare('SELECT qjson FROM questions WHERE piece_id=? ORDER BY id')
    .all(pieceId)
    .map((r) => JSON.parse(r.qjson))
}

// Complete or skip a piece: mark it and unlock the next
export function completePiece(partnershipId, piece, asSkipped = false) {
  const state = asSkipped ? 'skipped' : 'done'
  db.prepare(
    'UPDATE progress SET state=?, updated_at=? WHERE partnership_id=? AND piece_id=?',
  ).run(state, now(), partnershipId, piece.id)
  const next = db
    .prepare('SELECT id FROM pieces WHERE material_id=? AND seq=?')
    .get(piece.material_id, piece.seq + 1)
  if (next) {
    db.prepare(
      "UPDATE progress SET state='available', updated_at=? WHERE partnership_id=? AND piece_id=? AND state='locked'",
    ).run(now(), partnershipId, next.id)
  }
  return !!next
}
