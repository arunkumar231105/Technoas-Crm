// Output Vault → Shipments tab (owner ka mockup 82, 21 Nov 2026).
// Chalta hai: ship bot ke drafts — Send Now (pehle message dikhao, phir confirm) aur Not required
// (confirm ke baad dismiss). Dono ship bot ke apne routes: /api/printshop/shipbot/events/:id/send|dismiss.
// Track Package = carrier ki tracking site (carrier pata ho to).
// 4 Dec 2026 (owner): Send Now har us parcel par chalta hai jis ka tracking no. aur chat ho — draft
// na ho to ship bot wahi template abhi ke status se banata hai (/shipments/:id/preview|send).
// Edit Timer: us waqt ship bot khud bhejta hai (/shipments/:id/timer, server/shipbot.js);
// timer laga ho to Status = Scheduled, Send Mode = Auto, Timer column me ulti ginti.
// Props (shell se): { customer, conversationId, range: { from, to } }.
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api } from '../../lib/api.js'
import { useToast } from '../ToastContext.jsx'
import {
  SidePanel, stickyAct, stickyStatus, stickyStatusStyle, actStyle, rowBg,
  OvPill, SearchBox, useRowSelection, SelectAllBox, RowBox, BulkBar, BulkConfirm, runBulk, Countdown, Modal,
} from './OvPayments.jsx'

const pad2 = (n) => String(n).padStart(2, '0')
const localInput = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
const SB = '/api/printshop/shipbot'
// Timer (HH:MM:SS) cell: ulti ginti; fail ho to Failed (wajah tooltip me).
function TimerCell({ t }) {
  if (t?.status === 'pending') return <span title={`Sends ${when(t.send_at)}${t.by ? ` · set by ${t.by}` : ''}`} className="inline-flex rounded-lg bg-orange-50 px-2 py-1 text-[12px] font-semibold tabular-nums text-orange-700 ring-1 ring-inset ring-orange-200"><Countdown to={t.send_at} /></span>
  if (t?.status === 'sending') return <span className="whitespace-nowrap text-[12px] font-semibold text-orange-700">Sending…</span>
  if (t?.status === 'failed') return <span title={t.error || ''} className="whitespace-nowrap rounded-lg bg-rose-50 px-2 py-1 text-[12px] font-semibold text-rose-700 ring-1 ring-inset ring-rose-200">Failed</span>
  return <span className="text-slate-300">—</span>
}

const when = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }) : '—')
const when2 = (iso) => (iso ? <div className="whitespace-nowrap leading-tight">{new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}<br /><span className="text-slate-500">{new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</span></div> : '—')
function ago(iso) {
  if (!iso) return '—'
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000))
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h}h ${m % 60}m ago` : `${Math.floor(h / 24)}d ago`
}
const initials = (s) => String(s || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase()
const ic = (d, s = 18) => <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
const I = {
  send: <path d="m22 2-7 20-4-9-9-4zM22 2 11 13" />,
  cal: <><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>,
  check: <><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></>,
  ban: <><circle cx="12" cy="12" r="10" /><path d="m5 5 14 14" /></>,
  truck: <><path d="M10 17h4V5H2v12h3M20 17h2v-3.34a4 4 0 0 0-1.17-2.83L19 9h-5v8h1" /><circle cx="7.5" cy="17.5" r="2.5" /><circle cx="17.5" cy="17.5" r="2.5" /></>,
  box: <><path d="M21 8 12 3 3 8v8l9 5 9-5z" /><path d="m3 8 9 5 9-5M12 13v8" /></>,
  ext: <><path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /></>,
  clock: <><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></>,
  dots: <><circle cx="12" cy="5" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="12" cy="19" r="1" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></>,
  chat: <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />,
}

// Status pills ab sab tabs me ek jaise (OvPill). Ship bot ke statuses: rts / scheduled / sent / not_required.
const STATUS = { rts: 1, scheduled: 1, sent: 1, not_required: 1 }
function Pill({ s }) {
  if (!STATUS[s]) return <span className="text-slate-400" title="No update drafted for this parcel">—</span>
  return <OvPill k={s} />
}
// Stage chip — key server se (label/transit/out_for_delivery/delivered/exception), warna PrintShop ka lafz.
const STAGE_UI = {
  label: ['bg-violet-50 text-violet-700', I.box], transit: ['bg-sky-50 text-sky-700', I.truck], out_for_delivery: ['bg-orange-50 text-orange-700', I.truck],
  delivered: ['bg-emerald-50 text-emerald-700', I.check], exception: ['bg-rose-50 text-rose-700', I.ban],
}
const STAGE_LABEL = { label: 'Pre-Transit', transit: 'In Transit', out_for_delivery: 'Out for Delivery', delivered: 'Delivered', exception: 'Exception' }
function StageChip({ k, text }) {
  const [c, i] = STAGE_UI[k] || ['bg-slate-100 text-slate-600', I.box]
  const t = text || STAGE_LABEL[k]
  if (!t) return <span className="text-slate-400">—</span>
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-0.5 text-[11.5px] font-semibold ${c}`}>{ic(i, 13)}{t}</span>
}
const stageText = (r) => r.stage || STAGE_LABEL[r.stage_key] || ''

function Card({ label, value, tone, icon, active, onClick, off }) {
  return (
    <button type="button" onClick={onClick} disabled={off} title={`Show ${label} only`} aria-pressed={!!active}
      className={`flex items-center gap-3 rounded-2xl border bg-white px-4 py-3 text-left shadow-sm ${active ? 'border-brand-400 ring-2 ring-brand-200' : 'border-slate-200 hover:border-slate-300'} ${off ? 'cursor-not-allowed opacity-70' : ''}`}>
      <span className={`grid h-11 w-11 shrink-0 place-items-center rounded-full ${tone}`}>{ic(icon, 20)}</span>
      <div><div className="text-[13.5px] font-semibold text-slate-700">{label}</div><div className="text-xl font-bold tabular-nums text-slate-900">{value}</div></div>
    </button>
  )
}

function Section({ title, children }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
      <h3 className="mb-2 text-[15px] font-bold text-slate-900">{title}</h3>
      {children}
    </section>
  )
}
function Detail({ rows }) {
  return (
    <dl className="divide-y divide-slate-100 rounded-xl border border-slate-100">
      {rows.map(([k, v]) => (
        <div key={k} className="flex items-center justify-between gap-3 px-3 py-1.5 text-[12.5px]"><dt className="shrink-0 text-brand-700">{k}</dt><dd className="min-w-0 break-words text-right font-semibold text-slate-800">{v || '—'}</dd></div>
      ))}
    </dl>
  )
}

export default function OvShipments({ customer, conversationId, range, dateBar = null }) {
  const toast = useToast()
  const navigate = useNavigate()
  const [data, setData] = useState({ rows: [], loading: true, error: '' })
  const [q, setQ] = useState('')
  const [fStage, setFStage] = useState('')
  const [fMode, setFMode] = useState('')
  const [fStatus, setFStatus] = useState('')
  const [sel, setSel] = useState(null)
  const [menu, setMenu] = useState(null)        // row id jiska ⋯ khula hai
  const [confirm, setConfirm] = useState(null)  // { kind: 'send'|'dismiss', row }
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  const menuRef = useRef(null)
  const inFlight = useRef(false)   // double-click par update do baar na jaye
  const quiet = useRef(false)      // timer wali taazgi me "Loading…" na dikhe
  const [timer, setTimer] = useState(null)      // { row, at, pending }
  const [preview, setPreview] = useState({})    // shipment id → message (panel me)

  useEffect(() => {
    let on = true
    const qs = new URLSearchParams({ tab: 'shipments', tz: String(new Date().getTimezoneOffset()) })
    if (range?.from) qs.set('from', range.from)   // from/to null = "All" (koi tareekh nahi)
    if (range?.to) qs.set('to', range.to)
    if (conversationId) qs.set('customer', conversationId)
    const wasQuiet = quiet.current
    if (!wasQuiet) setData((d) => ({ ...d, loading: true, error: '' }))
    quiet.current = false
    Promise.all([api.get(`/api/output-vault?${qs}`), api.get(`${SB}/timers`).catch(() => ({ timers: {} }))])
      .then(([r, t]) => {
        if (!on) return
        const timers = t?.timers || {}
        const rows = (Array.isArray(r?.rows) ? r.rows : []).map((x) => {
          const tm = timers[x.id] || null
          const live = tm && (tm.status === 'pending' || tm.status === 'sending' || tm.status === 'failed') ? tm : null
          return live?.status === 'pending' || live?.status === 'sending'
            ? { ...x, timer: live, status: 'scheduled', send_mode: 'Auto' }
            : { ...x, timer: live }
        })
        setData({ rows, loading: false, error: '' })
        setFreshAt(Date.now())
      })
      // Chupke wali taazgi fail ho to purani list rehne do — agli baar phir koshish.
      .catch((e) => { if (on && !wasQuiet) setData({ rows: [], loading: false, error: e?.message || 'Could not load shipments' }) })
    return () => { on = false }
  }, [range?.from, range?.to, conversationId, reload])
  useEffect(() => { setSel(null) }, [conversationId])
  // Timer wala update waqt par server bhejta hai — tab khula ho to har 30 s chupke se taaza karo.
  // Live (owner, 4 Dec 2026): list har 20 s chupke se taaza hoti hai jab tab saamne ho, aur tab par
  // wapas aate hi foran. Carrier ka status Printshop har ~2 minute Shippo se laata hai — us se tez
  // yahan kuch badal nahi sakta.
  const LIVE_MS = 20000
  const [freshAt, setFreshAt] = useState(null)
  const [, setTick] = useState(0)
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible' && !inFlight.current) { quiet.current = true; setReload((n) => n + 1) } }
    const id = setInterval(refresh, LIVE_MS)
    const tick = setInterval(() => setTick((n) => n + 1), 5000)   // "updated Xs ago"
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => { clearInterval(id); clearInterval(tick); document.removeEventListener('visibilitychange', refresh); window.removeEventListener('focus', refresh) }
  }, [])
  const freshText = freshAt == null ? '' : Date.now() - freshAt < 10000 ? 'updated just now' : `updated ${Math.round((Date.now() - freshAt) / 1000)}s ago`
  useEffect(() => {
    if (menu == null) return
    const onDoc = (e) => { if (menuRef.current && !menuRef.current.contains(e.target)) setMenu(null) }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [menu])

  const rows = data.rows.filter((r) => {
    const hay = `${r.customer || ''} ${r.order_no || ''} ${r.po_no || ''} ${r.shipment_no || ''} ${r.tracking || ''} ${r.carrier || ''}`.toLowerCase()
    if (q && !hay.includes(q.toLowerCase())) return false
    if (fStage && stageText(r) !== fStage) return false
    if (fMode && r.send_mode !== fMode) return false
    if (fStatus && r.status !== fStatus) return false
    return true
  })
  const count = (s) => data.rows.filter((r) => r.status === s).length
  const cur = data.rows.find((r) => r.id === sel) || null
  const stages = [...new Set(data.rows.map(stageText).filter(Boolean))].sort()
  const pending = (r) => r?.draft?.state === 'pending'
  // Bhejne layak: tracking no. ho aur chat judi ho (draft ho ya na ho).
  const sendable = (r) => Boolean(r && (pending(r) || (r.tracking && r.conversation_id)))
  const sendWhy = (r) => (!r.tracking ? 'No tracking number yet' : !r.conversation_id ? 'No chat linked to this customer' : '')
  // Status badle to message bhi naya (Live taazgi ke saath).
  const pvKey = (r) => `${r.id}:${r.stage_key || ''}:${r.draft?.id || ''}`
  const convQ = (r) => (r.conversation_id ? `?conv=${encodeURIComponent(r.conversation_id)}` : '')
  // Panel khule to message dikhao (draft ho to wahi, warna abhi ke status se bana hua).
  useEffect(() => {
    if (!cur || cur.draft?.state === 'pending' || !sendable(cur) || preview[pvKey(cur)] !== undefined) return
    let on = true
    api.get(`${SB}/shipments/${encodeURIComponent(cur.id)}/preview${convQ(cur)}`)
      .then((r) => { if (on) setPreview((p) => ({ ...p, [pvKey(cur)]: r?.text || '' })) })
      .catch((e) => { if (on) setPreview((p) => ({ ...p, [pvKey(cur)]: { error: e?.message || 'Could not build the message' } })) })
    return () => { on = false }
  }, [cur?.id, cur?.stage_key, cur?.draft?.id])   // eslint-disable-line react-hooks/exhaustive-deps
  const pick = useRowSelection(rows.map((r) => String(r.id)))
  const picked = rows.filter((r) => pick.has(String(r.id)))

  // Bulk: chuni hui rows ke pending drafts par wahi ship bot ka Send (ek ek kar ke).
  const [bulk, setBulk] = useState(null)   // { items, skipped, step }
  const openBulk = () => { const items = picked.filter(sendable); setBulk({ items, skipped: picked.length - items.length, step: 0 }) }
  const sendOne = (r, text) => (pending(r)
    ? api.post(`${SB}/events/${encodeURIComponent(r.draft.id)}/send`, text ? { text } : {})
    : api.post(`${SB}/shipments/${encodeURIComponent(r.id)}/send`, { conv: r.conversation_id, ...(text ? { text } : {}) }))
  const runBulkSend = async () => {
    if (!bulk || inFlight.current) return
    inFlight.current = true; setBusy(true)
    try {
      const res = await runBulk(bulk.items, (r) => sendOne(r),
        (step) => setBulk((b) => (b ? { ...b, step } : b)))
      toast?.(res.failed.length ? `${res.ok} updates sent, ${res.failed.length} failed (${res.failed[0]})` : `${res.ok} updates sent`, res.failed.length ? 'error' : 'success')
      setBulk(null); pick.clear(); setReload((n) => n + 1)
    } finally { inFlight.current = false; setBusy(false) }
  }

  const run = async () => {
    const { kind, row } = confirm || {}
    if (!row || inFlight.current) return
    if (kind === 'dismiss' && !row.draft) return
    inFlight.current = true
    setBusy(true)
    try {
      if (kind === 'send') await sendOne(row)
      else await api.post(`${SB}/events/${encodeURIComponent(row.draft.id)}/dismiss`, {})
      toast?.(kind === 'send' ? `Update sent to ${row.customer || 'the customer'}` : 'Marked not required', 'success')
      setConfirm(null)
      setReload((n) => n + 1)
    } catch (e) { toast?.(e?.message || 'Could not do that', 'error') } finally { inFlight.current = false; setBusy(false) }
  }
  const ask = (kind, row) => {
    setMenu(null)
    if (kind !== 'send' || pending(row)) { setConfirm({ kind, row, text: row.draft?.text || '' }); return }
    setConfirm({ kind, row, text: '', loading: true })
    api.get(`${SB}/shipments/${encodeURIComponent(row.id)}/preview${convQ(row)}`)
      .then((r) => setConfirm((c) => (c && c.row.id === row.id ? { ...c, text: r?.text || '', loading: false } : c)))
      .catch((e) => setConfirm((c) => (c && c.row.id === row.id ? { ...c, loading: false, error: e?.message || 'Could not build the message' } : c)))
  }

  // ── Edit Timer: us waqt ship bot khud bhejta hai ──
  const openTimer = (row) => {
    setMenu(null)
    const at = row.timer?.status === 'pending' ? new Date(row.timer.send_at) : new Date(Date.now() + 60 * 60e3)
    setTimer({ row, at: localInput(at), pending: row.timer?.status === 'pending' })
  }
  const quick = (mins) => setTimer((t) => ({ ...t, at: localInput(new Date(Date.now() + mins * 60e3)) }))
  const tomorrow10 = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(10, 0, 0, 0); setTimer((t) => ({ ...t, at: localInput(d) })) }
  const saveTimer = async () => {
    if (!timer || inFlight.current) return
    const at = new Date(timer.at)
    if (!Number.isFinite(at.getTime())) { toast?.('Pick a date and time', 'error'); return }
    inFlight.current = true; setBusy(true)
    try {
      await api.put(`${SB}/shipments/${encodeURIComponent(timer.row.id)}/timer`, { send_at: at.toISOString(), conv: timer.row.conversation_id })
      toast?.(`Update for ${timer.row.customer || 'the customer'} will be sent ${when(at.toISOString())}`, 'success')
      setTimer(null); quiet.current = true; setReload((n) => n + 1)
    } catch (e) { toast?.(e?.message || 'The timer could not be saved', 'error') } finally { inFlight.current = false; setBusy(false) }
  }
  const removeTimer = async () => {
    if (!timer || inFlight.current) return
    inFlight.current = true; setBusy(true)
    try {
      await api.del(`${SB}/shipments/${encodeURIComponent(timer.row.id)}/timer`)
      toast?.('Timer removed — this update will not be sent automatically', 'success')
      setTimer(null); quiet.current = true; setReload((n) => n + 1)
    } catch (e) { toast?.(e?.message || 'The timer could not be removed', 'error') } finally { inFlight.current = false; setBusy(false) }
  }

  const head = 'px-2.5 py-2.5 text-left text-[11.5px] font-semibold leading-tight text-slate-700'
  const cell = 'px-2.5 py-2.5 align-middle text-[12.5px] text-slate-700'
  const COLS = [
    ['Customer Name', (r) => (
      <div className="flex items-center gap-2">
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-brand-600 text-[10px] font-bold text-white">{initials(r.customer)}</span>
        <span className="whitespace-nowrap font-semibold text-slate-800">{r.customer || '—'}</span>
      </div>)],
    ['Shipment Stage', (r) => <StageChip k={r.stage_key} text={r.stage} />],
    ['Event Date', (r) => when2(r.event_at)],
    ['Time Ago', (r) => <span className="whitespace-nowrap">{ago(r.event_at)}</span>],
    ['Agent', (r) => r.agent || '—'],
    ['Channel', (r) => r.channel || <span className="text-slate-400" title="No chat linked">—</span>],
    ['Send Mode', (r) => r.send_mode || '—'],
    ['Timer (HH:MM:SS)', (r) => <TimerCell t={r.timer} />],
  ]
  const sel_ = (label, value, set, opts) => (
    <label className="flex flex-col gap-0.5 text-[11px] font-semibold text-slate-600">{label}
      <select aria-label={label} value={value} onChange={(e) => set(e.target.value)} className="min-w-[110px] rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[12.5px] font-normal text-slate-800">
        <option value="">All</option>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  )

  return (
    <div className="flex min-h-0 flex-1 gap-4 max-xl:flex-col">
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        {/* Search + filters */}
        <div className="flex flex-wrap items-end gap-2">
          {dateBar}
          <SearchBox value={q} onChange={setQ} placeholder="Search shipments or customers" label="Search shipments" />
          {sel_('Shipment Stage', fStage, setFStage, stages.map((s) => [s, s]))}
          {sel_('Send Mode', fMode, setFMode, [['Auto', 'Auto'], ['Manual', 'Manual']])}
          {sel_('Status', fStatus, setFStatus, [['rts', 'RTS'], ['scheduled', 'Scheduled'], ['sent', 'Sent'], ['not_required', 'Not Required']])}
        </div>

        {/* Cards */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Card label="RTS" value={count('rts')} tone="bg-emerald-50 text-emerald-600" icon={I.send} active={fStatus === 'rts'} onClick={() => setFStatus((s) => (s === 'rts' ? '' : 'rts'))} />
          <Card label="Scheduled" value={count('scheduled')} tone="bg-orange-50 text-orange-500" icon={I.cal} active={fStatus === 'scheduled'} onClick={() => setFStatus((s) => (s === 'scheduled' ? '' : 'scheduled'))} />
          <Card label="Sent" value={count('sent')} tone="bg-sky-50 text-sky-600" icon={I.check} active={fStatus === 'sent'} onClick={() => setFStatus((s) => (s === 'sent' ? '' : 'sent'))} />
          <Card label="Not Required" value={count('not_required')} tone="bg-violet-50 text-violet-600" icon={I.ban} active={fStatus === 'not_required'} onClick={() => setFStatus((s) => (s === 'not_required' ? '' : 'not_required'))} />
        </div>

        <BulkBar s={pick} sendable={picked.filter(sendable).length} onSend={openBulk} busy={busy}
          sendTip="Send each selected parcel’s tracking update (parcels with a tracking number and a chat)" />

        {/* Table */}
        <div className="min-h-[240px] flex-1 overflow-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
          <table className="w-full min-w-[960px] border-collapse">
            <thead className="sticky top-0 z-10 bg-slate-50"><tr><th className="w-9 px-2.5 py-2.5"><SelectAllBox s={pick} /></th>{COLS.map(([h]) => <th key={h} className={head}>{h}</th>)}
              <th className={`${head} ${stickyStatus('bg-slate-50')}`} style={stickyStatusStyle}>Status</th>
              <th className={`${head} ${stickyAct('bg-slate-50')} text-center`} style={actStyle}>Actions</th></tr></thead>
            <tbody>
              {data.loading && <tr><td colSpan={COLS.length + 3} className="p-8 text-center text-sm text-slate-400">Loading…</td></tr>}
              {!data.loading && data.error && <tr><td colSpan={COLS.length + 3} className="p-8 text-center text-sm text-rose-600">{data.error}</td></tr>}
              {!data.loading && !data.error && !rows.length && <tr><td colSpan={COLS.length + 3} className="p-8 text-center text-sm text-slate-400">{data.rows.length ? 'No shipments match these filters.' : customer ? `No shipments for ${customer.name} in these dates.` : 'No shipments for these dates.'}</td></tr>}
              {!data.loading && rows.map((r) => (
                <tr key={r.id} onClick={() => setSel(r.id)} aria-selected={sel === r.id} className={`group cursor-pointer border-t border-slate-100 ${rowBg(sel === r.id)}`}>
                  <td className="px-2.5 py-2.5 align-middle"><RowBox s={pick} id={String(r.id)} label={`Select ${r.customer || r.shipment_no || 'shipment'}`} /></td>
                  {COLS.map(([h, f]) => <td key={h} className={cell}>{f(r)}</td>)}
                  <td className={`${cell} ${stickyStatus(rowBg(sel === r.id))}`} style={stickyStatusStyle} data-col="status"><Pill s={r.status} /></td>
                  <td className={`${cell} ${stickyAct(rowBg(sel === r.id))} text-center`} style={actStyle} data-col="actions" onClick={(e) => e.stopPropagation()}>
                    <button type="button" aria-label={`Actions for ${r.customer || 'shipment'}`} aria-haspopup="menu" aria-expanded={menu === r.id} onClick={() => setMenu((m) => (m === r.id ? null : r.id))}
                      className="grid h-7 w-7 place-items-center rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50">{ic(I.dots, 16)}</button>
                    {menu === r.id && (
                      <div ref={menuRef} role="menu" className="absolute right-2 top-10 z-30 w-48 rounded-xl border border-slate-200 bg-white p-1 text-[12.5px] shadow-pop">
                        <MenuItem disabled={!sendable(r)} onClick={() => ask('send', r)} title={sendable(r) ? '' : sendWhy(r)}>Send Now…</MenuItem>
                        <MenuItem disabled={!sendable(r)} onClick={() => openTimer(r)} title={sendable(r) ? '' : sendWhy(r)}>{r.timer?.status === 'pending' ? 'Change Timer…' : 'Edit Timer…'}</MenuItem>
                        <MenuItem disabled={!pending(r)} onClick={() => ask('dismiss', r)} title={pending(r) ? '' : 'No update waiting to be sent'}>Not required…</MenuItem>
                        <MenuItem disabled={!r.conversation_id} onClick={() => navigate(`/dashboard?conv=${encodeURIComponent(r.conversation_id)}`)} title={r.conversation_id ? '' : 'No chat linked'}>Open chat</MenuItem>
                        <MenuItem disabled={!r.tracking_url} onClick={() => { setMenu(null); window.open(r.tracking_url, '_blank', 'noopener') }} title={r.tracking_url ? '' : 'No tracking link for this carrier'}>Track package</MenuItem>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="flex items-center gap-2 text-[12px] text-slate-500">Showing {rows.length} of {data.rows.length} shipments
          {freshText && <span className="inline-flex items-center gap-1.5 text-emerald-700" title="This list refreshes by itself every 20 seconds">
            <span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" /><span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" /></span>
            Live · {freshText}</span>}</p>
      </div>

      {/* Right panel */}
      {cur && (
        <SidePanel drawer label="Shipment details" title={`Shipment ${cur.shipment_no || ''}`} onClose={() => setSel(null)}
          footer={
            <div className="grid grid-cols-2 gap-2">
              <button type="button" disabled={!sendable(cur) || busy} title={sendable(cur) ? 'Send this update automatically at a time you pick' : sendWhy(cur)} onClick={() => openTimer(cur)}
                className="flex items-center justify-center gap-2 rounded-xl border-2 border-brand-600 bg-white px-3 py-2.5 text-sm font-semibold text-brand-700 hover:bg-brand-50 disabled:cursor-not-allowed disabled:border-slate-200 disabled:text-slate-400">{ic(I.clock, 16)} {cur.timer?.status === 'pending' ? 'Change Timer' : 'Edit Timer'}</button>
              <button type="button" disabled={!sendable(cur) || busy} title={sendable(cur) ? 'Send this update to the customer now' : sendWhy(cur)} onClick={() => ask('send', cur)}
                className="flex items-center justify-center gap-2 rounded-xl bg-brand-600 px-3 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400">{ic(I.send, 16)} Send Now</button>
            </div>}>
            <Section title="Shipment Details">
              <Detail rows={[['Customer', cur.customer], ['Sales Order No.', cur.order_no], ['PO No.', cur.po_no], ['Shipment No.', cur.shipment_no], ['Date and Time', when(cur.event_at)],
                ['Status Change', cur.status_change ? (
                  <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
                    <span className="rounded-md bg-brand-50 px-2 py-0.5 text-brand-700">{cur.status_change.from}</span>
                    {cur.status_change.from !== cur.status_change.to && <><span aria-label="to">→</span><span className="rounded-md bg-brand-50 px-2 py-0.5 text-brand-700">{cur.status_change.to}</span></>}
                  </span>) : null]]} />
            </Section>
            <Section title="Tracking Details">
              <Detail rows={[['Carrier', cur.carrier], ['Tracking No.', cur.tracking], ['Shipment Stage', <StageChip key="s" k={cur.stage_key} text={cur.stage} />]]} />
              {cur.tracking_url
                ? <a href={cur.tracking_url} target="_blank" rel="noopener noreferrer" className="mt-2 flex items-center justify-center gap-2 rounded-xl border-2 border-brand-600 px-3 py-2 text-sm font-semibold text-brand-700 hover:bg-brand-50">{ic(I.ext, 16)} Track Package</a>
                : <button type="button" disabled title={cur.tracking ? 'No tracking link for this carrier' : 'No tracking number yet'} className="mt-2 flex w-full cursor-not-allowed items-center justify-center gap-2 rounded-xl border-2 border-slate-200 px-3 py-2 text-sm font-semibold text-slate-400">{ic(I.ext, 16)} Track Package</button>}
            </Section>
            <Section title="Delivery Details">
              <Detail rows={[['Agent', cur.agent], ['Channel', cur.channel || (cur.conversation_id ? '' : 'No chat linked')], ['Send Mode', cur.send_mode],
                ['Timer', cur.timer?.status === 'pending' ? <span key="t" className="text-orange-700"><Countdown to={cur.timer.send_at} /> · {when(cur.timer.send_at)}</span>
                  : cur.timer?.status === 'failed' ? <span key="t" className="text-rose-700" title={cur.timer.error || ''}>Failed — {cur.timer.error || 'unknown error'}</span> : 'No timer'],
                ['Status', STATUS[cur.status] ? <Pill key="p" s={cur.status} /> : 'Not sent yet'],
                ['Sent At', cur.sent_at || cur.draft?.sent_at ? `${when(cur.sent_at || cur.draft.sent_at)}${(cur.sent_by || cur.draft?.sent_by) ? ` · ${cur.sent_by || cur.draft.sent_by}` : ''}` : null]]} />
              {(() => {
                const pv = preview[pvKey(cur)]
                const text = cur.draft?.state === 'pending' || !sendable(cur) ? cur.draft?.text : (typeof pv === 'string' ? pv : null)
                if (!text && pv === undefined && sendable(cur) && cur.draft?.state !== 'pending') return <p className="mt-2 text-[12px] text-slate-400">Preparing the message…</p>
                if (pv?.error && !text) return <p className="mt-2 text-[12px] text-rose-600">{pv.error}</p>
                return text ? <div className="mt-2"><div className="mb-1 text-[12px] font-semibold text-slate-600">{cur.draft?.state === 'sent' && !sendable(cur) ? 'Message sent' : 'Message to the customer'}</div><p className="whitespace-pre-wrap rounded-lg border border-slate-200 bg-white p-2.5 text-[12.5px] text-slate-700">{text}</p></div> : null
              })()}
            </Section>
        </SidePanel>
      )}

      {timer && (
        <Modal title={timer.pending ? 'Change timer' : 'Send tracking update later'} busy={busy} onClose={() => setTimer(null)}
          footer={<>
            {timer.pending && <button type="button" disabled={busy} onClick={removeTimer} className="mr-auto rounded-xl border border-rose-200 bg-white px-4 py-2 text-[13.5px] font-semibold text-rose-700 hover:bg-rose-50">Remove timer</button>}
            <button type="button" disabled={busy} onClick={() => setTimer(null)} className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-[13.5px] font-semibold text-slate-700 hover:bg-slate-50">Close</button>
            <button type="button" disabled={busy} onClick={saveTimer} className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-[13.5px] font-semibold text-white hover:bg-brand-700 disabled:opacity-60">{ic(I.clock, 15)}{busy ? 'Saving…' : 'Save timer'}</button>
          </>}>
          <p className="mb-3 text-[13px] text-slate-600">At this time the tracking update for <b className="text-slate-800">{timer.row.order_no || timer.row.shipment_no || 'this parcel'}</b> goes to <b className="text-slate-800">{timer.row.customer || 'the customer'}</b>{timer.row.channel ? ` on ${timer.row.channel}` : ''} by itself. The message is built from the parcel's status at that moment. If someone sends it by hand first, it is not sent twice.</p>
          <label className="block text-[13px] font-semibold text-slate-700">Send at
            <input type="datetime-local" value={timer.at} min={localInput(new Date())} onChange={(e) => setTimer((t) => ({ ...t, at: e.target.value }))}
              className="mt-1 block w-full rounded-xl border border-slate-200 px-3 py-2 text-[14px] font-normal" />
          </label>
          <div className="mt-2 flex flex-wrap gap-2">
            {[['In 15 min', 15], ['In 1 hour', 60], ['In 3 hours', 180]].map(([l, m]) => <button key={l} type="button" onClick={() => quick(m)} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[12.5px] font-semibold text-slate-700 hover:bg-slate-50">{l}</button>)}
            <button type="button" onClick={tomorrow10} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[12.5px] font-semibold text-slate-700 hover:bg-slate-50">Tomorrow 10 AM</button>
          </div>
          {timer.at && Number.isFinite(new Date(timer.at).getTime()) && <p className="mt-3 text-[13px] text-slate-600">Sends in <b className="text-orange-700"><Countdown to={new Date(timer.at).toISOString()} /></b></p>}
        </Modal>
      )}

      {bulk && (
        <BulkConfirm title="Send shipment updates" items={bulk.items} skipped={bulk.skipped} busy={busy} step={bulk.step}
          describe={(r) => <><b>{r.customer || '—'}</b> · {r.order_no || r.shipment_no || 'shipment'} <span className="text-slate-500">· {stageText(r) || 'update'}{r.channel ? ` on ${r.channel}` : ''}</span></>}
          onCancel={() => setBulk(null)} onConfirm={runBulkSend} />
      )}

      {confirm && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-slate-900/40 p-4" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) setConfirm(null) }}>
          <div role="dialog" aria-modal="true" aria-labelledby="ov-confirm-title" className="w-full max-w-md rounded-2xl bg-white p-5 shadow-pop">
            <h2 id="ov-confirm-title" className="text-base font-bold text-slate-900">{confirm.kind === 'send' ? `Send this update to ${confirm.row.customer || 'the customer'}?` : 'Mark as not required?'}</h2>
            {confirm.kind === 'send' ? <>
              <p className="mt-1 text-[12.5px] text-slate-500">It goes out now{confirm.row.channel ? ` on ${confirm.row.channel}` : ''}, exactly as below.</p>
              <p className="mt-3 max-h-60 overflow-y-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-3 text-[13px] text-slate-800" data-testid="send-preview">{confirm.loading ? 'Preparing the message…' : confirm.error ? <span className="text-rose-600">{confirm.error}</span> : confirm.text || '(empty message)'}</p>
            </> : <p className="mt-2 text-[13px] text-slate-600">The drafted update for {confirm.row.customer || 'this customer'} ({confirm.row.order_no || confirm.row.shipment_no || 'shipment'}) will not be sent.</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" disabled={busy} onClick={() => setConfirm(null)} className="rounded-xl border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
              <button type="button" disabled={busy || (confirm.kind === 'send' && (confirm.loading || !!confirm.error))} onClick={run} autoFocus
                className={`rounded-xl px-4 py-2 text-sm font-semibold text-white disabled:opacity-60 ${confirm.kind === 'send' ? 'bg-brand-600 hover:bg-brand-700' : 'bg-violet-600 hover:bg-violet-700'}`}>
                {busy ? 'Working…' : confirm.kind === 'send' ? 'Send now' : 'Mark not required'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function MenuItem({ children, disabled, onClick, title }) {
  return (
    <button type="button" role="menuitem" disabled={disabled} onClick={onClick} title={title || undefined}
      className="block w-full rounded-lg px-2.5 py-1.5 text-left text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-300 disabled:hover:bg-white">{children}</button>
  )
}
