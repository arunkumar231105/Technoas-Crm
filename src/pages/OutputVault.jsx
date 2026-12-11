// Output Vault (owner ka mockup, 18 Nov 2026; shell 21 Nov 2026) — customer ko jo bhejte hain, ek jagah.
// Ye file sirf DHANCHA hai: upar "← Back to Customer Chat", customer picker ("Applies to all tabs"),
// tabs aur tareekh (All / Today / Yesterday / Custom). Har tab apni file me:
//   OvArtworks / OvPayments / OvDocuments / OvShipments — props { customer, conversationId, range }
//   customer       = { id, name, channel, avatar_url, initials } | null   (null = sab customers)
//   conversationId = customer?.id || null   (CRM chat id, /api/output-vault?customer=<id>)
//   range          = { from: 'YYYY-MM-DD', to: 'YYYY-MM-DD' }   (browser ke din; dono shamil)
//                    ya { from: null, to: null } = "All" (koi tareekh nahi; server ka LIMIT hadd)
// Default: customer chuna ho to "All" (us ki poori history), warna "Today" — Artworks par "All" (defaultRange).
// Tareekh ke chips har tab ki filter qatar me (prop `dateBar`), mockup jaisa.
// 4 Dec 2026 (owner): chuna hua customer sirf is visit tak — refresh ya Back par page "All customers"
// par khulta hai. CRM ka extended view /output-vault?conv=<id> kholta hai: wo customer chun liya jata
// hai aur ?conv URL se hata diya jata hai (isi liye refresh par yaad nahi rehta). localStorage nahi.
// Tab URL me (?tab=).
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import SidebarCrm from '../components/SidebarCrm.jsx'
import TopBarUser from '../components/TopBarUser.jsx'
import { api } from '../lib/api.js'
import OvArtworks from '../components/outputvault/OvArtworks.jsx'
import OvPayments from '../components/outputvault/OvPayments.jsx'
import OvDocuments from '../components/outputvault/OvDocuments.jsx'
import OvShipments from '../components/outputvault/OvShipments.jsx'
import OvCatalog from '../components/outputvault/OvCatalog.jsx'

// Purana yaad rakha hua customer (pehle localStorage me rehta tha) — saaf kar do.
try { localStorage.removeItem('ov.conv') } catch { /* private window */ }
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const initials = (s) => String(s || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase()
const ic = (d, s = 18) => <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>

const TABS = [
  { id: 'artworks', label: 'Artworks', C: OvArtworks, icon: <><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-5-5L5 21" /></> },
  { id: 'payments', label: 'Payments', C: OvPayments, icon: <><circle cx="12" cy="12" r="10" /><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8M12 18V6" /></> },
  { id: 'documents', label: 'Documents', C: OvDocuments, icon: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6M16 13H8M16 17H8" /></> },
  { id: 'shipments', label: 'Shipments', C: OvShipments, icon: <><path d="M10 17h4V5H2v12h3M20 17h2v-3.34a4 4 0 0 0-1.17-2.83L19 9h-5v8h1" /><circle cx="7.5" cy="17.5" r="2.5" /><circle cx="17.5" cy="17.5" r="2.5" /></> },
  // 9 Dec 2026 (owner): Catalog se "Send to chat" — har photo / product catalog ka record (kis ne, kab, kis ko).
  { id: 'catalog', label: 'Catalog', C: OvCatalog, icon: <><path d="M3 9l1.5-5h15L21 9" /><path d="M3 9h18v2a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0z" /><path d="M5 13.5V20h14v-6.5" /></> },
]
const DEFAULT_TAB = 'artworks'
// Customer chuna ho to "All" (us ki poori history). Bina customer: Artworks par bhi "All" (26 Nov 2026 —
// aaj ki khali table se pata nahi chalta tha ki kuch hai bhi ya nahi), baaki tabs par "Today".
const defaultRange = (conv, tab) => (conv || tab === 'artworks' || tab === 'catalog' ? 'all' : 'today')
const RANGES = [['today', 'Today'], ['yesterday', 'Yesterday'], ['custom', 'Custom'], ['all', 'All']]

// Chat ki chhoti shakal — /api/inbox ki light row se.
const toCust = (c) => (c ? { id: String(c.id), name: c.name || c.company || c.phone || String(c.id), channel: c.channel || null, avatar_url: c.avatar_url || null, initials: c.initials || initials(c.name) } : null)

function Avatar({ c, size = 'h-7 w-7' }) {
  return c?.avatar_url
    ? <img src={c.avatar_url} alt="" className={`${size} shrink-0 rounded-full object-cover`} />
    : <span className={`grid ${size} shrink-0 place-items-center rounded-full bg-brand-600 text-[10px] font-bold text-white`}>{c?.initials || initials(c?.name)}</span>
}

// Searchable customer picker — CRM ki chats (Inbox wali light list; agent ko sirf apni).
function CustomerPicker({ value, loading, onPick }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [list, setList] = useState({ rows: [], loading: false, error: '' })
  const box = useRef(null)
  useEffect(() => {
    if (!open) return
    const onDoc = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDoc); document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey) }
  }, [open])
  useEffect(() => {
    if (!open) return
    let on = true
    const ctl = new AbortController()
    setList((l) => ({ ...l, loading: true, error: '' }))
    const t = setTimeout(() => {
      const qs = new URLSearchParams({ limit: '30' }); if (q.trim()) qs.set('q', q.trim())
      api.get(`/api/inbox?${qs}`, { signal: ctl.signal })
        .then((r) => { if (on) setList({ rows: (r?.conversations || []).map(toCust), loading: false, error: '' }) })
        .catch((e) => { if (on && e?.name !== 'AbortError') setList({ rows: [], loading: false, error: e?.message || 'Could not load chats' }) })
    }, q ? 250 : 0)
    return () => { on = false; clearTimeout(t); ctl.abort() }
  }, [open, q])
  const pick = (c) => { onPick(c); setOpen(false); setQ('') }
  return (
    <div ref={box} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open} aria-label="Customer"
        className="flex min-w-[220px] max-w-[320px] items-center gap-2 rounded-lg bg-brand-100/70 px-3 py-1.5 text-left text-[15px] font-semibold text-slate-900 hover:bg-brand-100">
        {value && <Avatar c={value} size="h-6 w-6" />}
        <span className="min-w-0 flex-1 truncate">{loading ? 'Loading…' : value ? value.name : 'All customers'}</span>
        {value?.channel && <span className="shrink-0 rounded-full bg-white px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-500">{value.channel}</span>}
        <span className="shrink-0 text-slate-600">{ic(<path d="m6 9 6 6 6-6" />, 16)}</span>
      </button>
      {open && (
        <div className="absolute left-0 top-full z-40 mt-1 w-[340px] rounded-xl border border-slate-200 bg-white p-2 shadow-pop">
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search customers or chats…" aria-label="Search customers"
            className="mb-1.5 w-full rounded-lg border border-slate-200 px-3 py-1.5 text-[13px] outline-none focus:border-brand-300" />
          <ul role="listbox" aria-label="Customers" className="max-h-[320px] overflow-y-auto">
            <li role="option" aria-selected={!value}>
              <button type="button" onClick={() => pick(null)} className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] ${!value ? 'bg-brand-50 font-semibold text-brand-700' : 'text-slate-700 hover:bg-slate-50'}`}>
                <span className="grid h-7 w-7 place-items-center rounded-full bg-slate-100 text-slate-500">{ic(<><circle cx="9" cy="7" r="4" /><path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M16 3.13a4 4 0 0 1 0 7.75M21 21v-2a4 4 0 0 0-3-3.85" /></>, 15)}</span>
                All customers
              </button>
            </li>
            {list.loading && <li className="px-2 py-2 text-[12.5px] text-slate-400">Loading…</li>}
            {!list.loading && list.error && <li className="px-2 py-2 text-[12.5px] text-rose-600">{list.error}</li>}
            {!list.loading && !list.error && !list.rows.length && <li className="px-2 py-2 text-[12.5px] text-slate-400">No chats match.</li>}
            {!list.loading && list.rows.map((c) => (
              <li key={c.id} role="option" aria-selected={value?.id === c.id}>
                <button type="button" onClick={() => pick(c)} className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] ${value?.id === c.id ? 'bg-brand-50 font-semibold text-brand-700' : 'text-slate-700 hover:bg-slate-50'}`}>
                  <Avatar c={c} />
                  <span className="min-w-0 flex-1 truncate">{c.name}</span>
                  {c.channel && <span className="shrink-0 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-500">{c.channel}</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

export default function OutputVault() {
  const navigate = useNavigate()
  const [sp, setSp] = useSearchParams()
  const linkConv = sp.get('conv') || ''
  // Chuna hua customer (chat id) — state me, URL/localStorage me nahi.
  const [urlConv, setConv] = useState(linkConv)
  const tabParam = sp.get('tab')
  const tab = TABS.some((t) => t.id === tabParam) ? tabParam : DEFAULT_TAB
  const [customer, setCustomer] = useState(null)
  const [custLoading, setCustLoading] = useState(false)
  // Default tareekh defaultRange() se. Customer badle to default dobara lagta hai; tab badle to bhi —
  // jab tak agent ne khud koi tareekh na chuni ho (phir wahi rehti hai).
  const [rangeKey, setRangeKeyRaw] = useState(() => defaultRange(linkConv, tab))
  const picked = useRef(false)
  const setRangeKey = (k) => { picked.current = true; setRangeKeyRaw(k) }
  const firstConv = useRef(true)
  useEffect(() => {
    if (firstConv.current) { firstConv.current = false; return }
    picked.current = false
    setRangeKeyRaw(defaultRange(urlConv, tab))
  }, [urlConv]) // eslint-disable-line react-hooks/exhaustive-deps
  const firstTab = useRef(true)
  useEffect(() => {
    if (firstTab.current) { firstTab.current = false; return }
    if (!picked.current) setRangeKeyRaw(defaultRange(urlConv, tab))
  }, [tab]) // eslint-disable-line react-hooks/exhaustive-deps
  const [custom, setCustom] = useState({ from: ymd(new Date(Date.now() - 6 * 86400e3)), to: ymd(new Date()) })

  const setParam = (k, v, replace = false) => setSp((cur) => { const n = new URLSearchParams(cur); if (v) n.set(k, v); else n.delete(k); return n }, { replace })

  // Chat se aaya ?conv= → wo customer chuno, phir URL se hata do (replace) — refresh = All customers.
  useEffect(() => {
    if (!linkConv) return
    setConv(linkConv)
    setParam('conv', '', true)
  }, [linkConv]) // eslint-disable-line react-hooks/exhaustive-deps

  // conv → naam/channel. /api/inbox ka `conv` pin us chat ko list me rakhta hai (access ke saath).
  useEffect(() => {
    if (!urlConv) { setCustomer(null); return }
    if (customer?.id === urlConv) return
    let on = true
    setCustLoading(true)
    api.get(`/api/inbox?${new URLSearchParams({ limit: '1', conv: urlConv })}`)
      .then((r) => {
        if (!on) return
        const c = (r?.conversations || []).find((x) => String(x.id) === urlConv)
        setCustomer(c ? toCust(c) : { id: urlConv, name: urlConv, channel: null, initials: '?' })
      })
      .catch(() => { if (on) setCustomer({ id: urlConv, name: urlConv, channel: null, initials: '?' }) })
      .finally(() => { if (on) setCustLoading(false) })
    return () => { on = false }
  }, [urlConv]) // eslint-disable-line react-hooks/exhaustive-deps

  const pickCustomer = (c) => { setCustomer(c); setConv(c?.id || '') }

  const range = useMemo(() => {
    const t = new Date(), y = new Date(Date.now() - 86400e3)
    if (rangeKey === 'all') return { from: null, to: null }
    if (rangeKey === 'today') return { from: ymd(t), to: ymd(t) }
    if (rangeKey === 'yesterday') return { from: ymd(y), to: ymd(y) }
    return custom.from <= custom.to ? custom : { from: custom.to, to: custom.from }
  }, [rangeKey, custom])

  const conversationId = customer?.id || urlConv || null
  const active = TABS.find((t) => t.id === tab)
  const Tab = active.C
  const backTo = conversationId ? `/dashboard?conv=${encodeURIComponent(conversationId)}` : null

  // Tareekh ke chips — mockup me har tab ki search/filters wali qatar ke shuru me, is liye tab ko
  // `dateBar` ke taur par diye jate hain (state yahin rehta hai, sab tabs par ek).
  const dateBar = (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Date range">
      {RANGES.map(([k, l]) => (
        <button key={k} type="button" aria-pressed={rangeKey === k} onClick={() => setRangeKey(k)}
          className={`flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13px] font-semibold ${rangeKey === k ? 'bg-brand-600 text-white shadow-sm' : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`}>
          {k === 'custom' && ic(<><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>, 15)}{l}
        </button>
      ))}
      {rangeKey === 'custom' && <>
        <input type="date" aria-label="From" value={custom.from} max={custom.to} onChange={(e) => e.target.value && setCustom((c) => ({ ...c, from: e.target.value }))} className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[12.5px]" />
        <span className="text-slate-400">–</span>
        <input type="date" aria-label="To" value={custom.to} min={custom.from} onChange={(e) => e.target.value && setCustom((c) => ({ ...c, to: e.target.value }))} className="rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[12.5px]" />
      </>}
    </div>
  )

  return (
    <div className="crm-shell flex h-screen overflow-hidden bg-slate-50">
      <SidebarCrm active="output-vault" />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div className="flex items-start justify-between gap-3 px-5 pt-3">
          <div className="min-w-0">
            <button type="button" disabled={!backTo} onClick={() => backTo && navigate(backTo)} data-href={backTo || undefined}
              title={backTo ? `Open the chat with ${customer?.name || 'this customer'}` : 'Pick a customer first'}
              className="mb-1.5 inline-flex items-center gap-1.5 rounded-lg border-2 border-brand-600 bg-white px-3 py-1 text-[13.5px] font-semibold text-brand-700 hover:bg-brand-50 disabled:cursor-not-allowed disabled:border-slate-200 disabled:text-slate-400 disabled:hover:bg-white">
              {ic(<path d="M19 12H5M12 19l-7-7 7-7" />, 16)} Back to Customer Chat
            </button>
            <h1 className="text-2xl font-bold leading-tight text-slate-900">Output Vault</h1>
            <p className="text-[13px] text-slate-500">Customer artwork delivery</p>
          </div>
          <TopBarUser />
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 pb-4 pt-3">
          {/* Customer — sab tabs par lagta hai */}
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-brand-50/50 px-3 py-2">
            <span className="text-[15px] font-bold text-slate-800">Customer</span>
            <CustomerPicker value={customer} loading={custLoading && !customer} onPick={pickCustomer} />
            <span className="text-[13px] italic text-slate-500">Applies to all tabs</span>
            {customer && <span className="ml-auto text-[12px] text-slate-500">Showing <b className="text-slate-700">{customer.name}</b> only · <button type="button" className="font-semibold text-brand-700 hover:underline" onClick={() => pickCustomer(null)}>show all customers</button></span>}
          </div>

          {/* Tabs */}
          <div role="tablist" aria-label="Output Vault sections" className="flex flex-wrap gap-1 border-b border-slate-200">
            {TABS.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setParam('tab', t.id === DEFAULT_TAB ? '' : t.id)}
                className={`-mb-px flex items-center gap-2 rounded-t-xl border-b-2 px-4 py-2.5 text-[14.5px] font-semibold ${tab === t.id ? 'border-brand-600 bg-brand-50 text-brand-700' : 'border-transparent text-slate-700 hover:bg-white'}`}>
                {ic(t.icon)} {t.label}
              </button>
            ))}
          </div>

          <div role="tabpanel" aria-label={active.label} className="flex min-h-[420px] flex-1 flex-col">
            <Tab key={tab} customer={customer} conversationId={conversationId} range={range} dateBar={dateBar} />
          </div>
        </div>
      </div>
    </div>
  )
}
