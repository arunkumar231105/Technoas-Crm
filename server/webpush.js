// ── Phone par naye message ki khabar (Web Push) ───────────────────────────────
//
// Owner (14 Nov 2026): "printshop main notification aa rahi hoti hain, hamare pass
// new message aata hai to koi message nahi aata". PrintShop ki app phone par
// Web Push se bajti hai; CRM ke paas ye tha hi nahi — sirf tab ka naam aur ding,
// jo browser band hote hi khamosh.
//
// Wahi tareeqa jo PrintShop ka (web-push + VAPID): har agent ka phone/computer
// apna "pata" (subscription) deta hai, hum app.crm_push_subscriptions me rakhte
// hain, aur customer ka naya message aate hi us chat ko dekh sakne wale har
// agent ko bhejte hain. iPhone par ye sirf Home Screen par lagi app me chalta hai
// (iOS 16.4+), Safari ke tab me nahi.
//
// Chabiyan: CRM_VAPID_PUBLIC_KEY / CRM_VAPID_PRIVATE_KEY (server/.env). Na hon to
// sab chup — CRM baaqi waise hi chalta hai.

import webpush from 'web-push'

let ready = null
export function pushReady() {
  if (ready !== null) return ready
  const pub = process.env.CRM_VAPID_PUBLIC_KEY, priv = process.env.CRM_VAPID_PRIVATE_KEY
  ready = Boolean(pub && priv)
  if (ready) webpush.setVapidDetails(process.env.CRM_VAPID_SUBJECT || 'https://lms.decoinkssuite.com', pub, priv)
  return ready
}
export const publicKey = () => process.env.CRM_VAPID_PUBLIC_KEY || null

let dbq = null
export function initPush(query) { dbq = query }

let subCache = { at: 0, rows: [] }
async function allSubs() {
  if (Date.now() - subCache.at < 60000) return subCache.rows
  const { rows } = await dbq(`SELECT id, user_id, endpoint, p256dh, auth FROM app.crm_push_subscriptions`)
  subCache = { at: Date.now(), rows }
  return rows
}

export async function subscribe(userId, sub, userAgent) {
  const endpoint = String(sub?.endpoint || ''), p256dh = sub?.keys?.p256dh, auth = sub?.keys?.auth
  if (!/^https:\/\//.test(endpoint) || !p256dh || !auth) throw Object.assign(new Error('That is not a push subscription'), { status: 400 })
  await dbq(
    `INSERT INTO app.crm_push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh,
       auth = EXCLUDED.auth, user_agent = EXCLUDED.user_agent, last_used_at = now()`,
    [String(userId), endpoint, p256dh, auth, String(userAgent || '').slice(0, 300)])
  subCache.at = 0
}

export async function unsubscribe(userId, endpoint) {
  await dbq(`DELETE FROM app.crm_push_subscriptions WHERE user_id = $1 AND endpoint = $2`, [String(userId), String(endpoint || '')])
  subCache.at = 0
}

export async function hasSubscription(userId) {
  const rows = await allSubs()
  return rows.filter((r) => r.user_id === String(userId)).length
}

/**
 * Bhejo. `payloadFor(userId)` har shakhs ke liye payload lautaye, ya null (is ko nahi).
 * Jo device push service bhool chuki (404/410), use hum bhi bhool jate hain.
 */
export async function sendPush(payloadFor) {
  if (!pushReady() || !dbq) return 0
  let sent = 0
  const rows = await allSubs()
  const cache = new Map()
  for (const s of rows) {
    if (!cache.has(s.user_id)) cache.set(s.user_id, payloadFor(s.user_id))
    const payload = cache.get(s.user_id)
    if (!payload) continue
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(payload), { TTL: 60 * 60 * 6, urgency: 'high' })
      sent++
    } catch (err) {
      if (err?.statusCode === 404 || err?.statusCode === 410) {
        console.warn('[push] device gone, forgotten', err.statusCode)
        await dbq(`DELETE FROM app.crm_push_subscriptions WHERE id = $1`, [s.id]).catch(() => {})
        subCache.at = 0
      } else console.error('[push] failed', err?.statusCode || '', String(err?.body || err?.message).slice(0, 200))
    }
  }
  if (sent) dbq(`UPDATE app.crm_push_subscriptions SET last_used_at = now() WHERE user_id = ANY($1::text[])`, [[...cache.keys()]]).catch(() => {})
  return sent
}
