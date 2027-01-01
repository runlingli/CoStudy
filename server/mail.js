// Outgoing mail. With RESEND_API_KEY and MAIL_FROM set, mail goes through the Resend HTTP API.
// Without them (local development) the message is printed to the server log instead.
export async function sendMail({ to, subject, text }) {
  const key = process.env.RESEND_API_KEY
  const from = process.env.MAIL_FROM
  if (!key || !from) {
    console.log(`[mail] to ${to}: ${subject}\n${text}`)
    return { delivered: false }
  }
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to, subject, text }),
  })
  if (!r.ok) throw new Error(`mail send failed: ${r.status}`)
  return { delivered: true }
}

// Names go into subjects and plain text: keep them on one line
export const oneLine = (s) => String(s || '').replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim().slice(0, 40) || 'Someone'

// Where links in emails point
export const siteUrl = () =>
  (process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, '')

export function validZone(tz) {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

// "Friday, January 8, 7:00 PM PST" in the reader's own time zone
export function mailTime(iso, tz) {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
    timeZoneName: 'short', timeZone: validZone(tz) ? tz : 'UTC',
  }).format(new Date(iso))
}
