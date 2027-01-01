import { useEffect, useState } from 'react'
import { api } from '../api'
import { Avatar, clean, spanOf } from '../ui'

interface Stats {
  days: { day: string }[] // the last one is today
  weeks: { start: string; seconds: number; days: number[] }[] // newest first, Monday to Sunday
  sessions: { room: number; topic: string; chapter: string; peer: string; start: string; from: string; to: string; seconds: number }[]
}
// Calendar days arrive as YYYY-MM-DD; moving between them is plain UTC arithmetic
const shift = (day: string, n: number) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10)
const short = (day: string) => new Date(day).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

const Arrow = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
    <path d={d} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

// Time studied together, one week at a time. Tap a day to see only that day.
export function StudyTime() {
  const [s, setS] = useState<Stats | null>(null)
  const [err, setErr] = useState('')
  const [back, setBack] = useState(0) // weeks ago
  const [pick, setPick] = useState(-1) // 0 is Monday, -1 is the whole week
  useEffect(() => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    api(`/study?tz=${encodeURIComponent(tz)}`).then(setS).catch((e) => setErr(e.message))
  }, [])
  if (err) return <p className="err">{err}</p>
  if (!s) return <p className="mt">Loading…</p>

  const week = s.weeks[back]
  const today = s.days[s.days.length - 1].day
  const name = (i: number) => (shift(week.start, i) === today ? 'Today' : WEEK[i])
  const max = Math.max(30 * 60, ...week.days)
  const [from, to] = pick < 0 ? [week.start, shift(week.start, 6)] : [shift(week.start, pick), shift(week.start, pick)]
  const list = s.sessions.filter((x) => x.from <= to && x.to >= from)
  const label =
    pick >= 0
      ? name(pick) === 'Today' ? 'Today' : `${WEEK[pick]}, ${short(from)}`
      : back === 0 ? 'This week' : back === 1 ? 'Last week' : `${short(from)} to ${short(to)}`
  const go = (n: number) => { setBack(n); setPick(-1) }

  return (
    <>
      <div className="tm11">
        <button type="button" className="ar11" aria-label="Earlier week" disabled={!s.weeks.slice(back + 1).some((w) => w.seconds)} onClick={() => go(back + 1)}>
          <Arrow d="M14.5 6l-6 6 6 6" />
        </button>
        <p role="status"><span>{label}</span><b>{spanOf(pick < 0 ? week.seconds : week.days[pick])}</b></p>
        <button type="button" className="ar11" aria-label="Later week" disabled={!back} onClick={() => go(back - 1)}>
          <Arrow d="M9.5 6l6 6-6 6" />
        </button>
      </div>
      <ul className="ba11">
        {week.days.map((sec, i) => (
          <li key={i}>
            <button
              type="button"
              className={pick === i ? 'on' : pick >= 0 ? 'dm' : ''}
              aria-pressed={pick === i}
              aria-label={`${name(i)}, ${spanOf(sec)}`}
              disabled={!sec}
              onClick={() => setPick(pick === i ? -1 : i)}
            >
              <span><i style={{ height: sec ? `${Math.max(8, Math.round((sec / max) * 100))}%` : 4 }} /></span>
              <b>{name(i)}</b>
            </button>
          </li>
        ))}
      </ul>
      <ul className="pe ts11">
        {list.map((x) => (
          <li key={`${x.room} ${x.start}`}>
            <Avatar who={1} name={x.peer} />
            <span className="ht9"><b>{x.chapter}</b><small>{x.topic}, <bdi>{clean(x.peer)}</bdi></small></span>
            <em>{spanOf(x.seconds)}</em>
            <time>{short(x.from)}</time>
          </li>
        ))}
      </ul>
    </>
  )
}
