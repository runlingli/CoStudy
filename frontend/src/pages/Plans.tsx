import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api } from '../api'
import Shell, { useShell, type Viewer } from '../Shell'
import { Avatar, Pane, art, atFor, clean, hoursOn, nextDays, timeOf, whenOf } from '../ui'
import type { Person } from './People'

interface Plan {
  id: number
  mine: boolean
  peer: Person | null
  topic: { id: string; title: string }
  chapter: number
  chapterTitle: string
  times: string[]
  myTurn: boolean
  token: string | null
}
const MAX_TIMES = 3
const where = (p: Plan) => `${p.topic.title}, chapter ${p.chapter + 1}, ${p.chapterTitle}`
const linkOf = (token: string) => `${location.origin}/plan/${token}`

// Up to three times over the next five days
function TimePick({ times, setTimes }: { times: string[]; setTimes: (t: string[]) => void }) {
  const [day, setDay] = useState(hoursOn(0).length ? 0 : 1)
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
      <p className="rec">{times.length ? times.map(whenOf).join(' · ') : 'Pick up to three times'}</p>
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

function CopyLink({ token, cls }: { token: string; cls: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () =>
    navigator.clipboard?.writeText(`Study with me on CoStudy, pick a time: ${linkOf(token)}`).then(() => setCopied(true)).catch(() => {})
  return (
    <button type="button" className={cls} onClick={copy}>
      {copied ? 'Link copied' : 'Copy link'}
    </button>
  )
}

// ============ Ask: a chapter, a friend or a link, and some times ============
export function PlanPane({ topic, chapter, to, onClose }: { topic?: string; chapter?: number; to?: Person; onClose: () => void }) {
  const { me, setAdult } = useShell()
  const [topics, setTopics] = useState<{ id: string; title: string }[]>([])
  const [chapters, setChapters] = useState<{ title: string }[]>([])
  const [tid, setTid] = useState(topic || '')
  const [ch, setCh] = useState(chapter || 0)
  const [people, setPeople] = useState<Person[]>([])
  const [who, setWho] = useState<number | null>(to?.id ?? null)
  const [times, setTimes] = useState<string[]>([])
  const [age, setAge] = useState(false)
  const [done, setDone] = useState<Plan | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    const fail = (e: Error) => setErr(e.message)
    if (!topic)
      api('/catalog').then((d) => {
        const all = d.fields.flatMap((f: { topics: { id: string; title: string }[] }) => f.topics)
        setTopics(all)
        setTid((x) => x || all[0]?.id || '')
      }).catch(fail)
    if (!to) api('/people').then((d) => setPeople(d.people)).catch(fail)
  }, [topic, to])
  useEffect(() => {
    if (!topic && tid) api(`/topics/${tid}`).then((d) => setChapters(d.chapters)).catch((e) => setErr(e.message))
  }, [topic, tid])

  const send = async () => {
    setBusy(true)
    setErr('')
    try {
      const p = await api('/plans', { topic: tid, chapter: ch, to: who ?? undefined, times, adult: me.adult || age ? true : undefined })
      setAdult()
      setDone(p)
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (done)
    return (
      <Pane label="Invite" onClose={onClose}>
        <h2>{done.token ? 'Your link is ready' : <>Sent to <bdi>{clean(done.peer?.name)}</bdi></>}</h2>
        <p className="mt">{done.token ? 'The first person to answer gets the seat.' : 'The room is booked once they pick a time.'}</p>
        <div className="mn">
          {done.token && <CopyLink token={done.token} cls="b1" />}
          <button type="button" className={done.token ? 'b2' : 'b1'} onClick={onClose}>Done</button>
        </div>
      </Pane>
    )
  return (
    <Pane label="Invite" onClose={onClose}>
      <h2>{to ? <>Study with <bdi>{clean(to.name)}</bdi></> : 'Invite a friend'}</h2>
      {!topic && (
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
      {!to && (
        <div className="tg" role="group" aria-label="Who">
          <button type="button" className={'ch' + (who === null ? ' on' : '')} aria-pressed={who === null} onClick={() => setWho(null)}>
            Anyone with a link
          </button>
          {people.map((p) => (
            <button type="button" key={p.id} className={'ch nmx' + (who === p.id ? ' on' : '')} aria-pressed={who === p.id} onClick={() => setWho(p.id)}>
              <bdi>{clean(p.name)}</bdi>
            </button>
          ))}
        </div>
      )}
      <TimePick times={times} setTimes={setTimes} />
      {!me.adult && <AgeBox age={age} setAge={setAge} />}
      {err && <p className="err" role="alert">{err}</p>}
      <div className="mn">
        <button type="button" className="b1" disabled={busy || !times.length || !tid || (!me.adult && !age)} onClick={send}>
          {who === null ? 'Get a link' : 'Send invite'}
        </button>
      </div>
    </Pane>
  )
}

// ============ Answer: take a time, offer others, or say no ============
function Answer({ plan, token, onDone }: { plan: Plan; token?: string; onDone: (room?: number) => void }) {
  const { me, setAdult } = useShell()
  const [other, setOther] = useState(!plan.times.length)
  const [time, setTime] = useState(plan.times[0] || '')
  const [times, setTimes] = useState<string[]>([])
  const [age, setAge] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const act = async (path: string, body: object) => {
    setBusy(true)
    setErr('')
    try {
      const r = await api(`/plans/${plan.id}/${path}`, { ...body, token, adult: me.adult || age ? true : undefined })
      if (path !== 'close') setAdult()
      onDone(r.room)
    } catch (e) {
      setErr((e as Error).message)
      setBusy(false)
    }
  }
  const ok = !busy && (!!me.adult || age)
  return (
    <>
      {other ? (
        <TimePick times={times} setTimes={setTimes} />
      ) : (
        <div className="tg" role="group" aria-label="Time">
          {plan.times.map((x) => (
            <button type="button" key={x} className={'ch' + (time === x ? ' on' : '')} aria-pressed={time === x} onClick={() => setTime(x)}>
              {whenOf(x)}
            </button>
          ))}
        </div>
      )}
      {!me.adult && <AgeBox age={age} setAge={setAge} />}
      {err && <p className="err" role="alert">{err}</p>}
      <div className="mn">
        {other ? (
          <button type="button" className="b1" disabled={!ok || !times.length} onClick={() => act('times', { times })}>Send times</button>
        ) : (
          <button type="button" className="b1" disabled={!ok || !time} onClick={() => act('agree', { time })}>
            {time ? `See you ${timeOf(time)}` : 'Pick a time'}
          </button>
        )}
        {plan.times.length > 0 && (
          <button type="button" className="b2" onClick={() => setOther(!other)}>{other ? 'Back' : 'Another time'}</button>
        )}
        {!token && <button type="button" className="lk" disabled={busy} onClick={() => act('close', {})}>Can’t make it</button>}
      </div>
    </>
  )
}

// Open plans on Home
export function PlanCards({ onBooked }: { onBooked: () => void }) {
  const { me } = useShell()
  const [plans, setPlans] = useState<Plan[]>([])
  const [open, setOpen] = useState<Plan | null>(null)
  const load = useCallback(() => {
    api('/plans').then((d) => setPlans(d.plans)).catch(() => {})
  }, [])
  useEffect(() => {
    load()
    const t = setInterval(load, 5000)
    return () => clearInterval(t)
  }, [load])
  return (
    <>
      {plans.map((p) => {
        const name = p.peer && <bdi>{clean(p.peer.name)}</bdi>
        return (
          <section className="bd" key={p.id}>
            <div className="du">
              <Avatar who={0} name={me.username} />
              {p.peer && <Avatar who={1} name={p.peer.name} />}
            </div>
            <div className="bt">
              <b>{p.myTurn ? <>{name} {p.mine ? 'suggested another time' : 'invited you'}</> : p.peer ? <>Waiting for {name}</> : 'Waiting for an answer'}</b>
              <p>
                {where(p)}
                <br />
                {p.times.length ? p.times.map(whenOf).join(' · ') : 'These times have passed'}
              </p>
            </div>
            {p.token && <CopyLink token={p.token} cls="b2" />}
            {p.myTurn ? (
              <button type="button" className="b1" onClick={() => setOpen(p)}>Answer</button>
            ) : (
              <button type="button" className="b2" onClick={() => api(`/plans/${p.id}/close`, {}).then(load).catch(load)}>Cancel</button>
            )}
          </section>
        )
      })}
      {open && (
        <Pane label="Invite" onClose={() => setOpen(null)}>
          <h2>Study with <bdi>{clean(open.peer?.name)}</bdi></h2>
          <p className="mt">{where(open)}</p>
          <Answer plan={open} onDone={() => { setOpen(null); load(); onBooked() }} />
        </Pane>
      )}
    </>
  )
}

// ============ The page behind a shared link ============
function PlanBody() {
  const { token } = useParams()
  const nav = useNavigate()
  const { dark } = useShell()
  const [p, setP] = useState<Plan | null>(null)
  const [err, setErr] = useState('')
  useEffect(() => {
    api(`/plans/link/${encodeURIComponent(token || '')}`).then(setP).catch((e) => setErr(e.message))
  }, [token])
  if (!p && !err) return null
  const name = p?.peer && <bdi>{clean(p.peer.name)}</bdi>
  return (
    <section className="ro">
      <div className="ri">
        <img className="on" src={art(dark).seat(p ? 3 : 2)} alt="" width={840} height={616} />
      </div>
      <div className="rx">
        <h1>{!p ? err : p.myTurn ? <>{name} wants to study with you</> : p.peer ? <>Waiting for {name}</> : 'This is your invite'}</h1>
        {p && <p>{where(p)}</p>}
        {p?.myTurn ? (
          <Answer plan={p} token={token} onDone={() => nav('/')} />
        ) : (
          <div className="bs">
            {p?.token && <CopyLink token={p.token} cls="b1" />}
            <button type="button" className={p?.token ? 'b2' : 'b1'} onClick={() => nav('/')}>Home</button>
          </div>
        )}
      </div>
    </section>
  )
}
export function PlanPage({ me }: { me: Viewer }) {
  return (
    <Shell me={me} mode="m-r">
      <PlanBody />
    </Shell>
  )
}
