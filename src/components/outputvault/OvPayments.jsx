// Output Vault → Payments tab (owner ka mockup 83, 21 Nov 2026).
//
// CONTRACT — <OvPayments customer conversationId range rows onReload />
//   range           { from:'YYYY-MM-DD', to:'YYYY-MM-DD' } (shell ka din) — ya 'today' | 'yesterday' | 'all'.
//                   { from:null, to:null } / 'all' = koi tareekh nahi. Default: aaj.
//   rows?           Array → yahi rows dikhao (fetch nahi). Na ho → khud laata hai:
//                   GET /api/output-vault?tab=payments&from&to&tz[&customer=<conversationId>]
//   conversationId? sirf is chat ki rows (server ko &customer= bhi jata hai, browser bhi chhaanta hai)
//   customer?       naam — conversationId na ho to naam se chhaanta hai (case-insensitive)
//   onReload?()     raseed chali jane ke baad bulaya jata hai (shell apni ginti taza kare)
// Component apni search / Status filter, chaar cards, table aur daayein preview + details khud banata hai.
// Tabs aur Today/Yesterday/Custom shell ke paas hain.
//
// Chalta hai: row → GET /api/output-vault/payment/:id (server/ov-docs.js) se tafseel;
//   "Send Now" → raseed ka TEXT dikhata hai, "Send" dabane par hi POST /api/meta/send (chat composer wala rasta).
//   "Sent" = is chat me is payment number wala outgoing message mila (GET /api/output-vault/sent-marks).
// Timer (21 Nov 2026): "Edit Timer" raseed ko kisi waqt par schedule karta hai, "Auto-send" har nayi
//   payment ki raseed khud bhej deta hai (delay ke saath). Dono server par chalte hain — server/ov-receipts.js
//   (GET/PUT/DELETE /api/output-vault/receipts/schedule, GET/PUT /api/output-vault/receipts/auto).
//   Stripe link se aayi payment bhi ab usi chat se judti hai jis me pay link bheja gaya tha.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../../lib/api.js'
import { useToast } from '../ToastContext.jsx'

export const OFF_TIP = 'Coming soon'
const pad = (n) => String(n).padStart(2, '0')
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const money = (n, cur = 'USD') => { const v = Number(n) || 0; return cur && cur !== 'USD' ? `${cur} ${v.toFixed(2)}` : `$${v.toFixed(2)}` }
export const when = (iso) => (iso ? new Date(iso).toLocaleString('en-US', { day: '2-digit', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—')
export const day = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—')
export function ago(iso) {
  if (!iso) return '—'
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000))
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h}h ${m % 60}m ago` : `${Math.floor(h / 24)}d ago`
}
export const when2 = (iso) => (iso ? <div className="whitespace-nowrap leading-tight">{day(iso)}<br /><span className="text-slate-500">{new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</span></div> : '—')
export const initials = (s) => String(s || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase()

export function rangeDates(range) {
  // "All" (shell): { from: null, to: null } ya 'all' → koi tareekh nahi (server LIMIT tak sab).
  if (range === 'all' || (range && typeof range === 'object' && !range.from && !range.to)) return { from: null, to: null }
  if (range && typeof range === 'object') return { from: range.from || range.to, to: range.to || range.from }
  const y = new Date(Date.now() - 86400e3)
  if (range === 'yesterday') return { from: ymd(y), to: ymd(y) }
  return { from: ymd(new Date()), to: ymd(new Date()) }
}

/**
 * Rows for one tab + "sent in chat" marks. Shared by Payments and Documents.
 * refOf(row) → the number a sent message would mention (payment no. / document no.).
 */
export function useOvRows(tab, { range, rows: given, customer, conversationId, refOf, bump }) {
  const dates = rangeDates(range)
  const [state, setState] = useState({ rows: [], loading: true, error: '' })
  const [marks, setMarks] = useState({})
  useEffect(() => {
    if (Array.isArray(given)) { setState({ rows: given, loading: false, error: '' }); return }
    let on = true
    setState((s) => ({ ...s, loading: true, error: '' }))
    const qs = new URLSearchParams({ tab, tz: String(new Date().getTimezoneOffset()) })
    if (dates.from) qs.set('from', dates.from)
    if (dates.to) qs.set('to', dates.to)
    if (conversationId) qs.set('customer', conversationId)
    api.get(`/api/output-vault?${qs}`)
      .then((r) => { if (on) setState({ rows: Array.isArray(r?.rows) ? r.rows : [], loading: false, error: '' }) })
      .catch((e) => { if (on) setState({ rows: [], loading: false, error: e?.message || 'Could not load' }) })
    return () => { on = false }
  }, [tab, given, dates.from, dates.to, conversationId, bump])

  const rows = useMemo(() => state.rows.filter((r) => {
    if (conversationId) return String(r.conversation_id || '') === String(conversationId)
    const cname = typeof customer === 'object' ? customer?.name : customer
    if (cname) return String(r.customer || '').trim().toLowerCase() === String(cname).trim().toLowerCase()
    return true
  }), [state.rows, conversationId, customer])

  const sig = rows.map((r) => `${r.conversation_id || ''}|${refOf(r) || ''}`).join(',')
  useEffect(() => {
    const pairs = rows.filter((r) => r.conversation_id && refOf(r)).map((r) => [String(r.conversation_id), String(refOf(r))])
    if (!pairs.length) { setMarks({}); return }
    let on = true
    const chunks = []
    for (let i = 0; i < pairs.length; i += 120) chunks.push(pairs.slice(i, i + 120))
    Promise.all(chunks.map((ch) => {
      const qs = new URLSearchParams()
      for (const [c, r] of ch) { qs.append('c', c); qs.append('r', r) }
      return api.get(`/api/output-vault/sent-marks?${qs}`).then((x) => x?.marks || {}).catch(() => ({}))
    })).then((all) => { if (on) setMarks(Object.assign({}, ...all)) })
    return () => { on = false }
  }, [sig, bump])   // eslint-disable-line react-hooks/exhaustive-deps

  const markOf = (r) => (r.conversation_id && refOf(r) ? marks[`${r.conversation_id}|${refOf(r)}`] || null : null)
  return { ...state, rows, all: state.rows, markOf }
}

/* ── small shared pieces ─────────────────────────────────────────────────── */
export const ic = (d, s = 18) => <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
export const ICONS = {
  rts: ic(<path d="m22 2-7 20-4-9-9-4z" />, 20),
  sched: ic(<><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>, 20),
  sent: ic(<><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></>, 20),
  none: ic(<><circle cx="12" cy="12" r="10" /><path d="m5 5 14 14" /></>, 20),
  send: ic(<path d="m22 2-7 20-4-9-9-4zM22 2 11 13" />, 17),
  clock: ic(<><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></>, 17),
  search: ic(<><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></>, 16),
  dots: ic(<><circle cx="12" cy="5" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="12" cy="19" r="1" /></>, 16),
}

/* ── mockup pass (26 Nov 2026): shared by all four tabs ──────────────────── */
// Ek hi shakal ke status pills — RTS / Scheduled / Sent / Not Required / No chat linked.
const PILL_ICON = {
  rts: <path d="m22 2-7 20-4-9-9-4zM22 2 11 13" />,
  scheduled: <><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>,
  sent: <><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></>,
  not_required: <><circle cx="12" cy="12" r="10" /><path d="m5 5 14 14" /></>,
  no_chat: <><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /><path d="m3 3 18 18" /></>,
}
export const PILL = {
  rts: ['RTS', 'bg-emerald-50 text-emerald-700 ring-emerald-200'],
  scheduled: ['Scheduled', 'bg-orange-50 text-orange-700 ring-orange-200'],
  sent: ['Sent', 'bg-sky-50 text-sky-700 ring-sky-200'],
  not_required: ['Not Required', 'bg-violet-50 text-violet-700 ring-violet-200'],
  no_chat: ['No chat linked', 'bg-slate-100 text-slate-500 ring-slate-200'],
}
export function OvPill({ k, title }) {
  const p = PILL[k]
  if (!p) return <span className="text-slate-400" title={title}>—</span>
  return <span title={title} className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-[12px] font-semibold ring-1 ring-inset ${p[1]}`}>{ic(PILL_ICON[k], 13)}{p[0]}</span>
}
export const Soon = () => <span title={OFF_TIP} className="cursor-help text-slate-300">—</span>

// HH:MM:SS jo har second ghatta hai — sirf yahi chhota hissa har second dobara banta hai, poori table nahi.
const hms = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` }
export function Countdown({ to, className = '' }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  const ms = Date.parse(to) - now
  if (!Number.isFinite(ms)) return <span className="text-slate-400">—</span>
  return <span title={`Sends ${when(to)}`} className={`whitespace-nowrap font-mono font-semibold tabular-nums ${className}`}>{ms <= 0 ? 'Due now' : hms(ms)}</span>
}

// Payment method ka chhota nishan (brand logo nahi), warna sirf naam.
export function MethodIcon({ method }) {
  const m = String(method || '').toLowerCase()
  const badge = (bg, t) => <span aria-hidden="true" className={`grid h-5 w-5 shrink-0 place-items-center rounded text-[11px] font-black text-white ${bg}`}>{t}</span>
  const icon = /zelle/.test(m) ? badge('bg-violet-600', 'Z')
    : /pay\s*pal/.test(m) ? badge('bg-blue-900', 'P')
    : /cash\s*app/.test(m) ? badge('bg-emerald-500', '$')
    : /stripe/.test(m) ? badge('bg-indigo-500', 'S')
    : /venmo/.test(m) ? badge('bg-sky-500', 'V')
    : /card|visa|master|amex|credit|debit|apple|google/.test(m) ? <span aria-hidden="true" className="shrink-0 text-slate-600">{ic(<><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20" /></>, 18)}</span>
    : /cash|check|cheque|bank|wire|ach/.test(m) ? <span aria-hidden="true" className="shrink-0 text-slate-600">{ic(<><rect x="2" y="6" width="20" height="12" rx="2" /><circle cx="12" cy="12" r="2.5" /></>, 18)}</span>
    : null
  if (!method) return <span className="text-slate-400">—</span>
  return <span className="inline-flex items-center gap-1.5 whitespace-nowrap">{icon}{method}</span>
}

// Search + Ctrl+K (sirf khula tab mount hota hai, is liye ek hi sunne wala).
export function useCtrlK(ref) {
  useEffect(() => {
    const f = (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && String(e.key).toLowerCase() === 'k') { e.preventDefault(); ref.current?.focus(); ref.current?.select?.() }
    }
    window.addEventListener('keydown', f)
    return () => window.removeEventListener('keydown', f)
  }, [ref])
}
export function SearchBox({ value, onChange, placeholder, label }) {
  const ref = useRef(null)
  useCtrlK(ref)
  return (
    <label className="flex min-w-[200px] flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-slate-400 focus-within:border-brand-300">
      {ICONS.search}
      <input ref={ref} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={label} aria-keyshortcuts="Control+K"
        className="w-full min-w-0 bg-transparent text-[13.5px] text-slate-800 outline-none placeholder:text-slate-400" />
      <kbd className="hidden shrink-0 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-500 sm:inline">Ctrl+K</kbd>
    </label>
  )
}

// Checkbox column + select-all. ids = jo rows abhi dikh rahi hain; chhupi/ghaib rows khud nikal jati hain.
export function useRowSelection(ids) {
  const [sel, setSel] = useState(() => new Set())
  const key = ids.join('\u0001')
  useEffect(() => {
    setSel((s) => { if (!s.size) return s; const keep = new Set(ids); const n = new Set([...s].filter((x) => keep.has(x))); return n.size === s.size ? s : n })
  }, [key])   // eslint-disable-line react-hooks/exhaustive-deps
  const count = ids.reduce((n, id) => n + (sel.has(id) ? 1 : 0), 0)
  const all = ids.length > 0 && count === ids.length
  return {
    has: (id) => sel.has(id), count, all, some: count > 0 && !all,
    toggle: (id) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n }),
    toggleAll: () => setSel(all ? new Set() : new Set(ids)),
    clear: () => setSel(new Set()),
  }
}
export function SelectAllBox({ s }) {
  const ref = useRef(null)
  useEffect(() => { if (ref.current) ref.current.indeterminate = s.some }, [s.some])
  return <input ref={ref} type="checkbox" checked={s.all} onChange={s.toggleAll} aria-label="Select all rows" className="h-4 w-4 accent-brand-600" />
}
export function RowBox({ s, id, label }) {
  return <input type="checkbox" checked={s.has(id)} onChange={() => s.toggle(id)} onClick={(e) => e.stopPropagation()} aria-label={label} className="h-4 w-4 accent-brand-600" />
}
// onSend na ho (Documents) to sirf ginti + Clear.
export function BulkBar({ s, sendable = 0, onSend, busy, sendTip }) {
  if (!s.count) return null
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 rounded-xl border border-brand-200 bg-brand-50 px-3 py-2 text-[13px]">
      <b className="text-slate-800">{s.count} selected</b>
      {onSend && <span className="text-slate-500">· {sendable} can be sent</span>}
      <span className="ml-auto flex gap-2">
        <button type="button" onClick={s.clear} className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50">Clear</button>
        {onSend && (
          <button type="button" disabled={!sendable || busy} title={sendTip} onClick={onSend}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:bg-slate-300">
            {ICONS.send}{busy ? 'Sending…' : `Send ${sendable}`}
          </button>
        )}
      </span>
    </div>
  )
}
// Ek ek kar ke wahi single-send — beech me koi fail ho to baaki chalte rehte hain.
// one() 'skipped' lauta sakta hai (bhejne se pehle dobara jaancha aur ab nahi bhejna) — wo na ok na fail.
export async function runBulk(items, one, onStep) {
  let ok = 0, skipped = 0
  const failed = []
  for (const it of items) {
    try { if ((await one(it)) === 'skipped') skipped++; else ok++ } catch (e) { failed.push(e?.message || 'failed') }
    onStep?.(ok + skipped + failed.length)
  }
  return { ok, skipped, failed }
}
export function BulkConfirm({ title, items, describe, skipped = 0, busy, step = 0, onCancel, onConfirm }) {
  return (
    <Modal title={title} busy={busy} onClose={onCancel}
      footer={<>
        <button type="button" disabled={busy} onClick={onCancel} className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-[13.5px] font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
        <button type="button" disabled={busy || !items.length} onClick={onConfirm} className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-[13.5px] font-semibold text-white hover:bg-brand-700 disabled:opacity-60">
          {ICONS.send}{busy ? `Sending ${step}/${items.length}…` : `Send ${items.length}`}
        </button>
      </>}>
      <p className="mb-2 text-[13px] text-slate-600">Each one goes out exactly as its own Send Now would, one after another.
        {skipped > 0 && <> {skipped} selected {skipped === 1 ? 'row is' : 'rows are'} skipped (already sent, no chat linked, or nothing to send).</>}</p>
      <ul className="max-h-64 space-y-1 overflow-y-auto text-[13px] text-slate-800">
        {items.map((it, i) => <li key={i} className="rounded-lg bg-slate-50 px-2.5 py-1.5">{describe(it)}</li>)}
      </ul>
    </Modal>
  )
}

export function StatCard({ label, value, tone, icon, off, hint }) {
  return (
    <div title={off ? OFF_TIP : hint} className={`flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3.5 shadow-sm ${off ? 'opacity-60' : ''}`}>
      <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-full ${tone}`}>{icon}</span>
      <div className="min-w-0"><div className="text-[13.5px] font-semibold leading-tight text-slate-700">{label}</div><div className="text-[22px] font-bold leading-tight tabular-nums text-slate-900">{value}</div></div>
    </div>
  )
}

const TONE = (s) => {
  const k = String(s || '').toLowerCase()
  if (k === 'sent') return 'bg-sky-50 text-sky-700 ring-sky-200'
  if (/(complete|paid|succeed|received|approved|confirm|deliver)/.test(k)) return 'bg-emerald-50 text-emerald-700 ring-emerald-200'
  if (/(pending|partial|process|due)/.test(k)) return 'bg-amber-50 text-amber-700 ring-amber-200'
  if (/(fail|cancel|refund|void|reject|overdue)/.test(k)) return 'bg-rose-50 text-rose-700 ring-rose-200'
  return 'bg-slate-100 text-slate-600 ring-slate-200'
}
export function StatusPill({ status, sent }) {
  if (sent) return <span title={`Shared in the chat ${when(sent.at)}${sent.agent ? ` by ${sent.agent}` : ''}`} className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-[12px] font-semibold ring-1 ring-inset ${TONE('sent')}`}>{ic(<><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></>, 13)}Sent</span>
  if (!status) return <span className="text-slate-400">—</span>
  return <span title="Status in Printshop" className={`inline-block whitespace-nowrap rounded-lg px-2 py-1 text-[12px] font-semibold capitalize ring-1 ring-inset ${TONE(status)}`}>{status}</span>
}

export function Detail({ title, rows }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <h3 className="mb-2 border-b border-slate-100 pb-2 text-[15px] font-bold text-slate-900">{title}</h3>
      <dl className="space-y-1.5">
        {rows.filter(Boolean).map(([k, v]) => (
          <div key={k} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] gap-3 text-[13px]"><dt className="text-brand-700">{k}</dt><dd className="break-words font-medium text-slate-800">{v == null || v === '' ? '—' : v}</dd></div>
        ))}
      </dl>
    </section>
  )
}

// /decoinks-logo.png 500x500 hai, likhawat beech ki patti (y 180–314) me — usi patti ko kaat kar dikhao,
// warna 32px oonchi tasveer me naam sirf ~8px ka reh jata tha.
export function Logo({ width = 176 }) {
  const [bad, setBad] = useState(false)
  if (bad) return <div className="text-[26px] font-extrabold tracking-tight text-slate-900" style={{ fontFamily: 'Georgia, serif' }}>decoinks</div>
  const k = width / 433   // likhawat ki chaurai 433px
  return (
    <div className="mx-auto overflow-hidden" style={{ width, height: Math.round(140 * k) }} data-testid="ov-logo">
      <img src="/decoinks-logo.png" alt="decoinks" onError={() => setBad(true)}
        style={{ width: Math.round(500 * k), height: Math.round(500 * k), maxWidth: 'none', marginLeft: -Math.round(33 * k), marginTop: -Math.round(177 * k) }} />
    </div>
  )
}

// Raseed ki zig-zag neeche wali kinaari (mockup jaisi).
export const zigzag = { WebkitMaskImage: 'linear-gradient(-45deg, transparent 9px, #000 0), linear-gradient(45deg, transparent 9px, #000 0)', WebkitMaskPosition: 'bottom', WebkitMaskSize: '18px 100%', WebkitMaskRepeat: 'repeat-x', paddingBottom: 18 }

// onTimer na ho (Documents) to Edit Timer band rehta hai.
export function ActionBar({ canSend, sendTip, onSend, busy, onTimer, timerTip }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <button type="button" disabled={!onTimer || !canSend || busy} title={onTimer ? timerTip : OFF_TIP} onClick={onTimer}
        className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-3 text-[14px] font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-400 disabled:hover:bg-white">{ICONS.clock}Edit Timer</button>
      <button type="button" disabled={!canSend || busy} title={sendTip} onClick={onSend}
        className="inline-flex items-center justify-center gap-2 rounded-xl bg-brand-600 px-3 py-3 text-[14px] font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400">{ICONS.send}{busy ? 'Sending…' : 'Send Now'}</button>
    </div>
  )
}

// Daayein tafseel ka panel — sirf tab dikhta hai jab koi row chuni ho (table poori chaurai le).
// Body apna scroll rakhti hai aur footer (Edit Timer / Send Now) us ke NEECHE alag qatar me hai,
// is liye footer kabhi aakhri card ko nahi dhakta; body ke neeche footer jitni jagah (pb) bhi chhodi hai.
export const PANEL_W = 340
// `drawer` (Shipments, 4 Dec 2026): slides over the page from the right instead of squeezing the table.
export function SidePanel({ label, title, onClose, footer, children, drawer = false }) {
  return (
    <aside aria-label={label} data-testid="ov-side-panel"
      className={drawer
        ? 'fixed inset-y-0 right-0 z-40 flex w-[min(420px,100vw)] flex-col border-l border-slate-200 bg-slate-50 shadow-[-18px_0_40px_rgba(15,29,54,0.18)]'
        : 'flex w-full shrink-0 flex-col self-start rounded-2xl border border-slate-200 bg-slate-50 shadow-sm xl:sticky xl:top-0 xl:w-[340px]'}
      style={drawer ? undefined : { maxHeight: 'max(440px, calc(100vh - 290px))' }}>
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2">
        <h3 className="min-w-0 truncate text-[14.5px] font-bold text-slate-900">{title}</h3>
        <button type="button" onClick={onClose} aria-label="Close details" title="Close" className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-500 hover:bg-slate-200/70">✕</button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 pb-6" data-testid="ov-side-body">{children}</div>
      {footer && <div className="shrink-0 border-t border-slate-200 bg-slate-50 p-3" data-testid="ov-side-footer">{footer}</div>}
    </aside>
  )
}
// Status + Actions hamesha daayein chipke rahein (table kitni bhi chaudi ho).
export const ACT_W = 56
// khula menu neeche wali rows ke chipke cells ke upar rahe
export const stickyAct = (bg) => `sticky right-0 z-[2] focus-within:z-[5] has-[[role=menu]]:z-[5] ${bg}`
export const stickyStatus = (bg) => `sticky z-[2] ${bg} shadow-[-10px_0_10px_-10px_rgba(15,23,42,0.25)]`
export const stickyStatusStyle = { right: ACT_W }
export const actStyle = { width: ACT_W, minWidth: ACT_W, maxWidth: ACT_W }
export const rowBg = (on) => (on ? 'bg-brand-50' : 'bg-white group-hover:bg-slate-50')

export function RowMenu({ row, onPick, onSend, sendLabel, onTimer }) {
  const [open, setOpen] = useState(false)
  const nav = useNavigate()
  useEffect(() => { if (!open) return; const close = () => setOpen(false); window.addEventListener('click', close); return () => window.removeEventListener('click', close) }, [open])
  return (
    <div className="relative" onClick={(e) => e.stopPropagation()}>
      <button type="button" aria-label={`More for ${row.customer || 'row'}`} onClick={() => { onPick(); setOpen((o) => !o) }} className="grid h-8 w-8 place-items-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50">{ICONS.dots}</button>
      {open && (
        <div className="absolute right-0 top-9 z-30 w-44 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 text-left text-[13px] shadow-lg">
          <button type="button" disabled={!row.conversation_id} onClick={() => { setOpen(false); nav(`/dashboard?conv=${encodeURIComponent(row.conversation_id)}`) }} className="block w-full px-3 py-2 text-left hover:bg-slate-50 disabled:text-slate-300">Open chat</button>
          <button type="button" disabled={!row.conversation_id} onClick={() => { setOpen(false); onSend() }} className="block w-full px-3 py-2 text-left hover:bg-slate-50 disabled:text-slate-300">{sendLabel}</button>
          {onTimer && <button type="button" disabled={!row.conversation_id} onClick={() => { setOpen(false); onTimer() }} className="block w-full px-3 py-2 text-left hover:bg-slate-50 disabled:text-slate-300">Edit timer…</button>}
        </div>
      )}
    </div>
  )
}

export function Modal({ title, onClose, busy, children, footer, wide }) {
  useEffect(() => { const k = (e) => { if (e.key === 'Escape' && !busy) onClose() }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k) }, [busy, onClose])
  return (
    <div className="fixed inset-0 z-[70] grid place-items-center bg-slate-900/50 p-3" onClick={() => !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className={`flex max-h-[92vh] w-full ${wide ? 'max-w-4xl' : 'max-w-lg'} flex-col overflow-hidden rounded-2xl bg-white shadow-2xl`}>
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-5 py-3">
          <h3 className="text-[16px] font-bold text-slate-900">{title}</h3>
          <button type="button" disabled={busy} onClick={onClose} aria-label="Close" className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100">✕</button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-5 py-4">{children}</div>
        <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">{footer}</div>
      </div>
    </div>
  )
}

/* ── the receipt text ────────────────────────────────────────────────────── */
export function receiptText(p) {
  const first = String(p.customer || p.received_from || '').trim().split(/\s+/)[0]
  return [
    `Hi ${first || 'there'}, thank you for your payment!`,
    '',
    `Receipt: ${p.payment_no || '—'}`,
    `Amount paid: ${money(p.amount, p.currency)}`,
    p.method ? `Method: ${p.method}` : null,
    p.invoice_no ? `Invoice: ${p.invoice_no}` : null,
    p.event_at || p.paid_at ? `Date: ${day(p.paid_at || p.event_at)}` : null,
    '',
    'Decoinks',
  ].filter((l) => l !== null).join('\n')
}

/* ── timer helpers ───────────────────────────────────────────────────────── */
// <input type="datetime-local"> wants local "YYYY-MM-DDTHH:mm".
const localInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
function untilText(iso) {
  const m = Math.round((Date.parse(iso) - Date.now()) / 60000)
  if (m <= 0) return 'due now'
  if (m < 60) return `in ${m}m`
  const h = Math.floor(m / 60)
  return h < 24 ? `in ${h}h ${m % 60}m` : `in ${Math.floor(h / 24)}d ${h % 24}h`
}
const modeOf = (s, sent) => (s?.mode === 'auto' && s.status !== 'cancelled' ? 'Auto' : s?.mode === 'scheduled' && s.status !== 'cancelled' ? 'Scheduled' : sent ? 'Manual' : '')
// Auto Setting: timer wali raseed (Edit Timer ya Auto-send) = Timer; haath se foran bheji = Instant.
const autoSettingOf = (s, sent) => (s && s.status !== 'cancelled' ? 'Timer' : sent ? 'Instant' : '')
// Timer (HH:MM:SS) — send_at tak har second ulti ginti.
function TimerCell({ s }) {
  if (!s || s.status === 'cancelled') return <span className="text-slate-400">—</span>
  if (s.status === 'pending') return <span title={`${untilText(s.send_at)} · ${when(s.send_at)}${s.by_name ? ` as ${s.by_name}` : ''}`} className="inline-flex rounded-lg bg-orange-50 px-2 py-1 text-[12px] text-orange-700 ring-1 ring-inset ring-orange-200"><Countdown to={s.send_at} /></span>
  if (s.status === 'sending') return <span className="whitespace-nowrap text-[12px] font-semibold text-orange-700">Sending…</span>
  if (s.status === 'failed') return <span title={s.error || ''} className="whitespace-nowrap rounded-lg bg-rose-50 px-2 py-1 text-[12px] font-semibold text-rose-700 ring-1 ring-inset ring-rose-200">Failed</span>
  return <span title={`Sent ${when(s.sent_at)}${s.error ? ` · ${s.error}` : ''}`} className="text-slate-400">—</span>
}
const timerLine = (s) => (!s || s.status === 'cancelled' ? 'No timer' : s.status === 'pending' ? `${s.mode === 'auto' ? 'Auto' : 'Scheduled'} · ${when(s.send_at)}${s.by_name ? ` · as ${s.by_name}` : ''}`
  : s.status === 'failed' ? `Failed — ${s.error || 'unknown error'}` : s.status === 'sending' ? 'Sending…' : `${s.mode === 'auto' ? 'Auto' : 'Scheduled'} · sent ${when(s.sent_at)}`)

/* ── the tab ─────────────────────────────────────────────────────────────── */
export default function OvPayments({ customer, conversationId, range, rows: given, onReload, dateBar = null }) {
  const toast = useToast()
  const [bump, setBump] = useState(0)
  const [q, setQ] = useState('')
  const [fStatus, setFStatus] = useState('')
  const [fRec, setFRec] = useState('')   // Printshop ka apna status (completed / pending …)
  const [sel, setSel] = useState(null)
  const [detail, setDetail] = useState({ id: null, data: null, loading: false, error: '' })
  const [confirm, setConfirm] = useState(null)   // { row, text }
  const [busy, setBusy] = useState(false)
  const [fMode, setFMode] = useState('')
  const [timer, setTimer] = useState(null)       // { row, at: 'YYYY-MM-DDTHH:mm', text }
  const [autoBox, setAutoBox] = useState(null)   // { enabled, delay_min }
  const [sched, setSched] = useState({ schedules: {}, auto: null })
  const list = useOvRows('payments', { range, rows: given, customer, conversationId, refOf: (r) => r.payment_no, bump })

  // Timers for the rows on screen; re-read every 30 s so a scheduled send shows as Sent without a reload.
  const idsKey = list.rows.map((r) => r.id).join(',')
  useEffect(() => {
    let on = true
    const load = () => api.get(`/api/output-vault/receipts/schedule?ids=${encodeURIComponent(idsKey)}`)
      .then((d) => { if (on) setSched({ schedules: d?.schedules || {}, auto: d?.auto || null }) }).catch(() => {})
    load()
    const t = setInterval(load, 30e3)
    return () => { on = false; clearInterval(t) }
  }, [idsKey, bump])
  const schedOf = (r) => sched.schedules[String(r.id)] || null

  // Delivery status (mockup ke pills) — Printshop ka apna status tooltip aur panel me.
  const statusOf = (r) => (list.markOf(r) ? 'sent' : schedOf(r)?.status === 'pending' ? 'scheduled' : r.conversation_id ? 'rts' : 'no_chat')
  const rows = list.rows.filter((r) => {
    const hay = `${r.customer || ''} ${r.received_from || ''} ${r.payment_no || ''} ${r.invoice_no || ''} ${r.method || ''}`.toLowerCase()
    if (q && !hay.includes(q.toLowerCase())) return false
    if (fStatus && statusOf(r) !== fStatus) return false
    if (fRec && String(r.pay_status || '').toLowerCase() !== fRec.toLowerCase()) return false
    if (fMode && (fMode === 'None' ? modeOf(schedOf(r), list.markOf(r)) !== '' : modeOf(schedOf(r), list.markOf(r)) !== fMode)) return false
    return true
  })
  useEffect(() => { if (sel != null && !rows.some((r) => r.id === sel)) setSel(null) }, [rows.map((r) => r.id).join(',')])   // eslint-disable-line react-hooks/exhaustive-deps
  const cur = rows.find((r) => r.id === sel) || null
  const pick = useRowSelection(rows.map((r) => String(r.id)))

  useEffect(() => {
    if (!cur) { setDetail({ id: null, data: null, loading: false, error: '' }); return }
    let on = true
    setDetail({ id: cur.id, data: null, loading: true, error: '' })
    api.get(`/api/output-vault/payment/${encodeURIComponent(cur.id)}`)
      .then((d) => { if (on) setDetail({ id: cur.id, data: d, loading: false, error: '' }) })
      .catch((e) => { if (on) setDetail({ id: cur.id, data: null, loading: false, error: e?.message || 'Could not load details' }) })
    return () => { on = false }
  }, [cur?.id, bump])   // eslint-disable-line react-hooks/exhaustive-deps

  const nSched = list.rows.filter((r) => schedOf(r)?.status === 'pending').length
  // Cards wahi ginti jo Status filter dikhata hai (statusOf) — RTS me timer wali (Scheduled) shamil nahi.
  const n = { rts: list.rows.filter((r) => statusOf(r) === 'rts').length, sent: list.rows.filter((r) => statusOf(r) === 'sent').length, nochat: list.rows.filter((r) => statusOf(r) === 'no_chat').length }
  const recStatuses = [...new Set(list.rows.map((r) => r.pay_status).filter(Boolean))].sort()
  const P = detail.id === cur?.id && detail.data?.payment ? { ...cur, ...detail.data.payment, event_at: cur.event_at } : cur
  const link = detail.id === cur?.id ? detail.data?.payment_link : null
  const mark = cur ? list.markOf(cur) : null

  const openSend = (r) => {
    const base = r.id === cur?.id ? P : r
    setSel(r.id)
    setConfirm({ row: r, text: receiptText(base) })
  }
  const inFlight = useRef(false)   // double-click par doosri raseed na jaye
  const doSend = async () => {
    if (!confirm || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    try {
      const ts = Date.now()
      await api.post('/api/meta/send', { conversationId: confirm.row.conversation_id, text: confirm.text, clientTs: ts, clientId: `ov-rct-${confirm.row.payment_no || confirm.row.id}-${ts}` })
      toast?.(`Receipt sent to ${confirm.row.customer || 'the customer'}`, 'success')
      setConfirm(null)
      setBump((b) => b + 1)
      onReload?.()
    } catch (e) {
      toast?.(e?.message || 'The receipt could not be sent', 'error')
    } finally { inFlight.current = false; setBusy(false) }
  }

  // ── Bulk: chuni hui rows par wahi single send (POST /api/meta/send), ek ek kar ke ──
  // Jo pehle se chat me hai, jis par timer laga hai, ya jis ki chat nahi — chhod di jati hain.
  const [bulk, setBulk] = useState(null)   // { items, skipped, step }
  const bulkable = (r) => r.conversation_id && !list.markOf(r) && schedOf(r)?.status !== 'pending'
  const picked = rows.filter((r) => pick.has(String(r.id)))
  const openBulk = () => { const items = picked.filter(bulkable); setBulk({ items, skipped: picked.length - items.length, step: 0 }) }
  const runBulkSend = async () => {
    if (!bulk || inFlight.current) return
    inFlight.current = true; setBusy(true)
    try {
      const res = await runBulk(bulk.items, async (r) => {
        // Auto-send se takrao na ho: bhejne se theek pehle is raseed ka timer dobara dekho. Timer laga ho
        // (pending/sending — jaise Auto-send ne abhi lagaya) ya woh bhej chuka ho → chhod do.
        const d = await api.get(`/api/output-vault/receipts/schedule?ids=${encodeURIComponent(r.id)}`)
        const s = d?.schedules?.[String(r.id)]
        if (s && ['pending', 'sending', 'sent'].includes(s.status)) return 'skipped'
        const ts = Date.now()
        await api.post('/api/meta/send', { conversationId: r.conversation_id, text: receiptText(r), clientTs: ts, clientId: `ov-rct-${r.payment_no || r.id}-${ts}` })
        return 'sent'
      }, (step) => setBulk((b) => (b ? { ...b, step } : b)))
      const skip = res.skipped ? `, ${res.skipped} skipped (a timer is handling them)` : ''
      toast?.(res.failed.length ? `${res.ok} receipts sent${skip}, ${res.failed.length} failed (${res.failed[0]})` : `${res.ok} receipts sent${skip}`, res.failed.length ? 'error' : 'success')
      setBulk(null); pick.clear(); setBump((b) => b + 1); onReload?.()
    } finally { inFlight.current = false; setBusy(false) }
  }

  // ── Edit Timer ──
  const openTimer = (r) => {
    const base = r.id === cur?.id ? P : r
    const s = schedOf(r)
    const at = s?.status === 'pending' ? new Date(s.send_at) : new Date(Date.now() + 60 * 60e3)
    setSel(r.id)
    setTimer({ row: r, at: localInput(at), text: s?.status === 'pending' && s.text ? s.text : receiptText(base), pending: s?.status === 'pending' })
  }
  const saveTimer = async () => {
    if (!timer || inFlight.current) return
    const at = new Date(timer.at)
    if (Number.isNaN(at.getTime())) { toast?.('Pick a date and time', 'error'); return }
    inFlight.current = true; setBusy(true)
    try {
      await api.put(`/api/output-vault/receipts/schedule/${encodeURIComponent(timer.row.id)}`, { send_at: at.toISOString(), text: timer.text })
      toast?.(`Receipt for ${timer.row.customer || 'the customer'} will send ${when(at.toISOString())}`, 'success')
      setTimer(null); setBump((b) => b + 1)
    } catch (e) { toast?.(e?.message || 'The timer could not be saved', 'error') } finally { inFlight.current = false; setBusy(false) }
  }
  const cancelTimer = async () => {
    if (!timer || inFlight.current) return
    inFlight.current = true; setBusy(true)
    try {
      await api.del(`/api/output-vault/receipts/schedule/${encodeURIComponent(timer.row.id)}`)
      toast?.('Timer removed — the receipt will not be sent automatically', 'success')
      setTimer(null); setBump((b) => b + 1)
    } catch (e) { toast?.(e?.message || 'The timer could not be removed', 'error') } finally { inFlight.current = false; setBusy(false) }
  }
  const quick = (mins) => setTimer((t) => ({ ...t, at: localInput(new Date(Date.now() + mins * 60e3)) }))
  const tomorrow10 = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(10, 0, 0, 0); setTimer((t) => ({ ...t, at: localInput(d) })) }

  // ── Auto-send ──
  const auto = sched.auto
  const saveAuto = async () => {
    if (!autoBox || inFlight.current) return
    inFlight.current = true; setBusy(true)
    try {
      const d = await api.put('/api/output-vault/receipts/auto', { enabled: autoBox.enabled, delay_min: Number(autoBox.delay_min) || 0 })
      setSched((s) => ({ ...s, auto: d }))
      toast?.(d.enabled ? `Auto-send is on — new receipts go ${Number(d.delay_min) ? `${d.delay_min} min after payment` : 'as soon as the payment lands'}` : 'Auto-send is off', 'success')
      setAutoBox(null); setBump((b) => b + 1)
    } catch (e) { toast?.(e?.message || 'Auto-send could not be changed', 'error') } finally { inFlight.current = false; setBusy(false) }
  }

  const head = 'px-3 py-3 text-left text-[12.5px] font-semibold leading-tight text-slate-700'
  const cell = 'px-3 py-3 align-middle text-[13px] text-slate-700'
  const COLS = [
    ['Customer Name', (r) => <div className="flex items-center gap-2"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-600 text-[11px] font-bold text-white">{initials(r.customer)}</span><span className="whitespace-nowrap font-semibold text-slate-900">{r.customer || "—"}</span></div>],
    ['Payment Date', (r) => when2(r.event_at)],
    ['Time Ago', (r) => <span className="whitespace-nowrap">{ago(r.event_at)}</span>],
    ['Received From', (r) => r.received_from || r.customer || '—'],
    ['Amount', (r) => <b className="whitespace-nowrap text-slate-900">{money(r.amount)}</b>],
    ['Method', (r) => <MethodIcon method={r.method} />],
    ['Agent', (r) => r.agent || '—'],
    ['Channel', (r) => r.channel || <span className="text-slate-400">No chat</span>],
    ['Send Mode', (r) => modeOf(schedOf(r), list.markOf(r)) || <span className="text-slate-400">—</span>],
    ['Auto Setting', (r) => autoSettingOf(schedOf(r), list.markOf(r)) || <span className="text-slate-400">—</span>],
    ['Timer (HH:MM:SS)', (r) => <TimerCell s={schedOf(r)} />],
  ]
  const canSend = !!cur?.conversation_id
  const pillTip = (r) => {
    const m = list.markOf(r), s = schedOf(r)
    const bits = [m ? `In the chat ${when(m.at)}${m.agent ? ` by ${m.agent}` : ''}` : s?.status === 'pending' ? `Sends ${when(s.send_at)}` : r.conversation_id ? 'Ready to send — no receipt in the chat yet' : 'The Printshop customer has no CRM chat', r.pay_status ? `Printshop: ${r.pay_status}` : null]
    return bits.filter(Boolean).join(' · ')
  }

  return (
    <div className="flex min-h-0 flex-1 gap-4 max-xl:flex-col">
      <section className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-end gap-2">
          {dateBar}
          <SearchBox value={q} onChange={setQ} placeholder="Search receipts, customers, invoices…" label="Search payments" />
          <label className="text-[12px] font-semibold text-slate-600">Send Mode
            <select value={fMode} onChange={(e) => setFMode(e.target.value)} className="mt-1 block w-36 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13.5px] text-slate-800">
              <option value="">All</option><option>Manual</option><option>Scheduled</option><option>Auto</option><option value="None">Not sent</option>
            </select>
          </label>
          <button type="button" onClick={() => setAutoBox({ enabled: auto?.enabled ? true : false, delay_min: auto?.delay_min ?? 0 })} data-testid="ov-auto-btn"
            title={auto?.enabled ? `On since ${when(auto.since)}${auto.by_name ? ` · sends as ${auto.by_name}` : ''}` : 'Send every new receipt to the customer’s chat by itself'}
            className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-[13.5px] font-semibold ${auto?.enabled ? 'border-emerald-300 bg-emerald-50 text-emerald-700' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`}>
            {ICONS.clock}Auto-send: {auto?.enabled ? `On${Number(auto.delay_min) ? ` · ${auto.delay_min} min` : ''}` : 'Off'}
          </button>
          <label className="text-[12px] font-semibold text-slate-600">Status
            <select value={fStatus} onChange={(e) => setFStatus(e.target.value)} className="mt-1 block w-40 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13.5px] text-slate-800">
              <option value="">All</option>{['rts', 'scheduled', 'sent', 'no_chat'].map((k) => <option key={k} value={k}>{PILL[k][0]}</option>)}
            </select>
          </label>
          <label className="text-[12px] font-semibold text-slate-600" title="The payment's own status in Printshop">Record status
            <select value={fRec} onChange={(e) => setFRec(e.target.value)} className="mt-1 block w-32 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13.5px] capitalize text-slate-800">
              <option value="">All</option>{recStatuses.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
        </div>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard label="RTS" value={n.rts} tone="bg-emerald-50 text-emerald-600" icon={ICONS.rts} hint="Ready to send — linked to a chat, no receipt sent there yet" />
          <StatCard label="Scheduled" value={nSched} tone="bg-orange-50 text-orange-500" icon={ICONS.sched} hint="Receipts waiting on a timer (Edit Timer or Auto-send)" />
          <StatCard label="Sent" value={n.sent} tone="bg-sky-50 text-sky-600" icon={ICONS.sent} hint="A message with this payment number went to the customer's chat" />
          <StatCard label="No Chat Linked" value={n.nochat} tone="bg-violet-50 text-violet-600" icon={ICONS.none} hint="The Printshop customer has no CRM chat — nothing can be sent" />
        </div>

        <BulkBar s={pick} sendable={picked.filter(bulkable).length} onSend={openBulk} busy={busy}
          sendTip="Send the receipt to each selected customer’s chat (skips ones already sent, on a timer, or with no chat)" />

        <div className="min-h-[240px] flex-1 overflow-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
          <table className="w-full min-w-[1060px] border-collapse">
            <thead className="sticky top-0 z-10 bg-slate-50"><tr><th className="w-9 px-3 py-3"><SelectAllBox s={pick} /></th>{COLS.map(([h]) => <th key={h} className={head}>{h}</th>)}
              <th className={`${head} ${stickyStatus('bg-slate-50')}`} style={stickyStatusStyle}>Status</th>
              <th className={`${head} ${stickyAct('bg-slate-50')} text-center`} style={actStyle}>Actions</th></tr></thead>
            <tbody>
              {list.loading && <tr><td colSpan={COLS.length + 3} className="p-8 text-center text-sm text-slate-400">Loading…</td></tr>}
              {!list.loading && list.error && <tr><td colSpan={COLS.length + 3} className="p-8 text-center text-sm text-rose-600">{list.error}</td></tr>}
              {!list.loading && !list.error && !rows.length && <tr><td colSpan={COLS.length + 3} className="p-8 text-center text-sm text-slate-400">{list.rows.length ? 'No payments match these filters.' : 'No payments for these dates.'}</td></tr>}
              {!list.loading && rows.map((r) => (
                <tr key={r.id} onClick={() => setSel(r.id)} aria-selected={sel === r.id} className={`group cursor-pointer border-t border-slate-100 ${rowBg(sel === r.id)}`}>
                  <td className="px-3 py-3 align-middle"><RowBox s={pick} id={String(r.id)} label={`Select ${r.customer || r.payment_no || 'payment'}`} /></td>
                  {COLS.map(([h, f]) => <td key={h} className={cell}>{f(r)}</td>)}
                  <td className={`${cell} ${stickyStatus(rowBg(sel === r.id))}`} style={stickyStatusStyle} data-col="status"><OvPill k={statusOf(r)} title={pillTip(r)} /></td>
                  <td className={`${cell} ${stickyAct(rowBg(sel === r.id))} text-center`} style={actStyle} data-col="actions"><RowMenu row={r} onPick={() => setSel(r.id)} onSend={() => openSend(r)} sendLabel="Send receipt…" onTimer={() => openTimer(r)} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-[12.5px] text-slate-500">Showing {rows.length} of {list.rows.length} payments · Status is Printshop's; “Sent” means the receipt is in the chat.</p>
      </section>

      {cur && (
        <SidePanel label="Payment details" title={`Receipt ${cur.payment_no || ''}`} onClose={() => setSel(null)}
          footer={<ActionBar canSend={canSend} busy={busy} onSend={() => openSend(cur)} onTimer={() => openTimer(cur)}
            timerTip={canSend ? 'Send this receipt later, at a time you pick' : 'This customer has no CRM chat linked'}
            sendTip={canSend ? 'Preview the receipt text, then send it to the customer’s chat' : 'This customer has no CRM chat linked'} />}>
          <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 shadow-sm">
            <div className="bg-white px-5 pt-5 text-center shadow-sm" style={zigzag} data-testid="receipt-card">
              <Logo />
              <div className="mt-1 text-[14px] font-semibold text-slate-700">Customer Receipt</div>
              <div className="mt-0.5 text-[22px] font-bold tracking-tight text-slate-900">{P.payment_no || '—'}</div>
              <dl className="mt-3 space-y-1.5 border-t border-slate-200 pt-3 text-left text-[13.5px]">
                <div className="flex justify-between gap-3"><dt className="text-slate-600">Customer</dt><dd className="font-bold text-slate-900">{P.customer || '—'}</dd></div>
                <div className="flex justify-between gap-3"><dt className="text-slate-600">Invoice</dt><dd className="font-bold text-slate-900">{P.invoice_no || '—'}</dd></div>
              </dl>
              <div className="mt-3 flex items-center justify-between rounded-xl bg-brand-50 px-4 py-3">
                <span className="text-[14px] font-bold text-slate-800">Amount Paid</span>
                <span className="text-[22px] font-extrabold tabular-nums text-slate-900">{money(P.amount, P.currency)}</span>
              </div>
            </div>
          </div>
          {detail.error && <p className="rounded-xl bg-rose-50 px-3 py-2 text-[12.5px] text-rose-700">{detail.error}</p>}
          <Detail title="Payment Details" rows={[
            ['Payment ID', P.payment_no],
            ['Payment Link Made By', detail.loading ? '…' : link?.made_by || (link ? 'Unknown' : 'No payment link')],
            ['Payment Link Made At', detail.loading ? '…' : link?.made_at ? when(link.made_at) : '—'],
            ['Payment Amount', money(P.amount, P.currency)],
            ['Payment Platform', P.platform || P.method || '—'],
            ['Reference', P.reference_no],
            ['Printshop Status', P.status || P.pay_status],
          ]} />
          <Detail title="Delivery Details" rows={[
            ['Agent', cur.agent],
            ['Channel', cur.channel || 'No chat linked'],
            ['Send Mode', modeOf(schedOf(cur), mark) || '—'],
            ['Auto Setting', autoSettingOf(schedOf(cur), mark) || '—'],
            ['Auto / Timer', timerLine(schedOf(cur))],
            ['Time Remaining', schedOf(cur)?.status === 'pending' ? <Countdown key="cd" to={schedOf(cur).send_at} className="text-[15px] text-slate-900" /> : '—'],
            ['Receipt in Chat', mark ? `Sent ${when(mark.at)}${mark.agent ? ` · ${mark.agent}` : ''}` : cur.conversation_id ? 'Not sent yet' : '—'],
          ]} />
        </SidePanel>
      )}

      {bulk && (
        <BulkConfirm title="Send receipts to chat" items={bulk.items} skipped={bulk.skipped} busy={busy} step={bulk.step}
          describe={(r) => <><b>{r.customer || '—'}</b> · {r.payment_no || '—'} · {money(r.amount, r.currency)} <span className="text-slate-500">on {r.channel || 'their chat'}</span></>}
          onCancel={() => setBulk(null)} onConfirm={runBulkSend} />
      )}

      {timer && (
        <Modal title="Send receipt later" busy={busy} onClose={() => setTimer(null)}
          footer={<>
            {timer.pending && <button type="button" disabled={busy} onClick={cancelTimer} className="mr-auto rounded-xl border border-rose-200 bg-white px-4 py-2 text-[13.5px] font-semibold text-rose-700 hover:bg-rose-50">Remove timer</button>}
            <button type="button" disabled={busy} onClick={() => setTimer(null)} className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-[13.5px] font-semibold text-slate-700 hover:bg-slate-50">Close</button>
            <button type="button" disabled={busy} onClick={saveTimer} className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-[13.5px] font-semibold text-white hover:bg-brand-700 disabled:opacity-60">{ICONS.clock}{busy ? 'Saving…' : 'Save timer'}</button>
          </>}>
          <p className="mb-3 text-[13px] text-slate-600">At this time the receipt goes to <b className="text-slate-800">{timer.row.customer}</b> on {timer.row.channel || 'their chat'}, sent as you. If it is already in the chat by then, it is not sent twice.</p>
          <label className="block text-[12px] font-semibold text-slate-600">Send at
            <input type="datetime-local" value={timer.at} min={localInput(new Date())} onChange={(e) => setTimer((t) => ({ ...t, at: e.target.value }))} data-testid="timer-at"
              className="mt-1 block w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-[14px] text-slate-800" />
          </label>
          <div className="mt-2 flex flex-wrap gap-2">
            {[['In 15 min', 15], ['In 1 hour', 60], ['In 3 hours', 180]].map(([l, m]) => <button key={l} type="button" onClick={() => quick(m)} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[12.5px] font-semibold text-slate-700 hover:bg-slate-50">{l}</button>)}
            <button type="button" onClick={tomorrow10} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[12.5px] font-semibold text-slate-700 hover:bg-slate-50">Tomorrow 10 AM</button>
          </div>
          <p className="mb-1 mt-4 text-[12px] font-semibold text-slate-600">Message</p>
          <pre className="whitespace-pre-wrap rounded-xl border border-slate-200 bg-slate-50 p-3 font-sans text-[13.5px] leading-relaxed text-slate-800">{timer.text}</pre>
          <p className="mt-2 text-[12px] text-slate-500">Messenger only lets a page message someone within 24 hours of their last message; a later time may fail and will show as Failed.</p>
        </Modal>
      )}

      {autoBox && (
        <Modal title="Auto-send receipts" busy={busy} onClose={() => setAutoBox(null)}
          footer={<>
            <button type="button" disabled={busy} onClick={() => setAutoBox(null)} className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-[13.5px] font-semibold text-slate-700 hover:bg-slate-50">Close</button>
            <button type="button" disabled={busy} onClick={saveAuto} className="rounded-xl bg-brand-600 px-4 py-2 text-[13.5px] font-semibold text-white hover:bg-brand-700 disabled:opacity-60">{busy ? 'Saving…' : 'Save'}</button>
          </>}>
          <label className="flex items-center gap-3 text-[14px] font-semibold text-slate-800">
            <input type="checkbox" checked={autoBox.enabled} onChange={(e) => setAutoBox((a) => ({ ...a, enabled: e.target.checked }))} data-testid="auto-enabled" className="h-4 w-4" />
            Send each new payment’s receipt to the customer’s chat automatically
          </label>
          <label className="mt-3 block text-[12px] font-semibold text-slate-600">Wait after the payment lands
            <select value={autoBox.delay_min} disabled={!autoBox.enabled} onChange={(e) => setAutoBox((a) => ({ ...a, delay_min: Number(e.target.value) }))}
              className="mt-1 block w-48 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13.5px] text-slate-800 disabled:bg-slate-50 disabled:text-slate-400">
              {[[0, 'Send right away'], [5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [180, '3 hours']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
          <ul className="mt-3 list-disc space-y-1 pl-5 text-[12.5px] text-slate-600">
            <li>Only payments that arrive after you turn it on — older ones are never swept up.</li>
            <li>Only customers whose payment is tied to a chat, and only if that chat has no receipt for it yet.</li>
            <li>Receipts go out in your name. Each one shows on its row with a timer you can change or remove before it sends.</li>
            <li>Only a supervisor can turn this on or off.</li>
          </ul>
        </Modal>
      )}

      {confirm && (
        <Modal title="Send receipt to chat" busy={busy} onClose={() => setConfirm(null)}
          footer={<>
            <button type="button" disabled={busy} onClick={() => setConfirm(null)} className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-[13.5px] font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
            <button type="button" disabled={busy} onClick={doSend} className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-[13.5px] font-semibold text-white hover:bg-brand-700 disabled:opacity-60">{ICONS.send}{busy ? 'Sending…' : `Send to ${confirm.row.customer || 'customer'}`}</button>
          </>}>
          <p className="mb-2 text-[13px] text-slate-600">This exact message will go to <b className="text-slate-800">{confirm.row.customer}</b> on {confirm.row.channel || 'their chat'}:</p>
          <pre data-testid="receipt-text" className="whitespace-pre-wrap rounded-xl border border-slate-200 bg-slate-50 p-3 font-sans text-[13.5px] leading-relaxed text-slate-800">{confirm.text}</pre>
        </Modal>
      )}
    </div>
  )
}
