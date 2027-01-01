import { useCallback, useEffect, useRef, useState } from 'react'
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate,
  Link,
  useNavigate,
} from 'react-router-dom'
import { api, clearToken, getToken } from './api'
import Login from './pages/Login'
import Partner from './pages/Partner'
import Home from './pages/Home'
import Import from './pages/Import'
import Material from './pages/Material'
import Play from './pages/Play'
import { HomePage, FieldPage, TopicPage } from './pages/Explore'
import RoomPage from './pages/Room'
import { HistoryPage } from './pages/History'
import { PlanPage } from './pages/Plans'
import { lazy, Suspense } from 'react'
const DuelPage = lazy(() => import('./duel/Duel'))
import './rooms.css'

export interface Me {
  user: { id: number; username: string; reliability?: number; adult?: number; mail?: number }
  partnership: {
    id: number
    status: string
    invite_code?: string
    points?: number
  } | null
  partner: { username: string } | null
  points?: number
}

/* eslint-disable @typescript-eslint/no-explicit-any */

// Two short beeps; fails silently when the browser blocks autoplay
function playInviteBeep() {
  try {
    const AC =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext
    if (!AC) return
    const ctx = new AC()
    const beep = (when: number, freq: number) => {
      const o = ctx.createOscillator()
      const g = ctx.createGain()
      o.type = 'sine'
      o.frequency.value = freq
      g.gain.setValueAtTime(0.0001, ctx.currentTime + when)
      g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + when + 0.02)
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + when + 0.28)
      o.connect(g).connect(ctx.destination)
      o.start(ctx.currentTime + when)
      o.stop(ctx.currentTime + when + 0.3)
    }
    beep(0, 880)
    beep(0.18, 1175)
  } catch {
    /* no-op */
  }
}

// Global invite notice: floats bottom right until accepted, declined or snoozed
function InviteBanner() {
  const nav = useNavigate()
  const [incoming, setIncoming] = useState<any[]>([])
  const dismissedRef = useRef<Set<number>>(new Set())
  const seenRef = useRef<Set<number>>(new Set())

  const poll = useCallback(() => {
    api('/invites')
      .then((d) => setIncoming(d.incoming || []))
      .catch(() => {})
  }, [])

  useEffect(() => {
    poll()
    const t = setInterval(poll, 3000)
    return () => clearInterval(t)
  }, [poll])

  // Beep once when a new invite shows up
  useEffect(() => {
    for (const inv of incoming) {
      if (!seenRef.current.has(inv.session_id)) {
        seenRef.current.add(inv.session_id)
        if (!dismissedRef.current.has(inv.session_id)) playInviteBeep()
      }
    }
  }, [incoming])

  const inv = incoming.find((x) => !dismissedRef.current.has(x.session_id))
  if (!inv) return null
  const modeLabel = inv.mode === 'asymmetric_choice' ? '不对称' : '共答'
  return (
    <div className="fixed bottom-4 right-4 z-30 w-80 max-w-[calc(100vw-2rem)] rounded-md border border-amber-400 bg-amber-50 p-4 shadow-lg">
      <div className="mb-1 text-xs text-amber-700">📩 新邀请</div>
      <div className="text-sm leading-snug">
        <b>{inv.inviter_name}</b> 邀请你玩
        <br />
        「{inv.piece_title}」（{modeLabel}）
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          onClick={async () => {
            try {
              await api(`/play/${inv.session_id}/accept`, {})
              nav(`/play/${inv.session_id}`)
            } catch {
              poll()
            }
          }}
          className="border border-neutral-800 bg-neutral-800 px-3 py-1 text-sm text-white"
        >
          接受
        </button>
        <button
          onClick={async () => {
            try {
              await api(`/play/${inv.session_id}/cancel`, {})
            } catch {
              /* ignore */
            }
            poll()
          }}
          className="border border-neutral-400 px-3 py-1 text-sm"
        >
          拒绝
        </button>
        <button
          onClick={() => {
            dismissedRef.current.add(inv.session_id)
            setIncoming([...incoming])
          }}
          className="text-xs text-neutral-500 underline"
          title="本次会话内忽略此邀请"
        >
          稍后
        </button>
      </div>
    </div>
  )
}

// The older library flow (fixed partner, own materials) and the duel screen
function LibraryShell({ me, reload }: { me: Me; reload: () => void }) {
  const nav = useNavigate()
  return (
    <div className="min-h-screen bg-white text-neutral-800">
      <header className="flex items-center justify-between border-b border-neutral-300 px-5 py-3 text-sm">
        <Link to="/library" className="font-semibold">
          CoStudy
        </Link>
        <div className="text-neutral-500">
          {me.user.username}
          {me.partner ? ` · 搭档 ${me.partner.username}` : ' · 未绑定搭档'}
          {me.partner && (
            <span className="ml-2 text-amber-700">
              · 积分 {me.points ?? 0}
            </span>
          )}
          <button
            className="ml-3 text-neutral-500 underline"
            onClick={async () => {
              // Tell the server first: close all playing sessions and invalidate the token
              try {
                await api('/logout', {})
              } catch {
                /* ignore */
              }
              clearToken()
              reload()
              nav('/')
            }}
          >
            退出
          </button>
        </div>
      </header>
      <InviteBanner />
      <main className="mx-auto max-w-6xl px-5 py-6">
        <Routes>
          <Route path="/library" element={<Home me={me} />} />
          <Route
            path="/onboarding/partner"
            element={<Partner reload={reload} />}
          />
          <Route path="/upload" element={<Import />} />
          <Route path="/material/:id" element={<Material />} />
          <Route path="/play/:sid" element={<Play />} />
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
      </main>
    </div>
  )
}

const viewer = (me: Me) => ({
  id: me.user.id,
  username: me.user.username,
  reliability: me.user.reliability ?? 100,
  adult: me.user.adult ?? 0,
  mail: !!me.user.mail,
})

export default function App() {
  const [me, setMe] = useState<Me | null>(null)
  const [loading, setLoading] = useState(true)

  const reload = () => {
    if (!getToken()) {
      setMe(null)
      setLoading(false)
      return
    }
    setLoading(true)
    api('/me')
      .then((d) => {
        setMe(d)
        // Emails show times in this browser's zone
        api('/me/tz', { tz: Intl.DateTimeFormat().resolvedOptions().timeZone }).catch(() => {})
      })
      .catch(() => {
        clearToken()
        setMe(null)
      })
      .finally(() => setLoading(false))
  }

  useEffect(reload, [])

  if (loading)
    return <p className="p-6 text-sm text-neutral-500">加载中…</p>

  return (
    <BrowserRouter>
      {!me ? (
        <Login onAuthed={reload} />
      ) : (
        <Routes>
          <Route path="/" element={<HomePage me={viewer(me)} />} />
          <Route path="/f/:id" element={<FieldPage me={viewer(me)} />} />
          <Route path="/t/:id" element={<TopicPage me={viewer(me)} />} />
          <Route path="/room/:id" element={<RoomPage me={viewer(me)} />} />
          <Route path="/plan/:token" element={<PlanPage me={viewer(me)} />} />
          <Route path="/history" element={<HistoryPage me={viewer(me)} />} />
          <Route path="/duel/:id" element={<Suspense fallback={null}><DuelPage /></Suspense>} />
          <Route path="*" element={<LibraryShell me={me} reload={reload} />} />
        </Routes>
      )}
    </BrowserRouter>
  )
}
