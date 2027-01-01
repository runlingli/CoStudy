import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api } from '../api'
import Shell, { useShell, type Viewer } from '../Shell'
import { Avatar, KeepPane, MoreIcon, Pane, addToCalendar, art, atFor, clean, hoursOn, nextDays, timeOf, whenOf } from '../ui'
import { PersonPane, type Person } from './People'

interface Plan {
  id: number
  mine: boolean
  peer: Person | null
  topic: { id: string; title: string }
  chapter: number
  chapterTitle: string
  times: string[]
  prev: string | null // the one time that was turned down
  again: boolean // you two have finished a round together
  state: 'open' | 'agreed'
  linked: boolean // both of you are in it, so you can block or report
  startsAt: string | null
  myTurn: boolean
  token: string | null
}
// What to study next with someone
export interface Next {
  topic: string
  title: string
  chapter: number
  chapterTitle: string
}
const MAX_TIMES = 3
const chip = (iso: string) => {
  const day = nextDays(1)[0].full === whenOf(iso).split(',')[0] ? 'Today' : new Date(iso).toLocaleDateString('en-US', { weekday: 'short' })
  return `${day} ${timeOf(iso)}`
}
const count = (n: number) => `${n} ${n === 1 ? 'time' : 'times'}`

// Up to three times over the next five days
function TimePick({ times, setTimes }: { times: string[]; setTimes: (t: string[]) => void }) {
  const [day, setDay] = useState(1)
  const full = times.length >= MAX_TIMES
  return (
    <>
      <div className="dy pd" role="group" aria-label="Day">
        {nextDays().map((d) => (
          <button type="button" key={d.offset} className={day === d.offset ? 'on' : ''} aria-pressed={day === d.offset} onClick={() => setDay(d.offset)}>
            <span>{d.label}</span>
            <b>{d.date}</b>
          </button>
        ))}
      </div>
      <div className="tg" role="group" aria-label="Time">
        {hoursOn(day).map((h) => {
          const iso = atFor(day, h).toISOString()
          const on = times.includes(iso)
          return (
            <button type="button" key={h} className={'ch' + (on ? ' on' : '')} aria-pressed={on} disabled={!on && full}
              onClick={() => setTimes(on ? times.filter((x) => x !== iso) : [...times, iso].sort())}>
              {h}
            </button>
          )
        })}
        {!hoursOn(day).length && <p className="mt">No times left today. Pick another day.</p>}
      </div>
    </>
  )
}

function AgeBox({ age, setAge }: { age: boolean; setAge: (v: boolean) => void }) {
  return (
    <label className="ag">
      <input type="checkbox" checked={age} onChange={(e) => setAge(e.target.checked)} />
      I’m 18 or older
    </label>
  )
}

// ============ Next time: ask someone you know, with up to three times ============
export function NextPane({ to, next, onSent, onClose }: { to: Person; next?: Next; onSent: () => void; onClose: () => void }) {
  const { me, setAdult } = useShell()
  const [topics, setTopics] = useState<{ id: string; title: string }[]>([])
  const [chapters, setChapters] = useState<{ title: string }[]>([])
  const [tid, setTid] = useState(next?.topic || '')
  const [ch, setCh] = useState(next?.chapter || 0)
  const [times, setTimes] = useState<string[]>([])
  const [age, setAge] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  // No round together yet, so there is no next chapter to suggest
  useEffect(() => {
    if (next) return
    api('/catalog').then((d) => {
      const all = d.fields.flatMap((f: { topics: { id: string; title: string }[] }) => f.topics)
      setTopics(all)
      setTid((x) => x || all[0]?.id || '')
    }).catch((e) => setErr(e.message))
  }, [next])
  useEffect(() => {
    if (!next && tid) api(`/topics/${tid}`).then((d) => setChapters(d.chapters)).catch((e) => setErr(e.message))
  }, [next, tid])

  const send = async () => {
    setBusy(true)
    setErr('')
    try {
      await api('/plans', { topic: tid, chapter: ch, to: to.id, times, adult: me.adult || age ? true : undefined })
      setAdult()
      onSent()
    } catch (e) {
      setErr((e as Error).message)
      setBusy(false)
    }
  }
  return (
    <Pane label="Next time" onClose={onClose}>
      <h2>Next time</h2>
      <p className="mt">
        {next && <>{next.title}, {next.chapterTitle}<br /></>}
        with <bdi>{clean(to.name)}</bdi>
      </p>
      {!next && (
        <>
          <label className="sel">
            <span>Topic</span>
            <select value={tid} onChange={(e) => { setTid(e.target.value); setCh(0) }}>
              {topics.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
            </select>
          </label>
          <label className="sel">
            <span>Chapter</span>
            <select value={ch} onChange={(e) => setCh(Number(e.target.value))}>
              {chapters.map((c, i) => <option key={i} value={i}>{i + 1}. {c.title}</option>)}
            </select>
          </label>
        </>
      )}
      <TimePick times={times} setTimes={setTimes} />
      <p className="rec">Pick up to 3</p>
      {!me.adult && <AgeBox age={age} setAge={setAge} />}
      {err && <p className="err" role="alert">{err}</p>}
      <button type="button" className="b1" disabled={busy || !times.length || !tid || (!me.adult && !age)} onClick={send}>
        {times.length > 1 ? `Send ${times.length} times` : 'Send'}
      </button>
    </Pane>
  )
}

// Answering a plan, from Home or from its own page
function useAnswer(plan: Plan | null, then: () => void, token?: string) {
  const { me, setAdult } = useShell()
  const [age, setAge] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const act = async (path: 'agree' | 'times' | 'close', body: object) => {
    if (!plan) return
    setBusy(true)
    setErr('')
    try {
      // The token from the link opens a plan that has no name on it yet
      await api(`/plans/${plan.id}/${path}`, { ...body, token, adult: me.adult || age ? true : undefined })
      if (path !== 'close') setAdult()
      then()
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return { act, err, ok: !busy && (!!me.adult || age), age: me.adult ? null : <AgeBox age={age} setAge={setAge} /> }
}

function Chips({ times, time, setTime }: { times: string[]; time: string; setTime: (t: string) => void }) {
  return (
    <div className="tg" role="group" aria-label="Time">
      {times.map((x) => (
        <button type="button" key={x} className={'ch' + (time === x ? ' on' : '')} aria-pressed={time === x} onClick={() => setTime(x)}>{chip(x)}</button>
      ))}
    </div>
  )
}

// ============ On Home: someone asked you ============
function AskCard({ plan, asked, who, onDone }: { plan: Plan; asked: string; who: boolean; onDone: () => void }) {
  const [time, setTime] = useState(plan.times.includes(asked) ? asked : plan.times[0] || '')
  const [other, setOther] = useState(false)
  const [times, setTimes] = useState<string[]>([])
  const [person, setPerson] = useState(who)
  const A = useAnswer(plan, () => { setOther(false); onDone() })
  const peer = plan.peer as Person
  const name = <bdi>{clean(peer.name)}</bdi>
  const gone = plan.prev ? timeOf(plan.prev) : 'those times'
  return (
    <section className="ak">
      <div className="akh">
        <Avatar who={1} name={peer.name} />
        <div>
          <b>{name} {plan.prev || plan.mine ? `can’t make ${gone}` : plan.again ? 'wants to keep going' : 'wants to study with you'}</b>
          <p>{plan.topic.title}, {plan.chapterTitle}</p>
        </div>
        <button type="button" className="mo9" aria-label="More about this player" onClick={() => setPerson(true)}><MoreIcon /></button>
      </div>
      {plan.times.length ? <Chips times={plan.times} time={time} setTime={setTime} /> : <p className="mt">These times have passed</p>}
      {!other && A.age}
      <div className="bs">
        {plan.times.length > 0 && <button type="button" className="b1" disabled={!A.ok || !time} onClick={() => A.act('agree', { time })}>I’m in</button>}
        <button type="button" className="b2" onClick={() => setOther(true)}>Another time</button>
        <button type="button" className="b2" onClick={() => A.act('close', {})}>Not now</button>
      </div>
      {A.err && !other && <p className="err" role="alert">{A.err}</p>}
      {other && (
        <Pane label="Another time" onClose={() => setOther(false)}>
          <h2>When can you make it?</h2>
          <p className="mt">Pick up to 3</p>
          <TimePick times={times} setTimes={setTimes} />
          {A.age}
          {A.err && <p className="err" role="alert">{A.err}</p>}
          <button type="button" className="b1 r9" disabled={!A.ok || !times.length} onClick={() => A.act('times', { times })}>Send</button>
        </Pane>
      )}
      {person && <PersonPane person={peer} onClose={() => setPerson(false)} onGone={() => { setPerson(false); onDone() }} />}
    </section>
  )
}

// Open plans on Home
export function PlanCards({ onBooked }: { onBooked: () => void }) {
  const { me } = useShell()
  const nav = useNavigate()
  const [sp] = useSearchParams()
  const [plans, setPlans] = useState<Plan[]>([])
  const [change, setChange] = useState<Plan | null>(null)
  const load = useCallback(() => {
    api('/plans').then((d) => setPlans(d.plans)).catch(() => {})
  }, [])
  useEffect(() => {
    load()
    const t = setInterval(load, 5000)
    return () => clearInterval(t)
  }, [load])
  const from = (p: Plan) => sp.get('ask') === String(p.id) // opened from the email
  return (
    <>
      {plans.filter((p) => p.myTurn && p.peer).map((p) => (
        <AskCard key={`${p.id} ${p.times}`} plan={p} asked={from(p) ? sp.get('t') || '' : ''} who={from(p) && sp.has('who')} onDone={() => { load(); onBooked() }} />
      ))}
      {plans.filter((p) => !p.myTurn).map((p) => (
        <section className="bd" key={p.id}>
          <div className="du"><Avatar who={0} name={me.username} /></div>
          <div className="bt">
            <b>{p.peer ? <>Waiting for <bdi>{clean(p.peer.name)}</bdi></> : 'Waiting for your friend'}</b>
            <p>
              {p.topic.title}, {p.chapterTitle}
              <br />
              {p.times.length ? (p.peer ? `${count(p.times.length)} sent` : whenOf(p.times[0])) : 'These times have passed'}
            </p>
          </div>
          <button type="button" className="b2" onClick={() => (p.token && !p.peer ? nav(`/plan/${p.token}`) : setChange(p))}>
            {p.token && !p.peer ? 'Open' : 'Change'}
          </button>
        </section>
      ))}
      {change && (
        <KeepPane
          title={`Waiting for ${clean(change.peer?.name)}`}
          text={<>{change.topic.title}, {change.chapterTitle}<br />{change.times.map(chip).join(', ')}</>}
          drop="Cancel request"
          onDrop={() => api(`/plans/${change.id}/close`, {}).catch(() => {}).then(() => { setChange(null); load() })}
          onClose={() => setChange(null)}
        />
      )}
    </>
  )
}

// ============ The page behind a shared link, for both sides ============
function PlanBody() {
  const { token } = useParams()
  const [sp] = useSearchParams()
  const nav = useNavigate()
  const { me, dark } = useShell()
  const A = art(dark)
  const [p, setP] = useState<Plan | null>(null)
  const [gone, setGone] = useState('')
  const [time, setTime] = useState(sp.get('t') || '')
  const [other, setOther] = useState(false)
  const [times, setTimes] = useState<string[]>([])
  const [done, setDone] = useState('') // label of the button that was just used
  const [person, setPerson] = useState(sp.has('who'))
  const load = useCallback(() => {
    api(`/plans/link/${encodeURIComponent(token || '')}`).then(setP).catch((e) => setGone(e.message))
  }, [token])
  useEffect(() => {
    load()
    const t = setInterval(load, 4000)
    return () => clearInterval(t)
  }, [load])
  const ans = useAnswer(p, () => { setOther(false); setTimes([]); load() }, token)
  const home = () => nav('/')
  const page = (img: number, title: React.ReactNode, sub: React.ReactNode, rest: React.ReactNode, shut = false) => (
    <section className="ro">
      <div className="ri"><img className={'on' + (shut ? ' shut' : '')} src={A.seat(img)} alt="" width={840} height={616} /></div>
      <div className="rx">
        <h1 role="status">{title}</h1>
        <p>{sub}</p>
        {rest}
        {ans.err && <p className="err" role="alert">{ans.err}</p>}
        {p?.peer && p.linked && !gone && (
          <button type="button" className="qt" onClick={() => setPerson(true)}>Report or block</button>
        )}
      </div>
      {person && p?.peer && p.linked && <PersonPane person={p.peer} onClose={() => setPerson(false)} onGone={home} />}
    </section>
  )
  const two = (a: [string, () => void, boolean?] | 0, b?: [string, () => void] | 0) => (
    <div className="bs">
      {a && <button type="button" className="b1" disabled={a[2]} onClick={a[1]}>{a[0]}</button>}
      {b && <button type="button" className="b2" onClick={b[1]}>{b[0]}</button>}
    </div>
  )

  if (gone)
    return page(0, gone, '', two(['Find other rooms', () => nav(p ? `/t/${p.topic.id}?c=${p.chapter}` : '/')], ['Home', home]), true)
  if (!p) return null
  const where = `${p.topic.title}\nChapter ${p.chapter + 1}, ${p.chapterTitle}`
  const name = clean(p.peer?.name)

  if (p.state === 'agreed' && p.startsAt) {
    const at = p.startsAt
    const day = whenOf(at).split(',')[0]
    const near = day === 'Today' || day === 'Tomorrow' ? day.toLowerCase() : day
    return page(0, p.mine ? <><bdi>{name}</bdi> is coming</> : `See you ${near}`, `${where}\n${whenOf(at)}${p.mine ? '' : ', your time'}`, (
      <>
        {me.mail && <p>We’ll email you 10 minutes before</p>}
        {two([done || 'Add to calendar', () => { addToCalendar(`${p.topic.title} with ${name}`, at, location.href); setDone('Added to calendar') }], ['Home', home])}
      </>
    ))
  }
  if (!p.myTurn && p.mine && !p.peer) {
    const copy = () =>
      navigator.clipboard?.writeText(`Study with me on CoStudy: ${location.origin}/plan/${p.token}`).then(() => setDone('Link copied')).catch(() => {})
    const cancel = () => api(`/plans/${p.id}/close`, {}).catch(() => {}).then(() => nav(`/t/${p.topic.id}?c=${p.chapter}`))
    return page(2, 'Invite a friend', `${where}\n${p.times.length ? whenOf(p.times[0]) : 'This time has passed'}`, (
      <>
        <div className="og">
          <img src={A.seat(1)} alt="" width={840} height={616} />
          <span><b><bdi>{clean(me.username)}</bdi> saved you a seat</b><small>{p.chapterTitle}{p.times.length > 0 && `, ${whenOf(p.times[0])}`}</small></span>
        </div>
        {two([done || 'Copy link', copy], ['Cancel', cancel])}
      </>
    ))
  }
  if (!p.myTurn)
    return page(1, <>Sent to <bdi>{name}</bdi></>, p.times.map(whenOf).join('\n') || 'These times have passed', (
      <>
        {me.mail && <p>We’ll email you the answer</p>}
        {two(['Home', home])}
      </>
    ))
  if (other || !p.times.length)
    return page(1, 'When can you make it?', 'Pick up to 3', (
      <>
        <TimePick times={times} setTimes={setTimes} />
        {ans.age}
        {two(['Send', () => ans.act('times', { times }), !ans.ok || !times.length], p.times.length ? ['Back', () => setOther(false)] : 0)}
      </>
    ))
  const sel = p.times.includes(time) ? time : p.times[0]
  if (p.mine)
    return page(2, <><bdi>{name}</bdi> can’t make {p.prev ? timeOf(p.prev) : 'those times'}</>, 'They can make', (
      <>
        <Chips times={p.times} time={sel} setTime={setTime} />
        {ans.age}
        {two([`Take ${chip(sel)}`, () => ans.act('agree', { time: sel }), !ans.ok], ['Pick another time', () => setOther(true)])}
      </>
    ))
  return page(1, <><bdi>{name}</bdi> saved you a seat</>, where + (p.times.length === 1 ? `\n${whenOf(sel)}, your time` : ''), (
    <>
      {p.times.length > 1 && <Chips times={p.times} time={sel} setTime={setTime} />}
      {ans.age}
      {two(['I’ll be there', () => ans.act('agree', { time: sel }), !ans.ok], ['Another time', () => setOther(true)])}
    </>
  ))
}
export function PlanPage({ me }: { me: Viewer }) {
  return (
    <Shell me={me} mode="m-r">
      <PlanBody />
    </Shell>
  )
}
