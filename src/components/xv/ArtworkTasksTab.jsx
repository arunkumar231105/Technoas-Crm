// Post-Order → Artwork Tasks (owner ka mockup, 20 Nov 2026). Is chat ke Sales Order
// ki har artwork ek qatar; "Assign" Task Management me asal task banata hai (wahi
// taskApi.createTask jo Create Task panel chalata hai). Status kisi naye table se nahi
// aata — Task Management me jo task is artwork number (entityId) par bana hai, wahi.
// DPI, Subsize aur "+ Add Size" abhi nahi bane: halke rang me, "Not available yet".
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { printshop } from '../../lib/printshop.js'
import { taskApi } from '../../lib/taskApi.js'
import { getToken } from '../../lib/api.js'

// Order-line image → CRM route (loads on lms and on the IP). `raw` stays the Printshop path, for links in the task.
const LMS = 'https://lms.decoinkssuite.com'
const imgSrc = (u) => (u && /^\/storage\//.test(u) ? `/api/printshop/order-img?p=${encodeURIComponent(u)}&ct=${encodeURIComponent(getToken() || '')}` : u || null)

const OFF = 'Not available yet'
// Task Management ki apni list (TaskCreatePanel ka TASK_TYPES) me se artwork ka kaam.
const TASK_TYPE = 'Production Artwork'
// Mockup "Normal" dikhata hai; Task Management me uska naam Medium hai.
const PRIORITIES = [['Urgent', 'Urgent'], ['High', 'High'], ['Medium', 'Normal'], ['Low', 'Low']]
const PRIO_DOT = { Urgent: 'bg-rose-600', High: 'bg-red-500', Medium: 'bg-amber-400', Low: 'bg-slate-400' }
const STATUS_ORDER = ['Draft', 'Confirmed', 'In Production', 'Ready to Ship', 'Shipped', 'Delivered']

const ico = (d, w = 16) => <svg aria-hidden="true" width={w} height={w} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{d}</svg>
const IcExt = ico(<><path d="M14 4h6v6" /><path d="M20 4l-9 9" /><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></>)
const IcCheck = ico(<><circle cx="12" cy="12" r="9" /><path d="M8 12l3 3 5-6" /></>)
const IcLayers = ico(<><path d="M12 3l9 5-9 5-9-5 9-5z" /><path d="M3 13l9 5 9-5" /></>, 18)
const IcUser = ico(<><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>, 18)
const IcSearch = ico(<><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></>)
const IcBack = ico(<><path d="M19 12H5" /><path d="M11 6l-6 6 6 6" /></>, 18)
const IcDown = ico(<path d="M6 9l6 6 6-6" />, 14)
const IcPlus = ico(<><path d="M12 5v14" /><path d="M5 12h14" /></>, 14)
const IcChev = (open) => <span className={`inline-block transition-transform ${open ? '' : '-rotate-90'}`}>{ico(<path d="M6 9l6 6 6-6" />, 18)}</span>

const fmtHours = (min) => {
  const m = Number(min)
  if (!m) return '—'
  if (m % 60 === 0) return `${m / 60} hour${m === 60 ? '' : 's'}`
  if (m < 60) return `${m} min`
  return `${(m / 60).toFixed(1).replace(/\.0$/, '')} hours`
}
const fmtWhen = (iso) => {
  if (!iso) return '-'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '-'
  return (
    <>
      {d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })},<br />
      {d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
    </>
  )
}
const num = (v) => (v === null || v === undefined || v === '' ? null : String(v))
const sizeOf = (item) => {
  if (!item) return null
  const legacy = String(item.size ?? '').match(/([\d.]+)\s*(?:"|in)?\s*[x×]\s*([\d.]+)/i)
  const w = num(item.width_inches) ?? legacy?.[1]
  const h = num(item.height_inches) ?? legacy?.[2]
  return w && h ? `${w} × ${h}` : null
}

// Artworks (order-artworks) aur order ke items (DTF me artwork_no + inch) ko jor kar
// qataarein. Naam/number se milao; na mile to usi tarteeb (index) se — InvoicePreview
// bhi yahi karta hai.
function buildRows(order, artworks, orderNumber = '') {
  const items = (order?.items || []).filter(Boolean)
  const used = new Set()
  const rows = artworks.map((a, idx) => {
    const key = a.artwork_no || ''
    let item = key ? items.find((it) => it.artwork_no === key) : null
    if (!item && items[idx] && !artworks.some((x) => x.artwork_no && x.artwork_no === items[idx].artwork_no)) item = items[idx]
    if (item) used.add(item)
    const no = a.artwork_no || item?.artwork_no || a.name || `Artwork ${idx + 1}`
    const raw = (a.file_url && a.file_type !== 'pdf') ? a.file_url : (item?.artwork_image || item?.front_image || item?.back_image || null)
    const thumb = imgSrc(raw)
    return { key: `a-${a.id ?? idx}`, raw, no, name: a.name && a.name !== no ? a.name : (item?.artwork_name && item.artwork_name !== no ? item.artwork_name : ''), thumb, size: sizeOf(item) }
  })
  // Items jinke paas artwork number hai magar file abhi upload nahi hui.
  // 30 Nov 2026: apparel ki lines par artwork number hota hi nahi (34/34 orders) aur aadhe DTF
  // orders par bhi nahi — tab khali dikhta tha. Ab har line ek qatar; number na ho to
  // "<order>-L<n>" (Task Management me isi par task bandhta hai).
  items.forEach((it, idx) => {
    if (used.has(it) || (it.artwork_no && rows.some((r) => r.no === it.artwork_no))) return
    if (!it.artwork_no && !orderNumber) return
    const no = it.artwork_no || `${orderNumber}-L${idx + 1}`
    const label = it.artwork_name && it.artwork_name !== it.artwork_no && it.artwork_name !== 'DTF Transfer' ? it.artwork_name
      : [it.item, it.color, it.size && !sizeOf(it) ? it.size : ''].filter(Boolean).join(' · ')
    const raw = it.artwork_image || it.front_image || it.back_image || null
    rows.push({ key: `i-${it.id ?? idx}`, no, name: label, raw, thumb: imgSrc(raw), size: sizeOf(it) })
  })
  return rows
}

// Ek artwork par kai task ho sakte hain; jo cancel nahi hua aur sab se naya ho wahi.
function taskFor(tasks, no) {
  const list = tasks.filter((t) => t.status !== 'Cancelled'
    && (t.entityId === no || (Array.isArray(t.artworks) && t.artworks.some((a) => a.artworkCode === no))))
  list.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
  return list[0] || null
}

function Chip({ tone, children, title }) {
  const tones = {
    blue: 'bg-blue-50 text-blue-700 ring-blue-200',
    amber: 'bg-amber-50 text-amber-700 ring-amber-200',
    slate: 'bg-slate-100 text-slate-500 ring-slate-200',
    sky: 'bg-sky-50 text-sky-700 ring-sky-200',
  }
  const dot = { blue: 'bg-blue-600', amber: 'bg-amber-500', slate: 'bg-slate-400' }[tone]
  return (
    <span title={title} className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium ring-1 ${tones[tone]}`}>
      {dot && <span className={`h-2 w-2 rounded-full ${dot}`} />}{children}
    </span>
  )
}

const selCls = 'h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-xs text-slate-700 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 disabled:bg-slate-50 disabled:text-slate-500'

// Line ki tasveer (/storage/…) → 320px ki chhoti JPEG, task ke saath jaane ke liye. Na ban sake to bina tasveer.
async function thumbFromUrl(url) {
  if (!url) return undefined
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url
    })
    const k = Math.min(1, 320 / Math.max(img.naturalWidth || 1, img.naturalHeight || 1))
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k))
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height)
    const data = c.toDataURL('image/jpeg', 0.82)
    return data.length < 380000 ? data : undefined
  } catch { return undefined }
}
const absUrl = (u) => { try { return u ? new URL(u, window.location.origin).href : '' } catch { return '' } }
const DESIGNER_ROLES = new Set(['DESIGNER'])

export default function ArtworkTasksTab({ conv, onOpenSalesOrder, orderId: wantOrderId = null, freshSeq = 0 }) {
  const cid = conv?.id
  const [st, setSt] = useState({ loading: true, error: '', order: null, orderNumber: '', rows: [] })
  const [tasks, setTasks] = useState([])
  const [tasksOk, setTasksOk] = useState(true)
  const [users, setUsers] = useState([])
  const [draft, setDraft] = useState({}) // artwork no → { assignee, priority, hours }
  const [busy, setBusy] = useState('')
  const [rowErr, setRowErr] = useState({})
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState('All')
  const [open, setOpen] = useState(true)
  const [checked, setChecked] = useState(() => new Set())
  // "Task for this order" (1 Dec 2026): ek task, chuni hui saari artworks ke saath, designer ko.
  const [tpl, setTpl] = useState({ title: '', designer: '', priority: 'Medium', due: '', hours: '', notes: '' })
  const [tplBusy, setTplBusy] = useState(false)
  const [tplMsg, setTplMsg] = useState(null)        // { ok, text, taskNo }
  const seededFor = useRef('')

  const loadTasks = useCallback(async (orderNumber) => {
    if (!orderNumber) return
    try {
      // scope=all sirf Task Management ke ADMIN ke liye; baqi ko apne banaye hue (delegated) + apne.
      let r
      try { r = await taskApi.tasks({ scope: 'all', q: orderNumber, limit: 500 }) } catch (e) {
        if (!/admin|403/i.test(String(e?.message || ''))) throw e
        const [a, b] = await Promise.all([taskApi.tasks({ scope: 'delegated', q: orderNumber, limit: 500 }), taskApi.tasks({ scope: 'mine', q: orderNumber, limit: 500 })])
        r = { tasks: [...(a?.tasks || []), ...(b?.tasks || [])] }
      }
      setTasks(r?.tasks || [])
      setTasksOk(true)
    } catch {
      setTasks([])
      setTasksOk(false)
    }
  }, [])

  const load = useCallback(async () => {
    if (!cid) return
    setSt((s) => ({ ...s, loading: true, error: '' }))
    try {
      const lead = await printshop.lead(cid)
      const link = lead?.link || {}
      // Owner, 1 Dec 2026: hamesha customer ka AAKHRI sales order (lead.orders naye se purane). Abhi bana hua sab se pehle.
      const latest = lead?.orders?.[0] || null
      const orderId = wantOrderId || latest?.id || link.order_id || null
      if (!orderId) { setSt({ loading: false, error: '', order: null, orderNumber: '', rows: [] }); return }
      const [order, artworks] = await Promise.all([
        printshop.orders.get(orderId),
        printshop.orders.artworks(orderId).catch(() => []),
      ])
      const orderNumber = order?.order_number || latest?.order_number || link.order_number || ''
      setSt({ loading: false, error: '', order, orderNumber, rows: buildRows(order, Array.isArray(artworks) ? artworks : [], orderNumber) })
      await loadTasks(orderNumber)
    } catch (e) {
      setSt({ loading: false, error: e?.message || 'Printshop could not be reached', order: null, orderNumber: '', rows: [] })
    }
  }, [cid, loadTasks, wantOrderId, freshSeq])

  useEffect(() => { load() }, [load])
  useEffect(() => {
    let live = true
    taskApi.assignableUsers().then((r) => { if (live) setUsers(r?.users || []) }).catch(() => {})
    return () => { live = false }
  }, [])

  const rows = useMemo(() => st.rows.map((r) => ({ ...r, task: taskFor(tasks, r.no) })), [st.rows, tasks])
  const designers = useMemo(() => {
    const d = users.filter((u) => DESIGNER_ROLES.has(String(u.role || '').toUpperCase()))
    return d.length ? d : users
  }, [users])
  // Naya order khula: template bharo aur saari artworks tick (jin ka task pehle se hai wo "picked" me khud nahi aatin).
  useEffect(() => {
    if (!st.order || !st.orderNumber || seededFor.current === st.orderNumber) return
    seededFor.current = st.orderNumber
    setChecked(new Set(st.rows.map((r) => r.no)))
    const who = conv?.name || st.order.customer_name || ''
    setTpl((t) => ({ ...t, title: `Artwork — ${st.orderNumber}${who ? ` — ${who}` : ''}`, notes: st.order.notes ? String(st.order.notes).slice(0, 600) : '' }))
    setTplMsg(null)
  }, [st.order, st.orderNumber]) // eslint-disable-line react-hooks/exhaustive-deps
  const picked = rows.filter((r) => checked.has(r.no) && !r.task)
  const assignOrderTask = async () => {
    if (!tpl.designer) { setTplMsg({ ok: false, text: 'Choose a designer' }); return }
    if (!picked.length) { setTplMsg({ ok: false, text: 'Tick at least one artwork that has no task yet' }); return }
    if (picked.length > 24) { setTplMsg({ ok: false, text: 'A task takes at most 24 artworks — untick some and make a second task' }); return }
    setTplBusy(true); setTplMsg(null)
    try {
      const who = conv?.name || st.order?.customer_name || ''
      const lines = picked.map((r) => `• ${r.no}${r.name ? ` — ${r.name}` : ''}${r.size ? ` (${r.size} in)` : ''}${r.raw && /^\/storage\//.test(r.raw) ? `\n  ${LMS}${r.raw}` : ''}`)
      const description = [`Sales order ${st.orderNumber}${who ? ` · ${who}` : ''}`, '', `Artworks (${picked.length}):`, ...lines,
        tpl.notes.trim() ? `\nNotes:\n${tpl.notes.trim()}` : ''].filter((x) => x !== '').join('\n').slice(0, 4000)
      const artworks = await Promise.all(picked.map(async (r) => ({
        assetId: `${st.orderNumber}:${r.no}`.slice(0, 120),
        fileName: (r.thumb ? `${r.no}${(String(r.thumb).match(/\.[a-z0-9]{2,5}(?=$|\?)/i) || [''])[0]}` : r.no).slice(0, 255),
        artworkCode: r.no.slice(0, 120),
        ...(who ? { customerName: who.slice(0, 255) } : {}),
        folder: st.orderNumber,
        thumbData: await thumbFromUrl(r.thumb),
        sourceApp: 'crm',
      })))
      const hours = Number(tpl.hours)
      const due = tpl.due ? new Date(`${tpl.due}T18:00:00`) : null
      const created = await taskApi.createTask({
        title: (tpl.title.trim() || `Artwork — ${st.orderNumber}`).slice(0, 255),
        taskType: TASK_TYPE,
        priority: tpl.priority,
        entityType: 'SalesOrder',
        entityId: st.orderNumber,
        assignedUserId: tpl.designer,
        description,
        ...(who ? { customerName: who.slice(0, 160) } : {}),
        ...(hours > 0 ? { estimatedMinutes: Math.round(hours * 60) } : {}),
        ...(due && !Number.isNaN(due.getTime()) ? { dueAt: due.toISOString() } : {}),
        artworks: artworks.map((a) => (a.thumbData ? a : { ...a, thumbData: undefined })),
      })
      const t = created?.task || created
      const name = designers.find((u) => u.id === tpl.designer)?.name || 'the designer'
      setTplMsg({ ok: true, text: `${t?.taskNo || 'Task'} assigned to ${name} with ${picked.length} artwork${picked.length === 1 ? '' : 's'}. It is in your Tasks list too.`, taskNo: t?.taskNo })
      setTpl((x) => ({ ...x, designer: '', hours: '', due: '' }))
      await loadTasks(st.orderNumber)
    } catch (e) {
      setTplMsg({ ok: false, text: e?.message || 'The task could not be created' })
    } finally { setTplBusy(false) }
  }
  const assignedN = rows.filter((r) => r.task).length
  const unassignedN = tasksOk ? rows.length - assignedN : 0
  const shown = rows.filter((r) => {
    if (filter === 'Assigned' && !r.task) return false
    if (filter === 'Unassigned' && (r.task || !tasksOk)) return false
    const needle = q.trim().toLowerCase()
    return !needle || `${r.no} ${r.name}`.toLowerCase().includes(needle)
  })

  const d = (no) => draft[no] || { assignee: '', priority: 'Medium', hours: '' }
  const setD = (no, k, v) => setDraft((m) => ({ ...m, [no]: { ...d(no), [k]: v } }))

  const assign = async (r) => {
    const f = d(r.no)
    if (!f.assignee) { setRowErr((m) => ({ ...m, [r.no]: 'Choose an assignee' })); return }
    setBusy(r.no)
    setRowErr((m) => ({ ...m, [r.no]: '' }))
    try {
      const hours = Number(f.hours)
      await taskApi.createTask({
        // Order number title me: Task Management ki search title/entityId par chalti hai, description par nahi —
        // pehle task ban kar bhi is tab me wapas nahi dikhta tha (aur dobara Assign ho sakta tha).
        title: `${r.name ? `${r.no} — ${r.name}` : r.no} · ${st.orderNumber}`.slice(0, 255),
        ...(conv?.name ? { customerName: String(conv.name).slice(0, 160) } : {}),
        taskType: TASK_TYPE,
        priority: f.priority,
        entityType: 'Artwork',
        entityId: r.no,
        assignedUserId: f.assignee,
        description: `Order ${st.orderNumber}`,
        ...(hours > 0 ? { estimatedMinutes: Math.round(hours * 60) } : {}),
      })
      setDraft((m) => { const n = { ...m }; delete n[r.no]; return n })
      await loadTasks(st.orderNumber)
    } catch (e) {
      setRowErr((m) => ({ ...m, [r.no]: e?.message || 'Could not create the task' }))
    } finally {
      setBusy('')
    }
  }

  const toggle = (no) => setChecked((s) => { const n = new Set(s); n.has(no) ? n.delete(no) : n.add(no); return n })
  const allChecked = shown.length > 0 && shown.every((r) => checked.has(r.no))
  const toggleAll = () => setChecked(allChecked ? new Set() : new Set(shown.map((r) => r.no)))

  const status = st.order?.status || ''
  const approved = STATUS_ORDER.indexOf(status) >= 1
  const tmBtn = (
    <Link to="/tasks" className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg border border-brand-600 bg-white px-4 py-2 text-sm font-semibold text-brand-700 hover:bg-brand-50">
      {IcExt} Open Task Management
    </Link>
  )

  let body
  if (st.loading) {
    body = <div className="p-10 text-center text-sm text-slate-500">Loading artworks…</div>
  } else if (st.error) {
    body = (
      <div className="m-5 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
        Could not load the sales order: {st.error}
        <button type="button" onClick={load} className="ml-3 font-semibold underline">Try again</button>
      </div>
    )
  } else if (!st.order) {
    body = (
      <div className="m-5 rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center">
        <div className="text-sm font-bold text-slate-700">No sales order for this chat yet</div>
        <p className="mt-1 text-sm text-slate-500">Artwork tasks are made from the sales order. Create or link one first, then its artworks show up here.</p>
        {onOpenSalesOrder && <button type="button" onClick={onOpenSalesOrder} className="mt-3 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700">Go to Sales Order</button>}
      </div>
    )
  } else {
    body = (
      <div className="mx-4 mb-4 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
          className="flex w-full items-center gap-3 bg-brand-700 px-4 py-2.5 text-left text-base font-semibold text-white">
          {IcChev(open)} Artworks
        </button>
        {open && (
          <div className="overflow-x-auto nice-scroll">
            <table className="w-full min-w-[1120px] border-collapse text-sm">
              <thead>
                <tr className="bg-slate-100 text-xs font-semibold text-slate-700">
                  <th className="w-10 border-b border-slate-200 px-2 py-2.5"><input type="checkbox" checked={allChecked} onChange={toggleAll} aria-label="Select all" className="h-4 w-4 rounded border-slate-300" /></th>
                  <th className="border-b border-slate-200 px-2 py-2.5 text-left">Artwork</th>
                  <th className="border-b border-slate-200 px-2 py-2.5">Artwork Size (in)</th>
                  <th className="border-b border-slate-200 px-2 py-2.5 text-slate-400" title={OFF}>DPI</th>
                  <th className="border-b border-slate-200 px-2 py-2.5">Size Type</th>
                  <th className="border-b border-slate-200 px-2 py-2.5">Status</th>
                  <th className="border-b border-slate-200 px-2 py-2.5">Assigned By</th>
                  <th className="border-b border-slate-200 px-2 py-2.5">Assigned At</th>
                  <th className="w-36 border-b border-slate-200 px-2 py-2.5">Assignee</th>
                  <th className="w-28 border-b border-slate-200 px-2 py-2.5">Priority</th>
                  <th className="w-24 border-b border-slate-200 px-2 py-2.5">Target Time</th>
                  <th className="sticky right-0 z-[1] border-b border-l border-slate-200 bg-slate-100 px-2 py-2.5 shadow-[-6px_0_8px_-6px_rgba(15,23,42,.18)]">Actions</th>
                </tr>
              </thead>
              <tbody>
                {shown.length === 0 && (
                  <tr><td colSpan={12} className="px-4 py-8 text-center text-sm text-slate-500">
                    {rows.length === 0 ? 'This sales order has no artworks yet.' : 'No artwork matches this search or filter.'}
                  </td></tr>
                )}
                {shown.map((r) => {
                  const t = r.task
                  const f = d(r.no)
                  const prio = t ? t.priority : f.priority
                  return (
                    <tr key={r.key} className="border-b border-slate-100 text-center text-slate-700 last:border-0 hover:bg-slate-50/60">
                      <td className="px-2 py-2"><input type="checkbox" checked={checked.has(r.no)} onChange={() => toggle(r.no)} aria-label={`Select ${r.no}`} className="h-4 w-4 rounded border-slate-300" /></td>
                      <td className="px-2 py-2 text-left">
                        <div className="flex items-center gap-3">
                          <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-md bg-slate-100">
                            {r.thumb ? <img src={r.thumb} alt="" className="h-full w-full object-contain" loading="lazy" /> : <span className="text-[10px] text-slate-400">No file</span>}
                          </div>
                          <div className="min-w-0">
                            <div className="truncate font-semibold text-brand-700">{r.no}</div>
                            {r.name && <div className="truncate text-xs text-slate-600">{r.name}</div>}
                          </div>
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-2 py-2">{r.size || '—'}</td>
                      <td className="px-2 py-2 text-slate-400" title={OFF}>—</td>
                      <td className="px-2 py-2"><Chip tone="sky" title="Subsizes are not available yet">Main</Chip></td>
                      <td className="px-2 py-2">
                        {!tasksOk ? <Chip tone="slate" title="Task Management could not be reached">Status unknown</Chip>
                          : t ? <Chip tone="blue" title={t.taskNo ? `${t.taskNo} · ${t.status}` : t.status}>Assigned</Chip>
                            : <Chip tone="amber">Unassigned</Chip>}
                      </td>
                      <td className="px-2 py-2">{t?.createdBy?.name || '-'}</td>
                      <td className="px-2 py-2 text-xs leading-tight">{t ? fmtWhen(t.createdAt) : '-'}</td>
                      <td className="px-2 py-2">
                        {t ? (
                          <div className="flex h-8 min-w-[128px] items-center gap-2 rounded-md bg-slate-100 px-2 text-sm text-slate-700">{IcUser}<span className="truncate">{t.assignedUser?.name || 'Unassigned'}</span></div>
                        ) : (
                          <select className={`${selCls} min-w-[128px]`} value={f.assignee} onChange={(e) => { setD(r.no, 'assignee', e.target.value); if (e.target.value) setRowErr((m) => ({ ...m, [r.no]: '' })) }} aria-label={`Assignee for ${r.no}`}>
                            <option value="">Select agent</option>
                            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                          </select>
                        )}
                      </td>
                      <td className="px-2 py-2">
                        {t ? (
                          <div className="flex h-8 min-w-[104px] items-center gap-2 rounded-md border border-slate-200 bg-white px-2 text-xs text-slate-700" title="Change it in Task Management">
                            <span className={`h-2 w-2 rounded-full ${PRIO_DOT[prio] || 'bg-slate-400'}`} />{(PRIORITIES.find(([v]) => v === prio) || [prio, prio || '—'])[1]}
                            <span className="ml-auto text-slate-400">{IcDown}</span>
                          </div>
                        ) : (
                          <div className="relative min-w-[104px]">
                            <span className={`pointer-events-none absolute left-2 top-1/2 h-2 w-2 -translate-y-1/2 rounded-full ${PRIO_DOT[prio] || 'bg-slate-400'}`} />
                            <select className={`${selCls} pl-5`} value={prio} onChange={(e) => setD(r.no, 'priority', e.target.value)} aria-label={`Priority for ${r.no}`}>
                              {PRIORITIES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                            </select>
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-2 py-2">
                        {t ? fmtHours(t.estimatedMinutes) : !f.assignee ? '—' : (
                          <input type="number" min="0" step="0.5" placeholder="hrs" value={f.hours} onChange={(e) => setD(r.no, 'hours', e.target.value)}
                            aria-label={`Target hours for ${r.no}`} className={`${selCls} w-20 text-center`} />
                        )}
                      </td>
                      <td className="sticky right-0 z-[1] border-l border-slate-100 bg-white px-2 py-2 shadow-[-6px_0_8px_-6px_rgba(15,23,42,.18)]">
                        <div className="flex items-center justify-center gap-2">
                          {t ? (
                            <span className="inline-flex h-8 w-20 items-center justify-center rounded-md bg-slate-200 text-xs font-medium text-slate-500">Assigned</span>
                          ) : (
                            <button type="button" onClick={() => assign(r)} disabled={busy === r.no}
                              title={f.assignee ? 'Create this task in Task Management' : 'Choose an assignee first'}
                              className="h-8 w-20 rounded-md bg-brand-600 text-xs font-semibold text-white hover:bg-brand-700 disabled:cursor-wait">
                              {busy === r.no ? 'Assigning…' : 'Assign'}
                            </button>
                          )}
                          <button type="button" disabled title={OFF}
                            className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-md border border-brand-300 px-2.5 text-xs font-semibold text-brand-700 disabled:cursor-not-allowed disabled:opacity-50">
                            {IcPlus} Add Size
                          </button>
                        </div>
                        {rowErr[r.no] && <div className="mt-1 max-w-[220px] text-left text-[11px] text-rose-600">{rowErr[r.no]}</div>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="flex h-full flex-col bg-white">
      <div className="min-h-0 flex-1 overflow-y-auto nice-scroll">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 pb-3 pt-4">
          <h2 className="text-2xl font-bold text-slate-900">Artwork Tasks</h2>
          {st.orderNumber && <>
            <span className="h-6 w-px bg-slate-300" />
            <span className="text-xl font-semibold text-brand-700">{st.orderNumber}</span>
          </>}
          {status && (
            <span className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium ring-1 ${approved ? 'bg-emerald-50 text-emerald-800 ring-emerald-300' : 'bg-amber-50 text-amber-800 ring-amber-300'}`}
              title={approved ? undefined : 'This sales order is not confirmed yet'}>
              {approved && <span className="text-emerald-600">{IcCheck}</span>}Sales Order {status}
            </span>
          )}
          <div className="ml-auto">{tmBtn}</div>
        </div>

        {st.order && (
          <div className="flex flex-wrap items-center gap-3 px-5 pb-4">
            <span className="inline-flex items-center gap-3 rounded-lg bg-slate-100 px-4 py-2 text-sm font-semibold text-slate-800 ring-1 ring-slate-200">
              {IcLayers} Unassigned <span className="text-base">{tasksOk ? unassignedN : '?'}</span>
            </span>
            <span className="inline-flex items-center gap-3 rounded-lg bg-blue-50 px-4 py-2 text-sm font-semibold text-blue-800 ring-1 ring-blue-200">
              {IcUser} Assigned <span className="text-base">{tasksOk ? assignedN : '?'}</span>
            </span>
            {!tasksOk && <span className="text-xs text-amber-700">Task Management could not be reached — statuses unknown.</span>}
            <div className="ml-auto flex flex-wrap items-center gap-3">
              <label className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500">{IcSearch}</span>
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search artwork" aria-label="Search artwork"
                  className="h-9 w-64 rounded-lg border border-slate-300 pl-9 pr-3 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
              </label>
              <span className="hidden h-7 w-px bg-slate-300 sm:block" />
              <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Status filter"
                className="h-9 w-52 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-700 focus:border-brand-500 focus:outline-none">
                <option value="All">All statuses</option>
                <option value="Unassigned">Unassigned</option>
                <option value="Assigned">Assigned</option>
              </select>
            </div>
          </div>
        )}
        {st.order && rows.length > 0 && (
          <div className="mx-4 mb-4 rounded-xl border border-brand-200 bg-brand-50/40 p-4 shadow-sm">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-bold text-slate-900">Task for this order</h3>
              <span className="text-xs text-slate-500">One task in Task Management with the ticked artworks, for a designer.</span>
            </div>
            <div className="mt-3 grid gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_90px]">
              <label className="text-xs font-semibold text-slate-600">Title
                <input value={tpl.title} onChange={(e) => setTpl((t) => ({ ...t, title: e.target.value }))} maxLength={255} className={`${selCls} mt-1 h-9 text-sm`} />
              </label>
              <label className="text-xs font-semibold text-slate-600">Designer
                <select value={tpl.designer} onChange={(e) => { setTpl((t) => ({ ...t, designer: e.target.value })); setTplMsg(null) }} className={`${selCls} mt-1 h-9 text-sm`} aria-label="Designer">
                  <option value="">Choose a designer</option>
                  {designers.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
              </label>
              <label className="text-xs font-semibold text-slate-600">Priority
                <select value={tpl.priority} onChange={(e) => setTpl((t) => ({ ...t, priority: e.target.value }))} className={`${selCls} mt-1 h-9 text-sm`}>
                  {PRIORITIES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                </select>
              </label>
              <label className="text-xs font-semibold text-slate-600">Due date
                <input type="date" value={tpl.due} onChange={(e) => setTpl((t) => ({ ...t, due: e.target.value }))} className={`${selCls} mt-1 h-9 text-sm`} />
              </label>
              <label className="text-xs font-semibold text-slate-600">Hours
                <input type="number" min="0" step="0.5" value={tpl.hours} onChange={(e) => setTpl((t) => ({ ...t, hours: e.target.value }))} placeholder="—" className={`${selCls} mt-1 h-9 text-sm`} />
              </label>
            </div>
            <label className="mt-3 block text-xs font-semibold text-slate-600">Notes for the designer
              <textarea rows={2} value={tpl.notes} onChange={(e) => setTpl((t) => ({ ...t, notes: e.target.value }))} maxLength={1500}
                placeholder="Colours, placement, deadline details…" className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-700 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500" />
            </label>
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                <span className="text-sm font-semibold text-slate-700">{picked.length} of {rows.filter((r) => !r.task).length} open artwork{rows.filter((r) => !r.task).length === 1 ? '' : 's'} selected</span>
                {picked.slice(0, 8).map((r) => (
                  <span key={r.no} className="inline-flex items-center gap-1 rounded-md bg-white px-1.5 py-0.5 text-[11px] font-medium text-brand-700 ring-1 ring-brand-200">
                    {r.thumb && <img src={r.thumb} alt="" className="h-5 w-5 rounded object-contain" />}{r.no}
                  </span>
                ))}
                {picked.length > 8 && <span className="text-xs text-slate-500">+{picked.length - 8} more</span>}
                <span className="text-xs text-slate-400">(tick or untick in the table below)</span>
              </div>
              <button type="button" onClick={assignOrderTask} disabled={tplBusy || !picked.length}
                className="inline-flex h-9 items-center gap-2 rounded-lg bg-brand-600 px-4 text-sm font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50">
                {tplBusy ? 'Assigning…' : `Assign to designer${picked.length ? ` (${picked.length})` : ''}`}
              </button>
            </div>
            {tplMsg && (
              <div role="status" className={`mt-2 rounded-md px-3 py-2 text-sm ${tplMsg.ok ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200' : 'bg-rose-50 text-rose-700 ring-1 ring-rose-200'}`}>
                {tplMsg.text}{tplMsg.ok && <> <Link to="/tasks" className="font-semibold underline">Open Tasks</Link></>}
              </div>
            )}
          </div>
        )}
        {body}
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-slate-200 px-5 py-3">
        <button type="button" onClick={() => onOpenSalesOrder?.()} disabled={!onOpenSalesOrder}
          className="inline-flex items-center gap-2 rounded-lg border border-brand-600 bg-white px-4 py-2 text-sm font-semibold text-brand-700 hover:bg-brand-50 disabled:opacity-50">
          {IcBack} Back to Sales Order
        </button>
        {tmBtn}
      </div>
    </div>
  )
}
