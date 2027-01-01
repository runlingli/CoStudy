import { useEffect, useState } from 'react'
import { api } from '../api'
import { Pane, clean } from '../ui'

export interface Person {
  id: number
  name: string
}

// Everything you can do about one person. Friends get the full list, a room partner only report and block.
export function PersonPane({
  person,
  friend,
  onClose,
  onGone,
  onPlan,
  onRounds,
}: {
  person: Person
  friend?: boolean
  onClose: () => void
  onGone: () => void // they were blocked or removed
  onPlan?: () => void
  onRounds?: () => void
}) {
  const [step, setStep] = useState<'menu' | 'report' | 'block' | 'remove' | 'sent'>('menu')
  const [reasons, setReasons] = useState<string[]>([])
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [also, setAlso] = useState(true)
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
  // After a report that also blocked, closing the pane must refresh the page behind it
  const close = () => (step === 'sent' && also ? onGone() : onClose())

  return (
    <Pane label={clean(person.name)} onClose={close}>
      {step === 'menu' && (
        <>
          <h2>{name}</h2>
          <div className="mn">
            {onPlan && <button type="button" className="b1" onClick={onPlan}>Pick a time</button>}
            {onRounds && <button type="button" className="b2" onClick={onRounds}>See rounds</button>}
            <button type="button" className="b2" onClick={() => setStep('report')}>Report</button>
            <button type="button" className="b2" onClick={() => setStep('block')}>Block</button>
            {friend && <button type="button" className="b2" onClick={() => setStep('remove')}>Remove friend</button>}
          </div>
        </>
      )}
      {step === 'report' && (
        <>
          <h2>Report {name}</h2>
          <div className="tg" role="group" aria-label="Reason">
            {reasons.map((r) => (
              <button key={r} type="button" className={'ch' + (reason === r ? ' on' : '')} aria-pressed={reason === r} onClick={() => setReason(r)}>
                {r}
              </button>
            ))}
          </div>
          <textarea className="fi ta" aria-label="What happened" placeholder="What happened (optional)" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
          <label className="ag">
            <input type="checkbox" checked={also} onChange={(e) => setAlso(e.target.checked)} />
            Block them too
          </label>
          <button type="button" className="b1" disabled={!reason || busy} onClick={() => send('report', { reason, note, block: also }, () => setStep('sent'))}>
            Send report
          </button>
        </>
      )}
      {step === 'sent' && (
        <>
          <h2>Report sent</h2>
          <p className="mt">We don’t tell {name} who reported them.</p>
          <div className="mn">
            <button type="button" className="b1" onClick={close}>Done</button>
          </div>
        </>
      )}
      {step === 'block' && (
        <>
          <h2>Block {name}?</h2>
          <p className="mt">
            You won’t see or meet each other here, and any room you share closes now. They aren’t told. You can undo this in History, People.
          </p>
          <div className="mn">
            <button type="button" className="b1" disabled={busy} onClick={() => send('block', {}, onGone)}>Block</button>
          </div>
        </>
      )}
      {step === 'remove' && (
        <>
          <h2>Remove {name}?</h2>
          <p className="mt">You leave each other’s friend lists and open invites end. Rooms already booked stay, and so does your history.</p>
          <div className="mn">
            <button type="button" className="b1" disabled={busy} onClick={() => send('remove', {}, onGone)}>Remove friend</button>
          </div>
        </>
      )}
      {err && <p className="err" role="alert">{err}</p>}
    </Pane>
  )
}
