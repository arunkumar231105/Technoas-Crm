// ============================================================
// Notifications page (owner, 23 Nov 2026: "PrintShop me notifications par click
// karte hain to page khulta hai — CRM me bhi wahi chahiye, ye dropdown nahi").
//
// A port of PrintShop's pages/NotificationsPage.tsx (575 lines, TS + react-query)
// to the CRM's React JS: the same sections, filters, cards, table columns, drawer,
// export and "Mark selected as read", in PrintShop's own words. Its data is
// PrintShop's own feed (notifications.feed.js), ported read-only into the CRM's
// bridge: GET /api/printshop/notifications/feed — see server/printshop.bridge.js.
//
// What the CRM adds on top, because the bell's dropdown used to hold it: the
// agent's unread chats (open the oldest one) and this device's alerts — phone
// push, desktop alerts, message sound and a test notification.
//
// What differs from PrintShop: the Task Management link ("Create task", the task
// chip) needs PrintShop's integration secret, which the CRM does not hold — the
// button is shown disabled with the reason, and the task can be made in PrintShop.
// Order and "open where it happened" links open PrintShop in a new tab, except a
// Shipping Bot notice, which opens its chat right here.
// ============================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  AlertTriangle, ArrowDown, ArrowRight, Bell, BellOff, BellRing, CalendarDays, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight,
  ChevronsLeft, ChevronsRight, CircleDollarSign, ClipboardCheck, ClipboardPlus, Clock, Download, ExternalLink, Factory, FileText, Hourglass,
  Layers, Mail, MessageSquare, MessageSquareReply, Monitor, Package, Palette, Route, Search, Send, ShieldAlert, ShoppingCart, Smartphone,
  Truck, Users, Volume2, Wrench, X, Zap,
} from 'lucide-react'
import SidebarCrm from '../components/SidebarCrm.jsx'
import TopBarUser from '../components/TopBarUser.jsx'
import NotificationBell from '../components/NotificationBell.jsx'
import { useToast } from '../components/ToastContext.jsx'
import { api } from '../lib/api.js'
import { printshop } from '../lib/printshop.js'
import { isNotifyOn, notifySupported, enableNotify, disableNotify } from '../lib/notify.js'
import { isSoundOn, setSoundOn, unlockSound, playMessageTone } from '../lib/notifySound.js'
import { pushState, turnPushOn, turnPushOff, sendTestPush } from '../lib/push.js'
import '../styles/notifications-page.css'

// ── utils/period.ts of PrintShop: the shop's wall clock (Pakistan, UTC+5) ─────
const toIsoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
function shopNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).map((x) => [x.type, x.value]))
  return new Date(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute))
}

const PERIODS = [
  { key: 'hour', label: 'Last hour', icon: Clock }, { key: 'today', label: 'Today', icon: CalendarDays },
  { key: 'yesterday', label: 'Yesterday', icon: CalendarDays }, { key: 'week', label: 'This week', icon: CalendarDays },
]
function rangeOf(p, custom) {
  const now = shopNow(), today = toIsoDate(now)
  const yest = toIsoDate(new Date(now.getTime() - 86400000))
  if (p === 'hour') return { from: yest, to: today, hours: 1 }
  if (p === 'yesterday') return { from: yest, to: yest }
  if (p === 'week') { const d = new Date(now); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return { from: toIsoDate(d), to: today } }
  if (p === 'custom') return custom
  return { from: today, to: today }
}

const MODULE_STYLE = {
  Shipping: { cls: 'm-ship', icon: Truck }, 'Sales Orders': { cls: 'm-so', icon: ShoppingCart },
  'Purchase Order': { cls: 'm-po', icon: Package }, 'Design & Artwork': { cls: 'm-art', icon: Palette },
  'CRM / LMS': { cls: 'm-crm', icon: Users }, Production: { cls: 'm-prod', icon: Factory }, Payments: { cls: 'm-pay', icon: CircleDollarSign },
  Invoices: { cls: 'm-inv', icon: FileText }, Quotations: { cls: 'm-inv', icon: FileText }, Claims: { cls: 'm-claim', icon: ShieldAlert },
  'Order Trail': { cls: 'm-trail', icon: Route }, System: { cls: 'm-sys', icon: Wrench },
}
const moduleOf = (m) => MODULE_STYLE[m] || { cls: 'm-sys', icon: Bell }
function ModuleChip({ name }) {
  const { cls, icon: Icon } = moduleOf(name)
  return <span className={`np-mod ${cls}`}><Icon size={13} />{name}</span>
}
// The Activity column: a task the team finished, or the kind of thing that happened.
function ActivityChip({ row }) {
  if (row.activity_type === 'Task Completion') return <span className="np-act-chip task"><CheckCircle2 size={13} />Task Completion</span>
  if (row.kind === 'SLA Alert') return <span className="np-act-chip sla"><AlertTriangle size={14} />SLA Alert</span>
  if (row.kind === 'Alert') return <span className="np-act-chip alert"><AlertTriangle size={14} />Alert</span>
  if (row.kind === 'Test') return <span className="np-act-chip test"><Bell size={14} />Test</span>
  return <span className="np-act-chip sc"><Zap size={13} />Status Change</span>
}
function toneOf(s) {
  const t = String(s || '').toLowerCase()
  if (/exception|breach|fail|overdue|return|reject|cancel|no scan|lost|attention/.test(t)) return 'red'
  if (/warning|pending|hold|review/.test(t)) return 'amber'
  if (/deliver|received|approved|confirmed|complete|picked|paid|shipped|closed|refunded|sent/.test(t)) return 'green'
  return 'blue'
}

const AV = ['#2563eb', '#7c3aed', '#db2777', '#0891b2', '#16a34a', '#ea580c', '#4f46e5', '#0f766e']
const initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?'
const colorOf = (n) => { let h = 0; for (const c of String(n || '')) h = (h * 31 + c.charCodeAt(0)) >>> 0; return AV[h % AV.length] }
function Avatar({ name, soft = false }) {
  const c = colorOf(name)
  return <span className={`np-av${soft ? ' soft' : ''}`} style={soft ? { color: c, background: `${c}1f` } : { background: c }}>{initials(name)}</span>
}
const fmtDay = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
const fmtTime = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
const fmtFull = (iso) => (iso ? `${fmtDay(iso)} ${fmtTime(iso)}` : '—')
// Why a row has no customer: shop-wide checks have none; a TSI folder with no order has none known yet.
const noCustomer = (r) => (['reconcile', 'test', 'audit'].includes(r.type) ? 'Shop-wide' : 'Not identified')
/** 46m · 12h 18m · 1d 3h */
function span(sec) {
  if (sec == null || sec < 0) return '—'
  const m = Math.round(sec / 60)
  if (m < 1) return '<1m'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${m % 60}m`
  return `${Math.floor(h / 24)}d ${h % 24}h`
}

function Select({ label, value, onChange, children }) {
  return (
    <div className="np-field"><span>{label}</span>
      <div className="np-select"><select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>{children}</select><ChevronDown size={16} /></div>
    </div>
  )
}

// A task's word and colour (PrintShop's taskLook). The CRM never receives a task (see the header), kept for parity.
const TASK_CLOSED = ['Completed', 'Cancelled']
function taskLook(t) {
  if (t.removed) return { word: 'Removed', tone: 'grey' }
  if (t.status === 'Completed') return { word: 'Completed', tone: 'green' }
  if (TASK_CLOSED.includes(t.status) || t.status === 'Rejected') return { word: t.status, tone: 'grey' }
  if (t.sla === 'delayed') return { word: `${t.status} · Overdue`, tone: 'red' }
  if (t.sla === 'critical') return { word: `${t.status} · Due soon`, tone: 'amber' }
  return { word: t.status, tone: 'blue' }
}
function TaskChip({ task }) {
  const { word, tone } = taskLook(task)
  return <span className={`np-taskchip ${tone}`} title={`Task Management: ${task.taskNo} — ${word}`}><ClipboardCheck size={12} />{task.taskNo} · {word}</span>
}

const csvCell = (v) => { const t = String(v ?? ''); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t }

// A Shipping Bot notice names its chat (?crm=<conversation id>): that opens here, in the Inbox.
const crmChatOf = (link) => { const m = /[?&]crm=([^&]+)/.exec(link || ''); return m ? decodeURIComponent(m[1]) : null }

const PUSH_TEXT = {
  on: 'On for this device',
  off: 'Off for this device',
  denied: 'Blocked in the browser settings',
  'install-first': 'iPhone: add Decoinks CRM to the Home Screen first',
  unsupported: 'This browser cannot show them',
  'server-off': 'The server is not ready yet',
}

// ── The CRM's own strip: unread chats + this device (what the bell's dropdown held) ──
function CrmStrip() {
  const toast = useToast()
  const navigate = useNavigate()
  const [chats, setChats] = useState(null)
  const [push, setPush] = useState(null)
  const [busyPush, setBusyPush] = useState(false)
  const [pushMsg, setPushMsg] = useState('')
  const [notifyOn, setNotifyOn] = useState(isNotifyOn)
  const [soundOn, setSoundOnState] = useState(isSoundOn)

  useEffect(() => {
    let on = true
    // The same count the sidebar's Inbox badge reads (scoped to this agent's chats).
    const load = () => { if (document.hidden) return; api.get('/api/inbox/stats').then((s) => { if (on) setChats(Number(s?.unread) || 0) }).catch(() => {}) }
    load(); const t = setInterval(load, 30000)
    pushState().then((s) => { if (on) setPush(s) }).catch(() => { if (on) setPush('unsupported') })
    return () => { on = false; clearInterval(t) }
  }, [])

  // Dashboard opens the oldest unread chat once its list has loaded (sessionStorage mark).
  const openOldest = () => {
    try { sessionStorage.setItem('crmOpenOldestUnread', '1') } catch { /* private */ }
    navigate('/dashboard?view=all')
  }
  const togglePush = async () => {
    setBusyPush(true); setPushMsg('')
    try {
      const next = push === 'on' ? await turnPushOff() : await turnPushOn()
      setPush(next)
      if (next === 'on') toast('Phone notifications are on for this device', 'success')
      else if (next === 'denied') toast('Notifications are blocked for this site in the browser settings', 'error')
      else if (next === 'install-first') toast('Add Decoinks CRM to the Home Screen first, then turn them on there', 'error')
      else if (next === 'server-off') toast('The server is not ready for phone notifications yet', 'error')
    } catch (e) {
      toast(e?.message || 'Could not turn phone notifications on', 'error')
    } finally { setBusyPush(false) }
  }
  const toggleAlerts = async () => {
    if (notifyOn) { disableNotify(); setNotifyOn(false); return }
    const perm = await enableNotify()
    setNotifyOn(perm === 'granted')
    if (perm === 'denied') toast('Desktop alerts are blocked for this site in the browser settings', 'error')
  }
  const toggleSound = () => {
    const next = !soundOn
    setSoundOn(next); setSoundOnState(next)
    if (next) { try { unlockSound(); playMessageTone({ force: true }) } catch { /* ignore */ } }
  }
  const testPush = async () => {
    setPushMsg('Sending…')
    try { const r = await sendTestPush(); setPushMsg(r?.sent ? 'Sent — it should arrive in a few seconds.' : 'This device is not registered yet — turn phone notifications on first.') }
    catch (e) { setPushMsg(e?.message || 'Could not send') }
  }

  return (
    <section className="np-crm" aria-label="Chats and this device">
      <button type="button" className={`np-chats${chats ? ' has' : ''}`} onClick={openOldest} disabled={!chats}>
        <MessageSquareReply size={22} />
        <span><b>{chats == null ? '…' : chats} {chats === 1 ? 'unread chat' : 'unread chats'}</b>
          <small>{chats ? 'Open the oldest one waiting for a reply' : 'No chat is waiting'}</small></span>
      </button>
      <div className="np-device">
        <em>This device</em>
        <span className="np-set" title="New customer messages, even when the CRM is closed">
          <Smartphone size={16} /><span>Phone notifications <small>· {push ? PUSH_TEXT[push] || '' : 'Checking…'}</small></span>
          {(push === 'on' || push === 'off') && (
            <button type="button" className={`np-switch${push === 'on' ? ' on' : ''}`} role="switch" aria-checked={push === 'on'}
              aria-label="Phone notifications" disabled={busyPush} onClick={togglePush}><i /></button>
          )}
        </span>
        <span className="np-set" title="New messages and payments while the CRM tab is in the background">
          <Monitor size={16} /><span>Desktop alerts{!notifySupported() && <small> · not in this browser</small>}</span>
          {notifySupported() && (
            <button type="button" className={`np-switch${notifyOn ? ' on' : ''}`} role="switch" aria-checked={notifyOn}
              aria-label="Desktop alerts" onClick={toggleAlerts}><i /></button>
          )}
        </span>
        <span className="np-set" title="The tone for a new message or shop notice">
          <Volume2 size={16} /><span>Sound</span>
          <button type="button" className={`np-switch${soundOn ? ' on' : ''}`} role="switch" aria-checked={soundOn}
            aria-label="Message sound" onClick={toggleSound}><i /></button>
        </span>
        <button type="button" className="np-test" onClick={testPush} disabled={push !== 'on'}>
          {push === 'on' ? <BellRing size={14} /> : <BellOff size={14} />} Send me a test notification
        </button>
        {pushMsg && <span className="np-pushmsg">{pushMsg}</span>}
      </div>
    </section>
  )
}

export default function Notifications() {
  const toast = useToast()
  const navigate = useNavigate()
  const [period, setPeriod] = useState('today')
  const [custom, setCustom] = useState(() => { const t = toIsoDate(shopNow()); return { from: t, to: t } })
  const [showCustom, setShowCustom] = useState(false)
  const [module, setModule] = useState('')
  const [activity, setActivity] = useState('')
  const [state, setState] = useState('')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [limit, setLimit] = useState(10)
  const [picked, setPicked] = useState(() => new Set())
  const [openId, setOpenId] = useState(null)
  const [sortAsc, setSortAsc] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [marking, setMarking] = useState(false)
  const [data, setData] = useState(null)
  const [isLoading, setLoading] = useState(true)
  const [isError, setError] = useState(false)
  const [isFetching, setFetching] = useState(false)
  const customBox = useRef(null)
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(t) }, [search])
  useEffect(() => { setPage(1); setPicked(new Set()) }, [period, custom, module, activity, state, q, limit, sortAsc])
  useEffect(() => {
    if (!showCustom) return undefined
    const away = (e) => { if (!customBox.current?.contains(e.target)) setShowCustom(false) }
    document.addEventListener('mousedown', away); return () => document.removeEventListener('mousedown', away)
  }, [showCustom])

  const range = rangeOf(period, custom)
  const params = { ...range, module: module || undefined, activity: activity || undefined, state: state || undefined,
    search: q || undefined, sort: sortAsc ? 'asc' : undefined }
  const paramKey = JSON.stringify([params, page, limit])

  // react-query's useQuery in PrintShop: keep the last page while loading, every 30 s, and on focus.
  const seq = useRef(0)
  const refetch = useCallback(async () => {
    const my = ++seq.current
    setFetching(true)
    try {
      const d = await printshop.notifications.feed({ ...params, page, limit })
      if (my !== seq.current) return
      setData(d); setError(false)
    } catch {
      if (my === seq.current) setError(true)
    } finally {
      if (my === seq.current) { setFetching(false); setLoading(false) }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramKey])
  useEffect(() => {
    refetch()
    const t = setInterval(() => { if (!document.hidden) refetch() }, 30000)
    const onFocus = () => refetch()
    window.addEventListener('focus', onFocus)
    window.addEventListener('crm-notif-new', onFocus)
    return () => { clearInterval(t); window.removeEventListener('focus', onFocus); window.removeEventListener('crm-notif-new', onFocus) }
  }, [refetch])

  const rows = useMemo(() => data?.rows ?? [], [data])
  const sel = rows.find((r) => r.id === openId) ?? null
  const base = data?.base || 'https://printshop.decoinkssuite.com'

  const mark = async (ids, as) => {
    setMarking(true)
    try {
      await (as === 'read' ? printshop.notifications.markRead(ids) : printshop.notifications.markUnread(ids))
      // The sidebar badge and the bell count read it again.
      window.dispatchEvent(new CustomEvent('crm-notif-changed'))
      await refetch()
      return true
    } catch (e) { toast(e?.message || 'Could not update', 'error'); return false } finally { setMarking(false) }
  }
  // Opening one reads it.
  const open = (r) => {
    setOpenId(r.id)
    if (r.read === false) mark([r.id], 'read')
  }

  // Every row in the filters, as a spreadsheet.
  const exportCsv = async () => {
    setExporting(true)
    try {
      const all = (await printshop.notifications.feed({ ...params, export: 1 })).rows
      const head = ['No.', 'Activity Title', 'Date & Time', 'Customer Name', 'SO #', 'PO #', 'Module', 'Activity', 'Previous Status', 'Current Status', 'Time Taken', 'Owner', 'Department', 'Task', 'Task Status']
      const lines = all.map((r, i) => [i + 1, r.activity, fmtFull(r.at), r.customer, r.order_number, r.po_number, r.module,
        r.activity_type === 'Task Completion' ? 'Task Completion' : r.kind, r.previous_status, r.current_status, span(r.duration_sec), r.owner, r.owner_dept,
        r.task?.taskNo, r.task ? taskLook(r.task).word : ''])
      const blob = new Blob([[head, ...lines].map((l) => l.map(csvCell).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob); a.download = `notifications-${range.from}-to-${range.to}.csv`; a.click()
      URL.revokeObjectURL(a.href)
    } catch (e) { toast(e?.message || 'Export failed', 'error') } finally { setExporting(false) }
  }

  const total = data?.total ?? 0, per = data?.limit ?? limit
  const pages = Math.max(1, Math.ceil(total / per))
  const c = data?.cards
  const cards = [
    { key: 'all', icon: Send, tone: 'blue', label: 'Total Notifications', n: c?.all, active: false, on: () => { setActivity(''); setState('') } },
    { key: 'act', icon: Layers, tone: 'violet', label: 'Activities', n: c?.activities, active: activity === 'Activity', on: () => setActivity((a) => (a === 'Activity' ? '' : 'Activity')) },
    { key: 'task', icon: CheckCircle2, tone: 'green', label: 'Task Completions', n: c?.task_completions, active: activity === 'Task Completion', on: () => setActivity((a) => (a === 'Task Completion' ? '' : 'Task Completion')) },
    { key: 'prog', icon: Hourglass, tone: 'lilac', label: 'In Progress (Current)', n: c?.in_progress, active: state === 'in_progress', on: () => setState((s) => (s === 'in_progress' ? '' : 'in_progress')) },
    { key: 'done', icon: CheckCircle2, tone: 'mint', label: 'Completed (Current)', n: c?.completed, active: state === 'completed', on: () => setState((s) => (s === 'completed' ? '' : 'completed')) },
  ]
  const allPicked = rows.length > 0 && rows.every((r) => picked.has(r.id))
  const togglePick = (id) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  // 1 2 3 4 5 … 29, sliding with the page.
  const nums = useMemo(() => {
    if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1)
    const lo = Math.max(1, Math.min(page - 2, pages - 5)), hi = Math.min(pages - 1, lo + 4)
    const list = []
    if (lo > 1) list.push(1, ...(lo > 2 ? ['…'] : []))
    for (let n = lo; n <= hi; n++) list.push(n)
    if (hi < pages - 1) list.push('…')
    list.push(pages)
    return list
  }, [page, pages])

  // PrintShop pages open in PrintShop; a Shipping Bot chat opens in the Inbox.
  const orderHref = (id) => `${base}/orders/${encodeURIComponent(id)}`
  const openLink = (link) => {
    const chat = crmChatOf(link)
    if (chat) { navigate(`/dashboard?conv=${encodeURIComponent(chat)}`); return }
    window.open(`${base}${link || ''}`, '_blank', 'noopener')
  }

  return (
    <div className="crm-shell flex h-screen overflow-hidden bg-slate-50">
      <SidebarCrm active="notifications" />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3 max-sm:px-3">
          <div className="min-w-0">
            <div className="text-[15px] font-bold text-slate-800">Notifications</div>
            <div className="truncate text-[11px] text-slate-500">Printshop notifications, your unread chats and this device’s alerts</div>
          </div>
          {/* The bell polls here too (Dashboard is not mounted on this page): new notices still
              chime and toast, and it tells this page to reload ('crm-notif-new'). */}
          <div className="flex items-center gap-2 sm:gap-4"><NotificationBell /><TopBarUser /></div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-5 max-lg:p-3">
          <div className="np">
            <header className="np-head">
              <h1>Notifications</h1>
              <p>Operational activity events and task completion notifications from across Printshop OS.</p>
            </header>

            <CrmStrip />
            {data && data.linked === false && (
              <div className="np-unlinked" role="status">Your CRM sign-in has no matching print shop account, so shop notifications cannot be shown here.</div>
            )}

            <div className="np-periods">
              {PERIODS.map((p) => {
                const Icon = p.icon
                return (
                  <button key={p.key} type="button" className={period === p.key ? 'on' : ''} onClick={() => { setPeriod(p.key); setShowCustom(false) }}>
                    <Icon size={17} />{p.label}
                  </button>
                )
              })}
              <div className="np-custom-wrap" ref={customBox}>
                <button type="button" className={period === 'custom' ? 'on' : ''} onClick={() => setShowCustom((v) => !v)} aria-expanded={showCustom}>
                  <CalendarDays size={17} />{period === 'custom' ? `${fmtDay(`${custom.from}T12:00:00`)} – ${fmtDay(`${custom.to}T12:00:00`)}` : 'Custom'}<ChevronDown size={16} />
                </button>
                {showCustom && (
                  <div className="np-custom-pop">
                    <label>From<input type="date" value={custom.from} max={custom.to} onChange={(e) => setCustom((v) => ({ ...v, from: e.target.value }))} /></label>
                    <label>To<input type="date" value={custom.to} min={custom.from} onChange={(e) => setCustom((v) => ({ ...v, to: e.target.value }))} /></label>
                    <button type="button" className="np-primary" onClick={() => { setPeriod('custom'); setShowCustom(false) }}>Apply</button>
                  </div>
                )}
              </div>
            </div>

            <section className="np-filters">
              <Select label="Module" value={module} onChange={setModule}>
                <option value="">All Modules</option>{(data?.options?.modules ?? []).map((m) => <option key={m}>{m}</option>)}
              </Select>
              <div className="np-field"><span>Activity type</span>
                <div className="np-seg" role="group" aria-label="Activity type">
                  {[['', 'All'], ['Activity', 'Activity'], ['Task Completion', 'Task Completion']].map(([v, l]) => (
                    <button key={l} type="button" className={activity === v ? 'on' : ''} onClick={() => setActivity(v)}>{l}</button>
                  ))}
                </div>
              </div>
              <Select label="Status" value={state} onChange={setState}>
                <option value="">All Statuses</option><option value="in_progress">In Progress</option><option value="completed">Completed</option>
              </Select>
            </section>

            <section className="np-tools">
              <label className="np-search"><Search size={18} /><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search notifications by customer, owner, SO #, PO #, or event..." /></label>
              <button type="button" className="np-btn" onClick={exportCsv} disabled={exporting || !total}><Download size={17} />{exporting ? 'Exporting…' : 'Export'}</button>
              <button type="button" className="np-primary" disabled={!picked.size || marking}
                onClick={async () => { if (await mark([...picked], 'read')) { setPicked(new Set()); toast('Marked as read', 'success') } }}>
                <Check size={17} /> Mark selected as read
              </button>
            </section>

            <section className="np-cards">
              {cards.map((k) => {
                const Icon = k.icon
                return (
                  <button key={k.key} type="button" className={`np-card ${k.tone}${k.active ? ' on' : ''}`} onClick={k.on} aria-pressed={k.active}>
                    <Icon size={30} strokeWidth={1.8} />
                    <span><small>{k.label}</small><b>{k.n ?? '–'}</b></span>
                  </button>
                )
              })}
            </section>

            <nav className="np-tabs"><span className="on"><Bell size={18} />All Notifications ({total})</span></nav>

            <section className="np-table-card">
              <div className="np-scroll">
                <table className="np-table">
                  <thead>
                    <tr>
                      <th className="c-chk"><input type="checkbox" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(rows.map((r) => r.id)))} aria-label="Select all on this page" /></th>
                      <th>No.</th>
                      <th>Activity Title</th>
                      <th><button type="button" className="np-sort" onClick={() => setSortAsc((v) => !v)} aria-label="Sort by date">Date &amp; Time <ArrowDown size={14} className={sortAsc ? 'up' : ''} /></button></th>
                      <th>Customer Name</th><th>SO #</th><th>PO #</th><th>Module</th><th>Activity</th>
                      <th>Previous Status</th><th>Current Status</th><th>Time Taken</th><th>Owner</th>
                    </tr>
                  </thead>
                  <tbody>
                    {isLoading && <tr><td colSpan={13} className="np-empty">Loading notifications…</td></tr>}
                    {!isLoading && isError && <tr><td colSpan={13} className="np-empty">Notifications could not be loaded. <button type="button" onClick={() => refetch()}>Try again</button></td></tr>}
                    {!isLoading && !isError && !rows.length && <tr><td colSpan={13} className="np-empty">No notifications in this period.</td></tr>}
                    {rows.map((r, i) => (
                      <tr key={r.id} className={`${r.id === sel?.id ? 'sel' : ''}${r.read === false ? ' unread' : ''}`} onClick={() => open(r)}>
                        <td className="c-chk" onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={picked.has(r.id)} onChange={() => togglePick(r.id)} aria-label="Select" /></td>
                        <td className="np-no" data-label="No.">{(page - 1) * per + i + 1}</td>
                        <td className="np-title" title={r.title}>{r.read === false && <i className="np-dot" aria-label="Unread" />}{r.activity}{r.task && <TaskChip task={r.task} />}</td>
                        <td className="np-when" data-label="Date & Time">{fmtFull(r.at)}</td>
                        <td className="np-cust" title={r.customer || undefined} data-label="Customer Name">{r.customer || <i className="np-none">{noCustomer(r)}</i>}</td>
                        <td data-label="SO #">{r.order_id && r.order_number
                          ? <a className="np-link" href={orderHref(r.order_id)} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>{r.order_number}</a>
                          : (r.order_number || '—')}</td>
                        <td className="np-po" title={r.po_number || undefined} data-label="PO #">{r.po_number || '—'}</td>
                        <td data-label="Module"><ModuleChip name={r.module} /></td>
                        <td data-label="Activity"><ActivityChip row={r} /></td>
                        <td className="np-status" data-label="Previous Status">{r.previous_status || '—'}</td>
                        <td className="np-status" data-label="Current Status">{r.current_status || '—'}</td>
                        <td className="np-took" data-label="Time Taken">{span(r.duration_sec)}</td>
                        <td className="np-owner" data-label="Owner"><span><b title={r.owner || undefined}>{r.owner || '—'}</b>{r.owner_dept && <small>({r.owner_dept})</small>}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {isFetching && !isLoading && <div className="np-refreshing" aria-hidden />}
            </section>

            <footer className="np-foot">
              <span className="np-showing">{total ? `Showing ${(page - 1) * per + 1}–${Math.min(page * per, total)} of ${total} notifications` : 'Nothing to show'}</span>
              <span className="np-grow" />
              <label className="np-per">Rows per page:
                <span className="np-select"><select value={limit} onChange={(e) => setLimit(Number(e.target.value))} aria-label="Rows per page">
                  {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n}</option>)}</select><ChevronDown size={15} /></span>
              </label>
              <nav className="np-pages" aria-label="Pages">
                <button type="button" disabled={page <= 1} onClick={() => setPage(1)} aria-label="First page"><ChevronsLeft size={17} /></button>
                <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label="Previous page"><ChevronLeft size={17} /></button>
                {nums.map((n, i) => (n === '…'
                  ? <em key={`e${i}`}>…</em>
                  : <button key={n} type="button" className={n === page ? 'on' : ''} onClick={() => setPage(n)} aria-current={n === page ? 'page' : undefined}>{n}</button>))}
                <button type="button" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} aria-label="Next page"><ChevronRight size={17} /></button>
                <button type="button" disabled={page >= pages} onClick={() => setPage(pages)} aria-label="Last page"><ChevronsRight size={17} /></button>
              </nav>
            </footer>

            {sel && <>
              <div className="np-backdrop" onClick={() => setOpenId(null)} aria-hidden />
              <Detail row={sel} base={base} orderHref={orderHref} openLink={openLink} onClose={() => setOpenId(null)}
                onUnread={() => { mark([sel.id], 'unread'); setOpenId(null) }} />
            </>}
          </div>
        </div>
      </div>
    </div>
  )
}

function Detail({ row, base, orderHref, openLink, onClose, onUnread }) {
  // PrintShop reads GET /order-trail/:id; the CRM's bridge computes the same trail (orderTrailView).
  const [trail, setTrail] = useState(null)
  useEffect(() => {
    setTrail(null)
    if (!row.order_id) return undefined
    let on = true
    printshop.notifications.order(row.order_id).then((d) => { if (on) setTrail(d || { steps: [] }) }).catch(() => { if (on) setTrail({ steps: [] }) })
    return () => { on = false }
  }, [row.order_id])
  useEffect(() => {
    const esc = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', esc); return () => document.removeEventListener('keydown', esc)
  }, [onClose])
  const steps = (trail?.steps ?? []).filter((s) => s.state === 'done' && s.at && !s.incomplete && !s.na)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 4)
  const channel = (row.channels || [])[0]
  const order = trail?.order
  return (
    <aside className="np-detail" aria-label="Notification details" role="dialog">
      <header><h2>Notification Details</h2><button type="button" onClick={onClose} aria-label="Close"><X size={20} /></button></header>
      <div className="np-d-top">
        <span className="np-d-meta"><ModuleChip name={row.module} /><ActivityChip row={row} /></span>
        <h3>{row.activity}</h3>
        <time>{fmtFull(row.at)}</time>
        {row.description && <p>{row.description}</p>}
      </div>

      {(row.previous_status || row.current_status) && (
        <section className="np-box">
          <h4>Status Change</h4>
          <div className="np-change">
            <span className="np-st grey big">{row.previous_status || '—'}</span>
            <ArrowRight size={18} />
            <span className={`np-st ${toneOf(row.current_status)} big`}>{row.current_status || '—'}</span>
          </div>
          <dl className="np-kv"><dt>Time Taken</dt><dd>{span(row.duration_sec)}</dd>
            <dt>State</dt><dd>{row.state === 'completed' ? 'Completed' : 'In Progress'}</dd></dl>
        </section>
      )}

      {row.order_number ? (
        <section className="np-box">
          <h4>Order Information</h4>
          <dl className="np-kv">
            <dt>SO #</dt><dd>{row.order_id ? <a className="np-link" href={orderHref(row.order_id)} target="_blank" rel="noopener noreferrer">{row.order_number}</a> : row.order_number}</dd>
            <dt>Customer</dt><dd>{order?.customer_name || row.customer || '—'}</dd>
            <dt>PO #</dt><dd>{row.po_number || order?.po_numbers || '—'}</dd>
            <dt>Order Type</dt><dd>{order?.product_type || '—'}</dd>
            <dt>Order Date</dt><dd>{order?.order_date ? fmtDay(`${String(order.order_date).slice(0, 10)}T12:00:00`) : '—'}</dd>
          </dl>
        </section>
      ) : row.reference && (
        <section className="np-box">
          <h4>Reference</h4>
          <dl className="np-kv"><dt>Record</dt><dd>{row.reference}</dd>{row.customer && <><dt>Customer</dt><dd>{row.customer}</dd></>}</dl>
        </section>
      )}

      <section className="np-box">
        <h4>Owner</h4>
        <div className="np-row">
          <span className="np-person"><Avatar name={row.owner} /><span><b>{row.owner || 'System'}</b><small>{row.owner_dept || row.source || 'System'}</small></span></span>
          <time>{fmtFull(row.at)}</time>
        </div>
      </section>

      <TaskSection row={row} base={base} />

      {row.recipients.length > 0 && (
        <section className="np-box">
          <h4>Recipients ({row.recipients.length})</h4>
          <ul className="np-recips">
            {row.recipients.map((p, i) => (
              <li key={i}>
                <span className="np-person"><Avatar name={p.name} soft /><span><b>{p.name}</b><small>{p.kind}{p.role ? ` · ${p.role}` : ''}</small></span></span>
                <span className="np-chan">{p.kind === 'Customer'
                  ? (channel && /chat|whatsapp|sms/i.test(channel) ? <><MessageSquare size={15} /> Chat</> : <><Mail size={15} /> Email</>)
                  : <><Bell size={15} /> In-app</>}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="np-box">
        <h4>Message</h4>
        <div className="np-msg">{row.message || [row.title, row.description].filter(Boolean).join('\n')}</div>
      </section>

      {row.order_id && (
        <section className="np-box">
          <h4>Order Trail</h4>
          {steps.length ? (
            <ol className="np-trail">
              {steps.map((s, i) => (
                <li key={s.stage} className={i === 0 ? 'now' : ''}>
                  <i /><b>{s.label || s.stage}</b>
                  <time>{s.date_only ? fmtDay(`${s.at.slice(0, 10)}T12:00:00`) : fmtFull(s.at)}</time>
                  <small>{s.owner || 'System'}</small>
                </li>
              ))}
            </ol>
          ) : <p className="np-none">{trail ? 'No steps recorded yet.' : 'Loading the order’s trail…'}</p>}
        </section>
      )}

      <div className="np-d-actions">
        {row.read === true && <button type="button" className="np-btn" onClick={onUnread}><Mail size={16} /> Mark as unread</button>}
        {/* A Shipping Bot notice names its chat: that opens here, whether or not it also has an order. */}
        {crmChatOf(row.link) && <button type="button" className="np-cta" onClick={() => openLink(row.link)}><MessageSquare size={17} /> Open chat</button>}
        {row.order_id
          ? <a className={crmChatOf(row.link) ? 'np-btn np-task-open' : 'np-cta'} href={orderHref(row.order_id)} target="_blank" rel="noopener noreferrer"><ExternalLink size={17} /> View full order</a>
          : row.link && !crmChatOf(row.link) && <button type="button" className="np-cta" onClick={() => openLink(row.link)}><ExternalLink size={17} /> Open where it happened</button>}
      </div>
    </aside>
  )
}

// ── Task Management ─────────────────────────────────────────────────────────
// PrintShop makes the task through its own backend with Task Management's
// integration secret (orderTrail.taskApp.js), idempotent on the notification's
// key, and reads the task back the same way. The CRM holds neither that secret
// nor a way to find a task by that key, so it cannot promise the same "one task
// per notification" — the button stays off and says where to make it.
const TASK_OFF = 'Tasks from notifications are made in PrintShop — the CRM cannot reach Task Management’s notification link, so it could make a second task for the same notification.'
function TaskSection({ row, base }) {
  const t = row.task
  return (
    <section className="np-box">
      <h4>Task Management</h4>
      {t && !t.removed && <TaskChip task={t} />}
      {t?.removed && <p className="np-none">Its task {t.taskNo} was deleted in Task Management.</p>}
      <p className="np-none">Needs someone to act on it? Make it a task — it goes to Task Management with an owner and a deadline, and its progress shows here.</p>
      <span title={TASK_OFF}>
        <button type="button" className="np-btn np-task-open" style={{ width: '100%' }} disabled aria-describedby={`np-task-off-${row.id}`}><ClipboardPlus size={16} /> Create task</button>
      </span>
      <p className="np-task-note" id={`np-task-off-${row.id}`}>Not available in the CRM yet. <a href={`${base}/notifications`} target="_blank" rel="noopener noreferrer">Create it in PrintShop</a>.</p>
    </section>
  )
}
