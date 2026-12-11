import express from 'express'
import cors from 'cors'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { getAll, findById, insert, update, remove, getSetting, setSetting, deleteSetting, flush, query as dbQuery, getClient as getDbClient } from './db.js'
// Kaun kya dekhe — role + nayi chabiyan + har shakhs ke override (owner's request, 25 Nov 2026). Dekho permissions.js
import { PERM_PAGES, PERM_CAPS, VALIDATE_SECTIONS, permsFor, permsHas, rolePerms, roleOf, cleanAccess, isPermKey, allPermKeys } from './permissions.js'
import { trainingConfigured, loadChat as loadTrainingChat, saveChat as saveTrainingChat, datasetStats as trainingStats } from './training-db.js'
import { initPush, pushReady, publicKey as pushPublicKey, subscribe as pushSubscribe, unsubscribe as pushUnsubscribe, hasSubscription as pushDevices, sendPush } from './webpush.js'
initPush(dbQuery)
import { startCrmEventBridge, crmEventSettings, setCrmEventSettings, crmDueLeads } from './crm-events.js'
import { startPaymentConvert, paymentConvertSettings, setPaymentConvertSettings, duePayments } from './payment-convert.js'
import pdfParse from 'pdf-parse'
import mammoth from 'mammoth'
import { spawn } from 'node:child_process'
import { ManyChatClient } from './manychat.js'
import { MetaClient } from './meta.js'
import { QdrantClient, qdrantConfigured } from './qdrant.js'
import { aiConfigured, anthropicConfigured, groqConfigured, aiModels, chatModels, providerOf, embed, chatJSON, chatText, chatMessages, getUsageStats, priceLabel } from './ai.js'
import { ORDER_SUMMARY_SYSTEM, OS_TO_QUOTE_SYSTEM, OS_CLOSING_DEFAULT, osSystemFor, osParseOut } from './order-summary-prompt.js'
import { linkPreview, assertPublicUrl } from './link-preview.js'
// Model used for AI-generated customer replies. Groq (fast+cheap) if configured, else gpt-5.5.
// Chat ki AI reply suggestions. Override with REPLY_MODEL in server/.env.
const REPLY_MODEL = () => process.env.REPLY_MODEL || 'gpt-5.5'
// Plain t-shirt orders ke liye shop ka default style. Sirf tab lagta hai jab summary me
// koi khaas style/brand na maanga gaya ho — agent form me badal sakta hai.
// Settings me `default_apparel_style` se badlo, khaali karne par default band.
const DEFAULT_APPAREL_STYLE = () => {
  const v = getSetting('default_apparel_style')
  return v === undefined ? 'DG001' : String(v || '').trim()
}

// Order Summary sirf OpenAI gpt-5.5 par (ORDER_SUMMARY_MODEL env se badla ja sakta hai).
const ORDER_SUMMARY_MODEL = () => process.env.ORDER_SUMMARY_MODEL || 'gpt-5.5'
// Sirf un providers ke models jinki API key sach me lagi hui hai — warna dropdown me
// aisa model dikh jaata hai jise chunte hi call fail hoti hai.
// OpenAI ki fehrist seedha OpenAI se (owner, 17 Nov 2026: "open ai ke different models select kar
// sakoon") — /v1/models muft hai, credits nahi lagte; ghante me ek dafa taaza. Sirf chat wale:
// audio/realtime/image/embedding/tarikh wale snapshot aur "-pro" (wo is raaste se nahi chalte) bahar.
let liveOpenAI = { at: 0, ids: [] }
async function refreshOpenAIModels() {
  if (!aiConfigured() || Date.now() - liveOpenAI.at < 3600e3) return liveOpenAI.ids
  try {
    const r = await fetch('https://api.openai.com/v1/models', { headers: { authorization: `Bearer ${process.env.OPENAI_API_KEY}` }, signal: AbortSignal.timeout(10000) })
    const d = await r.json()
    if (!r.ok) throw new Error(d?.error?.message || `HTTP ${r.status}`)
    const ids = (d.data || []).map((m) => m.id)
      .filter((id) => /^(gpt-[4-9]|o\d)/.test(id) && !/(audio|realtime|transcribe|tts|search|image|codex|instruct|vision|embedding|-pro\b|live|\d{4}-\d{2}-\d{2})/.test(id))
    liveOpenAI = { at: Date.now(), ids }
  } catch (e) { console.warn('[ai] OpenAI model list:', e.message); liveOpenAI.at = Date.now() - 3300e3 /* 5 min baad dobara */ }
  return liveOpenAI.ids
}
refreshOpenAIModels().catch(() => {})
setInterval(() => { refreshOpenAIModels().catch(() => {}) }, 3600e3).unref?.()
// "gpt-6.1-terra" → "GPT-6.1 Terra"
const openaiLabel = (id) => id.replace(/^gpt-/i, 'GPT-').replace(/-(mini|nano|luna|sol|terra|astra)\b/gi, (m, w) => ' ' + w[0].toUpperCase() + w.slice(1))
const availableModels = () => {
  const base = chatModels().filter((m) => (
    m.provider === 'anthropic' ? anthropicConfigured()
      : m.provider === 'groq' ? groqConfigured()
        : aiConfigured()
  ))
  // Purani fehrist ke OpenAI models jo OpenAI ab nahi deta, unhein bhi rehne do (pehle se chune hon to toot na jayein).
  const have = new Set(base.map((m) => m.id))
  const extra = aiConfigured() ? liveOpenAI.ids.filter((id) => !have.has(id)).map((id) => ({ id, label: openaiLabel(id), provider: 'openai', ready: true, live: true })) : []
  // Har naam ke saath rate (input / output per 1M tokens) — chunte waqt pata ho kaunsa sasta hai.
  return [...base, ...extra].map((m) => { const p = priceLabel(m.id); return p ? { ...m, price: p, label: `${String(m.label || m.id).replace(/\s*·\s*\$.*$/, '')} · ${p}` } : m })
}

// ── Kaunsa AI feature kaunsa model use kare ──────────────────────────────────
// Pehle har feature ka model ya code me likha tha ya .env me, to badalne ke liye
// server restart karna padta tha aur kisi ko pata nahi chalta tha ki kya kahan
// chal raha hai. Ab poori list ek jagah hai, Settings > AI Models se badalti hai,
// DB me rehti hai, aur turant lagu hoti hai.
const AI_FEATURES = [
  { key: 'reply', label: 'Suggested chat replies',
    desc: 'The reply drafts the agent sees under a customer message.',
    def: () => REPLY_MODEL() },
  { key: 'order_summary', label: 'Order Summary',
    desc: 'Reads the whole chat and writes the latest order up.',
    def: () => ORDER_SUMMARY_MODEL() },
  { key: 'to_quote', label: 'Convert to Quotation',
    desc: 'Turns the order summary into the quotation fields.',
    def: () => ORDER_SUMMARY_MODEL() },
  { key: 'analyze', label: 'Analyze conversation',
    desc: 'AI Supervisor\u2019s read of a chat: intent, sentiment, next step.',
    def: () => aiModels().chat },
  { key: 'translate', label: 'Translate',
    desc: 'Translating a message to or from the customer\u2019s language.',
    def: () => aiModels().chat },
  { key: 'translate_verify', label: 'Verify translation',
    desc: 'Second pass that checks a translation before it goes out.',
    def: () => aiModels().chat },
  { key: 'after_session', label: 'After Session',
    desc: 'The wrap-up written when a conversation is closed.',
    def: () => aiModels().chat },
  { key: 'ai_mapping', label: 'AI Mapping',
    desc: 'Matches chat wording to catalog products and fields.',
    def: () => aiModels().chat },
  { key: 'assistant', label: 'AI Assistant chat',
    desc: 'The assistant page where you ask questions about the data.',
    def: () => aiModels().chat },
  { key: 'lead_extract', label: 'Lead field extraction',
    desc: 'Pulls the Lead Details fields out of a conversation.',
    def: () => aiModels().chat },
  { key: 'comm_history', label: 'Communication History',
    desc: 'The topic-by-topic handoff summary of a chat (Pre-Order tab). Runs only when an agent presses Generate.',
    def: () => aiModels().chat },
]
const aiFeatureDefault = (key) => {
  const f = AI_FEATURES.find((x) => x.key === key)
  return f ? f.def() : aiModels().chat
}
/** Ek feature ka model: agent ne chuna ho aur uske provider ki key lagi ho, warna default. */
const aiModelFor = (key) => {
  const saved = String(getSetting(`ai_model:${key}`) || '').trim()
  if (saved && availableModels().some((m) => m.id === saved)) return saved
  return aiFeatureDefault(key)
}

// UI se badla hua prompt settings me rehta hai; na ho to upar wala default.
const osPrompt = () => String(getSetting('order_summary_prompt') || '').trim() || ORDER_SUMMARY_SYSTEM
// Settings > Order Summary hi in teeno ka akela maalik hai (24 Nov 2026): summary/revision ka
// prompt (upar), summary -> quote fields wala prompt, aur document ki aakhri "Please review…" line.
// Koi setting na ho to order-summary-prompt.js ka default — yaani tab tak kuch nahi badalta.
const osToQuotePrompt = () => String(getSetting('order_summary_to_quote_prompt') || '').trim() || OS_TO_QUOTE_SYSTEM
const osClosing = () => String(getSetting('order_summary_closing') || '').trim() || OS_CLOSING_DEFAULT
// Order Summary ka model ab registry se aata hai. `order_summary_model` purani key
// hai — jo pehle se saved hai wo chalta rahe, isliye use fallback me rakha hai.
const osModel = () => {
  const chosen = String(getSetting('ai_model:order_summary') || '').trim()
  if (chosen && availableModels().some((m) => m.id === chosen)) return chosen
  const legacy = String(getSetting('order_summary_model') || '').trim()
  return legacy && availableModels().some((m) => m.id === legacy) ? legacy : ORDER_SUMMARY_MODEL()
}
// Har conversation ke liye "summary kitni baar generate hui" — har generate par +1.
// Missing-list bhejte waqt sabse upar ki ek line (settings se badli ja sakti hai).
const OS_MISSING_INTRO_DEFAULT = 'please send this'
const osMissingIntro = () => String(getSetting('order_summary_missing_intro') ?? '').trim() || OS_MISSING_INTRO_DEFAULT

const osCounts = () => (getSetting('order_summary_counts') || {})
const osCount = (cid) => Number(osCounts()[String(cid)] || 0)
async function bumpOsCount(cid) {
  const all = { ...osCounts() }
  const next = (Number(all[String(cid)]) || 0) + 1
  all[String(cid)] = next
  setSetting('order_summary_counts', all)
  await flush()
  return next
}
import { profileFromTranscript } from './build-profiles.js'
import { captureSourceArtworks, storeArtwork, storeArtworkBytes, listArtworks, getArtworkFile, getArtworkFileByName, listClientFiles, routeFile, startUploadWorker, startShareWorker, startBackfillWorker, startAutoClassifier, leadArtworks, leadArtworkThumb, leadArtworkWeb, startThumbnailSweep, folderForConversation, vaultThumb, vaultWeb, safeVaultPath } from './artwork-capture.js'
import { vaultAssetsForFolder } from './artwork-vault.js'
import { getLeadBundle, saveField as saveLeadField, extractFields as extractLeadFields, backfillOrderConversations, getLeadScore, completeLead, FIELD_SECTION, saveFieldAudit } from './lead-panel.js'
import { listStyles, getStyle, getStyleSheet } from './catalog.js'
import { generateDocument, documentStatus } from './documents.js'
import { cwEnabled, cwShadowMode, cwSendEnabled, cwStoreShadow, cwSendMessage, cwSendToPsid, cwSendFileToPsid, cwConvForPsid, cwShadowStats, cwReconcile, startChatwootReconcile, cwInstagramConversations, cwWhatsappConversations, cwContactAvatars, cwContactNames, cwDeleteMessage, cwOutgoingStatuses, cwSourceIdFor } from './chatwoot.js'
import { tmConfigured, tmBaseUrl, tmHealth, tmStats, tmListTasks, tmCreateTask, tmUsers, tmTask, tmTransition, tmComment, tmRemind, tmNotifications, tmPerson, tmAs, tmSsoConfigured, tmSetCrmTemplates } from './taskmgmt.js'
import { startDecoinksEventBridge } from './decoinks-events.js'
import { randomUUID, createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { nextcloudWebhook } from './nextcloud-webhook.js'
import { telnyxConfigured, telnyxCallerId, telnyxToken, callRecordingOn, telnyxStatus, telnyxConnect, telnyxDisconnect } from './telnyx.js'
import { transcribeCall, transcribeConfigured, transcriptText } from './call-transcribe.js'
import { registerOvArtworks } from './ov-artworks.js'
import { registerOvDocs } from './ov-docs.js'
// Output Vault raseedein: pay-link se chat ka rishta, Send Later, Auto-send — dekho ov-receipts.js
import { registerOvReceipts, paymentChatMap } from './ov-receipts.js'

const PORT = process.env.PORT || 3001
const JWT_SECRET = process.env.JWT_SECRET || 'technocas-dev-secret-change-in-prod'
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '30d'

const app = express()
// ETag band. Express har JSON par ETag lagata tha, browser revalidate karta tha,
// aur Express 304 (empty body) bhejta tha — jise client "not ok" maan kar throw kar
// deta hai. Iska natija: Order Summary ka Prompt & Model panel khaali khul jata tha.
// Dynamic CRM data ko conditionally cache karne ka koi faayda hai bhi nahi.
app.set('etag', false)
app.use(cors())
app.use(express.json({ limit: '25mb', verify: (req, _res, buf) => {
  // Meta ka webhook raasta login se bahar hai (Meta ko khula HTTPS endpoint chahiye),
  // is liye uske har event ka signature parkha jata hai — aur uske liye asli bytes chahiye.
  if (String(req.originalUrl || '').startsWith('/api/webhooks/meta')) req.rawBody = buf
} }))   // large enough for base64 file uploads in the AI assistant

/**
 * Browser me jo Authentik ki session chal rahi hai, us ka asli shakhs.
 *
 * nginx lms.decoinkssuite.com ki har request par ye do cheezein lagata hai:
 * mapped X-authentik-email, aur X-Decoinks-SSO-Secret. Dono `proxy_set_header`
 * se lagti hain, yani client ka bheja hua kuch bhi overwrite ho jata hai —
 * is liye inhe jaali nahi banaya ja sakta.
 *
 * Port (:8190) par ye headers hoti hi nahi, to wahan null milta hai aur token
 * hi faisla karta hai — wahi purana bartao.
 */
/**
 * Wo khate jo kisi insaan ke nahi.
 *
 * `root@example.com` Authentik ka default admin hai. nginx ka purana fallback
 * khali profile wali session ko isi par daal deta tha, aur browser me para
 * token mahinon chalta rehta tha — natije me doosron ka kaam is ke naam darj
 * hota raha. Koi aur cheez is par nirbhar nahi (code me ek zikr tak nahi), aur
 * CRM me teen asli admin maujood hain.
 */
const GENERIC_EMAILS = new Set(['root@example.com'])

function isGenericAccount(user) {
  const rec = getAll('users').find((u) => String(u.id) === String(user?.id)) || user
  return GENERIC_EMAILS.has(String(rec?.email || '').trim().toLowerCase())
}

const GENERIC_MSG = 'This shared account cannot be used. Please sign in with your own account.'

function ssoUserOf(req) {
  const secret = process.env.SSO_SHARED_SECRET || ''
  if (!secret || req.get('x-decoinks-sso-secret') !== secret) return null
  const email = String(req.get('x-authentik-email') || '').trim().toLowerCase()
  if (!email) return null
  // Shared khate par girna "ye shakhs kaun hai" ka jawab nahi, sawaal ka khatma
  // hai: Authentik ne bata hi nahi ke kaun hai. Aise me jo CRM login pehle se
  // maujood hai use chhorna nahi chahiye — warna theek se login kiya hua shakhs
  // bhi bahar ho jata hai.
  if (GENERIC_EMAILS.has(email)) return null
  return getAll('users').find((u) => String(u.email || '').trim().toLowerCase() === email) || null
}

/**
 * Token kehta kuch hai, Authentik kehta kuch aur — to Authentik sach hai.
 *
 * Token localStorage me mahinon para reh sakta hai; Authentik ki session abhi
 * ki hai. Jis browser me kisi aur ka token para tha, wahan ab bhi us ka naam
 * nahi chalega. Jis email ka CRM me account hi na ho, us par haath nahi
 * lagate — /api/auth/sso login par account bana deta hai.
 */
function withSsoIdentity(req, payload) {
  const real = ssoUserOf(req)
  if (!real || String(real.id) === String(payload?.id)) return payload
  return { id: real.id, email: real.email, role: real.role }
}

function authRequired(req, res, next) {
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : null
  if (!token) return res.status(401).json({ error: 'Missing token' })
  try {
    req.user = withSsoIdentity(req, jwt.verify(token, JWT_SECRET))
    // Purana token is khate ka ho to yahin rok do; frontend 401 par SSO chala
    // kar asli shanakht le leta hai.
    if (isGenericAccount(req.user)) return res.status(401).json({ error: GENERIC_MSG })
    next()
  } catch { return res.status(401).json({ error: 'Invalid token' }) }
}

// Same as authRequired, but also accepts the token as ?t= — a browser <img> tag
// cannot send an Authorization header. Only used for read-only image endpoints.
function authImg(req, res, next) {
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : (req.query.t || null)
  if (!token) return res.status(401).json({ error: 'Missing token' })
  try {
    req.user = withSsoIdentity(req, jwt.verify(String(token), JWT_SECRET))
    if (isGenericAccount(req.user)) return res.status(401).json({ error: GENERIC_MSG })
    next()
  } catch { return res.status(401).json({ error: 'Invalid token' }) }
}

// Display name of the logged-in agent (for stamping who sent a reply).
function agentName(req) {
  const u = getAll('users').find(x => x.id === req.user?.id)
  return u?.name || req.user?.email || 'Agent'
}
const clientIp = (req) => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || null

// Audit log — fire-and-forget insert into app.user_activity (login/logout/message_sent/...).
// Never throws into the request path.
function logActivity({ action, userId = null, userName = null, conversationRef = null, customerName = null, detail = null, ip = null }) {
  dbQuery(`INSERT INTO app.user_activity (user_id, user_name, action, conversation_ref, customer_name, detail, ip)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [userId, userName, action, conversationRef ? String(conversationRef) : null, customerName, detail ? JSON.stringify(detail) : null, ip])
    .catch((e) => console.warn('[activity] log failed:', e.message))
}

// ============================================================
// Real-time push (Server-Sent Events)
// The inbox subscribes to /api/stream and gets messages the instant
// they arrive (incoming webhook) or are sent — no polling delay.
// ============================================================
const sseClients = new Set()

// Event kis conversation ka hai (agar hai to) — SSE ko assignment se filter karne ke liye.
const eventCid = (e) => e?.conversationId || e?.conversation?.id || e?.message?.conversation_id || null

// Customer ka naya message → har us agent ke phone/computer par push jo ye chat dekh
// sakta hai (owner, 14 Nov 2026). Yahan isliye ke har raasta (Chatwoot, Meta, IG) aakhir
// me broadcast hi karta hai. Wahi message dobara aaye (poller usay mid se pehchanta hai)
// ya purana ho (sync/backfill) to nahi. 1.5 s ruk kar — tab tak chat ki unread ginti lag
// chuki hoti hai aur app ke icon ki ginti sahi jati hai.
const pushedMsgKeys = new Set()
function queueMessagePush(m) {
  if (!m || m.dir !== 'in' || !m.conversation_id || !pushReady()) return
  const ts = Number(m.ts) || 0
  if (!ts || Date.now() - ts > 10 * 60e3) return
  const keys = [m.mid, m.id].filter(Boolean).map(String)
  if (!keys.length || keys.some((k) => pushedMsgKeys.has(k))) return
  for (const k of keys) pushedMsgKeys.add(k)
  if (pushedMsgKeys.size > 4000) { let i = 0; for (const k of pushedMsgKeys) { if (i++ > 1000) break; pushedMsgKeys.delete(k) } }
  setTimeout(() => { pushIncoming(m).catch((e) => console.warn('[push] incoming:', e.message)) }, 1500)
}
const PUSH_QUIET_TAGS = ['spam', 'blocked', 'unsubcribe']
async function pushIncoming(m) {
  const cid = String(m.conversation_id)
  const conv = findById('conversations', cid)
  if (!conv) return
  const tags = Array.isArray(conv.tags) ? conv.tags : []
  if (tags.some((t) => PUSH_QUIET_TAGS.includes(t))) return
  const coldViewers = getColdViewers()
  const assignments = getAssignments()
  const convs = getAll('conversations')
  const att = Array.isArray(m.attachments) ? m.attachments : []
  const text = msgText(m).replace(/\s+/g, ' ').trim()
  const body = text || (att.some((a) => a?.type === 'image') ? '📷 Photo' : att.length ? '📎 Attachment' : 'New message')
  const sent = await sendPush((uid) => {
    const seeAll = permsHas(permsForUser(uid), 'cap:view_all_chats')
    const mine = (c) => seeAll || asIds(assignments[String(c.id)]).includes(uid)
    const coldOk = (c) => !isColdConv(c) || coldViewers.includes(uid)
    if (!mine(conv) || !coldOk(conv)) return null
    let badge = 0
    for (const c of convs) if ((Number(c.unread) || 0) > 0 && mine(c) && coldOk(c)) badge++
    return { title: conv.name || 'New message', body: body.slice(0, 180), tag: `conv-${cid}`, url: `/dashboard?conv=${encodeURIComponent(cid)}`, badge }
  })
  if (sent) console.log(`[push] ${cid}: sent to ${sent} device(s)`)
}

function broadcast(event, { excludeUid = null, onlyUids = null } = {}) {
  if (event?.type === 'message') queueMessagePush(event.message)
  const payload = `data: ${JSON.stringify(event)}\n\n`
  const cid = eventCid(event)
  const assignees = cid != null ? assigneesOf(cid) : null
  for (const res of sseClients) {
    // conversation-scoped event: sirf view-all clients + us chat ke assigned agents ko bhejo
    if (cid != null && !res._seeAll && !assignees.includes(String(res._uid || ''))) continue
    // typing jaise events: bhejne wale ko khud wapas na milein
    if (excludeUid != null && String(res._uid) === String(excludeUid)) continue
    // DM: sirf usi shakhs ko (owner, 28 Nov 2026)
    if (onlyUids && !onlyUids.includes(String(res._uid || ''))) continue
    try { res.write(payload) } catch { /* client gone; cleaned up on close */ }
  }
}

app.get('/api/stream', (req, res) => {
  // EventSource can't send Authorization headers, so accept the JWT as a query param.
  const token = req.query.token
  let payload
  try { payload = withSsoIdentity(req, jwt.verify(token, JWT_SECRET)) }
  catch { return res.status(401).json({ error: 'Invalid token' }) }
  if (isGenericAccount(payload)) return res.status(401).json({ error: GENERIC_MSG })
  // Assignment-scoping: non view-all user ko sirf apni assigned chats ke events milein (leak na ho)
  res._uid = payload.id
  res._seeAll = permsHas(permsForUser(payload.id), 'cap:view_all_chats')

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
  })
  res.write('retry: 3000\n\n')
  res.write(`data: ${JSON.stringify({ type: 'hello', time: Date.now() })}\n\n`)
  sseClients.add(res)

  // Heartbeat keeps proxies/tunnels from closing an idle connection.
  const ping = setInterval(() => { try { res.write(': ping\n\n') } catch {} }, 25000)
  req.on('close', () => { clearInterval(ping); sseClients.delete(res) })
})

// Nextcloud authenticates with the shared webhook secret, not a CRM JWT.
app.post('/api/webhooks/nextcloud', (req, res) => nextcloudWebhook(req, res, broadcast))

// ============================================================
// AUTH
// ============================================================
app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body || {}
  if (!email || !password) return res.status(400).json({ error: 'Email and password required' })
  const user = getAll('users').find(u => u.email === String(email).toLowerCase())
  if (!user) return res.status(401).json({ error: 'Invalid email or password' })
  if (!bcrypt.compareSync(password, user.password_hash)) return res.status(401).json({ error: 'Invalid email or password' })
  if (isGenericAccount(user)) return res.status(403).json({ error: GENERIC_MSG })
  const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN })
  logActivity({ action: 'login', userId: user.id, userName: user.name || user.email, ip: clientIp(req) })
  res.json({ token, user: authPayload(user) })
})

// Logout — client calls this so we can record when the agent signed off.
app.post('/api/auth/logout', authRequired, (req, res) => {
  logActivity({ action: 'logout', userId: req.user?.id, userName: agentName(req), ip: clientIp(req) })
  res.json({ ok: true })
})

// ============================================================
// Admin panel — user activity / audit logs (login / logout / messages sent)
// ============================================================
app.get('/api/admin/activity', authRequired, requirePerm('cap:manage_users'), requirePerm('page:admin'), async (req, res) => {
  try {
    const user = String(req.query.user || '').trim()
    const action = String(req.query.action || '').trim()
    const limit = Math.min(1000, Math.max(1, +req.query.limit || 150))
    const params = []; let where = 'TRUE'
    if (user) { params.push(user); where += ` AND user_name = $${params.length}` }
    if (action) { params.push(action); where += ` AND action = $${params.length}` }
    const rows = (await dbQuery(`SELECT id, user_name, action, conversation_ref, customer_name, detail, ip, created_at
      FROM app.user_activity WHERE ${where} ORDER BY created_at DESC LIMIT ${limit}`, params)).rows
    res.json({ activity: rows })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Detailed reply log — who replied to whom, what, when (message_sent only)
app.get('/api/admin/messages', authRequired, requirePerm('cap:manage_users'), requirePerm('page:admin'), async (req, res) => {
  try {
    const user = String(req.query.user || '').trim()
    const q = String(req.query.q || '').trim()
    const date = String(req.query.date || '').trim()   // YYYY-MM-DD (UTC)
    const limit = Math.min(1000, Math.max(1, +req.query.limit || 200))
    const params = []; let where = `action='message_sent'`
    if (user) { params.push(user); where += ` AND user_name = $${params.length}` }
    if (q) { params.push('%' + q + '%'); where += ` AND (customer_name ILIKE $${params.length} OR detail->>'text' ILIKE $${params.length})` }
    if (date) { params.push(date); where += ` AND created_at::date = $${params.length}::date` }
    const rows = (await dbQuery(`SELECT id, user_name, customer_name,
        detail->>'text' AS text, detail->>'channel' AS channel, detail->>'via' AS via,
        (detail->>'has_attachment')::boolean AS has_attachment, conversation_ref, created_at
      FROM app.user_activity WHERE ${where} ORDER BY created_at DESC LIMIT ${limit}`, params)).rows
    res.json({ messages: rows })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Per-user rollup: last login/logout, logins today, messages today/total
app.get('/api/admin/summary', authRequired, requirePerm('cap:manage_users'), requirePerm('page:admin'), async (req, res) => {
  try {
    const rows = (await dbQuery(`
      SELECT user_name,
        max(created_at) FILTER (WHERE action='login')  AS last_login,
        max(created_at) FILTER (WHERE action='logout') AS last_logout,
        count(*) FILTER (WHERE action='login'  AND created_at::date=current_date) AS logins_today,
        count(*) FILTER (WHERE action='message_sent' AND created_at::date=current_date) AS msgs_today,
        count(*) FILTER (WHERE action='message_sent') AS msgs_total,
        max(created_at) AS last_activity
      FROM app.user_activity WHERE user_name IS NOT NULL
      GROUP BY user_name ORDER BY max(created_at) DESC NULLS LAST`)).rows
    // include CRM users that have no activity yet (so they still appear)
    const users = getAll('users').map(u => ({ name: u.name, email: u.email, role: u.role }))
    const overall = (await dbQuery(`SELECT
        count(*) FILTER (WHERE action='login' AND created_at::date=current_date) AS logins_today,
        count(*) FILTER (WHERE action='message_sent' AND created_at::date=current_date) AS msgs_today,
        count(DISTINCT user_name) FILTER (WHERE action='login' AND created_at::date=current_date) AS active_users_today
      FROM app.user_activity`)).rows[0]
    res.json({ summary: rows, users, overall })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

/* Authentik se is browser par kya aa raha hai — sirf dekhne ke liye.
   Koi secret nahi lautaya jata (sirf "mila/nahi mila"), aur jawab sirf us
   request ko milta hai jo nginx ke raaste aayi ho. */
app.get('/api/auth/sso-debug', (req, res) => {
  const expected = String(process.env.SSO_SHARED_SECRET || '')
  const secretOk = !!expected && req.get('x-decoinks-sso-secret') === expected
  if (!secretOk) {
    return res.json({
      throughAuthentik: false,
      note: 'Ye safha Authentik ke raaste nahi khula (ya secret nahi mila). lms.decoinkssuite.com se kholein.',
    })
  }
  const email = String(req.get('x-authentik-email') || '').trim().toLowerCase()
  const username = String(req.get('x-authentik-username') || '').trim()
  const name = String(req.get('x-authentik-name') || '').trim()
  const groups = String(req.get('x-authentik-groups') || '').trim()
  const match = email ? getAll('users').find((u) => String(u.email || '').trim().toLowerCase() === email) : null
  res.json({
    throughAuthentik: true,
    authentik: { username, email, name, groups: groups ? groups.split(/[|,]/).map((g) => g.trim()) : [] },
    crmAccount: match ? { id: match.id, name: match.name, email: match.email, role: match.role } : null,
    verdict: !email && !username ? 'Authentik koi shanakht nahi bhej raha — provider me email/profile scope lagani paregi.'
      : GENERIC_EMAILS.has(email) ? 'Ye shared khata hai (root@example.com) — is se CRM kisi ka naam nahi bata sakta. Apne apne Authentik account se login karein.'
        : !match ? `Authentik "${email}" keh raha hai, magar CRM me is email ka account nahi — Team page se bana dein.`
          : 'Sab theek: CRM is shakhs ko pehchanta hai aur SSO seedha andar le jayega.',
  })
})

app.post('/api/auth/sso', async (req, res) => {
  const expected = String(process.env.SSO_SHARED_SECRET || '')
  if (!expected || req.get('x-decoinks-sso-secret') !== expected) {
    return res.status(403).json({ error: 'SSO unavailable' })
  }
  const username = String(req.get('x-authentik-username') || '').trim().toLowerCase()
  if (!username) return res.status(401).json({ error: 'Missing SSO identity' })
  const rawEmail = String(req.get('x-authentik-email') || '').trim().toLowerCase()
  const email = rawEmail.includes('@') ? rawEmail : `${username}@decoinkssuite.com`
  const name = String(req.get('x-authentik-name') || '').trim() || username
  const groups = String(req.get('x-authentik-groups') || '').toLowerCase()
  let user = getAll('users').find(u => u.email === email)
  if (!user) {
    // Task Management me DESIGNER hai to CRM me bhi Designer (sirf Tasks/Vault/Studio, chats nahi).
    let role = groups.includes('admin') ? 'admin' : 'agent'
    if (role === 'agent' && tmConfigured()) {
      try {
        const r = await tmUsers()
        const list = Array.isArray(r) ? r : (r?.users || r?.data || [])
        if (list.some((x) => String(x?.email || '').trim().toLowerCase() === email && String(x?.role || '').toUpperCase() === 'DESIGNER')) role = 'designer'
      } catch { /* TM band ho to purana tareeqa: Agent */ }
    }
    const maxId = Math.max(0, ...getAll('users').map(u => Number(u.id) || 0))
    user = insert('users', {
      id: maxId + 1,
      name,
      email,
      role,
      password_hash: bcrypt.hashSync(randomUUID() + randomUUID(), 10),
    })
    await flush()
  }
  // Agar kisi ki Authentik session hi is shared khate ki hai, to us ko yahan
  // bhi na daakhil karo — warna wahi purana masla naye token ke saath laut aata.
  if (isGenericAccount(user)) return res.status(403).json({ error: GENERIC_MSG })
  const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN })
  res.json({ token, user: authPayload(user) })
})

// Public sign-up — create a new AGENT account (role is forced to 'agent' for safety;
// managers/admins are created/promoted from the authenticated Team page).
app.post('/api/auth/register', async (req, res) => {
  const { name, email, password } = req.body || {}
  if (!name?.trim() || !email?.trim() || !password) return res.status(400).json({ error: 'Name, email and password are required' })
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' })
  const em = email.trim().toLowerCase()
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) return res.status(400).json({ error: 'Enter a valid email' })
  if (getAll('users').some((u) => u.email === em)) return res.status(400).json({ error: 'An account with this email already exists' })
  const maxId = Math.max(0, ...getAll('users').map((u) => Number(u.id) || 0))
  const user = insert('users', { id: maxId + 1, name: name.trim(), email: em, role: 'agent', password_hash: bcrypt.hashSync(password, 10) })
  await flush()
  // auto-login so the new agent can start immediately
  const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN })
  res.status(201).json({ token, user: authPayload(user) })
})

app.get('/api/auth/me', authRequired, (req, res) => {
  const user = getAll('users').find(u => u.id === req.user.id)
  if (!user) return res.status(404).json({ error: 'User not found' })
  res.json(authPayload(user))
})

// Update own profile (name only — role change sirf admin User-management se)
app.patch('/api/auth/me', authRequired, async (req, res) => {
  const { name } = req.body || {}
  const patch = {}
  if (name && name.trim()) patch.name = name.trim()
  if (!Object.keys(patch).length) return res.status(400).json({ error: 'Nothing to update' })
  const updated = update('users', req.user.id, patch)
  if (!updated) return res.status(404).json({ error: 'User not found' })
  await flush()
  res.json(authPayload(updated))
})

// Change own password
app.post('/api/auth/password', authRequired, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {}
  if (!currentPassword || !newPassword) return res.status(400).json({ error: 'Current and new password required' })
  if (newPassword.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters' })
  const user = getAll('users').find(u => u.id === req.user.id)
  if (!user) return res.status(404).json({ error: 'User not found' })
  if (!bcrypt.compareSync(currentPassword, user.password_hash)) return res.status(400).json({ error: 'Current password is incorrect' })
  update('users', req.user.id, { password_hash: bcrypt.hashSync(newPassword, 10) })
  await flush()
  res.json({ ok: true })
})

// ============================================================
// Team / Users management
// ============================================================
const publicUser = (u) => u && ({ id: u.id, name: u.name, email: u.email, role: u.role, created_at: u.created_at })

app.get('/api/users', authRequired, (req, res) => {
  res.json(getAll('users').map(publicUser))
})

// Roles & Access wala (cap:manage_roles — Admin ka '*' bhi) sab ki ijazat badal sakta hai. Aisi role dena,
// ya aise shakhs ko chhedna (naam/password/role/delete), sirf usi ka kaam jis ke paas khud
// cap:manage_roles ho — warna manager ek qadam me Admin ban jata (25 Nov 2026).
const roleGivesRoles = (id) => { const r = roleById(id); return !!r && permsHas(rolePerms(r), 'cap:manage_roles') }
const userHoldsRoles = (uid) => permsHas(permsForUser(uid), 'cap:manage_roles')

app.post('/api/users', authRequired, requirePerm('cap:manage_users'), async (req, res) => {
  const { name, email, password } = req.body || {}
  const role = roleById(req.body?.role) ? req.body.role : 'agent'
  // Warna manager naya Admin bana kar khud us se login kar leta — PATCH wali rok bekaar ho jati.
  if (roleGivesRoles(role) && !reqCan(req, 'cap:manage_roles')) return res.status(403).json({ error: 'Only an admin can create an account with this role' })
  if (!name?.trim() || !email?.trim() || !password) return res.status(400).json({ error: 'name, email and password are required' })
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' })
  const em = email.trim().toLowerCase()
  if (getAll('users').some((u) => u.email === em)) return res.status(400).json({ error: 'A user with this email already exists' })
  const maxId = Math.max(0, ...getAll('users').map((u) => Number(u.id) || 0))
  const user = insert('users', { id: maxId + 1, name: name.trim(), email: em, role, password_hash: bcrypt.hashSync(password, 10) })
  await flush()
  res.status(201).json(publicUser(user))
})

app.patch('/api/users/:id', authRequired, requirePerm('cap:manage_users'), async (req, res) => {
  const { name, role, password } = req.body || {}
  const target = getAll('users').find((x) => String(x.id) === String(req.params.id))
  if (!target) return res.status(404).json({ error: 'User not found' })
  const roleChange = !!(role && roleById(role) && String(role) !== String(target.role))
  // 25 Nov 2026: apni role khud nahi badal sakte (na upar, na neeche — admin khud ko bahar na kar le).
  if (roleChange && String(target.id) === String(req.user?.id)) return res.status(403).json({ error: "You can't change your own role" })
  // Aisi role dena, ya Roles & Access wale ko chhedna (personal grant samet; naam/password bhi) — sirf cap:manage_roles wala.
  if (((roleChange && roleGivesRoles(role)) || userHoldsRoles(target.id)) && !reqCan(req, 'cap:manage_roles'))
    return res.status(403).json({ error: 'Only an admin can change this account' })
  const patch = {}
  if (name?.trim()) patch.name = name.trim()
  if (role && roleById(role)) patch.role = role
  if (password) { if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' }); patch.password_hash = bcrypt.hashSync(password, 10) }
  if (!Object.keys(patch).length) return res.status(400).json({ error: 'Nothing to update' })
  const u = update('users', req.params.id, patch)
  if (!u) return res.status(404).json({ error: 'User not found' })
  await flush()
  res.json(publicUser(u))
})

app.delete('/api/users/:id', authRequired, requirePerm('cap:manage_users'), async (req, res) => {
  if (String(req.params.id) === String(req.user.id)) return res.status(400).json({ error: "You can't remove your own account" })
  // 25 Nov 2026: Admin / Roles & Access wale ko sirf cap:manage_roles wala hata sakta hai.
  const target = getAll('users').find((x) => String(x.id) === String(req.params.id))
  if (target && userHoldsRoles(target.id) && !reqCan(req, 'cap:manage_roles')) return res.status(403).json({ error: 'Only an admin can remove this account' })
  const ok = remove('users', req.params.id)
  if (!ok) return res.status(404).json({ error: 'User not found' })
  await flush()
  res.json({ ok: true })
})

// ============================================================
// ROLES & PERMISSIONS  (app-level only — authentik SSO ko haath nahi lagaya)
// Roles settings (meta_kv) me store — koi nayi table nahi (restricted DB role safe).
// Permission strings:  page:<key> · cap:<key> · validate:<section>   ('*' = sab, Admin)
// 25 Nov 2026: catalog (PERM_PAGES/PERM_CAPS/VALIDATE_SECTIONS) aur hisaab ab
// server/permissions.js me — standalone bridges bhi wahi chalate hain.
// ============================================================

const DEFAULT_ROLES = [
  { id: 'admin', name: 'Admin', builtin: true, permissions: ['*'] },
  { id: 'manager', name: 'Manager', builtin: true, permissions: [
      ...PERM_PAGES.filter((p) => p !== 'roles').map((p) => 'page:' + p),
      'cap:manage_users', 'cap:delete_leads', 'cap:send_messages', 'cap:view_all_chats', 'cap:assign_chats',
      ...VALIDATE_SECTIONS.map((s) => 'validate:' + s),
    ] },
  { id: 'agent', name: 'Agent', builtin: true, permissions: [
      'page:leads', 'page:inbox', 'page:orders', 'page:receipts',
      'cap:send_messages',
      'validate:lead', 'validate:customer', 'validate:product', 'validate:shipping',
    ] },
]

function getRoles() {
  let roles = getSetting('roles')
  if (!Array.isArray(roles) || !roles.length) { roles = DEFAULT_ROLES; setSetting('roles', roles) }
  const admin = roles.find((r) => r.id === 'admin')
  if (admin) { admin.builtin = true; admin.permissions = ['*'] }   // Admin hamesha full access (lock-out se safe)
  // Owner 2 Dec 2026: Designer — sirf Tasks + Artwork Vault + Design Studio, chats nahi.
  // Ek dafa settings me likha jata hai (bridge bhi roles DB se parhta hai); phir Roles screen se badlo.
  if (!roles.some((r) => r.id === 'designer')) {
    roles = [...roles, { id: 'designer', name: 'Designer', permissions: ['page:tasks', 'page:ds-vault', 'page:design-studio'], seenKeys: allPermKeys() }]
    setSetting('roles', roles)
  }
  return roles
}
const roleById = (id) => getRoles().find((r) => r.id === String(id))
// Har shakhs ke override: settings key 'user_access' = { [userId]: { grant: [], deny: [] } } (25 Nov 2026).
const getUserAccess = () => { const v = getSetting('user_access'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {} }
// (role ∪ nayi chabiyan ∪ grant) − deny; Admin = '*'. Hisaab permissions.js me.
const permsForUser = (userId) => {
  const u = getAll('users').find((x) => String(x.id) === String(userId))
  return permsFor({ roles: getRoles(), userAccess: getUserAccess(), user: { id: userId, role: u?.role } })
}
function reqCan(req, key) { return permsHas(permsForUser(req.user?.id), key) }
function requirePerm(key) { return (req, res, next) => reqCan(req, key) ? next() : res.status(403).json({ error: `Not allowed — missing permission: ${key}` }) }

// ── Cold Lead ───────────────────────────────────────────────────────────────
// Ye tag chat ko sab se chhupa deta hai. Dekhne walon ki fehrist role se alag
// hai kyunki Admin ke paas `*` hota hai — kisi bhi nayi cap se saare Admin
// shaamil ho jate, jo is tag ka maqsad hi khatm kar deta.
const COLD_FLAG = 'cold-lead'
// Pehli baar kis ko mile — us ke baad fehrist Settings se chalti hai.
const COLD_SEED_EMAILS = ['hassaandhankwala@gmail.com', 'adil@technocas.com']
function getColdViewers() {
  let ids = getSetting('cold_lead_viewers')
  if (!Array.isArray(ids)) {
    ids = getAll('users')
      .filter((u) => COLD_SEED_EMAILS.includes(String(u.email || '').trim().toLowerCase()))
      .map((u) => String(u.id))
    setSetting('cold_lead_viewers', ids)
  }
  return ids.map(String)
}
const canSeeCold = (req) => getColdViewers().includes(String(req.user?.id || '_'))
const isColdConv = (c) => Array.isArray(c?.tags) && c.tags.includes(COLD_FLAG)
// Tag ki ta'reef (naam aur rang) ek baar bana do — warna chip par sirf id dikhti hai.
function ensureColdFlag() {
  const flags = getSetting('customer_flags') || []
  if (flags.some((f) => f.id === COLD_FLAG)) return
  setSetting('customer_flags', [...flags, { id: COLD_FLAG, name: 'Cold Lead', color: '#0284c7' }])
}

// ── Chat assignment (admin assigns a conversation to a sales agent) ──────────
// Store: settings key `chat_assignments` = { [conversationId]: userId }. No new table
// (restricted DB role safe — jaise flags/roles). Jinke paas cap:view_all_chats NAHI, wo
// sirf apni assigned conversations dekh/khol/reply kar sakte hain.
const getAssignments = () => getSetting('chat_assignments') || {}
// ek chat MULTIPLE agents ko assign ho sakta hai — value array hai. Purani single-value
// entries ko bhi array ki tarah normalize karo (backward-safe).
const asIds = (v) => Array.isArray(v) ? v.map(String) : (v == null || v === '' ? [] : [String(v)])
const assigneesOf = (cid) => asIds(getAssignments()[String(cid)])
// user is jis conversation ko access kar sakta hai? (view_all_chats waale sab; warna sirf apni assigned)
function canAccessConv(req, cid) {
  // Owner 2 Dec 2026: jis role me Inbox nahi (Designer) wo koi chat nahi khol sakta.
  if (!reqCan(req, 'page:inbox')) return false
  // Cold lead sab se pehle — ye cap:view_all_chats se bhi upar hai, warna har
  // manager use khol leta aur chhupane ka koi matlab na rehta.
  if (isColdConv(findById('conversations', cid)) && !canSeeCold(req)) return false
  if (reqCan(req, 'cap:view_all_chats')) return true
  return assigneesOf(cid).includes(String(req.user?.id || '_'))
}
// route guard — non-view-all user doosre ki chat na khol sake (403)
function requireConvAccess(cid, req, res) {
  if (canAccessConv(req, cid)) return true
  // Wajah nahi batai jati: "ye cold lead hai" kehna bhi us ke hone ki khabar hai.
  res.status(403).json({ error: 'This chat is not assigned to you' })
  return false
}
// login/me responses me role + permissions bhejo (frontend UI gating ke liye)
function authPayload(user) {
  const role = roleById(user.role) || roleById('agent')
  // permissions = asal (effective) fehrist: role + nayi chabiyan + is shakhs ke override.
  // permsModel: 2 → frontend jaanta hai ke nayi page chabiyan server se aa rahi hain (auth.js can()).
  return { id: user.id, email: user.email, name: user.name, role: user.role, roleName: role?.name || user.role, permissions: permsForUser(user.id), permsModel: 2,
    // Role se nahi nikalta, is liye alag bhejna parta hai.
    coldViewer: getColdViewers().includes(String(user.id)) }
}
const slugRole = (s) => String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)

// Roles screen ko wo nayi chabiyan bhi "on" dikhni chahiye jo role ko khud mil rahi hain —
// warna ek checkbox badal kar Save karte hi sab chhin jatin.
const roleView = (r) => ({ ...r, permissions: rolePerms(r) })
app.get('/api/roles', authRequired, (req, res) => res.json(getRoles().map(roleView)))
app.get('/api/permissions/catalog', authRequired, (req, res) => res.json({ pages: PERM_PAGES, caps: PERM_CAPS, validate: VALIDATE_SECTIONS }))

app.post('/api/roles', authRequired, requirePerm('cap:manage_roles'), (req, res) => {
  const name = String(req.body?.name || '').trim()
  if (!name) return res.status(400).json({ error: 'Role name required' })
  const roles = getRoles()
  let id = slugRole(name) || ('role-' + (roles.length + 1))
  if (roles.some((r) => r.id === id)) id = `${id}-${Math.random().toString(36).slice(2, 6)}`
  // seenKeys = save ke waqt ka catalog: jo is me hai aur permissions me nahi, wo jaan-boojh kar band.
  const role = { id, name, permissions: Array.isArray(req.body?.permissions) ? req.body.permissions : [], seenKeys: allPermKeys() }
  setSetting('roles', [...roles, role])
  res.status(201).json(roleView(role))
})

app.patch('/api/roles/:id', authRequired, requirePerm('cap:manage_roles'), (req, res) => {
  const roles = getRoles()
  const i = roles.findIndex((r) => r.id === req.params.id)
  if (i < 0) return res.status(404).json({ error: 'Role not found' })
  if (req.body?.name != null) roles[i].name = String(req.body.name).trim() || roles[i].name
  if (Array.isArray(req.body?.permissions) && roles[i].id !== 'admin') { roles[i].permissions = req.body.permissions; roles[i].seenKeys = allPermKeys() }
  setSetting('roles', roles)
  res.json(roleView(roles[i]))
})

app.delete('/api/roles/:id', authRequired, requirePerm('cap:manage_roles'), (req, res) => {
  const roles = getRoles()
  const role = roles.find((r) => r.id === req.params.id)
  if (!role) return res.status(404).json({ error: 'Role not found' })
  if (role.builtin) return res.status(400).json({ error: "Built-in role can't be deleted" })
  if (getAll('users').some((u) => String(u.role) === String(role.id))) return res.status(400).json({ error: 'Role is assigned to users — reassign them first' })
  setSetting('roles', roles.filter((r) => r.id !== role.id))
  res.json({ ok: true })
})

// ── User access (owner's request, 25 Nov 2026) ─────────────────────────────
// "Admin decide kare kaun kya dekhe": har shakhs ke liye role se upar/neeche
// override — Allow (grant) ya Block (deny). Koi nayi table nahi (settings key
// 'user_access'). Admin par override nahi chalte (hamesha '*').
const accessRow = (u, roles, access) => {
  const role = roleOf(roles, u.role)
  const own = cleanAccess(access[String(u.id)])
  return { id: u.id, name: u.name, email: u.email, role: u.role, roleName: role?.name || u.role,
    isAdmin: role?.id === 'admin' || rolePerms(role).includes('*'),
    rolePermissions: rolePerms(role), grant: own.grant, deny: own.deny, effective: permsForUser(u.id) }
}
app.get('/api/access/users', authRequired, requirePerm('cap:manage_roles'), (req, res) => {
  const roles = getRoles(), access = getUserAccess()
  res.json(getAll('users').map((u) => accessRow(u, roles, access))
    .sort((a, b) => String(a.name || a.email || '').localeCompare(String(b.name || b.email || ''))))
})
app.put('/api/access/users/:id', authRequired, requirePerm('cap:manage_roles'), async (req, res) => {
  const u = getAll('users').find((x) => String(x.id) === String(req.params.id))
  if (!u) return res.status(404).json({ error: 'User not found' })
  const { grant = [], deny = [] } = req.body || {}
  if (!Array.isArray(grant) || !Array.isArray(deny)) return res.status(400).json({ error: 'grant and deny must be arrays' })
  const bad = [...grant, ...deny].filter((k) => !isPermKey(k))
  if (bad.length) return res.status(400).json({ error: `Unknown permission: ${bad.join(', ')}` })
  if (accessRow(u, getRoles(), {}).isAdmin) return res.status(400).json({ error: 'Admin always has full access — change the role instead' })
  // Khud ko Roles & Access se bahar na kar lo.
  if (String(u.id) === String(req.user?.id) && deny.includes('cap:manage_roles')) return res.status(400).json({ error: "You can't block your own access to Roles & Access" })
  const all = { ...getUserAccess() }
  const before = cleanAccess(all[String(u.id)])
  const next = cleanAccess({ grant, deny })
  if (!next.grant.length && !next.deny.length) delete all[String(u.id)]
  else all[String(u.id)] = next
  setSetting('user_access', all)
  await flush()
  logActivity({ action: 'access_change', userId: req.user?.id, userName: agentName(req), customerName: u.name || u.email || null,
    detail: { target_user_id: u.id, target_user: u.name || u.email, before, after: next }, ip: clientIp(req) })
  res.json(accessRow(u, getRoles(), all))
})

// Cold lead chhupane ki shart generic CRUD par bhi lagti hai: `conversations`
// aur `leads` dono wahan se guzarte hain, aur lead par wahi naam likha hota hai
// jo chat par. Ek hi baar cold ids ka set banta hai, phir dono jagah wahi.
function coldHiddenIds(req) {
  if (canSeeCold(req)) return null                       // sab dikhega
  const ids = new Set()
  for (const c of getAll('conversations')) if (isColdConv(c)) ids.add(String(c.id))
  return ids
}
// Row ka us conversation se rishta — chat khud, ya lead jo us par lagi hai.
const rowConvId = (resource, r) =>
  resource === 'conversations' ? String(r?.id ?? '')
    : resource === 'leads' ? String(r?.conversation_id ?? '')
    : ''

// ============================================================
// Generic CRUD
// ============================================================
// Conversation par aise bhaari/khaas fields jo sirf apne dedicated routes se badalte
// hain aur list me nahi jaate (comm_history → /api/xv/comm-history).
const CRUD_PROTECTED = { conversations: ['comm_history', 'os_status', 'meta_blocked'] }
const crudStripBody = (resource, body) => {
  const b = { ...(body || {}) }
  for (const f of CRUD_PROTECTED[resource] || []) delete b[f]
  return b
}
const crudListRow = (resource, r) => {
  const prot = CRUD_PROTECTED[resource]
  if (!prot || !prot.some((f) => r && r[f] !== undefined)) return r
  const o = { ...r }
  for (const f of prot) delete o[f]
  return o
}

function crud(resource, table, { searchFields = [] } = {}) {
  app.get(`/api/${resource}`, authRequired, (req, res) => {
    const { search, ...filters } = req.query
    let rows = getAll(table)
    Object.entries(filters).forEach(([k, v]) => {
      rows = rows.filter(r => String(r[k]) === String(v))
    })
    if (search && searchFields.length) {
      const q = String(search).toLowerCase()
      rows = rows.filter(r => searchFields.some(f => String(r[f] || '').toLowerCase().includes(q)))
    }
    if (resource === 'conversations' || resource === 'leads') {
      const hidden = coldHiddenIds(req)
      if (hidden?.size) rows = rows.filter((r) => !hidden.has(rowConvId(resource, r)))
    }
    res.json(rows.map((r) => crudListRow(resource, r)))
  })

  app.get(`/api/${resource}/:id`, authRequired, (req, res) => {
    const row = findById(table, req.params.id)
    if (!row) return res.status(404).json({ error: `${resource} not found` })
    if (resource === 'conversations' || resource === 'leads') {
      const hidden = coldHiddenIds(req)
      // 404, 403 nahi: "ye mana hai" kehna bhi us chat ke hone ki khabar hai.
      if (hidden?.has(rowConvId(resource, row))) return res.status(404).json({ error: `${resource} not found` })
    }
    res.json(row)
  })

  app.post(`/api/${resource}`, authRequired, (req, res) => {
    try {
      const row = insert(table, crudStripBody(resource, req.body))
      res.status(201).json(row)
    } catch (e) { res.status(400).json({ error: e.message }) }
  })

  app.patch(`/api/${resource}/:id`, authRequired, (req, res) => {
    // Cold Lead tag sirf fehrist wale laga ya utaar sakte hain. Utarna hi
    // "wapis sab ko dikhao" hai, is liye dono taraf wahi shart.
    if (resource === 'conversations' && Array.isArray(req.body?.tags)) {
      const was = isColdConv(findById('conversations', req.params.id))
      const now = req.body.tags.includes(COLD_FLAG)
      if (was !== now && !canSeeCold(req)) {
        return res.status(403).json({ error: 'Only the Cold Lead owners can add or remove this tag' })
      }
    }
    const row = update(table, req.params.id, crudStripBody(resource, req.body))
    if (!row) return res.status(404).json({ error: `${resource} not found` })
    res.json(row)
  })

  app.delete(`/api/${resource}/:id`, authRequired, (req, res) => {
    const ok = remove(table, req.params.id)
    if (!ok) return res.status(404).json({ error: `${resource} not found` })
    res.json({ ok: true })
  })
}

crud('customers',     'customers',     { searchFields: ['name','company','loc','owner','email'] })
crud('leads',         'leads',         { searchFields: ['name','company','source','agent'] })
crud('notes',         'notes',         { searchFields: ['title','body','category','author'] })
crud('orders',        'orders',        { searchFields: ['order_no','products'] })
crud('payments',      'payments',      { searchFields: ['invoice_no','order_no','description'] })
crud('receipts',      'receipts',      { searchFields: ['receipt_no','order_no','customer','note2'] })
crud('artworks',      'artworks',      { searchFields: ['name','type','product'] })
crud('conversations', 'conversations', { searchFields: ['name','company','list_preview'] })

// Lightweight inbox list — the heavy full GET /api/conversations returned ALL ~2000
// conversations (2.7MB) which made the inbox slow to load + render. This returns only
// the most-recent `limit` conversations with just the list-display fields; `?q=` searches
// ALL conversations server-side so older chats are still findable.
// WhatsApp jaisa search (owner, 14 Nov 2026): naam ke ilawa har chat ke SAARE messages
// me bhi dhoondo. Pehle sirf aakhri message ki ek line (list_preview) dekhi jati thi, to
// customer ne pichhle hafte jo naam/number/lafz likha tha wo kabhi nahi milta tha.
// ~1.3 lakh messages memory me hain; ek lafz ka nateeja 15 second yaad rehta hai, kyunke
// inbox har 5 second usi search ke saath dobara poochta hai.
const msgSearchCache = new Map()   // q -> { at, hits: Map(convId -> hit) }
const msgText = (m) => (typeof m.text === 'string' ? m.text : typeof m.body === 'string' ? m.body : '')
function snippetAround(text, q) {
  const t = String(text).replace(/\s+/g, ' ').trim()
  const i = t.toLowerCase().indexOf(q)
  if (i < 0) return t.slice(0, 90)
  const start = Math.max(0, i - 30)
  const end = Math.min(t.length, i + q.length + 60)
  return `${start > 0 ? '…' : ''}${t.slice(start, end)}${end < t.length ? '…' : ''}`
}
function searchMessages(q) {
  const hit = msgSearchCache.get(q)
  if (hit && Date.now() - hit.at < 15000) return hit.hits
  const hits = new Map()
  for (const m of getAll('messages')) {
    if (m.dir === 'sys') continue
    const t = msgText(m)
    if (!t || t.length < q.length || !t.toLowerCase().includes(q)) continue
    const id = String(m.conversation_id)
    const ts = Number(m.ts) || 0
    const h = hits.get(id)
    if (!h) hits.set(id, { msg_id: m.id, ts, dir: m.dir || null, text: t, count: 1 })
    else { h.count++; if (ts > h.ts) Object.assign(h, { msg_id: m.id, ts, dir: m.dir || null, text: t }) }
  }
  for (const h of hits.values()) { h.snippet = snippetAround(h.text, q); delete h.text }
  if (msgSearchCache.size > 50) msgSearchCache.clear()
  msgSearchCache.set(q, { at: Date.now(), hits })
  return hits
}

// ============================================================
// Jawab ka intezar → PrintShop ke Alerts page par (owner, 16 Nov 2026):
// "chat me agar kisi customer ko 1 minute tak reply nahi kiya to alert aaye ... alert
// sirf us agent ke jo baat kar raha hai ... printshop ki screen me".
//
// Har wo chat jahan customer ka message hamare aakhri jawab ke BAAD aaya hai aur 60 second
// se purana hai. Intezar PEHLE be-jawab message se ginte hain (customer ne teen message
// bheje to pehle wale se), aakhri se nahi. Sirf pichhle 24 ghante: 451 purani "needs reply"
// chats ko har roz Breached dikhana shor hai, alert nahi.
//
// Zimmedar agent: chat kisi ko assign hai to wo; warna jis ne aakhri jawab bheja ("Sent by");
// koi nahi to khali (PrintShop par admin dekhte hain). PrintShop isi email se pehchanta hai ke
// row kis ko dikhani hai. Sirf PrintShop ka server bulata hai (saanjha DECOINKS_SERVICE_SECRET).
// ============================================================
const CHAT_ALERT_FROM_SEC = 60
const CHAT_ALERT_WINDOW_MS = 24 * 3600e3
const CHAT_ALERT_QUIET = ['spam', 'blocked', 'unsubcribe']
// "Replied" (owner, 16 Nov 2026: popup me dikhe kis ko jawab gaya, kis ko nahi): jin chats me
// customer ne 1 minute+ intezar kiya aur phir jawab gaya, pichhle 30 minute me. Kis ne diya aur
// kitni der baad — yahi popup ka "Replied" tab.
const CHAT_REPLIED_WINDOW_MS = 30 * 60e3
const convWhere = (c) => (Array.isArray(c.tags) && c.tags.includes('converted') ? 'CRM 360' : 'Inbox')
let chatWaitCache = { at: 0, rows: [], replied: [] }
function chatWaitRows() { return chatWaitData().rows }
function chatWaitData() {
  if (Date.now() - chatWaitCache.at < 5000) return chatWaitCache
  const now = Date.now()
  const waiting = new Map(), answered = new Map()
  // Cold lead ka alert nahi (owner, 19 Nov 2026: "alert me woh nahi show hon jin ko hum cold leads
  // me daal dein"). Inbox wala hi qaida: 'hot-lead' tag sab se upar, phir 'cold-lead' tag (pehle se
  // isColdConv), phir Lead Details ka temperature = Cold. Temperature panelLeads() ki 60 s wali
  // yaad se — yahan intezar nahi, sirf taaza karne ko kehte hain.
  panelLeads().catch(() => {})
  const leadTemp = panelLeadCache.map
  const coldByTemp = (c, tags) => !tags.includes('hot-lead') && leadTemp?.get(String(c.id))?.temp === 'cold'
  for (const c of getAll('conversations')) {
    const inTs = Number(c.last_in_ts) || 0
    // Emoji reaction on their message = seen/handled (see /api/messages/:id/react).
    const outTs = Math.max(Number(c.last_out_ts) || 0, Number(c.acked_ts) || 0)
    const tags = Array.isArray(c.tags) ? c.tags : []
    if (isColdConv(c) || coldByTemp(c, tags) || tags.some((t) => CHAT_ALERT_QUIET.includes(t))) continue
    if (inTs && inTs > outTs && now - inTs <= CHAT_ALERT_WINDOW_MS) waiting.set(String(c.id), { c, msgs: [] })
    else if (inTs && outTs > inTs && now - outTs <= CHAT_REPLIED_WINDOW_MS) answered.set(String(c.id), { c, msgs: [] })
  }
  if (waiting.size || answered.size) for (const m of getAll('messages')) {
    if (m.dir !== 'in' && m.dir !== 'out') continue
    const id = String(m.conversation_id)
    const w = waiting.get(id) || answered.get(id)
    if (w) w.msgs.push(m)
  }
  const users = getAll('users')
  const byId = new Map(users.map((u) => [String(u.id), u]))
  // Naam se agent: do record ek naam ke hon (CRM me "Misha" do baar hai, ek ki email adhoori),
  // to wo jis ki email poori hai — PrintShop usi email se pehchanta hai.
  const nameKey = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase()
  const goodEmail = (e) => /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(String(e || '').trim())
  const byName = new Map()
  for (const u of users) {
    if (!u.name) continue
    const k = nameKey(u.name), cur = byName.get(k)
    if (!cur || (goodEmail(u.email) && !goodEmail(cur.email))) byName.set(k, u)
  }
  const assignments = getAssignments()
  const rows = []
  for (const [cid, { c, msgs }] of waiting) {
    msgs.sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0))
    let lastOut = -1
    for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].dir === 'out') { lastOut = i; break }
    // Reaction ke baad aaya pehla message — us se pehle wale "dekhe ja chuke".
    const ackAt = Number(c.acked_ts) || 0
    const firstIn = msgs.slice(lastOut + 1).find((m) => m.dir === 'in' && (Number(m.ts) || 0) > ackAt)
    const since = Number(firstIn?.ts) || Number(c.last_in_ts)
    const waitSec = Math.round((now - since) / 1000)
    if (waitSec < CHAT_ALERT_FROM_SEC) continue
    const assigned = asIds(assignments[cid]).map((id) => byId.get(id)).filter(Boolean)[0] || null
    let replier = null
    for (let i = lastOut; i >= 0 && !replier; i--) if (msgs[i].dir === 'out' && msgs[i].agent) replier = byName.get(nameKey(msgs[i].agent)) || { name: msgs[i].agent }
    const who = assigned || replier
    const last = msgs[msgs.length - 1]
    rows.push({
      conversation_id: cid, customer: c.name || 'Unknown', channel: c.channel || null,
      since: new Date(since).toISOString(), waiting_sec: waitSec, unread: Number(c.unread) || 0,
      // Customer ka AAKHRI message — "Mark as read" isi tak chhupata hai; naya aaye to alert wapas.
      last_in_ts: Number(c.last_in_ts) || since,
      last_text: String(msgText(last || {}) || c.list_preview || '').replace(/\s+/g, ' ').slice(0, 140),
      agent_id: who?.id != null ? String(who.id) : null,
      agent_name: who?.name || null, agent_email: goodEmail(who?.email) ? String(who.email).trim().toLowerCase() : null,
      agent_basis: assigned ? 'assigned' : replier ? 'last_reply' : 'none',
      where: convWhere(c),
      link: `/dashboard?conv=${encodeURIComponent(cid)}`,
    })
  }
  rows.sort((a, b) => b.waiting_sec - a.waiting_sec)

  // Jawab pa chuki: aakhri customer-message ke silsile ka PEHLA message → us ke baad ka pehla jawab.
  const replied = []
  for (const [cid, { c, msgs }] of answered) {
    msgs.sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0))
    let j = -1
    for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i].dir === 'in') { j = i; break }
    if (j < 0) continue
    let st = j
    while (st > 0 && msgs[st - 1].dir === 'in') st--
    let reply = msgs.slice(j + 1).find((m) => m.dir === 'out')
    // Reaction ke baad koi likha jawab na ho (ya reaction pehle aayi) to wahi "jawab" hai.
    const ackTs = Number(c.acked_ts) || 0
    if (ackTs > (Number(msgs[j].ts) || 0) && (!reply || ackTs < (Number(reply.ts) || 0))) {
      reply = { ts: ackTs, agent: c.acked_by || null, text: c.acked_reason ? (ALERT_CLOSE_REASONS[c.acked_reason] || c.acked_reason) : `Reacted ${c.acked_emoji || ''}`.trim(), reacted: true }
    }
    if (!reply) continue
    const since = Number(msgs[st].ts) || 0, at = Number(reply.ts) || 0
    const resp = Math.round((at - since) / 1000)
    if (!since || !at || resp < CHAT_ALERT_FROM_SEC || now - at > CHAT_REPLIED_WINDOW_MS) continue
    const assigned = asIds(assignments[cid]).map((id) => byId.get(id)).filter(Boolean)[0] || null
    const by = reply.agent ? (byName.get(nameKey(reply.agent)) || { name: reply.agent }) : null
    const who = assigned || by
    replied.push({
      conversation_id: cid, customer: c.name || 'Unknown', channel: c.channel || null,
      since: new Date(since).toISOString(), replied_at: new Date(at).toISOString(), response_sec: resp,
      replied_by: by?.name || 'Sent outside the CRM', reacted: !!reply.reacted,
      last_text: String(msgText(msgs[j]) || '').replace(/\s+/g, ' ').slice(0, 140),
      reply_text: String(msgText(reply) || '').replace(/\s+/g, ' ').slice(0, 140),
      agent_id: who?.id != null ? String(who.id) : null, by_id: by?.id != null ? String(by.id) : null,
      where: convWhere(c), link: `/dashboard?conv=${encodeURIComponent(cid)}`,
    })
  }
  replied.sort((a, b) => Date.parse(b.replied_at) - Date.parse(a.replied_at))
  chatWaitCache = { at: now, rows, replied }
  return chatWaitCache
}
// Waiting is counted when asked, not when cached — the cache only spares the scan.
const freshWait = (rows) => { const now = Date.now(); return rows.map((r) => ({ ...r, waiting_sec: Math.round((now - Date.parse(r.since)) / 1000) })) }

app.get('/api/integrations/chat-alerts', (req, res) => {
  const secret = String(process.env.DECOINKS_SERVICE_SECRET || '').trim()
  if (!secret || req.get('x-decoinks-sso-secret') !== secret) return res.status(403).json({ error: 'Forbidden' })
  res.json({ rows: freshWait(chatWaitRows()), from_sec: CHAT_ALERT_FROM_SEC, window_hours: CHAT_ALERT_WINDOW_MS / 3600e3, at: new Date().toISOString() })
})

// CRM ka apna Alerts page aur chat ke upar wala popup (owner, 16 Nov 2026). Qaida PrintShop
// wala: supervisor (cap:assign_chats — admin/manager) ko sab, baaqi agent ko sirf wo chats jin
// ka zimmedar wo khud hai. Jin ko abhi kisi ne jawab nahi diya, wo supervisors ki.
app.get('/api/chat-alerts', authRequired, (req, res) => {
  const all = reqCan(req, 'cap:assign_chats')
  const me = String(req.user?.id || '_')
  const data = chatWaitData()
  const rows = freshWait(data.rows).filter((r) => all || r.agent_id === me)
  const replied = data.replied.filter((r) => all || r.agent_id === me || r.by_id === me)
  res.json({
    rows, replied, scope: all ? 'all' : 'mine', critical_sec: CHAT_ALERT_FROM_SEC, breached_sec: 300,
    window_hours: CHAT_ALERT_WINDOW_MS / 3600e3, at: new Date().toISOString(),
  })
})

// Alert band karna, wajah ke saath (owner, 18 Nov 2026: "alert box me unsubscribe, Affirmation,
// Irrelevant — Affirmation thank you / thumbs up ke liye, Irrelevant 'Get Offers' jaisi cheezon ke liye").
// Teeno sab ke liye alert hatate hain (CRM popup, Alerts page, PrintShop) — emoji reaction ki tarah:
//  • affirmation / irrelevant: jawab ki zaroorat nahi. Customer phir likhe to alert wapas aata hai.
//  • unsubscribe: chat par purana 'unsubcribe' tag (wahi jo "unsubscribe/opt out" par khud lagta
//    hai) — is tag wali chats ka alert aur push band rehta hai, jab tak koi tag na utare.
const ALERT_CLOSE_REASONS = { affirmation: 'Affirmation', irrelevant: 'Irrelevant', unsubscribe: 'Unsubscribed' }
app.post('/api/chat-alerts/:id/close', authRequired, (req, res) => {
  const reason = String(req.body?.reason || '').toLowerCase()
  if (!ALERT_CLOSE_REASONS[reason]) return res.status(400).json({ error: 'reason must be affirmation, irrelevant or unsubscribe' })
  const conv = findById('conversations', req.params.id)
  if (!conv) return res.status(404).json({ error: 'conversation not found' })
  if (!requireConvAccess(conv.id, req, res)) return
  const patch = { unread: 0, acked_ts: Date.now(), acked_by: agentName(req) || 'Agent', acked_emoji: null, acked_msg: null, acked_reason: reason }
  if (reason === 'unsubscribe') {
    const tags = Array.isArray(conv.tags) ? conv.tags : []
    if (!tags.includes('unsubcribe')) patch.tags = [...tags, 'unsubcribe']
  }
  const c2 = update('conversations', conv.id, patch)
  if (c2) broadcast({ type: 'conversation', conversation: c2 })
  chatWaitCache.at = 0
  res.json({ ok: true, reason, tags: c2?.tags || [] })
})

// ============================================================
// Output Vault (owner, 18 Nov 2026) — sirf SCREEN, read-only. Owner: "jin ki functionality hai
// woh rakho, jis ki nahi hai us ko abhi band rakho". Is liye yahan koi naya bhejne ka nizam
// nahi; har tab wahi dikhata hai jo pehle se maujood hai:
//   shipments → PrintShop shipments + ship bot ke drafts (Send / Dismiss ship bot ke apne routes)
//   payments  → PrintShop payments (sirf dekhna)
//   documents → invoices, sales orders, quotes (sirf dekhna)
//   artworks  → abhi juda nahi (khali)
// Tareekh: from/to = YYYY-MM-DD browser ke din ke hisaab se (tz = getTimezoneOffset minutes).
// customer (21 Nov 2026) = CRM chat id ("fb:<id>" / "ig:<id>"); page ke upar wala customer
// picker. PrintShop customer us chat se facebook_id / instagram_id ke zariye milta hai, aur
// shipments me ship bot ka draft jis chat par likha gaya woh bhi. Sab SELECT, sab $n params.
// ============================================================
const OV_STAGE = { label: 'Pre-Transit', transit: 'In Transit', out_for_delivery: 'Out for Delivery', delivered: 'Delivered', exception: 'Exception' }
// PrintShop ka status + carrier ka tracking_status → ship bot wali stage key (shipbot.js stageOf jaisa).
function ovStageKey(status, ts) {
  const own = String(status || ''), t = String(ts || '').toUpperCase()
  if (own === 'Delivered' || t === 'DELIVERED') return 'delivered'
  if (['Exception', 'Returned', 'Cancelled'].includes(own) || t === 'FAILURE' || t === 'RETURNED') return 'exception'
  if (/out for delivery/i.test(own)) return 'out_for_delivery'
  if (t === 'TRANSIT' || own === 'In Transit') return 'transit'
  if (t === 'PRE_TRANSIT' || own === 'Label Created' || own === 'Pending') return 'label'
  return null
}
function ovTrackingUrl(carrier, number) {
  const num = String(number || '').trim()
  if (!num) return null
  const n = encodeURIComponent(num), c = String(carrier || '').toLowerCase()
  if (c.includes('usps')) return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`
  if (c.includes('ups')) return `https://www.ups.com/track?tracknum=${n}`
  if (c.includes('fedex')) return `https://www.fedex.com/fedextrack/?trknbr=${n}`
  if (c.includes('dhl')) return `https://www.dhl.com/us-en/home/tracking/tracking-express.html?tracking-id=${n}`
  return null   // carrier pata nahi → page par Track Package band
}
app.get('/api/output-vault', authRequired, requirePerm('page:output-vault'), async (req, res) => {
  const tab = String(req.query.tab || 'shipments')
  const tz = Number(req.query.tz) || 0
  const dayStart = (s) => new Date(Date.parse(`${s}T00:00:00Z`) + tz * 60e3)
  // from/to na hon (shell ka "All") = koi tareekh ki qaid nahi; har query ka LIMIT 500 phir bhi hadd hai.
  const from = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || '')) ? dayStart(req.query.from) : new Date(0)
  const to = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || '')) ? new Date(dayStart(req.query.to).getTime() + 86400e3) : new Date('9999-12-31T00:00:00Z')
  const seeAll = reqCan(req, 'cap:view_all_chats')
  const assignments = getAssignments()
  const uid = String(req.user?.id || '_')
  // Customer filter (optional). Ajeeb id ho to 400; jis chat tak pahunch nahi us ka data nahi.
  const customer = String(req.query.customer || '').trim() || null
  if (customer && !/^[\w:.@+-]{1,128}$/.test(customer)) return res.status(400).json({ error: 'bad customer id' })
  if (customer && !canAccessConv(req, customer)) return res.status(403).json({ error: 'No access to this chat' })
  const custConv = customer ? findById('conversations', customer) : null
  const custFb = customer && customer.startsWith('fb:') ? customer.slice(3) : null
  const custIg = customer && customer.startsWith('ig:') ? customer.slice(3) : null
  // PrintShop customer → CRM chat: Facebook/Instagram id (CRM ki chat id "fb:<id>" / "ig:<id>").
  const chatOf = (fb, ig) => {
    for (const id of [fb && `fb:${fb}`, ig && `ig:${ig}`]) {
      if (!id) continue
      const c = findById('conversations', id)
      if (c) return { conversation_id: c.id, channel: c.channel || (id.startsWith('ig:') ? 'Instagram' : 'Facebook') }
    }
    return { conversation_id: null, channel: null }
  }
  // Filter laga ho to har row usi chat ki hai — link bhi wahi (fb+ig dono hon to bhi).
  const linkOf = (l) => (customer ? { conversation_id: customer, channel: custConv?.channel || l.channel || (customer.startsWith('ig:') ? 'Instagram' : 'Facebook') } : l)
  // Pehra detail routes jaisa: chat se judi row → canAccessConv (cold lead + assignment), na judi → sirf supervisors.
  const mine = (cid) => (cid ? canAccessConv(req, cid) : seeAll)
  try {
    let rows = []
    if (tab === 'shipments') {
      const r = await dbQuery(`
        SELECT s.id, s.shipment_number, s.status::text AS stage, s.tracking_status, s.carrier, s.tracking_number, s.created_at, s.updated_at,
               o.order_number, o.id AS order_id, COALESCE(s.customer_name, to_jsonb(o) ->> 'customer_name') AS customer,
               po.po_number, cu.facebook_id, cu.instagram_id,
               e.id AS draft_id, e.state AS draft_state, e.mode AS draft_mode, e.text AS draft_text, e.status_key,
               e.created_at AS draft_at, e.sent_at AS draft_sent_at, e.sent_by AS draft_sent_by, ec.legacy_id AS draft_conv, hh.hist
          FROM public.shipments s
          LEFT JOIN public.orders o ON o.id = s.order_id
          LEFT JOIN public.customers cu ON cu.id = o.customer_id
          LEFT JOIN public.purchase_orders po ON po.id = s.po_id
          LEFT JOIN LATERAL (SELECT * FROM app.shipbot_events x WHERE x.shipment_id = s.id AND x.kind = 'status'
                              AND x.state IN ('pending','sent','dismissed') ORDER BY x.created_at DESC LIMIT 1) e ON true
          LEFT JOIN app.conversations ec ON ec.conversation_id = e.conversation_id
          LEFT JOIN LATERAL (SELECT json_agg(json_build_object('key', h.status_key, 'at', h.created_at, 'state', h.state) ORDER BY h.created_at) AS hist
                               FROM (SELECT status_key, created_at, state FROM app.shipbot_events y
                                      WHERE y.shipment_id = s.id AND y.kind = 'status' ORDER BY y.created_at DESC LIMIT 20) h) hh ON true
         WHERE GREATEST(s.updated_at, COALESCE(e.created_at, s.updated_at)) >= $1 AND s.created_at < $2
           AND ($3::text IS NULL OR cu.facebook_id = $4::text OR cu.instagram_id = $5::text
                OR EXISTS (SELECT 1 FROM app.shipbot_events z JOIN app.conversations zc ON zc.conversation_id = z.conversation_id
                            WHERE z.shipment_id = s.id AND zc.legacy_id = $3::text))
         ORDER BY GREATEST(s.updated_at, COALESCE(e.created_at, s.updated_at)) DESC LIMIT 500`, [from, to, customer, custFb, custIg])
      rows = r.rows.map((x) => {
        const link = linkOf(x.draft_conv ? { conversation_id: x.draft_conv, channel: findById('conversations', x.draft_conv)?.channel || 'Facebook' } : chatOf(x.facebook_id, x.instagram_id))
        const status = !x.draft_id ? 'none' : x.draft_state === 'pending' ? 'rts' : x.draft_state === 'sent' ? 'sent' : 'not_required'
        // Status Change: ship bot ki pehli darj stage → abhi ki stage. Lagataar dohrao hatao.
        const hist = (Array.isArray(x.hist) ? x.hist : []).filter((h, i, a) => h.key && (i === 0 || a[i - 1].key !== h.key))
          .map((h) => ({ key: h.key, label: OV_STAGE[h.key] || h.key, at: h.at, state: h.state }))
        const curKey = ovStageKey(x.stage, x.tracking_status) || hist[hist.length - 1]?.key || null
        const firstKey = hist[0]?.key || curKey
        return { id: x.id, customer: x.customer, stage: x.stage, stage_key: curKey, shipment_no: x.shipment_number, order_no: x.order_number,
          po_no: x.po_number || null, carrier: x.carrier, tracking: x.tracking_number, tracking_status: x.tracking_status || null,
          tracking_url: ovTrackingUrl(x.carrier, x.tracking_number), event_at: x.draft_at || x.updated_at, ...link, status,
          status_history: hist,
          status_change: curKey ? { from: OV_STAGE[firstKey] || firstKey, to: OV_STAGE[curKey] || curKey } : null,
          send_mode: x.draft_id ? (x.draft_mode === 'auto' ? 'Auto' : 'Manual') : null,
          sent_at: x.draft_sent_at || null, sent_by: x.draft_sent_by || null,
          draft: x.draft_id ? { id: x.draft_id, text: x.draft_text, state: x.draft_state, status_key: x.status_key, sent_at: x.draft_sent_at, sent_by: x.draft_sent_by } : null }
      })
    } else if (tab === 'payments') {
      // Customer ke paas FB/IG id na ho (Stripe link wale) to chat wo jis me pay link bheja gaya tha (ov-receipts.js).
      const viaLink = await paymentChatMap(dbQuery).catch(() => new Map())
      const linkPaid = customer ? [...viaLink].filter(([, c]) => c === customer).map(([id]) => id) : []
      const r = await dbQuery(`
        SELECT p.id, p.payment_number, p.amount, p.status, COALESCE(p.paid_at, p.payment_date, p.created_at) AS paid_at, p.customer_name,
               to_jsonb(p) ->> 'payment_method' AS method, i.invoice_number, cu.facebook_id, cu.instagram_id
          FROM public.payments p
          LEFT JOIN public.invoices i ON i.id = p.invoice_id
          LEFT JOIN public.customers cu ON cu.id = p.customer_id
         WHERE COALESCE(p.paid_at, p.payment_date, p.created_at) >= $1 AND COALESCE(p.paid_at, p.payment_date, p.created_at) < $2
           AND p.is_internal IS NOT TRUE AND p.merged_into_id IS NULL
           AND ($3::text IS NULL OR cu.facebook_id = $4::text OR cu.instagram_id = $5::text OR p.id::text = ANY($6::text[]))
         ORDER BY 6 DESC NULLS LAST LIMIT 500`, [from, to, customer, custFb, custIg, linkPaid])
      const payChat = (x) => {
        const l = chatOf(x.facebook_id, x.instagram_id)
        if (l.conversation_id) return l
        const c = viaLink.get(String(x.id)) && findById('conversations', viaLink.get(String(x.id)))
        return c ? { conversation_id: c.id, channel: c.channel || (String(c.id).startsWith('ig:') ? 'Instagram' : 'Facebook') } : l
      }
      rows = r.rows.map((x) => ({ id: x.id, customer: x.customer_name, payment_no: x.payment_number, amount: Number(x.amount) || 0, method: x.method,
        invoice_no: x.invoice_number, received_from: x.customer_name, pay_status: x.status, event_at: x.paid_at, ...linkOf(payChat(x)) }))
    } else if (tab === 'documents') {
      const r = await dbQuery(`
        SELECT * FROM (
          SELECT 'Invoice' AS doc_type, i.id, i.invoice_number AS doc_no, i.customer_name, i.total, i.status::text AS doc_status, i.created_at, i.customer_id
            FROM public.invoices i WHERE i.deleted_at IS NULL
          UNION ALL
          SELECT 'Sales Order', o.id, o.order_number, to_jsonb(o) ->> 'customer_name', o.total, o.status::text, o.created_at, o.customer_id FROM public.orders o WHERE o.deleted_at IS NULL
          UNION ALL
          SELECT 'Quote', q.id, q.quote_number, q.customer_name, q.total, q.status::text, q.created_at, q.customer_id FROM public.quotations q WHERE q.deleted_at IS NULL
        ) d LEFT JOIN LATERAL (SELECT facebook_id, instagram_id FROM public.customers cu WHERE cu.id = d.customer_id) c ON true
         WHERE d.created_at >= $1 AND d.created_at < $2
           AND ($3::text IS NULL OR c.facebook_id = $4::text OR c.instagram_id = $5::text)
         ORDER BY d.created_at DESC LIMIT 500`, [from, to, customer, custFb, custIg])
      rows = r.rows.map((x) => ({ id: x.id, customer: x.customer_name, doc_type: x.doc_type, doc_no: x.doc_no, total: Number(x.total) || 0,
        doc_status: x.doc_status, event_at: x.created_at, ...linkOf(chatOf(x.facebook_id, x.instagram_id)) }))
    }
    // Agent sirf apni chats ki rows dekhe (Inbox jaisa pehra); chat se na judi rows supervisors ki.
    rows = rows.filter((x) => mine(x.conversation_id))
    for (const x of rows) { const a = x.conversation_id ? asIds(assignments[String(x.conversation_id)]).map((id) => findById('users', id)?.name).filter(Boolean)[0] : null; x.agent = a || null }
    res.json({ tab, rows, from: from.toISOString(), to: to.toISOString(), customer })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// ── Push ki chabi / device jodna / hatana / aazmana ──
app.get('/api/push/key', authRequired, async (req, res) => {
  res.json({ enabled: pushReady(), key: pushPublicKey(), devices: pushReady() ? await pushDevices(req.user.id).catch(() => 0) : 0 })
})
app.post('/api/push/subscribe', authRequired, async (req, res) => {
  try {
    if (!pushReady()) return res.status(503).json({ error: 'Phone notifications are not set up on the server yet' })
    await pushSubscribe(req.user.id, req.body?.subscription, req.headers['user-agent'])
    res.json({ ok: true })
  } catch (e) { res.status(e.status || 500).json({ error: e.message }) }
})
app.post('/api/push/unsubscribe', authRequired, async (req, res) => {
  try { await pushUnsubscribe(req.user.id, req.body?.endpoint); res.json({ ok: true }) }
  catch (e) { res.status(500).json({ error: e.message }) }
})
app.post('/api/push/test', authRequired, async (req, res) => {
  const uid = String(req.user.id)
  const sent = await sendPush((u) => (u === uid ? { title: 'Decoinks CRM', body: 'Notifications are working on this device ✅', tag: 'crm-test', url: '/dashboard' } : null)).catch(() => 0)
  res.json({ sent })
})

app.get('/api/inbox', authRequired, async (req, res) => {
  if (!reqCan(req, 'page:inbox')) return res.status(403).json({ error: 'Not allowed — missing permission: page:inbox' })
  const q = String(req.query.q || '').trim().toLowerCase()
  const limit = Math.min(Math.max(Number(req.query.limit) || 500, 1), 6000)
  const LIST = ['id','name','company','phone','channel','channel_bg','avatar','avatar_bg','avatar_url','initials',
    'list_preview','list_time','last_ts','last_dir','last_out_ts','last_in_ts','first_ts','unread','tags',
    'status','status_bg','status_icon','assigned_to','bookmarked','created_at','meta_recipient_id','customer_id','lead_id','stage','ad_referral','ad_referral_dismissed','from_ad','from_ad_at','acked_ts','meta_blocked']
  const cts = (c) => Number(c.last_ts) || (c.created_at ? Date.parse(c.created_at) : 0) || 0
  let convs = getAll('conversations')
  // Sirf assigned chats — jinke paas cap:view_all_chats nahi (sales agent), unhe apni hi dikhein.
  const seeAll = reqCan(req, 'cap:view_all_chats')
  const assignments = getAssignments()
  if (!seeAll) { const uid = String(req.user?.id || '_'); convs = convs.filter((c) => asIds(assignments[String(c.id)]).includes(uid)) }
  // Cold lead — fehrist me jo nahi, use ye chat list me milti hi nahi.
  if (!canSeeCold(req)) convs = convs.filter((c) => !isColdConv(c))
  // `convs` yahan tak access-filtered hai (agent: sirf assigned). Ab search se narrow karo.
  const accessible = convs
  // Customer Panel ki chips ab Inbox ki har row par (owner, 14 Nov 2026): stage + lead
  // temperature. Priority aur "kitni der se intezar" browser khud nikalta hai (last_in_ts /
  // last_out_ts se) — warna har second badalne wali ginti `sig` ko tod deti aur poori list
  // har 5 second dobara utarti.
  const panelMap = await panelLeads()
  const byField = (c) => `${c.name || ''} ${c.company || ''} ${c.phone || ''} ${c.list_preview || ''}`.toLowerCase().includes(q)
  const hits = q.length >= 2 ? searchMessages(q) : null
  let filtered
  if (!q) filtered = accessible.slice().sort((a, b) => cts(b) - cts(a))
  else {
    const named = accessible.filter(byField).sort((a, b) => cts(b) - cts(a))
    const inMsgs = hits ? accessible.filter((c) => !byField(c) && hits.has(String(c.id)))
      .sort((a, b) => hits.get(String(b.id)).ts - hits.get(String(a.id)).ts) : []
    filtered = [...named, ...inMsgs]
  }
  const total = filtered.length
  const toLight = (c) => { const o = {}; for (const f of LIST) if (c[f] !== undefined) o[f] = c[f]; o.assigned_user_ids = asIds(assignments[String(c.id)]); { const L = panelMap.get(String(c.id)); const t = Array.isArray(c.tags) ? c.tags : []; o.p_stage = panelStage(c, L); o.p_temp = t.includes('hot-lead') ? 'hot' : t.includes('cold-lead') ? 'cold' : (L?.temp || null) } if (hits?.has(String(c.id))) o.search_hit = hits.get(String(c.id)); return o }
  const light = filtered.slice(0, limit).map(toLight)
  // Leads se khuli chat (`?conv=`) ko HAMESHA list me rakho — chahe search-scope me na aaye
  // (warna deep-link par header/naam gayab ho jata). Access already `accessible` se guaranteed.
  const pin = String(req.query.conv || '')
  if (pin && !light.some((c) => String(c.id) === pin)) {
    const pc = accessible.find((c) => String(c.id) === pin)
    if (pc) light.unshift(toLight(pc))
  }

  // List badli na ho to dobara mat bhejo.
  //
  // Ye list har 5 second chalti hai, har agent ke liye, aur 2,554 chats par 1.8 MB
  // banti hai. Zyadatar baar us me kuch badla hi nahi hota — phir bhi har baar
  // poori utarti thi, browser me parse hoti thi, aur 2,554 rows dobara render hote
  // the. Ek connection usi me laga rehta tha aur CPU bhi wahin jata tha.
  //
  // Ab client apni pichhli nishani bhejta hai. Wahi ho to jawab do line ka hai.
  // Banane ka kaam (~47 ms) phir bhi hota hai — badla kya hai ye jaane bina bataya
  // nahi ja sakta — magar tarne wali cheez transfer aur render hai, wahi bachti hai.
  const payload = { conversations: light, total, returned: light.length, q: q || null, scoped: !seeAll }
  const sig = createHash('sha1').update(JSON.stringify(payload)).digest('hex').slice(0, 16)
  if (req.query.sig && req.query.sig === sig) return res.json({ unchanged: true, sig, total })
  res.json({ ...payload, sig })
})

// ============================================================
// Customer Panel (owner's mockup, 14 Nov 2026) — har customer ek row: kis stage par hai,
// kitna garam hai, aur kitni der se jawab ka intezar kar raha hai.
//
// Stage likha hua nahi, NIKALA jata hai: app.leads.lead_stage 4,338 me se 4,338 par
// "New Lead" hai (kabhi badla hi nahi), isliye us par bharosa nahi. Asal nishan do hain —
// Printshop me kya bana (quote / invoice / order, lead.extra me) aur agent ke tags
// (mock-ups-req, payment-followup, converted ...). Jo sab se aage ka ho wahi stage.
// Priority column jaan bujh kar nahi: 4,364 me se 4,352 "Medium" — sirf default.
// ============================================================
let panelLeadCache = { at: 0, map: new Map() }
async function panelLeads() {
  if (Date.now() - panelLeadCache.at < 60000) return panelLeadCache.map
  const map = new Map()
  try {
    const { rows } = await dbQuery(
      `SELECT legacy_id, conversation_id::text AS cid, lower(nullif(btrim(temperature), '')) AS temp,
              extra->>'printshop_quotation_id' AS q, extra->>'printshop_invoice_id' AS inv, extra->>'printshop_order_id' AS ord
         FROM app.leads
        WHERE nullif(btrim(temperature), '') IS NOT NULL
           OR extra ?| array['printshop_quotation_id', 'printshop_invoice_id', 'printshop_order_id']`)
    for (const r of rows) {
      const v = { temp: ['hot', 'warm', 'cold'].includes(r.temp) ? r.temp : null, q: !!r.q, inv: !!r.inv, ord: !!r.ord }
      if (r.legacy_id) map.set(String(r.legacy_id), v)
      if (r.cid) map.set(String(r.cid), v)
    }
  } catch (e) { console.warn('[customer-panel] leads:', e.message) }
  panelLeadCache = { at: Date.now(), map }
  return map
}
const PANEL_STAGES = ['New', 'Contacted', 'Follow-up', 'Mockup', 'Quotation', 'Payment', 'Paid', 'Production']
function panelStage(c, lead) {
  const t = new Set(Array.isArray(c.tags) ? c.tags : [])
  if (lead?.ord) return 'Production'
  if (t.has('converted')) return 'Paid'                     // payment aayi (payment-convert yahi tag lagata hai)
  if (lead?.inv || t.has('payment-followup')) return 'Payment'
  if (lead?.q) return 'Quotation'
  if (t.has('mock-ups-req') || t.has('mockups-sent') || t.has('artwork-needed')) return 'Mockup'
  if (t.has('followup-needed') || t.has('followup-sent') || t.has('will-order-soon')) return 'Follow-up'
  if (Number(c.last_out_ts) > 0 || t.has('initiation-sent')) return 'Contacted'
  return 'New'
}
const PANEL_CLOSED = ['converted', 'spam', 'unsubcribe', 'blocked']

app.get('/api/customer-panel', authRequired, requirePerm('page:customer-panel'), async (req, res) => {
  const now = Date.now()
  const qs = req.query
  // Wahi pehra jo /api/inbox ka: agent sirf apni assigned chats, cold lead sirf fehrist walon ko.
  let convs = getAll('conversations')
  const seeAll = reqCan(req, 'cap:view_all_chats')
  const assignments = getAssignments()
  if (!seeAll) { const uid = String(req.user?.id || '_'); convs = convs.filter((c) => asIds(assignments[String(c.id)]).includes(uid)) }
  if (!canSeeCold(req)) convs = convs.filter((c) => !isColdConv(c))

  const leads = await panelLeads()
  const userName = new Map(getAll('users').map((u) => [String(u.id), u.name || u.email || 'Agent']))
  const since = Number(qs.since) || 0, until = Number(qs.until) || 0
  const status = ['active', 'closed', 'all'].includes(qs.status) ? qs.status : 'active'
  const q = String(qs.q || '').trim().toLowerCase()
  const tagSet = new Set(String(qs.tags || '').split(',').filter(Boolean))
  const stageSet = new Set(String(qs.stage || '').split(',').filter(Boolean))
  const tempSet = new Set(String(qs.temp || '').split(',').filter(Boolean))
  const channelSet = new Set(String(qs.channel || '').split(',').filter(Boolean))
  const waitingOnly = qs.waiting === '1'

  const base = []
  for (const c of convs) {
    const last = Number(c.last_ts) || (c.created_at ? Date.parse(c.created_at) : 0) || 0
    if (since && last < since) continue
    if (until && last > until) continue
    const tags = Array.isArray(c.tags) ? c.tags : []
    const closed = tags.some((t) => PANEL_CLOSED.includes(t))
    if (status === 'active' && closed) continue
    if (status === 'closed' && !closed) continue
    if (q && !`${c.name || ''} ${c.company || ''} ${c.phone || ''}`.toLowerCase().includes(q)) continue
    const lead = leads.get(String(c.id))
    const inTs = Number(c.last_in_ts) || 0, outTs = Number(c.last_out_ts) || 0
    const temp = tags.includes('hot-lead') ? 'hot' : tags.includes('cold-lead') ? 'cold' : (lead?.temp || null)
    base.push({
      id: c.id, name: c.name || 'Unknown', avatar_url: c.avatar_url || c.profile_pic || null, initials: c.initials || null, avatar_bg: c.avatar_bg || null,
      channel: c.channel || null, tags, stage: panelStage(c, lead), temperature: temp,
      waiting_sec: inTs && inTs > outTs ? Math.max(0, Math.round((now - inTs) / 1000)) : null,
      last_ts: last, last_preview: String(c.list_preview || '').slice(0, 140), last_dir: c.last_dir || null,
      assigned: asIds(assignments[String(c.id)]).map((id) => userName.get(id)).filter(Boolean),
      unread: Number(c.unread) || 0,
    })
  }
  // Har chhanni ki ginti baaqi chhanniyon ke saath — dropdown me "Mockup (34)" sach bataye.
  const pass = (r, skip) => (skip === 'stage' || !stageSet.size || stageSet.has(r.stage))
    && (skip === 'temp' || !tempSet.size || tempSet.has(r.temperature || 'none'))
    && (skip === 'channel' || !channelSet.size || channelSet.has(r.channel))
    && (skip === 'tags' || !tagSet.size || r.tags.some((t) => tagSet.has(t)))
    && (skip === 'waiting' || !waitingOnly || r.waiting_sec != null)
  const count = (key, skip) => { const m = {}; for (const r of base) if (pass(r, skip)) { const k = r[key] ?? 'none'; m[k] = (m[k] || 0) + 1 } return m }
  const facets = {
    stage: count('stage', 'stage'), temperature: count('temperature', 'temp'), channel: count('channel', 'channel'),
    tags: (() => { const m = {}; for (const r of base) if (pass(r, 'tags')) for (const t of r.tags) m[t] = (m[t] || 0) + 1; return m })(),
    waiting: base.filter((r) => pass(r, 'waiting') && r.waiting_sec != null).length,
  }
  let rows = base.filter((r) => pass(r))
  const sort = String(qs.sort || 'latest')
  if (sort === 'waiting') rows.sort((a, b) => (b.waiting_sec ?? -1) - (a.waiting_sec ?? -1) || b.last_ts - a.last_ts)
  else if (sort === 'oldest') rows.sort((a, b) => a.last_ts - b.last_ts)
  else if (sort === 'name') rows.sort((a, b) => a.name.localeCompare(b.name))
  else rows.sort((a, b) => b.last_ts - a.last_ts)
  const limit = Math.min(100, Math.max(5, Number(qs.limit) || 10))
  const pages = Math.max(1, Math.ceil(rows.length / limit))
  const page = Math.min(pages, Math.max(1, Number(qs.page) || 1))
  res.json({
    rows: rows.slice((page - 1) * limit, page * limit), total: rows.length, page, pages, limit,
    facets, stages: PANEL_STAGES, flags: getFlags(), canAssign: reqCan(req, 'cap:assign_chats'),
  })
})

// Inbox summary counts — spam / done / followup / unread etc. (ek call). Agent ke liye
// sirf uski assigned chats par (scoped); admin/manager ke liye poora inbox.
//   done     = 'converted' tag
//   spam     = 'spam' tag
//   followup = pending reply (customer ne last bheja, humne abhi reply nahi kiya)
//   unread   = unread > 0
app.get('/api/inbox/stats', authRequired, (req, res) => {
  if (!reqCan(req, 'page:inbox')) return res.status(403).json({ error: 'Not allowed — missing permission: page:inbox' })
  const seeAll = reqCan(req, 'cap:view_all_chats')
  const assignments = getAssignments()
  const uid = String(req.user?.id || '_')
  let convs = getAll('conversations')
  if (!seeAll) convs = convs.filter((c) => asIds(assignments[String(c.id)]).includes(uid))
  // Cold lead ginti me bhi nahi — /api/inbox inhe list se hata deta hai, aur
  // agar ginti me reh jayein to woh khud khabar de deti hai ke koi chhupi hui
  // chat maujood hai. Isi wajah se list 4568 aur ginti 4575 kehti thi.
  if (!canSeeCold(req)) convs = convs.filter((c) => !isColdConv(c))
  const n = (v) => Number(v) || 0
  const tagsOf = (c) => Array.isArray(c.tags) ? c.tags : []
  let unread = 0, spam = 0, done = 0, followup = 0, unassigned = 0, bookmarked = 0, convertedUnread = 0
  const byTag = {}, byChannelUnread = {}
  for (const c of convs) {
    if (n(c.unread) > 0) unread++
    // Sidebar ke channel (Messenger, Instagram …) — Inbox ki tarah CRM 360 wali chats ginti me nahi.
    if (n(c.unread) > 0 && !tagsOf(c).includes('converted') && c.channel) byChannelUnread[c.channel] = (byChannelUnread[c.channel] || 0) + 1
    const tg = tagsOf(c)
    if (tg.includes('spam')) spam++
    if (tg.includes('converted')) done++
    if (tg.includes('converted') && n(c.unread) > 0) convertedUnread++   // CRM 360 badge
    if (n(c.last_in_ts) > n(c.last_out_ts)) followup++        // customer ka last message unanswered
    if (!c.assigned_to && !asIds(assignments[String(c.id)]).length) unassigned++
    if (c.bookmarked) bookmarked++
    for (const t of tg) byTag[t] = (byTag[t] || 0) + 1
  }
  res.json({ total: convs.length, unread, spam, done, followup, unassigned, bookmarked, convertedUnread, byTag, byChannelUnread, scoped: !seeAll })
})

// Admin: kis conversation ka kaunse users ko assignment — { [cid]: userId } map.
app.get('/api/assignments', authRequired, (req, res) => res.json(getAssignments()))
// Admin: ek conversation ko sales agent ko assign/unassign karo. userId null/'' = unassign.
app.post('/api/conversations/:id/assign', authRequired, requirePerm('cap:assign_chats'), async (req, res) => {
  const cid = String(req.params.id)
  const body = req.body || {}
  // Accept full set { userIds: [...] } (multi-select) YA legacy single { userId } (null = unassign)
  let ids
  if (Array.isArray(body.userIds)) ids = body.userIds
  else if ('userId' in body) ids = (body.userId == null || body.userId === '') ? [] : [body.userId]
  else return res.status(400).json({ error: 'userIds or userId required' })
  const valid = new Set(getAll('users').map((u) => String(u.id)))
  ids = [...new Set(ids.map(String))].filter((x) => valid.has(x))    // dedupe + sirf real users
  const map = { ...getAssignments() }
  if (ids.length) map[cid] = ids; else delete map[cid]
  setSetting('chat_assignments', map)
  await flush()
  res.json({ ok: true, conversation_id: cid, userIds: map[cid] || [] })
})

// ============================================================
// Customer FLAGS — user-defined labels (koi bhi naam + rang), customer par lagte hain.
// Definitions settings mein (koi nayi table nahi — DB role app schema mein CREATE nahi kar sakta).
// Kis customer par kaunse flag lage — wo customer ke apne doc mein `flags: [id,...]` array hai
// (PATCH /api/customers/:id se save hota hai, isliye alag assign endpoint ki zaroorat nahi).
// ============================================================
const slug = (s) => String(s || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
const getFlags = () => getSetting('customer_flags') || []

app.get('/api/flags', authRequired, (req, res) => {
  ensureColdFlag()
  // Jis ko ijazat nahi, use Cold Lead ki ta'reef bhi nahi jati — na chip ke
  // menu me, na Manage Flags me, na tag se chhanne wale dropdown me. Us ke
  // liye ye tag hai hi nahi.
  const flags = getFlags()
  res.json(canSeeCold(req) ? flags : flags.filter((f) => f.id !== COLD_FLAG))
})

// Kaun cold leads dekh sakta hai. Fehrist sirf wahi badal sakte hain jo khud
// us me hain — yani ye haq sirf andar se aage barhta hai, bahar se nahi.
app.get('/api/cold-lead-viewers', authRequired, (req, res) => {
  const ids = getColdViewers()
  res.json({ ids, me: canSeeCold(req) })
})
app.put('/api/cold-lead-viewers', authRequired, async (req, res) => {
  if (!canSeeCold(req)) return res.status(403).json({ error: 'Not allowed' })
  const want = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : []
  const valid = new Set(getAll('users').map((u) => String(u.id)))
  let ids = [...new Set(want)].filter((id) => valid.has(id))
  // Khud ko nikalna mana — warna aakhri shakhs nikal kar fehrist khali kar
  // sakta hai aur phir koi bhi use dobara nahi bana sakta.
  if (!ids.includes(String(req.user.id))) ids = [String(req.user.id), ...ids]
  setSetting('cold_lead_viewers', ids)
  await flush()
  res.json({ ids, me: true })
})

app.post('/api/flags', authRequired, (req, res) => {
  const name = String(req.body?.name || '').trim()
  const color = String(req.body?.color || 'slate').trim()
  if (!name) return res.status(400).json({ error: 'name required' })
  const flags = getFlags()
  let id = slug(name) || `flag-${flags.length + 1}`
  if (flags.some((f) => f.id === id)) id = `${id}-${Date.now().toString(36).slice(-4)}`  // naam takraye to unique
  const flag = { id, name, color, created_at: new Date().toISOString() }
  setSetting('customer_flags', [...flags, flag])
  res.status(201).json(flag)
})

app.patch('/api/flags/:id', authRequired, (req, res) => {
  const flags = getFlags()
  const i = flags.findIndex((f) => f.id === req.params.id)
  if (i < 0) return res.status(404).json({ error: 'flag not found' })
  if (req.body?.name != null) flags[i].name = String(req.body.name).trim() || flags[i].name
  if (req.body?.color != null) flags[i].color = String(req.body.color).trim() || flags[i].color
  setSetting('customer_flags', flags)
  res.json(flags[i])
})

app.delete('/api/flags/:id', authRequired, (req, res) => {
  // Cold Lead sirf naam ka tag nahi — us ke saath chhupane ka amal juda hai.
  if (req.params.id === COLD_FLAG) return res.status(400).json({ error: 'Cold Lead cannot be deleted' })
  const flags = getFlags()
  if (!flags.some((f) => f.id === req.params.id)) return res.status(404).json({ error: 'flag not found' })
  setSetting('customer_flags', flags.filter((f) => f.id !== req.params.id))
  // har customer se ye flag hata do taaki koi orphan id na bache
  let cleaned = 0
  for (const c of getAll('customers')) {
    if (Array.isArray(c.flags) && c.flags.includes(req.params.id)) {
      update('customers', c.id, { flags: c.flags.filter((x) => x !== req.params.id) }); cleaned++
    }
  }
  res.json({ ok: true, removed_from_customers: cleaned })
})

// ============================================================
// Messages nested under a conversation
// ============================================================
// Ek chat ke messages — TUKDON me.
//
// Pehle yahan koi had thi hi nahi: poori chat ek saath jaati thi. Jaysin Julios ki
// chat 1,664 messages ki hai (~1.7 MB), aur panel har 2 second me use dobara maangta
// tha — browser ka CPU usi me lag jaata tha aur cursor tak atak jaata tha.
//
//   ?limit=40            -> sabse NAYE 40 (purane se naye ki tarteeb me)
//   ?before=<ts>&limit=40 -> us se purane 40 (upar scroll karne par)
//   ?after=<ts>           -> us ke baad wale (poll — aam taur par khaali)
//
// Jawab hamesha ek saada array hai, jaisa pehle tha.
app.get('/api/conversations/:id/messages', authRequired, (req, res) => {
  if (!requireConvAccess(req.params.id, req, res)) return
  const all = getAll('messages')
    .filter((m) => m.conversation_id === req.params.id)
    .sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0))

  const after = req.query.after !== undefined ? Number(req.query.after) : null
  if (after !== null && Number.isFinite(after)) {
    return res.json(all.filter((m) => (Number(m.ts) || 0) > after))
  }

  const limit = Math.min(Math.max(Number(req.query.limit) || 40, 1), 500)
  const before = req.query.before !== undefined ? Number(req.query.before) : null
  // Search ke nateeje par chat khuli: us message se (5 pehle ke saath) ab tak jo khula hai
  // wahan tak sab — beech me khaali jagah na rahe. 1500 par rok.
  const from = req.query.from !== undefined ? Number(req.query.from) : null
  if (from !== null && Number.isFinite(from) && before !== null && Number.isFinite(before)) {
    let i = all.findIndex((m) => (Number(m.ts) || 0) >= from)
    if (i < 0) i = all.length
    return res.json(all.slice(Math.max(0, i - 5)).filter((m) => (Number(m.ts) || 0) < before).slice(0, 1500))
  }
  const pool = (before !== null && Number.isFinite(before))
    ? all.filter((m) => (Number(m.ts) || 0) < before)
    : all
  res.json(pool.slice(-limit))
})

// Ek chat ke andar dhoondo (owner, 14 Nov 2026 — "WhatsApp jaisa"): us customer ke SAARE
// messages me, sirf screen par khule hisse me nahi. Naye se purane; chat wahi message khol
// kar chamka deti hai (?from=&before= wala raasta jo inbox search ke liye bana tha).
app.get('/api/conversations/:id/messages/search', authRequired, (req, res) => {
  if (!requireConvAccess(req.params.id, req, res)) return
  const q = String(req.query.q || '').trim().toLowerCase()
  if (q.length < 2) return res.json({ hits: [], total: 0 })
  const hits = []
  for (const m of getAll('messages')) {
    if (m.conversation_id !== req.params.id || m.dir === 'sys' || m.dir === 'note') continue
    const t = msgText(m)
    if (!t || t.length < q.length || !t.toLowerCase().includes(q)) continue
    hits.push({ id: m.id, ts: Number(m.ts) || 0, dir: m.dir || null, snippet: snippetAround(t, q) })
  }
  hits.sort((a, b) => b.ts - a.ts)
  res.json({ hits: hits.slice(0, 500), total: hits.length })
})

// Export a whole conversation (text + images + timeline) as a REAL Word .docx.
// Built with the `docx` library so images embed natively (data:/MHTML don't render
// reliably in Word). Dynamic import: if the lib isn't installed, only this route
// fails (clear 500) — the backend still boots.
app.get('/api/conversations/:id/export.doc', authImg, async (req, res) => {
  if (!requireConvAccess(req.params.id, req, res)) return
  const conv = findById('conversations', req.params.id)
  if (!conv) return res.status(404).json({ error: 'conversation not found' })

  let D, sizeOf
  try {
    D = await import('docx')
    const isMod = await import('image-size')
    sizeOf = isMod.default || isMod.imageSize || isMod
  } catch (e) {
    return res.status(500).json({ error: 'DOCX generator not installed on server (docx / image-size).' })
  }
  const { Document, Packer, Paragraph, TextRun, ImageRun, AlignmentType, HeadingLevel } = D

  const msgs = getAll('messages')
    .filter((m) => m.conversation_id === req.params.id)
    .sort((a, b) => (a.ts || 0) - (b.ts || 0))
  const custName = conv.name || 'Customer'
  const channel = conv.channel || (String(conv.id).startsWith('ig:') ? 'Instagram' : 'Facebook')
  const fmtTs = (m) => {
    const d = m.ts ? new Date(Number(m.ts)) : null
    return d ? d.toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : (m.time || '')
  }
  const RASTER = new Set(['jpg', 'jpeg', 'png', 'gif', 'bmp'])   // types Word embeds

  const children = [
    new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(custName)] }),
    new Paragraph({ spacing: { after: 160 }, children: [new TextRun({ text: `${channel} · ${msgs.length} messages · exported ${new Date().toLocaleString('en-GB')}`, color: '888888', size: 18 })] }),
  ]

  let lastDay = ''
  for (const m of msgs) {
    const isIn = m.dir === 'in'
    const who = isIn ? custName : (m.agent || 'Agent')
    const ts = fmtTs(m)
    const align = isIn ? AlignmentType.LEFT : AlignmentType.RIGHT
    const day = (ts.split(',')[0] || '').trim()
    if (day && day !== lastDay) {
      children.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 200, after: 60 }, children: [new TextRun({ text: `— ${day} —`, color: '9aa0a6', size: 16 })] }))
      lastDay = day
    }
    children.push(new Paragraph({ alignment: align, spacing: { before: 140 }, children: [new TextRun({ text: `${who} · ${ts}`, bold: true, size: 15, color: '5b6470' })] }))
    if (m.text) {
      const lines = String(m.text).split('\n')
      children.push(new Paragraph({ alignment: align, children: lines.map((ln, i) => new TextRun({ text: ln, break: i > 0 ? 1 : 0, size: 22 })) }))
    }
    for (const a of (m.attachments || [])) {
      if (a?.type === 'image' && a.name) {
        try {
          const f = await getArtworkFileByName(a.name)
          if (f?.image_data) {
            let ext = String(f.file_type || 'jpg').toLowerCase()
            if (ext === 'jpeg') ext = 'jpg'
            const buf = Buffer.from(f.image_data)
            if (RASTER.has(ext)) {
              let w = 340, h = 255
              try { const dim = sizeOf(buf); if (dim && dim.width) { w = Math.min(340, dim.width); h = Math.round(dim.height * (w / dim.width)) } } catch { /* default size */ }
              children.push(new Paragraph({ alignment: align, spacing: { before: 40, after: 40 }, children: [new ImageRun({ data: buf, transformation: { width: w, height: h } })] }))
            } else {
              children.push(new Paragraph({ alignment: align, children: [new TextRun({ text: `[image: ${ext} — open in CRM]`, italics: true, color: '888888', size: 16 })] }))
            }
          } else {
            children.push(new Paragraph({ alignment: align, children: [new TextRun({ text: '[image unavailable]', italics: true, color: 'b00000', size: 16 })] }))
          }
        } catch { /* skip broken image */ }
      } else if (a?.type === 'file') {
        children.push(new Paragraph({ alignment: align, children: [new TextRun({ text: `📎 ${a.name || 'file'}`, color: '555555', size: 18 })] }))
      }
    }
  }

  const doc = new Document({ sections: [{ properties: {}, children }] })
  const buffer = await Packer.toBuffer(doc)
  const safeName = (custName.replace(/[^\w\- ]/g, '').trim().replace(/\s+/g, '_') || 'chat')
  res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
  res.set('Content-Disposition', `attachment; filename="${safeName}_chat.docx"`)
  res.send(buffer)
})

app.post('/api/conversations/:id/messages', authRequired, (req, res) => {
  if (!requireConvAccess(req.params.id, req, res)) return
  const { dir, text, time, category } = req.body || {}
  if (!dir || !text) return res.status(400).json({ error: 'dir and text required' })
  const msg = saveMessage({
    conversation_id: req.params.id,
    dir,
    text,
    ...(category ? { category } : {}),   // note category (internal/call/meeting/followup)
    time: time || new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
    agent: agentName(req),             // who sent this reply / note
  })
  broadcast({ type: 'message', conversationId: req.params.id, message: msg })
  res.status(201).json(msg)
})

// ============================================================
// AI Mapping — Message Investigation & Assignment
// Reads/writes the app.* AI extension tables (annotations, signals, state,
// qualification, training_feedback, batches). messages/conversations are frozen.
// ============================================================

// Top-bar + sidebar progress stats
app.get('/api/ai-mapping/stats', authRequired, requirePerm('page:ai-mapping'), async (req, res) => {
  try {
    const q = await dbQuery(`
      SELECT
        (SELECT count(*) FROM app.messages)                                                   AS total_messages,
        (SELECT count(*) FROM app.message_ai_annotations)                                      AS mapped,
        (SELECT count(*) FROM app.message_training_feedback WHERE validation_status='correct') AS approved,
        (SELECT count(*) FROM app.message_training_feedback)                                   AS reviewed_total,
        (SELECT count(*) FROM app.message_training_feedback WHERE reviewed_at::date=current_date) AS reviewed_today`)
    const r = q.rows[0] || {}
    const rev = +r.reviewed_total || 0, appr = +r.approved || 0
    res.json({
      total_messages: +r.total_messages || 0, mapped: +r.mapped || 0, approved: appr,
      reviewed_total: rev, reviewed_today: +r.reviewed_today || 0,
      accuracy: rev ? Math.round((appr / rev) * 1000) / 10 : null,
    })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Message navigator list (with AI intent + review status)
app.get('/api/ai-mapping/messages', authRequired, requirePerm('page:ai-mapping'), async (req, res) => {
  try {
    const status = String(req.query.status || 'all').toLowerCase()
    const search = String(req.query.q || '').trim()
    const customer = String(req.query.customer || '').trim()   // filter by customer_id
    const order = String(req.query.order || '').trim()         // filter by tagged order_no
    const sort = String(req.query.sort || 'oldest').toLowerCase() === 'newest' ? 'DESC' : 'ASC'
    // when a single customer is selected we can safely return their FULL history in one page
    const maxLimit = customer ? 5000 : 100
    const limit = Math.min(maxLimit, Math.max(1, +req.query.limit || 30))
    const offset = Math.max(0, +req.query.offset || 0)
    // shared filters (customer/order) — applied to BOTH the list and the tab-counts so they stay in sync
    const baseParams = []
    let base = `m.body IS NOT NULL AND m.body <> ''`
    if (customer) { baseParams.push(customer); base += ` AND c.customer_id = $${baseParams.length}` }
    if (order) { baseParams.push(order); base += ` AND a.order_no = $${baseParams.length}` }
    // list-only filters (search + status) layered on top
    const params = [...baseParams]
    let where = base
    if (search) { params.push('%' + search + '%'); where += ` AND m.body ILIKE $${params.length}` }
    // review status: reviewed (final feedback) / needs_review (annotation, no final) / pending (no annotation)
    if (status === 'in review' || status === 'needs_review' || status === 'review')
      where += ` AND a.annotation_id IS NOT NULL AND f.feedback_id IS NULL`
    else if (status === 'completed' || status === 'reviewed')
      where += ` AND f.feedback_id IS NOT NULL`
    else if (status === 'pending')
      where += ` AND a.annotation_id IS NULL`
    const rows = (await dbQuery(`
      SELECT m.message_id, m.conversation_id, m.direction, m.body, m.sender_type,
             COALESCE(m.sent_at, m.created_at) AS ts,
             a.primary_intent, a.ai_confidence, a.order_no, (a.suggested_reply IS NOT NULL) AS has_suggestion,
             a.human_edits->'best_reply'->>'choice' AS best_choice,
             CASE WHEN f.feedback_id IS NOT NULL THEN 'reviewed'
                  WHEN a.annotation_id IS NOT NULL THEN 'needs_review'
                  ELSE 'pending' END AS review_status,
             COALESCE(NULLIF(c.extra->>'name',''), NULLIF(initcap(c.channel),'')||' user') AS customer_name
        FROM app.messages m
        LEFT JOIN LATERAL (SELECT * FROM app.message_ai_annotations x WHERE x.message_id=m.message_id ORDER BY x.updated_at DESC LIMIT 1) a ON true
        LEFT JOIN LATERAL (SELECT * FROM app.message_training_feedback y WHERE y.message_id=m.message_id ORDER BY y.created_at DESC LIMIT 1) f ON true
        LEFT JOIN app.conversations c ON c.conversation_id=m.conversation_id
       WHERE ${where}
       ORDER BY ts ${sort}
       LIMIT ${limit} OFFSET ${offset}`, params)).rows
    // counts for the tabs (respect the customer/order filter)
    const counts = (await dbQuery(`
      SELECT count(*) AS all,
        count(*) FILTER (WHERE a.annotation_id IS NOT NULL AND f.feedback_id IS NULL) AS in_review,
        count(*) FILTER (WHERE f.feedback_id IS NOT NULL) AS completed
      FROM app.messages m
      LEFT JOIN LATERAL (SELECT annotation_id, order_no FROM app.message_ai_annotations x WHERE x.message_id=m.message_id ORDER BY x.updated_at DESC LIMIT 1) a ON true
      LEFT JOIN LATERAL (SELECT feedback_id FROM app.message_training_feedback y WHERE y.message_id=m.message_id LIMIT 1) f ON true
      LEFT JOIN app.conversations c ON c.conversation_id=m.conversation_id
      WHERE ${base}`, baseParams)).rows[0]
    res.json({ messages: rows, counts, limit, offset })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Customers that have messages (for the customer selector) — id, name, message count
app.get('/api/ai-mapping/customers', authRequired, requirePerm('page:ai-mapping'), async (req, res) => {
  try {
    const search = String(req.query.q || '').trim()
    const params = []
    let extra = ''
    if (search) { params.push('%' + search + '%'); extra = ` AND (cu.extra->>'name' ILIKE $1 OR c.extra->>'name' ILIKE $1)` }
    const rows = (await dbQuery(`
      SELECT c.customer_id,
             COALESCE(NULLIF(max(cu.extra->>'name'),''), NULLIF(max(c.extra->>'name'),''), 'Customer') AS name,
             count(m.message_id) AS msg_count
        FROM app.messages m
        JOIN app.conversations c ON c.conversation_id = m.conversation_id
        LEFT JOIN app.customers cu ON cu.customer_id = c.customer_id
       WHERE m.body IS NOT NULL AND m.body <> '' AND c.customer_id IS NOT NULL${extra}
       GROUP BY c.customer_id
       ORDER BY count(m.message_id) DESC
       LIMIT 1000`, params)).rows
    res.json({ customers: rows })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Orders for a customer (for the Order No dropdown)
app.get('/api/ai-mapping/orders', authRequired, requirePerm('page:ai-mapping'), async (req, res) => {
  try {
    const customer = String(req.query.customer || '').trim()
    if (!customer) return res.json({ orders: [] })
    const rows = (await dbQuery(`
      SELECT order_id, order_number, order_status, total_amount, created_at
        FROM app.orders WHERE customer_id = $1
       ORDER BY created_at DESC NULLS LAST LIMIT 200`, [customer])).rows
    res.json({ orders: rows })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// One message: full detail + AI annotation + related signals/state/qualification + conversation context
app.get('/api/ai-mapping/message/:id', authRequired, requirePerm('page:ai-mapping'), async (req, res) => {
  try {
    const id = req.params.id
    const m = (await dbQuery(`SELECT m.*, COALESCE(m.sent_at,m.created_at) AS ts, COALESCE(NULLIF(c.extra->>'name',''), NULLIF(initcap(c.channel),'')||' user') AS customer_name, c.channel
                                FROM app.messages m LEFT JOIN app.conversations c ON c.conversation_id=m.conversation_id
                               WHERE m.message_id=$1`, [id])).rows[0]
    if (!m) return res.status(404).json({ error: 'message not found' })
    const ann = (await dbQuery(`SELECT * FROM app.message_ai_annotations WHERE message_id=$1 ORDER BY updated_at DESC LIMIT 1`, [id])).rows[0] || null
    const signal = (await dbQuery(`SELECT * FROM app.message_commercial_signals WHERE message_id=$1 ORDER BY created_at DESC LIMIT 1`, [id])).rows[0] || null
    const state = (await dbQuery(`SELECT * FROM app.message_state_changes WHERE message_id=$1 ORDER BY created_at DESC LIMIT 1`, [id])).rows[0] || null
    const qual = (await dbQuery(`SELECT * FROM app.message_qualification_changes WHERE message_id=$1 ORDER BY created_at DESC LIMIT 1`, [id])).rows[0] || null
    const feedback = (await dbQuery(`SELECT * FROM app.message_training_feedback WHERE message_id=$1 ORDER BY created_at DESC LIMIT 1`, [id])).rows[0] || null
    // Jawab ka muqabla: customer ka sawal (lagataar kai messages ho to sab) → AI ka jawab → agent ne asal me kya bheja.
    let reply_pair = null
    if (m.direction === 'in' || m.direction === 'out') {
      const around = (await dbQuery(`SELECT message_id, direction, body, COALESCE(sent_at, created_at) AS ts, NULLIF(extra->>'agent','') AS agent
          FROM app.messages WHERE conversation_id = $1 AND direction IN ('in','out') AND body IS NOT NULL AND body <> ''
           AND COALESCE(sent_at, created_at) BETWEEN $2::timestamptz - interval '30 days' AND $2::timestamptz + interval '30 days'
         ORDER BY COALESCE(sent_at, created_at), message_id`, [m.conversation_id, m.ts])).rows
      // Lagataar customer messages ek hi sawal hain — magar 6 ghante se bada waqfa ho to naya sawal.
      const sameRun = (x, y) => x.direction === 'in' && y.direction === 'in' && Math.abs(new Date(y.ts) - new Date(x.ts)) < 6 * 3600e3
      let i = around.findIndex((x) => x.message_id === m.message_id)
      if (i >= 0 && m.direction === 'out') { while (i >= 0 && around[i].direction !== 'in') i--; if (i >= 0) while (i > 0 && sameRun(around[i - 1], around[i])) i-- }
      else if (i >= 0) { while (i > 0 && sameRun(around[i - 1], around[i])) i-- }
      if (i >= 0 && around[i]?.direction === 'in') {
        let j = i
        while (j + 1 < around.length && sameRun(around[j], around[j + 1])) j++
        // Chuna hua message is silsile ke baad ka customer message ho (waqfe ke baad) to wahi se shuru.
        if (m.direction === 'in') { const k = around.findIndex((x) => x.message_id === m.message_id); if (k > j) { i = k; j = k; while (j + 1 < around.length && sameRun(around[j], around[j + 1])) j++ } }
        const run = around.slice(i, j + 1)
        // Meta ki apni automated lines (welcome, "replied to an ad", "Your AI agent…") agent ka jawab nahi.
        const sysLine = /replied to an ad\.?\s*$|^Your AI agent (will respond|transferred this chat)|^Hi [^!]{1,40}! Please let us know how we can help you\.?\s*$/i
        const replies = []
        for (let k = j + 1; k < around.length && around[k].direction === 'out' && replies.length < 6; k++) if (!sysLine.test(String(around[k].body).trim())) replies.push(around[k])
        // Sujhaav silsile ke aakhri (ya kisi bhi) customer message par hota hai.
        const sug = (await dbQuery(`SELECT DISTINCT ON (message_id) message_id, suggested_reply, model_version, human_edits->'best_reply' AS best_reply
            FROM app.message_ai_annotations WHERE message_id = ANY($1::uuid[]) ORDER BY message_id, updated_at DESC`, [run.map((x) => x.message_id)])).rows
        const byId = new Map(sug.map((x) => [x.message_id, x]))
        const holder = [...run].reverse().find((x) => byId.get(x.message_id)?.suggested_reply) || run[run.length - 1]
        const h = byId.get(holder.message_id) || {}
        reply_pair = {
          customer: run.map((x) => ({ message_id: x.message_id, body: x.body, ts: x.ts })),
          suggestion: h.suggested_reply ? { message_id: holder.message_id, text: h.suggested_reply, model: h.model_version } : null,
          best_reply: h.best_reply || null, holder_id: holder.message_id,
          replies: replies.map((x) => ({ message_id: x.message_id, body: x.body, ts: x.ts, agent: x.agent })),
        }
      }
    }
    res.json({ message: m, annotation: ann, signal, state, qualification: qual, feedback, reply_pair })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Save annotation + human validation. mode: 'draft' | 'approve'
app.post('/api/ai-mapping/message/:id/save', authRequired, requirePerm('page:ai-mapping'), async (req, res) => {
  const client = await getDbClient()
  try {
    const id = req.params.id
    const b = req.body || {}
    const mode = b.mode === 'approve' ? 'approve' : 'draft'
    const reviewer = agentName(req)
    await client.query('BEGIN')
    const m = (await client.query(`SELECT conversation_id, customer_id_x.customer_id, lead_id_x.lead_id
        FROM app.messages m
        LEFT JOIN LATERAL (SELECT c.customer_id FROM app.conversations c WHERE c.conversation_id=m.conversation_id) customer_id_x ON true
        LEFT JOIN LATERAL (SELECT l.lead_id FROM app.leads l WHERE l.conversation_id=m.conversation_id LIMIT 1) lead_id_x ON true
        WHERE m.message_id=$1`, [id])).rows[0]
    if (!m) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'message not found' }) }
    const conv = m.conversation_id, cust = m.customer_id || null, lead = m.lead_id || null

    // upsert annotation (one current per message)
    const existing = (await client.query(`SELECT annotation_id FROM app.message_ai_annotations WHERE message_id=$1 ORDER BY updated_at DESC LIMIT 1`, [id])).rows[0]
    // Boss/reviewer edits — kept in a SEPARATE column (human_edits) so the AI's original
    // prediction columns are never lost; also stamp who edited + when.
    const humanEdits = JSON.stringify({
      primary_intent: b.primary_intent || null, secondary_intent: b.secondary_intent || null,
      purchase_intent: b.purchase_intent || null, purchase_intent_score: b.purchase_intent_score ?? null,
      sentiment: b.sentiment || null, urgency: b.urgency || null, commercial_signal: b.commercial_signal || null,
      amount: b.amount ?? null, currency: b.currency || null, payment_method: b.payment_method || null,
      stage_from: b.stage_from || null, stage_to: b.stage_to || null, qualification_impact: b.qualification_impact || null,
      action_required: b.recommended_action || null, order_no: b.order_no || null,
      validation_status: b.validation_status || null, correction_reason: b.correction_reason || null,
      supervisor_notes: b.supervisor_notes || null, mode,
    })
    const vals = [id, conv, cust, lead, b.primary_intent || null, b.secondary_intent || null, b.purchase_intent || null,
      b.purchase_intent_score != null ? +b.purchase_intent_score : null, b.sentiment || null, b.urgency || null,
      b.objection_type || null, b.action_required != null ? !!b.action_required : null, b.recommended_action || null,
      b.recommended_response_strategy || null, b.ai_summary || null, b.ai_confidence != null ? +b.ai_confidence : null,
      b.model_version || 'human-review', b.prompt_version || null, b.order_no || null, humanEdits, reviewer]
    let annotationId
    if (existing) {
      annotationId = existing.annotation_id
      await client.query(`UPDATE app.message_ai_annotations SET
        conversation_id=$2,customer_id=$3,lead_id=$4,primary_intent=$5,secondary_intent=$6,purchase_intent=$7,
        purchase_intent_score=$8,sentiment=$9,urgency=$10,objection_type=$11,action_required=$12,recommended_action=$13,
        recommended_response_strategy=$14,ai_summary=$15,ai_confidence=$16,model_version=$17,prompt_version=$18,order_no=$19,
        human_edits=COALESCE(human_edits,'{}'::jsonb) || $20::jsonb,edited_by=$21,edited_at=now(),updated_at=now()
        WHERE annotation_id=$1`, [annotationId, ...vals.slice(1)])
    } else {
      annotationId = (await client.query(`INSERT INTO app.message_ai_annotations
        (message_id,conversation_id,customer_id,lead_id,primary_intent,secondary_intent,purchase_intent,purchase_intent_score,
         sentiment,urgency,objection_type,action_required,recommended_action,recommended_response_strategy,ai_summary,
         ai_confidence,model_version,prompt_version,order_no,human_edits,edited_by,processed_at,edited_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21,now(),now()) RETURNING annotation_id`, vals)).rows[0].annotation_id
    }

    if (mode === 'approve') {
      // refresh related signal/state/qualification for this message (clean re-approve)
      await client.query(`DELETE FROM app.message_commercial_signals WHERE message_id=$1`, [id])
      await client.query(`DELETE FROM app.message_state_changes WHERE message_id=$1`, [id])
      await client.query(`DELETE FROM app.message_qualification_changes WHERE message_id=$1`, [id])
      if (b.commercial_signal) await client.query(`INSERT INTO app.message_commercial_signals
        (message_id,conversation_id,customer_id,lead_id,signal_type,amount,currency,quantity,payment_method,confidence,is_confirmed)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [id, conv, cust, lead, b.commercial_signal, b.amount != null && b.amount !== '' ? +b.amount : null, b.currency || null,
         b.quantity != null && b.quantity !== '' ? +b.quantity : null, b.payment_method || null, b.ai_confidence != null ? +b.ai_confidence : null,
         !!b.signal_confirmed])
      if (b.stage_from && b.stage_to && !b.no_stage_change) await client.query(`INSERT INTO app.message_state_changes
        (message_id,conversation_id,customer_id,lead_id,state_type,value_before,value_after,change_detected,reason)
        VALUES ($1,$2,$3,$4,'stage',$5,$6,true,$7)`, [id, conv, cust, lead, b.stage_from, b.stage_to, b.supervisor_notes || null])
      if (b.qualification_impact) await client.query(`INSERT INTO app.message_qualification_changes
        (message_id,conversation_id,customer_id,lead_id,qualification_field,new_value)
        VALUES ($1,$2,$3,$4,'impact',$5)`, [id, conv, cust, lead, b.qualification_impact])
    }

    // training feedback (human validation) — keep one current row per message
    await client.query(`DELETE FROM app.message_training_feedback WHERE message_id=$1`, [id])
    if (mode === 'approve') {
      await client.query(`INSERT INTO app.message_training_feedback
        (message_id,annotation_id,training_batch_id,ai_output,human_output,validation_status,error_type,correction_reason,reviewed_by,reviewed_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())`,
        [id, annotationId, b.training_batch_id || null, b.ai_output ? JSON.stringify(b.ai_output) : null, JSON.stringify(b),
         b.validation_status || 'correct', b.error_type || null, b.correction_reason || null, reviewer])
      if (b.training_batch_id) await client.query(`UPDATE app.training_batches SET reviewed_count=reviewed_count+1,
        accepted_count=accepted_count + CASE WHEN $2='correct' THEN 1 ELSE 0 END,
        corrected_count=corrected_count + CASE WHEN $2<>'correct' THEN 1 ELSE 0 END WHERE training_batch_id=$1`,
        [b.training_batch_id, b.validation_status || 'correct'])
    }
    await client.query('COMMIT')
    res.json({ ok: true, annotation_id: annotationId, mode })
  } catch (e) { try { await client.query('ROLLBACK') } catch {} res.status(500).json({ error: e.message }) }
  finally { client.release() }
})

// Training batches
app.get('/api/ai-mapping/batches', authRequired, requirePerm('page:ai-mapping'), async (req, res) => {
  try { res.json((await dbQuery(`SELECT * FROM app.training_batches ORDER BY created_at DESC`)).rows) }
  catch (e) { res.status(500).json({ error: e.message }) }
})
app.post('/api/ai-mapping/batches', authRequired, requirePerm('page:ai-mapping'), async (req, res) => {
  try {
    const b = req.body || {}
    const r = (await dbQuery(`INSERT INTO app.training_batches (batch_name,training_type,description,status,started_at)
      VALUES ($1,$2,$3,'active',now()) RETURNING *`, [b.batch_name || 'Batch', b.training_type || 'message_mapping', b.description || null])).rows[0]
    res.json(r)
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// ============================================================
// AI Mapping — poori chat AI se (owner, 17 Nov 2026):
// "AI mapping khud data structure kare; order number 1 se shuru; har message mark kare;
//  aur jo jawab dena chahiye tha wo suggest kare, agent ke jawab ke muqable me."
//
// Ek customer ki POORI chat (sab conversations, purane se naye) 40-40 messages ke hisson me
// AI ko jati hai; har hissa pichhle hisse ki yaad (orders + aakhri baatein) ke saath. AI har
// message ko structure karta hai (intent, purchase intent, sentiment, signal, stage, action),
// har nayi kharidari ko Order 1, 2, 3 deta hai, aur har CUSTOMER message par wo jawab likhta
// hai jo us waqt hamein dena chahiye tha (sirf us waqt tak ki baat dekh kar).
//
// Haath ka kaam kabhi nahi mit-ta: jis message ko reviewer ne chhua (edited_by), wo chhoda
// jata hai. AI ki commercial signal / stage rows "unconfirmed" hain; reviewer Approve kare to
// purana save raasta unhein apni pakki rows se badal deta hai.
//
// Model: AI Models settings me "AI Mapping" ka chuna hua; OpenAI "no credits" de to khud Groq.
// ============================================================
const AUTO_MAP_VERSION = 'auto-map-v1'
const AUTO_MAP_CHUNK = 40
const AUTO_MAP_FALLBACK = 'groq/openai/gpt-oss-120b'
const AM_INTENTS = ['payment_sent', 'payment_received', 'price_offered', 'price_requested', 'discount_request', 'request_proof', 'payment_detail', 'order_intent', 'question', 'acknowledge', 'thanks_closing', 'complaint', 'follow_up', 'other']
const AM_PURCHASE = ['payment_intent', 'high_intent', 'medium_intent', 'low_intent', 'no_intent']
const AM_SIGNALS = ['price_requested', 'price_quoted', 'discount_requested', 'discount_offered', 'discount_accepted', 'quote_sent', 'quote_accepted', 'order_intent', 'payment_sent', 'payment_received', 'refund_requested']
const AM_STAGES = ['New', 'Negotiation', 'Payment Pending', 'Paid', 'In Production', 'Shipped', 'Completed', 'Lost']
const AM_ACTIONS = ['Verify Payment (Await Confirmation)', 'Send Quote', 'Request Artwork', 'Request Payment Proof', 'Follow Up', 'Provide Pricing', 'Escalate to Human', 'No Action']
const AM_PAY = ['Bank Transfer', 'Zelle', 'PayPal', 'Cash App', 'Card', 'Cash', 'Crypto', 'Other']
const oneOf = (v, list) => { const s = String(v || '').trim(); return list.find((x) => x.toLowerCase() === s.toLowerCase()) || null }

const AUTO_MAP_SYSTEM = `You are a sales-operations analyst for Decoinks, a US business that sells custom printed apparel (t-shirts, hoodies, etc.) and DTF transfers / gang sheets. You read one customer's chat in order and turn every message into structured data. Reply with a single JSON object only.

Rules:
- Use only what the messages say. Never invent prices, amounts, dates, order numbers or facts.
- "order": the customer's separate jobs in this chat are numbered 1, 2, 3 in the order they appear. Order 1 is the first job discussed; greetings and small talk belong to the order being discussed at that time (1 if none yet). Start the next number only when the customer begins a NEW, different job (a reorder, a new design or product) after the previous one was paid, delivered or clearly ended. Never go back to a lower number.
- "intent": one of ${AM_INTENTS.join(', ')}.
- "purchase_intent": one of ${AM_PURCHASE.join(', ')}; "score" 0-100.
- "sentiment": positive|neutral|negative. "urgency": low|medium|high.
- "signal": one of ${AM_SIGNALS.join(', ')} or "" if none. "amount": a number only if the message states one, else null. "currency": ISO code if stated, else "USD" when an amount is in dollars. "payment_method": one of ${AM_PAY.join(', ')} or "".
- "stage": where the deal stands after this message: one of ${AM_STAGES.join(', ')}.
- "action": what Decoinks should do next: one of ${AM_ACTIONS.join(', ')} or "".
- "summary": at most 12 words.
- "suggested_reply": ONLY for CUSTOMER messages — the reply Decoinks should have sent at that moment, knowing only the messages up to then. Friendly, short, professional US English (match the customer's language if they wrote in another one). Ask for what is missing to quote or produce (product, quantity, sizes, colors, print locations, artwork, deadline, ZIP). Never state a price that was not already given in the chat — say a quote will follow, or write [price]. Use null when no reply is needed (e.g. the customer only said "thanks" at the end) or when the customer kept typing and their next message should be answered instead. For AGENT messages always null.
- "confidence": 0-1.
Also return "orders": one entry per order number used so far in the whole chat: {"order": n, "title": "what the job is, max 8 words", "status": "inquiry|quoted|paid|in production|shipped|delivered|ended"}.`

async function mapChatJSON(user) {
  const primary = aiModelFor('ai_mapping')
  const attempt = async (model) => {
    for (let tryN = 0; ; tryN++) {
      try { return await chatJSON(AUTO_MAP_SYSTEM, user, { tag: 'ai-mapping-chat', model, temperature: 0.2 }) }
      catch (e) {
        const msg = String(e?.message || e)
        const wait = /rate limit|try again in|too many requests/i.test(msg) && !/no credits|insufficient_quota/i.test(msg)
        if (!wait || tryN >= 4) throw e
        const s = Number((/try again in ([\d.]+)s/i.exec(msg) || [])[1]) || 15 * (tryN + 1)
        await new Promise((r) => setTimeout(r, Math.min(60, s + 1) * 1000))
      }
    }
  }
  try { return { out: await attempt(primary), model: primary, fallback: false } }
  catch (e) {
    const msg = String(e?.message || e)
    if (/no credits|insufficient_quota|exceeded your current quota|429/i.test(msg) && process.env.GROQ_API_KEY && !String(primary).startsWith('groq/')) {
      return { out: await attempt(AUTO_MAP_FALLBACK), model: AUTO_MAP_FALLBACK, fallback: true, why: 'OpenAI has no credits' }
    }
    throw e
  }
}

const autoMapJobs = new Map()          // customer_id -> job
let autoMapChain = Promise.resolve()   // ek waqt me ek chat (Groq ki had ke liye)

async function runAutoMap(job) {
  const cust = job.customer_id
  const msgs = (await dbQuery(`
    SELECT m.message_id, m.conversation_id, m.direction, m.body, COALESCE(m.sent_at, m.created_at) AS ts,
           NULLIF(m.extra->>'agent', '') AS agent,
           (SELECT a.edited_by FROM app.message_ai_annotations a WHERE a.message_id = m.message_id ORDER BY a.updated_at DESC LIMIT 1) AS edited_by
      FROM app.messages m JOIN app.conversations c ON c.conversation_id = m.conversation_id
     WHERE c.customer_id = $1 AND m.body IS NOT NULL AND m.body <> '' AND m.direction IN ('in', 'out')
     ORDER BY COALESCE(m.sent_at, m.created_at), m.message_id`, [cust])).rows
  const leads = new Map((await dbQuery(`SELECT DISTINCT ON (conversation_id) conversation_id, lead_id FROM app.leads
     WHERE conversation_id IN (SELECT conversation_id FROM app.conversations WHERE customer_id = $1)`, [cust])).rows.map((r) => [r.conversation_id, r.lead_id]))
  job.total_messages = msgs.length
  job.chunks = Math.ceil(msgs.length / AUTO_MAP_CHUNK)
  let orders = [], lastOrder = 1, prevStage = null
  const line = (m, i) => `[${i}] ${m.direction === 'in' ? 'CUSTOMER' : 'AGENT'} (${new Date(m.ts).toISOString().slice(0, 16).replace('T', ' ')}): ${String(m.body).replace(/\s+/g, ' ').slice(0, 600)}`
  for (let c = 0; c < job.chunks; c++) {
    if (job.cancel) { job.status = 'cancelled'; return }
    const part = msgs.slice(c * AUTO_MAP_CHUNK, (c + 1) * AUTO_MAP_CHUNK)
    const before = msgs.slice(Math.max(0, c * AUTO_MAP_CHUNK - 6), c * AUTO_MAP_CHUNK)
    const user = [
      orders.length ? `Orders so far (keep these numbers): ${JSON.stringify(orders)}` : 'No orders yet — the first job discussed is order 1.',
      `Highest order number in use: ${lastOrder}.`,
      before.length ? `Earlier messages (context only — do NOT label these):\n${before.map((m) => line(m, '-')).join('\n')}` : '',
      `Label EVERY message below. Return json: {"messages":[{"i":0,"order":1,"intent":"","purchase_intent":"","score":0,"sentiment":"","urgency":"","signal":"","amount":null,"currency":"USD","payment_method":"","stage":"","action":"","summary":"","suggested_reply":null,"confidence":0}],"orders":[{"order":1,"title":"","status":""}]}`,
      `Messages:\n${part.map((m, i) => line(m, i)).join('\n')}`,
    ].filter(Boolean).join('\n\n')
    const r = await mapChatJSON(user)
    job.model = r.model
    if (r.fallback) job.fallback = r.why
    const got = new Map((Array.isArray(r.out?.messages) ? r.out.messages : []).map((x) => [Number(x.i), x]))
    if (Array.isArray(r.out?.orders) && r.out.orders.length) {
      orders = r.out.orders.filter((o) => Number(o.order) > 0).map((o) => ({ order: Number(o.order), title: String(o.title || '').slice(0, 120), status: String(o.status || '').slice(0, 40) }))
    }
    const client = await getDbClient()
    try {
      await client.query('BEGIN')
      for (let i = 0; i < part.length; i++) {
        const m = part[i], x = got.get(i)
        if (!x) { job.skipped++; continue }
        let ord = Math.max(1, Math.round(Number(x.order) || lastOrder))
        if (ord < lastOrder) ord = lastOrder                      // kabhi peeche nahi
        lastOrder = ord
        if (m.edited_by) { job.kept_human++; continue }            // reviewer ka kaam mehfooz
        const stage = oneOf(x.stage, AM_STAGES)
        const action = oneOf(x.action, AM_ACTIONS)
        const reply = m.direction === 'in' && x.suggested_reply ? String(x.suggested_reply).trim().slice(0, 2000) : null
        const lead = leads.get(m.conversation_id) || null
        await client.query(`DELETE FROM app.message_ai_annotations WHERE message_id = $1 AND edited_by IS NULL`, [m.message_id])
        await client.query(`INSERT INTO app.message_ai_annotations
            (message_id, conversation_id, customer_id, lead_id, primary_intent, purchase_intent, purchase_intent_score, sentiment, urgency,
             action_required, recommended_action, ai_summary, ai_confidence, model_version, prompt_version, order_no, suggested_reply, processed_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17, now())`,
          [m.message_id, m.conversation_id, cust, lead, oneOf(x.intent, AM_INTENTS) || 'other', oneOf(x.purchase_intent, AM_PURCHASE),
           Number.isFinite(+x.score) ? Math.max(0, Math.min(100, Math.round(+x.score))) : null,
           oneOf(x.sentiment, ['positive', 'neutral', 'negative']), oneOf(x.urgency, ['low', 'medium', 'high']),
           !!action && action !== 'No Action', action, String(x.summary || '').slice(0, 300) || null,
           Number.isFinite(+x.confidence) ? Math.max(0, Math.min(1, +x.confidence)) : null,
           r.model, AUTO_MAP_VERSION, `Order ${ord}`, reply])
        // AI ki "unconfirmed" commercial signal / stage — Approve par purana raasta inhein badal deta hai.
        await client.query(`DELETE FROM app.message_commercial_signals WHERE message_id = $1 AND is_confirmed IS NOT TRUE`, [m.message_id])
        const signal = oneOf(x.signal, AM_SIGNALS)
        if (signal) {
          await client.query(`INSERT INTO app.message_commercial_signals
              (message_id, conversation_id, customer_id, lead_id, signal_type, amount, currency, payment_method, confidence, is_confirmed)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,false)`,
            [m.message_id, m.conversation_id, cust, lead, signal, Number.isFinite(+x.amount) && x.amount !== null && x.amount !== '' ? +x.amount : null,
             x.amount != null && x.amount !== '' ? String(x.currency || 'USD').slice(0, 8) : null, oneOf(x.payment_method, AM_PAY),
             Number.isFinite(+x.confidence) ? +x.confidence : null])
        }
        await client.query(`DELETE FROM app.message_state_changes WHERE message_id = $1 AND reason = 'AI'`, [m.message_id])
        if (stage && prevStage && stage !== prevStage) {
          await client.query(`INSERT INTO app.message_state_changes
              (message_id, conversation_id, customer_id, lead_id, state_type, value_before, value_after, change_detected, reason)
            VALUES ($1,$2,$3,$4,'stage',$5,$6,true,'AI')`, [m.message_id, m.conversation_id, cust, lead, prevStage, stage])
        }
        if (stage) prevStage = stage
        job.mapped++
        if (reply) job.replies++
      }
      await client.query('COMMIT')
    } catch (e) { try { await client.query('ROLLBACK') } catch { /* ignore */ } throw e }
    finally { client.release() }
    job.done = c + 1
  }
  // Is chat ke orders (Order 1, 2…) — har dafa poori naye sire se.
  await dbQuery(`DELETE FROM app.ai_chat_orders WHERE customer_id = $1`, [cust])
  for (const o of orders) {
    const ms = (await dbQuery(`SELECT count(*)::int n, min(m.created_at) f, max(m.created_at) l FROM app.message_ai_annotations a JOIN app.messages m ON m.message_id = a.message_id
       WHERE a.customer_id = $1 AND a.order_no = $2`, [cust, `Order ${o.order}`])).rows[0]
    await dbQuery(`INSERT INTO app.ai_chat_orders (customer_id, seq, title, status, message_count, first_at, last_at, model_version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [cust, o.order, o.title || null, o.status || null, ms.n, ms.f, ms.l, job.model])
  }
  job.orders = orders.length
  job.status = 'done'
}

app.post('/api/ai-mapping/auto-map', authRequired, requirePerm('page:ai-mapping'), async (req, res) => {
  const cust = String(req.body?.customer || '').trim()
  if (!/^[0-9a-f-]{36}$/i.test(cust)) return res.status(400).json({ error: 'Choose a customer first' })
  if (!aiConfigured() && !process.env.GROQ_API_KEY) return res.status(400).json({ error: 'No AI provider is configured' })
  const cur = autoMapJobs.get(cust)
  if (cur && (cur.status === 'running' || cur.status === 'queued')) return res.json({ job: cur })
  const job = { customer_id: cust, status: 'queued', done: 0, chunks: 0, total_messages: 0, mapped: 0, replies: 0, skipped: 0, kept_human: 0, orders: 0,
    model: aiModelFor('ai_mapping'), fallback: null, error: null, started_by: agentName(req), started_at: new Date().toISOString(), finished_at: null }
  autoMapJobs.set(cust, job)
  autoMapChain = autoMapChain.then(async () => {
    job.status = 'running'
    try { await runAutoMap(job) } catch (e) { job.status = 'error'; job.error = String(e?.message || e).replace(/sk-[A-Za-z0-9_-]+/g, '<key>').slice(0, 300); console.warn('[ai-map] chat:', job.error) }
    job.finished_at = new Date().toISOString()
  })
  res.json({ job })
})
app.get('/api/ai-mapping/auto-map', authRequired, requirePerm('page:ai-mapping'), (req, res) => {
  res.json({ job: autoMapJobs.get(String(req.query.customer || '')) || null })
})
app.post('/api/ai-mapping/auto-map/cancel', authRequired, requirePerm('page:ai-mapping'), (req, res) => {
  const job = autoMapJobs.get(String(req.body?.customer || ''))
  if (job && (job.status === 'running' || job.status === 'queued')) job.cancel = true
  res.json({ job: job || null })
})

// AI ke banaye orders (Order 1, 2…) — navigator ka filter aur form ka "Order No".
app.get('/api/ai-mapping/chat-orders', authRequired, requirePerm('page:ai-mapping'), async (req, res) => {
  try {
    const cust = String(req.query.customer || '').trim()
    if (!cust) return res.json({ orders: [] })
    res.json({ orders: (await dbQuery(`SELECT seq, title, status, message_count, first_at, last_at, model_version FROM app.ai_chat_orders WHERE customer_id = $1 ORDER BY seq`, [cust])).rows })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// "Kis ka jawab behtar tha" — training ke liye. Customer ko jo gaya wo nahi badalta.
app.post('/api/ai-mapping/message/:id/best-reply', authRequired, requirePerm('page:ai-mapping'), async (req, res) => {
  try {
    const choice = ['ai', 'agent', 'own'].includes(req.body?.choice) ? req.body.choice : null
    const text = choice === 'own' ? String(req.body?.text || '').trim().slice(0, 2000) : null
    if (choice === 'own' && !text) return res.status(400).json({ error: 'Write the better reply first' })
    const best = choice ? { choice, text, by: agentName(req), at: new Date().toISOString() } : null
    const r = await dbQuery(`UPDATE app.message_ai_annotations
        SET human_edits = CASE WHEN $2::jsonb IS NULL THEN COALESCE(human_edits, '{}'::jsonb) - 'best_reply'
                               ELSE COALESCE(human_edits, '{}'::jsonb) || jsonb_build_object('best_reply', $2::jsonb) END,
            updated_at = now()
      WHERE annotation_id = (SELECT annotation_id FROM app.message_ai_annotations WHERE message_id = $1 ORDER BY updated_at DESC LIMIT 1)
      RETURNING human_edits->'best_reply' AS best_reply`, [req.params.id, best ? JSON.stringify(best) : null])
    if (!r.rows.length) return res.status(404).json({ error: 'Map this chat with AI first' })
    res.json({ best_reply: r.rows[0].best_reply })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// ── "Whole chat" table + Training Bot Dataset (owner, 17 Nov 2026) ─────────────────────────
// Map ho chuki chat ek table me: har message ki ek row, har khana edit ho sake. Pehle Training
// Bot Dataset ki saved (insaan ki dekhi) copy; na ho to AI ki kachi copy (app.* annotations).
const CHAT_SYS_LINE = /replied to an ad\.?\s*$|^Your AI agent (will respond|transferred this chat)|^Hi [^!]{1,40}! Please let us know how we can help you\.?\s*$/i
async function aiChatTable(cust) {
  const rows = (await dbQuery(`
    SELECT m.message_id, m.conversation_id, m.direction, m.body, COALESCE(m.sent_at, m.created_at) AS ts, NULLIF(m.extra->>'agent','') AS agent,
           a.order_no, a.primary_intent, a.purchase_intent, a.purchase_intent_score, a.sentiment, a.urgency, a.recommended_action, a.ai_summary,
           a.suggested_reply, a.model_version, a.edited_by, a.human_edits->'best_reply' AS best_reply,
           sg.signal_type, sg.amount, sg.currency, sg.payment_method, st.value_before, st.value_after
      FROM app.messages m JOIN app.conversations c ON c.conversation_id = m.conversation_id
      LEFT JOIN LATERAL (SELECT * FROM app.message_ai_annotations x WHERE x.message_id = m.message_id ORDER BY x.updated_at DESC LIMIT 1) a ON true
      LEFT JOIN LATERAL (SELECT * FROM app.message_commercial_signals x WHERE x.message_id = m.message_id ORDER BY x.created_at DESC LIMIT 1) sg ON true
      LEFT JOIN LATERAL (SELECT * FROM app.message_state_changes x WHERE x.message_id = m.message_id ORDER BY x.created_at DESC LIMIT 1) st ON true
     WHERE c.customer_id = $1 AND m.body IS NOT NULL AND m.body <> '' AND m.direction IN ('in','out')
     ORDER BY COALESCE(m.sent_at, m.created_at), m.message_id`, [cust])).rows
  const sender = (r) => (r.direction === 'in' ? 'customer' : CHAT_SYS_LINE.test(String(r.body).trim()) ? 'system' : 'agent')
  const out = rows.map((r) => ({ ...r, sender: sender(r) }))
  // Har customer sawal ke baad agent ka asli jawab (lagataar customer messages <6 h = ek sawal).
  const agentReplyAfter = (k) => {
    let j = k
    while (j + 1 < out.length && out[j + 1].direction === 'in' && Math.abs(new Date(out[j + 1].ts) - new Date(out[j].ts)) < 6 * 3600e3) j++
    const got = []
    for (const x of out.slice(j + 1)) { if (x.direction !== 'out') break; if (x.sender === 'agent') got.push(String(x.body).trim()) }
    return got.length ? got.join(' | ') : '(no reply sent)'
  }
  return out.map((r, k) => {
    const best = r.best_reply || null
    const aiReply = r.direction === 'in' ? r.suggested_reply || null : null
    const agentReply = aiReply ? agentReplyAfter(k) : null
    const right = best?.choice === 'own' ? best.text : best?.choice === 'ai' ? aiReply : best?.choice === 'agent' && agentReply !== '(no reply sent)' ? agentReply : null
    return {
      message_id: r.message_id, conversation_id: r.conversation_id, ts: r.ts, sender: r.sender, agent: r.agent, body: r.body,
      order_no: r.order_no ? Number(String(r.order_no).replace(/\D+/g, '')) || null : null,
      intent: r.primary_intent, purchase_intent: r.purchase_intent, score: r.purchase_intent_score, sentiment: r.sentiment, urgency: r.urgency,
      signal: r.signal_type, amount: r.amount != null ? Number(r.amount) : null, currency: r.currency, payment_method: r.payment_method,
      stage_from: r.value_before, stage_to: r.value_after, action: r.recommended_action, summary: r.ai_summary,
      ai_reply: aiReply, agent_reply: agentReply, best_choice: best?.choice || null, right_reply: right,
      edited: !!r.edited_by, model_version: r.model_version,
    }
  })
}

app.get('/api/ai-mapping/chat-table', authRequired, requirePerm('page:ai-mapping'), async (req, res) => {
  try {
    const cust = String(req.query.customer || '').trim()
    if (!/^[0-9a-f-]{36}$/i.test(cust)) return res.status(400).json({ error: 'Choose a customer first' })
    const fresh = req.query.from === 'ai'
    const name = (await dbQuery(`SELECT COALESCE(NULLIF(max(cu.extra->>'name'),''), NULLIF(max(c.extra->>'name'),''), 'Customer') AS n
        FROM app.conversations c LEFT JOIN app.customers cu ON cu.customer_id = c.customer_id WHERE c.customer_id = $1`, [cust])).rows[0]?.n
    const ps = (await dbQuery(`SELECT string_agg(order_number, ', ' ORDER BY created_at) AS o FROM app.orders WHERE customer_id = $1`, [cust])).rows[0]?.o || null
    let saved = null
    if (trainingConfigured() && !fresh) { try { saved = await loadTrainingChat(cust) } catch (e) { console.warn('[training-db] load:', e.message) } }
    if (saved) {
      return res.json({ source: 'dataset', customer_name: name, printshop_order: ps,
        saved: { status: saved.chat.status, by: saved.chat.saved_by, at: saved.chat.saved_at, model: saved.chat.model_version },
        orders: saved.orders, rows: saved.rows.map((r) => ({ message_id: r.message_id, conversation_id: r.conversation_id, ts: r.ts, sender: r.sender, agent: r.agent_name, body: r.body,
          order_no: r.order_no, intent: r.intent, purchase_intent: r.purchase_intent, score: r.purchase_score, sentiment: r.sentiment, urgency: r.urgency,
          signal: r.signal, amount: r.amount != null ? Number(r.amount) : null, currency: r.currency, payment_method: r.payment_method,
          stage_from: r.stage_from, stage_to: r.stage_to, action: r.next_action, summary: r.summary, ai_reply: r.ai_suggested_reply,
          agent_reply: r.agent_reply, best_choice: r.best_reply_choice, right_reply: r.right_reply, edited: r.edited, model_version: r.model_version })) })
    }
    const rows = await aiChatTable(cust)
    const orders = (await dbQuery(`SELECT seq, title, status FROM app.ai_chat_orders WHERE customer_id = $1 ORDER BY seq`, [cust])).rows
    const mapped = rows.some((r) => r.intent)
    res.json({ source: mapped ? 'ai' : 'none', customer_name: name, printshop_order: ps, saved: null, orders, rows,
      dataset: trainingConfigured() })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

app.post('/api/ai-mapping/dataset', authRequired, requirePerm('page:ai-mapping'), async (req, res) => {
  try {
    const b = req.body || {}
    const cust = String(b.customer || '').trim()
    if (!/^[0-9a-f-]{36}$/i.test(cust)) return res.status(400).json({ error: 'Choose a customer first' })
    if (!Array.isArray(b.rows) || !b.rows.length) return res.status(400).json({ error: 'Nothing to save — map this chat with AI first' })
    // Sirf isi customer ke messages — kisi aur ki chat ka message is me ghus na sake.
    const ids = new Set((await dbQuery(`SELECT m.message_id FROM app.messages m JOIN app.conversations c ON c.conversation_id = m.conversation_id WHERE c.customer_id = $1`, [cust])).rows.map((r) => r.message_id))
    const rows = b.rows.filter((r) => ids.has(r.message_id))
    if (rows.length !== b.rows.length) return res.status(400).json({ error: 'Some rows do not belong to this customer' })
    const saved = await saveTrainingChat({ customerId: cust, customerName: b.customer_name, printshopOrder: b.printshop_order, status: b.status,
      modelVersion: rows.find((r) => r.model_version)?.model_version || null, by: agentName(req), orders: b.orders || [], rows })
    res.json({ saved: { status: saved.status, by: saved.saved_by, at: saved.saved_at, count: saved.message_count } })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

app.get('/api/ai-mapping/dataset/stats', authRequired, requirePerm('page:ai-mapping'), async (req, res) => {
  try { res.json(trainingConfigured() ? await trainingStats() : { chats: 0, final: 0, messages: 0, disabled: true }) }
  catch (e) { res.json({ chats: 0, final: 0, messages: 0, error: e.message }) }
})

// Optional: generate an AI annotation for a message using the existing model (fills the "AI Prediction").
app.post('/api/ai-mapping/message/:id/ai-generate', authRequired, requirePerm('page:ai-mapping'), async (req, res) => {
  try {
    if (!aiConfigured()) return res.status(400).json({ error: 'AI not configured' })
    const m = (await dbQuery(`SELECT body FROM app.messages WHERE message_id=$1`, [req.params.id])).rows[0]
    if (!m) return res.status(404).json({ error: 'message not found' })
    const sys = 'You map a single CRM chat message to a structured sales interpretation. Only use what the message itself says; never invent orders, amounts, or facts. Return JSON.'
    const user = `Message: "${m.body}"\nReturn JSON with keys: primary_intent, secondary_intent, purchase_intent, purchase_intent_score (0-100), sentiment (positive|neutral|negative), urgency (low|medium|high), objection_type, commercial_signal, amount, currency, payment_method, recommended_action, ai_summary, ai_confidence (0-1).`
    const out = await chatJSON(sys, user, { tag: 'ai-mapping', model: aiModelFor('ai_mapping') })
    res.json({ prediction: out })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// ============================================================
// Artwork De-duplication portal (migration) — review exact-duplicate files,
// pick a canonical, mark the rest 'remove' (mark-only; no physical delete).
// ============================================================
app.get('/api/dedup/stats', authRequired, requirePerm('page:artwork-dedup'), async (req, res) => {
  try {
    const c = req.query.customer || 'Jaysin Julios'
    const q = await dbQuery(`SELECT count(*) files, count(DISTINCT dup_group) groups,
        count(*) FILTER (WHERE decision='remove') removed,
        count(*) FILTER (WHERE decision='keep') kept,
        count(*) FILTER (WHERE decision IS NULL) undecided,
        count(DISTINCT dup_group) FILTER (WHERE dup_group IN (SELECT dup_group FROM app.migration_dedup_files WHERE customer=$1 AND decision IS NOT NULL)) AS groups_touched
      FROM app.migration_dedup_files WHERE customer=$1`, [c])
    res.json(q.rows[0])
  } catch (e) { res.status(500).json({ error: e.message }) }
})
app.get('/api/dedup/customers', authRequired, requirePerm('page:artwork-dedup'), async (req, res) => {
  try { res.json((await dbQuery(`SELECT customer, count(*) files, count(DISTINCT dup_group) groups FROM app.migration_dedup_files GROUP BY customer ORDER BY customer`)).rows) }
  catch (e) { res.status(500).json({ error: e.message }) }
})
app.get('/api/dedup/groups', authRequired, requirePerm('page:artwork-dedup'), async (req, res) => {
  try {
    const c = req.query.customer || 'Jaysin Julios'
    const thumbs = (await dbQuery(`SELECT dup_group, thumb_b64 FROM app.migration_dedup_files WHERE customer=$1 AND thumb_b64 IS NOT NULL`, [c])).rows
    const tmap = {}; for (const t of thumbs) if (!tmap[t.dup_group]) tmap[t.dup_group] = t.thumb_b64
    const rows = (await dbQuery(`SELECT id, dup_group, drive_path, file_name, file_size, asset_type, decision
        FROM app.migration_dedup_files WHERE customer=$1 ORDER BY dup_group, file_name`, [c])).rows
    const g = {}
    for (const r of rows) {
      const k = r.dup_group
      if (!g[k]) g[k] = { dup_group: k, thumb: tmap[k] || null, files: [] }
      g[k].files.push({ id: r.id, path: r.drive_path, name: r.file_name, size: r.file_size, type: r.asset_type, decision: r.decision })
    }
    res.json(Object.values(g))
  } catch (e) { res.status(500).json({ error: e.message }) }
})
app.post('/api/dedup/decision', authRequired, requirePerm('page:artwork-dedup'), async (req, res) => {
  try {
    const ids = req.body?.ids, decision = req.body?.decision ?? null
    if (!Array.isArray(ids) || !ids.length || ![null, 'keep', 'remove'].includes(decision)) return res.status(400).json({ error: 'ids[] + decision (keep|remove|null) required' })
    await dbQuery(`UPDATE app.migration_dedup_files SET decision=$2, decided_by=$3, decided_at=CASE WHEN $2 IS NULL THEN NULL ELSE now() END WHERE id = ANY($1::uuid[])`,
      [ids, decision, agentName(req)])
    res.json({ ok: true, updated: ids.length })
  } catch (e) { res.status(500).json({ error: e.message }) }
})
// Auto-resolve: within every undecided group, keep the first file, remove the rest.
app.post('/api/dedup/auto-resolve', authRequired, requirePerm('page:artwork-dedup'), async (req, res) => {
  try {
    const c = req.body?.customer || 'Jaysin Julios'
    const r = await dbQuery(`
      WITH ranked AS (
        SELECT id, row_number() OVER (PARTITION BY dup_group ORDER BY length(drive_path), file_name) rn
        FROM app.migration_dedup_files
        WHERE customer=$1 AND dup_group IN (SELECT dup_group FROM app.migration_dedup_files WHERE customer=$1 GROUP BY dup_group HAVING count(*) FILTER (WHERE decision IS NOT NULL)=0))
      UPDATE app.migration_dedup_files d SET decision = CASE WHEN r.rn=1 THEN 'keep' ELSE 'remove' END, decided_by=$2, decided_at=now()
      FROM ranked r WHERE d.id=r.id`, [c, agentName(req)])
    res.json({ ok: true, updated: r.rowCount })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// ============================================================
// Dashboard stats
// ============================================================
app.get('/api/stats/dashboard', authRequired, (req, res) => {
  const customers = getAll('customers')
  const leads = getAll('leads')
  const receipts = getAll('receipts')
  res.json({
    customers: customers.length,
    leads: leads.length,
    totalSpend: customers.reduce((s, c) => s + (c.spend || 0), 0),
    receipts: receipts.length,
    monthlyRevenue: receipts.reduce((s, r) => s + (r.amount || 0), 0),
    hotLeads: leads.filter(l => l.badge === 'Hot').length,
  })
})

// ============================================================
// ManyChat integration
// ============================================================
function manychat() {
  const key = getSetting('manychat_api_key')
  if (!key) { const e = new Error('ManyChat not connected'); e.status = 400; throw e }
  return new ManyChatClient(key)
}

// Connection status (does not return the key itself)
app.get('/api/manychat/status', authRequired, (req, res) => {
  const key = getSetting('manychat_api_key')
  const page = getSetting('manychat_page')
  res.json({
    connected: !!key,
    keyMasked: key ? `••••${key.slice(-4)}` : null,
    page: page || null,
    connectedAt: getSetting('manychat_connected_at') || null,
  })
})

// Save key + verify it by calling getPageInfo
app.post('/api/manychat/connect', authRequired, async (req, res) => {
  const { apiKey } = req.body || {}
  if (!apiKey) return res.status(400).json({ error: 'apiKey required' })
  try {
    const client = new ManyChatClient(apiKey)
    const info = await client.getPageInfo()
    if (info?.status !== 'success') return res.status(400).json({ error: 'ManyChat rejected the key', body: info })
    setSetting('manychat_api_key', apiKey)
    setSetting('manychat_page', info.data || {})
    setSetting('manychat_connected_at', new Date().toISOString())
    res.json({ ok: true, page: info.data })
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, body: e.body })
  }
})

app.post('/api/manychat/disconnect', authRequired, (req, res) => {
  deleteSetting('manychat_api_key')
  deleteSetting('manychat_page')
  deleteSetting('manychat_connected_at')
  res.json({ ok: true })
})

// Get page info (also useful for refreshing the cached page object)
app.get('/api/manychat/page', authRequired, async (req, res) => {
  try { res.json(await manychat().getPageInfo()) }
  catch (e) { res.status(e.status || 500).json({ error: e.message, body: e.body }) }
})

// Look up a subscriber by id
app.get('/api/manychat/subscribers/:id', authRequired, async (req, res) => {
  try { res.json(await manychat().getSubscriberById(req.params.id)) }
  catch (e) { res.status(e.status || 500).json({ error: e.message, body: e.body }) }
})

// Send a text message to a ManyChat subscriber
app.post('/api/manychat/send', authRequired, async (req, res) => {
  const { subscriberId, text, messageTag } = req.body || {}
  if (!subscriberId || !text) return res.status(400).json({ error: 'subscriberId and text required' })
  if (!requireConvAccess(`mc:${subscriberId}`, req, res)) return
  try {
    const result = await manychat().sendText(subscriberId, text, { messageTag })
    // Save a copy locally as an outgoing message
    saveMessage({
      conversation_id: `mc:${subscriberId}`,
      dir: 'out',
      text,
      time: new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
      via: 'manychat',
    })
    res.json(result)
  } catch (e) {
    // Surface the full ManyChat error so the agent knows what to fix
    res.status(e.status || 500).json({ error: e.message, body: e.body, hint:
      'If this says the 24h window is closed, the customer needs to message you first (or send a WhatsApp template via ManyChat). If it says subscriber not found, check the ID.' })
  }
})

// Webhook: ManyChat POSTs here when a subscriber sends a message.
// Configure in ManyChat → Automation → External Triggers → Webhooks.
// Public for now — optionally protect with ?secret=... query param.
app.post('/api/webhooks/manychat', async (req, res) => {
  const expectedSecret = getSetting('manychat_webhook_secret')
  if (expectedSecret && req.query.secret !== expectedSecret) {
    return res.status(403).json({ error: 'Bad webhook secret' })
  }
  const event = req.body || {}
  insert('webhook_events', { source: 'manychat', received_at: new Date().toISOString(), event })

  // ManyChat payloads vary by trigger. Try the common shapes.
  const sub  = event.subscriber || event.user || {}
  const subId = sub.id || sub.subscriber_id || event.subscriber_id
  const text  = event.last_input_text || event.text || event.message?.text || ''
  if (!subId) return res.json({ ok: true, ignored: 'no subscriber id' })

  const convId = `mc:${subId}`
  let conv = findById('conversations', convId)
  if (!conv) {
    // Try to fetch full subscriber info from ManyChat to populate the conversation
    let info = sub
    try {
      const key = getSetting('manychat_api_key')
      if (key) {
        const data = await new ManyChatClient(key).getSubscriberById(subId)
        if (data?.data) info = { ...info, ...data.data }
      }
    } catch { /* keep sub from webhook */ }

    const fullName = info.name || `${info.first_name || ''} ${info.last_name || ''}`.trim() || 'Unknown subscriber'
    const initials = fullName.split(/\s+/).map(w => w[0]).join('').slice(0,2).toUpperCase() || '?'
    const channel = info.channel || event.channel || 'WhatsApp'
    conv = insert('conversations', {
      id: convId,
      customer_id: null,
      name: fullName,
      initials,
      avatar_bg: 'bg-emerald-100 text-emerald-700',
      channel,
      channel_bg: channel === 'WhatsApp' ? 'bg-emerald-500'
                : channel === 'Facebook'  ? 'bg-blue-600'
                : channel === 'Instagram' ? 'bg-gradient-to-br from-amber-400 via-rose-500 to-fuchsia-600'
                                          : 'bg-slate-700',
      phone: info.phone || info.whatsapp_phone || info.subscriber_id || '',
      company: info.profile_pic ? '' : '',
      status: 'New Lead',
      status_bg: 'bg-sky-50 text-sky-700 hover:bg-sky-100',
      status_icon: '✨',
      list_preview: text,
      list_time: new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
      unread: 1,
      source: 'manychat',
    })
  }

  if (text) {
    saveMessage({
      conversation_id: convId,
      dir: 'in',
      text,
      time: new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
      via: 'manychat',
    })
    update('conversations', convId, {
      list_preview: text,
      list_time: new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
      unread: (conv.unread || 0) + 1,
    })
  }
  res.json({ ok: true, conversation_id: convId })
})

// Manual: pull a subscriber from ManyChat into the inbox by ID
app.post('/api/manychat/lookup', authRequired, async (req, res) => {
  const { subscriberId } = req.body || {}
  if (!subscriberId) return res.status(400).json({ error: 'subscriberId required' })
  try {
    const result = await manychat().getSubscriberById(subscriberId)
    const info = result?.data
    if (!info) return res.status(404).json({ error: 'Subscriber not found' })
    const convId = `mc:${subscriberId}`
    let conv = findById('conversations', convId)
    const fullName = info.name || `${info.first_name || ''} ${info.last_name || ''}`.trim() || 'Subscriber'
    const initials = fullName.split(/\s+/).map(w => w[0]).join('').slice(0,2).toUpperCase()
    const channel = info.channel || 'WhatsApp'
    if (!conv) {
      conv = insert('conversations', {
        id: convId, customer_id: null, name: fullName, initials,
        avatar_bg: 'bg-emerald-100 text-emerald-700', channel,
        channel_bg: channel === 'WhatsApp' ? 'bg-emerald-500' : channel === 'Facebook' ? 'bg-blue-600' : channel === 'Instagram' ? 'bg-gradient-to-br from-amber-400 via-rose-500 to-fuchsia-600' : 'bg-slate-700',
        phone: info.phone || info.whatsapp_phone || '', company: '',
        status: 'New Lead', status_bg: 'bg-sky-50 text-sky-700 hover:bg-sky-100', status_icon: '✨',
        list_preview: '(no messages yet)', list_time: 'now', unread: 0, source: 'manychat',
      })
    }
    res.json(conv)
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, body: e.body })
  }
})

// Inspect recent webhook events (useful while wiring it up)
app.get('/api/webhooks/manychat/events', authRequired, (req, res) => {
  const events = getAll('webhook_events').filter(e => e.source === 'manychat').slice(-20).reverse()
  res.json(events)
})

// ============================================================
// Meta integration (Facebook Messenger + Instagram DM) — direct Graph API
// ============================================================
// Settings can come back double-encoded from JSONB ('"654786991062241"' instead of
// '654786991062241'). Strip the stray quotes/whitespace before ANY comparison or API call —
// a quoted page id silently broke in/out detection, marking our own replies as customer messages.
const cleanSetting = (v) => String(v == null ? '' : v).replace(/^"+|"+$/g, '').replace(/\s+/g, '').trim()

// Always coerce to a clean string token (defends against JSONB quotes / object / whitespace)
function metaToken() {
  let t = getSetting('meta_page_token')
  if (t && typeof t === 'object') t = t.access_token || t.token || ''
  return cleanSetting(t)
}
const metaPageId = () => cleanSetting(getSetting('meta_page_id'))
const metaIgId = () => cleanSetting((getSetting('meta_ig') || {}).id)
function meta() {
  const token = metaToken()
  if (!token) { const e = new Error('Meta not connected'); e.status = 400; throw e }
  return new MetaClient(token)
}

const nowTime = () => new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

// From a (long-lived) USER token, find the managed Page and store its
// permanent Page Access Token + page/Instagram info. Returns the page.
async function resolveAndStorePageToken(userToken, preferredPageId) {
  const accounts = await new MetaClient(userToken).getAccounts()
  const pages = accounts?.data || []
  if (!pages.length) { const e = new Error('This token does not manage any Page. Use a User token with pages_show_list.'); e.status = 400; throw e }
  const page = pages.find(p => String(p.id) === String(preferredPageId)) || pages[0]
  setSetting('meta_page_token', page.access_token)
  setSetting('meta_page_id', page.id)
  setSetting('meta_page_name', page.name || '')
  if (page.instagram_business_account) {
    const ig = page.instagram_business_account
    setSetting('meta_ig', { id: ig.id, username: ig.username, name: ig.name })
  }
  return page
}

// Re-derive the Page token from the stored long-lived user token + app creds.
// Called automatically when a Graph request fails with an expired-token error.
let metaRefreshing = false
async function tryRefreshMetaToken() {
  if (metaRefreshing) return false
  const userToken = getSetting('meta_user_token')
  if (!userToken) return false
  metaRefreshing = true
  try {
    await resolveAndStorePageToken(userToken, metaPageId())
    console.log('🔑 refreshed Meta page token')
    return true
  } catch (e) { console.warn('[meta refresh] ' + e.message); return false }
  finally { metaRefreshing = false }
}

// "Messenger user" / "Instagram user" koi naam nahi — sirf jagah rakhne wala lafz hai,
// jo tab lagta hai jab Meta se naam na mile. Asli naam Chatwoot se baad me aata hai
// (syncNamesFromShadow), is liye inhe hamesha badla ja sakta hai.
const PLACEHOLDER_NAMES = new Set(['Messenger user', 'Instagram user', 'WhatsApp user'])
const isPlaceholderName = (n) => !n || PLACEHOLDER_NAMES.has(String(n).trim())
const initialsOf = (name) => String(name || '').split(/\s+/).filter(Boolean)
  .map((w) => w[0]).join('').slice(0, 2).toUpperCase() || '?'

// Build (and persist) a conversation for an incoming/looked-up Meta sender.
async function upsertMetaConversation(channel, senderId, profile = {}) {
  const isWa = channel === 'WhatsApp'
  const prefix = channel === 'Instagram' ? 'ig' : isWa ? 'wa' : 'fb'
  const convId = `${prefix}:${senderId}`
  let conv = findById('conversations', convId)
  if (conv) return conv

  const fullName = profile.name
    || `${profile.first_name || ''} ${profile.last_name || ''}`.trim()
    || profile.username
    || (channel === 'Instagram' ? 'Instagram user' : isWa ? 'WhatsApp user' : 'Messenger user')
  const initials = fullName.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase() || '?'

  conv = insert('conversations', {
    id: convId,
    customer_id: null,
    name: fullName,
    initials,
    avatar_bg: channel === 'Instagram' ? 'bg-fuchsia-100 text-fuchsia-700' : isWa ? 'bg-emerald-100 text-emerald-700' : 'bg-blue-100 text-blue-700',
    channel,
    channel_bg: channel === 'Instagram'
      ? 'bg-gradient-to-br from-amber-400 via-rose-500 to-fuchsia-600'
      : isWa ? 'bg-emerald-500' : 'bg-blue-600',
    phone: isWa ? `+${String(senderId).replace(/^\+/, '')}` : profile.username ? `@${profile.username}` : '',
    company: '',
    status: 'New Lead',
    status_bg: 'bg-sky-50 text-sky-700 hover:bg-sky-100',
    status_icon: '✨',
    list_preview: '(no messages yet)',
    list_time: nowTime(),
    unread: 0,
    source: 'meta',
    meta_recipient_id: String(senderId),
    profile_pic: profile.profile_pic || profile.profile_picture_url || null,
  })
  return conv
}

// Delete a lead/conversation permanently — removes conversation + messages + lead +
// customer + notes, deletes its Qdrant vectors, and tells the poller never to re-create it.
// Block / unblock on Facebook (owner, 25 Nov 2026: "block ka option Meta me hota hai, CRM me bhi").
// Graph: POST / DELETE /{page-id}/blocked with the customer's page-scoped id (psid), page token.
// Instagram ka koi block API nahi (IG chats Chatwoot se aati hain) — wahan sirf mana.
// Sirf supervisor (cap:assign_chats). Kaun/kab: conversation par `meta_blocked` + user_activity.
// Block hone par 'blocked' tag bhi lagta hai (inbox me chup); Unblock sirf wahi tag hatata hai jo yahan laga tha.
app.post('/api/meta/block/:id', authRequired, requirePerm('cap:assign_chats'), async (req, res) => {
  const id = String(req.params.id || '')
  if (!requireConvAccess(id, req, res)) return
  const conv = findById('conversations', id)
  if (!conv) return res.status(404).json({ error: 'Chat not found' })
  if (!id.startsWith('fb:')) return res.status(400).json({ error: 'Meta lets us block only Facebook Messenger chats. Instagram has no block API — block this person from the Instagram app.' })
  const unblock = req.body?.unblock === true
  const psid = id.slice(3)
  const token = metaToken(); const page = metaPageId()
  if (!token || !page) return res.status(400).json({ error: 'Meta not connected' })
  try {
    const body = new URLSearchParams({ access_token: token, psid: unblock ? psid : JSON.stringify([psid]) })
    const r = await fetch(`https://graph.facebook.com/v21.0/${page}/blocked`, { method: unblock ? 'DELETE' : 'POST', body, signal: AbortSignal.timeout(15000) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok || j?.error) {
      const m = j?.error?.message || `Meta answered ${r.status}`
      return res.status(502).json({ error: `Meta refused: ${m}`, code: j?.error?.code })
    }
    const ok = unblock ? j?.success !== false : Object.values(j || {}).some(Boolean)
    if (!ok) return res.status(502).json({ error: 'Meta did not confirm the change' })
    const tags = new Set(Array.isArray(conv.tags) ? conv.tags : [])
    const prev = conv.meta_blocked || null
    let patch
    if (unblock) {
      if (prev?.tagAdded) tags.delete('blocked')
      patch = { tags: [...tags], meta_blocked: null }
    } else {
      const tagAdded = !tags.has('blocked'); tags.add('blocked')
      patch = { tags: [...tags], meta_blocked: { at: new Date().toISOString(), by: agentName(req), byId: req.user?.id ?? null, tagAdded } }
    }
    const c2 = update('conversations', id, patch)
    logActivity({ action: unblock ? 'meta_unblock' : 'meta_block', userId: req.user?.id, userName: agentName(req), conversationRef: id, customerName: conv.name || null, ip: clientIp(req) })
    res.json({ ok: true, blocked: !unblock, tags: c2?.tags || patch.tags, meta_blocked: patch.meta_blocked })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

app.post('/api/conversations/:id/delete', authRequired, async (req, res) => {
  const id = req.params.id
  if (!requireConvAccess(id, req, res)) return
  try {
    const msgs = getAll('messages').filter((m) => m.conversation_id === id)
    if (qdrantConfigured() && msgs.length) {
      try { await new QdrantClient().request(`/collections/${MSG_COLLECTION}/points/delete?wait=true`, { method: 'POST', body: { points: msgs.map((m) => pointId(m.id)) } }) } catch { /* best effort */ }
    }
    msgs.forEach((m) => remove('messages', m.id))
    getAll('leads').filter((l) => l.conversation_id === id).forEach((l) => remove('leads', l.id))
    getAll('customers').filter((c) => c.conversation_id === id).forEach((c) => remove('customers', c.id))
    getAll('notes').filter((n) => n.related_id === id || n.conversation_id === id).forEach((n) => remove('notes', n.id))
    remove('conversations', id)
    const del = new Set(getSetting('deleted_conversations') || []); del.add(String(id))
    setSetting('deleted_conversations', [...del])
    res.json({ ok: true, deletedMessages: msgs.length })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Connection status (never returns the raw token)
app.get('/api/meta/status', authRequired, (req, res) => {
  const token = getSetting('meta_page_token')
  res.json({
    connected: !!token,
    tokenMasked: token ? `••••${token.slice(-6)}` : null,
    pageId: metaPageId() || null,
    pageName: getSetting('meta_page_name') || null,
    instagram: getSetting('meta_ig') || null,
    verifyToken: getSetting('meta_verify_token') || null,
    connectedAt: getSetting('meta_connected_at') || null,
    permanent: !!getSetting('meta_user_token'),
    tokenExpires: getSetting('meta_token_expires') ?? null,  // 0 = never, ms epoch, or null if unknown
  })
})

// "Open in Messenger" — us conversation ka Meta Business Suite direct deep-link.
// Graph se thread id (t_...) le kar Business Suite inbox me us hi chat ko select karta hai.
// Graph slow/hang na kare isliye 6s timeout — warna sirf inbox link.
app.get('/api/meta/messenger-link/:id', authRequired, async (req, res) => {
  const pid = metaPageId(), token = metaToken()
  const psid = String(req.params.id).replace(/^(fb|ig):/, '')
  const inbox = pid ? `https://business.facebook.com/latest/inbox/all?asset_id=${pid}&mailbox_id=${pid}` : 'https://business.facebook.com/latest/inbox/all'
  if (!pid || !token || !psid) return res.json({ url: inbox })
  try {
    const r = await fetch(`https://graph.facebook.com/v21.0/${pid}/conversations?user_id=${encodeURIComponent(psid)}&fields=id,link&access_token=${token}`, { signal: AbortSignal.timeout(6000) })
    const j = await r.json()
    const link = j?.data?.[0]?.link              // Meta ka official conversation link: "/<pid>/inbox/<num>/?section=messages"
    const num = (/\/inbox\/(\d+)/.exec(link || '') || [])[1]
    // Primary: Meta ka apna canonical link (www.facebook.com). Fallback: Business Suite deep-link.
    const url = link ? `https://www.facebook.com${link}` : (num ? `${inbox}&selected_item_id=${num}&thread_type=FB_MESSAGE` : inbox)
    res.json({ url, threadId: num || null, link: link || null })
  } catch { res.json({ url: inbox }) }
})

// Save the Page Access Token, verify it via Graph, cache page + IG info.
app.post('/api/meta/connect', authRequired, async (req, res) => {
  const { pageToken, verifyToken } = req.body || {}
  if (!pageToken) return res.status(400).json({ error: 'pageToken required' })
  try {
    const client = new MetaClient(pageToken.trim())
    const info = await client.getPageInfo()
    setSetting('meta_page_token', pageToken.trim())
    setSetting('meta_page_id', info.id)
    setSetting('meta_page_name', info.name || '')
    if (info.instagram_business_account) {
      const ig = info.instagram_business_account
      setSetting('meta_ig', { id: ig.id, username: ig.username, name: ig.name })
    } else {
      deleteSetting('meta_ig')
    }
    // A verify token is a shared secret you also type into the Meta webhook setup.
    setSetting('meta_verify_token', (verifyToken && verifyToken.trim()) || getSetting('meta_verify_token') || 'technocas-meta-verify')
    setSetting('meta_connected_at', new Date().toISOString())
    await flush()
    // Pull existing conversations right away so the inbox fills up immediately.
    syncMetaConversations().catch(() => {})
    res.json({ ok: true, page: { id: info.id, name: info.name }, instagram: getSetting('meta_ig') || null })
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, body: e.body })
  }
})

// Connect using App ID + App Secret + a fresh token. The server exchanges it
// for a long-lived token and derives a PERMANENT Page token, then keeps it
// fresh automatically — so the user never pastes an expiring token again.
app.post('/api/meta/connect-app', authRequired, async (req, res) => {
  const { appId, appSecret, token, pageId } = req.body || {}
  if (!appId || !appSecret || !token) return res.status(400).json({ error: 'appId, appSecret and token are all required' })
  try {
    setSetting('meta_app_id', String(appId).trim())
    setSetting('meta_app_secret', String(appSecret).trim())

    // 1) short-lived → long-lived (works for user tokens; harmless if already long)
    let longToken = token.trim()
    let exchangeNote = null
    try {
      const ex = await MetaClient.exchangeForLongLived(appId.trim(), appSecret.trim(), token.trim())
      if (ex?.access_token) longToken = ex.access_token
    } catch (e) { exchangeNote = e.message /* often: wrong App Secret, or token is already a Page/System token */ }
    setSetting('meta_user_token', longToken)

    // 2) derive the permanent Page token from the managed pages
    let page
    try {
      page = await resolveAndStorePageToken(longToken, pageId || metaPageId())
    } catch (e) {
      // Maybe they pasted a Page token directly (no /me/accounts). Verify + use it.
      const info = await new MetaClient(longToken).getPageInfo()
      setSetting('meta_page_token', longToken)
      setSetting('meta_page_id', info.id)
      setSetting('meta_page_name', info.name || '')
      if (info.instagram_business_account) {
        const ig = info.instagram_business_account
        setSetting('meta_ig', { id: ig.id, username: ig.username, name: ig.name })
      }
      page = { id: info.id, name: info.name }
    }

    // Verify the resulting Page token's expiry so we can warn if it's NOT permanent.
    let expiresAt = null  // ms epoch; 0 = never expires
    try {
      const dbg = await MetaClient.debugToken(appId.trim(), appSecret.trim(), getSetting('meta_page_token'))
      expiresAt = dbg?.expires_at ? dbg.expires_at * 1000 : 0
      setSetting('meta_token_expires', expiresAt)
    } catch { /* non-fatal */ }

    setSetting('meta_connected_at', new Date().toISOString())
    await flush()  // make sure the token + settings are persisted before we respond
    syncMetaConversations().catch(() => {})

    const neverExpires = expiresAt === 0
    res.json({
      ok: true,
      page: { id: page.id, name: page.name },
      instagram: getSetting('meta_ig') || null,
      neverExpires,
      expiresAt,
      warning: neverExpires ? null
        : (expiresAt
            ? `This token expires on ${new Date(expiresAt).toLocaleString()}. For a token that never expires, use a System User token (see guide).`
            : 'Could not confirm token lifetime.'),
      exchangeNote,
    })
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, body: e.body })
  }
})

app.post('/api/meta/disconnect', authRequired, (req, res) => {
  ;['meta_page_token','meta_page_id','meta_page_name','meta_ig','meta_connected_at','meta_app_id','meta_app_secret','meta_user_token','meta_token_expires'].forEach(deleteSetting)
  res.json({ ok: true })
})

// Send a message and reflect it instantly in the inbox.
// Accepts either a conversationId (preferred) or an explicit recipientId+channel.
app.post('/api/meta/send', authRequired, async (req, res) => {
  let { conversationId, recipientId, channel, text } = req.body || {}
  if (!text) return res.status(400).json({ error: 'text required' })
  // assignment guard — agar conversationId hai to uspe access chahiye; agar nahi (raw recipient)
  // to sirf view-all waale (admin/manager) hi bhej sakte hain.
  if (conversationId) { if (!requireConvAccess(conversationId, req, res)) return }
  else if (!reqCan(req, 'cap:view_all_chats')) return res.status(403).json({ error: 'This chat is not assigned to you' })

  let conv = conversationId ? findById('conversations', conversationId) : null
  if (conv) {
    recipientId = recipientId || conv.meta_recipient_id || String(conv.id).split(':')[1]
    channel = channel || conv.channel
  }
  if (!recipientId) return res.status(400).json({ error: 'recipientId or a known conversation required' })

  // Transport routing: 'chatwoot' -> Chatwoot API (Meta app dev-mode ki pabandi se azad),
  // fail ho to Meta par fallback. 'meta' (default) -> seedha Meta. Flip karna reversible hai.
  // Instagram HAMESHA Chatwoot se — CRM ka Meta app IG DM send nahi kar sakta.
  // WhatsApp bhi sirf Chatwoot par juda hai (28 Nov 2026) — hamesha Chatwoot se.
  const isWa = /whatsapp/i.test(String(conv?.channel || channel || '')) || String(conv?.id || conversationId || '').startsWith('wa:')
  const isIg = isWa || String(conv?.channel || channel || '').toLowerCase().includes('insta') || String(conv?.id || conversationId || '').startsWith('ig:')
  const transport = isIg ? 'chatwoot' : String(getSetting('messaging_transport') || 'meta').toLowerCase()
  let result, via = 'meta'
  try {
    if (transport === 'chatwoot' && cwEnabled()) {
      try {
        result = await cwSendToPsid(recipientId, text)      // Chatwoot se
        via = 'chatwoot'
      } catch (cwErr) {
        if (isWa) throw cwErr                                // WhatsApp ka Meta raasta hai hi nahi
        console.warn('[send] chatwoot fail, meta par fallback:', cwErr.message)
        result = await meta().sendText(recipientId, text)   // fallback
        via = 'meta'
      }
    } else {
      result = await meta().sendText(recipientId, text)
    }
    // clientId ko message id banao — frontend pending ko isi id se match karke hata deta hai
    // (bulletproof, koi duplicate nahi). Poller/webhook outgoing skip karte hain, to conflict nahi.
    const msg = saveMessage({
      id: req.body?.clientId || result?.message_id || undefined,
      conversation_id: conv?.id || `${channel === 'Instagram' ? 'ig' : 'fb'}:${recipientId}`,
      dir: 'out',
      text,
      time: nowTime(),
      ts: Number(req.body?.clientTs) || Date.now(),   // client ke send-click ka waqt = asli order
      via,
      agent: agentName(req),
      // Reply-to snapshot (CRM me quoted dikhega). Text to Meta normal message ke roop me jaata hai.
      reply_to: req.body?.replyTo && req.body.replyTo.id ? {
        id: String(req.body.replyTo.id),
        text: String(req.body.replyTo.text || '').slice(0, 160),
        name: String(req.body.replyTo.name || '').slice(0, 60),
        hasImage: !!req.body.replyTo.hasImage,
      } : undefined,
    })
    if (via === 'chatwoot' && result?.id) linkMetaMid(msg.id, result.chatwoot_conversation_id, result.id).catch(() => {})
    // Jawab chala gaya to nishaan wahin hat jaye — sab agents ke liye, foran.
    if (conv) update('conversations', conv.id, { list_preview: text, list_time: nowTime(), last_ts: Date.now(), last_dir: 'out', last_out_ts: Date.now(), unread: 0 })
    broadcast({ type: 'message', conversationId: msg.conversation_id, message: msg })
    // Order Summary ka "Sent" — sirf yahan, asal send kamyab hone ke BAAD. Fail hua to
    // neeche catch me chale jate hain aur ye line kabhi nahi chalti.
    const os_status = (req.body?.osMark && conv) ? osMarkSent(conv.id, req, msg.id) : undefined
    res.json({ ok: true, via, message: msg, result, ...(os_status ? { os_status } : {}) })
  } catch (e) {
    res.status(e.status || 500).json({
      error: e.message, body: e.body,
      // Meta ka code 10 ek se zyada baaton par aata hai, aur hum sab ko 24-ghante
      // wali window keh dete the. Ek naye customer par wo jhoot ban jata tha:
      // agent ko "customer ko pehle likhna hoga" dikhta, jab ke customer ne abhi
      // likha hi tha — aur wo asal wajah dhoondhna chhod deta.
      hint: /not admins, developers or testers|pages_messaging/i.test(String(e.body ? JSON.stringify(e.body) : e.message))
        ? 'Meta app abhi review me hai, isliye seedha Meta se sirf app ke apne logon ko bheja ja sakta hai. Yeh message Chatwoot se jana chahiye tha — naye customer ki conversation map hone me chand lamhe lagte hain. Retry dabaiye.'
        : (e.code === 10 || e.subcode === 2018278)
        ? 'Outside the 24-hour messaging window — the customer must message you first.'
        : (e.status === 404 && transport === 'chatwoot')
        ? 'Chatwoot ne is customer ki conversation abhi map nahi ki — reconcile chalne dein ya customer ka naya message aane par dobara try karein.'
        : undefined,
    })
  }
})

// ---- Scheduled Follow-Ups (owner 2 Dec 2026) ----
// Chat ke Follow Up tab se: "is waqt yeh message bhejo". Settings key 'followups' me (naya
// table / DDL nahi). Worker har 30s dekhta hai; bhejne ka raasta wahi jo /api/meta/send ka
// (IG/WhatsApp hamesha Chatwoot, Messenger setting ke mutabiq). Sandbox me kuch bahar nahi jata.
// Meta ki 24-ghante wali pabandi qaim hai: customer ka aakhri message 24h se purana ho to
// Meta rok deta hai — tab status 'failed' aur wajah saaf likhi jati hai.
const FU_KEY = 'followups'
const FU_REPEAT = { once: 0, daily: 86400000, weekly: 7 * 86400000 }
const fuAll = () => (Array.isArray(getSetting(FU_KEY)) ? getSetting(FU_KEY) : [])
function fuSave(list) {
  const cut = Date.now() - 60 * 86400000                       // 60 din purane khatam-shuda hata do
  setSetting(FU_KEY, list.filter((f) => f.status === 'scheduled' || f.status === 'sending' || (Number(f.updated_at) || 0) > cut))
}
function fuPatch(id, patch) {
  const list = fuAll().map((f) => (f.id === id ? { ...f, ...patch, updated_at: Date.now() } : f))
  fuSave(list)
  return list.find((f) => f.id === id) || null
}
const fuView = (f) => ({ ...f })

app.get('/api/conversations/:id/followups', authRequired, (req, res) => {
  const cid = req.params.id
  if (!requireConvAccess(cid, req, res)) return
  const conv = findById('conversations', cid)
  const lastIn = Number(conv?.last_in_ts) || 0
  const items = fuAll().filter((f) => f.conversation_id === cid).sort((a, b) => (b.created_at || 0) - (a.created_at || 0)).map(fuView)
  res.json({ items, last_in_ts: lastIn || null, window_ends: lastIn ? lastIn + 86400000 : null, now: Date.now() })
})

app.post('/api/conversations/:id/followups', authRequired, (req, res) => {
  const cid = req.params.id
  if (!requireConvAccess(cid, req, res)) return
  const conv = findById('conversations', cid)
  if (!conv) return res.status(404).json({ error: 'Chat not found' })
  if (!/^(fb|ig|wa):/.test(String(cid)) && conv.source !== 'meta') return res.status(400).json({ error: 'Follow-ups can only be sent on Messenger, Instagram or WhatsApp chats' })
  const b = req.body || {}
  const text = String(b.text || '').trim()
  const due = Number(b.due_at)
  const repeat = Object.prototype.hasOwnProperty.call(FU_REPEAT, b.repeat) ? b.repeat : 'once'
  if (!text) return res.status(400).json({ error: 'Write the message first' })
  if (text.length > 2000) return res.status(400).json({ error: 'Message is too long (2000 characters max)' })
  if (!Number.isFinite(due) || due < Date.now() - 60000) return res.status(400).json({ error: 'Pick a time in the future' })
  if (due > Date.now() + 90 * 86400000) return res.status(400).json({ error: 'Pick a time within the next 90 days' })
  const f = {
    id: `fu-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    conversation_id: cid,
    customer: conv.name || '',
    channel: conv.channel || '',
    text,
    template: String(b.template || '').slice(0, 120) || null,
    due_at: due,
    tz: String(b.tz || '').slice(0, 60) || null,
    repeat,
    skip_if_reply: b.skip_if_reply !== false,
    status: 'scheduled',
    sent_count: 0,
    agent_id: req.user?.id ?? null,
    agent: agentName(req),
    created_at: Date.now(),
    updated_at: Date.now(),
  }
  fuSave([...fuAll(), f])
  res.json({ ok: true, item: fuView(f) })
})

app.post('/api/followups/:id/cancel', authRequired, (req, res) => {
  const f = fuAll().find((x) => x.id === req.params.id)
  if (!f) return res.status(404).json({ error: 'Follow-up not found' })
  if (!requireConvAccess(f.conversation_id, req, res)) return
  if (f.status !== 'scheduled') return res.status(400).json({ error: `Already ${f.status}` })
  res.json({ ok: true, item: fuView(fuPatch(f.id, { status: 'cancelled', cancelled_by: agentName(req) })) })
})

// Asal bhejna — /api/meta/send jaisa hi raasta, magar request ke baghair (worker se).
async function fuDeliver(f) {
  const conv = findById('conversations', f.conversation_id)
  if (!conv) throw new Error('Chat no longer exists')
  const recipientId = conv.meta_recipient_id || String(conv.id).split(':')[1]
  const isWa = /whatsapp/i.test(String(conv.channel || '')) || String(conv.id).startsWith('wa:')
  const isIg = isWa || String(conv.channel || '').toLowerCase().includes('insta') || String(conv.id).startsWith('ig:')
  const transport = isIg ? 'chatwoot' : String(getSetting('messaging_transport') || 'meta').toLowerCase()
  let result, via = 'meta'
  if (process.env.CRM_SANDBOX === '1') { result = {}; via = 'sandbox' }
  else if (transport === 'chatwoot' && cwEnabled()) {
    try { result = await cwSendToPsid(recipientId, f.text); via = 'chatwoot' }
    catch (cwErr) {
      if (isWa) throw cwErr
      result = await meta().sendText(recipientId, f.text); via = 'meta'
    }
  } else {
    result = await meta().sendText(recipientId, f.text)
  }
  const now = Date.now()
  const msg = saveMessage({
    id: `${f.id}-${(f.sent_count || 0) + 1}`,
    conversation_id: conv.id, dir: 'out', text: f.text, time: nowTime(), ts: now, via,
    agent: f.agent || 'Agent', followup_id: f.id,
  })
  if (via === 'chatwoot' && result?.id) linkMetaMid(msg.id, result.chatwoot_conversation_id, result.id).catch(() => {})
  update('conversations', conv.id, { list_preview: f.text, list_time: nowTime(), last_ts: now, last_dir: 'out', last_out_ts: now, unread: 0 })
  broadcast({ type: 'message', conversationId: msg.conversation_id, message: msg })
  return { via, message_id: msg.id }
}

let fuBusy = false
async function fuTick() {
  if (fuBusy) return
  fuBusy = true
  try {
    const now = Date.now()
    const due = fuAll().filter((f) => f.status === 'scheduled' && Number(f.due_at) <= now)
    for (const f of due) {
      const conv = findById('conversations', f.conversation_id)
      // Customer ne follow-up banne ke baad (ya pichhle bheje ke baad) likh diya → chhod do.
      const since = Math.max(Number(f.created_at) || 0, Number(f.last_sent_at) || 0)
      if (f.skip_if_reply && conv && Number(conv.last_in_ts) > since) {
        fuPatch(f.id, { status: 'skipped', note: 'Customer replied before the send time' })
        continue
      }
      fuPatch(f.id, { status: 'sending' })          // dobara uthaye jane se pehle hi nishaan
      try {
        const r = await fuDeliver(f)
        const step = FU_REPEAT[f.repeat] || 0
        const count = (f.sent_count || 0) + 1
        if (step) {
          let next = Number(f.due_at) + step
          while (next <= Date.now()) next += step   // server band raha ho to pichhle din dobara nahi
          fuPatch(f.id, { status: 'scheduled', due_at: next, sent_count: count, last_sent_at: Date.now(), last_message_id: r.message_id, via: r.via, error: null })
        } else {
          fuPatch(f.id, { status: 'sent', sent_count: count, last_sent_at: Date.now(), last_message_id: r.message_id, via: r.via, error: null })
        }
        console.log('[followup] sent', f.id, f.conversation_id, r.via)
      } catch (e) {
        const raw = String(e?.body ? JSON.stringify(e.body) : e?.message || e)
        const win = (e?.code === 10 || e?.subcode === 2018278 || /24.?hour|outside.*window|2018278/i.test(raw))
        fuPatch(f.id, { status: 'failed', error: win ? 'Meta blocked it: the customer last wrote more than 24 hours ago' : String(e?.message || 'Send failed').slice(0, 300) })
        console.warn('[followup] failed', f.id, f.conversation_id, String(e?.message || e).slice(0, 200))
      }
    }
  } catch (e) { console.warn('[followup] tick:', e.message) }
  finally { fuBusy = false }
}
function startFollowUpWorker() {
  // Restart ke waqt 'sending' me atka hua: pata nahi gaya ya nahi — dobara na bhejo, agent dekh le.
  const stuck = fuAll().filter((f) => f.status === 'sending')
  for (const f of stuck) fuPatch(f.id, { status: 'failed', error: 'Server restarted while sending — check the chat before scheduling again' })
  setInterval(fuTick, 30000)
  setTimeout(fuTick, 20000)
}

// Send a FILE/IMAGE to the customer (from the chat composer's attach button).
// File base64 mein aata hai (AI-assistant jaise). Abhi Chatwoot ke raste bhejte hain.
app.post('/api/meta/send-file', authRequired, async (req, res) => {
  const { conversationId, fileName, fileType, dataBase64, text } = req.body || {}
  if (!conversationId || !dataBase64) return res.status(400).json({ error: 'conversationId and file required' })
  if (!requireConvAccess(conversationId, req, res)) return
  const conv = findById('conversations', conversationId)
  const recipientId = conv?.meta_recipient_id || String(conversationId).split(':')[1]
  if (!recipientId) return res.status(400).json({ error: 'unknown conversation' })

  const b64 = String(dataBase64).replace(/^data:[^;]+;base64,/, '')
  const buffer = Buffer.from(b64, 'base64')
  const isImg = String(fileType || '').startsWith('image/')

  const isIg = /whatsapp/i.test(String(conv?.channel || '')) || String(conversationId || '').startsWith('wa:')
    || String(conv?.channel || '').toLowerCase().includes('insta') || String(conversationId || '').startsWith('ig:')
  const transport = isIg ? 'chatwoot' : String(getSetting('messaging_transport') || 'meta').toLowerCase()
  try {
    let result, via = 'meta'
    if (transport === 'chatwoot' && cwEnabled()) {
      result = await cwSendFileToPsid(recipientId, { buffer, fileName, mimeType: fileType, caption: text })
      via = 'chatwoot'
    } else {
      // File send abhi sirf Chatwoot se (Meta app dev-mode). Transport chatwoot karein.
      const e = new Error('File bhejne ke liye messaging transport Chatwoot hona chahiye'); e.status = 400; throw e
    }
    // Bheji file ki apni copy PG mein SYNC save karo (Chatwoot ka URL browser mein load nahi hota).
    // Message ka attachment `name` = artwork_no rakho — chat image ise PG se serve karega
    // (/api/artwork-file?name=<artwork_no>), taaki chat mein hamesha dikhe.
    let artworkNo = null
    try {
      artworkNo = await storeArtworkBytes({ ref: `out:file:${Date.now()}#0`, convRef: conv?.id || conversationId,
        buffer, fileName, fileType })
    } catch (capErr) { console.warn('[send-file] PG save failed:', capErr.message) }
    // url: null rakho — Chatwoot ka attachment URL browser mein load nahi hota. Chat image
    // `name` (artwork_no) se PG endpoint /api/artwork-file se serve karega (hamesha dikhega).
    const msg = saveMessage({
      id: req.body?.clientId || undefined,   // clientId = message id -> frontend id se match, no duplicate
      conversation_id: conv?.id || conversationId, dir: 'out', text: text || '',
      attachments: [{ type: isImg ? 'image' : 'file', url: null, name: artworkNo || fileName }],
      time: nowTime(), ts: Number(req.body?.clientTs) || Date.now(), via, agent: agentName(req),
    })
    if (via === 'chatwoot' && result?.id) linkMetaMid(msg.id, result.chatwoot_conversation_id, result.id).catch(() => {})
    if (conv) update('conversations', conv.id, { list_preview: isImg ? '📷 Photo' : `📎 ${fileName}`, list_time: nowTime(), last_ts: Date.now(), last_dir: 'out', last_out_ts: Date.now() })
    broadcast({ type: 'message', conversationId: msg.conversation_id, message: msg })
    res.json({ ok: true, via, message: msg })
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message })
  }
})

// Agent ne CRM me kisi message par emoji reaction lagayi/hataayi (toggle).
// NOTE: Meta ka public API Page->customer reaction support nahi karta, isliye ye
// CRM-internal hai (sirf agents ko dikhta). Customer ki Meta reactions webhook se aati hain.
app.post('/api/messages/:id/react', authRequired, (req, res) => {
  const { emoji } = req.body || {}
  if (!emoji) return res.status(400).json({ error: 'emoji required' })
  const m = findById('messages', req.params.id)
  if (!m) return res.status(404).json({ error: 'message not found' })
  if (!requireConvAccess(m.conversation_id, req, res)) return
  const me = agentName(req) || 'Agent'
  let rx = Array.isArray(m.reactions) ? [...m.reactions] : []
  const i = rx.findIndex((x) => x.actor === 'agent' && x.by === me && x.emoji === emoji)
  if (i >= 0) rx.splice(i, 1)                                   // same emoji dobara -> hatao (toggle)
  else rx.push({ emoji, actor: 'agent', by: me, ts: Date.now() })
  const up = update('messages', m.id, { reactions: rx })
  broadcast({ type: 'message', conversationId: m.conversation_id, message: up })
  if (m.dir === 'in') {
    const conv = findById('conversations', m.conversation_id)
    const mineLeft = rx.some((x) => x.actor === 'agent')
    let patch = null
    if (i < 0) patch = { unread: 0, acked_ts: Date.now(), acked_by: me, acked_emoji: emoji, acked_msg: String(m.id), acked_reason: null }
    else if (conv && String(conv.acked_msg || '') === String(m.id) && !mineLeft) patch = { acked_ts: null, acked_by: null, acked_emoji: null, acked_msg: null, acked_reason: null }
    if (patch && conv) {
      const c2 = update('conversations', conv.id, patch)
      if (c2) broadcast({ type: 'conversation', conversation: c2 })
      chatWaitCache.at = 0
    }
  }
  res.json({ ok: true, message: up })
})

// Manual lookup: pull a sender into the inbox by PSID/IGSID
app.post('/api/meta/lookup', authRequired, async (req, res) => {
  const { recipientId, channel } = req.body || {}
  if (!recipientId) return res.status(400).json({ error: 'recipientId required' })
  try {
    const client = meta()
    let profile = {}
    try {
      profile = channel === 'Instagram'
        ? await client.getInstagramProfile(recipientId)
        : await client.getMessengerProfile(recipientId)
    } catch { /* profile may be unavailable; create with fallback name */ }
    const conv = await upsertMetaConversation(channel || 'Facebook', recipientId, profile)
    broadcast({ type: 'conversation', conversation: conv })
    res.json(conv)
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, body: e.body })
  }
})

// ------------------------------------------------------------
// API polling (no webhook needed): every 10s pull conversations +
// messages from the Graph API, store new ones, and push them to the
// inbox over SSE. Good for testing without a public webhook URL.
// ------------------------------------------------------------
const fmtTimeFromISO = (iso) => {
  try { return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) }
  catch { return nowTime() }
}

// Auto lead-capture: every conversation becomes a lead in the sales pipeline.
const LEAD_CHANNEL_AV = {
  Facebook:  'bg-blue-600',
  Instagram: 'bg-gradient-to-br from-amber-400 via-rose-500 to-fuchsia-600',
  WhatsApp:  'bg-emerald-500',
  Email:     'bg-slate-700',
}
function ensureLeadForConversation(conv) {
  if (!conv || findById('leads', conv.id)) return false  // idempotent — one lead per conversation
  const d = conv.created_at ? new Date(conv.created_at) : new Date()
  insert('leads', {
    id: conv.id,
    name: conv.name,
    initials: conv.initials,
    av: LEAD_CHANNEL_AV[conv.channel] || 'bg-brand-600',
    badge: null,
    company: conv.company || '',
    source: conv.channel || 'Meta',
    product: '',
    units: '',
    pipeline: 'New Lead',
    pipelineCls: 'text-violet-700',
    score: 50,
    status: 'New',
    statusCls: 'bg-sky-50 text-sky-700',
    value: 0,
    agent: conv.assigned_to || '',
    created: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
    createdTime: d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }),
    conversation_id: conv.id,
    source_type: 'meta',
    // Updated2 format (Decoinks-Database-Tables-Updated2.xlsx `lead` table)
    lead_stage: 'New Lead',
    lead_status: 'Active',
    priority: 'Medium',
    source_platform: conv.channel || 'Meta',
    instagram_id: /insta/i.test(conv.channel || '') ? (conv.meta_recipient_id || null) : null,
    facebook_id: /face/i.test(conv.channel || '') ? (conv.meta_recipient_id || null) : null,
    last_contact_at: conv.last_ts || conv.created_at || new Date().toISOString(),
  })
  return true
}

// Backfill: convert every existing conversation into a lead (one-time / on demand).
app.post('/api/leads/backfill', authRequired, async (req, res) => {
  let created = 0
  for (const conv of getAll('conversations')) if (ensureLeadForConversation(conv)) created++
  await flush()
  res.json({ ok: true, created, totalLeads: getAll('leads').length })
})

// Create a customer record for a conversation (idempotent — one per conversation).
function ensureCustomerForConversation(conv) {
  const id = `cust:${conv.id}`
  if (!conv || findById('customers', id)) return false
  const d = conv.created_at ? new Date(conv.created_at) : new Date()
  insert('customers', {
    id,
    name: conv.name || 'Unknown',
    company: conv.company || '',
    channel: conv.channel || 'Meta',
    phone: conv.phone || '',
    email: '',
    initials: conv.initials || (conv.name || '?').slice(0, 2).toUpperCase(),
    avatar: conv.avatar_bg || 'bg-brand-100 text-brand-700',
    tier: 'Bronze',
    type: 'Lead',
    orders: 0,
    spend: 0,
    health: 100,
    healthLabel: 'New',
    owner: conv.assigned_to || '',
    role: conv.assigned_to ? 'Agent' : '',
    loc: '',
    lastOrder: '—',
    activityAgo: conv.list_time || '',
    activityDaysAgo: '',
    created: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
    conversation_id: conv.id,
    customer_id: conv.customer_id || '',
    source_type: 'meta',
  })
  return true
}

// Backfill customers from conversations + remove old demo/seed customers (not from Meta).
app.post('/api/customers/backfill', authRequired, async (req, res) => {
  // 1) delete demo/seed customers (anything not created from a Meta conversation)
  let removed = 0
  for (const c of [...getAll('customers')]) {
    if (c.source_type !== 'meta') { remove('customers', c.id); removed++ }
  }
  // 2) create a real customer for each conversation
  let created = 0
  for (const conv of getAll('conversations')) if (ensureCustomerForConversation(conv)) created++
  await flush()
  res.json({ ok: true, removed, created, totalCustomers: getAll('customers').length })
})

// Normalize Meta attachments → [{ type:'image'|'video'|'file', url, name }].
// Conversations API: attachments.data[{ image_data:{url,preview_url}, video_data, file_url }]
// Webhook: attachments[{ type, payload:{ url } }]
function metaAttachments(att) {
  const list = Array.isArray(att) ? att : (att?.data || [])
  return list.map((a) => {
    if (a.payload || a.type) {            // webhook shape
      return a.payload?.url ? { type: a.type || 'file', url: a.payload.url, name: '' } : null
    }
    const url = a.image_data?.url || a.image_data?.preview_url || a.video_data?.url || a.file_url || null
    const type = a.video_data ? 'video' : a.image_data ? 'image' : 'file'
    return url ? { type, url, name: a.name || '' } : null
  }).filter(Boolean)
}
const attachPreview = (atts) => atts?.length ? (atts[0].type === 'image' ? '📷 Photo' : atts[0].type === 'video' ? '🎥 Video' : '📎 Attachment') : ''

let metaSyncRunning = false
async function syncMetaConversations() {
  const token = metaToken()
  if (!token || metaSyncRunning) return { skipped: true }
  metaSyncRunning = true
  const pageId = metaPageId()
  const igId = metaIgId()
  let client = new MetaClient(token)
  const platforms = [['messenger', 'Facebook', 'fb'], ['instagram', 'Instagram', 'ig']]
  let newMessages = 0

  // Fetch with one automatic token-refresh + retry on an expired/invalid token.
  const fetchConvos = async (platform) => {
    try { return await client.getConversations(platform) }
    catch (e) {
      if (e.code === 190 && await tryRefreshMetaToken()) {
        client = new MetaClient(metaToken())
        return await client.getConversations(platform)
      }
      throw e
    }
  }

  try {
    for (const [platform, channel, prefix] of platforms) {
      if (platform === 'instagram' && !igId) continue
      let data
      try { data = await fetchConvos(platform) }
      catch (e) { console.warn(`[meta sync ${platform}] ${e.message}`); continue }

      // Dedup ke liye saare message ek baar Set me (neeche har Meta message par poore 86k
      // messages me do baar dhoondhna padta tha — har 5 second, ~1,250 messages).
      const known = new Set()
      const byId = new Map()
      for (const x of getAll('messages')) {
        known.add(`id|${x.id}`)
        byId.set(String(x.id), x)
        if (x.mid) known.add(`mid|${x.conversation_id}|${x.mid}`)
      }
      // Saved tasveer ka Facebook link (oe = expiry, hex seconds) 3 din se kam bacha ho, ya
      // tasveeron ki ginti badli ho — tabhi naya link likho. Warna purana message mat chhuo.
      const attsNeedRefresh = (oldA, newA) => {
        const a = Array.isArray(oldA) ? oldA : [], b = Array.isArray(newA) ? newA : []
        if (a.length !== b.length) return true
        const soon = Date.now() + 3 * 24 * 3600 * 1000
        return a.some((x) => {
          const oe = x?.url ? /[?&]oe=([0-9a-f]+)/i.exec(x.url) : null
          return !!oe && parseInt(oe[1], 16) * 1000 < soon
        })
      }

      for (const c of (data?.data || [])) {
        const parts = c.participants?.data || []
        const other = parts.find(p => String(p.id) !== pageId && String(p.id) !== igId) || parts[0]
        if (!other) continue
        const convId = `${prefix}:${other.id}`
        if ((getSetting('deleted_conversations') || []).includes(convId)) continue  // user deleted this lead — don't re-create

        let conv = findById('conversations', convId)
        if (!conv) {
          conv = await upsertMetaConversation(channel, other.id, { name: other.name })
          broadcast({ type: 'conversation', conversation: conv })
        }
        ensureLeadForConversation(conv)  // auto lead-capture (idempotent)
        ensureCustomerForConversation(conv)  // auto customer-capture (idempotent)

        const msgs = (c.messages?.data || []).slice().reverse() // oldest → newest
        let lastText = conv.list_preview, lastTime = conv.list_time, lastDir = conv.last_dir, added = false
        let lastOutTs = conv.last_out_ts || 0, lastInTs = conv.last_in_ts || 0
        let newIn = 0                   // customer ke naye message — inhi par nishaan lagta hai
        for (const m of msgs) {
          const fromId = String(m.from?.id || '')
          const dir = (fromId === pageId || fromId === igId) ? 'out' : 'in'
          const atts = metaAttachments(m.attachments)
          const txt = m.message || ''
          const ts = Date.parse(m.created_time) || Date.now()   // ASLI FB time — sort isi se
          if (dir === 'out' && ts > lastOutTs) lastOutTs = ts        // hamra last reply kab gaya
          else if (dir === 'in' && ts > lastInTs) lastInTs = ts      // customer ka last message

          // OUTGOING (Meta Business Suite / AI se bheja) bhi ab CRM mein aata hai, taaki agent ke
          // bheje replies bhi dikhein. CRM-se-bheje (Chatwoot) ka echo duplicate na bane: mid ya
          // (same conv + same text + ~15 min) se dedup.
          // Pehle se saved (id/mid) — dobara save NAHI. Har save 86k messages chhaanta tha aur
          // auto-tag, artwork capture, Qdrant sab dobara chalte the. Poller har cycle ~1,250 purane
          // messages ke saath yahi karta tha, aur backend har 10-20 second 9-15 second tak ruk jata tha.
          if (known.has(`id|${m.id}`) || known.has(`mid|${convId}|${m.id}`)) {
            const old = byId.get(String(m.id))
            if (old && ((txt && (old.text || '') !== txt) || attsNeedRefresh(old.attachments, atts))) update('messages', old.id, { text: txt || old.text, attachments: atts })
            continue
          }
          if (dir === 'out') {
            const k = knownOutgoing(convId, m.id, txt, ts, atts.length > 0)
            if (k?.skip) continue
            if (k?.link) { const ex = findById('messages', k.link); if (ex && !ex.mid) update('messages', k.link, { mid: m.id }); continue }
            const stored = saveMessage({ id: m.id, mid: m.id, conversation_id: convId, dir: 'out', text: txt, attachments: atts, time: fmtTimeFromISO(m.created_time), ts, via: 'meta' })
            added = true; newMessages++
            lastText = stored.text || attachPreview(atts); lastTime = stored.time; lastDir = 'out'
            broadcast({ type: 'message', conversationId: convId, message: stored })
            continue
          }

          // INCOMING — dedup id/mid se (warna poller dobara insert karke duplicate + order scramble kare).
          const stored = saveMessage({ id: m.id, mid: m.id, conversation_id: convId, dir, text: txt, attachments: atts, time: fmtTimeFromISO(m.created_time), ts, via: 'meta' })
          known.add(`id|${m.id}`); known.add(`mid|${convId}|${m.id}`); byId.set(String(stored.id), stored)
          added = true; newMessages++
          if (dir === 'in') newIn++          // customer ka naya message
          lastText = stored.text || attachPreview(atts); lastTime = stored.time; lastDir = dir
          broadcast({ type: 'message', conversationId: convId, message: stored })
        }
        // Track last-activity timestamp so the inbox can sort newest-first.
        const lastTs = c.updated_time ? Date.parse(c.updated_time) : (conv.last_ts || null)
        const patch = { last_ts: lastTs }
        if (lastOutTs && lastOutTs !== conv.last_out_ts) patch.last_out_ts = lastOutTs
        if (lastInTs && lastInTs !== conv.last_in_ts) patch.last_in_ts = lastInTs
        if (added) { patch.list_preview = lastText; patch.list_time = lastTime; patch.last_dir = lastDir }
        // Nishaan us baat par lagta hai ke customer ka message be-jawab hai.
        // Isliye sab se nayi baat dekhi jati hai: agar aakhri message HAMARA hai
        // to jawab ja chuka — chahe kisi ne CRM se diya ho, Meta se, ya Chatwoot
        // se — aur nishaan hat jata hai. Pehle wo sirf chat KHOLNE par hatta tha,
        // isliye jawab de dene ke baad bhi badge laga rehta tha.
        if (lastOutTs && lastOutTs >= lastInTs) patch.unread = 0
        else if (newIn) patch.unread = (findById('conversations', convId)?.unread || 0) + newIn
        const updated = update('conversations', convId, patch)
        if (updated && (added || updated.last_ts !== conv.last_ts)) {
          broadcast({ type: 'conversation', conversation: updated })
        }
      }
    }
  } finally { metaSyncRunning = false }
  return { newMessages }
}

// ── Instagram promotion: Chatwoot shadow ke IG messages → CRM conversations (ig:) ──────────
// IG sirf Chatwoot pe connected hai (CRM ka Meta app IG DM nahi pull kar pata). Reconcile IG ko
// shadow me laata hai; ye function unhe inbox me dikhne wali ig: convs me badalta hai. Reply
// Chatwoot ke through jaata hai (send route transport='chatwoot' → cwSendToPsid(igsid)).
async function promoteInstagramFromShadow() { return promoteChatwootChannel('Instagram') }
async function promoteWhatsappFromShadow() { return promoteChatwootChannel('WhatsApp') }
async function promoteChatwootChannel(channel) {
  if (!cwEnabled()) return { promoted: 0, newMsgs: 0 }
  const isWa = channel === 'WhatsApp', prefix = isWa ? 'wa' : 'ig'
  let convs
  try {
    convs = isWa
      ? (await cwWhatsappConversations()).map((c) => ({ ...c, igsid: String(c.phone || '').replace(/^\+/, '') || null }))
      : await cwInstagramConversations()
  } catch (e) { console.warn(`[${prefix} promote] fetch:`, e.message); return { promoted: 0, newMsgs: 0 } }
  const deleted = new Set(getSetting('deleted_conversations') || [])
  // Dedup ke liye saare message ek baar Set me. Pehle har Chatwoot message par poore
  // 86k messages me DO baar ek-ek karke dhoondha jata tha (findById + find) — ~3,000
  // Instagram messages × 172k tulna har 2 minute. Us beech backend ~14 second tak
  // ruka rehta tha aur har agent ki chat, inbox aur leads request wahin atak jaati.
  const known = new Set()
  for (const x of getAll('messages')) {
    known.add(`id|${x.id}`)
    if (x.mid) known.add(`mid|${x.conversation_id}|${x.mid}`)
  }
  let promoted = 0, newMsgs = 0
  for (const c of convs) {
    if (!c.igsid) continue                                  // reply routing ke liye igsid zaroori
    const convId = `${prefix}:${c.igsid}`
    if (deleted.has(convId)) continue
    let conv = findById('conversations', convId)
    if (!conv) { conv = await upsertMetaConversation(channel, c.igsid, { name: c.name }); promoted++; broadcast({ type: 'conversation', conversation: conv }) }
    else if (isWa && isPlaceholderName(conv.name) && c.name) applyRealName(convId, c.name)
    ensureLeadForConversation(conv); ensureCustomerForConversation(conv)
    let lastText = conv.list_preview, lastTime = conv.list_time, lastDir = conv.last_dir, added = false
    let lastOutTs = conv.last_out_ts || 0, lastInTs = conv.last_in_ts || 0, lastTs = conv.last_ts || 0
    let newIn = 0                     // customer ke naye message — inhi par nishaan lagta hai
    for (const m of (c.messages || [])) {
      const mid = String(m.mid)
      if (known.has(`id|${mid}`) || known.has(`mid|${convId}|${mid}`)) continue   // dedup
      known.add(`id|${mid}`); known.add(`mid|${convId}|${mid}`)
      let atts = []
      try { atts = Array.isArray(m.atts) ? m.atts : (m.atts ? JSON.parse(m.atts) : []) } catch { atts = [] }
      // Har image ko ek stable `name` do (FB "image-<id>" jaisa) — isse chat + Files tab PG copy
      // se serve karti hai (/api/artwork-file?name=), aur artwork-capture folder bhi banata hai.
      atts = atts.map((a) => (a && (a.type === 'image' || String(a.type || '').startsWith('image')) && !a.name)
        ? { ...a, type: 'image', name: `image-${a.id || Math.abs([...String(a.url || '')].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) | 0, 7))}` }
        : a)
      const ts = Date.parse(m.ts) || Date.now()
      const dir = m.dir === 'out' ? 'out' : 'in'
      const stored = saveMessage({ id: mid, mid, conversation_id: convId, dir, text: m.text || '', attachments: atts, time: fmtTimeFromISO(m.ts), ts, via: 'chatwoot' })
      added = true; newMsgs++
      if (dir === 'out' && ts > lastOutTs) lastOutTs = ts
      else if (dir === 'in' && ts > lastInTs) lastInTs = ts
      if (dir === 'in') newIn++
      if (ts > lastTs) lastTs = ts
      lastText = stored.text || attachPreview(atts); lastTime = stored.time; lastDir = dir
      broadcast({ type: 'message', conversationId: convId, message: stored })
    }
    if (added) {
      // Customer ne likha hai to chat par nishaan lag jaye, jaise Meta me lagta hai.
      // Ye ginti pehle sirf purane ManyChat raste me barhti thi, jo ab chalta hi
      // nahi — isliye Facebook aur Instagram ke message chup-chaap aate the.
      //
      // Aur agar aakhri message hamara hai to nishaan hat jata hai: jawab ja chuka,
      // chahe kisi bhi agent ne kahin se bhi diya ho.
      const patch = { last_ts: lastTs, last_out_ts: lastOutTs, last_in_ts: lastInTs, list_preview: lastText, list_time: lastTime, last_dir: lastDir }
      if (lastOutTs && lastOutTs >= lastInTs) patch.unread = 0
      else if (newIn) patch.unread = (findById('conversations', convId)?.unread || 0) + newIn
      const updated = update('conversations', convId, patch)
      if (updated) broadcast({ type: 'conversation', conversation: updated })
    }
  }
  if (promoted || newMsgs) console.log(`${isWa ? '🟢 WhatsApp' : '📸 Instagram'} promote: +${promoted} convs, +${newMsgs} messages`)
  return { promoted, newMsgs }
}
// Customer DP (profile pic) — Chatwoot ke avatars (sender.thumbnail) ko CRM conv.avatar_url par
// set karo (fb:/ig:<psid>). CRM ka Meta app DP fetch nahi kar sakta, Chatwoot kar leta hai.
async function syncAvatarsFromShadow() {
  if (!cwEnabled()) return { set: 0 }
  let rows
  try { rows = await cwContactAvatars() } catch (e) { console.warn('[avatars]', e.message); return { set: 0 } }
  let set = 0
  for (const { psid, avatar } of rows) {
    if (!psid || !avatar) continue
    for (const prefix of ['fb', 'ig', 'wa']) {
      const convId = `${prefix}:${psid}`
      const conv = findById('conversations', convId)
      if (conv && conv.avatar_url !== avatar) {
        const updated = update('conversations', convId, { avatar_url: avatar })
        if (updated) { broadcast({ type: 'conversation', conversation: updated }); set++ }
      }
    }
  }
  if (set) console.log(`🖼️  customer DPs set: ${set}`)
  return { set }
}

// Ek jagah — conversation, uska lead aur uska customer, teenon par naya naam.
function applyRealName(convId, name) {
  const clean = String(name || '').trim()
  if (!clean || isPlaceholderName(clean)) return false
  const conv = findById('conversations', convId)
  if (!conv || !isPlaceholderName(conv.name)) return false   // asli naam par haath nahi lagta
  const initials = initialsOf(clean)
  const updated = update('conversations', convId, { name: clean, initials })
  if (updated) broadcast({ type: 'conversation', conversation: updated })
  if (findById('leads', convId)) update('leads', convId, { name: clean, initials })
  const custId = `cust:${convId}`
  if (findById('customers', custId)) update('customers', custId, { name: clean, initials })
  return true
}

// Customer ka naam — DP ki tarah, Chatwoot se baad me aa kar baith jata hai.
// Sirf un par chalta hai jin ka naam abhi "Messenger user" / "Instagram user" hai.
async function syncNamesFromShadow() {
  if (!cwEnabled()) return { set: 0 }
  let rows
  try { rows = await cwContactNames() } catch (e) { console.warn('[names]', e.message); return { set: 0 } }
  let set = 0
  for (const { psid, name } of rows) {
    if (!psid || !name) continue
    for (const prefix of ['fb', 'ig']) {
      if (applyRealName(`${prefix}:${psid}`, name)) set++
    }
  }
  if (set) console.log(`🏷️  customer names set: ${set}`)
  return { set }
}
let igPromoteOn = false
function startInstagramPromote(intervalMs = 2 * 60 * 1000) {
  if (igPromoteOn || !cwEnabled()) return
  igPromoteOn = true
  const tick = () => {
    promoteInstagramFromShadow().catch((e) => console.warn('[ig promote]', e.message))
      .then(() => promoteWhatsappFromShadow()).catch((e) => console.warn('[wa promote]', e.message))
    syncAvatarsFromShadow().catch((e) => console.warn('[avatars]', e.message))
    syncNamesFromShadow().catch((e) => console.warn('[names]', e.message))
  }
  setTimeout(tick, 20000)          // boot ke ~20s baad (data load hone ke baad)
  setInterval(tick, intervalMs)    // phir har 2 min (reconcile shadow bharता hai, ye promote + DP karta hai)
  console.log('📸 Instagram promote + DP worker started')
}

let metaPollTimer = null
function startMetaPolling() {
  if (metaPollTimer) clearInterval(metaPollTimer)
  metaPollTimer = setInterval(() => { syncMetaConversations().catch(() => {}) }, 5000)
  console.log('🔄 Meta API polling every 5s (pull mode)')
}

// Manual trigger (also used right after connecting)
app.post('/api/meta/sync', authRequired, async (req, res) => {
  try { res.json(await syncMetaConversations()) }
  catch (e) { res.status(e.status || 500).json({ error: e.message, body: e.body }) }
})

// Webhook verification (Meta calls this once with a challenge when you save the URL)
app.get('/api/webhooks/meta', (req, res) => {
  const mode = req.query['hub.mode']
  const token = req.query['hub.verify_token']
  const challenge = req.query['hub.challenge']
  const expected = getSetting('meta_verify_token') || 'technocas-meta-verify'
  if (mode === 'subscribe' && token === expected) return res.status(200).send(challenge)
  return res.sendStatus(403)
})

// Webhook receiver: Messenger (object "page") + Instagram (object "instagram").
// Meta reaction type-name -> emoji (jab webhook me raw emoji na aaye).
const REACTION_EMOJI = { love: '❤️', like: '👍', haha: '😆', wow: '😮', sad: '😢', angry: '😠', dislike: '👎', other: '❤️' }

// Click-to-Messenger AD referral -> chat me "is ad ka reply hai" banner ke liye normalize.
// Meta referral shape: { ref, source, type, ad_id, ads_context_data:{ ad_title, photo_url, ... } }
// Ad ka apna unwan, matn aur tasveer — wahi jo customer ne dekha tha. Ad manager ka
// andaruni naam ("2026 aug 24 tshirt") customer ke liye bemani hai. Ek ad ki maloomat
// ek baar aati hai aur settings me mehfooz rehti hai.
async function adInfo(adId) {
  if (!adId) return null
  const key = `ad_info:${adId}`
  const cached = getSetting(key)
  if (cached && (cached.headline || cached.miss)) return cached.miss ? null : cached
  const token = String(getSetting('meta_page_token') || '').trim()
  if (!token) return null
  try {
    const url = `https://graph.facebook.com/v21.0/${adId}?fields=name,creative{name,thumbnail_url,image_url,object_story_spec,asset_feed_spec}`
      + `&access_token=${encodeURIComponent(token)}`
    const j = await (await fetch(url, { signal: AbortSignal.timeout(30000) })).json()
    if (j.error) { setSetting(key, { miss: true, at: Date.now() }); return null }
    const c = j.creative || {}
    const link = c.object_story_spec?.link_data || c.object_story_spec?.video_data || {}
    const feed = c.asset_feed_spec || {}
    const info = {
      headline: link.name || feed.titles?.[0]?.text || c.name || j.name || '',
      body: link.message || feed.bodies?.[0]?.text || '',
      image: link.picture || c.thumbnail_url || c.image_url || '',
      ad_name: j.name || '',
      at: Date.now(),
    }
    if (!info.headline && !info.body) { setSetting(key, { miss: true, at: Date.now() }); return null }
    setSetting(key, info)
    return info
  } catch { return null }
}

// Chat par jo ad chipka hai usay uske apne alfaz de do (jitni der me Meta jawab de).
async function enrichAdReferral(convId) {
  const c = findById('conversations', convId)
  const ref = c?.ad_referral
  if (!ref?.ad_id || ref.headline) return
  const info = await adInfo(ref.ad_id)
  if (!info) return
  const up = update('conversations', convId, { ad_referral: { ...ref, headline: info.headline || ref.title, body: info.body || '', thumbnail: ref.thumbnail || info.image || null, ad_name: info.ad_name || ref.title } })
  if (up) broadcast({ type: 'conversation', conversation: up })
}

function extractReferral(referral) {
  if (!referral) return null
  const ad = referral.ads_context_data || {}
  return {
    title: ad.ad_title || (referral.ref ? String(referral.ref).slice(0, 80) : 'an ad'),
    thumbnail: ad.photo_url || null,
    ad_id: referral.ad_id || null,
    ref: referral.ref || null,
    source: referral.source || null,
    ts: Date.now(),
  }
}

// Event sach me Meta se aaya? App secret se banaya gaya signature hi iska saboot hai.
// Yeh raasta bina login ke khula hai, warna koi bhi jhoote message daal sakta tha.
function metaSignatureOk(req) {
  const secret = String(getSetting('meta_app_secret') || '').trim()
  const header = String(req.get('x-hub-signature-256') || '')
  if (!secret || !req.rawBody || !header.startsWith('sha256=')) return false
  const mine = 'sha256=' + createHmac('sha256', secret).update(req.rawBody).digest('hex')
  const a = Buffer.from(header), b = Buffer.from(mine)
  return a.length === b.length && timingSafeEqual(a, b)
}

// Webhook se kya lena hai:
//   'referral' (default) — sirf "customer kis ad se aaya". Messages pehle ki tarah
//                          Chatwoot laata hai, is liye ek bhi message do baar nahi aata.
//   'full'               — messages bhi seedhe Meta se (sirf tab, jab Chatwoot band ho).
const metaWebhookMode = () => String(getSetting('meta_webhook_mode') || 'referral').toLowerCase()

app.post('/api/webhooks/meta', async (req, res) => {
  if (!metaSignatureOk(req)) return res.sendStatus(403)
  // Meta expects a fast 200; do the work but don't block on profile fetches failing.
  res.sendStatus(200)
  const body = req.body || {}
  insert('webhook_events', { source: 'meta', received_at: new Date().toISOString(), event: body })

  const channel = body.object === 'instagram' ? 'Instagram' : 'Facebook'
  const entries = Array.isArray(body.entry) ? body.entry : []

  for (const entry of entries) {
    const events = entry.messaging || entry.standby || []
    for (const ev of events) {
      // Customer ne Meta par kisi message par emoji REACTION di (messaging_reactions).
      // CRM me us message par dikhao (Meta se aayi reaction). action: 'react' | 'unreact'.
      if (ev.reaction) {
        const r = ev.reaction || {}
        const emoji = r.emoji || REACTION_EMOJI[String(r.reaction || '').toLowerCase()] || '❤️'
        // target message: apni id === Meta mid, YA stored meta_message_id (mid) === Meta mid
        const target = getAll('messages').find((m) => String(m.id) === String(r.mid) || String(m.mid) === String(r.mid))
        if (target) {
          const from = findById('conversations', target.conversation_id)?.name || 'Customer'
          let rx = Array.isArray(target.reactions) ? target.reactions.filter((x) => x.actor !== 'customer') : []
          if (String(r.action) !== 'unreact') rx.push({ emoji, actor: 'customer', by: from, ts: Date.now() })
          const up = update('messages', target.id, { reactions: rx })
          broadcast({ type: 'message', conversationId: target.conversation_id, message: up })
        }
        continue
      }
      // Ad referral (Click-to-Messenger) — standalone `referral` event ya postback ke saath
      // (jab message ke bina aaye). Message ke SAATH aaye to neeche msg.referral se handle hota.
      const standaloneRef = (ev.referral || ev.postback?.referral)
      if (standaloneRef && !ev.message) {
        const sid = ev.sender?.id
        const c = sid ? findById('conversations', `${channel === 'Instagram' ? 'ig' : 'fb'}:${sid}`) : null
        if (c) { const info = extractReferral(standaloneRef); if (info) { const up = update('conversations', c.id, { ad_referral: info, ad_referral_dismissed: false }); broadcast({ type: 'conversation', conversation: up }); enrichAdReferral(c.id).catch(() => {}) } }
        continue
      }
      const msg = ev.message
      if (!msg) continue
      const isEcho = !!msg.is_echo
      // For inbound, the other party is sender. For echoes (sent from the page /
      // Meta inbox), the other party is the recipient.
      const senderId = isEcho ? ev.recipient?.id : ev.sender?.id
      if (!senderId) continue
      const atts = metaAttachments(msg.attachments)
      const text = msg.text || ''
      if (!text && !atts.length) continue
      // Sirf-referral mode: jis message ke saath ad ki khabar na ho, use chhod do —
      // wo message Chatwoot se pehle hi aa raha hai.
      if (metaWebhookMode() !== 'full' && !(msg.referral && !isEcho)) continue

      let conv = findById('conversations', `${channel === 'Instagram' ? 'ig' : 'fb'}:${senderId}`)
      if (!conv) {
        let profile = {}
        try {
          const client = meta()
          profile = channel === 'Instagram'
            ? await client.getInstagramProfile(senderId)
            : await client.getMessengerProfile(senderId)
        } catch { /* fallback name */ }
        conv = await upsertMetaConversation(channel, senderId, profile)
        broadcast({ type: 'conversation', conversation: conv })
        ensureLeadForConversation(conv)  // auto lead-capture
        ensureCustomerForConversation(conv)  // auto customer-capture
      }

      // Ad referral message ke SAATH (naya thread Click-to-Messenger ad se) — conversation par store.
      if (msg.referral && !isEcho) {
        const info = extractReferral(msg.referral)
        if (info) { conv = update('conversations', conv.id, { ad_referral: info, ad_referral_dismissed: false }); enrichAdReferral(conv.id).catch(() => {}) }
      }

      // Sirf-referral mode me kaam yahin khatam: ad chat par chipak gaya, message Chatwoot laayega.
      if (metaWebhookMode() !== 'full') continue

      // Echo (page / Meta Business Suite se bheja outgoing) bhi CRM mein aata hai — par
      // CRM-se-bheje (Chatwoot) ka duplicate skip: mid ya same-text+time se dedup.
      if (isEcho) {
        const k = knownOutgoing(conv.id, msg.mid, text, Date.now(), atts.length > 0)
        if (k?.skip) continue
        if (k?.link) {
          const ex = findById('messages', k.link)
          // echo_mid = "is message ne ye echo le liya" — dobara koi echo isi par na chipke.
          if (ex) update('messages', k.link, { echo_mid: msg.mid, ...(ex.mid ? {} : { mid: msg.mid }) })
          continue
        }
      }

      const stored = saveMessage({
        id: msg.mid || undefined,      // dedupe by Meta message id
        conversation_id: conv.id,
        dir: isEcho ? 'out' : 'in',
        text,
        attachments: atts,
        time: nowTime(),
        ts: Date.now(),
        via: 'meta',
      })
      const patch = { list_preview: text || attachPreview(atts), list_time: nowTime(), last_ts: Date.now(), last_dir: isEcho ? 'out' : 'in', [isEcho ? 'last_out_ts' : 'last_in_ts']: Date.now() }
      if (!isEcho) patch.unread = (conv.unread || 0) + 1
      const updated = update('conversations', conv.id, patch)
      broadcast({ type: 'message', conversationId: conv.id, message: stored })
      broadcast({ type: 'conversation', conversation: updated })
    }
  }
})

// Mark a conversation as read (clears the unread badge)
app.post('/api/conversations/:id/read', authRequired, (req, res) => {
  if (!requireConvAccess(req.params.id, req, res)) return
  const conv = update('conversations', req.params.id, { unread: 0 })
  if (!conv) return res.status(404).json({ error: 'conversation not found' })
  broadcast({ type: 'conversation', conversation: conv })
  res.json(conv)
})

/* Jitni chats is shakhs ko nazar aati hain, sab parh li gayin.
   Pehra wahi jo list par hai: apni assigned se bahar, ya cold lead, kisi aur
   ki chat yahan se nahi chhui ja sakti. */
app.post('/api/conversations/read-all', authRequired, async (req, res) => {
  const seeAll = reqCan(req, 'cap:view_all_chats')
  const assignments = getAssignments()
  const uid = String(req.user?.id || '_')
  let convs = getAll('conversations').filter((c) => (Number(c.unread) || 0) > 0)
  if (!seeAll) convs = convs.filter((c) => asIds(assignments[String(c.id)]).includes(uid))
  if (!canSeeCold(req)) convs = convs.filter((c) => !isColdConv(c))
  let n = 0
  for (const c of convs) { if (update('conversations', c.id, { unread: 0 })) n++ }
  if (n) await flush()
  // Har chat par alag event nahi — safha apni poll par taaza ho jata hai.
  res.json({ ok: true, cleared: n })
})

// ── Seen / delivered ─────────────────────────────────────────────────────────
// Meta customer ke "Seen" ki khabar deta hai, magar hamara Meta webhook kuch nahi
// laata — saara traffic Chatwoot se aata hai. Chatwoot wahi khabar har bheje message
// par `status` (sent → delivered → read) bana kar rakhta hai. Yahan se wo status CRM
// message par `receipt` ban kar chadhta hai aur chat me ✓ / ✓✓ / "Seen" dikhata hai.
//
// Status sirf aage badhta hai (read ke baad delivered ki khabar aaye to bhi read hi
// rehta hai). Ek "read" customer ke pichle sab messages dhakta hai; Chatwoot unhe ek
// saath badalta hai aur har ek ka alag webhook bhejta hai, is liye ek conversation ki
// sync thodi der tal kar ek hi baar chalti hai.
const RECEIPT_RANK = { sent: 1, delivered: 2, read: 3 }
const receiptTimers = new Map()

async function syncReceiptsFor(cwConversationId) {
  const statuses = await cwOutgoingStatuses(cwConversationId)
  if (!statuses.size) return 0
  const now = Date.now()
  let changed = 0
  for (const msg of getAll('messages')) {
    if (msg.dir !== 'out' || !msg.mid) continue
    const status = statuses.get(String(msg.mid))
    if (!RECEIPT_RANK[status] || (RECEIPT_RANK[status] || 0) <= (RECEIPT_RANK[msg.receipt] || 0)) continue
    const patch = { receipt: status }
    if (status === 'read') patch.seen_at = now
    const up = update('messages', msg.id, patch)
    if (up) { changed++; broadcast({ type: 'message', conversationId: up.conversation_id, message: up }) }
  }
  return changed
}

function scheduleReceiptSync(cwConversationId, delayMs = 2500) {
  if (!cwConversationId) return
  clearTimeout(receiptTimers.get(cwConversationId))
  receiptTimers.set(cwConversationId, setTimeout(() => {
    receiptTimers.delete(cwConversationId)
    syncReceiptsFor(cwConversationId).catch((e) => console.warn('[receipts]', e.message))
  }, delayMs))
}

// Chat kholte waqt bhi ek baar puchh lo — webhook chhoot gaya ho ya purani chat ho.
app.post('/api/conversations/:id/receipts', authRequired, async (req, res) => {
  if (!requireConvAccess(req.params.id, req, res)) return
  const psid = String(req.params.id).replace(/^(fb|ig):/, '')
  try {
    const cwId = await cwConvForPsid(psid)
    if (!cwId) return res.json({ ok: true, updated: 0, reason: 'no chatwoot conversation' })
    res.json({ ok: true, updated: await syncReceiptsFor(cwId) })
  } catch (e) {
    res.json({ ok: false, error: e.message })
  }
})

// "Agent is typing" — ephemeral signal (DB me kuch save nahi hota). Sirf usi chat ke
// doosre agents ko SSE se turant bhej diya jata hai taake do agents ek saath reply na
// karein (WhatsApp-style typing dots). Note: ye CRM-agents ke beech hai — customer ka
// typing Meta webhook se nahi aata, is liye woh yahan nahi.
app.post('/api/conversations/:id/typing', authRequired, (req, res) => {
  if (!requireConvAccess(req.params.id, req, res)) return
  const state = req.body?.state === 'typing' ? 'typing' : 'stopped'
  broadcast(
    { type: 'typing', conversationId: req.params.id, userId: req.user.id, name: agentName(req), state },
    { excludeUid: req.user.id },
  )
  res.json({ ok: true })
})

// ============================================================
// Chatwoot integration — SHADOW MODE (Phase 2)
// Meta integration ko koi haath nahi lagta. Chatwoot ka message_created webhook
// yahan aata hai aur sirf public.chatwoot_shadow_messages mein save hota hai —
// production inbox/agents ko kuch nahi dikhta. Dono copies baad mein compare
// hoti hain (chatwoot-compare.mjs). Flags ke liye dekhein server/chatwoot.js.
// ============================================================
// Customer ka Facebook message Chatwoot ki khabar aate hi CRM ki chat me.
//
// Chatwoot ye khabar ~1 second me de deta hai, magar hum usse sirf shadow table me
// rakhte the aur chat Meta poller ka intezar karti thi. Poller har chakkar me 50
// conversations x 25 messages tasveeron ke bytes samet maangta hai, to ek chakkar
// ~20 second ka hota hai — asal naap me har message 20-40 second der se aaya.
//
// Jaan-boojh kar sirf itna:
//  - Sirf CUSTOMER ka message. CRM se bheja jawab bhi Chatwoot se lautta hai, magar
//    CRM usay apni id se rakhta hai — yahan daalte to jawab do baar dikhta. Wo
//    poller sambhalta hai, jiske paas uski pehchaan ki logic hai.
//  - Sirf text. saveMessage har tasveer ka artwork capture chalata hai; yahan
//    Chatwoot ke URL se hota aur poller Meta ke naam se dobara karta, to ek tasveer
//    do artwork ban jati. Tasveer poller se aati hai, bytes ke saath.
//  - Poller baad me isi message ko Meta ke mid se pehchan leta hai (Chatwoot ka
//    source_id wahi mid hai), to na dohrata hai na ginti dobara lagati hai.
async function promoteFacebookFromWebhook(p) {
  if (p?.event !== 'message_created' || p.message_type !== 'incoming') return
  const fbInbox = String(process.env.CHATWOOT_FACEBOOK_INBOX_ID || '')
  if (!fbInbox || String(p.inbox?.id ?? p.inbox_id ?? '') !== fbInbox) return
  if (Array.isArray(p.attachments) && p.attachments.length) return
  const psid = String(p.conversation?.contact_inbox?.source_id || '')
  const mid = String(p.source_id || '')
  const text = String(p.content || '')
  if (!psid || !mid || !text.trim()) return

  const convId = `fb:${psid}`
  if (new Set(getSetting('deleted_conversations') || []).has(convId)) return
  if (findById('messages', mid) || getAll('messages').find((x) => x.mid === mid && x.conversation_id === convId)) return

  let conv = findById('conversations', convId)
  const cwName = p.conversation?.meta?.sender?.name || p.sender?.name || ''
  if (!conv) { conv = await upsertMetaConversation('Facebook', psid, { name: cwName }); broadcast({ type: 'conversation', conversation: conv }) }
  ensureLeadForConversation(conv); ensureCustomerForConversation(conv)
  // Meta ka webhook pehle pahunch gaya tha to naam abhi "Messenger user" hai — ab sahi kar do.
  if (isPlaceholderName(conv.name) && applyRealName(convId, cwName)) conv = findById('conversations', convId) || conv

  const ts = Date.parse(p.created_at) || Date.now()
  const stored = saveMessage({ id: mid, mid, conversation_id: convId, dir: 'in', text, attachments: [], time: fmtTimeFromISO(p.created_at), ts, via: 'chatwoot' })
  broadcast({ type: 'message', conversationId: convId, message: stored })

  const fresh = findById('conversations', convId) || conv
  const patch = {
    list_preview: text, list_time: stored.time, last_dir: 'in',
    last_ts: Math.max(Number(fresh.last_ts) || 0, ts),
    last_in_ts: Math.max(Number(fresh.last_in_ts) || 0, ts),
  }
  // Hamara jawab is message ke BAAD ka ho to ye pehle hi jawab pa chuka — nishaan nahi.
  if (!(Number(fresh.last_out_ts) > ts)) patch.unread = (Number(fresh.unread) || 0) + 1
  const updated = update('conversations', convId, patch)
  if (updated) broadcast({ type: 'conversation', conversation: updated })
}

app.post('/api/integrations/chatwoot/webhook', async (req, res) => {
  try {
    // optional shared secret: set ho to Chatwoot webhook URL mein ?t=<secret> zaroori
    const secret = process.env.CHATWOOT_WEBHOOK_SECRET || ''
    if (secret && String(req.query.t || '') !== secret) return res.status(403).json({ error: 'bad secret' })
    // Hamare bheje message ka status badla (delivered / read) — seen sync.
    const p = req.body || {}
    if (p.event === 'message_updated') {
      res.json({ ok: true })
      if (p.message_type === 'outgoing' || p.message_type === 1) scheduleReceiptSync(p.conversation?.id)
      return
    }
    const out = await cwStoreShadow(req.body || {})
    res.json({ ok: true, ...out })                    // Chatwoot ko hamesha jaldi 200 do
    // Sirf pehli baar aane par — Chatwoot kabhi wahi webhook dobara bhejta hai.
    if (out.stored) promoteFacebookFromWebhook(req.body).catch((e) => console.warn('[chatwoot instant]', e.message))
  } catch (e) {
    console.warn('[chatwoot] webhook error:', e.message)
    res.json({ ok: false })                            // 200 hi do — warna Chatwoot retry-spam karega
  }
})

// shadow table ka hisaab (testing ke dauran nazar rakhne ke liye)
app.get('/api/integrations/chatwoot/status', authRequired, async (req, res) => {
  try {
    res.json({ enabled: cwEnabled(), shadow_mode: cwShadowMode(), send_enabled: cwSendEnabled(), stats: await cwShadowStats() })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Manual reconcile trigger — API se chhoote messages abhi bhar do (server-down ke baad).
app.post('/api/integrations/chatwoot/reconcile', authRequired, async (req, res) => {
  try {
    const hours = Number(req.body?.hours) || 12
    res.json({ ok: true, result: await cwReconcile({ sinceHours: hours }) })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Messaging transport dekho / badlo — 'meta' | 'chatwoot'. Rollback bas isko wapas 'meta' karna.
app.get('/api/integrations/messaging-transport', authRequired, (req, res) => {
  res.json({ transport: String(getSetting('messaging_transport') || 'meta').toLowerCase() })
})
app.post('/api/integrations/messaging-transport', authRequired, (req, res) => {
  const t = String(req.body?.transport || '').toLowerCase()
  if (!['meta', 'chatwoot'].includes(t)) return res.status(400).json({ error: "transport 'meta' ya 'chatwoot' hona chahiye" })
  setSetting('messaging_transport', t)
  console.log(`[send] messaging transport -> ${t}`)
  res.json({ ok: true, transport: t })
})

// Phase 5 pilot: sirf tab chalta hai jab CHATWOOT_SEND_ENABLED=true ho.
// Normal Send button Meta hi use karta rahega — ye alag developer/test route hai.
app.post('/api/integrations/chatwoot/send', authRequired, async (req, res) => {
  try {
    const { conversation_id, content } = req.body || {}
    if (!conversation_id || !content) return res.status(400).json({ error: 'conversation_id and content required' })
    res.json({ ok: true, message: await cwSendMessage(conversation_id, content) })
  } catch (e) { res.status(e.status || 500).json({ error: e.message }) }
})

// ============================================================
// Translation helper (free MyMemory API — no key needed for testing).
// Swap to Google/DeepL/Claude later for higher quality + volume.
// ============================================================
const LANG_NAME = { es: 'Spanish', en: 'English', fr: 'French', pt: 'Portuguese', ar: 'Arabic', hi: 'Hindi', ur: 'Urdu', de: 'German', it: 'Italian', zh: 'Chinese', ru: 'Russian', tr: 'Turkish', nl: 'Dutch' }

app.post('/api/translate', authRequired, async (req, res) => {
  const { text, from = 'es', to = 'en' } = req.body || {}
  if (!text || !text.trim()) return res.status(400).json({ error: 'text required' })
  if (from === to) return res.json({ translated: text })

  // Prefer OpenAI — reliable, high quality, no length limits.
  if (aiConfigured()) {
    try {
      const sys = `You are a professional translator. Translate the user's message into ${LANG_NAME[to] || to}. Output ONLY the translation — no quotes, no explanations, keep the tone natural.`
      const out = await chatText(sys, text)
      if (out) return res.json({ translated: out, via: 'openai' })
    } catch (e) { /* fall back to free service */ }
  }

  // Fallback: free MyMemory (length-limited)
  try {
    const url = new URL('https://api.mymemory.translated.net/get')
    url.searchParams.set('q', text.slice(0, 480))
    url.searchParams.set('langpair', `${from}|${to}`)
    const r = await fetch(url.toString())
    const data = await r.json()
    const translated = data?.responseData?.translatedText
    if (!translated) return res.status(502).json({ error: 'Translation service unavailable', body: data })
    res.json({ translated, via: 'mymemory' })
  } catch (e) {
    res.status(500).json({ error: `Translation failed: ${e.message}` })
  }
})

// ============================================================
// Qdrant (vector DB) — connection status + collections
// ============================================================
app.get('/api/qdrant/status', authRequired, async (req, res) => {
  if (!qdrantConfigured()) return res.json({ configured: false })
  try {
    const q = new QdrantClient()
    await q.health()
    const cols = await q.listCollections()
    res.json({
      configured: true,
      connected: true,
      url: process.env.QDRANT_URL,
      collections: (cols?.result?.collections || []).map((c) => c.name),
    })
  } catch (e) {
    res.status(e.status || 500).json({ configured: true, connected: false, error: e.message })
  }
})

// ============================================================
// AI Supervisor — real analysis (OpenAI) with Qdrant RAG
// ============================================================
app.get('/api/ai/status', authRequired, (req, res) => {
  res.json({ configured: aiConfigured(), anthropic: anthropicConfigured(), models: aiModels(), chatModels: chatModels(), qdrant: qdrantConfigured() })
})

// Live AI usage/cost since server start (in-memory; resets on restart). For visibility
// into where OpenAI credits go — per feature (tag) and per model.
app.get('/api/ai/usage', authRequired, (req, res) => {
  const u = getUsageStats()
  const round = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, +Number(v).toFixed(4)]))
  res.json({ since: u.since, calls: u.calls, totalUSD: +u.total.toFixed(4), byTagUSD: round(u.byTag), byModelUSD: round(u.byModel), model: aiModels().chat })
})

// ============================================================
// Message memory in Qdrant — every message is embedded + stored so it's
// semantically searchable and can power conversation memory / RAG.
// ============================================================
const MSG_COLLECTION = 'crm_messages'
let msgCollectionReady = false
async function ensureMsgCollection(q) {
  if (msgCollectionReady) return
  await q.ensureCollection(MSG_COLLECTION, { size: 1536 })   // text-embedding-3-small
  try { await q.createPayloadIndex(MSG_COLLECTION, 'conversation_id', 'keyword') } catch { /* already indexed */ }
  msgCollectionReady = true
}
// Stable UUID from a message id, so re-ingesting the same message updates (no dupes).
function pointId(id) {
  const h = createHash('md5').update(String(id)).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
}
// Fire-and-forget: embed one message → upsert into Qdrant. Never blocks the caller.
function ingestMessage(msg) {
  if (!msg || !msg.text || !msg.text.trim() || msg.text === '[attachment]') return
  if (!aiConfigured() || !qdrantConfigured()) return
  ;(async () => {
    try {
      const q = new QdrantClient()
      await ensureMsgCollection(q)
      const [vec] = await embed(msg.text)
      await q.upsert(MSG_COLLECTION, [{
        id: pointId(msg.id),
        vector: vec,
        payload: {
          message_id: String(msg.id),
          conversation_id: msg.conversation_id,
          dir: msg.dir, via: msg.via || '', time: msg.time || '',
          text: msg.text, created_at: msg.created_at || '',
        },
      }])
    } catch { /* best effort — message is already saved in Postgres */ }
  })()
}
// Meta se aaya OUTGOING pehle se CRM mein hai? (Meta Business Suite/AI se bheja vs CRM-se-bheja echo).
//   { skip:true }      -> bilkul wahi message pehle se hai (id/mid match) — kuch mat karo.
//   { link: <msgId> }  -> CRM-se-bheja same message mila (text+time) — usi ko mid se link karo, naya row mat banao.
//   null               -> naya external outgoing — ingest karo.
// CRM se bheje message par Meta ka mid chipka do.
//
// Meta hamare bheje har message ka "echo" wapas bhejta hai. Pehchan ke liye sirf waqt tha:
// agar agent ne usi waqt Messenger app se bhi kuch bheja hota, to echo galat message se
// jud jata aur CRM wali tasveer DO baar dikhti — aur doosri copy Facebook ke link par
// hoti, jo kuch ghante me mar jata hai (isi liye tasveer baad me gayab ho jati thi).
//
// Chatwoot hamare bheje message par Meta ka mid (`source_id`) thodi der me likh deta hai.
// Wahi mid apni copy par rakh dene se echo bilkul theek pehchana jata hai.
async function linkMetaMid(localId, cwConvId, cwMsgId) {
  if (!localId || !cwConvId || !cwMsgId) return
  for (const wait of [1500, 2500, 4000, 8000, 15000]) {
    await new Promise((r) => setTimeout(r, wait))
    const row = findById('messages', localId)
    if (!row) return
    if (row.mid) return                       // echo pehle hi aa kar jud gaya
    try {
      const sourceId = await cwSourceIdFor(cwConvId, cwMsgId)
      if (sourceId) { update('messages', localId, { mid: sourceId }); return }
    } catch (e) { /* agli koshish */ }
  }
}

const sameWords = (a, b) => String(a || '').replace(/\s+/g, ' ').trim() === String(b || '').replace(/\s+/g, ' ').trim()

function knownOutgoing(convId, mid, text, ts, hasAtt) {
  const msgs = getAll('messages')
  if (mid && msgs.find((x) => x.conversation_id === convId && (String(x.id) === String(mid) || (x.mid && String(x.mid) === String(mid)))))
    return { skip: true }
  const t = Number(ts) || Date.now()
  const txt = (text || '').trim()
  if (txt) {
    // TEXT echo: sirf apna CRM-se-bheja optimistic send (via !== 'meta' AND abhi mid na ho) absorb
    // karo. `via !== 'meta'` zaroori hai — poller Meta messages ko id me store karta hai par mid
    // field khaali, is liye `!x.mid` akele Meta message ko bhi match kar leta tha aur agent ke
    // repeat/same-text replies collapse ho jate the. Meta-ingested message KABHI absorb na ho.
    const echo = msgs.find((x) => x.conversation_id === convId && x.dir === 'out'
      && x.via !== 'meta' && !x.mid
      && sameWords(x.text, txt) && Math.abs((Number(x.ts) || 0) - t) < 15 * 60 * 1000)
    if (echo) return { link: echo.id }
  } else if (hasAtt) {
    // IMAGE/FILE echo (text khaali): CRM-se-bheji (via=chatwoot) attachment jiska waqt echo
    // ke aas-paas ho — Meta ka echo usi ka hai, naya row mat banao.
    //
    // Pehle yahan `!x.mid` ki shart thi, aur wahi tasveer ko do baar dikhata tha: Chatwoot
    // se bhejte hi us ka source_id message par mid ban kar lag jata hai, to echo aane tak
    // mid maujood hota hai aur shart kabhi poori nahi hoti. (Agar echo ka mid wahi hota to
    // upar wala id-match pehle hi skip kar deta — yahan tak sirf alag mid aata hai.)
    //
    // Us ki jagah: jis message ne pehle se ek echo absorb kar liya ho use dobara mat do.
    // Yun agent ki do alag tasveerein alag hi rehti hain.
    const near = msgs.filter((x) => x.conversation_id === convId && x.dir === 'out'
      && x.via === 'chatwoot' && Array.isArray(x.attachments) && x.attachments.length && !x.echo_mid
      && Math.abs((Number(x.ts) || 0) - t) < 3 * 60 * 1000)
    // Sab se qareeb waali — warna pehli mili hui (jo kisi aur send ki ho sakti hai) jud jati thi.
    const echo = near.sort((a, b) => Math.abs((Number(a.ts) || 0) - t) - Math.abs((Number(b.ts) || 0) - t))[0]
    if (echo) return { link: echo.id }
  }
  return null
}

// Save a message to Postgres AND push it to Qdrant (used by every insert path).
// Auto-tag rules — message text ke keywords se conversation par tag lagao.
// Existing flag ids: 'unsubcribe' (Unsubscribe), 'blocked', 'spam'.
const AUTO_TAG_RULES = [
  { id: 'unsubcribe', re: /\bunsubscribe(d)?\b|opt[\s-]?out|remove me from/i },
  // 'spam' auto-tag HATA diya — "are you scamming me?" jaise complaints/questions real customers
  // ko galti se spam bana dete the. Spam tag ab sirf agent manually laga sakta hai.
  { id: 'blocked', re: /blocked me|you(?:'re| are)\s+blocked|i(?:'ll| will|'m going to)\s+block (?:you|this|your)/i },
]
// `onlyText` diya ho to sirf wahi naya message parkho. Pehle har naye message par poori chat
// 86k messages me se chhaant kar dobara padhi jaati thi; purane message pehle hi parkhe ja chuke.
function autoTagConv(convId, onlyText) {
  const conv = findById('conversations', convId)
  if (!conv) return false
  const text = typeof onlyText === 'string' ? onlyText : getAll('messages').filter((m) => m.conversation_id === convId).map((m) => m.text || '').join('\n')
  const cur = new Set(Array.isArray(conv.tags) ? conv.tags : [])
  let changed = false
  for (const r of AUTO_TAG_RULES) if (!cur.has(r.id) && r.re.test(text)) { cur.add(r.id); changed = true }
  if (changed) update('conversations', convId, { tags: [...cur] })
  return changed
}
// system/automated messages — real agent/customer reply NAHI (last-message detection me skip).
const isSystemMsg = (m) => /replied to an ad|assigned (this|the) conversation|assigned this to|Badge Confirmed|account is currently elig|conversation assigned/i.test(String(m.text || ''))

const AD_NOTE_RE = /\breplied to an ad\b/i

function saveMessage(row) {
  const m = insert('messages', row)
  if (m.dir === 'out' && AD_NOTE_RE.test(m.text || '')) {
    const c = findById('conversations', m.conversation_id)
    if (c && !c.from_ad) update('conversations', m.conversation_id, { from_ad: true, from_ad_at: Number(m.ts) || Date.now() })
  }
  ingestMessage(m)
  autoTagConv(m.conversation_id, m.text || '')   // keyword auto-tag (unsubscribe/spam/blocked) — sirf naya text
  // "chat kab shuru hui" — sabse pehle message ka time. Pehle message par set; koi purana
  // message aaye (backfill/reorder) to neeche le aao. Established chats me kuch update nahi hota.
  const t = Number(m.ts) || Date.parse(m.created_at) || 0
  if (t) { const c = findById('conversations', m.conversation_id); if (c && (!c.first_ts || t < c.first_ts)) update('conversations', m.conversation_id, { first_ts: t }) }
  // customer ke bheje artworks auto-capture → app.customer_artwork (SRC-ART-YY-NNNN), fire-and-forget
  captureSourceArtworks(m).catch(() => {})
  // audit: agent ne customer ko reply bheja (dir='out' + agent stamped). Notes/incoming skip.
  if (m.dir === 'out' && m.agent) {
    const c = findById('conversations', m.conversation_id)
    const u = getAll('users').find(x => x.name === m.agent)
    const hasImg = Array.isArray(m.attachments) && m.attachments.length
    logActivity({ action: 'message_sent', userId: u?.id || null, userName: m.agent, conversationRef: m.conversation_id, customerName: c?.name || null,
      detail: { text: String(m.text || '').slice(0, 2000), channel: c?.channel || null, via: m.via || 'crm', has_attachment: !!hasImg } })
  }
  return m
}

// Purani chats ka AD KA NAAM.
//
// Meta referral sirf usi lamhe bhejta hai jab customer likhta hai, is liye webhook se
// pehle wali chats me ad ka naam nahi hai. Magar Meta ki insights batati hain ke kis DIN
// kis ad se kitni chats shuru huin — aur zyadatar din ek hi ad ke hote hain. Jis din ek
// ad ne 80% se zyada chats banayi hon, us din ki "ad se aayi" chats usi ad ki mani jati
// hain aur chat par "(likely)" ke saath dikhti hain. Baaki din chhod diye jate hain:
// ghalat naam dikhane se behtar hai koi naam na dikhe.
const AD_ACCOUNTS = ['act_1504056307410527', 'act_1954319885355637']
const STARTED = 'onsite_conversion.messaging_conversation_started_7d'

async function adsByDay(since, until) {
  const token = String(getSetting('meta_page_token') || '').trim()
  if (!token) throw new Error('Meta page token is not saved')
  const days = new Map()               // 'YYYY-MM-DD' -> Map(adId -> { name, started })
  for (const act of AD_ACCOUNTS) {
    const url = `https://graph.facebook.com/v21.0/${act}/insights?level=ad&fields=ad_id,ad_name,actions`
      + `&time_increment=1&limit=500&time_range=${encodeURIComponent(JSON.stringify({ since, until }))}`
      + `&access_token=${encodeURIComponent(token)}`
    const r = await fetch(url, { signal: AbortSignal.timeout(60000) })
    const j = await r.json().catch(() => ({}))
    if (j.error) continue              // ek account na mile to baaki chalte rahein
    for (const row of j.data || []) {
      const started = Number((row.actions || []).find((a) => a.action_type === STARTED)?.value || 0)
      if (!started) continue
      const day = row.date_start
      if (!days.has(day)) days.set(day, new Map())
      const m = days.get(day)
      const prev = m.get(row.ad_id) || { name: row.ad_name, started: 0 }
      m.set(row.ad_id, { name: row.ad_name || prev.name, started: prev.started + started })
    }
  }
  // Har din ka winner — sirf tab jab uska hissa 80% se zyada ho.
  const winner = new Map()
  for (const [day, ads] of days) {
    const rows = [...ads.entries()].sort((a, b) => b[1].started - a[1].started)
    const total = rows.reduce((n, [, v]) => n + v.started, 0)
    const [adId, top] = rows[0]
    if (total && top.started / total >= 0.8) winner.set(day, { ad_id: adId, title: top.name, share: Math.round(top.started / total * 100) })
  }
  return winner
}

// Har ad ke apne sawal (ice breakers) hote hain; customer jo sawal dabata hai wahi chat ka
// pehla message ban jata hai. Zyadatar sawal sirf ek hi ad ke hain — wahi ad ka naam hai.
// Jo sawal do ads me sanjha ho, us din ke aankdon se faisla hota hai.
async function adQuestions() {
  const token = String(getSetting('meta_page_token') || '').trim()
  if (!token) throw new Error('Meta page token is not saved')
  const g = async (path) => (await fetch('https://graph.facebook.com/v21.0/' + path
    + (path.includes('?') ? '&' : '?') + 'access_token=' + encodeURIComponent(token),
    { signal: AbortSignal.timeout(60000) })).json().catch(() => ({}))

  const ads = new Map()
  for (const act of AD_ACCOUNTS) {
    const ins = await g(act + '/insights?level=ad&fields=ad_id,ad_name&time_increment=all_days&limit=200'
      + '&time_range=' + encodeURIComponent(JSON.stringify({ since: '2026-01-01', until: new Date().toISOString().slice(0, 10) })))
    for (const r of ins.data || []) if (!ads.has(r.ad_id)) ads.set(r.ad_id, r.ad_name)
  }
  // question (normalised) -> [{ ad_id, title }]
  const byQuestion = new Map()
  for (const [adId, title] of ads) {
    const creative = await g(adId + '?fields=creative{object_story_spec,asset_feed_spec}')
    for (const q of iceBreakers(creative)) {
      const key = normQ(q)
      if (!byQuestion.has(key)) byQuestion.set(key, [])
      byQuestion.get(key).push({ ad_id: adId, title })
    }
  }
  return byQuestion
}

const normQ = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim()

// Ice breakers creative ke andar ek JSON string ke andar dobara JSON hote hain.
function iceBreakers(node, found = new Set()) {
  if (Array.isArray(node)) { node.forEach((x) => iceBreakers(x, found)); return [...found] }
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === 'ice_breakers' && Array.isArray(v)) {
        for (const ib of v) { const q = ib?.question || ib?.title || ib?.text; if (typeof q === 'string' && q.length > 4) found.add(q.trim()) }
      }
      iceBreakers(v, found)
    }
  }
  if (typeof node === 'string' && node.trim().startsWith('{')) {
    try { iceBreakers(JSON.parse(node), found) } catch { /* plain text */ }
  }
  return [...found]
}

async function adsRunningByDay(since, until) {
  const token = String(getSetting('meta_page_token') || '').trim()
  const days = new Map()
  for (const act of AD_ACCOUNTS) {
    const url = `https://graph.facebook.com/v21.0/${act}/insights?level=ad&fields=ad_id,actions`
      + `&time_increment=1&limit=500&time_range=${encodeURIComponent(JSON.stringify({ since, until }))}`
      + `&access_token=${encodeURIComponent(token)}`
    const j = await (await fetch(url, { signal: AbortSignal.timeout(60000) })).json().catch(() => ({}))
    for (const row of j.data || []) {
      const started = Number((row.actions || []).find((a) => a.action_type === STARTED)?.value || 0)
      if (!started) continue
      if (!days.has(row.date_start)) days.set(row.date_start, new Set())
      days.get(row.date_start).add(row.ad_id)
    }
  }
  return days
}

app.post('/api/from-ad/guess', authRequired, async (req, res) => {
  try {
    const since = String(req.body?.since || '2026-05-01')
    const until = String(req.body?.until || new Date().toISOString().slice(0, 10))
    const [byQuestion, dayWinner, dayAds] = await Promise.all([adQuestions(), adsByDay(since, until), adsRunningByDay(since, until)])
    const tz = String(getSetting('meta_ads_timezone') || 'America/Los_Angeles')
    const dayOf = (ts) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts))

    // Har chat ka pehla customer message — ek hi baar me nikaal lo.
    const firstIn = new Map()
    for (const m of getAll('messages')) {
      if (m.dir !== 'in' || !m.text) continue
      const t = Number(m.ts) || Date.parse(m.created_at) || 0
      const prev = firstIn.get(m.conversation_id)
      if (!prev || (t && t < prev.t)) firstIn.set(m.conversation_id, { t, text: m.text })
    }

    const out = { by_question: 0, by_question_and_day: 0, by_day_only: 0, unnamed: 0 }
    for (const c of getAll('conversations')) {
      if (!c.from_ad || (c.ad_referral && !c.ad_referral.guess)) continue   // asli referral ko haath na lagao
      const ts = Number(c.from_ad_at) || Number(c.first_ts) || firstIn.get(c.id)?.t || 0
      const day = ts ? dayOf(ts) : null
      const hits = byQuestion.get(normQ(firstIn.get(c.id)?.text)) || []
      let pick = null, why = ''
      if (hits.length === 1) { pick = hits[0]; why = 'question'; out.by_question++ }
      else if (hits.length > 1 && day) {
        const running = hits.filter((h) => (dayAds.get(day) || new Set()).has(h.ad_id))
        if (running.length === 1) { pick = running[0]; why = 'question+day'; out.by_question_and_day++ }
      }
      if (!pick && day && dayWinner.has(day)) { const w = dayWinner.get(day); pick = w; why = 'day'; out.by_day_only++ }
      if (!pick) { out.unnamed++; continue }
      const info = await adInfo(pick.ad_id)
      update('conversations', c.id, { ad_referral: {
        title: pick.title, ad_id: pick.ad_id, source: 'ADS', guess: true, matched_by: why, ts,
        headline: info?.headline || pick.title, body: info?.body || '', thumbnail: info?.image || null, ad_name: info?.ad_name || pick.title,
      } })
    }
    // Jo chats pehle se named thin (webhook se aayi hui bhi), unhe bhi ad ke apne alfaz de do.
    let filled = 0
    for (const c of getAll('conversations')) {
      if (c.ad_referral?.ad_id && !c.ad_referral.headline) { await enrichAdReferral(c.id); filled++ }
    }
    res.json({ ok: true, ...out, filled_in_ad_words: filled })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// One-time: purani chats par "ad se aaya" ka nishaan lagao. Meta khud thread me
// "<naam> replied to an ad." likhta hai; wahi nishaan hai. (Sirf CRM ke andar se —
// SQL se lagaya nishaan CRM apni memory se dobara likh kar mita deta hai.)
app.post('/api/from-ad/backfill', authRequired, (req, res) => {
  const first = new Map()
  for (const m of getAll('messages')) {
    if (m.dir !== 'out' || !AD_NOTE_RE.test(m.text || '')) continue
    const t = Number(m.ts) || Date.parse(m.created_at) || 0
    const seen = first.get(m.conversation_id)
    if (!seen || (t && t < seen)) first.set(m.conversation_id, t)
  }
  let marked = 0
  for (const [convId, t] of first) {
    const c = findById('conversations', convId)
    if (!c || c.from_ad) continue
    update('conversations', convId, { from_ad: true, from_ad_at: t || null })
    marked++
  }
  res.json({ ok: true, chats_with_ad_note: first.size, newly_marked: marked })
})

// One-time: purani saari chats par keyword auto-tag chalao (unsubscribe/spam/blocked).
app.post('/api/auto-tag/backfill', authRequired, (req, res) => {
  let tagged = 0
  for (const c of getAll('conversations')) if (autoTagConv(c.id)) tagged++
  res.json({ ok: true, tagged })
})

// Pull relevant Knowledge Base snippets from Qdrant for a query (RAG).
async function ragContext(query) {
  if (!qdrantConfigured()) return ''
  try {
    const [vec] = await embed(query)
    const hits = await new QdrantClient().search('documents', vec, { limit: 4 })
    return (hits?.result || []).map((h) => h.payload?.text).filter(Boolean).join('\n---\n')
  } catch { return '' }
}

const ANALYZE_SYSTEM = `You are an AI sales supervisor for a custom apparel print shop (hoodies, t-shirts, jerseys, DTF transfers, embroidery).
Analyze the conversation and respond with ONLY a JSON object in EXACTLY this shape:
{
 "intent": { "primary": string, "confidence": number, "summary": string },
 "insights": string[],
 "sentiment": { "label": "Positive"|"Neutral"|"Negative", "score": number },
 "missingInfo": string[],
 "suggestedActions": [ { "title": string, "reason": string, "priority": "High"|"Medium"|"Low" } ],
 "recommendedReply": string,
 "customerInsights": { "productInterest": string, "designTheme": string, "buyerType": string, "buyingSignals": string, "urgency": string, "budgetSensitivity": string, "decisionMaker": string, "engagement": string, "repeatCustomer": string },
 "agentScore": { "score": number, "label": string },
 "agentMetrics": {
   "firstResponseTime":   { "value": string, "rating": "Excellent"|"Good"|"Needs Improve"|"Pending" },
   "avgResponseTime":     { "value": string, "rating": "Excellent"|"Good"|"Needs Improve"|"Pending" },
   "resolutionRate":      { "value": string, "rating": "Excellent"|"Good"|"Needs Improve"|"Pending" },
   "conversationControl": { "value": string, "rating": "Excellent"|"Good"|"Needs Improve"|"Pending" },
   "informationCollection":{ "value": string, "rating": "Excellent"|"Good"|"Needs Improve"|"Pending" },
   "ctaEffectiveness":    { "value": string, "rating": "Excellent"|"Good"|"Needs Improve"|"Pending" },
   "objectionHandling":   { "value": string, "rating": "Excellent"|"Good"|"Needs Improve"|"Pending" },
   "followupDiscipline":  { "value": string, "rating": "Excellent"|"Good"|"Needs Improve"|"Pending" }
 },
 "objections": string[],
 "leadPrediction": { "conversionProbability": number }
}
Numbers 0-100. agentMetrics values are short (e.g. "1m 42s", "92%", "High", "Good"). objections = concerns/blockers slowing the deal. leadPrediction.conversionProbability 0-100. Be concise, practical and specific to this conversation. The recommendedReply must be a ready-to-send message in the customer's language. GROUNDING (critical): never invent order specifics — quantities, sizes, colours, product types, prices, totals, shipping addresses, dates, or design names — that the customer did not actually state in this conversation; if such details are unknown, leave them out or ask for them rather than fabricating an order.`

app.get('/api/ai/analyze/:id', authRequired, async (req, res) => {
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured — set OPENAI_API_KEY in server/.env' })
  const conv = findById('conversations', req.params.id)
  if (!conv) return res.status(404).json({ error: 'conversation not found' })
  const msgs = getAll('messages').filter((m) => m.conversation_id === req.params.id)
  if (!msgs.length) return res.json({ empty: true })

  const transcript = msgs.map((m) =>
    `${m.dir === 'in' ? 'Customer' : m.dir === 'out' ? 'Agent' : 'System'}: ${m.text}`).join('\n')
  const lastIn = [...msgs].reverse().find((m) => m.dir === 'in')?.text || transcript.slice(-500)

  try {
    const kb = await ragContext(lastIn)
    const user = `${kb ? `Knowledge base (use if relevant):\n${kb}\n\n` : ''}Customer: ${conv.name} · Channel: ${conv.channel}\n\nConversation:\n${transcript}`
    const result = await chatJSON(ANALYZE_SYSTEM, user, { tag: 'analyze', model: aiModelFor('analyze') })
    res.json({ ok: true, model: aiModels().chat, usedRag: !!kb, analysis: result })
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.code, hint: e.hint })
  }
})

// ============================================================
// Lead Details panel — saved values, AI extraction (chat se), per-field validate→save.
// Leads dashboard list — REAL enriched columns seedhe app.leads se (intent_score, temperature,
// purchase_probability, estimated_value, primary_product, business_potential). /api/leads (crud)
// sirf static extra doc deta tha (score:50), isliye qualification/temperature static dikhte the.
app.get('/api/leads-list', authRequired, requirePerm('page:leads'), async (req, res) => {
  try {
    // Naam/id do tarah se resolve karo: legacy_id se (c) AUR UUID FK se (cv/cu).
    // Kuch leads (Decoinks-sync/field-validate se bane) ka legacy_id NULL hota hai par
    // conversation_id/customer_id set hote hain — warna woh "Unknown / LD-000000" dikhte the.
    const r = await dbQuery(`
      SELECT COALESCE(l.legacy_id, cv.legacy_id) AS id,
             COALESCE(NULLIF(l.extra->>'name',''), c.extra->>'name', cv.extra->>'name', NULLIF(cu.full_name,''), 'Unknown') AS name,
             COALESCE(NULLIF(l.source,''), c.extra->>'channel', cv.extra->>'channel', 'Facebook') AS source,
             l.stage, l.status, l.lead_stage, l.lead_status,
             l.intent_score, l.purchase_probability, l.temperature,
             l.business_potential, l.customer_type, l.primary_product, l.estimated_value,
             COALESCE(c.extra->>'first_ts', cv.extra->>'first_ts') AS first_ts,
             COALESCE(c.extra->>'last_out_ts', cv.extra->>'last_out_ts') AS last_out_ts,
             COALESCE(c.extra->'tags', cv.extra->'tags') AS tags,
             l.created_at
        FROM app.leads l
        LEFT JOIN app.conversations c  ON c.legacy_id = l.legacy_id
        LEFT JOIN app.conversations cv ON cv.conversation_id = l.conversation_id
        LEFT JOIN app.customers     cu ON cu.customer_id = l.customer_id`)

    // Last message per conversation — Inbox jaisa hi in-memory order use karo (SQL created_at
    // reliable NAHI: kuch messages baad me re-save hue to created_at aage aa gaya). getAll ka
    // array order = Inbox ka order; conversation ka aakhri in/out message wahi jo Inbox dikhata hai.
    // Inbox messages ko `ts` (asli Meta time) se sort karke dikhata hai — created_at re-ingest par
    // badal jata hai, ts sthir rehta hai. Isliye last message = us conversation ka MAX ts wala
    // (equal ts par baad wala array index). Ye Inbox se exactly match karta hai.
    const lastByConv = {}
    const countByConv = {}                                    // kitne message exchange hue (in+out; note/system skip)
    // Agent Dealing (owner 2 Dec 2026): har chat me kin agents ne jawab diya. Naam CRM users se milate hain
    // (initials: do lafz → pehle+aakhri harf; ek lafz → email se, varisha.nagaria → VN). Shared/bot naam bahar.
    const NOT_PEOPLE = new Set(['authentik default admin', 'decoinks', 'whatsapp (phone)', 'shipping bot'])
    const normName = (n) => String(n || '').trim().replace(/\s+/g, ' ').toLowerCase()
    const userByName = new Map(getAll('users').map((u) => [normName(u.name), u]))
    const initialsFor = (name) => {
      const words = String(name || '').trim().split(/\s+/).filter(Boolean)
      if (words.length >= 2) return (words[0][0] + words[words.length - 1][0]).toUpperCase()
      const u = userByName.get(normName(name))
      const parts = String(u?.email || '').split('@')[0].split(/[._-]+/).filter((x) => /^[a-z]/i.test(x))
      if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
      return (words[0] || '?').slice(0, 2).toUpperCase()
    }
    const dealByConv = {}
    let _i = 0
    for (const m of getAll('messages')) {
      const i = _i++
      if (m.dir === 'note' || isSystemMsg(m)) continue        // note + system/auto messages skip (Agent/Customer clean)
      countByConv[m.conversation_id] = (countByConv[m.conversation_id] || 0) + 1
      if (m.dir === 'out' && m.agent) {
        const key = normName(m.agent)
        if (key && !NOT_PEOPLE.has(key)) {
          const per = (dealByConv[m.conversation_id] ||= {})
          const u = userByName.get(key)
          ;(per[key] ||= { name: u?.name ? String(u.name).trim().replace(/\s+/g, ' ') : String(m.agent).trim().replace(/\s+/g, ' '), n: 0, last: 0 }).n++
          per[key].last = Math.max(per[key].last, Number(m.ts) || 0)
        }
      }
      const k = Number(m.ts) || (m.created_at ? Date.parse(m.created_at) : 0) || 0
      const prev = lastByConv[m.conversation_id]
      if (!prev || k >= prev.k) lastByConv[m.conversation_id] = { m, k, i }
    }
    const rows = r.rows.map((row) => {
      row.msg_count = countByConv[row.id] || 0                 // dono taraf ke total messages
      row.dealing = Object.values(dealByConv[row.id] || {}).sort((a, b) => b.n - a.n)
        .map((d) => ({ name: d.name, initials: initialsFor(d.name), messages: d.n, last: d.last || null }))
      // Lead kis ad se aayi — chat par jo maloom hai wahi. (Chat CRM ki memory me rehti hai,
      // is liye SQL join ke bajaye wahin se li jati hai.)
      const conv = findById('conversations', row.id)
      if (conv?.from_ad) row.from_ad = true
      if (conv?.ad_referral?.title) {
        row.ad_title = conv.ad_referral.headline || conv.ad_referral.title
        row.ad_name = conv.ad_referral.ad_name || conv.ad_referral.title
        row.ad_id = conv.ad_referral.ad_id || null
        row.ad_guess = !!conv.ad_referral.guess
      }
      const lm = lastByConv[row.id]?.m
      if (lm) {
        row.last_by = lm.dir === 'out' ? 'out' : 'in'   // out = agent, in = customer
        row.last_agent = lm.agent || ''
        row.last_at = Number(lm.ts) || (lm.created_at ? Date.parse(lm.created_at) : null)
        row.last_text = lm.text || (Array.isArray(lm.attachments) && lm.attachments.length ? '📎 Attachment' : '')
      }
      return row
    })
    res.json(rows)
  } catch (e) { console.warn('[leads/list]', e.message); res.status(500).json({ error: 'leads list failed' }) }
})

// Meta se EXACT profile (first_name, last_name, pic) — AI-guess ki jagah. Ek baar fetch, cache.
async function ensureMetaProfile(convId) {
  const conv = findById('conversations', convId)
  if (!conv) return
  const isFb = String(convId).startsWith('fb:'), isIg = String(convId).startsWith('ig:')
  if (!isFb && !isIg) return
  if (conv.meta_first || conv.meta_profiled) return   // pehle fetch ho chuka
  const token = metaToken(); if (!token) return
  const psid = String(convId).replace(/^(fb|ig):/, '')
  const client = new MetaClient(token)
  let prof
  try { prof = isIg ? await client.getInstagramProfile(psid) : await client.getMessengerProfile(psid) }
  catch { update('conversations', convId, { meta_profiled: true }); return }   // fail -> dobara try mat karo
  const nm = String(prof?.name || '').trim()
  const first = prof?.first_name || (nm ? nm.split(/\s+/)[0] : '')
  const last = prof?.last_name || (nm ? nm.split(/\s+/).slice(1).join(' ') : '')
  const patch = { meta_profiled: true }
  if (first) patch.meta_first = first
  if (last) patch.meta_last = last
  if (prof?.profile_pic && !conv.avatar_url) patch.avatar_url = prof.profile_pic
  update('conversations', convId, patch)
}

// ============================================================
// Panel khulte hi jo DB me pehle se saved hai wo values.
app.get('/api/leads/panel/:id', authRequired, async (req, res) => {
  try {
    ensureMetaProfile(req.params.id).catch(() => {})   // background: exact first/last Meta se (agar permission ho)
    res.json(await getLeadBundle(req.params.id))
  } catch (e) { res.status(e.status || 500).json({ error: e.message }) }
})
// Qualification score (0-100, deterministic) + purchase intent + auto temperature.
app.get('/api/leads/score/:id', authRequired, async (req, res) => {
  try { res.json(await getLeadScore(req.params.id)) }
  catch (e) { res.status(e.status || 500).json({ error: e.message }) }
})
// AI se chat padh kar teeno tabs ke fields suggest karo (save nahi karta).
app.get('/api/leads/extract/:id', authRequired, async (req, res) => {
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured — set OPENAI_API_KEY in server/.env' })
  try { res.json(await extractLeadFields(req.params.id, { model: aiModelFor('lead_extract') })) }
  catch (e) { res.status(e.status || 500).json({ error: e.message, hint: e.hint }) }
})
// BULK: jin conversations me order hua hai, unki fields AI se nikaal kar DB me bhar do.
// Default sirf khaali fields; { force: true } -> sab refresh. { limit: N } -> test.
app.post('/api/leads/backfill-orders', authRequired, async (req, res) => {
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured — set OPENAI_API_KEY in server/.env' })
  try {
    const summary = await backfillOrderConversations({ limit: Number(req.body?.limit) || 0, force: !!req.body?.force })
    res.json({ ok: true, ...summary })
  } catch (e) { res.status(e.status || 500).json({ error: e.message }) }
})
// Order History — poori chat padh kar customer ke LATEST order ki summary AI generate kare.
// Optional { prompt } = custom instruction (agent likhe to usi hisaab se).
app.post('/api/leads/order-summary/:id', authRequired, async (req, res) => {
  if (!requireConvAccess(req.params.id, req, res)) return
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured — set OPENAI_API_KEY' })
  try {
    const id = req.params.id
    const msgs = getAll('messages')
      .filter((m) => m.conversation_id === id && (m.text || '').trim() && m.dir !== 'note')
      .sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0))
    if (!msgs.length) return res.json({ summary: '' })
    // Keep the NEWEST messages when a chat is very long — the latest order lives at the end,
    // so slice from the tail (old code kept the oldest 24k and dropped recent updates).
    const full = msgs.map((m) => `${m.dir === 'in' ? 'Customer' : 'Agent'}: ${m.text}`).join('\n')
    const transcript = full.length > 60000 ? full.slice(-60000) : full
    const custom = String(req.body?.prompt || '').trim()
    const custName = getAll('conversations').find((c) => String(c.id) === String(id))?.name || ''
    const user = `${custom ? `Agent instruction (follow this): ${custom}\n\n` : ''}Customer Name: ${custName || 'Customer'}\n\nCONVERSATION:\n${transcript}`
    // Prompt SIRF Settings se (osPrompt). Pehle body ka `system` usay badal sakta tha —
    // koi client bhejta nahi tha, aur Settings ke ilawa doosra raasta single source tod deta.
    // Settings ka prompt bilkul waisa hi; agar wo khud JSON shakl na bataye (owner ka Markdown
    // prompt) to code ka fixed JSON contract peeche judta hai — dekho osSystemFor.
    const sys = osSystemFor(osPrompt())
    const reqModel = String(req.body?.model || '').trim()
    const model = reqModel && availableModels().some((m) => m.id === reqModel) ? reqModel : osModel()
    const out = osParseOut(await chatJSON(sys, user, { tag: 'order-summary', model }))
    const count = await bumpOsCount(id)
    // Nayi summary / revision = naya version: approval wapas Pending, aur "Sent" purane
    // version ka tha (last_sent_at me yaad rehta hai).
    const os_status = osMarkRevised(id, req)
    res.json({
      summary: out.summary,
      short: out.short,
      quote_validation: out.quote_validation,
      model, count, os_status,
    })
  } catch (e) { res.status(e.status || 500).json({ error: e.message, hint: e.hint }) }
})

// Settings > AI Models — kaunsa feature kaunsa model use karta hai.
// `chosen` = agent ne kya chuna (khaali = default), `effective` = abhi asal me
// kya chal raha hai, `is_default` = dono barabar hain ya nahi.
app.get('/api/ai/model-config', authRequired, async (req, res) => {
  await refreshOpenAIModels().catch(() => {})
  res.json({
    models: availableModels(),
    embed_model: aiModels().embed,
    features: AI_FEATURES.map((f) => {
      const chosen = String(getSetting(`ai_model:${f.key}`) || '').trim()
      const effective = aiModelFor(f.key)
      return { key: f.key, label: f.label, desc: f.desc, chosen, effective,
        default: aiFeatureDefault(f.key), is_default: !chosen || chosen === aiFeatureDefault(f.key) }
    }),
  })
})
app.post('/api/ai/model-test', authRequired, async (req, res) => {
  const model = String(req.body?.model || '').trim()
  if (!availableModels().some((m) => m.id === model)) return res.status(400).json({ ok: false, error: `model not available: ${model}` })
  const t0 = Date.now()
  try {
    const out = await chatText('Reply with the single word OK.', 'Say OK', { model, tag: 'model-test' })
    res.json({ ok: true, ms: Date.now() - t0, reply: String(out || '').slice(0, 20) })
  } catch (e) {
    const msg = String(e?.message || e).replace(/sk-[A-Za-z0-9_-]+/g, '<key>')
    const why = /no credits|insufficient_quota|exceeded your current quota/i.test(msg) ? 'no_credits'
      : /does not exist|not found|do not have access|model_not_found/i.test(msg) ? 'no_access'
        : /rate limit|too many requests/i.test(msg) ? 'rate_limited' : 'error'
    res.json({ ok: false, why, error: msg.slice(0, 200), ms: Date.now() - t0 })
  }
})
app.put('/api/ai/model-config', authRequired, async (req, res) => {
  const b = req.body || {}
  const key = String(b.key || '').trim()
  if (!AI_FEATURES.some((f) => f.key === key)) return res.status(400).json({ error: `unknown feature: ${key}` })
  const model = String(b.model || '').trim()
  // Khaali bhejna = default par wapas. Aisa model jiski API key hi nahi lagi, save
  // nahi hone dena — warna wo feature chunte hi fail hone lagta.
  if (model && !availableModels().some((m) => m.id === model)) return res.status(400).json({ error: `model not available: ${model}` })
  if (model) setSetting(`ai_model:${key}`, model); else deleteSetting(`ai_model:${key}`)
  // Order Summary ki purani key ko saath rakho, taaki dono jagah ek hi baat rahe.
  if (key === 'order_summary') { if (model) setSetting('order_summary_model', model); else deleteSetting('order_summary_model') }
  await flush()
  res.json({ key, chosen: model, effective: aiModelFor(key), default: aiFeatureDefault(key), is_default: !model })
})

// Order Summary ka prompt + model — panel se padho/badlo. `models` me wahi list jo
// hamari API keys se available hai (OpenAI / Anthropic / Groq).
app.get('/api/order-summary/config', authRequired, (req, res) => {
  res.json({
    prompt: osPrompt(),
    is_custom: !!String(getSetting('order_summary_prompt') || '').trim(),
    default_prompt: ORDER_SUMMARY_SYSTEM,
    model: osModel(),
    models: availableModels(),
    missing_intro: osMissingIntro(),
    default_missing_intro: OS_MISSING_INTRO_DEFAULT,
    ...osExtraCfg(),
    can_edit: reqCan(req, 'page:settings'),             // "Edit prompt in Settings" link sirf inhein
    count: req.query.cid ? osCount(req.query.cid) : 0,   // is chat ki summary kitni baar bani
  })
})
const osExtraCfg = () => ({
  to_quote_prompt: osToQuotePrompt(),
  to_quote_is_custom: !!String(getSetting('order_summary_to_quote_prompt') || '').trim(),
  default_to_quote_prompt: OS_TO_QUOTE_SYSTEM,
  closing: osClosing(),
  closing_is_custom: !!String(getSetting('order_summary_closing') || '').trim(),
  default_closing: OS_CLOSING_DEFAULT,
})
// Badalna wahi kar sakta hai jo Settings khol sakta hai (baaki settings PUTs jaisa).
app.put('/api/order-summary/config', authRequired, requirePerm('page:settings'), async (req, res) => {
  const b = req.body || {}
  if (b.prompt !== undefined) {
    const p = String(b.prompt || '').trim()
    // khaali bhejna = default prompt par wapas
    if (p) setSetting('order_summary_prompt', p); else deleteSetting('order_summary_prompt')
  }
  if (b.model !== undefined) {
    const m = String(b.model || '').trim()
    if (m && !availableModels().some((x) => x.id === m)) return res.status(400).json({ error: `unknown model: ${m}` })
    if (m) setSetting('order_summary_model', m); else deleteSetting('order_summary_model')
  }
  if (b.missing_intro !== undefined) {
    const t = String(b.missing_intro || '').trim()
    if (t) setSetting('order_summary_missing_intro', t); else deleteSetting('order_summary_missing_intro')
  }
  // khaali bhejna = default par wapas (dono ke liye)
  if (b.to_quote_prompt !== undefined) {
    const p = String(b.to_quote_prompt || '').trim()
    if (p) setSetting('order_summary_to_quote_prompt', p); else deleteSetting('order_summary_to_quote_prompt')
  }
  if (b.closing !== undefined) {
    const t = String(b.closing || '').replace(/\s+/g, ' ').trim().slice(0, 600)
    if (t) setSetting('order_summary_closing', t); else deleteSetting('order_summary_closing')
  }
  await flush()
  res.json({ prompt: osPrompt(), is_custom: !!String(getSetting('order_summary_prompt') || '').trim(),
    model: osModel(), models: availableModels(),
    missing_intro: osMissingIntro(), default_missing_intro: OS_MISSING_INTRO_DEFAULT,
    ...osExtraCfg(), can_edit: true })
})

// Convert to Quotation — approved Order Summary ko Quote form ke fields me badlo.
// Sirf summary ka text padhta hai (agent ne edit kiya ho to wahi), chat dobara nahi.
// Prompt ab order-summary-prompt.js me (default) — asal me Settings > Order Summary se aata hai: osToQuotePrompt().

app.post('/api/leads/order-summary/:id/to-quote', authRequired, async (req, res) => {
  if (!requireConvAccess(req.params.id, req, res)) return
  if (!aiConfigured()) return res.status(400).json({ error: 'AI not configured' })
  try {
    const summary = String(req.body?.summary || '').trim()
    if (!summary) return res.status(400).json({ error: 'No order summary to convert' })
    const out = await chatJSON(osToQuotePrompt(), `ORDER SUMMARY:\n${summary}`, { tag: 'order-summary-to-quote', model: aiModelFor('to_quote') })
    const quote = (out && typeof out === 'object') ? out : {}
    if (Array.isArray(quote.line_items) && !quote.line_items.length) delete quote.line_items   // khaali rows purane items na mitayein

    // Apparel rows jinme koi style nahi bataya gaya — shop ka default style laga do,
    // catalog se asli naam/brand ke saath. Jinme style pehle se hai unhe haath nahi lagate.
    const sku = DEFAULT_APPAREL_STYLE()
    const blank = (v) => !String(v ?? '').trim()
    const needy = sku && Array.isArray(quote.line_items)
      ? quote.line_items.filter((r) => r.quote_type === 'apparel' && blank(r.style_code) && blank(r.brand_style))
      : []
    if (needy.length) {
      try {
        const st = (await listStyles({ search: sku, limit: 5 })).find((x) => String(x.sku).toUpperCase() === sku.toUpperCase())
        if (st) for (const r of needy) {
          r.style_code = st.sku
          r.brand_style = st.brand || r.brand_style
          // Sirf tab naam badlo jab AI ne generic likha ho — uski specific baat mat mitao.
          if (blank(r.item_name) || /^(adult |youth |custom |printed )*t-?shirts?$/i.test(String(r.item_name).trim())) r.item_name = st.name
        }
      } catch (e) { console.warn('[to-quote] default style lookup:', e.message) }
    }
    res.json({ quote })
  } catch (e) { res.status(e.status || 500).json({ error: e.message, hint: e.hint }) }
})

// ============================================================
// Instant Replies (quick / canned responses) — AI Supervisor tab.
// Seeded from the most-repeated agent replies across past chats; editable + add.
// ============================================================
const QR_SUGGEST_SQL = `
  SELECT (array_agg(body ORDER BY length(body)))[1] AS body, count(*) AS c
  FROM app.messages
  WHERE direction='out' AND body IS NOT NULL AND length(trim(body)) BETWEEN 20 AND 400
  GROUP BY lower(regexp_replace(trim(body), '\\s+', ' ', 'g'))
  HAVING count(*) >= 3
  ORDER BY count(*) DESC LIMIT $1`
const shortLabel = (s) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > 40 ? t.slice(0, 40) + '…' : t }

// Instant reply ke saath ek picture aur ek link ja sakta hai. Picture DB me hi
// rehta hai (chhoti, baar-baar bhejne wali cheezein: size chart, price list, QR) —
// wo kisi ek customer ki file nahi hai, isliye customer_artwork me nahi jaati.
const QR_IMAGE_MAX = 5 * 1024 * 1024
/** data: URL -> { data, type, name }. Khaali/na-hone par sab null (= image hata do). */
function qrImage(b) {
  const url = String(b?.image || '')
  if (!url.trim()) return { data: null, type: null, name: null }
  const m = /^data:([^;]+);base64,(.*)$/s.exec(url)
  if (!m) { const e = new Error('image must be a data: URL'); e.status = 400; throw e }
  if (!m[1].startsWith('image/')) { const e = new Error('only images can be attached'); e.status = 400; throw e }
  const buf = Buffer.from(m[2], 'base64')
  if (buf.length > QR_IMAGE_MAX) { const e = new Error('image is over 5MB'); e.status = 400; throw e }
  return { data: buf, type: m[1], name: String(b.image_name || 'attachment').slice(0, 120) }
}
/** Sirf http/https link. javascript: jaisa kuch customer ko bhejne layak nahi. */
function qrLink(v) {
  const t = String(v ?? '').trim()
  if (!t) return null
  if (!/^https?:\/\//i.test(t)) { const e = new Error('link must start with http:// or https://'); e.status = 400; throw e }
  return t.slice(0, 2000)
}
// Instant reply ki picture. authImg isliye ki <img> Authorization header nahi bhej sakta.
app.get('/api/quick-replies/:id/image', authImg, async (req, res) => {
  try {
    const r = (await dbQuery(`SELECT image_data, image_type, image_name FROM app.quick_replies WHERE id=$1 AND active`, [req.params.id])).rows[0]
    if (!r?.image_data) return res.status(404).json({ error: 'no image' })
    res.set('Content-Type', r.image_type || 'image/png')
    res.set('Content-Disposition', `inline; filename="${String(r.image_name || 'image').replace(/[^\w.-]+/g, '_')}"`)
    res.set('Cache-Control', 'private, max-age=300')
    res.send(r.image_data)
  } catch (e) { res.status(500).json({ error: e.message }) }
})
// Bhejte waqt panel ko bytes chahiye (send-file base64 leta hai). Alag endpoint,
// taaki list response me har reply ke saath image na aaye.
app.get('/api/quick-replies/:id/image-data', authRequired, async (req, res) => {
  try {
    const r = (await dbQuery(`SELECT image_data, image_type, image_name FROM app.quick_replies WHERE id=$1 AND active`, [req.params.id])).rows[0]
    if (!r?.image_data) return res.status(404).json({ error: 'no image' })
    res.json({ name: r.image_name || 'image', type: r.image_type || 'image/png',
      dataUrl: `data:${r.image_type || 'image/png'};base64,${r.image_data.toString('base64')}` })
  } catch (e) { res.status(500).json({ error: e.message }) }
})
app.get('/api/quick-replies', authRequired, async (req, res) => {
  try { res.json({ replies: (await dbQuery(`SELECT id,label,body,category,sort,usage_count,source,link_url,image_name,image_type,(image_data IS NOT NULL) AS has_image FROM app.quick_replies WHERE active ORDER BY sort ASC, usage_count DESC, created_at ASC`)).rows }) }
  catch (e) { res.status(500).json({ error: e.message }) }
})
app.post('/api/quick-replies', authRequired, async (req, res) => {
  try {
    const b = req.body || {}
    if (!b.body || !String(b.body).trim()) return res.status(400).json({ error: 'body required' })
    const img = qrImage(b)
    const r = (await dbQuery(`INSERT INTO app.quick_replies (label,body,category,source,created_by,link_url,image_data,image_type,image_name)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,label,body,category,sort,usage_count,source,link_url,image_name,image_type,(image_data IS NOT NULL) AS has_image`,
      [b.label || shortLabel(b.body), String(b.body).trim(), b.category || null, b.source || 'manual', agentName(req),
        qrLink(b.link_url), img.data, img.type, img.name])).rows[0]
    res.json(r)
  } catch (e) { res.status(e.status || 500).json({ error: e.message }) }
})
app.patch('/api/quick-replies/:id', authRequired, async (req, res) => {
  try {
    const b = req.body || {}
    // link_url aur image sirf tab chhuo jab request me aaye hon. Khaali string
    // bhejna = hata do (COALESCE se yeh farq nahi ho pata, isliye alag flag).
    const setLink = b.link_url !== undefined
    const setImg = b.image !== undefined
    const img = setImg ? qrImage(b) : { data: null, type: null, name: null }
    const r = (await dbQuery(`UPDATE app.quick_replies SET
      label=COALESCE($2,label), body=COALESCE($3,body), category=COALESCE($4,category), sort=COALESCE($5,sort),
      link_url = CASE WHEN $6 THEN $7 ELSE link_url END,
      image_data = CASE WHEN $8 THEN $9 ELSE image_data END,
      image_type = CASE WHEN $8 THEN $10 ELSE image_type END,
      image_name = CASE WHEN $8 THEN $11 ELSE image_name END,
      updated_at=now()
      WHERE id=$1 RETURNING id,label,body,category,sort,usage_count,source,link_url,image_name,image_type,(image_data IS NOT NULL) AS has_image`,
      [req.params.id, b.label ?? null, b.body != null ? String(b.body).trim() : null, b.category ?? null, b.sort ?? null,
        setLink, qrLink(b.link_url), setImg, img.data, img.type, img.name])).rows[0]
    if (!r) return res.status(404).json({ error: 'not found' })
    res.json(r)
  } catch (e) { res.status(e.status || 500).json({ error: e.message }) }
})
// Drag-drop ke baad naya order (aur topic, agar reply doosre topic me chhoda gaya)
// ek hi query me save — har reply ke liye alag PATCH nahi.
app.post('/api/quick-replies/reorder', authRequired, async (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 500) : []
  if (!items.length) return res.status(400).json({ error: 'items required' })
  try {
    await dbQuery(
      `UPDATE app.quick_replies q SET sort = v.sort, category = v.category, updated_at = now()
         FROM (SELECT unnest($1::uuid[]) AS id, unnest($2::int[]) AS sort, unnest($3::text[]) AS category) v
        WHERE q.id = v.id`,
      [items.map((i) => String(i.id)),
       items.map((i, n) => Number.isFinite(+i.sort) ? +i.sort : n),
       items.map((i) => (i.category == null || i.category === '' ? null : String(i.category)))])
    res.json({ ok: true, updated: items.length })
  } catch (e) { res.status(500).json({ error: e.message }) }
})
// Topic ka naam badlo — us topic ki SAARI replies par lag jata hai. from='' matlab
// wo replies jinka abhi koi topic nahi hai.
app.post('/api/quick-replies/topic', authRequired, async (req, res) => {
  const from = String(req.body?.from ?? '').trim()
  const to = String(req.body?.to ?? '').trim()
  // Khaali `to` = topic hata do (replies Uncategorised me chali jayengi, mitengi nahi).
  // Uske liye `from` batana zaroori hai, warna ek khaali box saare topics uda deta.
  if (!to && !from) return res.status(400).json({ error: 'new topic name required' })
  try {
    const r = await dbQuery(
      `UPDATE app.quick_replies SET category=$2, updated_at=now()
        WHERE active AND coalesce(category,'') = $1`, [from, to || null])
    // Naam badla to app.reply_topics ki qatar bhi saath le jao — warna
    // sub-category apna group bhool kar "Ungrouped" me gir jati hai.
    if (from && to) {
      await dbQuery(
        `INSERT INTO app.reply_topics (name, group_id, sort)
         SELECT $2, group_id, sort FROM app.reply_topics WHERE name=$1
         ON CONFLICT (name) DO UPDATE SET group_id = excluded.group_id, updated_at = now()`,
        [from, to])
      await dbQuery(`DELETE FROM app.reply_topics WHERE name=$1`, [from])
    } else if (from && !to) {
      await dbQuery(`DELETE FROM app.reply_topics WHERE name=$1`, [from])
    }
    res.json({ ok: true, moved: r.rowCount })
  } catch (e) { res.status(500).json({ error: e.message }) }
})
// Ek reply ki naql. `usage_count` naql me nahi jata (nayi reply ka apna hisab),
// baqi sab jata hai — matn, link, aur picture bhi, kyunki wo yahin DB ke andar
// se copy ho jati hai; browser ko na bhejni parti hai na dobara lena.
//
// `sort` wahi rehta hai jo asal ka tha, is liye naql fehrist me usi ke saath
// dikhti hai (barabari me usage_count zyada wala pehle — yani asal, phir naql).
app.post('/api/quick-replies/:id/duplicate', authRequired, async (req, res) => {
  // category bheji hi nahi = jahan asal reply hai wahin naql. Bheji aur khali =
  // koi sub-category nahi. Dono me farq rakhna zaroori hai.
  const given = Object.prototype.hasOwnProperty.call(req.body || {}, 'category')
  const cat = given ? (String(req.body.category ?? '').trim() || null) : null
  try {
    const r = (await dbQuery(
      `INSERT INTO app.quick_replies
         (label, body, category, source, created_by, link_url, image_data, image_type, image_name, sort)
       SELECT left(coalesce(nullif(label,''), left(body,40)) || ' (copy)', 200),
              body,
              CASE WHEN $2 THEN $3 ELSE category END,
              'manual', $4, link_url, image_data, image_type, image_name, sort
         FROM app.quick_replies WHERE id = $1 AND active
       RETURNING id,label,body,category,sort,usage_count,source,link_url,image_name,image_type,(image_data IS NOT NULL) AS has_image`,
      [req.params.id, given, cat, agentName(req)])).rows[0]
    if (!r) return res.status(404).json({ error: 'not found' })
    res.json(r)
  } catch (e) { res.status(500).json({ error: e.message }) }
})
app.delete('/api/quick-replies/:id', authRequired, async (req, res) => {
  try { await dbQuery(`UPDATE app.quick_replies SET active=false, updated_at=now() WHERE id=$1`, [req.params.id]); res.json({ ok: true }) }
  catch (e) { res.status(500).json({ error: e.message }) }
})
// Analyze past chats → most-repeated agent replies (candidates to add). No AI cost (pure SQL).
app.post('/api/quick-replies/suggest', authRequired, async (req, res) => {
  try {
    const limit = Math.min(50, Math.max(1, +req.body?.limit || 15))
    const rows = (await dbQuery(QR_SUGGEST_SQL, [limit])).rows
    res.json({ suggestions: rows.map(r => ({ body: r.body, count: +r.c, label: shortLabel(r.body) })) })
  } catch (e) { res.status(500).json({ error: e.message }) }
})
// One-time seed: if there are no quick replies yet, insert the top-5 most-repeated replies.
app.post('/api/quick-replies/seed', authRequired, async (req, res) => {
  try {
    const have = +(await dbQuery(`SELECT count(*) c FROM app.quick_replies WHERE active`)).rows[0].c
    if (have > 0) return res.json({ seeded: 0, replies: (await dbQuery(`SELECT id,label,body,category,sort,usage_count,source,link_url,image_name,image_type,(image_data IS NOT NULL) AS has_image FROM app.quick_replies WHERE active ORDER BY sort,usage_count DESC`)).rows })
    const cands = (await dbQuery(QR_SUGGEST_SQL, [5])).rows
    let i = 0
    for (const c of cands) { await dbQuery(`INSERT INTO app.quick_replies (label,body,source,sort,created_by) VALUES ($1,$2,'suggested',$3,$4)`, [shortLabel(c.body), c.body, i, agentName(req)]); i++ }
    res.json({ seeded: cands.length, replies: (await dbQuery(`SELECT id,label,body,category,sort,usage_count,source,link_url,image_name,image_type,(image_data IS NOT NULL) AS has_image FROM app.quick_replies WHERE active ORDER BY sort,usage_count DESC`)).rows })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// ── Instant Replies ke do darje: group → sub-category → reply ───────────────
//
// Pehle sirf ek darja tha (`quick_replies.category`), aur waqt ke saath 48
// categories ban gayin. AI Supervisor ke patle panel me 48 chip ki deewar khari
// ho jati thi aur replies us ke neeche kahin gum — maalik ko lagta tha ke
// Instant Replies dikh hi nahi rahin.
//
// Ab sub-category wahi purana `category` ka matn hai (kisi reply ko chhua nahi
// gaya), aur `app.reply_topics` batati hai ke kaun si sub-category kis group me
// baithti hai. `shared` wala group har doosre group ke andar bhi dikhta hai —
// "Common" isi liye shared hai: us ki replies DTF Transfers aur Custom Apparel,
// dono me nazar aati hain. Ye naam se nahi, jhande se tay hota hai, taake aage
// koi bhi group shared bane ya hat jaye.
const RG_SELECT = `SELECT id,name,sort,shared FROM app.reply_groups WHERE active ORDER BY sort ASC, name ASC`
// Topic ki fehrist me wo naam bhi aate hain jo sirf kisi reply par likhe hain
// (reply_topics me unki qatar nahi). Warna purani reply board se ghayab ho jati.
const RT_SELECT = `
  SELECT c.name, t.group_id, coalesce(t.sort, 9999) AS sort
    FROM (SELECT name FROM app.reply_topics
          UNION
          SELECT DISTINCT category FROM app.quick_replies
           WHERE active AND category IS NOT NULL AND category <> '') c
    LEFT JOIN app.reply_topics t ON t.name = c.name
   ORDER BY sort ASC, c.name ASC`

const replyTree = async () => ({
  groups: (await dbQuery(RG_SELECT)).rows,
  topics: (await dbQuery(RT_SELECT)).rows,
})

app.get('/api/reply-groups', authRequired, async (req, res) => {
  try { res.json(await replyTree()) }
  catch (e) { res.status(500).json({ error: e.message }) }
})

app.post('/api/reply-groups', authRequired, async (req, res) => {
  const name = String(req.body?.name ?? '').trim()
  if (!name) return res.status(400).json({ error: 'name required' })
  try {
    const next = +(await dbQuery(`SELECT coalesce(max(sort),-1)+1 n FROM app.reply_groups WHERE active`)).rows[0].n
    const r = (await dbQuery(
      `INSERT INTO app.reply_groups (name, sort, shared, created_by)
       VALUES ($1,$2,$3,$4) RETURNING id,name,sort,shared`,
      [name, next, req.body?.shared === true, agentName(req)])).rows[0]
    res.json(r)
  } catch (e) { res.status(500).json({ error: e.message }) }
})

app.patch('/api/reply-groups/:id', authRequired, async (req, res) => {
  const b = req.body || {}
  try {
    const r = (await dbQuery(
      `UPDATE app.reply_groups SET
         name   = coalesce(nullif($2,''), name),
         shared = coalesce($3, shared),
         sort   = coalesce($4, sort),
         updated_at = now()
       WHERE id=$1 AND active RETURNING id,name,sort,shared`,
      [req.params.id,
       b.name == null ? '' : String(b.name).trim(),
       typeof b.shared === 'boolean' ? b.shared : null,
       Number.isFinite(+b.sort) ? +b.sort : null])).rows[0]
    if (!r) return res.status(404).json({ error: 'not found' })
    res.json(r)
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Group hatane se na sub-category marti hai na reply — sub-categories bas
// "Ungrouped" me chali jati hain, jahan se dobara kahin bhi ghaseeti ja sakti
// hain. ON DELETE SET NULL wahi kaam karta hai, magar group ki qatar rakh kar
// (active=false) purani tarteeb bhi mehfooz rehti hai.
app.delete('/api/reply-groups/:id', authRequired, async (req, res) => {
  try {
    await dbQuery(`UPDATE app.reply_topics SET group_id=NULL, updated_at=now() WHERE group_id=$1`, [req.params.id])
    await dbQuery(`UPDATE app.reply_groups SET active=false, updated_at=now() WHERE id=$1`, [req.params.id])
    res.json({ ok: true })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Board par ghaseetne ka natija: kaun si sub-category kis group me, kis
// tarteeb se. Ek hi call me sab, taake aadhi tarteeb kabhi save na ho.
app.post('/api/reply-groups/assign', authRequired, async (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items.slice(0, 500) : []
  if (!items.length) return res.status(400).json({ error: 'items required' })
  const names = items.map((i) => String(i.name ?? '').trim()).filter(Boolean)
  if (!names.length) return res.status(400).json({ error: 'items required' })
  try {
    await dbQuery(
      `INSERT INTO app.reply_topics (name, group_id, sort)
       SELECT * FROM (SELECT unnest($1::text[]) AS name, unnest($2::uuid[]) AS group_id, unnest($3::int[]) AS sort) v
       ON CONFLICT (name) DO UPDATE SET group_id = excluded.group_id, sort = excluded.sort, updated_at = now()`,
      [names,
       items.map((i) => (i.group_id ? String(i.group_id) : null)),
       items.map((i, n) => Number.isFinite(+i.sort) ? +i.sort : n)])
    res.json({ ok: true, updated: names.length })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Khali sub-category banana — pehle ye mumkin nahi tha, sub-category sirf tab
// wajood me aati thi jab koi reply us ka naam likhe.
app.post('/api/reply-groups/topic', authRequired, async (req, res) => {
  const name = String(req.body?.name ?? '').trim()
  if (!name) return res.status(400).json({ error: 'name required' })
  try {
    const next = +(await dbQuery(`SELECT coalesce(max(sort),-1)+1 n FROM app.reply_topics`)).rows[0].n
    const r = (await dbQuery(
      `INSERT INTO app.reply_topics (name, group_id, sort) VALUES ($1,$2,$3)
       ON CONFLICT (name) DO UPDATE SET group_id = excluded.group_id, updated_at = now()
       RETURNING name, group_id, sort`,
      [name, req.body?.group_id ? String(req.body.group_id) : null, next])).rows[0]
    res.json(r)
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Sub-category hatana. Us ki replies mitti nahi — Uncategorised me chali jati
// hain, bilkul jaise pehle "Remove topic" karta tha.
app.delete('/api/reply-groups/topic/:name', authRequired, async (req, res) => {
  const name = String(req.params.name ?? '').trim()
  if (!name) return res.status(400).json({ error: 'name required' })
  try {
    const moved = (await dbQuery(
      `UPDATE app.quick_replies SET category=NULL, updated_at=now()
        WHERE active AND coalesce(category,'') = $1`, [name])).rowCount
    await dbQuery(`DELETE FROM app.reply_topics WHERE name=$1`, [name])
    res.json({ ok: true, moved })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Agent ne ek field pe Validate dabaya -> wahi ek field DB me save.
app.post('/api/leads/field/:id', authRequired, async (req, res) => {
  try {
    // Section-wise validate permission — role ko is section ki fields validate/fill karne ki ijazat hai?
    const section = FIELD_SECTION[req.body?.field]
    if (section && !reqCan(req, 'validate:' + section)) {
      return res.status(403).json({ error: `Aapke role ko "${section}" section ke fields validate/fill karne ki permission nahi hai.` })
    }
    const saved = await saveLeadField({
      conversationId: req.params.id, field: req.body?.field, value: req.body?.value,
      convName: findById('conversations', req.params.id)?.name,
    })
    // Audit — kis user ne kaunsa field KAB validate/update kiya (id + naam + time)
    if (saved.saved) { try { await saveFieldAudit(req.params.id, req.body?.field, agentName(req), req.user?.id) } catch {} }
    // Decoinks sync SECONDARY hai — field DB me save ho chuki. Sync fail ho to bhi field-save
    // fail NAHI hona chahiye (warna Submit "could not be saved" dikhata hai jabki save ho gaya).
    let sync = null
    if (saved.saved) {
      try { sync = await completeLead(req.params.id) }
      catch (e) { console.warn('[decoinks sync]', e.message); sync = { ok: false, error: e.message } }
    }
    res.json({ ...saved, sync })
  } catch (e) { res.status(e.status || 500).json({ error: e.message }) }
})
// Agent-reviewed fields ko idempotently Decoinks dashboard lead me sync karo.
app.post('/api/leads/complete/:id', authRequired, async (req, res) => {
  try { res.json(await completeLead(req.params.id)) }
  catch (e) { res.status(e.status || 500).json({ error: e.message }) }
})

// ---- BlankTex Product Master (read-only) — Lead Panel ka style picker ----
// Decoinks ke /products jaisa hi source, taaki dono jagah wahi DIGI styles/colors/sizes/SKU dikhein.
app.get('/api/catalog/styles', authRequired, async (req, res) => {
  try { res.json(await listStyles({ search: req.query.search || '', limit: req.query.limit })) }
  catch (e) { res.status(e.status || 500).json({ error: e.message }) }
})
app.get('/api/catalog/styles/:id', authRequired, async (req, res) => {
  try { res.json(await getStyle(req.params.id)) }
  catch (e) { res.status(e.status || 500).json({ error: e.message }) }
})
// Products page ka spec sheet — rang, naap aur sab se bara print area.
app.get('/api/catalog/styles/:id/sheet', authRequired, async (req, res) => {
  try { res.json(await getStyleSheet(req.params.id)) }
  catch (e) { res.status(e.status || 500).json({ error: e.message }) }
})

// ---- Quotation / Invoice / Sales Order generate (numbers Decoinks ke shared counter se) ----
const DOC_SECTION = { quotation: 'quote', invoice: 'invoice', order: 'order' }
app.get('/api/leads/documents/:id', authRequired, async (req, res) => {
  try { res.json(await documentStatus(req.params.id)) }
  catch (e) { res.status(e.status || 500).json({ error: e.message }) }
})
app.post('/api/leads/documents/:id/:kind', authRequired, async (req, res) => {
  const section = DOC_SECTION[req.params.kind]
  if (!section) return res.status(400).json({ error: 'Unknown document type' })
  if (!reqCan(req, 'validate:' + section)) {
    return res.status(403).json({ error: `Aapke role ko "${section}" section ke documents generate karne ki permission nahi hai.` })
  }
  try {
    const out = await generateDocument({
      conversationId: req.params.id, kind: req.params.kind,
      convName: findById('conversations', req.params.id)?.name,
      actor: agentName(req),
    })
    // number/totals bhi normal fields hain — audit wahi tarah se.
    for (const f of Object.keys(out.fields || {})) {
      try { await saveFieldAudit(req.params.id, f, agentName(req), req.user?.id) } catch {}
    }
    res.json(out)
  } catch (e) { res.status(e.status || 500).json({ error: e.message }) }
})

// ---- Quick-send asset images (Zelle/CashApp/PayPal QR, brochure, etc.) ----
// Agent ek baar upload kare (base64), sab agents ko milega; SendPanel "Send to Chat" pe
// text ke bajaye ye image bhejta hai.
app.get('/api/quick-assets', authRequired, (req, res) => res.json(getSetting('quick_assets') || {}))
app.post('/api/quick-assets', authRequired, (req, res) => {
  const { key, dataBase64 } = req.body || {}
  if (!key || !dataBase64) return res.status(400).json({ error: 'key and dataBase64 required' })
  if (String(dataBase64).length > 8 * 1024 * 1024) return res.status(400).json({ error: 'image too large (max ~6MB)' })
  const cur = getSetting('quick_assets') || {}
  cur[key] = dataBase64
  setSetting('quick_assets', cur)
  res.json({ ok: true, key })
})
app.delete('/api/quick-assets/:key', authRequired, (req, res) => {
  const cur = getSetting('quick_assets') || {}
  delete cur[req.params.key]
  setSetting('quick_assets', cur)
  res.json({ ok: true })
})

// Add a document to the Knowledge Base (embed → Qdrant `documents`).
app.post('/api/ai/ingest', authRequired, async (req, res) => {
  const { title, text, category = 'general', language = 'en', author = '', access_level = 'public' } = req.body || {}
  if (!text || !text.trim()) return res.status(400).json({ error: 'text required' })
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured' })
  if (!qdrantConfigured()) return res.status(400).json({ error: 'Qdrant not configured' })
  try {
    const [vec] = await embed(text)
    const id = randomUUID()
    await new QdrantClient().upsert('documents', [{
      id, vector: vec,
      payload: { text, title: title || '', category, language, author, access_level, doc_id: id, token_count: Math.round(text.length / 4) },
    }])
    res.json({ ok: true, id })
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.code, hint: e.hint })
  }
})

// Backfill: embed ALL existing messages into Qdrant (one-time / on demand).
app.post('/api/ai/ingest-messages', authRequired, async (req, res) => {
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured' })
  if (!qdrantConfigured()) return res.status(400).json({ error: 'Qdrant not configured' })
  const all = getAll('messages').filter((m) => m.text && m.text.trim() && m.text !== '[attachment]')
  try {
    const q = new QdrantClient()
    await ensureMsgCollection(q)
    let done = 0
    const BATCH = 100
    for (let i = 0; i < all.length; i += BATCH) {
      const slice = all.slice(i, i + BATCH)
      const vecs = await embed(slice.map((m) => m.text))
      const points = slice.map((m, j) => ({
        id: pointId(m.id),
        vector: vecs[j],
        payload: {
          message_id: String(m.id), conversation_id: m.conversation_id,
          dir: m.dir, via: m.via || '', time: m.time || '',
          text: m.text, created_at: m.created_at || '',
        },
      }))
      await q.upsert(MSG_COLLECTION, points)
      done += slice.length
    }
    res.json({ ok: true, total: all.length, ingested: done, collection: MSG_COLLECTION })
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.code, hint: e.hint })
  }
})

// Translation assist: understand the last customer message + suggest a reply.
app.post('/api/ai/translate-assist', authRequired, async (req, res) => {
  const { text } = req.body || {}
  if (!text || !text.trim()) return res.status(400).json({ error: 'text required' })
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured — set OPENAI_API_KEY' })
  const sys = `You help a customer-support agent at a custom apparel print shop. The customer's last message may be in broken English, Spanish, or another language. Respond with ONLY a JSON object:
{
 "detectedLanguage": string,        // e.g. "English", "Spanish"
 "explanation": string,             // what the customer means, in SIMPLE clear English (1-3 sentences)
 "replyEn": string,                 // a helpful, professional suggested reply IN ENGLISH
 "replyNative": string              // replyEn translated into the customer's language; if the customer's language is English, return ""
}`
  try {
    const out = await chatJSON(sys, text.trim(), { tag: 'translate-assist', model: aiModelFor('translate') })
    res.json(out)
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.code, hint: e.hint })
  }
})

// ✓ Fix in the reply box (owner, 30 Nov 2026): spelling, grammar and punctuation only, on
// click. A fix that changes any number or price is refused and the agent's text stays.
app.post('/api/ai/proofread', authRequired, async (req, res) => {
  const text = String(req.body?.text || '')
  if (!text.trim()) return res.status(400).json({ error: 'text required' })
  if (text.length > 4000) return res.status(400).json({ error: 'Message is too long to check (4,000 characters max).' })
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured — set OPENAI_API_KEY' })
  const sys = `You proofread a reply that a support agent at a US custom T-shirt and DTF transfer printing shop is about to send to a customer.
Fix spelling, grammar, punctuation and capitalization so it reads as a clean, professional message: capitalize the first word of each sentence and people's names, and expand chat shorthand (u -> you, ur -> your, plz/pls -> please, thx -> thanks).
Otherwise keep the agent's own words, tone, meaning and length.
Never change, add or remove: prices, quantities, sizes, size breakdowns (keep "S:6 M:10" exactly as written), measurements, dates, times, order/invoice/quote numbers, links, emails, phone numbers, emojis, line breaks or bullet points.
Keep the language the agent wrote in. Do not add greetings, sign-offs, quotes or explanations.
Return ONLY the corrected message. If nothing needs fixing, return it exactly as given.`
  try {
    let fixed = await chatText(sys, text, { temperature: 0, tag: 'proofread' })
    fixed = String(fixed || '').replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/, '')
    fixed = fixed.split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n')
    if (/^"[\s\S]*"$/.test(fixed) && !/^"/.test(text.trim())) fixed = fixed.slice(1, -1)
    const nums = (s) => (String(s).match(/\d+(?:[.,:/-]\d+)*/g) || []).join('|')
    if (!fixed.trim()) return res.json({ text, changed: false })
    if (nums(fixed) !== nums(text)) return res.json({ text, changed: false, guarded: true })
    res.json({ text: fixed, changed: fixed !== text })
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message })
  }
})

// Verify a translation: back-translate text WORD BY WORD to English so the agent can
// confirm the translation is accurate.
app.post('/api/ai/verify-translation', authRequired, async (req, res) => {
  const { text } = req.body || {}
  if (!text || !text.trim()) return res.status(400).json({ error: 'text required' })
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured — set OPENAI_API_KEY' })
  const sys = `The agent wants to verify a reply written in another language. Back-translate it to English so they can check it is correct. Respond with ONLY a JSON object:
{
 "literal": string,                          // a faithful, fairly literal English translation of the whole text
 "pairs": [ { "src": string, "en": string } ] // word-by-word (or short phrase) mapping: each source word/phrase → its English meaning, in order
}`
  try {
    const out = await chatJSON(sys, text.trim(), { tag: 'verify-translation', model: aiModelFor('translate_verify') })
    res.json({ ok: true, literal: out.literal || '', pairs: Array.isArray(out.pairs) ? out.pairs : [] })
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.code, hint: e.hint })
  }
})

// Conversation summary — generated on demand, saved ONLY in Qdrant (`crm_summaries`
// collection — the single store for AI summaries; Postgres no longer caches them), and
// updated INCREMENTALLY: only the NEW messages (since the saved summary) are sent
// to the model, which merges them into the existing detailed summary.
// Messages in the SAME order the chat shows them (array/insertion order). The bulk
// import gave historical messages near-identical created_at, so sorting by it would
// scramble order — array order is the source of truth the agent actually sees.
const sortedConvMsgs = (cid) => getAll('messages').filter((m) => m.conversation_id === cid)
const fmtMsg = (m) => `${m.dir === 'in' ? 'Customer' : m.dir === 'out' ? 'Agent' : 'System'}: ${m.text}`

// ============================================================
// AI TRAINING — chats go-through kar ke recommended reply + logic aur extracted
// fields dekho/correct karo. Har correction app.ai_training me save hoti hai
// (download JSONL/CSV) AUR few-shot ban ke agli baar ke suggestions behtar karti hai.
// ============================================================
const trainMsgs = (cid) => sortedConvMsgs(cid)
  .filter((m) => m.dir !== 'note')
  .map((m, idx) => ({ m, idx, k: Number(m.ts) || Date.parse(m.created_at) || 0 }))
  .sort((a, b) => (a.k - b.k) || (a.idx - b.idx))
  .map(({ m }) => m)
async function trainFewShot(kind, limit = 6) {
  try { const r = await dbQuery(`SELECT ai_output, corrected FROM app.ai_training WHERE kind=$1 ORDER BY created_at DESC LIMIT $2`, [kind, limit]); return r.rows }
  catch { return [] }
}

// Recommended reply + LOGIC (reasoning). Agent ki past corrections few-shot me jaati hain.
app.post('/api/ai-training/reply/:id', authRequired, requirePerm('page:ai-training'), async (req, res) => {
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured — set OPENAI_API_KEY' })
  const conv = findById('conversations', req.params.id)
  if (!conv) return res.status(404).json({ error: 'conversation not found' })
  let msgs = trainMsgs(req.params.id)
  const upto = Number(req.body?.upto)                       // walkthrough: sirf pehle `upto` messages ko context lo
  if (Number.isFinite(upto) && upto > 0) msgs = msgs.slice(0, upto)
  if (!msgs.length) return res.json({ empty: true })
  const actual = String(req.body?.actual || '').trim()       // agent ne actually kya bheja (review ke liye)
  const shots = (await trainFewShot('reply', 6)).filter((s) => s.corrected?.reply)
  const examples = shots.map((s, i) => `Example ${i + 1}:\nAI had suggested: ${s.ai_output?.reply || ''}\nAgent corrected it to: ${s.corrected.reply}`).join('\n\n')
  const sys = `You are an AI Supervisor for a custom apparel print shop's sales agents (hoodies, t-shirts, jerseys, DTF transfers, embroidery). You do TWO things: (1) write the ideal NEXT reply to the customer, and (2) review the agent's ACTUAL reply.
ALWAYS write "reply", "logic" and "review" in ENGLISH — even if the customer (or examples) wrote in another language. Be professional, concise and helpful.
${examples ? `\nThe agent has previously corrected AI replies like the examples below — MATCH their style, tone and logic (keep language English):\n${examples}\n` : ''}${actual ? `\nThe agent ACTUALLY replied: "${actual}"\nIn "review", say what is MISSING or weak in that actual reply and WHY your recommended reply is better (1-2 sentences). If the actual reply is already great, say so.` : '\nThere is no actual agent reply to review yet — leave "review" empty.'}
Respond with ONLY a JSON object: { "reply": string, "logic": string, "review": string }   // all in English; logic = why this reply; review = what's missing / why better in the agent's actual reply.`
  try {
    const out = await chatJSON(sys, msgs.map(fmtMsg).join('\n'))
    res.json({ ok: true, reply: out.reply || '', logic: out.logic || '', review: out.review || '', trainedFrom: shots.length })
  } catch (e) { res.status(e.status || 500).json({ error: e.message, code: e.code, hint: e.hint }) }
})

// Extracted fields + LOGIC
app.post('/api/ai-training/extract/:id', authRequired, requirePerm('page:ai-training'), async (req, res) => {
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured — set OPENAI_API_KEY' })
  const conv = findById('conversations', req.params.id)
  if (!conv) return res.status(404).json({ error: 'conversation not found' })
  const msgs = trainMsgs(req.params.id)
  if (!msgs.length) return res.json({ empty: true })
  const shots = (await trainFewShot('fields', 6)).filter((s) => s.corrected?.fields)
  const examples = shots.map((s, i) => `Example ${i + 1}: Agent corrected the fields to: ${JSON.stringify(s.corrected.fields)}`).join('\n')
  const sys = `You are an assistant for a custom apparel print shop. From the conversation, extract the lead/sales fields AND for EACH field explain WHY (short reason from the chat). All "why" reasons MUST be written in ENGLISH.
${examples ? `\nThe agent has corrected extractions like this before — learn from them:\n${examples}\n` : ''}
Respond with ONLY a JSON object:
{
 "fields": {
   "stage": string,          // New Inquiry | Qualification | Quote Sent | Order Confirmed | Won | Lost
   "qualification": string,  // Hot | Warm | Cold
   "intent": string,         // High | Medium | Low
   "product": string,        // kya chahiye
   "quantity": string,
   "budget": string,
   "next_action": string
 },
 "why": {
   "stage": string, "qualification": string, "intent": string,
   "product": string, "quantity": string, "budget": string, "next_action": string
 }   // har field ka 1-line reason (why this value)
}`
  try {
    const out = await chatJSON(sys, msgs.map(fmtMsg).join('\n'))
    res.json({ ok: true, fields: out.fields || {}, why: out.why || {}, trainedFrom: shots.length })
  } catch (e) { res.status(e.status || 500).json({ error: e.message, code: e.code, hint: e.hint }) }
})

// Save a correction — training example. kind = 'reply' | 'fields'.
app.post('/api/ai-training/save', authRequired, requirePerm('page:ai-training'), async (req, res) => {
  const { conversationId, kind, aiOutput, corrected, upto } = req.body || {}
  if (!['reply', 'fields'].includes(kind)) return res.status(400).json({ error: 'kind must be reply|fields' })
  const conv = conversationId ? findById('conversations', conversationId) : null
  let ctx = conversationId ? trainMsgs(conversationId).map((m) => ({ dir: m.dir, text: m.text || '' })) : []
  if (Number.isFinite(Number(upto)) && Number(upto) > 0) ctx = ctx.slice(0, Number(upto))   // walkthrough: reply se pehle ka context
  const context = { messages: ctx }
  try {
    await dbQuery(`INSERT INTO app.ai_training (id, conversation_id, conv_name, kind, ai_output, corrected, context, author)
                   VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8)`,
      [randomUUID(), conversationId || null, conv?.name || null, kind, JSON.stringify(aiOutput || {}), JSON.stringify(corrected || {}), JSON.stringify(context), agentName(req)])
    res.json({ ok: true })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Kitni corrections save hui — stats.
app.get('/api/ai-training/stats', authRequired, requirePerm('page:ai-training'), async (req, res) => {
  try {
    const r = await dbQuery(`SELECT kind, count(*)::int n FROM app.ai_training GROUP BY kind`)
    res.json({ total: r.rows.reduce((s, x) => s + x.n, 0), byKind: Object.fromEntries(r.rows.map((x) => [x.kind, x.n])) })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Export dataset — ?format=jsonl (default) | csv. Browser download ke liye ?t= token.
app.get('/api/ai-training/export', authImg, requirePerm('page:ai-training'), async (req, res) => {
  const format = String(req.query.format || 'jsonl').toLowerCase()
  try {
    const r = await dbQuery(`SELECT conversation_id, conv_name, kind, ai_output, corrected, context, author, created_at FROM app.ai_training ORDER BY created_at`)
    if (format === 'csv') {
      const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`
      const lines = ['created_at,kind,customer,conversation_id,ai_output,corrected,author']
      for (const row of r.rows) lines.push([row.created_at, row.kind, row.conv_name, row.conversation_id, JSON.stringify(row.ai_output), JSON.stringify(row.corrected), row.author].map(esc).join(','))
      res.setHeader('Content-Type', 'text/csv'); res.setHeader('Content-Disposition', 'attachment; filename="ai-training.csv"')
      return res.send(lines.join('\n'))
    }
    const lines = r.rows.map((row) => {
      if (row.kind === 'reply') {
        const messages = (row.context?.messages || []).map((m) => ({ role: m.dir === 'in' ? 'user' : 'assistant', content: m.text || '' }))
        return JSON.stringify({ type: 'reply', messages, ai_suggested: row.ai_output?.reply || '', corrected_reply: row.corrected?.reply || '', logic: row.corrected?.logic || row.ai_output?.logic || '' })
      }
      return JSON.stringify({ type: 'fields', messages: row.context?.messages || [], ai_fields: row.ai_output?.fields || {}, corrected_fields: row.corrected?.fields || {} })
    })
    res.setHeader('Content-Type', 'application/x-ndjson'); res.setHeader('Content-Disposition', 'attachment; filename="ai-training.jsonl"')
    res.send(lines.join('\n'))
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// The EDITABLE part of the summary prompt (agent can change it → "Save as default").
// The fixed JSON schema is always appended by the server so the output stays parseable
// no matter what the agent writes (UI depends on these 4 fields).
const SUMMARY_DEFAULT_PROMPT = `Summarize this customer conversation for an agent who is taking over, so they instantly understand what happened WITHOUT reading the whole chat. Be detailed and specific.`
const SUMMARY_SCHEMA_SUFFIX = `

Respond with ONLY a JSON object:
{
 "overview": string,        // 3-5 sentence plain-English overview
 "keyPoints": string[],     // detailed bullet facts: what the customer wants, products, quantities, sizes, colors, prices/quotes, decisions, dates
 "status": string,          // current stage (e.g. "Awaiting quote approval")
 "nextStep": string         // what the agent should do next
}`
const summaryPromptFull = (p) => `${(p && String(p).trim()) || SUMMARY_DEFAULT_PROMPT}${SUMMARY_SCHEMA_SUFFIX}`
const savedSummaryPrompt = () => getSetting('summary_prompt') || SUMMARY_DEFAULT_PROMPT
const SUMMARY_UPDATE = `You maintain a running, DETAILED summary of a customer-support conversation so an agent taking over understands everything WITHOUT reading the whole chat. You are given the EXISTING summary (JSON) and ONLY the NEW messages since it was written. Merge the new messages into the summary: keep all still-relevant key points, ADD the new information, and update status and nextStep. Do not drop earlier facts that still matter. Respond with ONLY a JSON object: { "overview": string, "keyPoints": string[], "status": string, "nextStep": string }`

// Filter a conversation's messages to a time window. days>0 = rolling last-N-days;
// from/to = "YYYY-MM-DD" custom range (inclusive). Empty = full chat.
function windowSummaryMsgs(msgs, { days, from, to }) {
  const tsOf = (m) => Number(m.ts) || Date.parse(m.created_at) || 0
  if (from || to) {
    const fromTs = from ? Date.parse(`${from}T00:00:00Z`) : 0
    const toTs = to ? Date.parse(`${to}T23:59:59Z`) : Date.now()
    return msgs.filter((m) => { const t = tsOf(m); return t >= fromTs && t <= toTs })
  }
  const d = Number(days) || 0
  if (d > 0) { const cutoff = Date.now() - d * 86400000; return msgs.filter((m) => tsOf(m) >= cutoff) }
  return msgs
}

// ---- Summary store: Qdrant ONLY (collection `crm_summaries`) ----
const SUMMARY_COLLECTION = 'crm_summaries'
let summaryCollectionReady = false
async function ensureSummaryCollection(q) {
  if (summaryCollectionReady) return
  await q.ensureCollection(SUMMARY_COLLECTION, { size: 1536 })
  try { await q.createPayloadIndex(SUMMARY_COLLECTION, 'conversation_id', 'keyword') } catch { /* already indexed */ }
  try { await q.createPayloadIndex(SUMMARY_COLLECTION, 'kind', 'keyword') } catch { /* already indexed */ }
  summaryCollectionReady = true
}
const summaryText = (s) => [s?.overview, ...(Array.isArray(s?.keyPoints) ? s.keyPoints : []), s?.status, s?.nextStep].filter(Boolean).join('\n')
// Read the saved summary point for a conversation from Qdrant (null if none / unreachable).
async function getSummaryPoint(convId) {
  if (!qdrantConfigured()) return null
  try {
    const q = new QdrantClient()
    await ensureSummaryCollection(q)
    const [pt] = await q.retrieve(SUMMARY_COLLECTION, [pointId(`summary:${convId}`)])
    return pt?.payload || null
  } catch { return null }
}
// Save the summary to Qdrant (embedded so summaries are semantically searchable too).
async function saveSummaryPoint(convId, summary, count, at) {
  const q = new QdrantClient()
  await ensureSummaryCollection(q)
  let vec
  try { [vec] = await embed(summaryText(summary).slice(0, 8000) || 'empty summary') }
  catch { vec = new Array(1536).fill(0) }   // never lose the summary because embedding failed
  await q.upsert(SUMMARY_COLLECTION, [{
    id: pointId(`summary:${convId}`),
    vector: vec,
    payload: { kind: 'conversation_summary', conversation_id: String(convId), summary, summary_count: count, summary_at: at },
  }])
}

// GET → return the saved summary from Qdrant (does NOT call the model). Reports how many new messages exist.
app.get('/api/ai/summary/:id', authRequired, async (req, res) => {
  const conv = findById('conversations', req.params.id)
  if (!conv) return res.status(404).json({ error: 'conversation not found' })
  const total = sortedConvMsgs(req.params.id).length
  if (!total) return res.json({ empty: true })
  const saved = await getSummaryPoint(conv.id)
  const covered = saved?.summary_count || 0
  res.json({
    ok: true,
    cached: !!saved?.summary,
    summary: saved?.summary || null,
    summaryAt: saved?.summary_at || null,
    coveredCount: covered,
    totalCount: total,
    newCount: Math.max(0, total - covered),
    stale: !!saved?.summary && total > covered,
    prompt: savedSummaryPrompt(),           // current default prompt (editable in UI)
    defaultPrompt: SUMMARY_DEFAULT_PROMPT,   // built-in, for "Reset to default"
  })
})

// POST → generate (first time, full) or update (incremental — only new messages) + SAVE to Qdrant only.
app.post('/api/ai/summary/:id', authRequired, async (req, res) => {
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured — set OPENAI_API_KEY' })
  if (!qdrantConfigured()) return res.status(400).json({ error: 'Qdrant not configured — summaries are stored in Qdrant (set QDRANT_URL)' })
  const conv = findById('conversations', req.params.id)
  if (!conv) return res.status(404).json({ error: 'conversation not found' })
  const allMsgs = sortedConvMsgs(req.params.id)
  if (!allMsgs.length) return res.json({ empty: true })

  const { days = 0, from = '', to = '', prompt = '', savePrompt = false } = req.body || {}
  // "Save as default" — persist the edited prompt globally (applies to all chats/agents).
  if (savePrompt && prompt && String(prompt).trim()) { setSetting('summary_prompt', String(prompt).trim()); await flush() }

  const windowed = (Number(days) > 0) || !!from || !!to
  const defaultP = savedSummaryPrompt()
  const promptGiven = prompt && String(prompt).trim()
  const customPrompt = promptGiven && String(prompt).trim() !== defaultP.trim()
  // Ad-hoc = any time window, OR a temporary (unsaved & different) prompt. These are a
  // fresh one-off generation and do NOT overwrite the persisted running (full) summary.
  const adhoc = windowed || (customPrompt && !savePrompt)
  const effectivePrompt = promptGiven ? String(prompt) : defaultP

  try {
    if (adhoc) {
      const msgs = windowSummaryMsgs(allMsgs, { days: Number(days), from, to })
      if (!msgs.length) return res.json({ ok: true, adhoc: true, empty: 'window', count: 0 })
      const summary = await chatJSON(summaryPromptFull(effectivePrompt), msgs.map(fmtMsg).join('\n'))
      return res.json({ ok: true, adhoc: true, summary, count: msgs.length, window: { days: Number(days) || 0, from, to } })
    }

    // Default running summary: incremental cache over the FULL chat, persisted.
    const saved = await getSummaryPoint(conv.id)
    const covered = saved?.summary_count || 0
    const hasCache = !!saved?.summary
    let summary, mode
    if (hasCache && allMsgs.length <= covered) {
      summary = saved.summary; mode = 'unchanged'
    } else if (hasCache && covered > 0) {
      const fresh = allMsgs.slice(covered).map(fmtMsg).join('\n')
      summary = await chatJSON(SUMMARY_UPDATE, `EXISTING SUMMARY:\n${JSON.stringify(saved.summary)}\n\nNEW MESSAGES:\n${fresh}`)
      mode = 'incremental'
    } else {
      summary = await chatJSON(summaryPromptFull(effectivePrompt), allMsgs.map(fmtMsg).join('\n'))
      mode = 'full'
    }
    const summaryAt = new Date().toISOString()
    await saveSummaryPoint(conv.id, summary, allMsgs.length, summaryAt)
    res.json({ ok: true, mode, summary, coveredCount: allMsgs.length, totalCount: allMsgs.length, newCount: 0, summaryAt })
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.code, hint: e.hint })
  }
})

// AI Recommended Reply — replies to the customer messages that arrived AFTER the
// agent's last reply (the UNANSWERED ones). Cheap when nothing is pending (no AI call).
// AI suggested reply: owner ne 24 Nov 2026 ko band karwaya (credits) — koi bhi raasta ise na chala sake.
const AI_REPLY_ENABLED = false
app.post('/api/ai/recommend-reply/:id', authRequired, async (req, res) => {
  if (!AI_REPLY_ENABLED) return res.status(403).json({ error: 'AI suggested reply is turned off', disabled: true })
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured — set OPENAI_API_KEY' })
  const conv = findById('conversations', req.params.id)
  if (!conv) return res.status(404).json({ error: 'conversation not found' })
  const msgs = sortedConvMsgs(req.params.id)
  if (!msgs.length) return res.json({ empty: true })

  // Index of the agent's last outgoing message; customer messages after it are "pending".
  let lastOut = -1
  for (let i = msgs.length - 1; i >= 0; i--) { if (msgs[i].dir === 'out') { lastOut = i; break } }
  const pendingMsgs = msgs.slice(lastOut + 1).filter((m) => m.dir === 'in')
  const force = !!req.body?.force

  // Nothing new to answer and not forced → tell the UI, skip the AI call.
  if (!pendingMsgs.length && !force) return res.json({ ok: true, pending: false, pendingCount: 0 })

  // What to reply to: the unanswered messages (or, if forced with none pending, the last customer message).
  const targets = pendingMsgs.length ? pendingMsgs : msgs.filter((m) => m.dir === 'in').slice(-1)
  if (!targets.length) return res.json({ ok: true, pending: false, pendingCount: 0 })
  const targetText = targets.map((m) => m.text).join('\n')

  try {
    const kb = await ragContext(targetText)
    const sys = `You are an AI sales assistant for a custom apparel print shop (hoodies, t-shirts, jerseys, DTF transfers, embroidery). Write the agent's NEXT reply.

LANGUAGE RULE (critical): Detect the language of the UNANSWERED customer message(s) ONLY — ignore the language of earlier messages. Write your reply in EXACTLY that language. If the unanswered message(s) are in English, reply in English. If they are in Spanish, reply in Spanish. If the language is unclear, mixed, or just an emoji/number, default to English. NEVER reply in a different language than the customer's latest unanswered message(s).

COVERAGE RULE: The customer may have sent SEVERAL unanswered messages or questions. Address ALL of them in a single reply — do not answer only the last one. Cover every question/request they raised.

GROUNDING RULE (critical — do not violate): Base your reply ONLY on what the customer has ACTUALLY written in this conversation. NEVER invent, assume, or "summarize" specific order details — quantities, sizes, colours, design names, product types, prices, totals, shipping addresses, or dates — unless the customer stated them verbatim in these messages. Do NOT produce an order summary or confirmation of specifics that are not present in the chat. If the unanswered message is only a short confirmation ("yes", "ok", "sure"), a greeting, an emoji/number, or unclear/gibberish, reply with a brief natural acknowledgement or a clarifying question (e.g. ask what they need) — do NOT fabricate an order or details. When in doubt, ask rather than assume.

Be professional, helpful and concise. Use the full conversation only as background context.
Respond with ONLY a JSON object: { "detectedLanguage": string, "reply": string }`
    const user = `${kb ? `Knowledge base (use if relevant):\n${kb}\n\n` : ''}Customer: ${conv.name} · Channel: ${conv.channel}\n\nFull conversation (BACKGROUND CONTEXT ONLY — do not copy its language):\n${msgs.map(fmtMsg).join('\n')}\n\n>>> UNANSWERED customer message(s) you must reply to (detect THEIR language, answer ALL of them):\n${targetText}`
    const out = await chatJSON(sys, user, { tag: 'recommend-reply', model: aiModelFor('reply') })
    res.json({
      ok: true,
      pending: pendingMsgs.length > 0,
      pendingCount: pendingMsgs.length,
      pendingMessages: pendingMsgs.map((m) => m.text),
      detectedLanguage: out.detectedLanguage || '',
      reply: out.reply || '',
    })
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.code, hint: e.hint })
  }
})

// Designer Jobs — AI extracts the design/artwork tasks from the conversation,
// then persists them on the conversation doc (designer_jobs). The frontend can
// edit/add/remove and save via PATCH /api/conversations/:id.
app.post('/api/ai/designer-jobs/:id', authRequired, async (req, res) => {
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured — set OPENAI_API_KEY' })
  const conv = findById('conversations', req.params.id)
  if (!conv) return res.status(404).json({ error: 'conversation not found' })
  const msgs = sortedConvMsgs(req.params.id)
  if (!msgs.length) return res.json({ empty: true })
  const sys = `You are an assistant for a custom apparel print shop (hoodies, t-shirts, jerseys, DTF transfers, embroidery). From the conversation, extract the concrete DESIGN / ARTWORK tasks the design team must produce — e.g. logo placement, text on front/back, mockups, color variations, size labels, embroidery, DTF transfers. Only include real design work the customer actually requested or that is clearly implied. If there is no design work yet, return an empty array. Respond with ONLY a JSON object:
{ "jobs": [ { "title": string, "instructions": string, "priority": "High"|"Medium"|"Low" } ] }`
  try {
    const out = await chatJSON(sys, msgs.map(fmtMsg).join('\n'))
    const yr = new Date().getFullYear()
    const jobs = (Array.isArray(out.jobs) ? out.jobs : []).map((j, i) => ({
      id: i + 1,
      code: `AW-${yr}-${String(i + 1).padStart(3, '0')}`,
      title: j.title || '',
      instructions: j.instructions || '',
      priority: ['High', 'Medium', 'Low'].includes(j.priority) ? j.priority : 'Medium',
      assignee: '',
      checked: true,
    }))
    update('conversations', conv.id, { designer_jobs: jobs })
    res.json({ ok: true, jobs })
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.code, hint: e.hint })
  }
})

// AI Notes — analyze the conversation and produce concise internal notes for the team.
app.post('/api/ai/notes/:id', authRequired, async (req, res) => {
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured — set OPENAI_API_KEY' })
  const conv = findById('conversations', req.params.id)
  if (!conv) return res.status(404).json({ error: 'conversation not found' })
  const msgs = sortedConvMsgs(req.params.id)
  if (!msgs.length) return res.json({ empty: true })
  const sys = `You are an assistant for a custom apparel print shop (hoodies, t-shirts, jerseys, DTF transfers, embroidery). Read the conversation and write ONLY the genuinely IMPORTANT internal notes the team must know — e.g. what the customer wants (products, quantities, sizes), agreed prices/quotes, shipping address, key decisions, problems/complaints, and any required follow-up. SKIP greetings, small talk, thanks, and anything trivial or obvious. Each note is ONE short, specific sentence. Return only the essential notes (max 5; fewer is better). Pick the best fitting category. Respond with ONLY a JSON object:
{ "notes": [ { "text": string, "category": "internal"|"call"|"meeting"|"followup" } ] }`
  try {
    const out = await chatJSON(sys, msgs.map(fmtMsg).join('\n'))
    const valid = ['internal', 'call', 'meeting', 'followup']
    const notes = (Array.isArray(out.notes) ? out.notes : [])
      .map((n) => ({ text: String(n?.text || '').trim(), category: valid.includes(n?.category) ? n.category : 'internal' }))
      .filter((n) => n.text)
    res.json({ ok: true, notes })
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.code, hint: e.hint })
  }
})

// AI Assistant — chat with the whole CRM (DB + chats + semantic search over messages).
// ---- AI assistant: file attachments (image/PDF/Word/text) + text-to-SQL over the DB ----
// Extract usable content from uploaded files. Returns { texts:[{name,text}], images:[dataUrl] }.
async function extractFiles(files) {
  const texts = [], images = []
  for (const f of (Array.isArray(files) ? files : []).slice(0, 6)) {
    const name = f?.name || 'file', type = f?.type || ''
    try {
      const b64 = String(f?.data || '').replace(/^data:[^;]+;base64,/, '')
      if (!b64) continue
      if (type.startsWith('image/')) { images.push(`data:${type || 'image/png'};base64,${b64}`); continue }
      const buf = Buffer.from(b64, 'base64')
      if (type === 'application/pdf' || /\.pdf$/i.test(name)) {
        const d = await pdfParse(buf); texts.push({ name, text: (d.text || '').slice(0, 12000) })
      } else if (/\.docx$/i.test(name) || type.includes('officedocument.wordprocessingml')) {
        const d = await mammoth.extractRawText({ buffer: buf }); texts.push({ name, text: (d.value || '').slice(0, 12000) })
      } else if (type.startsWith('text/') || /\.(txt|csv|md|json)$/i.test(name)) {
        texts.push({ name, text: buf.toString('utf8').slice(0, 12000) })
      } else {
        texts.push({ name, text: '(unsupported file type — could not read it)' })
      }
    } catch (e) { texts.push({ name, text: `(could not read file: ${e.message})` }) }
  }
  return { texts, images }
}

// Compact schema so the model can write correct SQL.
const SQL_SCHEMA = `PostgreSQL schema "app" (every row's full text is also in its "extra" JSONB column):
- app.customers(customer_id, legacy_id, full_name, email, phone, company, platform_primary AS channel, tier, total_spent, total_orders, payment_status, lifetime_revenue, customer_segment[one_time/repeat/reseller/wholesale/strategic], reseller_potential, language, industry, created_at)
- app.conversations(conversation_id, legacy_id, customer_id, channel, status, sentiment_score 0-100, last_message_at, created_at)
- app.messages(message_id, legacy_id, conversation_id, direction['in'=customer,'out'=agent,'note'], sender_type, body, message_type, sentiment, sent_at, created_at)
- app.leads(lead_id, legacy_id, customer_id, conversation_id, stage, status, source, source_platform, campaign_name, intent_score 0-100, purchase_probability, temperature[hot/warm/cold], customer_type, industry, language, business_potential[A+/A/B/C/D], estimated_value, created_at)
- app.orders(order_id, legacy_id, order_number, customer_id, products, items_count, total_amount, order_status, payment_status, created_at)
- app.payments(payment_id, legacy_id, customer_id, order_id, amount, method, status, created_at)
- app.customer_health(customer_id, health_score, clv, reorder_probability, churn_risk, segment)
Joins: app.messages.conversation_id = app.conversations.conversation_id ; app.conversations.customer_id = app.customers.customer_id ; app.orders/leads/payments/customer_health.customer_id = app.customers.customer_id.`

// Read-only guard: a single SELECT only, with a row cap.
function safeSelect(sql) {
  let s = String(sql || '').trim().replace(/;+\s*$/, '')
  if (!/^select\b/i.test(s)) return null
  if (/\b(insert|update|delete|drop|alter|truncate|grant|revoke|create|copy)\b/i.test(s) || s.includes(';')) return null
  if (!/\blimit\b/i.test(s)) s += ' LIMIT 200'
  return s
}

// FULL live schema — introspected from the database so the AI can query EVERY table/column
// in "app" (not just a hand-picked few). Refreshed at boot; falls back to the compact schema.
let DB_SCHEMA_TEXT = SQL_SCHEMA
async function refreshDbSchema() {
  try {
    const r = await dbQuery(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema='app' ORDER BY table_name, ordinal_position`)
    const byTable = {}
    for (const row of r.rows) (byTable[row.table_name] ||= []).push(row.column_name)
    const lines = Object.entries(byTable).map(([t, cols]) => `- app.${t}(${cols.join(', ')})`)
    if (lines.length) {
      DB_SCHEMA_TEXT = `PostgreSQL schema "app" — you have FULL read-only access to EVERY table below. Each table also has an "extra" JSONB column holding the original raw record.\n${lines.join('\n')}\n\nKey joins: app.messages.conversation_id = app.conversations.conversation_id ; app.conversations.customer_id = app.customers.customer_id ; app.leads/orders/payments/customer_health.customer_id = app.customers.customer_id.\nNotes: app.messages holds ALL chat messages (direction 'in'=customer, 'out'=agent, 'note'=internal); body = the message text. Use ILIKE for text search. To read a customer's chat, join messages -> conversations -> customers.`
      console.log(`🗂️  AI DB schema loaded: ${lines.length} tables in "app"`)
    }
  } catch (e) { console.warn('[schema] introspection failed, using compact schema:', e.message) }
}

// Give the SELECTED model live, read-only access to PostgreSQL: it can run several SELECT
// queries, see the results, and refine across a few rounds — full "check & query" power.
async function sqlAnswer(prompt, model) {
  if (DB_SCHEMA_TEXT === SQL_SCHEMA) refreshDbSchema()   // lazy load full schema on first use
  let results = ''
  for (let round = 0; round < 2; round++) {
    let plan
    try {
      plan = await chatJSON(
        `You answer questions about a CRM by querying its LIVE PostgreSQL database. You may run read-only SELECT queries, see the results, then decide whether you need more data. Use ONLY this schema. Prefer SQL whenever the question needs exact numbers, counts, lists, filters, or specific records.
Respond ONLY JSON: {"queries": string[] (0-4 read-only SELECT statements to run now), "done": boolean (true once you have enough data to answer)}.
${DB_SCHEMA_TEXT}${results ? `\n\nResults so far:${results}` : ''}`,
        prompt, { model })
    } catch (e) { results += `\n(query planning failed: ${e.message})`; break }
    const qs = Array.isArray(plan?.queries) ? plan.queries.slice(0, 4) : []
    for (const raw of qs) {
      const sql = safeSelect(raw)
      if (!sql) continue
      try { const r = await dbQuery(sql); results += `\nQuery: ${sql}\nRows (${r.rows.length}): ${JSON.stringify(r.rows.slice(0, 100))}` }
      catch (e) { results += `\nQuery: ${sql}\nERROR: ${e.message}` }
    }
    if (!qs.length || plan?.done) break
  }
  return results.trim() ? `EXACT DATA from the database (queried live — use this as the source of truth):${results}` : ''
}

// Resolve a promise but give up (→ null) after ms — keeps a flaky/slow DB from blocking the request.
const withTimeout = (p, ms) => Promise.race([Promise.resolve(p).catch(() => null), new Promise((r) => setTimeout(() => r(null), ms))])

// LIVE aggregate stats straight from PostgreSQL (source of truth, always current — not the
// boot-time in-memory snapshot). Returns formatted text, or null if the DB is unreachable.
async function dbAggregates() {
  const rows = async (s) => (await dbQuery(s)).rows
  const grp = (r, k) => r.map((x) => `${x[k] || '-'}: ${x.n}`).join(', ') || '-'
  try {
    const [tot, cPay, cTier, cSeg, cPlat, lSrc, lStat, lStage, top] = await Promise.all([
      rows(`SELECT
        (SELECT count(*) FROM app.customers) customers,
        (SELECT count(*) FROM app.leads) leads,
        (SELECT count(*) FROM app.orders) orders,
        (SELECT count(*) FROM app.payments) payments,
        (SELECT count(*) FROM app.conversations) conversations,
        (SELECT coalesce(sum(total_spent),0) FROM app.customers) total_spend,
        (SELECT coalesce(sum(estimated_value),0) FROM app.leads) lead_value,
        (SELECT coalesce(sum(total_amount),0) FROM app.orders) order_total,
        (SELECT coalesce(sum(amount),0) FROM app.payments) paid_total`),
      rows(`SELECT coalesce(payment_status,'-') payment_status, count(*) n FROM app.customers GROUP BY 1 ORDER BY 2 DESC`),
      rows(`SELECT coalesce(tier,'-') tier, count(*) n FROM app.customers GROUP BY 1 ORDER BY 2 DESC`),
      rows(`SELECT coalesce(customer_segment,'-') seg, count(*) n FROM app.customers GROUP BY 1 ORDER BY 2 DESC`),
      rows(`SELECT coalesce(platform_primary,'-') ch, count(*) n FROM app.customers GROUP BY 1 ORDER BY 2 DESC`),
      rows(`SELECT coalesce(source_platform,'-') src, count(*) n FROM app.leads GROUP BY 1 ORDER BY 2 DESC`),
      rows(`SELECT coalesce(status,'-') status, count(*) n FROM app.leads GROUP BY 1 ORDER BY 2 DESC`),
      rows(`SELECT coalesce(stage,'-') stage, count(*) n FROM app.leads GROUP BY 1 ORDER BY 2 DESC`),
      rows(`SELECT full_name, total_spent, total_orders FROM app.customers ORDER BY total_spent DESC NULLS LAST LIMIT 10`),
    ])
    const t = tot[0]
    return `(LIVE from PostgreSQL — source of truth)
CUSTOMERS: ${t.customers} | total spent $${t.total_spend} | by payment → ${grp(cPay, 'payment_status')} | by tier → ${grp(cTier, 'tier')} | by segment → ${grp(cSeg, 'seg')} | by channel → ${grp(cPlat, 'ch')}
LEADS: ${t.leads} | total est. value $${t.lead_value} | by source → ${grp(lSrc, 'src')} | by status → ${grp(lStat, 'status')} | by stage → ${grp(lStage, 'stage')}
ORDERS: ${t.orders} | total $${t.order_total} | PAYMENTS: ${t.payments} | total $${t.paid_total} | CONVERSATIONS: ${t.conversations}
TOP SPENDERS: ${top.map((c) => `${c.full_name} ($${c.total_spent}, ${c.total_orders} orders)`).join('; ')}`
  } catch { return null }
}

app.post('/api/ai/ask', authRequired, requirePerm('page:ai-assistant'), async (req, res) => {
  const { prompt = '', history = [], files = [], docs = [], model } = req.body || {}
  const hasFiles = Array.isArray(files) && files.length > 0
  if (!prompt.trim() && !hasFiles) return res.status(400).json({ error: 'prompt required' })
  // pick the model: requested one (if known) else the OpenAI default. embeddings/RAG always need OpenAI.
  const chatModel = chatModels().some((m) => m.id === model) ? model : aiModelFor('assistant')
  const useAnthropic = providerOf(chatModel) === 'anthropic'
  if (useAnthropic && !anthropicConfigured()) return res.status(400).json({ error: 'Claude is not configured — set ANTHROPIC_API_KEY to use Claude models' })
  if (!useAnthropic && !aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured — set OPENAI_API_KEY' })
  try {
    // attached files (image/PDF/Word/text) + a precise DB query if the question needs exact data
    const { texts: fileTexts, images } = hasFiles ? await extractFiles(files) : { texts: [], images: [] }
    // documents stay "in context" for the whole chat: previously-uploaded (docs) + newly uploaded (fileTexts)
    const priorDocs = Array.isArray(docs) ? docs.filter((d) => d && d.text) : []
    const allDocs = [...priorDocs, ...fileTexts].slice(-6)
    const convs = getAll('conversations'), custs = getAll('customers'), leads = getAll('leads'), allMsgs = getAll('messages')
    const stats = `Conversations: ${convs.length} · Customers: ${custs.length} · Leads: ${leads.length} · Messages: ${allMsgs.length}`
    const pl = prompt.toLowerCase()

    // 1) Match conversations by name mentioned in the prompt (ignore common stop-words so
    //    "do YOU have..." doesn't falsely match a customer named "Wood You Dream").
    const STOP = new Set(['the', 'you', 'your', 'and', 'for', 'with', 'have', 'has', 'had', 'are', 'was', 'were', 'this', 'that', 'what', 'which', 'who', 'how', 'many', 'much', 'all', 'each', 'every', 'customer', 'customers', 'chat', 'chats', 'data', 'message', 'messages', 'lead', 'leads', 'order', 'orders', 'payment', 'payments', 'does', 'did', 'can', 'give', 'tell', 'show', 'about', 'from', 'their', 'them', 'our', 'total', 'number', 'complete', 'full', 'please', 'want', 'need', 'list', 'name', 'names', 'paid', 'pending', 'asked', 'ask', 'questions'])
    let matched = convs.filter((c) => c.name && c.name.length > 3 && pl.includes(c.name.toLowerCase()))
    if (!matched.length) {
      const words = pl.split(/[^a-z0-9]+/i).filter((w) => w.length > 3 && !STOP.has(w))
      if (words.length) matched = convs.filter((c) => {
        const parts = (c.name || '').toLowerCase().split(/\s+/).filter((p) => p.length > 3 && !STOP.has(p))
        return parts.some((part) => words.includes(part))
      })
    }
    matched = matched.slice(0, 3)

    // FAST PATH — "client ka chat script": if the user typed (basically) just one client's name,
    // or asked for their chat/transcript, return the full conversation straight from the structured
    // data — NO LLM call (near-zero cost). The AI never re-reads the whole chat like before.
    if (!hasFiles && matched.length === 1) {
      const c = matched[0]
      const nameInPrompt = pl.includes((c.name || '').toLowerCase())          // the FULL name was actually typed
      const nameWords = (c.name || '').toLowerCase().split(/\s+/).filter(Boolean)
      const leftover = pl.split(/[^a-z0-9]+/i).filter((w) => w && !nameWords.includes(w))
      // analytical / aggregation questions must NOT dump a transcript — send them to the SQL path
      const analytical = /\b(how many|how much|count|kitne|kitna|list|which|who|mention|search|find|average|avg|total|sum|top|compare|report|group|per|number of|questions?)\b/i.test(prompt)
      const justName = nameInPrompt && leftover.length === 0                    // only the customer's name typed
      const scriptKw = /\b(chat|chats|script|transcript|conversation|conversations|baat|baatein|baaten)\b/i.test(prompt)
      const scriptWords = new Set(['chat', 'chats', 'script', 'transcript', 'conversation', 'conversations', 'ki', 'ka', 'ke', 'dikhao', 'dikha', 'show', 'open', 'full', 'poori', 'puri', 'saari', 'sari', 'baat', 'baatein', 'baaten', 'messages', 'history', 'the', 'me', 'us'])
      const contentLeftover = leftover.filter((w) => !scriptWords.has(w))
      const scriptRequest = nameInPrompt && scriptKw && contentLeftover.length <= 1   // e.g. "<name> chat", "<name> ki poori chat"
      if (!analytical && (justName || scriptRequest)) {
        const all = allMsgs.filter((m) => m.conversation_id === c.id && (m.dir === 'in' || m.dir === 'out') && (m.text || '').trim())
        const cust = custs.find((x) => x.conversation_id === c.id) || {}
        const p = c.ai_profile
        const head = [
          `### ${c.name}${c.company ? ` — ${c.company}` : ''}`,
          `**Channel:** ${c.channel || '-'} · **Phone:** ${c.phone || '-'} · **Spend:** $${cust.spend ?? 0} · **Orders:** ${cust.orders ?? 0} · **Messages:** ${all.length}`,
          p?.summary ? `**Summary:** ${p.summary}` : '',
          p ? `**Stage:** ${p.leadStage || '-'} · **Payment:** ${p.paymentStatus || '-'} · **Products:** ${p.products || '-'}${p.quantity ? ` (${p.quantity})` : ''} · **Next step:** ${p.nextStep || '-'}` : '',
        ].filter(Boolean).join('\n\n')
        const lines = all.map((m) => `**${m.dir === 'in' ? 'Customer' : 'Agent'}:** ${m.text}`)
        const MAX = 600
        const shown = lines.length > MAX ? lines.slice(-MAX) : lines
        const note = lines.length > MAX ? `\n\n_(showing the last ${MAX} of ${lines.length} messages)_` : ''
        const answer = all.length ? `${head}\n\n---\n\n${shown.join('\n\n')}${note}` : `${head}\n\n_(no messages found for this customer)_`
        return res.json({ ok: true, answer, model: 'database (no AI)', matched: [c.name], extractedFiles: [] })
      }
    }

    // 2) Not a pure script request → run the AI pipeline. Kick off the network-bound steps in
    //    parallel (live SQL + semantic RAG + live aggregates) while we build the context below.
    const sqlP = prompt.trim() ? sqlAnswer(prompt, chatModel) : Promise.resolve('')
    const aggP = withTimeout(dbAggregates(), 8000)   // live aggregate stats from PostgreSQL (in-memory fallback)
    const ragP = (async () => {
      if (!qdrantConfigured() || !prompt.trim()) return ''
      try {
        const [vec] = await embed(prompt)
        const hits = await new QdrantClient().search('crm_messages', vec, { limit: 24 })
        return (hits?.result || []).map((h) => h.payload?.text).filter(Boolean).join('\n---\n')
      } catch { return '' }
    })()

    let entityCtx = ''
    for (const c of matched) {
      const all = allMsgs.filter((m) => m.conversation_id === c.id && (m.dir === 'in' || m.dir === 'out'))
      const inCount = all.filter((m) => m.dir === 'in').length
      const cust = custs.find((x) => x.conversation_id === c.id) || {}
      const p = c.ai_profile
      let block = `\n\n=== CUSTOMER: ${c.name} (${c.channel || '-'}) ===\nPhone: ${c.phone || '-'} | Company: ${c.company || '-'} | Spend: $${cust.spend ?? 0} | Orders: ${cust.orders ?? 0} | Total messages: ${all.length} (from customer: ${inCount})`
      if (p) {
        block += `\nPROFILE (pre-extracted digest — use this first):\nSummary: ${p.summary || '-'}\nProducts: ${p.products || '-'}${p.quantity ? ` (${p.quantity})` : ''}\nOrder total: $${p.orderTotal || 0} | Payment: ${p.paymentStatus || '-'} | Stage: ${p.leadStage || '-'} | Deadline: ${p.deadline || '-'} | Address: ${p.shippingAddress || '-'} | Sentiment: ${p.sentiment || '-'}\nQuestions the customer asked (${(p.questions || []).length}):\n${(p.questions || []).map((q, i) => `${i + 1}. ${q}`).join('\n') || '-'}\nKey notes: ${(p.keyNotes || []).join('; ') || '-'}\nNext step: ${p.nextStep || '-'}`
      }
      // Only a small RECENT slice for cost (the full chat is the no-AI fast path above). For verbatim
      // quotes the digest's pre-extracted questions usually suffice; tell the model how to get more.
      if (matched.length === 1) {
        block += `\nRECENT MESSAGES (last 60 — for the FULL chat the user can type just "${c.name}" or "${c.name} chat"):\n` + all.slice(-60).map((m) => `${m.dir === 'in' ? 'Customer' : 'Agent'}: ${m.text}`).join('\n')
      }
      entityCtx += block
    }

    // 3) Await the parallel SQL + semantic-search + live-aggregate results started above
    const [sqlCtx, ragCtx, liveAgg] = await Promise.all([sqlP, ragP, aggP])

    // 3) Aggregate stats: prefer LIVE PostgreSQL (source of truth); fall back to the in-memory
    //    snapshot only if the DB is unreachable. Exact rows/records come from the live SQL above.
    const orders = getAll('orders'), payments = getAll('payments')
    const sumBy = (arr, f) => arr.reduce((s, x) => s + (Number(f(x)) || 0), 0)
    const tally = (arr, f) => { const m = {}; for (const x of arr) { const k = (f(x) || '-'); m[k] = (m[k] || 0) + 1 } return Object.entries(m).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}: ${v}`).join(', ') || '-' }
    const topSpenders = [...custs].sort((a, b) => (b.spend || 0) - (a.spend || 0)).slice(0, 10).map((c) => `${c.name} ($${c.spend || 0}, ${c.orders || 0} orders)`).join('; ')
    const fallbackAgg = `(in-memory snapshot — DB unreachable)
CUSTOMERS: ${custs.length} | total spend $${sumBy(custs, (c) => c.spend)} | by channel → ${tally(custs, (c) => c.channel)} | by payment → ${tally(custs, (c) => c.payment_status)} | by tier → ${tally(custs, (c) => c.tier)} | by status → ${tally(custs, (c) => c.status)}
LEADS: ${leads.length} | total value $${sumBy(leads, (l) => l.value)} | by source → ${tally(leads, (l) => l.source)} | by status → ${tally(leads, (l) => l.status)} | by stage → ${tally(leads, (l) => l.pipeline)}
ORDERS: ${orders.length} | total $${sumBy(orders, (o) => o.total ?? o.amount)} | PAYMENTS: ${payments.length} | total $${sumBy(payments, (p) => p.amount)}
TOP SPENDERS: ${topSpenders}`
    const aggCtx = liveAgg || fallbackAgg

    const sys = `You are the AI assistant for the Decoinks CRM (a custom apparel print shop). You have FULL ACCESS to the company's PostgreSQL database — every customer, lead, order, payment, and all ${allMsgs.length} chat messages across ${convs.length} conversations. Treat the data below as complete and authoritative.

What you are given below:
- AGGREGATE STATS: totals and breakdowns across ALL ${custs.length} customers, ${leads.length} leads, orders & payments (counts, sums, by channel/payment/tier/status/source/stage, top spenders).
- EXACT DATA (live SQL): for questions needing specific numbers, lists, filters, or records, the system has ALREADY run read-only SQL queries against the live database and the rows are included below. This is your source of truth for anything not covered by the aggregate stats.
- FULL TRANSCRIPTS: for any customer mentioned by name in the question, their complete conversation is included verbatim.
- RELEVANT MESSAGES: the most semantically relevant messages to this question, pulled from across ALL conversations.

How to answer:
- NEVER say you "don't have the data". You have aggregate stats for everything, plus live SQL query results for the specifics of this question. If a specific number isn't in the aggregates, use the EXACT DATA (live SQL) rows.
- Use the AGGREGATE STATS for totals/breakdowns ("how many customers", "by channel", "total spend", "how many leads from Facebook"). Use the EXACT DATA rows for specific lists/records ("which customer asked the most questions", "list customers with spend over $200", "show <customer>'s orders"). Always give a concrete number (even 0).
- For a SPECIFIC customer whose full transcript is included — list/quote the actual questions they asked, what was discussed, whether they paid, what's pending, next step.
- You can also answer general questions from your own knowledge — no topic restrictions.
- Combine the stats + live data + chats, then give the best accurate answer. Reply in the user's language, mirror its structure, be clear and concise.`
    const fileCtx = allDocs.length ? `\n\nATTACHED FILES (the user uploaded these in this chat — use their content to answer, including follow-up questions):\n${allDocs.map((f) => `--- ${f.name} ---\n${f.text}`).join('\n\n')}` : ''
    const dataBlock = `CRM STATS: ${stats}\n\nAGGREGATE STATS:\n${aggCtx}${entityCtx ? `\n\nFULL TRANSCRIPT(S) for the customer(s) named in the question:${entityCtx}` : ''}\n\nRELEVANT MESSAGES (semantic search across ALL conversations):\n${ragCtx || '(none)'}${sqlCtx ? `\n\n${sqlCtx}` : ''}${fileCtx}`
    // user turn — attach images (if any) for vision
    const userText = prompt.trim() || (fileTexts.length ? `Please review the attached file(s): ${fileTexts.map((f) => f.name).join(', ')}` : 'Please review the attached image(s).')
    const userContent = images.length
      ? [{ type: 'text', text: userText }, ...images.map((url) => ({ type: 'image_url', image_url: { url } }))]
      : userText
    const messages = [
      { role: 'system', content: `${sys}\n\n--- CRM DATA ---\n${dataBlock}` },
      ...(Array.isArray(history) ? history : []).slice(-6).map((h) => ({ role: h.role === 'assistant' ? 'assistant' : 'user', content: String(h.content || '') })),
      { role: 'user', content: userContent },
    ]
    const answer = await chatMessages(messages, { model: chatModel })
    res.json({ ok: true, answer, model: chatModel, matched: matched.map((c) => c.name), extractedFiles: fileTexts })
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.code, hint: e.hint })
  }
})

// ---- Customer AI PROFILE (digest: structured facts + summary, built once, updated incrementally) ----
// The assistant reads these compact profiles instead of re-processing raw chat each time.
async function buildProfileForConv(conv) {
  const cm = getAll('messages').filter((m) => m.conversation_id === conv.id && (m.dir === 'in' || m.dir === 'out') && m.text)
  if (!cm.length) return null
  const transcript = cm.map((m) => `${m.dir === 'in' ? 'Customer' : 'Agent'}: ${m.text}`).join('\n')
  const profile = await profileFromTranscript(transcript)
  const count = getAll('messages').filter((m) => m.conversation_id === conv.id && (m.dir === 'in' || m.dir === 'out')).length
  update('conversations', conv.id, { ai_profile: profile, profile_msg_count: count, profile_at: new Date().toISOString() })
  return { profile, count }
}

app.get('/api/ai/profile/:id', authRequired, (req, res) => {
  const conv = findById('conversations', req.params.id)
  if (!conv) return res.status(404).json({ error: 'conversation not found' })
  const msgCount = getAll('messages').filter((m) => m.conversation_id === conv.id && (m.dir === 'in' || m.dir === 'out')).length
  res.json({ profile: conv.ai_profile || null, msgCount, builtFrom: conv.profile_msg_count || 0, stale: (conv.profile_msg_count || 0) < msgCount, profile_at: conv.profile_at || null })
})

app.post('/api/ai/profile/:id', authRequired, async (req, res) => {
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured — set OPENAI_API_KEY' })
  const conv = findById('conversations', req.params.id)
  if (!conv) return res.status(404).json({ error: 'conversation not found' })
  try {
    const out = await buildProfileForConv(conv)
    if (!out) return res.json({ ok: true, profile: null, note: 'no messages' })
    res.json({ ok: true, ...out })
  } catch (e) { res.status(e.status || 500).json({ error: e.message, code: e.code, hint: e.hint }) }
})

// Bulk: build/refresh profiles for all conversations that are missing or stale (uses the server's own pool).
app.post('/api/ai/profiles/build', authRequired, async (req, res) => {
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured — set OPENAI_API_KEY' })
  const msgs = getAll('messages')
  const countFor = (cid) => msgs.filter((m) => m.conversation_id === cid && (m.dir === 'in' || m.dir === 'out')).length
  const todo = getAll('conversations').filter((c) => { const n = countFor(c.id); return n > 0 && (c.profile_msg_count || 0) < n })
  res.json({ ok: true, started: true, building: todo.length })   // respond immediately; build in background
  let done = 0, limit = 5, i = 0
  await Promise.all(Array.from({ length: limit }, async () => {
    while (i < todo.length) { const conv = todo[i++]; try { await buildProfileForConv(conv); done++; if (done % 25 === 0) console.log(`[profiles] ${done}/${todo.length}`) } catch { /* skip */ } }
  }))
  console.log(`[profiles] build complete: ${done}/${todo.length}`)
})

// ============================================================
// AFTER SESSION — end-of-day client data entry (AI recommend + validate + save to DB)
// ============================================================
const AS_NUM = new Set(['intent_score', 'purchase_probability', 'sentiment_score', 'complexity_score'])
const asNum = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : null }
const asTxt = (v) => (v == null || v === '' ? null : String(v).slice(0, 4000))

async function asTranscript(convLegacyId) {
  const r = await dbQuery(`SELECT m.direction dir, m.body txt FROM app.messages m JOIN app.conversations c ON m.conversation_id=c.conversation_id WHERE c.legacy_id=$1 AND m.body<>'' ORDER BY m.created_at`, [convLegacyId])
  return r.rows.map((m) => `${m.dir === 'in' ? 'Customer' : 'Agent'}: ${m.txt}`).join('\n').slice(0, 9000)
}

// 1) Clients active on a date (default today) — what the agent reviews end-of-session.
app.get('/api/after-session/clients', authRequired, requirePerm('page:after-session'), async (req, res) => {
  try {
    const date = String(req.query.date || new Date().toISOString().slice(0, 10))
    const r = await dbQuery(
      `SELECT co.legacy_id id, COALESCE(NULLIF(co.extra->>'name',''), cu.full_name) name, co.channel,
        co.extra->'ai_profile'->>'products' need, co.extra->'ai_profile'->>'quantity' quantity,
        (co.extra ? 'after_session_saved') saved, co.last_message_at
       FROM app.conversations co LEFT JOIN app.customers cu ON cu.customer_id=co.customer_id
       WHERE co.extra<>'{}'::jsonb AND (co.last_message_at::date=$1 OR co.created_at::date=$1)
       ORDER BY co.last_message_at DESC NULLS LAST LIMIT 300`, [date])
    res.json({ date, clients: r.rows })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// 2) Current saved field values for one client (to prefill the form). Resilient: a single
// missing column/table won't fail the whole load — each section is fetched independently.
app.get('/api/after-session/client/:id', authRequired, requirePerm('page:after-session'), async (req, res) => {
  const id = req.params.id
  const one = async (sql, params) => { try { return (await dbQuery(sql, params)).rows[0] || {} } catch (e) { console.warn('[after-session/client]', e.message); return {} } }
  const c = await one(`SELECT COALESCE(NULLIF(co.extra->>'name',''),cu.full_name) name, co.channel, co.sentiment_score, co.conversation_summary, co.conversation_insights,
      co.extra->'ai_profile'->>'products' need, co.extra->'ai_profile'->>'quantity' quantity
    FROM app.conversations co LEFT JOIN app.customers cu ON cu.customer_id=co.customer_id WHERE co.legacy_id=$1`, [id])
  const l = await one(`SELECT intent_score, purchase_probability, lead_summary, profile_summary, ai_observations FROM app.leads WHERE conversation_id=(SELECT conversation_id FROM app.conversations WHERE legacy_id=$1)`, [id])
  const rq = await one(`SELECT requirement_summary, missing_information FROM app.requirements WHERE legacy_id=$1`, ['req:' + id])
  const aw = await one(`SELECT artwork_analysis, reconstruction_notes, design_notes, complexity_score FROM app.artwork WHERE legacy_id=$1`, ['art:' + id])
  const sh = await one(`SELECT transition_reason FROM app.lead_stage_history WHERE lead_id=(SELECT lead_id FROM app.leads WHERE conversation_id=(SELECT conversation_id FROM app.conversations WHERE legacy_id=$1)) ORDER BY created_at DESC LIMIT 1`, [id])
  // AI summaries live in Qdrant now — Qdrant values win over any legacy Postgres copies.
  const qs = await getAfterSessionSummaries(id)
  const pick = (k, fb) => (qs[k] != null && qs[k] !== '' ? qs[k] : fb)
  res.json({ name: c.name || id, channel: c.channel || null, values: { need: c.need, quantity: c.quantity, ...l, sentiment_score: c.sentiment_score, conversation_summary: c.conversation_summary, conversation_insights: c.conversation_insights, ...rq, ...aw, ...sh,
    lead_summary: pick('lead_summary', l.lead_summary), profile_summary: pick('profile_summary', l.profile_summary), ai_observations: pick('ai_observations', l.ai_observations),
    conversation_summary: pick('conversation_summary', c.conversation_summary), conversation_insights: pick('conversation_insights', c.conversation_insights), requirement_summary: pick('requirement_summary', rq.requirement_summary) } })
})

const AS_FIELDS_DOC = `{
 "need": "what the customer wants (products)",
 "quantity": "quantities/sizes ('' if none)",
 "intent_score": 0, "purchase_probability": 0,
 "lead_summary": "2-3 sentences for the sales team",
 "profile_summary": "who the customer is",
 "ai_observations": "one key sales insight",
 "sentiment_score": 0,
 "conversation_summary": "what happened in the chat",
 "conversation_insights": "notable insight from the chat",
 "requirement_summary": "the concrete requirement",
 "missing_information": "info still needed to quote ('' if none)",
 "artwork_analysis": "artwork notes ('' if no artwork)",
 "reconstruction_notes": "if artwork must be recreated ('' if none)",
 "design_notes": "design instructions ('' if none)",
 "complexity_score": 0,
 "transition_reason": "why the lead moved stage / current status reason"
}`

// 3) AI recommends values for all fields from the chat.
app.post('/api/after-session/recommend/:id', authRequired, requirePerm('page:after-session'), async (req, res) => {
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured' })
  try {
    const t = await asTranscript(req.params.id)
    if (!t) return res.json({ recommended: {} })
    const out = await chatJSON(`You are filling an end-of-session CRM record for Decoinks (custom apparel + DTF print shop). From the conversation, fill ALL these fields accurately. Scores (intent_score, purchase_probability, sentiment_score, complexity_score) are 0-100 integers. Respond ONLY JSON with exactly these keys:\n${AS_FIELDS_DOC}`, t, { tag: 'after-session', model: aiModelFor('after_session') })
    res.json({ recommended: out })
  } catch (e) { res.status(e.status || 500).json({ error: e.message }) }
})

// 4) AI validates the agent's filled values against the chat → per-field {ok, note}.
app.post('/api/after-session/validate/:id', authRequired, requirePerm('page:after-session'), async (req, res) => {
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured' })
  try {
    const t = await asTranscript(req.params.id)
    const values = req.body?.values || {}
    const out = await chatJSON(`You validate an agent's end-of-session CRM entries against the actual conversation. For EACH field, decide if the agent's value is consistent with the chat. Respond ONLY JSON: an object where each key is the field name and the value is {"ok": boolean, "note": "short reason only if wrong, else ''"}. Be strict: if a value contradicts or is unsupported by the chat, ok=false.\nCONVERSATION:\n${t}`,
      `Agent's entered values:\n${JSON.stringify(values)}`, { tag: 'after-session-validate', model: aiModelFor('after_session') })
    res.json({ verdicts: out })
  } catch (e) { res.status(e.status || 500).json({ error: e.message }) }
})

// Save the after-session AI summary texts to Qdrant ONLY (AI summaries live in Qdrant, not Postgres).
async function saveAfterSessionSummaries(convId, v) {
  const fields = {
    lead_summary: asTxt(v.lead_summary), profile_summary: asTxt(v.profile_summary),
    ai_observations: asTxt(v.ai_observations), conversation_summary: asTxt(v.conversation_summary),
    conversation_insights: asTxt(v.conversation_insights), requirement_summary: asTxt(v.requirement_summary),
  }
  if (!Object.values(fields).some(Boolean)) return
  const q = new QdrantClient()
  await ensureSummaryCollection(q)
  let vec
  try { [vec] = await embed(Object.values(fields).filter(Boolean).join('\n').slice(0, 8000)) }
  catch { vec = new Array(1536).fill(0) }
  await q.upsert(SUMMARY_COLLECTION, [{
    id: pointId(`aftersession:${convId}`),
    vector: vec,
    payload: { kind: 'after_session', conversation_id: String(convId), ...fields, saved_at: new Date().toISOString() },
  }])
}
// Read them back from Qdrant (null-safe).
async function getAfterSessionSummaries(convId) {
  if (!qdrantConfigured()) return {}
  try {
    const q = new QdrantClient()
    await ensureSummaryCollection(q)
    const [pt] = await q.retrieve(SUMMARY_COLLECTION, [pointId(`aftersession:${convId}`)])
    if (!pt?.payload) return {}
    const { lead_summary, profile_summary, ai_observations, conversation_summary, conversation_insights, requirement_summary } = pt.payload
    return { lead_summary, profile_summary, ai_observations, conversation_summary, conversation_insights, requirement_summary }
  } catch { return {} }
}

// 5) Save validated values into the proper structured tables.
// AI summary TEXTS go to Qdrant only; numeric scores + operational fields stay in Postgres.
app.post('/api/after-session/save/:id', authRequired, requirePerm('page:after-session'), async (req, res) => {
  try {
    const id = req.params.id
    const v = req.body?.values || {}
    // AI summaries → Qdrant (single store for summaries)
    await saveAfterSessionSummaries(id, v)
    // leads (intelligence scores)
    await dbQuery(`UPDATE app.leads SET intent_score=$2, purchase_probability=$3, updated_at=now()
      WHERE conversation_id=(SELECT conversation_id FROM app.conversations WHERE legacy_id=$1)`,
      [id, asNum(v.intent_score), asNum(v.purchase_probability)])
    // conversation + mark saved
    await dbQuery(`UPDATE app.conversations SET sentiment_score=$2,
      extra = extra || jsonb_build_object('after_session_saved', now()::text) WHERE legacy_id=$1`,
      [id, asNum(v.sentiment_score)])
    // requirements (upsert by req:<conv>) — summary text lives in Qdrant
    await dbQuery(`INSERT INTO app.requirements (legacy_id, lead_id, missing_information, quantity, created_at)
      SELECT $1, (SELECT lead_id FROM app.leads WHERE conversation_id=(SELECT conversation_id FROM app.conversations WHERE legacy_id=$2)), $3, $4, now()
      ON CONFLICT (legacy_id) DO UPDATE SET missing_information=EXCLUDED.missing_information, quantity=EXCLUDED.quantity, updated_at=now()`,
      ['req:' + id, id, asTxt(v.missing_information), parseInt(v.quantity) || null])
    // artwork (upsert by art:<conv>)
    await dbQuery(`INSERT INTO app.artwork (legacy_id, artwork_analysis, reconstruction_notes, design_notes, complexity_score, created_at)
      VALUES ($1, $2, $3, $4, $5, now())
      ON CONFLICT (legacy_id) DO UPDATE SET artwork_analysis=EXCLUDED.artwork_analysis, reconstruction_notes=EXCLUDED.reconstruction_notes, design_notes=EXCLUDED.design_notes, complexity_score=EXCLUDED.complexity_score, updated_at=now()`,
      ['art:' + id, asTxt(v.artwork_analysis), asTxt(v.reconstruction_notes), asTxt(v.design_notes), asNum(v.complexity_score)])
    // lead_stage_history (append transition reason)
    if (asTxt(v.transition_reason)) {
      await dbQuery(`INSERT INTO app.lead_stage_history (lead_id, transition_reason, changed_by, created_at)
        SELECT (SELECT lead_id FROM app.leads WHERE conversation_id=(SELECT conversation_id FROM app.conversations WHERE legacy_id=$1)), $2, $3, now()`,
        [id, asTxt(v.transition_reason), agentName(req)])
    }
    res.json({ ok: true })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Per-message intent/summary (2-4 words) for the History timeline. Cached on the conversation.
app.post('/api/ai/message-intents/:id', authRequired, async (req, res) => {
  if (!aiConfigured()) return res.status(400).json({ error: 'OpenAI not configured — set OPENAI_API_KEY' })
  const conv = findById('conversations', req.params.id)
  if (!conv) return res.status(404).json({ error: 'conversation not found' })
  const msgs = getAll('messages').filter((m) => m.conversation_id === req.params.id && (m.dir === 'in' || m.dir === 'out'))
  if (!msgs.length) return res.json({ intents: {} })
  const force = !!req.body?.force
  const labels = force ? {} : { ...(conv.message_intents || {}) }
  for (const m of msgs) {
    if (!force && labels[m.id]) continue
    if (!m.text || !m.text.trim() || m.text === '[attachment]') labels[m.id] = m.attachments?.length ? 'Shared media' : ''
  }
  const todo = msgs.filter((m) => m.text && m.text.trim() && m.text !== '[attachment]' && !labels[m.id])
  const sys = `For each customer-support chat message (custom apparel print shop), write a SHORT 5-8 word summary describing what that message is actually saying/asking (its intent + key detail) — NOT the first words of the message. Examples: "Customer asking how long delivery takes", "Agent sharing the Father's Day design", "Customer confirming order of 50 hoodies", "Customer sharing their shipping address", "Agent quoting price of $78". Respond with ONLY JSON: { "labels": [string] } — one label per message, in the SAME order.`
  try {
    const CH = 60
    for (let i = 0; i < todo.length; i += CH) {
      const chunk = todo.slice(i, i + CH)
      const out = await chatJSON(sys, chunk.map((m, j) => `${j + 1}. ${m.dir === 'in' ? 'Customer' : 'Agent'}: ${m.text}`).join('\n'))
      const arr = Array.isArray(out.labels) ? out.labels : []
      chunk.forEach((m, j) => { labels[m.id] = (arr[j] || '').trim() })
    }
    update('conversations', conv.id, { message_intents: labels })
    res.json({ ok: true, intents: labels })
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.code, hint: e.hint })
  }
})

// ---- AI assistant chat history (per user, saved in DB) ----
const chatTitle = (msgs) => {
  const first = (msgs || []).find((m) => m.role === 'user')
  const t = (first?.content || 'New chat').trim().replace(/\s+/g, ' ')
  return t.length > 48 ? t.slice(0, 48) + '…' : t
}
app.get('/api/ai/chats', authRequired, requirePerm('page:ai-assistant'), (req, res) => {
  const list = getAll('ai_chats')
    .filter((c) => c.user_id === req.user.id)
    .map((c) => ({ id: c.id, title: c.title, updated_at: c.updated_at, count: (c.messages || []).length }))
    .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
  res.json(list)
})
app.get('/api/ai/chats/:id', authRequired, requirePerm('page:ai-assistant'), (req, res) => {
  const c = findById('ai_chats', req.params.id)
  if (!c || c.user_id !== req.user.id) return res.status(404).json({ error: 'chat not found' })
  res.json(c)
})
app.post('/api/ai/chats', authRequired, requirePerm('page:ai-assistant'), async (req, res) => {
  const msgs = Array.isArray(req.body?.messages) ? req.body.messages : []
  const now = new Date().toISOString()
  const c = insert('ai_chats', { user_id: req.user.id, title: chatTitle(msgs), messages: msgs, created_at: now, updated_at: now })
  res.status(201).json(c)
})
app.put('/api/ai/chats/:id', authRequired, requirePerm('page:ai-assistant'), async (req, res) => {
  const c = findById('ai_chats', req.params.id)
  if (!c || c.user_id !== req.user.id) return res.status(404).json({ error: 'chat not found' })
  const msgs = Array.isArray(req.body?.messages) ? req.body.messages : c.messages
  const updated = update('ai_chats', c.id, { messages: msgs, title: req.body?.title || chatTitle(msgs), updated_at: new Date().toISOString() })
  res.json(updated)
})
app.delete('/api/ai/chats/:id', authRequired, requirePerm('page:ai-assistant'), (req, res) => {
  const c = findById('ai_chats', req.params.id)
  if (!c || c.user_id !== req.user.id) return res.status(404).json({ error: 'chat not found' })
  remove('ai_chats', c.id)
  res.json({ ok: true })
})

// ============================================================
// App / Business settings (persisted in Postgres settings store)
// ============================================================
const DEFAULT_SETTINGS = {
  business: { name: 'Decoinks', email: '', phone: '', address: '', currency: 'USD', timezone: 'America/Los_Angeles' },
  notifications: { newMessage: true, newLead: true, paymentReceived: true, dailySummary: false },
}
const mergeSettings = (saved) => ({
  business: { ...DEFAULT_SETTINGS.business, ...(saved?.business || {}) },
  notifications: { ...DEFAULT_SETTINGS.notifications, ...(saved?.notifications || {}) },
})

app.get('/api/settings', authRequired, (req, res) => {
  res.json(mergeSettings(getSetting('app_settings')))
})

app.put('/api/settings', authRequired, async (req, res) => {
  const current = mergeSettings(getSetting('app_settings'))
  const next = {
    business: { ...current.business, ...(req.body?.business || {}) },
    notifications: { ...current.notifications, ...(req.body?.notifications || {}) },
  }
  setSetting('app_settings', next)
  await flush()
  res.json(next)
})

// ============================================================
// Quick actions (Responses tab panels) — editable in Settings, stored in DB.
// ============================================================
const DEFAULT_QUICK_ACTIONS = {
  communication: [
    { label: 'Send Website Address',      msg: '🌐 Our website: https://decoinks.com' },
    { label: 'Send Email Address',        msg: '📧 Email us: info@decoinks.com' },
    { label: 'Send Pinterest Account',    msg: '📌 Pinterest: https://pinterest.com/decoinks' },
    { label: 'Send WhatsApp Catalog',     msg: '🛍️ Our catalog: https://wa.me/c/decoinks' },
    { label: 'Send Google Maps Location', msg: '📍 Find us: https://maps.google.com/?q=Decoinks' },
    { label: 'Our Brochure (PDF)',        msg: '📄 Our brochure: https://decoinks.com/brochure.pdf' },
  ],
  payment: [
    { label: 'Zelle QR Code',          key: 'zelle',   msg: '💳 Pay via Zelle: info@decoinks.com' },
    { label: 'Cash App QR Code',       key: 'cashapp', msg: '💵 Cash App: $decoinks' },
    { label: 'PayPal QR Code',         key: 'paypal',  msg: '🅿️ Pay via PayPal' },
    { label: 'PayPal Invoice (Cards)', msg: '🧾 We will send a secure PayPal invoice link (cards accepted).' },
  ],
  document: [
    { label: 'Preview Quote',   msg: '🧾 Here is your quote.' },
    { label: 'Preview Invoice', msg: '🧾 Here is your invoice.' },
  ],
}
// NOTE: `key` (zelle/cashapp/paypal) ko preserve karna zaroori hai — isi se image-upload
// (QR) button dikhta hai. Pehle ye strip ho jata tha, is liye save karte hi upload icon gayab.
const cleanItems = (a) => (Array.isArray(a) ? a : []).map((x) => {
  const item = { label: String(x?.label || '').trim(), msg: String(x?.msg || '').trim() }
  if (x?.key) item.key = String(x.key).trim()
  return item
}).filter((x) => x.label)

// ---- Customer-sent (SOURCE) artworks — SRC-ART-YY-NNNN, stored in PostgreSQL ----
app.get('/api/artworks', authRequired, async (req, res) => {
  try {
    const rows = await listArtworks({
      lead_id: req.query.lead_id, customer_id: req.query.customer_id,
      conversation_id: req.query.conversation_id, folder: req.query.folder, limit: req.query.limit,
    })
    res.json(rows)
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Lead Artwork panel: a customer's FINAL artworks from NextCloud (for drag-drop into Sales Order).
app.get('/api/lead-artworks/:cid', authRequired, async (req, res) => {
  try { res.json(await leadArtworks(req.params.cid)) }
  catch (e) { res.status(500).json({ error: e.message }) }
})
// Thumbnail for one artwork file (authImg — a browser <img> can't send a header).
// Wahi artwork, bara kar ke (1600px) — panel me click par.
app.get('/api/lead-artwork-web', authImg, async (req, res) => {
  try {
    const out = await leadArtworkWeb(String(req.query.folder || ''), String(req.query.file || ''))
    if (!out?.buf) return res.status(404).end()
    res.set('Content-Type', out.mime); res.set('Cache-Control', 'private, max-age=3600'); res.end(out.buf)
  } catch (e) { res.status(500).json({ error: e.message }) }
})
app.get('/api/lead-artwork-thumb', authImg, async (req, res) => {
  try {
    const buf = await leadArtworkThumb(String(req.query.folder || ''), String(req.query.file || ''), { build: false })
    if (!buf) return res.status(404).end()
    res.set('Content-Type', 'image/jpeg'); res.set('Cache-Control', 'private, max-age=86400'); res.end(buf)
  } catch (e) { res.status(500).json({ error: e.message }) }
})
// ── Message delete ─────────────────────────────────────────────────────────────
// CRM (aur Chatwoot) se message + uske artworks hata deta hai.
// SAAF baat: customer ke phone se message NAHI hatega — Meta business ko apna bheja
// message unsend karne ka koi API deta hi nahi. Response me `meta` isi ko batata hai.
app.delete('/api/messages/:id', authRequired, async (req, res) => {
  const id = String(req.params.id || '')
  const msg = getAll('messages').find((m) => String(m.id) === id)
  if (!msg) return res.status(404).json({ error: 'message not found' })
  if (!requireConvAccess(msg.conversation_id, req, res)) return
  try {
    const chatwoot = await cwDeleteMessage(id).catch((e) => ({ ok: false, reason: e.message }))

    // Is message ke saath aayi/gayi files bhi hata do (bytes + row).
    let artworks = 0
    try {
      const r = await dbQuery(
        `DELETE FROM app.customer_artwork WHERE message_ref = $1 OR message_ref LIKE $1 || '#%'`, [id])
      artworks = r.rowCount || 0
    } catch (e) { console.warn('[msg-delete] artwork cleanup:', e.message) }

    remove('messages', id)
    logActivity({ action: 'message_deleted', userId: req.user?.id, userName: agentName(req),
      conversationRef: msg.conversation_id, detail: (msg.text || '').slice(0, 200), ip: clientIp(req) })
    broadcast({ type: 'message_deleted', conversationId: msg.conversation_id, messageId: id })
    res.json({ ok: true, artworks, chatwoot, meta: { deleted: false, reason: 'Meta has no API to unsend a business message' } })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// ── Chat composer ka Artwork picker ────────────────────────────────────────────
// Design Studio ke vault (decoinks DB) se is customer ki SAARI images — Artwork /
// Mockup / Reference / Sent / Gangsheet — taaki agent chat se hi bhej sake.
app.get('/api/chat-artworks/:cid', authRequired, async (req, res) => {
  try {
    const folder = await folderForConversation(req.params.cid)
    if (!folder) return res.json({ folder: null, assets: [], reason: 'no client folder' })
    res.json({ folder, assets: await vaultAssetsForFolder(folder) })
  } catch (e) { res.status(500).json({ error: e.message }) }
})
// Picker grid ka thumbnail (360px) — <img> header nahi bhej sakta, isliye authImg.
app.get('/api/chat-artwork-thumb', authImg, async (req, res) => {
  try {
    if (!safeVaultPath(req.query.path)) return res.status(400).end()
    const out = await vaultThumb(String(req.query.path))
    if (!out?.buf) return res.status(404).end()
    res.set('Content-Type', out.mime); res.set('Cache-Control', 'private, max-age=86400'); res.end(out.buf)
  } catch (e) { res.status(500).json({ error: e.message }) }
})
// Customer ko bhejne wala web-size image (1600px) — original 20MB ka nahi jata.
app.get('/api/chat-artwork-image', authImg, async (req, res) => {
  try {
    if (!safeVaultPath(req.query.path)) return res.status(400).end()
    const out = await vaultWeb(String(req.query.path))
    if (!out?.buf) return res.status(404).end()
    // Shafaaf artwork PNG ban kar aati hai, thos JPEG — mime wahi bhejo jo bana,
    // warna customer ka phone PNG ko JPEG samajh kar phir se safed bhar dega.
    res.set('Content-Type', out.mime); res.set('Cache-Control', 'private, max-age=3600'); res.end(out.buf)
  } catch (e) { res.status(500).json({ error: e.message }) }
})

const MIME_BY_EXT = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  pdf: 'application/pdf', doc: 'application/msword', txt: 'text/plain',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  zip: 'application/zip', ai: 'application/postscript', eps: 'application/postscript', psd: 'image/vnd.adobe.photoshop',
}
// download=1 -> browser file save kare; warna inline, kyunki chat ka <img> isi
// endpoint se image dikhata hai. Filename yahan se bhejna zaroori hai: extension
// sirf server ko pata hai (file_type), aur browser me banaya gaya naam
// "image-91931090" bina .jpg ke save hota tha - Windows use khol hi nahi pata tha.
function sendArtworkBytes(res, f, download = false) {
  const ext = String(f.file_type || 'jpg').toLowerCase()
  const mime = MIME_BY_EXT[ext] || (ext.length <= 4 ? `image/${ext}` : 'application/octet-stream')
  const base = String(f.artwork_no || 'image').replace(/[^\w.-]+/g, '_')
  res.set('Content-Type', mime)
  res.set('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${base}.${ext}"`)
  res.set('Cache-Control', 'private, max-age=86400')
  res.send(f.image_data)
}

app.get('/api/artworks/:id/file', authImg, async (req, res) => {
  try {
    const f = await getArtworkFile(req.params.id)
    if (!f) return res.status(404).json({ error: 'not found' })
    if (!f.image_data) return res.status(410).json({ error: 'image bytes not stored (source URL had expired)' })
    sendArtworkBytes(res, f, req.query.download === '1')
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Chat fallback: jab Facebook ka CDN link expire ho jaye, chat isi se apni copy maangta hai.
// ?name= wahi attachment name hai jo message mein saved hai (jaise "image-1793950308252607").
app.get('/api/artwork-file', authImg, async (req, res) => {
  try {
    const name = String(req.query.name || '').trim()
    if (!name) return res.status(400).json({ error: 'name required' })
    const f = await getArtworkFileByName(name)
    if (!f) return res.status(404).json({ error: 'not stored' })
    sendArtworkBytes(res, f, req.query.download === '1')
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// ---- Files tab: client-sent files review + routing to NextCloud ----
// Client ki bheji har file yahan preview ke saath aati hai; agent dropdown se SRC/REF/DOCS/TRASH
// chun kar usse Leads 2.0/<client>/<Artworks|references|Documents>/ (ya top-level trash/) me bhejta hai.
app.get('/api/files', authRequired, async (req, res) => {
  try { res.json(await listClientFiles(req.query.conversation_id)) }
  catch (e) { res.status(500).json({ error: e.message }) }
})
app.post('/api/files/route', authRequired, async (req, res) => {
  try {
    const { name, artwork_no, bucket } = req.body || {}
    const out = await routeFile({ artworkNo: artwork_no, name, bucket, by: agentName(req) })
    res.json(out)
  } catch (e) { res.status(400).json({ error: e.message }) }
})

/* ── Sidebar ke items ──────────────────────────────────────────────────────
   Kaunse safhe sidebar me nazar aayen. Lead panel ke tabs ki tarah yahan bhi
   sirf chhupane wale mehfooz hote hain, taake aage koi naya safha bane to wo
   khud nazar aa jaye. `inbox` aur `settings` kabhi nahi chhupte — ek CRM ka
   ghar hai, doosre ke baghair wapas aane ka raasta hi nahi rehta.

   Ijazat ka qaida apni jagah hai: jis ke paas kisi safhe ka haq nahi usay wo
   pehle bhi nazar nahi aata tha. Ye us ke oopar ek aur chhanni hai, us ki
   jagah nahi. */
const SIDEBAR_KEYS = ['leads', 'inbox', 'tasks', 'payment-link', 'mentions', 'bookmarks',
  'ai-assistant', 'after-session', 'ai-mapping', 'artwork-dedup', 'products', 'catalog-admin',
  'gs-calculator', 'crm360', 'admin', 'team', 'roles', 'connect-meta', 'integrations', 'settings']
const SIDEBAR_LOCKED = ['inbox', 'settings']

app.get('/api/sidebar-items', authRequired, (req, res) => {
  const saved = getSetting('sidebar_items') || {}
  res.json({ hidden: Array.isArray(saved.hidden) ? saved.hidden : [] })
})

app.put('/api/sidebar-items', authRequired, requirePerm('page:settings'), async (req, res) => {
  const want = Array.isArray(req.body?.hidden) ? req.body.hidden : []
  const hidden = [...new Set(want)].filter((k) => SIDEBAR_KEYS.includes(k) && !SIDEBAR_LOCKED.includes(k))
  setSetting('sidebar_items', { hidden })
  await flush()
  res.json({ hidden })
})

/* ── Lead panel ke tabs ────────────────────────────────────────────────────
   Settings se tay hota hai kaunse tab panel me nazar aayen. Yahan sirf wo
   mehfooz hote hain jo CHHUPANE hain — is tarah aage koi naya tab bane to wo
   khud nazar aa jata hai, aur chhupana hamesha ek soch kar liya gaya faisla
   rehta hai. "lead" kabhi chhup nahi sakta: panel usi par khulta hai. */
const LEAD_TAB_KEYS = ['pending', 'lead', 'customer', 'orderhistory', 'mockups', 'quote',
  'invoice', 'paylink', 'payment', 'order', 'shipment', 'shipping']

app.get('/api/lead-tabs', authRequired, (req, res) => {
  const saved = getSetting('lead_panel_tabs') || {}
  // `grouped`: barah tab ek qatar me (purana) ya teen guchhon me (Lead/Sell/Fulfil).
  res.json({
    hidden: Array.isArray(saved.hidden) ? saved.hidden : [],
    // Default CHALU. `!== false` isliye, `=== true` nahi: jis ne kabhi Settings
    // khola hi nahi us ke paas ye khaana hota hi nahi, aur use guchhe milne
    // chahiyein. Band sirf us ka hota hai jis ne khud band kiya ho.
    grouped: saved.grouped !== false,
  })
})

app.put('/api/lead-tabs', authRequired, requirePerm('page:settings'), async (req, res) => {
  const want = Array.isArray(req.body?.hidden) ? req.body.hidden : []
  const hidden = [...new Set(want)].filter((k) => LEAD_TAB_KEYS.includes(k) && k !== 'lead')
  const grouped = req.body?.grouped === true
  setSetting('lead_panel_tabs', { hidden, grouped })
  await flush()
  res.json({ hidden, grouped })
})

app.get('/api/quick-actions', authRequired, (req, res) => {
  res.json(getSetting('quick_actions') || DEFAULT_QUICK_ACTIONS)
})
app.put('/api/quick-actions', authRequired, async (req, res) => {
  const b = req.body || {}
  const next = {
    communication: cleanItems(b.communication),
    payment: cleanItems(b.payment),
    document: cleanItems(b.document),
  }
  setSetting('quick_actions', next)
  await flush()
  res.json(next)
})

// Chat me aaya hua link: uska thumbnail aur title. Customer aksar tasveer ke
// bajaye link bhejta hai; Meta us link ko khol kar preview dikha deta hai, hume
// message me sirf text milta hai. Kabhi fail nahi hota — na mile to ok:false.
app.get('/api/link-preview', authRequired, async (req, res) => {
  try { res.json(await linkPreview(req.query.url)) }
  catch (e) { res.json({ ok: false, reason: e.message }) }
})

// Link ki tasveer ko asli file bana kar Files tab me daalo, taaki agent use
// SRC / REF / DOCS me route kar sake.
//
// Apne aap kabhi nahi — agent button dabata hai. Har link artwork nahi hota
// (koi YouTube video hai, koi post), aur Files tab sirf un cheezon ke liye hai
// jinhe agent ne dekh kar rakha ho. Auto-filing pehle jaan-boojh kar hatai gayi thi.
app.post('/api/link-preview/save', authRequired, async (req, res) => {
  try {
    const { conversationId, imageUrl, pageUrl, name } = req.body || {}
    if (!conversationId) return res.status(400).json({ error: 'conversationId required' })
    if (!requireConvAccess(conversationId, req, res)) return
    // Tasveer ka pata preview ke query se aata hai — wo kisi bhi host par ja
    // sakta hai, isliye download se pehle use dobara jaancho.
    const img = await assertPublicUrl(imageUrl)
    // ref 'out:'/'combo:' se shuru nahi hota, isliye yeh client-file ki tarah
    // 'held' par rukti hai aur Files tab me aati hai.
    const ref = `link:${conversationId}:${createHash('sha1').update(img.toString()).digest('hex').slice(0, 16)}`
    const fileName = String(name || img.pathname.split('/').pop() || 'shared-image').slice(0, 90)
    const artworkNo = await storeArtwork({ ref, convRef: conversationId, url: img.toString(), name: fileName })
    if (!artworkNo) return res.json({ ok: false, reason: 'already saved' })
    res.json({ ok: true, artwork_no: artworkNo, from: pageUrl || img.toString() })
  } catch (e) { res.status(400).json({ error: e.message }) }
})

// Ek message ki SAARI tasveerein, ek zip me.
//
// Customer aksar kai tasveerein ek saath bhejta hai — ek message me 12 tak dekhi
// hain. Download ka button sirf PEHLI leta tha, baaki reh jati thin. Ek-ek karke
// 12 download karana bhi theek nahi: browser itne khud-shuru downloads rok deta
// hai. Isliye server yahin zip bana kar ek hi file deta hai.
//
// authImg isliye ki ye seedha <a href download> link hai — anchor apne saath
// Authorization header nahi bhej sakta, token URL me aata hai.
app.get('/api/messages/:id/images.zip', authImg, async (req, res) => {
  try {
    const m = findById('messages', req.params.id)
    if (!m) return res.status(404).json({ error: 'message not found' })
    if (!requireConvAccess(m.conversation_id, req, res)) return
    const imgs = (m.attachments || []).filter((a) => a?.type === 'image' && a?.name)
    if (!imgs.length) return res.status(404).json({ error: 'no images on this message' })

    const { default: JSZip } = await import('jszip')
    const zip = new JSZip()
    let added = 0, i = 0
    for (const a of imgs) {
      i++
      const f = await getArtworkFileByName(a.name).catch(() => null)
      if (!f?.image_data) continue          // jiske bytes nahi hain, use chhod do
      const ext = String(f.file_type || 'jpg').toLowerCase()
      // Aage number isliye ki zip kholne par wahi tarteeb mile jo chat me thi,
      // aur do file ka naam kabhi na takraye.
      const base = String(f.artwork_no || a.name).replace(/[^\w.-]+/g, '_')
      zip.file(`${String(i).padStart(2, '0')}-${base}.${ext}`, Buffer.from(f.image_data))
      added++
    }
    if (!added) return res.status(410).json({ error: 'none of these images are stored' })

    // STORE: JPEG/PNG pehle se dabi hui hain, dobara dabane se waqt lagta hai, size nahi ghatta.
    const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' })
    const stamp = new Date(Number(m.ts) || Date.now()).toISOString().slice(0, 10)
    res.set('Content-Type', 'application/zip')
    res.set('Content-Length', String(buf.length))
    res.set('Content-Disposition', `attachment; filename="images-${stamp}-${added}.zip"`)
    res.send(buf)
  } catch (e) { res.status(500).json({ error: e.message }) }
})

app.get('/api/health', (req, res) => res.json({ ok: true, time: new Date().toISOString() }))

// ── Task Management connection (Decoinks Task API) ─────────────────────────
// Connection layer only — no CRM→task flows are wired yet. /ping verifies that
// the CRM can authenticate to and reach the Task Management API.
app.get('/api/taskmgmt/ping', authRequired, async (req, res) => {
  if (!tmConfigured()) return res.json({ ok: false, configured: false, url: tmBaseUrl, error: 'TASKMGMT_PASSWORD not set' })
  try {
    const [health, stats] = await Promise.all([tmHealth(), tmStats()])
    res.json({ ok: true, configured: true, url: tmBaseUrl, health, stats: stats?.stats || stats })
  } catch (e) {
    res.status(502).json({ ok: false, configured: true, url: tmBaseUrl, error: e.message, detail: e.detail || e.data })
  }
})
// ---- Task Management portal (CRM ke andar) — sab TM admin service account ke through ----
const tmErr = (res, e) => res.status(e.status || 502).json({ error: e.message, data: e.data })
app.get('/api/taskmgmt/tasks', authRequired, async (req, res) => {
  try { res.json(await tmListTasks(req.query)) } catch (e) { tmErr(res, e) }
})
app.get('/api/taskmgmt/stats', authRequired, async (req, res) => {
  try { res.json(await tmStats()) } catch (e) { tmErr(res, e) }
})
app.get('/api/taskmgmt/users', authRequired, async (req, res) => {
  try { res.json(await tmUsers()) } catch (e) { tmErr(res, e) }
})
app.get('/api/taskmgmt/task/:id', authRequired, async (req, res) => {
  try { res.json(await tmTask(req.params.id)) } catch (e) { tmErr(res, e) }
})
// Writes — CRM me admin/manager hi (page:tasks). Actual TM RBAC bhi apply hota hai.
app.post('/api/taskmgmt/tasks', authRequired, requirePerm('page:tasks'), async (req, res) => {
  try { res.json(await tmCreateTask(req.body)) } catch (e) { tmErr(res, e) }
})
app.post('/api/taskmgmt/task/:id/transition', authRequired, requirePerm('page:tasks'), async (req, res) => {
  try { res.json(await tmTransition(req.params.id, req.body || {})) } catch (e) { tmErr(res, e) }
})
app.post('/api/taskmgmt/task/:id/comment', authRequired, requirePerm('page:tasks'), async (req, res) => {
  try { res.json(await tmComment(req.params.id, req.body || {})) } catch (e) { tmErr(res, e) }
})
app.post('/api/taskmgmt/task/:id/remind', authRequired, requirePerm('page:tasks'), async (req, res) => {
  try { res.json(await tmRemind(req.params.id)) } catch (e) { tmErr(res, e) }
})

/* ── Task module (CRM ke andar) ────────────────────────────────────────────── */
// Oopar ke /api/taskmgmt/* raaste EK admin service account se chalte hain — wo
// automation (decoinks-events) ke liye theek hai. Ye waale us se alag hain: har
// call usi shakhs ke tor par jata hai jo CRM me login hai, is liye task par us
// ka naam lagta hai, "My Tasks" ka matlab banta hai, aur kaun kya kar sakta hai
// ye faisla Task Management apne role se khud karta hai — CRM dohrata nahi.
//
// Task app kabhi account nahi banata. Jis shakhs ko wahan Users me shamil nahi
// kiya gaya, us ko saaf jawab milta hai; CRM ki login us ko andar nahi le jaati.

function tmIdentity(req) {
  const u = getAll('users').find((x) => x.id === req.user.id) || req.user
  const email = String(u.email || '').trim().toLowerCase()
  // lms.decoinkssuite.com se khulne par nginx har request ke saath asli Authentik
  // shanakht bhejta hai. Wahi aage pesh karte hain — bil-kul jaise Design Studio
  // me nginx karta hai — taake "Decoinks Suite Admins" ka faisla Authentik ke
  // paas rahe, CRM ke paas nahi. Email mila kar dekhte hain: CRM me kisi doosre
  // account se login ho to browser ki Authentik shanakht us par nahi chalni
  // chahiye.
  const sso = !!process.env.SSO_SHARED_SECRET && req.get('x-decoinks-sso-secret') === process.env.SSO_SHARED_SECRET
  const hdrEmail = String(req.get('x-authentik-email') || '').trim().toLowerCase()
  if (sso && hdrEmail && hdrEmail === email) {
    return {
      email,
      username: String(req.get('x-authentik-username') || '').trim() || email.split('@')[0],
      name: String(req.get('x-authentik-name') || '').trim() || u.name || '',
      groups: req.get('x-authentik-groups') || '',
    }
  }
  // :8190 par Authentik nahi hota — tab CRM ki apni login hi shanakht hai, aur
  // koi group ka dawa nahi (yani admin portal nahi, sirf apne tasks).
  return { email, username: email.split('@')[0], name: u.name || '' }
}

const tmSend = (res, e) => res.status(e.status || 502).json({ error: e.message, data: e.data })

// Ye shakhs Task Management ke hisaab se kaun hai (role, suiteAdmin) — screen
// isi se tay karti hai ke admin ka nazara dikhana hai ya sirf apne tasks.
// Task Management ki screen ka pata (API ka nahi — wo :4100 hai). Settings aur
// "wahan khol kar dekho" isi par jate hain.
const TM_WEB = (process.env.TASKMGMT_WEB_URL || 'https://tasks.decoinkssuite.com').replace(/\/+$/, '')
app.get('/api/tm/whoami', authRequired, async (req, res) => {
  if (!tmSsoConfigured()) return res.status(503).json({ error: 'Task Management SSO not configured on this server' })
  try { res.json({ user: (await tmPerson(tmIdentity(req))).user, web: TM_WEB }) }
  catch (e) { tmSend(res, e) }
})

// Task kis lead ki hai — CRM ka apna picker. Task Management me entityId wahi
// LD-nnnnnn jata hai jo agent CRM me dekhta hai, taake dono taraf ek hi nishani
// par baat ho.
/* ── Supervisor ki rehnumai, usi chat par ────────────────────────────────
   Agent customer se baat kar raha hai; supervisor saath baith kar parh sakta
   hai aur yahin se bata sakta hai ke kya kehna hai. Ye guftagu CRM ke andar
   rehti hai — customer tak kabhi nahi jati, is liye ye app.messages me nahi
   balki apni alag table me hai. */

const coachRow = (r) => ({
  id: Number(r.id), userId: String(r.user_id), userName: r.user_name || 'Someone',
  role: r.user_role || 'agent', body: r.body || '', at: r.created_at,
  kind: r.kind || 'text',
  // @ Group = sab dekhte hain; DM = sirf bhejne wala aur jis ko bheja (owner, 28 Nov 2026)
  audience: r.audience || null,
  ...(r.to_user_id ? { toUserId: String(r.to_user_id), toName: getAll('users').find((u) => String(u.id) === String(r.to_user_id))?.name || 'Someone' } : {}),
  ...(r.data ? { data: r.data, fileName: r.file_name || '', fileType: r.file_type || '', fileSize: Number(r.file_size) || 0 } : {}),
})

// Jo saath bheja gaya — awaz ya file. Data URL hi rakhte hain; hadd 8MB.
const COACH_MAX_BYTES = 8 * 1024 * 1024
function coachAttachment(b) {
  const data = typeof b?.data === 'string' ? b.data.trim() : ''
  if (!data) return { kind: 'text', data: null, fileName: null, fileType: null, fileSize: null }
  if (!/^data:[\w.+-]+\/[\w.+-]+;base64,/i.test(data)) { const e = new Error('Attachment must be a data URL'); e.status = 400; throw e }
  // base64 ka asli size: har 4 char = 3 bytes, aakhir ke '=' ghata kar.
  const b64 = data.slice(data.indexOf(',') + 1)
  const bytes = Math.floor(b64.length * 3 / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0)
  if (bytes > COACH_MAX_BYTES) { const e = new Error('Attachment is larger than 8 MB'); e.status = 400; throw e }
  const mime = data.slice(5, data.indexOf(';')).toLowerCase()
  return {
    kind: mime.startsWith('audio/') ? 'audio' : 'file',
    data,
    fileName: String(b.fileName || '').slice(0, 200) || null,
    fileType: mime,
    fileSize: bytes,
  }
}

app.get('/api/coach/:cid', authRequired, async (req, res) => {
  const cid = String(req.params.cid)
  if (!requireConvAccess(cid, req, res)) return
  const uid = String(req.user.id)
  try {
    const [msgs, mark] = await Promise.all([
      dbQuery(`SELECT id, user_id, user_name, user_role, body, created_at,
                      kind, file_name, file_type, file_size, data, audience, to_user_id
                 FROM app.coach_messages WHERE conversation_id = $1
                  AND (to_user_id IS NULL OR to_user_id = $2 OR user_id = $2)
                ORDER BY created_at DESC, id DESC LIMIT 300`, [cid, uid]),
      dbQuery(`SELECT last_read_at FROM app.coach_reads WHERE conversation_id = $1 AND user_id = $2`, [cid, uid]),
    ])
    msgs.rows.reverse()   // sab se naye 300, dikhane ki tarteeb me
    const since = mark.rows[0]?.last_read_at ? new Date(mark.rows[0].last_read_at) : null
    // Apna likha hua kabhi "unread" nahi hota.
    const unread = msgs.rows.filter((m) => String(m.user_id) !== uid && (!since || new Date(m.created_at) > since)).length
    // "Seen": kis ne kahan tak parha. Aur chat kis ko assign hai (owner, 22 Nov 2026).
    const reads = (await dbQuery(`SELECT user_id, last_read_at FROM app.coach_reads WHERE conversation_id = $1`, [cid])).rows
      .map((r) => ({ userId: String(r.user_id), name: getAll('users').find((u) => String(u.id) === String(r.user_id))?.name || null, at: r.last_read_at }))
      .filter((r) => r.name)
    // canOpen: kis ko tag kiya ja sakta hai — jo ye chat khol sakta hai (warna paigham us tak pahunch kar bhi khulta nahi).
    const canOpen = getAll('users').filter((u) => u.name && !isGenericAccount(u) && coachCanReceive(String(u.id), cid)).map((u) => String(u.id))
    res.json({ messages: msgs.rows.map(coachRow), unread, reads, assigned: assigneesOf(cid), canOpen })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

/* ── "You have a message from …" + kaun online hai (owner, 22 Nov 2026) ──────
   Har khula CRM har 8 second par yahi poochta hai (kisi bhi page se), is liye haazri bhi
   yahin lagti hai — sirf memory me, koi table nahi. active=1: tab samne hai aur pichhle
   5 minute me mouse/keyboard chala. Restart par sab 8 second me phir aa jate hain. */
const coachPresence = new Map()   // uid → { at: aakhri poll, active: aakhri baar kaam karte }
const PRESENCE_ONLINE_MS = 40e3   // 8s poll — chaar-paanch chook tak online
const PRESENCE_AWAY_MS = 150e3    // chhupe tab ko browser 1/minute tak sust karta hai
function presenceOf(uid, now) {
  const p = coachPresence.get(uid)
  if (!p) return { status: 'offline', lastSeen: null }
  const status = now - p.active <= PRESENCE_ONLINE_MS ? 'online' : now - p.at <= PRESENCE_AWAY_MS ? 'away' : 'offline'
  return { status, lastSeen: p.active || p.at }
}
// Purane (is feature se pehle ke) na-parhe paigham sab ke samne ek dam na aa jayein.
const COACH_POPUP_MSGS = 10
const COACH_INBOX_FROM = '2026-11-22T00:00:00Z'
// Assign na ho aur kisi ne likha bhi na ho: jis agent ne customer ko aakhri jawab diya.
// Poore messages chhan-na mehnga hai, is liye 2 minute yaad.
const coachReplier = new Map()
function lastReplierId(cid) {
  const hit = coachReplier.get(cid)
  if (hit && Date.now() - hit.at < 120e3) return hit.id
  let best = null
  for (const m of getAll('messages')) {
    if (m.dir !== 'out' || !m.agent || String(m.conversation_id) !== cid) continue
    if (!best || (Number(m.ts) || 0) > (Number(best.ts) || 0)) best = m
  }
  const key = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase()
  const u = best && getAll('users').find((x) => key(x.name) === key(best.agent) && /@.+\..+/.test(String(x.email || '')))
  const id = u ? String(u.id) : null
  if (coachReplier.size > 500) coachReplier.clear()
  coachReplier.set(cid, { at: Date.now(), id })
  return id
}
// Ye shakhs ye chat khol sakta hai? (hata diya gaya user, ya cold lead ka parda — nahi)
function coachCanReceive(id, cid) {
  if (!getAll('users').some((u) => String(u.id) === id)) return false
  if (isColdConv(findById('conversations', cid)) && !getColdViewers().includes(id)) return false
  return permsHas(permsForUser(id), 'cap:view_all_chats') || assigneesOf(cid).includes(id)
}
const coachIsSup = (id) => permsHas(permsForUser(id), 'cap:assign_chats')
// Paigham kis kis ke liye hai: chat ke assigned agents + jo is guftagu me likh chuke (aur
// abhi bhi chat khol sakte hain). Agent ne likha aur koi supervisor shaamil nahi → sab
// supervisors. Supervisor ne likha aur koi AGENT shaamil nahi (doosra supervisor ginti me
// nahi) → aakhri jawab dene wala bhi; woh bhi na ho aur koi aur bhi nahi → sab, taake koi
// paigham be-waris na rahe.
// @Naam tag (owner, 23 Nov 2026: "jis ko main click karoon us ko woh message jaye"). Naam paigham me
// "@Anis Dhankwala" ki shakal me likha jata hai; koi alag column nahi — har baar body se parha jata hai.
// Lambe naam pehle, taake "@Misha Khan" sirf "Misha" ko na pakre. Tag ho to paigham SIRF unhi ko.
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
function coachMentions(body, cid) {
  const text = String(body || '')
  if (!text.includes('@')) return []
  const users = getAll('users').filter((u) => u.name && !isGenericAccount(u))
    .sort((a, b) => String(b.name).length - String(a.name).length)
  const hit = new Set()
  let rest = text
  for (const u of users) {
    const re = new RegExp(`(^|[^\\w@])@${escRe(String(u.name).trim())}(?![\\w])`, 'gi')
    if (re.test(rest)) { hit.add(String(u.id)); rest = rest.replace(re, '$1') }
  }
  return [...hit].filter((id) => coachCanReceive(id, cid))
}
function coachIsFor(uid, cid, m, members) {
  if (m.to_user_id) return String(m.to_user_id) === uid          // DM
  if (m.audience === 'group') return coachCanReceive(uid, cid)    // @ Group: har woh shakhs jo chat khol sakta hai
  const tagged = coachMentions(m.body, cid)
  if (tagged.length) return tagged.includes(uid)
  if (members.has(uid)) return true
  const sender = String(m.user_id)
  if (m.user_role !== 'supervisor') return ![...members].some((id) => id !== sender && coachIsSup(id)) && coachIsSup(uid)
  const rest = [...members].filter((id) => id !== sender)
  if (rest.some((id) => !coachIsSup(id))) return false
  const rep = lastReplierId(cid)
  if (rep && rep !== sender && coachCanReceive(rep, cid)) return rep === uid
  return !rest.length
}
app.get('/api/coach-inbox', authRequired, async (req, res) => {
  const uid = String(req.user.id)
  const now = Date.now()
  const prev = coachPresence.get(uid)
  coachPresence.set(uid, { at: now, active: req.query.active === '1' ? now : (prev?.active || 0) })
  try {
    // Jis ko sab chats ki ijazat nahi, us ki sirf apni chats — hadd (LIMIT) doosron ke paigham par na lage.
    const mine = reqCan(req, 'cap:view_all_chats') ? null
      : Object.entries(getAssignments()).filter(([, v]) => asIds(v).includes(uid)).map(([cid]) => cid)
    const un = (await dbQuery(
      `SELECT m.id, m.conversation_id, m.user_id, m.user_role, m.body, m.audience, m.to_user_id
         FROM app.coach_messages m
         LEFT JOIN app.coach_reads r ON r.conversation_id = m.conversation_id AND r.user_id = $1
        WHERE m.user_id <> $1 AND m.created_at > GREATEST($2::timestamptz, now() - interval '14 days')
          AND (r.last_read_at IS NULL OR m.created_at > r.last_read_at)
          AND (m.to_user_id IS NULL OR m.to_user_id = $1)
          AND ($3::text[] IS NULL OR m.conversation_id = ANY($3::text[]))
        ORDER BY m.id DESC LIMIT 5000`, [uid, COACH_INBOX_FROM, mine])).rows.reverse()
    const cids = [...new Set(un.map((m) => String(m.conversation_id)))].filter((cid) => findById('conversations', cid) && canAccessConv(req, cid))
    const members = new Map(cids.map((c) => [c, new Set(assigneesOf(c))]))
    if (cids.length) for (const w of (await dbQuery(
      `SELECT DISTINCT conversation_id, user_id FROM app.coach_messages WHERE conversation_id = ANY($1::text[])`, [cids])).rows) {
      members.get(String(w.conversation_id))?.add(String(w.user_id))
    }
    for (const [cid, set] of members) for (const id of set) if (!coachCanReceive(id, cid)) set.delete(id)
    const groups = new Map()
    for (const m of un) {
      const cid = String(m.conversation_id)
      if (!members.has(cid) || !coachIsFor(uid, cid, m, members.get(cid))) continue
      if (!groups.has(cid)) groups.set(cid, [])
      groups.get(cid).push(Number(m.id))
    }
    const show = [...groups.values()].flatMap((ids) => ids.slice(-COACH_POPUP_MSGS))
    const full = new Map(show.length ? (await dbQuery(
      `SELECT id, user_name, user_role, body, kind, file_name, created_at, to_user_id FROM app.coach_messages WHERE id = ANY($1::bigint[])`, [show])).rows.map((m) => [Number(m.id), m]) : [])
    const rows = [...groups].map(([cid, ids]) => {
      const c = findById('conversations', cid)
      return {
        conversation_id: cid, customer: c.name || 'Unknown', channel: c.channel || null, where: convWhere(c),
        count: ids.length, last_id: ids[ids.length - 1],
        messages: ids.slice(-COACH_POPUP_MSGS).map((id) => full.get(id)).filter(Boolean).map((m) => ({ id: Number(m.id), from: m.user_name || 'Someone', role: m.user_role || 'agent', body: m.body || '', kind: m.kind || 'text', fileName: m.file_name || null, at: m.created_at, dm: !!m.to_user_id })),
        customer_text: String(c.list_preview || '').replace(/\s+/g, ' ').trim().slice(0, 160) || null,
        customer_dir: c.last_dir === 'out' ? 'out' : 'in',
      }
    }).filter((r) => r.messages.length).sort((a, b) => b.last_id - a.last_id)
    const people = getAll('users').filter((u) => u.name && !isGenericAccount(u))
      .map((u) => ({ id: String(u.id), name: u.name, ...presenceOf(String(u.id), now) }))
      .sort((a, b) => a.name.localeCompare(b.name))
    res.json({ me: uid, rows, people })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

app.post('/api/coach/:cid', authRequired, async (req, res) => {
  const cid = String(req.params.cid)
  if (!requireConvAccess(cid, req, res)) return
  const body = String(req.body?.body || '').trim()
  if (body.length > 4000) return res.status(400).json({ error: 'Message is too long' })
  let att
  try { att = coachAttachment(req.body) }
  catch (e) { return res.status(e.status || 400).json({ error: e.message }) }
  // Ya likho, ya kuch bhejo — bilkul khali paigham nahi.
  if (!body && !att.data) return res.status(400).json({ error: 'Message is empty' })
  const me = getAll('users').find((u) => String(u.id) === String(req.user.id))
  // Supervisor wahi hai jo kaam BAANT sakta hai (cap:assign_chats) — role ke
  // naam par nahi, kyunki role naam badalte rehte hain.
  //
  // Pehle yahan cap:view_all_chats tha, aur wo ghalat tha: `agent-all-chats`
  // role Misha ko saari chat DEKHNE ke liye diya gaya tha, nigrani ke liye
  // nahi — us ke jawab "Supervisor" ban kar lag rahe the. Baantne ka ikhtiyar
  // sirf admin/manager ke paas hai, aur wahi is ki theek nishani hai.
  const role = reqCan(req, 'cap:assign_chats') ? 'supervisor' : 'agent'
  // @ Group (default) ya DM — DM sirf us ko jo ye chat khol sakta hai, apne aap ko nahi.
  const audience = req.body?.audience === 'dm' ? 'dm' : 'group'
  const to = audience === 'dm' ? String(req.body?.to || '') : null
  if (audience === 'dm') {
    if (!to || to === String(req.user.id)) return res.status(400).json({ error: 'Pick who the DM is for' })
    if (!coachCanReceive(to, cid)) return res.status(400).json({ error: 'That person cannot open this chat' })
  }
  try {
    const r = await dbQuery(
      `INSERT INTO app.coach_messages (conversation_id, user_id, user_name, user_role, body, kind, file_name, file_type, file_size, data, audience, to_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING id, user_id, user_name, user_role, body, created_at, kind, file_name, file_type, file_size, data, audience, to_user_id`,
      [cid, String(req.user.id), me?.name || req.user.email || 'Someone', role, body,
       att.kind, att.fileName, att.fileType, att.fileSize, att.data, audience, to])
    const msg = coachRow(r.rows[0])
    // conversationId zaruri hai: SSE isi se tay karta hai ke ye event kis ko
    // jana chahiye (view-all + usi chat ke assigned agents), sab ko nahi.
    broadcast({ type: 'coach', conversationId: cid, message: msg }, { excludeUid: req.user.id, ...(to ? { onlyUids: [to] } : {}) })
    res.status(201).json(msg)
  } catch (e) { res.status(500).json({ error: e.message }) }
})

app.post('/api/coach/:cid/read', authRequired, async (req, res) => {
  const cid = String(req.params.cid)
  if (!requireConvAccess(cid, req, res)) return
  // upTo = aakhri paigham jo waqai samne aaya. Us ke baad aaya hua "Seen" na gina jaye.
  // Purana (khula) browser upTo nahi bhejta — us ke liye pehle wala now().
  const upTo = Number(req.body?.upTo)
  const exact = Number.isSafeInteger(upTo) && upTo > 0
  try {
    const done = exact ? await dbQuery(
      `INSERT INTO app.coach_reads (conversation_id, user_id, last_read_at)
       SELECT $1::text, $2::text, m.created_at FROM app.coach_messages m WHERE m.id = $3::bigint AND m.conversation_id = $1::text
       ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_at = GREATEST(app.coach_reads.last_read_at, EXCLUDED.last_read_at)
       RETURNING user_id`,
      [cid, String(req.user.id), upTo])
    : await dbQuery(
      `INSERT INTO app.coach_reads (conversation_id, user_id, last_read_at) VALUES ($1,$2,now())
       ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_at = now()`,
      [cid, String(req.user.id)])
    if (exact && !done.rows.length) return res.status(404).json({ error: 'That message is not in this chat' })
    res.json({ ok: true })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

/* Payment aayi to chat converted — dekhna, aur band karna.
   GET par pehle se hua kaam (log) aur abhi kya hone wala hai (dry) dono
   milte hain, taake band karne ya chalu rakhne ka faisla dekh kar ho. */
app.get('/api/payment-convert', authRequired, async (req, res) => {
  const s = paymentConvertSettings()
  let pending = null
  try {
    const f = await duePayments()
    pending = {
      due: f.due.map((d) => ({
        chat: String(d.conv.id), name: d.conv.name || '',
        payment: d.payment.payment_number, amount: Number(d.payment.amount),
      })),
      skipped: f.skipped,
    }
  } catch (e) { pending = { error: e.message } }
  res.json({ on: s.on, log: s.log || [], pending })
})

app.put('/api/payment-convert', authRequired, requirePerm('page:settings'), async (req, res) => {
  const next = setPaymentConvertSettings({ on: req.body?.on === true })
  await flush()
  res.json(next)
})

// CRM ke apne task banane ka intezaam. Dry run pehle — chalu karne se pehle
// dekh lein ke kitna kaam banega (abhi 400 chat muntazir hain, un sab par ek
// saath task banana list ko be-kaar kar deta).
app.get('/api/tm/crm-events', authRequired, (req, res) => {
  const s = crmEventSettings()
  const due = crmDueLeads(s)
  // Dry run hamesha "agar abhi chalu karein" ke hisaab se — yani lakeer aaj se.
  const fresh = crmDueLeads({ ...s, since: s.since || new Date().toISOString() })
  res.json({
    settings: s,
    wouldCreateNow: { unanswered: due.unanswered.length, waiting: due.waiting.length },
    fromNowOn: { unanswered: fresh.unanswered.length, waiting: fresh.waiting.length },
    sample: [...due.unanswered.slice(0, 5), ...due.waiting.slice(0, 5)],
  })
})
app.put('/api/tm/crm-events', authRequired, requirePerm('page:settings'), async (req, res) => {
  const next = setCrmEventSettings(req.body || {})
  await flush()
  // Template bhi saath hi — warna switch aadha chalta hai aur wajah nazar nahi aati.
  let templates = []
  try { templates = await tmSetCrmTemplates(next.on) }
  catch (e) { return res.json({ ...next, templateWarning: e.message }) }
  res.json({ ...next, templates })
})

app.get('/api/tm/leads', authRequired, async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase()
  const leadNo = (id) => { const d = String(id || '').replace(/\D/g, ''); return 'LD-' + (d.slice(-6) || '000000') }
  const rows = []
  for (const c of getAll('conversations')) {
    const no = leadNo(c.id)
    if (q && !(`${c.name || ''} ${no} ${c.phone || ''}`.toLowerCase().includes(q))) continue
    rows.push({ id: c.id, leadNo: no, name: c.name || 'Unknown', channel: c.channel || '', lastTime: c.list_time || '' })
    if (rows.length >= 40) break
  }
  res.json({ leads: rows })
})

// Lead wale task par us chat ka naam. Task Management ke paas sirf entityId
// hoti hai (event aur kuch le ja hi nahi sakta), aur agent ko "fb:2898…"
// dikhana be-maani hai. Naam CRM ke paas pehle se hai, to yahin jor dete hain.
function withCrmLead(payload) {
  const list = payload?.tasks
  if (!Array.isArray(list) || !list.length) return payload
  const want = new Set(list.filter((t) => t?.entityType === 'Lead' && t.entityId).map((t) => String(t.entityId)))
  if (!want.size) return payload
  const by = new Map()
  for (const c of getAll('conversations')) {
    const id = String(c.id)
    if (want.has(id)) by.set(id, { conversationId: id, name: c.name || 'Unknown', channel: c.channel || '' })
  }
  return { ...payload, tasks: list.map((t) => {
    const hit = t?.entityType === 'Lead' ? by.get(String(t.entityId)) : null
    return hit ? { ...t, crmLead: hit } : t
  }) }
}

// Baqi sab seedha Task API ko. Sirf wahi raaste jo ye screen chalati hai, aur
// users par sirf padhna — CRM se Task Management ke account nahi badlte.
const TM_PROXY = { tasks: ['GET', 'POST', 'PATCH', 'DELETE'], users: ['GET'], notifications: ['GET', 'POST'], transcribe: ['POST'] }
app.all('/api/tm/*', authRequired, async (req, res) => {
  const rest = String(req.params[0] || '')
  const head = rest.split(/[/?]/)[0]
  if (!TM_PROXY[head]?.includes(req.method)) return res.status(404).json({ error: 'Not found', path: req.path })
  const qs = req.originalUrl.includes('?') ? '?' + req.originalUrl.slice(req.originalUrl.indexOf('?') + 1) : ''
  try {
    const out = await tmAs(tmIdentity(req), `/${rest}${qs}`, {
      method: req.method,
      body: req.method === 'GET' ? undefined : (req.body || {}),
    })
    // Lead wale task par chat ka naam — Task Management ke paas sirf id hoti hai.
    res.json(head === 'tasks' ? withCrmLead(out) : out)
  } catch (e) { tmSend(res, e) }
})

// ============================================================
// Calls (Telnyx WebRTC) — CRM ke andar se phone call. Dekho server/telnyx.js.
// Har call app.user_activity me action='call' ban kar darj hoti hai — Admin
// panel ki activity me bhi dikhti hai, aur naya table nahi chahiye.
// ============================================================
// Recording "on" ho tabhi browser recording bhejta hai (Integrations page / CALL_RECORDING).
// California: dono taraf ki ijazat — agent customer ko batata hai.

// Integrations page: Telnyx ki keys DB settings me (Meta/ManyChat ki tarah). Sirf admin.
// Key kabhi wapas poori nahi jati — sirf aakhri 4 harf.
app.get('/api/integrations/telnyx', authRequired, requirePerm('cap:manage_users'), (_req, res) => {
  res.json({ ...telnyxStatus(), transcribe: transcribeConfigured() })
})
app.post('/api/integrations/telnyx', authRequired, requirePerm('cap:manage_users'), async (req, res) => {
  try {
    const out = await telnyxConnect(req.body || {})
    logActivity({ action: 'integration_changed', userId: req.user?.id || null, userName: agentName(req), detail: { integration: 'telnyx', connection_id: out.connectionId, recording: out.recording }, ip: clientIp(req) })
    res.json({ ...out, transcribe: transcribeConfigured() })
  } catch (e) { res.status(e.status || 500).json({ error: e.message }) }
})
app.post('/api/integrations/telnyx/disconnect', authRequired, requirePerm('cap:manage_users'), (req, res) => {
  const out = telnyxDisconnect()
  logActivity({ action: 'integration_changed', userId: req.user?.id || null, userName: agentName(req), detail: { integration: 'telnyx', disconnected: true }, ip: clientIp(req) })
  res.json({ ...out, transcribe: transcribeConfigured() })
})

app.get('/api/calls/config', authRequired, (_req, res) => {
  res.json({ enabled: telnyxConfigured(), callerId: telnyxCallerId() || null, recording: callRecordingOn(), transcribe: transcribeConfigured() })
})

// Number → kaun hai. Pehle chats (memory), phir CRM customers, phir PrintShop customers.
// Aakhri 10 hindson se milaya jata hai: "+1 (714) 555-0123" aur "7145550123" ek hi number hain.
const last10 = (v) => String(v || '').replace(/\D/g, '').slice(-10)
app.get('/api/calls/lookup', authRequired, async (req, res) => {
  const n = last10(req.query.number)
  if (n.length < 7) return res.json({ match: null })
  const conv = getAll('conversations').filter((c) => last10(c.phone) === n)
    .sort((a, b) => String(b.last_message_at || '').localeCompare(String(a.last_message_at || '')))[0]
  if (conv) return res.json({ match: { name: conv.name || null, conversationId: conv.id, source: 'chat' } })
  try {
    const crm = (await dbQuery(`SELECT full_name FROM app.customers WHERE right(regexp_replace(coalesce(phone,''),'\D','','g'),10) = $1 LIMIT 1`, [n])).rows[0]
    if (crm) return res.json({ match: { name: crm.full_name, conversationId: null, source: 'customer' } })
    const ps = (await dbQuery(`SELECT name FROM public.customers WHERE right(regexp_replace(coalesce(phone,''),'\D','','g'),10) = $1 LIMIT 1`, [n])).rows[0]
    if (ps) return res.json({ match: { name: ps.name, conversationId: null, source: 'printshop' } })
  } catch (e) { console.warn('[calls] lookup:', e.message) }
  res.json({ match: null })
})

app.post('/api/calls/token', authRequired, async (req, res) => {
  if (!telnyxConfigured()) return res.status(503).json({ error: 'Calling is not set up yet (TELNYX_API_KEY / TELNYX_CONNECTION_ID missing)' })
  try {
    res.json({ token: await telnyxToken(req.user), callerId: telnyxCallerId() || null })
  } catch (e) {
    console.warn('[calls] token failed:', e.message)
    res.status(502).json({ error: e.message })
  }
})

const CALL_STATUSES = new Set(['answered', 'no_answer', 'missed', 'declined', 'failed', 'cancelled'])
app.post('/api/calls/log', authRequired, (req, res) => {
  const b = req.body || {}
  const number = String(b.number || '').replace(/[^\d+]/g, '').slice(0, 20)
  if (!number) return res.status(400).json({ error: 'number required' })
  const status = CALL_STATUSES.has(b.status) ? b.status : 'failed'
  const c = b.conversationId ? findById('conversations', b.conversationId) : null
  logActivity({
    action: 'call', userId: req.user?.id || null, userName: agentName(req),
    conversationRef: b.conversationId || null, customerName: c?.name || (b.customerName ? String(b.customerName).slice(0, 120) : null),
    detail: {
      direction: b.direction === 'inbound' ? 'inbound' : 'outbound', number, status,
      duration_sec: Math.max(0, Math.min(86400, Math.round(Number(b.durationSec) || 0))),
      call_id: b.callId ? String(b.callId).slice(0, 80) : null,
    },
    ip: clientIp(req),
  })
  res.json({ ok: true })
})

app.get('/api/calls', authRequired, async (req, res) => {
  const conv = String(req.query.conversation || '').trim()
  if (!conv) return res.status(400).json({ error: 'conversation required' })
  try {
    const rows = (await dbQuery(`SELECT a.id, a.user_name, a.detail, a.created_at,
        r.status AS rec_status, r.error AS rec_error, r.transcript, r.summary, (r.audio IS NOT NULL) AS has_audio
      FROM app.user_activity a
      LEFT JOIN app.call_recordings r ON r.call_id = a.detail->>'call_id'
      WHERE a.action = 'call' AND a.conversation_ref = $1 ORDER BY a.created_at DESC LIMIT 50`, [conv])).rows
    res.json({ calls: rows.map((r) => ({
      id: r.id, agent: r.user_name, at: r.created_at,
      ...(typeof r.detail === 'string' ? JSON.parse(r.detail) : r.detail || {}),
      recording: r.rec_status ? { status: r.rec_status, error: r.rec_error, hasAudio: r.has_audio, transcript: r.transcript?.segments || null, summary: r.summary } : null,
    })) })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// ---- Recording → transcript → summary ----
// Browser call ke baad 3 tracks bhejta hai (base64): mix (sunne ke liye), agent, customer
// (likhwane ke liye). Mix DB me rehta hai; agent/customer sirf transcript tak.
const CALL_SUMMARY_SYSTEM = `You summarise a sales phone call for Decoinks (custom printed apparel and DTF transfers).
Write in English, plain text, at most 6 short lines:
Customer wants: ...
Quantity / sizes: ... (or "not discussed")
Deadline: ... (or "not discussed")
Price / payment: ... (or "not discussed")
Next step: ... (who does what)
Mood: one word.
Use only what was said. Never invent numbers.`

async function summariseCall(text) {
  try { return await chatText(CALL_SUMMARY_SYSTEM, text, { tag: 'call-summary', model: aiModelFor('call_summary'), temperature: 0.2 }) }
  catch (e) {
    if (!groqConfigured()) throw e
    return chatText(CALL_SUMMARY_SYSTEM, text, { tag: 'call-summary', model: 'openai/gpt-oss-120b', temperature: 0.2 })
  }
}

async function processRecording(callId, agentName, tracks) {
  try {
    const t = await transcribeCall(tracks)
    let summary = null
    if (t.segments.length) summary = String(await summariseCall(transcriptText(t.segments, agentName)) || '').trim()
    await dbQuery(`UPDATE app.call_recordings SET status='done', transcript=$2, summary=$3, error=NULL, updated_at=now() WHERE call_id=$1`,
      [callId, JSON.stringify(t), summary || (t.segments.length ? null : 'No speech was detected in this call.')])
  } catch (e) {
    console.warn('[calls] transcribe failed:', e.message)
    await dbQuery(`UPDATE app.call_recordings SET status='failed', error=$2, updated_at=now() WHERE call_id=$1`, [callId, String(e.message).slice(0, 500)]).catch(() => {})
  }
}

const b64 = (x) => { try { return x?.data ? Buffer.from(String(x.data), 'base64') : null } catch { return null } }
app.post('/api/calls/recording', authRequired, async (req, res) => {
  if (!callRecordingOn()) return res.status(403).json({ error: 'Call recording is off' })
  const b = req.body || {}
  const callId = String(b.callId || '').slice(0, 80)
  const mix = b64(b.mix)
  if (!callId || !mix) return res.status(400).json({ error: 'callId and mix required' })
  const mime = String(b.mix.mime || 'audio/webm').split(';')[0].slice(0, 40)
  const name = agentName(req)
  try {
    await dbQuery(`INSERT INTO app.call_recordings (call_id, conversation_ref, user_id, user_name, direction, number, duration_sec, audio, audio_mime, status)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'processing')
      ON CONFLICT (call_id) DO NOTHING`,
      [callId, b.conversationId || null, req.user?.id != null ? String(req.user.id) : null, name, b.direction === 'inbound' ? 'inbound' : 'outbound',
       String(b.number || '').replace(/[^\d+]/g, '').slice(0, 20) || null, Math.max(0, Math.round(Number(b.durationSec) || 0)), mix, mime])
  } catch (e) { return res.status(500).json({ error: e.message }) }
  res.json({ ok: true })
  if (transcribeConfigured()) processRecording(callId, name, { agent: b64(b.agent), customer: b64(b.customer), mime })
  else dbQuery(`UPDATE app.call_recordings SET status='failed', error='No transcription key (GROQ_API_KEY / OPENAI_API_KEY)' WHERE call_id=$1`, [callId]).catch(() => {})
})

// <audio src> header nahi bhej sakta — is liye authImg (?t=).
app.get('/api/calls/:callId/audio', authImg, async (req, res) => {
  try {
    const r = (await dbQuery(`SELECT audio, audio_mime FROM app.call_recordings WHERE call_id = $1`, [req.params.callId])).rows[0]
    if (!r?.audio) return res.status(404).json({ error: 'No recording' })
    res.set('Content-Type', r.audio_mime || 'audio/webm').set('Cache-Control', 'private, max-age=3600').send(r.audio)
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// Transcript fail hua ho (jaise AI ki key/credits) to dobara. Agent/customer tracks rakhe nahi
// jate, is liye retry mix se hota hai — awaz poori, magar "kis ne kaha" ki taqseem nahi.
app.post('/api/calls/:callId/retry', authRequired, async (req, res) => {
  try {
    const r = (await dbQuery(`SELECT audio, audio_mime, user_name FROM app.call_recordings WHERE call_id = $1`, [req.params.callId])).rows[0]
    if (!r?.audio) return res.status(404).json({ error: 'No recording' })
    await dbQuery(`UPDATE app.call_recordings SET status='processing', error=NULL, updated_at=now() WHERE call_id=$1`, [req.params.callId])
    res.json({ ok: true })
    processRecording(req.params.callId, r.user_name, { mixed: r.audio, mime: r.audio_mime })
  } catch (e) { res.status(500).json({ error: e.message }) }
})

// ============================================================
// ORDER SUMMARY STATUS (extended view → Pre-Order → Order Summary), 24 Nov 2026.
// Naya table nahi: conversation document par `os_status` (comm_history jaisa, CRUD_PROTECTED).
//   approval: 'pending' | 'approved', approved_by, approved_at   — "Mark Approved" / undo
//   sent_at, sent_by, sent_msg_id                                 — /api/meta/send {osMark} kamyab hone par
//   generated_at, last_sent_at                                    — revision par approval Pending, sent saaf
// ============================================================
const osWho = (req) => req.user?.name || req.user?.email || String(req.user?.id || '')
const osStatusOf = (cid) => findById('conversations', cid)?.os_status || null
function osPut(cid, patch) {
  const next = { approval: 'pending', ...(osStatusOf(cid) || {}), ...patch }
  update('conversations', cid, { os_status: next })
  return next
}
function osMarkRevised(cid, req) {
  if (!findById('conversations', cid)) return null
  const prev = osStatusOf(cid) || {}
  const now = new Date().toISOString()
  return osPut(cid, {
    approval: 'pending', approved_by: null, approved_at: null,
    ...(prev.approval === 'approved' ? { unapproved_by: osWho(req), unapproved_at: now, unapproved_reason: 'revised' } : {}),
    last_sent_at: prev.sent_at || prev.last_sent_at || null,
    sent_at: null, sent_by: null, sent_msg_id: null,
    generated_at: now, generated_by: osWho(req),
  })
}
function osMarkSent(cid, req, msgId) {
  return osPut(cid, { sent_at: new Date().toISOString(), sent_by: osWho(req), sent_msg_id: msgId ? String(msgId) : null })
}

app.get('/api/xv/order-summary-status/:cid', authRequired, (req, res) => {
  const cid = req.params.cid
  if (!requireConvAccess(cid, req, res)) return
  if (!findById('conversations', cid)) return res.status(404).json({ error: 'conversation not found' })
  res.json({ status: osStatusOf(cid) })
})
// { approval: 'approved' | 'pending' } — Mark Approved / undo.
// { revised: true } — agent ne summary ka text khud badla (Edit → Save): revision jaisa.
app.put('/api/xv/order-summary-status/:cid', authRequired, (req, res) => {
  const cid = req.params.cid
  if (!requireConvAccess(cid, req, res)) return
  if (!findById('conversations', cid)) return res.status(404).json({ error: 'conversation not found' })
  const b = req.body || {}
  if (b.revised === true) return res.json({ status: osMarkRevised(cid, req) })
  const now = new Date().toISOString()
  if (b.approval === 'approved') return res.json({ status: osPut(cid, { approval: 'approved', approved_by: osWho(req), approved_at: now }) })
  if (b.approval === 'pending') {
    const prev = osStatusOf(cid) || {}
    return res.json({ status: osPut(cid, { approval: 'pending', approved_by: null, approved_at: null,
      ...(prev.approval === 'approved' ? { unapproved_by: osWho(req), unapproved_at: now, unapproved_reason: 'undo' } : {}) }) })
  }
  res.status(400).json({ error: "approval must be 'approved' or 'pending'" })
})

// ============================================================
// COMMUNICATION HISTORY (extended view → Pre-Order tab). Chat ko 12 fixed topics
// me tod kar agle agent ke liye handoff. AI SIRF tab chalti hai jab agent
// "Generate/Regenerate" dabaye (POST) — GET kabhi AI nahi bulata, sirf saved
// nateeja (conversation.comm_history) deta hai. Agent ki edits PUT se.
// ============================================================
const CH_TOPICS = [
  ['current_request', 'Current Request & Status'],
  ['purpose', 'Customer’s Purpose'],
  ['product_quantity', 'Product & Quantity'],
  ['sizes_colors', 'Sizes & Colors'],
  ['designs_references', 'Designs & References'],
  ['mockups_approval', 'Mockups & Approval'],
  ['changes_corrections', 'Changes & Corrections'],
  ['pricing_payment', 'Pricing & Payment'],
  ['shipping_deadline', 'Shipping & Deadline'],
  ['questions_commitments', 'Questions & Commitments'],
  ['last_exchange', 'Last Exchange'],
  ['next_action', 'Next Agent Action'],
]
const CH_STATUSES = ['New Inquiry', 'Active Inquiry', 'Awaiting Customer', 'Awaiting Agent', 'Paused Inquiry', 'Quote Sent', 'Awaiting Payment', 'Order Confirmed', 'Closed / Lost']
const CH_CHIPS = ['Planned', 'Pending', 'Confirmed', 'Agreed', 'Open', 'File unverified', 'Not discussed']
const chStr = (v, max) => String(v ?? '').replace(/\u0000/g, '').trim().slice(0, max)
const chTz = () => String(getSetting('comm_history_tz') || process.env.TZ || 'UTC')
const chFmt = (ts, tz) => {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(Number(ts) || 0)).map((x) => [x.type, x.value]))
    return `${p.month} ${p.day}, ${p.year} ${p.hour}:${p.minute}`
  } catch { return new Date(Number(ts) || 0).toISOString().slice(0, 16).replace('T', ' ') }
}
const chMsgText = (m) => {
  const t = String(m.text || '').trim()
  if (t) return t
  const n = Array.isArray(m.attachments) ? m.attachments.length : 0
  return n ? `[${n} attachment${n > 1 ? 's' : ''}]` : ''
}
/** Model ka jawab saaf karo: 12 topics hamesha usi tarteeb me, status/chip sirf fixed list se. */
function chNormalize(out, prev) {
  const got = Array.isArray(out?.topics) ? out.topics : []
  const byKey = new Map(got.map((t) => [String(t?.key || ''), t]))
  return {
    status: CH_STATUSES.includes(out?.status) ? out.status : '',
    handoff: chStr(out?.handoff, 600),
    topics: CH_TOPICS.map(([key, title], i) => {
      const t = byKey.get(key) || got[i] || {}
      const chip = CH_CHIPS.find((c) => c.toLowerCase() === String(t.chip || '').trim().toLowerCase()) || ''
      const extra = key === 'pricing_payment' ? { price_tiers_md: chStr(t.price_tiers_md, 1200) } : {}
      return { key, title, text_md: chStr(t.text_md, 900) || 'Not discussed in the chat.', chip, ...extra }
    }),
    internal_handoff: prev?.internal_handoff || '',
  }
}
const chInflight = new Set()

app.get('/api/xv/comm-history/:cid', authRequired, (req, res) => {
  const cid = req.params.cid
  if (!requireConvAccess(cid, req, res)) return
  const conv = findById('conversations', cid)
  if (!conv) return res.status(404).json({ error: 'conversation not found' })
  res.json({ result: conv.comm_history || null, generating: chInflight.has(cid) })
})

app.post('/api/xv/comm-history/:cid/generate', authRequired, async (req, res) => {
  const cid = req.params.cid
  if (!requireConvAccess(cid, req, res)) return
  const conv = findById('conversations', cid)
  if (!conv) return res.status(404).json({ error: 'conversation not found' })
  if (!aiConfigured()) return res.status(400).json({ error: 'AI not configured — set OPENAI_API_KEY' })
  if (chInflight.has(cid)) return res.status(409).json({ error: 'Already generating for this chat — wait a moment.' })
  const tz = chTz()
  let msgs = sortedConvMsgs(cid)
    .filter((m) => m.dir === 'in' || m.dir === 'out')
    .map((m) => ({ ...m, _t: chMsgText(m) })).filter((m) => m._t)
    .sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0))
    .slice(-200)
  if (!msgs.length) return res.status(400).json({ error: 'This chat has no messages to summarise yet.' })
  const lastIn = [...msgs].reverse().find((m) => m.dir === 'in')
  // Transcript ki kul lambai ~60k characters tak — sab se naye messages rakho.
  const CH_MAX_CHARS = 60000
  const allLines = msgs.map((m) => `[${chFmt(m.ts, tz)}] ${m.dir === 'in' ? 'Customer' : `Agent${m.agent ? ` (${String(m.agent).slice(0, 40)})` : ''}`}: ${m._t.slice(0, 1500)}`)
  let keepFrom = allLines.length, chChars = 0
  while (keepFrom > 0 && chChars + allLines[keepFrom - 1].length + 1 <= CH_MAX_CHARS) { keepFrom -= 1; chChars += allLines[keepFrom].length + 1 }
  if (keepFrom >= allLines.length) keepFrom = allLines.length - 1 // kam az kam aakhri message
  msgs = msgs.slice(keepFrom)
  const transcript = allLines.slice(keepFrom).join('\n')
  const sys = `You write the "Communication History" handoff for a custom apparel print shop CRM (t-shirts, hoodies, DTF transfers, embroidery). Another agent will take over this chat and must understand it in one minute.

STRICT RULES:
- Use ONLY facts stated in the messages below. Never invent or estimate prices, totals, quantities, sizes, colors, dates, deadlines, addresses or promises. If something was not stated, say it is "not stated" / "pending" — do not guess.
- Each topic text is 1–2 short factual sentences in English (even if the chat is in another language). Wrap the key facts in **double asterisks** (bold). No other markdown, no bullet lists, no headings.
- End each topic text with the time(s) of the supporting messages in parentheses, exactly as HH:MM from the transcript, e.g. (19:07) or (19:02–19:18) or (19:03, 19:07). Add the date only if the facts span several days, e.g. (Nov 19, 19:18).
- If a topic was never discussed, text_md = "Not discussed." and chip = "Not discussed".
- "status" must be exactly one of: ${CH_STATUSES.join(' | ')}.
- "chip" per topic must be exactly one of: ${CH_CHIPS.join(' | ')} — or "" when no chip is useful.
- "handoff": one or two sentences — where the deal stands right now and what it is waiting on.
- For pricing_payment, if the agent shared a price list / tiers, also fill "price_tiers_md" with those tiers exactly as sent (one per line); otherwise "".
- Return ALL 12 topics, in this exact order and with these keys: ${CH_TOPICS.map(([k, t]) => `${k} (${t})`).join(', ')}.

Respond with ONLY a JSON object:
{ "status": string, "handoff": string, "topics": [ { "key": string, "text_md": string, "chip": string, "price_tiers_md"?: string } ] }`
  const user = `Customer: ${conv.name || 'Unknown'} · Channel: ${conv.channel || 'Unknown'} · Timestamps: ${tz}\n\nTranscript (oldest first, ${msgs.length} messages):\n${transcript}`
  chInflight.add(cid)
  try {
    const model = aiModelFor('comm_history')
    const out = await chatJSON(sys, user, { tag: 'comm-history', model })
    const result = {
      ...chNormalize(out, conv.comm_history),
      channel: conv.channel || '',
      range: { from: Number(msgs[0].ts) || 0, to: Number(msgs[msgs.length - 1].ts) || 0, from_label: chFmt(msgs[0].ts, tz), to_label: chFmt(msgs[msgs.length - 1].ts, tz) },
      // AI se nahi — seedha data se, taake galat na ho.
      latest: lastIn ? { ts: Number(lastIn.ts) || 0, ts_label: chFmt(lastIn.ts, tz), text: lastIn._t.slice(0, 200) } : null,
      tz, message_count: msgs.length, model,
      generated_at: new Date().toISOString(), generated_by: req.user?.name || req.user?.email || String(req.user?.id || ''),
      edited_by: null, edited_at: null,
    }
    update('conversations', cid, { comm_history: result })
    res.json({ result })
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.code, hint: e.hint })
  } finally { chInflight.delete(cid) }
})

app.put('/api/xv/comm-history/:cid', authRequired, (req, res) => {
  const cid = req.params.cid
  if (!requireConvAccess(cid, req, res)) return
  const conv = findById('conversations', cid)
  if (!conv) return res.status(404).json({ error: 'conversation not found' })
  const b = req.body || {}
  const prev = conv.comm_history
  // Sirf note bina generate kiye bhi save ho sakta hai; topics ke liye pehle generate chahiye.
  const next = prev ? { ...prev } : { status: '', handoff: '', topics: [], internal_handoff: '' }
  if (b.internal_handoff !== undefined) next.internal_handoff = chStr(b.internal_handoff, 4000)
  if (b.handoff !== undefined) next.handoff = chStr(b.handoff, 600)
  if (b.status !== undefined && (b.status === '' || CH_STATUSES.includes(b.status))) next.status = b.status
  if (Array.isArray(b.topics) && prev?.topics?.length) {
    const edits = new Map(b.topics.map((t) => [String(t?.key || ''), t]))
    next.topics = prev.topics.map((t) => {
      const e = edits.get(t.key)
      if (!e) return t
      const n = { ...t }
      if (e.text_md !== undefined) n.text_md = chStr(e.text_md, 900)
      if (e.chip !== undefined && (e.chip === '' || CH_CHIPS.includes(e.chip))) n.chip = e.chip
      if (e.price_tiers_md !== undefined && t.key === 'pricing_payment') n.price_tiers_md = chStr(e.price_tiers_md, 1200)
      return n
    })
  }
  next.edited_by = req.user?.name || req.user?.email || String(req.user?.id || '')
  next.edited_at = new Date().toISOString()
  update('conversations', cid, { comm_history: next })
  res.json({ result: next })
})

// Output Vault — Artworks tab + Payments/Documents tafseel (21 Nov 2026); 404 catch-all se pehle.
// 25 Nov 2026: in ke saare raaste bhi Output Vault ki ijazat (page:output-vault) ke peeche —
// sirf yahi safha in ko bulata hai. app.use nahi, taa ke mount ki tarah gum na ho.
const ovAuth = (req, res, next) => authRequired(req, res, () => requirePerm('page:output-vault')(req, res, next))
registerOvArtworks(app, { authRequired: ovAuth, dbQuery, reqCan, canSeeConv: canAccessConv, findById, getAll, getSetting, setSetting, jwt, JWT_SECRET, port: PORT })
registerOvDocs(app, { authRequired: ovAuth, dbQuery, reqCan, canAccessConv, findById })
// Artwork Vault → "Send to Sales Order" (owner, 1 Dec 2026): which chat a vault customer folder belongs to,
// so the picked artworks can open in that customer's Sales Order form. Read-only.
app.get('/api/vault-folder-chat', authRequired, async (req, res) => {
  try {
    const folder = String(req.query.folder || '').trim().slice(0, 200)
    if (!folder) return res.status(400).json({ error: 'folder required' })
    const { rows } = await dbQuery(
      `SELECT co.legacy_id, c.full_name FROM app.customers c
         JOIN app.conversations co ON co.customer_id = c.customer_id
        WHERE c.folder = $1 AND co.legacy_id IS NOT NULL
        ORDER BY (to_jsonb(co) ->> 'last_message_at') DESC NULLS LAST LIMIT 5`, [folder])
    const hit = rows.find((r) => findById('conversations', r.legacy_id)) || rows[0]
    if (!hit) return res.json({ conversation_id: null, customer: null })
    if (!canAccessConv(req, hit.legacy_id)) return res.status(403).json({ error: 'This customer\'s chat is not assigned to you' })
    res.json({ conversation_id: hit.legacy_id, customer: hit.full_name || null })
  } catch (e) { res.status(500).json({ error: e.message }) }
})
registerOvReceipts(app, { authRequired: ovAuth, dbQuery, reqCan, canAccessConv, findById, getAll, getSetting, setSetting, jwt, JWT_SECRET, port: PORT })

app.use((req, res) => res.status(404).json({ error: 'Not found', path: req.path }))
app.use((err, req, res, _next) => {
  console.error(err)
  res.status(500).json({ error: err.message })
})

// Har conversation ka "hamra last reply" (last_out_ts) + "customer ka last message" (last_in_ts).
// SIDHE app.messages se (SQL) — in-memory messages incomplete hote hain (empty-extra rows load
// nahi hote), isliye pehle wala in-memory backfill kuch chats miss kar raha tha.
async function backfillDirTs() {
  try {
    const r = await dbQuery(`
      SELECT c.legacy_id AS cid, m.direction AS dir,
             max(CASE WHEN m.extra->>'ts' ~ '^[0-9]{10,}$' THEN (m.extra->>'ts')::bigint
                      ELSE (extract(epoch FROM m.created_at)*1000)::bigint END) AS ts,
             min(CASE WHEN m.extra->>'ts' ~ '^[0-9]{10,}$' THEN (m.extra->>'ts')::bigint
                      ELSE (extract(epoch FROM m.created_at)*1000)::bigint END) AS mints
        FROM app.messages m
        JOIN app.conversations c ON m.conversation_id = c.conversation_id
       WHERE c.legacy_id IS NOT NULL AND m.direction IN ('out','in')
       GROUP BY c.legacy_id, m.direction`)
    const outMax = {}, inMax = {}, firstMin = {}
    for (const row of r.rows) {
      const t = Number(row.ts) || 0
      const mn = Number(row.mints) || 0
      if (row.dir === 'out') { if (t) outMax[row.cid] = t } else if (row.dir === 'in') { if (t) inMax[row.cid] = t }
      if (mn && (!firstMin[row.cid] || mn < firstMin[row.cid])) firstMin[row.cid] = mn  // chat kab shuru hui
    }
    let n = 0
    for (const c of getAll('conversations')) {
      const patch = {}
      if (outMax[c.id] && c.last_out_ts !== outMax[c.id]) patch.last_out_ts = outMax[c.id]
      if (inMax[c.id] && c.last_in_ts !== inMax[c.id]) patch.last_in_ts = inMax[c.id]
      if (firstMin[c.id] && c.first_ts !== firstMin[c.id]) patch.first_ts = firstMin[c.id]
      if (Object.keys(patch).length) { update('conversations', c.id, patch); n++ }
    }
    console.log(`🕒 dir-ts backfill (SQL): ${n} conversations set`)
  } catch (e) { console.warn('[dir-ts backfill]', e.message) }
}

app.listen(PORT, () => {
  console.log(`✅ Technocas CRM API running on http://localhost:${PORT}`)
  refreshDbSchema()            // give the AI assistant the full live DB schema
  startMetaPolling()
  startIntelligenceRefresh()
  startUploadWorker()          // NextCloud file upload (fast)
  startShareWorker()           // NextCloud share-links (slow, rate-limit-safe)
  startBackfillWorker()        // missing image bytes ko source_url se dobara download (broken images fix)
  // Customer ki bheji files khud chhantna. Khud-ba-khud sirf wahan jahan
  // ghalti ka khatra naapa ja chuka hai (pehle se chhanti hui wahi tasveer,
  // chat sticker, aur dekhne wale model ka saaf faisla). Baqi par sirf
  // mashwara — faisla Files tab me agent ka hi rehta hai.
  startAutoClassifier(null)
  startChatwootReconcile()     // Chatwoot: webhook ke gaps API se bharo (server-down safety)
  startInstagramPromote()      // Chatwoot IG messages ko CRM inbox conversations (ig:) me laao
  startDecoinksEventBridge()   // decoinks_db ke naye artworks -> Task Management ARTWORK_CREATED event
  startCrmEventBridge()        // CRM ke apne lead events -> Task Management (Settings se chalu hota hai)
  startPaymentConvert()        // PrintShop me payment aayi -> chat 'converted' -> CRM 360
  startThumbnailSweep()        // naye finals (NextCloud pe upload) ka THUMB apne aap ban jaye
  startFollowUpWorker()        // Follow Up tab: scheduled messages waqt par bhejo
  setTimeout(backfillDirTs, 15000)   // data load hone ke baad last_out_ts/last_in_ts bhar do
})

// Auto-refresh AI profiles + lead intelligence for NEW/CHANGED chats (stale-aware scripts).
// Runs ~90s after boot, then every 20 min — so new customers/messages get scored automatically.
function startIntelligenceRefresh() {
  if (!aiConfigured()) return
  let refreshing = false
  const runScript = (file) => new Promise((resolve) => {
    const p = spawn(process.execPath, [file], { cwd: process.cwd(), stdio: 'ignore', env: process.env })
    p.on('close', () => resolve()); p.on('error', () => resolve())
  })
  const refresh = async () => {
    if (refreshing) return
    refreshing = true
    try { await runScript('build-profiles.js'); await runScript('build-intelligence.js'); console.log('🔄 AI profiles + intelligence refreshed') }
    catch { /* best effort */ } finally { refreshing = false }
  }
  setTimeout(refresh, 90_000)
  setInterval(refresh, 20 * 60_000)
}
