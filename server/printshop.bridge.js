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
    const detail = Array.isArray(parsed?.details)
      ? parsed.details.map((d) => `${d.field}: ${d.message}`).join(' · ')
      : ''
    const base = parsed?.error || parsed?.message || `Printshop said ${res.status}`
    const e = new Error(detail ? `${base} — ${detail}` : base)
    e.status = res.status; throw e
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
export function printshopRoutes({ authRequired }) {
  const router = Router()
  const wrap = (fn) => (req, res) => fn(req, res).catch((e) =>
    res.status(e.status || 500).json({ error: e.message }))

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
    const invoice = await printshop('/api/crm/invoices', {
      method: 'POST',
      body: { ...req.body, agent_email: req.user?.email || '' },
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
  router.get('/payment-links/advance', wrap(async (req, res) => {
    const customerId = req.query.customer_id
    if (!customerId) return res.json({ data: [] })
    const { rows } = await dbQuery(
      `SELECT id, amount, item_amount, shipping_amount, currency, description,
              status, paid_at, created_at
         FROM public.payment_links
        WHERE customer_id = $1 AND invoice_id IS NULL AND status <> 'void'
        ORDER BY created_at DESC LIMIT 50`, [customerId])
    res.json({ data: rows })
  }))

  /* ── Sales orders ──────────────────────────────────────────────────────── */

  /** Convert an invoice to a sales order; remember which order this became. */
  router.post('/orders/:cid/from-invoice/:invoiceId', wrap(async (req, res) => {
    const order = await printshop(`/api/crm/orders/from-invoice/${encodeURIComponent(req.params.invoiceId)}`, {
      method: 'POST',
      body: { agent_email: req.user?.email || '', order_type: req.body?.order_type },
    })
    await writeLink(req.params.cid, { printshop_order_id: order.id, printshop_order_number: order.order_number })
    res.status(201).json({ data: order })
  }))

  /** A sales order started directly. */
  router.post('/orders/:cid', wrap(async (req, res) => {
    const order = await printshop('/api/crm/orders', {
      method: 'POST',
      body: { ...req.body, agent_email: req.user?.email || '' },
    })
    await writeLink(req.params.cid, { printshop_order_id: order.id, printshop_order_number: order.order_number })
    res.status(201).json({ data: order })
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

  return router
}
