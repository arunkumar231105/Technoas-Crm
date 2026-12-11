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
import { getLeadBundle, resolveIds, findLead, ensureLead, publicSource, stableUuidFromText } from './lead-panel.js'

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
      ? parsed.details.filter((d) => d?.message && !String(parsed?.message || '').includes(d.message))
          .map((d) => (d.field ? `${d.field}: ${d.message}` : d.message)).join(' · ')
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
  if (existing) return existing
  const legacyId = co.legacy_id || String(conversationId)
  const leadKeyId = stableUuidFromText(`crm:${legacyId}`)
  const custDetId = stableUuidFromText(`crm-customer:${co.customer_id || legacyId}`)
  // What Submit/Complete actually linked on the Printshop lead — right even when
  // it adopted an existing customer instead of inserting the derived one.
  let id = null
  try {
    const r = await dbQuery(
      `SELECT customer_id FROM public.leads WHERE id = $1 AND customer_id IS NOT NULL`, [leadKeyId])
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
  if (id) { await writeLink(conversationId, { printshop_customer_id: id }).catch(() => {}) }
  return id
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

// The carrier's own public tracking page for a number. USPS is checked before UPS
// because "usps" contains "ups".
function trackingUrl(carrier, number) {
  const num = String(number || '').trim()
  if (!num) return null
  const n = encodeURIComponent(num)
  const c = String(carrier || '').toLowerCase()
  if (c.includes('usps')) return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`
  if (c.includes('ups')) return `https://www.ups.com/track?tracknum=${n}`
  if (c.includes('fedex')) return `https://www.fedex.com/fedextrack/?trknbr=${n}`
  if (c.includes('dhl')) return `https://www.dhl.com/us-en/home/tracking/tracking-express.html?tracking-id=${n}`
  return `https://parcelsapp.com/en/tracking/${n}`
}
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
    const customer = await printshop('/api/crm/customers', {
      method: 'POST',
      body: { ...req.body, agent_email: req.user?.email || '' },
    })
    await writeLink(req.params.cid, { printshop_customer_id: customer.id })
    res.status(201).json({ data: customer })
  }))

  /* ── Quotations ────────────────────────────────────────────────────────── */

  /**
   * Everything the quote screen needs to open: what this conversation is already
   * linked to, the Printshop customer record (which is what auto-fills the form,
   * exactly as picking a customer does in Printshop), and the CRM's own captured
   * values as the fallback for a lead that is not a customer yet.
   */
  /* Chat ke upar wali patti: kaam kis cheez par ruka hai.
     Sirf teen baatein, aur teenon maqami — poora lead bundle aur Printshop ki
     bairuni call is ke liye bohat mehngi hai, aur ye har chat khulne par chalti
     hai. */
  router.get('/blockers/:cid', wrap(async (req, res) => {
    const [link, bundle] = await Promise.all([
      readLink(req.params.cid).catch(() => ({})),
      getLeadBundle(req.params.cid).catch(() => null),
    ])
    // Panel wali tarteeb — hisse isi tarah mila kar parhe jate hain.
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
    if (!link?.quotation_id) missing.push({ key: 'quote', label: 'Quote', tab: 'quote', level: 'block' })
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
    // Printshop quotation ke saath customer khud bana leta hai jab wo pehle se na ho.
    // Us ka id yahin yaad rakho, warna ye chat kisi customer se judi hi nahi rahegi aur
    // agli quotation par wahi customer dobara ban jayega.
    await writeLink(req.params.cid, {
      printshop_quotation_id: quote.id,
      printshop_quote_number: quote.quote_number,
      ...(quote.customer_id && !link.customer_id ? { printshop_customer_id: quote.customer_id } : {}),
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
      body: {
        agent_email: req.user?.email || '', order_type: req.body?.order_type,
        payment_ids: Array.isArray(req.body?.payment_ids) ? req.body.payment_ids : undefined,
        payment_after_so: req.body?.payment_after_so === true ? true : undefined,
      },
    })
    await writeLink(req.params.cid, { printshop_order_id: order.id, printshop_order_number: order.order_number })
    res.status(201).json({ data: order })
  }))

  /** Payments still waiting for a sales order (this customer's first), and the one this order most likely is. */
  router.get('/order-payments/open', wrap(async (req, res) => {
    const q = new URLSearchParams({ customer_id: String(req.query.customer_id || '') })
    res.json({ data: await printshop(`/api/crm/payments/open?${q}`) })
  }))
  router.get('/order-payments/recommend', wrap(async (req, res) => {
    const q = new URLSearchParams()
    for (const k of ['customer_id', 'customer_name', 'amount', 'date']) if (req.query[k]) q.set(k, String(req.query[k]))
    res.json({ data: await printshop(`/api/crm/payments/recommend?${q}`) })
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

  /* ── Shipments ─────────────────────────────────────────────────────────────
   * Every shipment Printshop has for this conversation's customer, newest first
   * — tracking number, carrier, status, ETA, last scan — so the agent can hand the
   * customer their tracking without opening Printshop. Read straight from the
   * shared database, like the order and invoice lists above.
   *
   * A shipment reaches the customer through its order (179 of 188 do) or through
   * shipment_orders. A chat not yet tied to a Printshop customer falls back to the
   * name printed on the shipment, and says so, so the agent can check it first. */
  router.get('/shipments/:cid', wrap(async (req, res) => {
    const link = await readLink(req.params.cid)
    const cols = `s.id, s.shipment_number, s.status, s.carrier, s.service_type, s.tracking_number,
      s.tracking_status, s.substatus, s.status_details, s.ship_date, s.estimated_delivery,
      s.delivered_date, s.last_scan_city, s.last_scan_state, s.tracking_synced_at, s.label_url,
      s.recipient_name, s.customer_name, s.ship_to_city, s.ship_to_state, s.ship_to_postal_code,
      s.is_return, s.created_at,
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
