// Outgoing mail. With RESEND_API_KEY and MAIL_FROM set, mail goes through the Resend HTTP API.
// Without them (local development) the message is printed to the server log instead.
export async function sendMail({ to, subject, text, html }) {
  const key = process.env.RESEND_API_KEY
  const from = process.env.MAIL_FROM
  if (!key || !from) {
    console.log(`[mail] to ${to}: ${subject}\n${text}`)
    return { delivered: false }
  }
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to, subject, text, html }),
  })
  if (!r.ok) throw new Error(`mail send failed: ${r.status}`)
  return { delivered: true }
}

// Names go into subjects and plain text: keep them on one line
export const oneLine = (s) => String(s || '').replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim().slice(0, 40) || 'Someone'

// Where links in emails point
export const siteUrl = () =>
  (process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, '')

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const FONT = "font-family:'Google Sans',Outfit,'Noto Sans SC',Arial,sans-serif"

// The HTML side of a mail, from the design: logo, picture, title, a few lines, buttons, small print.
// art is a file in /art/mail; buttons are [label, url, quiet?]; foot is text or [text, label, url].
export function letter({ art, title, code, lines = [], buttons = [], foot }) {
  const site = siteUrl()
  const [note, label, url] = [foot].flat()
  const btn = ([t, u, quiet], i) =>
    `<a href="${esc(u)}" style="display:block;margin-top:${i ? 10 : 22}px;padding:16px;border-radius:28px;background:${quiet ? '#F0F1ED' : '#4C5059'};color:${quiet ? '#3E424B' : '#FDFEFD'};font-size:17px;text-align:center;text-decoration:none">${esc(t)}</a>`
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light"></head>
<body style="margin:0;background:#EFF0EC;color:#3E424B;${FONT}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EFF0EC"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#FDFEFD;border-radius:32px"><tr><td style="padding:30px 32px 36px;${FONT}">
<img src="${site}/art/mail/logo.png" width="40" height="40" alt="CoStudy" style="display:block">
${art ? `<img src="${site}/art/mail/${art}.png" width="260" alt="" style="display:block;width:100%;max-width:260px;height:auto;margin:6px auto 0">` : ''}
<h1 style="margin:${art ? 4 : 26}px 0 0;font-size:${code ? 44 : 30}px;line-height:1.2;font-weight:500;overflow-wrap:anywhere${code ? ';letter-spacing:.14em' : ''}">${esc(title)}</h1>
${lines.length ? `<p style="margin:12px 0 0;font-size:17px;line-height:1.5;color:#656A73;overflow-wrap:anywhere">${lines.map(esc).join('<br>')}</p>` : ''}
${buttons.map(btn).join('\n')}
</td></tr></table>
${note ? `<p style="margin:20px 0 0;font-size:15px;line-height:1.5;color:#656A73;${FONT}">${esc(note)}${url ? ` <a href="${esc(url)}" style="color:#656A73">${esc(label)}</a>` : ''}</p>` : ''}
</td></tr></table></body></html>`
}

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
