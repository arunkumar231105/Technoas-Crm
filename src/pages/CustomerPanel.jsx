// Customer Panel (owner's mockup, 14 Nov 2026) — har customer ek row: kis stage par hai,
// kitna garam hai, aur kitni der se hamare jawab ka intezar kar raha hai.
//
// Data /api/customer-panel se (server/index.js). Stage likha hua nahi, nikala jata hai —
// Printshop me quote/invoice/order aur agent ke tags se. Agent ko sirf apni chats dikhti
// hain, inbox wala hi qaida. Row par click = wahi chat inbox me khulti hai.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import SidebarCrm from '../components/SidebarCrm.jsx'
import TopBarUser from '../components/TopBarUser.jsx'
import { useToast } from '../components/ToastContext.jsx'
import { api } from '../lib/api.js'

const DAY = 86400000
const RANGES = [
  { key: 'today', label: 'Today', since: () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime() } },
  { key: '7d', label: 'Last 7 Days', since: () => Date.now() - 7 * DAY },
  { key: '30d', label: 'Last 30 Days', since: () => Date.now() - 30 * DAY },
  { key: '90d', label: 'Last 90 Days', since: () => Date.now() - 90 * DAY },
  { key: 'all', label: 'All Time', since: () => 0 },
]
const SORTS = [
  { key: 'latest', label: 'Latest' },
  { key: 'waiting', label: 'Waiting longest' },
  { key: 'oldest', label: 'Oldest' },
  { key: 'name', label: 'Name A–Z' },
]
const STAGE_STYLE = {
  New: 'bg-slate-100 text-slate-700', Contacted: 'bg-sky-100 text-sky-700', 'Follow-up': 'bg-violet-100 text-violet-700',
  Mockup: 'bg-fuchsia-100 text-fuchsia-700', Quotation: 'bg-amber-100 text-amber-800', Payment: 'bg-rose-100 text-rose-700',
  Paid: 'bg-emerald-100 text-emerald-700', Production: 'bg-teal-100 text-teal-700',
}
const TEMP_STYLE = { hot: 'bg-red-100 text-red-600', warm: 'bg-orange-100 text-orange-600', cold: 'bg-blue-100 text-blue-600' }
const TEMP_LABEL = { hot: 'Hot', warm: 'Warm', cold: 'Cold', none: 'Not set' }

const LS = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v) } catch { return d } }
const saveLS = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* private window */ } }

// 2h 42m · 18m · 3d 4h
function waitText(sec) {
  if (sec == null) return '—'
  const m = Math.floor(sec / 60)
  if (m < 1) return '<1m'
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${m % 60}m`
  return `${Math.floor(h / 24)}d ${h % 24}h`
}
// Mockup ke rang: 1 ghante tak hara, 2 tak peela, us ke baad laal.
const waitTone = (sec) => (sec == null ? 'bg-slate-100 text-slate-400' : sec < 3600 ? 'bg-emerald-50 text-emerald-700' : sec < 7200 ? 'bg-amber-50 text-amber-700' : 'bg-red-50 text-red-600')

function useOutside(ref, onAway) {
  useEffect(() => {
    const f = (e) => { if (ref.current && !ref.current.contains(e.target)) onAway() }
    document.addEventListener('mousedown', f)
    return () => document.removeEventListener('mousedown', f)
  }, [ref, onAway])
}

const Chevron = () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>
function Icon({ d, size = 16 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{d}</svg>
}

// Toolbar ka ek button + uske neeche khulne wala dibba.
function Pop({ label, active, children, icon, width = 'w-64', align = 'left' }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useOutside(ref, () => setOpen(false))
  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
        className={`inline-flex h-10 items-center gap-2 rounded-xl border px-3 text-sm font-medium transition ${active ? 'border-brand-300 bg-brand-50 text-brand-700' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`}>
        {icon}{label}<Chevron />
      </button>
      {open && (
        <div className={`absolute z-30 mt-1.5 ${width} ${align === 'right' ? 'right-0' : 'left-0'} max-h-[60vh] overflow-y-auto rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl`}>
          {typeof children === 'function' ? children(() => setOpen(false)) : children}
        </div>
      )}
    </div>
  )
}
function Check({ on, label, count, onClick, dot }) {
  return (
    <button type="button" onClick={onClick} className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm ${on ? 'bg-brand-50 text-brand-700' : 'text-slate-700 hover:bg-slate-50'}`}>
      <span className={`grid h-4 w-4 shrink-0 place-items-center rounded border ${on ? 'border-brand-500 bg-brand-500 text-white' : 'border-slate-300'}`}>
        {on && <Icon size={11} d={<path d="M20 6 9 17l-5-5" />} />}
      </span>
      {dot && <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: dot }} />}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count != null && <span className="text-xs text-slate-400">{count}</span>}
    </button>
  )
}
const toggle = (set, v) => { const n = new Set(set); if (n.has(v)) n.delete(v); else n.add(v); return n }

function ChannelBadge({ channel }) {
  if (channel === 'Instagram') return <span className="absolute -bottom-0.5 -right-0.5 grid h-5 w-5 place-items-center rounded-full bg-gradient-to-br from-amber-400 via-rose-500 to-fuchsia-600 text-white ring-2 ring-white" title="Instagram"><Icon size={10} d={<><rect x="3" y="3" width="18" height="18" rx="5" /><circle cx="12" cy="12" r="4" /></>} /></span>
  if (channel === 'Facebook') return <span className="absolute -bottom-0.5 -right-0.5 grid h-5 w-5 place-items-center rounded-full bg-blue-600 text-white ring-2 ring-white" title="Facebook Messenger"><svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.36 2 2 6.13 2 11.7c0 2.91 1.19 5.44 3.14 7.17.16.14.26.35.27.57l.05 1.78c.02.57.6.94 1.12.71l1.99-.88c.17-.07.35-.09.53-.04.91.25 1.88.38 2.8.38 5.64 0 10-4.13 10-9.7C22 6.13 17.64 2 12 2zm6 7.46-2.94 4.66c-.47.74-1.47.93-2.18.41l-2.34-1.75a.6.6 0 0 0-.72 0l-3.16 2.4c-.42.32-.97-.18-.69-.63l2.94-4.66c.47-.74 1.47-.93 2.18-.41l2.34 1.75c.21.16.51.16.72 0l3.16-2.4c.42-.32.97.18.69.63z" /></svg></span>
  if (channel === 'WhatsApp') return <span className="absolute -bottom-0.5 -right-0.5 grid h-5 w-5 place-items-center rounded-full bg-emerald-500 text-[9px] font-bold text-white ring-2 ring-white" title="WhatsApp">W</span>
  return null
}
function Avatar({ r }) {
  const [broken, setBroken] = useState(false)
  const initials = r.initials || String(r.name || '?').split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase()
  return (
    <div className="relative shrink-0">
      {r.avatar_url && !broken
        ? <img src={r.avatar_url} alt="" referrerPolicy="no-referrer" loading="lazy" onError={() => setBroken(true)} className="h-11 w-11 rounded-full object-cover" />
        : <span className={`grid h-11 w-11 place-items-center rounded-full text-sm font-bold ${r.avatar_bg || 'bg-violet-100 text-violet-700'}`}>{initials}</span>}
      <ChannelBadge channel={r.channel} />
    </div>
  )
}

export default function CustomerPanel() {
  const navigate = useNavigate()
  const toast = useToast()
  const [range, setRange] = useState(() => LS('cp.range', '7d'))
  const [tags, setTags] = useState(() => new Set(LS('cp.tags', [])))
  const [channels, setChannels] = useState(() => new Set(LS('cp.channels', [])))
  const [stages, setStages] = useState(() => new Set(LS('cp.stages', [])))
  const [temps, setTemps] = useState(() => new Set(LS('cp.temps', [])))
  const [waiting, setWaiting] = useState(() => LS('cp.waiting', false))
  const [status, setStatus] = useState(() => LS('cp.status', 'active'))
  const [sort, setSort] = useState(() => LS('cp.sort', 'latest'))
  const [limit, setLimit] = useState(() => LS('cp.limit', 10))
  const [showFilters, setShowFilters] = useState(() => LS('cp.showFilters', true))
  const [showWait, setShowWait] = useState(() => LS('cp.showWait', true))
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [fetchedAt, setFetchedAt] = useState(Date.now())
  const [, tick] = useState(0)
  const [picked, setPicked] = useState(() => new Set())
  const [users, setUsers] = useState([])
  const [assignTo, setAssignTo] = useState('')
  const [busy, setBusy] = useState(false)
  const [menuFor, setMenuFor] = useState(null)

  // Har chunav yaad — agent kal wapas aaye to wahi nazar mile.
  useEffect(() => { saveLS('cp.range', range); saveLS('cp.tags', [...tags]); saveLS('cp.channels', [...channels]); saveLS('cp.stages', [...stages]); saveLS('cp.temps', [...temps]); saveLS('cp.waiting', waiting); saveLS('cp.status', status); saveLS('cp.sort', sort); saveLS('cp.limit', limit); saveLS('cp.showFilters', showFilters); saveLS('cp.showWait', showWait) },
    [range, tags, channels, stages, temps, waiting, status, sort, limit, showFilters, showWait])
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(t) }, [search])
  useEffect(() => { setPage(1); setPicked(new Set()) }, [range, tags, channels, stages, temps, waiting, status, sort, limit, q])

  const params = useMemo(() => {
    const p = new URLSearchParams()
    const since = (RANGES.find((r) => r.key === range) || RANGES[1]).since()
    if (since) p.set('since', String(since))
    if (tags.size) p.set('tags', [...tags].join(','))
    if (channels.size) p.set('channel', [...channels].join(','))
    if (stages.size) p.set('stage', [...stages].join(','))
    if (temps.size) p.set('temp', [...temps].join(','))
    if (waiting) p.set('waiting', '1')
    if (status !== 'active') p.set('status', status)
    if (q) p.set('q', q)
    p.set('sort', sort); p.set('limit', String(limit)); p.set('page', String(page))
    return p.toString()
  }, [range, tags, channels, stages, temps, waiting, status, q, sort, limit, page])

  const load = (quiet = false) => {
    if (!quiet) setLoading(true)
    return api.get(`/api/customer-panel?${params}`)
      .then((d) => { setData(d); setError(''); setFetchedAt(Date.now()) })
      .catch((e) => setError(e.message || 'Could not load customers'))
      .finally(() => setLoading(false))
  }
  useEffect(() => { load() }, [params]) // eslint-disable-line react-hooks/exhaustive-deps
  // Har 30 second taaza; intezar ki ghadi har minute aage chalti hai.
  useEffect(() => { const t = setInterval(() => load(true), 30000); return () => clearInterval(t) }, [params]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 60000); return () => clearInterval(t) }, [])
  useEffect(() => { if (data?.canAssign && !users.length) api.get('/api/users').then((u) => setUsers(Array.isArray(u) ? u : u?.users || [])).catch(() => {}) }, [data?.canAssign]) // eslint-disable-line react-hooks/exhaustive-deps

  const rows = data?.rows || []
  const total = data?.total || 0
  const pages = data?.pages || 1
  const facets = data?.facets || {}
  const flags = data?.flags || []
  const flagOf = (id) => flags.find((f) => f.id === id)
  const liveWait = (sec) => (sec == null ? null : sec + Math.floor((Date.now() - fetchedAt) / 1000))
  const allPicked = rows.length > 0 && rows.every((r) => picked.has(r.id))
  const rangeLabel = (RANGES.find((r) => r.key === range) || RANGES[1]).label
  const filterCount = stages.size + temps.size + (waiting ? 1 : 0) + (status !== 'active' ? 1 : 0)
  const openChat = (id) => navigate(`/dashboard?conv=${encodeURIComponent(id)}`)

  const nums = useMemo(() => {
    if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1)
    const set = new Set([1, 2, page - 1, page, page + 1, pages - 1, pages].filter((n) => n >= 1 && n <= pages))
    const list = [...set].sort((a, b) => a - b), out = []
    list.forEach((n, i) => { if (i && n - list[i - 1] > 1) out.push('…'); out.push(n) })
    return out
  }, [page, pages])

  const bulkAssign = async () => {
    if (!assignTo || !picked.size) return
    const who = users.find((u) => String(u.id) === assignTo)
    if (!window.confirm(`Assign ${picked.size} chat${picked.size === 1 ? '' : 's'} to ${who?.name || 'this agent'}? This replaces their current assignment.`)) return
    setBusy(true)
    let ok = 0
    for (const id of picked) {
      try { await api.post(`/api/conversations/${encodeURIComponent(id)}/assign`, { userIds: [assignTo] }); ok++ } catch { /* counted below */ }
    }
    setBusy(false)
    toast(`${ok} of ${picked.size} assigned to ${who?.name || 'agent'}`, ok === picked.size ? 'success' : 'error')
    setPicked(new Set()); load(true)
  }

  const chip = 'inline-flex items-center rounded-full px-2.5 py-0.5 text-[12px] font-semibold'
  return (
    <div className="crm-shell grid h-screen overflow-hidden">
      <SidebarCrm active="customer-panel" />
      <div className="flex h-screen flex-col overflow-hidden">
        <header className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3 text-slate-700">
            <span className="hidden h-9 w-9 place-items-center rounded-lg bg-brand-50 text-brand-600 sm:grid">
              <Icon size={18} d={<><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87" /><path d="M16 3.13a4 4 0 0 1 0 7.75" /></>} />
            </span>
            <div className="min-w-0">
              <h1 className="truncate text-lg font-bold leading-tight">Customer Panel</h1>
              <p className="hidden truncate text-[11px] text-slate-500 sm:block">Every customer at a glance — their stage, how warm they are, and how long they have waited for a reply.</p>
            </div>
          </div>
          <TopBarUser />
        </header>

        <main className="nice-scroll flex-1 overflow-y-auto bg-slate-50 p-3 sm:p-5">
          <div className="mx-auto max-w-6xl space-y-3">
            {/* Toolbar */}
            <div className="flex flex-wrap items-center gap-2">
              {showFilters && (<>
                <Pop label={<span>Date Range: <b className="text-brand-700">{rangeLabel}</b></span>} active icon={<Icon d={<><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>} />}>
                  {(close) => RANGES.map((r) => (
                    <Check key={r.key} on={range === r.key} label={r.label} onClick={() => { setRange(r.key); close() }} />
                  ))}
                </Pop>
                <Pop label={tags.size ? `Tags (${tags.size})` : 'Tags'} active={tags.size > 0} icon={<Icon d={<><path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" /><circle cx="7" cy="7" r="1.5" /></>} />}>
                  {flags.length ? flags.map((f) => (
                    <Check key={f.id} on={tags.has(f.id)} label={f.name} dot={f.color} count={facets.tags?.[f.id] || 0} onClick={() => setTags((s) => toggle(s, f.id))} />
                  )) : <p className="px-2 py-1.5 text-sm text-slate-400">No tags yet</p>}
                  {tags.size > 0 && <button type="button" onClick={() => setTags(new Set())} className="mt-1 w-full rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold text-slate-500 hover:bg-slate-50">Clear tags</button>}
                </Pop>
                <Pop label={channels.size ? `Channel (${channels.size})` : 'Channel'} active={channels.size > 0} width="w-56" icon={<Icon d={<><path d="m12 2 10 5-10 5L2 7z" /><path d="m2 17 10 5 10-5" /><path d="m2 12 10 5 10-5" /></>} />}>
                  {Object.keys(facets.channel || {}).filter((c) => c !== 'none').length
                    ? Object.entries(facets.channel || {}).filter(([c]) => c !== 'none').map(([c, n]) => (
                      <Check key={c} on={channels.has(c)} label={c === 'Facebook' ? 'Facebook Messenger' : c} count={n} onClick={() => setChannels((s) => toggle(s, c))} />
                    ))
                    : <p className="px-2 py-1.5 text-sm text-slate-400">No channels in this range</p>}
                </Pop>
                <Pop label={filterCount ? `Filters (${filterCount})` : 'Filters'} active={filterCount > 0} width="w-72" icon={<Icon d={<path d="M22 3H2l8 9.46V19l4 2v-8.54z" />} />}>
                  <p className="px-2.5 pb-1 pt-1 text-[11px] font-bold uppercase tracking-wide text-slate-400">Stage</p>
                  {(data?.stages || []).map((s) => (
                    <Check key={s} on={stages.has(s)} label={s} count={facets.stage?.[s] || 0} onClick={() => setStages((x) => toggle(x, s))} />
                  ))}
                  <p className="px-2.5 pb-1 pt-2 text-[11px] font-bold uppercase tracking-wide text-slate-400">Temperature</p>
                  {['hot', 'warm', 'cold', 'none'].map((t) => (
                    <Check key={t} on={temps.has(t)} label={TEMP_LABEL[t]} count={facets.temperature?.[t] || 0} onClick={() => setTemps((x) => toggle(x, t))} />
                  ))}
                  <p className="px-2.5 pb-1 pt-2 text-[11px] font-bold uppercase tracking-wide text-slate-400">Reply</p>
                  <Check on={waiting} label="Waiting for our reply" count={facets.waiting || 0} onClick={() => setWaiting((v) => !v)} />
                  <p className="px-2.5 pb-1 pt-2 text-[11px] font-bold uppercase tracking-wide text-slate-400">Show</p>
                  {[['active', 'Active customers'], ['closed', 'Converted, spam, unsubscribed'], ['all', 'Everyone']].map(([k, l]) => (
                    <Check key={k} on={status === k} label={l} onClick={() => setStatus(k)} />
                  ))}
                  {filterCount > 0 && <button type="button" onClick={() => { setStages(new Set()); setTemps(new Set()); setWaiting(false); setStatus('active') }} className="mt-1 w-full rounded-lg px-2.5 py-1.5 text-left text-xs font-semibold text-slate-500 hover:bg-slate-50">Clear filters</button>}
                </Pop>
              </>)}
              <button type="button" onClick={() => setShowFilters((v) => !v)} className="ml-auto inline-flex h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 hover:bg-slate-50">
                <Icon d={showFilters ? <><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" /><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68" /><path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61" /><path d="m2 2 20 20" /></> : <><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7z" /><circle cx="12" cy="12" r="3" /></>} />
                {showFilters ? 'Hide Filters' : 'Show Filters'}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="relative min-w-[220px] flex-1">
                <span className="pointer-events-none absolute inset-y-0 left-3 grid place-items-center text-slate-400"><Icon d={<><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></>} /></span>
                <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search customer by name or phone…"
                  className="h-10 w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20" />
              </label>
              <label className="inline-flex h-10 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-600">
                Sort by:
                <select value={sort} onChange={(e) => setSort(e.target.value)} className="bg-transparent font-semibold text-slate-800 outline-none" aria-label="Sort by">
                  {SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                </select>
              </label>
            </div>

            {/* Kuch chune hon to kaam ki patti */}
            {picked.size > 0 && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-brand-200 bg-brand-50 px-3 py-2 text-sm">
                <b className="text-brand-800">{picked.size} selected</b>
                {data?.canAssign && (<>
                  <span className="text-slate-500">Assign to</span>
                  <select value={assignTo} onChange={(e) => setAssignTo(e.target.value)} className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-sm" aria-label="Assign to agent">
                    <option value="">Choose agent…</option>
                    {users.map((u) => <option key={u.id} value={u.id}>{u.name || u.email}</option>)}
                  </select>
                  <button type="button" disabled={!assignTo || busy} onClick={bulkAssign} className="h-8 rounded-lg bg-brand-600 px-3 font-semibold text-white hover:bg-brand-700 disabled:opacity-50">{busy ? 'Assigning…' : 'Assign'}</button>
                </>)}
                <button type="button" onClick={() => setPicked(new Set())} className="ml-auto text-xs font-semibold text-slate-500 hover:underline">Clear selection</button>
              </div>
            )}

            {/* Table */}
            <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
              <div className="flex items-center gap-3 border-b border-slate-200 bg-slate-50/70 px-3 py-2.5 sm:px-4">
                <input type="checkbox" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(rows.map((r) => r.id)))} aria-label="Select all on this page" className="h-4 w-4 accent-brand-600" />
                <span className="flex-1 text-sm font-semibold text-slate-700">Customer</span>
                <WaitHeader shown={showWait} onToggle={() => setShowWait((v) => !v)} />
                <span className="w-8" />
              </div>
              {error && <div className="px-4 py-6 text-center text-sm text-rose-600">{error} <button type="button" onClick={() => load()} className="font-semibold underline">Try again</button></div>}
              {!error && loading && !data && <div className="px-4 py-10 text-center text-sm text-slate-400">Loading customers…</div>}
              {!error && data && !rows.length && <div className="px-4 py-10 text-center text-sm text-slate-400">No customers match these filters.</div>}
              {rows.map((r) => {
                const w = liveWait(r.waiting_sec)
                return (
                  <div key={r.id} onClick={() => openChat(r.id)} className={`group flex cursor-pointer items-center gap-3 border-b border-slate-100 px-3 py-2.5 last:border-0 hover:bg-slate-50 sm:px-4 ${picked.has(r.id) ? 'bg-brand-50/50' : ''}`}>
                    <input type="checkbox" checked={picked.has(r.id)} onClick={(e) => e.stopPropagation()} onChange={() => setPicked((s) => toggle(s, r.id))} aria-label={`Select ${r.name}`} className="h-4 w-4 shrink-0 accent-brand-600" />
                    <Avatar r={r} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <span className={`truncate text-[15px] ${r.unread ? 'font-bold text-slate-900' : 'font-semibold text-slate-800'}`}>{r.name}</span>
                        {r.unread > 0 && <span className="grid h-5 min-w-5 place-items-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">{r.unread}</span>}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <span className={`${chip} ${STAGE_STYLE[r.stage] || STAGE_STYLE.New}`} title="Stage — from Printshop and the chat's tags">{r.stage}</span>
                        {r.temperature && <span className={`${chip} ${TEMP_STYLE[r.temperature]}`}>{TEMP_LABEL[r.temperature]}</span>}
                        {r.tags.filter((t) => !['hot-lead', 'cold-lead'].includes(t)).slice(0, 2).map((t) => {
                          const f = flagOf(t)
                          return f ? <span key={t} className={`${chip} bg-white ring-1 ring-inset`} style={{ color: f.color, '--tw-ring-color': `${f.color}55` }}>{f.name}</span> : null
                        })}
                        {r.assigned.length > 0 && <span className="text-[11.5px] text-slate-400">· {r.assigned.join(', ')}</span>}
                      </div>
                      {r.last_preview && <p className="mt-1 truncate text-[12px] text-slate-500">{r.last_dir === 'out' && <b className="font-semibold text-slate-400">You: </b>}{r.last_preview}</p>}
                    </div>
                    {showWait && (
                      <span className={`inline-flex shrink-0 items-center justify-center gap-1 rounded-full px-2 py-1 text-xs font-bold sm:w-[118px] sm:gap-1.5 sm:px-3 sm:py-1.5 sm:text-sm ${waitTone(w)}`} title={w == null ? 'Nothing waiting — we replied last' : 'Waiting for our reply'}>
                        <span className="hidden sm:inline"><Icon size={15} d={<><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></>} /></span>{waitText(w)}
                      </span>
                    )}
                    <div className="relative w-8 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <button type="button" onClick={() => setMenuFor(menuFor === r.id ? null : r.id)} aria-label={`Actions for ${r.name}`} className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="12" cy="19" r="2" /></svg>
                      </button>
                      {menuFor === r.id && <RowMenu r={r} onClose={() => setMenuFor(null)} onOpen={() => openChat(r.id)} />}
                    </div>
                  </div>
                )
              })}
            </div>

            {/* Pages */}
            <div className="flex flex-wrap items-center justify-between gap-3 px-1">
              <span className="text-sm text-slate-600">{total ? `${(page - 1) * limit + 1}–${Math.min(page * limit, total)} of ${total}` : '0 customers'}</span>
              <div className="flex items-center gap-1.5">
                <select value={limit} onChange={(e) => setLimit(Number(e.target.value))} className="mr-2 h-9 rounded-lg border border-slate-200 bg-white px-2 text-sm" aria-label="Rows per page">
                  {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n} / page</option>)}
                </select>
                <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="grid h-9 w-9 place-items-center rounded-lg border border-slate-200 bg-white disabled:opacity-40" aria-label="Previous page"><Icon d={<path d="m15 18-6-6 6-6" />} /></button>
                {nums.map((n, i) => n === '…'
                  ? <span key={`e${i}`} className="px-1 text-slate-400">…</span>
                  : <button key={n} type="button" onClick={() => setPage(n)} aria-current={n === page ? 'page' : undefined}
                    className={`h-9 min-w-9 rounded-lg px-2 text-sm font-semibold ${n === page ? 'bg-brand-600 text-white' : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`}>{n}</button>)}
                <button type="button" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} className="grid h-9 w-9 place-items-center rounded-lg border border-slate-200 bg-white disabled:opacity-40" aria-label="Next page"><Icon d={<path d="m9 18 6-6-6-6" />} /></button>
              </div>
            </div>
          </div>
        </main>
      </div>
    </div>
  )
}

// "Unreplied For" ka sar — mockup jaisa chhota menu: dikhao / chhupao.
function WaitHeader({ shown, onToggle }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useOutside(ref, () => setOpen(false))
  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-sm font-semibold ${shown ? 'bg-brand-100 text-brand-800' : 'text-slate-500 hover:bg-slate-100'}`}>
        Unreplied For <Chevron />
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1.5 w-56 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
          <Check on={shown} label="Show Unreplied For" onClick={() => { if (!shown) onToggle(); setOpen(false) }} />
          <Check on={!shown} label="Hide Unreplied For" onClick={() => { if (shown) onToggle(); setOpen(false) }} />
          <p className="px-2.5 pt-1.5 text-[11px] text-slate-400">How long the customer's last message has waited for our reply.</p>
        </div>
      )}
    </div>
  )
}

function RowMenu({ r, onClose, onOpen }) {
  const ref = useRef(null)
  useOutside(ref, onClose)
  const psid = String(r.id).includes(':') ? String(r.id).split(':')[1] : null
  const copy = (t) => { try { navigator.clipboard.writeText(t) } catch { /* no clipboard */ } onClose() }
  const item = 'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-50'
  return (
    <div ref={ref} className="absolute right-0 z-30 mt-1 w-52 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
      <button type="button" className={item} onClick={() => { onClose(); onOpen() }}>Open chat</button>
      {r.channel === 'Facebook' && psid && (
        <a className={item} href="https://business.facebook.com/latest/inbox/all" target="_blank" rel="noopener noreferrer" onClick={onClose}>Open Business Suite inbox</a>
      )}
      <button type="button" className={item} onClick={() => copy(r.name)}>Copy name</button>
    </div>
  )
}
