// ============================================================
// Saved Quotation / Invoice / Sales Order in the extended view's mockup layout.
//
// Used ONLY when useXv() is true (the chat side window). The compose forms
// (PrintshopQuoteForm / PrintshopInvoiceForm / PrintshopOrderForm) write NEW
// documents; these show one that Printshop already holds — read-only, because
// Printshop has no CRM edit route for a saved quote, invoice or order yet.
// Every value comes straight from the saved record; nothing is recomputed.
//
// The buttons only call what the tabs already do (preview, send to chat,
// convert, download, payment link). Edit / Record Payment / Save Draft /
// Approved / Send Artworks to Tasks stay disabled until Printshop has a route.
// ============================================================
import { useCallback, useEffect, useState } from 'react'
import {
  Check, ChevronDown, ClipboardList, Copy, CreditCard, Edit3, Eye, Layers, Link2, MessageSquare, Plus, Save, Send,
} from 'lucide-react'
import { api } from '../../lib/api.js'
import { copyText } from '../../lib/clipboard.js'
import { printshop, paymentMethodLabel, psImgFallback } from '../../lib/printshop.js'
import '../../styles/xv-quote-invoice.css'
import '../../styles/xv-sales-order.css'

export const NEEDS_ROUTE = 'Coming soon — needs PrintShop edit route'

const cn = (...xs) => xs.filter(Boolean).join(' ')
const fmt = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const rate = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
const day = (d) => {
  if (!d) return ''
  const m = String(d).match(/^(\d{4})-(\d{2})-(\d{2})$/)          // a bare date — no timezone shift
  const dt = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(d)
  return Number.isNaN(+dt) ? '' : dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}
const TERMS_LABEL = { Advance: '100% Advance' }
const termsLabel = (t) => TERMS_LABEL[t] || t || ''
const ORDER_TYPE_LABEL = { apparel: 'Custom Printed Apparel', dtf: 'DTF Transfers', gangsheet: 'DTF Gangsheet' }
const sizesText = (s) => String(s ?? '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => x.replace(/\s*:\s*/, ': ')).join(' · ')

// Same rules as PrintshopFlow: Printshop leaves balance_due at 0, so derive it.
const dueOf = (doc) => {
  const total = Number(doc?.total) || 0
  const paid = Number(doc?.amount_paid) || 0
  const stated = Number(doc?.balance_due)
  return Number.isFinite(stated) && stated > 0 ? stated : Math.max(total - paid, 0)
}
const paidOf = (doc) => String(doc?.status || '') === 'Paid' || (Number(doc?.total) > 0 && dueOf(doc) <= 0)

/* ── Small shared pieces ──────────────────────────────────────────────────── */

function XvSection({ title, right, children, defaultOpen = true, className }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className={cn('xvq-card', !open && 'is-closed', className)}>
      <header className="xvq-card-hd">
        <button type="button" className="xvq-card-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <ChevronDown size={16} className="xvq-chev" /><h3>{title}</h3>
        </button>
        {right && <div className="xvq-card-right">{right}</div>}
      </header>
      <div className="xvq-card-body" hidden={!open}>{children}</div>
    </section>
  )
}

// A read-only field: the value as text in the same box the compose form uses.
function RoField({ label, value, wide, stack, children }) {
  return (
    <div className={cn('xvq-field', wide && 'is-wide', stack && 'is-stack')}>
      <span className="xvq-label">{label}</span>
      <div className="xvq-control">
        {children ?? (
          <div className="xvq-in xvq-in-static xvq-in-ro" title="Saved in Printshop — read-only">
            <span>{value || <span className="xvq-muted">—</span>}</span>
          </div>
        )}
      </div>
    </div>
  )
}

function RoText({ value, placeholder }) {
  return (
    <div className="xvq-in xvq-ta xvq-in-ro" style={{ minHeight: 58, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {value || <span className="xvq-muted">{placeholder}</span>}
    </div>
  )
}

/** A PrintShop image (relative /storage/... URL) — placeholder on error, dash when none. */
export function PsThumb({ src, alt, size = 40, empty = '—' }) {
  if (!src) return <span className="xvq-muted" style={{ fontSize: 11 }}>{empty}</span>
  return (
    <a href={src} target="_blank" rel="noreferrer" title={alt} style={{ display: 'inline-block', lineHeight: 0 }}>
      <img src={src} alt={alt} onError={psImgFallback} loading="lazy"
        style={{ width: size, height: size, objectFit: 'contain', borderRadius: 6, border: '1px solid #e2e8f0', background: '#fff' }} />
    </a>
  )
}

/**
 * "Q-1042 ▾" — switch between this customer's saved documents, plus "+ New".
 * While composing, `currentId` is empty and the picker reads "Saved…".
 */
export function XvDocPicker({ docs, currentId, numberOf, onPick, onNew, label = 'Switch to another saved document' }) {
  if (!docs?.length && !onNew) return null
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      {docs?.length > 0 && (
        <select value={currentId || ''} title={label} aria-label={label}
          onChange={(e) => { if (e.target.value) onPick?.(e.target.value) }}
          style={{ font: 'inherit', fontSize: 13, fontWeight: 700, color: '#1e293b', border: '1px solid #cbd5e1', borderRadius: 6, padding: '4px 6px', background: '#fff', cursor: 'pointer', maxWidth: 170 }}>
          {!currentId && <option value="">Saved ({docs.length}) ▾</option>}
          {docs.map((d) => <option key={d.id} value={d.id}>{numberOf(d)}{d.status ? ` · ${d.status}` : ''}</option>)}
        </select>
      )}
      {onNew && <button type="button" className="xvq-btn" onClick={onNew}><Plus size={14} /> New</button>}
    </span>
  )
}

// Lines of a saved quote / invoice. Apparel in the mockup's columns; DTF and
// gangsheet lines in a plain table with the same values the documents print.
function SavedLines({ orderType, items, currency }) {
  const rows = Array.isArray(items) ? items : []
  const totalQty = rows.reduce((s, i) => s + (Number(i.qty) || 0), 0)
  const itemsTotal = rows.reduce((s, i) => s + (Number(i.amount) || (Number(i.qty) || 0) * (Number(i.unit_price) || 0)), 0)
  const amountOf = (i) => Number(i.amount) || (Number(i.qty) || 0) * (Number(i.unit_price) || 0)
  return (
    <>
      <div className="xvq-table-wrap">
        <table className="xvq-table">
          {orderType === 'apparel' ? (
            <>
              <thead><tr>
                <th className="c-num">#</th><th className="c-item">Item / Style</th><th className="c-color">Color</th><th className="c-sizes">Size &amp; Qty Breakdown</th>
                <th className="c-r">Qty</th><th className="c-r">Unit Price</th><th className="c-r">Amount</th>
                <th className="c-extra">Front Artwork</th><th className="c-extra">Back Artwork</th><th className="c-extra">SKU</th>
              </tr></thead>
              <tbody>
                {rows.map((it, idx) => (
                  <tr key={it.id || idx}>
                    <td className="c-num">{idx + 1}</td>
                    <td className="c-item"><span className="xvq-item-name">{it.description || it.item || 'Apparel item'}{(it.brand || it.model) && <span className="xvq-item-style"> · {[it.brand, it.model].filter(Boolean).join(' ')}</span>}</span></td>
                    <td>{it.colors || it.color || '—'}</td>
                    <td className="c-sizes">{sizesText(it.sizes || it.size) || '—'}</td>
                    <td className="c-r">{Number(it.qty) || 0}</td>
                    <td className="c-r">${rate(it.unit_price)}</td>
                    <td className="c-r c-amt">${fmt(amountOf(it))}</td>
                    <td className="c-extra"><PsThumb src={it.front_image} alt="Front artwork" /></td>
                    <td className="c-extra"><PsThumb src={it.back_image} alt="Back artwork" /></td>
                    <td className="c-extra"><code className="xvq-sku">{it.catalog_sku || '—'}</code></td>
                  </tr>
                ))}
                {!rows.length && <tr><td colSpan={10} className="xvq-empty">No lines on this document.</td></tr>}
              </tbody>
            </>
          ) : (
            <>
              <thead><tr>
                <th className="c-num">#</th><th className="c-item">{orderType === 'gangsheet' ? 'Gangsheet Size' : 'Artwork / Size'}</th>
                <th className="c-color">{orderType === 'gangsheet' ? 'Artworks' : 'Artwork No'}</th>
                <th className="c-r">Qty</th><th className="c-r">Unit Price</th><th className="c-r">Amount</th>
                <th className="c-extra">Front Artwork</th><th className="c-extra">Back Artwork</th>
              </tr></thead>
              <tbody>
                {rows.map((it, idx) => (
                  <tr key={it.id || idx}>
                    <td className="c-num">{idx + 1}</td>
                    <td className="c-item"><span className="xvq-item-name">{it.description || it.size || '—'}{it.sizes && it.sizes !== it.description && <span className="xvq-item-style"> · {it.sizes}</span>}</span></td>
                    <td>{orderType === 'gangsheet' ? (Number(it.artwork_count) || '—') : (it.artwork_no || '—')}</td>
                    <td className="c-r">{Number(it.qty) || 0}</td>
                    <td className="c-r">${rate(it.unit_price)}</td>
                    <td className="c-r c-amt">${fmt(amountOf(it))}</td>
                    <td className="c-extra"><PsThumb src={it.front_image || it.artwork_image} alt="Front artwork" /></td>
                    <td className="c-extra"><PsThumb src={it.back_image} alt="Back artwork" /></td>
                  </tr>
                ))}
                {!rows.length && <tr><td colSpan={8} className="xvq-empty">No lines on this document.</td></tr>}
              </tbody>
            </>
          )}
        </table>
      </div>
      <div className="xvq-items-foot">
        <span>Total Qty: <strong>{totalQty} {orderType === 'gangsheet' ? 'Sheets' : 'Items'}</strong></span>
        <span>Items Total: <strong>${fmt(itemsTotal)} {currency || ''}</strong></span>
      </div>
    </>
  )
}

const DownloadIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="M7 10l5 5 5-5" /><path d="M12 15V3" />
  </svg>
)

const addressOf = (doc) => [
  doc.shipping_address,
  [doc.shipping_city, doc.shipping_state, doc.zip_code].filter(Boolean).join(', '),
  doc.shipping_country,
].map((s) => String(s ?? '').trim()).filter(Boolean).filter((s, i, a) => a.indexOf(s) === i).join('\n')

/* ── Saved Quotation ──────────────────────────────────────────────────────── */

export function XvSavedQuote({ quote, docs, leadNumber, onPick, onNew, onPreview, onSend, onCreateInvoice, onDownload, busy }) {
  const cur = quote.currency || 'USD'
  const sentAt = quote.sent_at ? day(quote.sent_at) : ''
  const sentText = sentAt || (quote.status && quote.status !== 'Draft' ? 'Sent' : 'Not yet sent')
  const shipping = Number(quote.estimated_shipping) || 0
  const rush = Number(quote.rush_services) || 0
  const discount = Number(quote.discount_amt) || 0
  const tax = Number(quote.tax_amt) || 0
  const internal = quote.internal_notes ?? quote.notes ?? ''
  return (
    <div className="xvq xvq-quote ps-embedded">
      <header className="xvq-head">
        <h1 className="xvq-title">Quotation</h1>
        <span className="xvq-sep" />
        <XvDocPicker docs={docs} currentId={quote.id} numberOf={(d) => d.quote_number} onPick={onPick} />
        <span className="xvq-badge">{quote.status || 'Draft'}</span>
        <div className="xvq-head-actions">
          <button type="button" className="xvq-btn" disabled title={NEEDS_ROUTE}><Edit3 size={14} /> Edit</button>
          <button type="button" className="xvq-btn xvq-btn-primary" onClick={onNew}><Plus size={14} /> New Quotation</button>
        </div>
      </header>

      <XvSection title="Quotation Details"
        right={quote.invoice_number ? <span className="xvq-tag">Invoiced as {quote.invoice_number}</span> : <span className="xvq-tag">Saved in Printshop · read-only</span>}>
        <div className="xvq-grid xvq-grid-3">
          <RoField label="Source">
            <div className="xvq-in xvq-in-static xvq-in-ro">
              <span>{quote.customer_source || 'Order Summary'}</span>
              {leadNumber && <span className="xvq-link">{leadNumber}</span>}
            </div>
          </RoField>
          <RoField label="Quote Date" value={day(quote.created_at)} />
          <RoField label="Valid Until" value={day(quote.valid_until)} />
          <RoField label="Sales Agent" value={quote.sales_agent_display_name || quote.sales_agent_name || quote.created_by_name} />
          <RoField label="Currency" value={cur} />
          <RoField label="Payment Terms" value={termsLabel(quote.payment_terms)} />
          <RoField label="Customer" value={[quote.customer_name || quote.supplier_name, quote.company_name].filter(Boolean).join(' · ')} />
          <RoField label="Payment Method" value={paymentMethodLabel(quote.payment_method)} />
          <RoField label="Entry Date" value={day(quote.entry_date)} />
        </div>
        <div className="xvq-subrow">
          <span className="xvq-muted">{[quote.billing_email, quote.contact_number].filter(Boolean).join(' · ')}</span>
          <div className="xvq-seg" role="group" aria-label="Quote type">
            <button type="button" className="is-on" disabled>{ORDER_TYPE_LABEL[quote.order_type] || quote.order_type || '—'}</button>
          </div>
        </div>
      </XvSection>

      <XvSection title="Quotation Items">
        <SavedLines orderType={quote.order_type} items={quote.items} currency={cur} />
      </XvSection>

      <div className="xvq-split">
        <XvSection title="Shipping & Delivery" className="xvq-split-main">
          <div className="xvq-grid xvq-grid-2">
            <RoField label="Shipping Address" wide><RoText value={addressOf(quote)} placeholder="No shipping address" /></RoField>
            {quote.billing_address && <RoField label="Billing Address" wide><RoText value={quote.billing_address} /></RoField>}
            <RoField label="Shipping Cost" value={`$${fmt(shipping)}`} />
          </div>
        </XvSection>

        <XvSection title="Pricing Summary">
          <dl className="xvq-sum">
            <div><dt>Items</dt><dd>${fmt(quote.subtotal)}</dd></div>
            <div><dt>Shipping</dt><dd>${fmt(shipping)}</dd></div>
            <div><dt>Rush</dt><dd>${fmt(rush)}</dd></div>
            <div><dt>Discount</dt><dd>{discount ? '-' : ''}${fmt(discount)}</dd></div>
            <div><dt>Tax</dt><dd>${fmt(tax)}</dd></div>
          </dl>
          <div className="xvq-total"><span>Total</span><strong>${fmt(quote.total)} {cur}</strong></div>
        </XvSection>
      </div>

      <XvSection title="Notes & Terms">
        <div className="xvq-notes">
          <div className="xvq-note-col"><span className="xvq-label">Customer Notes</span><RoText value={quote.customer_notes} placeholder="No customer notes" /></div>
          <div className="xvq-note-col"><span className="xvq-label">Internal Notes</span><RoText value={internal} placeholder="No internal notes" /></div>
        </div>
      </XvSection>

      <footer className="xvq-bar">
        <span className="xvq-bar-stat">Quotation Status: <span className="xvq-badge">{quote.status || 'Draft'}</span></span>
        <span className="xvq-bar-div" />
        <span className="xvq-bar-stat">Sent: <span className={cn(!sentAt && 'xvq-muted')}>{sentText}</span></span>
        <div className="xvq-bar-actions">
          <button type="button" className="xvq-btn xvq-btn-outline" onClick={onPreview}><Eye size={14} /> Preview Quotation</button>
          <button type="button" className="xvq-btn xvq-btn-primary" onClick={onSend} title="Opens the quotation — pick Image or PDF to send it into this chat"><Send size={14} /> Send to Customer</button>
          <button type="button" className="xvq-btn xvq-btn-outline" onClick={onCreateInvoice}
            title={quote.invoice_number ? `Opens the invoice form for ${quote.invoice_number} (Printshop keeps one invoice per quotation)` : 'Opens the invoice form filled from this quotation'}>
            <ClipboardList size={14} /> {quote.invoice_number ? 'Open Invoice' : 'Create Invoice'}
          </button>
          <span className="xvq-bar-div" />
          <button type="button" className="xvq-btn xvq-btn-ghost" onClick={onDownload} disabled={busy === 'pdf'}><DownloadIcon /> {busy === 'pdf' ? 'Preparing…' : 'Download PDF'}</button>
        </div>
      </footer>
    </div>
  )
}

/* ── Saved Invoice ────────────────────────────────────────────────────────── */

// The invoice's payment link: reads the existing one, mints one on request.
function PaymentLinkRow({ conversationId, invoice, notify, onChanged }) {
  const paid = paidOf(invoice)
  const [state, setState] = useState({ loading: true, url: null, reason: '' })
  const [busy, setBusy] = useState('')

  const refresh = useCallback(async () => {
    setState((s) => ({ ...s, loading: true }))
    try {
      const d = await printshop.invoices.paymentLink(invoice.id)
      setState({ loading: false, url: d?.url || null, reason: d?.reason || '' })
    } catch (e) {
      setState({ loading: false, url: null, reason: e?.message || '' })
    }
  }, [invoice.id])
  useEffect(() => { refresh() }, [refresh])

  const make = async () => {
    setBusy('make')
    try {
      const d = await printshop.invoices.makePaymentLink(invoice.id)
      setState({ loading: false, url: d?.url || null, reason: '' })
      onChanged?.()   // a Draft is finalised to make the link — its status changed
      notify?.(d?.url ? `Payment link ready for ${invoice.invoice_number}` : 'Printshop did not return a link', d?.url ? 'success' : 'error')
    } catch (e) { notify?.(e?.message || 'Payment link could not be created', 'error') }
    finally { setBusy('') }
  }
  const copy = async () => {
    try { const ok = await copyText(state.url); notify?.(ok === false ? 'Could not copy — select the link and copy it' : 'Link copied', ok === false ? 'error' : 'success') }
    catch { notify?.('Could not copy — select the link and copy it', 'error') }
  }
  const send = async () => {
    setBusy('send')
    try {
      await api.post('/api/meta/send', {
        conversationId,
        text: `Here is the secure payment link for invoice ${invoice.invoice_number} ($${fmt(dueOf(invoice) || invoice.total)} ${invoice.currency || 'USD'}):\n${state.url}`,
        clientTs: Date.now(),
        clientId: `paylink-${invoice.id}-${Date.now()}`,
      })
      notify?.('Payment link sent to the chat', 'success')
    } catch (e) { notify?.(e?.message || 'Could not send the link', 'error') }
    finally { setBusy('') }
  }

  const placeholder = paid ? 'Paid — no link needed'
    : state.loading ? 'Checking for a payment link…'
    : 'No payment link yet — generate one'
  return (
    <div className="xvq-paylink">
      <div className="xvq-field is-stack">
        <span className="xvq-label">Payment Link</span>
        <div className="xvq-control">
          {state.url
            ? <input className="xvq-in" readOnly value={state.url} onFocus={(e) => e.target.select()} title={state.url} />
            : <input className="xvq-in" disabled value="" placeholder={placeholder} />}
        </div>
      </div>
      <div className="xvq-paylink-btns">
        <button type="button" className="xvq-btn xvq-btn-outline" onClick={make}
          disabled={paid || state.loading || busy === 'make' || Boolean(state.url)}
          title={paid ? 'This invoice is paid' : state.url ? 'A link already exists for this invoice' : invoice.status === 'Draft' ? 'Finalises the draft in Printshop and makes its Stripe link' : 'Makes the Stripe payment link in Printshop'}>
          <Link2 size={14} /> {busy === 'make' ? 'Working…' : 'Generate Payment Link'}
        </button>
        <div className="xvq-paylink-after">
          <div className="xvq-paylink-pair">
            <button type="button" className="xvq-btn" onClick={copy} disabled={!state.url}><Copy size={14} /> Copy Link</button>
            <button type="button" className="xvq-btn" onClick={send} disabled={paid || !state.url || busy === 'send'}
              title={paid ? 'This invoice is paid — no link to send' : undefined}><Send size={14} /> {busy === 'send' ? 'Sending…' : 'Send to Chat'}</button>
          </div>
          {paid ? <small className="xvq-caption">Paid</small>
            : !state.url && <small className="xvq-caption">Available after link generation</small>}
        </div>
      </div>
    </div>
  )
}

/* ── Link existing payments to an invoice (Printshop's Multiple Payments) ──── */

// Does this invoice still need money put on it? Judged on what Printshop actually
// holds against it (amount_paid), not the status: an invoice can read "Paid" with
// $0 on it when the payment came in through a standalone link (MAR-0322).
export const needsPaymentLink = (inv) => {
  const total = Number(inv?.total) || 0
  return total > 0 && String(inv?.status || '') !== 'Void' && (Number(inv?.amount_paid) || 0) + 0.005 < total
}
const LINK_TOLERANCE = 0.01   // invoice.payments.js: |together - total| ≤ one cent
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100
const payDay = (p) => day(p.payment_date || p.paid_at || p.created_at)

/**
 * Pick received payments of this customer and put them on the invoice. The list
 * and the final word are Printshop's (linkPayments re-checks everything in one
 * transaction); this only refuses to send a set that cannot pass — the chosen
 * payments plus any already on the invoice must equal its total (and its sales
 * order's), as Printshop requires.
 * `invoices` (optional) lets the agent switch invoice — the Receipt tab uses it.
 */
export function LinkPaymentsModal({ invoiceId, invoices, preselect = [], onClose, onLinked, notify }) {
  const [invId, setInvId] = useState(invoiceId)
  const [state, setState] = useState({ loading: true, data: null, error: '' })
  const [picked, setPicked] = useState(() => new Set())
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    let live = true
    setState({ loading: true, data: null, error: '' }); setErr('')
    printshop.invoices.linkablePayments(invId)
      .then((d) => {
        if (!live) return
        setState({ loading: false, data: d, error: '' })
        const ok = new Set((d?.payments || []).map((p) => p.id))
        setPicked(new Set(preselect.filter((id) => ok.has(id))))
      })
      .catch((e) => { if (live) setState({ loading: false, data: null, error: e?.message || 'Could not load payments' }) })
    return () => { live = false }
  }, [invId])   // eslint-disable-line react-hooks/exhaustive-deps

  const inv = state.data?.invoice
  const cands = state.data?.payments || []
  const linked = inv?.linked || []
  const held = r2(linked.reduce((a, p) => a + (Number(p.amount) || 0), 0))
  const chosen = r2(cands.filter((p) => picked.has(p.id)).reduce((a, p) => a + (Number(p.amount) || 0), 0))
  const together = r2(held + chosen)
  const total = r2(inv?.total)
  const gap = r2(total - together)
  const matchesInvoice = Math.abs(gap) <= LINK_TOLERANCE + 1e-9
  const orderTotal = inv?.order_total == null ? null : r2(inv.order_total)
  const matchesOrder = orderTotal == null || Math.abs(together - orderTotal) <= LINK_TOLERANCE + 1e-9
  const canLink = Boolean(inv) && picked.size > 0 && matchesInvoice && matchesOrder && !busy

  const why = !inv || !picked.size ? 'Tick the payment(s) that pay this invoice.'
    : !matchesInvoice ? `Selected${held ? ` + already on it` : ''} = $${fmt(together)}, but ${inv.invoice_number} is $${fmt(total)} — $${fmt(Math.abs(gap))} ${gap > 0 ? 'short' : 'over'}. Printshop only links payments that together equal the total exactly.`
    : !matchesOrder ? `The payments equal ${inv.invoice_number} ($${fmt(total)}), but its sales order ${inv.order_number} is $${fmt(orderTotal)}. Make the invoice and the sales order agree in Printshop first.`
    : ''

  const toggle = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const submit = async () => {
    if (!canLink) return
    setBusy(true); setErr('')
    try {
      const r = await printshop.invoices.linkPayments(invId, [...picked])
      notify?.(`${(r?.linked || []).join(', ') || 'Payment'} linked to ${r?.invoice_number || inv.invoice_number}${r?.status ? ` — ${r.status}` : ''}`, 'success')
      onLinked?.(r)
      onClose?.()
    } catch (e) {
      const msg = e?.message || 'Printshop could not link the payment'
      setErr(msg); notify?.(msg, 'error')
    } finally { setBusy(false) }
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center overflow-auto bg-slate-900/60 p-3" onClick={() => !busy && onClose?.()}>
      <div className="mt-10 w-full max-w-lg rounded-xl bg-white shadow-pop" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5">
          <h3 className="text-[13px] font-bold text-slate-800">Link payment{inv ? ` to ${inv.invoice_number}` : ''}</h3>
          <button type="button" onClick={onClose} disabled={busy} className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50">Close</button>
        </div>
        <div className="space-y-3 px-4 py-3 text-[12px]">
          {Array.isArray(invoices) && invoices.length > 1 && (
            <label className="flex items-center gap-2 text-[11px] text-slate-500">Invoice
              <select value={invId} disabled={busy} onChange={(e) => setInvId(e.target.value)}
                className="rounded-md border border-slate-200 px-2 py-1 text-[12px] text-slate-800">
                {invoices.map((i) => <option key={i.id} value={i.id}>{i.invoice_number} — ${fmt(i.total)}</option>)}
              </select>
            </label>
          )}
          {state.loading ? <p className="py-4 text-center text-[11px] text-slate-400">Loading payments…</p>
            : state.error ? <p className="text-[11px] text-rose-600">{state.error}</p>
            : (<>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-600">
                <span>Total <b className="text-slate-800">${fmt(total)}</b></span>
                <span>Status <b className="text-slate-800">{inv.status}</b></span>
                <span>Paid on it <b className="text-slate-800">${fmt(inv.amount_paid)}</b></span>
                {inv.order_number && <span>Sales order <b className="text-slate-800">{inv.order_number}</b> (${fmt(orderTotal)})</span>}
              </div>
              {linked.length > 0 && (
                <p className="rounded-md bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600">
                  Already on this invoice: {linked.map((p) => `${p.payment_number} ($${fmt(p.amount)})`).join(', ')} — counted in the sum.
                </p>
              )}
              {!cands.length ? (
                <p className="rounded-md border border-dashed border-slate-200 px-3 py-4 text-center text-[11px] text-slate-500">
                  No free received payment for this customer — nothing to link. A payment with no customer must first be linked to the customer on the Receipt tab.
                </p>
              ) : (
                <ul className="max-h-72 space-y-1.5 overflow-auto">
                  {cands.map((p) => (
                    <li key={p.id}>
                      <label className={cn('flex cursor-pointer items-start gap-2 rounded-md border px-2.5 py-2', picked.has(p.id) ? 'border-emerald-400 bg-emerald-50/60' : 'border-slate-200 hover:bg-slate-50')}>
                        <input type="checkbox" className="mt-0.5" checked={picked.has(p.id)} disabled={busy} onChange={() => toggle(p.id)} />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                            <b className="text-slate-800">{p.payment_number} · ${fmt(p.amount)}</b>
                            <span className="text-[11px] text-slate-500">{payDay(p)}</span>
                          </span>
                          <span className="block text-[11px] text-slate-500">
                            {[p.payment_method, p.paid_via].filter(Boolean).join(' · ') || '—'}
                            {p.received_from_name && <> · from {p.received_from_name}</>}
                            {p.transaction_tail && <> · txn …{p.transaction_tail}</>}
                          </span>
                          {p.notes_snippet && <span className="block truncate text-[10.5px] text-slate-400" title={p.notes_snippet}>{p.notes_snippet}</span>}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
              <div className={cn('flex items-center justify-between rounded-md px-2.5 py-1.5 text-[12px] font-semibold', canLink || !picked.size ? 'bg-slate-50 text-slate-700' : 'bg-amber-50 text-amber-800')}>
                <span>Selected ${fmt(chosen)}{held ? ` + on it $${fmt(held)}` : ''} = ${fmt(together)}</span>
                <span>Invoice ${fmt(total)}</span>
              </div>
              {why && <p className="text-[11px] text-slate-500">{why}</p>}
              {err && <p className="rounded-md bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700">{err}</p>}
            </>)}
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-200 px-4 py-2.5">
          <button type="button" onClick={onClose} disabled={busy} className="rounded-md border border-slate-200 px-3 py-1.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50">Cancel</button>
          <button type="button" onClick={submit} disabled={!canLink}
            title={why || 'Links the chosen payments to this invoice in Printshop'}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50">
            {busy ? 'Linking…' : 'Link'}
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * Right after the CRM saves an invoice: is there ONE received payment that is
 * obviously the one paying it? (A standalone link paid first, then the invoice
 * written — SRO-0321 / PAY-2026-0316.) If so, put it on the invoice; if it is
 * not obvious, say 'prompt' so the caller opens LinkPaymentsModal and the agent
 * decides. Never guesses:
 *   - the invoice has nothing on it yet (no linked payment, amount_paid 0);
 *   - Printshop offers EXACTLY ONE free payment for this customer;
 *   - that payment equals the invoice total (and its sales order's, if any) to the cent;
 *   - it was received in the last AUTO_ATTACH_DAYS days;
 *   - no OTHER unfunded invoice of this customer has the same total (then the
 *     money could be that one's — e.g. an old "Paid with $0 on it" invoice).
 * linkPayments re-checks everything in Printshop's own transaction.
 * Returns 'linked' | 'prompt' | 'none'.
 */
const AUTO_ATTACH_DAYS = 30
export async function autoAttachPayment(invoice, { notify, otherInvoices = [] } = {}) {
  if (!invoice?.id) return 'none'
  let d
  try { d = await printshop.invoices.linkablePayments(invoice.id) } catch { return 'none' }
  const inv = d?.invoice
  const cands = d?.payments || []
  if (!inv || String(inv.status || '') === 'Void') return 'none'
  const total = r2(inv.total)
  const held = r2((inv.linked || []).reduce((a, p) => a + (Number(p.amount) || 0), 0))
  const onIt = Math.max(held, r2(inv.amount_paid))
  if (!(total > 0) || onIt + 0.005 >= total) return 'none'    // already funded
  if (!cands.length) return 'none'
  const p = cands[0]
  const amount = r2(p.amount)
  const when = Date.parse(p.payment_date || p.paid_at || p.created_at || '') || 0
  const recent = when > 0 && Date.now() - when <= AUTO_ATTACH_DAYS * 86400000
  const orderOk = inv.order_total == null || Math.abs(amount - r2(inv.order_total)) <= LINK_TOLERANCE + 1e-9
  const rival = (otherInvoices || []).some((o) => o && o.id !== inv.id && needsPaymentLink(o)
    && Math.abs(r2(Number(o.total) - (Number(o.amount_paid) || 0)) - amount) <= LINK_TOLERANCE + 1e-9)
  const exact = cands.length === 1 && onIt <= 0.005 && !(inv.linked || []).length
    && Math.abs(amount - total) <= LINK_TOLERANCE + 1e-9 && orderOk && recent && !rival
  if (!exact) return 'prompt'
  try {
    const r = await printshop.invoices.linkPayments(inv.id, [p.id])
    notify?.(`${(r?.linked || [])[0] || p.payment_number} ($${fmt(amount)}) attached to ${r?.invoice_number || inv.invoice_number} automatically`, 'success')
    return 'linked'
  } catch (e) {
    notify?.(`Could not attach ${p.payment_number} automatically: ${e?.message || 'Printshop refused'} — pick it below`, 'error')
    return 'prompt'
  }
}

export function XvSavedInvoice({
  conversationId, invoice, docs, notify, onPick, onNew, onPreview, onSend, onCreateOrder, onDownload, onChanged, busy, hasOrder,
}) {
  const [linkOpen, setLinkOpen] = useState(false)
  const cur = invoice.currency || 'USD'
  const paid = paidOf(invoice)
  const due = dueOf(invoice)
  const amountPaid = Number(invoice.amount_paid) || (paid ? Number(invoice.total) || 0 : 0)
  const partial = !paid && amountPaid > 0
  const payBadge = paid ? 'Paid' : partial ? 'Partially Paid' : 'Unpaid'
  const sentText = invoice.sent_at ? day(invoice.sent_at) : (invoice.status && invoice.status !== 'Draft' ? 'Sent' : 'Not yet sent')
  const rush = (Number(invoice.rush_charges) || 0) + (Number(invoice.rush_services) || 0)
  const discount = Number(invoice.discount_amt) || 0
  return (
    <div className="xvq xvq-invoice ps-embedded">
      <header className="xvq-head">
        <h1 className="xvq-title">Invoice</h1>
        <span className="xvq-sep" />
        <XvDocPicker docs={docs} currentId={invoice.id} numberOf={(d) => d.invoice_number} onPick={onPick} />
        <span className="xvq-badge">{invoice.status || 'Draft'}</span>
        <span className={cn('xvq-badge', paid ? 'xvq-badge-ok' : 'xvq-badge-bad')}>{payBadge}</span>
        <div className="xvq-head-actions">
          <button type="button" className="xvq-btn" disabled title={NEEDS_ROUTE}><Edit3 size={14} /> Edit</button>
          <button type="button" className="xvq-btn xvq-btn-primary" onClick={onNew}><Plus size={14} /> New Invoice</button>
        </div>
      </header>

      <XvSection title="Invoice Details"
        right={invoice.quote_number ? <span className="xvq-tag"><Link2 size={12} /> Created from quotation {invoice.quote_number}</span> : <span className="xvq-tag">Saved in Printshop · read-only</span>}>
        <div className="xvq-grid xvq-grid-4 xvq-grid-stack">
          <RoField stack label="Quotation" value={invoice.quote_number} />
          <RoField stack label="Invoice Date" value={day(invoice.issue_date || invoice.created_at)} />
          <RoField stack label="Due Date" value={day(invoice.due_date)} />
          <RoField stack label="Sales Agent" value={invoice.sales_agent_display_name || invoice.sales_agent_name} />
          <RoField stack label="Currency" value={cur} />
          <RoField stack label="Customer" value={invoice.customer_name || invoice.supplier_name} />
          <RoField stack label="Email" value={invoice.billing_email} />
          <RoField stack label="Phone / WhatsApp" value={invoice.contact_number} />
        </div>
        <div className="xvq-subrow">
          <span className="xvq-muted">Order type</span>
          <div className="xvq-seg" role="group" aria-label="Order type">
            <button type="button" className="is-on" disabled>{ORDER_TYPE_LABEL[invoice.order_type] || invoice.order_type || '—'}</button>
          </div>
        </div>
      </XvSection>

      <XvSection title="Invoice Items">
        <SavedLines orderType={invoice.order_type} items={invoice.items} currency={cur} />
      </XvSection>

      <div className="xvq-split">
        <XvSection title="Shipping & Billing" className="xvq-split-main">
          <div className="xvq-grid xvq-grid-2 xvq-grid-stack">
            <RoField stack label="Shipping Address"><RoText value={invoice.shipping_address || invoice.quote_shipping_address || invoice.customer_shipping_address} placeholder="No shipping address" /></RoField>
            <RoField stack label="Billing Address"><RoText value={invoice.billing_address || invoice.quote_billing_address || invoice.customer_billing_address} placeholder="No billing address" /></RoField>
            <RoField stack label="Shipping Cost" value={`$${fmt(invoice.shipping_charges)}`} />
          </div>
        </XvSection>

        <XvSection title="Invoice Summary">
          <dl className="xvq-sum">
            <div><dt>Items</dt><dd>${fmt(invoice.subtotal)}</dd></div>
            <div><dt>Shipping</dt><dd>${fmt(invoice.shipping_charges)}</dd></div>
            <div><dt>Rush</dt><dd>${fmt(rush)}</dd></div>
            <div><dt>Discount</dt><dd>{discount ? '-' : ''}${fmt(discount)}</dd></div>
            <div><dt>Tax</dt><dd>${fmt(invoice.tax_amt)}</dd></div>
          </dl>
          <div className="xvq-total"><span>Total</span><strong>${fmt(invoice.total)} {cur}</strong></div>
        </XvSection>
      </div>

      <XvSection title="Payment Information">
        <div className="xvq-pay">
          <RoField stack label="Payment Terms" value={termsLabel(invoice.payment_terms)} />
          <RoField stack label="Payment Method" value={paymentMethodLabel(invoice.payment_method)} />
          <RoField stack label="Status"><span className={cn('xvq-badge', paid ? 'xvq-badge-ok' : 'xvq-badge-bad')}>{payBadge}</span></RoField>
          <RoField stack label="Amount Paid"><strong className="xvq-amt">${fmt(amountPaid)}</strong></RoField>
          <RoField stack label="Balance Due"><strong className={cn('xvq-amt', !paid && due > 0 && 'is-due')}>${fmt(paid ? 0 : due)}</strong></RoField>
        </div>
        {needsPaymentLink(invoice) && (
          <div className="xvq-paylink-btns">
            <button type="button" className="xvq-btn xvq-btn-outline" onClick={() => setLinkOpen(true)}
              title="Put a payment this customer already made (e.g. a standalone Stripe link, Zelle) on this invoice — same as Multiple Payments in Printshop">
              <CreditCard size={14} /> Link payment
            </button>
            <small className="xvq-caption">
              {paid ? `Marked ${invoice.status || 'Paid'} but $${fmt(Number(invoice.amount_paid) || 0)} is on it — link the payment that paid it` : 'Already paid by another link or Zelle? Link that payment here'}
            </small>
          </div>
        )}
        <PaymentLinkRow conversationId={conversationId} invoice={invoice} notify={notify} onChanged={onChanged} />
        {linkOpen && (
          <LinkPaymentsModal invoiceId={invoice.id} notify={notify}
            onClose={() => setLinkOpen(false)} onLinked={() => onChanged?.()} />
        )}
      </XvSection>

      <XvSection title="Notes">
        <div className="xvq-notes">
          <div className="xvq-note-col"><span className="xvq-label">Customer Notes</span><RoText value={invoice.customer_notes} placeholder="No customer notes" /></div>
          <div className="xvq-note-col"><span className="xvq-label">Internal Notes</span><RoText value={invoice.notes} placeholder="No internal notes" /></div>
        </div>
      </XvSection>

      <footer className="xvq-bar">
        <button type="button" className="xvq-btn xvq-btn-outline" onClick={() => onPreview?.('long')}><Eye size={14} /> Preview Invoice</button>
        <button type="button" className="xvq-btn xvq-btn-outline" onClick={onDownload} disabled={busy === 'pdf'}><DownloadIcon /> {busy === 'pdf' ? 'Preparing…' : 'Download PDF'}</button>
        <button type="button" className="xvq-btn xvq-btn-ghost xvq-btn-short" onClick={() => onPreview?.('short')}>Short Invoice</button>
        <span className="xvq-bar-div" />
        <span className="xvq-bar-stat">Invoice Status: <span className="xvq-badge">{invoice.status || 'Draft'}</span> <span className="xvq-muted">/ {sentText}</span></span>
        <div className="xvq-bar-actions">
          <button type="button" className="xvq-btn xvq-btn-primary" onClick={onSend} title="Opens the invoice — pick Image or PDF to send it into this chat"><Send size={14} /> Send Invoice</button>
          <button type="button" className="xvq-btn xvq-btn-outline" disabled title={NEEDS_ROUTE}><CreditCard size={14} /> Record Payment</button>
          <button type="button" className="xvq-btn xvq-btn-outline" onClick={onCreateOrder}
            title={hasOrder ? 'This invoice already has a sales order — opens it' : 'Opens the sales order form filled from this invoice'}>
            <ClipboardList size={14} /> {hasOrder ? 'Open Sales Order' : 'Create Sales Order'}
          </button>
        </div>
      </footer>
    </div>
  )
}

/* ── Saved Sales Order ────────────────────────────────────────────────────── */

function XvsoHead({ title, right, open, onToggle }) {
  return (
    <div className="xvso-head">
      <button type="button" className="xvso-head-toggle" onClick={onToggle} aria-expanded={open}>
        <ChevronDown size={16} className={`xvso-chev${open ? '' : ' xvso-chev-closed'}`} />
        <span className="xvso-head-title">{title}</span>
      </button>
      <div className="xvso-head-right">{right}</div>
    </div>
  )
}

const SO_PAY_STYLE = {
  Unpaid: { bg: '#fef2f2', color: '#dc2626' },
  Partial: { bg: '#fef9c3', color: '#ca8a04' },
  Paid: { bg: '#f0fdf4', color: '#16a34a' },
  Refunded: { bg: '#f5f3ff', color: '#7c3aed' },
}

export function XvSavedOrder({ order, docs, onPick, onNew, onPreview, onSend }) {
  const [open, setOpen] = useState({ inv: true, items: true, ship: true, notes: true })
  const toggle = (k) => setOpen((p) => ({ ...p, [k]: !p[k] }))
  const items = Array.isArray(order.items) ? order.items : []
  const isApparel = order.order_type === 'apparel'
  const total = Number(order.total) || 0
  const payStatus = order.payment_status || 'Unpaid'
  const paid = payStatus === 'Paid' ? total : Number(order.amount_paid) || 0
  const balance = Math.max(0, +(total - paid).toFixed(2))
  const itemsTotal = items.reduce((s, i) => s + (Number(i.amount) || 0), 0)
  const totalQty = items.reduce((s, i) => s + (Number(i.qty) || 0), 0)
  const cur = order.currency || 'USD'
  const ps = SO_PAY_STYLE[payStatus] || SO_PAY_STYLE.Unpaid
  const assets = isApparel
    ? { have: items.reduce((s, r) => s + ['front_image', 'back_image', 'front_mockup', 'back_mockup'].filter((f) => r[f]).length, 0), of: items.length * 4 }
    : { have: items.filter((r) => r.front_image || r.artwork_image).length, of: items.length }
  const swatch = (name) => {
    const c = String(name || '').trim().toLowerCase().replace(/\s+/g, '')
    try { return c && window.CSS?.supports?.('color', c) ? c : null } catch { return null }
  }
  const img = (src, label) => <PsThumb src={src} alt={label} size={44} empty="No print" />

  return (
    <div className="xvso">
      <div className="xvso-title-row">
        <h2 className="xvso-title">
          Sales Order <span className="xvso-title-sep">|</span>{' '}
          {docs?.length > 1
            ? <XvDocPicker docs={docs} currentId={order.id} numberOf={(d) => d.order_number} onPick={onPick} />
            : <span>{order.order_number}</span>}{' '}
          <span className="xvso-title-sep">|</span>
          <span className="xvso-status">{order.status || 'Draft'}</span>
        </h2>
        <div className="xvso-title-actions">
          <button type="button" className="xvso-btn" onClick={onPreview}><Eye size={15} /> Preview</button>
          <button type="button" className="xvso-btn" disabled title={NEEDS_ROUTE}><Save size={15} /> Save Draft</button>
          {onNew && <button type="button" className="xvso-btn xvso-btn-primary" onClick={onNew}><Plus size={15} /> New Sales Order</button>}
        </div>
      </div>

      <section className="xvso-card">
        <XvsoHead open={open.inv} onToggle={() => toggle('inv')} title="Invoice Details"
          right={order.invoice_number ? <span className="xvso-pill">From invoice {order.invoice_number}</span> : <span className="xvso-pill">Saved in Printshop · read-only</span>} />
        {open.inv && (
          <div className="xvso-body">
            <div className="xvso-inv-grid">
              <div className="xvso-field"><span className="xvso-label">Invoice</span><input className="xvso-input" readOnly value={order.invoice_number || ''} placeholder="No invoice" /></div>
              <div className="xvso-field"><span className="xvso-label">Order Type</span><input className="xvso-input" readOnly value={ORDER_TYPE_LABEL[order.order_type] || order.order_type || ''} /></div>
              <div className="xvso-field"><span className="xvso-label">Order Date</span><input className="xvso-input" readOnly value={day(order.order_date || order.created_at)} /></div>
              <div className="xvso-field"><span className="xvso-label">Required Delivery</span><input className="xvso-input" readOnly value={day(order.due_date) || 'Not specified'} /></div>
              <div className="xvso-field"><span className="xvso-label">Sales Agent</span><input className="xvso-input" readOnly value={order.sales_agent_display_name || order.sales_agent_name || order.created_by_name || '—'} /></div>
            </div>
            <div className="xvso-sumline">
              <span><b>Order Total:</b> <strong>${fmt(total)}</strong></span>
              <span className="xvso-sep">|</span>
              <span><b>Paid:</b> <strong>${fmt(paid)}</strong></span>
              <span className="xvso-sep">|</span>
              <span><b>Balance:</b> <strong>${fmt(balance)}</strong></span>
              <span className="xvso-chip" style={{ background: ps.bg, color: ps.color }}>{payStatus}</span>
            </div>
          </div>
        )}
      </section>

      <section className="xvso-card">
        <XvsoHead open={open.items} onToggle={() => toggle('items')} title="Sales Order Items" />
        {open.items && (
          <div className="xvso-body xvso-body-flush">
            <div className="xvso-table-wrap">
              <table className="xvso-table">
                {isApparel ? (
                  <>
                    <thead><tr>
                      <th style={{ width: 34 }}>#</th><th style={{ minWidth: 170 }}>Item / Style</th><th style={{ minWidth: 110 }}>Color</th><th style={{ minWidth: 120 }}>Size &amp; Qty</th>
                      <th style={{ width: 56 }}>Qty</th><th>Front Artwork</th><th>Back Artwork</th><th>Front Mockup</th><th>Back Mockup</th>
                      <th style={{ width: 90 }}>Unit Price</th><th style={{ width: 90 }} className="xvso-num">Amount</th>
                    </tr></thead>
                    <tbody>
                      {items.map((row, idx) => {
                        const sw = swatch(row.color)
                        return (
                          <tr key={row.id || idx}>
                            <td className="xvso-idx">{idx + 1}</td>
                            <td>
                              <div className="xvso-item-name">{row.item || row.description || 'Apparel item'}</div>
                              {(row.brand || row.model) && <div className="xvso-item-sub"><span>{[row.brand, row.model].filter(Boolean).join(' ')}</span></div>}
                            </td>
                            <td><div className="xvso-color"><span className={`xvso-swatch${sw ? '' : ' xvso-swatch-none'}`} style={sw ? { background: sw } : undefined} />{row.color || '—'}</div></td>
                            <td>{sizesText(row.size || row.sizes) || '—'}{row.catalog_sku && <div className="xvso-sku" title="SKU">{row.catalog_sku}</div>}</td>
                            <td>{Number(row.qty) || 0}</td>
                            <td className="xvso-img-td">{img(row.front_image, 'Front artwork')}</td>
                            <td className="xvso-img-td">{img(row.back_image, 'Back artwork')}</td>
                            <td className="xvso-img-td">{img(row.front_mockup, 'Front mockup')}</td>
                            <td className="xvso-img-td">{img(row.back_mockup, 'Back mockup')}</td>
                            <td className="xvso-num">${rate(row.unit_price)}</td>
                            <td className="xvso-num xvso-amount">${fmt(row.amount)}</td>
                          </tr>
                        )
                      })}
                      {!items.length && <tr><td colSpan={11} className="xvso-empty">No lines on this order.</td></tr>}
                    </tbody>
                  </>
                ) : (
                  <>
                    <thead><tr>
                      <th style={{ width: 34 }}>#</th><th>{order.order_type === 'gangsheet' ? 'Gangsheet' : 'Artwork / Size'}</th>
                      <th style={{ width: 70 }}>Qty</th><th>Front Artwork</th><th>Back Artwork</th>
                      <th style={{ width: 90 }}>Unit Price</th><th style={{ width: 90 }} className="xvso-num">Amount</th>
                    </tr></thead>
                    <tbody>
                      {items.map((row, idx) => (
                        <tr key={row.id || idx}>
                          <td className="xvso-idx">{idx + 1}</td>
                          <td>
                            <div className="xvso-item-name">{row.item || row.description || row.size || row.artwork_no || '—'}</div>
                            <div className="xvso-item-sub">{[row.artwork_no, row.size, row.no_artworks ? `${row.no_artworks} artworks` : ''].filter(Boolean).map((t, i) => <span key={i}>{t}</span>)}</div>
                          </td>
                          <td>{Number(row.qty) || 0}</td>
                          <td className="xvso-img-td">{img(row.front_image || row.artwork_image, 'Front artwork')}</td>
                          <td className="xvso-img-td">{img(row.back_image, 'Back artwork')}</td>
                          <td className="xvso-num">${rate(row.unit_price ?? row.price_per_sheet)}</td>
                          <td className="xvso-num xvso-amount">${fmt(row.amount)}</td>
                        </tr>
                      ))}
                      {!items.length && <tr><td colSpan={7} className="xvso-empty">No lines on this order.</td></tr>}
                    </tbody>
                  </>
                )}
              </table>
            </div>
            <div className="xvso-totals">
              <span>Total Qty: <strong>{totalQty}</strong></span>
              <span className="xvso-sep">|</span>
              <span>Items Total: <strong>${fmt(itemsTotal)}</strong></span>
            </div>
          </div>
        )}
      </section>

      <div className="xvso-two">
        <section className="xvso-card">
          <XvsoHead open={open.ship} onToggle={() => toggle('ship')} title="Shipping & Delivery" />
          {open.ship && (
            <div className="xvso-body xvso-ship">
              <div className="xvso-shipto">
                <span className="xvso-label-strong">Ship to</span>
                <div className="xvso-shipto-text" style={{ whiteSpace: 'pre-wrap' }}>
                  {order.shipping_address || <span className="xvso-muted">No shipping address</span>}
                </div>
              </div>
              <div className="xvso-field"><span className="xvso-label">Shipping Cost</span><input className="xvso-input" readOnly value={`$${fmt(order.shipping_charges)}`} /></div>
            </div>
          )}
        </section>
        <section className="xvso-card">
          <XvsoHead open={open.notes} onToggle={() => toggle('notes')} title="Production Notes" />
          {open.notes && (
            <div className="xvso-body">
              <div className="xvso-input xvso-notes" style={{ minHeight: 48, whiteSpace: 'pre-wrap' }}>
                {order.notes || order.production_notes || <span className="xvso-muted">No production notes</span>}
              </div>
            </div>
          )}
        </section>
      </div>

      <section className="xvso-card">
        <XvsoHead open={false} onToggle={() => {}} title="Order Summary" right={(
          <div className="xvso-sumline xvso-sumline-head">
            <span>Items: ${fmt(order.subtotal ?? itemsTotal)}</span>
            <span className="xvso-sep">|</span>
            <span>Shipping: ${fmt(order.shipping_charges)}</span>
            <span className="xvso-sep">|</span>
            <span className="xvso-grand">Total: ${fmt(total)} {cur}</span>
          </div>
        )} />
      </section>

      <div className="xvso-strip">
        <span className="xvso-strip-pay" style={{ background: ps.bg, color: ps.color }}><CreditCard size={15} /> Payment: {payStatus}</span>
        <span className="xvso-sep">|</span>
        <span className="xvso-strip-assets"><Layers size={15} /> Assets assigned: <strong>{assets.have}/{assets.of}</strong></span>
      </div>

      <div className="xvso-actions">
        <button type="button" className="xvso-btn xvso-btn-outline" onClick={onPreview}><Eye size={16} /> Preview</button>
        <button type="button" className="xvso-btn xvso-btn-outline" disabled title={NEEDS_ROUTE}><Save size={16} /> Save Draft</button>
        <button type="button" className="xvso-btn xvso-btn-outline" disabled title={NEEDS_ROUTE}><Check size={16} /> Save Sales Order</button>
        <button type="button" className="xvso-btn xvso-btn-primary" onClick={onSend} title="Opens the sales order — pick Image or PDF to send it into this chat"><MessageSquare size={16} /> Send to Chat</button>
        <button type="button" className="xvso-btn xvso-btn-green" disabled title={NEEDS_ROUTE}><Check size={16} /> Approved</button>
        <button type="button" className="xvso-btn xvso-btn-primary" disabled title={NEEDS_ROUTE}><ClipboardList size={16} /> Send Artworks to Tasks</button>
      </div>
    </div>
  )
}
