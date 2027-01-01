import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api } from '../api'
import Shell, { useShell, type Viewer } from '../Shell'
import {
  Avatar,
  BackIcon,
  FIELD_TINT_DARK,
  KeepPane,
  Pane,
  PlusIcon,
  SearchIcon,
  art,
  atFor,
  clean,
  hoursOn,
  nextDays,
  timeOf,
  whenOf,
} from '../ui'
import { PlanCards } from './Plans'

/* eslint-disable @typescript-eslint/no-explicit-any */

interface Topic {
  id: string
  title: string
  chapters: number
}
interface Field {
  id: string
  title: string
  topics: Topic[]
}

function useCatalog() {
  const [fields, setFields] = useState<Field[] | null>(null)
  useEffect(() => {
    api('/catalog').then((d) => setFields(d.fields)).catch(() => setFields([]))
  }, [])
  return fields
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

function TopicList({ list, go }: { list: (Topic & { field?: string })[]; go: (t: Topic) => void }) {
  return (
    <>
      <ul className="tl">
        {list.map((t) => (
          <li key={t.id}>
            <button type="button" onClick={() => go(t)}>
              <b>{t.title}</b>
              <span>{plural(t.chapters, 'chapter')}</span>
            </button>
          </li>
        ))}
      </ul>
      {!list.length && <p className="mt">Nothing found</p>}
    </>
  )
}

// ============ Home: what you booked, search, fields ============
function HomeBody() {
  const nav = useNavigate()
  const { dark, me } = useShell()
  const fields = useCatalog()
  const [q, setQ] = useState('')
  const [mine, setMine] = useState<any[]>([])
  const [hours, setHours] = useState<any[]>([])
  const [change, setChange] = useState<null | { title: string; text: string; peer?: string; path: string; body: object; note: string }>(null)
  const A = art(dark)

  const loadMine = useCallback(() => {
    api('/rooms/mine').then((d) => setMine(d.rooms || [])).catch(() => {})
    api('/hours/mine').then((d) => setHours(d.hours)).catch(() => {})
  }, [])
  useEffect(() => {
    loadMine()
    const t = setInterval(loadMine, 5000)
    return () => clearInterval(t)
  }, [loadMine])

  const query = q.trim().toLowerCase()
  const found = useMemo(
    () => (fields || []).flatMap((f) => f.topics).filter((t) => t.title.toLowerCase().includes(query)),
    [fields, query],
  )

  return (
    <>
      {mine.map((r) => {
        const live = !r.startsAt || ['soon', 'wait', 'both', 'read', 'pick', 'duel', 'done', 'keep'].includes(r.k)
        return (
          <section className="bd" key={r.id}>
            <div className="du">
              <Avatar who={0} name={me.username} />
              {r.peer && <Avatar who={1} name={r.peer.name} />}
            </div>
            <div className="bt">
              <b>{r.startsAt ? whenOf(r.startsAt) : 'Now'}</b>
              <p>
                {r.topic.title}, {r.chapterTitle}
                <br />
                {r.peer ? (
                  <>
                    with <bdi>{clean(r.peer.name)}</bdi>
                  </>
                ) : (
                  'Waiting for someone to join'
                )}
              </p>
            </div>
            {live && r.k !== 'booked' ? (
              <button type="button" className="b1" onClick={() => nav(`/room/${r.id}`)}>
                Go to room
              </button>
            ) : (
              <button
                type="button"
                className="b2"
                onClick={() =>
                  setChange({
                    title: whenOf(r.startsAt), text: `${r.topic.title}, ${r.chapterTitle}`, peer: r.peer?.name,
                    path: `/rooms/${r.id}/leave`, body: {},
                    note: r.peer && Date.parse(r.startsAt) - Date.now() < 3600000 ? 'Costs 10 reliability' : 'Free to cancel until an hour before',
                  })
                }
              >
                Change
              </button>
            )}
          </section>
        )
      })}
      {hours.map((h) => (
        <section className="bd" key={h.at}>
          <div className="du"><Avatar who={0} name={me.username} /></div>
          <div className="bt">
            <b>{whenOf(h.at)}</b>
            <p>
              {h.topic.title}, {h.chapterTitle}
              <br />
              Study hour, {h.going} going
            </p>
          </div>
          <button
            type="button"
            className="b2"
            onClick={() => setChange({ title: whenOf(h.at), text: `${h.topic.title}, ${h.chapterTitle}`, path: '/hours/cancel', body: { at: h.at }, note: 'Paired 10 minutes before, by chapter' })}
          >
            Change
          </button>
        </section>
      ))}
      <PlanCards onBooked={loadMine} />
      {change && (
        <KeepPane
          title={change.title}
          text={<>{change.text}{change.peer && <><br />with <bdi>{clean(change.peer)}</bdi></>}<br />{change.note}</>}
          drop="Cancel booking"
          onDrop={() => api(change.path, change.body).catch(() => {}).then(() => { setChange(null); loadMine() })}
          onClose={() => setChange(null)}
        />
      )}
      <section className="he0">
        <img className="ha" src={A.hero} alt="" width={1240} height={860} />
        <div className="ht">
          <h1>What do you want to learn?</h1>
          <label className="se big">
            <SearchIcon />
            <input
              type="search"
              aria-label="Search topics"
              placeholder="Search topics"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
        </div>
      </section>
      {!query ? (
        <div className="ti">
          {(fields || []).map((f, i) => (
            <button
              type="button"
              key={f.id}
              style={dark ? { background: FIELD_TINT_DARK[i], color: '#EAE5DB' } : undefined}
              onClick={() => nav(`/f/${f.id}`)}
            >
              <b>{f.title}</b>
              <span>{plural(f.topics.length, 'topic')}</span>
              <img src={A.field(i)} alt="" width={520} height={440} />
            </button>
          ))}
        </div>
      ) : (
        <TopicList list={found} go={(t) => nav(`/t/${t.id}`)} />
      )}
    </>
  )
}
export function HomePage({ me }: { me: Viewer }) {
  return (
    <Shell me={me} mode="m-h">
      <HomeBody />
    </Shell>
  )
}

// ============ One field ============
function FieldBody() {
  const { id } = useParams()
  const nav = useNavigate()
  const { dark } = useShell()
  const fields = useCatalog()
  const [q, setQ] = useState('')
  const i = (fields || []).findIndex((f) => f.id === id)
  const f = fields?.[i]
  if (!fields) return null
  if (!f) return <p className="mt">Nothing here</p>
  const list = f.topics.filter((t) => t.title.toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <>
      <section className="fh">
        <h1>{f.title}</h1>
        <div className="fp" style={{ background: dark ? FIELD_TINT_DARK[i] : '#F4F4F1' }}>
          <img src={art(dark).field(i)} alt="" />
        </div>
      </section>
      <label className="se ">
        <SearchIcon />
        <input
          type="search"
          aria-label="Search topics"
          placeholder="Search topics"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </label>
      <TopicList list={list} go={(t) => nav(`/t/${t.id}`)} />
      {!f.topics.length && <p className="mt">Topics for {f.title} are on the way.</p>}
    </>
  )
}
export function FieldPage({ me }: { me: Viewer }) {
  return (
    <Shell me={me} mode="m-f">
      <FieldBody />
    </Shell>
  )
}

// ============ One topic: chapters on the left, when on the right ============
function TopicBody({ setMode }: { setMode: (m: string) => void }) {
  const { id } = useParams()
  const [sp, setSp] = useSearchParams()
  const nav = useNavigate()
  const { me, dark, setAdult } = useShell()
  const A = art(dark)
  const [t, setT] = useState<any>(null)
  const [rooms, setRooms] = useState<any[]>([])
  const [pane, setPane] = useState<null | { kind: 'now'; friend?: boolean } | { kind: 'book'; room: any | null } | { kind: 'hour' }>(null)
  const [hour, setHour] = useState('7:00 PM')
  const [friend, setFriend] = useState(false) // open the room for a friend, by link
  const [hour8, setHour8] = useState<{ at: string | null; going: number; mine: number | null } | null>(null)
  const [watch, setWatch] = useState<boolean | null>(null) // my last tap, until the next load
  const [age, setAge] = useState(false)
  const [err, setErr] = useState('')
  const [fieldTitle, setFieldTitle] = useState('Home')
  const days = nextDays()

  const chosen = sp.get('c')
  const day = sp.has('d') ? Number(sp.get('d')) : -1

  const load = useCallback(() => {
    api(`/topics/${id}`).then((d) => { setT(d); setWatch(null) }).catch(() => setT(false))
  }, [id])
  useEffect(() => {
    load()
    const iv = setInterval(load, 4000)
    return () => clearInterval(iv)
  }, [load])
  useEffect(() => {
    api('/catalog')
      .then((d) => {
        const f = d.fields.find((x: Field) => x.topics.some((y) => y.id === id))
        if (f) setFieldTitle(f.title)
      })
      .catch(() => {})
  }, [id])

  // Until a chapter is picked, show the first one where someone is here now
  const c = useMemo(() => {
    if (chosen !== null) return Number(chosen)
    if (!t) return 0
    const i = t.chapters.findIndex((x: any) => x.live)
    return i < 0 ? 0 : i
  }, [chosen, t])

  useEffect(() => setMode(chosen === null ? 'm-t' : 'm-c'), [chosen, setMode])

  useEffect(() => {
    if (!t || day < 0) return setRooms([])
    api(`/hours/${id}?at=${encodeURIComponent(atFor(day, '8:00 PM').toISOString())}`).then(setHour8).catch(() => setHour8(null))
    api(`/topics/${id}/rooms?chapter=${c}&day=${day}`)
      .then((d) => setRooms(d.rooms))
      .catch(() => setRooms([]))
  }, [t, id, c, day])

  // "Turn off" in the email lands here
  const off = sp.has('off')
  useEffect(() => {
    if (!off) return
    api('/watch', { topic: id, chapter: Number(chosen), on: false }).then(load).catch(() => {})
    setSp({ c: chosen || '0' }, { replace: true })
  }, [off, id, chosen, load, setSp])

  if (t === false) return <p className="mt">This topic is gone.</p>
  if (!t) return null
  const ch = t.chapters[c]
  const live = ch?.live
  const set = (o: Record<string, string | null>) => {
    const n = new URLSearchParams(sp)
    Object.entries(o).forEach(([k, v]) => (v === null ? n.delete(k) : n.set(k, v)))
    setSp(n, { replace: true })
  }
  const adult = !!me.adult

  const enter = async (alone = false) => {
    setErr('')
    try {
      const r = await api('/rooms', { topic: t.id, chapter: c, friend: alone || undefined, adult: adult || age || undefined })
      setAdult()
      nav(`/room/${r.id}`)
    } catch (x) {
      setErr((x as Error).message)
    }
  }
  const play = (alone = false) => (adult ? enter(alone) : setPane({ kind: 'now', friend: alone }))
  const watching = watch ?? !!ch?.watching
  const toggleWatch = () => {
    setWatch(!watching)
    api('/watch', { topic: t.id, chapter: c, on: !watching }).catch((e) => { setWatch(null); setErr(e.message) })
  }

  const book = async () => {
    if (!pane || pane.kind === 'now') return
    setErr('')
    try {
      if (pane.kind === 'hour') {
        await api('/hours', { topic: t.id, chapter: c, at: hour8?.at, adult: adult || age || undefined })
        setAdult()
        return nav('/')
      }
      if (!pane.room && friend) {
        const p = await api('/plans', { topic: t.id, chapter: c, times: [atFor(day, hour).toISOString()], adult: adult || age || undefined })
        setAdult()
        return nav(`/plan/${p.token}`)
      }
      if (pane.room) await api(`/rooms/${pane.room.id}/take`, { adult: adult || age || undefined })
      else
        await api('/rooms', {
          topic: t.id,
          chapter: c,
          at: atFor(day, hour).toISOString(),
          adult: adult || age || undefined,
        })
      setAdult()
      nav('/')
    } catch (x) {
      setErr((x as Error).message)
    }
  }

  const hours = hoursOn(day)
  const rounds = ch ? plural(ch.rounds, 'round') : ''

  return (
    <>
      <button type="button" className="bk b-t" onClick={() => nav(-1)}>
        <BackIcon />
        {fieldTitle}
      </button>
      <button type="button" className="bk b-c" onClick={() => set({ c: null, d: null })}>
        <BackIcon />
        {t.title}
      </button>
      <h1 className="tn">{t.title}</h1>
      <div className="t2">
        <ol className="cs">
          {t.chapters.map((x: any, i: number) => (
            <li key={i}>
              <button
                type="button"
                className={c === i ? 'on' : ''}
                aria-pressed={c === i}
                onClick={() => set({ c: String(i), d: null })}
              >
                <i>{i + 1}</i>
                <b>{x.title}</b>
                <span className={x.live ? 'lv' : ''}>
                  {x.live ? 'Here now' : x.booked ? plural(x.booked, 'room') : ''}
                </span>
              </button>
            </li>
          ))}
        </ol>
        <section className="wn">
          <h2>
            {ch?.title}
            <span className="rd">{rounds}</span>
          </h2>
          <div className="dy" role="group" aria-label="When">
            <button
              type="button"
              className={'n1 ' + (day < 0 ? 'on' : '')}
              aria-pressed={day < 0}
              onClick={() => set({ d: null, c: String(c) })}
            >
              <span />
              <b>Now</b>
            </button>
            {days.map((d) => (
              <button
                type="button"
                key={d.offset}
                className={day === d.offset ? 'on' : ''}
                aria-pressed={day === d.offset}
                onClick={() => set({ d: String(d.offset), c: String(c) })}
              >
                <span>{d.label}</span>
                <b>{d.date}</b>
              </button>
            ))}
          </div>
          {err && !pane && <p className="err">{err}</p>}
          {day < 0 ? (
            <div className="nwb">
              <img src={A.seat(live ? 1 : 3)} alt="" width={840} height={616} />
              <div>
                <h3>
                  {live ? (
                    <>
                      <bdi>{clean(live.name)}</bdi> is here
                    </>
                  ) : (
                    'No one here yet'
                  )}
                </h3>
                {live && <p>Reliability {live.reliability}</p>}
                <button type="button" className="b1" onClick={() => play()}>
                  {live ? 'Play now' : 'Start now'}
                </button>
                <button type="button" className="b2" onClick={() => play(true)}>
                  Invite a friend
                </button>
                {!live && me.mail && (
                  <button type="button" className="qt" aria-pressed={watching} onClick={toggleWatch}>
                    {watching ? 'We’ll email you' : 'Email me when someone comes'}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <ul className="rm">
              {hour8?.at && (
                <li>
                  <button type="button" onClick={() => setPane({ kind: 'hour' })}>
                    <img className="rv" src={A.seat(3)} alt="" width={840} height={616} />
                    <span className="rt"><b>8:00 PM</b></span>
                    <span className="who">
                      <span>Study hour</span>
                      <i>{hour8.going} going</i>
                    </span>
                  </button>
                </li>
              )}
              {rooms.map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => setPane({ kind: 'book', room: r })}>
                    <img className="rv" src={A.seat(1)} alt="" width={840} height={616} />
                    <span className="rt">
                      <b>{timeOf(r.startsAt)}</b>
                    </span>
                    <span className="who">
                      <bdi>{clean(r.name)}</bdi>
                      <i>Reliability {r.reliability}</i>
                    </span>
                  </button>
                </li>
              ))}
              <li className="nw">
                <button type="button" onClick={() => setPane({ kind: 'book', room: null })}>
                  <PlusIcon />
                  <b>Open a room</b>
                </button>
              </li>
            </ul>
          )}
        </section>
      </div>

      {pane && (
        <Pane label="Room" onClose={() => (setPane(null), setErr(''))}>
          <h2>
            {pane.kind === 'now'
              ? pane.friend
                ? 'Invite a friend'
                : live
                  ? 'Play now'
                  : 'Start now'
              : `${days[day]?.full}, ${pane.kind === 'hour' ? '8:00 PM' : pane.room ? timeOf(pane.room.startsAt) : hour}`}
          </h2>
          <p className="mt">
            {t.title}, {ch?.title}
            {pane.kind !== 'hour' && (pane.kind === 'now' ? !pane.friend && live : pane.room) && (
              <>
                <br />
                with <bdi>{clean(pane.kind === 'now' ? live.name : pane.room.name)}</bdi>
              </>
            )}
          </p>
          {pane.kind === 'book' && !pane.room && (
            <div className="tg" role="group" aria-label="Time">
              {hours.map((h) => (
                <button
                  type="button"
                  key={h}
                  className={'ch' + (hour === h ? ' on' : '')}
                  aria-pressed={hour === h}
                  onClick={() => setHour(h)}
                >
                  {h}
                </button>
              ))}
              {!hours.length && <p className="mt">No times left today. Pick another day.</p>}
            </div>
          )}
          {pane.kind === 'book' && !pane.room && (
            <div className="sg w" role="group" aria-label="Who can join">
              <button type="button" className={friend ? '' : 'on'} aria-pressed={!friend} onClick={() => setFriend(false)}>Anyone</button>
              <button type="button" className={friend ? 'on' : ''} aria-pressed={friend} onClick={() => setFriend(true)}>A friend</button>
            </div>
          )}
          {pane.kind === 'hour' && <p className="rec">Paired 10 minutes before, by chapter</p>}
          {pane.kind === 'book' && (pane.room || !friend) && <p className="rec">{me.mail ? 'We’ll email you 10 minutes before' : 'Reminder in the app 10 minutes before'}</p>}
          {!adult && (
            <label className="ag">
              <input type="checkbox" checked={age} onChange={(e) => setAge(e.target.checked)} />
              I’m 18 or older
            </label>
          )}
          {err && <p className="err">{err}</p>}
          <button
            type="button"
            className="b1"
            disabled={(!adult && !age) || (pane.kind === 'hour' && hour8?.mine === c) || (pane.kind === 'book' && !pane.room && !hours.length)}
            onClick={pane.kind === 'now' ? () => enter(pane.friend) : book}
          >
            {pane.kind === 'now' ? 'Enter room' : pane.kind === 'hour' ? (hour8?.mine === c ? 'Seat saved' : 'Save me a seat') : pane.room ? 'Take the seat' : friend ? 'Invite a friend' : 'Open room'}
          </button>
        </Pane>
      )}
    </>
  )
}

export function TopicPage({ me }: { me: Viewer }) {
  const [mode, setMode] = useState('m-t')
  return (
    <Shell me={me} mode={mode}>
      <TopicBody setMode={setMode} />
    </Shell>
  )
}
