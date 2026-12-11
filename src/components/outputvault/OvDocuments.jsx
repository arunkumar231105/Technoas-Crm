// Output Vault → Documents tab (owner ka mockup 84, 21 Nov 2026).
//
// CONTRACT — <OvDocuments customer conversationId range rows onReload />   (bilkul OvPayments jaisa)
//   range           { from:'YYYY-MM-DD', to:'YYYY-MM-DD' } ya 'today' | 'yesterday'
//   rows?           Array → yahi rows; na ho to GET /api/output-vault?tab=documents&from&to&tz[&customer=<conversationId>]
//   conversationId? / customer?  sirf us chat / us naam ki rows
//   onReload?()     document chat me chala jaye to
//
// Chalta hai: row → GET /api/output-vault/document/:invoice|quote|order/:id (server/ov-docs.js) se items.
//   "Send Now" → Printshop flow wala "Send to Chat": asli Printshop preview (InvoicePreview / QuotePreview /
//   OrderPreview) dikhata hai, agent Image ya PDF chunta hai, aur "Send" dabane par hi us preview ki tasveer
//   POST /api/meta/send-file se chat me jati hai — caption bhi wahi jo flow likhta hai. Phir flow ke qaide:
//   Draft invoice/quote → Sent, Draft sales order → Confirmed.
// Band: Edit Timer, Send Mode / Auto Setting / Time, Scheduled card.
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { api } from '../../lib/api.js'
import { printshop } from '../../lib/printshop.js'
import { useToast } from '../ToastContext.jsx'
import {
  OFF_TIP, money, when, day, ago, when2, initials, useOvRows, ICONS, StatCard, Detail, Logo, zigzag,
  ActionBar, RowMenu, Modal, SidePanel, stickyAct, stickyStatus, stickyStatusStyle, actStyle, rowBg,
  OvPill, PILL, Soon, SearchBox,
} from './OvPayments.jsx'

const InvoicePreview = lazy(() => import('../printshop/InvoicePreview.jsx').then((m) => ({ default: m.InvoicePreview })))
const QuotePreview = lazy(() => import('../printshop/QuotePreview.jsx').then((m) => ({ default: m.QuotePreview })))
const OrderPreview = lazy(() => import('../printshop/OrderPreview.jsx').then((m) => ({ default: m.OrderPreview })))

// doc_type (list route) → route kind, Printshop flow ka selector / caption / Draft ke baad wala status.
const KIND = {
  Invoice: { kind: 'invoice', title: 'INVOICE', sel: '.ps-invoice-print .page', caption: (n) => `Invoice ${n}`, api: printshop.invoices, next: 'Sent' },
  Quote: { kind: 'quote', title: 'QUOTATION', sel: '.ps-quote-print .page', caption: (n) => `Quotation ${n}`, api: printshop.quotations, next: 'Sent' },
  'Sales Order': { kind: 'order', title: 'SALES ORDER', sel: '.ps-order-print .page', caption: (n) => `Sales Order ${n}`, api: printshop.orders, next: 'Confirmed' },
}

async function captureDoc(selector, format, baseName) {
  const { captureCanvas, buildPdf } = await import('../printshop/docExport.js')
  const canvas = await captureCanvas(selector, 1.35)
  if (format === 'pdf') {
    const blob = (await buildPdf(canvas)).output('blob')
    const dataBase64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob) })
    return { dataBase64, fileName: `${baseName}.pdf`, fileType: 'application/pdf' }
  }
  return { dataBase64: canvas.toDataURL('image/jpeg', 0.9), fileName: `${baseName}.jpg`, fileType: 'image/jpeg' }
}

export default function OvDocuments({ customer, conversationId, range, rows: given, onReload, dateBar = null }) {
  const toast = useToast()
  const [bump, setBump] = useState(0)
  const [q, setQ] = useState('')
  const [fType, setFType] = useState('')
  const [fStatus, setFStatus] = useState('')
  const [fRec, setFRec] = useState('')   // Printshop ka apna status (Draft / Sent / Paid …)
  const [sel, setSel] = useState(null)
  const [detail, setDetail] = useState({ id: null, data: null, loading: false, error: '' })
  const [confirm, setConfirm] = useState(null)   // { row, format }
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)   // the Printshop preview has rendered — only then can it be photographed
  useEffect(() => {
    setReady(false)
    const sel = confirm && KIND[confirm.row.doc_type]?.sel
    if (!sel) return
    const t = setInterval(() => { if (document.querySelector(sel)) { setReady(true); clearInterval(t) } }, 250)
    return () => clearInterval(t)
  }, [confirm?.row?.id])   // eslint-disable-line react-hooks/exhaustive-deps
  const list = useOvRows('documents', { range, rows: given, customer, conversationId, refOf: (r) => r.doc_no, bump })

  // Delivery status (mockup ke pills); Printshop ka Draft/Sent wagaira tooltip aur panel me.
  const statusOf = (r) => (list.markOf(r) ? 'sent' : r.conversation_id ? 'rts' : 'no_chat')
  const rows = list.rows.filter((r) => {
    const hay = `${r.customer || ''} ${r.doc_no || ''} ${r.doc_type || ''}`.toLowerCase()
    if (q && !hay.includes(q.toLowerCase())) return false
    if (fType && r.doc_type !== fType) return false
    if (fStatus && statusOf(r) !== fStatus) return false
    if (fRec && String(r.doc_status || '').toLowerCase() !== fRec.toLowerCase()) return false
    return true
  })
  const types = [...new Set(list.rows.map((r) => r.doc_type).filter(Boolean))].sort()
  const recStatuses = [...new Set(list.rows.map((r) => r.doc_status).filter(Boolean))].sort()
  const rowKey = (r) => `${r.doc_type}-${r.id}`
  // Documents par checkbox column nahi: Send asal Printshop preview ki tasveer leta hai (har document ka
  // DOM render), is liye bulk Send ho nahi sakta — aur sirf ginti wala chunna kisi kaam ka nahi.
  const pillTip = (r) => {
    const m = list.markOf(r)
    return [m ? `In the chat ${when(m.at)}${m.agent ? ` by ${m.agent}` : ''}` : r.conversation_id ? 'Ready to send — not in the chat yet' : 'The Printshop customer has no CRM chat', r.doc_status ? `Printshop: ${r.doc_status}` : null].filter(Boolean).join(' · ')
  }
  useEffect(() => { if (sel != null && !rows.some((r) => r.id === sel)) setSel(null) }, [rows.map((r) => r.id).join(',')])   // eslint-disable-line react-hooks/exhaustive-deps
  const cur = rows.find((r) => r.id === sel) || null
  const K = cur ? KIND[cur.doc_type] : null

  useEffect(() => {
    if (!cur || !K) { setDetail({ id: null, data: null, loading: false, error: '' }); return }
    let on = true
    setDetail({ id: cur.id, data: null, loading: true, error: '' })
    api.get(`/api/output-vault/document/${K.kind}/${encodeURIComponent(cur.id)}`)
      .then((d) => { if (on) setDetail({ id: cur.id, data: d, loading: false, error: '' }) })
      .catch((e) => { if (on) setDetail({ id: cur.id, data: null, loading: false, error: e?.message || 'Could not load the document' }) })
    return () => { on = false }
  }, [cur?.id, bump])   // eslint-disable-line react-hooks/exhaustive-deps

  const n = { rts: list.rows.filter((r) => r.conversation_id && !list.markOf(r)).length, sent: list.rows.filter((r) => list.markOf(r)).length, nochat: list.rows.filter((r) => !r.conversation_id).length }
  const D = detail.id === cur?.id ? detail.data?.doc : null
  const items = detail.id === cur?.id ? detail.data?.items || [] : []
  const mark = cur ? list.markOf(cur) : null

  const openSend = (r) => { setSel(r.id); setConfirm({ row: r, format: 'image' }) }
  const inFlight = useRef(false)   // double-click par document do baar na jaye
  const doSend = async () => {
    const r = confirm?.row, k = r && KIND[r.doc_type]
    if (!k || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    try {
      const file = await captureDoc(k.sel, confirm.format, r.doc_no || r.id)
      const ts = Date.now()
      await api.post('/api/meta/send-file', { conversationId: r.conversation_id, ...file, text: k.caption(r.doc_no), clientTs: ts, clientId: `doc-${file.fileName}-${confirm.format}-${ts}-${Math.random().toString(36).slice(2, 8)}` })
      // Printshop flow ke qaide: sirf Draft aage badhta hai.
      const st = (r.id === cur?.id && D?.status) || r.doc_status
      if (String(st || '').toLowerCase() === 'draft') {
        try { await k.api.setStatus(r.id, k.next) } catch (e) { toast?.(`Sent to the chat, but Printshop still shows it as Draft: ${e.message}`, 'error') }
      }
      toast?.(`${k.caption(r.doc_no)} sent to ${r.customer || 'the chat'}`, 'success')
      setConfirm(null)
      setBump((b) => b + 1)
      onReload?.()
    } catch (e) {
      toast?.(e?.message || 'The document could not be sent', 'error')
    } finally { inFlight.current = false; setBusy(false) }
  }

  const head = 'px-3 py-3 text-left text-[12.5px] font-semibold leading-tight text-slate-700'
  const cell = 'px-3 py-3 align-middle text-[13px] text-slate-700'
  const COLS = [
    ['Customer Name', (r) => <div className="flex items-center gap-2"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-600 text-[11px] font-bold text-white">{initials(r.customer)}</span><span className="whitespace-nowrap font-semibold text-slate-900">{r.customer || "—"}</span></div>],
    ['Document Type', (r) => <span className="whitespace-nowrap">{r.doc_type}</span>],
    ['Document No.', (r) => <span className="whitespace-nowrap font-semibold text-slate-900">{r.doc_no || '—'}</span>],
    ['Added On', (r) => when2(r.event_at)],
    ['Time Ago', (r) => <span className="whitespace-nowrap">{ago(r.event_at)}</span>],
    ['Agent', (r) => r.agent || '—'],
    ['Channel', (r) => r.channel || <span className="text-slate-400">No chat</span>],
    ['Send Mode', () => <Soon />], ['Auto Setting', () => <Soon />], ['Timer (HH:MM:SS)', () => <Soon />],
  ]
  const canSend = !!(cur?.conversation_id && K)
  const linkRows = !D ? [] : D.kind === 'invoice'
    ? [['Linked Sales Order', D.linked_order], ['Linked Quote', D.linked_quote]]
    : D.kind === 'quote' ? [['Linked Invoice', D.linked_invoice], ['Linked Sales Order', D.linked_order]]
    : [['Linked Invoice', D.linked_invoice]]
  const PreviewDoc = cur?.doc_type === 'Invoice' ? InvoicePreview : cur?.doc_type === 'Quote' ? QuotePreview : OrderPreview

  return (
    <div className="flex min-h-0 flex-1 gap-4 max-xl:flex-col">
      <section className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-end gap-2">
          {dateBar}
          <SearchBox value={q} onChange={setQ} placeholder="Search documents or customers" label="Search documents" />
          <label className="text-[12px] font-semibold text-slate-600">Document Type
            <select value={fType} onChange={(e) => setFType(e.target.value)} className="mt-1 block w-36 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13.5px] text-slate-800">
              <option value="">All</option>{types.map((t) => <option key={t}>{t}</option>)}
            </select>
          </label>
          <label className="text-[12px] font-semibold text-slate-600">Send Mode
            <select disabled title={OFF_TIP} className="mt-1 block w-32 cursor-not-allowed rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[13.5px] text-slate-400"><option>All</option></select>
          </label>
          <label className="text-[12px] font-semibold text-slate-600">Status
            <select value={fStatus} onChange={(e) => setFStatus(e.target.value)} className="mt-1 block w-36 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13.5px] text-slate-800">
              <option value="">All</option>{['rts', 'sent', 'no_chat'].map((k) => <option key={k} value={k}>{PILL[k][0]}</option>)}
            </select>
          </label>
          <label className="text-[12px] font-semibold text-slate-600" title="The document's own status in Printshop">Record status
            <select value={fRec} onChange={(e) => setFRec(e.target.value)} className="mt-1 block w-32 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13.5px] capitalize text-slate-800">
              <option value="">All</option>{recStatuses.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
        </div>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard label="RTS" value={n.rts} tone="bg-emerald-50 text-emerald-600" icon={ICONS.rts} hint="Ready to send — linked to a chat, not shared there yet" />
          <StatCard label="Scheduled" value="—" tone="bg-orange-50 text-orange-500" icon={ICONS.sched} off />
          <StatCard label="Sent" value={n.sent} tone="bg-sky-50 text-sky-600" icon={ICONS.sent} hint="A message with this document number went to the customer's chat" />
          <StatCard label="No Chat Linked" value={n.nochat} tone="bg-violet-50 text-violet-600" icon={ICONS.none} hint="The Printshop customer has no CRM chat — nothing can be sent" />
        </div>

        <div className="min-h-[240px] flex-1 overflow-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
          <table className="w-full min-w-[960px] border-collapse">
            <thead className="sticky top-0 z-10 bg-slate-50"><tr>{COLS.map(([h]) => <th key={h} className={head}>{h}</th>)}
              <th className={`${head} ${stickyStatus('bg-slate-50')}`} style={stickyStatusStyle}>Status</th>
              <th className={`${head} ${stickyAct('bg-slate-50')} text-center`} style={actStyle}>Actions</th></tr></thead>
            <tbody>
              {list.loading && <tr><td colSpan={COLS.length + 2} className="p-8 text-center text-sm text-slate-400">Loading…</td></tr>}
              {!list.loading && list.error && <tr><td colSpan={COLS.length + 2} className="p-8 text-center text-sm text-rose-600">{list.error}</td></tr>}
              {!list.loading && !list.error && !rows.length && <tr><td colSpan={COLS.length + 2} className="p-8 text-center text-sm text-slate-400">{list.rows.length ? 'No documents match these filters.' : 'No documents for these dates.'}</td></tr>}
              {!list.loading && rows.map((r) => (
                <tr key={rowKey(r)} onClick={() => setSel(r.id)} aria-selected={sel === r.id} className={`group cursor-pointer border-t border-slate-100 ${rowBg(sel === r.id)}`}>
                  {COLS.map(([h, f]) => <td key={h} className={cell}>{f(r)}</td>)}
                  <td className={`${cell} ${stickyStatus(rowBg(sel === r.id))}`} style={stickyStatusStyle} data-col="status"><OvPill k={statusOf(r)} title={pillTip(r)} /></td>
                  <td className={`${cell} ${stickyAct(rowBg(sel === r.id))} text-center`} style={actStyle} data-col="actions"><RowMenu row={r} onPick={() => setSel(r.id)} onSend={() => openSend(r)} sendLabel="Send to chat…" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-[12.5px] text-slate-500">Showing {rows.length} of {list.rows.length} documents · Status is Printshop's; “Sent” means it is in the chat.</p>
      </section>

      {cur && (
        <SidePanel label="Document details" title={`${cur.doc_type} ${cur.doc_no || ''}`} onClose={() => setSel(null)}
          footer={<ActionBar canSend={canSend} busy={busy} onSend={() => openSend(cur)}
            sendTip={canSend ? 'Preview the document, then send it to the customer’s chat' : 'This customer has no CRM chat linked'} />}>
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 shadow-sm">
            <div className="bg-white px-4 pt-4 shadow-sm" style={zigzag} data-testid="doc-card">
              <div className="text-center"><Logo /><div className="mt-0.5 text-[20px] font-extrabold tracking-wide text-slate-900">{K?.title || cur.doc_type}</div></div>
              <div className="mt-2 flex justify-between gap-3 text-[11px] text-slate-500">
                <div>{cur.doc_type} No.<div className="text-[13px] font-bold text-slate-900">{cur.doc_no || '—'}</div></div>
                <div className="text-right">Date<div className="text-[13px] font-bold text-slate-900">{day(D?.date || cur.event_at)}</div></div>
              </div>
              <div className="mt-1.5 text-[11px] text-slate-500">Bill To<div className="text-[13px] font-bold text-slate-900">{D?.customer || cur.customer || '—'}</div></div>
              <table className="mt-2 w-full text-[11.5px]">
                <thead><tr className="bg-slate-100 text-slate-600"><th className="px-1.5 py-1 text-left">#</th><th className="px-1.5 py-1 text-left">Description</th><th className="px-1.5 py-1 text-right">Qty</th><th className="px-1.5 py-1 text-right">Unit Price</th><th className="px-1.5 py-1 text-right">Amount</th></tr></thead>
                <tbody>
                  {detail.loading && <tr><td colSpan={5} className="px-1.5 py-2 text-center text-slate-400">Loading…</td></tr>}
                  {!detail.loading && !items.length && <tr><td colSpan={5} className="px-1.5 py-2 text-center text-slate-400">{detail.error || 'No line items'}</td></tr>}
                  {items.slice(0, 6).map((it, i) => (
                    <tr key={i} className="border-b border-slate-100 text-slate-700"><td className="px-1.5 py-1">{i + 1}</td><td className="px-1.5 py-1">{it.description}</td><td className="px-1.5 py-1 text-right tabular-nums">{it.qty ?? '—'}</td><td className="px-1.5 py-1 text-right tabular-nums">{it.unit_price != null ? money(it.unit_price) : '—'}</td><td className="px-1.5 py-1 text-right tabular-nums">{it.amount != null ? money(it.amount) : '—'}</td></tr>
                  ))}
                  {items.length > 6 && <tr><td colSpan={5} className="px-1.5 py-1 text-center text-slate-400">+ {items.length - 6} more</td></tr>}
                </tbody>
              </table>
              <div className="mt-2 flex items-center justify-end gap-3"><span className="text-[13px] font-bold text-slate-800">Total</span><span className="rounded-lg bg-brand-50 px-3 py-1.5 text-[18px] font-extrabold tabular-nums text-slate-900">{money(D?.total ?? cur.total, D?.currency)}</span></div>
            </div>
          </div>
          <Detail title="Document Details" rows={[
            ['Document No.', cur.doc_no],
            ['Document Type', cur.doc_type],
            ...linkRows,
            ['Format', 'Image or PDF — chosen when sending'],
            ['Printshop Status', D?.status || cur.doc_status],
          ]} />
          <Detail title="Delivery Details" rows={[
            ['Agent', cur.agent],
            ['Channel', cur.channel || 'No chat linked'],
            ['Send Mode', OFF_TIP],
            ['Auto Setting', OFF_TIP],
            ['In Chat', mark ? `Sent ${when(mark.at)}${mark.agent ? ` · ${mark.agent}` : ''}` : cur.conversation_id ? 'Not sent yet' : '—'],
          ]} />
        </SidePanel>
      )}

      {confirm && (
        <Modal wide title={`Send ${confirm.row.doc_type} ${confirm.row.doc_no || ''} to chat`} busy={busy} onClose={() => setConfirm(null)}
          footer={<>
            <div className="mr-auto flex items-center gap-1 rounded-xl bg-slate-200/70 p-1 text-[13px]" role="radiogroup" aria-label="Send as">
              {[['image', 'Image'], ['pdf', 'PDF']].map(([k, l]) => (
                <button key={k} type="button" role="radio" aria-checked={confirm.format === k} disabled={busy} onClick={() => setConfirm((c) => ({ ...c, format: k }))}
                  className={`rounded-lg px-3 py-1.5 font-semibold ${confirm.format === k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}>{l}</button>
              ))}
            </div>
            <button type="button" disabled={busy} onClick={() => setConfirm(null)} className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-[13.5px] font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
            <button type="button" disabled={busy || !ready} title={ready ? undefined : 'Waiting for the document to open'} onClick={doSend} className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-[13.5px] font-semibold text-white hover:bg-brand-700 disabled:opacity-60">{ICONS.send}{busy ? 'Sending…' : `Send to ${confirm.row.customer || 'customer'}`}</button>
          </>}>
          <p className="mb-2 text-[13px] text-slate-600">This document goes to <b className="text-slate-800">{confirm.row.customer}</b> on {confirm.row.channel || 'their chat'} as {confirm.format === 'pdf' ? 'a PDF' : 'an image'}, with the message:</p>
          <pre data-testid="doc-caption" className="mb-3 whitespace-pre-wrap rounded-xl border border-slate-200 bg-slate-50 p-3 font-sans text-[13.5px] text-slate-800">{KIND[confirm.row.doc_type]?.caption(confirm.row.doc_no)}</pre>
          <div className="overflow-auto rounded-xl border border-slate-200 bg-slate-100">
            <Suspense fallback={<div className="p-8 text-center text-sm text-slate-400">Opening the document…</div>}>
              {confirm.row.doc_type === 'Invoice' && <InvoicePreview invoiceId={confirm.row.id} notify={toast} />}
              {confirm.row.doc_type === 'Quote' && <QuotePreview quotationId={confirm.row.id} notify={toast} />}
              {confirm.row.doc_type === 'Sales Order' && <OrderPreview orderId={confirm.row.id} notify={toast} />}
            </Suspense>
          </div>
        </Modal>
      )}
    </div>
  )
}
