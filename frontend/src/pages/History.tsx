import { useEffect, useMemo, useState } from 'react'
import Shell, { type Viewer } from '../Shell'
import { api } from '../api'
import { Avatar, SearchIcon } from '../ui'

type Round = {
  id: number
  topic: string
  chapter: string
  peer: string
  cells: number[]
  me: number | null
  he: number | null
  pass: boolean
  win: number | null
  at: string
}
type Missed = { key: string; topic: string; chapter: string; q: string; a: string; why: string; times: number }

const month = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
const has = (q: string, ...xs: string[]) => !q || xs.some((x) => x.toLowerCase().includes(q))

// History from the design: every round (newest first, by month), and the questions you missed
export function HistoryPage({ me }: { me: Viewer }) {
  return (
    <Shell me={me} mode="hi">
      <HistoryBody />
    </Shell>
  )
}

function HistoryBody() {
  const [tab, setTab] = useState<'rounds' | 'missed' | 'people'>('rounds')
  const [data, setData] = useState<{ rounds: Round[]; missed: Missed[] } | null>(null)
  const [err, setErr] = useState('')
  const [q, setQ] = useState('')
  const [topic, setTopic] = useState('')
  const [shown, setShown] = useState<Record<string, boolean>>({})
  const [limit, setLimit] = useState(20)

  useEffect(() => {
    api('/history').then(setData).catch((e) => setErr(e.message))
  }, [])

  const topics = useMemo(() => {
    const seen: string[] = []
    for (const r of data?.rounds || []) if (!seen.includes(r.topic)) seen.push(r.topic)
    return seen.slice(0, 5)
  }, [data])
  const s = q.trim().toLowerCase()
  const rounds = (data?.rounds || []).filter((r) => (!topic || r.topic === topic) && has(s, r.topic, r.chapter, r.peer))
  const missed = (data?.missed || []).filter((m) => (!topic || m.topic === topic) && has(s, m.topic, m.chapter, m.q))
  const wins = rounds.filter((r) => r.win === 1).length
  // One row per person: rounds together, my wins, last time, the topics
  const people = useMemo(() => {
    const m = new Map<string, { name: string; n: number; wins: number; last: string; topics: string[] }>()
    for (const r of data?.rounds || []) {
      const p = m.get(r.peer) || { name: r.peer, n: 0, wins: 0, last: r.at, topics: [] }
      p.n += 1
      if (r.win === 1) p.wins += 1
      if (r.at > p.last) p.last = r.at
      if (!p.topics.includes(r.topic)) p.topics.push(r.topic)
      m.set(r.peer, p)
    }
    return [...m.values()].sort((a, b) => (a.last < b.last ? 1 : -1))
  }, [data])
  const shownPeople = people.filter((p) => has(s, p.name))

  const gotIt = async (k: string) => {
    await api('/history/got', { key: k }).catch(() => {})
    setData((d) => d && { ...d, missed: d.missed.filter((m) => m.key !== k) })
  }

  let last = ''
  return (
    <div className="hi wr2">
      <div className="hh">
        <h1>History</h1>
        <div className="seg" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'rounds'} className={tab === 'rounds' ? 'on' : ''} onClick={() => setTab('rounds')}>
            Rounds
          </button>
          <button type="button" role="tab" aria-selected={tab === 'missed'} className={tab === 'missed' ? 'on' : ''} onClick={() => setTab('missed')}>
            Missed
          </button>
          <button type="button" role="tab" aria-selected={tab === 'people'} className={tab === 'people' ? 'on' : ''} onClick={() => setTab('people')}>
            People
          </button>
        </div>
      </div>
      <label className="se">
        <SearchIcon />
        <input
          type="search"
          aria-label="Search"
          placeholder={tab === 'missed' ? 'Topic, chapter or question' : tab === 'people' ? 'Name' : 'Topic, chapter or name'}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </label>
      {topics.length > 0 && tab !== 'people' && (
        <div className="tg">
          {['', ...topics].map((t) => (
            <button key={t || 'all'} type="button" className={'ch' + (topic === t ? ' on' : '')} onClick={() => setTopic(t)}>
              {t || 'All'}
            </button>
          ))}
        </div>
      )}
      {err && <p className="err">{err}</p>}
      {!data && !err && <p className="mt">Loading…</p>}

      {data && tab === 'rounds' && (
        <>
          <p className="cnt">
            {rounds.length} {rounds.length === 1 ? 'round' : 'rounds'}, {wins} {wins === 1 ? 'win' : 'wins'}
          </p>
          {!rounds.length && <p className="mt">{data.rounds.length ? 'Nothing matches.' : 'Rounds you finish show up here.'}</p>}
          <ul className="hl">
            {rounds.slice(0, limit).map((r) => {
              const m = month(r.at)
              const head = m !== last
              last = m
              return (
                <li key={r.id}>
                  {head && <h2>{m}</h2>}
                  <div className="hr">
                    <Avatar who={1} name={r.peer} cls="sm" />
                    <div className="hn">
                      <b>{r.chapter}</b>
                      <span>
                        {r.topic}, <bdi>{r.peer}</bdi>
                      </span>
                    </div>
                    <div className="cells" aria-label={`${r.cells.filter(Boolean).length} of 8`}>
                      {r.cells.map((c, i) => (
                        <i key={i} className={c === 1 ? 'c-own' : c === 2 ? 'c-res' : ''} />
                      ))}
                    </div>
                    <span className={'sc' + (r.win === 1 ? ' w0' : '')}>{r.me ?? '–'}</span>
                    <span className={'sc' + (r.win === -1 ? ' w1' : '')}>{r.he ?? '–'}</span>
                    <span className="dt">{day(r.at)}</span>
                  </div>
                </li>
              )
            })}
          </ul>
          {rounds.length > limit && (
            <button type="button" className="b2 more" onClick={() => setLimit(limit + 20)}>
              Show more
            </button>
          )}
        </>
      )}

      {data && tab === 'people' && (
        <>
          <p className="cnt">
            {shownPeople.length} {shownPeople.length === 1 ? 'person' : 'people'}
          </p>
          {!shownPeople.length && <p className="mt">{people.length ? 'Nothing matches.' : 'People you study with show up here.'}</p>}
          <ul className="hl">
            {shownPeople.map((p) => (
              <li key={p.name}>
                <button type="button" className="hr pr" onClick={() => { setTab('rounds'); setQ(p.name); setTopic('') }}>
                  <Avatar who={1} name={p.name} cls="sm" />
                  <div className="hn">
                    <b><bdi>{p.name}</bdi></b>
                    <span>{p.topics.join(', ')}</span>
                  </div>
                  <span className="dt">
                    {p.n} {p.n === 1 ? 'round' : 'rounds'}, {p.wins} {p.wins === 1 ? 'win' : 'wins'}
                  </span>
                  <span className="dt">{day(p.last)}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {data && tab === 'missed' && (
        <>
          <p className="cnt">
            {missed.length} {missed.length === 1 ? 'question' : 'questions'}
          </p>
          {!missed.length && <p className="mt">{data.missed.length ? 'Nothing matches.' : 'No missed questions. Nice.'}</p>}
          <ul className="ml">
            {missed.map((m) => (
              <li key={m.key}>
                <div className="mq">
                  <span className="k">
                    {m.topic}, {m.chapter}
                    {m.times > 1 ? `, missed ${m.times} times` : ''}
                  </span>
                  <b>{m.q}</b>
                  {shown[m.key] && (
                    <div className="ma">
                      <b>{m.a}</b>
                      {m.why && <p>{m.why}</p>}
                    </div>
                  )}
                </div>
                {shown[m.key] ? (
                  <button type="button" className="b2" onClick={() => gotIt(m.key)}>
                    Got it
                  </button>
                ) : (
                  <button type="button" className="b2" onClick={() => setShown({ ...shown, [m.key]: true })}>
                    Show answer
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
