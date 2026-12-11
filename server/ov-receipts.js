// Output Vault → Payments: raseed ka chat se rishta, Send Later aur Auto-send (owner, 21 Nov 2026).
//
// 1) Chat ka rishta. PrintShop customer ke paas aksar Facebook/Instagram id nahi hoti (Stripe link se
//    pay karne wale — 30 din me 61 me se 33), is liye un ki raseed kisi chat se nahi judti thi aur
//    customer ke Output Vault me nazar nahi aati thi. Magar pay link KHUD chat me bheja gaya tha:
//    message me https://payments.decoinks.com/pay/<token> hota hai, aur PrintShop payment_links me us
//    token ka sha256 (token_hash) rakhta hai. Dono milao → payment kis chat ki hai, bina andaze ke.
//    paymentChatMap() → Map(payment_id → CRM chat id "fb:…"/"ig:…"), 30 s cache.
//
// 2) Send Later / Auto-send. Raseed wahi TEXT hai jo "Send Now" bhejta hai, aur bhejti bhi usi route se
//    hai (POST /api/meta/send, us agent ke naam se jis ne schedule kiya / auto chalu kiya) — chat ka
//    composer, Chatwoot/Meta ka chunav, message save, sab wahi. Koi nayi table nahi: CRM ki settings
//    table ki do keys —
//      ov_receipt_schedules  { [payment_id]: { payment_id, payment_no, conversation_id, send_at, mode,
//                                              status, text, by_id, by_name, created_at, sent_at, error } }
//      ov_receipt_auto       { enabled, delay_min, since, by_id, by_name }
//    status: pending → sending → sent | failed;  cancelled jab agent hata de.
//    Auto sirf un payments par jo `since` (chalu karne ka waqt) ke baad aayi hon, chat se judi hon, aur
//    jin ki raseed us chat me pehle na gayi ho. Bhejne se theek pehle bhi dobara dekha jata hai.
//
// registerOvReceipts(app, deps) — deps: authRequired, dbQuery, reqCan, canAccessConv, findById, getAll,
//   getSetting, setSetting, jwt, JWT_SECRET, port.
//
// Routes:
//   GET    /api/output-vault/receipts/schedule?ids=a,b   → { schedules: {id: entry}, auto }
//   PUT    /api/output-vault/receipts/schedule/:id        { send_at, text }  → entry
//   DELETE /api/output-vault/receipts/schedule/:id        → { ok }
//   GET    /api/output-vault/receipts/auto                → auto
//   PUT    /api/output-vault/receipts/auto                { enabled, delay_min } (sirf supervisors)

const SCHED_KEY = 'ov_receipt_schedules'
const AUTO_KEY = 'ov_receipt_auto'
const TICK_MS = 60e3
const KEEP_DAYS = 30

// ── payment → chat, through the pay link that was sent in that chat ──────────
let mapCache = { at: 0, map: null, p: null }
export async function paymentChatMap(dbQuery) {
  if (mapCache.map && Date.now() - mapCache.at < 30e3) return mapCache.map
  if (mapCache.p) return mapCache.p
  mapCache.p = (async () => {
    const reg = await dbQuery(`SELECT to_regclass('public.payment_links') IS NOT NULL AS ok`)
    const map = new Map()
    if (reg.rows[0]?.ok) {
      const { rows } = await dbQuery(`
        WITH pm AS (
          SELECT DISTINCT ON (h) h, conversation_id FROM (
            SELECT encode(sha256(convert_to(substring(m.body from 'payments\\.decoinks\\.com/pay/([A-Za-z0-9_~.-]+)'), 'UTF8')), 'hex') AS h,
                   m.conversation_id, m.created_at
              FROM app.messages m WHERE m.body LIKE '%payments.decoinks.com/pay/%') s
           WHERE h IS NOT NULL ORDER BY h, created_at DESC)
        SELECT pl.payment_id::text AS payment_id, c.legacy_id
          FROM public.payment_links pl
          JOIN pm ON pm.h = pl.token_hash
          JOIN app.conversations c ON c.conversation_id = pm.conversation_id
         WHERE pl.payment_id IS NOT NULL AND c.legacy_id IS NOT NULL`)
      for (const r of rows) map.set(String(r.payment_id), String(r.legacy_id))
    }
    mapCache = { at: Date.now(), map, p: null }
    return map
  })().catch((e) => { mapCache.p = null; throw e })
  return mapCache.p
}

// Same words as the browser's receiptText (OvPayments.jsx) — auto-send has no browser to build them.
const money = (n, cur = 'USD') => { const v = Number(n) || 0; return cur && cur !== 'USD' ? `${cur} ${v.toFixed(2)}` : `$${v.toFixed(2)}` }
const day = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—')
export function receiptText(p) {
  const first = String(p.customer || p.received_from || '').trim().split(/\s+/)[0]
  return [
    `Hi ${first || 'there'}, thank you for your payment!`,
    '',
    `Receipt: ${p.payment_no || '—'}`,
    `Amount paid: ${money(p.amount, p.currency)}`,
    p.method ? `Method: ${p.method}` : null,
    p.invoice_no ? `Invoice: ${p.invoice_no}` : null,
    p.paid_at ? `Date: ${day(p.paid_at)}` : null,
    '',
    'Decoinks',
  ].filter((l) => l !== null).join('\n')
}

export function registerOvReceipts(app, deps) {
  const { authRequired, dbQuery, reqCan, canAccessConv, findById, getAll, getSetting, setSetting, jwt, JWT_SECRET, port } = deps || {}
  if (!app || !authRequired || !dbQuery || !reqCan || !canAccessConv || !findById || !getAll || !getSetting || !setSetting || !jwt || !JWT_SECRET) {
    throw new Error('registerOvReceipts: missing deps')
  }
  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => res.status(e.status || 500).json({ error: e.message }))
  const fail = (status, message) => Object.assign(new Error(message), { status })
  const schedules = () => ({ ...(getSetting(SCHED_KEY) || {}) })
  const saveSchedules = (s) => setSetting(SCHED_KEY, s)
  const auto = () => ({ enabled: false, delay_min: 0, since: null, by_id: null, by_name: null, ...(getSetting(AUTO_KEY) || {}) })
  const nameOf = (id) => getAll('users').find((u) => String(u.id) === String(id))?.name || null
  const ID_RE = /^[\w-]{1,64}$/

  // One payment with what the receipt needs, plus the chat it belongs to.
  async function paymentFor(id) {
    const { rows: [p] } = await dbQuery(
      `SELECT p.id::text AS id, p.payment_number, p.amount, p.customer_name, p.received_from_name,
              p.payment_method, to_jsonb(p) ->> 'currency' AS currency,
              COALESCE(p.paid_at, p.payment_date, p.created_at) AS paid_at,
              i.invoice_number, cu.facebook_id, cu.instagram_id, cu.name AS ps_customer
         FROM public.payments p
         LEFT JOIN public.invoices i ON i.id = p.invoice_id
         LEFT JOIN public.customers cu ON cu.id = p.customer_id
        WHERE p.id::text = $1 AND p.merged_into_id IS NULL AND p.is_internal IS NOT TRUE`, [String(id)])
    if (!p) return null
    let conversation_id = null
    for (const cid of [p.facebook_id && `fb:${p.facebook_id}`, p.instagram_id && `ig:${p.instagram_id}`]) {
      if (cid && findById('conversations', cid)) { conversation_id = cid; break }
    }
    if (!conversation_id) {
      const viaLink = (await paymentChatMap(dbQuery).catch(() => new Map())).get(p.id)
      if (viaLink && findById('conversations', viaLink)) conversation_id = viaLink
    }
    return {
      id: p.id, payment_no: p.payment_number, amount: Number(p.amount) || 0, currency: p.currency || 'USD',
      customer: p.customer_name || p.ps_customer || null, received_from: p.received_from_name || null,
      method: p.payment_method || null, invoice_no: p.invoice_number || null, paid_at: p.paid_at, conversation_id,
    }
  }

  // Has this chat already got a message naming this payment number? (sent-marks rule, ov-docs.js)
  async function alreadySent(cid, ref) {
    if (!cid || !ref) return false
    const re = String(ref).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const { rows } = await dbQuery(
      `SELECT 1 FROM app.conversations c
         JOIN app.messages m ON m.conversation_id = c.conversation_id AND m.direction = 'out' AND strpos(m.body, $2) > 0
                            AND m.body ~ ('(^|[^A-Za-z0-9-])' || $3 || '([^A-Za-z0-9]|$)')
        WHERE c.legacy_id = $1 LIMIT 1`, [cid, ref, re])
    return rows.length > 0
  }

  // ── routes ──────────────────────────────────────────────────────────────
  app.get('/api/output-vault/receipts/schedule', authRequired, wrap(async (req, res) => {
    const ids = String(req.query.ids || '').split(',').map((s) => s.trim()).filter((s) => ID_RE.test(s)).slice(0, 600)
    const all = schedules()
    const out = {}
    for (const id of ids) {
      const s = all[id]
      if (s && canAccessConv(req, s.conversation_id)) out[id] = s
    }
    res.json({ schedules: out, auto: auto() })
  }))

  app.put('/api/output-vault/receipts/schedule/:id', authRequired, wrap(async (req, res) => {
    const id = String(req.params.id)
    if (!ID_RE.test(id)) throw fail(400, 'bad payment id')
    const p = await paymentFor(id)
    if (!p) throw fail(404, 'Payment not found')
    if (!p.conversation_id) throw fail(400, 'This payment is not linked to a chat, so the receipt has nowhere to go')
    if (!canAccessConv(req, p.conversation_id)) throw fail(403, 'This chat is not assigned to you')
    const at = Date.parse(String(req.body?.send_at || ''))
    if (!Number.isFinite(at)) throw fail(400, 'Pick a date and time')
    if (at < Date.now() - 60e3) throw fail(400, 'That time has already passed')
    if (at > Date.now() + 60 * 86400e3) throw fail(400, 'Pick a time within the next 60 days')
    const text = String(req.body?.text || '').trim() || receiptText(p)
    if (text.length > 2000) throw fail(400, 'The receipt text is too long')
    const all = schedules()
    const cur = all[id]
    if (cur && (cur.status === 'sending' || cur.status === 'sent')) throw fail(409, cur.status === 'sent' ? 'This receipt was already sent' : 'This receipt is being sent right now')
    all[id] = {
      payment_id: id, payment_no: p.payment_no, conversation_id: p.conversation_id, send_at: new Date(at).toISOString(),
      mode: 'scheduled', status: 'pending', text, by_id: req.user?.id ?? null, by_name: nameOf(req.user?.id) || req.user?.email || null,
      created_at: new Date().toISOString(), sent_at: null, error: null,
    }
    saveSchedules(all)
    res.json(all[id])
  }))

  app.delete('/api/output-vault/receipts/schedule/:id', authRequired, wrap(async (req, res) => {
    const id = String(req.params.id)
    const all = schedules()
    const s = all[id]
    if (!s) return res.json({ ok: true })
    if (!canAccessConv(req, s.conversation_id)) throw fail(403, 'This chat is not assigned to you')
    if (s.status === 'sending' || s.status === 'sent') throw fail(409, 'This receipt has already gone out')
    all[id] = { ...s, status: 'cancelled', error: null, cancelled_by: nameOf(req.user?.id) || req.user?.email || null, cancelled_at: new Date().toISOString() }
    saveSchedules(all)
    res.json({ ok: true })
  }))

  app.get('/api/output-vault/receipts/auto', authRequired, wrap(async (req, res) => { res.json(auto()) }))

  app.put('/api/output-vault/receipts/auto', authRequired, wrap(async (req, res) => {
    if (!reqCan(req, 'cap:view_all_chats')) throw fail(403, 'Only a supervisor can change auto-send')
    const enabled = Boolean(req.body?.enabled)
    const delay = Math.round(Number(req.body?.delay_min))
    if (!Number.isFinite(delay) || delay < 0 || delay > 24 * 60) throw fail(400, 'Delay must be 0 to 1440 minutes')
    const prev = auto()
    const next = {
      enabled, delay_min: delay,
      // Turning it on starts the clock now: old payments are never swept up.
      since: enabled ? (prev.enabled ? prev.since : new Date().toISOString()) : null,
      by_id: enabled ? (prev.enabled ? prev.by_id : req.user?.id ?? null) : null,
      by_name: enabled ? (prev.enabled ? prev.by_name : nameOf(req.user?.id) || req.user?.email || null) : null,
    }
    setSetting(AUTO_KEY, next)
    res.json(next)
  }))

  // ── the sender ──────────────────────────────────────────────────────────
  // Sends through the CRM's own chat route, as the agent who scheduled it, so the message is saved
  // and routed exactly like one typed in the composer.
  async function sendAs(userId, conversationId, text, ref) {
    const u = getAll('users').find((x) => String(x.id) === String(userId))
    if (!u) throw new Error('The agent who scheduled this no longer exists')
    const token = jwt.sign({ id: u.id, email: u.email, role: u.role }, JWT_SECRET, { expiresIn: '5m' })
    const ts = Date.now()
    const r = await fetch(`http://127.0.0.1:${port}/api/meta/send`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ conversationId, text, clientTs: ts, clientId: `ov-rct-${ref}-${ts}` }),
    })
    const body = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(body?.error || body?.message || `Send failed (${r.status})`)
  }

  async function queueAuto() {
    const a = auto()
    if (!a.enabled || !a.since || !a.by_id) return
    const { rows } = await dbQuery(
      `SELECT p.id::text AS id, COALESCE(p.paid_at, p.payment_date, p.created_at) AS paid_at
         FROM public.payments p
        WHERE p.merged_into_id IS NULL AND p.is_internal IS NOT TRUE
          AND COALESCE(p.paid_at, p.payment_date, p.created_at) >= GREATEST($1::timestamptz, now() - interval '2 days')
        ORDER BY 2 LIMIT 200`, [a.since])
    if (!rows.length) return
    const all = schedules()
    let changed = false
    for (const r of rows) {
      if (all[r.id]) continue                       // scheduled, sent or cancelled already: leave it
      const p = await paymentFor(r.id)
      if (!p?.conversation_id) continue
      if (await alreadySent(p.conversation_id, p.payment_no)) continue
      all[r.id] = {
        payment_id: r.id, payment_no: p.payment_no, conversation_id: p.conversation_id,
        send_at: new Date(Math.max(Date.now(), Date.parse(p.paid_at) + a.delay_min * 60e3)).toISOString(),
        mode: 'auto', status: 'pending', text: receiptText(p), by_id: a.by_id, by_name: a.by_name,
        created_at: new Date().toISOString(), sent_at: null, error: null,
      }
      changed = true
    }
    if (changed) saveSchedules(all)
  }

  async function sendDue() {
    const all = schedules()
    const due = Object.values(all).filter((s) => s.status === 'pending' && Date.parse(s.send_at) <= Date.now())
    for (const s of due) {
      const cur = schedules()
      if (cur[s.payment_id]?.status !== 'pending') continue
      cur[s.payment_id] = { ...cur[s.payment_id], status: 'sending' }
      saveSchedules(cur)
      let patch
      try {
        if (await alreadySent(s.conversation_id, s.payment_no)) patch = { status: 'sent', sent_at: new Date().toISOString(), error: 'Already in the chat — not sent twice' }
        else { await sendAs(s.by_id, s.conversation_id, s.text, s.payment_no); patch = { status: 'sent', sent_at: new Date().toISOString(), error: null } }
      } catch (e) {
        patch = { status: 'failed', error: String(e.message || e).slice(0, 300) }
      }
      const after = schedules()
      after[s.payment_id] = { ...after[s.payment_id], ...patch }
      saveSchedules(after)
    }
  }

  function prune() {
    const all = schedules()
    const cutoff = Date.now() - KEEP_DAYS * 86400e3
    let changed = false
    for (const [id, s] of Object.entries(all)) {
      if (s.status !== 'pending' && s.status !== 'sending' && Date.parse(s.sent_at || s.cancelled_at || s.send_at) < cutoff) { delete all[id]; changed = true }
    }
    if (changed) saveSchedules(all)
  }

  // A "sending" row left by a restart mid-send is checked against the chat and settled on the next tick.
  function recoverStuck() {
    const all = schedules()
    let changed = false
    for (const s of Object.values(all)) if (s.status === 'sending') { all[s.payment_id] = { ...s, status: 'pending' }; changed = true }
    if (changed) saveSchedules(all)
  }

  let busy = false
  const tick = async () => {
    if (busy || process.env.OV_RECEIPTS_WORKER === 'off') return
    busy = true
    try { await queueAuto(); await sendDue(); prune() } catch (e) { console.warn('[ov-receipts]', e.message) } finally { busy = false }
  }
  setTimeout(() => { recoverStuck(); tick() }, 20e3)
  setInterval(tick, TICK_MS)
}
