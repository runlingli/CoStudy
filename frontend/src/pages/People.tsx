import { useEffect, useState } from 'react'
import { api } from '../api'
import { Pane, clean } from '../ui'

export interface Person {
  id: number
  name: string
  reliability?: number
}
const OTHER = 'Something else'

// One other person: block or report them, and for a friend, take them off your list
export function PersonPane({
  person,
  friend,
  onClose,
  onGone,
}: {
  person: Person
  friend?: boolean
  onClose: () => void
  onGone: () => void // closed after they were blocked or removed
}) {
  const [step, setStep] = useState<'who' | 'report' | 'sent' | 'remove'>('who')
  const [blocked, setBlocked] = useState(false)
  const [reasons, setReasons] = useState<string[]>([])
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const name = <bdi>{clean(person.name)}</bdi>

  useEffect(() => {
    if (step === 'report' && !reasons.length)
      api('/people').then((d) => setReasons(d.reasons)).catch((e) => setErr(e.message))
  }, [step, reasons.length])

  const send = async (path: string, body: object, then: () => void) => {
    setBusy(true)
    setErr('')
    try {
      await api(`/people/${person.id}/${path}`, body)
      then()
    } catch (e) {
      setErr((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const close = blocked ? onGone : onClose

  return (
    <Pane label="Player" onClose={close}>
      {step === 'who' && (
        <>
          <h2>{name}</h2>
          <p className="mt">{blocked ? 'You won’t be matched again' : person.reliability !== undefined ? `Reliability ${person.reliability}` : ''}</p>
          <button type="button" className="b2 gl r9" disabled={busy} onClick={() => send(blocked ? 'unblock' : 'block', {}, () => setBlocked(!blocked))}>
            {blocked ? 'Unblock' : 'Block'}
          </button>
          <button type="button" className="b2 gl" onClick={() => setStep('report')}>Report</button>
          {friend && !blocked && <button type="button" className="qt" onClick={() => setStep('remove')}>Remove friend</button>}
        </>
      )}
      {step === 'report' && (
        <>
          <h2>Report {name}</h2>
          <div className="op9" role="group" aria-label="Reason">
            {reasons.map((r) => (
              <button key={r} type="button" className={reason === r ? 'on' : ''} aria-pressed={reason === r} onClick={() => setReason(r)}>{r}</button>
            ))}
          </div>
          {reason === OTHER && (
            <textarea className="fi ta" aria-label="What happened" placeholder="What happened" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
          )}
          <button
            type="button"
            className="b1 r8"
            disabled={!reason || busy}
            onClick={() => send('report', { reason, note: reason === OTHER ? note : '' }, () => { setBlocked(true); setStep('sent') })}
          >
            Send
          </button>
        </>
      )}
      {step === 'sent' && (
        <>
          <h2>Report sent</h2>
          <p className="mt">They’re blocked too</p>
          <button type="button" className="b1" onClick={close}>Done</button>
        </>
      )}
      {step === 'remove' && (
        <>
          <h2>Remove {name}?</h2>
          <p className="mt">You leave each other’s lists. Rooms you booked stay.</p>
          <button type="button" className="b1" onClick={onClose}>Keep</button>
          <button type="button" className="b2 gl" disabled={busy} onClick={() => send('remove', {}, onGone)}>Remove friend</button>
        </>
      )}
      {err && <p className="err" role="alert">{err}</p>}
    </Pane>
  )
}
