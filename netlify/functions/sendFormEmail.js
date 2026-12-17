import { Client } from 'postmark'

const client = new Client(process.env.POSTMARK_API_TOKEN)

const RATE_LIMIT_WINDOW = 60 * 1000 // 1 minute
const RATE_LIMIT_MAX = 5
// Best effort only: this map lives per function instance, so it slows down a
// single noisy client but is not a guarantee.
const rateLimitMap = new Map()

// Form fields are defined in the CMS (FormSection), so names aren't fixed here.
// Instead, accept only plain, field-like names and bounded values.
const MAX_BODY_BYTES = 20_000
const MAX_FIELDS = 25
const MAX_VALUE_LENGTH = 5_000
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9 _-]{0,49}$/
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/

const escapeHtml = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

// Strip control characters (keeps tab/newline) so values can't add headers or hide text.
const clean = (s) => s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim()

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  body: JSON.stringify(body),
})

function toFields(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const entries = Object.entries(data).filter(([key]) => key !== 'website')
  if (entries.length === 0 || entries.length > MAX_FIELDS) return null

  const fields = []
  for (const [key, raw] of entries) {
    if (!FIELD_NAME.test(key)) return null
    let value
    if (typeof raw === 'string') value = raw
    else if (typeof raw === 'number' || typeof raw === 'boolean') value = String(raw)
    else if (raw == null) value = ''
    else if (Array.isArray(raw) && raw.every((v) => typeof v === 'string')) value = raw.join(', ')
    else return null
    value = clean(value)
    if (value.length > MAX_VALUE_LENGTH) return null
    fields.push([key, value])
  }
  return fields
}

export async function handler(event) {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: { Allow: 'POST' }, body: 'Method Not Allowed' }
  }

  // Netlify sets x-nf-client-connection-ip itself; x-forwarded-for can be supplied by the client.
  const ip =
    event.headers['x-nf-client-connection-ip'] ||
    (event.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    'unknown'

  const now = Date.now()
  const recentRequests = (rateLimitMap.get(ip) || []).filter((ts) => now - ts < RATE_LIMIT_WINDOW)
  if (recentRequests.length >= RATE_LIMIT_MAX) {
    return json(429, { error: 'Too many submissions. Please try again in a minute.' })
  }
  recentRequests.push(now)
  rateLimitMap.set(ip, recentRequests)
  if (rateLimitMap.size > 5000) rateLimitMap.clear()

  if (!event.body || Buffer.byteLength(event.body) > MAX_BODY_BYTES) {
    return json(413, { error: 'That message is too long.' })
  }

  let data
  try {
    data = JSON.parse(event.body)
  } catch {
    return json(400, { error: 'The form could not be read.' })
  }

  // Honeypot: pretend it worked so bots don't learn to avoid it.
  if (data && typeof data === 'object' && data.website) {
    return json(200, { success: true })
  }

  const fields = toFields(data)
  if (!fields) {
    return json(400, { error: 'The form could not be read.' })
  }

  // Let the shop hit "Reply" to answer the sender, when an email field looks valid.
  const email = fields.find(([key, value]) => /e-?mail/i.test(key) && EMAIL.test(value))?.[1]

  const htmlBody = fields
    .map(([key, value]) => `<p><strong>${escapeHtml(key)}:</strong><br>${escapeHtml(value).replace(/\n/g, '<br>')}</p>`)
    .join('\n')
  const textBody = fields.map(([key, value]) => `${key}: ${value}`).join('\n')

  try {
    await client.sendEmail({
      From: 'info@therestofthestory.store',
      To: 'info@therestofthestory.store',
      ...(email ? { ReplyTo: email } : {}),
      Subject: 'New Form Submission',
      HtmlBody: htmlBody,
      TextBody: textBody,
    })
    return json(200, { success: true })
  } catch (err) {
    console.error('sendFormEmail: Postmark send failed', err?.message || err)
    return json(500, { error: 'The message could not be sent. Please call or email us instead.' })
  }
}
