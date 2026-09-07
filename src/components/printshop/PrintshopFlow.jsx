// ============================================================
// The Customer → Quotation → Invoice flow, as the agent sees it in the lead
// panel. Printshop holds every record; this is only the wiring.
//
//   Customer tab  Printshop's New Customer form, pre-filled from this chat.
//                 Saving it is what turns the lead into a customer. Once there
//                 is one it says so, and offers New Quotation.
//   Quote tab     Every quotation this customer has, and Printshop's New
//                 Quotation form to add another — because a customer orders
//                 again next week and that is a second quote, not an edit of
//                 the first. Save → Preview → Send to Chat.
//   Invoice tab   Convert to Invoice from a quotation opens Printshop's New
//                 Invoice form with everything already filled; the agent
//                 changes what needs changing and saves. Both previews —
//                 short and long — then Send to Chat.
// ============================================================
import { useCallback, useEffect, useState } from 'react'
import { api } from '../../lib/api.js'
import { printshop } from '../../lib/printshop.js'
import { PrintshopCustomerForm } from './PrintshopCustomerForm.jsx'
import { PrintshopQuoteForm } from './PrintshopQuoteForm.jsx'
import { PrintshopInvoiceForm } from './PrintshopInvoiceForm.jsx'
import { QuotePreview } from './QuotePreview.jsx'
import { InvoicePreview } from './InvoicePreview.jsx'
import { InvoiceReceiptPreview } from './InvoiceReceiptPreview.jsx'
import { OrderPreview } from './OrderPreview.jsx'
import { PrintshopOrderForm } from './PrintshopOrderForm.jsx'
import '../../styles/printshop-forms.css'

// Drag payload type for artworks dragged from the Lead Details "Artwork" panel
// (must match ART_DRAG_MIME in LeadPanel.jsx).
const ART_DRAG_MIME = 'application/x-decoinks-artwork'

const money = (n, cur = 'USD') => {
  const v = Number(n ?? 0) || 0
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur }).format(v) }
  catch { return `$${v.toFixed(2)}` }
}
const shortDate = (d) => d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'

/**
 * Everything the Customer, Quote and Invoice tabs need, loaded once. Lift this
 * into the panel and hand the result to all three, so saving on one is
 * immediately what the others read.
 */
export function usePrintshopLead(conversationId) {
  const [state, setState] = useState({
    loading: true, error: '', link: null, customer: null,
    quotations: [], invoices: [], orders: [], prefill: null, agent: null,
  })
  // The quotation the agent pressed "Convert to Invoice" on, and the invoice the
  // agent pressed "Convert to Sales Order" on — held here so they survive the
  // switch to the next tab.
  const [invoiceFromQuote, setInvoiceFromQuote] = useState(null)
  const [orderFromInvoice, setOrderFromInvoice] = useState(null)
  // The invoice the agent pressed "→ Sales Order" on — held so the Sales Order
  // tab can open the order FORM pre-filled from it (review, then save), rather
  // than creating the order behind the agent's back.
  const [convertInvoice, setConvertInvoice] = useState(null)

  const load = useCallback(async () => {
    if (!conversationId) return
    setState((s) => ({ ...s, loading: true, error: '' }))
    try {
      const r = await printshop.lead(conversationId)
      setState({
        loading: false, error: '', link: r.link, customer: r.customer,
        quotations: r.quotations || [], invoices: r.invoices || [], orders: r.orders || [],
        prefill: r.prefill, agent: r.agent,
      })
    } catch (e) {
      setState({
        loading: false, error: e?.message || 'Printshop could not be reached',
        link: null, customer: null, quotations: [], invoices: [], orders: [], prefill: null, agent: null,
      })
    }
  }, [conversationId])

  useEffect(() => { load() }, [load])

  // A background refresh that does NOT flip `loading` — so polling for a
  // payment (invoice → Paid, balance → 0 once the Stripe webhook settles it)
  // updates the lists in place without blanking the tab to a spinner.
  const reloadSilent = useCallback(async () => {
    if (!conversationId) return
    try {
      const r = await printshop.lead(conversationId)
      setState((s) => ({
        ...s, error: '', link: r.link, customer: r.customer,
        quotations: r.quotations || [], invoices: r.invoices || [], orders: r.orders || [],
        prefill: r.prefill, agent: r.agent,
      }))
    } catch { /* keep what we have */ }
  }, [conversationId])

  /**
   * Re-open the forms with what the panel is holding unsaved — the values the AI
   * just pulled out of the chat. Bumping the version remounts them, which is
   * exactly what "re-fill from the chat" should do; it is therefore called
   * deliberately (on first open, and after Extract) and never on every keystroke.
   */
  const [prefillVersion, setPrefillVersion] = useState(0)
  const refreshPrefill = useCallback(async (overlay) => {
    if (!conversationId) return
    try {
      const prefill = await printshop.prefill(conversationId, overlay || {})
      setState((s) => ({ ...s, prefill }))
      setPrefillVersion((v) => v + 1)
      return prefill
    } catch (e) {
      // Pehle yeh error chup-chaap nigal liya jata tha — bridge fail hone par kuch
      // fill nahi hota tha aur agent ko pata bhi nahi chalta tha ki kyun.
      throw new Error(`Printshop prefill failed: ${e?.message || 'unknown error'}`)
    }
  }, [conversationId])

  return { ...state, invoiceFromQuote, setInvoiceFromQuote, orderFromInvoice, setOrderFromInvoice, convertInvoice, setConvertInvoice, reload: load, reloadSilent, refreshPrefill, prefillVersion }
}

/* ── Shared pieces ────────────────────────────────────────────────────────── */

function Unavailable({ error, onRetry }) {
  return (
    <div className="rounded-lg border border-dashed border-rose-200 bg-rose-50/50 p-5 text-center">
      <p className="text-[12px] font-semibold text-rose-700">Printshop is not reachable</p>
      <p className="mt-1 text-[11px] text-rose-600">{error}</p>
      <button onClick={onRetry} className="mt-3 rounded-md border border-rose-200 bg-white px-3 py-1.5 text-[11px] font-bold text-rose-700 hover:bg-rose-50">
        Try again
      </button>
    </div>
  )
}

const Loading = () => <div className="py-10 text-center text-[12px] text-slate-400">Loading Printshop…</div>

function NoCustomerYet({ onGoToCustomer, what }) {
  return (
    <div className="rounded-lg border border-dashed border-amber-200 bg-amber-50/60 p-5 text-center">
      <p className="text-[12px] font-semibold text-amber-800">This lead is not a customer yet</p>
      <p className="mt-1 text-[11px] text-amber-700">
        Printshop needs a customer before {what} can belong to anyone.
      </p>
      <button onClick={onGoToCustomer} className="mt-3 rounded-md bg-amber-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-amber-700">
        Create the customer →
      </button>
    </div>
  )
}

const STATUS_TONE = {
  Draft: 'bg-slate-100 text-slate-600',
  Sent: 'bg-sky-100 text-sky-700',
  Approved: 'bg-emerald-100 text-emerald-700',
  Paid: 'bg-emerald-100 text-emerald-700',
  'Partially Paid': 'bg-amber-100 text-amber-700',
  Overdue: 'bg-rose-100 text-rose-700',
  Rejected: 'bg-rose-100 text-rose-700',
  Expired: 'bg-rose-100 text-rose-700',
  Void: 'bg-slate-200 text-slate-500',
}
const StatusChip = ({ status }) => (
  <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${STATUS_TONE[status] || 'bg-slate-100 text-slate-600'}`}>{status}</span>
)

/**
 * The document as a picture, into the conversation — so the customer sees it in
 * the chat rather than a link they have to open. Photographs whatever is on
 * screen inside `selector`, which is a preview rendered from what Printshop
 * stored, so what is sent is what Printshop holds.
 */
async function captureCanvas(selector, scale = 1.35) {
  const node = document.querySelector(selector)
  if (!node) throw new Error('The preview is not open')
  // Wait only as long as the images inside actually need — the logo and the QR
  // codes — instead of a blind fixed delay, then one paint. This is what makes
  // the capture both reliable and quick.
  const imgs = [...node.querySelectorAll('img')]
  await Promise.all(imgs.map((im) => im.complete
    ? null
    : new Promise((r) => { im.onload = im.onerror = r; setTimeout(r, 1200) })))
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  const { default: html2canvas } = await import('html2canvas')
  // A screenshot, so 1.35 is crisp enough and much faster to rasterise + upload.
  return html2canvas(node, { scale, backgroundColor: '#ffffff', useCORS: true, logging: false, imageTimeout: 4000, removeContainer: true })
}

/**
 * The document into the conversation, as the agent chose to send it — a picture
 * or a PDF. Either way it is a snapshot of the preview, which is rendered from
 * what Printshop stored, so what is sent is what Printshop holds.
 */
async function sendDocumentToChat({ conversationId, selector, baseName, caption, format = 'image' }) {
  const canvas = await captureCanvas(selector)
  const jpeg = canvas.toDataURL('image/jpeg', 0.9)   // a document photo — JPEG is far smaller than PNG, so it uploads fast
  let dataBase64, fileName, fileType
  if (format === 'pdf') {
    const { jsPDF } = await import('jspdf')
    const iw = canvas.width, ih = canvas.height
    const pdf = new jsPDF({ orientation: ih >= iw ? 'portrait' : 'landscape', unit: 'pt', format: 'a4' })
    const pageW = pdf.internal.pageSize.getWidth(), pageH = pdf.internal.pageSize.getHeight()
    const ratio = Math.min(pageW / iw, pageH / ih)   // fit the whole document onto one page, keeping its shape
    const w = iw * ratio, h = ih * ratio
    pdf.addImage(jpeg, 'JPEG', (pageW - w) / 2, 0, w, h)
    // jsPDF's datauristring is `data:application/pdf;filename=…;base64,…` — the
    // server strips `data:<type>;base64,` and that extra `;filename=` left the
    // bytes corrupt, so the PDF never opened. Read the blob to a clean data URL.
    const blob = pdf.output('blob')
    dataBase64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob) })
    fileName = `${baseName}.pdf`; fileType = 'application/pdf'
  } else {
    dataBase64 = jpeg
    fileName = `${baseName}.jpg`; fileType = 'image/jpeg'
  }
  await api.post('/api/meta/send-file', {
    conversationId, fileName, fileType, dataBase64, text: caption,
    clientTs: Date.now(), clientId: `doc-${fileName}-${format}`,
  })
}

/** A full-screen preview with a Send to Chat button. */
function PreviewModal({ title, tabs, active, onTab, sending, onSend, onClose, children }) {
  return (
    <div className="fixed inset-0 z-[60] bg-slate-900/60 p-3" onClick={() => !sending && onClose()}>
      <div className="mx-auto flex h-full w-full max-w-5xl flex-col overflow-hidden rounded-xl bg-white shadow-pop" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2">
          <div className="flex min-w-0 items-center gap-3">
            <h3 className="truncate text-[12px] font-bold text-slate-800">{title}</h3>
            {tabs && (
              <div className="flex shrink-0 gap-1 rounded-lg bg-slate-100 p-0.5">
                {tabs.map(([key, label]) => (
                  <button key={key} onClick={() => onTab(key)}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-bold ${active === key ? 'bg-white text-slate-800 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Send to chat:</span>
            <button onClick={() => onSend('image')} disabled={sending}
              className="rounded-md bg-brand-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-brand-700 disabled:opacity-50">
              {sending === 'image' ? 'Sending…' : '🖼 Image'}
            </button>
            <button onClick={() => onSend('pdf')} disabled={sending}
              className="rounded-md bg-violet-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-violet-700 disabled:opacity-50">
              {sending === 'pdf' ? 'Sending…' : '📄 PDF'}
            </button>
            <button onClick={onClose} disabled={sending}
              className="rounded-md border border-slate-200 px-3 py-1.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50">Close</button>
          </div>
        </div>
        <div className="flex-1 overflow-auto bg-slate-100">{children}</div>
      </div>
    </div>
  )
}

/* ── Customer tab ─────────────────────────────────────────────────────────── */

export function PrintshopCustomerTab({ conversationId, lead, onGoToQuote, notify }) {
  if (lead.loading) return <Loading />
  if (lead.error) return <Unavailable error={lead.error} onRetry={lead.reload} />

  return (
    <div className="ps-embed-shell">
      {lead.customer && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3">
          <div>
            <p className="text-[12px] font-bold text-emerald-800">
              ✓ Customer already created — {lead.customer.customer_number}
            </p>
            <p className="mt-0.5 text-[11px] text-emerald-700">
              {lead.customer.name}{lead.customer.company_name ? ` · ${lead.customer.company_name}` : ''}
              {lead.quotations.length > 0 && ` · ${lead.quotations.length} quotation${lead.quotations.length > 1 ? 's' : ''} so far`}
            </p>
          </div>
          <button onClick={() => onGoToQuote?.()} className="shrink-0 rounded-md bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700">
            + New Quotation →
          </button>
        </div>
      )}

      <PrintshopCustomerForm
        key={`customer-${lead.prefillVersion}`}
        conversationId={conversationId}
        prefill={lead.prefill}
        existingCustomer={lead.customer}
        notify={notify}
        onSaved={() => lead.reload()}
        onConvertToQuote={() => onGoToQuote?.()}
      />
    </div>
  )
}

/* ── Quote tab ────────────────────────────────────────────────────────────── */

export function PrintshopQuoteTab({ conversationId, lead, onGoToCustomer, onGoToInvoice, notify, openCompose }) {
  const [preview, setPreview] = useState(null)   // the quote being previewed
  const [sending, setSending] = useState(false)
  // A saved quote is finished; the form is only shown while writing a new one.
  const [composing, setComposing] = useState(false)

  // "Convert to Quotation" ne prefill bhar diya — form KHOLO bhi, warna agent
  // sirf quotations ki list par pahunchta tha aur lagta tha kuch hua hi nahi.
  useEffect(() => { if (openCompose) setComposing(true) }, [openCompose])

  // A customer with no quotations yet goes straight to the form — there is
  // nothing to list, and one click less is one click less.
  useEffect(() => {
    if (!lead.loading && lead.customer && lead.quotations.length === 0) setComposing(true)
  }, [lead.loading, lead.customer, lead.quotations.length])

  if (lead.loading) return <Loading />
  if (lead.error) return <Unavailable error={lead.error} onRetry={lead.reload} />
  if (!lead.customer) return <div className="ps-embed-shell"><NoCustomerYet onGoToCustomer={onGoToCustomer} what="a quotation" /></div>

  // Open the document so the agent can look at it and pick Image or PDF; the
  // send itself happens from the preview's buttons.
  const openForSend = async (quote) => {
    try { setPreview(await printshop.quotations.get(quote.id)) }
    catch (e) { notify?.(e?.message || 'The quotation could not be opened', 'error') }
  }
  const sendToChat = async (format) => {
    if (!preview) return
    setSending(format)
    try {
      const full = preview
      await sendDocumentToChat({
        conversationId,
        selector: '.ps-quote-print .page',
        baseName: full.quote_number,
        caption: `Quotation ${full.quote_number}`,
        format,
      })
      // It has genuinely gone to the customer, so it is Sent — Printshop's rules.
      if (full.status === 'Draft') {
        try { await printshop.quotations.setStatus(full.id, 'Sent'); lead.reload() }
        catch (e) { notify?.(`Sent to the chat, but Printshop still shows it as Draft: ${e.message}`, 'error') }
      }
      notify?.(`Quotation ${full.quote_number} sent to the chat`, 'success')
    } catch (e) {
      notify?.(e?.message || 'The quotation could not be sent', 'error')
    } finally { setSending(false) }
  }

  const convertToInvoice = async (row) => {
    try {
      lead.setInvoiceFromQuote(await printshop.quotations.get(row.id))
      onGoToInvoice?.()
    } catch (e) { notify?.(e?.message || 'Quotation could not be loaded', 'error') }
  }

  return (
    <div className="ps-embed-shell">
      {/* Every quotation this customer has. */}
      <div className="mb-4 rounded-lg border border-slate-200">
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2">
          <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
            Quotations for {lead.customer.name} ({lead.quotations.length})
          </h4>
          <button onClick={() => setComposing((c) => !c)}
            className="rounded-md bg-brand-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-brand-700">
            {composing ? '✕ Close form' : '+ New Quotation'}
          </button>
        </div>
        {lead.quotations.length === 0 ? (
          <p className="px-3 py-4 text-center text-[11px] text-slate-400">No quotations yet — the form below writes the first one.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {lead.quotations.map((q) => (
              <div key={q.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
                <span className="text-[12px] font-bold text-slate-800">{q.quote_number}</span>
                <StatusChip status={q.status} />
                <span className="text-[11px] text-slate-500">{shortDate(q.created_at)}</span>
                <span className="text-[11px] capitalize text-slate-500">{q.order_type || '—'}</span>
                <span className="text-[12px] font-semibold text-slate-800">{money(q.total, q.currency)}</span>
                {q.invoice_number && <span className="rounded bg-violet-50 px-1.5 py-0.5 text-[10px] font-bold text-violet-700">→ {q.invoice_number}</span>}
                <div className="ml-auto flex shrink-0 gap-1.5">
                  <button onClick={async () => {
                    try { setPreview(await printshop.quotations.get(q.id)) }
                    catch (e) { notify?.(e?.message || 'Preview could not be loaded', 'error') }
                  }} className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">Preview</button>
                  <button onClick={() => openForSend(q)} disabled={sending}
                    className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50">Send to Chat</button>
                  <button onClick={() => convertToInvoice(q)}
                    className="rounded-md bg-violet-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-violet-700">
                    {q.invoice_number ? 'Open Invoice' : 'Convert to Invoice'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {composing && (
        <PrintshopQuoteForm
          // A fresh form per attempt: starting a second quotation must not
          // inherit the first one's rows.
          key={`quote-${lead.quotations.length}-${lead.prefillVersion}`}
          conversationId={conversationId}
          leadNumber={lead.link?.lead_number || ''}
          agentName={lead.agent?.name || ''}
          prefill={lead.prefill}
          customer={lead.customer}
          savedQuote={null}
          notify={notify}
          onCreateCustomer={onGoToCustomer}
          onSaved={async (q) => { setComposing(false); await lead.reload(); setPreview(q) }}
          onPreview={async (id) => {
            try { setPreview(await printshop.quotations.get(id)) }
            catch (e) { notify?.(e?.message || 'Preview could not be loaded', 'error') }
          }}
          onSendToChat={openForSend}
        />
      )}

      {preview && (
        <PreviewModal
          title={`Quotation preview — ${preview.quote_number}`}
          sending={sending}
          onSend={sendToChat}
          onClose={() => setPreview(null)}>
          <QuotePreview quote={preview} notify={notify} />
        </PreviewModal>
      )}
    </div>
  )
}

/* ── Invoice tab ──────────────────────────────────────────────────────────── */

export function PrintshopInvoiceTab({ conversationId, lead, onGoToCustomer, onGoToQuote, onGoToOrder, notify }) {
  const [preview, setPreview] = useState(null)     // the invoice being previewed
  const [previewKind, setPreviewKind] = useState('long')
  const [sending, setSending] = useState(false)
  // A blank invoice the agent writes directly, without a quotation behind it.
  const [composing, setComposing] = useState(false)

  // While the agent is on the Invoice tab, poll Printshop silently so a payment
  // made on the link flips the invoice to Paid / due $0 here on its own — the
  // Stripe webhook settles it in Printshop, and this picks that up.
  const { reloadSilent } = lead
  useEffect(() => {
    const id = setInterval(() => { reloadSilent() }, 20000)
    return () => clearInterval(id)
  }, [reloadSilent])

  if (lead.loading) return <Loading />
  if (lead.error) return <Unavailable error={lead.error} onRetry={lead.reload} />
  if (!lead.customer) return <div className="ps-embed-shell"><NoCustomerYet onGoToCustomer={onGoToCustomer} what="an invoice" /></div>

  const quote = lead.invoiceFromQuote

  const openPreview = async (invoiceOrId, kind = 'long') => {
    try {
      setPreviewKind(kind)
      setPreview(typeof invoiceOrId === 'string' ? await printshop.invoices.get(invoiceOrId) : invoiceOrId)
    } catch (e) { notify?.(e?.message || 'Invoice could not be loaded', 'error') }
  }

  // Open the invoice at a given layout so the agent can review it and pick
  // Image or PDF; the send happens from the preview's buttons.
  const openForSend = async (invoiceOrId, kind = 'long') => {
    try {
      setPreviewKind(kind)
      setPreview(typeof invoiceOrId === 'string' ? await printshop.invoices.get(invoiceOrId) : invoiceOrId)
    } catch (e) { notify?.(e?.message || 'Invoice could not be loaded', 'error') }
  }
  // Convert to a sales order: open the Printshop order FORM on the Sales Order
  // tab, pre-filled from this invoice, so the agent reviews it (and attaches the
  // artwork after saving) rather than an order being created behind their back.
  // The list row is only a summary — fetch the FULL invoice (items, addresses,
  // quote link) so every field populates, exactly as Printshop's convert does.
  const convertToOrder = async (inv) => {
    try {
      const full = await printshop.invoices.get(inv.id)
      lead.setConvertInvoice(full)
      lead.setOrderFromInvoice(null)
      onGoToOrder?.()
    } catch (e) { notify?.(e?.message || 'Could not open the sales order form', 'error') }
  }

  const sendToChat = async (format) => {
    if (!preview) return
    setSending(format)
    try {
      const full = preview
      const isShort = previewKind === 'short'
      await sendDocumentToChat({
        conversationId,
        selector: isShort ? '.ps-invoice-receipt .receipt-wrap' : '.ps-invoice-print .page',
        baseName: `${full.invoice_number}${isShort ? '-short' : ''}`,
        caption: `Invoice ${full.invoice_number}`,
        format,
      })
      // Genuinely reached the customer, so it is Sent — Printshop's rules. A
      // settled invoice is left alone: Draft → Sent is the only move this makes.
      if (full.status === 'Draft') {
        try { await printshop.invoices.setStatus(full.id, 'Sent') }
        catch (e) { notify?.(`Sent to the chat, but Printshop still shows it as Draft: ${e.message}`, 'error') }
      }
      // Mint the payment link now, so it is already waiting on the Payment tab.
      printshop.invoices.makePaymentLink(full.id).catch(() => {})
      lead.reload()
      notify?.(`Invoice ${full.invoice_number} sent to the chat`, 'success')
    } catch (e) {
      notify?.(e?.message || 'The invoice could not be sent', 'error')
    } finally { setSending(false) }
  }

  return (
    <div className="ps-embed-shell">
      {/* Every invoice this customer has. */}
      <div className="mb-4 rounded-lg border border-slate-200">
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2">
          <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
            Invoices for {lead.customer.name} ({lead.invoices.length})
          </h4>
          <div className="flex items-center gap-1.5">
          <button onClick={() => lead.reloadSilent?.()} title="Refresh payment status"
            className="rounded-md border border-slate-200 px-2.5 py-1.5 text-[11px] font-bold text-slate-500 hover:bg-slate-50">↻ Refresh</button>
          {(quote || composing) ? (
            <button onClick={() => { lead.setInvoiceFromQuote(null); setComposing(false) }}
              className="rounded-md border border-slate-200 px-3 py-1.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50">
              ✕ Close form
            </button>
          ) : (
            <button onClick={() => { lead.setInvoiceFromQuote(null); setComposing(true) }}
              className="rounded-md bg-brand-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-brand-700">
              + New Invoice
            </button>
          )}
          </div>
        </div>
        {lead.invoices.length === 0 ? (
          <p className="px-3 py-4 text-center text-[11px] text-slate-400">
            No invoices yet — press <strong>+ New Invoice</strong> above to write one directly, or open a
            quotation on the Quote tab and press{' '}
            <button onClick={onGoToQuote} className="font-semibold text-brand-600 underline">Convert to Invoice</button>.
          </p>
        ) : (
          <div className="divide-y divide-slate-100">
            {lead.invoices.map((inv) => (
              <div key={inv.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
                <span className="text-[12px] font-bold text-slate-800">{inv.invoice_number}</span>
                <StatusChip status={inv.status} />
                <span className="text-[11px] text-slate-500">{shortDate(inv.issue_date || inv.created_at)}</span>
                {inv.quote_number && <span className="text-[11px] text-slate-400">from {inv.quote_number}</span>}
                <span className="text-[12px] font-semibold text-slate-800">{money(inv.total, inv.currency)}</span>
                {Number(inv.balance_due) > 0 && <span className="text-[11px] text-rose-600">due {money(inv.balance_due, inv.currency)}</span>}
                <div className="ml-auto flex shrink-0 gap-1.5">
                  <button onClick={() => openPreview(inv.id, 'short')} className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">Short</button>
                  <button onClick={() => openPreview(inv.id, 'long')} className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">Long</button>
                  <button onClick={() => openForSend(inv, 'long')} disabled={sending}
                    className="rounded-md bg-brand-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-brand-700 disabled:opacity-50">Send to Chat</button>
                  <button onClick={() => convertToOrder(inv)}
                    className="rounded-md bg-violet-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-violet-700">Convert to Sales Order</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {(quote || composing) ? (
        <PrintshopInvoiceForm
          key={quote ? `invoice-${quote.id}` : 'invoice-blank'}
          conversationId={conversationId}
          quote={quote}
          customer={lead.customer}
          agentName={lead.agent?.name || ''}
          savedInvoice={null}
          notify={notify}
          onSaved={async (inv) => { setComposing(false); await lead.reload(); if (inv) { setPreview(inv); setPreviewKind('long') } }}
          onPreview={(inv, kind) => { setPreview(inv); setPreviewKind(kind || 'long') }}
        />
      ) : (
        <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-3 py-6 text-center text-[11px] text-slate-400">
          Press <strong>+ New Invoice</strong> to write one directly (for a walk-up order, no quotation needed),
          or pick a quotation on the Quote tab and press <strong>Convert to Invoice</strong>.
        </p>
      )}

      {preview && (
        <PreviewModal
          title={`Invoice preview — ${preview.invoice_number}`}
          tabs={[['short', '🧾 Short'], ['long', '📄 Long']]}
          active={previewKind}
          onTab={setPreviewKind}
          sending={sending}
          onSend={sendToChat}
          onClose={() => setPreview(null)}>
          {previewKind === 'short'
            ? <InvoiceReceiptPreview invoice={preview} notify={notify} />
            : <InvoicePreview invoice={preview} notify={notify} />}
        </PreviewModal>
      )}
    </div>
  )
}

/* ── Payment tab ──────────────────────────────────────────────────────────── */

// One row: an invoice and its payment link. Reads the existing link; mints one
// (finalising a draft first) only when the agent asks. Copy puts the URL on the
// clipboard; Send to Chat drops it into the conversation as a message.
function PaymentRow({ conversationId, invoice, notify, onChanged }) {
  const [state, setState] = useState({ loading: true, url: null, payable: null, reason: '' })
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    setState((s) => ({ ...s, loading: true }))
    try {
      const d = await printshop.invoices.paymentLink(invoice.id)
      setState({ loading: false, url: d.url, payable: d.payable, reason: d.reason || '' })
    } catch (e) {
      setState({ loading: false, url: null, payable: false, reason: e?.message || 'could not load' })
    }
  }, [invoice.id])

  useEffect(() => { refresh() }, [refresh])

  const make = async () => {
    setBusy(true)
    try {
      const d = await printshop.invoices.makePaymentLink(invoice.id)
      setState({ loading: false, url: d.url, payable: true, reason: '' })
      onChanged?.()
      notify?.(`Payment link ready for ${invoice.invoice_number}`, 'success')
    } catch (e) { notify?.(e?.message || 'Payment link could not be created', 'error') }
    finally { setBusy(false) }
  }

  const copy = async () => {
    try { await navigator.clipboard.writeText(state.url); notify?.('Link copied', 'success') }
    catch { notify?.('Could not copy — select and copy the link manually', 'error') }
  }

  const sendToChat = async () => {
    setBusy(true)
    try {
      await api.post('/api/meta/send', {
        conversationId,
        text: `Here is the secure payment link for invoice ${invoice.invoice_number} (${money(invoice.balance_due || invoice.total, invoice.currency)}):\n${state.url}`,
        clientTs: Date.now(),
        clientId: `paylink-${invoice.id}`,
      })
      notify?.('Payment link sent to the chat', 'success')
    } catch (e) { notify?.(e?.message || 'Could not send the link', 'error') }
    finally { setBusy(false) }
  }

  const paid = invoice.status === 'Paid' || !(Number(invoice.balance_due) > 0)

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
      <span className="text-[12px] font-bold text-slate-800">{invoice.invoice_number}</span>
      <StatusChip status={invoice.status} />
      <span className="text-[12px] font-semibold text-slate-800">{money(invoice.total, invoice.currency)}</span>
      {Number(invoice.balance_due) > 0
        ? <span className="text-[11px] text-rose-600">due {money(invoice.balance_due, invoice.currency)}</span>
        : <span className="text-[11px] font-semibold text-emerald-600">settled</span>}

      <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        {paid ? (
          <span className="text-[11px] font-semibold text-emerald-600">✓ Paid — no link needed</span>
        ) : state.loading ? (
          <span className="text-[11px] text-slate-400">Checking link…</span>
        ) : state.url ? (
          <>
            <a href={state.url} target="_blank" rel="noreferrer" className="max-w-[220px] truncate text-[11px] text-brand-600 underline" title={state.url}>{state.url}</a>
            <button onClick={copy} className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">Copy</button>
            <button onClick={sendToChat} disabled={busy} className="rounded-md bg-brand-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-brand-700 disabled:opacity-50">Send to Chat</button>
          </>
        ) : (
          <button onClick={make} disabled={busy}
            className="rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50">
            {busy ? 'Working…' : (invoice.status === 'Draft' ? 'Finalise & get link' : 'Generate payment link')}
          </button>
        )}
      </div>
    </div>
  )
}

// Printshop's "Generate Payment Link" screen, inside the lead panel. The
// customer is the chat's own customer (locked); the agent enters the item and
// shipping amounts, a currency and a note, and Generate mints Printshop's real
// pay link. The amount is fixed on Printshop's side (item + shipping) — no money
// maths happen here — and paying it records a real payment against the customer.
const PAYLINK_CURRENCIES = ['USD', 'CAD', 'GBP', 'EUR', 'AUD']
function AdvancePaymentLinkForm({ conversationId, customer, notify, onGenerated }) {
  const [item, setItem] = useState('')
  const [shipping, setShipping] = useState('')
  const [currency, setCurrency] = useState('USD')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [link, setLink] = useState('')
  const [copied, setCopied] = useState(false)

  const itemNum = Number(item) || 0
  const shipNum = Number(shipping) || 0
  const total = +(itemNum + shipNum).toFixed(2)

  useEffect(() => { setLink(''); setCopied(false) }, [item, shipping, currency])

  const generate = async () => {
    if (!(total > 0)) { notify?.('Enter an amount greater than zero', 'error'); return }
    setBusy(true)
    try {
      const d = await printshop.paymentLinks.createAdvance({
        customerId: customer.id, itemAmount: itemNum, shippingAmount: shipNum,
        currency, description: description.trim() || null,
      })
      setLink(d.url)
      try { await navigator.clipboard.writeText(d.url); setCopied(true) } catch { /* best-effort */ }
      onGenerated?.()
      notify?.('Payment link generated', 'success')
    } catch (e) { notify?.(e?.message || 'The payment link could not be generated', 'error') }
    finally { setBusy(false) }
  }

  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setCopied(true); notify?.('Link copied', 'success') }
    catch { notify?.('Could not copy — select the link and copy manually', 'error') }
  }

  const sendToChat = async () => {
    setBusy(true)
    try {
      await api.post('/api/meta/send', {
        conversationId,
        text: `Here is your secure payment link${description.trim() ? ` for ${description.trim()}` : ''} (${money(total, currency)}):\n${link}`,
        clientTs: Date.now(),
        clientId: `advance-paylink-${Date.now()}`,
      })
      notify?.('Payment link sent to the chat', 'success')
    } catch (e) { notify?.(e?.message || 'Could not send the link', 'error') }
    finally { setBusy(false) }
  }

  return (
    <div className="rounded-lg border border-slate-200 p-3">
      <h4 className="mb-1 text-[11px] font-bold uppercase tracking-wide text-slate-500">Generate Payment Link</h4>
      <div className="mb-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-[12px]">
        <span className="text-slate-400">Customer:</span> <b className="text-slate-700">{customer.name}</b>
        <span className="ml-2 text-[10px] text-slate-400">payment is recorded against them</span>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label><span className="ni-payment-label">Item amount</span>
          <input className="ni-info-select" style={{ width: '100%' }} inputMode="decimal" placeholder="0.00"
            value={item} onChange={(e) => setItem(e.target.value.replace(/[^0-9.]/g, ''))} /></label>
        <label><span className="ni-payment-label">Shipping amount</span>
          <input className="ni-info-select" style={{ width: '100%' }} inputMode="decimal" placeholder="0.00"
            value={shipping} onChange={(e) => setShipping(e.target.value.replace(/[^0-9.]/g, ''))} /></label>
        <label><span className="ni-payment-label">Currency</span>
          <select className="ni-info-select" style={{ width: '100%' }} value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {PAYLINK_CURRENCIES.map((c) => <option key={c}>{c}</option>)}
          </select></label>
        <label><span className="ni-payment-label">Description (shown to customer)</span>
          <input className="ni-info-select" style={{ width: '100%' }} placeholder="e.g. 500 DTF transfers — advance"
            value={description} onChange={(e) => setDescription(e.target.value)} /></label>
      </div>
      <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2">
        <div className="text-[12px] text-slate-600">Total <strong className="text-[15px] text-slate-900">{money(total, currency)}</strong></div>
        <button onClick={generate} disabled={busy || !(total > 0)}
          className="rounded-md bg-brand-600 px-4 py-1.5 text-[12px] font-bold text-white hover:bg-brand-700 disabled:opacity-50">
          {busy ? 'Generating…' : '🔗 Generate payment link'}
        </button>
      </div>
      {link && (
        <div className="mt-3 rounded-lg border border-emerald-300 bg-emerald-50/40 p-3">
          <div className="mb-1 text-[11px] font-bold text-emerald-700">✓ Link ready</div>
          <input className="ni-link-input" readOnly value={link} style={{ width: '100%' }} onFocus={(e) => e.currentTarget.select()} />
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button onClick={copy} className="rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">{copied ? 'Copied' : 'Copy link'}</button>
            <button onClick={sendToChat} disabled={busy} className="rounded-md bg-brand-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-brand-700 disabled:opacity-50">Send to Chat</button>
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
            When <strong>{customer.name}</strong> pays, the payment is saved in Printshop against their name — and shows here as Paid. The amount is fixed and the link never expires.
          </p>
        </div>
      )}
    </div>
  )
}

function AdvanceLinkRow({ pl }) {
  const paid = pl.status === 'paid'
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
      <span className="text-[12px] font-bold text-slate-800">{money(pl.amount, pl.currency)}</span>
      <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${paid ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>{paid ? 'Paid' : 'Awaiting payment'}</span>
      {pl.description && <span className="text-[11px] text-slate-500">{pl.description}</span>}
      <span className="ml-auto text-[11px] text-slate-400">{shortDate(paid ? pl.paid_at : pl.created_at)}</span>
    </div>
  )
}

export function PrintshopPaymentTab({ conversationId, lead, onGoToCustomer, onGoToInvoice, notify }) {
  const { reloadSilent } = lead
  const [composing, setComposing] = useState(false)
  const [advanceLinks, setAdvanceLinks] = useState([])

  const customerId = lead.customer?.id || null
  const loadAdvance = useCallback(async () => {
    if (!customerId) return
    try { setAdvanceLinks(await printshop.paymentLinks.listAdvance(customerId)) } catch { /* keep */ }
  }, [customerId])
  useEffect(() => { loadAdvance() }, [loadAdvance])

  useEffect(() => {
    const id = setInterval(() => { reloadSilent(); loadAdvance() }, 20000)
    return () => clearInterval(id)
  }, [reloadSilent, loadAdvance])

  if (lead.loading) return <Loading />
  if (lead.error) return <Unavailable error={lead.error} onRetry={lead.reload} />
  if (!lead.customer) return <div className="ps-embed-shell"><NoCustomerYet onGoToCustomer={onGoToCustomer} what="a payment" /></div>

  return (
    <div className="ps-embed-shell space-y-4">
      {/* Invoice pay links */}
      <div className="rounded-lg border border-slate-200">
        <div className="border-b border-slate-200 px-3 py-2">
          <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
            Payment links for {lead.customer.name} ({lead.invoices.length} invoice{lead.invoices.length === 1 ? '' : 's'})
          </h4>
          <p className="mt-0.5 text-[10px] text-slate-400">
            Each invoice's own Printshop pay link — one link per invoice, the same URL the customer pays on. Copy it or send it to the chat.
          </p>
        </div>
        {lead.invoices.length === 0 ? (
          <p className="px-3 py-4 text-center text-[11px] text-slate-400">
            No invoices yet — make one on the{' '}
            <button onClick={onGoToInvoice} className="font-semibold text-brand-600 underline">Invoice</button> tab, and its payment link appears here.
          </p>
        ) : (
          <div className="divide-y divide-slate-100">
            {lead.invoices.map((inv) => (
              <PaymentRow key={inv.id} conversationId={conversationId} invoice={inv} notify={notify} onChanged={lead.reload} />
            ))}
          </div>
        )}
      </div>

      {/* Advance / direct payment links (no invoice) */}
      <div className="rounded-lg border border-slate-200">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2">
          <div>
            <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Direct payment links ({advanceLinks.length})</h4>
            <p className="mt-0.5 text-[10px] text-slate-400">A pay link for any amount — no invoice needed. The money records against {lead.customer.name} when they pay.</p>
          </div>
          <button onClick={() => setComposing((v) => !v)}
            className={`rounded-md px-3 py-1.5 text-[11px] font-bold ${composing ? 'border border-slate-200 text-slate-600 hover:bg-slate-50' : 'bg-brand-600 text-white hover:bg-brand-700'}`}>
            {composing ? '✕ Close' : '+ Generate Payment Link'}
          </button>
        </div>

        {composing && (
          <div className="p-3">
            <AdvancePaymentLinkForm conversationId={conversationId} customer={lead.customer} notify={notify} onGenerated={loadAdvance} />
          </div>
        )}

        {advanceLinks.length === 0 ? (
          !composing && <p className="px-3 py-4 text-center text-[11px] text-slate-400">No direct links yet — press <strong>+ Generate Payment Link</strong> to make one.</p>
        ) : (
          <div className="divide-y divide-slate-100">
            {advanceLinks.map((pl) => <AdvanceLinkRow key={pl.id} pl={pl} />)}
          </div>
        )}
      </div>
    </div>
  )
}

/* ── Sales Order tab ──────────────────────────────────────────────────────── */

// The one place artwork is captured. A file becomes a data URL and goes to the
// order's artwork store on Printshop; the list refreshes from what was saved.
function OrderArtwork({ order, notify, onChanged }) {
  const [arts, setArts] = useState(Array.isArray(order.artworks) ? order.artworks : [])
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try { setArts(await printshop.orders.artworks(order.id)) } catch { /* keep */ }
  }, [order.id])
  useEffect(() => { load() }, [load])

  const onFiles = async (files) => {
    const list = [...files]
    if (!list.length) return
    setBusy(true)
    try {
      for (const f of list) {
        const dataBase64 = await new Promise((res, rej) => {
          const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f)
        })
        await printshop.orders.addArtwork(order.id, { name: f.name.replace(/\.[^.]+$/, ''), fileName: f.name, dataBase64 })
      }
      await load(); onChanged?.()
      notify?.(`${list.length} artwork${list.length > 1 ? 's' : ''} added`, 'success')
    } catch (e) { notify?.(e?.message || 'Artwork upload failed', 'error') }
    finally { setBusy(false) }
  }

  const remove = async (a) => {
    setBusy(true)
    try { await printshop.orders.removeArtwork(order.id, a.id); await load(); onChanged?.() }
    catch (e) { notify?.(e?.message || 'Could not remove artwork', 'error') }
    finally { setBusy(false) }
  }

  return (
    <div className="rounded-lg border border-slate-200 p-3">
      <div className="mb-2 flex items-center justify-between">
        <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Artwork ({arts.length})</h4>
        <label className={`cursor-pointer rounded-md bg-brand-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-brand-700 ${busy ? 'opacity-50' : ''}`}>
          {busy ? 'Uploading…' : '+ Upload artwork'}
          <input type="file" accept="image/*,.pdf" multiple hidden disabled={busy}
            onChange={(e) => { onFiles(e.target.files); e.target.value = '' }} />
        </label>
      </div>
      {arts.length === 0 ? (
        <p className="py-3 text-center text-[11px] text-slate-400">No artwork yet — a sales order needs its artwork before it goes to production.</p>
      ) : (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {arts.map((a) => (
            <div key={a.id} className="overflow-hidden rounded-lg border border-slate-200">
              <div className="flex h-20 items-center justify-center bg-slate-50">
                {a.file_url && a.file_type !== 'pdf'
                  ? <img src={a.file_url} alt={a.name} className="max-h-full max-w-full object-contain" />
                  : <span className="text-[10px] text-slate-400">{(a.file_type || 'file').toUpperCase()}</span>}
              </div>
              <div className="flex items-center justify-between gap-1 px-1.5 py-1">
                <span className="truncate text-[10px] font-semibold text-slate-600" title={a.name}>{a.artwork_no || a.name}</span>
                <button onClick={() => remove(a)} disabled={busy} className="shrink-0 text-[11px] text-rose-500 hover:text-rose-700">✕</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// The converted/created order — shown as the EXACT Printshop SALES ORDER document
// (a faithful port, `OrderPreview`), plus artwork upload and Send beneath it.
function OpenOrderView({ order, notify, onArtworkChanged, onPreview }) {
  return (
    <div className="space-y-3">
      {/* Control bar — order id + the way to review and send */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
        <div>
          <span className="text-[13px] font-bold text-slate-800">{order.order_number}</span>
          <StatusChip status={order.status} />
          <span className="ml-2 text-[11px] capitalize text-slate-500">{order.order_type}</span>
          {order.invoice_number && <span className="ml-2 text-[11px] text-slate-400">from {order.invoice_number}</span>}
        </div>
        <button onClick={onPreview} className="rounded-md bg-violet-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-violet-700">Preview &amp; Send</button>
      </div>

      {/* The sales order exactly as Printshop prints it */}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <OrderPreview order={order} notify={notify} embedded />
      </div>

      {/* Artwork upload — the thing a work order still needs before production */}
      <OrderArtwork order={order} notify={notify} onChanged={onArtworkChanged} />
    </div>
  )
}

export function PrintshopSalesOrderTab({ conversationId, lead, onGoToCustomer, onGoToInvoice, notify, artworkSeed }) {
  const [openOrder, setOpenOrder] = useState(null)   // the order being worked on (full getById)
  const [preview, setPreview] = useState(null)
  const [sending, setSending] = useState(false)
  // Writing a new order directly (no invoice behind it).
  const [composing, setComposing] = useState(false)
  // Artworks dragged/clicked from the Lead Details "Artwork" panel → seed DTF lines.
  const [dtfSeed, setDtfSeed] = useState(null)   // { arts:[...], nonce }
  const [dropHint, setDropHint] = useState(false)
  // Converting an invoice: the order FORM, pre-filled from that invoice + its
  // quotation, so the agent reviews it and saves.
  const convertInvoice = lead.convertInvoice
  const [convertQuote, setConvertQuote] = useState(null)

  // When the agent converted an invoice, load that order fully so its items and
  // artwork are here to work on. (Legacy path — convert now opens the form.)
  const wantId = lead.orderFromInvoice?.id || null
  useEffect(() => {
    if (!wantId) return
    let live = true
    printshop.orders.get(wantId).then((o) => { if (live) setOpenOrder(o) }).catch(() => {})
    return () => { live = false }
  }, [wantId])

  // Pull the invoice's quotation so the form can hydrate its item lines.
  useEffect(() => {
    const qid = convertInvoice?.quote_id
    if (!qid) { setConvertQuote(null); return }
    let live = true
    printshop.quotations.get(qid).then((q) => { if (live) setConvertQuote(q) }).catch(() => {})
    return () => { live = false }
  }, [convertInvoice?.quote_id])

  // Printshop keeps ONE sales order per invoice. If this invoice already has one,
  // don't send the agent into a convert form that would only fail with "a sales
  // order already exists" — open the order they already have instead.
  const existingForInvoice = convertInvoice ? lead.orders.find((o) => o.invoice_id === convertInvoice.id) : null
  useEffect(() => {
    if (!convertInvoice || !existingForInvoice) return
    let live = true
    printshop.orders.get(existingForInvoice.id)
      .then((o) => { if (live) { setOpenOrder(o); lead.setConvertInvoice(null); notify?.(`This invoice already has sales order ${o.order_number} — opened it.`, 'info') } })
      .catch(() => {})
    return () => { live = false }
  }, [convertInvoice, existingForInvoice?.id])

  // Seed DTF lines from a dragged/clicked artwork: open the compose form (unless an
  // invoice is being converted — that form is already up) and hand the line to it.
  const applyArtworks = useCallback((arts) => {
    if (!arts?.length) return
    setDtfSeed((p) => ({ arts, nonce: (p?.nonce || 0) + 1 }))
    if (!convertInvoice) { setOpenOrder(null); setComposing(true) }
  }, [convertInvoice])
  // Click-to-add path from the Artwork panel (a bumped nonce = one new artwork).
  useEffect(() => { if (artworkSeed?.nonce) applyArtworks(artworkSeed.arts) }, [artworkSeed?.nonce])  // eslint-disable-line react-hooks/exhaustive-deps

  const onArtDragOver = (e) => {
    if (!e.dataTransfer.types.includes(ART_DRAG_MIME)) return
    e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; if (!dropHint) setDropHint(true)
  }
  const onArtDrop = (e) => {
    if (!e.dataTransfer.types.includes(ART_DRAG_MIME)) return
    e.preventDefault(); setDropHint(false)
    try { applyArtworks([JSON.parse(e.dataTransfer.getData(ART_DRAG_MIME))]) } catch { /* bad payload — ignore */ }
  }

  if (lead.loading) return <Loading />
  if (lead.error) return <Unavailable error={lead.error} onRetry={lead.reload} />
  if (!lead.customer) return <div className="ps-embed-shell"><NoCustomerYet onGoToCustomer={onGoToCustomer} what="a sales order" /></div>

  const openExisting = async (id) => {
    try { setOpenOrder(await printshop.orders.get(id)) }
    catch (e) { notify?.(e?.message || 'Order could not be opened', 'error') }
  }

  const refreshOpen = async () => {
    if (!openOrder) return
    try { setOpenOrder(await printshop.orders.get(openOrder.id)) } catch { /* keep */ }
  }

  const sendToChat = async (format) => {
    if (!preview) return
    setSending(format)
    try {
      await sendDocumentToChat({
        conversationId,
        selector: '.ps-order-print .page',
        baseName: preview.order_number,
        caption: `Sales Order ${preview.order_number}`,
        format,
      })
      if (preview.status === 'Draft') {
        try { await printshop.orders.setStatus(preview.id, 'Confirmed'); lead.reload() } catch { /* leave as is */ }
      }
      notify?.(`Sales order ${preview.order_number} sent to the chat`, 'success')
    } catch (e) { notify?.(e?.message || 'The sales order could not be sent', 'error') }
    finally { setSending(false) }
  }

  const closeForm = () => { setOpenOrder(null); lead.setOrderFromInvoice(null); lead.setConvertInvoice(null); setComposing(false) }

  return (
    <div className={`ps-embed-shell${dropHint ? ' relative rounded-lg outline-dashed outline-2 outline-fuchsia-400' : ''}`}
      onDragOver={onArtDragOver} onDragLeave={(e) => { if (e.currentTarget === e.target) setDropHint(false) }} onDrop={onArtDrop}>
      {dropHint && (
        <div className="pointer-events-none absolute inset-0 z-20 grid place-items-center rounded-lg bg-fuchsia-50/70">
          <span className="rounded-full bg-fuchsia-600 px-3 py-1.5 text-[12px] font-bold text-white shadow">Drop to add a DTF line 🎨</span>
        </div>
      )}
      {/* Every sales order this customer has. */}
      <div className="mb-4 rounded-lg border border-slate-200">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2">
          <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
            Sales orders for {lead.customer.name} ({lead.orders.length})
          </h4>
          <div className="flex items-center gap-1.5">
            {(openOrder || composing || convertInvoice) && (
              <button onClick={closeForm} className="rounded-md border border-slate-200 px-3 py-1.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50">✕ Close</button>
            )}
            <button onClick={() => { setOpenOrder(null); lead.setOrderFromInvoice(null); lead.setConvertInvoice(null); setComposing(true) }}
              className="rounded-md bg-brand-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-brand-700">
              + New Sales Order
            </button>
          </div>
        </div>
        {lead.orders.length === 0 ? (
          <p className="px-3 py-4 text-center text-[11px] text-slate-400">
            No sales orders yet — press <strong>+ New Sales Order</strong> to write one directly (pick a type, enter the lines), or open an invoice on the{' '}
            <button onClick={onGoToInvoice} className="font-semibold text-brand-600 underline">Invoice</button> tab and press <strong>→ Sales Order</strong>.
          </p>
        ) : (
          <div className="divide-y divide-slate-100">
            {lead.orders.map((o) => (
              <div key={o.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2">
                <span className="text-[12px] font-bold text-slate-800">{o.order_number}</span>
                <StatusChip status={o.status} />
                <span className="text-[11px] text-slate-500">{shortDate(o.created_at)}</span>
                <span className="text-[11px] capitalize text-slate-500">{o.order_type}</span>
                {o.invoice_number && <span className="text-[11px] text-slate-400">from {o.invoice_number}</span>}
                <span className="text-[12px] font-semibold text-slate-800">{money(o.total, o.currency)}</span>
                <div className="ml-auto flex shrink-0 gap-1.5">
                  <button onClick={() => openExisting(o.id)} className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">Open</button>
                  <button onClick={async () => { try { setPreview(await printshop.orders.get(o.id)) } catch (e) { notify?.(e?.message, 'error') } }}
                    className="rounded-md bg-brand-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-brand-700">Preview / Send</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* New sales order written directly, or an invoice being converted — the
          same Printshop order form either way, pre-filled when converting. */}
      {(composing || convertInvoice) && (
        <PrintshopOrderForm
          key={convertInvoice ? `convert-${convertInvoice.id}` : 'compose'}
          conversationId={conversationId}
          customer={lead.customer}
          agentName={lead.agent?.name || ''}
          invoice={convertInvoice || null}
          quote={convertInvoice ? convertQuote : null}
          seedArtworks={dtfSeed?.arts}
          seedNonce={dtfSeed?.nonce}
          notify={notify}
          onCancel={closeForm}
          onSaved={async (order) => {
            setComposing(false)
            lead.setConvertInvoice(null)
            // Load the saved order once, then show it three ways — inline (with
            // artwork), and straight into the preview modal — the same "saved →
            // preview" beat the Quote and Invoice tabs give.
            let full = order
            try { full = await printshop.orders.get(order.id) } catch { /* use what create returned */ }
            setOpenOrder(full)
            setPreview(full)
            await (lead.reloadSilent ? lead.reloadSilent() : lead.reload())
          }}
        />
      )}

      {/* The converted/created order — its exact data from Printshop, its artwork,
          and a way to review + send. The order is already saved in Printshop
          (convert or create wrote it); this shows what it holds and takes the
          artwork it still needs. */}
      {openOrder && <OpenOrderView order={openOrder} notify={notify} onArtworkChanged={() => { refreshOpen(); lead.reload() }} onPreview={async () => { try { setPreview(await printshop.orders.get(openOrder.id)) } catch (e) { notify?.(e?.message, 'error') } }} />}

      {preview && (
        <PreviewModal
          title={`Sales order preview — ${preview.order_number}`}
          sending={sending}
          onSend={sendToChat}
          onClose={() => setPreview(null)}>
          <OrderPreview order={preview} notify={notify} />
        </PreviewModal>
      )}
    </div>
  )
}
