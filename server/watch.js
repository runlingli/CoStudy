// "Email me when someone comes": a mail when a person opens a room on a chapter you watch
import express from 'express'
import { db } from './db.js'
import { auth, now } from './lib.js'
import { letter, sendMail, siteUrl } from './mail.js'
import { isBlocked } from './people.js'
import { loadPresets } from './presets.js'

export const watchRouter = express.Router()

const HOUR = 3600 * 1000
const GAP_MS = 6 * HOUR // at most one mail per chapter in this time
const LIFE_MS = 30 * 24 * HOUR // after this a watch ends by itself
const MAX_WATCHES = 20

export const isWatching = (userId, topicId, chapter) =>
  !!db
    .prepare('SELECT 1 FROM watches WHERE user_id=? AND topic_id=? AND chapter=? AND created_at>=?')
    .get(userId, topicId, chapter, new Date(Date.now() - LIFE_MS).toISOString())

watchRouter.post('/watch', auth, (req, res) => {
  const { topic, chapter, on } = req.body || {}
  if (on !== true) {
    db.prepare('DELETE FROM watches WHERE user_id=? AND topic_id=? AND chapter=?').run(req.userId, String(topic), Number(chapter))
    return res.json({ on: false })
  }
  const t = loadPresets().find((x) => x.id === topic)
  if (!t || !Number.isInteger(chapter) || !t.chunks[chapter]) return res.status(400).json({ error: 'Pick a topic and chapter' })
  if (!db.prepare('SELECT email FROM users WHERE id=?').get(req.userId).email)
    return res.status(400).json({ error: 'Your account has no email' })
  db.prepare('DELETE FROM watches WHERE created_at<?').run(new Date(Date.now() - LIFE_MS).toISOString())
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM watches WHERE user_id=?').get(req.userId)
  if (n >= MAX_WATCHES) return res.status(429).json({ error: 'You’re watching too many chapters' })
  db.prepare('INSERT OR IGNORE INTO watches(user_id,topic_id,chapter,created_at) VALUES(?,?,?,?)').run(req.userId, t.id, chapter, now())
  res.json({ on: true })
})

export function tellWatchers(topic, chapter, hostId, t = Date.now()) {
  const rows = db
    .prepare(
      `SELECT w.user_id, u.email FROM watches w JOIN users u ON u.id=w.user_id
        WHERE w.topic_id=? AND w.chapter=? AND w.user_id!=? AND w.created_at>=? AND u.email IS NOT NULL
          AND (w.mailed_at IS NULL OR w.mailed_at<?)`,
    )
    .all(topic.id, chapter, hostId, new Date(t - LIFE_MS).toISOString(), new Date(t - GAP_MS).toISOString())
  for (const w of rows) {
    if (isBlocked(w.user_id, hostId)) continue
    db.prepare('UPDATE watches SET mailed_at=? WHERE user_id=? AND topic_id=? AND chapter=?').run(
      new Date(t).toISOString(), w.user_id, topic.id, chapter,
    )
    const url = `${siteUrl()}/t/${topic.id}?c=${chapter}`
    const lines = [topic.title, `Chapter ${chapter + 1}, ${topic.chunks[chapter].title}`]
    sendMail({
      to: w.email,
      subject: `Someone’s waiting: ${topic.title}`,
      text: [...lines, '', `Join now: ${url}`, '', `You asked to hear when someone comes. Turn it off on the same page.`].join('\n'),
      html: letter({
        art: 'here', title: 'Someone’s waiting', lines, buttons: [['Join now', url]],
        foot: ['You asked to hear when someone comes.', 'Turn off', `${url}&off=1`],
      }),
    }).catch((e) => console.error('[mail]', e.message))
  }
}
