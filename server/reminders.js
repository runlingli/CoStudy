// Reminder emails for booked rooms, sent when check-in opens: both people, or someone a study hour left without a partner
import { db } from './db.js'
import { letter, mailTime, oneLine, sendMail, siteUrl } from './mail.js'
import { pairHours } from './study-hour.js'
import { topicById } from './rooms.js'

const MIN = 60 * 1000
export const REMIND_MS = 10 * MIN
const LATE_MS = 5 * MIN // after a restart, a reminder later than this is no use
const MAX_TRIES = 3

export async function sendDueReminders({ t = Date.now(), send = sendMail } = {}) {
  const rooms = db
    .prepare("SELECT * FROM rooms WHERE stage='lobby' AND (guest_id IS NOT NULL OR hour=1) AND starts_at<=? AND starts_at>=?")
    .all(new Date(t + REMIND_MS).toISOString(), new Date(t - LATE_MS).toISOString())
  const jobs = []
  for (const r of rooms) {
    const topic = topicById(r.topic_id)
    if (!topic) continue
    for (const [id, here, peerId] of [[r.host_id, r.host_here, r.guest_id], [r.guest_id, r.guest_here, r.host_id]]) {
      if (!id) continue
      const u = db.prepare('SELECT email,tz FROM users WHERE id=?').get(id)
      if (here || !u?.email) continue
      const sent = db.prepare('SELECT * FROM room_mail WHERE room_id=? AND user_id=?').get(r.id, id)
      if (sent && (sent.sent_at || sent.tries >= MAX_TRIES)) continue
      // Claim before sending, so an overlapping run cannot send it twice
      db.prepare(
        `INSERT INTO room_mail(room_id,user_id,tries,sent_at) VALUES(?,?,1,?)
         ON CONFLICT(room_id,user_id) DO UPDATE SET tries=tries+1, sent_at=excluded.sent_at`,
      ).run(r.id, id, new Date(t).toISOString())
      const peer = peerId ? `with ${oneLine(db.prepare('SELECT username FROM users WHERE id=?').get(peerId)?.username)}` : 'waiting for a partner'
      const left = Math.round((Date.parse(r.starts_at) - t) / MIN)
      const chapter = `Chapter ${r.chapter + 1}, ${topic.chunks[r.chapter]?.title || ''}`
      const url = `${siteUrl()}/room/${r.id}`
      const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: u.tz || 'UTC', timeZoneName: 'short' })
      jobs.push(
        send({
          to: u.email,
          subject: `${clock.format(new Date(r.starts_at))} ${peer}: ${topic.title}`,
          text: [
            mailTime(r.starts_at, u.tz),
            `${topic.title}, chapter ${r.chapter + 1}, ${topic.chunks[r.chapter]?.title || ''}`,
            peer, '',
            `Your room is open: ${url}`,
          ].join('\n'),
          html: letter({
            art: 'soon',
            title: left > 0 ? `Starts in ${left} minute${left === 1 ? '' : 's'}` : 'Starting now',
            lines: [topic.title, chapter, peer],
            buttons: [['Go to the room', url], ['Can’t make it', `${siteUrl()}/`, true]],
            foot: 'You booked this on CoStudy.',
          }),
        }).catch((e) => {
          console.error('[mail] reminder', e.message)
          db.prepare('UPDATE room_mail SET sent_at=NULL WHERE room_id=? AND user_id=?').run(r.id, id)
        }),
      )
    }
  }
  await Promise.all(jobs)
  return jobs.length
}

export function startReminders() {
  const run = async () => {
    try {
      pairHours() // first, so the new rooms get their reminder in the same run
      await sendDueReminders()
    } catch (e) {
      console.error('[reminders]', e)
    }
  }
  run()
  return setInterval(run, 30 * 1000)
}
