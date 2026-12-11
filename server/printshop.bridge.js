// ============================================================
// Printshop bridge — the CRM's side of it.
//
// The agent never leaves the chat: the lead panel shows Printshop's own Customer
// and Quotation forms, and this module posts what they filled in to Printshop.
//
// Nothing here re-implements a Printshop rule. Numbering (Q-YYYY-NNNN), totals,
// revisions, duplicate-name checks and the pipeline events all happen inside
// Printshop's own services, reached through its /api/crm service routes. That is
// the whole point: one implementation, and the CRM cannot drift from it.
//
// What the CRM keeps is only a pointer — which Printshop customer and which
// Printshop quotation this conversation produced — in app.leads.extra.
// ============================================================
import { Router } from 'express'
import { query as dbQuery, findById } from './db.js'
// FROZEN copy of printshop.js for the standalone bridge. The deploy tooling
// regenerates server/printshop.js AND server/lead-panel.js, and now EXPORTS ONLY
// what index.js imports from lead-panel — so the lead-resolution helpers the
// bridge needs (resolveIds, findLead, ensureLead, publicSource, stableUuidFromText)
// arrive un-exported and a named import crash-loops the whole bridge. A namespace
// import never fails that way; each helper below uses lead-panel's export when it
// is there and a small local copy when it is not. This file is NOT touched by the
// deploy, so the bridge stays up and correct across regenerations.
import { createHash as _bridgeHash } from 'node:crypto'
import * as LP from './lead-panel.js'
const getLeadBundle = LP.getLeadBundle   // index.js imports this too, so it stays exported
const resolveIds = LP.resolveIds || (async (conversationId) => {
  const r = await dbQuery(
    `SELECT conversation_id, legacy_id, customer_id, channel FROM app.conversations
      WHERE conversation_id::text = $1 OR legacy_id = $1 LIMIT 1`, [String(conversationId)])
  return r.rows[0] || null
})
const findLead = LP.findLead || (async (co) => {
  const r = await dbQuery(
    `SELECT * FROM app.leads
      WHERE conversation_id = $1 OR conversation_primary_id = $1
         OR ($2::text IS NOT NULL AND legacy_id = $2)
      ORDER BY created_at ASC LIMIT 1`, [co.conversation_id, co.legacy_id || null])
  return r.rows[0] || null
})
const publicSource = LP.publicSource || ((channel) => ({
  Facebook: 'Facebook Messenger', Instagram: 'Instagram', WhatsApp: 'WhatsApp',
  Email: 'Email', Phone: 'Phone',
}[channel] || 'Facebook Messenger'))
const stableUuidFromText = LP.stableUuidFromText || ((text) => {
  const h = _bridgeHash('md5').update(String(text)).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
})
const ensureLead = LP.ensureLead || (async (co) => {
  const found = await findLead(co)
  if (found) {
    if ((co.conversation_id && !found.conversation_id) ||
        (co.legacy_id && !found.legacy_id) ||
        (co.customer_id && !found.customer_id)) {
      await dbQuery(
        `UPDATE app.leads SET conversation_id = COALESCE(conversation_id, $2),
                legacy_id = COALESCE(legacy_id, $3), customer_id = COALESCE(customer_id, $4),
                updated_at = now() WHERE lead_id = $1`,
        [found.lead_id, co.conversation_id, co.legacy_id || null, co.customer_id || null]).catch(() => {})
    }
    return found.lead_id
  }
  const ins = await dbQuery(
    `INSERT INTO app.leads (conversation_id, legacy_id, customer_id, created_at, updated_at)
     VALUES ($1, $2, $3, now(), now()) RETURNING lead_id`,
    [co.conversation_id, co.legacy_id || null, co.customer_id || null])
  return ins.rows[0].lead_id
})

const API = (process.env.DECOINKS_API_URL || '').replace(/\/+$/, '')
const SECRET = process.env.DECOINKS_SERVICE_SECRET || ''

// One call to Printshop. Its errors come back with their own words, so an agent
// reads "That customer is already on file", not "Request failed".
async function printshop(path, { method = 'GET', body } = {}) {
  if (!API || !SECRET) {
    const e = new Error('Printshop is not connected. An admin must set DECOINKS_API_URL and DECOINKS_SERVICE_SECRET.')
    e.status = 503; throw e
  }
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Decoinks-SSO-Secret': SECRET },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const parsed = await res.json().catch(() => null)
  if (!res.ok) {
    // Printshop answers a rejected payload with the field and the reason. Keep
    // both: "Validation failed" alone leaves the agent hunting the form.
    // Only details that carry words of their own: a rule's detail is often just
    // { field, code, missing } beside a full message, which printed as
    // "— customer_id: undefined" under the very sentence that said it all.
    const base = parsed?.error || parsed?.message || `Printshop said ${res.status}`
    const detail = Array.isArray(parsed?.details)
      ? [...new Set(parsed.details
        .map((d) => (d && typeof d === 'object' ? String(d.message || '').trim() && (d.field ? `${d.field}: ${d.message}` : String(d.message)) : String(d || '').trim()))
        .filter((t) => t && !base.includes(t.replace(/^[^:]+:\s*/, ''))))].join(' · ')
      : ''
    const e = new Error(detail ? `${base} — ${detail}` : base)
    e.status = res.status
    // Kept for the browser, so a form can act on the rule (customer_address_required
    // opens the Add-address dialog) instead of only showing it.
    if (parsed?.code) e.code = parsed.code
    if (Array.isArray(parsed?.details)) e.details = parsed.details
    e.psMessage = base
    throw e
  }
  return parsed?.data ?? parsed
}

// ---- The pointer this conversation keeps to Printshop -------------------------
/**
 * The Printshop customer this conversation belongs to, even when nobody pressed
 * the panel's own Save.
 *
 * Submit/Complete has been creating Printshop customers all along, under ids it
 * derives from the conversation the same way every time. A customer made that
 * way (every CUST-CRM- number) was never written into the CRM's own pointer, so
 * the quote and invoice tabs saw "not a customer yet" beside a customer that was
 * plainly on file. This finds it — the customer that conversation's Printshop
 * lead is linked to, or failing that the customer at the deterministic id
 * Submit/Complete would have used — and pins it so it is found instantly next
 * time. Same database, read directly; no guessing by name.
 */
async function resolveCustomerId(conversationId, co, existing) {
  // A pointer to a customer someone has since deleted is no pointer: trusting it
  // left the tab on a blank "New Customer" form, whose Save then collided with
  // the real customer of the same name.
  if (existing && await isLiveCustomer(existing)) return existing
  // Robust link by the chat's social id (the fb:/ig: PSID). A customer created
  // for this conversation carries its facebook_id / instagram_id, so it is found
  // even when the saved pointer was lost or points at a since-deleted customer.
  // The PSID is unique to one person, so this never links the wrong customer —
  // the whole "customer exists but the panel says create one" problem.
  const psid = String(co.legacy_id || '').includes(':') ? String(co.legacy_id).split(':')[1] : null
  if (psid) {
    try {
      const r = await dbQuery(
        `SELECT id FROM public.customers
          WHERE (facebook_id = $1 OR instagram_id = $1) AND deleted_at IS NULL
          ORDER BY created_at LIMIT 1`, [psid])
      if (r.rows[0]?.id) {
        await writeLink(conversationId, { printshop_customer_id: r.rows[0].id }).catch(() => {})
        return r.rows[0].id
      }
    } catch { /* fall through */ }
  }
  const legacyId = co.legacy_id || String(conversationId)
  const leadKeyId = stableUuidFromText(`crm:${legacyId}`)
  const custDetId = stableUuidFromText(`crm-customer:${co.customer_id || legacyId}`)
  // What Submit/Complete actually linked on the Printshop lead — right even when
  // it adopted an existing customer instead of inserting the derived one.
  let id = null
  try {
    const r = await dbQuery(
      `SELECT l.customer_id FROM public.leads l
         JOIN public.customers c ON c.id = l.customer_id AND c.deleted_at IS NULL
        WHERE l.id = $1`, [leadKeyId])
    id = r.rows[0]?.customer_id || null
  } catch { /* fall through */ }
  // The derived customer itself, for a lead row that never got the back-link.
  if (!id) {
    try {
      const r = await dbQuery(
        `SELECT id FROM public.customers WHERE id = $1 AND deleted_at IS NULL`, [custDetId])
      id = r.rows[0]?.id || null
    } catch { /* fall through */ }
  }
  // Last resort — a customer created for this chat whose link was lost: match by
  // the exact name the chat carries, but ONLY when a SINGLE live customer has it,
  // so it can never guess between two people of the same name. On a hit, stamp the
  // social id so from now on it resolves by PSID and never needs the name again
  // (self-healing — this branch runs once per orphaned customer).
  if (!id) {
    try {
      const nm = (await dbQuery(`SELECT full_name FROM app.customers WHERE customer_id = $1`, [co.customer_id])).rows[0]?.full_name
      if (nm && String(nm).trim()) {
        const m = await dbQuery(
          `SELECT id FROM public.customers WHERE lower(trim(name)) = lower(trim($1)) AND deleted_at IS NULL`, [nm])
        if (m.rows.length === 1) {
          id = m.rows[0].id
          if (psid) {
            const col = String(co.legacy_id || '').startsWith('ig:') ? 'instagram_id' : 'facebook_id'
            await dbQuery(`UPDATE public.customers SET ${col} = COALESCE(NULLIF(${col}, ''), $1), updated_at = now() WHERE id = $2`, [psid, id]).catch(() => {})
          }
        }
      }
    } catch { /* fall through */ }
  }
  if (id) { await writeLink(conversationId, { printshop_customer_id: id }).catch(() => {}) }
  return id
}

async function isLiveCustomer(id) {
  try {
    const r = await dbQuery(
      `SELECT 1 FROM public.customers WHERE id::text = $1 AND deleted_at IS NULL`, [String(id)])
    return r.rows.length > 0
  } catch { return true }   // can't tell — keep the pointer rather than drop a good one
}

// Printshop's own duplicate-name key (customers.service.js NAME_KEY): case,
// spacing, punctuation and accents ignored. Used only to say WHICH customer a
// refused Save collided with, so the agent can link the chat to them.
const nameKey = (col) => `regexp_replace(lower(translate(btrim(${col}),
  'áàâäãéèêëíìîïóòôöõúùûüñçÁÀÂÄÃÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÑÇ',
  'aaaaaeeeeiiiiooooouuuuncAAAAAEEEEIIIIOOOOOUUUUNC')), '[^a-z0-9]', '', 'g')`

async function customerOnFileByName(name) {
  if (!name) return null
  const r = await dbQuery(
    `SELECT id, customer_number, name FROM public.customers
      WHERE deleted_at IS NULL AND ${nameKey('name')} = ${nameKey('$1')}
      ORDER BY created_at LIMIT 1`, [name])
  return r.rows[0] || null
}

// ---- Bina customer wali payments, is chat ke saath tol kar (Receipt tab, 13 Nov 2026) ----
// Printshop ka apna matcher sirf naam dekhta hai, aur QR/Zelle par bank ka qanooni
// naam aksar chat ke naam se alag hota hai ("Luisito" vs "Louie"). CRM ke paas woh
// saboot hai jo Printshop ke paas nahi: is chat me kaun si raqam quote hui, aur
// payment kab aayi. Yahan sirf parhna hai — jodna agent ka faisla hai.
const nameWords = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z\s]/g, ' ').split(/\s+/).filter((w) => w.length > 1)
function nameScore(a, b) {   // Printshop ke payments.match nameMatch jaisa: 1 / .8 / .6 / .3 / 0
  const x = nameWords(a), y = nameWords(b)
  if (!x.length || !y.length) return 0
  if (x.join(' ') === y.join(' ')) return 1
  if (x[0] === y[0] && x.at(-1) === y.at(-1)) return 0.8
  const [short, long] = x.length <= y.length ? [x, y] : [y, x]
  if (short.length >= 2 && short.every((w) => long.includes(w))) return 0.6
  if (x.length >= 2 && y.length >= 2 && x.at(-1) === y.at(-1)) return 0.3
  return 0
}
// "$66", "$ 66.00", "66 usd", "total 117.50" — chat me likhi raqamein.
function amountsIn(text) {
  const out = []
  const t = String(text || '')
  for (const re of [/\$\s?(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d{1,6}(?:\.\d{1,2})?)/g, /(\d{1,6}(?:\.\d{1,2})?)\s?(?:usd|dollars?)\b/gi, /\btotal\s*(?:is|of|:)?\s*\$?\s?(\d{1,6}(?:\.\d{1,2})?)/gi]) {
    for (const m of t.matchAll(re)) { const n = Number(String(m[1]).replace(/,/g, '')); if (n > 0) out.push(n) }
  }
  return out
}
// Sakht rakha hai: "done" / "sent" akele har chat me hote hain ("sent the design").
const PAID_WORDS = /\b(paid|payed|payment (is |has been )?(sent|done|made|completed)|sent (the |you (the )?)?(payment|money)|zelled?|via paypal|on paypal|thru paypal|venmo(ed)?|cash ?app|transferred)\b/i
const shortDay = (d) => new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' })

async function waitingPayments(conversationId, customerId) {
  const { rows: pays } = await dbQuery(
    `SELECT id, payment_number, amount, payment_method, paid_via, paid_at, created_at, received_from_name, notes
       FROM public.payments
      WHERE customer_id IS NULL AND merged_into_id IS NULL AND is_internal IS NOT TRUE
        AND lower(status) IN ('completed', 'received', 'paid', 'succeeded')
        AND created_at > now() - interval '21 days'
      ORDER BY created_at DESC LIMIT 60`)
  if (!pays.length) return []
  const co = await resolveIds(conversationId)
  const names = []
  if (co?.customer_id) {
    const r = await dbQuery(`SELECT full_name FROM app.customers WHERE customer_id = $1`, [co.customer_id]).catch(() => ({ rows: [] }))
    if (r.rows[0]?.full_name) names.push(r.rows[0].full_name)
  }
  if (customerId) {
    const r = await dbQuery(`SELECT name FROM public.customers WHERE id = $1`, [customerId]).catch(() => ({ rows: [] }))
    if (r.rows[0]?.name) names.push(r.rows[0].name)
  }
  const msgs = co ? (await dbQuery(
    `SELECT body, direction, sent_at FROM app.messages
      WHERE conversation_id = $1 AND sent_at > now() - interval '45 days' AND body IS NOT NULL
      ORDER BY sent_at`, [co.conversation_id]).catch(() => ({ rows: [] }))).rows : []
  const quoted = []
  for (const m of msgs) for (const n of amountsIn(m.body)) quoted.push({ n, at: m.sent_at })

  return pays.map((p) => {
    const amount = Number(p.amount)
    const at = new Date(p.paid_at || p.created_at).getTime()
    const reasons = []
    let score = 0
    // Raqam ka saboot: payment se 14 din pehle tak quote hui ho. $25/$50 jaisi aam raqam
    // akeli kaafi nahi (14 chats me milti thi) — "likely" ke liye doosra saboot bhi chahiye.
    const q = quoted.filter((x) => Math.abs(x.n - amount) < 0.01
      && new Date(x.at).getTime() >= at - 14 * 86400e3 && new Date(x.at).getTime() <= at + 86400e3).pop()
    if (q) { score += 40; reasons.push(`$${amount.toFixed(2)} was quoted in this chat (${shortDay(q.at)})`) }
    const ns = Math.max(0, ...names.map((n) => nameScore(n, p.received_from_name)))
    if (ns >= 0.6) { score += Math.round(40 * ns); reasons.push(`payer "${p.received_from_name}" matches the customer's name`) }
    else if (ns >= 0.3) { score += 10; reasons.push(`same surname as "${p.received_from_name}"`) }
    const near = msgs.some((m) => Math.abs(new Date(m.sent_at).getTime() - at) < 24 * 3600e3)
    if (near) { score += 5; reasons.push('came in while this chat was active') }
    const said = msgs.find((m) => m.direction === 'in' && new Date(m.sent_at).getTime() >= at - 3600e3 && new Date(m.sent_at).getTime() - at < 48 * 3600e3 && PAID_WORDS.test(m.body))
    if (said) { score += 20; reasons.push(`customer wrote "${String(said.body).slice(0, 60)}"`) }
    const email = /—\s*([^\s()]+@[^\s()]+)/.exec(p.notes || '')?.[1] || null
    return {
      id: p.id, payment_number: p.payment_number, amount, payment_method: p.payment_method, paid_via: p.paid_via,
      paid_at: p.paid_at || p.created_at, received_from_name: p.received_from_name, payer_email: email,
      score, likely: score >= 60, reasons,
    }
  }).sort((a, b) => b.score - a.score || new Date(b.paid_at) - new Date(a.paid_at))
}

async function readLink(conversationId) {
  const co = await resolveIds(conversationId)
  if (!co) return { lead_number: null, customer_id: null, quotation_id: null, quote_number: null, invoice_id: null, invoice_number: null, order_id: null, order_number: null }
  const lead = await findLead(co)
  const x = lead?.extra || {}
  // A customer the agent created here writes the pointer; one that Submit/Complete
  // created earlier did not, so look it up when the pointer is missing.
  const customerId = await resolveCustomerId(conversationId, co, x.printshop_customer_id || null)
  return {
    // The CRM's own lead number — what the quote form shows as "Reference Lead
    // ID", so the quotation and the conversation can be tied back together.
    lead_number: lead?.lead_no || null,
    customer_id: customerId,
    quotation_id: x.printshop_quotation_id || null,
    quote_number: x.printshop_quote_number || null,
    invoice_id: x.printshop_invoice_id || null,
    invoice_number: x.printshop_invoice_number || null,
    order_id: x.printshop_order_id || null,
    order_number: x.printshop_order_number || null,
  }
}

async function writeLink(conversationId, patch) {
  const co = await resolveIds(conversationId)
  if (!co) { const e = new Error('Conversation not found'); e.status = 404; throw e }
  // ensureLead returns the lead_id itself, not a row — using .lead_id on it wrote
  // WHERE lead_id = undefined and silently persisted nothing.
  const leadId = await ensureLead(co)
  await dbQuery(
    `UPDATE app.leads SET extra = COALESCE(extra,'{}'::jsonb) || $2::jsonb, updated_at = now()
      WHERE lead_id = $1`, [leadId, JSON.stringify(patch)])
}

// ---- CRM lead -> the Printshop quote form's own field names -------------------
// Only values. The form itself is Printshop's, ported unchanged, so it builds the
// items payload exactly as the Printshop screen does — this just fills the boxes.
const str = (v) => (v == null || v === '') ? '' : String(v)
const asText = (a) => {
  if (!a) return ''
  if (typeof a === 'string') return a
  return [a.street || a.address || a.line1, a.line2, a.city, a.state, a.zip || a.postcode, a.country]
    .filter(Boolean).join(', ')
}
const ORDER_TYPE_OF_PRODUCT = {
  'DTF Transfer': 'dtf', 'Gang Sheet': 'gangsheet',
  'T-Shirt': 'apparel', 'Hoodie': 'apparel', 'Polo': 'apparel', 'Sweatshirt': 'apparel',
}

/**
 * @param overlay values the panel is holding but has not saved — what the AI
 *   pulled out of the chat, above all. The Customer tab no longer has a second
 *   set of CRM boxes to review them in, so they have to reach the Printshop form
 *   itself; flattening them over the bundle here keeps this mapping the only one.
 */
function prefillFromBundle(bundle, conv, overlay = {}) {
  // One flat source, in the same precedence the panel itself uses (see
  // `flatten` in LeadPanel), with anything unsaved winning.
  const flat = {
    ...(bundle.lead || {}), ...(bundle.customer || {}), ...(bundle.product || {}),
    ...(bundle.shipping || {}), ...(bundle.quote || {}),
    ...Object.fromEntries(Object.entries(overlay || {}).filter(([, v]) => v !== '' && v != null)),
  }
  const c = flat, l = flat, s = flat, p = flat, q = flat
  const rows = Array.isArray(q.line_items) ? q.line_items : []
  const orderType = rows.find((r) => r.quote_type)?.quote_type
    || ORDER_TYPE_OF_PRODUCT[p.product_type] || 'apparel'

  return {
    // Header
    entry_date: str(q.quote_date),
    valid_until: str(q.valid_until),
    order_type: orderType,
    // Printshop's own source wording, not the CRM's channel name: the same
    // mapping Submit/Complete already uses, so a lead does not arrive as
    // "Facebook" here and "Facebook Messenger" there.
    customer_source: str(l.lead_source || c.customer_source || publicSource(conv?.channel)),
    // Customer information
    customer_name: bundle.customerName || [c.first_name, c.last_name].filter(Boolean).join(' ') || str(conv?.name),
    company_name: str(c.business_name),
    billing_email: str(c.email),
    contact_number: str(c.company_phone || c.mobile_number || c.phone),
    whatsapp: str(c.whatsapp),
    wechat: str(c.wechat),
    customer_category: str(c.segment),
    shipping_country: str(s.shipping_country),
    shipping_state: str(s.shipping_state),
    shipping_city: str(s.shipping_city),
    zip_code: str(s.shipping_postcode),
    // Addresses
    billing_address: asText(c.billing_address),
    shipping_address: asText(c.shipping_address),
    // Terms and notes
    due_date: str(s.required_delivery_date),
    internal_notes: str(l.internal_notes),
    customer_notes: str(q.quote_notes),
    customer_requirement_summary: str(l.customer_requirement_summary),
    quote_estimate: q.grand_total ?? l.estimated_value ?? '',
    estimated_shipping: q.shipping_charges ?? s.estimated_shipping_cost ?? 0,
    rush_services: q.quote_rush_services ?? 0,
    discount: q.discount ?? 0,
    packaging: q.packaging_charges ?? 0,
    // Payment terms/method: form inhe pehle hardcode karta tha, ab prefill se aate hain.
    payment_terms: str(q.payment_terms || l.payment_terms),
    payment_method: str(q.payment_method || l.payment_method),
    // Rows the panel already captured, in the Printshop form's own row shapes
    rows: rows.map((r) => ({
      quote_type: r.quote_type || orderType,
      // apparel
      category: str(r.category), description: str(r.item_name || r.description),
      variant: str(r.color), sizes: str(r.size),
      brand: str(r.brand_style), styleCode: str(r.style_code), sku: str(r.sku),
      // dtf
      artworkNo: str(r.artwork_no), width: str(r.width), height: str(r.height),
      // gangsheet
      size: str(r.sheet_size), noArtworks: Number(r.artwork_count || 0),
      // shared
      qty: Number(r.qty ?? r.quantity ?? 1),
      quotedCost: Number(r.unit_price || 0),
    })),
  }
}

// ============================================================
// The carrier's own public tracking page for a number. USPS is checked before UPS
// because "usps" contains "ups".
function trackingUrl(carrier, number) {
  const num = String(number || '').trim()
  if (!num) return null
  const n = encodeURIComponent(num)
  const c = String(carrier || '').toLowerCase()
  if (c.includes('usps')) return `https://tools.usps.com/go/TrackConfirmAction?qtc_tLabels1=${n}`
  if (c.includes('ups')) return `https://www.ups.com/track?tracknum=${n}`
  if (c.includes('fedex')) return `https://www.fedex.com/fedextrack/?trknbr=${n}`
  if (c.includes('dhl')) return `https://www.dhl.com/us-en/home/tracking/tracking-express.html?tracking-id=${n}`
  return `https://parcelsapp.com/en/tracking/${n}`
}

// ============================================================
// Order Trail — the Post-Order tab (20 Nov 2026).
//
// PrintShop already reads every order across its twelve stages
// (modules/order-trail/orderTrail.service.js) and colours each against the SLA
// policy (orderTrail.sla.js), but its /api/order-trail needs a PrintShop USER's
// token, which the CRM does not have. So this is a READ-ONLY port of that same
// reading for ONE order: the same tables, the same rules, SELECT only. Where a
// PrintShop helper is not reachable from here (its utils/shippo lost-parcel
// test, the DIGI factory grid, the ZIP-distance table, the typical-time
// estimate) the nearest faithful stand-in is used and named below.
// ============================================================
const OT_STAGES = [
  ['payment', 'Payment Received'], ['invoice', 'Invoice'], ['sales_order', 'Sales Order'],
  ['pr_artwork', 'PR Artwork'], ['pr_gangsheet', 'PR Gangsheet'], ['po_issued', 'PO Issued'],
  ['po_pushed', 'PO Pushed'], ['production', 'In Production'], ['shipped', 'Shipped'],
  ['pre_transit', 'Pre-Transit'], ['transit', 'Transit'], ['delivered', 'Delivered'],
].map(([key, label]) => ({ key, label }))

// ---- orderTrail.sla.js: the policy, its defaults, and how time is measured ----
const OT_H = 3600
const OT_SCOPES = ['all', 'dtf', 'apparel', 'gangsheet']
const OT_SLA_DEFAULTS = [
  ['payment', null, null, null, 'timestamp'],
  ['invoice', 'payment', 1 * OT_H, 2 * OT_H, 'calendar'],
  ['sales_order', 'invoice', 1 * OT_H, 2 * OT_H, 'calendar'],
  ['pr_artwork', 'sales_order', 12 * OT_H, 24 * OT_H, 'calendar'],
  ['pr_gangsheet', 'pr_artwork', 6 * OT_H, 12 * OT_H, 'calendar'],
  ['po_issued', 'pr_gangsheet', 6 * OT_H, 12 * OT_H, 'calendar'],
  ['po_pushed', 'po_issued', 4 * OT_H, 8 * OT_H, 'calendar'],
  ['production', 'po_pushed', 24 * OT_H, 48 * OT_H, 'calendar'],
  ['shipped', 'production', 48 * OT_H, 72 * OT_H, 'calendar'],
  ['pre_transit', 'shipped', 24 * OT_H, 48 * OT_H, 'calendar'],
  ['transit', 'pre_transit', 24 * OT_H, 48 * OT_H, 'calendar'],
  ['delivered', 'transit', 96 * OT_H, 120 * OT_H, 'calendar'],
]
const OT_PK_HOLIDAYS = ['2026-02-05', '2026-03-20', '2026-03-21', '2026-03-22', '2026-03-23', '2026-05-01', '2026-05-27',
  '2026-05-28', '2026-05-29', '2026-06-25', '2026-06-26', '2026-08-14', '2026-08-26', '2026-11-09', '2026-12-25',
  '2027-02-05', '2027-03-10', '2027-03-11', '2027-03-12', '2027-03-23', '2027-05-01', '2027-05-17', '2027-05-18',
  '2027-05-28', '2027-06-15', '2027-06-16', '2027-08-14', '2027-08-15', '2027-11-09', '2027-12-25']
function otSlaDefaults() {
  return {
    active: true,
    timezone: 'Asia/Karachi',
    stages: Object.fromEntries(OT_SLA_DEFAULTS.map(([key, start, warning, limit, basis]) =>
      [key, { start, warning, limit, basis, owner: null, active: true }])),
    business: { days: [1, 2, 3, 4, 5], start: '09:00', end: '18:00', holidays_calendar: 'pk', holidays: [...OT_PK_HOLIDAYS], pause_outside: true },
  }
}
const otIsObj = (v) => v && typeof v === 'object' && !Array.isArray(v)
function otMerge(base, over) {
  if (!otIsObj(over)) return base
  const out = { ...base }
  for (const [k, v] of Object.entries(over)) out[k] = otIsObj(base[k]) && otIsObj(v) ? otMerge(base[k], v) : v
  return out
}
/** The stored policies (order_trail_sla_policies, migration 183) merged over the defaults — as loadPolicies(). */
function otBuildPolicies(rows) {
  const stored = Object.fromEntries((rows || []).map((r) => [r.scope, r]))
  const parse = (c) => (typeof c === 'string' ? (() => { try { return JSON.parse(c) } catch { return null } })() : c)
  const all = otMerge(otSlaDefaults(), parse(stored.all?.config))
  const out = { all }
  for (const s of OT_SCOPES.slice(1)) out[s] = stored[s] ? otMerge(all, parse(stored[s].config)) : all
  return out
}
async function otLoadPolicies() {
  const { rows } = await dbQuery(`SELECT p.scope, p.config FROM public.order_trail_sla_policies p`)
    .catch((err) => otOptional('sla policies')(err))
  return otBuildPolicies(rows)
}
const otPolicyFor = (policies, orderType) => policies[orderType] || policies.all
const otMinutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3))
function otTzOffset(tz, ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000
}
function otZoned(y, m, d, mins, tz) {
  const guess = Date.UTC(y, m - 1, d, 0, mins)
  const first = guess - otTzOffset(tz, guess)
  return guess - otTzOffset(tz, first)
}
function otBusinessSeconds(fromMs, toMs, policy) {
  if (!(toMs > fromMs)) return 0
  const b = policy.business, tz = policy.timezone
  const holidays = new Set(b.holidays), days = new Set(b.days)
  const s = otMinutes(b.start), e = otMinutes(b.end)
  const local = new Date(fromMs + otTzOffset(tz, fromMs))
  let y = local.getUTCFullYear(), m = local.getUTCMonth() + 1, d = local.getUTCDate()
  let total = 0
  for (let i = 0; i < 800; i++) {
    const dayStart = otZoned(y, m, d, 0, tz)
    if (dayStart > toMs) break
    const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
    const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
    if (days.has(wd) && !holidays.has(iso)) {
      const open = otZoned(y, m, d, s, tz), close = otZoned(y, m, d, e, tz)
      const a = Math.max(open, fromMs), z = Math.min(close, toMs)
      if (z > a) total += (z - a) / 1000
    }
    const next = new Date(Date.UTC(y, m - 1, d + 1))
    y = next.getUTCFullYear(); m = next.getUTCMonth() + 1; d = next.getUTCDate()
  }
  return total
}
function otMeasure(rule, policy, fromMs, toMs) {
  if (rule?.basis === 'business' && policy.business.pause_outside) return otBusinessSeconds(fromMs, toMs, policy)
  return Math.max(0, (toMs - fromMs) / 1000)
}
function otToneFor(seconds, rule, policy) {
  if (seconds == null || !policy.active || !rule || !rule.active || rule.basis === 'timestamp' || !rule.limit) return 'ok'
  if (seconds > rule.limit) return 'delayed'
  if (seconds >= rule.warning) return 'warning'
  return 'ok'
}

// ---- orderTrail.service.js: moments, and the per-order reading -------------------
// PrintShop's utils/shopTime SHOP_TZ is not reachable from here; the shop's day
// is only used to cap a DTF push at the carrier's first-scan day.
const OT_SHOP_TZ = process.env.SHOP_TZ || 'America/Los_Angeles'
const otDayOf = (v) => (v ? new Date(v).toISOString().slice(0, 10) : null)
const otDayOnly = (d) => ({ at: `${d}T00:00:00.000Z`, date_only: true })
const OT_DTF_PRODUCTION_DELAY_MS = 5 * 60000
function otMoment(ts, day) {
  const d = day ? String(day instanceof Date ? day.toISOString() : day).slice(0, 10) : null
  if (ts) {
    const t = new Date(ts)
    const midnight = t.getUTCHours() === 0 && t.getUTCMinutes() === 0 && t.getUTCSeconds() === 0
    const agrees = !d || Math.abs((Date.parse(otDayOf(t)) - Date.parse(d)) / 86400000) <= 1
    if (agrees && !midnight) return { at: t.toISOString(), date_only: false }
  }
  if (d) return { at: `${d}T00:00:00.000Z`, date_only: true }
  return null
}
const otExact = (ts) => (ts ? { at: new Date(ts).toISOString(), date_only: false } : null)
const otMidnight = (ts) => { const t = new Date(ts); return t.getUTCHours() === 0 && t.getUTCMinutes() === 0 && t.getUTCSeconds() === 0 }
const otPaidMoment = (paidAt, day, recordedAt) => otMoment(paidAt && !otMidnight(paidAt) ? paidAt : (recordedAt || paidAt), day)
// Stand-ins for PrintShop's utils/shippo isLost / deliveredWithProof, from the
// same rule its Shipments SQL writes out (shipments.service.js: FAILURE + substatus
// "lost" = Lost; FAILURE + "proof of delivery" = Delivered).
const otText = (v) => (v == null ? '' : typeof v === 'string' ? v : (v.text || v.code || JSON.stringify(v)))
const otIsLost = (status, substatus, details) => String(status || '').toUpperCase() === 'FAILURE' && /\blost\b/i.test(`${otText(substatus)} ${otText(details)}`)
const otDeliveredWithProof = (status, details) => String(status || '').toUpperCase() === 'FAILURE' && /proof of delivery/i.test(otText(details))

/** fillGaps(): the plain clock gap for a done step whose SLA clock could not run. */
function otFillGaps(stages, toneOf = null) {
  const ev = []
  stages.forEach((c, i) => { if (c.state === 'done' && c.at && !c.date_only) ev.push({ i, t: Date.parse(c.at), key: c.key, late: !!c.late_record }) })
  for (const c of stages) {
    if (c.state !== 'done' || !c.at || c.date_only || c.duration_sec != null) continue
    const i = stages.indexOf(c), t = Date.parse(c.at)
    const from = ev.filter((e) => e.i < i && e.t <= t + 120000 && (c.late_record || !e.late)).sort((a, b) => b.t - a.t || b.i - a.i)[0]
    c.duration_sec = from ? Math.max(0, t - from.t) / 1000 : null
    c.gap_from = from ? from.key : null
    if (toneOf && c.duration_sec != null) c.tone = toneOf(c.key, c.duration_sec)
  }
  return stages
}

/**
 * One order's twelve stages — orderTrail.service.js list()'s per-order body, for
 * a single order, as a pure function of the rows its queries return. Rows are
 * filtered to this order exactly as list() groups them by order.
 */
function computeOrderTrail(input) {
  const { orderId, order: o, policies, now = Date.now(), shopTz = OT_SHOP_TZ } = input
  const shopDayOf = (v) => (v ? new Date(v).toLocaleDateString('en-CA', { timeZone: shopTz }) : null)
  const mineOid = (rows) => (rows || []).filter((r) => r.oid === orderId)
  const payRows = mineOid(input.payments), invRows = mineOid(input.invoices), poList = mineOid(input.pos)
  const shipRows = mineOid(input.shipments)
  let digiRows = mineOid(input.digi)
  // An apparel order whose DIGI order is on no PO yet: an unlinked DIGI order of the
  // same name, placed around the order's date (list()'s needDigi).
  if (o.order_type === 'apparel' && !digiRows.length && (input.looseDigi || []).length) {
    const words = (v) => String(v || '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 3)
    const want = words(o.customer_name)
    const day = Date.parse(String(o.order_date instanceof Date ? o.order_date.toISOString() : o.order_date || o.created_at).slice(0, 10))
    const hit = input.looseDigi.filter((d) => {
      const have = new Set(words(d.consignee_name))
      const t = Date.parse(d.order_time)
      return want.length && want.filter((w) => have.has(w)).length >= Math.min(2, want.length) && t >= day - 3 * 86400000 && t <= day + 14 * 86400000
    })
    if (hit.length === 1) digiRows = [{ ...hit[0], oid: orderId, unlinked: true }]
  }
  const poToOrder = {}; for (const r of input.pos || []) poToOrder[r.id] = r.oid
  const shipToOrder = {}; for (const r of input.shipments || []) shipToOrder[r.id] = r.oid
  const evs = (input.events || []).filter((e) => (e.order_id || poToOrder[e.purchase_order_id] || shipToOrder[e.shipment_id]) === orderId)
  const businessT = (r) => {
    const m = otMoment(r.created_at, r.order_date)
    return m ? (m.date_only ? Date.parse(m.at) + 12 * 3600000 : Date.parse(m.at)) : new Date(r.created_at).getTime()
  }
  const mine = (input.siblings || []).filter((r) => r.customer_id === o.customer_id)
    .map((r) => ({ ...r, bt: businessT(r) })).sort((a, b) => a.bt - b.bt)
  const assets = (input.assets || []).filter((a) => a.customer_id === o.customer_id)
  const tsiRows = (input.tsi || []).filter((h) => (h.order_id || poToOrder[h.po_id]) === orderId)

  const firstEv = (test) => evs.find(test) || null
  const reach = (sh) => {
    const h = Array.isArray(sh.tracking_history) ? sh.tracking_history : []
    const st = String(sh.status || '').toUpperCase()
    return st === 'DELIVERED' || h.some((x) => String(x?.status).toUpperCase() === 'DELIVERED') ? 3
      : h.some((x) => x && !['PRE_TRANSIT', 'UNKNOWN'].includes(String(x.status).toUpperCase())) ? 2 : h.length ? 1 : 0
  }
  const ship = [...shipRows].sort((a, b) => reach(b) - reach(a) || new Date(a.created_at) - new Date(b.created_at))[0] || null
  const dgAll = digiRows
  const dgLive = dgAll.filter((d) => ![13, 15].includes(Number(d.order_status)))
  const dgUse = dgLive.length ? dgLive : dgAll
  const dgPushed = dgUse.filter((d) => d.order_status != null && ![1, 2].includes(Number(d.order_status)))
  const dg = [...dgUse].sort((a, b) => (Date.parse(b.shipping_time) || 0) - (Date.parse(a.shipping_time) || 0))[0] || null
  const dgFirst = [...dgPushed].filter((d) => d.order_time).sort((a, b) => Date.parse(a.order_time) - Date.parse(b.order_time))[0] || null
  const paysT = payRows.map((p) => ({ p, m: otPaidMoment(p.paid_at, p.payment_date, p.recorded_at) }))
    .filter((x) => x.m).sort((a, b) => Date.parse(a.m.at) - Date.parse(b.m.at))
  const pay = paysT[0]?.p || payRows[0] || null
  const inv = invRows[0] || null
  const po = poList[0] || null
  const tsiPo = poList.find((p) => p.supplier_name === 'TSI Transfers') || null
  const digiPo = poList.some((p) => /^digi/i.test(p.supplier_name || ''))

  const idx = mine.findIndex((x) => x.id === o.id)
  const startT = (mine[idx]?.bt ?? new Date(o.created_at).getTime()) - 3 * 86400000
  const nextT = mine[idx + 1] ? mine[idx + 1].bt : Infinity
  const fileFor = (type) => assets.find((a) => {
    if (a.asset_type !== type) return false
    const t = new Date(a.source_modified_at || a.created_at).getTime()
    return t >= startT && t < nextT
  }) || null
  const art = fileFor('artwork'), gang = fileFor('gangsheet')
  const tsi1 = tsiRows[0] || null
  const tsiSent = tsi1 ? [tsi1.po_doc_at, tsi1.gangsheet_at].filter(Boolean).map((x) => new Date(x).toISOString()).sort().pop() || tsi1.folder_created_at : null
  const tsiGang = tsiRows.map((h) => h.gangsheet_at).filter(Boolean).map((x) => new Date(x).toISOString()).sort()[0] || null

  const poEv = (re) => firstEv((e) => (e.module === 'Purchase Order' || e.module === 'Production') && re.test(e.current_status))
  const pushedEv = firstEv((e) => e.module === 'Purchase Order' && ((e.status_field === 'status' && /^sent$/i.test(e.current_status)) || (e.status_field === 'factory_status' && /^pushed$/i.test(e.current_status))))
  const prodEv = poEv(/^in production$/i)
  const poSentAt = [pushedEv?.occurred_at && new Date(pushedEv.occurred_at).toISOString(), po?.sent_at && new Date(po.sent_at).toISOString()].filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b))[0] || null
  const hist = (Array.isArray(ship?.tracking_history) ? ship.tracking_history : [])
    .filter((h) => h && h.status_date)
    .map((h) => ({ status: String(h.status || '').toUpperCase(), t: Date.parse(h.status_date), at: h.status_date }))
    .filter((h) => !Number.isNaN(h.t))
    .sort((a, b) => a.t - b.t)
  const hDelivered = hist.find((h) => h.status === 'DELIVERED') || null
  const ownParcels = new Set(shipRows.map((sh) => sh.id))
  const scans = evs.filter((e) => e.module === 'Shipment' && e.status_field === 'carrier_scan' && ownParcels.has(e.shipment_id))
    .map((e) => ({ s: String(e.current_status || ''), t: Date.parse(e.occurred_at), at: e.occurred_at, sid: e.shipment_id }))
    .filter((x) => !/label created|pre.?transit/i.test(x.s))
    .sort((a, b) => a.t - b.t)
  const sDelivered = scans.find((x) => /^delivered/i.test(x.s)) || null
  const shippedPo = poEv(/^shipped$/i)
  const dgShip = [...dgUse].filter((d) => d.shipping_time && (Number(d.order_status) === 12 || (!dgLive.length && Number(d.order_status) === 13)))
    .sort((a, b) => Date.parse(a.shipping_time) - Date.parse(b.shipping_time))[0] || null
  const digiShipped = dgShip ? new Date(dgShip.shipping_time).toISOString() : null
  const scanOf = (sh) => {
    const h = Array.isArray(sh.tracking_history) ? sh.tracking_history : []
    const t = h.filter((x) => x?.status_date && !['PRE_TRANSIT', 'UNKNOWN'].includes(String(x.status || '').toUpperCase()))
      .map((x) => Date.parse(x.status_date)).filter((x) => !Number.isNaN(x))
    if (t.length) return Math.min(...t)
    if (h.length) return null
    const e = scans.filter((x) => x.sid === sh.id).map((x) => x.t).filter((x) => !Number.isNaN(x))
    return e.length ? Math.min(...e) : null
  }
  const failed = (sh) => ['FAILURE', 'RETURNED', 'EXCEPTION'].includes(String(sh.status || '').toUpperCase())
    || otIsLost(sh.carrier_status, sh.substatus, sh.status_details)
  const scanAll = shipRows.map((sh) => ({ t: scanOf(sh), bad: failed(sh) })).filter((x) => x.t != null)
  const scanTimes = (scanAll.some((x) => !x.bad) ? scanAll.filter((x) => !x.bad) : scanAll).map((x) => x.t)
  const firstScan = scanTimes.length ? new Date(Math.min(...scanTimes)).toISOString() : null
  const lost = ship && otIsLost(ship.carrier_status, ship.substatus, ship.status_details) && !otDeliveredWithProof(ship.carrier_status, ship.status_details)
  let deliveredAt = lost ? null : hDelivered?.at || sDelivered?.at || (dg?.courier_delivered_at ? new Date(dg.courier_delivered_at).toISOString() : null) || null
  const moved = shipRows.filter((sh) => reach(sh) >= 2 && !['FAILURE', 'RETURNED', 'EXCEPTION'].includes(String(sh.status || '').toUpperCase()))
  let partDelivered = null, lastDateOnly = null
  if (moved.length > 1) {
    const doneAt = moved.map((sh) => {
      const h = (Array.isArray(sh.tracking_history) ? sh.tracking_history : [])
        .filter((x) => String(x?.status).toUpperCase() === 'DELIVERED' && x.status_date).map((x) => x.status_date).sort()[0]
      const e = evs.find((x) => x.shipment_id === sh.id && x.status_field === 'carrier_scan' && /^delivered/i.test(x.current_status || ''))
      const at = h || (e ? new Date(e.occurred_at).toISOString() : null)
      return at ? { at } : sh.delivered_date ? { day: String(sh.delivered_date instanceof Date ? sh.delivered_date.toISOString() : sh.delivered_date).slice(0, 10) } : null
    })
    if (doneAt.every(Boolean)) {
      const last = doneAt.sort((a, b) => (a.at || a.day + 'T23:59').localeCompare(b.at || b.day + 'T23:59')).pop()
      deliveredAt = last.at || null; lastDateOnly = last.day || null
    } else { partDelivered = `${doneAt.filter(Boolean).length} of ${moved.length} parcels delivered`; deliveredAt = null }
  }
  let shippedAt = digiShipped || (!tsiPo && !digiPo && !tsiRows.length ? shippedPo?.occurred_at : null) || firstScan || null
  if (shippedAt && firstScan && Date.parse(shippedAt) > Date.parse(firstScan)) shippedAt = firstScan
  const preAt = shippedAt
  const transitAt = firstScan
  const carrier = ship?.carrier ? String(ship.carrier).toUpperCase() : null
  let dtfPush = null
  if (!dgFirst?.order_time && (tsiSent || tsiPo)) {
    const at = tsiSent || tsiPo.sent_at || tsiPo.pushed_at || (tsiPo.order_day ? null : tsiPo.created_at)
    dtfPush = at ? otExact(at) : tsiPo.order_day ? otDayOnly(tsiPo.order_day) : null
    const capDay = firstScan ? shopDayOf(firstScan) : (!tsiSent && ship?.ship_date ? String(ship.ship_date instanceof Date ? ship.ship_date.toISOString() : ship.ship_date).slice(0, 10) : null)
    const pushDay = dtfPush && (dtfPush.date_only ? dtfPush.at.slice(0, 10) : shopDayOf(dtfPush.at))
    if (capDay && pushDay && pushDay > capDay) dtfPush = otDayOnly(capDay)
  }
  const tsiRef = tsiSent ? { by: 'TSI', ref: tsi1.folder_name } : { by: 'TSI', ref: tsiPo?.po_number }
  const tsiWorking = tsiSent || /sent|production|confirmed|approved|shipped|closed|delivered|received/i.test(tsiPo?.status || '')

  const raw = {
    payment: pay && { ...otPaidMoment(pay.paid_at, pay.payment_date, pay.recorded_at), by: pay.by_name, ref: pay.payment_number },
    invoice: inv && { ...otMoment(inv.created_at, inv.issue_date), by: inv.by_name, ref: inv.invoice_number },
    sales_order: { ...otMoment(o.created_at, o.order_date), by: o.created_by_name || o.agent_name, ref: o.order_number },
    pr_artwork: art && { ...otExact(art.source_modified_at || art.created_at), by: art.by_name, ref: 'Artwork file' },
    pr_gangsheet: gang ? { ...otExact(gang.source_modified_at || gang.created_at), by: gang.by_name, ref: 'Gangsheet file' }
      : tsiGang ? { ...otExact(tsiGang), by: 'TSI folder', ref: tsi1.folder_name } : null,
    po_issued: po ? { ...otMoment(po.created_at, po.order_date), by: po.by_name, ref: po.po_number }
      : tsiSent ? { ...otExact(tsiSent), by: 'TSI', ref: tsi1.folder_name } : null,
    // DIGI's factory name: PrintShop reads it from the DIGI grid (digi.grid.js
    // factories()), which is not reachable here — digi_orders.factory_name stands in.
    po_pushed: dgFirst?.order_time ? { ...otExact(new Date(dgFirst.order_time).toISOString()), by: dgFirst.factory_name || 'DIGI', ref: dgFirst.order_no }
      : dtfPush ? { ...dtfPush, ...tsiRef }
      : digiPo ? null
      : poSentAt ? { ...otExact(poSentAt), by: pushedEv?.changed_by_name || po?.supplier_name, ref: po?.po_number }
      : null,
    production: dtfPush && tsiWorking
      ? (dtfPush.date_only ? { ...dtfPush, ...tsiRef }
        : { ...otExact(new Date(Math.min(Date.parse(dtfPush.at) + OT_DTF_PRODUCTION_DELAY_MS, firstScan ? Math.max(Date.parse(firstScan), Date.parse(dtfPush.at)) : Infinity)).toISOString()), ...tsiRef })
      : (digiPo || dgAll.length) && ![5, 12, 13].includes(Number(dg?.order_status)) ? null
      : prodEv && { ...otExact(prodEv.occurred_at), by: prodEv.changed_by_name || po?.supplier_name, ref: po?.po_number },
    shipped: shippedAt ? { ...otExact(shippedAt), by: digiShipped ? (dgShip.factory_name || 'DIGI') : carrier || shippedPo?.changed_by_name, carrier,
      ref: digiShipped ? dgShip.order_no : ship?.shipment_number || po?.po_number } : null,
    pre_transit: preAt ? { ...otExact(preAt), by: carrier, carrier, ref: ship?.shipment_number } : null,
    transit: transitAt && { ...otExact(transitAt), by: carrier, carrier, ref: ship?.shipment_number },
    delivered: deliveredAt ? { ...otExact(deliveredAt), by: carrier, carrier, ref: moved.length > 1 ? `${moved.length} parcels` : ship?.shipment_number }
      : partDelivered ? null
      : lastDateOnly ? { ...otMoment(null, lastDateOnly), by: carrier, carrier, ref: `${moved.length} parcels` }
      : ship?.delivered_date && !lost ? { ...otMoment(null, ship.delivered_date), by: carrier, carrier, ref: ship.shipment_number } : null,
  }
  const orderStatus = String(o.status || '').toLowerCase()
  const poStatus = digiPo && !dgPushed.length ? '' : String(po?.status || '').toLowerCase()
  const shipStatus = String(ship?.status || '').toLowerCase()
  const passedByStatus = {
    po_pushed: ['sent', 'accepted', 'in production', 'shipped', 'partially received', 'received', 'closed'].includes(poStatus),
    production: ['in production', 'shipped', 'partially received', 'received', 'closed'].includes(poStatus) || ['in production', 'shipped', 'delivered'].includes(orderStatus)
      || [5, 12, 13].includes(Number(dg?.order_status)),
    shipped: ['shipped', 'partially received', 'received', 'closed'].includes(poStatus) || ['shipped', 'delivered'].includes(orderStatus),
    delivered: orderStatus === 'delivered' || shipStatus === 'delivered',
  }
  const late = new Set()
  let laterMin = Infinity
  for (let i = OT_STAGES.length - 1; i >= 0; i--) {
    const k = OT_STAGES[i].key
    const r = raw[k]
    if (!r?.at || r.date_only) continue
    const t = Date.parse(r.at)
    if (t > laterMin + 3600000) late.add(k)
    else if (k !== 'pr_artwork' && k !== 'pr_gangsheet') laterMin = Math.min(laterMin, t)
  }
  let furthest = -1
  OT_STAGES.forEach((s, i) => { if (raw[s.key]?.at || passedByStatus[s.key]) furthest = i })
  let nextIdx = furthest + 1
  const noGang = o.order_type === 'apparel'
  while (noGang && OT_STAGES[nextIdx]?.key === 'pr_gangsheet') nextIdx++

  const policy = otPolicyFor(policies, o.order_type)
  const timed = {}
  let prevAt = null, prevDateOnly = true, prevKey = null
  const startKeyOf = (rule) => (rule?.start && timed[rule.start] ? rule.start : prevKey)
  const startOf = (rule) => {
    const st = rule?.start && timed[rule.start]
    if (st) return st
    if (!prevAt) return null
    return prevDateOnly ? `${String(prevAt).slice(0, 10)}T12:00:00.000Z` : prevAt
  }
  const blank = { at: null, by: null, ref: null, duration_sec: null }
  const stages = OT_STAGES.map((s, i) => {
    const r = raw[s.key]
    const rule = policy.stages[s.key]
    if (r?.at) {
      const from = i === 0 ? null : startOf(rule)
      const isLate = late.has(s.key)
      const inOrder = from && !r.date_only && Date.parse(r.at) >= Date.parse(from)
      const duration = inOrder && !isLate ? otMeasure(rule, policy, Date.parse(from), Date.parse(r.at)) : null
      const cell = { key: s.key, state: 'done', tone: duration == null ? 'ok' : otToneFor(duration, rule, policy), at: r.at, date_only: r.date_only,
        duration_sec: duration, gap_from: duration == null ? null : startKeyOf(rule), by: r.by || null, carrier: r.carrier || null, ref: r.ref || null, late_record: isLate || undefined }
      if (!isLate) { prevAt = r.at; prevDateOnly = r.date_only; prevKey = s.key; if (!r.date_only) timed[s.key] = r.at }
      return cell
    }
    if (s.key === 'pr_gangsheet' && noGang) return { key: s.key, state: 'done', tone: 'ok', ...blank, date_only: true, untimed: true, na: true }
    if (i <= furthest) return { key: s.key, state: 'done', tone: 'ok', ...blank, date_only: true, untimed: true, incomplete: true }
    const from = i === nextIdx ? startOf(rule) : null
    if (from && rule?.active && rule.basis !== 'timestamp' && policy.active) {
      const waited = otMeasure(rule, policy, Date.parse(from), now)
      const t = otToneFor(waited, rule, policy)
      return { key: s.key, state: 'waiting', tone: t === 'ok' ? 'pending' : t, ...blank, date_only: false, duration_sec: waited }
    }
    return { key: s.key, state: 'pending', tone: 'pending', ...blank, date_only: false }
  })
  otFillGaps(stages, (k, sec) => otToneFor(sec, policy.stages[k], policy))
  return { stages, current: furthest >= 0 ? OT_STAGES[furthest].key : null, ship, carrier, partDelivered }
}

/** The trail as the CRM tab shows it: one row per stage, minutes, and a four-way SLA word. */
function orderTrailSteps(trail, now = Date.now()) {
  const label = Object.fromEntries(OT_STAGES.map((s) => [s.key, s.label]))
  const st = trail.stages
  const payCell = st.find((c) => c.key === 'payment')
  const earliest = st.filter((c) => c.at && !c.date_only).map((c) => c.at).sort()[0] || null
  // The whole order's time runs from the payment (detail()'s total_duration_sec).
  const firstAt = (payCell?.state === 'done' && payCell.at) || earliest
  const slaOf = (c) => (c.tone === 'delayed' || c.tone === 'critical' ? 'breached'
    : c.tone === 'warning' ? 'warning'
      : c.state === 'done' ? 'on_time' : 'pending')
  const mins = (sec) => (sec == null ? null : Math.round(sec / 60))
  const steps = st.map((c) => ({
    stage: c.key, label: label[c.key], state: c.state,
    at: c.at, date_only: !!c.date_only, owner: c.by || null, ref: c.ref || null,
    took_min: mins(c.duration_sec),
    // Time since the payment; a step recorded before it (an invoice sent first) has none.
    total_min: c.state === 'done' && c.at && !c.date_only && firstAt && Date.parse(c.at) >= Date.parse(firstAt)
      ? Math.round((Date.parse(c.at) - Date.parse(firstAt)) / 60000) : null,
    sla: slaOf(c), current: c.key === trail.current, waiting: c.state === 'waiting',
    incomplete: !!c.incomplete, na: !!c.na, late_record: !!c.late_record, from_stage: c.gap_from || null,
  }))
  const delivered = st.find((c) => c.key === 'delivered')
  const endAt = delivered?.state === 'done' && delivered.at ? delivered.at : new Date(now).toISOString()
  const RANK = { on_time: 0, pending: 0, warning: 1, breached: 2 }
  return {
    steps,
    summary: {
      current_stage: trail.current, current_label: trail.current ? label[trail.current] : 'Not started',
      total_min: firstAt ? Math.max(0, Math.round((Date.parse(endAt) - Date.parse(firstAt)) / 60000)) : null,
      delivered: !!(delivered?.state === 'done'),
      worst_sla: steps.reduce((w, s) => (RANK[s.sla] > RANK[w] ? s.sla : w), 'on_time'),
      part_delivered: trail.partDelivered || null,
    },
  }
}

// Where the parcel goes — shipToOf() of orderTrail.service.js, without its ZIP
// and title-casing helpers (zipDistance / titleCase are not reachable here).
function otShipTo(sh, p, o) {
  const line = (...parts) => parts.map((v) => (v == null ? '' : String(v).trim())).filter(Boolean)
  if (sh && (sh.ship_to_street || sh.ship_to_city)) {
    let street = sh.ship_to_street ? String(sh.ship_to_street).trim() : ''
    const cut = sh.ship_to_city ? street.toLowerCase().replace(/-/g, ' ').indexOf(`, ${String(sh.ship_to_city).toLowerCase().replace(/-/g, ' ')}`) : -1
    if (cut > 0) street = street.slice(0, cut)
    return { name: sh.ship_to_name || null, street: street || null,
      place: line(sh.ship_to_city, line(sh.ship_to_state, sh.ship_to_zip).join(' ')).join(', ') || null, source: 'shipment' }
  }
  if (p && (p.receiver_address || p.receiver_city)) {
    // Country on its own line whenever the data has it (DIGI's receiver_country).
    return { name: null, street: line(p.receiver_address, p.receiver_address2).join(', ') || null,
      place: line(p.receiver_city, line(p.receiver_province, p.receiver_post_code).join(' ')).join(', ') || null,
      country: p.receiver_country ? String(p.receiver_country).trim() || null : null,
      source: 'digi' }
  }
  if (o?.shipping_address) return { name: o.shipping_name || null, street: null, place: String(o.shipping_address).trim(), source: 'order' }
  return null
}

/** The Production and Shipping card — detail()'s per-PO parcel reading, for the order's main parcel. */
function orderTrailShipping({ order: o, pos = [], ships = [], trailShip = null }) {
  const used = new Set()
  const perPo = pos.map((p) => {
    const mine = ships.filter((sh) => !used.has(sh.id) && (sh.po_id === p.id || (p.digi_tracking && sh.tracking_number && sh.tracking_number === p.digi_tracking)))
    mine.forEach((sh) => used.add(sh.id))
    const sh = mine[0] || null
    const addrShip = sh || (pos.length === 1 && ships.length === 1 ? ships[0] : null)
    return { p, sh, ship_to: otShipTo(addrShip, p, o),
      courier: sh?.carrier || p.digi_courier || null, service: sh?.service_type || null,
      tracking_number: sh?.tracking_number || p.digi_tracking || null, status: sh?.status || p.digi_status || null,
      shipment_number: sh?.shipment_number || null, eta: String(sh?.eta || p.digi_eta || '').slice(0, 10) || null }
  })
  const loose = ships.filter((sh) => !used.has(sh.id))
  // The trail's own parcel first; a PO with a tracking number next; a parcel filed
  // against the order (not a PO) before a PO that has none.
  const pick = perPo.find((x) => trailShip && x.sh?.id === trailShip.id) || perPo.find((x) => x.tracking_number)
    || (loose.length ? null : perPo[0]) || null
  const lone = !pick && (loose.find((sh) => trailShip && sh.id === trailShip.id) || loose[0])
  const main = pick || (lone ? { sh: lone, ship_to: otShipTo(lone, null, o), courier: lone.carrier || null, service: lone.service_type || null,
    tracking_number: lone.tracking_number || null, status: lone.status || null, shipment_number: lone.shipment_number || null,
    eta: String(lone.eta || '').slice(0, 10) || null } : null)
  // estimateFor(): the carrier's own expected day, latest of all parcels. PrintShop's
  // history-based estimate (median of 180 days of delivered orders) is not ported.
  const carrierEta = [...perPo.map((x) => x.eta), ...loose.map((sh) => String(sh.eta || '').slice(0, 10) || null)].filter(Boolean).sort().pop() || null
  return {
    ship_to: main?.ship_to || otShipTo(null, null, o),
    courier: main?.courier || null, service: main?.service || null,
    tracking_number: main?.tracking_number || null,
    tracking_url: main?.tracking_number ? trackingUrl(main.courier, main.tracking_number) : null,
    status: main?.status || null, shipment_number: main?.shipment_number || null,
    parcels: ships.length,
    // Straight-line miles need PrintShop's ZIP table (zipDistance.js) — not here.
    distance_miles: null,
    est_delivery: carrierEta ? { at: carrierEta, date_only: true, source: 'carrier' } : null,
  }
}

/** Read-only: which PrintShop customer this chat is — resolveCustomerId() without its writes. */
async function otCustomerId(co, existing) {
  if (existing && await isLiveCustomer(existing)) return existing
  const psid = String(co.legacy_id || '').includes(':') ? String(co.legacy_id).split(':')[1] : null
  if (psid) {
    const r = await dbQuery(
      `SELECT id FROM public.customers WHERE (facebook_id = $1 OR instagram_id = $1) AND deleted_at IS NULL
        ORDER BY created_at LIMIT 1`, [psid]).catch(() => ({ rows: [] }))
    if (r.rows[0]?.id) return r.rows[0].id
  }
  const legacyId = co.legacy_id || String(co.conversation_id)
  const r1 = await dbQuery(
    `SELECT l.customer_id FROM public.leads l JOIN public.customers c ON c.id = l.customer_id AND c.deleted_at IS NULL
      WHERE l.id = $1`, [stableUuidFromText(`crm:${legacyId}`)]).catch(() => ({ rows: [] }))
  if (r1.rows[0]?.customer_id) return r1.rows[0].customer_id
  const r2 = await dbQuery(`SELECT id FROM public.customers WHERE id = $1 AND deleted_at IS NULL`,
    [stableUuidFromText(`crm-customer:${co.customer_id || legacyId}`)]).catch(() => ({ rows: [] }))
  return r2.rows[0]?.id || null
}

/** The chat's sales order: the pointer the Sales Order tab wrote, else the customer's latest live order. */
async function otFindOrder(conversationId) {
  const co = await resolveIds(conversationId)
  if (!co) return { order_id: null, reason: 'Conversation not found' }
  const lead = await findLead(co)
  const x = lead?.extra || {}
  if (x.printshop_order_id) {
    const r = await dbQuery(`SELECT id FROM public.orders WHERE id::text = $1 AND deleted_at IS NULL`, [String(x.printshop_order_id)])
    if (r.rows[0]) return { order_id: r.rows[0].id, matched_by: 'link' }
  }
  const customerId = await otCustomerId(co, x.printshop_customer_id || null)
  if (!customerId) return { order_id: null, reason: 'This chat is not linked to a PrintShop customer yet.' }
  const r = await dbQuery(
    `SELECT id FROM public.orders WHERE customer_id = $1 AND deleted_at IS NULL AND status NOT IN ('Draft', 'Cancelled')
      ORDER BY COALESCE(order_date, created_at::date) DESC, created_at DESC LIMIT 1`, [customerId])
  if (!r.rows[0]) return { order_id: null, reason: 'This customer has no sales order yet.' }
  return { order_id: r.rows[0].id, matched_by: 'customer_latest' }
}

const OT_CUSTOMER_NAME = `COALESCE(NULLIF(CASE WHEN LOWER(TRIM(c.name)) = LOWER(TRIM(COALESCE(c.company_name, ''))) THEN '' ELSE TRIM(c.name) END, ''), NULLIF(TRIM(CONCAT_WS(' ', c.first_name, c.middle_name, c.last_name)), ''), NULLIF(TRIM(c.name), ''), NULLIF(TRIM(c.company_name), ''), NULLIF(TRIM(c.company), ''))`
const otMissingTable = (err) => { if (err.code === '42P01') return { rows: [] }; throw err }
// An optional source (every query but the order itself): a missing table or column, or
// any other failure, leaves that source empty instead of failing the whole tab.
const otOptional = (label) => (err) => {
  console.warn(`[order-trail] optional source "${label}" skipped:`, err?.code || '', err?.message || err)
  return { rows: [] }
}

/** Every row orderTrail.service.js reads for one order, SELECT only, same SQL with public. tables. */
async function orderTrailRows(id) {
  const ids = [id]
  const { rows: [order] } = await dbQuery(
    `SELECT o.id, o.order_number, o.order_date, o.created_at, o.status, o.order_type::text AS order_type,
            o.customer_id, o.invoice_id, ${OT_CUSTOMER_NAME} AS customer_name,
            COALESCE(u.name, ca.name, cr.name) AS agent_name, cr.name AS created_by_name,
            o.total, o.subtotal, o.shipping_charges, o.rush_services, o.discount_amt, o.tax_amt,
            o.payment_status, o.amount_paid,
            NULLIF(BTRIM(o.shipping_name), '') AS shipping_name, NULLIF(BTRIM(o.shipping_address), '') AS shipping_address,
            (SELECT string_agg(DISTINCT i.invoice_number, ', ') FROM public.invoices i
              WHERE i.deleted_at IS NULL AND (i.id = o.invoice_id OR i.order_id = o.id)) AS invoice_numbers
       FROM public.orders o
       LEFT JOIN public.customers c ON c.id = o.customer_id
       LEFT JOIN public.users u ON u.id = o.assigned_to
       LEFT JOIN public.users ca ON ca.id = c.assigned_agent_id
       LEFT JOIN public.users cr ON cr.id = o.created_by
      WHERE o.id = $1 AND o.deleted_at IS NULL`, [id])
  if (!order) return null
  const custIds = order.customer_id ? [order.customer_id] : []
  // The order's business day, as computeOrderTrail() reads it (YYYY-MM-DD).
  const orderDay = String(order.order_date instanceof Date ? order.order_date.toISOString() : order.order_date || (order.created_at instanceof Date ? order.created_at.toISOString() : order.created_at) || '').slice(0, 10) || new Date().toISOString().slice(0, 10)
  const [policies, items, payments, invoices, pos, shipments, events, assets, siblings, tsi, digi, poCards] = await Promise.all([
    otLoadPolicies(),
    dbQuery(
      `SELECT * FROM (
         SELECT 'apparel' AS kind, a.sort_order, NULLIF(CONCAT_WS(' · ', NULLIF(split_part(COALESCE(a.style_description, a.item, a.model, ''), '|', 1), ''),
                  NULLIF(a.color, ''), NULLIF(a.size, '')), '') AS name, a.catalog_sku AS sku, a.qty, a.amount
           FROM public.order_items_apparel a WHERE a.order_id = $1
         UNION ALL
         SELECT 'dtf', d.sort_order, NULLIF(CONCAT_WS(' · ', COALESCE(NULLIF(d.artwork_name, ''), 'DTF Transfer'),
                  CASE WHEN d.width_inches IS NOT NULL AND d.height_inches IS NOT NULL THEN d.width_inches || '×' || d.height_inches || ' in' ELSE NULLIF(d.size, '') END), ''),
                d.artwork_no, d.qty, d.amount
           FROM public.order_items_dtf d WHERE d.order_id = $1
         UNION ALL
         SELECT 'gangsheet', g.sort_order, CONCAT_WS(' · ', 'Gang Sheet', NULLIF(g.size, '')), NULL, g.qty, g.amount
           FROM public.order_items_gangsheet g WHERE g.order_id = $1
       ) x ORDER BY kind, sort_order NULLS LAST`, [id]).catch(otOptional('items')),
    dbQuery(
      `SELECT DISTINCT ON (oid, p.id) oid, p.id, p.payment_number, p.paid_at, p.payment_date, p.created_at AS recorded_at, ru.name AS by_name
         FROM (
           SELECT p.id AS pid, p.order_id AS oid FROM public.payments p WHERE p.order_id = ANY($1::uuid[])
           UNION SELECT pa.payment_id, pa.order_id FROM public.payment_allocations pa WHERE pa.order_id = ANY($1::uuid[])
           UNION SELECT p.id, o.id FROM public.payments p JOIN public.orders o ON o.invoice_id = p.invoice_id WHERE o.id = ANY($1::uuid[])
         ) link
         JOIN public.payments p ON p.id = link.pid
         LEFT JOIN public.users ru ON ru.id = p.recorded_by
        WHERE NOT COALESCE(p.is_internal, false)
        ORDER BY oid, p.id`, [ids]).catch(otOptional('payments')),
    dbQuery(
      `SELECT DISTINCT ON (oid) oid, i.id, i.invoice_number, i.created_at, i.issue_date, iu.name AS by_name
         FROM (
           SELECT o.id AS oid, o.invoice_id AS iid FROM public.orders o WHERE o.id = ANY($1::uuid[]) AND o.invoice_id IS NOT NULL
           UNION SELECT i.order_id, i.id FROM public.invoices i WHERE i.order_id = ANY($1::uuid[])
         ) link
         JOIN public.invoices i ON i.id = link.iid AND i.deleted_at IS NULL
         LEFT JOIN public.users iu ON iu.id = i.created_by
        ORDER BY oid, i.created_at ASC`, [ids]).catch(otOptional('invoices')),
    dbQuery(
      `SELECT link.oid, po.id, po.po_number, po.status::text AS status, po.created_at, po.order_date, po.order_date::text AS order_day, po.sent_at, po.pushed_at,
              pu.name AS by_name, s.name AS supplier_name
         FROM (
           SELECT po.order_id AS oid, po.id AS pid FROM public.purchase_orders po WHERE po.order_id = ANY($1::uuid[])
           UNION SELECT poo.order_id, poo.po_id FROM public.po_orders poo WHERE poo.order_id = ANY($1::uuid[])
         ) link
         JOIN public.purchase_orders po ON po.id = link.pid AND po.deleted_at IS NULL
         LEFT JOIN public.users pu ON pu.id = po.created_by
         LEFT JOIN public.suppliers s ON s.id = po.supplier_id
        ORDER BY link.oid, po.created_at ASC`, [ids]).catch(otOptional('purchase orders')),
    dbQuery(
      `SELECT * FROM (
       SELECT DISTINCT ON (s.id) COALESCE(s.order_id, po.order_id, poo.order_id) AS oid, s.id, s.shipment_number, s.carrier,
              s.ship_date, s.created_at, s.delivered_date, COALESCE(s.tracking_status, s.status::text) AS status,
              s.tracking_history, s.tracking_status AS carrier_status, s.substatus, s.status_details, s.label_status
         FROM public.shipments s
         LEFT JOIN public.purchase_orders po ON po.id = COALESCE(s.po_id, s.from_po_id)
         LEFT JOIN public.po_orders poo ON poo.po_id = po.id
        WHERE s.deleted_at IS NULL AND NOT COALESCE(s.is_return, false)
          AND (s.order_id = ANY($1::uuid[]) OR po.order_id = ANY($1::uuid[]) OR poo.order_id = ANY($1::uuid[]))
        ORDER BY s.id) own
       UNION ALL
       SELECT DISTINCT so.order_id AS oid, s.id, s.shipment_number, s.carrier, s.ship_date, s.created_at, s.delivered_date,
              COALESCE(s.tracking_status, s.status::text) AS status, s.tracking_history,
              s.tracking_status AS carrier_status, s.substatus, s.status_details, s.label_status
         FROM public.shipment_orders so
         JOIN public.shipments s ON s.id = so.shipment_id AND s.deleted_at IS NULL AND NOT COALESCE(s.is_return, false)
        WHERE so.order_id = ANY($1::uuid[]) AND so.order_id IS DISTINCT FROM s.order_id
       UNION ALL
       SELECT DISTINCT h1.order_id AS oid, s.id, s.shipment_number, s.carrier, s.ship_date, s.created_at, s.delivered_date,
              COALESCE(s.tracking_status, s.status::text) AS status, s.tracking_history,
              s.tracking_status AS carrier_status, s.substatus, s.status_details, s.label_status
         FROM public.dtf_tsi_history h1
         JOIN public.dtf_tsi_history h2 ON h2.folder_name = h1.folder_name AND h2.order_id IS NOT NULL AND h2.order_id <> h1.order_id
         JOIN public.shipments s ON s.order_id = h2.order_id AND s.deleted_at IS NULL AND NOT COALESCE(s.is_return, false)
        WHERE h1.order_id = ANY($1::uuid[]) AND (h1.tsi_key LIKE '%+%' OR h2.tsi_key LIKE '%+%')
          AND NOT EXISTS (SELECT 1 FROM public.shipments s3 WHERE s3.order_id = h1.order_id AND s3.deleted_at IS NULL)`, [ids]).catch(otOptional('shipments')),
    dbQuery(
      `SELECT se.order_id, se.purchase_order_id, se.shipment_id, se.module, se.status_field,
              se.current_status, se.occurred_at, se.changed_by_name
         FROM public.status_events se
        WHERE se.event_type = 'STATUS_CHANGE' AND se.current_status IS NOT NULL
          AND (se.order_id = ANY($1::uuid[])
               OR se.purchase_order_id IN (SELECT id FROM public.purchase_orders WHERE order_id = ANY($1::uuid[])
                                           UNION SELECT po_id FROM public.po_orders WHERE order_id = ANY($1::uuid[]))
               OR se.shipment_id IN (SELECT id FROM public.shipments WHERE order_id = ANY($1::uuid[])))
          AND se.module IN ('Purchase Order', 'Production', 'Shipment', 'Sales Orders')
        ORDER BY se.occurred_at ASC`, [ids]).catch(otOptional('status events')),
    custIds.length ? dbQuery(
      `SELECT av.customer_id, av.asset_type, av.source_modified_at, av.created_at,
              COALESCE(du.name, av.sender_name) AS by_name
         FROM public.artwork_vault_assets av
         LEFT JOIN public.users du ON du.id = av.designer_id
        WHERE av.customer_id = ANY($1::uuid[])
          AND ((av.asset_type = 'artwork' AND av.production_ready) OR av.asset_type = 'gangsheet')
        ORDER BY COALESCE(av.source_modified_at, av.created_at) ASC`, [custIds]).catch(otOptional('artwork assets')) : { rows: [] },
    // Only this order and the ones placed around/after it matter (the trail ends at
    // the customer's NEXT order), so the SQL keeps those and caps the list.
    custIds.length ? dbQuery(
      `SELECT id, customer_id, created_at, order_date FROM public.orders
        WHERE customer_id = ANY($1::uuid[]) AND deleted_at IS NULL AND status NOT IN ('Draft', 'Cancelled')
          AND (id = $2 OR COALESCE(order_date, created_at::date) >= $3::date - 7)
        ORDER BY (id = $2) DESC, COALESCE(order_date, created_at::date), created_at
        LIMIT 200`, [custIds, id, orderDay]).catch(otOptional('sibling orders')) : { rows: [] },
    dbQuery(
      `SELECT h.order_id, h.po_id, h.folder_name, h.web_url, h.folder_created_at, h.po_doc_at, h.gangsheet_at, h.label_at
         FROM public.dtf_tsi_history h
        WHERE h.order_id = ANY($1::uuid[])
           OR h.po_id IN (SELECT id FROM public.purchase_orders WHERE order_id = ANY($1::uuid[])
                          UNION SELECT po_id FROM public.po_orders WHERE order_id = ANY($1::uuid[]))
        ORDER BY COALESCE(h.po_doc_at, h.folder_created_at)`, [ids]).catch(otOptional('tsi history')),
    dbQuery(
      `SELECT * FROM (
       SELECT DISTINCT ON (d.order_no) COALESCE(d.order_id, po.order_id, poo.order_id) AS oid, d.order_no, d.order_status,
              d.shipping_time, d.courier, d.tracking_number, d.courier_status, d.courier_delivered_at, d.factory_name, d.order_time
         FROM public.digi_orders d
         LEFT JOIN public.purchase_orders po ON po.id = d.po_id
         LEFT JOIN public.po_orders poo ON poo.po_id = d.po_id
        WHERE d.order_id = ANY($1::uuid[]) OR po.order_id = ANY($1::uuid[]) OR poo.order_id = ANY($1::uuid[])
        ORDER BY d.order_no) own
       UNION ALL
       SELECT l.order_id AS oid, d.order_no, d.order_status, d.shipping_time, d.courier, d.tracking_number, d.courier_status,
              d.courier_delivered_at, d.factory_name, d.order_time
         FROM public.digi_order_links l JOIN public.digi_orders d ON d.order_no = l.order_no
        WHERE l.order_id = ANY($1::uuid[])`, [ids]).catch(otOptional('digi orders')),
    // detail()'s per-PO reading, for the PO numbers and the shipping card.
    dbQuery(
      `SELECT po.id, po.po_number, po.status::text AS status, s.name AS supplier_name,
              digi.order_no AS digi_order_no, digi.courier AS digi_courier, digi.tracking_number AS digi_tracking,
              digi.courier_status_text AS digi_status, digi.courier_eta::text AS digi_eta,
              digi.receiver_address, digi.receiver_address2, digi.receiver_city, digi.receiver_province, digi.receiver_post_code, digi.receiver_country
         FROM (
           SELECT po.id FROM public.purchase_orders po WHERE po.order_id = $1
           UNION SELECT poo.po_id FROM public.po_orders poo WHERE poo.order_id = $1
         ) link
         JOIN public.purchase_orders po ON po.id = link.id AND po.deleted_at IS NULL
         LEFT JOIN public.suppliers s ON s.id = po.supplier_id
         LEFT JOIN LATERAL (
           SELECT d.order_no, d.courier, d.tracking_number, d.courier_status_text, d.courier_eta,
                  d.receiver_address, d.receiver_address2, d.receiver_city, d.receiver_province, d.receiver_post_code, d.receiver_country
             FROM public.digi_orders d WHERE d.po_id = po.id OR (d.order_id = $1 AND d.po_id IS NULL)
                OR d.order_no IN (SELECT l.order_no FROM public.digi_order_links l WHERE l.po_id = po.id)
            ORDER BY (d.po_id = po.id) DESC, d.order_time DESC NULLS LAST LIMIT 1
         ) digi ON TRUE
        ORDER BY po.created_at`, [id]).catch(otOptional('po cards')),
  ])
  // An apparel order with no DIGI order of its own: the unlinked ones placed lately (needDigi).
  const ownDigi = digi.rows.some((d) => d.oid === id)
  const looseDigi = order.order_type === 'apparel' && !ownDigi ? (await dbQuery(
    `SELECT d.order_no, d.order_status, d.shipping_time, d.courier, d.tracking_number, d.courier_status, d.courier_delivered_at,
            d.factory_name, d.consignee_name, d.order_time
       FROM public.digi_orders d WHERE d.po_id IS NULL AND d.order_id IS NULL AND COALESCE(d.order_status, 0) <> 13
        AND d.order_time > NOW() - INTERVAL '120 days'
        -- computeOrderTrail() only takes one placed 3 days before .. 14 days after the order's day.
        AND d.order_time >= $1::date - INTERVAL '4 days' AND d.order_time <= $1::date + INTERVAL '15 days'
      ORDER BY d.order_time DESC
      LIMIT 200`, [orderDay]).catch(otOptional('unlinked digi orders'))).rows : []
  const { rows: ships } = await dbQuery(
    `SELECT s.id, s.shipment_number, COALESCE(s.po_id, s.from_po_id) AS po_id, s.carrier, s.service_type,
            NULLIF(s.tracking_number, '') AS tracking_number,
            CASE WHEN s.status::text = 'Picked Up' THEN 'Picked Up'
                 WHEN UPPER(COALESCE(s.tracking_status, '')) = 'FAILURE' AND COALESCE(s.status_details, '') ~* 'proof of delivery' THEN 'Delivered'
                 WHEN UPPER(COALESCE(s.tracking_status, '')) = 'FAILURE' AND COALESCE(s.substatus, '') ~* '\\mlost\\M' THEN 'Lost'
                 ELSE COALESCE(s.tracking_status, CASE WHEN s.status::text = 'Pending' AND NULLIF(s.tracking_number, '') IS NOT NULL THEN 'PRE_TRANSIT' END,
                     s.status::text) END AS status, s.ship_date, s.delivered_date,
            NULLIF(BTRIM(s.recipient_name), '') AS ship_to_name, NULLIF(BTRIM(s.address), '') AS ship_to_street,
            NULLIF(BTRIM(s.ship_to_city), '') AS ship_to_city, NULLIF(BTRIM(s.ship_to_state), '') AS ship_to_state,
            NULLIF(BTRIM(s.ship_to_postal_code), '') AS ship_to_zip,
            COALESCE(s.estimated_delivery, s.original_eta)::text AS eta
       FROM public.shipments s
      WHERE s.deleted_at IS NULL AND (s.order_id = $1 OR COALESCE(s.po_id, s.from_po_id) = ANY($2::uuid[]))
      ORDER BY s.created_at`, [id, poCards.rows.map((p) => p.id)]).catch(otOptional('shipping card'))
  return { order, policies, items: items.rows, payments: payments.rows, invoices: invoices.rows, pos: pos.rows,
    shipments: shipments.rows, events: events.rows, assets: assets.rows, siblings: siblings.rows, tsi: tsi.rows,
    digi: digi.rows, looseDigi, poCards: poCards.rows, ships }
}

/** The whole tab's answer, from the rows — pure, so it can be tested without a database. */
function orderTrailView(rows, { now = Date.now(), matchedBy = null } = {}) {
  const o = rows.order
  const items = rows.items.map((r) => ({ name: String(r.name || (r.kind === 'dtf' ? 'DTF Transfer' : 'Item')).replace(/\s+/g, ' ').trim(),
    sku: r.sku || null, qty: Number(r.qty || 0), amount: Number(r.amount || 0) }))
  const num = (v) => Number(v || 0)
  const order = {
    id: o.id, order_number: o.order_number, order_date: o.order_date, status: o.status, order_type: o.order_type,
    customer_name: o.customer_name, agent_name: o.agent_name,
    invoice_numbers: o.invoice_numbers || null,
    po_numbers: rows.poCards.map((p) => p.po_number).filter(Boolean).join(', ') || null,
    product_type: o.order_type === 'apparel' ? 'DTF Custom Apparel' : 'DTF Transfers',
    item_count: items.length, total_qty: items.reduce((a, x) => a + x.qty, 0),
    items,
    totals: { subtotal: num(o.subtotal), shipping: num(o.shipping_charges), rush: num(o.rush_services),
      discount: num(o.discount_amt), tax: num(o.tax_amt), total: num(o.total) },
    payment: { status: o.payment_status || null, amount_paid: num(o.amount_paid), balance: Math.max(0, num(o.total) - num(o.amount_paid)) },
    matched_by: matchedBy,
  }
  // PrintShop's trail leaves Draft and Cancelled orders out.
  if (['Draft', 'Cancelled'].includes(o.status)) {
    return { order, shipping: orderTrailShipping({ order: o, pos: rows.poCards, ships: rows.ships }), steps: [], summary: null,
      trail_note: `A ${String(o.status).toLowerCase()} order has no trail.` }
  }
  const trail = computeOrderTrail({ orderId: o.id, order: o, policies: rows.policies, now, payments: rows.payments, invoices: rows.invoices,
    pos: rows.pos, shipments: rows.shipments, events: rows.events, assets: rows.assets, siblings: rows.siblings,
    tsi: rows.tsi, digi: rows.digi, looseDigi: rows.looseDigi })
  const { steps, summary } = orderTrailSteps(trail, now)
  return { order, shipping: orderTrailShipping({ order: o, pos: rows.poCards, ships: rows.ships, trailShip: trail.ship }), steps, summary, generated_at: new Date(now).toISOString() }
}

/* ── Notifications page (owner, 23 Nov 2026: "open it the way PrintShop does") ──
   A faithful, READ-ONLY port of PrintShop's backend/src/modules/notifications/
   notifications.feed.js — rowsFor(), feed() and setRead() — so the CRM's
   /notifications page shows exactly the rows, columns and cards PrintShop's
   Notifications page shows. Same tables, same SQL (with public. prefixes), same
   wording maps. Every column was checked against the live decoinks_db.

   What is NOT ported, and why:
   • withTasks()/createTask() — the Task Management link lives behind PrintShop's
     own integration secret (orderTrail.taskApp.js → /api/integration/*). The CRM
     never holds that secret, so `task` is always null here and the page's
     "Create task" is disabled with a note (see src/pages/Notifications.jsx).
   • digi.grid factories(): the factory is DIGI's warehouse, else the label's
     sender (shape() in digi.grid.js); its last-resort "first courier scan
     state" guess is skipped, those rows keep "DIGI". */
const NF_UUID = /^[0-9a-f-]{36}$/i
const NF_KIND = {
  workflow_rule: 'Status Change', workflow_customer_message: 'Status Change', payment_received: 'Status Change',
  delivered: 'Status Change', digi_shipped: 'Status Change', claim: 'Status Change',
  stuck: 'SLA Alert', order_trail_sla: 'SLA Alert', invoice_due: 'SLA Alert',
  order_trail_health: 'Alert', reconcile: 'Alert', test: 'Test',
}
const NF_MODULE = {
  payment_received: 'Payments', delivered: 'Shipping', stuck: 'Shipping', digi_shipped: 'Purchase Order',
  claim: 'Claims', invoice_due: 'Invoices', order_trail_sla: 'Order Trail', order_trail_health: 'Order Trail',
  reconcile: 'System', test: 'System',
}
const NF_MODULE_OF_EVENT = {
  Shipment: 'Shipping', 'Purchase Order': 'Purchase Order', 'Sales Orders': 'Sales Orders', Invoice: 'Invoices',
  Quotations: 'Quotations', Payments: 'Payments', Design: 'Design & Artwork', 'CRM / LMS': 'CRM / LMS', QA: 'Production',
  Production: 'Production', Claims: 'Claims',
}
const NF_SOURCE_KIND = { system: 'System', manual: 'Manual', user: 'Manual', integration: 'Integration', webhook: 'Integration', sync: 'Integration' }
const NF_NOUN = {
  Shipping: 'Shipment', 'Purchase Order': 'Purchase order', 'Sales Orders': 'Sales order', Invoices: 'Invoice',
  Quotations: 'Quotation', Payments: 'Payment', 'Design & Artwork': 'Artwork', 'CRM / LMS': 'Lead', Production: 'Production', Claims: 'Claim',
}
const NF_DEPT = {
  Shipping: 'Logistics', 'Purchase Order': 'Production', Production: 'Production', 'Design & Artwork': 'Design', 'CRM / LMS': 'CRM',
  Payments: 'Finance', Invoices: 'Finance', 'Sales Orders': 'Sales', Quotations: 'Sales', Claims: 'Support', 'Order Trail': 'Operations', System: 'System',
}
const NF_OPEN = /not |no scan|pending|partial|due|overdue|breach|warning|lost|fail|exception|attention|held|return|reject|cancel|review|out for|transit|in production|draft|processing|initiated|new lead|accepted|arrived|departed|label|audit/i
const NF_DONE = /deliver|complete|received|paid|verified|approved|closed|resolved|picked up|ready|done|shipped|sent|confirmed|pushed|refunded/i
const nfStateOf = (s) => (!s || NF_OPEN.test(s) ? 'in_progress' : NF_DONE.test(s) ? 'completed' : 'in_progress')
const NF_CODE = { PRE_TRANSIT: 'Pre-Transit', TRANSIT: 'In Transit', DELIVERED: 'Delivered', RETURNED: 'Returned', FAILURE: 'Failure', UNKNOWN: 'Unknown' }
const nfPretty = (s) => (s == null || s === '' ? s : NF_CODE[s] || (/^[a-z]/.test(s) ? s[0].toUpperCase() + s.slice(1) : s))
const nfSecs = (a, b) => (a && b && Date.parse(b) >= Date.parse(a) ? Math.round((Date.parse(b) - Date.parse(a)) / 1000) : null)
// digi.grid.js shape(): the label's sender is the factory, unless it is the shop itself.
const NF_SHOP_CITIES = ['CORONA']
const nfTitleCase = (s) => String(s || '').toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())

/** rowsFor() of notifications.feed.js — every notification in [from, to] the person may see, one row per event. */
async function nfRowsFor(user, { from, to }) {
  const admin = user.role === 'Admin'
  const { rows } = await dbQuery(
    `SELECT n.dedupe_key, n.type, MIN(n.id) AS id, MAX(n.title) AS title, MAX(n.body) AS body, MAX(n.link) AS link,
            MIN(n.created_at) AS created_at, array_agg(DISTINCT n.user_id) AS users,
            MAX(n.id) FILTER (WHERE n.user_id = $1) AS my_id,
            BOOL_OR(n.user_id = $1) AS mine,
            BOOL_OR(n.user_id = $1 AND n.read_at IS NULL) AS my_unread,
            MAX(n.read_at) FILTER (WHERE n.user_id = $1) AS my_read_at
       FROM public.notifications n
      WHERE n.created_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Karachi')
        AND n.created_at <  (($3::date + 1)::timestamp AT TIME ZONE 'Asia/Karachi')
        AND ($4::boolean OR n.user_id = $1)
      GROUP BY n.dedupe_key, n.type
      ORDER BY MIN(n.created_at) DESC`, [user.id, from, to, admin])

  const evIds = new Set(), msgIds = new Set(), payIds = new Set(), tracks = new Set(), digiNos = new Set()
  const claimIds = new Set(), invIds = new Set(), slaSubjects = new Set(), healthParcels = new Set(), tsiKeys = new Set()
  for (const r of rows) {
    const k = String(r.dedupe_key || '').split(':')
    if (r.type === 'workflow_rule' && /^\d+$/.test(k[2] || '')) evIds.add(k[2])
    if (r.type === 'workflow_customer_message' && /^\d+$/.test(k[1] || '')) msgIds.add(k[1])
    if (r.type === 'payment_received' && NF_UUID.test(k[1] || '')) payIds.add(k[1])
    if ((r.type === 'delivered' || r.type === 'stuck') && k[1]) tracks.add(k[1])
    if (r.type === 'digi_shipped' && k[1]) digiNos.add(k.slice(1).join(':'))
    if (r.type === 'claim' && NF_UUID.test(k[1] || '')) claimIds.add(k[1])
    if (r.type === 'invoice_due' && NF_UUID.test(k[1] || '')) invIds.add(k[1])
    if (r.type === 'order_trail_sla' && k[2]) slaSubjects.add(k[2])
    if (r.type === 'order_trail_health' && NF_UUID.test(k[2] || '')) (/^parcel_/.test(k[1]) ? healthParcels : slaSubjects).add(k[2])
    if (r.type === 'order_trail_health' && k[1] === 'tsi_unlinked' && k[2]) tsiKeys.add(k.slice(2).join(':'))
  }
  const q = async (sql, list) => (list.size ? (await dbQuery(sql, [[...list]])).rows : [])
  const msgs = await q(`SELECT id::text, event_id, customer_name, channels, body, status, module, handled_by, handled_at, agent_ids, created_at
         FROM public.workflow_customer_messages WHERE id = ANY($1::bigint[])`, msgIds)
  msgs.forEach((m) => { if (m.event_id) evIds.add(String(m.event_id)) })
  const [events, pays, ships, digis, claims, invs, slaOrders, parcels, folders, users] = await Promise.all([
    q(`SELECT se.id::text, se.module, se.customer_name, COALESCE(se.order_number, o.order_number) AS order_number,
              se.po_number, se.quote_number, se.invoice_number, se.lead_number, se.shipment_number, se.claim_number,
              se.previous_status, se.current_status, se.changed_by_name, se.changed_by_type, se.occurred_at, se.duration_previous_sec,
              COALESCE(se.order_id, po.order_id) AS order_id, se.purchase_order_id
         FROM public.status_events se
         LEFT JOIN public.orders o ON o.id = se.order_id
         LEFT JOIN public.purchase_orders po ON po.id = se.purchase_order_id
        WHERE se.id = ANY($1::bigint[])`, evIds),
    q(`SELECT p.id::text, p.payment_number, p.amount, p.payment_method, p.paid_via, u.name AS recorded_by,
              COALESCE(c.name, p.customer_name, p.received_from_name) AS customer, o.order_number, o.id AS order_id,
              COALESCE(i.sent_at, i.created_at) AS asked_at, COALESCE(p.paid_at, p.created_at) AS paid_at
         FROM public.payments p LEFT JOIN public.customers c ON c.id = p.customer_id LEFT JOIN public.orders o ON o.id = p.order_id
         LEFT JOIN public.users u ON u.id = p.recorded_by LEFT JOIN public.invoices i ON i.id = p.invoice_id
        WHERE p.id = ANY($1::uuid[])`, payIds),
    q(`SELECT DISTINCT ON (s.tracking_number) s.tracking_number, s.shipment_number, s.carrier, o.order_number, o.id AS order_id,
              COALESCE(c.name, s.customer_name, s.recipient_name) AS customer,
              (SELECT MIN(se.occurred_at) FROM public.status_events se WHERE se.tracking_number = s.tracking_number) AS label_at,
              (SELECT MIN(se.occurred_at) FROM public.status_events se WHERE se.tracking_number = s.tracking_number
                  AND COALESCE(se.current_status, '') !~* 'label|pre.?transit|pending') AS first_scan_at
         FROM public.shipments s LEFT JOIN public.orders o ON o.id = s.order_id LEFT JOIN public.customers c ON c.id = o.customer_id
        WHERE s.deleted_at IS NULL AND s.tracking_number = ANY($1::text[]) ORDER BY s.tracking_number, s.created_at DESC`, tracks),
    q(`SELECT d.order_no, COALESCE(d.factory_name, 'DIGI') AS factory, d.factory_name, d.label_from_city, d.label_from_state,
              p.po_number, o.order_number, o.id AS order_id,
              COALESCE(c.name, d.consignee_name) AS customer, d.order_time, d.shipping_time
         FROM public.digi_orders d LEFT JOIN public.purchase_orders p ON p.id = d.po_id
         LEFT JOIN public.orders o ON o.id = COALESCE(d.order_id, p.order_id) LEFT JOIN public.customers c ON c.id = o.customer_id
        WHERE d.order_no = ANY($1::text[])`, digiNos),
    q(`SELECT cl.id::text, cl.claim_number, cl.status, c.name AS customer, o.order_number, o.id AS order_id
         FROM public.claims cl LEFT JOIN public.customers c ON c.id = cl.customer_id LEFT JOIN public.orders o ON o.id = cl.order_id
        WHERE cl.id = ANY($1::uuid[])`, claimIds),
    q(`SELECT i.id::text, i.invoice_number, i.status, COALESCE(c.name, i.customer_name) AS customer, o.order_number, o.id AS order_id
         FROM public.invoices i LEFT JOIN public.customers c ON c.id = i.customer_id LEFT JOIN public.orders o ON o.id = i.order_id
        WHERE i.id = ANY($1::uuid[])`, invIds),
    q(`SELECT o.id::text, o.order_number, c.name AS customer FROM public.orders o LEFT JOIN public.customers c ON c.id = o.customer_id
        WHERE o.id::text = ANY($1::text[])`, slaSubjects),
    q(`SELECT s.id::text, o.id AS order_id, o.order_number, COALESCE(c.name, s.customer_name, s.recipient_name) AS customer
         FROM public.shipments s LEFT JOIN public.orders o ON o.id = s.order_id LEFT JOIN public.customers c ON c.id = o.customer_id
        WHERE s.id::text = ANY($1::text[])`, healthParcels),
    q(`SELECT h.tsi_key, COALESCE(c.name, h.doc_customer) AS customer, o.order_number, o.id AS order_id
         FROM public.dtf_tsi_history h LEFT JOIN public.orders o ON o.id = h.order_id LEFT JOIN public.customers c ON c.id = o.customer_id
        WHERE h.tsi_key = ANY($1::text[])`, tsiKeys).catch(() => []),
    dbQuery(`SELECT id, name, role FROM public.users`).then((r) => new Map(r.rows.map((u) => [u.id, u]))),
  ])
  const by = (list, key) => new Map(list.map((x) => [String(x[key]), x]))
  const E = by(events, 'id'), M = by(msgs, 'id'), PY = by(pays, 'id'), S = by(ships, 'tracking_number'), D = by(digis, 'order_no')
  const C = by(claims, 'id'), I = by(invs, 'id'), O = by(slaOrders, 'id'), HP = by(parcels, 'id'), TF = by(folders, 'tsi_key')
  for (const d of digis) {
    const labelFactory = d.label_from_city && d.label_from_state && !NF_SHOP_CITIES.includes(String(d.label_from_city).toUpperCase())
      ? `${nfTitleCase(d.label_from_city)}, ${String(d.label_from_state).toUpperCase()}` : null
    d.factory = d.factory_name || labelFactory || d.factory
  }

  const out = rows.map((r) => {
    const k = String(r.dedupe_key || '').split(':')
    const base = {
      id: String(r.my_id || r.id), key: r.dedupe_key, at: r.created_at, type: r.type,
      kind: NF_KIND[r.type] || 'Alert', module: NF_MODULE[r.type] || 'System',
      title: r.title, description: r.body, link: r.link,
      customer: null, customer_kind: null, order_number: null, po_number: null, reference: null, order_id: null,
      previous_status: null, current_status: null, changed_by: null, source: null,
      recipients: (r.users || []).map((id) => users.get(id)).filter(Boolean).map((u) => ({ name: u.name, kind: 'Internal', role: u.role })),
      message: null, channels: null,
      read: r.mine ? !r.my_unread : null, read_at: r.my_read_at, mine: !!r.mine,
      activity: null, activity_type: 'Activity', state: null, duration_sec: null, owner: null, owner_dept: null,
    }
    const ev = (e) => e && Object.assign(base, {
      module: NF_MODULE_OF_EVENT[e.module] || e.module || base.module,
      customer: e.customer_name, customer_kind: e.lead_number && !e.order_number ? 'Lead' : 'Customer',
      order_number: e.order_number, po_number: e.po_number, order_id: e.order_id,
      reference: e.order_number || e.po_number || e.invoice_number || e.quote_number || e.shipment_number || e.claim_number || e.lead_number,
      previous_status: e.previous_status, current_status: e.current_status,
      changed_by: e.changed_by_name || (e.changed_by_type === 'carrier' ? 'Carrier' : 'System'),
      source: NF_SOURCE_KIND[String(e.changed_by_type || '').toLowerCase()] || (e.changed_by_type === 'carrier' ? 'Integration' : 'System'),
      duration_sec: e.duration_previous_sec != null ? Number(e.duration_previous_sec) : null,
    })
    switch (r.type) {
      case 'workflow_rule': {
        ev(E.get(k[2]))
        const cur = nfPretty(base.current_status)
        base.activity = `${NF_NOUN[base.module] || base.module} ${/^delivered$/i.test(cur || '') ? 'delivered' : `moved to ${String(cur || 'a new status').toLowerCase()}`}`
        if (base.source === 'Manual') base.activity_type = 'Task Completion'
        break
      }
      case 'workflow_customer_message': {
        const m = M.get(k[1])
        if (m) {
          ev(E.get(String(m.event_id)))
          base.recipients = [{ name: m.customer_name, kind: 'Customer', role: null }]
          base.message = m.body; base.channels = m.channels
          if (!base.customer) base.customer = m.customer_name
          const done = m.status === 'sent' || !!m.handled_at
          const agent = users.get(m.handled_by) || (m.agent_ids || []).map((id) => users.get(id)).find(Boolean)
          Object.assign(base, {
            module: 'CRM / LMS', activity: done ? 'Customer follow-up completed' : 'Customer follow-up due', activity_type: 'Task Completion',
            previous_status: null, current_status: done ? 'Completed' : 'Pending',
            duration_sec: done ? nfSecs(m.created_at, m.handled_at) : null,
            owner: agent?.name || null, owner_dept: 'CRM',
          })
        }
        break
      }
      case 'payment_received': {
        const p = PY.get(k[1])
        if (p) Object.assign(base, { customer: p.customer, customer_kind: 'Customer', order_number: p.order_number, order_id: p.order_id,
          reference: p.payment_number, previous_status: 'Pending', current_status: 'Received',
          changed_by: p.recorded_by || p.paid_via || p.payment_method || 'System', source: p.recorded_by ? 'Manual' : 'Integration',
          duration_sec: nfSecs(p.asked_at, p.paid_at) })
        if (!base.customer) base.customer = String(r.body || '').split(' · ')[0].trim() || null
        Object.assign(base, { activity: 'Payment received', activity_type: 'Task Completion' })
        break
      }
      case 'delivered': case 'stuck': {
        const s = S.get(k[1])
        Object.assign(base, s ? { customer: s.customer, customer_kind: 'Customer', order_number: s.order_number, order_id: s.order_id, reference: s.shipment_number }
          : { reference: k[1], customer: String(r.title || '').split(' — ')[1] || null, customer_kind: 'Customer' },
          r.type === 'delivered'
            ? { previous_status: 'In Transit', current_status: 'Delivered', changed_by: s?.carrier || 'Carrier', source: 'Integration',
              activity: 'Shipment delivered', duration_sec: nfSecs(s?.first_scan_at || s?.label_at, r.created_at) }
            : { previous_status: 'Label Created', current_status: 'No scan 3+ days', changed_by: 'Tracking check', source: 'System',
              activity: 'Shipment not scanned for 3+ days', duration_sec: nfSecs(s?.label_at, r.created_at) })
        break
      }
      case 'digi_shipped': {
        const d = D.get(k.slice(1).join(':'))
        Object.assign(base, { customer: d?.customer || null, customer_kind: 'Customer', order_number: d?.order_number || null, order_id: d?.order_id || null,
          po_number: d?.po_number || null, reference: d?.po_number || k.slice(1).join(':'),
          previous_status: 'In Production', current_status: 'Shipped', changed_by: d?.factory || 'DIGI', source: 'Integration',
          activity: 'Factory shipped the order', duration_sec: nfSecs(d?.order_time, d?.shipping_time || r.created_at) })
        break
      }
      case 'claim': {
        const c = C.get(k[1])
        if (c) Object.assign(base, { customer: c.customer, customer_kind: 'Customer', order_number: c.order_number, order_id: c.order_id,
          reference: c.claim_number, previous_status: null, current_status: c.status, changed_by: 'Customer', source: 'Manual' })
        base.activity = 'Claim raised'
        break
      }
      case 'invoice_due': {
        const i = I.get(k[1])
        if (i) Object.assign(base, { customer: i.customer, customer_kind: 'Customer', order_number: i.order_number, order_id: i.order_id,
          reference: i.invoice_number, previous_status: 'Due', current_status: 'Overdue', changed_by: 'Due-date check', source: 'System' })
        base.activity = 'Invoice overdue'
        break
      }
      case 'order_trail_sla': {
        const o = O.get(k[2])
        Object.assign(base, { customer: o?.customer || null, customer_kind: 'Customer', order_number: o?.order_number || null, order_id: o?.id || null,
          reference: o?.order_number || null, previous_status: 'In SLA', current_status: k[1] === 'breach' ? 'SLA Breached' : 'SLA Warning',
          changed_by: 'SLA Monitor', source: 'System', activity: k[1] === 'breach' ? 'SLA breached' : 'SLA warning' })
        break
      }
      case 'order_trail_health': {
        const ref = /\b(TSI[- ]\d{6}-\d+|ORD-\d{4}-\d+|PAY-\d{4}-\d+|SHP-\d{4}-\d+|PO-\d{4}-\d+)/.exec(r.title || '')
        const o = k[1] === 'tsi_unlinked' ? TF.get(k.slice(2).join(':')) : (/^parcel_/.test(k[1]) ? HP : O).get(k[2])
        Object.assign(base, { reference: ref ? ref[1] : null, current_status: 'Needs attention', changed_by: 'Health check', source: 'System',
          activity: 'Order needs attention', customer: o?.customer || String(r.body || '').split(' · ')[0].trim() || null, customer_kind: 'Customer',
          order_number: o?.order_number || null, order_id: o?.order_id || (o && !/^parcel_/.test(k[1]) ? o.id : null) })
        break
      }
      case 'shipbot_draft': case 'carrier_action': {
        const who = String(r.title || '').split(' — ')
        const body = String(r.body || '')
        const ord = /\b(ORD-\d{4}-\d+)\b/.exec(body), shp = /\b(SHP-\d{4}-\d+)\b/.exec(body)
        const trk = /\b(1Z[0-9A-Z]{16}|\d{12,34})\b/.exec(body)
        Object.assign(base, {
          customer: who.length > 1 ? who[who.length - 1].trim() || null : null, customer_kind: 'Customer',
          order_number: ord ? ord[1] : null, reference: shp ? shp[1] : (trk ? trk[1] : ord ? ord[1] : null), tracking_number: trk ? trk[1] : null,
          changed_by: r.type === 'shipbot_draft' ? 'Shipping bot' : 'Carrier', source: r.type === 'shipbot_draft' ? 'System' : 'Integration',
          current_status: r.type === 'shipbot_draft' ? 'Ready to send' : 'Needs attention',
          activity: who.slice(0, -1).join(' — ') || null })
        break
      }
      case 'reconcile':
        Object.assign(base, { changed_by: 'Overnight check', source: 'System', current_status: 'Needs review', activity: 'Overnight check' })
        break
      case 'audit':
        Object.assign(base, { changed_by: 'Audit', source: 'System', current_status: 'Needs review', activity: 'Audit found critical problems' })
        break
      default:
        Object.assign(base, { changed_by: 'System', source: 'System', current_status: r.type === 'test' ? 'Sent' : null,
          activity: r.type === 'test' ? 'Test notification' : null })
    }
    base.previous_status = nfPretty(base.previous_status)
    base.current_status = nfPretty(base.current_status)
    base.activity = base.activity || String(r.title || '').split(' — ')[0]
    base.state = nfStateOf(base.current_status)
    base.owner = base.owner || base.changed_by
    base.owner_dept = base.owner_dept || NF_DEPT[base.module] || 'System'
    return base
  })

  // Rows that name an order or a parcel but not the order's id: the order from its number, else its parcel.
  const loose = out.filter((r) => !r.order_id && (r.order_number || r.tracking_number || /^SHP-/.test(r.reference || '')))
  if (loose.length) {
    const nums = new Set(loose.map((r) => r.order_number).filter(Boolean))
    const keys = new Set(loose.flatMap((r) => [r.tracking_number, /^SHP-/.test(r.reference || '') ? r.reference : null]).filter(Boolean))
    const [byNo, byParcel] = await Promise.all([
      q(`SELECT o.order_number, o.id::text AS order_id, c.name AS customer FROM public.orders o LEFT JOIN public.customers c ON c.id = o.customer_id
          WHERE o.deleted_at IS NULL AND o.order_number = ANY($1::text[])`, nums),
      q(`SELECT DISTINCT ON (k) k, o.order_number, o.id::text AS order_id, COALESCE(c.name, s.customer_name, s.recipient_name) AS customer
           FROM public.shipments s CROSS JOIN LATERAL (VALUES (BTRIM(s.tracking_number)), (s.shipment_number)) v(k)
           LEFT JOIN public.orders o ON o.id = s.order_id AND o.deleted_at IS NULL LEFT JOIN public.customers c ON c.id = o.customer_id
          WHERE s.deleted_at IS NULL AND k = ANY($1::text[]) ORDER BY k, s.created_at DESC`, keys),
    ])
    const N = by(byNo, 'order_number'), K = by(byParcel, 'k')
    for (const r of loose) {
      const hit = (r.order_number && N.get(r.order_number)) || (r.tracking_number && K.get(r.tracking_number)) || K.get(r.reference || '') || null
      if (!hit) continue
      r.order_id = hit.order_id || r.order_id
      r.order_number = r.order_number || hit.order_number || null
      r.customer = r.customer || hit.customer || null
    }
  }
  for (const r of out) delete r.tracking_number

  // The PO numbers of each order, for rows that name only the order.
  const need = new Set(out.filter((r) => r.order_id && !r.po_number).map((r) => String(r.order_id)))
  if (need.size) {
    const pos = await q(`SELECT order_id::text, string_agg(po_number, ', ' ORDER BY created_at) AS po
                           FROM public.purchase_orders WHERE deleted_at IS NULL AND order_id::text = ANY($1::text[]) GROUP BY order_id`, need)
    const P = by(pos, 'order_id')
    for (const r of out) if (r.order_id && !r.po_number) r.po_number = P.get(String(r.order_id))?.po || null
  }
  // withTasks() is not reachable from the CRM (see the note above): no task link.
  for (const r of out) r.task = null
  return out
}

/** feed() of notifications.feed.js — filters, cards and paging, unchanged. */
async function nfFeed(user, query = {}) {
  const DATE = /^\d{4}-\d{2}-\d{2}$/
  const today = new Date(Date.now() + 5 * 3600000).toISOString().slice(0, 10)
  const from = DATE.test(query.from || '') ? query.from : today
  const to = DATE.test(query.to || '') ? query.to : today
  let all = await nfRowsFor(user, { from, to })
  // "Last hour" and the like: a window ending now, inside the day range.
  const hours = Number(query.hours)
  if (hours > 0 && hours <= 72) all = all.filter((r) => Date.parse(r.at) >= Date.now() - hours * 3600000)

  const s = String(query.search || '').trim().toLowerCase()
  const inScope = (r) => (!query.module || r.module === query.module)
    && (!query.recipient || r.recipients.some((p) => p.name === query.recipient))
    && (!s || [r.title, r.activity, r.description, r.customer, r.order_number, r.po_number, r.reference, r.previous_status, r.current_status,
      r.changed_by, r.owner, r.task?.taskNo, ...r.recipients.map((p) => p.name)].some((v) => String(v || '').toLowerCase().includes(s)))
  const scoped = all.filter(inScope)
  // Each card counts within every other filter; the activity type and status filters are the cards' own.
  const cards = {
    all: scoped.length,
    unread: scoped.filter((r) => r.read === false).length,
    status_changes: scoped.filter((r) => r.kind === 'Status Change').length,
    sla_alerts: scoped.filter((r) => r.kind === 'SLA Alert').length,
    activities: scoped.filter((r) => r.activity_type === 'Activity').length,
    task_completions: scoped.filter((r) => r.activity_type === 'Task Completion').length,
    in_progress: scoped.filter((r) => r.state === 'in_progress').length,
    completed: scoped.filter((r) => r.state === 'completed').length,
  }
  let rows = scoped
  if (query.kind) rows = rows.filter((r) => r.kind === query.kind)
  if (query.activity) rows = rows.filter((r) => r.activity_type === query.activity)
  if (query.state) rows = rows.filter((r) => r.state === query.state)
  if (query.read === 'unread') rows = rows.filter((r) => r.read === false)
  if (query.read === 'read') rows = rows.filter((r) => r.read === true)
  if (query.sort === 'asc') rows = [...rows].reverse()

  const page = Math.max(1, parseInt(query.page, 10) || 1)
  // Export takes every row in the filters, not one page.
  const limit = query.export ? Math.max(rows.length, 1) : Math.min(100, Math.max(1, parseInt(query.limit, 10) || 10))
  return {
    rows: rows.slice((page - 1) * limit, page * limit), total: rows.length, page, limit, from, to, cards,
    unread_total: (await dbQuery(`SELECT COUNT(*)::int n FROM public.notifications WHERE user_id = $1 AND read_at IS NULL`, [user.id])).rows[0].n,
    options: {
      modules: [...new Set(all.map((r) => r.module))].sort(),
      kinds: [...new Set(all.map((r) => r.kind))].sort(),
      recipients: [...new Set(all.flatMap((r) => r.recipients.map((p) => p.name)).filter(Boolean))].sort(),
    },
  }
}

/** setRead() of notifications.feed.js — read / unread on the person's own copies only (every copy of that event). */
async function nfSetRead(userId, ids, read) {
  const list = (Array.isArray(ids) ? ids : []).filter((id) => /^\d+$/.test(String(id))).slice(0, 500)
  if (!list.length) return 0
  const { rowCount } = await dbQuery(
    `UPDATE public.notifications SET read_at = ${read ? 'COALESCE(read_at, NOW())' : 'NULL'}
      WHERE user_id = $1 AND dedupe_key IN (SELECT dedupe_key FROM public.notifications WHERE id = ANY($2::bigint[]))`,
    [userId, list])
  return rowCount
}

export function printshopRoutes({ authRequired }) {
  const router = Router()
  const wrap = (fn) => (req, res) => fn(req, res).catch((e) =>
    res.status(e.status || 500).json({
      error: e.message,
      ...(e.code ? { code: e.code } : {}),
      ...(e.details ? { details: e.details } : {}),
      ...(e.psMessage && e.psMessage !== e.message ? { message: e.psMessage } : {}),
    }))

  router.use(authRequired)

  /** Is the bridge usable at all? The panel greys its buttons out if not. */
  router.get('/health', wrap(async (_req, res) => {
    res.json({ configured: Boolean(API && SECRET) })
  }))

  /* ── Customers ─────────────────────────────────────────────────────────── */

  router.get('/customers', wrap(async (req, res) => {
    res.json({ data: await printshop(`/api/crm/customers?search=${encodeURIComponent(req.query.search || '')}`) })
  }))

  router.get('/customers/:id', wrap(async (req, res) => {
    res.json({ data: await printshop(`/api/crm/customers/${encodeURIComponent(req.params.id)}`) })
  }))

  /**
   * Give the customer the shipping/billing address Printshop asks for before a
   * quotation, invoice or sales order (customer_address_required). Printshop adds
   * only the types still missing and never touches one already on file.
   */
  router.post('/customers/:id/addresses', wrap(async (req, res) => {
    const pick = (v) => (typeof v === 'string' || (v && typeof v === 'object') ? v : undefined)
    res.status(201).json({ data: await printshop(`/api/crm/customers/${encodeURIComponent(req.params.id)}/addresses`, {
      method: 'POST',
      body: {
        shipping: pick(req.body?.shipping),
        billing: pick(req.body?.billing),
        billing_same_as_shipping: req.body?.billing_same_as_shipping === true,
        agent_email: req.user?.email || '',
      },
    }) })
  }))

  /**
   * What to prefill that dialog with when the form itself holds no address: the
   * address on this customer's latest invoice, else on their latest quotation.
   * Same database, read directly.
   */
  router.get('/customers/:id/address-hint', wrap(async (req, res) => {
    const id = String(req.params.id || '')
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return res.json({ data: null })
    const { rows } = await dbQuery(
      `SELECT * FROM (
         (SELECT 'invoice' AS source, i.invoice_number AS number, i.shipping_address, i.billing_address, i.created_at
            FROM public.invoices i
           WHERE i.customer_id = $1 AND i.deleted_at IS NULL AND COALESCE(btrim(i.shipping_address), '') <> ''
           ORDER BY i.created_at DESC LIMIT 1)
         UNION ALL
         (SELECT 'quotation', q.quote_number, q.shipping_address, q.billing_address, q.created_at
            FROM public.quotations q
           WHERE q.customer_id = $1 AND q.deleted_at IS NULL AND COALESCE(btrim(q.shipping_address), '') <> ''
           ORDER BY q.created_at DESC LIMIT 1)
       ) x ORDER BY (source = 'invoice') DESC LIMIT 1`, [id]).catch(() => ({ rows: [] }))
    const r = rows[0]
    res.json({ data: r ? { source: r.source, number: r.number, shipping: r.shipping_address || '', billing: r.billing_address || '' } : null })
  }))

  /**
   * Create a customer with no conversation behind it.
   *
   * The Payment Link page in the sidebar is not inside a chat, so there is no
   * conversation to stamp a PSID onto — unlike the lead-panel create below. The
   * agent types a name for a brand-new buyer and Printshop mints the customer so
   * a link can belong to someone. Printshop still refuses a duplicate name (409);
   * we hand back who is already on file so the page can offer to use them instead.
   */
  router.post('/customers', wrap(async (req, res) => {
    let customer
    try {
      customer = await printshop('/api/crm/customers', {
        method: 'POST',
        body: { ...req.body, source: req.body?.source || 'CRM Payment Link', agent_email: req.user?.email || '' },
      })
    } catch (e) {
      const existing = e.status === 409 ? await customerOnFileByName(req.body?.name).catch(() => null) : null
      if (!existing) throw e
      return res.status(409).json({ error: e.message, existing })
    }
    res.status(201).json({ data: customer })
  }))

  /**
   * The lead becomes a customer.
   *
   * Printshop mints the customer number and refuses a duplicate name; the CRM
   * only remembers which customer this conversation turned into, so the quote
   * screen can auto-fill from it the way the Printshop screen does.
   */
  router.post('/customers/:cid', wrap(async (req, res) => {
    // Stamp the chat's social id (PSID) onto the customer so it is permanently
    // findable from this conversation, even if the saved pointer is ever lost.
    const co = await resolveIds(req.params.cid).catch(() => null)
    const psid = String(co?.legacy_id || '').includes(':') ? String(co.legacy_id).split(':')[1] : null
    const social = psid
      ? (String(co.legacy_id).startsWith('ig:') ? { instagram_id: psid } : { facebook_id: psid })
      : {}
    let customer
    try {
      customer = await printshop('/api/crm/customers', {
        method: 'POST',
        body: { ...req.body, ...social, agent_email: req.user?.email || '' },
      })
    } catch (e) {
      // Refused as a duplicate name: say who is already on file, so the panel
      // can offer to link this chat to them instead of dead-ending.
      const existing = e.status === 409 ? await customerOnFileByName(req.body?.name).catch(() => null) : null
      if (!existing) throw e
      return res.status(409).json({ error: e.message, existing })
    }
    await writeLink(req.params.cid, { printshop_customer_id: customer.id })
    res.status(201).json({ data: customer })
  }))

  /**
   * This chat is a customer already on file — a repeat buyer. Point the
   * conversation at them instead of creating anyone. The Printshop lead row gets
   * the same link, so Submit/Complete adopts this customer rather than minting a
   * CUST-CRM- duplicate.
   */
  router.post('/customers/:cid/link', wrap(async (req, res) => {
    const customerId = String(req.body?.customer_id || '')
    if (!customerId || !(await isLiveCustomer(customerId))) {
      const e = new Error('That customer is not on file any more.'); e.status = 404; throw e
    }
    const co = await resolveIds(req.params.cid)
    if (!co) { const e = new Error('Conversation not found'); e.status = 404; throw e }
    await writeLink(req.params.cid, { printshop_customer_id: customerId })
    const leadKeyId = stableUuidFromText(`crm:${co.legacy_id || String(req.params.cid)}`)
    await dbQuery(
      `UPDATE public.leads SET customer_id = $1, updated_at = now() WHERE id = $2`,
      [customerId, leadKeyId]).catch(() => {})
    const customer = await printshop(`/api/crm/customers/${encodeURIComponent(customerId)}`)
    res.json({ data: customer })
  }))

  /* ── Quotations ────────────────────────────────────────────────────────── */

  /**
   * Everything the quote screen needs to open: what this conversation is already
   * linked to, the Printshop customer record (which is what auto-fills the form,
   * exactly as picking a customer does in Printshop), and the CRM's own captured
   * values as the fallback for a lead that is not a customer yet.
   */
  /* Chat ke composer ke upar wali patti: kaam kis cheez par ruka hai.
     Sirf teen baatein, aur teenon maqami — poora lead bundle aur Printshop ki
     bairuni call is ke liye bohat mehngi hai, aur ye har chat khulne par
     chalti hai. Khane wahi tarteeb se parhe jate hain jaise Lead panel parhta
     hai, warna shipping ka zip "khali" lagta aur chip hamesha dikhti rehti. */
  /* Receipt tab — is customer ki aayi hui raqmein, nayi pehle. */
  router.get('/receipts/:cid', wrap(async (req, res) => {
    const link = await readLink(req.params.cid)
    const waiting = await waitingPayments(req.params.cid, link.customer_id).catch((e) => {
      console.warn('[receipts] waiting payments:', e.message); return []
    })
    if (!link.customer_id) return res.json({ data: { payments: [], waiting, can_link: false } })
    const r = await dbQuery(
      `SELECT p.id, p.payment_number, p.amount, p.paid_at, p.payment_method, p.paid_via,
              p.received_from_name, p.sender_bank_name, p.sender_account_last4,
              p.reference_no, p.transaction_id, p.notes, p.status, p.invoice_id, p.order_id,
              i.invoice_number
         FROM public.payments p
         LEFT JOIN public.invoices i ON i.id = p.invoice_id
        WHERE p.customer_id = $1
          AND p.is_internal IS NOT TRUE          -- andaruni adjustment customer ki raseed nahi
          AND p.merged_into_id IS NULL           -- jo doosri me mila di gayi, wo do baar na gine
        ORDER BY p.paid_at DESC NULLS LAST
        LIMIT 100`, [link.customer_id])
    // CRM ne joda ho aur abhi invoice/order par na laga ho to agent Undo kar sakta hai
    // (Printshop yahi shart khud bhi dobara jaanchta hai).
    const payments = r.rows.map((p) => {
      const last = String(p.notes || '').trim().split('\n').pop() || ''
      return { ...p, can_undo: last.startsWith('Linked to') && last.includes('from the CRM by') && !p.invoice_id && !p.order_id }
    })
    res.json({ data: { payments, waiting, can_link: true } })
  }))

  /* Bina customer wali payment ko is chat ke Printshop customer se jodna (13 Nov 2026).
     QR code / PayPal.Me / Zelle ki raqam Printshop me "kisi ki nahi" ban kar aati hai
     aur jab tak Printshop ka staff na jode (1–45 ghante), yahan nazar nahi aati thi.
     Likhna Printshop ka kaam hai — /api/crm/payments/:id/link wahi payments.update
     chalata hai jo Printshop ki apni screen; yahan sirf kaun-sa customer, yeh batate hain. */
  router.post('/receipts/:cid/link', wrap(async (req, res) => {
    const paymentId = String(req.body?.payment_id || '')
    const link = await readLink(req.params.cid)
    if (!link.customer_id) return res.status(400).json({ error: 'This chat has no Printshop customer yet — create one in the Customer tab first.' })
    const out = await printshop(`/api/crm/payments/${encodeURIComponent(paymentId)}/link`, {
      method: 'POST', body: { customer_id: link.customer_id, agent_email: req.user?.email || '' },
    })
    res.json({ data: out })
  }))
  router.post('/receipts/:cid/unlink', wrap(async (req, res) => {
    const paymentId = String(req.body?.payment_id || '')
    const link = await readLink(req.params.cid)
    if (!link.customer_id) return res.status(400).json({ error: 'This chat has no Printshop customer.' })
    const out = await printshop(`/api/crm/payments/${encodeURIComponent(paymentId)}/unlink`, {
      method: 'POST', body: { customer_id: link.customer_id, agent_email: req.user?.email || '' },
    })
    res.json({ data: out })
  }))

  /* ── Printshop ki khabrein (ghanti) ──────────────────────────────────────
     Payment, shipped, delivered, stuck, claim — sab Printshop ka apna nizam
     banata hai. Yahan sirf parh kar CRM ki ghanti me dikhayi jati hain. */

  // CRM ka agent Printshop me kaun hai — email se. Ek baar dekh kar yaad rakh
  // lete hain: ye har minute chalne wali poll par chalta hai.
  // Printshop ke app ka pata — khabar ka raasta isi ke aage lagta hai.
  const PS_WEB = (process.env.PRINTSHOP_WEB_URL || 'https://printshop.decoinkssuite.com')
    .replace(/\/+$/, '')
  const psUserCache = new Map()
  const PS_MISS_RETRY = 5 * 60 * 1000   // naya agent Printshop me bane to CRM use dekh le
  async function psUserId(email) {
    const key = String(email || '').trim().toLowerCase()
    if (!key) return null
    const hit = psUserCache.get(key)
    if (hit && (hit.id || Date.now() - hit.at < PS_MISS_RETRY)) return hit.id
    // Two active accounts on one email are no match at all — never an arbitrary pick.
    const id = await dbQuery(
      `SELECT id FROM public.users WHERE LOWER(email) = $1 AND is_active IS NOT FALSE ORDER BY id LIMIT 2`, [key])
      .then((r) => (r.rows.length === 1 ? r.rows[0].id : null)).catch(() => null)
    psUserCache.set(key, { id, at: Date.now() })
    return id
  }

  router.get('/notifications', wrap(async (req, res) => {
    const uid = await psUserId(req.user?.email)
    if (!uid) return res.json({ rows: [], unread: 0, linked: false })
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20))
    const [rows, unread] = await Promise.all([
      dbQuery(
        `SELECT id, type, title, body, link, created_at, read_at
           FROM public.notifications WHERE user_id = $1
          ORDER BY created_at DESC, id DESC LIMIT $2`, [uid, limit]).then((r) => r.rows),
      dbQuery(
        `SELECT COUNT(*)::int n FROM public.notifications WHERE user_id = $1 AND read_at IS NULL`,
        [uid]).then((r) => r.rows[0]?.n || 0),
    ])
    res.json({ rows, unread, linked: true, base: PS_WEB })
  }))

  router.post('/notifications/read-all', wrap(async (req, res) => {
    const uid = await psUserId(req.user?.email)
    if (uid) {
      await dbQuery(
        `UPDATE public.notifications SET read_at = NOW() WHERE user_id = $1 AND read_at IS NULL`, [uid])
    }
    res.json({ ok: true })
  }))

  router.post('/notifications/:id/read', wrap(async (req, res) => {
    const uid = await psUserId(req.user?.email)
    // Sirf apni hi khabar par nishan — id kisi aur ki ho to kuch nahi hota.
    if (uid && /^\d+$/.test(String(req.params.id))) {
      await dbQuery(
        `UPDATE public.notifications SET read_at = NOW()
          WHERE user_id = $1 AND id = $2 AND read_at IS NULL`, [uid, req.params.id])
    }
    res.json({ ok: true })
  }))

  /* ── Notifications page (CRM /notifications, 23 Nov 2026) ─────────────────
     PrintShop's own Notifications page, read through the same tables (see
     nfFeed above). Who the agent is in PrintShop comes from the email, as for
     the bell; PrintShop's rule then applies unchanged: its Admins see every
     event, everyone else what was sent to them. The only writes are PrintShop's
     own page's: read / unread on this person's own copies. */
  // Role and is_active are read again every 5 minutes: a user deactivated in PrintShop
  // loses the page without a bridge restart.
  const psRoleCache = new Map()
  async function psUser(email) {
    const id = await psUserId(email)
    if (!id) return null
    const hit = psRoleCache.get(id)
    if (hit && Date.now() - hit.at < PS_MISS_RETRY) return hit.active ? { id, role: hit.role } : null
    const row = await dbQuery(
      `SELECT role::text AS role FROM public.users WHERE id = $1 AND is_active IS NOT FALSE`, [id]).then((r) => r.rows[0] || null)
    psRoleCache.set(id, { role: row?.role || null, active: !!row, at: Date.now() })
    if (!row) { psUserCache.delete(String(email || '').trim().toLowerCase()); return null }
    return { id, role: row.role }
  }
  const EMPTY_FEED = (q = {}) => ({ rows: [], total: 0, page: 1, limit: Number(q.limit) || 10, from: q.from || null, to: q.to || null,
    cards: { all: 0, unread: 0, status_changes: 0, sla_alerts: 0, activities: 0, task_completions: 0, in_progress: 0, completed: 0 },
    unread_total: 0, options: { modules: [], kinds: [], recipients: [] } })

  router.get('/notifications/feed', wrap(async (req, res) => {
    const me = await psUser(req.user?.email)
    if (!me) return res.json({ ...EMPTY_FEED(req.query), linked: false, base: PS_WEB })
    res.json({ ...(await nfFeed(me, req.query)), linked: true, base: PS_WEB })
  }))
  router.post('/notifications/read', wrap(async (req, res) => {
    const me = await psUser(req.user?.email)
    res.json({ updated: me ? await nfSetRead(me.id, req.body?.ids, true) : 0 })
  }))
  router.post('/notifications/unread', wrap(async (req, res) => {
    const me = await psUser(req.user?.email)
    res.json({ updated: me ? await nfSetRead(me.id, req.body?.ids, false) : 0 })
  }))
  // The drawer's Order Information and Order Trail (PrintShop: GET /order-trail/:orderId).
  router.get('/notifications/order/:orderId', wrap(async (req, res) => {
    if (!NF_UUID.test(String(req.params.orderId))) return res.status(400).json({ error: 'Order id is invalid' })
    if (!(await psUser(req.user?.email))) return res.status(404).json({ error: 'No print shop account' })
    const rows = await orderTrailRows(req.params.orderId)
    res.json({ data: rows ? orderTrailView(rows) : null })
  }))

  router.get('/blockers/:cid', wrap(async (req, res) => {
    const [link, bundle] = await Promise.all([
      readLink(req.params.cid).catch(() => ({})),
      getLeadBundle(req.params.cid).catch(() => null),
    ])
    const v = {
      ...(bundle?.lead || {}), ...(bundle?.customer || {}), ...(bundle?.product || {}),
      ...(bundle?.shipping || {}), ...(bundle?.quote || {}), ...(bundle?.invoice || {}),
      ...(bundle?.payment || {}), ...(bundle?.order || {}),
    }
    const has = (x) => x != null && String(x).trim() !== ''
    const ship = v.shipping_address || {}
    const zip = typeof ship === 'object' ? ship.zip : v.zip_code
    const missing = []
    if (!has(zip)) missing.push({ key: 'zip', label: 'Shipping ZIP', tab: 'lead', level: 'warn' })
    if (!has(v.required_delivery_date) && !has(v.event_date)) {
      missing.push({ key: 'date', label: 'Delivery date', tab: 'lead', level: 'warn' })
    }
    // Panel bhi yehi dekhta hai: is customer ki koi bhi quotation bani ya nahi.
    let hasQuote = !!link?.quotation_id
    if (!hasQuote && link?.customer_id) {
      hasQuote = await dbQuery(
        `SELECT 1 FROM public.quotations WHERE customer_id = $1 AND deleted_at IS NULL LIMIT 1`,
        [link.customer_id]).then((r) => r.rows.length > 0).catch(() => false)
    }
    if (!hasQuote) missing.push({ key: 'quote', label: 'Quote', tab: 'quote', level: 'block' })
    res.json({ missing })
  }))

  router.get('/lead/:cid', wrap(async (req, res) => {
    // readLink and the panel bundle don't depend on each other — run them together.
    const [link, bundle] = await Promise.all([
      readLink(req.params.cid),
      getLeadBundle(req.params.cid),
    ])
    const conv = findById('conversations', req.params.cid)
    let customer = null
    let quotations = []
    let invoices = []
    let orders = []
    if (link.customer_id) {
      // The lists are the same database, so read them directly rather than
      // sending the CRM out over the public URL and back for each one — that was
      // three internet round-trips on every panel open. Only the full customer
      // record (addresses + contacts, a heavy join) still goes through the
      // service route, and it runs alongside them.
      const id = link.customer_id
      ;[customer, quotations, invoices, orders] = await Promise.all([
        printshop(`/api/crm/customers/${encodeURIComponent(id)}`).catch(() => null),
        dbQuery(
          `SELECT q.id, q.quote_number, q.status, q.order_type, q.total, q.currency,
                  q.revision_number, q.created_at, q.valid_until, u.name AS created_by_name,
                  (SELECT i.id FROM public.invoices i WHERE i.quote_id = q.id ORDER BY i.created_at LIMIT 1) AS invoice_id,
                  (SELECT i.invoice_number FROM public.invoices i WHERE i.quote_id = q.id ORDER BY i.created_at LIMIT 1) AS invoice_number
             FROM public.quotations q LEFT JOIN public.users u ON u.id = q.created_by
            WHERE q.customer_id = $1 AND q.deleted_at IS NULL
            ORDER BY q.created_at DESC LIMIT 50`, [id]).then((r) => r.rows).catch(() => []),
        dbQuery(
          `SELECT i.id, i.invoice_number, i.status, i.order_type, i.total, i.amount_paid,
                  i.balance_due, i.currency, i.issue_date, i.due_date, i.created_at,
                  i.quote_id, q.quote_number
             FROM public.invoices i LEFT JOIN public.quotations q ON q.id = i.quote_id
            WHERE COALESCE(i.customer_id, q.customer_id) = $1 AND i.deleted_at IS NULL
            ORDER BY i.created_at DESC LIMIT 50`, [id]).then((r) => r.rows).catch(() => []),
        dbQuery(
          `SELECT o.id, o.order_number, o.order_type, o.status, o.total, o.created_at,
                  o.deadline, o.invoice_id, i.invoice_number
             FROM public.orders o LEFT JOIN public.invoices i ON i.id = o.invoice_id
            WHERE o.customer_id = $1 AND o.deleted_at IS NULL
            ORDER BY o.created_at DESC LIMIT 50`, [id]).then((r) => r.rows).catch(() => []),
      ])
    }
    res.json({
      link,
      customer,
      quotations,
      invoices,
      orders,
      prefill: prefillFromBundle(bundle, conv),
      agent: { name: req.user?.name || '', email: req.user?.email || '' },
    })
  }))

  /**
   * The same prefill, recomputed with what the panel is holding unsaved — used
   * after "Extract", so what the AI just read out of the chat lands in the
   * Printshop form rather than nowhere.
   */
  router.post('/lead/:cid/prefill', wrap(async (req, res) => {
    const bundle = await getLeadBundle(req.params.cid)
    const conv = findById('conversations', req.params.cid)
    res.json({ prefill: prefillFromBundle(bundle, conv, req.body?.overlay || {}) })
  }))

  router.post('/quotations/:cid', wrap(async (req, res) => {
    const link = await readLink(req.params.cid)
    const quote = await printshop('/api/crm/quotations', {
      method: 'POST',
      body: {
        ...req.body,
        customer_id: req.body.customer_id || link.customer_id || undefined,
        agent_email: req.user?.email || '',
      },
    })
    await writeLink(req.params.cid, {
      printshop_quotation_id: quote.id,
      printshop_quote_number: quote.quote_number,
    })
    res.status(201).json({ data: quote })
  }))

  router.get('/quotations/:id', wrap(async (req, res) => {
    res.json({ data: await printshop(`/api/crm/quotations/${encodeURIComponent(req.params.id)}`) })
  }))

  /** Sent, once it has actually gone into the customer's chat. */
  router.patch('/quotations/:id/status', wrap(async (req, res) => {
    res.json({ data: await printshop(`/api/crm/quotations/${encodeURIComponent(req.params.id)}/status`, {
      method: 'PATCH',
      body: { status: req.body.status, agent_email: req.user?.email || '' },
    }) })
  }))

  /* ── Invoices ──────────────────────────────────────────────────────────── */

  /**
   * The quotation becomes an invoice. Printshop keeps one invoice per quote, so
   * pressing this twice corrects the draft rather than raising a second invoice
   * — and refuses outright once money has been taken against it.
   */
  router.post('/invoices/:cid', wrap(async (req, res) => {
    // mark_paid is never passed on (an open tab with the old bundle still sends it):
    // "Paid" terms marked the invoice Paid with no payment behind it (SRO-0321).
    // The browser attaches the real payment right after the save instead.
    const invoice = await printshop('/api/crm/invoices', {
      method: 'POST',
      body: { ...req.body, mark_paid: false, agent_email: req.user?.email || '' },
    })
    await writeLink(req.params.cid, {
      printshop_invoice_id: invoice.id,
      printshop_invoice_number: invoice.invoice_number,
    })
    res.status(201).json({ data: invoice })
  }))

  router.get('/invoices/:id', wrap(async (req, res) => {
    res.json({ data: await printshop(`/api/crm/invoices/${encodeURIComponent(req.params.id)}`) })
  }))

  router.patch('/invoices/:id/status', wrap(async (req, res) => {
    // The CRM never declares an invoice Paid: Paid comes from a payment put on it
    // (POST /invoices/:id/payments), or the invoice reads Paid with $0 behind it
    // and no sales order can follow (SRO-0321). No CRM screen sends this today.
    if (String(req.body?.status || '').trim().toLowerCase() === 'paid') {
      return res.status(422).json({ error: 'An invoice becomes Paid when its payment is linked — use Link payment instead.' })
    }
    res.json({ data: await printshop(`/api/crm/invoices/${encodeURIComponent(req.params.id)}/status`, {
      method: 'PATCH',
      body: { status: req.body.status, agent_email: req.user?.email || '' },
    }) })
  }))

  /* ── Invoice payment links ─────────────────────────────────────────────── */

  /** The invoice's current payment link, if any (nothing is minted). */
  router.get('/invoices/:id/payment-link', wrap(async (req, res) => {
    res.json({ data: await printshop(`/api/crm/invoices/${encodeURIComponent(req.params.id)}/payment-link`) })
  }))

  /** Get (or mint) the invoice's payment link — Printshop finalises a draft first. */
  router.post('/invoices/:id/payment-link', wrap(async (req, res) => {
    res.json({ data: await printshop(`/api/crm/invoices/${encodeURIComponent(req.params.id)}/payment-link`, {
      method: 'POST',
      body: { agent_email: req.user?.email || '' },
    }) })
  }))

  /* ── Invoice ← existing payments (Printshop's Multiple Payments) ───────────
     A payment taken by a standalone link sits on the customer with no invoice;
     the agent picks it here and Printshop's own linkPayments puts it on the
     invoice (and its SO) — it holds every rule, incl. "together = total". */
  router.get('/invoices/:id/linkable-payments', wrap(async (req, res) => {
    res.json({ data: await printshop(`/api/crm/invoices/${encodeURIComponent(req.params.id)}/linkable-payments`) })
  }))

  router.post('/invoices/:id/payments', wrap(async (req, res) => {
    const ids = Array.isArray(req.body?.payment_ids) ? req.body.payment_ids.map(String) : []
    res.json({ data: await printshop(`/api/crm/invoices/${encodeURIComponent(req.params.id)}/payments`, {
      method: 'POST',
      body: { payment_ids: ids, agent_email: req.user?.email || '' },
    }) })
  }))

  /* ── Advance / direct payment links (no invoice behind them) ───────────────
     The exact same thing Printshop's own "Generate Payment Link" screen does:
     the amount is fixed and computed on Printshop's side (item + shipping), the
     link is recorded against the customer, and paying it writes a real payment
     into Printshop's ledger via the Stripe webhook. We only pass the fields
     through — no money maths happen here. */
  router.post('/payment-links/advance', wrap(async (req, res) => {
    const { customerId, itemAmount, shippingAmount, currency, description } = req.body || {}
    res.json({ data: await printshop('/api/payment-links/service/advance', {
      method: 'POST',
      body: {
        customerId,
        itemAmount: Number(itemAmount) || 0,
        shippingAmount: Number(shippingAmount) || 0,
        currency: currency || 'USD',
        description: description || null,
        createdBy: null,
      },
    }) })
  }))

  // A customer's advance links, read straight from Printshop's own table, so the
  // panel can show which were paid. The URL token is shown once at creation and
  // is not recoverable, so old links list their amount + status, not a copyable
  // link — the same as Printshop's own screen.
  //
  // Asked of Printshop rather than read from the table: Printshop holds the key
  // that turns each stored token back into its URL, so the agent can copy the
  // same link again — and it reports the payment each paid link became.
  router.get('/payment-links/advance', wrap(async (req, res) => {
    const customerId = req.query.customer_id
    if (!customerId) return res.json({ data: [] })
    res.json({ data: await printshop(
      `/api/payment-links/service/advance?customer_id=${encodeURIComponent(customerId)}`) })
  }))

  /* ── Sales orders ──────────────────────────────────────────────────────── */

  /** Convert an invoice to a sales order; remember which order this became. */
  router.post('/orders/:cid/from-invoice/:invoiceId', wrap(async (req, res) => {
    const order = await printshop(`/api/crm/orders/from-invoice/${encodeURIComponent(req.params.invoiceId)}`, {
      method: 'POST',
      body: { agent_email: req.user?.email || '', order_type: req.body?.order_type },
    }).catch((e) => {
      console.warn('[so-refused]', JSON.stringify({ at: new Date().toISOString(), cid: req.params.cid, agent: req.user?.email || '', status: e.status || 500,
        reason: e.message, invoice_id: req.params.invoiceId, from_invoice: true }))
      throw e
    })
    await afterOrderCreated(req, order)
    res.status(201).json({ data: order })
  }))

  /** A sales order started directly. */
  router.post('/orders/:cid', wrap(async (req, res) => {
    // Owner 1 Dec 2026: refusals used to vanish (24 in 4 days). Log who, which chat, why.
    const order = await printshop('/api/crm/orders', {
      method: 'POST',
      body: { ...req.body, agent_email: req.user?.email || '' },
    }).catch((e) => {
      console.warn('[so-refused]', JSON.stringify({ at: new Date().toISOString(), cid: req.params.cid, agent: req.user?.email || '', status: e.status || 500,
        reason: e.message, customer_id: req.body?.customer_id || null, invoice_id: req.body?.invoice_id || null, payments: req.body?.payment_ids?.length || 0, after_so: !!req.body?.payment_after_so }))
      throw e
    })
    await afterOrderCreated(req, order)
    res.status(201).json({ data: order })
  }))

  /* ── Shipping Planner ────────────────────────────────────────────────────────
   * Every sales order made from the CRM gets a planner row the moment Printshop
   * has saved it (dates empty = "details needed"); the mandatory popup then adds
   * Delivery Requirement, Commitment and Order Type. Customer, SO number, product
   * type, qty and status are read live from Printshop's own orders, never copied.
   * Priority is worked out on every read from the nearest date, so it changes by
   * itself as the days pass. Shipment columns (factory / carrier / service) are
   * left for the shipping step. Dates are plain calendar days, "today" is US Eastern. */

  /** After Printshop saved an order: remember it in the planner and link it to the chat.
   *  Neither may ever turn a saved order into an error on the agent's screen — the order
   *  exists in Printshop, and a second Save would make a duplicate. */
  async function afterOrderCreated(req, order) {
    await dbQuery(
      `INSERT INTO app.shipping_planner (order_id, conversation_id, created_by)
       VALUES ($1, $2, $3) ON CONFLICT (order_id) DO NOTHING`,
      [order.id, String(req.params.cid), req.user?.email || null])
      .catch((e) => console.warn('[planner-track-failed]', order.order_number, e.message))
    await writeLink(req.params.cid, { printshop_order_id: order.id, printshop_order_number: order.order_number })
      .catch((e) => console.warn('[order-link-failed]', JSON.stringify({ order: order.order_number, id: order.id, cid: req.params.cid, reason: e.message })))
  }

  const ymd = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d)
  const dayNo = (iso) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86400000)
  const PLANNER_KIND = { dtf: 'DTF', apparel: 'Customer Apparel', gangsheet: 'Gang Sheet' }

  /** Open / Hold / Done, from Printshop's own order status. */
  function plannerStatus(s) {
    if (/hold|cancel/i.test(s || '')) return 'Hold'
    if (/shipped|delivered|complete/i.test(s || '')) return 'Done'
    return 'Open'
  }

  /** High within 2 days (or late), Medium within 6, otherwise Low — from the nearer date. */
  function plannerPriority(status, dueIso, today) {
    if (status === 'Done' || !dueIso) return null
    const left = dayNo(dueIso) - dayNo(today)
    return left <= 2 ? 'High' : left <= 6 ? 'Medium' : 'Low'
  }

  router.get('/planner', wrap(async (req, res) => {
    const today = ymd(new Date())
    const { rows } = await dbQuery(
      `SELECT sp.order_id, sp.conversation_id, sp.order_type AS planner_order_type,
              to_char(sp.delivery_requirement, 'YYYY-MM-DD') AS delivery_requirement,
              to_char(sp.commitment, 'YYYY-MM-DD') AS commitment,
              sp.created_at, sp.details_at, o.order_number, o.order_type AS kind, o.status AS ps_status,
              COALESCE(NULLIF(c.name, ''), o.contact_name, o.shipping_name) AS customer_name,
              (SELECT COALESCE(SUM(qty), 0) FROM public.order_items_apparel   WHERE order_id = o.id)
            + (SELECT COALESCE(SUM(qty), 0) FROM public.order_items_dtf       WHERE order_id = o.id)
            + (SELECT COALESCE(SUM(qty), 0) FROM public.order_items_gangsheet WHERE order_id = o.id) AS qty
         FROM app.shipping_planner sp
         JOIN public.orders o ON o.id = sp.order_id AND o.deleted_at IS NULL
         LEFT JOIN public.customers c ON c.id = o.customer_id
        ORDER BY sp.created_at DESC LIMIT 3000`)
    const out = rows.map((r) => {
      const status = plannerStatus(r.ps_status)
      const dates = [r.delivery_requirement, r.commitment].filter(Boolean).sort()
      const nearest = dates[0] || null
      return {
        order_id: r.order_id, conversation_id: r.conversation_id,
        order_number: r.order_number, customer_name: r.customer_name || '—',
        product_type: PLANNER_KIND[r.kind] || r.kind || '—', qty: Number(r.qty) || 0,
        order_type: r.planner_order_type || null,
        delivery_requirement: r.delivery_requirement, commitment: r.commitment,
        status, priority: plannerPriority(status, nearest, today),
        days_left: nearest ? dayNo(nearest) - dayNo(today) : null,
        details_needed: !(r.delivery_requirement && r.commitment && r.planner_order_type),
        created_at: r.created_at,
      }
    })
    // Orders still needing their details first, then the nearest date; finished ones last.
    const rank = (r) => (r.status === 'Done' ? 2 : r.details_needed ? 0 : 1)
    out.sort((a, b) => rank(a) - rank(b)
      || String(a.days_left ?? 1e9).padStart(12, '0').localeCompare(String(b.days_left ?? 1e9).padStart(12, '0'), 'en', { numeric: true })
      || String(b.created_at).localeCompare(String(a.created_at)))
    res.json({ data: out, today })
  }))

  /** The popup's answer: Delivery Requirement, Commitment and Order Type for one order. */
  router.put('/planner/:orderId', wrap(async (req, res) => {
    const id = req.params.orderId
    const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
      && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v
    const { delivery_requirement: dr, commitment: cm } = req.body || {}
    const type = String(req.body?.order_type ?? '').replace(/\s+/g, ' ').trim()
    if (!isDay(dr)) return res.status(400).json({ error: 'Delivery Requirement must be a valid date.' })
    if (!isDay(cm)) return res.status(400).json({ error: 'Commitment must be a valid date.' })
    if (!type || type.length > 60) return res.status(400).json({ error: 'Order Type is required (up to 60 characters).' })
    if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ error: 'Unknown order.' })
    const exists = await dbQuery(`SELECT 1 FROM public.orders WHERE id = $1 AND deleted_at IS NULL`, [id])
    if (!exists.rows.length) return res.status(404).json({ error: 'That sales order was not found in Printshop.' })
    const who = req.user?.email || null
    await dbQuery(
      `INSERT INTO app.shipping_planner (order_id, delivery_requirement, commitment, order_type, created_by, details_by, details_at)
       VALUES ($1, $2, $3, $4, $5, $5, now())
       ON CONFLICT (order_id) DO UPDATE SET delivery_requirement = $2, commitment = $3, order_type = $4,
              details_by = $5, details_at = now(), updated_at = now()`,
      [id, dr, cm, type, who])
    res.json({ data: { order_id: id, delivery_requirement: dr, commitment: cm, order_type: type } })
  }))

  router.get('/orders/:id', wrap(async (req, res) => {
    res.json({ data: await printshop(`/api/crm/orders/${encodeURIComponent(req.params.id)}`) })
  }))

  router.patch('/orders/:id/status', wrap(async (req, res) => {
    res.json({ data: await printshop(`/api/crm/orders/${encodeURIComponent(req.params.id)}/status`, {
      method: 'PATCH', body: { status: req.body.status, agent_email: req.user?.email || '' },
    }) })
  }))

  /* Order artwork — the one place artwork is captured. */
  router.get('/order-artworks/:id', wrap(async (req, res) => {
    res.json({ data: await printshop(`/api/crm/orders/${encodeURIComponent(req.params.id)}/artworks`) })
  }))

  router.post('/order-artworks/:id', wrap(async (req, res) => {
    res.status(201).json({ data: await printshop(`/api/crm/orders/${encodeURIComponent(req.params.id)}/artworks`, {
      method: 'POST',
      body: { name: req.body?.name, fileName: req.body?.fileName, dataBase64: req.body?.dataBase64, agent_email: req.user?.email || '' },
    }) })
  }))

  router.delete('/order-artworks/:id/:artworkId', wrap(async (req, res) => {
    res.json({ data: await printshop(`/api/crm/orders/${encodeURIComponent(req.params.id)}/artworks/${encodeURIComponent(req.params.artworkId)}`, {
      method: 'DELETE',
    }) })
  }))

  // Per-line image upload for the order form — stores the picture in Printshop
  // and returns its URL, which the line then carries (front/back artwork,
  // mockups, DTF artwork), exactly like Printshop's own order screen.
  router.post('/upload-image', wrap(async (req, res) => {
    res.json({ data: await printshop('/api/crm/upload-image', {
      method: 'POST',
      body: { dataBase64: req.body?.dataBase64, fileName: req.body?.fileName },
    }) })
  }))

  /* ── Shipments ─────────────────────────────────────────────────────────────
   * Every Printshop shipment for this conversation's customer, newest first —
   * tracking number, carrier, status, ETA, last scan — for the Lead Details
   * Shipment tab. A shipment reaches the customer through its order or through
   * shipment_orders; a chat not yet tied to a Printshop customer falls back to the
   * name printed on the shipment, and says so. */
  router.get('/shipments/:cid', wrap(async (req, res) => {
    const link = await readLink(req.params.cid)
    const cols = `s.id, s.shipment_number, s.status, s.carrier, s.service_type, s.tracking_number,
      s.tracking_status, s.substatus, s.status_details, s.ship_date, s.estimated_delivery,
      s.delivered_date, s.last_scan_city, s.last_scan_state, s.tracking_synced_at, s.label_url,
      s.recipient_name, s.customer_name, s.ship_to_city, s.ship_to_state, s.ship_to_postal_code,
      s.is_return, s.created_at, s.tracking_history,
      COALESCE(o.order_number, (SELECT o2.order_number FROM public.shipment_orders so
                                  JOIN public.orders o2 ON o2.id = so.order_id
                                 WHERE so.shipment_id = s.id ORDER BY so.is_primary DESC NULLS LAST LIMIT 1)) AS order_number`
    const order = 'ORDER BY COALESCE(s.ship_date::timestamptz, s.created_at) DESC, s.created_at DESC LIMIT 25'
    let rows = [], matchedBy = null
    if (link.customer_id) {
      rows = (await dbQuery(
        `SELECT ${cols} FROM public.shipments s LEFT JOIN public.orders o ON o.id = s.order_id
          WHERE s.deleted_at IS NULL
            AND (o.customer_id = $1
                 OR EXISTS (SELECT 1 FROM public.shipment_orders so JOIN public.orders o2 ON o2.id = so.order_id
                             WHERE so.shipment_id = s.id AND o2.customer_id = $1))
          ${order}`, [link.customer_id])).rows
      matchedBy = 'customer'
    }
    const name = String(findById('conversations', req.params.cid)?.name || '').trim()
    if (!rows.length && name.length > 3) {
      rows = (await dbQuery(
        `SELECT ${cols} FROM public.shipments s LEFT JOIN public.orders o ON o.id = s.order_id
          WHERE s.deleted_at IS NULL AND lower(trim(s.customer_name)) = lower($1)
          ${order}`, [name])).rows
      matchedBy = rows.length ? 'name' : matchedBy
    }
    res.json({ data: {
      customer_id: link.customer_id,
      matched_by: matchedBy,
      shipments: rows.map((s) => ({ ...s, tracking_url: trackingUrl(s.carrier, s.tracking_number) })),
    } })
  }))

  /* Fresh carrier status for one shipment — Printshop's own Shippo refresh. */
  router.post('/shipments/:id/track', wrap(async (req, res) => {
    const data = await printshop(`/api/crm/shipments/${encodeURIComponent(req.params.id)}/track`, { method: 'POST', body: {} })
    res.json({ data: { ...data, tracking_url: trackingUrl(data?.carrier, data?.tracking_number) } })
  }))

  /* ── Order Trail (Post-Order tab) ──────────────────────────────────────────
     The chat's sales order across PrintShop's twelve stages, its lines and its
     parcel. Read only: SELECTs against the same tables orderTrail.service.js
     reads, nothing written (not even the customer pointer readLink() heals). */
  router.get('/order-trail/:cid', wrap(async (req, res) => {
    const found = await otFindOrder(req.params.cid)
    if (!found.order_id) return res.json({ data: { order: null, reason: found.reason } })
    const rows = await orderTrailRows(found.order_id)
    if (!rows) return res.json({ data: { order: null, reason: 'That sales order is not on file any more.' } })
    res.json({ data: orderTrailView(rows, { matchedBy: found.matched_by }) })
  }))

  /* ── Address check (invoice form's Address Validation panel, owner 29 Nov 2026) ──
     Printshop's own Shippo validation, the one its Shipments screen uses. Advisory:
     nothing is written on either side. */
  router.post('/address/validate', wrap(async (req, res) => {
    const b = req.body || {}
    const s = (v) => String(v ?? '').trim().slice(0, 200)
    const body = { name: s(b.name), street1: s(b.street1), street2: s(b.street2), city: s(b.city), state: s(b.state), zip: s(b.zip), country: s(b.country) || 'US' }
    if (!body.street1 || !body.city || !body.state || !body.zip) return res.status(400).json({ error: 'Street, city, state and ZIP are needed to check an address.' })
    const data = await printshop('/api/crm/addresses/validate', { method: 'POST', body })
    res.json({ data })
  }))

  return router
}

// Shipping Bot (shipbot.js) reuses these two.
export { readLink, trackingUrl }
// The Order Trail's pure parts, for tests.
export { computeOrderTrail, orderTrailSteps, orderTrailView, otBuildPolicies }
