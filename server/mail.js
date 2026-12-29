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
