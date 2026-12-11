// Order Trail (owner ka mockup, 20 Nov 2026) — Post-Order group.
// Chat ke sales order ka poora safar, PrintShop ke baarah marhalon me: kab hua,
// kis ne kiya, kitna waqt laga, aur SLA par tha ya nahi. Data bridge ka
// GET /api/printshop/order-trail/:cid deta hai — PrintShop ke orderTrail.service.js
// ka read-only port, wahi tables, wahi SLA policy. Yahan kuch likha nahi jata.
//
// Send Update: sirf tab chalta hai jab parent `onSendText(text)` de. Pehla click
// paigham ki jhalak dikhata hai, doosra click hi bhejta hai.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../lib/api.js'

const OFF = 'Not available yet'
const ico = (d, w = 18) => <svg aria-hidden="true" width={w} height={w} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{d}</svg>
const IcSend = ico(<><path d="M22 2 11 13" /><path d="m22 2-7 20-4-9-9-4z" /></>, 16)
const IcPrint = ico(<><path d="M6 9V2h12v7" /><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" /><rect x="6" y="14" width="12" height="8" /></>, 16)
const IcDoc = ico(<><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6M8 13h8M8 17h6" /></>)
const IcTruck = ico(<><path d="M1 3h15v13H1z" /><path d="M16 8h4l3 3v5h-7z" /><circle cx="5.5" cy="18.5" r="2.5" /><circle cx="18.5" cy="18.5" r="2.5" /></>)
const IcClock = ico(<><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></>)
const IcChevron = ico(<path d="m18 15-6-6-6 6" />, 18)
const IcExt = ico(<><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /><path d="M15 3h6v6M10 14 21 3" /></>, 14)

const money = (n) => (n == null || Number.isNaN(Number(n)) ? '—' : `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
const fmtAt = (at, dateOnly) => {
  if (!at) return ''
  const d = new Date(at)
  if (dateOnly) return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} ${d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}`
}
const fmtDay = (day) => (day ? new Date(`${String(day).slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '')
function fmtMin(m) {
  if (m == null) return '—'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60), r = m % 60
  if (h < 96) return r ? `${h}h ${r}m` : `${h}h`
  const d = Math.floor(h / 24), hh = h % 24
  return hh ? `${d}d ${hh}h` : `${d}d`
}
const pretty = (s) => String(s || '').replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()).replace(/^Pre Transit$/, 'Pre-Transit')

const SLA = {
  on_time: ['On Time', 'bg-emerald-600 text-white'],
  warning: ['Warning', 'bg-amber-400 text-amber-950'],
  breached: ['Breached', 'bg-red-600 text-white'],
  pending: ['Pending', 'bg-slate-200 text-slate-700'],
}
function SlaChip({ step }) {
  if (step.na) return <span className="inline-block min-w-[78px] rounded-full bg-slate-100 px-2.5 py-0.5 text-center text-[12px] font-semibold text-slate-500" title="This product type has no such step">N/A</span>
  if (step.incomplete) return <span className="inline-block min-w-[78px] rounded-full border border-slate-300 bg-white px-2.5 py-0.5 text-center text-[12px] font-semibold text-slate-600" title="A later step happened, but this one left no record">No record</span>
  const [label, cls] = SLA[step.sla] || SLA.pending
  return <span className={`inline-block min-w-[78px] rounded-full px-2.5 py-0.5 text-center text-[12px] font-bold ${cls}`}>{label}</span>
}

function StepIcon({ step }) {
  if (step.current) {
    return <span className="grid h-5 w-5 place-items-center rounded-full border-2 border-brand-600 bg-white" aria-label="Current step"><span className="h-2.5 w-2.5 rounded-full bg-brand-600" /></span>
  }
  if (step.state === 'done' && !step.incomplete && !step.na) {
    return <span className="grid h-5 w-5 place-items-center rounded-full bg-emerald-600 text-white" aria-label="Done">{ico(<path d="m5 12 5 5 9-10" />, 13)}</span>
  }
  if (step.state === 'done') {
    return <span className="grid h-5 w-5 place-items-center rounded-full border-2 border-slate-300 bg-slate-100 text-slate-400" aria-label={step.na ? 'Not needed' : 'Passed, no record'}>{ico(step.na ? <path d="M6 12h12" /> : <path d="m5 12 5 5 9-10" />, 11)}</span>
  }
  return <span className={`block h-5 w-5 rounded-full border-2 ${step.waiting ? 'border-amber-400' : 'border-slate-300'} bg-white`} aria-label={step.waiting ? 'Waiting' : 'Not started'} />
}

function Card({ icon, title, right, children, open, onToggle }) {
  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <button type="button" onClick={onToggle} aria-expanded={open}
        className="flex w-full items-center gap-2.5 bg-brand-50/80 px-4 py-2.5 text-left text-brand-700 hover:bg-brand-100/70">
        <span className="shrink-0">{icon}</span>
        <h3 className="min-w-0 flex-1 truncate text-[16px] font-bold text-slate-900">{title}</h3>
        {right && <span className="hidden text-[13px] font-medium text-slate-600 sm:inline">{right}</span>}
        <span data-noprint className={`shrink-0 text-slate-600 transition-transform ${open ? '' : 'rotate-180'}`}>{IcChevron}</span>
      </button>
      {open && <div className="border-t border-slate-200">{children}</div>}
    </section>
  )
}

function Field({ label, children, link }) {
  return (
    // ~850px khidki me qeemat lafz ke beech nahi tootti: label chhota ho sakta hai, aur jagah na
    // ho to qeemat label ke neeche agli line me chali jati hai (flex-wrap), kat'ti nahi to "…".
    <div className="flex flex-wrap items-baseline gap-x-2 py-1.5">
      <dt className="w-[100px] min-w-0 shrink text-[13px] text-slate-500">{label}</dt>
      <dd title={typeof children === 'string' ? children : undefined} className={`min-w-0 flex-1 basis-[7rem] truncate whitespace-nowrap text-[14px] ${link ? 'font-semibold text-brand-700' : 'font-medium text-slate-900'}`}>{children || '—'}</dd>
    </div>
  )
}

// The status line the customer gets: plain words, never internal stage names.
const SAY = {
  payment: 'we have received your payment', invoice: 'your invoice is issued', sales_order: 'your order is confirmed',
  pr_artwork: 'your artwork is ready for production', pr_gangsheet: 'your print sheet is ready', po_issued: 'your order is scheduled for production',
  po_pushed: 'your order has been sent to production', production: 'your order is in production', shipped: 'your order has shipped',
  pre_transit: 'your order has shipped and is waiting for the carrier to pick it up', transit: 'your order is on its way', delivered: 'your order has been delivered',
}
function composeUpdate(data) {
  const o = data?.order
  if (!o) return ''
  const first = String(o.customer_name || '').trim().split(/\s+/)[0]
  const cur = data.summary?.current_stage
  const parts = [`Hi${first ? ` ${first}` : ''}! Here is an update on your order ${o.order_number}: ${SAY[cur] || 'we are working on it'}.`]
  const sh = data.shipping || {}
  if (sh.tracking_url && ['shipped', 'pre_transit', 'transit'].includes(cur)) parts.push(`${sh.courier ? `${sh.courier} t` : 'T'}racking: ${sh.tracking_url}`)
  if (sh.est_delivery?.at && cur !== 'delivered') parts.push(`Estimated delivery: ${fmtDay(sh.est_delivery.at)}.`)
  parts.push('Let us know if you have any questions.')
  return parts.join('\n')
}

export default function XvOrderTrail({ conv, onSendText }) {
  const cid = conv?.id
  const [state, setState] = useState({ loading: !!cid, error: null, data: null })
  const [open, setOpen] = useState({ details: true, ship: true, trail: true })
  const [preview, setPreview] = useState(null)   // the update text, after the first click
  const [sending, setSending] = useState(false)
  const [sentNote, setSentNote] = useState('')
  const panelRef = useRef(null)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (!cid) { setState({ loading: false, error: null, data: null }); return undefined }
    const ctl = new AbortController()
    setState((s) => ({ loading: true, error: null, data: s.data && s.data._cid === cid ? s.data : null }))
    setPreview(null); setSentNote('')
    api.get(`/api/printshop/order-trail/${encodeURIComponent(cid)}`, { signal: ctl.signal })
      .then((r) => { const d = r?.data ?? r; setState({ loading: false, error: null, data: { ...d, _cid: cid } }) })
      .catch((e) => { if (e?.name !== 'AbortError') setState({ loading: false, error: e?.message || 'Could not load the order trail', data: null }) })
    return () => ctl.abort()
  }, [cid, tick])

  const data = state.data
  const order = data?.order || null
  const steps = data?.steps || []
  const updateText = useMemo(() => composeUpdate(data), [data])
  const canSend = !!(onSendText && order && updateText)

  const onSendClick = useCallback(async () => {
    if (!canSend) return
    if (preview == null) { setPreview(updateText); setSentNote(''); return }
    setSending(true)
    try { await onSendText(preview); setSentNote('Update sent to the chat.'); setPreview(null) }
    catch (e) { setSentNote(e?.message || 'Could not send the update.') }
    finally { setSending(false) }
  }, [canSend, preview, updateText, onSendText])

  // A print-only window with the panel in it: every card opened first (a collapsed
  // card would print empty), buttons and the message preview left out. The window
  // is opened inside the click itself so a popup blocker lets it through.
  const onPrint = useCallback(() => {
    if (!panelRef.current) return
    const w = window.open('', '_blank', 'width=1100,height=800')
    setOpen({ details: true, ship: true, trail: true })
    setTimeout(() => {
      const node = panelRef.current
      if (!node) return
      if (!w) { window.print(); return }
      const clone = node.cloneNode(true)
      clone.querySelectorAll('[data-noprint]').forEach((el) => el.remove())
      const styles = [...document.querySelectorAll('style, link[rel="stylesheet"]')].map((el) => el.outerHTML).join('\n')
      const title = `Order Trail ${order?.order_number || ''}`.replace(/[<>&"]/g, '')
      w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${styles}
        <style>body{background:#fff;padding:16px;-webkit-print-color-adjust:exact;print-color-adjust:exact}</style></head><body>${clone.outerHTML}</body></html>`)
      w.document.close()
      w.focus()
      setTimeout(() => { try { w.print() } catch { /* the window was closed */ } }, 350)
    }, 60)
  }, [order])

  const header = (
    <div className="mb-3 flex flex-wrap items-center gap-3">
      <h2 className="mr-auto text-[20px] font-bold text-slate-900">
        Order Trail{order && <span className="font-bold text-slate-900"><span className="mx-2 text-slate-300">|</span>{order.order_number}</span>}
      </h2>
      <div data-noprint className="flex items-center gap-2">
        <button type="button" onClick={onSendClick} disabled={!canSend || sending}
          title={canSend ? (preview == null ? 'Preview the status message' : 'Send this message to the customer') : OFF}
          className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-[14px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${preview != null ? 'border-brand-600 bg-brand-600 text-white hover:bg-brand-700' : 'border-brand-600 bg-white text-brand-700 hover:bg-brand-50'}`}>
          {IcSend}{sending ? 'Sending…' : preview != null ? 'Confirm & Send' : 'Send Update'}
        </button>
        <button type="button" onClick={onPrint} disabled={!order}
          className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-3.5 py-2 text-[14px] font-semibold text-white shadow-sm hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50">
          {IcPrint}Print Trail
        </button>
      </div>
    </div>
  )

  let body
  if (state.loading && !data) {
    body = (
      <div role="status" className="space-y-3" aria-busy="true">
        <span className="sr-only">Loading the order trail…</span>
        {[120, 90, 260].map((h, i) => <div key={i} className="animate-pulse rounded-xl border border-slate-200 bg-white" style={{ height: h }}><div className="h-10 rounded-t-xl bg-slate-100" /></div>)}
      </div>
    )
  } else if (state.error) {
    body = (
      <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-[14px] text-red-800">
        <p className="font-semibold">Could not load the order trail.</p>
        <p className="mt-0.5 text-red-700">{state.error}</p>
        <button type="button" onClick={() => setTick((t) => t + 1)} className="mt-2 rounded-lg border border-red-300 bg-white px-3 py-1.5 text-[13px] font-semibold text-red-700 hover:bg-red-100">Try again</button>
      </div>
    )
  } else if (!order) {
    body = (
      <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center">
        <div className="mx-auto mb-2 grid h-11 w-11 place-items-center rounded-full bg-brand-50 text-brand-600">{IcDoc}</div>
        <p className="text-[15px] font-semibold text-slate-900">No sales order linked to this chat</p>
        <p className="mx-auto mt-1 max-w-md text-[13px] text-slate-500">{data?.reason || 'Create or link a sales order in the Sales Order tab and its trail will show here.'}</p>
      </div>
    )
  } else {
    const t = order.totals || {}
    const sh = data.shipping || {}
    const shipTo = sh.ship_to
    const sum = data.summary
    body = (
      <div className="space-y-3">
        {preview != null && (
          <div data-noprint className="rounded-xl border border-brand-200 bg-brand-50 p-3">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="text-[13px] font-bold text-brand-800">Message preview — press “Confirm &amp; Send” to send it</span>
              <button type="button" onClick={() => setPreview(null)} className="rounded-md px-2 py-0.5 text-[13px] font-semibold text-slate-600 hover:bg-white">Cancel</button>
            </div>
            <textarea aria-label="Update message" value={preview} onChange={(e) => setPreview(e.target.value)} rows={4}
              className="w-full resize-y rounded-lg border border-brand-200 bg-white px-3 py-2 text-[14px] text-slate-800 focus:border-brand-500 focus:outline-none" />
          </div>
        )}
        {sentNote && <p data-noprint role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-[13px] font-medium text-emerald-800">{sentNote}</p>}
        {order.matched_by === 'customer_latest' && (
          <p data-noprint className="rounded-lg bg-amber-50 px-3 py-2 text-[13px] text-amber-800">Showing this customer's latest sales order — the chat itself is not linked to an order yet.</p>
        )}

        <Card icon={IcDoc} title="Order Details" open={open.details} onToggle={() => setOpen((o) => ({ ...o, details: !o.details }))}>
          <div className="grid gap-4 p-4 grid-cols-[repeat(auto-fit,minmax(min(100%,520px),1fr))]">
            <dl className="grid min-w-0 gap-x-6 grid-cols-[repeat(auto-fit,minmax(min(100%,230px),1fr))]">
              <div className="min-w-0">
                <Field label="Order No" link>{order.order_number}</Field>
                <Field label="Invoice No" link={!!order.invoice_numbers}>{order.invoice_numbers}</Field>
                <Field label="PO No" link={!!order.po_numbers}>{order.po_numbers}</Field>
                <Field label="Product Type">{order.product_type}</Field>
              </div>
              <div className="min-w-0">
                <Field label="No. of Items">{String(order.item_count)}</Field>
                <Field label="Total Qty">{String(order.total_qty)}</Field>
                <Field label="Total Amount">{money(t.total)}</Field>
                <Field label="Payment">
                  {order.payment?.status || '—'}
                  {order.payment?.balance > 0 && <span className="ml-1 text-[12px] font-normal text-slate-500">({money(order.payment.balance)} due)</span>}
                </Field>
              </div>
            </dl>
            <div className="min-w-0 overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full text-[13px]">
                <thead className="bg-slate-50 text-slate-700">
                  <tr><th className="w-8 px-2 py-1.5 text-left font-semibold">#</th><th className="px-2 py-1.5 text-left font-semibold">Product / Item</th><th className="px-2 py-1.5 text-left font-semibold">SKU</th><th className="px-2 py-1.5 text-right font-semibold">Qty</th><th className="px-2 py-1.5 text-right font-semibold">Amount</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-800">
                  {order.items.length === 0 && <tr><td colSpan={5} className="px-2 py-3 text-center text-slate-500">No line items on this order.</td></tr>}
                  {order.items.map((it, i) => (
                    <tr key={i}><td className="px-2 py-1.5">{i + 1}</td><td className="px-2 py-1.5">{it.name}</td><td className="px-2 py-1.5 text-slate-600">{it.sku || '—'}</td><td className="px-2 py-1.5 text-right">{it.qty}</td><td className="px-2 py-1.5 text-right">{money(it.amount)}</td></tr>
                  ))}
                </tbody>
                <tfoot className="border-t border-slate-200 text-slate-900">
                  <tr><td /><td className="px-2 py-1 font-semibold">Subtotal</td><td /><td className="px-2 py-1 text-right font-semibold">{order.total_qty}</td><td className="px-2 py-1 text-right font-semibold">{money(t.subtotal)}</td></tr>
                  <tr><td /><td className="px-2 py-1">Shipping</td><td colSpan={2} /><td className="px-2 py-1 text-right">{money(t.shipping)}</td></tr>
                  {t.rush > 0 && <tr><td /><td className="px-2 py-1">Rush</td><td colSpan={2} /><td className="px-2 py-1 text-right">{money(t.rush)}</td></tr>}
                  {t.discount > 0 && <tr><td /><td className="px-2 py-1">Discount</td><td colSpan={2} /><td className="px-2 py-1 text-right">−{money(t.discount)}</td></tr>}
                  {t.tax > 0 && <tr><td /><td className="px-2 py-1">Tax</td><td colSpan={2} /><td className="px-2 py-1 text-right">{money(t.tax)}</td></tr>}
                  <tr className="bg-brand-50"><td /><td className="px-2 py-1.5 text-[15px] font-bold">Total</td><td colSpan={2} /><td className="px-2 py-1.5 text-right text-[15px] font-bold">{money(t.total)}</td></tr>
                </tfoot>
              </table>
            </div>
          </div>
        </Card>

        <Card icon={IcTruck} title="Production and Shipping" open={open.ship} onToggle={() => setOpen((o) => ({ ...o, ship: !o.ship }))}>
          <div className="grid gap-4 p-4 grid-cols-[repeat(auto-fit,minmax(150px,1fr))] [&>div]:min-w-0">
            <div>
              <div className="text-[13px] text-slate-500">Ship To</div>
              {shipTo ? (
                <div className="mt-0.5 text-[14px] leading-snug text-slate-900">
                  {shipTo.name && <div className="font-semibold">{shipTo.name}</div>}
                  {shipTo.street && <div>{shipTo.street}</div>}
                  {shipTo.place && <div>{shipTo.place}</div>}
                  {shipTo.country && <div>{shipTo.country}</div>}
                </div>
              ) : <div className="mt-0.5 text-[14px] text-slate-500">Not on file</div>}
            </div>
            <div><div className="text-[13px] text-slate-500">Courier</div><div className="mt-0.5 text-[14px] font-semibold text-slate-900">{[sh.courier, sh.service].filter(Boolean).join(' ') || '—'}</div></div>
            <div><div className="text-[13px] text-slate-500">Tracking</div>
              {sh.tracking_url
                ? <a href={sh.tracking_url} target="_blank" rel="noopener noreferrer" title={sh.tracking_number} className="mt-0.5 flex min-w-0 max-w-full items-center gap-1 text-[14px] font-semibold text-brand-700 hover:underline"><span className="min-w-0 truncate">{sh.tracking_number}</span><span className="shrink-0">{IcExt}</span></a>
                : <div className="mt-0.5 text-[14px] text-slate-500">Not yet</div>}
            </div>
            <div><div className="text-[13px] text-slate-500">Shipping Status</div>
              {sh.status ? <span className="mt-1 inline-block max-w-full truncate whitespace-nowrap rounded-full bg-brand-600 px-3 py-0.5 text-[13px] font-semibold text-white">{pretty(sh.status)}</span> : <div className="mt-0.5 text-[14px] text-slate-500">—</div>}
            </div>
            <div><div className="text-[13px] text-slate-500">Distance</div><div className="mt-0.5 text-[14px] font-semibold text-slate-900">{sh.distance_miles != null ? `${Math.round(sh.distance_miles)} mi` : '— mi'}</div></div>
            <div><div className="text-[13px] text-slate-500">Est. Delivery</div><div className="mt-0.5 text-[14px] font-semibold text-slate-900">{sh.est_delivery?.at ? fmtDay(sh.est_delivery.at) : 'Not confirmed'}</div></div>
          </div>
        </Card>

        <Card icon={IcClock} title="Order Trail" open={open.trail} onToggle={() => setOpen((o) => ({ ...o, trail: !o.trail }))}
          right={sum ? `${sum.current_label}${sum.total_min != null ? ` · ${fmtMin(sum.total_min)} ${sum.delivered ? 'payment to door' : 'since payment'}` : ''}` : null}>
          {data.trail_note ? <p className="px-4 py-4 text-[14px] text-slate-600">{data.trail_note}</p> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-[14px]">
                <thead className="bg-slate-50 text-[13px] text-slate-700">
                  <tr>
                    <th className="w-10 px-3 py-2"><span className="sr-only">Status</span></th>
                    <th className="px-2 py-2 text-left font-semibold">Process</th>
                    <th className="px-2 py-2 text-left font-semibold">Timestamp</th>
                    <th className="px-2 py-2 text-left font-semibold">Owner</th>
                    <th className="px-2 py-2 text-left font-semibold">Time taken</th>
                    <th className="px-2 py-2 text-left font-semibold">Total</th>
                    <th className="px-3 py-2 text-center font-semibold">SLA</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {steps.map((s) => {
                    const done = s.state === 'done'
                    return (
                      <tr key={s.stage} aria-current={s.current ? 'step' : undefined}
                        className={s.current ? 'bg-brand-50 font-semibold' : done ? 'text-slate-900' : 'text-slate-500'}>
                        <td className="px-3 py-1.5"><StepIcon step={s} /></td>
                        <td className={`px-2 py-1.5 ${done || s.current ? 'font-semibold text-slate-900' : ''}`}>
                          {s.label}
                          {s.late_record && <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-px text-[11px] font-medium text-slate-500" title="Recorded after a later step had already happened">keyed late</span>}
                        </td>
                        <td className="whitespace-nowrap px-2 py-1.5">
                          {done && s.at ? fmtAt(s.at, s.date_only)
                            : s.na ? <span className="text-slate-400">Not needed</span>
                              : s.incomplete ? <span className="text-slate-400">No record</span>
                                : <span className={s.waiting ? 'font-medium text-amber-700' : ''}>Waiting</span>}
                        </td>
                        <td className="px-2 py-1.5">{s.owner || '—'}</td>
                        <td className="whitespace-nowrap px-2 py-1.5" title={s.waiting ? 'Waiting so far' : s.from_stage ? `Counted from ${pretty(s.from_stage)}` : undefined}>
                          {s.waiting ? <span className="italic text-amber-700">{fmtMin(s.took_min)}</span> : fmtMin(s.took_min)}
                        </td>
                        <td className="whitespace-nowrap px-2 py-1.5">{fmtMin(s.total_min)}</td>
                        <td className="px-3 py-1.5 text-center"><SlaChip step={s} /></td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    )
  }

  return (
    <div className="h-full overflow-y-auto bg-slate-50/60 p-3 sm:p-4">
      <div ref={panelRef} className="mx-auto max-w-[1280px]">
        {header}
        {body}
      </div>
    </div>
  )
}
