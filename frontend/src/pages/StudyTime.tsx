import { useEffect, useState } from 'react'
import { api } from '../api'
import { Avatar, spanOf } from '../ui'

interface Stats {
  today: number
  week: number
  days: { day: string; seconds: number }[]
  weeks: { start: string; seconds: number }[]
  sessions: { room: number; topic: string; chapter: string; peer: string; start: string; seconds: number }[]
}
// Calendar days arrive as YYYY-MM-DD; read them as local dates
const local = (day: string, plus = 0) => {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, m - 1, d + plus)
}
const short = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

// Time studied together: today and this week, the last seven days, earlier weeks, each session
export function StudyTime() {
  const [s, setS] = useState<Stats | null>(null)
  const [err, setErr] = useState('')
  const [limit, setLimit] = useState(20)
  useEffect(() => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
    api(`/study?tz=${encodeURIComponent(tz)}`).then(setS).catch((e) => setErr(e.message))
  }, [])
  if (err) return <p className="err">{err}</p>
  if (!s) return <p className="mt">Loading…</p>
  if (!s.sessions.length) return <p className="mt">Time you study with someone shows up here.</p>
  const max = Math.max(...s.days.map((d) => d.seconds), 1)
  const before = s.weeks.slice(1)
  while (before.length && !before[before.length - 1].seconds) before.pop()
  return (
    <div className="st">
      <dl className="sn2">
        <div><dt>Today</dt><dd>{spanOf(s.today)}</dd></div>
        <div><dt>This week</dt><dd>{spanOf(s.week)}</dd></div>
      </dl>
      <ul className="bars" aria-label="Last 7 days">
        {s.days.map((d, i) => (
          <li key={d.day} title={`${short(local(d.day))}, ${spanOf(d.seconds)}`}>
            <span>{d.seconds > 0 && spanOf(d.seconds)}</span>
            <i style={{ height: `${(d.seconds / max) * 130}px` }} />
            <b>{i === 6 ? 'Today' : local(d.day).toLocaleDateString('en-US', { weekday: 'short' })}</b>
          </li>
        ))}
      </ul>
      {before.length > 0 && (
        <>
          <h2>Earlier weeks</h2>
          <ul className="ru">
            {before.map((w) => (
              <li key={w.start}>
                <span>{short(local(w.start))} to {short(local(w.start, 6))}</span>
                <b>{spanOf(w.seconds)}</b>
              </li>
            ))}
          </ul>
        </>
      )}
      <h2>Sessions</h2>
      <ul className="hl">
        {s.sessions.slice(0, limit).map((x) => (
          <li key={`${x.room} ${x.start}`}>
            <div className="hr se2">
              <Avatar who={1} name={x.peer} cls="sm" />
              <div className="hn">
                <b>{x.chapter}</b>
                <span>{x.topic}, <bdi>{x.peer}</bdi></span>
              </div>
              <span className="du2">{spanOf(x.seconds)}</span>
              <span className="dt">{short(new Date(x.start))}</span>
            </div>
          </li>
        ))}
      </ul>
      {s.sessions.length > limit && (
        <button type="button" className="b2 more" onClick={() => setLimit(limit + 20)}>Show more</button>
      )}
    </div>
  )
}
