import { createContext, useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, clearToken } from './api'
import { Avatar, Logo, Pane, YouPane, useDark } from './ui'

export interface Viewer {
  id: number
  username: string
  reliability: number
  adult: number
  mail: boolean
}

interface ShellCtx {
  me: Viewer
  dark: boolean
  setAdult: () => void
}
const Ctx = createContext<ShellCtx | null>(null)
export const useShell = () => useContext(Ctx) as ShellCtx

// Page frame from the design: logo, room number box, your avatar (opens reliability and dark mode)
export default function Shell({
  me,
  mode,
  children,
}: {
  me: Viewer
  mode: string
  children: ReactNode
}) {
  const nav = useNavigate()
  const [dark, setDark] = useDark()
  const [code, setCode] = useState('')
  const [err, setErr] = useState('')
  const [score, setScore] = useState(false)
  const [adult, setAdultState] = useState(!!me.adult)

  const [ask, setAsk] = useState<string | null>(null) // room number waiting for the age box
  const [age, setAge] = useState(false)
  const joinCode = async (c: string, confirmed = false) => {
    if (!adult && !confirmed) return setAsk(c)
    setErr('')
    try {
      const r = await api('/rooms/join', { code: c, adult: true })
      setAdultState(true)
      setAsk(null)
      setCode('')
      nav(`/room/${r.id}`)
    } catch (x) {
      setErr((x as Error).message)
    }
  }
  const join = (e: FormEvent) => {
    e.preventDefault()
    if (code.length === 4) joinCode(code)
  }
  // A shared link looks like /?room=1234: join that room once signed in
  useEffect(() => {
    const c = new URLSearchParams(location.search).get('room')
    if (c && /^\d{4}$/.test(c)) {
      history.replaceState(null, '', location.pathname)
      joinCode(c)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <Ctx.Provider value={{ me: { ...me, adult: adult ? 1 : 0 }, dark, setAdult: () => setAdultState(true) }}>
      <div className={'pg k2' + (dark ? ' nt' : '')}>
        <div className="wr">
          <header className="hd">
            <button type="button" className="lg" aria-label="CoStudy home" onClick={() => nav('/')}>
              <Logo />
              <span>CoStudy</span>
            </button>
            <form className="rc" onSubmit={join}>
              <input
                inputMode="numeric"
                maxLength={4}
                aria-label="Room number"
                placeholder="Room number"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
              />
              <button type="submit" className={code.length === 4 ? 'on' : ''}>
                Join
              </button>
            </form>
            <button type="button" className="me" aria-label="You" onClick={() => setScore(true)}>
              <Avatar who={0} name={me.username} cls="mea" />
            </button>
          </header>
          {err && (
            <p className="err" role="alert">
              {err}
            </p>
          )}
          <main className={mode}>{children}</main>
        </div>
        {ask && (
          <Pane label="Join room" onClose={() => setAsk(null)}>
            <h2>Room {ask}</h2>
            <label className="ag">
              <input type="checkbox" checked={age} onChange={(e) => setAge(e.target.checked)} />
              I’m 18 or older
            </label>
            <button type="button" className="b1" disabled={!age} onClick={() => joinCode(ask, true)}>
              Join
            </button>
          </Pane>
        )}
        {score && (
          <YouPane
            name={me.username}
            dark={dark}
            setDark={setDark}
            onClose={() => setScore(false)}
            onHistory={() => { setScore(false); nav('/history') }}
            onSignOut={() => { clearToken(); location.href = '/' }}
          />
        )}
      </div>
    </Ctx.Provider>
  )
}
