import express from 'express'
import { db } from './db.js'
import { isBlocked } from './people.js'
import {
  now,
  auth,
  myPartnership,
  sessionPartnership,
  ensureParsed,
  completePiece,
  addPoints,
} from './lib.js'

export const playRouter = express.Router()

const ORDER = ['C', 'B', 'A', 'S'] // later is better
const worse = (a, b) => (ORDER.indexOf(a) <= ORDER.indexOf(b) ? a : b)

function rolesOf(partnership) {
  return { narrator: partnership.user_a, selector: partnership.user_b }
}
function uname(id) {
  return db.prepare('SELECT username FROM users WHERE id=?').get(id)?.username
}
function fullQuestions(pieceId) {
  return db
    .prepare('SELECT qjson FROM questions WHERE piece_id=? ORDER BY id')
    .all(pieceId)
    .map((r) => JSON.parse(r.qjson))
}
function roleFor(session, partnership, userId) {
  if (session.mode !== 'asymmetric_choice') return 'player'
  const r = rolesOf(partnership)
  return userId === r.narrator ? 'narrator' : 'selector'
}

// ============ A sends an invite: create the session as invited, wait for B ============
playRouter.post('/pieces/:id/play', auth, async (req, res, next) => {
  try {
    const modeInput = req.body?.mode
    const mode = ['asymmetric_choice', 'buzzer'].includes(modeInput)
      ? modeInput
      : 'co_choice'
    const p = myPartnership(req.userId)
    if (!p || p.status !== 'active')
      return res.status(400).json({ error: '请先绑定固定搭档' })
    if (isBlocked(p.user_a, p.user_b)) return res.status(403).json({ error: '暂时不能邀请对方' })
    const piece = db
      .prepare('SELECT * FROM pieces WHERE id=?')
      .get(req.params.id)
    if (!piece) return res.status(404).json({ error: 'piece 不存在' })
    const pr = db
      .prepare(
        'SELECT state FROM progress WHERE partnership_id=? AND piece_id=?',
      )
      .get(p.id, piece.id)
    if (!pr || pr.state === 'locked')
      return res.status(403).json({ error: '请先学完前面的部分' })

    await ensureParsed(piece) // Parse the section at invite time so the game starts faster

    // Reuse: (1) same piece, same mode and still invited returns the same session (idempotent)
    let s = db
      .prepare(
        "SELECT * FROM play_sessions WHERE partnership_id=? AND piece_id=? AND mode=? AND status='invited' ORDER BY id DESC LIMIT 1",
      )
      .get(p.id, piece.id, mode)
    // (2) A playing session is reused only if both sides were online recently; otherwise treat it as abandoned
    if (!s) {
      const playing = db
        .prepare(
          "SELECT * FROM play_sessions WHERE partnership_id=? AND piece_id=? AND mode=? AND status='playing' ORDER BY id DESC LIMIT 1",
        )
        .get(p.id, piece.id, mode)
      if (playing) {
        const STALE_MS = 30000
        const seen = (uid) => {
          const t = db
            .prepare(
              'SELECT last_seen FROM session_presence WHERE session_id=? AND user_id=?',
            )
            .get(playing.id, uid)?.last_seen
          return t ? Date.now() - new Date(t).getTime() < STALE_MS : false
        }
        if (seen(p.user_a) && seen(p.user_b)) {
          s = playing
        } else {
          // At least one side left long ago; mark this zombie session abandoned
          db.prepare(
            "UPDATE play_sessions SET status='finished', result_json=? WHERE id=?",
          ).run(
            JSON.stringify({
              mode: playing.mode,
              total: 0,
              abandoned: true,
              message: '中途离开，对局已废弃',
            }),
            playing.id,
          )
        }
      }
    }
    if (!s) {
      const r = db
        .prepare(
          "INSERT INTO play_sessions(partnership_id,piece_id,mode,status,invited_by,cur_q,cur_revealed,created_at) VALUES(?,?,?,'invited',?,0,0,?)",
        )
        .run(p.id, piece.id, mode, req.userId, now())
      s = db.prepare('SELECT * FROM play_sessions WHERE id=?').get(r.lastInsertRowid)
    }
    res.json({ sessionId: s.id })
  } catch (e) {
    next(e)
  }
})

// 60 seconds per question; on accept the total countdown is set from the question count
const SECONDS_PER_QUESTION = 60

// ============ B accepts the invite → playing ============
playRouter.post('/play/:sid/accept', auth, (req, res) => {
  const s = db.prepare('SELECT * FROM play_sessions WHERE id=?').get(req.params.sid)
  if (!s) return res.status(404).json({ error: '对局不存在' })
  const p = sessionPartnership(req.userId, s)
  if (!p || s.partnership_id !== p.id)
    return res.status(403).json({ error: '无权访问' })
  if (s.status !== 'invited')
    return res.status(400).json({ error: '对局状态不可接受' })
  if (s.invited_by === req.userId)
    return res.status(400).json({ error: '邀请发起方无需接受，等对方' })
  // Set the deadline when entering playing
  const full = fullQuestions(s.piece_id)
  const deadlineMs = Date.now() + full.length * SECONDS_PER_QUESTION * 1000
  db.prepare(
    "UPDATE play_sessions SET status='playing', deadline_at=? WHERE id=?",
  ).run(new Date(deadlineMs).toISOString(), s.id)
  res.json({ ok: true })
})

// Leave the session (called on navigation or page close); if both have left, close the room right away
playRouter.post('/play/:sid/leave', auth, (req, res) => {
  const s = db.prepare('SELECT * FROM play_sessions WHERE id=?').get(req.params.sid)
  if (!s) return res.json({ ok: true }) // Already gone counts as success
  const p = sessionPartnership(req.userId, s)
  if (!p || s.partnership_id !== p.id) return res.json({ ok: true })
  // Remove my presence record
  db.prepare('DELETE FROM session_presence WHERE session_id=? AND user_id=?').run(s.id, req.userId)
  // Only close playing sessions; invited ones follow the withdraw or decline flow
  if (s.status === 'playing') {
    const peerId = req.userId === p.user_a ? p.user_b : p.user_a
    const peerSeen = db
      .prepare('SELECT last_seen FROM session_presence WHERE session_id=? AND user_id=?')
      .get(s.id, peerId)?.last_seen
    const peerStale = !peerSeen || Date.now() - new Date(peerSeen).getTime() >= 5000
    if (peerStale) {
      db.prepare(
        "UPDATE play_sessions SET status='finished', result_json=? WHERE id=?",
      ).run(
        JSON.stringify({
          mode: s.mode,
          total: 0,
          abandoned: true,
          grade: 'C',
          message: '双方都离开了，对局已关闭',
        }),
        s.id,
      )
    }
  }
  res.json({ ok: true })
})

// The inviter withdraws (or the invitee declines)
playRouter.post('/play/:sid/cancel', auth, (req, res) => {
  const s = db.prepare('SELECT * FROM play_sessions WHERE id=?').get(req.params.sid)
  if (!s) return res.status(404).json({ error: '对局不存在' })
  const p = sessionPartnership(req.userId, s)
  if (!p || s.partnership_id !== p.id)
    return res.status(403).json({ error: '无权访问' })
  if (s.status !== 'invited')
    return res.status(400).json({ error: '只能撤销邀请中的对局' })
  db.prepare('DELETE FROM play_sessions WHERE id=?').run(s.id)
  res.json({ ok: true })
})

// Online means the peer polled /play within PRESENCE_WINDOW
const PRESENCE_WINDOW_MS = 8000

// ============ Session state (polled, trimmed by role) ============
playRouter.get('/play/:sid', auth, (req, res) => {
  let s = db.prepare('SELECT * FROM play_sessions WHERE id=?').get(req.params.sid)
  if (!s) return res.status(404).json({ error: '对局不存在' })
  const p = sessionPartnership(req.userId, s)
  if (!p || s.partnership_id !== p.id)
    return res.status(403).json({ error: '无权访问' })
  // Heartbeat: mark me online
  db.prepare(
    'INSERT OR REPLACE INTO session_presence(session_id,user_id,last_seen) VALUES(?,?,?)',
  ).run(s.id, req.userId, now())
  // Settle automatically on timeout
  s = autoFinalizeIfTimedOut(s, p)
  const role = roleFor(s, p, req.userId)
  const piece = db
    .prepare('SELECT id,title,material_id,content_text,source_url FROM pieces WHERE id=?')
    .get(s.piece_id)
  const r = rolesOf(p)
  const peerId = req.userId === p.user_a ? p.user_b : p.user_a
  const peerName = uname(peerId)
  const canSeeContent = true // Both sides can see the source text
  // Partner heartbeat: seen within the last 8 seconds counts as online
  const peerSeen = db
    .prepare('SELECT last_seen FROM session_presence WHERE session_id=? AND user_id=?')
    .get(s.id, peerId)?.last_seen
  const peerLastSeen = peerSeen ? new Date(peerSeen).getTime() : 0
  const peerOnline = peerLastSeen > 0 && Date.now() - peerLastSeen < PRESENCE_WINDOW_MS
  const peerLastSeenSec = peerLastSeen
    ? Math.floor((Date.now() - peerLastSeen) / 1000)
    : null

  if (s.status === 'finished')
    return res.json({
      status: 'finished',
      mode: s.mode,
      role,
      piece: { id: piece.id, title: piece.title, material_id: piece.material_id },
      result: JSON.parse(s.result_json),
    })

  if (s.status === 'invited')
    return res.json({
      status: 'invited',
      mode: s.mode,
      role,
      piece: { id: piece.id, title: piece.title, material_id: piece.material_id },
      iAmInviter: s.invited_by === req.userId,
      inviterName: uname(s.invited_by),
      peerName,
      peerOnline,
      peerLastSeenSec,
      deadline_at: s.deadline_at || null,
    })

  // playing
  const full = fullQuestions(s.piece_id)
  const total = full.length

  if (s.mode === 'buzzer') {
    const q = full[s.cur_q] || {}
    const buzzName = s.buzz_uid ? uname(s.buzz_uid) : null
    const myAns = db
      .prepare('SELECT choice,correct FROM play_answers WHERE session_id=? AND user_id=? AND q_index=?')
      .get(s.id, req.userId, s.cur_q)
    let reveal = null
    if (s.cur_revealed) {
      const answers = db
        .prepare('SELECT user_id,choice,correct FROM play_answers WHERE session_id=? AND q_index=? ORDER BY rowid ASC')
        .all(s.id, s.cur_q)
      const first = answers[0] || null
      const second = answers[1] || null
      reveal = {
        stem: q.stem,
        options: q.options,
        answer: q.answer,
        explanation: q.explanation || '',
        buzzName,
        firstUser: first ? uname(first.user_id) : null,
        firstChoice: first?.choice ?? null,
        firstCorrect: first?.correct === 1,
        secondUser: second ? uname(second.user_id) : null,
        secondChoice: second?.choice ?? null,
        secondCorrect: second?.correct === 1,
      }
    }
    // When the first player misses, tell both sides the wrong option so the frontend can strike it out
    let firstChoice = null
    if (s.buzz_wrong && !s.cur_revealed) {
      const fa = db
        .prepare('SELECT choice FROM play_answers WHERE session_id=? AND q_index=? ORDER BY rowid ASC LIMIT 1')
        .get(s.id, s.cur_q)
      firstChoice = fa?.choice ?? null
    }
    return res.json({
      status: 'playing',
      mode: s.mode,
      role: 'player',
      piece: {
        id: piece.id,
        title: piece.title,
        material_id: piece.material_id,
        source_url: piece.source_url || null,
        content_text: piece.content_text || '',
      },
      curQ: s.cur_q,
      total,
      question: { stem: q.stem, options: q.options },
      buzzUid: s.buzz_uid != null ? Number(s.buzz_uid) : null,
      buzzName,
      iAmBuzzer: !!s.buzz_uid && Number(s.buzz_uid) === req.userId,
      buzzWrong: !!s.buzz_wrong,
      firstChoice,
      myChoice: myAns?.choice ?? null,
      revealed: !!s.cur_revealed,
      iConfirmedNext: !!(s.next_uid && Number(s.next_uid) === req.userId),
      reveal,
      peerName,
      peerOnline,
      peerLastSeenSec,
      deadline_at: s.deadline_at || null,
    })
  }

  if (s.mode === 'asymmetric_choice') {
    // One question at a time: A sees the stem and picks A/B/C/D blind (relying on the partner reading the options); B sees the options and does not answer
    const q = full[s.cur_q] || {}
    const myAns = db
      .prepare(
        'SELECT choice,correct FROM play_answers WHERE session_id=? AND user_id=? AND q_index=?',
      )
      .get(s.id, r.narrator, s.cur_q)
    let reveal = null
    if (s.cur_revealed) {
      reveal = {
        stem: q.stem,
        options: q.options,
        answer: q.answer,
        narratorChoice: myAns?.choice ?? null,
        passed: myAns?.correct === 1,
        explanation: q.explanation || '',
      }
    }
    return res.json({
      status: 'playing',
      mode: s.mode,
      role,
      piece: {
        id: piece.id,
        title: piece.title,
        material_id: piece.material_id,
        source_url: piece.source_url || null,
        content_text: piece.content_text || '',
      },
      curQ: s.cur_q,
      total,
      // Only the reader (narrator) answers, picking ABCD blind; the one who sees the options (selector) only reads them to the partner
      iAnswer: role === 'narrator' && !s.cur_revealed,
      question:
        role === 'narrator' ? { stem: q.stem } : { options: q.options },
      myChoice: myAns?.choice ?? null,
      revealed: !!s.cur_revealed,
      reveal,
      peerName,
      peerOnline,
      peerLastSeenSec,
      deadline_at: s.deadline_at || null,
    })
  }

  // co_choice
  const mine = db
    .prepare('SELECT q_index FROM play_answers WHERE session_id=? AND user_id=?')
    .all(s.id, req.userId)
    .map((x) => x.q_index)
  const peerCount = db
    .prepare('SELECT COUNT(*) n FROM play_answers WHERE session_id=? AND user_id=?')
    .get(s.id, peerId).n
  // If the partner already missed this question, tell me the wrong option (to strike it). Never leak the correct one.
  const peerWrongRows = db
    .prepare(
      'SELECT q_index, choice FROM play_answers WHERE session_id=? AND user_id=? AND correct=0',
    )
    .all(s.id, peerId)
  const peerWrongs = {}
  for (const row of peerWrongRows) peerWrongs[row.q_index] = row.choice
  res.json({
    status: 'playing',
    mode: s.mode,
    role,
    piece: {
      id: piece.id,
      title: piece.title,
      material_id: piece.material_id,
      content_text: canSeeContent ? piece.content_text || '' : null,
    },
    total,
    iAnswer: true,
    questions: full.map((q) => ({ stem: q.stem, options: q.options })),
    myAnswered: mine,
    peerAnsweredCount: peerCount,
    peerWrongs,
    peerName,
    peerOnline,
    peerLastSeenSec,
    deadline_at: s.deadline_at || null,
  })
})

// ============ Answer ============
playRouter.post('/play/:sid/answer', auth, (req, res) => {
  let s = db.prepare('SELECT * FROM play_sessions WHERE id=?').get(req.params.sid)
  if (!s) return res.status(404).json({ error: '对局不存在' })
  const p = sessionPartnership(req.userId, s)
  if (!p || s.partnership_id !== p.id)
    return res.status(403).json({ error: '无权访问' })
  s = autoFinalizeIfTimedOut(s, p)
  if (s.status !== 'playing')
    return res.status(400).json({ error: '对局不可作答（可能已超时或结束）' })
  const r = rolesOf(p)
  const full = fullQuestions(s.piece_id)

  if (s.mode === 'buzzer') {
    if (s.cur_revealed) return res.status(400).json({ error: '本题已揭晓' })
    const { qIndex, choice } = req.body || {}
    if (qIndex !== s.cur_q) return res.status(400).json({ error: '请回答当前题' })
    if (!Number.isInteger(choice) || choice < 0 || choice > 3)
      return res.status(400).json({ error: '参数错误' })
    const correct = full[s.cur_q].answer === choice ? 1 : 0

    if (!s.buzz_uid) {
      // Clicking an option is a buzz: atomic claim so both sides cannot submit at once
      const claim = db.prepare(
        'UPDATE play_sessions SET buzz_uid=? WHERE id=? AND buzz_uid IS NULL'
      ).run(req.userId, s.id)
      if (claim.changes === 0) return res.status(400).json({ error: '搭档刚才抢先了' })
      db.prepare(
        'INSERT OR REPLACE INTO play_answers(session_id,user_id,q_index,choice,correct) VALUES(?,?,?,?,?)',
      ).run(s.id, req.userId, s.cur_q, choice, correct)
      if (correct) {
        db.prepare('UPDATE play_sessions SET cur_revealed=1 WHERE id=?').run(s.id)
      } else {
        db.prepare('UPDATE play_sessions SET buzz_wrong=1 WHERE id=?').run(s.id)
      }
      return res.json({ ok: true })
    }

    // Second chance: the first player missed, the second one answers
    if (Number(s.buzz_uid) !== req.userId && s.buzz_wrong) {
      db.prepare(
        'INSERT OR REPLACE INTO play_answers(session_id,user_id,q_index,choice,correct) VALUES(?,?,?,?,?)',
      ).run(s.id, req.userId, s.cur_q, choice, correct)
      db.prepare('UPDATE play_sessions SET cur_revealed=1 WHERE id=?').run(s.id)
      return res.json({ ok: true })
    }

    if (Number(s.buzz_uid) === req.userId) return res.status(400).json({ error: '你已经抢答了' })
    return res.status(400).json({ error: '等搭档答完' })
  }

  if (s.mode === 'asymmetric_choice') {
    if (req.userId !== r.narrator)
      return res.status(400).json({ error: '看选项的人不作答；让看题目的搭档来选' })
    if (s.cur_revealed)
      return res.status(400).json({ error: '本题已揭晓' })
    const { qIndex, choice } = req.body || {}
    if (qIndex !== s.cur_q)
      return res.status(400).json({ error: '请回答当前题' })
    if (!Number.isInteger(choice) || choice < 0 || choice > 3)
      return res.status(400).json({ error: '参数错误' })
    const correct = full[s.cur_q].answer === choice ? 1 : 0
    db.prepare(
      'INSERT OR REPLACE INTO play_answers(session_id,user_id,q_index,choice,correct) VALUES(?,?,?,?,?)',
    ).run(s.id, req.userId, s.cur_q, choice, correct)
    db.prepare('UPDATE play_sessions SET cur_revealed=1 WHERE id=?').run(s.id)
    return res.json({ ok: true })
  }

  // co_choice: keep the original behavior
  const { qIndex, choice } = req.body || {}
  if (qIndex == null || qIndex < 0 || qIndex >= full.length || choice == null)
    return res.status(400).json({ error: '参数错误' })
  const correct = full[qIndex].answer === choice ? 1 : 0
  db.prepare(
    'INSERT OR REPLACE INTO play_answers(session_id,user_id,q_index,choice,correct) VALUES(?,?,?,?,?)',
  ).run(s.id, req.userId, qIndex, choice, correct)
  res.json({ ok: true })
})

// ============ Next question (asymmetric and buzzer only) ============
playRouter.post('/play/:sid/next', auth, (req, res) => {
  let s = db.prepare('SELECT * FROM play_sessions WHERE id=?').get(req.params.sid)
  if (!s) return res.status(404).json({ error: '对局不存在' })
  const p = sessionPartnership(req.userId, s)
  if (!p || s.partnership_id !== p.id)
    return res.status(403).json({ error: '无权访问' })
  s = autoFinalizeIfTimedOut(s, p)
  if (s.mode !== 'asymmetric_choice' && s.mode !== 'buzzer')
    return res.status(400).json({ error: '该玩法不需要逐题推进' })
  if (s.status !== 'playing' || !s.cur_revealed)
    return res.status(400).json({ error: '当前题尚未揭晓或已超时' })
  const full = fullQuestions(s.piece_id)

  // Buzzer mode: both confirm; advance only after both have clicked
  if (s.mode === 'buzzer') {
    if (!s.next_uid) {
      db.prepare('UPDATE play_sessions SET next_uid=? WHERE id=?').run(req.userId, s.id)
      return res.json({ waiting: true })
    }
    if (s.next_uid && Number(s.next_uid) === req.userId) {
      return res.json({ waiting: true }) // Idempotent: already confirmed, waiting for the partner
    }
    // Both confirmed; move on
  }

  const nextIdx = s.cur_q + 1
  if (nextIdx >= full.length) {
    const result = s.mode === 'buzzer' ? finalizeBuzzer(s, p) : finalizeAsymmetric(s, p)
    return res.json({ result })
  }
  db.prepare(
    'UPDATE play_sessions SET cur_q=?, cur_revealed=0, buzz_uid=NULL, buzz_wrong=0, next_uid=NULL WHERE id=?',
  ).run(nextIdx, s.id)
  res.json({ ok: true, curQ: nextIdx })
})

function scoreUser(sid, uid, total) {
  const correct = db
    .prepare(
      'SELECT COUNT(*) n FROM play_answers WHERE session_id=? AND user_id=? AND correct=1',
    )
    .get(sid, uid).n
  return { correct, pct: total ? Math.round((correct / total) * 100) : 0 }
}
function buildReveal(sid, full) {
  return full.map((q, i) => {
    const picks = db
      .prepare(
        'SELECT user_id,choice FROM play_answers WHERE session_id=? AND q_index=?',
      )
      .all(sid, i)
    return {
      stem: q.stem,
      options: q.options,
      answer: q.answer,
      explanation: q.explanation || '',
      choices: Object.fromEntries(picks.map((x) => [uname(x.user_id), x.choice])),
    }
  })
}
function finalizeAsymmetric(s, p) {
  const r = rolesOf(p)
  const full = fullQuestions(s.piece_id)
  const total = full.length
  // The reading narrator is the one who answers
  const nar = scoreUser(s.id, r.narrator, total)
  const pct = nar.pct
  const grade = pct >= 90 ? 'S' : pct >= 70 ? 'A' : pct >= 50 ? 'B' : 'C'
  const result = {
    mode: s.mode,
    total,
    cooperative: true,
    passed: nar.correct,
    pct,
    grade,
    message: `你们配合答对 ${nar.correct}/${total}（看题的人盲选 ABCD，看选项的人报答案）`,
    reveal: buildReveal(s.id, full),
  }
  // Points reward: 100 base + 10 × correct answers
  const pointsAwarded = 100 + 10 * nar.correct
  result.pointsAwarded = pointsAwarded
  result.points = addPoints(p.id, pointsAwarded)
  db.prepare(
    "UPDATE play_sessions SET status='finished', result_json=? WHERE id=?",
  ).run(JSON.stringify(result), s.id)
  const piece = db.prepare('SELECT * FROM pieces WHERE id=?').get(s.piece_id)
  result.nextUnlocked = completePiece(p.id, piece, false)
  return result
}

function finalizeBuzzer(s, p) {
  const full = fullQuestions(s.piece_id)
  const total = full.length
  const scoreA = scoreUser(s.id, p.user_a, total)
  const scoreB = scoreUser(s.id, p.user_b, total)
  const totalCorrect = scoreA.correct + scoreB.correct
  const pct = total ? Math.round((totalCorrect / total) * 100) : 0
  const grade = pct >= 90 ? 'S' : pct >= 70 ? 'A' : pct >= 50 ? 'B' : 'C'
  const result = {
    mode: s.mode,
    total,
    players: [
      { name: uname(p.user_a), correct: scoreA.correct },
      { name: uname(p.user_b), correct: scoreB.correct },
    ],
    totalCorrect,
    pct,
    grade,
    message: `合计答对 ${totalCorrect}/${total}（${uname(p.user_a)} ${scoreA.correct} 题，${uname(p.user_b)} ${scoreB.correct} 题）`,
    reveal: buildReveal(s.id, full),
  }
  const pointsAwarded = 100 + 10 * totalCorrect
  result.pointsAwarded = pointsAwarded
  result.points = addPoints(p.id, pointsAwarded)
  db.prepare(
    "UPDATE play_sessions SET status='finished', result_json=? WHERE id=?",
  ).run(JSON.stringify(result), s.id)
  const piece = db.prepare('SELECT * FROM pieces WHERE id=?').get(s.piece_id)
  result.nextUnlocked = completePiece(p.id, piece, false)
  return result
}

// Settle on timeout: once the deadline passes, any GET or action triggers this
function autoFinalizeIfTimedOut(s, p) {
  if (s.status !== 'playing' || !s.deadline_at) return s
  if (new Date(s.deadline_at).getTime() > Date.now()) return s
  const r = rolesOf(p)
  const full = fullQuestions(s.piece_id)
  const total = full.length
  let result
  if (s.mode === 'asymmetric_choice') {
    const nar = scoreUser(s.id, r.narrator, total)
    result = {
      mode: s.mode,
      total,
      cooperative: true,
      passed: nar.correct,
      pct: total ? Math.round((nar.correct / total) * 100) : 0,
      grade: 'C',
      timedOut: true,
      message: `时间到，本关失败 · 已答对 ${nar.correct}/${total}`,
      reveal: buildReveal(s.id, full),
    }
  } else if (s.mode === 'buzzer') {
    const a = scoreUser(s.id, p.user_a, total)
    const b = scoreUser(s.id, p.user_b, total)
    result = {
      mode: s.mode,
      total,
      timedOut: true,
      players: [
        { name: uname(p.user_a), correct: a.correct },
        { name: uname(p.user_b), correct: b.correct },
      ],
      totalCorrect: a.correct + b.correct,
      grade: 'C',
      message: '时间到，本关失败',
      reveal: buildReveal(s.id, full),
    }
  } else {
    const a = scoreUser(s.id, p.user_a, total)
    const b = scoreUser(s.id, p.user_b, total)
    result = {
      mode: s.mode,
      total,
      timedOut: true,
      players: [
        { name: uname(p.user_a), correct: a.correct, pct: a.pct },
        { name: uname(p.user_b), correct: b.correct, pct: b.pct },
      ],
      avg: Math.round((a.pct + b.pct) / 2),
      gap: Math.abs(a.pct - b.pct),
      byAvg: 'C',
      capByGap: 'C',
      grade: 'C',
      message: '时间到，本关失败',
      reveal: buildReveal(s.id, full),
    }
  }
  // Failed: do not unlock the next section and give no points
  db.prepare(
    "UPDATE play_sessions SET status='finished', result_json=? WHERE id=?",
  ).run(JSON.stringify(result), s.id)
  return db.prepare('SELECT * FROM play_sessions WHERE id=?').get(s.id)
}

// ============ Results (co_choice only) ============
playRouter.post('/play/:sid/finish', auth, (req, res) => {
  let s = db.prepare('SELECT * FROM play_sessions WHERE id=?').get(req.params.sid)
  if (!s) return res.status(404).json({ error: '对局不存在' })
  const p = sessionPartnership(req.userId, s)
  if (!p || s.partnership_id !== p.id)
    return res.status(403).json({ error: '无权访问' })
  s = autoFinalizeIfTimedOut(s, p)
  if (s.status === 'finished')
    return res.json({ result: JSON.parse(s.result_json) })
  if (s.mode !== 'co_choice')
    return res.status(400).json({ error: '该玩法不需要手动结算' })
  const full = fullQuestions(s.piece_id)
  const total = full.length
  const a = scoreUser(s.id, p.user_a, total)
  const b = scoreUser(s.id, p.user_b, total)
  const ansA = db
    .prepare(
      'SELECT COUNT(DISTINCT q_index) n FROM play_answers WHERE session_id=? AND user_id=?',
    )
    .get(s.id, p.user_a).n
  const ansB = db
    .prepare(
      'SELECT COUNT(DISTINCT q_index) n FROM play_answers WHERE session_id=? AND user_id=?',
    )
    .get(s.id, p.user_b).n
  if (ansA < total || ansB < total)
    return res.status(400).json({ error: '双方都答完才能结算' })
  const avg = Math.round((a.pct + b.pct) / 2)
  const gap = Math.abs(a.pct - b.pct)
  const byAvg = avg >= 90 ? 'S' : avg >= 75 ? 'A' : avg >= 60 ? 'B' : 'C'
  const capByGap = gap <= 10 ? 'S' : gap <= 25 ? 'A' : gap <= 40 ? 'B' : 'C'
  const grade = worse(byAvg, capByGap)
  const result = {
    mode: s.mode,
    total,
    players: [
      { name: uname(p.user_a), correct: a.correct, pct: a.pct },
      { name: uname(p.user_b), correct: b.correct, pct: b.pct },
    ],
    avg,
    gap,
    byAvg,
    capByGap,
    grade,
    message:
      gap > 25
        ? `分差 ${gap} 偏大 → 等级被压到 ${grade}：一起进步才上分，别一个人 carry`
        : `分差 ${gap}，配合默契，继续保持`,
    reveal: buildReveal(s.id, full),
  }
  // Points reward: 100 base + 5 × both players' correct answers
  const pointsAwarded = 100 + 5 * (a.correct + b.correct)
  result.pointsAwarded = pointsAwarded
  result.points = addPoints(p.id, pointsAwarded)
  db.prepare(
    "UPDATE play_sessions SET status='finished', result_json=? WHERE id=?",
  ).run(JSON.stringify(result), s.id)
  const piece = db.prepare('SELECT * FROM pieces WHERE id=?').get(s.piece_id)
  result.nextUnlocked = completePiece(p.id, piece, false)
  res.json({ result })
})
