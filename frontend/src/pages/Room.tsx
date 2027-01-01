import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api } from '../api'
import Shell, { useShell, type Viewer } from '../Shell'
import { PersonPane } from './People'
import { NextPane } from './Plans'
import { Avatar, SCENE_ART, art, clean } from '../ui'

/* eslint-disable @typescript-eslint/no-explicit-any */

// Reading text: blank lines split paragraphs, "## " starts a heading, ==word== is highlighted
function Reading({ text }: { text: string }) {
  const inline = (s: string) =>
    s.split(/(==[^=]+==)/g).map((part, i) =>
      part.startsWith('==') && part.endsWith('==') ? <mark key={i}>{part.slice(2, -2)}</mark> : part,
    )
  const out: ReactNode[] = []
  text.split(/\n\s*\n/).forEach((block, i) => {
    block.split('\n').forEach((line, j) => {
      const l = line.trim()
      if (!l) return
      if (l.startsWith('## ')) out.push(<h2 key={`${i}.${j}`}>{inline(l.slice(3))}</h2>)
      else out.push(<p key={`${i}.${j}`}>{inline(l)}</p>)
    })
  })
  return <>{out}</>
}

const fmt = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`

function RoomBody({ setMode }: { setMode: (m: string) => void }) {
  const { id } = useParams()
  const nav = useNavigate()
  const { me, dark } = useShell()
  const A = art(dark)
  const [r, setR] = useState<any>(null)
  const [err, setErr] = useState('')
  const [copied, setCopied] = useState(false)
  const [person, setPerson] = useState(false)
  const [next, setNext] = useState(false)
  const [watch, setWatch] = useState<boolean | null>(null)
  const [tick, setTick] = useState(0)
  const [hot, setHot] = useState(-1) // scene highlighted while drawing one of two
  const [shown, setShown] = useState(-1) // scene shown full screen after the draw
  const busy = useRef(false)

  const load = useCallback(() => {
    api(`/rooms/${id}`)
      .then((d) => setR(d))
      .catch((e) => setErr(e.message))
  }, [id])
  useEffect(() => {
    load()
    const iv = setInterval(load, 1500)
    const t = setInterval(() => setTick((x) => x + 1), 1000)
    return () => (clearInterval(iv), clearInterval(t))
  }, [load])

  const act = async (path: string, body: object = {}) => {
    if (busy.current) return
    busy.current = true
    setErr('')
    try {
      const d = await api(`/rooms/${id}/${path}`, body)
      if (d && d.k) setR(d)
      return d
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      busy.current = false
    }
  }

  // When the duel starts, both sides open the duel page
  useEffect(() => {
    if (r?.k === 'duel') nav(`/duel/${r.id}`)
  }, [r, nav])

  // Two different picks: hop between the two, then land on the server's choice
  const stage = r?.k
  const scene = r?.scene
  const myPick = r?.myPick
  const peerPick = r?.peerPick
  useEffect(() => {
    if (stage !== 'pick' || scene === null || scene === undefined || shown >= 0) return
    const pair = [myPick, peerPick]
    if (pair[0] === pair[1]) {
      const t = setTimeout(() => setShown(scene), 700)
      return () => clearTimeout(t)
    }
    let n = 0
    let timer: ReturnType<typeof setTimeout>
    const step = () => {
      n += 1
      if (n < 10) {
        setHot(pair[n % 2])
        timer = setTimeout(step, 90 + n * 26)
      } else {
        setHot(scene)
        timer = setTimeout(() => setShown(scene), 800)
      }
    }
    timer = setTimeout(step, 600)
    return () => clearTimeout(timer)
  }, [stage, scene, myPick, peerPick, shown])

  const k = r?.k
  useEffect(() => setMode('m-r'), [setMode])
  if (!r) return err ? <p className="err">{err}</p> : null

  const peer = r.peer ? clean(r.peer.name) : ''
  const home = () => nav('/')
  const toTopic = (d?: number) =>
    nav(`/t/${r.topic.id}?c=${r.chapter}${d === undefined ? '' : `&d=${d}`}`)

  // ============ Reading ============
  if (k === 'read') {
    const rk = `${r.topic.title}, chapter ${r.chapter + 1}${r.rounds > 1 ? `, round ${r.round + 1} of ${r.rounds}` : ''}`
    const status = r.meReady && r.peerReady ? 'Both ready' : r.meReady ? `Waiting for ${peer}` : r.peerReady ? `${peer} is ready` : `${peer} is reading`
    return (
      <>
        <article className="ar">
          <p className="k">{rk}</p>
          <h1>{r.reading.title}</h1>
          <Reading text={r.reading.text} />
        </article>
        <div className="rb" role="status">
          <Avatar who={0} name={me.username} cls={r.meReady ? '' : 'wt'} />
          <Avatar who={1} name={r.peer?.name || '?'} cls={r.peerReady ? '' : 'wt'} />
          <p>{status}</p>
          <button type="button" className="b1" disabled={r.meReady} onClick={() => act('ready')}>
            I’m ready
          </button>
        </div>
      </>
    )
  }

  // ============ Pick a scene ============
  if (k === 'pick') {
    const mine = r.myPick
    const his = r.peerPick
    const title =
      mine === null || mine === undefined
        ? 'Pick a scene'
        : his === null || his === undefined
          ? `Waiting for ${peer}`
          : mine === his
            ? 'You picked the same one'
            : 'Drawing one of the two'
    return (
      <>
        <section className="pk">
          <h1 role="status">{title}</h1>
          <ul className="pg7">
            {r.scenes.map((name: string, i: number) => {
              const both = his !== null && his !== undefined
              const cls = (hot === i ? 'hot ' : '') + (both && mine !== i && his !== i ? 'dimm' : '')
              return (
                <li key={name}>
                  <button
                    type="button"
                    className={cls}
                    aria-pressed={mine === i}
                    onClick={() => (mine === null || mine === undefined) && act('pick', { scene: i })}
                  >
                    <img className="im" src={SCENE_ART[i]} alt="" />
                    {mine === i && <Avatar who={0} name={me.username} />}
                    {his === i && both && <Avatar who={1} name={r.peer?.name || '?'} />}
                    <span className="nm">{name}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
        {shown >= 0 && (
          <div className="fu">
            <img src={SCENE_ART[shown]} alt="" />
            <div>
              <h1>{r.scenes[shown]}</h1>
              <button type="button" className="b1" onClick={() => act('duel')}>
                Start duel
              </button>
            </div>
          </div>
        )}
        {err && <p className="err">{err}</p>}
      </>
    )
  }

  // ============ Waiting, both here, results ============
  const more = r.round + 1 < r.rounds
  const last = r.lastChapter
  const img = ({ soon: 3, wait: 2, none: 2, both: 0, late: 2, done: 0, keep: 0, booked: 3, closed: 2, bye: 2, solo: 0, duel: 0 } as any)[k] ?? 2
  const ct = `Chapter ${r.chapter + 1}, ${r.chapterTitle}`
  const solo = r.solo // strangers, and only one of us passed
  const big =
    ({
      booked: 'Booked',
      soon: 'Starts in 10 minutes',
      wait: peer ? `Waiting for ${peer}` : r.friend ? 'Invite a friend' : 'Waiting for someone',
      none: 'No one yet',
      both: 'You’re both here',
      late: 'They didn’t show up',
      closed: 'This room is closed',
      bye: `${peer} has to go`,
      solo: !solo?.passed ? 'Almost there' : last ? `All ${r.topic.chapters} chapters done` : `Chapter ${r.chapter + 1} passed`,
      done: more ? `Round ${r.round + 1} of ${r.rounds} done` : last ? `All ${r.topic.chapters} chapters done` : `Chapter ${r.chapter + 1} done`,
      keep: `Waiting for ${peer}`,
      duel: 'Starting the duel',
    } as any)[k] || ''
  const sub =
    k === 'late'
      ? 'Your score stays the same'
      : k === 'bye'
        ? `Next, ${more ? r.chapterTitle : r.nextTitle}`
      : k === 'solo'
        ? !solo.passed ? `You need ${solo.need} more, ${peer} moves on` : last ? r.topic.title : `Next, ${more ? r.chapterTitle : r.nextTitle}`
      : solo
        ? `Trying ${r.chapterTitle} again`
      : k === 'done' || k === 'keep'
        ? `${more ? r.chapterTitle : last ? r.topic.title : `Next, ${r.nextTitle}`}\nwith ${peer}`
        : `${r.topic.title}\n${ct}${r.rounds > 1 ? `\nRound ${r.round + 1} of ${r.rounds}` : ''}${peer && k !== 'wait' ? `\nwith ${peer}` : ''}`
  const showNo = (k === 'wait' && !peer) || k === 'none'
  void tick
  const waited = r.startsAt ? 0 : Math.max(0, Math.floor((Date.now() - new Date(r.createdAt).getTime()) / 1000))
  const bar = k === 'done' || (k === 'keep' && !solo) || (k === 'solo' && solo.passed)
  const bn = more ? r.rounds : r.topic.chapters
  const bd = more ? r.round : r.chapter

  const copy = () => {
    const url = `${location.origin}/?room=${r.code}`
    navigator.clipboard?.writeText(`Join me on CoStudy, room ${r.code}: ${url}`).catch(() => {})
    setCopied(true)
  }
  const leave = (then: () => void) => act('leave').then(then)

  const B: Record<string, [string | 0, (() => void) | 0, string | 0 | false, (() => void) | 0]> = {
    booked: [0, 0, 'Back', home],
    soon: ['I’m here', () => act('here'), 0, 0],
    wait: peer ? [0, 0, 'Leave', () => leave(() => toTopic())] : [copied ? 'Link copied' : 'Copy link', copy, 'Leave', () => leave(() => toTopic())],
    none: ['Keep waiting', () => act('wait'), 'Pick a time', () => leave(() => toTopic(1))],
    both: ['Start reading', () => act('begin'), 0, 0],
    late: ['Play now', () => toTopic(), 'Pick a time', () => toTopic(1)],
    closed: ['Home', home, 0, 0],
    bye: ['Pick a time', () => setNext(true), 'Find someone else', () => nav(`/t/${r.topic.id}?c=${more ? r.chapter : r.chapter + 1}`)],
    done: last ? ['Home', () => leave(home), 0, 0] : ['Keep going', () => act('keep'), 'Pick a time', () => setNext(true)],
    keep: [0, 0, 'Stop here', () => leave(home)],
    solo: [
      !solo?.passed ? 'Find someone else' : last ? 'Home' : more ? 'Next round' : 'Next chapter',
      () => leave(solo?.passed && last ? home : () => nav(`/t/${r.topic.id}?c=${solo?.passed && !more ? r.chapter + 1 : r.chapter}`)),
      !solo?.gone && 'Try again together', () => act('keep'),
    ],
    duel: [0, 0, 0, 0],
  }
  const [b1, on1, b2, on2] = B[k] || [0, 0, 0, 0]

  return (
    <section className="ro">
      <div className="ri">
        {[0, 1, 2, 3].map((i) => (
          <img key={i} className={i === img ? 'on' : ''} src={A.seat(i)} alt="" width={840} height={616} />
        ))}
      </div>
      <div className="rx">
        <h1 role="status">{big}</h1>
        <p>{sub}</p>
        {showNo && (
          <div className="no">
            <span>Room</span>
            <b>{r.code}</b>
            <span className="cl2">{fmt(waited)}</span>
          </div>
        )}
        {bar && (
          <div className="br" role="img" aria-label={`${bd + 1} of ${bn}`}>
            {Array.from({ length: bn }, (_, i) => (
              <i key={i} className={i <= bd ? 'on' : ''} />
            ))}
          </div>
        )}
        <div className="bs">
          {b1 ? (
            <button type="button" className="b1" onClick={on1 || undefined}>
              {b1}
            </button>
          ) : null}
          {b2 ? (
            <button type="button" className="b2" onClick={on2 || undefined}>
              {b2}
            </button>
          ) : null}
        </div>
        {((k === 'done' && !last) || (k === 'solo' && !(last && solo.passed))) && (
          <button type="button" className="qt" onClick={() => leave(home)}>
            Stop here
          </button>
        )}
        {k === 'none' && !r.friend && me.mail && (
          <button
            type="button"
            className="qt"
            aria-pressed={watch ?? r.watching}
            onClick={() => {
              const on = !(watch ?? r.watching)
              setWatch(on)
              api('/watch', { topic: r.topic.id, chapter: r.chapter, on }).catch((e) => { setWatch(null); setErr(e.message) })
            }}
          >
            {(watch ?? r.watching) ? 'We’ll email you' : 'Email me when someone comes'}
          </button>
        )}
        {r.peer && (
          <button type="button" className="qt" onClick={() => setPerson(true)}>
            Report or block
          </button>
        )}
        {err && <p className="err">{err}</p>}
      </div>
      {next && r.peer && (
        <NextPane
          to={r.peer}
          next={{ topic: r.topic.id, title: r.topic.title, chapter: more ? r.chapter : r.chapter + 1, chapterTitle: more ? r.chapterTitle : r.nextTitle }}
          onSent={() => (k === 'done' ? leave(home) : home())}
          onClose={() => setNext(false)}
        />
      )}
      {person && r.peer && (
        <PersonPane person={r.peer} onClose={() => setPerson(false)} onGone={home} />
      )}
    </section>
  )
}

export default function RoomPage({ me }: { me: Viewer }) {
  const [mode, setMode] = useState('m-r')
  return (
    <Shell me={me} mode={mode}>
      <RoomBody setMode={setMode} />
    </Shell>
  )
}
