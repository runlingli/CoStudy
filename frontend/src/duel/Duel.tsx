import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import './duel.css'
import tpl from './template.html?raw'
import { Component as Game, setData } from './engine.js'
import { api } from '../api'
import { SCENE_ART } from '../ui'

Game.template = tpl

// Room scenes, in the server's order, and the duel pack each one plays
const PACKS = ['magic', 'sword', 'mecha', 'scroll', 'stars']

type Play = {
  id: number
  attempt: string
  side: number
  stage: string
  scene: number | null
  chapter: number
  chapters: number
  chapterTitle: string
  names: [string, string]
  fails: number
  strangers: boolean
  keep: { me: Record<string, number>; he: Record<string, number> }
  md: unknown[]
  qs: unknown[]
  ended: boolean
}

// The duel for one attempt at a room's round. Each side runs the game; the
// partner's answers, hints and Next presses arrive as moves from the server.
export default function DuelPage() {
  const { id } = useParams()
  const nav = useNavigate()
  const [p, setP] = useState<Play | null>(null)
  const [err, setErr] = useState('')
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const game = useRef<any>(null)
  const attempt = p?.attempt

  useEffect(() => {
    api(`/rooms/${id}/play`)
      .then((d: Play) => {
        if (d.stage !== 'duel' || d.ended || d.qs.length < 8) return nav(`/room/${id}`, { replace: true })
        const n = d.chapter + 1 <= d.chapters ? `Chapter ${d.chapter + 1}` : ''
        setData({
          qs: d.qs,
          md: d.md,
          names: d.names,
          ch: {
            next: n,
            unlock: n ? `${n} unlocked together` : 'Topic finished together',
            on: n ? `On to ${n}` : 'Topic finished',
            solo: `Chapter ${d.chapter} passed`,
            passed: `You both passed Chapter ${d.chapter}`,
          },
        })
        setP(d)
      })
      .catch((e) => setErr(e.message))
  }, [id, nav])

  // The partner's moves for this attempt
  useEffect(() => {
    if (!attempt) return
    let stop = false
    const poll = async () => {
      try {
        const d = await api(`/rooms/${id}/moves?attempt=${encodeURIComponent(attempt)}`)
        if (!stop) game.current?.setMoves(d.moves)
      } catch {
        /* try again on the next beat */
      }
      if (!stop) setTimeout(poll, 700)
    }
    poll()
    return () => {
      stop = true
    }
  }, [id, attempt])

  const onMove = useCallback(
    (k: string, v: unknown) => {
      const send = (n: number) =>
        api(`/rooms/${id}/moves`, { attempt, k, v }).catch(() => n && setTimeout(() => send(n - 1), 800))
      send(3)
    },
    [id, attempt],
  )
  const onEnd = useCallback(
    (got: Record<string, number>, score?: number) => {
      api(`/rooms/${id}/end`, { attempt, got, score }).catch(() => {})
    },
    [id, attempt],
  )
  const onExit = useCallback(() => nav(`/room/${id}`), [id, nav])

  if (err) return <p className="err" style={{ padding: 32 }}>{err}</p>
  if (!p) return null
  return (
    <div className="dcg">
      <Game
        ref={game}
        pk={PACKS[p.scene ?? 4] || 'stars'}
        art={SCENE_ART[p.scene ?? 4]}
        side={p.side}
        fails={p.fails}
        strangers={p.strangers}
        keep={p.keep}
        onMove={onMove}
        onEnd={onEnd}
        onExit={onExit}
      />
    </div>
  )
}
