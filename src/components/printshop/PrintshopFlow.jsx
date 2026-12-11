// ============================================================
// The Customer → Quotation → Invoice flow, as the agent sees it in the lead
// panel. Printshop holds every record; this is only the wiring.
//
//   Customer tab  Printshop's New Customer form, pre-filled from this chat.
//                 Saving it turns the lead into a customer — but it is no
//                 longer a gate: a quotation saved for a lead with no customer
//                 creates the customer from the quotation's own fields, which
//                 are the same fields. The tab stays for reading and editing
//                 what is on file.
//   Quote tab     Every quotation this customer has, and Printshop's New
//                 Quotation form to add another — because a customer orders
//                 again next week and that is a second quote, not an edit of
//                 the first. Save → Preview → Send to Chat.
//   Invoice tab   Convert to Invoice from a quotation opens Printshop's New
//                 Invoice form with everything already filled; the agent
//                 changes what needs changing and saves. Both previews —
//                 short and long — then Send to Chat.
// ============================================================
import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../../lib/api.js'
import { printshop, psImgFallback } from '../../lib/printshop.js'
import { useXv } from '../../lib/xv.js'
import { copyText } from '../../lib/clipboard.js'
import { PrintshopCustomerForm } from './PrintshopCustomerForm.jsx'
import { PrintshopQuoteForm } from './PrintshopQuoteForm.jsx'
import { PrintshopInvoiceForm } from './PrintshopInvoiceForm.jsx'
import { QuotePreview } from './QuotePreview.jsx'
import { InvoicePreview } from './InvoicePreview.jsx'
import { InvoiceReceiptPreview } from './InvoiceReceiptPreview.jsx'
import { OrderPreview } from './OrderPreview.jsx'
import { PrintshopOrderForm } from './PrintshopOrderForm.jsx'
import { buildPdf, downloadPdf } from './docExport.js'
import { XvSavedQuote, XvSavedInvoice, XvSavedOrder, XvDocPicker, LinkPaymentsModal, needsPaymentLink, autoAttachPayment } from './XvSavedDocs.jsx'
import '../../styles/printshop-forms.css'

// Drag payload type for artworks dragged from the Lead Details "Artwork" panel
// (must match ART_DRAG_MIME in LeadPanel.jsx).
const ART_DRAG_MIME = 'application/x-decoinks-artwork'

// Invoice par kitna bakaya hai.
//
// `balance_due` par bharosa nahi kiya ja sakta: Printshop use bharta hi nahi —
// database ki saari 147 invoices par wo 0 hai, chahe total 308 ho aur mila kuch
// bhi na ho. Us par lagi hui shart `!(Number(balance_due) > 0)` isliye hamesha
// sach hoti thi aur har invoice "Paid - no link needed" dikhati thi, Draft bhi.
// Total me se jitna mila utna ghata kar khud nikaalte hain.
const dueOf = (inv) => {
  const total = Number(inv?.total) || 0
  const paid = Number(inv?.amount_paid) || 0
  const stated = Number(inv?.balance_due)
  return Number.isFinite(stated) && stated > 0 ? stated : Math.max(total - paid, 0)
}
const isPaid = (inv) => String(inv?.status || '') === 'Paid'
  || (Number(inv?.total) > 0 && dueOf(inv) <= 0)

const money = (n, cur = 'USD') => {
  const v = Number(n ?? 0) || 0
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur }).format(v) }
  catch { return `$${v.toFixed(2)}` }
}
const shortDate = (d) => d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'

// Newest first — the extended view opens the latest saved document.
const newestFirst = (rows) => [...(rows || [])].sort((a, b) =>
  (Date.parse(b.created_at || b.issue_date || 0) || 0) - (Date.parse(a.created_at || a.issue_date || 0) || 0))

/**
 * Extended view: which saved document is on screen. Picks the newest unless the
 * agent chose another in the "Q-1042 ▾" picker, and loads it in full (the list
 * rows are only summaries). Refetches when the row's status / money changes, so a
 * background refresh (payment landed, Draft → Sent) shows up on its own.
 */
function useXvSavedDoc(enabled, rows, get, notify) {
  const [pick, setPick] = useState(null)
  const [doc, setDoc] = useState(null)
  const [error, setError] = useState('')
  const [nonce, setNonce] = useState(0)     // bumped by Retry
  const sorted = useMemo(() => newestFirst(rows), [rows])
  const id = (pick && sorted.some((r) => r.id === pick)) ? pick : (sorted[0]?.id || null)
  const row = sorted.find((r) => r.id === id)
  const key = row ? [row.id, row.status, row.total, row.amount_paid, row.balance_due, row.invoice_number, row.updated_at].join('|') : ''
  useEffect(() => {
    if (!enabled || !id) return
    let live = true
    setError('')
    get(id).then((d) => { if (live) setDoc(d) })
      .catch((e) => {
        if (!live) return
        const msg = e?.message || 'The saved document could not be loaded'
        setError(msg); notify?.(msg, 'error')
      })
    return () => { live = false }
  }, [enabled, key, nonce])   // eslint-disable-line react-hooks/exhaustive-deps
  const current = doc && doc.id === id ? doc : null
  return { sorted, id, doc: current, error: current ? '' : error, retry: () => setNonce((n) => n + 1), setPick }
}

// Extended view: the saved document could not be loaded — say so, offer Retry,
// and fall back to the plain list of documents.
function XvLoadError({ error, onRetry, onShowList }) {
  return (
    <div className="mb-4 rounded-lg border border-dashed border-rose-200 bg-rose-50/50 p-4 text-center">
      <p className="text-[12px] font-semibold text-rose-700">The saved document could not be loaded</p>
      <p className="mt-1 text-[11px] text-rose-600">{error}</p>
      <div className="mt-3 flex justify-center gap-2">
        <button type="button" onClick={onRetry} className="rounded-md border border-rose-200 bg-white px-3 py-1.5 text-[11px] font-bold text-rose-700 hover:bg-rose-50">Retry</button>
        <button type="button" onClick={onShowList} className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50">Show list</button>
      </div>
    </div>
  )
}

// After the preview modal has rendered the document, turn it into a PDF download —
// the same capture the preview's own Download button uses.
function useAutoPdf(preview, selector, name, notify) {
  const [want, setWant] = useState(false)
  useEffect(() => {
    if (!want || !preview) return
    let live = true
    const t = setTimeout(async () => {
      try { await downloadPdf(selector, name(preview)) }
      catch (e) { notify?.(e?.message || 'Could not build the PDF', 'error') }
      finally { if (live) setWant(false) }
    }, 250)
    return () => { live = false; clearTimeout(t) }
  }, [want, preview])   // eslint-disable-line react-hooks/exhaustive-deps
  return [want, setWant]
}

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
  // Kis raaste se prefill aaya: 'order_summary' sirf Order Summary ke "Convert to Quotation" se.
  // Quote form isi par "Created from Order Summary" dikhata hai (Extract se bhare form par nahi).
  const [prefillSource, setPrefillSource] = useState(null)
  const refreshPrefill = useCallback(async (overlay, source = null) => {
    if (!conversationId) return
    try {
      const prefill = await printshop.prefill(conversationId, overlay || {})
      setState((s) => ({ ...s, prefill }))
      setPrefillSource(source)
      setPrefillVersion((v) => v + 1)
      return prefill
    } catch (e) {
      // Pehle yeh error chup-chaap nigal liya jata tha — bridge fail hone par kuch
      // fill nahi hota tha aur agent ko pata bhi nahi chalta tha ki kyun.
      throw new Error(`Printshop prefill failed: ${e?.message || 'unknown error'}`)
    }
  }, [conversationId])

  return { ...state, invoiceFromQuote, setInvoiceFromQuote, orderFromInvoice, setOrderFromInvoice, convertInvoice, setConvertInvoice, reload: load, reloadSilent, refreshPrefill, prefillVersion, prefillSource }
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
  // Artwork thumbnails are resized on the server on first request and can take seconds; a 1.2 s wait sent
  // documents with the first rows' artwork and empty boxes below (owner, 1 Dec 2026). Wait up to 15 s each.
  const imgs = [...node.querySelectorAll('img')]
  await Promise.all(imgs.map((im) => im.complete
    ? null
    : new Promise((r) => { im.addEventListener('load', r, { once: true }); im.addEventListener('error', r, { once: true }); setTimeout(r, 15000) })))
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
    // Fit to page width and paginate across as many pages as the document needs,
    // so a long invoice comes through whole and readable — not shrunk onto one page.
    const pdf = await buildPdf(canvas)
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

  // Nothing to list yet — whether because the customer is new or because there
  // is no customer on file at all — so open the form. One click less.
  useEffect(() => {
    if (!lead.loading && lead.quotations.length === 0) setComposing(true)
  }, [lead.loading, lead.quotations.length])

  // Extended view only: the saved quotation shown in the mockup layout.
  const xv = useXv()
  const xvQ = useXvSavedDoc(xv && !lead.loading, lead.quotations, printshop.quotations.get, notify)
  const [xvListMode, setXvListMode] = useState(false)   // "Show list" after a failed load
  const [pdfWanted, setPdfWanted] = useAutoPdf(preview, '.ps-quote-print', (q) => `Quotation-${q.quote_number || ''}`, notify)

  if (lead.loading) return <Loading />
  if (lead.error) return <Unavailable error={lead.error} onRetry={lead.reload} />
  // No gate on a missing customer any more. The quotation form already carries
  // the name, email, phone and addresses read out of the chat, and saving it
  // creates the customer from exactly those fields — so sending the agent to
  // the Customer tab first only asked for the same details twice.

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

  // Extended view: a saved quotation opens in the mockup layout (read-only).
  const xvHasDocs = xv && xvQ.sorted.length > 0 && !xvListMode
  const xvSaved = xvHasDocs && !composing
  const xvSwitch = xvHasDocs
    ? <XvDocPicker docs={xvQ.sorted} currentId="" numberOf={(d) => d.quote_number}
        onPick={(id) => { if (!window.confirm('Discard this unsaved quotation?')) return; xvQ.setPick(id); setComposing(false) }} />
    : null

  return (
    <div className="ps-embed-shell">
      {xvSaved && (xvQ.doc ? (
        <XvSavedQuote
          quote={xvQ.doc}
          docs={xvQ.sorted}
          leadNumber={lead.link?.lead_number || ''}
          busy={pdfWanted ? 'pdf' : ''}
          onPick={xvQ.setPick}
          onNew={() => setComposing(true)}
          onPreview={() => setPreview(xvQ.doc)}
          onSend={() => openForSend(xvQ.doc)}
          onCreateInvoice={() => convertToInvoice(xvQ.doc)}
          onDownload={() => { setPreview(xvQ.doc); setPdfWanted(true) }}
        />
      ) : xvQ.error ? <XvLoadError error={xvQ.error} onRetry={xvQ.retry} onShowList={() => setXvListMode(true)} /> : <Loading />)}

      {/* Every quotation this customer has. (Extended view: the picker replaces it.) */}
      {!xvHasDocs && (
      <div className="mb-4 rounded-lg border border-slate-200">
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2">
          <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
            Quotations for {lead.customer?.name || lead.prefill?.customer_name || 'this lead'} ({lead.quotations.length})
          </h4>
          <button onClick={() => setComposing((c) => !c)}
            className="rounded-md bg-brand-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-brand-700">
            {composing ? '✕ Close form' : '+ New Quotation'}
          </button>
        </div>
        {lead.quotations.length === 0 ? (
          <p className="px-3 py-4 text-center text-[11px] text-slate-400">
            No quotations yet — the form below writes the first one
            {lead.customer ? '' : ', and saves this lead as a customer along with it'}.
          </p>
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
      )}

      {composing && (
        <PrintshopQuoteForm
          // A fresh form per attempt: starting a second quotation must not
          // inherit the first one's rows.
          key={`quote-${lead.quotations.length}-${lead.prefillVersion}`}
          conversationId={conversationId}
          leadNumber={lead.link?.lead_number || ''}
          agentName={lead.agent?.name || ''}
          prefill={lead.prefill}
          fromOrderSummary={lead.prefillSource === 'order_summary'}
          customer={lead.customer}
          savedQuote={null}
          notify={notify}
          xvSwitch={xvSwitch}
          onCreateCustomer={onGoToCustomer}
          // Extended view: stay on the just-saved quotation (shown saved) instead of
          // closing into the list + preview.
          onSaved={xv
            ? async (q) => { setComposing(false); if (q?.id) xvQ.setPick(q.id); await lead.reload() }
            : async (q) => { setComposing(false); await lead.reload(); setPreview(q) }}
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

export function PrintshopInvoiceTab({ conversationId, lead, onGoToCustomer, onGoToQuote, onGoToOrder, notify, active = true }) {
  const [preview, setPreview] = useState(null)     // the invoice being previewed
  const [previewKind, setPreviewKind] = useState('long')
  const [sending, setSending] = useState(false)
  // A blank invoice the agent writes directly, without a quotation behind it.
  const [composing, setComposing] = useState(false)
  const [linkFor, setLinkFor] = useState(null)     // invoice id whose "Link payment" picker is open

  // While the agent is on the Invoice tab, poll Printshop silently so a payment
  // made on the link flips the invoice to Paid / due $0 here on its own — the
  // Stripe webhook settles it in Printshop, and this picks that up.
  const { reloadSilent } = lead
  useEffect(() => {
    if (!active) return   // tab ab chhupne par bhi mounted rehta hai — background me poll mat karo
    const id = setInterval(() => { reloadSilent() }, 20000)
    return () => clearInterval(id)
  }, [reloadSilent, active])

  // Extended view only: the saved invoice shown in the mockup layout.
  const xv = useXv()
  const xvI = useXvSavedDoc(xv && !lead.loading && Boolean(lead.customer), lead.invoices, printshop.invoices.get, notify)
  const [xvListMode, setXvListMode] = useState(false)   // "Show list" after a failed load
  const [pdfWanted, setPdfWanted] = useAutoPdf(preview, '.ps-invoice-print', (inv) => `Invoice-${inv.invoice_number || ''}`, notify)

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

  // Just saved: put the customer's payment on it when it is unmistakably the one
  // (exactly one free payment, equal to the total — autoAttachPayment), else ask
  // the agent with the Link-payment picker. `meta.wantedPaid`: the agent chose
  // "Paid" terms — the invoice was saved unpaid (no mark_paid), so Paid only
  // comes from a real payment; with nothing to attach, say so and show the picker.
  const attachAfterSave = async (inv, meta = {}) => {
    if (!inv?.id) return
    const others = lead.invoices || []
    const r = await autoAttachPayment(inv, { notify, otherInvoices: others })
    if (r === 'linked') {
      await lead.reloadSilent?.()
      try {
        const full = await printshop.invoices.get(inv.id)
        setPreview((p) => (p && p.id === inv.id ? full : p))
      } catch { /* the list refresh is enough */ }
      return
    }
    if (r === 'prompt' || meta.wantedPaid) {
      if (meta.wantedPaid && r !== 'prompt') {
        notify?.(`${inv.invoice_number} saved as unpaid — no received payment to attach yet. Link it when the money arrives.`, 'error')
      }
      setLinkFor(inv.id)
    }
  }

  // Extended view: a saved invoice opens in the mockup layout (read-only) unless a
  // new one is being written (blank, or converted from a quotation).
  const xvHasDocs = xv && xvI.sorted.length > 0 && !xvListMode
  const xvSaved = xvHasDocs && !quote && !composing
  const xvSwitch = xvHasDocs
    ? <XvDocPicker docs={xvI.sorted} currentId="" numberOf={(d) => d.invoice_number}
        onPick={(id) => { if (!window.confirm('Discard this unsaved invoice?')) return; xvI.setPick(id); lead.setInvoiceFromQuote(null); setComposing(false) }} />
    : null

  return (
    <div className="ps-embed-shell">
      {xvSaved && (xvI.doc ? (
        <XvSavedInvoice
          conversationId={conversationId}
          invoice={xvI.doc}
          docs={xvI.sorted}
          notify={notify}
          busy={pdfWanted ? 'pdf' : ''}
          hasOrder={lead.orders.some((o) => o.invoice_id === xvI.doc.id)}
          onPick={xvI.setPick}
          onNew={() => { lead.setInvoiceFromQuote(null); setComposing(true) }}
          onPreview={(kind) => openPreview(xvI.doc, kind || 'long')}
          onSend={() => openForSend(xvI.doc, 'long')}
          onCreateOrder={() => convertToOrder(xvI.doc)}
          onDownload={() => { setPreviewKind('long'); setPreview(xvI.doc); setPdfWanted(true) }}
          onChanged={() => lead.reloadSilent?.()}
        />
      ) : xvI.error ? <XvLoadError error={xvI.error} onRetry={xvI.retry} onShowList={() => setXvListMode(true)} /> : <Loading />)}

      {/* Every invoice this customer has. (Extended view: the picker replaces it.) */}
      {!xvHasDocs && (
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
                {dueOf(inv) > 0 && <span className="text-[11px] text-rose-600">due {money(dueOf(inv), inv.currency)}</span>}
                <div className="ml-auto flex shrink-0 gap-1.5">
                  <button onClick={() => openPreview(inv.id, 'short')} className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">Short</button>
                  <button onClick={() => openPreview(inv.id, 'long')} className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">Long</button>
                  <button onClick={() => openForSend(inv, 'long')} disabled={sending}
                    className="rounded-md bg-brand-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-brand-700 disabled:opacity-50">Send to Chat</button>
                  {needsPaymentLink(inv) && (
                    <button onClick={() => setLinkFor(inv.id)}
                      title={isPaid(inv) ? `Marked ${inv.status} but ${money(inv.amount_paid, inv.currency)} is on it — link the payment that paid it` : 'Put a payment this customer already made on this invoice (as Multiple Payments in Printshop)'}
                      className="rounded-md border border-emerald-300 px-2 py-1 text-[11px] font-bold text-emerald-700 hover:bg-emerald-50">Link payment</button>
                  )}
                  <button onClick={() => convertToOrder(inv)}
                    className="rounded-md bg-violet-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-violet-700">Convert to Sales Order</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      )}
      {linkFor && (
        <LinkPaymentsModal invoiceId={linkFor} notify={notify}
          onClose={() => setLinkFor(null)} onLinked={() => lead.reloadSilent?.()} />
      )}

      {(quote || composing) ? (
        <PrintshopInvoiceForm
          key={quote ? `invoice-${quote.id}` : 'invoice-blank'}
          conversationId={conversationId}
          quote={quote}
          customer={lead.customer}
          agentName={lead.agent?.name || ''}
          savedInvoice={null}
          notify={notify}
          xvSwitch={xvSwitch}
          // Extended view: stay on the just-saved invoice (shown saved). The form's
          // own Preview / Short buttons still open the preview right after.
          onSaved={xv
            ? async (inv, meta) => { setComposing(false); lead.setInvoiceFromQuote(null); if (inv?.id) xvI.setPick(inv.id); await lead.reload(); attachAfterSave(inv, meta) }
            : async (inv, meta) => { setComposing(false); await lead.reload(); if (inv) { setPreview(inv); setPreviewKind('long') } attachAfterSave(inv, meta) }}
          onPreview={(inv, kind) => { setPreview(inv); setPreviewKind(kind || 'long') }}
        />
      ) : xvSaved ? null : (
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
// Raqam kab aayi. Kuch raqmon ka sirf din mehfooz hai (paid_at theek aadhi
// raat par) — un par waqt likhna jhoot hoga, is liye tab sirf din.
function paidWhen(iso) {
  if (!iso) return { day: '', time: '' }
  const d = new Date(iso)
  if (Number.isNaN(+d)) return { day: '', time: '' }
  const midnight = d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0
  return {
    day: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }),
    time: midnight ? '' : d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }),
  }
}
// "Kis zariye aayi". Stripe ke andar ka tareeqa alag khaane me aata hai
// (Card / Apple Pay / Link) — mile to saath laga do.
const paidVia = (p) => [p.payment_method, p.paid_via].filter(Boolean).join(' · ') || '—'

function ReceiptList({ conversationId, customerName, notify, invoices = [], onInvoicesChanged }) {
  const [state, setState] = useState({ loading: true, rows: [], waiting: [], canLink: false, error: '' })
  const [busy, setBusy] = useState('')
  const [showAll, setShowAll] = useState(false)
  const [putOn, setPutOn] = useState(null)        // payment being put on an invoice
  const openInvoices = invoices.filter(needsPaymentLink)
  const load = useCallback((quiet = false) => {
    let dead = false
    if (!quiet) setState((s) => ({ ...s, loading: true, error: '' }))
    printshop.receipts(conversationId)
      .then((d) => { if (!dead) setState({ loading: false, rows: d.payments, waiting: d.waiting, canLink: d.can_link, error: '' }) })
      .catch((e) => { if (!dead) setState({ loading: false, rows: [], waiting: [], canLink: false, error: e?.message || 'could not load' }) })
    return () => { dead = true }
  }, [conversationId])
  useEffect(() => { setShowAll(false); return load() }, [load])

  // Agent ka faisla: "yeh raqam isi customer ki hai". Printshop me customer lagta hai;
  // invoice/order par lagana Printshop staff ka kaam rehta hai.
  const link = async (p) => {
    if (!window.confirm(`Link ${p.payment_number} — $${Number(p.amount).toFixed(2)} from ${p.received_from_name || 'an unknown payer'} — to ${customerName || 'this customer'}?`)) return
    setBusy(p.id)
    try {
      await printshop.linkPayment(conversationId, p.id)
      notify?.(`${p.payment_number} linked to ${customerName || 'this customer'}`, 'success')
      load(true)
    } catch (e) { notify?.(e?.response?.data?.error || e?.message || 'Could not link the payment', 'error') }
    finally { setBusy('') }
  }
  const undo = async (p) => {
    if (!window.confirm(`Undo: unlink ${p.payment_number} from ${customerName || 'this customer'}?`)) return
    setBusy(p.id)
    try {
      await printshop.unlinkPayment(conversationId, p.id)
      notify?.(`${p.payment_number} unlinked`, 'success')
      load(true)
    } catch (e) { notify?.(e?.response?.data?.error || e?.message || 'Could not undo', 'error') }
    finally { setBusy('') }
  }

  if (state.loading) return <p className="px-3 py-4 text-center text-[11px] text-slate-400">Loading payments…</p>
  if (state.error) return <p className="px-3 py-3 text-[11px] text-rose-600">{state.error}</p>

  const total = state.rows.reduce((a, p) => a + (Number(p.amount) || 0), 0)
  // Likely = raqam ke saath doosra saboot (naam / "paid" likha). Possible = sirf raqam is
  // chat me quote hui — $50 jaisi aam raqam kai chats me hoti hai, is liye "likely" nahi.
  const likely = state.waiting.filter((w) => w.likely || w.score >= 40)
  const shownWaiting = showAll ? state.waiting : likely
  return (
    <>
      {state.waiting.length > 0 && (
        <div className="border-b border-amber-200 bg-amber-50/60 px-3 py-2">
          <div className="flex flex-wrap items-baseline justify-between gap-x-2">
            <h5 className="text-[11px] font-bold uppercase tracking-wide text-amber-800">
              {likely.length ? `Possibly theirs — ${likely.length} payment${likely.length === 1 ? '' : 's'} with no customer` : 'Payments with no customer yet'}
            </h5>
            <button type="button" onClick={() => setShowAll((v) => !v)} className="text-[10.5px] font-semibold text-amber-800 underline">
              {showAll ? 'Show matches only' : `Show all ${state.waiting.length} (last 21 days)`}
            </button>
          </div>
          <p className="mt-0.5 text-[10px] text-amber-800/80">QR code, PayPal.Me and Zelle money arrives with no customer. If one is this customer's, link it — Printshop staff then put it on the invoice.</p>
          {!shownWaiting.length && <p className="mt-1.5 text-[11px] text-slate-500">None of them looks like this customer's.</p>}
          <div className="mt-1.5 space-y-1.5">
            {shownWaiting.map((p) => {
              const w = paidWhen(p.paid_at)
              return (
                <div key={p.id} className={`rounded-md border bg-white px-2.5 py-2 ${p.likely ? 'border-amber-300' : 'border-slate-200'}`}>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <span className="text-[13px] font-bold text-slate-800">
                      {money(p.amount, 'USD')} <span className="text-[11px] font-medium text-slate-500">· {paidVia(p)}</span>
                      {p.likely
                        ? <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[9.5px] font-bold uppercase text-amber-800">Likely theirs</span>
                        : p.score >= 40 && <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[9.5px] font-bold uppercase text-slate-600">Possible</span>}
                    </span>
                    <span className="text-[11px] text-slate-500">{w.day}{w.time && <span className="text-slate-400"> · {w.time}</span>}</span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-600">
                    From <b>{p.received_from_name || 'unknown payer'}</b>{p.payer_email && <span className="text-slate-400"> · {p.payer_email}</span>}
                    <span className="text-slate-400"> · {p.payment_number}</span>
                  </div>
                  {p.reasons.length > 0 && (
                    <ul className="mt-1 flex flex-wrap gap-1">
                      {p.reasons.map((r) => <li key={r} className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] text-emerald-800">✓ {r}</li>)}
                    </ul>
                  )}
                  {state.canLink && (
                    <button type="button" disabled={busy === p.id} onClick={() => link(p)}
                      className="mt-1.5 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
                      {busy === p.id ? 'Linking…' : 'This is their payment — link it'}
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
      {!state.rows.length ? <p className="px-3 py-4 text-center text-[11px] text-slate-400">Nothing received from this customer yet.</p> : (
      <div className="divide-y divide-slate-100">
        {state.rows.map((p) => {
          const w = paidWhen(p.paid_at)
          return (
            <div key={p.id} className="px-3 py-2">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                <span className="text-[13px] font-bold text-emerald-700">{money(p.amount, 'USD')}</span>
                <span className="text-[11px] text-slate-500">
                  {w.day}{w.time && <span className="text-slate-400"> · {w.time}</span>}
                </span>
              </div>
              <dl className="mt-1 grid grid-cols-[auto,1fr] gap-x-2 gap-y-0.5 text-[11px]">
                <dt className="text-slate-400">Received via</dt>
                <dd className="font-medium text-slate-700">{paidVia(p)}</dd>
                <dt className="text-slate-400">Sender</dt>
                <dd className="font-medium text-slate-700">
                  {p.received_from_name || <span className="font-normal text-slate-400">not recorded</span>}
                  {p.sender_account_last4 && <span className="text-slate-400"> ····{p.sender_account_last4}</span>}
                  {p.sender_bank_name && <span className="text-slate-400"> · {p.sender_bank_name}</span>}
                </dd>
                {p.invoice_number && (<><dt className="text-slate-400">Invoice</dt><dd className="font-medium text-slate-700">{p.invoice_number}</dd></>)}
                {(p.reference_no || p.transaction_id) && (
                  <><dt className="text-slate-400">Reference</dt>
                    <dd className="select-all break-all font-mono text-[10px] text-slate-500">{p.reference_no || p.transaction_id}</dd></>
                )}
              </dl>
              {!p.invoice_id && openInvoices.length > 0 && (
                <button type="button" onClick={() => setPutOn(p)}
                  title="Put this payment on one of this customer's invoices (as Multiple Payments in Printshop)"
                  className="mt-1 rounded-md border border-emerald-300 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-700 hover:bg-emerald-50">
                  No invoice yet — link to an invoice
                </button>
              )}
              {p.can_undo && (
                <div className="mt-1 flex items-center gap-2 text-[10.5px] text-slate-400">
                  <span>Linked from the CRM · not on an invoice yet</span>
                  <button type="button" disabled={busy === p.id} onClick={() => undo(p)} className="font-semibold text-rose-600 underline disabled:opacity-50">
                    {busy === p.id ? 'Undoing…' : 'Undo'}
                  </button>
                </div>
              )}
            </div>
          )
        })}
      </div>
      )}
      {state.rows.length > 0 && (
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px]">
          <span className="font-semibold text-slate-600">{state.rows.length} payment{state.rows.length === 1 ? '' : 's'}</span>
          <span className="font-bold text-emerald-700">{money(total, 'USD')}</span>
        </div>
      )}
      {putOn && openInvoices.length > 0 && (
        <LinkPaymentsModal
          // The invoice whose remaining amount this payment covers, else the newest open one.
          invoiceId={(openInvoices.find((i) => Math.abs((Number(i.total) - (Number(i.amount_paid) || 0)) - Number(putOn.amount)) <= 0.01) || openInvoices[0]).id}
          invoices={openInvoices} preselect={[putOn.id]} notify={notify}
          onClose={() => setPutOn(null)}
          onLinked={() => { load(true); onInvoicesChanged?.() }} />
      )}
    </>
  )
}

export function PrintshopPaymentTab({ conversationId, lead, onGoToCustomer, onGoToInvoice, notify, active = true }) {
  // Poll silently while the agent is on the Payment tab: when a link is paid,
  // the Stripe webhook settles the invoice in Printshop and this reflects it
  // (Paid, balance $0) without a manual reopen.
  const { reloadSilent } = lead
  useEffect(() => {
    if (!active) return   // tab ab chhupne par bhi mounted rehta hai — background me poll mat karo
    const id = setInterval(() => { reloadSilent() }, 20000)
    return () => clearInterval(id)
  }, [reloadSilent, active])

  if (lead.loading) return <Loading />
  if (lead.error) return <Unavailable error={lead.error} onRetry={lead.reload} />
  if (!lead.customer) return <div className="ps-embed-shell"><NoCustomerYet onGoToCustomer={onGoToCustomer} what="a payment" /></div>

  return (
    <div className="ps-embed-shell">
      {/* Paisa kab, kaise aur kis se aaya. Link banane ka kaam apne tab me hai. */}
      <div className="rounded-lg border border-slate-200">
        <div className="border-b border-slate-200 px-3 py-2">
          <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
            Payments received from {lead.customer.name}
          </h4>
          <p className="mt-0.5 text-[10px] text-slate-400">
            What has actually arrived — when, how it came in, and whose name it came under.
          </p>
        </div>
        <ReceiptList conversationId={conversationId} customerName={lead.customer.name} notify={notify}
          invoices={lead.invoices} onInvoicesChanged={() => lead.reloadSilent?.()} />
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
                  ? <img src={a.file_url} alt={a.name} className="max-h-full max-w-full object-contain" onError={psImgFallback} />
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
  const xv = useXv()   // extended view: a saved order opens in the mockup layout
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
    // Extended view: an artwork cell / the order form already took this drag
    // (it called preventDefault) — no "add a DTF line" overlay over it.
    if (e.nativeEvent.defaultPrevented) { if (dropHint) setDropHint(false); return }
    e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; if (!dropHint) setDropHint(true)
  }
  const onArtDrop = (e) => {
    if (!e.dataTransfer.types.includes(ART_DRAG_MIME)) return
    // Extended view: the order form handled this drop itself — don't also add a DTF line.
    if (e.nativeEvent.defaultPrevented) { setDropHint(false); return }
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
          // Extended view only: the Invoice dropdown + "Import Invoice" button reuse
          // the Invoice tab's convert path (full invoice → setConvertInvoice).
          invoices={lead.invoices}
          onImportInvoice={async (inv) => {
            try { const full = await printshop.invoices.get(inv.id); lead.setConvertInvoice(full); lead.setOrderFromInvoice(null) }
            catch (e) { notify?.(e?.message || 'Could not import the invoice', 'error') }
          }}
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
            // Extended view (1 Dec 2026): seedha agli khidki — Post-Order → Artwork Tasks, isi order par,
            // jahan us ki artworks ka task pehle se tayyar hota hai. Normal panel me pehle jaisa preview.
            if (xv) window.dispatchEvent(new CustomEvent('crm:artwork-tasks', { detail: { conversationId, orderId: full?.id || order.id } }))
            else setPreview(full)
            await (lead.reloadSilent ? lead.reloadSilent() : lead.reload())
          }}
        />
      )}

      {/* The converted/created order — its exact data from Printshop, its artwork,
          and a way to review + send. The order is already saved in Printshop
          (convert or create wrote it); this shows what it holds and takes the
          artwork it still needs. */}
      {openOrder && !xv && <OpenOrderView order={openOrder} notify={notify} onArtworkChanged={() => { refreshOpen(); lead.reload() }} onPreview={async () => { try { setPreview(await printshop.orders.get(openOrder.id)) } catch (e) { notify?.(e?.message, 'error') } }} />}
      {openOrder && xv && (
        <div className="space-y-3">
          <XvSavedOrder
            order={openOrder}
            docs={newestFirst(lead.orders)}
            onPick={(id) => openExisting(id)}
            onNew={() => { setOpenOrder(null); lead.setOrderFromInvoice(null); lead.setConvertInvoice(null); setComposing(true) }}
            // Preview and Send both open the existing preview; its Image / PDF buttons send to the chat.
            onPreview={async () => { try { setPreview(await printshop.orders.get(openOrder.id)) } catch (e) { notify?.(e?.message, 'error') } }}
            onSend={async () => { try { setPreview(await printshop.orders.get(openOrder.id)) } catch (e) { notify?.(e?.message, 'error') } }}
          />
          {/* Artwork upload — unchanged; a work order still needs it before production. */}
          <OrderArtwork order={openOrder} notify={notify} onChanged={() => { refreshOpen(); lead.reload() }} />
        </div>
      )}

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
