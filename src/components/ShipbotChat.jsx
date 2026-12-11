// ============================================================
// Shipping Bot, in the chat.
//
//  <ShipbotToggle>  header switch, per chat. OFF by default: an agent turns it on.
//                   ON  → the bot answers "where is my order?" by itself and tells
//                         the customer whenever the carrier moves the parcel.
//                   OFF → nothing is sent on its own; the same message is waiting
//                         in <ShipbotDrafts> and only a click sends it.
//  <ShipbotDrafts>  the prepared messages above the composer: edit, "Send to chat",
//                   or dismiss.
//
// Both read the same state (/api/printshop/shipbot/chat/:id) and refresh each
// other through a window event, so the switch and the cards never disagree.
// ============================================================
import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { useToast } from './ToastContext.jsx'

const enc = encodeURIComponent
const POLL_MS = 6000
const EVT = 'shipbot-changed'

function useShipbot(convId) {
  const [state, setState] = useState({ enabled: false, pending: [], botReady: true, loaded: false })
  const load = useCallback(async () => {
    if (!convId) return
    try {
      const r = await api.get(`/api/printshop/shipbot/chat/${enc(convId)}`)
      setState({ enabled: !!r.enabled, pending: r.pending || [], botReady: r.botReady !== false, loaded: true })
    } catch { /* the bridge being down must never break the chat */ }
  }, [convId])
  useEffect(() => {
    setState({ enabled: false, pending: [], botReady: true, loaded: false })
    load()
    const t = setInterval(() => { if (!document.hidden) load() }, POLL_MS)
    const onEvt = (e) => { if (!e.detail?.convId || e.detail.convId === convId) load() }
    window.addEventListener(EVT, onEvt)
    return () => { clearInterval(t); window.removeEventListener(EVT, onEvt) }
  }, [convId, load])
  const poke = () => window.dispatchEvent(new CustomEvent(EVT, { detail: { convId } }))
  return { ...state, load, poke, setState }
}

export function ShipbotToggle({ convId }) {
  const toast = useToast()
  const { enabled, botReady, loaded, setState, poke, pending, load } = useShipbot(convId)
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  if (!convId || !loaded) return null

  const flip = async () => {
    if (busy) return
    const next = !enabled
    setBusy(true)
    setState((s) => ({ ...s, enabled: next }))          // optimistic
    try {
      const r = await api.post(`/api/printshop/shipbot/chat/${enc(convId)}/toggle`, { enabled: next })
      toast(next
        ? (r.botReady ? 'Auto tracking ON — the bot will answer tracking questions and send status updates here.'
                      : 'Auto tracking ON, but the bot has no login yet — updates will wait as drafts for you to send.')
        : 'Auto tracking OFF — updates will only appear as drafts for you to send.', 'success')
      poke()
    } catch (e) {
      setState((s) => ({ ...s, enabled: !next }))
      toast(e.message || 'Could not change auto tracking', 'error')
    } finally { setBusy(false) }
  }

  return (
    <div className="relative inline-flex shrink-0 items-center gap-1.5">
    <button onClick={flip} disabled={busy} role="switch" aria-checked={enabled}
      title={enabled
        ? 'Auto tracking is ON: the bot replies to tracking questions and sends shipping updates in this chat by itself. Click to turn off.'
        : 'Auto tracking is OFF: shipping updates are only prepared as drafts — nothing is sent until you click Send. Click to turn on.'}
      className={`inline-flex shrink-0 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-sm font-semibold transition-colors ${enabled ? 'border-emerald-300 bg-emerald-50 text-emerald-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M1 3h15v13H1z"/><path d="M16 8h4l3 3v5h-7z"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/></svg>
      <span className="max-sm:hidden">Auto tracking</span>
      <span className={`relative inline-block h-4 w-7 rounded-full transition-colors ${enabled ? 'bg-emerald-500' : 'bg-slate-300'}`}>
        <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-all ${enabled ? 'left-3.5' : 'left-0.5'}`} />
      </span>
    </button>
      {pending.length > 0 && (
        <button onClick={() => setOpen((v) => !v)} title="A prepared shipping message is waiting — click to review. Nothing is sent until you confirm."
          className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs font-bold text-amber-700 hover:bg-amber-100">
          ✉ {pending.length} <span className="max-sm:hidden">to review</span>
        </button>
      )}
      {open && pending.length > 0 && (
        <div className="absolute right-0 top-full z-50 mt-2 w-[26rem] max-w-[calc(100vw-1.5rem)] rounded-xl border border-slate-200 bg-white p-2 shadow-xl">
          {pending.map((ev) => (
            <DraftCard key={ev.id} ev={ev} onDone={() => { load(); poke(); setOpen(false) }} />
          ))}
        </div>
      )}
    </div>
  )
}

function DraftCard({ ev, onDone }) {
  const toast = useToast()
  const [text, setText] = useState(ev.text)
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const carrierIssue = ev.status_key === 'exception'
  const failed = /^Auto-send failed/.test(ev.note || '')

  const send = async () => {
    if (busy || !text.trim()) return
    setBusy(true)
    try {
      await api.post(`/api/printshop/shipbot/events/${ev.id}/send`, { text })
      toast('Sent to the customer', 'success')
      onDone()
    } catch (e) { toast(e.message || 'Could not send', 'error'); setBusy(false) }
  }
  const dismiss = async () => {
    setBusy(true)
    try { await api.post(`/api/printshop/shipbot/events/${ev.id}/dismiss`, {}); onDone() } catch { setBusy(false) }
  }

  return (
    <div className={`mb-2 rounded-xl border p-2.5 ${carrierIssue || failed ? 'border-rose-300 bg-rose-50/60' : 'border-amber-300 bg-amber-50/60'}`}>
      <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <span className="font-semibold text-slate-800">
          {ev.kind === 'reply' ? 'Customer asked about their order — reply ready' : 'Shipping update ready'}
        </span>
        {ev.order_number && <span className="rounded bg-white/80 px-1.5 py-0.5 font-semibold text-slate-600 ring-1 ring-slate-200">{ev.order_number}</span>}
        {carrierIssue && <span className="rounded bg-rose-100 px-1.5 py-0.5 font-semibold text-rose-700">Carrier problem — check before sending</span>}
        <span className="ml-auto text-[11px] text-slate-400">Not sent yet</span>
      </div>
      {ev.note && <p className="mb-1.5 text-xs text-slate-500">{ev.note}</p>}
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={Math.min(9, Math.max(4, text.split('\n').length))}
        className="block w-full resize-y rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm text-slate-800 outline-none focus:border-brand-400" />
      <div className="mt-2 flex items-center justify-end gap-2">
        <button onClick={dismiss} disabled={busy} className="rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-500 hover:bg-white">Dismiss</button>
        {!confirm ? (
          <button onClick={() => setConfirm(true)} disabled={busy || !text.trim()}
            className="rounded-lg bg-brand-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-60">Send to chat ➤</button>
        ) : (
          <button onClick={send} disabled={busy}
            className="rounded-lg bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-60">
            {busy ? 'Sending…' : 'Yes, send to the customer now'}
          </button>
        )}
      </div>
    </div>
  )
}

export function ShipbotDrafts({ convId }) {
  const { pending, load, poke } = useShipbot(convId)
  if (!convId || !pending.length) return null
  return (
    <div className="px-1 pt-1">
      {pending.map((ev) => (
        <DraftCard key={ev.id} ev={ev} convId={convId} onDone={() => { load(); poke() }} />
      ))}
    </div>
  )
}
