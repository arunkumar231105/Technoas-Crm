// ============================================================
// Auto mockup card — under a customer's picture in the chat.
// The server (automockup.js) makes a T-shirt mockup by itself when the picture is
// clear artwork (transparent, or a plain/checkerboard background it can remove);
// for photos and busy pictures it waits for the agent's "Make mockup".
// NOTHING goes to the customer until the agent presses Send here.
// ============================================================
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, getToken } from '../../lib/api.js'

const enc = encodeURIComponent
const BASE = '/api/design-studio'

/** This chat's auto mockups, polled while the chat is open. */
export function useAutoMockups(cid) {
  const [items, setItems] = useState([])
  const cidRef = useRef(cid)
  cidRef.current = cid
  const load = useCallback(async () => {
    const want = cidRef.current
    if (!want) return
    try {
      const r = await api.get(`${BASE}/auto/${enc(want)}`)
      if (cidRef.current === want) setItems(r?.items || [])    // a slower reply for the previous chat must not win
    } catch { if (cidRef.current === want) setItems([]) }
  }, [])
  useEffect(() => { setItems([]); load() }, [cid, load])
  const busy = items.some((x) => x.status === 'working')
  useEffect(() => {
    if (!cid) return undefined
    const t = setInterval(load, busy ? 4000 : 15000)
    return () => clearInterval(t)
  }, [cid, busy, load])
  return { items, reload: load, cid }
}

function useMockupImage(cid, jobId) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    if (!cid || !jobId) return undefined
    let url = '', live = true
    fetch(`${BASE}/mockup-image/${enc(cid)}/${enc(jobId)}`, { headers: { Authorization: `Bearer ${getToken() || ''}` } })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => { if (b && live) { url = URL.createObjectURL(b); setSrc(url) } })
      .catch(() => {})
    return () => { live = false; if (url) URL.revokeObjectURL(url) }
  }, [cid, jobId])
  return src
}

const BG_LABEL = { transparent: 'transparent background', checkerboard: 'checkerboard background removed', white: 'white background removed', solid_color: 'plain background removed' }

function ReadyCard({ it, cid, onDone, onChange, toast }) {
  const src = useMockupImage(cid, it.job_id)
  const [busy, setBusy] = useState('')
  const w = it.info?.final_print_width_in
  const send = async () => {
    if (!confirm('Send this mockup to the customer?')) return
    setBusy('send')
    try {
      const res = await fetch(`${BASE}/mockup-image/${enc(cid)}/${enc(it.job_id)}`, { headers: { Authorization: `Bearer ${getToken() || ''}` } })
      if (!res.ok) throw new Error(`Could not fetch the mockup image (${res.status})`)
      const blob = await res.blob()
      const dataBase64 = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(blob) })
      await api.post('/api/meta/send-file', {
        conversationId: cid, fileName: `mockup-${it.garment_color || 'tshirt'}.png`, fileType: 'image/png', dataBase64,
        text: `Here is the mockup of your design — T-Shirt · ${it.garment_color || ''} · front.`,
      })
      await api.post(`${BASE}/auto/${enc(cid)}/${it.id}/sent`, {})
      toast?.('Mockup sent to the customer.', 'success')
      onDone()
    } catch (e) { toast?.(e.message || 'Send failed', 'error') }
    setBusy('')
  }
  const dismiss = async () => {
    setBusy('dismiss')
    try { await api.post(`${BASE}/auto/${enc(cid)}/${it.id}/dismiss`, {}); onDone() } catch (e) { toast?.(e.message, 'error') }
    setBusy('')
  }
  return (
    <div className="mt-1.5 w-full max-w-[22rem] overflow-hidden rounded-xl bg-white shadow-sm ring-1 ring-violet-200">
      <div className="flex items-center gap-1.5 bg-violet-50 px-3 py-1.5 text-[11px] font-bold text-violet-800">
        ✨ Auto mockup ready <span className="font-normal text-violet-500">· check before sending</span>
      </div>
      <div className="flex gap-3 p-2.5">
        <div className="grid h-24 w-24 shrink-0 place-items-center overflow-hidden rounded-lg bg-slate-50 ring-1 ring-slate-100">
          {src ? <img src={src} alt="Auto mockup" className="h-full w-full object-contain" /> : <span className="text-[10px] text-slate-400">Loading…</span>}
        </div>
        <div className="min-w-0 flex-1 text-[11.5px] leading-snug text-slate-600">
          <p className="font-semibold text-slate-800">{it.garment_color || ''} T-shirt · front centre</p>
          {w ? <p>Print {Number(w).toFixed(1)}″ wide{it.info?.final_print_height_in ? ` × ${Number(it.info.final_print_height_in).toFixed(1)}″` : ''}</p> : null}
          {BG_LABEL[it.background] && <p className="text-slate-400">{BG_LABEL[it.background]}</p>}
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button disabled={!!busy} onClick={send} className="rounded-lg bg-violet-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-violet-700 disabled:opacity-50">{busy === 'send' ? 'Sending…' : 'Send'}</button>
            <button disabled={!!busy} onClick={() => onChange(it)} className="rounded-lg px-2.5 py-1 text-[11px] font-semibold text-slate-700 ring-1 ring-slate-300 hover:bg-slate-50">Change</button>
            <button disabled={!!busy} onClick={dismiss} className="rounded-lg px-2 py-1 text-[11px] text-slate-400 hover:text-slate-600">Dismiss</button>
          </div>
        </div>
      </div>
    </div>
  )
}

/**
 * Every auto-mockup row for this message (a message can carry several pictures).
 * am = useAutoMockups(cid); openMockups = the chat's "open the Mockups tab" action.
 */
export default function AutoMockupCard({ m, am, openMockups, toast }) {
  const cid = am?.cid
  const mine = (am?.items || []).filter((x) => String(x.message_ref || '').startsWith(`${m.id}#`))
  if (!cid || !mine.length) return null

  const make = async (it) => {
    try { await api.post(`${BASE}/auto/${enc(cid)}/${it.id}/make`, {}); am.reload() }
    catch (e) { toast?.(e.message || 'Could not start', 'error') }
  }
  const change = async (it) => {
    // Put this artwork in the Mockups tab's input queue with the auto settings, then open the tab.
    try {
      await api.post(`${BASE}/queue/${enc(cid)}`, {
        artwork_id: it.artwork_id, name: 'Customer picture (auto mockup)',
        settings: { item: 'T-Shirt', style: '', color: it.garment_color || 'Black', mode: 'Single', size: 'L', sizes: ['L'],
          sizing: 'Same size', ref: 'L', place: 'front_center', width: null, top: 'default', factors: {}, overrides: {} },
      })
      openMockups?.()
    } catch (e) { toast?.(e.message || 'Could not open the Mockups tab', 'error') }
  }

  return (
    <div className="w-full space-y-1">
      {mine.map((it) => {
        if (it.status === 'dismissed') return null
        if (it.status === 'ready') return <ReadyCard key={it.id} it={it} cid={cid} onDone={am.reload} onChange={change} toast={toast} />
        if (it.status === 'working') return (
          <div key={it.id} className="mt-1.5 inline-flex items-center gap-1.5 rounded-full bg-violet-50 px-2.5 py-1 text-[11px] font-semibold text-violet-700 ring-1 ring-violet-200">
            <span className="h-2 w-2 animate-pulse rounded-full bg-violet-500" /> Making a mockup…
          </div>
        )
        if (it.status === 'sent') return (
          <div key={it.id} className="mt-1 text-[10.5px] text-emerald-700">✓ Mockup sent{it.acted_by ? ` by ${it.acted_by}` : ''}</div>
        )
        // manual (photo / busy background / small) or failed
        return (
          <div key={it.id} className="mt-1.5 flex max-w-[22rem] flex-wrap items-center gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-500 ring-1 ring-slate-200">
            <span className="min-w-0 flex-1">{it.status === 'failed' ? `Couldn't make a mockup: ${it.reason || 'error'}` : `${it.reason || 'Not clear artwork'} — no auto mockup.`}</span>
            <button onClick={() => make(it)} className="rounded-md bg-white px-2 py-0.5 text-[11px] font-bold text-violet-700 ring-1 ring-violet-300 hover:bg-violet-50">
              {it.status === 'failed' ? 'Try again' : 'Make mockup'}
            </button>
          </div>
        )
      })}
    </div>
  )
}
