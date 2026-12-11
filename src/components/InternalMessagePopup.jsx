// "You have a message from …" — alert wali khidki jaisi, har page par (owner, 22 Nov 2026).
// Kaun likh raha hai, kis customer ki chat, us ka paigham, aur customer ki aakhri baat.
// Kheench kar hata sakte hain, chhoti kar sakte hain; "Later" naya paigham aane tak chhupata hai.
import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { agoText, markInternalSeen, msgLine, openInternal, useInternal } from '../lib/internalChat.js'
import { isSoundOn, playMessageTone } from '../lib/notifySound.js'

const MIN_KEY = 'crmIntMin', POS_KEY = 'crmIntPos', LATER_KEY = 'crmIntLater'
const ls = (k) => { try { return localStorage.getItem(k) } catch { return null } }
const save = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v) } catch { /* private */ } }

const chev = (d) => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d={d} /></svg>
const chatIcon = <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>

export default function InternalMessagePopup() {
  const { rows, openCid, loaded, me } = useInternal()
  const nav = useNavigate()
  const loc = useLocation()
  const [later, setLater] = useState(() => { try { return JSON.parse(sessionStorage.getItem(LATER_KEY) || '{}') || {} } catch { return {} } })
  const [min, setMin] = useState(() => ls(MIN_KEY) === '1')
  const [pos, setPos] = useState(() => { try { const p = JSON.parse(ls(POS_KEY) || 'null'); return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? p : null } catch { return null } })
  const [curId, setCurId] = useState(null)
  const [err, setErr] = useState(null)   // { cid, text }
  const boxRef = useRef(null)
  const dragRef = useRef(null)
  const topSeen = useRef(null)
  const laterKey = (cid) => `${me}|${cid}`   // usi tab me doosra shakhs login kare to us par na lage
  const list = rows.filter((r) => r.conversation_id !== openCid && !(Number(later[laterKey(r.conversation_id)]) >= Number(r.last_id)))

  // Naye paigham par ding — login se pehle ke par nahi; khule hue Internal Chat ke paigham par bhi nahi.
  useEffect(() => {
    if (!loaded) return
    const top = Math.max(0, ...rows.map((r) => Number(r.last_id) || 0))
    const fresh = topSeen.current != null && rows.some((r) => Number(r.last_id) > topSeen.current && r.conversation_id !== openCid)
    if (fresh && isSoundOn()) { try { playMessageTone() } catch { /* ignore */ } }
    topSeen.current = Math.max(topSeen.current || 0, top)
  }, [rows, loaded]) // eslint-disable-line react-hooks/exhaustive-deps

  const clamp = (x, y) => {
    const el = boxRef.current, w = el?.offsetWidth || 300, h = el?.offsetHeight || 60
    return { x: Math.min(Math.max(8, x), Math.max(8, window.innerWidth - w - 8)), y: Math.min(Math.max(8, y), Math.max(8, window.innerHeight - h - 8)) }
  }
  const down = (e) => {
    if (e.button !== 0 || e.target.closest('button,a')) return
    const r = boxRef.current.getBoundingClientRect()
    dragRef.current = { dx: e.clientX - r.left, dy: e.clientY - r.top, sx: e.clientX, sy: e.clientY, moved: false }
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  const move = (e) => {
    const d = dragRef.current
    if (!d || (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 4)) return
    d.moved = true
    setPos(clamp(e.clientX - d.dx, e.clientY - d.dy))
  }
  const up = () => {
    const d = dragRef.current
    dragRef.current = null
    if (d?.moved && pos) save(POS_KEY, JSON.stringify(pos))
    return !!d?.moved
  }
  const resetPos = () => { setPos(null); save(POS_KEY, null) }
  const shown = list.length > 0
  useEffect(() => {
    const fit = () => setPos((p) => (p ? clamp(p.x, p.y) : p))
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [min, shown]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!shown) return null
  let idx = list.findIndex((r) => r.conversation_id === curId)
  if (idx < 0) idx = 0
  const cur = list[idx]
  const last = cur.messages[cur.messages.length - 1]
  const total = list.reduce((n, r) => n + r.count, 0)
  const go = (s) => { setCurId(list[(idx + s + list.length) % list.length].conversation_id) }
  const hide = () => setLater((m) => {
    const n = { ...m, [laterKey(cur.conversation_id)]: cur.last_id }
    try { sessionStorage.setItem(LATER_KEY, JSON.stringify(n)) } catch { /* private */ }
    return n
  })
  const seen = () => { const cid = cur.conversation_id; setErr(null); markInternalSeen(cid, cur.last_id).catch(() => setErr({ cid, text: 'Could not mark as seen — try again' })) }
  const allShown = cur.count === cur.messages.length   // jo popup me dikha hi nahi us par "Seen" nahi
  const open = () => openInternal(cur, nav, loc.pathname)
  const setMinimized = (v) => { setMin(v); save(MIN_KEY, v ? '1' : '0') }
  const place = pos ? { left: pos.x, top: pos.y } : { left: '50%', top: 60, transform: 'translateX(-50%)' }

  if (min) return (
    <div ref={boxRef} id="internal-msg-popup" data-min="1" role="status" aria-live="polite" style={{ ...place, touchAction: 'none' }}
      onPointerDown={down} onPointerMove={move} onPointerUp={() => { if (!up()) setMinimized(false) }}
      title="Click to open · drag to move"
      className="fixed z-[61] flex cursor-pointer select-none items-center gap-2 rounded-full bg-brand-600 px-3.5 py-2 text-xs font-bold text-white shadow-2xl ring-2 ring-white">
      {chatIcon}<span>{total} internal message{total > 1 ? 's' : ''}</span>
    </div>
  )
  return (
    <div ref={boxRef} id="internal-msg-popup" role="alert" aria-live="assertive" style={place}
      className="fixed z-[61] w-[min(390px,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-brand-300 bg-white shadow-2xl">
      <div onPointerDown={down} onPointerMove={move} onPointerUp={up} onDoubleClick={resetPos} style={{ touchAction: 'none' }}
        title="Drag to move · double-click to put it back"
        className="flex cursor-move select-none items-center gap-2 bg-brand-600 py-2 pl-4 pr-1.5 text-[13px] font-bold text-white">
        {chatIcon}
        <span className="min-w-0 truncate">You have a message from {last.from}</span>
        <button type="button" onClick={() => setMinimized(true)} aria-label="Minimize message" title="Minimize" className="ml-auto grid h-7 w-7 shrink-0 place-items-center rounded-md hover:bg-black/10">{chev('M5 12h14')}</button>
      </div>
      <div className="px-4 pb-3 pt-2.5">
        <div className="flex items-center gap-1.5">
          <span className="shrink-0 text-[11px] text-slate-500">About</span>
          <button type="button" onClick={open} title="Open this chat" className="min-w-0 truncate text-left text-sm font-bold text-slate-800 hover:text-brand-700 hover:underline">{cur.customer}</button>
          <span className={`shrink-0 rounded-full px-1.5 py-px text-[10px] font-semibold ${cur.where === 'CRM 360' ? 'bg-violet-100 text-violet-700' : 'bg-sky-100 text-sky-700'}`}>{cur.where}</span>
          {cur.channel && <span className="shrink-0 rounded-full bg-slate-100 px-1.5 py-px text-[10px] font-semibold text-slate-600">{cur.channel}</span>}
        </div>
        {cur.count > cur.messages.length && <div className="mt-1 text-[11px] text-slate-400">+ {cur.count - cur.messages.length} earlier — open the chat to read them</div>}
        <div className="nice-scroll mt-1.5 max-h-[180px] space-y-1.5 overflow-y-auto">
          {cur.messages.map((m) => (
            <div key={m.id} className={`rounded-xl px-3 py-1.5 text-[13px] text-slate-800 ${m.role === 'supervisor' ? 'bg-amber-50 ring-1 ring-amber-200' : 'bg-slate-100'}`}>
              <div className="flex items-baseline gap-1.5 text-[11px]">
                <b className={m.role === 'supervisor' ? 'text-amber-700' : 'text-slate-600'}>{m.from}{m.role === 'supervisor' ? ' · Supervisor' : ''}</b>
                <span className="text-slate-400">{agoText(m.at)}</span>
              </div>
              <div className="whitespace-pre-wrap break-words">{msgLine(m)}</div>
            </div>
          ))}
        </div>
        {cur.customer_text && (
          <div className="mt-2 border-l-2 border-slate-300 pl-2 text-[12px] text-slate-600">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{cur.customer_dir === 'out' ? 'Our last reply to the customer' : `${cur.customer} wrote`}</div>
            <p className="line-clamp-2">“{cur.customer_text}”</p>
          </div>
        )}
        {err?.cid === cur.conversation_id && <div className="mt-1.5 text-[12px] text-rose-600">{err.text}</div>}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" onClick={open} className="rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700">Open &amp; reply</button>
          {allShown && <button type="button" onClick={seen} title="The sender will see it as Seen" className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50">Mark as seen</button>}
          <button type="button" onClick={hide} title="Hide until a new message comes in this chat" className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-500 hover:bg-slate-100">Later</button>
        </div>
      </div>
      {list.length > 1 && (
        <div className="flex items-center gap-1 border-t border-slate-100 bg-slate-50 px-2 py-1.5">
          <button type="button" onClick={() => go(-1)} aria-label="Previous message" className="grid h-7 w-7 place-items-center rounded-md text-slate-600 hover:bg-slate-200">{chev('m15 18-6-6 6-6')}</button>
          <span className="min-w-[44px] text-center text-[11px] font-semibold tabular-nums text-slate-500">{idx + 1} / {list.length}</span>
          <button type="button" onClick={() => go(1)} aria-label="Next message" className="grid h-7 w-7 place-items-center rounded-md text-slate-600 hover:bg-slate-200">{chev('m9 18 6-6-6-6')}</button>
        </div>
      )}
    </div>
  )
}
