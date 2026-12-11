// Har page par neeche-daayen kone me: dialer, chalti call, aur incoming call.
// Asal kaam lib/phone.js me hai; yeh sirf dikhata aur buttons deta hai.
import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { usePhone, startPhone, stopPhone, openDialer, closeDialer, dial, answer, hangup, toggleMute, sendDigit } from '../lib/phone.js'

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#']
const STATE_TEXT = { new: 'Starting…', requesting: 'Calling…', trying: 'Calling…', early: 'Ringing…', ringing: 'Ringing…', answering: 'Connecting…', recovering: 'Reconnecting…', held: 'On hold' }

// Chat kholna — Dashboard par ho to bina reload (call na kate), warna ?conv= ke saath.
function useOpenChat() {
  const nav = useNavigate()
  const loc = useLocation()
  return (id) => {
    if (!id) return
    if (loc.pathname === '/dashboard') window.dispatchEvent(new CustomEvent('crm-open-conv', { detail: { id } }))
    else nav(`/dashboard?conv=${encodeURIComponent(id)}`)
  }
}

const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

function Icon({ d, size = 18 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{d}</svg>
}
const PHONE = <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" />

export default function CallWidget() {
  const p = usePhone()
  const openChat = useOpenChat()
  const [num, setNum] = useState('')
  const [err, setErr] = useState('')
  const [pad, setPad] = useState(false)
  const [, tick] = useState(0)

  // Login par phone judta hai, logout par band — warna pichle agent ki calls is browser me bajti rehtin.
  useEffect(() => { startPhone(); return () => stopPhone() }, [])
  useEffect(() => { if (p.dialer) { setNum(p.dialer.number || ''); setErr('') } }, [p.dialer])
  useEffect(() => {
    if (!p.call?.answeredAt) return
    const t = setInterval(() => tick((x) => x + 1), 1000)
    return () => clearInterval(t)
  }, [p.call?.answeredAt])
  useEffect(() => { if (!p.call) setPad(false) }, [p.call])

  if (!p.enabled || (!p.dialer && !p.call)) return null

  const box = 'fixed bottom-4 right-4 z-[60] w-[290px] max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-200 bg-white p-4 shadow-2xl'
  const c = p.call

  // ---- Incoming, abhi uthayi nahi ----
  if (c && c.direction === 'inbound' && !c.answeredAt) {
    return (
      <div className={box} role="alertdialog" aria-label="Incoming call">
        <div className="text-[11px] font-bold uppercase tracking-wide text-emerald-600">Incoming call</div>
        <div className="mt-1 truncate text-lg font-bold text-slate-800">{c.name || c.number}</div>
        {c.name && <div className="text-xs text-slate-500">{c.number}</div>}
        {c.conversationId
          ? <button onClick={() => openChat(c.conversationId)} className="mt-1 text-[11.5px] font-semibold text-brand-600 hover:underline">Open chat →</button>
          : <div className="mt-1 text-[11px] text-slate-400">Not matched to a customer yet</div>}
        <div className="mt-4 flex gap-2">
          <button onClick={hangup} className="flex-1 rounded-xl bg-rose-600 py-2 text-sm font-semibold text-white hover:bg-rose-700">Decline</button>
          <button onClick={answer} className="flex flex-1 animate-pulse items-center justify-center gap-1.5 rounded-xl bg-emerald-600 py-2 text-sm font-semibold text-white hover:bg-emerald-700">
            <Icon d={PHONE} size={15} /> Answer
          </button>
        </div>
      </div>
    )
  }

  // ---- Chalti call ----
  if (c) {
    const secs = c.answeredAt ? Math.round((Date.now() - c.answeredAt) / 1000) : 0
    return (
      <div className={box} aria-label="Call in progress">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-bold uppercase tracking-wide text-slate-400">{c.direction === 'inbound' ? 'Incoming' : 'Outgoing'}</span>
          <span className={`text-xs font-semibold ${c.answeredAt ? 'text-emerald-600' : 'text-amber-600'}`}>{c.answeredAt ? mmss(secs) : (STATE_TEXT[c.state] || 'Calling…')}</span>
        </div>
        <div className="mt-1 truncate text-lg font-bold text-slate-800">{c.name || c.number}</div>
        {c.name && <div className="text-xs text-slate-500">{c.number}</div>}
        {c.conversationId && <button onClick={() => openChat(c.conversationId)} className="mt-1 text-[11.5px] font-semibold text-brand-600 hover:underline">Open chat →</button>}
        {p.recording && c.answeredAt && (
          <div className="mt-2 flex items-center gap-1.5 rounded-lg bg-rose-50 px-2 py-1 text-[11px] text-rose-700">
            <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-rose-600" />
            <span><b>REC</b> — tell the customer this call is recorded.</span>
          </div>
        )}
        {pad && (
          <div className="mt-3 grid grid-cols-3 gap-1.5">
            {KEYS.map((k) => <button key={k} onClick={() => sendDigit(k)} className="rounded-lg border border-slate-200 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">{k}</button>)}
          </div>
        )}
        <div className="mt-4 flex gap-2">
          <button onClick={toggleMute} disabled={!c.answeredAt} aria-pressed={c.muted}
            className={`flex-1 rounded-xl border py-2 text-xs font-semibold disabled:opacity-40 ${c.muted ? 'border-amber-300 bg-amber-50 text-amber-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
            {c.muted ? 'Unmute' : 'Mute'}
          </button>
          <button onClick={() => setPad((v) => !v)} disabled={!c.answeredAt} aria-pressed={pad}
            className="flex-1 rounded-xl border border-slate-200 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-40">Keypad</button>
          <button onClick={hangup} className="flex-1 rounded-xl bg-rose-600 py-2 text-xs font-semibold text-white hover:bg-rose-700">End</button>
        </div>
      </div>
    )
  }

  // ---- Dialer ----
  const go = () => { try { setErr(''); dial(num) } catch (e) { setErr(e.message) } }
  return (
    <div className={box} aria-label="Dialer">
      <div className="flex items-center justify-between">
        <span className="text-sm font-bold text-slate-800">Call {p.dialer.name || 'a number'}</span>
        <button onClick={closeDialer} aria-label="Close dialer" className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600">✕</button>
      </div>
      <input value={num} onChange={(e) => setNum(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') go() }}
        autoFocus inputMode="tel" placeholder="+1 555 123 4567"
        className="mt-3 w-full rounded-lg border border-slate-200 px-3 py-2 text-base font-semibold tracking-wide text-slate-800 outline-none focus:border-brand-500" />
      <div className="mt-1 text-[11px] text-slate-400">10 digits = US number. Other countries: start with +.</div>
      {(err || p.status !== 'ready') && (
        <div className={`mt-2 rounded-lg px-2.5 py-1.5 text-[11.5px] ${err || p.status === 'error' ? 'bg-rose-50 text-rose-700' : 'bg-slate-50 text-slate-500'}`}>
          {err || (p.status === 'connecting' ? 'Connecting phone…' : p.error || 'Phone is not connected')}
        </div>
      )}
      <button onClick={go} disabled={p.status !== 'ready' || !num.trim()}
        className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl bg-emerald-600 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
        <Icon d={PHONE} size={15} /> Call
      </button>
      {p.callerId && <div className="mt-2 text-center text-[11px] text-slate-400">Customer will see {p.callerId}</div>}
    </div>
  )
}

// Chat header ka 📞 — calling set na ho to dikhta hi nahi. Number conversation se
// aata hai (Facebook chats me aksar nahi hota — tab dialer khaali khulta hai).
export function CallButton({ conv, className = '' }) {
  const p = usePhone()
  if (!p.enabled || !conv) return null
  const phone = conv.phone && conv.phone !== '—' && /\d{7,}/.test(String(conv.phone).replace(/\D/g, '')) ? conv.phone : ''
  return (
    <button onClick={() => openDialer({ number: phone, name: conv.name || '', conversationId: conv.id })}
      disabled={Boolean(p.call)} aria-label="Call customer" title={phone ? `Call ${phone}` : 'Call (enter a number)'}
      className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-slate-200 text-emerald-600 hover:border-emerald-300 hover:bg-emerald-50 disabled:opacity-40 ${className}`}>
      <Icon d={PHONE} size={17} />
    </button>
  )
}
