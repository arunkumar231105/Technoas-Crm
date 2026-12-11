// Output Vault — Payments aur Documents ki tafseel (owner ke mockups 83/84, 21 Nov 2026).
//
// Sirf PARHNA. Har query SELECT hai, values hamesha $1/$2 se jati hain. Bhejna yahan nahi hota:
//   • payment ki raseed  → browser wahi POST /api/meta/send chalata hai jo chat ka composer
//   • invoice/quote/SO   → browser wahi POST /api/meta/send-file chalata hai jo Printshop flow ka "Send to Chat"
// Timer / queue ka koi nizam nahi, is liye yahan us ka koi route bhi nahi.
//
// Pehra (list route jaisa): chat se judi row → canAccessConv (supervisor sab, agent sirf assigned,
// cold lead sirf fehrist wale). Chat se na judi row → sirf cap:view_all_chats wale.
//
// registerOvDocs(app, deps) — deps:
//   authRequired(req,res,next)   express middleware (index.js)
//   dbQuery(sql, params)         db.js `query` (pg) — PrintShop public.* aur app.* dono isi DB me
//   reqCan(req, key)             index.js
//   canAccessConv(req, cid)      index.js (cold lead + view_all + assignment)
//   findById(table, id)          db.js — 'conversations' ke liye
//
// Routes:
//   GET /api/output-vault/payment/:id                 → { payment, payment_link, conversation_id, channel }
//   GET /api/output-vault/document/:type/:id          → { doc, items, conversation_id, channel }   type = invoice|quote|order
//   GET /api/output-vault/sent-marks?c=<cid>&r=<ref>… → { marks: { "<cid>|<ref>": { at, agent } } }
//        (kya is chat me koi outgoing message is number ka zikr karta hai — raseed / document caption)

import { paymentChatMap } from './ov-receipts.js'
const TYPES = { invoice: 'Invoice', quote: 'Quote', order: 'Sales Order' }
const num = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v))
const pick = (o, keys) => { for (const k of keys) { const v = o?.[k]; if (v != null && v !== '') return v } return null }
// id ka muqabla: UUID ho to typed ($1::uuid — index istemal ho sake), warna text. Agar column uuid na
// nikle (operator/type error) to text muqable par wapas.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const idEq = (col, id) => (UUID_RE.test(String(id)) ? `${col} = $1::uuid` : `${col}::text = $1`)
async function byId(dbQuery, sqlOf, id, more = []) {
  const v = String(id)
  try { return await dbQuery(sqlOf((col) => idEq(col, v)), [v, ...more]) } catch (e) {
    if (!UUID_RE.test(v) || !['42883', '42804', '22P02'].includes(e?.code)) throw e
    return dbQuery(sqlOf((col) => `${col}::text = $1`), [v, ...more])
  }
}
// Postgres ARE ke liye ref ko escape karo (value hamesha parameter se jati hai).
const reEsc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function registerOvDocs(app, deps) {
  const { authRequired, dbQuery, reqCan, canAccessConv, findById } = deps || {}
  if (!app || !authRequired || !dbQuery || !reqCan || !canAccessConv || !findById) throw new Error('registerOvDocs: missing deps')

  // PrintShop customer → CRM chat, list route wale chatOf jaisa.
  const chatOf = (fb, ig) => {
    for (const id of [fb && `fb:${fb}`, ig && `ig:${ig}`]) {
      if (!id) continue
      const c = findById('conversations', id)
      if (c) return { conversation_id: c.id, channel: c.channel || (id.startsWith('ig:') ? 'Instagram' : 'Facebook') }
    }
    return { conversation_id: null, channel: null }
  }
  const allowed = (req, cid) => (cid ? canAccessConv(req, cid) : reqCan(req, 'cap:view_all_chats'))
  const deny = (res) => res.status(403).json({ error: 'This chat is not assigned to you' })
  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => res.status(500).json({ error: e.message }))

  // ── Payment ─────────────────────────────────────────────────────────────
  app.get('/api/output-vault/payment/:id', authRequired, wrap(async (req, res) => {
    const { rows: [p] } = await byId(dbQuery, (eq) =>
      `SELECT p.id, p.payment_number, p.amount, p.status, p.payment_method, p.paid_via, p.received_from_name,
              p.reference_no, p.transaction_id, p.customer_name, p.invoice_id, p.order_id,
              COALESCE(p.paid_at, p.payment_date, p.created_at) AS paid_at, p.created_at,
              to_jsonb(p) ->> 'stripe_payment_intent_id' AS stripe_intent, to_jsonb(p) ->> 'currency' AS currency,
              ru.name AS recorded_by,
              i.invoice_number, i.total AS invoice_total, i.status::text AS invoice_status,
              o.order_number, cu.name AS ps_customer, cu.facebook_id, cu.instagram_id
         FROM public.payments p
         LEFT JOIN public.users ru ON ru.id = p.recorded_by
         LEFT JOIN public.invoices i ON i.id = p.invoice_id
         LEFT JOIN public.orders o ON o.id = COALESCE(p.order_id, i.order_id)
         LEFT JOIN public.customers cu ON cu.id = p.customer_id
        WHERE ${eq('p.id')} AND p.merged_into_id IS NULL`, req.params.id)
    if (!p) return res.status(404).json({ error: 'Payment not found' })
    let link = chatOf(p.facebook_id, p.instagram_id)
    // FB/IG id na ho to wo chat jis me is payment ka pay link bheja gaya tha (ov-receipts.js).
    if (!link.conversation_id) {
      const cid = (await paymentChatMap(dbQuery).catch(() => new Map())).get(String(p.id))
      const c = cid && findById('conversations', cid)
      if (c) link = { conversation_id: c.id, channel: c.channel || (String(c.id).startsWith('ig:') ? 'Instagram' : 'Facebook') }
    }
    if (!allowed(req, link.conversation_id)) return deny(res)

    // Payment link: PrintShop ki payment_links table (agar maujood ho). Columns ka naam pakka nahi,
    // is liye to_jsonb se parhte hain — na mile to null, kabhi ghalat nahi.
    let payment_link = null
    try {
      const reg = await dbQuery(`SELECT to_regclass('public.payment_links') IS NOT NULL AS ok`)
      if (reg.rows[0]?.ok && (p.invoice_id || p.stripe_intent)) {
        const { rows: [l] } = await dbQuery(
          `SELECT j, u.name AS made_by FROM (
             SELECT to_jsonb(pl) AS j FROM public.payment_links pl
              WHERE ($1::text IS NOT NULL AND to_jsonb(pl) ->> 'invoice_id' = $1)
                 OR ($2::text IS NOT NULL AND to_jsonb(pl) ->> 'stripe_payment_intent_id' = $2)
           ) x LEFT JOIN public.users u ON u.id::text = x.j ->> 'created_by'
           ORDER BY (x.j ->> 'stripe_payment_intent_id' = $2) DESC NULLS LAST, x.j ->> 'created_at' DESC NULLS LAST LIMIT 1`,
          [p.invoice_id ? String(p.invoice_id) : null, p.stripe_intent || null])
        if (l) payment_link = { made_by: l.made_by || null, made_at: l.j?.created_at || null, amount: num(l.j?.amount), status: l.j?.status || null, platform: 'Stripe' }
      }
    } catch { payment_link = null }

    res.json({
      payment: {
        id: p.id, payment_no: p.payment_number, amount: num(p.amount) || 0, currency: p.currency || 'USD', status: p.status,
        method: p.payment_method || null, platform: p.paid_via || p.payment_method || (p.stripe_intent ? 'Stripe' : null),
        received_from: p.received_from_name || p.customer_name || p.ps_customer || null, customer: p.customer_name || p.ps_customer || null,
        reference_no: p.reference_no || p.transaction_id || null, paid_at: p.paid_at, recorded_by: p.recorded_by || null,
        invoice_id: p.invoice_id || null, invoice_no: p.invoice_number || null, invoice_total: num(p.invoice_total), invoice_status: p.invoice_status || null,
        order_no: p.order_number || null,
      },
      payment_link, ...link,
    })
  }))

  // ── Document (invoice / quote / sales order) ────────────────────────────
  app.get('/api/output-vault/document/:type/:id', authRequired, wrap(async (req, res) => {
    const type = String(req.params.type || '').toLowerCase()
    if (!TYPES[type]) return res.status(400).json({ error: 'type must be invoice, quote or order' })
    const id = String(req.params.id)
    const HEAD = (eq) => ({
      invoice: `SELECT to_jsonb(i) AS j, i.id, i.invoice_number AS number, i.status::text AS status, i.customer_id, i.total, i.created_at,
                       COALESCE(o1.order_number, o2.order_number) AS linked_order, q.quote_number AS linked_quote, NULL::text AS linked_invoice
                  FROM public.invoices i
                  LEFT JOIN public.orders o1 ON o1.id = i.order_id
                  LEFT JOIN LATERAL (SELECT order_number FROM public.orders o WHERE o.invoice_id = i.id AND o.deleted_at IS NULL ORDER BY o.created_at LIMIT 1) o2 ON true
                  LEFT JOIN public.quotations q ON q.id = i.quote_id
                 WHERE ${eq('i.id')} AND i.deleted_at IS NULL`,
      quote: `SELECT to_jsonb(q) AS j, q.id, q.quote_number AS number, q.status::text AS status, q.customer_id, q.total, q.created_at,
                     (SELECT o.order_number FROM public.orders o JOIN public.invoices i ON i.id = o.invoice_id WHERE i.quote_id = q.id LIMIT 1) AS linked_order,
                     NULL::text AS linked_quote,
                     (SELECT i.invoice_number FROM public.invoices i WHERE i.quote_id = q.id AND i.deleted_at IS NULL ORDER BY i.created_at LIMIT 1) AS linked_invoice
                FROM public.quotations q WHERE ${eq('q.id')} AND q.deleted_at IS NULL`,
      order: `SELECT to_jsonb(o) AS j, o.id, o.order_number AS number, o.status::text AS status, o.customer_id, o.total, o.created_at,
                     NULL::text AS linked_order, NULL::text AS linked_quote,
                     (SELECT string_agg(DISTINCT i.invoice_number, ', ') FROM public.invoices i
                       WHERE i.deleted_at IS NULL AND (i.id = o.invoice_id OR i.order_id = o.id)) AS linked_invoice
                FROM public.orders o WHERE ${eq('o.id')} AND o.deleted_at IS NULL`,
    })[type]
    const { rows: [d] } = await byId(dbQuery, HEAD, id)
    if (!d) return res.status(404).json({ error: `${TYPES[type]} not found` })
    const cu = d.customer_id ? (await dbQuery(`SELECT name, facebook_id, instagram_id FROM public.customers WHERE id = $1`, [d.customer_id])).rows[0] : null
    const link = chatOf(cu?.facebook_id, cu?.instagram_id)
    if (!allowed(req, link.conversation_id)) return deny(res)

    const j = d.j || {}
    const items = await docItems(dbQuery, type, d.id, j)
    res.json({
      doc: {
        type: TYPES[type], kind: type, id: d.id, number: d.number, status: d.status,
        customer: j.customer_name || cu?.name || null,
        date: pick(j, ['issue_date', 'quote_date', 'order_date']) || d.created_at, created_at: d.created_at,
        due_date: j.due_date || null, currency: j.currency || 'USD',
        subtotal: num(j.subtotal), tax: num(j.tax_amt), shipping: num(j.shipping_charges), discount: num(j.discount_amt),
        rush: num(j.rush_charges ?? j.rush_services), total: num(d.total) || 0, amount_paid: num(j.amount_paid),
        linked_order: d.linked_order || null, linked_quote: d.linked_quote || null, linked_invoice: d.linked_invoice || null,
      },
      items, ...link,
    })
  }))

  // ── Sent marks: kya is chat me is number ka zikr karta koi outgoing message gaya? ──
  app.get('/api/output-vault/sent-marks', authRequired, wrap(async (req, res) => {
    const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]).map(String)
    const cs = arr(req.query.c), rs = arr(req.query.r)
    const pairs = []
    for (let k = 0; k < Math.min(cs.length, rs.length, 300); k++) {
      const c = cs[k].trim(), r = rs[k].trim()
      if (c && r.length >= 3 && canAccessConv(req, c)) pairs.push([c, r])
    }
    if (!pairs.length) return res.json({ marks: {} })
    // Poora token milao: INV-104 ko INV-1042 wala message "sent" na kar de. strpos sasta pehla chhaana hai,
    // phir regex (ref escape karke, parameter se) dono taraf alphanumeric na hone ki shart lagata hai.
    const { rows } = await dbQuery(
      `SELECT x.cid, x.ref, max(m.created_at) AS at,
              (array_agg(m.extra ->> 'agent' ORDER BY m.created_at DESC))[1] AS agent
         FROM unnest($1::text[], $2::text[], $3::text[]) AS x(cid, ref, ref_re)
         JOIN app.conversations c ON c.legacy_id = x.cid
         JOIN app.messages m ON m.conversation_id = c.conversation_id AND m.direction = 'out' AND strpos(m.body, x.ref) > 0
                            AND m.body ~ ('(^|[^A-Za-z0-9-])' || x.ref_re || '([^A-Za-z0-9]|$)')
        GROUP BY x.cid, x.ref`, [pairs.map((p) => p[0]), pairs.map((p) => p[1]), pairs.map((p) => reEsc(p[1]))])
    const marks = {}
    for (const r of rows) marks[`${r.cid}|${r.ref}`] = { at: r.at, agent: r.agent || null }
    res.json({ marks })
  }))
}

// Line items. Sales order ki teeno tables maloom hain (order trail inhi ko parhta hai). Invoice /
// quote ki item tables ka naam information_schema se dhoondte hain (jis table me invoice_id /
// quotation_id / quote_id column ho aur naam me "item" ho) — naam DB se aata hai, user se nahi,
// phir bhi double-quote kar ke. Na mile to document ka apna items / line_items jsonb.
async function docItems(dbQuery, type, id, head) {
  const norm = (r, kind) => {
    const name = [pick(r, ['description', 'style_description', 'item_name', 'item', 'artwork_name', 'name', 'model', 'product_name']), pick(r, ['color']), pick(r, ['size'])]
      .filter(Boolean).map((s) => String(s).split('|')[0].trim()).filter(Boolean).join(' · ')
    const qty = num(pick(r, ['qty', 'quantity']))
    const amount = num(pick(r, ['amount', 'line_total', 'total']))
    let unit = num(pick(r, ['unit_price', 'rate', 'price', 'unit_cost', 'price_per_unit']))
    if (unit == null && amount != null && qty) unit = Math.round((amount / qty) * 100) / 100
    return { description: name || (kind === 'gangsheet' ? 'Gang Sheet' : kind === 'dtf' ? 'DTF Transfer' : 'Item'), qty, unit_price: unit, amount, sort: num(r.sort_order) ?? 0 }
  }
  try {
    let tables
    if (type === 'order') tables = [['order_items_apparel', 'order_id'], ['order_items_dtf', 'order_id'], ['order_items_gangsheet', 'order_id']]
    else {
      const fk = type === 'invoice' ? ['invoice_id'] : ['quotation_id', 'quote_id']
      const like = type === 'invoice' ? 'invoice%item%' : 'quot%item%'
      const { rows } = await dbQuery(
        `SELECT table_name, column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND column_name = ANY($1::text[]) AND table_name LIKE $2 ORDER BY table_name`, [fk, like])
      tables = rows.map((r) => [r.table_name, r.column_name])
    }
    const out = []
    for (const [t, col] of tables) {
      if (!/^[a-z0-9_]+$/.test(t) || !/^[a-z0-9_]+$/.test(col)) continue
      const kind = t.includes('dtf') ? 'dtf' : t.includes('gang') ? 'gangsheet' : 'apparel'
      const { rows } = await byId(dbQuery, (eq) => `SELECT to_jsonb(x) AS j FROM public."${t}" x WHERE ${eq(`x."${col}"`)} LIMIT 500`, id).catch(() => ({ rows: [] }))
      for (const r of rows) out.push(norm(r.j, kind))
    }
    if (out.length) return out.sort((a, b) => a.sort - b.sort).map(({ sort, ...x }) => x)
  } catch { /* fall through to the document's own jsonb */ }
  const own = Array.isArray(head?.items) ? head.items : Array.isArray(head?.line_items) ? head.line_items : []
  return own.map((r) => { const { sort, ...x } = norm(r, 'apparel'); return x })
}
