import { spawn } from 'node:child_process'
import { db } from './db.js'
import { safeFetchText } from './safe-fetch.js'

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

// Validate the question JSON the AI returns and keep only well-formed items
function validateAiQuestions(arr) {
  if (!Array.isArray(arr)) return null
  const out = []
  for (const q of arr) {
    if (typeof q?.stem !== 'string') continue
    if (!Array.isArray(q.options) || q.options.length !== 4) continue
    if (!q.options.every((x) => typeof x === 'string' && x.length > 0)) continue
    const a = Number(q.answer)
    if (!Number.isInteger(a) || a < 0 || a > 3) continue
    out.push({
      stem: q.stem,
      options: q.options,
      answer: a,
      explanation:
        typeof q.explanation === 'string' ? q.explanation.slice(0, 500) : '',
    })
  }
  return out.length ? out : null
}

function extractJsonArray(text) {
  if (!text) return null
  let s = text.trim()
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) s = fence[1].trim()
  const m = s.match(/\[\s*\{[\s\S]*\}\s*\]/)
  return m ? m[0] : null
}

// Generate questions with the local Claude Code CLI (claude -p). Set COSTUDY_AI=off to disable.
export async function generateQuestionsWithClaude(title, contentText, count) {
  if (process.env.COSTUDY_AI === 'off') return null
  if (!contentText || contentText.trim().length < 30) return null
  const prompt = `你是一个学习题出题助手。根据下面的"学习内容"，出 ${count} 道单选题。
要求：
- **题目顺序必须严格按原文顺序**：第 1 题考查正文最早的内容（开头/第一段），第 2 题往后推一段，依此类推；最后一题考查正文末尾。
- **不要跳跃**：相邻两题在原文中应来自相邻或邻近段落，不要绕回前面，也不要大跨度跳到后面。把内容均匀切成 ${count} 份，每题对应一份。
- 每题恰好 4 个选项；answer 是正确选项的下标（0-3 的整数）。
- 题目必须真实考查内容里写到的东西，不要编造、不要重复、不要凑数。
- 仅输出严格的 JSON 数组，不要 markdown 代码块、不要解释、不要前后文字。

【小节标题】${title}
【学习内容】
${contentText.slice(0, 12000)}

JSON 结构示例：
[
  {"stem":"…?","options":["A","B","C","D"],"answer":0,"explanation":"为什么对"}
]`
  return await new Promise((resolve) => {
    let proc
    try {
      proc = spawn(
        'claude',
        [
          '-p',
          '--output-format',
          'json',
          '--model',
          'haiku',
          '--no-session-persistence',
        ],
        { stdio: ['pipe', 'pipe', 'pipe'] },
      )
    } catch (e) {
      console.error('[ai] spawn claude failed:', e.message)
      return resolve(null)
    }
    const outChunks = []
    const errChunks = []
    const killTimer = setTimeout(() => {
      try {
        proc.kill('SIGTERM')
      } catch {}
    }, 180000)
    // Collect Buffers and call toString at the end, so multi-byte UTF-8 characters split across chunks stay intact
    proc.stdout.on('data', (d) => outChunks.push(d))
    proc.stderr.on('data', (d) => errChunks.push(d))
    proc.on('error', (e) => {
      clearTimeout(killTimer)
      console.error('[ai] claude proc error:', e.message)
      resolve(null)
    })
    proc.on('exit', () => {
      clearTimeout(killTimer)
      const stdout = Buffer.concat(outChunks).toString('utf8')
      const stderr = Buffer.concat(errChunks).toString('utf8')
      try {
        const outer = JSON.parse(stdout)
        if (outer.is_error) {
          console.error('[ai] claude returned error:', outer.result)
          return resolve(null)
        }
        const inner = typeof outer.result === 'string' ? outer.result : ''
        const arr = extractJsonArray(inner)
        const qs = arr ? validateAiQuestions(JSON.parse(arr)) : null
        if (qs)
          console.log(
            `[ai] "${title}" → ${qs.length} 题 ($${(outer.total_cost_usd ?? 0).toFixed(3)})`,
          )
        else
          console.error(
            '[ai] no valid questions parsed. raw:',
            inner.slice(0, 200),
            'stderr:',
            stderr.slice(0, 200),
          )
        resolve(qs)
      } catch (e) {
        console.error('[ai] outer JSON parse failed:', e.message)
        resolve(null)
      }
    })
    proc.stdin.write(prompt)
    proc.stdin.end()
  })
}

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
    let qs = await generateQuestionsWithClaude(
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
