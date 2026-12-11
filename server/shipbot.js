// ============================================================
// Shipping Bot — answers "where is my order?" and announces parcel movement.
//
// Per chat there is ONE switch (app.shipbot_chat.enabled, default OFF — no row
// means off):
//   ON   the bot sends by itself: it answers a tracking question within seconds
//        and tells the customer whenever the carrier moves the parcel.
//   OFF  nothing reaches the customer. The same message is written as a DRAFT on
//        the chat ("Send to chat" / edit / dismiss) and a bell notice goes to the
//        agent in the CRM and in Printshop. Only a human click sends it.
//
// Tokens: the customer-facing text is built from a template out of Printshop's
// own tracking data (public.shipments, refreshed from Shippo every 2 minutes), so
// it costs nothing. A small model is asked one yes/no question only when a message
// mentions an order but no clear tracking phrase matched. See llmIsTrackingAsk().
//
// Which order? The bot only ever looks at shipments of THIS chat's Printshop
// customer. An order number or tracking number in the message wins; otherwise a
// product word narrows it; otherwise the latest parcel in flight (else the latest
// parcel) is answered and any others are mentioned in one line. A carrier problem
// (lost, returned, exception) is NEVER sent automatically — a person decides.
//
// Lives in its own file + the bridge process because server/index.js is
// regenerated on every deploy (see memory crm-index-js-whole-file-rewrites).
// ============================================================
import { Router } from 'express'
import { query as q } from './db.js'
import { readLink, trackingUrl } from './printshop.bridge.js'

const BACKEND = (process.env.SHIPBOT_BACKEND_URL || 'http://technocas_backend:3001').replace(/\/+$/, '')
const BOT_EMAIL = (process.env.SHIPBOT_EMAIL || '').trim().toLowerCase()
const BOT_PASSWORD = process.env.SHIPBOT_PASSWORD || ''
const DRY = process.env.SHIPBOT_DRY === '1'           // log instead of sending (tests)
const DISABLED = process.env.SHIPBOT_DISABLE === '1'  // worker off; routes still work
const POLL_INBOUND_MS = 5000
const POLL_SHIPMENTS_MS = 60000
const FRESH_MSG_MIN = 10          // an inbound older than this is history, never answered
const REPLY_COOLDOWN_S = 90       // one automatic answer per chat per 90 s
const log = (...a) => console.log('[shipbot]', ...a)

// ---------------------------------------------------------------- tiny helpers
const kvGet = async (k) => (await q(`SELECT value FROM app.shipbot_kv WHERE key=$1`, [k])).rows[0]?.value ?? null
const kvSet = (k, v) => q(
  `INSERT INTO app.shipbot_kv (key, value) VALUES ($1,$2)
   ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, [k, String(v)])

const fmtDay = (iso) => {
  if (!iso) return null
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number)
  if (!y) return null
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US',
    { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}
const firstName = (name) => {
  const w = String(name || '').trim().split(/\s+/)[0] || ''
  return /^[A-Za-z][A-Za-z'’-]{1,20}$/.test(w) ? w : ''
}
const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')

// ------------------------------------------------------------------- shipments
// One row per parcel of this Printshop customer (through the order, or through
// shipment_orders), newest first, with the order it belongs to.
const SHIP_COLS = `s.id, s.shipment_number, s.status::text AS ship_status, s.carrier, s.tracking_number,
  s.tracking_status, s.substatus, s.status_details, s.estimated_delivery::text AS eta,
  s.delivered_date::text AS delivered_on, s.last_scan_city, s.last_scan_state,
  s.created_at, o.order_number, o.order_type, o.customer_id AS ps_customer`
const SHIP_FROM = `FROM public.shipments s
  JOIN LATERAL (
    SELECT x.order_number, x.order_type, x.customer_id FROM public.orders x
     WHERE x.deleted_at IS NULL
       AND (x.id = s.order_id OR x.id IN (SELECT so.order_id FROM public.shipment_orders so WHERE so.shipment_id = s.id))
     ORDER BY (x.id = s.order_id) DESC LIMIT 1) o ON true
  WHERE s.deleted_at IS NULL AND s.is_return = false AND NULLIF(s.tracking_number, '') IS NOT NULL`

async function shipmentsOfCustomer(psCustomerId) {
  const r = await q(
    `SELECT ${SHIP_COLS} ${SHIP_FROM} AND o.customer_id = $1
      ORDER BY COALESCE(s.ship_date::timestamptz, s.created_at) DESC, s.created_at DESC LIMIT 15`, [psCustomerId])
  return dropStaleLabels(r.rows)
}
/** A label-only parcel on an order that already has a delivered parcel is an unused
 *  or replaced label — it must never be reported as "your order is packed". */
function dropStaleLabels(rows) {
  const done = new Set(rows.filter((s) => stageOf(s) === 'delivered').map((s) => s.order_number))
  return rows.filter((s) => !(stageOf(s) === 'label' && done.has(s.order_number)))
}

/** The customer-facing stage of a parcel, or null when it is not worth a message. */
export function stageOf(s) {
  const ts = String(s.tracking_status || '').toUpperCase()
  const own = String(s.ship_status || '')
  const words = `${s.substatus || ''} ${s.status_details || ''}`
  // Printshop marks a parcel Delivered even when the carrier's scan says FAILURE
  // but proof of delivery exists — the shop's own word wins.
  if (own === 'Delivered' || ts === 'DELIVERED') return 'delivered'
  if (own === 'Exception' || own === 'Returned' || own === 'Cancelled' || ts === 'FAILURE' || ts === 'RETURNED') return 'exception'
  if (own === 'Picked Up') return null                    // collected at the counter — nothing to track
  if (ts === 'TRANSIT') return /out for delivery|scheduled for delivery|delivery today|arriving today/i.test(words) ? 'out_for_delivery' : 'transit'
  if (ts === 'PRE_TRANSIT' || own === 'Label Created') return 'label'
  if (own === 'In Transit') return 'transit'
  return null
}
const inFlight = (s) => ['label', 'transit', 'out_for_delivery'].includes(stageOf(s))

// --------------------------------------------------------------------- wording
const STAGE_LINE = {
  label: (o) => `Your order ${o} has been packed and a shipping label has been created. The carrier will scan it as soon as they receive it.`,
  transit: (o) => `Your order ${o} is on its way to you.`,
  out_for_delivery: (o) => `Your order ${o} is out for delivery and should reach you today.`,
  delivered: (o) => `Your order ${o} has been delivered. If you cannot find it, please let us know and we will look into it right away.`,
  exception: (o) => `We are checking on an update to your order ${o} with the carrier and will come back to you shortly with the details.`,
}
function detailLines(s, stage) {
  const lines = []
  lines.push(`Tracking ID: ${s.tracking_number}${s.carrier ? ` (${s.carrier})` : ''}`)
  const where = [s.last_scan_city, s.last_scan_state].filter(Boolean).join(', ')
  if (stage === 'transit' || stage === 'out_for_delivery') {
    if (where) lines.push(`Last scan: ${where}`)
    if (s.eta) lines.push(`Estimated delivery: ${fmtDay(s.eta)}`)
  }
  if (stage === 'delivered' && s.delivered_on) lines.push(`Delivered on: ${fmtDay(s.delivered_on)}`)
  const url = trackingUrl(s.carrier, s.tracking_number)
  if (url) lines.push(`Track it live: ${url}`)
  return lines
}
/** @param others other in-flight parcels of the same customer (mentioned, not detailed) */
export function buildText({ name, shipments, others = [], intro }) {
  const hi = firstName(name) ? `Hello ${firstName(name)},` : 'Hello,'
  const blocks = shipments.map((s) => {
    const st = stageOf(s) || 'transit'
    return [STAGE_LINE[st](s.order_number), ...detailLines(s, st)].join('\n')
  })
  const tail = others.length
    ? `\nYou also have ${others.length} other order${others.length > 1 ? 's' : ''} in progress (${others.map((s) => s.order_number).join(', ')}). Reply with an order number and we will share that one too.`
    : ''
  return [hi, intro, blocks.join('\n\n')].filter(Boolean).join('\n\n') + tail + '\n\nThank you for choosing Decoinks.'
}

// ------------------------------------------------------------- intent + order
// Strong = unmistakably a status question (English, Roman Urdu, Urdu script).
const STRONG = new RegExp([
  String.raw`\btrack(ing)?\b`, String.raw`\bwhere('?s| is| are)? (is )?(my|the|our) (order|package|parcel|shipment|stuff|items?|hoodies?|shirts?|transfers?)`,
  String.raw`\border status\b`,
  String.raw`\b(order|ord)\s*(no\.?|number|#)?\s*#?\s*\d{3,4}\b.{0,25}\b(status|update|where|track|shipped|arrive|deliver|eta)`,
  String.raw`\b(status|update|where|track|eta).{0,25}\b(order|ord)\s*(no\.?|number|#)?\s*#?\s*\d{3,4}\b`, String.raw`\bstatus (of|on|for) (my |the )?(order|package|parcel|shipment)`,
  String.raw`\b(has|have|did) (my|the|it|they|you).{0,25}(shipped|arrived|been (sent|delivered|shipped))`,
  String.raw`\bwhen (will|does|is|should|can).{0,30}(arrive|deliver|ship|come|get here|reach|be here)`,
  String.raw`\b(not|haven'?t|hasn'?t|never) (yet )?(received|got|arrived|delivered)`, String.raw`\bdelivery (date|status|update|time)\b`, String.raw`\bstill (not|haven'?t|no)\b.{0,25}\b(here|received|arrived|got|gotten|delivered)`,
  String.raw`\b(any )?update on (my |the )?(order|package|parcel|shipment)`, String.raw`\bshipping (status|update)\b`,
  String.raw`\border (kahan|kidhar|ka status|kab)`, String.raw`\bparcel (kahan|kidhar|kab)`, String.raw`\bkahan (hai|tak|pohn?ch|pahunch)`,
  String.raw`\bkidhar (hai|pohn?ch)`, String.raw`\bkab (tak )?(aa?y[ei]? ?g[ai]|aa?e?g[ai]|milega|milegi|pohn?ch|pahunch|deliver|ship|mil jaye)`,
  String.raw`\b(ship|bhej|dispatch) (hua|ho gaya|kar diya|kiya)`, String.raw`\bdelivery kab`,
  'ٹریکنگ', 'آرڈر کہاں', 'کہاں ہے', 'کب تک',
].join('|'), 'i')
// Weak = mentions the topic; a yes/no model call decides.
const WEAK = /\b(order|package|parcel|shipment|shipped|shipping|delivery|deliver(ed)?|arrive[ds]?|dispatch(ed)?|courier|ups|usps|fedex|dhl)\b/i
const TRACKISH = /\b(1Z[0-9A-Z]{16}|9[2345]\d{18,24}|\d{12,15}|ORD[-\s]?\d{4}[-\s]?\d{3,4})\b/i

let llmCalls = 0
const llmCache = new Map()
/** One tiny yes/no call. Claude Haiku via ANTHROPIC_API_KEY only (no OpenAI).
 *  No key → false: regexes still handle clear cases, humans see the rest. */
async function llmIsTrackingAsk(text) {
  const key = text.slice(0, 300)
  if (llmCache.has(key)) return llmCache.get(key)
  const sys = 'You triage messages from print-shop customers. Reply with exactly YES if the message asks where an existing order/package is, its shipping/tracking/delivery status or when it will arrive. Otherwise reply NO.'
  let out = null
  try {
    if (process.env.ANTHROPIC_API_KEY) {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: process.env.SHIPBOT_MODEL || 'claude-haiku-5-5', max_tokens: 3, system: sys, messages: [{ role: 'user', content: key }] }),
      })
      const j = await r.json(); if (!r.ok) throw new Error(`anthropic ${r.status}: ${j?.error?.message || ''}`)
      out = j?.content?.[0]?.text
    }
  } catch (e) { log('llm failed (regex still works):', e.message); return false }   // not cached: retry when credits return
  llmCalls++
  const yes = /^\s*yes/i.test(String(out || ''))
  if (llmCache.size > 500) llmCache.clear()
  llmCache.set(key, yes)
  return yes
}
export async function isTrackingAsk(text) {
  const t = String(text || '').trim()
  if (t.length < 3) return false
  if (STRONG.test(t) || TRACKISH.test(t)) return true
  if (WEAK.test(t) && t.length < 400) return llmIsTrackingAsk(t)
  return false
}

/** Which parcel(s) is the customer asking about? */
export function pickShipments(text, cands) {
  const t = String(text || '')
  // 1. an order number ("ORD-2026-0271", "order 271", "#0271") or a tracking number
  const suffixes = new Set()
  for (const m of t.matchAll(/\bord[-\s]?(?:\d{4}[-\s]?)?(\d{3,4})\b/gi)) suffixes.add(m[1].padStart(4, '0'))
  for (const m of t.matchAll(/(?:order|ord)\s*(?:no\.?|number|#)?\s*#?\s*(\d{3,4})\b/gi)) suffixes.add(m[1].padStart(4, '0'))
  for (const m of t.matchAll(/#\s*(\d{3,4})\b/g)) suffixes.add(m[1].padStart(4, '0'))
  const tokens = new Set((t.match(/[A-Za-z0-9]{10,34}/g) || []).map(norm))
  const byId = cands.filter((s) =>
    tokens.has(norm(s.tracking_number)) ||
    [...suffixes].some((x) => String(s.order_number || '').endsWith(`-${x}`) || String(s.order_number || '').endsWith(x)))
  if (byId.length) return { picked: byId.slice(0, 3), others: [], by: 'id' }
  if (suffixes.size || tokens.size && [...tokens].some((x) => /\d{8,}/.test(x))) {
    // They named a number that is not among this customer's parcels — never guess.
    return { picked: [], others: [], by: 'unknown_id' }
  }
  // 2. a product word narrows the live parcels
  const live = cands.filter(inFlight)
  const kind = /gang\s?-?sheet/i.test(t) ? 'gangsheet' : /\b(dtf|transfers?)\b/i.test(t) ? 'dtf'
    : /\b(hood|sweat|t-?shirts?|tees?|shirts?|jersey|polo|apparel|caps?|hats?)/i.test(t) ? 'apparel' : null
  const narrowed = kind ? (live.length ? live : cands).filter((s) => s.order_type === kind) : []
  const pool = narrowed.length ? narrowed : live
  // 3. latest parcel in flight; none in flight → the latest parcel at all (recent)
  if (pool.length) return { picked: [pool[0]], others: narrowed.length ? [] : live.slice(1, 4), by: narrowed.length ? 'product' : 'latest' }
  return { picked: cands.slice(0, 1), others: [], by: 'latest_done' }
}

// ----------------------------------------------------------- conversation maps
async function convByLegacy(legacyId) {
  return (await q(
    `SELECT c.conversation_id, c.legacy_id, c.channel, c.agent_id, c.customer_id,
            (SELECT full_name FROM app.customers k WHERE k.customer_id = c.customer_id) AS name
       FROM app.conversations c WHERE c.legacy_id = $1 OR c.conversation_id::text = $1 LIMIT 1`, [String(legacyId)])).rows[0] || null
}
/** The chat a Printshop customer talks to us on (most recently active). */
async function convForCustomer(psCustomerId) {
  return (await q(
    `SELECT c.conversation_id, c.legacy_id, c.channel, c.agent_id,
            (SELECT full_name FROM app.customers k WHERE k.customer_id = c.customer_id) AS name,
            COALESCE(ch.enabled, false) AS enabled
       FROM app.conversations c LEFT JOIN app.shipbot_chat ch ON ch.conversation_id = c.conversation_id
      WHERE (split_part(c.legacy_id, ':', 2) <> '' AND EXISTS (
               SELECT 1 FROM public.customers pc WHERE pc.id = $1
                  AND (pc.facebook_id = split_part(c.legacy_id, ':', 2) OR pc.instagram_id = split_part(c.legacy_id, ':', 2))))
         OR EXISTS (SELECT 1 FROM app.leads l
                     WHERE (l.conversation_id = c.conversation_id OR l.conversation_primary_id = c.conversation_id)
                       AND l.extra->>'printshop_customer_id' = $1::text)
      ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1`, [psCustomerId])).rows[0] || null
}

// -------------------------------------------------------------------- sending
let botToken = null
async function botLogin() {
  const r = await fetch(`${BACKEND}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: BOT_EMAIL, password: BOT_PASSWORD }),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok || !j.token) throw new Error(`bot login failed (${r.status}): ${j.error || ''}`)
  botToken = j.token
  return botToken
}
export const botReady = () => Boolean(BOT_EMAIL && BOT_PASSWORD) || DRY

/** Send one text into a chat through the CRM backend's own transport (Chatwoot/Meta). */
async function sendToChat(legacyId, text, bearer) {
  if (DRY) { log(`DRY send to ${legacyId}:\n${text}`); return { dry: true } }
  const go = async (token) => fetch(`${BACKEND}/api/meta/send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ conversationId: legacyId, text, clientTs: Date.now(), clientId: `shipbot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` }),
  })
  let token = bearer || botToken || await botLogin()
  let r = await go(token)
  if (r.status === 401 && !bearer) { token = await botLogin(); r = await go(token) }
  const j = await r.json().catch(() => ({}))
  if (!r.ok) { const e = new Error(j.hint || j.error || `send failed (${r.status})`); e.status = r.status; throw e }
  return j
}

// ---------------------------------------------------------------- notifications
/** Bell notice in Printshop (and, through the same table, the CRM bell). */
async function notifyHumans(conv, { type, title, body, key }) {
  try {
    let emails = []
    if (conv.agent_id) {
      const a = await q(`SELECT lower(email) e FROM app.agents WHERE agent_id = $1`, [conv.agent_id])
      emails = a.rows.map((r) => r.e)
    }
    const link = `/shipments?crm=${encodeURIComponent(conv.legacy_id)}`
    await q(
      `INSERT INTO public.notifications (user_id, type, title, body, link, dedupe_key)
       SELECT u.id, $1, $2, $3, $4, $5 FROM public.users u
        WHERE u.is_active AND (CASE WHEN cardinality($6::text[]) > 0 THEN lower(u.email) = ANY($6::text[])
                                    ELSE u.role IN ('Admin','Manager','Sales') END)
       ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
      [type, title, body, link, key, emails])
  } catch (e) { log('notify failed:', e.message) }
}

// ---------------------------------------------------------------- event engine
async function chatEnabled(conversationId) {
  return (await q(`SELECT enabled FROM app.shipbot_chat WHERE conversation_id = $1`, [conversationId])).rows[0]?.enabled === true
}

/**
 * Deliver one prepared message the way the chat's switch says to.
 * @returns the stored event row
 */
async function dispatch(conv, ev) {
  const { kind, statusKey, shipment, text, msgId, note, forceHuman } = ev
  const auto = !forceHuman && conv.enabled && botReady()
  const base = [conv.conversation_id, shipment?.id || null, shipment?.tracking_number || null, shipment?.order_number || null,
    kind, statusKey || null, msgId || null, text]
  // A newer status makes an older, still-unsent draft for the same parcel wrong.
  if (shipment?.id) {
    await q(`UPDATE app.shipbot_events SET state='superseded' WHERE conversation_id=$1 AND shipment_id=$2 AND state='pending'`,
      [conv.conversation_id, shipment.id])
  }
  const ins = await q(
    `INSERT INTO app.shipbot_events (conversation_id, shipment_id, tracking_number, order_number, kind, status_key, msg_id, text, state, mode, note)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',$9,$10)
     ON CONFLICT DO NOTHING RETURNING id`, [...base, auto ? 'auto' : 'human', note || null])
  const id = ins.rows[0]?.id
  if (!id) return null                                  // this exact event already exists
  if (auto) {
    try {
      await sendToChat(conv.legacy_id, text)
      await q(`UPDATE app.shipbot_events SET state='sent', sent_at=now(), sent_by=$2 WHERE id=$1`, [id, DRY ? 'shipbot(dry)' : 'shipbot'])
      log(`sent #${id} → ${conv.legacy_id} [${kind}/${statusKey}]`)
      return id
    } catch (e) {
      // Most often Meta's 24-hour window: a proactive update to a customer who has not written for a day.
      await q(`UPDATE app.shipbot_events SET mode='human', note=$2 WHERE id=$1`, [id, `Auto-send failed: ${e.message}`])
      await notifyHumans(conv, { type: 'shipbot_failed', key: `shipbot:${id}`,
        title: `Couldn't auto-send tracking update — ${conv.name || conv.legacy_id}`,
        body: `${e.message} — the message is waiting as a draft in the chat.` })
      return id
    }
  }
  const why = kind === 'reply' ? 'Customer asked about their order — reply ready'
    : statusKey === 'exception' ? 'Carrier problem — please review before telling the customer' : 'Shipping update ready to send'
  await notifyHumans(conv, { type: 'shipbot_draft', key: `shipbot:${id}`,
    title: `${why} — ${conv.name || conv.legacy_id}`,
    body: [shipment?.order_number, shipment?.tracking_number, conv.enabled ? '' : 'Auto-tracking is OFF for this chat'].filter(Boolean).join(' · ') })
  log(`draft #${id} for ${conv.legacy_id} [${kind}/${statusKey}]`)
  return id
}

// ----------------------------------------------------------- 1. customer asks
const seenMsgs = new Set()
async function handleInbound(m) {
  if (seenMsgs.has(m.message_id)) return
  seenMsgs.add(m.message_id); if (seenMsgs.size > 2000) seenMsgs.clear()
  const text = String(m.body || '').trim()
  if (!text || !(await isTrackingAsk(text))) return
  const conv = await convByLegacy(m.legacy_id)
  if (!conv) return
  conv.enabled = await chatEnabled(conv.conversation_id)
  const link = await readLink(conv.legacy_id).catch(() => null)
  if (!link?.customer_id) return                        // not a Printshop customer yet — a human handles it
  const cands = await shipmentsOfCustomer(link.customer_id)
  if (!cands.length) return
  const { picked, others, by } = pickShipments(text, cands)
  let out
  if (!picked.length) {
    // A number was named that is not this customer's — ask, never guess, never auto-send.
    out = { text: `Hello${firstName(conv.name) ? ' ' + firstName(conv.name) : ''},\n\nWe could not find that number under your account. Could you please confirm your order number or the tracking ID you have?\n\nThank you for choosing Decoinks.`,
      statusKey: 'ask_order', forceHuman: true, shipment: null }
  } else {
    out = { text: buildText({ name: conv.name, shipments: picked, others }), statusKey: stageOf(picked[0]) || 'transit', shipment: picked[0],
      forceHuman: picked.some((s) => stageOf(s) === 'exception') }
  }
  // Someone already answered in the meantime? Then stay out of it.
  const answered = await q(`SELECT 1 FROM app.messages WHERE conversation_id=$1 AND direction='out' AND created_at > $2 LIMIT 1`,
    [conv.conversation_id, m.created_at])
  if (answered.rows.length) return
  const recent = await q(`SELECT 1 FROM app.shipbot_events WHERE conversation_id=$1 AND kind='reply' AND state='sent' AND sent_at > now() - make_interval(secs => $2) LIMIT 1`,
    [conv.conversation_id, REPLY_COOLDOWN_S])
  if (recent.rows.length) return
  await dispatch(conv, { kind: 'reply', msgId: m.message_id, note: `Customer: “${text.slice(0, 140)}” (matched by ${by})`, ...out })
}

async function pollInbound() {
  const wm = await kvGet('inbound_wm')
  const r = await q(
    `SELECT m.message_id, m.body, m.created_at, c.legacy_id
       FROM app.messages m JOIN app.conversations c USING (conversation_id)
      WHERE m.direction = 'in' AND m.created_at > $1::timestamptz - interval '1 minute'
        AND COALESCE(m.sent_at, m.created_at) > now() - make_interval(mins => $2)
        AND c.legacy_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM app.shipbot_events e WHERE e.msg_id = m.message_id)
      ORDER BY m.created_at LIMIT 50`, [wm, FRESH_MSG_MIN])
  let max = wm
  for (const m of r.rows) {
    try { await handleInbound(m) } catch (e) { log('inbound failed:', e.message) }
    if (!max || new Date(m.created_at) > new Date(max)) max = new Date(m.created_at).toISOString()
  }
  if (max !== wm) await kvSet('inbound_wm', max)
}

// ------------------------------------------------------ 2. the carrier moved
async function pollShipments() {
  const startedAt = await kvGet('started_at')
  const rows = (await q(
    `SELECT ${SHIP_COLS} ${SHIP_FROM}
        AND COALESCE(s.ship_date::timestamptz, s.created_at) > now() - interval '45 days'
      ORDER BY s.created_at DESC LIMIT 400`)).rows
  const doneOrders = new Set(rows.filter((s) => stageOf(s) === 'delivered').map((s) => s.order_number))
  const state = new Map((await q(`SELECT shipment_id, status_key FROM app.shipbot_shipment_state`)).rows.map((r) => [r.shipment_id, r.status_key]))
  for (const s of rows) {
    const stage = stageOf(s)
    if (!stage) continue
    if (stage === 'label' && doneOrders.has(s.order_number)) { await remember(s.id, stage); continue }   // stale label
    const prev = state.get(s.id)
    if (prev === stage) continue
    const isNew = prev === undefined
    const brandNew = isNew && new Date(s.created_at) > new Date(startedAt)
    // A parcel the bot meets for the first time that already existed when it was
    // switched on is only remembered — turning the bot on never replays history.
    if (isNew && !brandNew) { await remember(s.id, stage); continue }
    try {
      const conv = await convForCustomer(s.ps_customer)
      if (conv) {
        const others = []
        await dispatch(conv, {
          kind: 'status', statusKey: stage, shipment: s, forceHuman: stage === 'exception',
          text: buildText({ name: conv.name, shipments: [s], others }),
          note: stage === 'exception' ? `Carrier says: ${[s.tracking_status, s.substatus, s.status_details].filter(Boolean).join(' — ')}` : null,
        })
      }
      await remember(s.id, stage)
    } catch (e) { log(`shipment ${s.shipment_number} failed:`, e.message) }   // not remembered → retried next minute
  }
}
const remember = (id, stage) => q(
  `INSERT INTO app.shipbot_shipment_state (shipment_id, status_key) VALUES ($1,$2)
   ON CONFLICT (shipment_id) DO UPDATE SET status_key = EXCLUDED.status_key, seen_at = now()`, [id, stage])

// ------------------------------------------- Output Vault: Send Now + Edit Timer
// (owner, 4 Dec 2026) Shipments tab. Send Now works on any parcel with a tracking
// number, drafted or not: the message is the same template the bot uses, built
// from the parcel's status right now. Edit Timer sends that message by itself at
// the time set — built fresh at that moment, sent with the bot's login (the chat
// shows the bot), recorded as a normal 'status' event so the row turns Sent.
// Timers live in app.shipbot_kv as `timer:<shipment uuid>` = JSON — no new table.
const TIMER_TICK_MS = 30000
const TIMER_KEEP_DAYS = 14
const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''))
async function shipmentById(id) {
  return (await q(`SELECT ${SHIP_COLS} ${SHIP_FROM} AND s.id = $1`, [id])).rows[0] || null
}
/** The chat for a parcel: the one the Output Vault row names, else the customer's latest chat. */
async function convForShipment(s, legacy) {
  const c = legacy ? await convByLegacy(legacy) : null
  if (c) return c
  return s?.ps_customer ? convForCustomer(s.ps_customer) : null
}
async function messageFor(s, conv) {
  const pending = (await q(`SELECT id, text FROM app.shipbot_events WHERE shipment_id=$1 AND conversation_id=$2 AND state='pending'
                             ORDER BY created_at DESC LIMIT 1`, [s.id, conv.conversation_id])).rows[0]
  return pending ? { draftId: pending.id, text: pending.text } : { draftId: null, text: buildText({ name: conv.name, shipments: [s] }) }
}
/** Record a sent update; the same parcel + status sent again just updates its row. */
async function recordSent(conv, s, text, by, mode) {
  const stage = stageOf(s) || 'transit'
  await q(`UPDATE app.shipbot_events SET state='superseded' WHERE conversation_id=$1 AND shipment_id=$2 AND state='pending' AND status_key IS DISTINCT FROM $3`,
    [conv.conversation_id, s.id, stage])
  await q(`INSERT INTO app.shipbot_events (conversation_id, shipment_id, tracking_number, order_number, kind, status_key, text, state, mode, sent_by, sent_at)
           VALUES ($1,$2,$3,$4,'status',$5,$6,'sent',$7,$8,now())
           ON CONFLICT (conversation_id, shipment_id, status_key) WHERE kind = 'status'
           DO UPDATE SET text=EXCLUDED.text, state='sent', mode=EXCLUDED.mode, sent_by=EXCLUDED.sent_by, sent_at=now()`,
    [conv.conversation_id, s.id, s.tracking_number, s.order_number, stage, text, mode, by])
  await remember(s.id, stage)   // the minute poll must not announce this same status again
}
const timerGet = async (sid) => { try { return JSON.parse(await kvGet(`timer:${sid}`)) } catch { return null } }
const timerSet = (sid, t) => kvSet(`timer:${sid}`, JSON.stringify(t))
async function allTimers() {
  const out = {}
  for (const r of (await q(`SELECT key, value FROM app.shipbot_kv WHERE key LIKE 'timer:%'`)).rows) {
    try { out[r.key.slice(6)] = JSON.parse(r.value) } catch { /* skip a broken row */ }
  }
  return out
}
async function sendDueTimers() {
  const now = Date.now()
  for (const [sid, t] of Object.entries(await allTimers())) {
    if (t.status !== 'pending') {
      if (Date.parse(t.sent_at || t.send_at) < now - TIMER_KEEP_DAYS * 86400e3) await q(`DELETE FROM app.shipbot_kv WHERE key=$1`, [`timer:${sid}`])
      continue
    }
    if (Date.parse(t.send_at) > now) continue
    await timerSet(sid, { ...t, status: 'sending' })
    let patch
    try {
      const s = await shipmentById(sid)
      if (!s) throw new Error('This parcel has no tracking number any more')
      const conv = await convForShipment(s, t.conv)
      if (!conv) throw new Error('No chat linked to this customer')
      // Someone sent this parcel's update by hand after the timer was set → never twice.
      const done = (await q(`SELECT 1 FROM app.shipbot_events WHERE shipment_id=$1 AND state='sent' AND sent_at > $2 LIMIT 1`,
        [s.id, t.set_at || t.send_at])).rows[0]
      if (done) { await timerSet(sid, { ...t, status: 'cancelled', sent_at: new Date().toISOString(), error: 'Already sent by hand' }); continue }
      const { text } = await messageFor(s, conv)
      await sendToChat(conv.legacy_id, text)
      await recordSent(conv, s, text, `timer · ${t.by || 'agent'}`, 'auto')
      patch = { status: 'sent', sent_at: new Date().toISOString(), error: null }
      log(`timer sent → ${conv.legacy_id} [${s.shipment_number}]`)
    } catch (e) {
      patch = { status: 'failed', error: String(e.message || e).slice(0, 300), sent_at: new Date().toISOString() }
      log(`timer ${sid} failed:`, e.message)
    }
    await timerSet(sid, { ...t, ...patch })
  }
}
// A 'sending' left by a restart goes back to pending (a send that did go out is
// already a 'sent' event, so it is only resent if it really failed).
async function recoverTimers() {
  for (const [sid, t] of Object.entries(await allTimers())) if (t.status === 'sending') await timerSet(sid, { ...t, status: 'pending' })
}

// ---------------------------------------------------------------------- worker
let busyIn = false, busySh = false, busyT = false
export async function startShipbotWorker() {
  if (DISABLED) { log('worker disabled (SHIPBOT_DISABLE=1)'); return }
  try {
    if (!(await kvGet('started_at'))) await kvSet('started_at', new Date().toISOString())
    if (!(await kvGet('inbound_wm'))) await kvSet('inbound_wm', new Date().toISOString())
  } catch (e) { log('cannot start — run server/shipbot.sql first:', e.message); return }
  setInterval(async () => { if (busyIn) return; busyIn = true; try { await pollInbound() } catch (e) { log('pollInbound:', e.message) } finally { busyIn = false } }, POLL_INBOUND_MS)
  setInterval(async () => { if (busySh) return; busySh = true; try { await pollShipments() } catch (e) { log('pollShipments:', e.message) } finally { busySh = false } }, POLL_SHIPMENTS_MS)
  setInterval(async () => { if (busyT) return; busyT = true; try { await sendDueTimers() } catch (e) { log('timers:', e.message) } finally { busyT = false } }, TIMER_TICK_MS)
  setTimeout(() => { recoverTimers().catch((e) => log('timers recover:', e.message)) }, 20e3)
  log(`worker on — bot login ${botReady() ? (DRY ? 'DRY-RUN' : 'configured') : 'NOT configured (everything stays a draft)'}, llm ${process.env.ANTHROPIC_API_KEY ? 'claude-haiku' : 'none (regex only)'}`)
}

// ---------------------------------------------------------------------- routes
export function shipbotRoutes({ authRequired }) {
  const router = Router()
  const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => res.status(e.status || 500).json({ error: e.message }))

  router.get('/status', authRequired, wrap(async (_req, res) => {
    res.json({ worker: !DISABLED, botReady: botReady(), dry: DRY, llm: process.env.ANTHROPIC_API_KEY ? 'claude' : 'none', llmCalls })
  }))

  router.get('/chat/:cid', authRequired, wrap(async (req, res) => {
    const conv = await convByLegacy(req.params.cid)
    if (!conv) return res.json({ enabled: false, pending: [], botReady: botReady() })
    const enabled = await chatEnabled(conv.conversation_id)
    const pending = (await q(
      `SELECT id, kind, status_key, order_number, tracking_number, text, mode, note, created_at
         FROM app.shipbot_events WHERE conversation_id=$1 AND state='pending' ORDER BY created_at DESC LIMIT 5`, [conv.conversation_id])).rows
    res.json({ enabled, pending, botReady: botReady() })
  }))

  router.post('/chat/:cid/toggle', authRequired, wrap(async (req, res) => {
    const conv = await convByLegacy(req.params.cid)
    if (!conv) return res.status(404).json({ error: 'Conversation not found' })
    const enabled = req.body?.enabled === true
    await q(`INSERT INTO app.shipbot_chat (conversation_id, enabled, updated_by) VALUES ($1,$2,$3)
             ON CONFLICT (conversation_id) DO UPDATE SET enabled=EXCLUDED.enabled, updated_by=EXCLUDED.updated_by, updated_at=now()`,
      [conv.conversation_id, enabled, req.user?.email || null])
    log(`${enabled ? 'ON ' : 'OFF'} ${conv.legacy_id} by ${req.user?.email}`)
    res.json({ enabled, botReady: botReady() })
  }))

  // A person sends a draft — under their own login, so the chat shows who did.
  router.post('/events/:id/send', authRequired, wrap(async (req, res) => {
    const ev = (await q(`SELECT e.*, c.legacy_id FROM app.shipbot_events e JOIN app.conversations c USING (conversation_id)
                          WHERE e.id = $1 AND e.state = 'pending'`, [req.params.id])).rows[0]
    if (!ev) return res.status(404).json({ error: 'Nothing to send — it was already sent or dismissed.' })
    const text = String(req.body?.text || ev.text).trim()
    if (!text) return res.status(400).json({ error: 'Message is empty' })
    const bearer = (req.headers.authorization || '').replace(/^Bearer /, '')
    await sendToChat(ev.legacy_id, text, bearer)
    await q(`UPDATE app.shipbot_events SET state='sent', sent_at=now(), sent_by=$2, text=$3 WHERE id=$1`, [ev.id, req.user?.email || 'agent', text])
    res.json({ ok: true })
  }))

  // ── Output Vault Shipments: preview / send now / timers (see the section above) ──
  const shipOr404 = async (req) => {
    if (!isUuid(req.params.sid)) throw Object.assign(new Error('Unknown shipment'), { status: 400 })
    const s = await shipmentById(req.params.sid)
    if (!s) throw Object.assign(new Error('This parcel has no tracking number yet, so there is nothing to tell the customer'), { status: 409 })
    const conv = await convForShipment(s, req.query.conv || req.body?.conv)
    if (!conv) throw Object.assign(new Error('No chat is linked to this customer'), { status: 409 })
    return { s, conv }
  }
  router.get('/shipments/:sid/preview', authRequired, wrap(async (req, res) => {
    const { s, conv } = await shipOr404(req)
    const m = await messageFor(s, conv)
    res.json({ text: m.text, draft_id: m.draftId, stage: stageOf(s), chat: conv.legacy_id })
  }))
  router.post('/shipments/:sid/send', authRequired, wrap(async (req, res) => {
    const { s, conv } = await shipOr404(req)
    const text = String(req.body?.text || (await messageFor(s, conv)).text).trim()
    if (!text) return res.status(400).json({ error: 'Message is empty' })
    const bearer = (req.headers.authorization || '').replace(/^Bearer /, '')
    await sendToChat(conv.legacy_id, text, bearer)
    await recordSent(conv, s, text, req.user?.email || 'agent', 'human')
    const t = await timerGet(s.id)
    if (t?.status === 'pending') await timerSet(s.id, { ...t, status: 'cancelled', sent_at: new Date().toISOString(), error: 'Sent by hand before the timer' })
    res.json({ ok: true })
  }))
  router.get('/timers', authRequired, wrap(async (_req, res) => { res.json({ timers: await allTimers() }) }))
  router.put('/shipments/:sid/timer', authRequired, wrap(async (req, res) => {
    const { s, conv } = await shipOr404(req)
    const at = Date.parse(req.body?.send_at)
    if (!Number.isFinite(at)) return res.status(400).json({ error: 'Pick a date and time' })
    if (at < Date.now() - 60e3) return res.status(400).json({ error: 'That time has already passed' })
    if (at > Date.now() + 30 * 86400e3) return res.status(400).json({ error: 'A timer can be at most 30 days ahead' })
    const t = { send_at: new Date(at).toISOString(), conv: conv.legacy_id, by: req.user?.email || null, status: 'pending', set_at: new Date().toISOString() }
    await timerSet(s.id, t)
    res.json(t)
  }))
  router.delete('/shipments/:sid/timer', authRequired, wrap(async (req, res) => {
    if (!isUuid(req.params.sid)) return res.status(400).json({ error: 'Unknown shipment' })
    const t = await timerGet(req.params.sid)
    if (t?.status === 'sending') return res.status(409).json({ error: 'This update is being sent right now' })
    if (t) await q(`DELETE FROM app.shipbot_kv WHERE key=$1`, [`timer:${req.params.sid}`])
    res.json({ ok: true })
  }))

  router.post('/events/:id/dismiss', authRequired, wrap(async (req, res) => {
    await q(`UPDATE app.shipbot_events SET state='dismissed', sent_by=$2 WHERE id=$1 AND state='pending'`, [req.params.id, req.user?.email || null])
    res.json({ ok: true })
  }))

  return router
}

// Test hooks (underscore = not part of the API).
export { handleInbound as _handleInbound, pollShipments as _pollShipments, convByLegacy as _convByLegacy, convForCustomer as _convForCustomer, shipmentsOfCustomer as _shipmentsOfCustomer }
