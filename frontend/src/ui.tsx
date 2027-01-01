import { useEffect, useState, type ReactNode } from 'react'
import { api } from './api'

// Avatar outlines from the design: blue is always you, orange is always the other person
const SHAPE = ['M95.4 50.0L95.0 52.4L94.0 54.6L92.5 56.7L90.7 58.7L88.9 60.4L87.3 62.1L86.1 63.9L85.3 65.7L85.0 67.8L84.9 70.1L84.9 72.7L84.8 75.3L84.4 77.9L83.5 80.2L82.1 82.1L80.2 83.5L77.9 84.4L75.3 84.8L72.7 84.9L70.2 84.9L67.8 85.0L65.7 85.3L63.9 86.1L62.1 87.3L60.4 88.9L58.7 90.7L56.7 92.5L54.6 94.0L52.4 95.0L50.0 95.4L47.6 95.0L45.4 94.0L43.3 92.5L41.3 90.7L39.6 88.9L37.9 87.3L36.1 86.1L34.3 85.3L32.2 85.0L29.9 84.9L27.3 84.9L24.7 84.8L22.1 84.4L19.8 83.5L17.9 82.1L16.5 80.2L15.6 77.9L15.2 75.3L15.1 72.7L15.1 70.1L15.0 67.8L14.7 65.7L13.9 63.9L12.7 62.1L11.1 60.4L9.3 58.7L7.5 56.7L6.0 54.6L5.0 52.4L4.6 50.0L5.0 47.6L6.0 45.4L7.5 43.3L9.3 41.3L11.1 39.6L12.7 37.9L13.9 36.1L14.7 34.3L15.0 32.2L15.1 29.9L15.1 27.3L15.2 24.7L15.6 22.1L16.5 19.8L17.9 17.9L19.8 16.5L22.1 15.6L24.7 15.2L27.3 15.1L29.8 15.1L32.2 15.0L34.3 14.7L36.1 13.9L37.9 12.7L39.6 11.1L41.3 9.3L43.3 7.5L45.4 6.0L47.6 5.0L50.0 4.6L52.4 5.0L54.6 6.0L56.7 7.5L58.7 9.3L60.4 11.1L62.1 12.7L63.9 13.9L65.7 14.7L67.8 15.0L70.2 15.1L72.7 15.1L75.3 15.2L77.9 15.6L80.2 16.5L82.1 17.9L83.5 19.8L84.4 22.1L84.8 24.7L84.9 27.3L84.9 29.9L85.0 32.2L85.3 34.3L86.1 36.1L87.3 37.9L88.9 39.6L90.7 41.3L92.5 43.3L94.0 45.4L95.0 47.6Z', 'M85.5 50.0L85.6 51.9L85.9 53.8L86.3 55.7L86.8 57.8L87.4 60.0L88.0 62.4L88.6 64.8L89.0 67.4L89.2 70.0L89.2 72.6L88.9 75.2L88.2 77.8L87.3 80.2L85.9 82.4L84.3 84.3L82.4 85.9L80.2 87.3L77.8 88.2L75.2 88.9L72.6 89.2L70.0 89.2L67.4 89.0L64.8 88.6L62.4 88.0L60.0 87.4L57.8 86.8L55.7 86.3L53.8 85.9L51.9 85.6L50.0 85.5L48.1 85.6L46.2 85.9L44.3 86.3L42.2 86.8L40.0 87.4L37.6 88.0L35.2 88.6L32.6 89.0L30.0 89.2L27.4 89.2L24.8 88.9L22.2 88.2L19.8 87.3L17.6 85.9L15.7 84.3L14.1 82.4L12.7 80.2L11.8 77.8L11.1 75.2L10.8 72.6L10.8 70.0L11.0 67.4L11.4 64.8L12.0 62.4L12.6 60.0L13.2 57.8L13.7 55.7L14.1 53.8L14.4 51.9L14.5 50.0L14.4 48.1L14.1 46.2L13.7 44.3L13.2 42.2L12.6 40.0L12.0 37.6L11.4 35.2L11.0 32.6L10.8 30.0L10.8 27.4L11.1 24.8L11.8 22.2L12.7 19.8L14.1 17.6L15.7 15.7L17.6 14.1L19.8 12.7L22.2 11.8L24.8 11.1L27.4 10.8L30.0 10.8L32.6 11.0L35.2 11.4L37.6 12.0L40.0 12.6L42.2 13.2L44.3 13.7L46.2 14.1L48.1 14.4L50.0 14.5L51.9 14.4L53.8 14.1L55.7 13.7L57.8 13.2L60.0 12.6L62.4 12.0L64.8 11.4L67.4 11.0L70.0 10.8L72.6 10.8L75.2 11.1L77.8 11.8L80.2 12.7L82.4 14.1L84.3 15.7L85.9 17.6L87.3 19.8L88.2 22.2L88.9 24.8L89.2 27.4L89.2 30.0L89.0 32.6L88.6 35.2L88.0 37.6L87.4 40.0L86.8 42.2L86.3 44.3L85.9 46.2L85.6 48.1Z']

// Usernames can be anything; strip invisible and control characters so layout stays sane
export function clean(raw: string | null | undefined): string {
  if (!raw) return 'Unnamed'
  const s = raw
    .normalize('NFC')
    .replace(/[\p{Cc}\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/gu, '')
    .replace(/(\p{M}{2})\p{M}+/gu, '$1')
    .trim()
  return /[^\s\u200D\uFE0F]/u.test(s) ? s : 'Unnamed'
}

// First letter (or Han character, or emoji) for the avatar
export function lead(n: string): string {
  const m = n.match(/\p{Script=Han}/u) || n.match(/[\p{L}\p{N}]/u)
  if (m) return m[0].toUpperCase().length === 1 ? m[0].toUpperCase() : m[0]
  const seg =
    typeof Intl !== 'undefined' && 'Segmenter' in Intl
      ? [...new Intl.Segmenter().segment(n)].map((x) => x.segment)
      : [...n]
  return seg.find((g) => /\p{Extended_Pictographic}/u.test(g)) || '?'
}

export function Avatar({ who, name, cls = '' }: { who: 0 | 1; name: string; cls?: string }) {
  return (
    <svg className={`av a${who} ${cls}`} viewBox="0 0 100 100" aria-hidden="true">
      <path d={SHAPE[who]} />
      <text x="50" y="51" textAnchor="middle" dominantBaseline="central" fontSize="32" fontWeight="500">
        {lead(clean(name))}
      </text>
    </svg>
  )
}

export function Logo() {
  return (
    <svg viewBox="0 0 100 100" aria-hidden="true">
      <circle cx="28" cy="20" r="12" fill="var(--me)" />
      <circle cx="72" cy="20" r="12" fill="var(--he)" />
      <path d="M47 50C37 40 20 38 9 42Q5 43 5 48V80Q5 86 11 84C23 81 37 83 47 91Z" fill="var(--me)" />
      <path d="M53 50C63 40 80 38 91 42Q95 43 95 48V80Q95 86 89 84C77 81 63 83 53 91Z" fill="var(--he)" />
    </svg>
  )
}

export const SearchIcon = () => (
  <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
    <circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" strokeWidth="2" />
    <path d="M15.5 15.5L21 21" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  </svg>
)
export const BackIcon = () => (
  <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
    <path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)
export const PlusIcon = () => (
  <svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true">
    <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  </svg>
)
export const CloseIcon = () => (
  <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
    <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
  </svg>
)

// Dark mode follows the system the first time, then remembers the user's own choice
const DARK_KEY = 'costudy.dark'
export function useDark(): [boolean, (v: boolean) => void] {
  const [dark, setDark] = useState<boolean>(() => {
    const saved = localStorage.getItem(DARK_KEY)
    if (saved !== null) return saved === '1'
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
  })
  const set = (v: boolean) => {
    localStorage.setItem(DARK_KEY, v ? '1' : '0')
    setDark(v)
  }
  useEffect(() => {
    document.body.style.background = dark ? '#262833' : '#FCFCFA'
  }, [dark])
  return [dark, set]
}

// Art: light and night versions of the hero, field tiles and seat scenes
export const art = (dark: boolean) => {
  const t = dark ? 'd' : 'l'
  return {
    hero: `/art/hero-${t}.webp`,
    field: (i: number) => `/art/f${i}-${t}.webp`,
    seat: (i: number) => `/art/seat${i}-${t}.webp`,
  }
}
export const SCENE_ART = [0, 1, 2, 3, 4].map((i) => `/art/scene${i}.webp`)
export const FIELD_TINT_DARK = ['#33405A', '#3D3A56', '#4A3A41', '#474033', '#42384E', '#34463F', '#3F3D40', '#30454C']

export function Pane({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  return (
    <div className="ov" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="pn" role="dialog" aria-modal="true" aria-label={label}>
        <button type="button" className="xx" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </button>
        {children}
      </div>
    </div>
  )
}

export const RULES: [string, string][] = [
  ['Finish on time', '+1'],
  ['Up to 5 minutes late', '−2'],
  ['5 to 10 minutes late', '−5'],
  ['Cancel in the last hour', '−10'],
  ['Leave halfway', '−10'],
  ['No-show', '−20'],
]

export const MoreIcon = () => (
  <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="currentColor">
    <circle cx="5" cy="12" r="2" />
    <circle cx="12" cy="12" r="2" />
    <circle cx="19" cy="12" r="2" />
  </svg>
)
const NextIcon = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
    <path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

// Your own pane: history, reliability, blocked people, dark mode, log out, delete account
type Blocked = { id: number; name: string }
export function YouPane({ name, dark, setDark, onClose, onHistory, onSignOut }: {
  name: string
  dark: boolean
  setDark: (v: boolean) => void
  onClose: () => void
  onHistory: () => void
  onSignOut: () => void
}) {
  const [step, setStep] = useState<'you' | 'rely' | 'blocked' | 'delete' | 'deleted'>('you')
  const [score, setScore] = useState<number | null>(null)
  const [rounds, setRounds] = useState<number | null>(null)
  const [blocked, setBlocked] = useState<Blocked[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const loadBlocked = () => api('/people').then((d) => setBlocked(d.blocked))
  useEffect(() => {
    const fail = (e: Error) => setErr(e.message)
    api('/reliability').then((d) => setScore(d.score)).catch(fail)
    api('/history').then((d) => setRounds(d.rounds.length)).catch(fail)
    loadBlocked().catch(fail)
  }, [])
  const act = async (path: string, body: object, then: () => unknown) => {
    setBusy(true)
    setErr('')
    try {
      await api(path, body)
      await then()
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const close = step === 'deleted' ? onSignOut : onClose
  const label = { you: 'You', rely: 'Reliability', blocked: 'Blocked', delete: 'Delete account', deleted: 'Delete account' }[step]
  return (
    <Pane label={label} onClose={close}>
      {step === 'you' && (
        <>
          <h2><bdi>{clean(name)}</bdi></h2>
          <button type="button" className="sw hb9" onClick={onHistory}>
            History<span>{rounds !== null && `${rounds} ${rounds === 1 ? 'round' : 'rounds'}`}<NextIcon /></span>
          </button>
          <button type="button" className="sw hb9" onClick={() => setStep('rely')}>
            Reliability<span>{score}<NextIcon /></span>
          </button>
          <button type="button" className="sw hb9" onClick={() => setStep('blocked')}>
            Blocked<span>{blocked?.length}<NextIcon /></span>
          </button>
          <label className="sw">
            Dark mode
            <input type="checkbox" role="switch" checked={dark} onChange={(e) => setDark(e.target.checked)} />
          </label>
          <button type="button" className="qt" disabled={busy} onClick={() => act('/logout', {}, onSignOut)}>Log out</button>
          <button type="button" className="qt" onClick={() => setStep('delete')}>Delete account</button>
        </>
      )}
      {step === 'rely' && (
        <>
          <h2>Reliability</h2>
          <div className="big">{score ?? '…'}</div>
          <ul className="ru">
            {RULES.map(([t, d]) => (
              <li key={t}>
                <span>{t}</span>
                <b className={d.startsWith('+') ? 'up' : ''}>{d}</b>
              </li>
            ))}
          </ul>
          <p className="rec">Starts at 100. Below 60, one booking at a time.</p>
        </>
      )}
      {step === 'blocked' && (
        <>
          <h2>Blocked</h2>
          {blocked?.length === 0 && <p className="mt">No one</p>}
          <ul className="pe bk11">
            {blocked?.map((p) => (
              <li key={p.id}>
                <Avatar who={1} name={p.name} />
                <b><bdi>{clean(p.name)}</bdi></b>
                <button type="button" className="b2" disabled={busy} onClick={() => act(`/people/${p.id}/unblock`, {}, loadBlocked)}>Unblock</button>
              </li>
            ))}
          </ul>
        </>
      )}
      {step === 'delete' && (
        <>
          <h2>Delete your account?</h2>
          <p className="mt">{'Erases your history, reliability and bookings\nThis can’t be undone'}</p>
          <button type="button" className="b1" onClick={onClose}>Keep account</button>
          <button type="button" className="b2 gl" disabled={busy} onClick={() => act('/me/delete', { confirm: true }, () => setStep('deleted'))}>Delete account</button>
        </>
      )}
      {step === 'deleted' && (
        <>
          <h2>Account deleted</h2>
          <button type="button" className="b1 r9" onClick={onSignOut}>Done</button>
        </>
      )}
      {err && <p className="err" role="alert">{err}</p>}
    </Pane>
  )
}

// What you have booked or asked for: keep it, or let it go
export function KeepPane({ title, text, drop, onDrop, onClose }: { title: string; text: ReactNode; drop: string; onDrop: () => void; onClose: () => void }) {
  return (
    <Pane label="Booking" onClose={onClose}>
      <h2>{title}</h2>
      <p className="mt">{text}</p>
      <button type="button" className="b1" onClick={onClose}>Keep it</button>
      <button type="button" className="b2 gl" onClick={onDrop}>{drop}</button>
    </Pane>
  )
}

// Hand the booking to the person's own calendar as an .ics file
export function addToCalendar(title: string, startsAt: string, url: string) {
  const at = (ms: number) => new Date(ms).toISOString().replace(/[-:]|\.\d+/g, '')
  const esc = (s: string) => s.replace(/[\\;,]/g, '\\$&').replace(/\s+/g, ' ')
  const t = Date.parse(startsAt)
  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CoStudy//EN', 'BEGIN:VEVENT',
    `UID:${t}@costudy`, `DTSTAMP:${at(Date.now())}`, `DTSTART:${at(t)}`, `DTEND:${at(t + 3600000)}`,
    `SUMMARY:${esc(title)}`, `URL:${url}`, 'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n')
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }))
  a.download = 'costudy.ics'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

// Local day helpers: Today plus the next four days
export function nextDays(n = 5) {
  const out: { label: string; date: string; full: string; offset: number }[] = []
  const d = new Date()
  for (let i = 0; i < n; i++) {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i)
    out.push({
      offset: i,
      label: i === 0 ? 'Today' : x.toLocaleDateString('en-US', { weekday: 'short' }),
      date: String(x.getDate()),
      full: i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : x.toLocaleDateString('en-US', { weekday: 'long' }),
    })
  }
  return out
}
// Times on offer when booking, and the moment one falls on a given day
export const HOURS = ['1:00 PM', '3:00 PM', '5:00 PM', '7:00 PM', '8:00 PM', '9:00 PM']
export function atFor(dayOffset: number, label: string) {
  const [hm, ap] = label.split(' ')
  const [h, m] = hm.split(':').map(Number)
  const d = new Date()
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + dayOffset, ap === 'PM' && h !== 12 ? h + 12 : h, m)
}
export const hoursOn = (dayOffset: number) =>
  HOURS.filter((h) => dayOffset > 0 || atFor(0, h).getTime() > Date.now() + 15 * 60 * 1000)

// 45 min, 2 h, 2 h 5 min
export function spanOf(seconds: number) {
  const min = Math.round(seconds / 60)
  if (min < 1) return seconds > 0 ? '<1 min' : '0 min'
  const h = Math.floor(min / 60)
  return [h ? `${h} h` : '', min % 60 ? `${min % 60} min` : ''].filter(Boolean).join(' ')
}
export const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
export function whenOf(iso: string) {
  const d = new Date(iso)
  const today = new Date()
  const diff = Math.round(
    (new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() -
      new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) /
      86400000,
  )
  const day = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : d.toLocaleDateString('en-US', { weekday: 'long' })
  return `${day}, ${timeOf(iso)}`
}
