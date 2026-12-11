// Chatwoot integration — SHADOW MODE pehle (Meta integration ko koi haath nahi).
//
// Testing ke waqt:
//   Facebook ──→ Direct Meta Integration ──→ CRM screen   (jaisa abhi hai, waisa hi)
//           └──→ Chatwoot ──→ webhook ──→ shadow table    (agent ko nahi dikhta)
//
// .env flags (sab default OFF/safe — kuch set na ho to poora module no-op):
//   CHATWOOT_INTEGRATION_ENABLED=true    webhook messages ko shadow table mein save karo
//   CHATWOOT_SHADOW_MODE=true            true = sirf shadow save, production inbox ko mat chhuo
//   CHATWOOT_SEND_ENABLED=false          true hone par hi Chatwoot se message bhejna mumkin
//   CHATWOOT_BASE_URL=https://app.chatwoot.com
//   CHATWOOT_ACCOUNT_ID=176928
//   CHATWOOT_FACEBOOK_INBOX_ID=123537
//   CHATWOOT_API_ACCESS_TOKEN=<secret — sirf backend .env mein>
//   CHATWOOT_WEBHOOK_SECRET=<optional — set ho to webhook URL mein ?t=<secret> match hona chahiye>
import pg from 'pg'

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3, connectionTimeoutMillis: 20000, query_timeout: 60000 })

const flag = (v) => ['1', 'true', 'yes', 'on'].includes(String(v || '').toLowerCase())
export const cwEnabled = () => flag(process.env.CHATWOOT_INTEGRATION_ENABLED)
export const cwShadowMode = () => process.env.CHATWOOT_SHADOW_MODE === undefined ? true : flag(process.env.CHATWOOT_SHADOW_MODE)
export const cwSendEnabled = () => flag(process.env.CHATWOOT_SEND_ENABLED)

const BASE = (process.env.CHATWOOT_BASE_URL || 'https://app.chatwoot.com').replace(/\/+$/, '')
const ACCOUNT = process.env.CHATWOOT_ACCOUNT_ID || ''
const TOKEN = process.env.CHATWOOT_API_ACCESS_TOKEN || ''

// ---- shadow table (public schema — decoinks ke paas app schema mein CREATE nahi hai) ----
let tableReady = false
export async function cwEnsureTable() {
  if (tableReady) return
  await pool.query(`CREATE TABLE IF NOT EXISTS public.chatwoot_shadow_messages (
    id BIGSERIAL PRIMARY KEY,
    chatwoot_message_id BIGINT NOT NULL UNIQUE,       -- duplicate prevention (Phase 8)
    chatwoot_conversation_id BIGINT,
    chatwoot_inbox_id BIGINT,
    direction TEXT,                                    -- 'in' | 'out'
    content TEXT,
    attachments JSONB DEFAULT '[]'::jsonb,
    customer_name TEXT,
    chatwoot_created_at TIMESTAMPTZ,
    received_at TIMESTAMPTZ DEFAULT now(),
    raw_payload JSONB,
    matched_meta_message_id TEXT                       -- compare tool (Phase 4) bharta hai
  )`)
  // source_id = Facebook/IG ka asli message id (m_...) — Meta se pukhta match ke liye.
  await pool.query(`ALTER TABLE public.chatwoot_shadow_messages ADD COLUMN IF NOT EXISTS source_id TEXT`)
  await pool.query(`CREATE INDEX IF NOT EXISTS ix_cw_shadow_source ON public.chatwoot_shadow_messages(source_id)`)
  // PSID (Facebook user id) -> Chatwoot conversation id. Send routing isse conversation dhoondhta hai.
  // psid = contact ke contact_inboxes[].source_id; reconcile ise ek-ek baar bharta hai.
  await pool.query(`CREATE TABLE IF NOT EXISTS public.chatwoot_conv_contact (
    chatwoot_conversation_id BIGINT PRIMARY KEY,
    psid TEXT,
    inbox_id BIGINT,
    last_activity BIGINT,
    updated_at TIMESTAMPTZ DEFAULT now()
  )`)
  await pool.query(`CREATE INDEX IF NOT EXISTS ix_cw_conv_psid ON public.chatwoot_conv_contact(psid)`)
  tableReady = true
}

// Hamare bheje messages ka Meta status — Chatwoot ise Meta ki delivery/read khabar se
// bharta hai: 'sent' | 'delivered' | 'read' | 'failed'. Chatwoot ka source_id wahi Meta
// mid hai jo CRM message par `mid` ban kar rakha hai, isliye wahi chaabi hai.
// Endpoint sirf aakhri ~20 messages deta hai; "read" hamesha pichle sab ko bhi dhakta
// hai, to aakhri safha kaafi hai.
export async function cwOutgoingStatuses(conversationId) {
  if (!conversationId) return new Map()
  const j = await cwApi(`/conversations/${conversationId}/messages`)
  const out = new Map()
  for (const m of j?.payload || []) {
    if (m.message_type !== 1 || !m.source_id || !m.status) continue
    out.set(String(m.source_id), String(m.status))
  }
  return out
}

// PSID -> sabse recent Chatwoot conversation id (send routing ke liye)
export async function cwConvForPsid(psid, { live = false } = {}) {
  if (!psid) return null
  await cwEnsureTable()
  const r = await pool.query(
    `SELECT chatwoot_conversation_id FROM public.chatwoot_conv_contact
      WHERE psid = $1 ORDER BY last_activity DESC NULLS LAST LIMIT 1`, [String(psid)])
  if (r.rows[0]?.chatwoot_conversation_id) return r.rows[0].chatwoot_conversation_id
  return live ? cwLookupConvForPsid(psid) : null
}

// Jab local table me mapping na ho — yani jab customer abhi-abhi pehli baar likhe.
//
// Mapping reconcile banata hai, jo waqfe se chalta hai, isliye ek naye customer ke
// liye ek chhoti khirki rehti hai jab CRM usay Chatwoot me dhoondh nahi pata. Us
// khirki me agent ka jawab Meta par gir jata tha, jahan se wo waapas nahi aa sakta:
// hamara Meta app abhi review me hai, aur wo sirf app ke apne logon ko likh sakta
// hai. Agent ko error milta tha "customer ko pehle likhna hoga" — jab ke customer
// ne abhi ek minute pehle likha hi tha.
//
// Chatwoot ke paas wo conversation us waqt maujood hoti hai; bas hamari table me
// nahi hoti. To reconcile ka intezar karne ke bajaye seedha poochh lo. Sirf pehla
// safha: naya customer sab se upar hota hai.
async function cwLookupConvForPsid(psid) {
  try {
    const j = await cwApi('/conversations?status=all&sort_by=last_activity_at&page=1')
    for (const c of (j?.data?.payload || j?.payload || [])) {
      const contactId = c.meta?.sender?.id
      if (!contactId) continue
      const cj = await cwApi(`/contacts/${contactId}`)
      const p = cj?.payload || cj
      const sourceId = p?.contact_inboxes?.find((ci) => String(ci.inbox?.id) === String(c.inbox_id))?.source_id
        || p?.contact_inboxes?.[0]?.source_id || null
      if (String(sourceId || '') !== String(psid)) continue
      // Mil gayi — yaad rakh lo taaki agli baar dobara na dhoondhna pade.
      await pool.query(
        `INSERT INTO public.chatwoot_conv_contact (chatwoot_conversation_id, psid, inbox_id, last_activity, updated_at)
         VALUES ($1,$2,$3,$4, now())
         ON CONFLICT (chatwoot_conversation_id) DO UPDATE SET psid=EXCLUDED.psid, last_activity=EXCLUDED.last_activity, updated_at=now()`,
        [c.id, String(psid), c.inbox_id, c.last_activity_at || null]).catch(() => {})
      return c.id
    }
  } catch { /* Chatwoot na mile to bhejne wala apna faisla khud karega */ }
  return null
}

// Chatwoot do jagah alag time deta hai: webhook = ISO/ms string, API = unix SECONDS.
// Dono ko sahi Date mein badlo (seconds ko pehchano taaki 1970 na ban jaye).
function toDate(v) {
  if (v == null) return new Date()
  if (typeof v === 'number') return new Date(v < 1e12 ? v * 1000 : v)
  const n = Number(v)
  if (!Number.isNaN(n) && String(v).trim() !== '') return new Date(n < 1e12 ? n * 1000 : n)
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? new Date() : d
}

// message_type: webhook 'incoming'/'outgoing', API 0/1 (2=activity,3=template ko chhod do).
function directionOf(mt) {
  const s = String(mt ?? '')
  if (s === 'incoming' || s === '0') return 'in'
  if (s === 'outgoing' || s === '1') return 'out'
  return null   // activity/template/system — skip
}

const normAtts = (arr) => Array.isArray(arr)
  ? arr.map((a) => ({ url: a.data_url || a.url || null, type: a.file_type || null, id: a.id || null })).filter((a) => a.url)
  : []

// EK message (webhook ya API shape) ko shadow table mein daalo — idempotent (UNIQUE msg id).
// Returns 'stored' | 'duplicate' | 'skipped'.
async function upsertShadow(m, { convId, inboxId, name } = {}) {
  const msgId = Number(m.id)
  if (!msgId) return 'skipped'
  const direction = directionOf(m.message_type)
  if (!direction) return 'skipped'
  await cwEnsureTable()
  const r = await pool.query(
    `INSERT INTO public.chatwoot_shadow_messages
       (chatwoot_message_id, chatwoot_conversation_id, chatwoot_inbox_id, direction, content,
        attachments, customer_name, chatwoot_created_at, source_id, raw_payload)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (chatwoot_message_id) DO NOTHING
     RETURNING id`,
    [msgId, convId ?? m.conversation?.id ?? m.conversation_id ?? null,
     inboxId ?? m.inbox?.id ?? m.inbox_id ?? null, direction,
     String(m.content || ''), JSON.stringify(normAtts(m.attachments)),
     name ?? m.sender?.name ?? m.conversation?.meta?.sender?.name ?? null,
     toDate(m.created_at), m.source_id || null, m])
  return r.rows[0] ? 'stored' : 'duplicate'
}

// ---- webhook payload -> shadow row (message_created event) ----
// Chatwoot payload: { event, id, content, created_at, message_type: 'incoming'|'outgoing',
//                     conversation:{id}, inbox:{id}, sender:{name}, attachments:[{data_url,...}] }
export async function cwStoreShadow(payload) {
  if (!cwEnabled()) return { ignored: true, reason: 'integration disabled' }
  if (payload?.event !== 'message_created') return { ignored: true, reason: `event ${payload?.event || 'unknown'}` }
  const res = await upsertShadow(payload)
  if (res === 'skipped') return { ignored: true, reason: 'not a chat message' }
  return { stored: res === 'stored', duplicate: res === 'duplicate' }
}

// ---- API helpers (reconcile ke liye) ----
async function cwApi(path, tries = 3) {
  if (!ACCOUNT || !TOKEN) throw new Error('Chatwoot not configured')
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(`${BASE}/api/v1/accounts/${ACCOUNT}${path}`, { headers: { api_access_token: TOKEN }, signal: AbortSignal.timeout(30000) })
      if (r.status === 429) { await new Promise((x) => setTimeout(x, 3000)); continue }   // rate limit
      const j = await r.json()
      if (!r.ok) throw new Error(`${r.status} ${JSON.stringify(j).slice(0, 120)}`)
      return j
    } catch (e) { if (i === tries - 1) throw e; await new Promise((x) => setTimeout(x, 1500)) }
  }
}

// ========================================================================
// RECONCILE (data-loss ka bandh) — Chatwoot API se conversations + messages
// kheench kar wo bhar do jo LIVE webhook chhoot gaya (server down / network).
// Idempotent: har message UNIQUE(chatwoot_message_id) par upsert, dobara chalana safe.
// sinceHours: sirf itne ghante ke andar activity wali conversations dekho (tez).
// ========================================================================
export async function cwReconcile({ sinceHours = 6, maxPages = 40 } = {}) {
  if (!cwEnabled()) return { skipped: 'integration disabled' }
  await cwEnsureTable()
  const cutoff = Date.now() - sinceHours * 3600 * 1000
  // pehle se mapped conversation ids — inka PSID dobara fetch nahi karna
  const mapped = new Set((await pool.query(`SELECT chatwoot_conversation_id FROM public.chatwoot_conv_contact`)).rows.map((r) => String(r.chatwoot_conversation_id)))
  let scanned = 0, inserted = 0, dup = 0, convs = 0, maps = 0, page = 1
  outer: for (; page <= maxPages; page++) {
    const j = await cwApi(`/conversations?status=all&sort_by=last_activity_at&page=${page}`)
    const list = j?.data?.payload || j?.payload || []
    if (!list.length) break
    for (const c of list) {
      const la = (c.last_activity_at || c.timestamp || 0) * 1000
      if (la && la < cutoff) break outer   // sorted desc -> aur peeche jana bekaar
      convs++
      const name = c.meta?.sender?.name || null
      // PSID mapping — sirf naye conversations ke liye contact fetch (ek baar)
      if (!mapped.has(String(c.id)) && c.meta?.sender?.id) {
        try {
          const cj = await cwApi(`/contacts/${c.meta.sender.id}`)
          const psid = (cj?.payload || cj)?.contact_inboxes?.find((ci) => String(ci.inbox?.id) === String(c.inbox_id))?.source_id
            || (cj?.payload || cj)?.contact_inboxes?.[0]?.source_id || null
          await pool.query(
            `INSERT INTO public.chatwoot_conv_contact (chatwoot_conversation_id, psid, inbox_id, last_activity, updated_at)
             VALUES ($1,$2,$3,$4, now())
             ON CONFLICT (chatwoot_conversation_id) DO UPDATE SET psid=EXCLUDED.psid, last_activity=EXCLUDED.last_activity, updated_at=now()`,
            [c.id, psid, c.inbox_id, c.last_activity_at || null])
          mapped.add(String(c.id)); if (psid) maps++
        } catch { /* contact fetch fail -> agli baar */ }
      }
      const mj = await cwApi(`/conversations/${c.id}/messages`)
      const msgs = mj?.payload || mj?.data || []
      for (const m of msgs) {
        scanned++
        const res = await upsertShadow(m, { convId: c.id, inboxId: c.inbox_id, name })
        if (res === 'stored') inserted++; else if (res === 'duplicate') dup++
      }
      await new Promise((x) => setTimeout(x, 250))   // gentle rate
    }
  }
  const out = { convs, scanned, inserted, dup, newMaps: maps, pages: page - 1 }
  console.log(`[chatwoot] reconcile: ${JSON.stringify(out)}`)
  return out
}

// Background worker — har N min reconcile (webhook ke upar safety net).
let reconcileOn = false
export function startChatwootReconcile(intervalMin = 15) {
  if (reconcileOn || !cwEnabled() || !TOKEN) return
  reconcileOn = true
  const tick = () => cwReconcile({ sinceHours: 6 }).catch((e) => console.warn('[chatwoot] reconcile error:', e.message))
  setInterval(tick, intervalMin * 60 * 1000)
  setTimeout(tick, 45000)   // boot ke 45s baad pehla pass
  console.log(`🔁 Chatwoot reconcile worker started (har ${intervalMin} min)`)
}

// ---- Instagram: shadow ke IG conversations (CRM inhe ig: convs me promote karta hai) ----
// IG Chatwoot pe connected hai (CRM ka Meta app IG DM nahi pull kar pata). Reconcile IG messages
// shadow me daalta hai; IG message ids base64 me 'aWdf...' se shuru hote hain (IGMessage), jabki
// FB 'm_...'. Har chatwoot conversation ka igsid (reply routing) conv_contact.psid se milta hai.
export async function cwInstagramConversations({ limit = 500 } = {}) {
  if (!cwEnabled()) return []
  await cwEnsureTable()
  const r = await pool.query(
    `SELECT s.chatwoot_conversation_id AS cwid, cc.psid AS igsid,
            max(s.customer_name) FILTER (WHERE s.customer_name IS NOT NULL) AS name,
            json_agg(json_build_object(
              'mid', s.chatwoot_message_id, 'dir', s.direction,
              'text', s.content, 'atts', s.attachments, 'ts', s.chatwoot_created_at
            ) ORDER BY s.chatwoot_created_at) AS messages
       FROM public.chatwoot_shadow_messages s
       LEFT JOIN public.chatwoot_conv_contact cc ON cc.chatwoot_conversation_id = s.chatwoot_conversation_id
      WHERE s.source_id LIKE 'aWdf%'
      GROUP BY s.chatwoot_conversation_id, cc.psid
      LIMIT $1`, [limit])
  return r.rows
}

// ---- WhatsApp: Chatwoot ka WhatsApp inbox (Channel::Whatsapp) -> CRM wa:<phone> convs ----
// Owner 28 Nov 2026: WhatsApp Chatwoot par jod diya. Pehchan inbox ki channel_type se
// (Chatwoot /inboxes), aur WhatsApp ke Meta id 'wamid.' se shuru hote hain. Customer ka
// number contact_inbox.source_id hai — wahi reply ka pata (cwSendToPsid). Mapping table
// reconcile se pehle khali ho sakti hai, isliye webhook ke payload se bhi le lete hain
// aur mapping khud bhar dete hain taaki jawab foran ja sake.
let waInboxIds = null, waInboxAt = 0
async function cwWhatsappInboxIds() {
  if (waInboxIds && Date.now() - waInboxAt < 30 * 60 * 1000) return waInboxIds
  try {
    const j = await cwApi('/inboxes')
    waInboxIds = (j?.payload || []).filter((i) => /whatsapp/i.test(String(i.channel_type || ''))).map((i) => String(i.id))
    waInboxAt = Date.now()
  } catch { waInboxIds = waInboxIds || [] }
  return waInboxIds
}
export async function cwWhatsappConversations({ limit = 1000 } = {}) {
  if (!cwEnabled()) return []
  await cwEnsureTable()
  const ids = await cwWhatsappInboxIds()
  const r = await pool.query(
    `SELECT s.chatwoot_conversation_id AS cwid,
            COALESCE(cc.psid, max(s.raw_payload->'conversation'->'contact_inbox'->>'source_id')) AS phone,
            cc.psid IS NULL AS unmapped, max(s.chatwoot_inbox_id) AS inbox_id,
            max(s.raw_payload->'conversation'->'meta'->'sender'->>'name') AS name,
            json_agg(json_build_object(
              'mid', s.chatwoot_message_id, 'dir', s.direction,
              'text', s.content, 'atts', s.attachments, 'ts', s.chatwoot_created_at
            ) ORDER BY s.chatwoot_created_at) AS messages
       FROM public.chatwoot_shadow_messages s
       LEFT JOIN public.chatwoot_conv_contact cc ON cc.chatwoot_conversation_id = s.chatwoot_conversation_id
      WHERE s.source_id LIKE 'wamid.%' OR s.chatwoot_inbox_id::text = ANY($2::text[])
      GROUP BY s.chatwoot_conversation_id, cc.psid
      LIMIT $1`, [limit, ids])
  for (const c of r.rows) {
    if (c.unmapped && c.phone) {
      await pool.query(
        `INSERT INTO public.chatwoot_conv_contact (chatwoot_conversation_id, psid, inbox_id, updated_at)
         VALUES ($1,$2,$3, now()) ON CONFLICT (chatwoot_conversation_id) DO NOTHING`,
        [c.cwid, String(c.phone), c.inbox_id]).catch(() => {})
    }
  }
  return r.rows
}

// ---- Customer DP (profile pic): Chatwoot ke paas avatars hain (sender.thumbnail) ----
// CRM ka Meta app DP fetch nahi kar sakta (permission); Chatwoot ke paas access hai. Har psid
// ka latest avatar do — CRM conv (fb:/ig:<psid>) par avatar_url set karne ke liye.
export async function cwContactAvatars({ limit = 3000 } = {}) {
  if (!cwEnabled()) return []
  await cwEnsureTable()
  const r = await pool.query(
    `SELECT DISTINCT ON (cc.psid) cc.psid AS psid,
            s.raw_payload->'sender'->>'thumbnail' AS avatar
       FROM public.chatwoot_shadow_messages s
       JOIN public.chatwoot_conv_contact cc ON cc.chatwoot_conversation_id = s.chatwoot_conversation_id
      WHERE s.raw_payload->'sender'->>'thumbnail' IS NOT NULL
        AND s.raw_payload->'sender'->>'thumbnail' <> ''
      ORDER BY cc.psid, s.chatwoot_created_at DESC
      LIMIT $1`, [limit])
  return r.rows
}

// ---- Customer ka asli naam: Chatwoot ke paas hai, hamare Meta app ke paas nahi ----
// Meta ka /{psid} profile call har PSID par 100/33 (permission) deta hai, is liye naya
// conversation kabhi "Messenger user" ban jata hai. Chatwoot har message ke saath asli
// naam bhejta hai — wahi yahan se milta hai, har psid ka sab se naya.
//
// Naam `conversation.meta.sender` se lete hain, message ke apne `sender` se nahi:
// outgoing message par sender hamara apna Page hota hai ("Info"), customer nahi.
export async function cwContactNames({ limit = 3000 } = {}) {
  if (!cwEnabled()) return []
  await cwEnsureTable()
  const r = await pool.query(
    `SELECT DISTINCT ON (cc.psid) cc.psid AS psid,
            s.raw_payload->'conversation'->'meta'->'sender'->>'name' AS name
       FROM public.chatwoot_shadow_messages s
       JOIN public.chatwoot_conv_contact cc ON cc.chatwoot_conversation_id = s.chatwoot_conversation_id
      WHERE s.raw_payload->'conversation'->'meta'->'sender'->>'name' IS NOT NULL
        AND s.raw_payload->'conversation'->'meta'->'sender'->>'name' <> ''
      ORDER BY cc.psid, s.chatwoot_created_at DESC
      LIMIT $1`, [limit])
  return r.rows
}

// ---- Phase 5 (pilot ke liye tayyar, CHATWOOT_SEND_ENABLED=true hone par hi chalta hai) ----
// POST /api/v1/accounts/{ACCOUNT}/conversations/{convId}/messages
export async function cwSendMessage(conversationId, content) {
  if (!cwSendEnabled()) { const e = new Error('Chatwoot send disabled (CHATWOOT_SEND_ENABLED=false)'); e.status = 403; throw e }
  if (!ACCOUNT || !TOKEN) { const e = new Error('Chatwoot not configured'); e.status = 400; throw e }
  const res = await fetch(`${BASE}/api/v1/accounts/${ACCOUNT}/conversations/${conversationId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', api_access_token: TOKEN },
    body: JSON.stringify({ content, message_type: 'outgoing' }),
    signal: AbortSignal.timeout(30000),
  })
  const j = await res.json().catch(() => ({}))
  if (!res.ok) { const e = new Error(`Chatwoot send failed: ${res.status} ${JSON.stringify(j).slice(0, 200)}`); e.status = res.status; throw e }
  return j
}

// File/image attachment ke saath bhejo (multipart). buffer = file bytes.
export async function cwSendFile(conversationId, { buffer, fileName, mimeType, caption }) {
  if (!cwSendEnabled()) { const e = new Error('Chatwoot send disabled (CHATWOOT_SEND_ENABLED=false)'); e.status = 403; throw e }
  if (!ACCOUNT || !TOKEN) { const e = new Error('Chatwoot not configured'); e.status = 400; throw e }
  const fd = new FormData()
  fd.append('message_type', 'outgoing')
  if (caption) fd.append('content', caption)
  fd.append('attachments[]', new Blob([buffer], { type: mimeType || 'application/octet-stream' }), fileName || 'file')
  const res = await fetch(`${BASE}/api/v1/accounts/${ACCOUNT}/conversations/${conversationId}/messages`, {
    method: 'POST', headers: { api_access_token: TOKEN }, body: fd, signal: AbortSignal.timeout(60000),
  })   // Content-Type khud fetch set karta hai (multipart boundary ke saath)
  const j = await res.json().catch(() => ({}))
  if (!res.ok) { const e = new Error(`Chatwoot file send failed: ${res.status} ${JSON.stringify(j).slice(0, 200)}`); e.status = res.status; throw e }
  return j
}

// Bheje hue message par Meta ka apna id. Chatwoot ise `source_id` me likhta hai jab Meta
// message qubool kar leta hai — thoda der se, is liye bulane wala thodi der baad puchta hai.
export async function cwSourceIdFor(conversationId, messageId) {
  if (!conversationId || !messageId) return null
  const j = await cwApi(`/conversations/${conversationId}/messages`)
  const m = (j?.payload || []).find((x) => String(x.id) === String(messageId))
  return m?.source_id ? String(m.source_id) : null
}

// PSID se file bhejo — conversation khud resolve karta hai.
export async function cwSendFileToPsid(psid, file) {
  const convId = await cwConvForPsid(psid)
  if (!convId) { const e = new Error(`Chatwoot conversation nahi mili (psid ${psid})`); e.status = 404; throw e }
  const r = await cwSendFile(convId, file)
  return { ...r, chatwoot_conversation_id: convId }
}

// PSID (Facebook user id) se Chatwoot par bhejo — conversation khud resolve karta hai.
// Send routing (index.js) isi ko call karta hai jab transport='chatwoot' ho.
export async function cwSendToPsid(psid, content) {
  const convId = await cwConvForPsid(psid, { live: true })
  if (!convId) { const e = new Error(`Chatwoot conversation nahi mili (psid ${psid}) — reconcile abhi map nahi kar paya`); e.status = 404; throw e }
  const r = await cwSendMessage(convId, content)
  return { ...r, chatwoot_conversation_id: convId }
}

// abhi kaunsa transport active hai (settings se, index.js set karta hai)
export const cwSendEnabledFor = () => cwSendEnabled()

// shadow table ka quick hisaab (status endpoint ke liye)
export async function cwShadowStats() {
  await cwEnsureTable()
  const r = await pool.query(`SELECT count(*) total,
      count(*) FILTER (WHERE direction='in') incoming,
      count(*) FILTER (WHERE direction='out') outgoing,
      count(matched_meta_message_id) matched,
      max(received_at) last_received
    FROM public.chatwoot_shadow_messages`)
  return r.rows[0]
}

// ── Message delete ──────────────────────────────────────────────────────────────
// CRM se message hatate waqt Chatwoot ke inbox se bhi hata do, taaki dono jagah ek
// jaisa dikhe. NOTE: isse customer ke phone se message NAHI hatta — Meta business ko
// apna bheja message unsend karne ka koi API deta hi nahi (na Messenger, na Instagram).
// sourceId = Meta ka message id (m_...), jo CRM me message ka legacy_id hai.
export async function cwDeleteMessage(sourceId) {
  if (!cwEnabled()) return { ok: false, reason: 'chatwoot disabled' }
  if (!ACCOUNT || !TOKEN) return { ok: false, reason: 'chatwoot not configured' }
  const id = String(sourceId || '').trim()
  if (!id) return { ok: false, reason: 'no source id' }
  let row
  try {
    await cwEnsureTable()
    const r = await pool.query(
      `SELECT chatwoot_message_id, chatwoot_conversation_id
         FROM public.chatwoot_shadow_messages
        WHERE source_id = $1 AND chatwoot_conversation_id IS NOT NULL
        ORDER BY id DESC LIMIT 1`, [id])
    row = r.rows[0]
  } catch (e) { return { ok: false, reason: `lookup failed: ${e.message}` } }
  if (!row) return { ok: false, reason: 'not in chatwoot' }

  try {
    const url = `${BASE}/api/v1/accounts/${ACCOUNT}/conversations/${row.chatwoot_conversation_id}/messages/${row.chatwoot_message_id}`
    const r = await fetch(url, { method: 'DELETE', headers: { api_access_token: TOKEN }, signal: AbortSignal.timeout(20000) })
    // 404 = wahan pehle se nahi hai; hamare liye kaam ho chuka.
    if (!r.ok && r.status !== 404) return { ok: false, reason: `chatwoot ${r.status}` }
    return { ok: true, chatwoot_message_id: Number(row.chatwoot_message_id) }
  } catch (e) { return { ok: false, reason: e.message } }
}
