import { useEffect, useRef, useState } from 'react'
import { api, setToken } from '../api'
import '../rooms.css'

type Step = 'signup' | 'login' | 'code' | 'password'

// Sign up and log in with a 6-digit code sent by email (design boards KSignUp, KSignUpCode).
// Accounts made before email sign-up can still use the password form.
export default function Login({ onAuthed }: { onAuthed: () => void }) {
  const [step, setStep] = useState<Step>('signup')
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [adult, setAdult] = useState(false)
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [demoUsers, setDemoUsers] = useState<string[]>([])
  const codeRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    api('/demo')
      .then((d) => d.enabled && setDemoUsers(d.users))
      .catch(() => {})
  }, [])
  useEffect(() => {
    if (step === 'code') codeRef.current?.focus()
  }, [step])

  async function run(fn: () => Promise<void>) {
    setErr('')
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const sendCode = (again = false) =>
    run(async () => {
      const body = step === 'login' || again ? { email } : { email, name, adult }
      const d = await api('/auth/code', body)
      setNote(d.devCode ? `Local run: your code is ${d.devCode}` : again ? 'We sent a new code' : '')
      setCode('')
      setStep('code')
    })

  const verify = () =>
    run(async () => {
      const d = await api('/auth/verify', { email, code })
      setToken(d.token)
      onAuthed()
    })

  const passwordLogin = () =>
    run(async () => {
      const d = await api('/login', { username: name, password })
      setToken(d.token)
      onAuthed()
    })

  const demoLogin = (n: string) =>
    run(async () => {
      const d = await api('/demo-login', { username: n })
      setToken(d.token)
      onAuthed()
    })

  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim())
  const canSend = step === 'login' ? emailOk : emailOk && name.trim() !== '' && adult

  return (
    <div className="pg lgw">
      <div className="pn lgp">
        {step === 'code' ? (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (code.length === 6) verify()
            }}
          >
            <h2>Check your email</h2>
            <p className="lgm">{email}</p>
            <input
              ref={codeRef}
              className="fi"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="6-digit code"
              aria-label="6-digit code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            />
            {note && <p className="lgm">{note}</p>}
            {err && <p className="err" role="alert">{err}</p>}
            <button className="b1" disabled={code.length !== 6 || busy}>Continue</button>
            <button type="button" className="lk" disabled={busy} onClick={() => sendCode(true)}>
              Send again
            </button>
            <button type="button" className="lk" onClick={() => { setStep('signup'); setErr(''); setNote('') }}>
              Use another email
            </button>
          </form>
        ) : step === 'password' ? (
          <form onSubmit={(e) => { e.preventDefault(); passwordLogin() }}>
            <h2>Log in with a password</h2>
            <input className="fi" placeholder="Name" aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
            <input className="fi" type="password" placeholder="Password" aria-label="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
            {err && <p className="err" role="alert">{err}</p>}
            <button className="b1" disabled={!name || !password || busy}>Log in</button>
            <button type="button" className="lk" onClick={() => { setStep('login'); setErr('') }}>Use an email code</button>
          </form>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); if (canSend) sendCode() }}>
            <h2>{step === 'signup' ? 'Sign up for CoStudy' : 'Log in'}</h2>
            {step === 'signup' && (
              <input className="fi" placeholder="Your name" aria-label="Your name" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
            )}
            <input className="fi" type="email" autoComplete="email" placeholder="Email" aria-label="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
            {step === 'signup' && (
              <label className="ag">
                <input type="checkbox" checked={adult} onChange={(e) => setAdult(e.target.checked)} />
                I’m 18 or older
              </label>
            )}
            {err && <p className="err" role="alert">{err}</p>}
            <button className="b1" disabled={!canSend || busy}>Email me a code</button>
            {step === 'signup' ? (
              <button type="button" className="lk" onClick={() => { setStep('login'); setErr('') }}>Have an account? Log in</button>
            ) : (
              <>
                <button type="button" className="lk" onClick={() => { setStep('signup'); setErr('') }}>New here? Sign up</button>
                <button type="button" className="lk" onClick={() => { setStep('password'); setErr('') }}>Log in with a password</button>
              </>
            )}
            <p className="lgt">By continuing you agree to the Terms and Privacy Policy</p>
          </form>
        )}
        {demoUsers.length > 0 && step !== 'code' && (
          <div className="lgd">
            <p className="lgm">Local demo: open an account</p>
            <div className="tg">
              {demoUsers.map((n) => (
                <button key={n} type="button" className="ch" onClick={() => demoLogin(n)}>{n}</button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
