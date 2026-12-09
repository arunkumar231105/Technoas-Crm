// ============================================================
// Order Fulfillment & Shipping Planner (owner ka mockup, 9 Dec 2026).
//
// Data (owner, 10 Dec 2026): jab agent sales order Save karta hai wo Printshop mein
// save hota hai, phir ek lazmi popup (PlannerDetailsDialog) Delivery Requirement,
// Commitment aur Order Type leta hai. Yahan har order ek row hai: customer, SO #,
// product type (DTF / Customer Apparel), qty Printshop se live; dates + order type
// popup se; Priority har baar dates se banti hai (2 din ya kam / late = High, 6 din
// tak = Medium, baqi Low), isliye din guzarne par khud badalti hai. Event Type column
// hata diya gaya. Factory / Carrier / Service abhi khali (shipment ka kaam baad mein).
// Dono dates ki nazdeek wali date se priority; order shipped/delivered = Done.
// ============================================================
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ShoppingCart, Box, Pause, Check, Truck, CalendarDays, ClipboardList, Factory, Handshake, Search,
  ChevronDown, ChevronLeft, ChevronRight, Pencil, Save, Tag, TriangleAlert,
} from 'lucide-react'
import SidebarCrm from '../components/SidebarCrm.jsx'
import TopBarUser from '../components/TopBarUser.jsx'
import PlannerDetailsDialog from '../components/printshop/PlannerDetailsDialog.jsx'
import { printshop } from '../lib/printshop.js'

const SOON = 'Coming soon'
const PURPLE = 'bg-[#6b46f2] hover:bg-[#5b36e2]'

// ---- options ----
const PRIORITIES = ['High', 'Medium', 'Low']
const STATUSES = ['Open', 'Hold', 'Done']
const FACTORIES = []
const CARRIERS = []
const SERVICES = []

// ---- pills (screenshot jaise rang) ----
const PRIORITY_CLS = { High: 'bg-rose-50 text-rose-600', Medium: 'bg-amber-50 text-amber-600', Low: 'bg-lime-50 text-lime-700' }
const ORDER_TYPE_CLS = { General: 'bg-sky-50 text-sky-700', 'Birthday Event': 'bg-violet-50 text-violet-600', Memorial: 'bg-slate-100 text-slate-700', School: 'bg-amber-50 text-amber-700', Brand: 'bg-emerald-50 text-emerald-700', Ministry: 'bg-indigo-50 text-indigo-700', Team: 'bg-rose-50 text-rose-600', Holiday: 'bg-lime-50 text-lime-700' }
const STATUS_CLS = { Open: 'bg-sky-50 text-sky-700', Hold: 'bg-amber-50 text-amber-600', Done: 'bg-emerald-50 text-emerald-600' }
export const Pill = ({ cls, children }) => <span className={`inline-flex items-center justify-center whitespace-nowrap rounded-md px-2 py-1 text-[11.5px] font-semibold ${cls || 'bg-slate-100 text-slate-600'}`}>{children}</span>
export const PriorityPill = ({ v }) => <Pill cls={PRIORITY_CLS[v]}>{v}</Pill>
export const OrderTypePill = ({ v }) => <Pill cls={ORDER_TYPE_CLS[v]}>{v}</Pill>
export const StatusPill = ({ v }) => <Pill cls={STATUS_CLS[v]}>{v}</Pill>

const fmtDate = (d) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—')

function Select({ value, onChange, options = [], placeholder = 'All', className = '', small = false, disabled = false }) {
  return (
    <div className={`relative ${className}`}>
      <select value={value} onChange={(e) => onChange?.(e.target.value)} disabled={disabled}
        className={`w-full appearance-none rounded-lg border border-slate-200 bg-white pr-8 text-slate-800 focus:border-[#6b46f2] focus:outline-none disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-400 ${small ? 'py-1 pl-2 text-[12px]' : 'py-2 pl-3 text-[13px]'}`}>
        <option value="">{placeholder}</option>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
      <ChevronDown size={small ? 14 : 16} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-slate-700" />
    </div>
  )
}

function Stat({ label, value, icon: Icon, tile }) {
  return (
    <div className="flex items-center gap-4 rounded-2xl border border-slate-200 bg-white px-5 py-4 shadow-sm">
      <span className={`grid h-12 w-12 shrink-0 place-items-center rounded-xl ${tile}`}><Icon size={24} strokeWidth={2} /></span>
      <div className="min-w-0">
        <div className="text-[13px] font-semibold text-slate-700">{label}</div>
        <div className="text-[24px] font-bold leading-tight tabular-nums text-slate-900">{value}</div>
      </div>
    </div>
  )
}

// Columns — screenshot ki tarteeb.
const COLUMNS = [
  { key: 'sno', label: 'S.No' },
  { key: 'customer', label: 'Customer Name' },
  { key: 'so', label: 'Sales Order #' },
  { key: 'productType', label: 'Product Type' },
  { key: 'qty', label: 'Qty', right: true },
  { key: 'orderType', label: 'Order Type', center: true },
  { key: 'delivery', label: <>Delivery<br />Requirement</>, center: true },
  { key: 'commitment', label: 'Commitment' },
  { key: 'priority', label: 'Priority', center: true },
  { key: 'factory', label: <>Factory<br /><span className="text-[10px] font-normal text-slate-500">(Recommended)</span></>, center: true },
  { key: 'carrier', label: <>Carrier<br /><span className="text-[10px] font-normal text-slate-500">(Recommended)</span></>, center: true },
  { key: 'service', label: <>Service<br /><span className="text-[10px] font-normal text-slate-500">(Recommended)</span></>, center: true },
  { key: 'status', label: 'Status', center: true },
  { key: 'action', label: 'Action', center: true },
]

function Row({ r, i, checked, onCheck, selected, onSelect, onEdit }) {
  const td = 'px-1.5 py-2.5 text-[12.5px] text-slate-800 align-middle'
  return (
    <tr onClick={() => onSelect(r.id)} className={`cursor-pointer border-t border-slate-100 ${selected ? 'bg-violet-50/60' : 'hover:bg-slate-50'}`}>
      <td className={td} onClick={(e) => e.stopPropagation()}><input type="checkbox" checked={checked} onChange={() => onCheck(r.id)} className="h-4 w-4 rounded border-slate-300 accent-[#6b46f2]" /></td>
      <td className={td}>{i + 1}</td>
      <td className={`${td} max-w-[150px] truncate`} title={r.customer}>{r.customer}</td>
      <td className={`${td} whitespace-nowrap font-semibold text-[#6b46f2]`}>{r.so}</td>
      <td className={`${td} whitespace-nowrap`}>{r.productType}</td>
      <td className={`${td} text-right tabular-nums`}>{Number(r.qty || 0).toLocaleString()}</td>
      <td className={`${td} text-center`} onClick={(e) => e.stopPropagation()}>
        {r.orderType ? <OrderTypePill v={r.orderType} />
          : <button type="button" onClick={() => onEdit(r)} className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-amber-50 px-2 py-1 text-[11.5px] font-semibold text-amber-700 hover:bg-amber-100"><TriangleAlert size={12} /> Add details</button>}
      </td>
      <td className={`${td} whitespace-nowrap text-center`}>{fmtDate(r.delivery)}</td>
      <td className={`${td} whitespace-nowrap`}>{fmtDate(r.commitment)}</td>
      <td className={`${td} text-center`} title={r.daysLeft == null ? '' : r.daysLeft < 0 ? `${-r.daysLeft} day(s) late` : r.daysLeft === 0 ? 'Due today' : `${r.daysLeft} day(s) left`}>{r.priority ? <PriorityPill v={r.priority} /> : <span className="text-slate-400">—</span>}</td>
      <td className={td} onClick={(e) => e.stopPropagation()}><Select small value={r.factory || ''} options={FACTORIES} placeholder={r.factory || 'Select…'} className="w-[88px]" /></td>
      <td className={td} onClick={(e) => e.stopPropagation()}><Select small value={r.carrier || ''} options={CARRIERS} placeholder={r.carrier || 'Select…'} className="w-[72px]" /></td>
      <td className={td} onClick={(e) => e.stopPropagation()}><Select small value={r.service || ''} options={SERVICES} placeholder={r.service || 'Select…'} className="w-[80px]" /></td>
      <td className={`${td} text-center`}><StatusPill v={r.status} /></td>
      <td className={td} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-center gap-1.5">
          <button type="button" title={SOON} className="grid h-8 w-8 place-items-center rounded-lg border border-violet-200 bg-violet-50 text-[#6b46f2]"><Truck size={16} /></button>
          <button type="button" title="Edit delivery details" onClick={() => onEdit(r)} className="grid h-8 w-8 place-items-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"><Pencil size={15} /></button>
        </div>
      </td>
    </tr>
  )
}

export default function ShippingPlanner() {
  const [tab, setTab] = useState('orders')
  const [q, setQ] = useState('')
  const [orderType, setOrderType] = useState('')
  const [all, setAll] = useState([])
  const [today, setToday] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [loadErr, setLoadErr] = useState('')
  const [edit, setEdit] = useState(null)
  const [priority, setPriority] = useState('')
  const [status, setStatus] = useState('')
  const [perPage, setPerPage] = useState('10')
  const [page, setPage] = useState(1)
  const [checked, setChecked] = useState(() => new Set())
  const [selected, setSelected] = useState(null)
  const [fin, setFin] = useState({ factory: '', carrier: '', service: '' })

  const load = useCallback(() => {
    printshop.planner.list().then((r) => {
      setAll((r.data || []).map((x) => ({
        id: x.order_id, orderId: x.order_id, so: x.order_number, customer: x.customer_name,
        productType: x.product_type, qty: x.qty, orderType: x.order_type,
        delivery: x.delivery_requirement, commitment: x.commitment,
        priority: x.priority, status: x.status, daysLeft: x.days_left, needsDetails: x.details_needed,
      })))
      setToday(r.today || ''); setLoadErr(''); setLoaded(true)
    }).catch((e) => { setLoadErr(e?.message || 'Could not load the planner'); setLoaded(true) })
  }, [])
  // Live: loaded now, again every minute and whenever the tab is looked at again, so a
  // freshly saved order — and a priority that changed with the date — shows by itself.
  useEffect(() => {
    load()
    const t = setInterval(() => { if (!document.hidden) load() }, 60000)
    const vis = () => { if (!document.hidden) load() }
    document.addEventListener('visibilitychange', vis)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis) }
  }, [load])
  const ROWS = all
  const orderTypes = useMemo(() => [...new Set(all.map((r) => r.orderType).filter(Boolean))].sort(), [all])

  const rows = useMemo(() => ROWS.filter((r) => {
    if (q && !`${r.customer} ${r.so}`.toLowerCase().includes(q.toLowerCase())) return false
    if (orderType && r.orderType !== orderType) return false
    if (priority && r.priority !== priority) return false
    if (status && r.status !== status) return false
    return true
  }), [ROWS, q, orderType, priority, status])
  const size = Number(perPage) || 10
  const pages = Math.max(1, Math.ceil(rows.length / size))
  const shown = rows.slice((page - 1) * size, page * size)
  const sel = ROWS.find((r) => r.id === selected) || null
  const stats = {
    total: ROWS.length,
    open: ROWS.filter((r) => r.status === 'Open').length,
    hold: ROWS.filter((r) => r.status === 'Hold').length,
    done: ROWS.filter((r) => r.status === 'Done').length,
    high: ROWS.filter((r) => r.priority === 'High').length,
    due: ROWS.filter((r) => r.status === 'Open' && r.daysLeft === 0).length,
  }
  const allOnPage = shown.length > 0 && shown.every((r) => checked.has(r.id))
  const toggle = (id) => setChecked((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  const toggleAll = () => setChecked((s) => { const n = new Set(s); shown.forEach((r) => (allOnPage ? n.delete(r.id) : n.add(r.id))); return n })

  const TABS = [
    { id: 'orders', label: 'Order List', icon: ClipboardList },
    { id: 'capacity', label: 'Factory Capacity', icon: Factory },
    { id: 'service', label: 'Service Performance', icon: Handshake },
  ]
  const label = 'text-[12px] font-semibold text-slate-700'
  const pageBtn = 'grid h-8 min-w-8 place-items-center rounded-lg border px-2 text-[13px] font-semibold'

  return (
    <div className="crm-shell flex h-screen overflow-hidden bg-slate-50">
      <SidebarCrm active="shipping-planner" />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* header */}
        <header className="flex shrink-0 items-start justify-between gap-3 px-6 pt-3">
          <div className="flex min-w-0 items-center gap-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center text-slate-800"><Truck size={34} strokeWidth={1.7} /></span>
            <div className="min-w-0">
              <h1 className="truncate text-[22px] font-bold leading-tight text-slate-900">Order Fulfillment &amp; Shipping Planner</h1>
              <p className="truncate text-[14px] text-slate-600">Manage sales orders, recommend factory &amp; shipping, and finalize for label generation.</p>
            </div>
          </div>
          <TopBarUser />
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 pb-3 pt-4">
          {/* stats */}
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
            <Stat label="Total Orders" value={stats.total} icon={ShoppingCart} tile="bg-violet-50 text-[#6b46f2]" />
            <Stat label="Open" value={stats.open} icon={Box} tile="bg-violet-50 text-[#6b46f2]" />
            <Stat label="Hold" value={stats.hold} icon={Pause} tile="bg-amber-50 text-amber-500" />
            <Stat label="Done" value={stats.done} icon={Check} tile="bg-emerald-50 text-emerald-500" />
            <Stat label="High Priority" value={stats.high} icon={Truck} tile="bg-rose-50 text-rose-500" />
            <Stat label="Due Today" value={stats.due} icon={CalendarDays} tile="bg-rose-50 text-rose-500" />
          </div>

          {/* main card */}
          <section className="flex min-h-0 flex-col rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex flex-wrap gap-3" role="tablist">
              {TABS.map(({ id, label: l, icon: Icon }) => (
                <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
                  className={`inline-flex items-center gap-2 rounded-lg px-4 py-2.5 text-[13.5px] font-semibold ${tab === id ? `${PURPLE} text-white shadow-sm` : 'border border-slate-200 bg-white text-slate-800 hover:bg-slate-50'}`}>
                  <Icon size={17} /> {l}
                </button>
              ))}
            </div>

            {tab !== 'orders' ? (
              <div className="grid min-h-[360px] place-items-center text-center text-[14px] text-slate-400">
                {TABS.find((t) => t.id === tab)?.label} — {SOON.toLowerCase()}.
              </div>
            ) : (
              <>
                {/* filters */}
                <div className="mt-4 flex flex-wrap items-end gap-4">
                  <label className="relative w-full max-w-[300px]">
                    <input value={q} onChange={(e) => { setQ(e.target.value); setPage(1) }} placeholder="Search by Customer, SO#..."
                      className="w-full rounded-lg border border-slate-200 bg-white py-2.5 pl-3 pr-10 text-[13px] text-slate-800 placeholder:text-slate-500 focus:border-[#6b46f2] focus:outline-none" />
                    <Search size={18} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-700" />
                  </label>
                  <div className="w-[160px]"><div className={label}>Order Type</div><Select value={orderType} onChange={(v) => { setOrderType(v); setPage(1) }} options={orderTypes} className="mt-1" /></div>
                  <div className="w-[160px]"><div className={label}>Priority</div><Select value={priority} onChange={(v) => { setPriority(v); setPage(1) }} options={PRIORITIES} className="mt-1" /></div>
                  <div className="w-[160px]"><div className={label}>Status</div><Select value={status} onChange={(v) => { setStatus(v); setPage(1) }} options={STATUSES} className="mt-1" /></div>
                </div>

                {/* table */}
                <div className="mt-4 overflow-x-auto rounded-xl border border-slate-100">
                  <table className="w-full min-w-[1100px] border-collapse">
                    <thead className="bg-slate-50">
                      <tr>
                        <th className="w-9 px-2 py-2.5 text-left"><input type="checkbox" checked={allOnPage} onChange={toggleAll} disabled={!shown.length} aria-label="Select all on this page" className="h-4 w-4 rounded border-slate-300 accent-[#6b46f2]" /></th>
                        {COLUMNS.map((c) => (
                          <th key={c.key} className={`px-2 py-2.5 text-[11.5px] font-semibold leading-tight text-slate-800 ${c.center ? 'text-center' : c.right ? 'text-right' : 'text-left'}`}>{c.label}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map((r, i) => (
                        <Row key={r.id} r={r} i={(page - 1) * size + i} checked={checked.has(r.id)} onCheck={toggle} selected={selected === r.id} onSelect={setSelected} onEdit={setEdit} />
                      ))}
                      {!shown.length && (
                        <tr><td colSpan={COLUMNS.length + 1} className="px-4 py-16 text-center">
                          <div className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-violet-50 text-[#6b46f2]"><ShoppingCart size={22} /></div>
                          <div className="mt-3 text-[14px] font-semibold text-slate-700">{!loaded ? 'Loading…' : loadErr ? 'Could not load orders' : ROWS.length ? 'No orders match' : 'No orders yet'}</div>
                          <div className="text-[12.5px] text-slate-500">{loadErr || (ROWS.length ? 'Change the search or filters.' : 'Sales orders will appear here automatically.')}</div>
                        </td></tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* paging */}
                <div className="mt-4 flex flex-wrap items-center gap-3 text-[13px] text-slate-700">
                  <span>Show</span>
                  <div className="relative w-[66px]">
                    <select value={perPage} onChange={(e) => { setPerPage(e.target.value); setPage(1) }} className="w-full appearance-none rounded-lg border border-slate-200 bg-white py-1.5 pl-3 pr-7 text-[13px]">
                      {['10', '25', '50'].map((n) => <option key={n}>{n}</option>)}
                    </select>
                    <ChevronDown size={15} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2" />
                  </div>
                  <span>rows</span>
                  <span className="ml-6">{rows.length ? `Showing ${(page - 1) * size + 1} – ${Math.min(page * size, rows.length)} of ${rows.length} orders` : 'Showing 0 of 0 orders'}</span>
                  <div className="ml-auto flex items-center gap-2">
                    <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className={`${pageBtn} border-slate-200 bg-white text-slate-600 disabled:opacity-40`} aria-label="Previous page"><ChevronLeft size={16} /></button>
                    {Array.from({ length: Math.min(pages, 5) }, (_, k) => k + 1).map((n) => (
                      <button key={n} type="button" onClick={() => setPage(n)} className={`${pageBtn} ${n === page ? `${PURPLE} border-transparent text-white` : 'border-slate-200 bg-white text-slate-700'}`}>{n}</button>
                    ))}
                    {pages > 6 && <span className="px-1 text-slate-500">…</span>}
                    {pages > 5 && <button type="button" onClick={() => setPage(pages)} className={`${pageBtn} ${page === pages ? `${PURPLE} border-transparent text-white` : 'border-slate-200 bg-white text-slate-700'}`}>{pages}</button>}
                    <button type="button" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} className={`${pageBtn} border-slate-200 bg-white text-slate-600 disabled:opacity-40`} aria-label="Next page"><ChevronRight size={16} /></button>
                  </div>
                </div>
              </>
            )}
          </section>
        </div>

        {edit && (
          <PlannerDetailsDialog required={false} order={{ id: edit.orderId, order_number: edit.so }}
            initial={{ delivery_requirement: edit.delivery || '', commitment: edit.commitment || '', order_type: edit.orderType || '' }}
            onClose={() => setEdit(null)} onDone={() => { setEdit(null); load() }} />
        )}

        {/* Supervisor Finalization */}
        <footer className="mx-6 mb-3 flex shrink-0 flex-wrap items-end gap-3 rounded-2xl xl:flex-nowrap border border-slate-200 bg-white px-5 py-3 shadow-sm">
          <div className="flex w-[240px] shrink-0 items-center gap-2.5 self-center">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-violet-50 text-[#6b46f2]"><Check size={20} strokeWidth={2.5} /></span>
            <div>
              <div className="whitespace-nowrap text-[16px] font-bold text-slate-900">Supervisor Finalization</div>
              <div className="text-[10.5px] leading-snug text-slate-500">Review the agent recommendation and finalize factory &amp; shipping service before generating the label.</div>
            </div>
          </div>
          <div className="w-[140px] min-w-0">
            <div className={label}>Selected Order</div>
            <div className="mt-1 truncate rounded-lg bg-violet-50 px-3 py-2 text-[13px] font-semibold text-[#6b46f2]">{sel ? `${sel.so} (${sel.customer})` : '—'}</div>
          </div>
          <div className="w-[120px] min-w-0"><div className={label}>Final Factory <span className="text-rose-500">*</span></div><Select value={fin.factory} onChange={(v) => setFin((f) => ({ ...f, factory: v }))} options={FACTORIES} placeholder="Select…" className="mt-1" disabled={!sel} /></div>
          <div className="w-[100px] min-w-0"><div className={label}>Final Carrier <span className="text-rose-500">*</span></div><Select value={fin.carrier} onChange={(v) => setFin((f) => ({ ...f, carrier: v }))} options={CARRIERS} placeholder="Select…" className="mt-1" disabled={!sel} /></div>
          <div className="w-[105px] min-w-0"><div className={label}>Final Service <span className="text-rose-500">*</span></div><Select value={fin.service} onChange={(v) => setFin((f) => ({ ...f, service: v }))} options={SERVICES} placeholder="Select…" className="mt-1" disabled={!sel} /></div>
          <div className="w-[72px] shrink-0"><div className={label}>Est. Cost</div><div className="mt-1 rounded-lg bg-emerald-50 px-3 py-2 text-[14px] font-bold text-emerald-600">—</div></div>
          <div className="w-[92px] shrink-0"><div className={`${label} whitespace-nowrap`}>Est. Delivery</div><div className="mt-1 rounded-lg bg-violet-50 px-3 py-2 text-[13px] font-bold text-[#6b46f2]">—</div></div>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <button type="button" disabled title={SOON} className={`inline-flex items-center gap-2 whitespace-nowrap rounded-lg px-3.5 py-2.5 text-[13px] font-semibold text-white shadow-sm ${PURPLE} disabled:cursor-not-allowed disabled:opacity-60`}>
              <Tag size={17} /> Finalize &amp; Generate Label
            </button>
            <button type="button" disabled title={SOON} className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-[13px] font-semibold text-slate-800 disabled:cursor-not-allowed disabled:opacity-60">
              <Save size={16} /> Save &amp; Close
            </button>
          </div>
        </footer>
      </div>
    </div>
  )
}
