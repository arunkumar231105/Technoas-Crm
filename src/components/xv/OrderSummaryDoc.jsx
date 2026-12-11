// Extended view ka "Order Summary" — owner ka naya mockup (24 Nov 2026).
// Dikhawa + chhota sa hisaab yahan; data aur saare kaam (generate, revision, edit,
// send, approve, quote) LeadPanel se props me aate hain.
//
//  * Header me OS number + approval pill (conversation.os_status se, server par).
//  * Har hissa band/khul sakta hai: document, Missing Fields, Corrections,
//    Approval & Sent Status, Order Actions.
//  * Summary do shakl me aa sakti hai:
//      - owner ke Settings prompt wali Markdown (### Item, tables, ## Missing Fields …) —
//        wahi dikhti hai (osMarkdown.js), aur customer ko USI ka saada text jata hai
//        (Missing Fields / Corrections / Order Actions ke bina);
//      - purani plain-text summary — tab item layout to-quote ke nikale hue fields se.
//  * Aakhri "Please review…" line Settings > Order Summary se aati hai (`closing`).
//  * Paisa jo pata nahi wo kabhi "$0.00" nahi: "TBD".
import { useState } from 'react'
import { isOsMarkdown, splitOsMarkdown, mdToPlain, tableKind, splitForSend } from './osMarkdown.js'

const money = (n) => '$' + (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const num = (v) => Number(v) || 0
const txt = (v) => String(v ?? '').trim()
const has = (v) => v !== undefined && v !== null && txt(v) !== ''
export const TBD = 'TBD'
const SIZE_ORDER = ['XXS', 'XS', 'S', 'M', 'L', 'XL', '2XL', 'XXL', '3XL', 'XXXL', '4XL', '5XL', '6XL']
const sizeRank = (s) => { const i = SIZE_ORDER.indexOf(txt(s).toUpperCase()); return i < 0 ? 99 : i }
// Settings me kuch na ho / load na hua ho to bhi wahi purani line (server ka default bhi yahi hai).
export const OS_CLOSING_FALLBACK = 'Please review the items, colors, sizes, quantities, artwork, prices and shipping address. Reply “Approved” to confirm, or let us know any changes.'
export const STREET_PENDING = 'Street address pending'

/** "Front: Logo; Back: Team" → { front, back }. Jo samajh na aaye wo `other` me. */
export function parsePrint(raw) {
  const s = txt(raw)
  const out = { front: '', back: '', other: '' }
  if (!s) return out
  const parts = s.split(/\s*(?:[;|\n]|,(?=\s*(?:front|back)\b))\s*/i).filter(Boolean)
  const rest = []
  for (const p of parts) {
    const m = p.match(/^(front|back)(?:\s*print)?\s*(?:[:\-–=]\s*(.*))?$/i)
    if (m) out[m[1].toLowerCase()] = txt(m[2]) || 'Yes'
    else rest.push(p)
  }
  out.other = rest.join('; ')
  return out
}

const KIND_NAME = { dtf: 'DTF Transfers', gangsheet: 'Gang Sheets' }
const kindOf = (r) => { const k = txt(r?.quote_type).toLowerCase(); return k === 'dtf' || k === 'gangsheet' ? k : 'apparel' }
const dim = (w, h) => (num(w) && num(h) ? `${num(w)} × ${num(h)} in` : '')

/**
 * Rows ko items me jodo. Apparel: product (item + style) → colour. DTF / gang sheet:
 * ek item, har row apni line (artwork + size / sheet) — inme colour/size/print hota hi nahi.
 */
export function groupRows(rows) {
  const items = []
  const byKey = new Map()
  for (const r of rows || []) {
    const kind = kindOf(r)
    const name = kind === 'apparel' ? txt(r.item_name) : (txt(r.item_name) || KIND_NAME[kind])
    const style = kind === 'apparel' ? txt(r.brand_style) : ''
    const k = kind + '|' + (name + '|' + style).toLowerCase()
    let it = byKey.get(k)
    if (!it) { it = { kind, name, style, colors: [], byColor: new Map() }; byKey.set(k, it); items.push(it) }
    // non-apparel: har row alag line
    const ck = kind === 'apparel' ? txt(r.color).toLowerCase() : '#' + it.colors.length
    let c = it.byColor.get(ck)
    if (!c) { c = { color: kind === 'apparel' ? txt(r.color) : '', rows: [] }; it.byColor.set(ck, c); it.colors.push(c) }
    c.rows.push(r)
  }
  return items.map((it) => {
    const colors = it.colors.map((c) => {
      const prices = [...new Set(c.rows.map((r) => num(r.unit_price)))]
      const noPrice = c.rows.some((r) => !num(r.unit_price))
      const qty = c.rows.reduce((n, r) => n + num(r.quantity), 0)
      const amount = c.rows.reduce((n, r) => n + num(r.quantity) * num(r.unit_price), 0)
      const base = {
        qty, amount, noPrice,
        noQty: c.rows.some((r) => !num(r.quantity)),
        price: noPrice ? TBD : (prices.length === 1 ? money(prices[0]) : prices.map(money).join(' / ')),
        amountText: noPrice ? TBD : money(amount),
      }
      if (it.kind !== 'apparel') {
        const r = c.rows[0]
        const label = it.kind === 'dtf'
          ? [txt(r.artwork_no || r.artwork_name) || 'Artwork', dim(r.width, r.height)].filter(Boolean).join(' · ')
          : [txt(r.sheet_size) || 'Sheet', num(r.artwork_count) ? `${num(r.artwork_count)} artwork${num(r.artwork_count) > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ')
        return { ...base, kind: it.kind, label, color: '', sizeText: '', front: '', back: '', other: '',
          noSize: it.kind === 'dtf' ? !dim(r.width, r.height) : !txt(r.sheet_size) }
      }
      const sizes = new Map()
      for (const r of c.rows) {
        const s = txt(r.size) || '—'
        sizes.set(s, (sizes.get(s) || 0) + num(r.quantity))
      }
      const sizeText = [...sizes.entries()].sort((a, b) => sizeRank(a[0]) - sizeRank(b[0]))
        .map(([s, q]) => (s === '—' ? String(q) : `${s}: ${q}`)).join(' | ')
      const prints = [...new Set(c.rows.map((r) => txt(r.print_location)).filter(Boolean))].map(parsePrint)
      const pick = (k) => [...new Set(prints.map((p) => p[k]).filter(Boolean))].join(' / ')
      return { ...base, kind: 'apparel', color: c.color, sizeText,
        noSize: c.rows.some((r) => !txt(r.size)),
        front: pick('front'), back: pick('back'), other: pick('other') }
    })
    const noPrice = colors.some((c) => c.noPrice)
    const amount = colors.reduce((n, c) => n + c.amount, 0)
    return {
      kind: it.kind, name: it.name, style: it.style, colors, noPrice,
      qty: colors.reduce((n, c) => n + c.qty, 0),
      amount, amountText: noPrice ? TBD : money(amount),
    }
  })
}

/** Struct se document ka poora hisaab: items, totals, pata. Screen aur bheja jane wala text dono isi se. */
export function summarize(struct, customerName = '') {
  const rows = Array.isArray(struct?.line_items) ? struct.line_items : []
  const items = groupRows(rows)
  const totalQty = items.reduce((n, i) => n + i.qty, 0)
  const goods = items.reduce((n, i) => n + i.amount, 0)
  const goodsTbd = items.some((i) => i.noPrice)
  const shipKnown = has(struct?.shipping_charges)
  const ship = num(struct?.shipping_charges)
  const rush = num(struct?.quote_rush_services), pack = num(struct?.packaging_charges), disc = num(struct?.discount)
  const grandGiven = num(struct?.grand_total)
  const grandTbd = !grandGiven && (goodsTbd || !shipKnown)
  const grand = grandGiven || (goods + ship + rush + pack - disc)
  const g = (...ks) => { for (const k of ks) { const v = txt(struct?.[k]); if (v) return v } return '' }
  const name = g('customer_name', 'contact_name', 'business_name') || txt(customerName)
  const street = g('shipping_address', 'shipping_street', 'address')
  const city = g('shipping_city', 'city'), state = g('shipping_state', 'state'), zip = g('shipping_postcode', 'postcode', 'zip')
  const country = g('shipping_country', 'country')
  // "Corona, CA 92880" — city ke baad comma, state+zip ek saath.
  const cityLine = [city, [state, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')
  return {
    items, totalQty, goods, ship, rush, pack, disc, grand, shipKnown,
    goodsText: goodsTbd ? TBD : money(goods),
    shipText: shipKnown ? money(ship) : TBD,
    grandText: grandTbd ? TBD : money(grand) + ' USD',
    addr: { name, street, city, state, zip, country, cityLine },
  }
}

// Missing entry ka "kis cheez ki kami" — dono liston (AI + hisaab) ko milane ke liye.
const CATS = [['street', /street/], ['zip', /zip|post\s*code|postcode|postal/], ['city', /\bcity\b|\bstate\b/], ['shipcost', /shipping (cost|charge|price)|freight/],
  ['qty', /quantit|\bqty\b/], ['price', /price|amount|pricing/], ['size', /size/], ['color', /colou?r/], ['print', /print|artwork|placement/]]
const ADDR = new Set(['street', 'zip', 'city', 'shipcost'])
export function missKey(m) {
  const s = `${m.label} ${m.hint}`.toLowerCase()
  const cat = (CATS.find(([, re]) => re.test(s)) || [])[0]
  if (!cat) return 'x|' + `${m.group}|${m.label}`.toLowerCase().replace(/\s+/g, ' ')
  return ADDR.has(cat) ? cat : `${String(m.group || '').toLowerCase().replace(/\s+/g, ' ')}|${cat}`
}

/**
 * Missing Fields — (1) AI ki "## Missing Fields" table (owner ka prompt), (2) summary se
 * nikli rows/pata ka apna hisaab, (3) AI ki quote_validation "blocking" list. Ek kami ek baar.
 */
export function missingFields({ sum, hasSummary, aiMissing = [], mdMissing = [], md = false }) {
  if (!hasSummary) return [{ group: 'Order', label: 'Order summary', hint: 'Generate the summary first' }]
  const out = []
  const seen = new Set()
  const add = (m) => { const k = missKey(m); if (seen.has(k)) return; seen.add(k); out.push(m) }
  for (const m of mdMissing) add(m)
  if (!sum.items.length && !md) add({ group: 'Order', label: 'Items', hint: 'No items could be read from the summary' })
  // Owner ki Markdown summary ho to items ki kami AI ki apni table batati hai — to-quote ke
  // items ka number AI ke 'Item N' se mel na khaye, isliye item-level hisaab sirf purani summary par.
  if (!md) sum.items.forEach((it, i) => {
    const g = `Item ${i + 1}`
    if (it.kind === 'apparel') {
      if (it.colors.some((c) => !c.color)) add({ group: g, label: 'Color', hint: 'Confirm the garment colour' })
      if (it.colors.some((c) => c.noSize)) add({ group: g, label: 'Sizes', hint: 'Confirm the size breakdown' })
      if (it.colors.some((c) => !c.front && !c.back && !c.other)) add({ group: g, label: 'Print details', hint: 'Confirm front / back print' })
    } else if (it.colors.some((c) => c.noSize)) {
      add({ group: g, label: it.kind === 'dtf' ? 'Transfer size' : 'Sheet size', hint: it.kind === 'dtf' ? 'Confirm the transfer size' : 'Confirm the gang sheet size' })
    }
    if (it.colors.some((c) => c.noQty)) add({ group: g, label: 'Quantity', hint: 'Confirm the quantity' })
    if (it.noPrice) add({ group: g, label: 'Unit price', hint: 'Price not agreed yet' })
  })
  const a = sum.addr
  if (!a.street) add({ group: 'Order', label: 'Shipping Address', hint: 'Confirm street address' })
  if (!a.city || !a.state) add({ group: 'Order', label: 'Shipping Address', hint: 'Confirm city / state' })
  if (!a.zip) add({ group: 'Order', label: 'Shipping Address', hint: 'Confirm ZIP code' })
  if (!sum.shipKnown) add({ group: 'Order', label: 'Shipping cost', hint: 'Shipping cost not agreed yet' })
  for (const m of aiMissing || []) {
    if (!m || m.blocking === false) continue
    const hint = txt(m.customer_question) || txt(m.reason) || txt(m.field)
    if (hint) add({ group: 'From the chat', label: txt(m.field).replace(/_/g, ' ') || 'Detail', hint })
  }
  return out
}

/** Purani (plain-text) summary ka customer text — to-quote ke fields se. */
export function buildCustomerText({ sum, summary = '', closing = '', osNumber = '' }) {
  const end = txt(closing) || OS_CLOSING_FALLBACK
  const L = ['ORDER SUMMARY — FOR APPROVAL' + (osNumber ? ` (${osNumber})` : '')]
  if (!sum.items.length) {
    // Items nahi nikle (ya abhi nikal rahe hain) — summary ka text hi, magar aakhri line ke saath.
    if (txt(summary)) L.push('', txt(summary))
    L.push('', end)
    return L.join('\n')
  }
  sum.items.forEach((it, i) => {
    L.push('', `Item ${i + 1}: ${it.name || 'Item'}${it.style ? ` · ${it.style}` : ''}`)
    it.colors.forEach((c, j) => {
      if (c.kind === 'apparel') {
        L.push(`${j + 1} — Color: ${c.color || TBD}`)
        L.push(`Size & Qty: ${c.sizeText || TBD}`)
        if (c.front) L.push(`Front Print: ${c.front}`)
        if (c.back) L.push(`Back Print: ${c.back}`)
        if (c.other) L.push(`Print: ${c.other}`)
      } else L.push(`${j + 1} — ${c.label}`)
      L.push(`Unit Price: ${c.price} · Qty: ${c.qty || TBD} · Amount: ${c.amountText}`)
    })
    L.push(`Item ${i + 1} Total Qty: ${it.qty} · Item ${i + 1} Amount: ${it.amountText}`)
  })
  L.push('', `Total Qty: ${sum.totalQty}`, `Total Amount: ${sum.goodsText}`, `Shipping Cost: ${sum.shipText}`)
  if (sum.rush) L.push(`Rush: ${money(sum.rush)}`)
  if (sum.pack) L.push(`Packaging: ${money(sum.pack)}`)
  if (sum.disc) L.push(`Discount: -${money(sum.disc)}`)
  L.push(`Amount Including Shipping: ${sum.grandText}`)
  const a = sum.addr
  L.push('', 'Shipping Address:', [a.name, a.street || STREET_PENDING, a.cityLine, a.country].filter(Boolean).join(' · '))
  L.push('', end)
  return L.join('\n')
}

/**
 * Customer ko jane wala text — EK hi jagah, naya document aur purani 3-step screen dono yahi
 * bhejte hain. Owner ki Markdown summary ho to USI ka saada text (AI ke apne notes, deadline,
 * DTF tables sab), warna to-quote fields se bana hua.
 */
export function customerTextFor({ struct, summary = '', closing = '', osNumber = '', customerName = '' }) {
  if (isOsMarkdown(summary)) {
    const end = txt(closing) || OS_CLOSING_FALLBACK
    const body = mdToPlain(splitOsMarkdown(summary).kept)
    return ['ORDER SUMMARY — FOR APPROVAL' + (osNumber ? ` (${osNumber})` : ''), '', body, '', end].join('\n')
  }
  return buildCustomerText({ sum: summarize(struct, customerName), summary, closing, osNumber })
}

const Chevron = ({ open, className = '' }) => (
  <svg viewBox="0 0 20 20" className={'h-4 w-4 shrink-0 text-slate-500 transition ' + (open ? 'rotate-180' : '') + ' ' + className} fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M5 8l5 5 5-5" strokeLinecap="round" strokeLinejoin="round" /></svg>
)
const L = ({ k, v }) => <div className="leading-snug"><b className="font-bold text-slate-900">{k}:</b> <span className="text-slate-700">{v}</span></div>
const btn = 'inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-[13px] font-bold transition disabled:cursor-not-allowed disabled:opacity-50'
const btnOutline = btn + ' border-2 border-brand-600 bg-white text-brand-700 hover:bg-brand-50'
const Ico = ({ d }) => <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
const PILL = {
  pending: 'border-amber-300 bg-amber-50 text-amber-800',
  approved: 'border-emerald-300 bg-emerald-50 text-emerald-700',
  none: 'border-slate-200 bg-slate-100 text-slate-500',
}
const Pill = ({ tone, children, title }) => (
  <span title={title} data-os-pill={tone} className={'inline-flex items-center whitespace-nowrap rounded-md border px-2.5 py-0.5 text-[12.5px] font-semibold ' + PILL[tone]}>{children}</span>
)
const when = (iso) => {
  if (!iso) return ''
  try { return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) } catch { return '' }
}

// ── Markdown (owner ka format) dikhana ──
/** "**Label** value<br>…" → React: bold labels, <br> par naya line. */
function Inline({ text }) {
  const lines = String(text || '').split(/<br\s*\/?>/i)
  return lines.map((ln, i) => (
    <span key={i} className={lines.length > 1 ? 'block leading-snug' : ''}>
      {ln.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/g).filter(Boolean).map((p, j) => (
        /^\*\*[^*]+\*\*$/.test(p) ? <b key={j} className="font-bold text-slate-900">{p.slice(2, -2)}</b>
          : /^\*[^*]+\*$/.test(p) ? <i key={j}>{p.slice(1, -1)}</i>
            : <span key={j}>{p}</span>
      ))}
    </span>
  ))
}
const pendingCls = (v) => (/\bpending\b|\bTBD\b/i.test(String(v)) ? ' font-semibold italic text-amber-700' : '')
function MdTable({ b }) {
  const kind = tableKind(b)
  if (kind === 'cells') {
    return (
      <div className="divide-y divide-slate-200">
        {b.rows.map((r, i) => (
          <div key={i} className="grid grid-cols-[repeat(auto-fit,minmax(230px,1fr))] gap-x-6 gap-y-0.5 px-4 py-1.5">
            {r.map((c, j) => <div key={j} className={j ? 'self-end' : ''}><Inline text={c} /></div>)}
          </div>
        ))}
      </div>
    )
  }
  if (kind === 'totals') {
    return (
      <div data-os-totals className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-[14px] font-extrabold text-slate-900">
        {b.rows.map((r) => b.head.map((h, i) => {
          const last = i === b.head.length - 1
          const v = String(r[i] || '').replace(/\*\*/g, '')
          return last
            ? <span key={i} className={'rounded-md border border-brand-200 bg-brand-100 px-3 py-1 text-[15px] text-brand-700 sm:ml-auto' + pendingCls(v)}>{h}: {v}</span>
            : <span key={i} className={pendingCls(v)}>{h}: {v}</span>
        }))}
      </div>
    )
  }
  return (
    <div className="overflow-x-auto nice-scroll">
      <table className="w-full border-collapse text-[13px]">
        {b.head.length > 0 && (
          <thead><tr>{b.head.map((h, i) => <th key={i} className="border-b border-slate-300 px-2 py-1 text-left font-bold text-slate-900">{h}</th>)}</tr></thead>
        )}
        <tbody>
          {b.rows.map((r, i) => (
            <tr key={i} className="border-b border-slate-200">
              {r.map((c, j) => <td key={j} className={'px-2 py-1 align-top text-slate-700' + pendingCls(c)}><Inline text={c} /></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
function MdBlock({ b }) {
  if (b.t === 'table') return <MdTable b={b} />
  if (b.t === 'li') return <div className="flex gap-1.5 px-2.5 text-slate-700"><span>•</span><span><Inline text={b.text} /></span></div>
  if (b.t === 'h') return <div className="px-2.5 pt-1 text-[14px] font-extrabold text-slate-900"><Inline text={b.text} /></div>
  if (/^\*\*item\s*\d+\s+total/i.test(b.text)) {
    return <div className="rounded-md bg-brand-50 px-3 py-1 text-[14px] text-slate-900 [&_b]:font-extrabold"><Inline text={b.text} /></div>
  }
  return <p className="px-2.5 text-slate-700"><Inline text={b.text} /></p>
}
/** Kept blocks ko ### / ## headings par band/khulne wale hisson me. */
function MarkdownDoc({ kept, isOpen, toggle }) {
  const groups = []
  for (const b of kept) {
    if (b.t === 'h' && b.level <= 3) groups.push({ head: b, body: [] })
    else if (groups.length) groups[groups.length - 1].body.push(b)
    else groups.push({ head: null, body: [b] })
  }
  return (
    <div className="space-y-2 text-[13px]" data-os-md>
      {groups.map((g, i) => {
        if (!g.head) return <div key={i} className="space-y-1">{g.body.map((b, j) => <MdBlock key={j} b={b} />)}</div>
        const k = 'md' + i
        const item = /^item\b/i.test(g.head.text)
        return (
          <div key={i} {...(item ? { 'data-os-item': i } : {})} {...(/shipping address|pickup/i.test(g.head.text) ? { 'data-os-address': '' } : {})}>
            <button type="button" onClick={() => toggle(k)} aria-expanded={isOpen(k)} className="flex w-full items-center justify-between gap-2 rounded-md bg-brand-50 px-2.5 py-1 text-left">
              <span className="text-[16px] font-extrabold text-slate-900"><Inline text={g.head.text} /></span>
              <Chevron open={isOpen(k)} />
            </button>
            {isOpen(k) && <div className="mt-0.5 space-y-1">{g.body.map((b, j) => <MdBlock key={j} b={b} />)}</div>}
          </div>
        )
      })}
    </div>
  )
}

/** Band/khulne wala hissa — mockup ki halki neeli patti wala heading. */
function Section({ id, title, extra, open, onToggle, children, bodyClass = '' }) {
  return (
    <section data-os-section={id} className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-card">
      <button type="button" onClick={onToggle} aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 bg-brand-50 px-3 py-1.5 text-left">
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-[16px] font-extrabold text-slate-900">{title}</span>{extra}
        </span>
        <Chevron open={open} />
      </button>
      {open && <div className={'px-3 py-2 ' + bodyClass}>{children}</div>}
    </section>
  )
}

export default function OrderSummaryDoc({
  struct, summary = '', busy = false, structBusy = false,
  editing = false, draft = '', onDraftChange, onEdit, onCancelEdit, onSave,
  sending = false, converting = false,
  corrections = '', onCorrectionsChange, onGenerate, canGenerate = true,
  onSend, onCreateQuotation, onPaymentLink, onInvoice, onOpenClassic,
  customerName = '',
  // naye (24 Nov 2026)
  osNumber = '', status = null, statusBusy = false, onApprove,
  closing = '', aiMissing = [], settingsHref = '',
  sendLimit = 1900, channelLabel = 'Messenger',
}) {
  const [closed, setClosed] = useState({})
  const [confirm, setConfirm] = useState(null)        // bhejne se pehle ka text (tasdeeq)
  const [sendNote, setSendNote] = useState('')        // aadha bheja gaya ho to kitna
  const toggle = (k) => setClosed((c) => ({ ...c, [k]: !c[k] }))
  const isOpen = (k) => !closed[k]
  const sum = summarize(struct, customerName)
  const { items, addr } = sum
  const hasSummary = !!txt(summary)
  const md = hasSummary && isOsMarkdown(summary) ? splitOsMarkdown(summary) : null
  const missing = missingFields({ sum, hasSummary, aiMissing, mdMissing: md?.missing || [], md: !!md })
  const approved = status?.approval === 'approved'
  const sent = !!status?.sent_at
  // Status server par hai — doosre browser me bani summary ka haal bhi wahi batata hai.
  const known = hasSummary || !!(status && (status.generated_at || status.sent_at || status.approval === 'approved' || status.last_sent_at))
  const end = txt(closing) || OS_CLOSING_FALLBACK

  const approvalPill = !known
    ? <Pill tone="none" title="No order summary yet">No summary yet</Pill>
    : approved
      ? <Pill tone="approved" title={`Approved${status?.approved_by ? ' by ' + status.approved_by : ''}${status?.approved_at ? ' · ' + when(status.approved_at) : ''}`}>Approved</Pill>
      : <Pill tone="pending" title={status?.unapproved_reason === 'revised' ? 'Back to pending — the summary was revised after approval' : 'Waiting for the customer to approve'}>Pending Approval</Pill>

  const openConfirm = () => { setSendNote(''); setConfirm(customerTextFor({ struct, summary, closing, osNumber, customerName })) }
  const doSend = async () => {
    const r = await onSend?.(confirm)
    const ok = r === true || r?.ok
    if (ok) { setConfirm(null); setSendNote(''); return }
    if (r && r.total > 1 && r.delivered > 0) setSendNote(`Parts 1–${r.delivered} of ${r.total} were delivered. “Send the rest” sends only part${r.total - r.delivered > 1 ? 's' : ''} ${r.delivered + 1}–${r.total}.`)
  }
  const parts = confirm != null ? splitForSend(confirm.trim(), sendLimit).length : 0

  return (
    <div className="space-y-2.5 text-slate-800" data-os-doc>
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
          <h3 className="text-[22px] font-extrabold tracking-tight text-slate-900">Order Summary</h3>
          <span className="hidden h-6 w-px bg-slate-300 sm:block" />
          {osNumber && <span data-os-number title="Order summary number — same digits as this chat's LD- lead number" className="text-[14px] font-semibold tabular-nums text-slate-700">{osNumber}</span>}
          {approvalPill}
          {settingsHref && (
            <a href={settingsHref} target="_blank" rel="noopener noreferrer" data-os-settings-link
              title="The prompts and the closing line of the Order Summary live in Settings › Order Summary"
              className="text-[11.5px] font-semibold text-brand-600 hover:underline">Edit prompt in Settings ↗</a>
          )}
        </div>
        <div className="flex items-center gap-2">
          {editing ? (
            <button type="button" onClick={onCancelEdit} className={btn + ' border border-slate-300 bg-white text-slate-600 hover:bg-slate-50'}>Cancel</button>
          ) : (
            <button type="button" onClick={onEdit} disabled={!hasSummary || busy} title={hasSummary ? 'Edit the summary text' : 'Generate a summary first'} className={btnOutline}>
              <Ico d={<><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z" /></>} />Edit
            </button>
          )}
          <button type="button" onClick={onSave} disabled={!editing} title={editing ? 'Save the edited summary' : 'Click Edit first'} className={btnOutline}>
            <Ico d={<><path d="M19 21H5a2 2 0 01-2-2V5a2 2 0 012-2h11l5 5v11a2 2 0 01-2 2z" /><path d="M17 21v-8H7v8M7 3v5h8" /></>} />Save
          </button>
        </div>
      </div>

      {/* Document card */}
      <section data-os-section="doc" className="overflow-hidden rounded-xl border border-slate-300 bg-white shadow-card">
        <button type="button" onClick={() => toggle('doc')} aria-expanded={isOpen('doc')}
          className="flex w-full items-center justify-between gap-2 bg-brand-50 px-3 py-1.5 text-left">
          <span className="text-[19px] font-extrabold uppercase tracking-wide text-slate-900 sm:text-[21px]">Order Summary — For Approval</span>
          <Chevron open={isOpen('doc')} />
        </button>
        {isOpen('doc') && (
          <div className="xv-resize max-h-[560px] overflow-y-auto px-3 py-2 nice-scroll">
            {busy && <div className="rounded-lg border border-dashed border-brand-200 bg-brand-50 p-5 text-center text-[13px] text-brand-700">Reading the chat and building the order summary…</div>}

            {!busy && editing && (
              <div>
                <textarea value={draft} onChange={(e) => onDraftChange?.(e.target.value)} rows={14}
                  className="w-full resize-y rounded-lg border border-slate-300 bg-white px-3 py-2 text-[13px] leading-relaxed outline-none focus:border-brand-500" />
                <p className="mt-1 text-[11px] text-slate-500">Saving re-reads the items from your edited text{approved ? ' and puts the approval back to Pending' : ''}.</p>
              </div>
            )}

            {!busy && !editing && md && (
              <div className="space-y-2">
                <MarkdownDoc kept={md.kept} isOpen={isOpen} toggle={toggle} />
                <p data-os-closing className="px-2.5 text-[12.5px] text-slate-700">{end}</p>
              </div>
            )}

            {!busy && !editing && !md && structBusy && <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-5 text-center text-[13px] text-slate-500">Breaking the summary into items…</div>}

            {!busy && !editing && !md && !structBusy && !items.length && (
              hasSummary
                ? <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-slate-700">{summary}</p>
                : <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 py-8 text-center text-[13px] text-slate-500">No summary yet — use “Generate Summary” under Corrections.</div>
            )}

            {!busy && !editing && !md && !structBusy && items.length > 0 && (
              <div className="space-y-2 text-[13px]">
                {items.map((it, i) => {
                  const open = isOpen('i' + i)
                  return (
                    <div key={i} data-os-item={i + 1}>
                      <button type="button" onClick={() => toggle('i' + i)} aria-expanded={open} className="flex w-full items-center justify-between gap-2 rounded-md bg-brand-50 px-2.5 py-1 text-left">
                        <span className="text-[16px] font-extrabold text-slate-900">Item {i + 1}: {it.name || 'Item'}{it.style ? ` · ${it.style}` : ''}</span>
                        <Chevron open={open} />
                      </button>
                      {open && it.colors.map((c, j) => (
                        <div key={j} className={'grid grid-cols-[repeat(auto-fit,minmax(230px,1fr))] gap-x-6 gap-y-0.5 px-4 py-1.5 ' + (j ? 'border-t border-slate-200' : '')}>
                          <div>
                            {c.kind === 'apparel' ? (<>
                              <div className="font-bold text-slate-900">{j + 1} — Color: {c.color || TBD}</div>
                              <L k="Size & Qty" v={c.sizeText || TBD} />
                              {c.front && <L k="Front Print" v={c.front} />}
                              {c.other && <L k="Print" v={c.other} />}
                            </>) : <div className="font-bold text-slate-900">{j + 1} — {c.label}</div>}
                          </div>
                          <div className="self-end">
                            {c.back && <L k="Back Print" v={c.back} />}
                            <div className="flex flex-wrap gap-x-5">
                              <L k="Unit Price" v={c.price} /><L k="Qty" v={c.qty || TBD} /><L k="Amount" v={c.amountText} />
                            </div>
                          </div>
                        </div>
                      ))}
                      <div className="mt-0.5 grid grid-cols-1 gap-x-6 rounded-md bg-brand-50 px-3 py-1 text-[14px] font-extrabold text-slate-900 sm:grid-cols-2">
                        <span>Item {i + 1} Total Qty: {it.qty}</span><span>Item {i + 1} Amount: {it.amountText}</span>
                      </div>
                    </div>
                  )
                })}

                {/* Totals bar */}
                <div data-os-totals className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-[14px] font-extrabold text-slate-900">
                  <span>Total Qty: {sum.totalQty}</span>
                  <span className="hidden h-5 w-px bg-slate-400 sm:block" />
                  <span>Total Amount: {sum.goodsText}</span>
                  <span className="hidden h-5 w-px bg-slate-400 sm:block" />
                  <span>Shipping Cost: {sum.shipText}</span>
                  {sum.rush > 0 && <span className="text-[13px] font-bold text-slate-600">Rush: {money(sum.rush)}</span>}
                  {sum.pack > 0 && <span className="text-[13px] font-bold text-slate-600">Packaging: {money(sum.pack)}</span>}
                  {sum.disc > 0 && <span className="text-[13px] font-bold text-slate-600">Discount: −{money(sum.disc)}</span>}
                  <span className="rounded-md border border-brand-200 bg-brand-100 px-3 py-1 text-[15px] text-brand-700 sm:ml-auto">Amount Including Shipping: {sum.grandText}</span>
                </div>

                {/* Shipping address */}
                <div>
                  <button type="button" onClick={() => toggle('ship')} aria-expanded={isOpen('ship')} className="flex w-full items-center justify-between gap-2 rounded-md bg-brand-50 px-2.5 py-1 text-left">
                    <span className="text-[16px] font-extrabold text-slate-900">Shipping Address</span>
                    <Chevron open={isOpen('ship')} />
                  </button>
                  {isOpen('ship') && (
                    <div data-os-address className="px-2.5 py-1 text-slate-700">
                      {[addr.name,
                        addr.street || <b key="sp" className="italic text-slate-900">{STREET_PENDING}</b>,
                        addr.cityLine, addr.country].filter(Boolean).map((p, k) => <span key={k}>{k > 0 && ' · '}{p}</span>)}
                    </div>
                  )}
                </div>

                <p data-os-closing className="px-2.5 text-[12.5px] text-slate-700">{end}</p>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Missing Fields */}
      <Section id="missing" open={isOpen('missing')} onToggle={() => toggle('missing')} title="Missing Fields"
        extra={missing.length
          ? <span data-os-missing-count className="rounded-full border border-brand-200 bg-brand-50 px-2 py-0.5 text-[12px] font-bold text-brand-700">{missing.length} pending</span>
          : <span data-os-missing-count className="rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[12px] font-bold text-emerald-700">All set</span>}>
        {missing.length
          ? (
            <ul className="space-y-0.5 text-[13px] text-slate-700">
              {missing.map((m, i) => (
                <li key={i} data-os-missing>{m.group} · {m.label}{m.hint ? <> · <span className="text-slate-600">{m.hint}</span></> : null}</li>
              ))}
            </ul>
          )
          : <p className="text-[13px] text-emerald-700">All set — nothing missing for this order.</p>}
        {onOpenClassic && hasSummary && (
          <button type="button" onClick={onOpenClassic} className="mt-1 text-[11.5px] font-semibold text-brand-600 hover:underline">Edit order details →</button>
        )}
      </Section>

      {/* Corrections */}
      <Section id="corrections" open={isOpen('corr')} onToggle={() => toggle('corr')} title="Corrections">
        <div className="flex flex-wrap items-start gap-3">
          <textarea value={corrections} onChange={(e) => onCorrectionsChange?.(e.target.value)} rows={2}
            placeholder="Write corrections to the order summary…"
            className="min-w-[200px] flex-1 resize-y rounded-lg border border-slate-300 bg-white px-3 py-2 text-[13px] outline-none focus:border-brand-500" />
          <button type="button" onClick={onGenerate} disabled={busy || !canGenerate}
            title={hasSummary ? `Regenerates the summary with your corrections${approved ? ' — approval goes back to Pending' : ''}` : 'Generates the order summary from the chat'}
            className={btnOutline + ' mt-1'}>
            {busy ? 'Generating…' : hasSummary ? 'Generate Revision' : 'Generate Summary'}
          </button>
        </div>
      </Section>

      {/* Approval & Sent Status */}
      <Section id="status" open={isOpen('status')} onToggle={() => toggle('status')} title="Approval & Sent Status">
        <div className="grid grid-cols-1 gap-y-2 text-[13px] sm:grid-cols-2">
          <span className="flex flex-wrap items-center gap-2" data-os-approval>
            <span className="text-slate-700">Customer Approval:</span> {approvalPill}
            {approved && status?.approved_by && <span className="text-[11.5px] text-slate-500">by {status.approved_by}{status.approved_at ? ` · ${when(status.approved_at)}` : ''}</span>}
          </span>
          <span className="flex flex-wrap items-center gap-2 sm:border-l sm:border-slate-300 sm:pl-4" data-os-sent>
            <span className="text-slate-700">Sent:</span>
            {sent
              ? <><b className="text-emerald-700">Sent</b><span className="text-[11.5px] text-slate-500">{when(status.sent_at)}{status.sent_by ? ` · by ${status.sent_by}` : ''}</span></>
              : <><b className="text-slate-900">Not sent</b>{status?.last_sent_at && <span className="text-[11.5px] text-slate-500">(an earlier version went {when(status.last_sent_at)})</span>}</>}
          </span>
        </div>
      </Section>

      {/* Order Actions */}
      <Section id="actions" open={isOpen('actions')} onToggle={() => toggle('actions')} title="Order Actions">
        {confirm != null && (
          <div data-os-confirm ref={(el) => { if (el && !el.dataset.seen) { el.dataset.seen = '1'; el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) } }} className="mb-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5">
            <div className="mb-1 text-[13px] font-bold text-slate-900">Send this order summary to {customerName || 'the customer'}?</div>
            {hasSummary && missing.length > 0 && (
              <p data-os-confirm-warning className="mb-1 text-[12px] font-semibold text-amber-800">
                ⚠ {missing.length} field{missing.length > 1 ? 's are' : ' is'} still missing — the customer will see “Pending” / “TBD” for {missing.length > 1 ? 'them' : 'it'}.
              </p>
            )}
            {parts > 1 && <p data-os-confirm-parts className="mb-1 text-[12px] text-slate-600">{channelLabel} takes about {sendLimit} characters per message — this goes as {parts} messages.</p>}
            <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded-md border border-slate-200 bg-white p-2 font-sans text-[12px] leading-snug text-slate-700 nice-scroll">{confirm}</pre>
            {sendNote && <p data-os-send-note className="mt-1.5 text-[12px] font-semibold text-rose-700">{sendNote}</p>}
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" onClick={doSend} disabled={sending} className={btn + ' bg-brand-600 text-white hover:bg-brand-700'}>{sending ? 'Sending…' : sendNote ? 'Send the rest' : 'Yes, send it'}</button>
              <button type="button" onClick={() => { setConfirm(null); setSendNote('') }} disabled={sending} className={btn + ' border border-slate-300 bg-white text-slate-600 hover:bg-slate-50'}>Cancel</button>
            </div>
          </div>
        )}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-2">
          <button type="button" onClick={openConfirm} disabled={sending || !hasSummary || busy || structBusy || editing}
            title={hasSummary ? 'Preview and send the order summary into this chat' : 'Generate a summary first'} className={btnOutline}>
            <Ico d={<><path d="M22 2L11 13" /><path d="M22 2l-7 20-4-9-9-4z" /></>} />{sending ? 'Sending…' : 'Send to Customer'}
          </button>
          {approved ? (
            <button type="button" onClick={() => onApprove?.(false)} disabled={statusBusy}
              title="Undo — put the approval back to Pending" className={btn + ' border-2 border-emerald-600 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'}>
              <Ico d={<path d="M3 12a9 9 0 109-9M3 4v5h5" />} />Undo Approval
            </button>
          ) : (
            <button type="button" onClick={() => onApprove?.(true)} disabled={statusBusy || !known}
              title={known ? 'The customer approved this summary' : 'Generate a summary first'} className={btn + ' bg-amber-600 text-white hover:bg-amber-700'}>
              <Ico d={<path d="M20 6L9 17l-5-5" />} />Mark Approved
            </button>
          )}
          <button type="button" onClick={onCreateQuotation} disabled={converting} title={struct ? 'Fill the Quote form from this summary and open it' : 'Open the Quote form'} className={btnOutline}>
            <Ico d={<><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" /><path d="M14 2v6h6M8 13h8M8 17h8" /></>} />{converting ? 'Converting…' : 'Create Quotation'}
          </button>
          <button type="button" onClick={onPaymentLink} title="Open the Payment Link tab" className={btn + ' bg-brand-600 text-white hover:bg-brand-700'}>
            <Ico d={<><path d="M10 13a5 5 0 007.5.5l3-3a5 5 0 00-7-7l-1.7 1.7" /><path d="M14 11a5 5 0 00-7.5-.5l-3 3a5 5 0 007 7l1.7-1.7" /></>} />Create Payment Link
          </button>
          <button type="button" onClick={onInvoice} title="Open the Invoice tab" className={btnOutline}>
            <Ico d={<><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" /><path d="M14 2v6h6M8 13h8M8 17h5" /></>} />Create Invoice
          </button>
        </div>
      </Section>
    </div>
  )
}
