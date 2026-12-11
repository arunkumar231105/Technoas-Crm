import { useEffect, useMemo, useRef, useState } from 'react'
import { api, getToken } from '../../lib/api.js'
import { designStudio, orderRefs } from '../../lib/designstudio.js'

// Lead panel → Mockups. Pick one of the customer's artworks (their Nextcloud
// folder) or upload one, choose garment / size / colour / placement / width, and
// the exact mockup comes back from the Design Studio API in about a second.
// The agent approves it here, then records the customer's answer — nothing is
// "approved" by the system itself.

const PLACEMENT_LABEL = {
  front_center: 'Front center', left_chest: 'Left chest', right_chest: 'Right chest', pocket: 'Pocket',
  back_center: 'Back center', back_neck: 'Back neck',
}
const STATUS_STYLE = {
  approved: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  rejected: 'bg-rose-50 text-rose-700 ring-rose-200',
  pending: 'bg-amber-50 text-amber-700 ring-amber-200',
}
const fmtTime = (v) => v ? new Date(v).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : ''

function Badge({ label, status }) {
  const st = status === 'waiting_for_agent_review' ? 'waiting' : status
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${STATUS_STYLE[status] || 'bg-slate-50 text-slate-500 ring-slate-200'}`}>
      {label}: {st?.replace(/_/g, ' ')}
    </span>
  )
}

function Warnings({ list }) {
  if (!list?.length) return null
  return (
    <ul className="mt-2 space-y-1">
      {list.map((w, i) => (
        <li key={i} className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-800">
          <span className="font-semibold">{w.code.replace(/_/g, ' ').toLowerCase()}</span> — {w.message}
        </li>
      ))}
    </ul>
  )
}

function MockupCard({ m, cid, notify, onChanged, big }) {
  const [busy, setBusy] = useState('')
  const [notes, setNotes] = useState('')
  const decide = async (stage, decision) => {
    setBusy(`${stage}:${decision}`)
    try { await designStudio.decide(cid, m.job_id, { stage, decision, notes }); setNotes(''); onChanged?.() }
    catch (e) { notify?.(e.message || 'Could not save the decision', 'error') }
    setBusy('')
  }
  const g = m.garment || {}
  const copy = async () => {
    try { await navigator.clipboard.writeText(m.mockup_url); notify?.('Mockup link copied — it works for 7 days') }
    catch { window.prompt('Copy the link', m.mockup_url) }
  }
  return (
    <div className={`rounded-xl border border-slate-200 bg-white p-2.5 ${big ? '' : 'flex gap-3'}`} data-job={m.job_id}>
      <a href={m.mockup_url} target="_blank" rel="noreferrer" className={`block shrink-0 overflow-hidden rounded-lg border border-slate-100 bg-white ${big ? 'mb-2' : 'w-24'}`}>
        {m.mockup_url ? <img src={m.mockup_url} alt="Mockup" className="h-auto w-full" loading="lazy" /> : <div className="grid h-24 place-items-center text-[10px] text-slate-400">{m.status}</div>}
      </a>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]">
          <strong className="font-semibold text-slate-800">{[g.color, g.size, g.side?.toUpperCase()].filter(Boolean).join(' · ')}</strong>
          <span className="text-slate-500">{PLACEMENT_LABEL[m.placement?.name] || m.placement?.name}</span>
          <span className="font-semibold text-slate-800">{m.final_print_width_in}" × {m.final_print_height_in}"</span>
        </div>
        <div className="mt-0.5 text-[10px] text-slate-400">{m.job_id} · {m.scale_status?.replace(/_/g, ' ')} · {m.artwork?.effective_dpi} DPI · {fmtTime(m.created_at)}</div>
        <div className="mt-1.5 flex flex-wrap gap-1">
          <Badge label="Agent" status={m.agent_status} />
          <Badge label="Customer" status={m.customer_status} />
        </div>
        {big && <Warnings list={m.warnings} />}
        {(m.agent_status === 'pending' || m.customer_status === 'pending') && (
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={m.agent_status === 'pending' ? 'Note (optional)' : 'What the customer said (optional)'}
            className="mt-2 w-full rounded-md border border-slate-200 px-2 py-1 text-[11px]" />
        )}
        <div className="mt-2 flex flex-wrap gap-1.5">
          {m.agent_status === 'pending' && (<>
            <button disabled={!!busy} onClick={() => decide('agent_review', 'approved')} className="rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">{busy === 'agent_review:approved' ? 'Saving…' : '✓ Approve mockup'}</button>
            <button disabled={!!busy} onClick={() => decide('agent_review', 'rejected')} className="rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50">Reject</button>
          </>)}
          {m.agent_status === 'approved' && m.customer_status === 'pending' && (<>
            <button disabled={!!busy} onClick={() => decide('customer', 'approved')} className="rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">{busy === 'customer:approved' ? 'Saving…' : '✓ Customer approved'}</button>
            <button disabled={!!busy} onClick={() => decide('customer', 'rejected')} className="rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50">Customer rejected</button>
          </>)}
          {m.mockup_url && <button onClick={copy} className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">Copy link</button>}
        </div>
      </div>
    </div>
  )
}

const QA_TEXT = { pending: 'Waiting for QA in Design Studio', approved: 'Released for print', rejected: 'Rejected by QA' }

function GangsheetCard({ g }) {
  const busy = ['queued', 'processing'].includes(g.status)
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-2.5" data-job={g.job_id}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]">
        <strong className="font-semibold text-slate-800">Gang sheet</strong>
        <span className="text-slate-500">{g.film_width_in}" film{g.length_in ? ` · ${g.length_in}" long` : ''}{g.layout ? ` · ${g.layout.total_pieces} pcs` : ''}</span>
        {g.layout && <span className="font-semibold text-slate-800">≈ ${g.layout.estimated_price}</span>}
      </div>
      <div className="mt-0.5 text-[10px] text-slate-400">{g.job_id} · {fmtTime(g.created_at)}{g.layout ? ` · ${Math.round(g.layout.film_utilization * 100)}% of film used` : ''}</div>
      {busy && <div className="mt-2 rounded-md bg-sky-50 px-2 py-1.5 text-[11px] font-semibold text-sky-700">Packing the sheet…</div>}
      {g.status === 'failed' && <div className="mt-2 rounded-md bg-rose-50 px-2 py-1.5 text-[11px] text-rose-700">{g.error || 'The sheet could not be made.'}</div>}
      {g.status === 'ready' && (<>
        <div className="mt-1.5">
          <span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${STATUS_STYLE[g.qa_status] || 'bg-slate-50 text-slate-500 ring-slate-200'}`}>QA: {QA_TEXT[g.qa_status] || g.qa_status}</span>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2">
          {(g.sheets || []).map((sh) => (
            <div key={sh.index} className="overflow-hidden rounded-lg border border-slate-100">
              <a href={sh.preview_url} target="_blank" rel="noreferrer" className="block bg-slate-50"><img src={sh.preview_url} alt={`Sheet ${sh.index}`} className="max-h-60 w-full object-contain object-top" loading="lazy" /></a>
              <div className="px-1.5 py-1 text-[10px] text-slate-500">Sheet {sh.index}: {sh.width_in}" × {sh.length_in}" · {sh.pieces} pcs</div>
              {sh.print_url
                ? <a href={sh.print_url} target="_blank" rel="noreferrer" className="block bg-emerald-600 py-1 text-center text-[10px] font-semibold text-white hover:bg-emerald-700">⬇ Print file (300 DPI)</a>
                : g.qa_status === 'approved' && !sh.print_ready
                  ? <div className="bg-sky-50 py-1 text-center text-[10px] font-semibold text-sky-700">Preparing print file…</div>
                  : <div className="bg-slate-100 py-1 text-center text-[10px] text-slate-400">Print file locked until QA</div>}
            </div>
          ))}
        </div>
        <Warnings list={(g.warnings || []).filter((w) => w.code !== 'ITEM_NOT_CUSTOMER_APPROVED' || g.qa_status === 'pending')} />
      </>)}
    </div>
  )
}

function GangsheetBuilder({ cid, mockups, refs, notify, onCreated }) {
  const [qty, setQty] = useState({})        // job_id -> quantity (ticked when present)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const usable = mockups.filter((m) => m.status === 'ready' && m.customer_status !== 'rejected')
  const picked = Object.entries(qty).filter(([, n]) => n > 0)
  const unapproved = picked.filter(([id]) => usable.find((m) => m.job_id === id)?.customer_status !== 'approved').length
  const toggle = (id) => setQty((q) => { const n = { ...q }; if (n[id]) delete n[id]; else n[id] = 1; return n })
  const create = async () => {
    setBusy(true); setErr('')
    try {
      const job = await designStudio.createGangsheet(cid, {
        items: picked.map(([mockup_job_id, quantity]) => ({ mockup_job_id, quantity })),
        po_number: refs.order_id, order_number: refs.lead_id, ...refs,
      })
      setQty({})
      notify?.('Gang sheet started — packing now')
      onCreated?.(job)
    } catch (e) { setErr(e.message) }
    setBusy(false)
  }
  if (!usable.length) return <div className="rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-500">Make a mockup first — gang sheet pieces print at exactly their mockup's size.</div>
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-2.5">
      <div className="space-y-1.5">
        {usable.map((m) => {
          const on = qty[m.job_id] != null
          return (
            <label key={m.job_id} className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 ${on ? 'border-brand-300 bg-brand-50/40' : 'border-slate-100'}`}>
              <input type="checkbox" checked={on} onChange={() => toggle(m.job_id)} />
              {m.mockup_url && <img src={m.mockup_url} alt="" className="h-10 w-8 rounded object-cover" loading="lazy" />}
              <span className="min-w-0 flex-1 text-[11px]">
                <span className="font-semibold text-slate-700">{m.final_print_width_in}" × {m.final_print_height_in}"</span>
                <span className="text-slate-500"> · {[m.garment?.color, m.garment?.size, PLACEMENT_LABEL[m.placement?.name]].filter(Boolean).join(' · ')}</span>
                <span className={`ml-1 ${m.customer_status === 'approved' ? 'text-emerald-600' : 'text-amber-600'}`}>{m.customer_status === 'approved' ? '✓ customer approved' : '· not customer-approved'}</span>
              </span>
              {on && (
                <input type="number" min="1" value={qty[m.job_id]} onChange={(e) => setQty((q) => ({ ...q, [m.job_id]: Math.max(1, parseInt(e.target.value, 10) || 1) }))}
                  className="w-16 rounded-md border border-slate-200 px-1.5 py-0.5 text-[12px]" aria-label="Quantity" />
              )}
            </label>
          )
        })}
      </div>
      {unapproved > 0 && <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-800">{unapproved} ticked mockup{unapproved > 1 ? 's are' : ' is'} not customer-approved — QA will have to override before it prints.</div>}
      {err && <div className="mt-2 rounded-md border border-rose-200 bg-rose-50 px-2 py-1.5 text-[11px] text-rose-700">{err}</div>}
      <button onClick={create} disabled={busy || !picked.length}
        className="mt-2 w-full rounded-lg bg-violet-600 py-2 text-[13px] font-semibold text-white hover:bg-violet-700 disabled:opacity-50">
        {busy ? 'Sending…' : `📐 Create gang sheet${picked.length ? ` (${picked.reduce((a, [, n]) => a + n, 0)} pcs)` : ''}`}
      </button>
    </div>
  )
}

/**
 * Bari tasveer, poore panel par. Escape ya bahar click se band.
 *
 * Peeche ka chaukor pattern jaan boojh kar hai: shafaaf PNG par safed bhar
 * dena agent ko dhoka deta hai ke background safed hai — jabke wo khali hai,
 * aur chhapai me farq isi se parta hai.
 */
// Tile ki tasveer. Pehli koshish chhoti copy (sasti), na chale to bari.
// Dono na chalein tabhi lafz dikhta hai — pehle lafz hi pehli soorat tha.
function TileImg({ src, fallback, label }) {
  const [url, setUrl] = useState(src)
  const [dead, setDead] = useState(false)
  useEffect(() => { setUrl(src); setDead(false) }, [src])
  if (dead || !url) return <div className="grid h-16 place-items-center text-[9px] text-slate-400">{label}</div>
  return (
    <img src={url} alt="" loading="lazy" className="h-16 w-full object-contain"
      onError={() => { if (fallback && url !== fallback) setUrl(fallback); else setDead(true) }} />
  )
}

function Lightbox({ src, title, onClose }) {
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', k)
    return () => document.removeEventListener('keydown', k)
  }, [onClose])
  if (!src) return null
  return (
    <div onClick={onClose}
      className="fixed inset-0 z-[100] flex flex-col bg-slate-900/80 p-4 backdrop-blur-sm">
      <div className="mb-2 flex shrink-0 items-center justify-between gap-3 text-white">
        <span className="truncate text-[12px] font-semibold">{title}</span>
        <div className="flex items-center gap-2">
          <a href={src} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}
            className="rounded-md bg-white/15 px-2 py-1 text-[11px] font-semibold hover:bg-white/25">Open full size ↗</a>
          <button onClick={onClose} aria-label="Close"
            className="rounded-md bg-white/15 px-2.5 py-1 text-[13px] font-bold leading-none hover:bg-white/25">×</button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto rounded-lg"
        style={{ backgroundColor: '#e2e8f0', backgroundImage: 'linear-gradient(45deg,#cbd5e1 25%,transparent 25%,transparent 75%,#cbd5e1 75%),linear-gradient(45deg,#cbd5e1 25%,transparent 25%,transparent 75%,#cbd5e1 75%)', backgroundSize: '18px 18px', backgroundPosition: '0 0,9px 9px' }}>
        <img src={src} alt={title || ''} onClick={(e) => e.stopPropagation()}
          className="mx-auto block max-h-full max-w-full object-contain" />
      </div>
    </div>
  )
}

export function DesignStudioMockupTab({ conversationId: cid, lead, notify, active }) {
  const [opts, setOpts] = useState(null)
  const [arts, setArts] = useState({ loading: true, folder: null, list: [], reason: '' })
  const [art, setArt] = useState(null)           // selected Design Studio artwork
  const [artBusy, setArtBusy] = useState('')     // name of the file being prepared
  const [form, setForm] = useState({ garment_type: 'T-Shirt', garment_size: 'L', garment_color: 'Black', placement: 'front_center', requested_print_width_in: '', generate_label: true })
  const [gen, setGen] = useState({ busy: false, error: '', last: null })
  const [jobs, setJobs] = useState([])
  const mockups = jobs.filter((j) => j.type === 'mockup')
  const sheets = jobs.filter((j) => j.type === 'gangsheet')
  const [err, setErr] = useState('')
  const [zoom, setZoom] = useState(null)      // { src, title } — bari tasveer
  const fileRef = useRef(null)
  const refs = useMemo(() => orderRefs(cid, lead), [cid, lead?.link, lead?.customer])  // eslint-disable-line react-hooks/exhaustive-deps

  const loadMockups = () => designStudio.list(cid).then(setJobs).catch((e) => setErr(e.message))

  // A sheet takes a few seconds to pack: refresh while one is queued/processing.
  const packing = sheets.some((g) => ['queued', 'processing'].includes(g.status) || (g.qa_status === 'approved' && g.print_status === 'rendering'))
  useEffect(() => {
    if (!packing || !active) return undefined
    const t = setTimeout(loadMockups, 2500)
    return () => clearTimeout(t)
  }, [packing, active, jobs])   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!cid || !active) return
    let live = true
    setErr('')
    if (!opts) designStudio.options().then((o) => live && setOpts(o)).catch((e) => live && setErr(e.message))
    api.get(`/api/lead-artworks/${encodeURIComponent(cid)}`)
      .then((r) => live && setArts({ loading: false, folder: r.folder, list: (r.artworks || []).filter((a) => /\.(png|jpe?g)$/i.test(a.name)), reason: r.reason || '' }))
      .catch((e) => live && setArts({ loading: false, folder: null, list: [], reason: e.message }))
    loadMockups()
    return () => { live = false }
  }, [cid, active])   // eslint-disable-line react-hooks/exhaustive-deps

  // A big original can take minutes to come off Nextcloud: the bridge answers
  // "preparing" and we ask again until it is ready.
  const pickFolderArt = async (a) => {
    setArtBusy(a.name); setErr('')
    try {
      for (let i = 0; i < 200; i++) {
        const r = await designStudio.artworkFromFolder({ folder: arts.folder, sub: a.sub, name: a.name, ...refs })
        if (r.status !== 'preparing') { setArt(r); break }
        await new Promise((ok) => setTimeout(ok, 2500))
      }
    } catch (e) { setErr(e.message) }
    setArtBusy('')
  }
  const uploadArt = async (file) => {
    if (!file) return
    setArtBusy(file.name); setErr('')
    try {
      const data = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(file) })
      setArt(await designStudio.uploadArtwork({ data, name: file.name, ...refs }))
    } catch (e) { setErr(e.message) }
    setArtBusy('')
    if (fileRef.current) fileRef.current.value = ''
  }

  const generate = async () => {
    if (!art) return
    setGen({ busy: true, error: '', last: gen.last })
    try {
      const p = opts?.placements?.[form.placement]
      const r = await designStudio.generate(cid, {
        ...form, ...refs, artwork_id: art.artwork_id, side: p?.side,
        requested_print_width_in: form.requested_print_width_in ? Number(form.requested_print_width_in) : undefined,
      })
      setGen({ busy: false, error: '', last: r })
      loadMockups()
    } catch (e) { setGen({ busy: false, error: e.message, last: gen.last }) }
  }

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }))
  const thumb = (a) => `/api/lead-artwork-thumb?folder=${encodeURIComponent(arts.folder || '')}&file=${encodeURIComponent(a.name)}&t=${encodeURIComponent(getToken() || '')}`
  // Bari tasveer ka pata. Thumbnail 360px ka hai — us me ye dekhna mumkin hi
  // nahi ke design saaf hai ya kinare kat rahe hain.
  const big = (a) => `/api/lead-artwork-web?folder=${encodeURIComponent(arts.folder || '')}&file=${encodeURIComponent(a.name)}&t=${encodeURIComponent(getToken() || '')}`
  const placement = opts?.placements?.[form.placement]
  const types = opts?.garment_types?.length ? opts.garment_types : ['T-Shirt', 'Hoodie', 'Tank Top', 'V-Neck']
  const lastIsListed = gen.last && mockups.some((m) => m.job_id === gen.last.job_id)
  const latest = lastIsListed ? mockups.find((m) => m.job_id === gen.last.job_id) : gen.last

  return (
    <div className="space-y-4 text-[12px]" data-tab="mockups">
      {zoom && <Lightbox src={zoom.src} title={zoom.title} onClose={() => setZoom(null)} />}
      {err && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700">{err}</div>}

      {/* 1 · Artwork */}
      <section>
        <div className="mb-1.5 flex items-center justify-between">
          <h4 className="text-[12px] font-bold text-slate-700">1 · Artwork</h4>
          <button onClick={() => fileRef.current?.click()} className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">⬆ Upload file</button>
          <input ref={fileRef} type="file" accept="image/png,image/jpeg" className="hidden" onChange={(e) => uploadArt(e.target.files?.[0])} />
        </div>
        {arts.loading ? <div className="py-3 text-center text-[11px] text-slate-400">Loading the customer's artworks…</div>
          : arts.list.length === 0 ? <div className="rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-500">No PNG/JPEG artwork in this customer's folder{arts.reason ? ` (${arts.reason})` : ''}. Upload one instead.</div>
          : (
            <div className="nice-scroll grid max-h-44 grid-cols-4 gap-1.5 overflow-y-auto">
              {arts.list.map((a) => (
                <div key={a.name} className="group relative">
                  <button onClick={() => pickFolderArt(a)} disabled={!!artBusy} title={a.name}
                    className={`block w-full overflow-hidden rounded-lg border bg-white text-left ${art?.name === a.name ? 'border-brand-500 ring-2 ring-brand-200' : 'border-slate-200 hover:border-slate-400'}`}>
                    <TileImg src={a.has_thumb ? thumb(a) : big(a)} fallback={a.has_thumb ? big(a) : null} label={a.stage || 'file'} />
                    <div className="truncate px-1 pb-0.5 text-[9px] text-slate-500">{a.artwork_no}</div>
                    {artBusy === a.name && <div className="absolute inset-0 grid place-items-center bg-white/85 px-1 text-center text-[9px] font-semibold leading-tight text-brand-600">Downloading from Nextcloud…</div>}
                  </button>
                  {/* Tile par click artwork CHUNTA hai (mockup ke liye). Bara kar ke
                      dekhna alag kaam hai, is liye alag button. */}
                  <button type="button" title="View larger"
                    onClick={() => setZoom({ src: big(a), title: a.artwork_no || a.name })}
                    className="absolute right-0.5 top-0.5 grid h-5 w-5 place-items-center rounded bg-white/85 text-[10px] font-bold text-slate-600 opacity-0 shadow-sm transition hover:bg-white focus:opacity-100 group-hover:opacity-100">
                    ⤢
                  </button>
                </div>
              ))}
            </div>
          )}
        {artBusy && !arts.list.some((a) => a.name === artBusy) && <div className="mt-1 text-[11px] text-brand-600">Uploading {artBusy}…</div>}
        {art && (
          <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
              <strong className="truncate">{art.name || art.artwork_id}</strong>
              <span className="text-slate-500">{art.width_px}×{art.height_px} px ({art.ratio})</span>
              <span className={art.background === 'transparent' ? 'text-emerald-700' : 'text-amber-700'}>background: {art.background?.replace('_', ' ')}</span>
              <span className="text-slate-500">sharp up to {art.print_size_at_300dpi_in?.width}" wide</span>
            </div>
            <Warnings list={art.warnings} />
          </div>
        )}
      </section>

      {/* 2 · Garment and print */}
      <section className={art ? '' : 'pointer-events-none opacity-50'}>
        <h4 className="mb-1.5 text-[12px] font-bold text-slate-700">2 · Garment and print</h4>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex flex-col gap-0.5 text-[11px] text-slate-500">Garment
            <select value={form.garment_type} onChange={(e) => set('garment_type', e.target.value)} className="rounded-md border border-slate-200 px-2 py-1 text-[12px] text-slate-800">
              {types.map((t) => <option key={t}>{t}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-0.5 text-[11px] text-slate-500">Size
            <select value={form.garment_size} onChange={(e) => set('garment_size', e.target.value)} className="rounded-md border border-slate-200 px-2 py-1 text-[12px] text-slate-800">
              {(opts?.sizes || ['S', 'M', 'L', 'XL', '2XL']).map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
        </div>
        <div className="mt-2 text-[11px] text-slate-500">Colour: <strong className="text-slate-700">{form.garment_color}</strong></div>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {(opts?.colors || []).map((c) => (
            <button key={c.name} title={c.name} onClick={() => set('garment_color', c.name)}
              style={{ background: c.hex }}
              className={`h-6 w-6 rounded-full border ${form.garment_color === c.name ? 'ring-2 ring-brand-500 ring-offset-1' : 'border-slate-300'}`} />
          ))}
        </div>
        <div className="mt-2 text-[11px] text-slate-500">Placement</div>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {Object.keys(PLACEMENT_LABEL).map((p) => (
            <button key={p} onClick={() => set('placement', p)}
              className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${form.placement === p ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>
              {PLACEMENT_LABEL[p]}
            </button>
          ))}
        </div>
        <div className="mt-2 grid grid-cols-2 items-end gap-2">
          <label className="flex flex-col gap-0.5 text-[11px] text-slate-500">Print width (inches)
            <input type="number" min="0.5" step="0.25" value={form.requested_print_width_in} onChange={(e) => set('requested_print_width_in', e.target.value)}
              placeholder={placement ? `default ${placement.default_width_in}"` : 'default'} className="rounded-md border border-slate-200 px-2 py-1 text-[12px] text-slate-800" />
          </label>
          <div className="pb-1 text-[10px] text-slate-400">{placement ? `max ${placement.max_width_in}" × ${placement.max_height_in}" on size L` : ''}</div>
        </div>
        <label className="mt-2 flex items-center gap-2 text-[11px] text-slate-600">
          <input type="checkbox" checked={form.generate_label} onChange={(e) => set('generate_label', e.target.checked)} />
          Print size label on the image
        </label>
        <button onClick={generate} disabled={!art || gen.busy}
          className="mt-3 w-full rounded-lg bg-brand-600 py-2 text-[13px] font-semibold text-white hover:bg-brand-700 disabled:opacity-50">
          {gen.busy ? 'Generating…' : '🎨 Generate mockup'}
        </button>
        {gen.error && <div className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700">{gen.error}</div>}
      </section>

      {/* Result */}
      {latest && (
        <section>
          <h4 className="mb-1.5 flex items-center justify-between text-[12px] font-bold text-slate-700">
            <span>Result</span>
            {gen.last?.elapsed_ms != null && <span className="text-[10px] font-medium text-slate-400">ready in {(gen.last.elapsed_ms / 1000).toFixed(1)} s{gen.last.reused ? ' · same as before' : ''}</span>}
          </h4>
          <MockupCard m={latest} cid={cid} notify={notify} onChanged={loadMockups} big />
        </section>
      )}

      {/* 3 · Gang sheet */}
      <section>
        <h4 className="mb-1.5 text-[12px] font-bold text-slate-700">3 · Gang sheet</h4>
        <GangsheetBuilder cid={cid} mockups={mockups} refs={refs} notify={notify} onCreated={loadMockups} />
        {sheets.length > 0 && (
          <div className="mt-2 space-y-2">
            {sheets.map((g) => <GangsheetCard key={g.job_id} g={g} />)}
          </div>
        )}
        <p className="mt-1.5 text-[10px] text-slate-400">Pieces print at their mockup's size on 22" film, 300 DPI. The print file unlocks when QA clicks "Release for print" in Design Studio → Design Jobs.</p>
      </section>

      {/* History */}
      <section>
        <h4 className="mb-1.5 text-[12px] font-bold text-slate-700">This customer's mockups ({mockups.length})</h4>
        {mockups.length === 0 ? <div className="rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-500">None yet.</div> : (
          <div className="space-y-2">
            {mockups.filter((m) => m.job_id !== latest?.job_id).map((m) => (
              <MockupCard key={m.job_id} m={m} cid={cid} notify={notify} onChanged={loadMockups} />
            ))}
          </div>
        )}
        <p className="mt-2 text-[10px] text-slate-400">Filed in Design Studio under order {refs.order_id}. Approvals are recorded with your name; the team also sees them on Design Studio → Design Jobs.</p>
      </section>
    </div>
  )
}
