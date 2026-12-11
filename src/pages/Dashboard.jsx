import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { signOut, currentUser, can } from '../lib/auth.js'
import TopBarUser from '../components/TopBarUser.jsx'
import SidebarCrm from '../components/SidebarCrm.jsx'
import { useToast } from '../components/ToastContext.jsx'
import { useUiV2 } from '../lib/uiPref.js'
import { STATUS_OPTIONS } from '../data/conversations.js'
import { api, getToken } from '../lib/api.js'
import AutoMockupCard, { useAutoMockups } from '../components/designstudio/AutoMockupCard.jsx'
import { playMessageTone, isSoundOn, setSoundOn, unlockSound } from '../lib/notifySound.js'
import { showNotice, setTitleCount, rememberTitle } from '../lib/notify.js'
import { setAppBadge } from '../lib/push.js'
import { AI_REPLY_ON } from '../lib/aiFlags.js'
import { useChatAlerts, useTick, waitedSec, alertState, fmtWait as fmtAlertWait, CLOSE_REASONS, closeAlert, confirmClose } from '../lib/chatAlerts.js'
import NotificationBell from '../components/NotificationBell.jsx'
import { FlagBadges, FlagChip, ManageFlagsModal } from '../components/CustomerFlags.jsx'
import LeadPanel from '../components/LeadPanel.jsx'
import ExtendedPanel, { XV, xvItem } from '../components/ExtendedPanel.jsx'
import GangSheetCalculator from './GangSheetCalculator.jsx'
import ArtworkTasksTab from '../components/xv/ArtworkTasksTab.jsx'
import XvInstantReplies from '../components/xv/XvInstantReplies.jsx'
import XvTranslation from '../components/xv/XvTranslation.jsx'
import XvLinks from '../components/xv/XvLinks.jsx'
import XvFollowUp from '../components/xv/XvFollowUp.jsx'
import XvCommHistory from '../components/xv/XvCommHistory.jsx'
import XvOrderTrail from '../components/xv/XvOrderTrail.jsx'
import { InternalChatHeader, SeenMark } from '../components/InternalChat.jsx'
import { OPEN_KEY as INTERNAL_OPEN_KEY, markInternalSeen, useAttended, useInternal, useOpenInternal } from '../lib/internalChat.js'
import { CallButton } from '../components/CallWidget.jsx'
import CallsTab from '../components/CallsTab.jsx'
import { ShipbotToggle } from '../components/ShipbotChat.jsx'

// Normalize a conversation row from the server (snake_case) to the shape the JSX expects (camelCase).
const normalizeConv = (c) => c && ({
  ...c,
  avatarUrl:   c.avatar_url  ?? c.avatarUrl,    // customer ki DP (Chatwoot se), na ho to initials
  avatarBg:    c.avatar_bg   ?? c.avatarBg,
  channelBg:   c.channel_bg  ?? c.channelBg,
  statusBg:    c.status_bg   ?? c.statusBg,
  statusIcon:  c.status_icon ?? c.statusIcon,
  listPreview: c.list_preview ?? c.listPreview,
  listTime:    c.list_time   ?? c.listTime,
  lastDir:     c.last_dir    ?? c.lastDir,
  lastOutTs:   c.last_out_ts ?? c.lastOutTs,   // hamra last reply kab gaya
  lastInTs:    c.last_in_ts  ?? c.lastInTs,     // customer ka last message
  firstTs:     c.first_ts    ?? c.firstTs,      // chat kab shuru hui (pehla message)
  searchHit:   c.search_hit  ?? null,           // search: kis message me lafz mila (server se)
  ackedTs:     c.acked_ts    ?? c.ackedTs ?? null, // agent ne customer ke message par emoji lagaya (= dekh liya)
})

// ---- Inbox row chips: Stage · Lead · Priority + "Unreplied For" (owner, 14 Nov 2026) ----
// Stage aur Lead server bhejta hai (p_stage / p_temp). Priority yahin hisaab se:
//   stage: Payment/Quotation +3 · Mockup/Production +2 · Follow-up +1
//   lead:  Hot +3 · Warm +1 · Cold -1
//   customer jawab ke intezar me +2, aur 2 ghante se zyada ho to +1 aur
//   High >= 5 · Medium 2-4 · Low <= 1   (owner ne yahi hisaab manzoor kiya)
const STAGE_PTS = { Payment: 3, Quotation: 3, Mockup: 2, Production: 2, 'Follow-up': 1 }
const TEMP_PTS = { hot: 3, warm: 1, cold: -1 }
const QUIET_TAGS = ['spam', 'blocked', 'unsubcribe']
function convWaitSec(c, now) {
  // Jawab ya customer ke message par emoji reaction — dono ke baad intezar khatam.
  const i = Number(c.lastInTs) || 0, o = Math.max(Number(c.lastOutTs) || 0, Number(c.ackedTs) || 0)
  return i && i > o ? Math.max(0, Math.round((now - i) / 1000)) : null
}
function convPriority(c, wait) {
  let p = (STAGE_PTS[c.p_stage] || 0) + (TEMP_PTS[c.p_temp] || 0)
  if (wait != null) p += wait > 7200 ? 3 : 2
  return p >= 5 ? 'High' : p >= 2 ? 'Medium' : 'Low'
}
// Ek hi jagah se: chip, filter aur sort teeno yahi istemal karte hain, taake jo chip par
// likha hai wahi filter me mile.
function convSignals(c, now) {
  const quiet = Array.isArray(c.tags) && c.tags.some((t) => QUIET_TAGS.includes(t))
  const wait = quiet ? null : convWaitSec(c, now)
  return { quiet, wait, prio: quiet ? null : convPriority(c, wait) }
}
const INBOX_STAGES = ['New', 'Contacted', 'Follow-up', 'Mockup', 'Quotation', 'Payment', 'Paid', 'Production']
const PRIO_RANK = { High: 3, Medium: 2, Low: 1 }
const ymdLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const DATE_PRESETS = [['', 'Any time'], ['today', 'Today'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days'], ['custom', 'Custom dates']]
const fmtWait = (s) => s < 60 ? '<1m' : s < 3600 ? `${Math.floor(s / 60)}m`
  : s < 86400 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`
const STAGE_CLS = {
  New: 'bg-slate-100 text-slate-600', Contacted: 'bg-sky-100 text-sky-700', 'Follow-up': 'bg-violet-100 text-violet-700',
  Mockup: 'bg-fuchsia-100 text-fuchsia-700', Quotation: 'bg-amber-100 text-amber-800', Payment: 'bg-indigo-100 text-indigo-700',
  Paid: 'bg-emerald-100 text-emerald-700', Production: 'bg-teal-100 text-teal-700',
}
const TEMP_CLS = { hot: 'bg-rose-100 text-rose-700', warm: 'bg-orange-100 text-orange-700', cold: 'bg-blue-100 text-blue-700' }
const PRIO_CLS = { High: 'bg-rose-100 text-rose-700', Medium: 'bg-amber-100 text-amber-800', Low: 'bg-emerald-100 text-emerald-700' }
function ConvChips({ c, now }) {
  if (!c.p_stage) return null
  const { quiet, wait, prio } = convSignals(c, now)
  const chip = 'rounded-full px-1.5 py-px text-[10px] font-semibold leading-4'
  const waitCls = wait == null ? '' : wait > 7200 ? 'bg-rose-100 text-rose-700' : wait > 1800 ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-700'
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      <span title="Stage — where this customer has reached" className={`${chip} ${STAGE_CLS[c.p_stage] || STAGE_CLS.New}`}>{c.p_stage}</span>
      {c.p_temp && <span title="Lead — how warm this customer is" className={`${chip} ${TEMP_CLS[c.p_temp]}`}>{c.p_temp[0].toUpperCase() + c.p_temp.slice(1)}</span>}
      {!quiet && <span title="Priority — stage + lead + how long they have waited" className={`${chip} ${PRIO_CLS[prio]}`}>{prio}</span>}
      {wait != null && (
        <span title="Unreplied for — customer is waiting for our reply" className={`${chip} ${waitCls} inline-flex items-center gap-0.5`}>
          <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
          {fmtWait(wait)}
        </span>
      )}
    </div>
  )
}

// ── Jawab ka intezar: chat ke upar popup (owner, 16 Nov 2026) ─────────────────────
// Koi customer 1 minute se hamare jawab ka intezar kar raha ho to ye khidki upar aa jati hai
// — agent ko sirf apni chats ki, supervisor ko sab ki. Sab se purana intezar pehle. "Later"
// dabane se wo chat chhup jati hai jab tak 5 minute par Breached na ho jaye (phir dobara aati
// hai). Naya alert aaye to ek ding, agar awaaz chalu hai.
const POPUP_HIDE_KEY = 'crmAlertHidden'
const POPUP_MIN_KEY = 'crmAlertMin'
const POPUP_POS_KEY = 'crmAlertPos'
// "Mark as read" (owner, 16 Nov 2026): chat server par parhi hui ho jati hai aur alert tab tak
// chhupa rehta hai jab tak customer NAYA message na bheje — naya aaye aur jawab na mile to
// wapas aata hai. Yaad customer ke aakhri message ke waqt se bandhi hai.
const POPUP_READ_KEY = 'crmAlertRead'
function readMarked() { try { return new Set(JSON.parse(localStorage.getItem(POPUP_READ_KEY) || '[]')) } catch { return new Set() } }
function readHidden() { try { return new Set(JSON.parse(sessionStorage.getItem(POPUP_HIDE_KEY) || '[]')) } catch { return new Set() } }
function ChatAlertPopup({ currentId, onOpen, conversations = [] }) {
  const { rows, replied: repliedRaw } = useChatAlerts(15000)
  const now = useTick(1000)
  const [hidden, setHidden] = useState(readHidden)
  const seenRef = useRef(null)
  const keyOf = (r, state) => `${r.conversation_id}|${r.since}|${state}`
  const live = rows.map((r) => { const sec = waitedSec(r, now); return { ...r, sec, state: alertState(sec) } })
  const [marked, setMarked] = useState(readMarked)
  const readKey = (r) => `${r.conversation_id}|${r.last_in_ts || r.since}`
  // Kisi ne bhi jawab de diya to alert foran hat jaye — server ki agli baari (15 s) ka intezar
  // kiye baghair. Inbox ki list har 5 second taaza hoti hai aur us me hamara aakhri jawab
  // (lastOutTs) hota hai; wo customer ke intezar ke baad ka ho to ye chat jawab pa chuki.
  const repliedAt = new Map(conversations.map((c) => [String(c.id), Math.max(Number(c.lastOutTs ?? c.last_out_ts) || 0, Number(c.ackedTs ?? c.acked_ts) || 0)]))
  const answeredLocally = (r) => (repliedAt.get(String(r.conversation_id)) || 0) >= Date.parse(r.since)
  // Wajah ke saath band kiye (Affirmation / Irrelevant / Unsubscribe) — server ki agli baari tak yahin chhupe.
  const [closed, setClosed] = useState(() => new Set())
  const showing = live.filter((r) => !answeredLocally(r) && !marked.has(readKey(r)) && !closed.has(readKey(r)) && !hidden.has(keyOf(r, r.state))).sort((a, b) => b.sec - a.sec)
  // Jawab pa chuki chats; customer ne phir likha to wo dobara "Not replied" me hai, yahan nahi.
  const waitingIds = new Set(rows.map((r) => String(r.conversation_id)))
  const replied = (repliedRaw || []).filter((r) => !waitingIds.has(String(r.conversation_id)))
  // Naye alert par ding — pehli baar ke purane alerts par nahi.
  useEffect(() => {
    const keys = new Set(rows.map((r) => `${r.conversation_id}|${r.since}`))
    if (seenRef.current && [...keys].some((k) => !seenRef.current.has(k)) && isSoundOn()) { try { playMessageTone() } catch { /* ignore */ } }
    seenRef.current = keys
  }, [rows])
  // Chhota karna aur kheench kar le jana (owner, 16 Nov 2026: "minimize kar sakein aur move").
  // Jagah aur chhoti/badi haalat browser yaad rakhta hai; double-click se wapas kone me.
  const [min, setMin] = useState(() => { try { return localStorage.getItem(POPUP_MIN_KEY) === '1' } catch { return false } })
  const [pos, setPos] = useState(() => { try { const p = JSON.parse(localStorage.getItem(POPUP_POS_KEY) || 'null'); return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? p : null } catch { return null } })
  const boxRef = useRef(null)
  const dragRef = useRef(null)
  const setMinimized = (v) => { setMin(v); try { localStorage.setItem(POPUP_MIN_KEY, v ? '1' : '0') } catch { /* private */ } }
  // Khidki screen ke andar hi rahe — chhoti window ya phone par bhi.
  const clamp = (x, y) => {
    const el = boxRef.current, w = el?.offsetWidth || 300, h = el?.offsetHeight || 60
    return { x: Math.min(Math.max(8, x), Math.max(8, window.innerWidth - w - 8)), y: Math.min(Math.max(8, y), Math.max(8, window.innerHeight - h - 8)) }
  }
  const startDrag = (e) => {
    if (e.button !== 0 || e.target.closest('button,a')) return
    const r = boxRef.current.getBoundingClientRect()
    dragRef.current = { dx: e.clientX - r.left, dy: e.clientY - r.top, sx: e.clientX, sy: e.clientY, moved: false }
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  const onDrag = (e) => {
    const d = dragRef.current
    if (!d) return
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 4) return
    d.moved = true
    setPos(clamp(e.clientX - d.dx, e.clientY - d.dy))
  }
  const endDrag = () => {
    const d = dragRef.current
    dragRef.current = null
    if (d?.moved) { setPos((p) => { try { if (p) localStorage.setItem(POPUP_POS_KEY, JSON.stringify(p)) } catch { /* private */ } return p }) }
    return !!d?.moved
  }
  const resetPos = () => { setPos(null); try { localStorage.removeItem(POPUP_POS_KEY) } catch { /* private */ } }
  useEffect(() => {
    const fit = () => setPos((p) => (p ? clamp(p.x, p.y) : p))
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // Goli kholi to badi khidki bhi screen ke andar rahe (neeche kone me rakhi goli se).
  useEffect(() => { setPos((p) => (p ? clamp(p.x, p.y) : p)) }, [min]) // eslint-disable-line react-hooks/exhaustive-deps
  // Aage-peeche (‹ ›) aur do tab: kis ko abhi jawab nahi gaya / kis ko gaya (owner, 16 Nov 2026).
  const [tab, setTab] = useState('waiting')
  const [curId, setCurId] = useState(null)
  const list = tab === 'replied' ? replied : showing
  // Koi intezar me na ho to bhi ek chhoti hari goli "✓ All replied" kone me rehti hai (owner,
  // 19 Nov 2026: "alert wali window show nahi ho rahi") — pata rahe ke nigrani chal rahi hai.
  // Dabane par "Replied" ki fehrist (pichhle 30 minute), agar koi ho.
  const idle = !showing.length && !(tab === 'replied' && replied.length)
  let idx = list.findIndex((r) => String(r.conversation_id) === String(curId))
  if (idx < 0) idx = 0
  const cur = list[idx] || null
  const go = (step) => { const n = list.length; if (!n) return; setCurId(list[(idx + step + n) % n].conversation_id) }
  const switchTab = (t) => { setTab(t); setCurId(null) }
  const top = showing[0]
  const markRead = (r) => {
    setMarked((m) => { const n = new Set(m); n.add(readKey(r)); try { localStorage.setItem(POPUP_READ_KEY, JSON.stringify([...n].slice(-300))) } catch { /* private */ } return n })
    api.post(`/api/conversations/${encodeURIComponent(r.conversation_id)}/read`).catch(() => {})
  }
  const closeAs = (r, reason) => {
    if (!confirmClose(reason, r.customer)) return
    const k = readKey(r)
    setClosed((s) => new Set(s).add(k))
    closeAlert(r.conversation_id, reason).catch(() => setClosed((s) => { const n = new Set(s); n.delete(k); return n }))
  }
  const hide = (r) => setHidden((h) => { const n = new Set(h); n.add(keyOf(r, r.state)); try { sessionStorage.setItem(POPUP_HIDE_KEY, JSON.stringify([...n].slice(-200))) } catch { /* private */ } return n })
  const breached = showing.some((r) => r.state === 'Breached')
  const isReplied = tab === 'replied'
  const here = cur && String(cur.conversation_id) === String(currentId)
  const open = (r) => onOpen(r.conversation_id, r.where)
  // Goli (chhoti haalat) ka default upar beech me — top bar ki khali jagah; kisi button ko nahi dhakti
  // (dayein kone me Open Output Vault / Analyze, neeche Send the). Khidki ka default wahi dayein.
  const place = pos ? { left: pos.x, top: pos.y } : (min || idle) ? { left: '50%', top: 14, transform: 'translateX(-50%)' } : { right: 16, top: 80 }
  const warnIcon = <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/></svg>
  const tone = isReplied ? 'bg-emerald-600 text-white' : cur?.state === 'Breached' ? 'bg-rose-600 text-white' : 'bg-amber-400 text-amber-950'
  const ago = (iso) => { const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60000)); return m < 1 ? 'just now' : `${m} min ago` }

  // Chhoti haalat: ek goli — kitne intezar me + sab se purana timer. Dabao to khul jaye.
  if (min || idle) return (
    <div ref={boxRef} id="chat-alert-popup" data-min="1" data-idle={idle || undefined} role="status" aria-live="polite" style={{ ...place, touchAction: 'none' }}
      onPointerDown={startDrag} onPointerMove={onDrag}
      onPointerUp={() => {
        if (endDrag()) return
        if (!idle) { setMinimized(false); return }
        if (replied.length) { switchTab('replied'); setMinimized(false) }
      }} onDoubleClick={resetPos}
      title={idle ? (replied.length ? 'Nobody is waiting for a reply · click to see recent replies · drag to move' : 'Nobody is waiting for a reply · drag to move') : 'Click to open · drag to move · double-click to put it back in the corner'}
      className={`fixed z-[60] flex cursor-pointer select-none items-center gap-2 rounded-full px-3.5 py-2 text-xs font-bold shadow-2xl ring-2 ring-white ${!showing.length ? 'bg-emerald-600 text-white' : breached ? 'bg-rose-600 text-white' : 'bg-amber-400 text-amber-950'}`}>
      {showing.length ? warnIcon : <span aria-hidden="true">✓</span>}
      <span>{showing.length ? `${showing.length} waiting` : 'All replied'}</span>
      {!showing.length && replied.length > 0 && <span className="opacity-80">· {replied.length} replied</span>}
      {top && <span className="tabular-nums opacity-90">⏱ {fmtAlertWait(top.sec)}</span>}
      <span className="sr-only">Open the alert</span>
    </div>
  )
  const tabBtn = (t, label, n) => (
    <button type="button" role="tab" aria-selected={tab === t} onClick={() => switchTab(t)}
      className={`flex-1 rounded-md px-2 py-1 text-[11px] font-semibold ${tab === t ? 'bg-white text-slate-800 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>
      {label} <span className="tabular-nums opacity-70">{n}</span>
    </button>
  )
  return (
    <div ref={boxRef} role="alert" aria-live="assertive" id="chat-alert-popup" style={place}
      className={`fixed z-[60] w-[min(390px,calc(100vw-2rem))] overflow-hidden rounded-2xl border bg-white shadow-2xl ${isReplied ? 'border-emerald-300' : cur?.state === 'Breached' ? 'border-rose-300' : 'border-amber-300'}`}>
      <div onPointerDown={startDrag} onPointerMove={onDrag} onPointerUp={endDrag} onDoubleClick={resetPos} style={{ touchAction: 'none' }}
        title="Drag to move · double-click to put it back in the corner"
        className={`flex cursor-move select-none items-center gap-2 py-2 pl-4 pr-1.5 text-xs font-bold uppercase tracking-wide ${tone}`}>
        {isReplied ? <span aria-hidden="true">✓</span> : warnIcon}
        <span className="truncate">{isReplied ? 'Replied' : cur?.state === 'Breached' ? 'Breached — reply now' : 'Customer waiting for a reply'}</span>
        {!isReplied && cur && <span className="ml-auto shrink-0 tabular-nums">⏱ {fmtAlertWait(cur.sec)}</span>}
        <button type="button" onClick={() => setMinimized(true)} aria-label="Minimize alert" title="Minimize"
          className={`${isReplied || !cur ? 'ml-auto ' : ''}grid h-7 w-7 shrink-0 place-items-center rounded-md hover:bg-black/10`}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="M5 12h14"/></svg>
        </button>
      </div>
      <div role="tablist" className="mx-3 mt-2.5 flex gap-1 rounded-lg bg-slate-100 p-0.5">
        {tabBtn('waiting', '⏳ Not replied', showing.length)}
        {tabBtn('replied', '✓ Replied', replied.length)}
      </div>
      {!cur ? (
        <div className="px-4 py-5 text-center text-xs text-slate-500">{isReplied ? 'No late replies in the last 30 minutes.' : 'Nobody is waiting right now.'}</div>
      ) : (
      <div className="px-4 pb-3 pt-2.5">
        <div className="flex items-center gap-1.5">
          {/* Naam par click = seedha wahi chat (Inbox ho ya CRM 360). */}
          <button type="button" onClick={() => open(cur)} title="Open this chat" className="min-w-0 truncate text-left text-sm font-bold text-slate-800 hover:text-brand-700 hover:underline">{cur.customer}</button>
          <span className={`shrink-0 rounded-full px-1.5 py-px text-[10px] font-semibold ${cur.where === 'CRM 360' ? 'bg-violet-100 text-violet-700' : 'bg-sky-100 text-sky-700'}`} title={cur.where === 'CRM 360' ? 'Converted customer — the chat is in CRM 360' : 'The chat is in the Inbox'}>{cur.where || 'Inbox'}</span>
          {cur.channel && <span className="shrink-0 rounded-full bg-slate-100 px-1.5 py-px text-[10px] font-semibold text-slate-600">{cur.channel}</span>}
        </div>
        <div className="mt-0.5 text-[11px] text-slate-500">
          {isReplied
            ? <><span className="font-semibold text-emerald-700">{cur.reacted ? `✓ ${cur.reply_text || 'Reacted'} by ${cur.replied_by}` : `✓ Replied by ${cur.replied_by}`}</span> · after {fmtAlertWait(cur.response_sec)} · {ago(cur.replied_at)}</>
            : cur.agent_name ? <>Agent: <b className="text-slate-700">{cur.agent_name}</b></> : <span className="font-semibold text-rose-600">Not answered yet</span>}
        </div>
        {cur.last_text && <p className="mt-1.5 line-clamp-2 text-[13px] text-slate-600">“{cur.last_text}”</p>}
        {isReplied && cur.reply_text && !cur.reacted && <p className="mt-1 line-clamp-2 border-l-2 border-emerald-300 pl-2 text-[12px] text-slate-500">↳ {cur.reply_text}</p>}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {here
            ? <span className="text-xs font-semibold text-brand-700">{isReplied ? 'This chat is open.' : 'This chat is open — type your reply below.'}</span>
            : <button type="button" onClick={() => open(cur)} className="rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700">Open chat</button>}
          {!isReplied && <>
            <button type="button" onClick={() => markRead(cur)} title="Mark this chat as read. It comes back if the customer writes again and nobody replies."
              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50">Mark as read</button>
            <button type="button" onClick={() => hide(cur)} title="Hide until it turns Breached (5 minutes)" className="rounded-lg px-2.5 py-1.5 text-xs font-semibold text-slate-500 hover:bg-slate-100">Later</button>
          </>}
        </div>
        {!isReplied && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">No reply needed:</span>
            {CLOSE_REASONS.map((x) => (
              <button key={x.id} type="button" onClick={() => closeAs(cur, x.id)} title={x.tip}
                className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${x.id === 'unsubscribe' ? 'border-rose-200 text-rose-700 hover:bg-rose-50' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
                <span aria-hidden="true">{x.icon}</span> {x.label}
              </button>
            ))}
          </div>
        )}
      </div>
      )}
      <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50 px-2 py-1.5">
        <div className="flex items-center gap-1">
          <button type="button" onClick={() => go(-1)} disabled={list.length < 2} aria-label="Previous alert" title="Previous"
            className="grid h-7 w-7 place-items-center rounded-md text-slate-600 hover:bg-slate-200 disabled:opacity-30">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="m15 18-6-6 6-6"/></svg>
          </button>
          <span className="min-w-[44px] text-center text-[11px] font-semibold tabular-nums text-slate-500" aria-live="polite">{list.length ? `${idx + 1} / ${list.length}` : '0 / 0'}</span>
          <button type="button" onClick={() => go(1)} disabled={list.length < 2} aria-label="Next alert" title="Next"
            className="grid h-7 w-7 place-items-center rounded-md text-slate-600 hover:bg-slate-200 disabled:opacity-30">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round"><path d="m9 18 6-6-6-6"/></svg>
          </button>
        </div>
        <Link to="/alerts" className="px-2 text-[11px] font-semibold text-brand-600 hover:underline">All alerts →</Link>
      </div>
    </div>
  )
}

// Search ka lafz peela — WhatsApp ki tarah nateeje me nazar aaye ke kahan mila.
function Hl({ text, q }) {
  const t = String(text || ''), n = String(q || '').trim()
  const i = n ? t.toLowerCase().indexOf(n.toLowerCase()) : -1
  if (i < 0) return t
  return <>{t.slice(0, i)}<mark className="rounded bg-amber-200 px-0.5 text-slate-900">{t.slice(i, i + n.length)}</mark>{t.slice(i + n.length)}</>
}

// Chat header (5 Dec 2026): customer ka local time — sirf US state se andaza (address me state ho tab).
const HDR_TZ = (() => {
  const m = {}
  const add = (tz, list) => list.split(' ').forEach((k) => { m[k] = tz })
  add('America/Los_Angeles', 'CA WA OR NV')
  add('America/Phoenix', 'AZ')
  add('America/Denver', 'CO UT NM MT WY ID')
  add('America/Chicago', 'TX IL WI MN IA MO AR LA MS AL OK KS NE SD ND TN')
  add('America/New_York', 'NY NJ PA CT RI MA VT NH ME DE MD DC VA WV NC SC GA FL OH MI IN KY')
  add('America/Anchorage', 'AK'); add('Pacific/Honolulu', 'HI'); add('America/Puerto_Rico', 'PR')
  return m
})()
const HDR_STATE = { alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE', 'district of columbia': 'DC', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'puerto rico': 'PR', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY' }
const hdrTz = (state) => {
  const t = String(state || '').trim()
  if (!t) return null
  return HDR_TZ[t.length === 2 ? t.toUpperCase() : (HDR_STATE[t.toLowerCase()] || '')] || null
}
function HdrLocalTime({ tz }) {
  const [, tick] = useState(0)
  useEffect(() => { const id = setInterval(() => tick((n) => n + 1), 30000); return () => clearInterval(id) }, [])
  let txt = ''
  try {
    const d = new Date()
    const time = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', timeZone: tz })
    const abbr = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(d).find((x) => x.type === 'timeZoneName')?.value || ''
    txt = abbr ? `${time} (${abbr})` : time
  } catch { return null }
  return (
    <span className="inline-flex items-center gap-1.5" title="Customer's local time (from the state in their address)">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-slate-400"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>
      {txt}
    </span>
  )
}
const HDR_AGENT_BG = ['bg-violet-500', 'bg-sky-600', 'bg-emerald-600', 'bg-amber-500', 'bg-rose-500', 'bg-indigo-500']
const hdrInitials = (n) => String(n || '?').trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()
const hdrDate = (ts) => {
  let n = Number(ts) || 0
  if (!n) return ''
  if (n < 1e12) n *= 1000
  return new Date(n).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' })
}

// Customer avatar — DP (avatar_url) ho to asli profile picture, warna initials wala colored circle.
function ConvAvatar({ url, bg, initials, className = '' }) {
  const [broken, setBroken] = useState(false)
  if (url && !broken) return <img src={url} alt={initials || ''} referrerPolicy="no-referrer" loading="lazy" onError={() => setBroken(true)} className={`shrink-0 rounded-full object-cover ${className}`} />
  return <span className={`grid shrink-0 place-items-center rounded-full font-bold ${bg || 'bg-slate-200 text-slate-600'} ${className}`}>{initials}</span>
}

const channelIcon = (channel) => {
  if (channel === 'WhatsApp') return <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor"><path d="M.057 24l1.687-6.163a11.867 11.867 0 0 1-1.587-5.946C.16 5.335 5.495 0 12.05 0a11.817 11.817 0 0 1 8.413 3.488 11.824 11.824 0 0 1 3.48 8.414c-.003 6.557-5.338 11.892-11.893 11.892a11.9 11.9 0 0 1-5.688-1.448L.057 24z"/></svg>
  if (channel === 'Facebook') return <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor"><path d="M22 12c0-5.523-4.477-10-10-10S2 6.477 2 12c0 4.991 3.657 9.128 8.438 9.878v-6.987h-2.54V12h2.54V9.797c0-2.506 1.492-3.89 3.777-3.89 1.094 0 2.238.195 2.238.195v2.46h-1.26c-1.243 0-1.63.771-1.63 1.562V12h2.773l-.443 2.89h-2.33v6.988C18.343 21.128 22 16.99 22 12z"/></svg>
  if (channel === 'Instagram') return <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2"><rect x="2" y="2" width="20" height="20" rx="5"/><circle cx="12" cy="12" r="4"/></svg>
  if (channel === 'Email') return <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.5"><rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-10 5L2 7"/></svg>
  return null
}

// Facebook ke CDN link 2-3 hafte mein expire ho jate hain. Har image ki asli copy
// hamare PostgreSQL + NextCloud mein saved hai, isliye link marne par apni copy dikhao.
export function ourCopyUrl(att) {
  if (!att?.name) return null
  return `/api/artwork-file?name=${encodeURIComponent(att.name)}&t=${encodeURIComponent(getToken() || '')}`
}

// Chat image: HAMESHA pehle apni PG copy (blob) — `fetch` (Authorization header) se laa kar.
// Ye same-origin + permanent + reliable hai. Meta CDN url (att.url) cross-origin hota hai aur
// kuch hafton mein EXPIRE ho jata hai (isliye woh sirf aakhri fallback, jab PG copy na mile).
// Message me aaya hua link: uska thumbnail aur title, jaisa Meta ke inbox me
// dikhta hai. Customer aksar tasveer ke bajaye link bhejta hai (share.google,
// pinterest, youtube) — un messages me koi attachment hota hi nahi, isliye chat
// me sirf URL padha rehta tha aur agent ko har link click karke dekhna padta tha.
//
// Preview server banata hai (browser doosri site se seedha nahi padh sakta), aur
// wahan cache hota hai — ek hi link baar-baar nahi khola jata.
// Ek baar me kitne messages. Chhota rakha hai: chat foran khulti hai aur poll sasta rehta hai.
// Meta ke apne activity note (assign/unassign) — ye hamare bheje hue message nahi hain.
const ASSIGN_NOTE = /\b(assigned|unassigned|reassigned) this conversation\b/i
// Meta khud thread me ye line daalta hai jab customer kisi ad se aata hai. Ye hamara bheja
// message nahi, is liye chat ke beech me ek chhoti soochna ban kar dikhti hai.
const AD_NOTE = /\breplied to an ad\b/i

const PAGE = 40

const URL_RE = /https?:\/\/[^\s<>"']+/gi
export function firstLink(text) {
  const m = String(text || '').match(URL_RE)
  return m ? m[0].replace(/[.,;:!?)\]]+$/, '') : null
}

// Ek chat me 40+ link ho sakte hain (Jaysin ki chat me 43 hain). Pehle har message
// khulte hi apni request bhej deta tha — ek second me 15 tak. Browser ek host par
// sirf 6 connection rakhta hai, isliye baaki qatar me lag jaate the aur unke PEECHE
// /api/files jaisi asli request atak jaati thi ("Loading files..." wahi tha).
//
// Isliye: ek link poore session me ek hi baar poochha jata hai, aur ek waqt me
// teen se zyada request nahi jatin.
const previewCache = new Map()          // url -> data ya chalti hui promise
let previewBusy = 0
const previewQueue = []
const PREVIEW_AT_ONCE = 3

function pumpPreviews() {
  while (previewBusy < PREVIEW_AT_ONCE && previewQueue.length) {
    const job = previewQueue.shift()
    previewBusy++
    job().finally(() => { previewBusy--; pumpPreviews() })
  }
}
function getPreview(url) {
  const hit = previewCache.get(url)
  if (hit) return hit
  const p = new Promise((resolve) => {
    previewQueue.push(() => api.get(`/api/link-preview?url=${encodeURIComponent(url)}`)
      .then((r) => resolve(r || null))
      .catch(() => resolve(null)))
    pumpPreviews()
  }).then((r) => { previewCache.set(url, Promise.resolve(r)); return r })
  previewCache.set(url, p)
  return p
}

function LinkPreview({ url, tone = 'in', conversationId }) {
  const [card, setCard] = useState(null)
  const [saved, setSaved] = useState('')
  const toast = useToast()
  useEffect(() => {
    let live = true
    getPreview(url).then((r) => { if (live && r?.ok) setCard(r) })
    return () => { live = false }
  }, [url])
  if (!card) return null
  const dark = tone === 'out'
  return (
    <a href={card.url || url} target="_blank" rel="noreferrer"
      className={`mt-1.5 block overflow-hidden rounded-lg ring-1 transition ${dark ? 'bg-white/10 ring-white/20 hover:bg-white/15' : 'bg-slate-50 ring-slate-200 hover:bg-slate-100'}`}>
      {card.image && (
        <img src={card.image} alt="" loading="lazy"
          className="max-h-56 w-full bg-slate-100 object-cover"
          onError={(e) => { e.currentTarget.style.display = 'none' }} />
      )}
      {(card.title || card.site || card.image) && (
        <div className="flex items-end justify-between gap-2 px-2.5 py-1.5">
          <div className="min-w-0">
            {card.site && <div className={`text-[10px] uppercase tracking-wide ${dark ? 'text-white/60' : 'text-slate-400'}`}>{card.site}</div>}
            {card.title && <div className={`line-clamp-2 text-[12px] font-semibold ${dark ? 'text-white' : 'text-slate-700'}`}>{card.title}</div>}
          </div>
          {/* Tasveer ko asli file bana kar Files tab me le jao — wahan se SRC/REF/DOCS.
              Apne aap kabhi nahi: har link artwork nahi hota, ye agent ka faisla hai. */}
          {card.image && conversationId && (
            <button
              onClick={(e) => {
                e.preventDefault(); e.stopPropagation()      // card khud ek link hai
                if (saved) return
                setSaved('saving')
                api.post('/api/link-preview/save', {
                  conversationId, imageUrl: card.image, pageUrl: card.url, name: card.title,
                })
                  .then((r) => {
                    setSaved('done')
                    toast(r?.ok ? `Saved to the Artwork Vault as ${r.artwork_no}`
                      : (r?.reason === 'already saved' ? 'Already in the Vault' : 'Could not save'),
                      r?.ok ? 'success' : 'info')
                  })
                  .catch((err) => { setSaved(''); toast(err?.message || 'Could not save', 'error') })
              }}
              disabled={!!saved}
              className={`shrink-0 rounded-md px-2 py-1 text-[10px] font-bold disabled:opacity-60 ${dark ? 'bg-white/15 text-white hover:bg-white/25' : 'bg-slate-200 text-slate-700 hover:bg-slate-300'}`}>
              {saved === 'saving' ? 'Saving…' : saved === 'done' ? '✓ In Files' : '↓ Save to Files'}
            </button>
          )}
        </div>
      )}
    </a>
  )
}

// ── Chat ki tasveer: pehle hamari copy, Facebook sirf aakhri chara ────────────
//
// Kal ye ulta kiya tha — pehle Facebook ka link, kyunki wo doosra host hai aur
// hamare chhe connection nahi khata. Lekin hamare network se Facebook ka tasveer
// wala CDN (scontent…fbcdn.net) khulta hi nahi: server se bhi connection nahi
// banta, aur browser me wo request jawab diye baghair atki rehti hai. Atki hui
// request `onError` nahi deti, isliye hamari copy wala fallback kabhi chalta hi
// nahi tha aur tasveer ki jagah khali reh jati thi.
//
// Isliye ab pehle hamari apni copy (PG me bytes, warna Nextcloud se) — lekin kal
// ki dono ehtiyat qayam hain, jinhone chat khulna tez kiya tha:
//   • sirf jab tasveer screen ke paas aaye (lazy), aur
//   • ek waqt me sirf do, taake messages ke liye raasta khula rahe.
// Facebook ka link tabhi aazmaya jata hai jab hamari copy na mile, aur us par
// bhi waqt ki hadd hai — atak jaye to "Image not available" dikhta hai, khali nahi.
const FB_IMG_TIMEOUT_MS = 8000

// Hamare server se chat ki tasveerein ek waqt me sirf itni.
const OUR_IMAGES_AT_ONCE = 2
let ourImagesActive = 0
const ourImagesWaiting = []
function withImageSlot(fn) {
  return new Promise((resolve, reject) => {
    const start = () => {
      ourImagesActive++
      Promise.resolve().then(fn).then(resolve, reject).finally(() => {
        ourImagesActive--
        const next = ourImagesWaiting.shift()
        if (next) next()
      })
    }
    if (ourImagesActive < OUR_IMAGES_AT_ONCE) start(); else ourImagesWaiting.push(start)
  })
}

// PG copy /api/artwork-file se milti hai — artwork_no YA file_name ("image-<metaid>") dono se.
function ChatImage({ att, className = 'max-h-64 max-w-full rounded-lg object-cover' }) {
  const hasName = !!att?.name
  // 'ours' hamari copy | 'fb' Facebook ka link (fallback) | 'gone' kahin nahi mili
  const [mode, setMode] = useState(() => (hasName ? 'ours' : att?.url ? 'fb' : 'gone'))
  const [blobUrl, setBlobUrl] = useState(null)
  const [near, setNear] = useState(false)
  const boxRef = useRef(null)

  // Tasveer tabhi maango jab wo screen ke paas aaye.
  useEffect(() => {
    if (near) return undefined
    const el = boxRef.current
    if (!el || typeof IntersectionObserver === 'undefined') { setNear(true); return undefined }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setNear(true); io.disconnect() }
    }, { rootMargin: '300px' })
    io.observe(el)
    return () => io.disconnect()
  }, [near])

  useEffect(() => {
    if (mode !== 'ours' || !near) return undefined
    let cancelled = false, obj = null
    const load = async (tries = 0) => {
      let missing = false
      try {
        await withImageSlot(async () => {
          if (cancelled) return
          const res = await fetch(`/api/artwork-file?name=${encodeURIComponent(att.name)}`,
            { headers: { Authorization: `Bearer ${getToken() || ''}` } })
          // 404 = is naam ki copy hai hi nahi; sirf abhi-abhi bheji file ke liye ek retry.
          missing = res.status === 404
          if (!res.ok) throw new Error('http ' + res.status)
          const blob = await res.blob()
          if (cancelled) return
          obj = URL.createObjectURL(blob); setBlobUrl(obj)
        })
      } catch {
        if (cancelled) return
        const limit = missing ? 1 : 3      // gayab: ek baar; network/server: teen
        if (tries < limit) setTimeout(() => { if (!cancelled) load(tries + 1) }, 1200)
        else setMode(att?.url ? 'fb' : 'gone')
      }
    }
    load()
    return () => { cancelled = true; if (obj) URL.revokeObjectURL(obj) }
  }, [mode, near, att?.name, att?.url])

  // Facebook ka link chalta bhi hai to der se, aur hamare network se aksar bilkul
  // nahi — isliye us par waqt ki hadd, warna tasveer ki jagah hamesha khali rehti.
  const [fbTimedOut, setFbTimedOut] = useState(false)
  useEffect(() => {
    if (mode !== 'fb') return undefined
    const t = setTimeout(() => setFbTimedOut(true), FB_IMG_TIMEOUT_MS)
    return () => clearTimeout(t)
  }, [mode])

  if (blobUrl) return (
    <a href={blobUrl} target="_blank" rel="noreferrer" className="block">
      <img src={blobUrl} alt={att.name || 'image'} className={className} />
    </a>
  )
  if (mode === 'ours') return (
    <div ref={boxRef} className="flex min-h-[2.5rem] max-w-full items-center gap-2 rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-400 ring-1 ring-slate-200">
      <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-slate-300 border-t-slate-500" /> loading…
    </div>
  )
  if (mode === 'fb' && !fbTimedOut) return (
    <a href={att.url} target="_blank" rel="noreferrer" className="block">
      <img src={att.url} alt={att.name || 'image'} loading="lazy" referrerPolicy="no-referrer" className={className}
        onError={() => setMode('gone')} />
    </a>
  )
  return (
    <div ref={boxRef} className="flex max-w-full items-center gap-2 rounded-lg bg-slate-100 px-3 py-2 text-[11px] text-slate-500 ring-1 ring-slate-200">
      🖼️ <span>Image not available</span>
    </div>
  )
}

// Non-Latin scripts (Urdu/Arabic, Hindi/Devanagari/Bengali, Chinese, Cyrillic) → offer inline English translate.
// script blocks: Arabic/Urdu, Devanagari, Bengali, CJK, Cyrillic (char-code ranges — no \u literals)
const NL_RANGES = [[0x0600, 0x06FF], [0x0750, 0x077F], [0x0900, 0x097F], [0x0980, 0x09FF], [0x4E00, 0x9FFF], [0x0400, 0x04FF]]
const hasNonLatin = (s) => { for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (NL_RANGES.some(([a, b]) => c >= a && c <= b)) return true } return false }
// On-demand per-message "Translate to English" — cost-safe: only calls AI when clicked, cached in state.
function TranslateLine({ text }) {
  const [en, setEn] = useState('')
  const [busy, setBusy] = useState(false)
  const [show, setShow] = useState(false)
  if (!text || !hasNonLatin(text)) return null
  const run = async () => {
    if (en) { setShow((s) => !s); return }
    setBusy(true)
    try { const r = await api.post('/api/translate', { text, to: 'en' }); setEn(r.translated || ''); setShow(true) }
    catch { /* leave as-is */ } finally { setBusy(false) }
  }
  return (
    <div className="mt-1">
      <button onClick={run} disabled={busy} className="text-[10px] font-semibold text-brand-600 hover:text-brand-700 disabled:opacity-50">
        {busy ? 'Translating…' : en ? (show ? '🌐 Hide English' : '🌐 Show English') : '🌐 Translate to English'}
      </button>
      {show && en && <div className="mt-1 rounded-lg bg-brand-50/60 px-2.5 py-1.5 text-[12.5px] leading-snug text-slate-700 ring-1 ring-brand-100"><span className="mr-1 text-[9px] font-bold uppercase text-brand-500">EN</span>{en}</div>}
    </div>
  )
}

// Render image/video/file attachments inside a chat bubble.
// Jaisa likha gaya tha, waisa hi dikhe.
//
// Agent qeemat ki list line-by-line likhta hai. Text me wo lines maujood bhi
// theen — database me aath newline — magar HTML har newline ko ek space maan
// leta hai, isliye poori list ek lambi satar ban kar dikhti thi. Kuch gum nahi
// hua tha: customer ko Meta par sahi hi gayi. Sirf yahan galat dikhti thi, aur
// agent ko lagta tha ke us ka likha hua tod diya gaya.
function MsgText({ text, hl }) {
  if (!text) return null;
  // Chat ke andar search khula ho to har jagah jahan lafz aaya, peela (WhatsApp jaisa).
  const n = String(hl || '').trim()
  if (n.length < 2) return <span className="whitespace-pre-wrap">{text}</span>
  const low = String(text).toLowerCase(), k = n.toLowerCase(), out = []
  let i = 0, j
  while ((j = low.indexOf(k, i)) >= 0) {
    if (j > i) out.push(text.slice(i, j))
    out.push(<mark key={j} className="rounded bg-amber-300 px-0.5 text-slate-900">{text.slice(j, j + n.length)}</mark>)
    i = j + n.length
  }
  out.push(text.slice(i))
  return <span className="whitespace-pre-wrap">{out}</span>
}

function MsgAttachments({ items }) {
  if (!Array.isArray(items) || !items.length) return null
  return (
    <div className="mb-1.5 space-y-1.5">
      {items.map((a, i) => {
        if (!a?.url && !a?.name) return null              // kuch bhi na ho to skip
        if (a.type === 'image') return <ChatImage key={i} att={a} />
        if (a.type === 'video' && a.url) return <video key={i} src={a.url} controls className="max-h-64 max-w-full rounded-lg" />
        const href = a.url || ourCopyUrl(a)               // file: url ya PG copy
        return <a key={i} href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-brand-600 underline">📎 {a.name || 'Attachment'}</a>
      })}
    </div>
  )
}

// Quick emoji (Messenger jaise) — message par react karne ke liye.
const QUICK_EMOJI = ['👍', '❤️', '😆', '😮', '😢', '🔥']

// Reaction chips (emoji + count) — bubble ke neeche, Messenger jaisa.
function ReactionChips({ reactions }) {
  if (!Array.isArray(reactions) || !reactions.length) return null
  const byEmoji = {}
  reactions.forEach((r) => { if (r?.emoji) byEmoji[r.emoji] = (byEmoji[r.emoji] || 0) + 1 })
  const entries = Object.entries(byEmoji)
  if (!entries.length) return null
  return (
    <div className="mt-0.5 flex flex-wrap gap-1">
      {entries.map(([e, n]) => (
        <span key={e} className="inline-flex items-center gap-0.5 rounded-full bg-white px-1.5 py-0.5 text-[11px] shadow-sm ring-1 ring-slate-200">
          <span>{e}</span>{n > 1 && <span className="font-semibold text-slate-500">{n}</span>}
        </span>
      ))}
    </div>
  )
}

// Reply-to quote (bubble ke andar, upar) — kis message ka reply hai.
// Jis message ka jawab diya gaya us ki jhalak. Tasveer wale message par pehle sirf
// "📷 Photo" likha aata tha — agent ko yaad hi nahi rehta tha ke kis design ki baat ho
// rahi hai. Ab wahi tasveer chhoti si dikh jati hai (jab wo message isi page me ho).
function ReplyQuote({ q, img, tone }) {
  if (!q) return null
  return (
    <div className={`mb-1 flex items-start gap-2 rounded-md border-l-2 px-2 py-1 text-[11px] ${tone === 'out' ? 'border-white/50 bg-white/15 text-white/85' : 'border-slate-300 bg-slate-50 text-slate-500'}`}>
      {img && <ChatImage att={img} className="h-10 w-10 shrink-0 rounded object-cover" />}
      <div className="min-w-0 flex-1">
        {q.name && <div className="font-semibold opacity-80">{q.name}</div>}
        <div className="line-clamp-2">{q.hasImage && !img ? '📷 ' : ''}{q.text || 'Photo'}</div>
      </div>
    </div>
  )
}

const nowTime = () => {
  const d = new Date()
  let h = d.getHours(); const m = d.getMinutes(); const ampm = h >= 12 ? 'PM' : 'AM'
  h = h % 12 || 12
  return `${h}:${String(m).padStart(2,'0')} ${ampm}`
}

// Clock time BROWSER ke LOCAL timezone me (raw epoch ts se). Server UTC me format karta tha,
// isliye user ke local time se ghante aage/peeche dikhta tha. Ab ts se client-side format ->
// Facebook/Messenger ke time se match. Fallback: purana stored string.
const fmtClock = (ts, fallback) => {
  const t = Number(ts) || 0
  if (!t) return fallback || ''
  return new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}

// Chat ka din-wala divider label: aaj -> "Today", kal -> "Yesterday", warna "13 Jul 2026".
const dayLabel = (ts) => {
  if (!ts) return ''
  const d = new Date(ts), now = new Date()
  const y = new Date(now); y.setDate(now.getDate() - 1)
  const same = (a, b) => a.toDateString() === b.toDateString()
  if (same(d, now)) return 'Today'
  if (same(d, y)) return 'Yesterday'
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

// Phone/tablet (<1024px) — yahan panels ek waqt me ek dikhte hain (index.css ka mobile layer).
// Composer ke upar "AI · Suggest a reply" patti — owner ne 24 Nov 2026 ko band karwai (credits).
const AI_SUGGEST_BAR = AI_REPLY_ON
const isPhone = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches
// localStorage private/blocked ho to phenk deta hai — chaudaiyan sirf suhulat hain.
const lsGet = (k) => { try { return localStorage.getItem(k) } catch { return null } }
const lsDel = (k) => { try { localStorage.removeItem(k) } catch { /* private */ } }

// List ke upar wali chip. Tarteeb wahi jis tarteeb se agent poochta hai.
const QUICK_CHIPS = [['unread', 'Unread'], ['reply', 'Needs reply'], ['mine', 'Mine'], ['unassigned', 'Unassigned']]
// Cold alag hai: ye sirf un do logon ko dikhta hai jo cold lead dekh sakte
// hain. Baqi ke liye qatar me hai hi nahi — chip ki ginti bhi khabar hoti hai.
const COLD_CHIP = ['cold', 'Cold']

export default function Dashboard() {
  // Inbox chips ka "Unreplied For" har minute aage badhe (list khud har 5 second nahi badalti).
  const [nowTick, setNowTick] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNowTick(Date.now()), 60000); return () => clearInterval(t) }, [])
  const toast = useToast()
  // "Naya look" (src/lib/uiPref.js). Har dikhne wali tabdeeli isi ke peeche, taake
  // top bar ke switch se ek click me purana CRM wapas aa jaye.
  const v2 = useUiV2()
  const navigate = useNavigate()

  // Persistent UI state
  const [sbCollapsed, setSbCollapsed] = useState(() => localStorage.getItem('sidebarCollapsed') === '1')
  // Focus: sirf chat aur AI Supervisor. Bayein ka menu aur chaton ki fehrist
  // hat jati hai. Yaad rehta hai, sidebar ke collapse ki tarah — agent jis
  // haal me kaam chhorta hai usi me wapas aata hai.
  const [zoom, setZoom] = useState(() => localStorage.getItem('inboxExtended') === '1')
  const [filtersCollapsed, setFiltersCollapsed] = useState(() => localStorage.getItem('filtersCollapsed') === '1')
  const [aiOpen, setAiOpen] = useState(() => localStorage.getItem('aiOpen') !== '0')
  // Lead Details panel — AI Supervisor ke saath ek waqt me EK hi khulta hai (toggle).
  const [leadOpen, setLeadOpen] = useState(false)
  // Phone par ek waqt me ek hi panel dikhta hai (list → chat → panel). `aiOnPhone` batata hai
  // ki AI panel user ne KHUD khola hai — warna aiOpen localStorage se hamesha true hota hai aur
  // phone par app khulte hi AI panel chat ke upar aa jaata. (Desktop par iska koi asar nahi.)
  const [aiOnPhone, setAiOnPhone] = useState(false)
  // 21 Nov 2026: computer par AI Supervisor + Lead Details ab EK khidki (ExtendedPanel) normal
  // Inbox me bhi. "AI Supervisor" = Common → Internal Chat. Phone par purana panel.
  const openAiPanel = () => {
    if (!isPhone() && currentId) { setXvGroup('common'); setXvTab('internal') }
    setAiOpen(true); setLeadOpen(false); setAiOnPhone(true)
  }
  const rightOpenRef = useRef(false)
  rightOpenRef.current = aiOpen || leadOpen
  // Phone par ye panel chat ke UPAR khulta hai. Instant reply bhejte hi wapas chat par —
  // warna agent ko apna bheja hua message dikhta hi nahi. Desktop par dono saath hain, wahan kuch nahi badalta.
  const backToChatOnPhone = () => { if (isPhone()) { setAiOnPhone(false); setLeadOpen(false) } }
  // `\` — dayan panel khole/band kare, taake chat ko poori jagah mil sake.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== '\\' || e.ctrlKey || e.metaKey || e.altKey) return
      const el = document.activeElement
      const tag = el?.tagName
      // Agent likh raha ho to haath mat lagao — `\` message me jana chahiye.
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return
      e.preventDefault()
      // Computer: ek hi khidki — khuli ho to band, band ho to khule.
      if (!isPhone()) {
        if (rightOpenRef.current) { setAiOpen(false); setLeadOpen(false) } else setAiOpen(true)
        return
      }
      setLeadOpen((open) => {
        if (open) return false
        setAiOpen(false)
        return true
      })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Panel kis tab par khule — patti ka chip ye batata hai; warna jahan tha wahin.
  const [leadJump, setLeadJump] = useState(null)
  // Cold Lead dekhne/lagane ki ijazat — server se, token se nahi (token login
  // ke waqt bana tha aur fehrist us ke baad badal sakti hai).
  const [coldViewer, setColdViewer] = useState(false)
  useEffect(() => {
    api.get('/api/cold-lead-viewers').then((d) => setColdViewer(d?.me === true)).catch(() => {})
  }, [])
  const openLeadPanel = (tab) => {
    // Computer par "Lead Details" nayi khidki kholta hai (owner, 20 Nov 2026: "lead details
    // pe click karun to woh screen show ho") — sahi guchha aur tab. 21 Nov: ab normal layout me
    // hi (extended view zabardasti nahi); extended view khula ho to wahin. Phone par purana panel.
    if (!isPhone() && currentId) {
      const want = typeof tab === 'string' && tab ? tab : 'xvoverview'
      const hit = ['pre', 'post', 'common'].map((g) => [g, (XV[g] || []).find(([, , k]) => k.lead === want)]).find(([, f]) => f)
      setXvGroup(hit ? hit[0] : 'pre'); setXvTab(hit ? hit[1][0] : 'pvoverview')
      setAiOpen(true); setLeadOpen(false)
      return
    }
    setLeadOpen(true); setAiOpen(false)
    if (typeof tab === 'string' && tab) setLeadJump({ tab, seq: Date.now() })
  }
  useEffect(() => { if (!aiOpen) setAiOnPhone(false) }, [aiOpen])
  // Filter FORM (date/category/etc.) is independent from the conversation list.
  // Hidden by default so the list gets full height and shows many at once.
  const [showFilterForm, setShowFilterForm] = useState(() => localStorage.getItem('showFilterForm') === '1')
  const [inboxMenuOpen, setInboxMenuOpen] = useState(false)
  useEffect(() => localStorage.setItem('sidebarCollapsed', sbCollapsed ? '1' : '0'), [sbCollapsed])
  useEffect(() => localStorage.setItem('inboxExtended', zoom ? '1' : '0'), [zoom])
  // Esc — bahar nikalne ka wahi raasta jo har jagah hota hai. Agent likh raha
  // ho to haath mat lagao: Esc wahan message ka apna kaam karta hai.
  useEffect(() => {
    if (!zoom) return undefined
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      const el = document.activeElement
      if (el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA' || el?.isContentEditable) return
      setZoom(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [zoom])
  useEffect(() => localStorage.setItem('filtersCollapsed', filtersCollapsed ? '1' : '0'), [filtersCollapsed])
  useEffect(() => localStorage.setItem('aiOpen', aiOpen ? '1' : '0'), [aiOpen])
  useEffect(() => localStorage.setItem('showFilterForm', showFilterForm ? '1' : '0'), [showFilterForm])

  // Conversation state — fetched from API
  const [conversationsRaw, setConversationsRaw] = useState([])
  const [convTotal, setConvTotal] = useState(0)            // total conversations on server (list shows the recent slice)
  const [renderCount, setRenderCount] = useState(80)       // how many rows to actually render (grows on scroll)
  const searchRef = useRef(new URLSearchParams(window.location.search).get('q') || '')  // deep-link ?q= -> mount par hi scoped load
  const firstSearchRun = useRef(true)
  const convBusyRef = useRef(false)   // inbox fetch in-flight? (slow link par polls stack na hon)
  const convSigRef = useRef('')       // pichhli list ki nishani — na badle to server dobara nahi bhejta
  const prevUnreadRef = useRef(null)  // pichhli list me har chat ka unread — naya message pehchanne ke liye
  const prevQueryRef = useRef('')     // jo list abhi screen par hai, wo kis search ki hai
  // Search saaf karne par list foran wapas (owner, 14 Nov 2026: "hat raha hai but bohat slow").
  // Bina search wali poori list aur us ki nishani yaad rakho; saaf karte hi wahi dikha do aur
  // server se sirf "kuch badla?" poochho — 1.8 MB dobara utarne ki zarurat nahi.
  const fullListRef = useRef(null)
  const fullSigRef = useRef('')
  // Fetch chal raha ho aur search badle to nayi request GIRTI thi (agli 5-second baari tak
  // list wahi rehti). Ab yaad rakho ke dobara chalana hai, aur khatam hote hi chalao.
  const convAgainRef = useRef(false)
  const fetchConvsRef = useRef(null)
  const [soundOn, setSoundOnState] = useState(isSoundOn)
  useEffect(() => { rememberTitle('Decoinks CRM') }, [])
  const toggleSound = () => {
    const next = !soundOn
    setSoundOn(next); setSoundOnState(next)
    if (next) playMessageTone({ force: true })   // chalu karte hi ek baar suna do — pata chale kaisi hai
  }
  useEffect(() => { unlockSound() }, [])
  // Remember the last opened conversation so a reload continues where you left off.
  // Phone par ek waqt me ek hi panel dikhta hai (list → chat → panel), isliye wahan koi chat
  // KHUD-BA-KHUD nahi khulti — warna app khulte hi chat aa jaati hai aur customers ki list
  // kabhi dikhti hi nahi. Desktop par list aur chat saath dikhte hain, wahan purana behaviour.
  const [currentId, setCurrentId] = useState(() => {
    const urlConv = new URLSearchParams(window.location.search).get('conv')   // Leads se ?conv= -> mount par hi wahi chat khuli
    if (urlConv) return urlConv
    return isPhone() ? null : (localStorage.getItem('currentConvId') || null)
  })
  const [messages, setMessages] = useState([])
  // Auto mockups under customer pictures (server makes them; agent checks + sends).
  const autoMk = useAutoMockups(currentId)
  // Optimistic sends jab tak server copy nahi aati: turant dikhein, poll inhe na giraye.
  const [pending, setPending] = useState([])
  const [loadingConvs, setLoadingConvs] = useState(true)
  const [convMenuOpen, setConvMenuOpen] = useState(false)
  useEffect(() => { if (currentId) localStorage.setItem('currentConvId', currentId) }, [currentId])
  // Chat kholte hi READ mark karo — us conv ka unread 0, taaki Inbox unread-badge kam ho jaye.
  useEffect(() => {
    if (!currentId) return
    const c = conversationsRaw.find((x) => x.id === currentId)
    if (c && (c.unread || 0) > 0) {
      api.post(`/api/conversations/${encodeURIComponent(currentId)}/read`).catch(() => {})
      setConversationsRaw((cs) => cs.map((x) => x.id === currentId ? { ...x, unread: 0 } : x))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId])
  // Chat kholte hi Chatwoot se hamare bheje messages ka delivered/seen haal mangwao.
  // Naya haal live stream se isi message par aa jata hai; yahan jawab ka intezar nahi.
  useEffect(() => {
    if (!currentId || !/^(fb|ig):/.test(currentId)) return
    let cancelled = false
    const id = currentId
    api.post(`/api/conversations/${encodeURIComponent(id)}/receipts`)
      .then((r) => {
        if (cancelled || !r?.updated) return
        // Kuch badla — dikhne wala page dobara lo, 20 second wale refresh ka intezar nahi.
        return api.get(`/api/conversations/${encodeURIComponent(id)}/messages?limit=${PAGE}`).then((rows) => {
          if (cancelled || !rows?.length) return
          const fresh = new Map(rows.map((m) => [String(m.id), m]))
          setMessages((prev) => prev.map((m) => fresh.get(String(m.id)) || m))
        })
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [currentId])

  // Deep-link: Leads dashboard (ya kahin se) ?conv=<id> ke saath aaye to seedha wahi chat kholo.
  const [searchParams, setSearchParams] = useSearchParams()
  useEffect(() => {
    const c = searchParams.get('conv')
    // conv + q (customer ka naam) URL se consume — currentId/search pehle hi initializer se set hain.
    if (c) { setCurrentId(c); localStorage.setItem('currentConvId', c); searchParams.delete('conv'); searchParams.delete('q'); setSearchParams(searchParams, { replace: true }) }
    // Artwork Vault → "Send to Sales Order": open Lead Details on the Sales Order tab; LeadPanel adds the lines.
    try {
      const h = JSON.parse(sessionStorage.getItem('crm:order-artworks') || 'null')
      if (c && h?.conversationId === c && Date.now() - (h.at || 0) < 10 * 60e3) setTimeout(() => openLeadPanel('order'), 300)
    } catch { /* nothing handed over */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    const f = (e) => { const id = e.detail?.id; if (id) { setCurrentId(id); localStorage.setItem('currentConvId', id) } }
    window.addEventListener('crm-open-conv', f)
    return () => window.removeEventListener('crm-open-conv', f)
  }, [])

  const convTs = (c) => c.last_ts || (c.created_at ? Date.parse(c.created_at) : 0) || 0
  // "YYYY-MM-DD" -> local din ki shuruaat / aakhri millisecond (browser ke timezone mein)
  // From/To = date ("YYYY-MM-DD") + optional time ("HH:MM"). Time na ho to poora din
  // (start=00:00, end=23:59); time ho to us exact minute se.
  const dayStartLocal = (s, t) => { const [y, m, d] = String(s).split('-').map(Number); const [hh, mm] = String(t || '').split(':').map(Number); return new Date(y, m - 1, d, hh || 0, mm || 0, 0, 0).getTime() }
  const dayEndLocal = (s, t) => { const [y, m, d] = String(s).split('-').map(Number); if (t) { const [hh, mm] = t.split(':').map(Number); return new Date(y, m - 1, d, hh || 0, mm || 0, 59, 999).getTime() } return new Date(y, m - 1, d, 23, 59, 59, 999).getTime() }
  const conversations = useMemo(
    () => conversationsRaw.map(normalizeConv).sort((a, b) => convTs(b) - convTs(a)),
    [conversationsRaw])
  const currentConv = conversations.find((c) => c.id === currentId) || null
  // Kul unread — ghanti aur tab ke naam, dono isi se. Koi nayi call nahi.
  const unreadTotal = conversations.reduce((a, c) => a + (Number(c.unread) || 0), 0)
  // Ghanti se "unread chats" par click — sabse purani wali kholo, kyunki
  // intezar wahi sabse zyada kar raha hai.
  const openOldestUnread = () => {
    const waiting = conversations.filter((c) => (Number(c.unread) || 0) > 0)
    if (!waiting.length) return
    const oldest = waiting.reduce((a, b) =>
      (new Date(a.last_ts || a.listTime || 0) <= new Date(b.last_ts || b.listTime || 0) ? a : b))
    setCurrentId(oldest.id)
  }
  // Notifications page ka "N unread chats" (23 Nov 2026): wahan se aaye to list aate hi
  // sabse purani an-parhi chat kholo — pehle ye kaam ghanti ka dropdown karta tha.
  useEffect(() => {
    let want = false
    try { want = sessionStorage.getItem('crmOpenOldestUnread') === '1' } catch { /* private */ }
    if (!want || !conversations.length) return
    try { sessionStorage.removeItem('crmOpenOldestUnread') } catch { /* private */ }
    openOldestUnread()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversations])

  // Kaam kis cheez par ruka hai — composer ke upar wali patti ke liye.
  // Sab maqami: zip aur tareekh lead ke khaane se, quotation chat ke link se.
  const [blockers, setBlockers] = useState([])
  useEffect(() => {
    if (!currentId) { setBlockers([]); return undefined }
    let dead = false
    api.get(`/api/printshop/blockers/${encodeURIComponent(currentId)}`)
      .then((d) => { if (!dead) setBlockers(Array.isArray(d?.missing) ? d.missing : []) })
      .catch(() => { if (!dead) setBlockers([]) })
    return () => { dead = true }
    // aiOpen: computer par Lead Details ab workspace khidki me hai — band karne par bhi taaza.
  }, [currentId, leadOpen, aiOpen])

  const conv = currentConv ? { ...currentConv, messages } : null

  // Delete a lead permanently (conversation + messages + lead + customer); poller won't re-create it.
  // Facebook par block / unblock (25 Nov 2026) — asal Meta API, sirf fb: chats, sirf supervisor.
  const toggleMetaBlock = async () => {
    const c = currentConv
    if (!c?.id) return
    setConvMenuOpen(false)
    const un = Boolean(c.meta_blocked)
    if (!window.confirm(un
      ? `Unblock "${c.name}" on Facebook?\n\nThey will be able to message the page again.`
      : `Block "${c.name}" on Facebook?\n\nMeta will stop them from messaging or commenting on the Decoinks page. You can unblock later from this menu.`)) return
    try {
      const r = await api.post(`/api/meta/block/${encodeURIComponent(c.id)}`, { unblock: un })
      setConversationsRaw((cs) => cs.map((x) => (x.id === c.id ? { ...x, tags: r.tags, meta_blocked: r.meta_blocked } : x)))
      toast(un ? 'Unblocked on Facebook' : 'Blocked on Facebook', 'success')
    } catch (e) { toast(e.message || 'Could not change the block', 'error') }
  }

  const deleteLead = async () => {
    if (!conv?.id) return
    setConvMenuOpen(false)
    if (!window.confirm(`Delete lead "${conv.name}"?\n\nThe conversation, all messages, the lead and the customer will be permanently removed. This cannot be undone.`)) return
    try {
      await api.post(`/api/conversations/${encodeURIComponent(conv.id)}/delete`)
      setConversationsRaw((cs) => cs.filter((c) => c.id !== conv.id))
      setCurrentId(null); localStorage.removeItem('currentConvId')
      toast('Lead deleted', 'success')
    } catch (e) { toast(e.message || 'Delete failed', 'error') }
  }

  // Fetch conversations — lightweight inbox list (recent ~500, list fields only) instead of the
  // heavy full list (~2000 convs / 2.7MB). `?q=` searches ALL conversations server-side, so older
  // chats stay findable without loading everything up front.
  const fetchConvs = async () => {
    // Inbox list ~1.7MB hai; slow link par ek fetch 5s se zyada le sakta hai. Agar pichla
    // abhi chal raha hai to naya mat bhejo — warna requests stack ho kar browser ke 6-connection
    // limit ko khaa jaate hain aur Files/Artwork jaise dusre requests atak jaate hain.
    if (convBusyRef.current) { convAgainRef.current = true; return }
    convBusyRef.current = true
    try {
      const q = searchRef.current.trim()
      const pin = currentId ? `&conv=${encodeURIComponent(currentId)}` : ''   // khuli chat hamesha list me (scoped search me bhi)
      // Pichhli baar ki nishani saath bhejo. Server ke paas wahi ho to wo do line ka
      // jawab deta hai — 1.8 MB na utarti hai, na parse hoti hai, aur 2,554 rows
      // dobara render nahi hote. List zyadatar waqt badalti hi nahi.
      // Nishani sirf usi list ki bhejo jo is waqt screen par hai — doosre search ki nishani
      // par "unchanged" aata to galat list screen par reh jati.
      const shownSig = q ? (prevQueryRef.current === q ? convSigRef.current : '') : (prevQueryRef.current === '' ? (fullSigRef.current || convSigRef.current) : '')
      const sigQ = shownSig ? `&sig=${encodeURIComponent(shownSig)}` : ''
      const r = await api.get(`/api/inbox?limit=6000${q ? `&q=${encodeURIComponent(q)}` : ''}${pin}${sigQ}`)
      // Is dauran search badal gaya — ye jawab purane lafz ka hai, screen par mat lagao.
      if (searchRef.current.trim() !== q) { convAgainRef.current = true; return }
      if (r?.unchanged) { convSigRef.current = r.sig || convSigRef.current; if (!q) fullSigRef.current = convSigRef.current; if (typeof r.total === 'number') setConvTotal(r.total); return }
      const rows = Array.isArray(r?.conversations) ? r.conversations : (Array.isArray(r) ? r : [])
      convSigRef.current = r?.sig || ''
      // Naya message aaya? Har chat ka unread pichhli baar se milao — kisi ka bhi
      // barha to customer ne likha hai. Pehli load par, aur search badalne par,
      // sirf yaad rakho, bajao mat: warna page kholte hi har purane unread ke liye
      // awaaz aati. Naya customer (list me pehle tha hi nahi) bhi ginta hai.
      const nextUnread = new Map(rows.map((c) => [c.id, Number(c.unread) || 0]))
      const prevUnread = prevUnreadRef.current
      if (prevUnread && prevQueryRef.current === q) {
        let rang = false
        for (const [id, n] of nextUnread) {
          if (n <= (prevUnread.get(id) || 0)) continue
          if (!rang) { if (isSoundOn()) playMessageTone(); rang = true }   // awaaz ek hi baar
          // Har us chat ki apni khabar jahan naya message aaya, naam ke saath —
          // taake agent CRM khole baghair jaan le ke kis ka hai.
          const c = rows.find((x) => x.id === id)
          if (c) {
            showNotice({
              tag: id,
              title: c.name || 'New message',
              body: String(c.listPreview || '').slice(0, 140),
              onClick: () => setCurrentId(id),
            })
          }
        }
      }
      // Tab ke naam par kul unread — doosre tab par kaam karte hue bhi nazar aata hai,
      // aur is ke liye kisi ijazat ki zarurat nahi.
      try { setTitleCount([...nextUnread.values()].reduce((a, b) => a + (b || 0), 0)) } catch { /* ignore */ }
      // Home Screen app ke icon par wahi ginti jo push bhejta hai: kitni chats me unread.
      setAppBadge([...nextUnread.values()].filter((n) => n > 0).length)
      prevUnreadRef.current = nextUnread
      prevQueryRef.current = q
      if (!q) { fullListRef.current = rows; fullSigRef.current = r?.sig || '' }
      setConversationsRaw(rows)
      setConvTotal(r?.total ?? rows.length)
      // Keep the open chat; on first load (nothing open) fall back to the most recent —
      // lekin phone par nahi, warna list ke bajaye seedha chat khul jaati hai.
      setCurrentId((cur) => cur || (isPhone() ? null : (rows[0]?.id ?? null)))
    } catch { /* keep what we have */ }
    finally {
      convBusyRef.current = false; setLoadingConvs(false)
      if (convAgainRef.current) { convAgainRef.current = false; setTimeout(() => fetchConvsRef.current?.(), 0) }
    }
  }
  fetchConvsRef.current = fetchConvs
  useEffect(() => { fetchConvs() }, [])
  useEffect(() => {
    const t = setInterval(fetchConvs, 5000)   // guard skips the tick if the last fetch is still running
    return () => clearInterval(t)
  }, [currentId])

  // Chat ke messages — aakhri se shuru, upar scroll par aur.
  //
  // Pehle poori chat ek saath aati thi AUR har 2 second me dobara. Jaysin Julios ki
  // chat 1,664 messages ki hai: har poll ~1.7 MB, phir 1,664 objects ka parse aur
  // React ka render — browser ka CPU usi me chala jaata tha aur cursor tak atakta tha.
  //
  // Ab: pehli baar sabse naye PAGE bhar; poll me sirf us ke BAAD wale (aam taur par
  // khaali jawab); aur upar pahunchne par purane tukde.
  const olderBusy = useRef(false)
  const [moreOlder, setMoreOlder] = useState(false)
  // Chat khulte hi pehla jawab aane tak "load ho rahi hai" — pehle pane bilkul khali
  // safed rehta tha aur agent samajhta tha chat me kuch hai hi nahi, ya CRM ruk gaya.
  const [msgsLoading, setMsgsLoading] = useState(false)
  useEffect(() => {
    if (!currentId) { setMessages([]); setPending([]); setMoreOlder(false); setMsgsLoading(false); return }
    setMessages([]); setPending([]); setAttachQueue([]); setMoreOlder(false); setMsgsLoading(true)
    let cancelled = false
    let busy = false
    let lastTs = 0
    // Chat chhodte waqt chalti hui request ko ROKNA zaroori hai, sirf jawab
    // nazarandaz karna kaafi nahi: browser ek site ko chhe connection deta hai,
    // aur chhori hui request apna connection poora hone tak pakde rehti hai.
    // Tezi se pachas chat kholne par wo chhe jagah aisi hi requests se bhar jati
    // thin, aur agli chat ke messages qatar me khare reh jate the — pane khali.
    const ctl = new AbortController()

    const merge = (prev, rows) => {
      if (!rows.length) return prev
      const seen = new Map(prev.map((m) => [String(m.id), m]))
      for (const r of rows) seen.set(String(r.id), r)   // nayi copy purani par
      return [...seen.values()].sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0))
    }

    const first = () => {
      busy = true
      api.get(`/api/conversations/${encodeURIComponent(currentId)}/messages?limit=${PAGE}`, { signal: ctl.signal })
        .then((rows) => {
          if (cancelled) return
          setMessages(rows)
          setMsgsLoading(false)
          setMoreOlder(rows.length >= PAGE)
          lastTs = rows.reduce((n, m) => Math.max(n, Number(m.ts) || 0), 0)
          setPending((p) => p.filter((pm) => !rows.some((r) => String(r.id) === String(pm.id))))
        })
        .catch((e) => {
          if (cancelled) return
          setMsgsLoading(false)
          // Chat ab is agent ki nahi rahi (cold lead laga, ya assignment badla) —
          // khuli hui chat ko wahin chhor dena jhoot hoga.
          const code = e?.status ?? e?.response?.status
          if (code === 403 || code === 404) {
            setMessages([])
            setCurrentId(null)
            try { localStorage.removeItem('currentConvId') } catch { /* ignore */ }
          }
        })
        // busy hamesha chhoot jana chahiye. Pehle agar ye request kabhi poori na
        // hoti to busy sada true reh jata, poll kabhi na chalta, aur chat hamesha
        // ke liye khali dikhti — ek der ka masla pakki kharabi ban jata tha.
        .finally(() => { busy = false })
    }

    // Poll sirf naye maangta hai. Reactions aur reply purane messages par bhi badalte
    // hain, isliye har 10ve poll par dikhne wala page dobara le lete hain — sasta bhi,
    // aur reaction-only badlav bhi aa jata hai.
    let ticks = 0
    const poll = () => {
      if (busy) return
      busy = true
      ticks++
      const refresh = ticks % 10 === 0
      const q = refresh ? `limit=${PAGE}` : `after=${lastTs}`
      api.get(`/api/conversations/${encodeURIComponent(currentId)}/messages?${q}`, { signal: ctl.signal })
        .then((rows) => {
          if (cancelled || !rows.length) return
          setMessages((prev) => merge(prev, rows))
          lastTs = rows.reduce((n, m) => Math.max(n, Number(m.ts) || 0), lastTs)
          setPending((p) => p.filter((pm) => !rows.some((r) => String(r.id) === String(pm.id))))
        })
        .catch(() => {})
        .finally(() => { busy = false })
    }

    first()
    const t = setInterval(poll, 2000)
    return () => { cancelled = true; clearInterval(t); ctl.abort() }
  }, [currentId])

  // Rehnumai ki guftagu — har 5 second. Nayi baat aaye to chat ke sar par patti
  // aur ek toast; parh lene par patti chali jati hai.
  useEffect(() => {
    // Chat badli: pichhli chat ki guftagu foran hatao, warna ek lamha ghalat chat me dikhti.
    setCoach([]); setCoachUnread(0); setCoachMeta({ cid: null, reads: [], assigned: null, canOpen: [] }); coachSeenRef.current = 0
    setCoachTo(null)   // DM ka shakhs har chat me naye sire se chuna jaye
    if (!currentId) return undefined
    let dead = false
    const tick = () => {
      api.get(`/api/coach/${encodeURIComponent(currentId)}`)
        .then((d) => {
          if (dead) return
          const rows = d.messages || []
          setCoach(rows)
          setCoachUnread(d.unread || 0)
          setCoachMeta({ cid: currentId, reads: d.reads || [], assigned: d.assigned || null, canOpen: d.canOpen || [] })
          const newest = rows.length ? Number(rows[rows.length - 1].id) : 0
          // Pehli load par toast nahi — sirf us waqt jab sach me nayi baat aaye.
          if (coachSeenRef.current && newest > coachSeenRef.current && d.unread > 0 && !coachOpenRef.current) {
            const last = rows[rows.length - 1]
            toast(`Message from ${last.role === 'supervisor' ? 'supervisor' : last.userName} — please check`, 'info')
          }
          coachSeenRef.current = newest
        })
        .catch(() => {})
    }
    tick()
    const t = setInterval(tick, 5000)
    return () => { dead = true; clearInterval(t) }
  }, [currentId])   // eslint-disable-line react-hooks/exhaustive-deps

  const coachMarkRead = () => {
    if (!currentId) return
    if (coachMeta.cid !== currentId) return   // guftagu abhi pichhli chat ki hai
    const upTo = coach.length ? Number(coach[coach.length - 1].id) : 0
    if (!upTo) return
    setCoachUnread(0)
    markInternalSeen(currentId, upTo).catch(() => {})
  }

  // File ya tasveer — data URL bana kar rakh lete hain, Send par jati hai.
  // 8MB ki hadd server bhi lagata hai; yahan pehle rok dena behtar hai taake
  // bara upload bhej kar nakami ka intezar na karna pare.
  const onCoachFile = (e) => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    if (f.size > 8 * 1024 * 1024) { toast('File is larger than 8 MB', 'error'); return }
    const fr = new FileReader()
    fr.onload = () => setCoachFile({ data: String(fr.result), fileName: f.name, kind: 'file' })
    fr.onerror = () => toast('Could not read that file', 'error')
    fr.readAsDataURL(f)
  }

  // Nakami ki asli wajah. Pehle har surat par "permission refused" likha jata
  // tha, jo aksar ghalat tha aur shakhs ko ghalat jagah bhejta tha.
  const micWhy = (e) => {
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      return 'Recording needs a secure page. Open the CRM at https://lms.decoinkssuite.com instead of the IP:port address.'
    }
    if (!navigator.mediaDevices?.getUserMedia) return 'This browser will not allow recording on this page.'
    const n = e?.name
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'Microphone is blocked for this site. Allow it from the padlock icon in the address bar, then try again.'
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No microphone found on this device.'
    if (n === 'NotReadableError') return 'The microphone is busy in another app.'
    return `Could not start recording: ${e?.message || n || 'unknown error'}`
  }

  const coachStartRec = async () => {
    try {
      if (typeof window !== 'undefined' && !window.isSecureContext) throw new Error('insecure')
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const mr = new MediaRecorder(stream)
      const chunks = []
      mr.ondataavailable = (ev) => { if (ev.data.size) chunks.push(ev.data) }
      mr.onstop = () => {
        stream.getTracks().forEach((t) => t.stop())
        const blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' })
        const fr = new FileReader()
        fr.onload = () => setCoachFile({ data: String(fr.result), fileName: 'voice-note', kind: 'audio' })
        fr.readAsDataURL(blob)
      }
      mr.start()
      coachRecRef.current = mr
      setCoachRec(true)
    } catch (ex) {
      toast(micWhy(ex), 'error')
    }
  }
  const coachStopRec = () => { coachRecRef.current?.stop(); coachRecRef.current = null; setCoachRec(false) }

  const coachSend = async () => {
    const body = coachText.trim()
    if ((!body && !coachFile) || !currentId || coachBusy) return
    if (coachMode === 'dm' && !coachTo) { toast('Pick who the DM is for', 'error'); return }
    setCoachBusy(true)
    const cid = currentId
    try {
      const msg = await api.post(`/api/coach/${encodeURIComponent(cid)}`, {
        body,
        ...(coachFile ? { data: coachFile.data, fileName: coachFile.fileName } : {}),
        audience: coachMode,
        ...(coachMode === 'dm' ? { to: coachTo } : {}),
      })
      if (coachCidRef.current === cid) {   // beech me chat badal gayi to doosri guftagu me na jaye
        setCoach((prev) => (prev.some((x) => x.id === msg.id) ? prev : [...prev, msg]))
        coachSeenRef.current = Number(msg.id) || coachSeenRef.current
      }
      setCoachText('')
      setCoachFile(null)
    } catch (ex) {
      toast(ex.message || 'Could not send', 'error')
    } finally { setCoachBusy(false) }
  }

  // Upar scroll karne par purane messages. Prepend se scroll upar khisak jaata hai,
  // isliye pehle ki oonchai yaad rakh kar wahi jagah wapas set karte hain — warna
  // agent jahan padh raha tha wahan se uchhal jaata.
  const loadOlder = () => {
    const el = chatRef.current
    if (!currentId || olderBusy.current || !messages.length) return
    olderBusy.current = true
    const before = Math.min(...messages.map((m) => Number(m.ts) || Infinity))
    const wasHeight = el ? el.scrollHeight : 0
    const wasTop = el ? el.scrollTop : 0
    api.get(`/api/conversations/${encodeURIComponent(currentId)}/messages?before=${before}&limit=${PAGE}`)
      .then((rows) => {
        setMoreOlder(rows.length >= PAGE)
        if (!rows.length) return
        setMessages((prev) => {
          const seen = new Map(prev.map((m) => [String(m.id), m]))
          for (const r of rows) if (!seen.has(String(r.id))) seen.set(String(r.id), r)
          return [...seen.values()].sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0))
        })
        requestAnimationFrame(() => {
          if (el) el.scrollTop = el.scrollHeight - wasHeight + wasTop
        })
      })
      .catch(() => {})
      .finally(() => { olderBusy.current = false })
  }

  // Search + view filter (all / unassigned / mentions / bookmarks)
  // Deep-link (Leads se ?q=<naam>): search me customer ka naam pre-fill -> sirf wahi load
  // hota hai (poora inbox nahi). Naam clear karte hi saari chats load ho jaati hain.
  const [search, setSearch] = useState(() => new URLSearchParams(window.location.search).get('q') || '')
  // Search runs server-side over ALL conversations (debounced 300ms). The 5s poller reads searchRef.
  useEffect(() => {
    searchRef.current = search
    setRenderCount(80)
    if (firstSearchRun.current) { firstSearchRun.current = false; return }
    if (!search.trim() && fullListRef.current && prevQueryRef.current !== '') {
      const rows = fullListRef.current
      prevQueryRef.current = ''
      // Unread ki pichhli ginti bhi isi list ki — warna search wali chhoti list se milane par
      // har doosri chat "naya message" lagti aur awaaz bajti.
      prevUnreadRef.current = new Map(rows.map((c) => [c.id, Number(c.unread) || 0]))
      setConversationsRaw(rows)
      setConvTotal(rows.length)
    }
    const t = setTimeout(() => fetchConvsRef.current?.(), search.trim() ? 300 : 0)
    return () => clearTimeout(t)
  }, [search])
  const [view, setView] = useState(() => searchParams.get('view') || 'all')   // ?view= se deep-link (dusre pages ke sidebar se)
  // List ke upar wali chip — ek waqt me ek hi, dobara dabane se hat jati hai.
  const [quick, setQuick] = useState(null)
  // CRM 360 (?view=converted) kisi bhi page ke sidebar se aaye to view turant switch ho —
  // same-route query change pe bhi (React Router remount nahi karta). Param consume kar do.
  // Sidebar ke channel (?channel=Facebook; khali = All Channels) bhi isi tarah — Inbox ka channel filter.
  useEffect(() => {
    const v = searchParams.get('view'), hasCh = searchParams.has('channel')
    if (!v && !hasCh) return
    if (v) setView(v)
    if (hasCh) { const ch = searchParams.get('channel') || ''; setFilters((f) => ({ ...f, channel: ch })) }
    const sp = new URLSearchParams(searchParams); sp.delete('view'); sp.delete('channel'); setSearchParams(sp, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])
  const [sortDir, setSortDir] = useState('latest') // 'latest' | 'oldest' | 'waiting' | 'priority' | 'name'
  // range = mockup ka "Date Range" (Last 7 days ...). Wo from/to khud bhar deta hai, isliye
  // neeche wali date filter ka saara hisaab wahi rehta hai; haath se tareekh badli to "Custom".
  const emptyFilters = { channel: '', agent: '', status: '', tag: '', from: '', to: '', fromTime: '', toTime: '', dateBasis: 'activity',
    range: '', stage: '', temp: '', prio: '', waiting: false }
  const [filters, setFilters] = useState(emptyFilters)
  const setFilter = (k, v) => setFilters((f) => {
    const n = { ...f, [k]: v }
    if (['from', 'to', 'fromTime', 'toTime'].includes(k)) n.range = n.from || n.to ? 'custom' : ''
    return n
  })
  const setRange = (r) => setFilters((f) => {
    if (!r) return { ...f, range: '', from: '', to: '', fromTime: '', toTime: '' }
    if (r === 'custom') return { ...f, range: 'custom' }
    const back = { today: 0, '7d': 6, '30d': 29, '90d': 89 }[r] ?? 0
    const d0 = new Date(); d0.setDate(d0.getDate() - back)
    return { ...f, range: r, from: ymdLocal(d0), to: '', fromTime: '', toTime: '' }
  })
  const clearFilters = () => setFilters(emptyFilters)

  // Sab parh liya. Server wahi pehra lagata hai jo list par hai (assignment +
  // cold), is liye yahan se kisi aur ki chat nahi chhui ja sakti. Apne paas
  // foran sifar kar dete hain taake ginti atki hui na lage.
  const markAllRead = async () => {
    try {
      const r = await api.post('/api/conversations/read-all', {})
      setConversationsRaw((cs) => cs.map((c) => (Number(c.unread) || 0) > 0 ? { ...c, unread: 0 } : c))
      toast(r?.cleared ? `${r.cleared} conversation${r.cleared === 1 ? '' : 's'} marked read` : 'Nothing to mark', 'success')
    } catch (ex) { toast(ex.message || 'Could not mark all read', 'error') }
  }
  const activeFilterCount = ['channel', 'agent', 'status', 'tag', 'from', 'to', 'stage', 'temp', 'prio', 'waiting'].filter((k) => filters[k]).length

  // Customer flags/tags — definitions shared with the Customers page (/api/flags),
  // yahan inbox mein conversation par lagte hain (conv.tags = [flagId,...]).
  const [flags, setFlags] = useState([])
  const [manageFlagsOpen, setManageFlagsOpen] = useState(false)
  const loadFlags = () => api.get('/api/flags').then(setFlags).catch(() => setFlags([]))
  useEffect(() => { loadFlags() }, [])
  const openInMessenger = async () => {
    if (!currentConv) return
    const w = window.open('', '_blank')                 // pehle blank tab (popup-blocker se bachne ke liye)
    try {
      const r = await api.get(`/api/meta/messenger-link/${encodeURIComponent(currentConv.id)}`)
      if (w) w.location.href = r?.url || 'https://business.facebook.com/latest/inbox/all'
    } catch { if (w) w.location.href = 'https://business.facebook.com/latest/inbox/all' }
  }
  const setConvTags = (id, next) => patchConv(id, { tags: next })   // optimistic UI + API save dono patchConv mein

  // Sabse HAAL ka customer (incoming) message — array order nahi, time (created_at) se.
  // Recent customer (incoming) messages — oldest→newest. Translation tab N pick karega.
  const incomingList = useMemo(() => {
    const ins = messages.filter((m) => (m.dir === 'in' || m.direction === 'in') && (m.text || m.body))
    ins.sort((a, b) => (Date.parse(a.created_at) || 0) - (Date.parse(b.created_at) || 0))
    return ins.map((m) => m.text || m.body || '').filter(Boolean)
  }, [messages])
  const lastIncomingText = incomingList[incomingList.length - 1] || ''

  const myName = currentUser()?.name
  const myId = String(currentUser()?.id || '')

  // id → naam. Assignment ids me hoti hai, magar chhanni ka dropdown naam
  // dikhata hai, is liye tarjuma chahiye.
  const [agentsById, setAgentsById] = useState({})
  useEffect(() => {
    api.get('/api/users')
      .then((us) => setAgentsById(Object.fromEntries((us || []).map((u) => [String(u.id), u.name]).filter(([, n]) => n))))
      .catch(() => {})
  }, [])

  // Asli assignment ids me hai; `assigned_to` purana text khana hai jo sirf 5
  // chats par bacha hai. Is liye ids pehle, aur naam tabhi jab ids khali hon.
  const assignedIds = (c) => (Array.isArray(c.assigned_user_ids) ? c.assigned_user_ids : []).map(String)
  const assigneeNames = (c) => {
    const names = assignedIds(c).map((i) => agentsById[i]).filter(Boolean)
    if (names.length) return names
    return c.assigned_to ? [c.assigned_to] : []
  }
  const isMine = (c) => {
    const ids = assignedIds(c)
    if (ids.length) return ids.includes(myId)
    return !!c.assigned_to && c.assigned_to === myName
  }
  const isUnassigned = (c) => !assignedIds(c).length && !c.assigned_to
  const bookmarkCount = conversations.filter((c) => c.bookmarked).length
  // Converted customers CRM 360 me jaate hain (Inbox se hate). Badge = kitne converted
  // customers ne naya (unread) message bheja — chat kholte hi (read) badge kam ho jaata hai.
  const isConverted = (c) => Array.isArray(c.tags) && c.tags.includes('converted')
  const crm360Count = conversations.filter((c) => isConverted(c) && (c.unread || 0) > 0).length
  // Inbox badge = kitne (non-converted) chats me naye/unread message hain jo abhi open nahi kiye.
  const inboxUnread = conversations.filter((c) => !isConverted(c) && (c.unread || 0) > 0).length
  const channelUnread = {}
  for (const c of conversations) if (!isConverted(c) && (c.unread || 0) > 0 && c.channel) channelUnread[c.channel] = (channelUnread[c.channel] || 0) + 1

  // Filter option lists, derived from the (backend-loaded) conversations
  const channelOptions = [...new Set(conversations.map((c) => c.channel).filter(Boolean))].sort()
  const agentOptions = [...new Set(conversations.flatMap(assigneeNames))].sort()
  const statusOptions = [...new Set(conversations.map((c) => c.status).filter(Boolean))].sort()

  // Chip ki shart alag rakhi hai taake ginti nikalte waqt sirf yahi hataye ja sake.
  const quickPass = (c, q) => {
    if (!q) return true
    if (q === 'unread') return (Number(c.unread) || 0) > 0
    if (q === 'reply') return (Number(c.lastInTs) || 0) > (Number(c.lastOutTs) || 0)
    if (q === 'mine') return isMine(c)
    if (q === 'unassigned') return isUnassigned(c)
    if (q === 'cold') return Array.isArray(c.tags) && c.tags.includes('cold-lead')
    return true
  }

  const passesFilters = (c, skip) => {
    // Converted customers SIRF CRM 360 view me; baaki har view (Inbox/Mentions/Unassigned/…) se hidden.
    if (view === 'converted') { if (!isConverted(c)) return false } else if (isConverted(c)) return false
    if (view === 'unassigned' && !isUnassigned(c)) return false
    if (view === 'bookmarks' && !c.bookmarked) return false
    if (view === 'mentions' && !(c.listPreview || '').includes('@')) return false
    if (skip !== 'channel' && filters.channel && c.channel !== filters.channel) return false
    if (filters.agent && !assigneeNames(c).includes(filters.agent)) return false
    if (filters.status && c.status !== filters.status) return false
    if (skip !== 'tag' && filters.tag && !(Array.isArray(c.tags) && c.tags.includes(filters.tag))) return false
    // Customer Panel wali chhanniyan — wahi hisaab jo row ki chips par hai.
    if (skip !== 'stage' && filters.stage && c.p_stage !== filters.stage) return false
    if (skip !== 'temp' && filters.temp && (c.p_temp || 'none') !== filters.temp) return false
    if ((filters.prio && skip !== 'prio') || (filters.waiting && skip !== 'waiting')) {
      const s = convSignals(c, nowTick)
      if (skip !== 'prio' && filters.prio && s.prio !== filters.prio) return false
      if (skip !== 'waiting' && filters.waiting && s.wait == null) return false
    }
    // Date filter kis time pe lage. Date input "YYYY-MM-DD" ko LOCAL din ke hisaab se lo.
    // 'out' = HUM aakhri bole (customer ne jawab nahi diya) — awaiting customer.
    // 'in'  = CUSTOMER aakhri bola (humein reply karna hai) — needs reply.
    // 'activity' = koi bhi message (last activity).
    const outTs = Number(c.lastOutTs) || 0, inTs = Number(c.lastInTs) || 0
    const fromB = filters.from ? dayStartLocal(filters.from, filters.fromTime) : null   // date + optional time
    const toB = filters.to ? dayEndLocal(filters.to, filters.toTime) : null
    if (filters.dateBasis === 'out') {
      if (!outTs || outTs < inTs) return false                                  // hum aakhri nahi bole -> skip
      if (fromB && outTs < fromB) return false
      if (toB && outTs > toB) return false
    } else if (filters.dateBasis === 'in') {
      if (!inTs || inTs <= outTs) return false                                  // customer aakhri nahi bola -> skip
      if (fromB && inTs < fromB) return false
      if (toB && inTs > toB) return false
    } else if (filters.dateBasis === 'created') {
      // 'created' = chat kab shuru hui / customer pehli baar kab aaya (pehla message ka time).
      const fTs = Number(c.firstTs) || (c.created_at ? Date.parse(c.created_at) : 0) || 0
      if (!fTs) return false
      if (fromB && fTs < fromB) return false
      if (toB && fTs > toB) return false
    } else {
      const bTs = convTs(c)
      if (fromB && bTs < fromB) return false
      if (toB && bTs > toB) return false
    }
    if (search) {
      const q = search.toLowerCase()
      const hay = `${c.name || ''} ${c.company || ''} ${c.phone || ''} ${c.listPreview || ''}`.toLowerCase()
      if (!hay.includes(q) && !c.searchHit) return false
    }
    return true
  }

  const preQuick = conversations.filter((c) => passesFilters(c))
  const sq = search.trim().toLowerCase()
  const byName = (c) => `${c.name || ''} ${c.company || ''} ${c.phone || ''} ${c.listPreview || ''}`.toLowerCase().includes(sq)
  const msgOnly = (c) => (sq && c.searchHit && !byName(c) ? 1 : 0)
  const sigOf = new Map()
  const sg = (c) => { let s = sigOf.get(c.id); if (!s) { s = convSignals(c, nowTick); sigOf.set(c.id, s) } return s }
  const sortCmp = (a, b) => {
    if (sortDir === 'oldest') return convTs(a) - convTs(b)
    if (sortDir === 'name') return String(a.name || '').localeCompare(String(b.name || ''))
    if (sortDir === 'waiting') return (sg(b).wait ?? -1) - (sg(a).wait ?? -1) || convTs(b) - convTs(a)
    if (sortDir === 'priority') return (PRIO_RANK[sg(b).prio] || 0) - (PRIO_RANK[sg(a).prio] || 0) || (sg(b).wait ?? -1) - (sg(a).wait ?? -1) || convTs(b) - convTs(a)
    return convTs(b) - convTs(a)
  }
  const visibleConvs = preQuick.filter((c) => quickPass(c, quick))
    .sort((a, b) => (msgOnly(a) - msgOnly(b))
      || (msgOnly(a) ? (b.searchHit.ts - a.searchHit.ts) : sortCmp(a, b)))
  // Har dropdown me "Mockup (34)" — us dropdown ke ilawa baaki sab chhanni lagi hui.
  // Sirf tab ginti jab Filters khula ho ya upar wali patti dikh rahi ho (ye sasta hai: ~5k rows).
  const facet = (skip, keyOf) => {
    const m = {}
    for (const c of conversations) {
      if (!passesFilters(c, skip) || !quickPass(c, quick)) continue
      for (const k of [].concat(keyOf(c))) if (k != null) m[k] = (m[k] || 0) + 1
    }
    return m
  }
  const facets = {
    channel: facet('channel', (c) => c.channel || null),
    tag: facet('tag', (c) => (Array.isArray(c.tags) ? c.tags : [])),
    ...(showFilterForm ? {
      stage: facet('stage', (c) => c.p_stage || null),
      temp: facet('temp', (c) => c.p_temp || 'none'),
      prio: facet('prio', (c) => sg(c).prio),
      waiting: Object.values(facet('waiting', (c) => (sg(c).wait != null ? 'y' : null))).reduce((a, b) => a + b, 0),
    } : {}),
  }
  const withN = (n) => (n ? ` (${n})` : ' (0)')
  // Har chip ki ginti — chip ke ALAWA baaki sab chhanti lagi hui.
  const quickCounts = {
    unread: preQuick.filter((c) => quickPass(c, 'unread')).length,
    reply: preQuick.filter((c) => quickPass(c, 'reply')).length,
    mine: preQuick.filter((c) => quickPass(c, 'mine')).length,
    unassigned: preQuick.filter((c) => quickPass(c, 'unassigned')).length,
    cold: preQuick.filter((c) => quickPass(c, 'cold')).length,
  }
  // Qatar me Cold tabhi, jab dekhne ki ijazat ho.
  const quickChips = coldViewer ? [...QUICK_CHIPS, COLD_CHIP] : QUICK_CHIPS

  // Optimistic conversation patch + persist
  const patchConv = (id, patch) => {
    setConversationsRaw((cs) => cs.map((c) => c.id === id ? { ...c, ...patch } : c))
    api.patch(`/api/conversations/${encodeURIComponent(id)}`, patch).catch(() => {})
  }
  // Chat se pichhli screen pe wapas — agar Leads/kisi page se aaye to wahin, warna list par.
  // Phone ka ‹ button: conversation list par wapas. (Pehle ye navigate(-1) karta tha jo browser
  // ko app se hi bahar le jaata tha — list phir kabhi nahi dikhti thi.) Desktop par purana
  // behaviour waisa hi hai, kyunki wahan list aur chat saath saath dikhte hain.
  const goBack = () => {
    if (isPhone()) { setCurrentId(null); return }
    if (window.history.length > 1) navigate(-1); else setCurrentId(null)
  }
  const toggleBookmark = () => currentConv && patchConv(currentConv.id, { bookmarked: !currentConv.bookmarked })
  const assignToMe = () => currentConv && patchConv(currentConv.id, { assigned_to: myName })

  // Composer
  const [mode, setMode] = useState('reply')
  const [draft, setDraft] = useState('')
  // Kaun kis chat me jawab likh raha hai (owner, 30 Nov 2026): do-teen agent ek hi chat par
  // ek saath jawab na de dein. Sirf hamare agents ko dikhta hai — customer ko kabhi nahi.
  const [typers, setTypers] = useState({})          // cid -> { uid: { name, until } }
  const typingRef = useRef({ cid: null, lastPing: 0, stopTimer: null })
  // ✓ Fix: AI sirf click par spelling/grammar theek karta hai; Undo se wapas (owner, 30 Nov 2026).
  const [fixBusy, setFixBusy] = useState(false)
  const [fixUndo, setFixUndo] = useState(null)        // { before, after }
  const [fixNote, setFixNote] = useState('')
  const fixDraft = async () => {
    const before = draft
    if (!before.trim() || fixBusy) return
    setFixBusy(true); setFixNote('')
    try {
      const r = await api.post('/api/ai/proofread', { text: before })
      if (r?.changed && r.text) {
        // Agent ne is dauran aur likh diya ho to uski likhai par kuch nahi likhte.
        if (draftTextRef.current === before) { setDraft(r.text); setFixUndo({ before, after: r.text }) }
        else setFixNote('You kept typing — press Fix again')
      } else {
        setFixNote(r?.guarded ? 'Not changed: the fix touched a number or price' : 'Looks good — nothing to fix')
      }
    } catch (e) {
      setFixNote(e?.message ? `Fix failed: ${e.message}`.slice(0, 120) : 'Fix failed')
    } finally {
      setFixBusy(false)
    }
  }
  useEffect(() => { if (!fixNote) return; const t = setTimeout(() => setFixNote(''), 4000); return () => clearTimeout(t) }, [fixNote])
  useEffect(() => { setFixUndo(null); setFixNote('') }, [currentId])
  const [replyTo, setReplyTo] = useState(null)          // jis message ka reply likha ja raha hai
  const [reactPickerFor, setReactPickerFor] = useState(null)  // kis message par emoji-picker khula hai
  // Touch screen par message ke tools kis message par khule hain. Computer par ye hover
  // se dikhte hain; phone par hover nahi hota, isliye message par tap se (WhatsApp jaisa).
  const [toolsFor, setToolsFor] = useState(null)
  const onBubbleTap = (e, m) => {
    if (!(isPhone() || window.matchMedia('(hover: none)').matches)) return
    // Link, tasveer, button ya khud tools par tap apna kaam kare — tools na khole/band kare.
    if (e.target.closest?.('a, button, img, video, audio, input, textarea, .react-pop')) return
    setToolsFor((cur) => (cur === m.id ? null : m.id))
  }
  useEffect(() => { setToolsFor(null) }, [currentId])
  const chatRef = useRef(null)
  // Lambi message par textarea khud badhta hai (max ~6 lines); send/clear par wapas chhota.
  const draftRef = useRef(null)
  useEffect(() => {
    const el = draftRef.current
    if (!el) return
    el.style.height = 'auto'
    if (draft) el.style.height = Math.min(el.scrollHeight, 160) + 'px'
  }, [draft])
  // Neeche tabhi le jao jab agent pehle se neeche ho (ya chat abhi khuli ho).
  // Warna purane messages padhte waqt naya message aate hi neeche phenk deta tha.
  const stickBottom = useRef(true)
  const chatBoxH = useRef(0)   // chat dibbe ki pichhli oonchai — resize ko scroll samajhne se bachane ke liye
  useEffect(() => {
    const el = chatRef.current
    if (el && stickBottom.current) el.scrollTop = el.scrollHeight
  }, [messages.length, pending.length, currentId])
  useEffect(() => { stickBottom.current = true }, [currentId])
  // Search ke nateeje se chat khuli to seedha us message par (WhatsApp jaisa). Message abhi
  // khule hue hisse me na ho to usse le kar ab tak ke sab le aao, phir beech me la kar chamkao.
  const [jump, setJump] = useState(null)      // { id, msgId, ts }
  const [hlMsg, setHlMsg] = useState(null)
  const jumpBusy = useRef(null)
  useEffect(() => {
    if (!jump || jump.id !== currentId || msgsLoading) return
    stickBottom.current = false
    const found = messages.some((m) => String(m.id) === String(jump.msgId))
    if (!found) {
      if (jumpBusy.current === jump.msgId) { setJump(null); return }   // laaye phir bhi nahi mila
      jumpBusy.current = jump.msgId
      const before = messages.length ? Math.min(...messages.map((m) => Number(m.ts) || Infinity)) : Date.now() + 1
      api.get(`/api/conversations/${encodeURIComponent(currentId)}/messages?before=${before}&from=${jump.ts}`)
        .then((rows) => {
          setMoreOlder(true)
          setMessages((prev) => {
            const seen = new Map(prev.map((m) => [String(m.id), m]))
            for (const r of rows) if (!seen.has(String(r.id))) seen.set(String(r.id), r)
            return [...seen.values()].sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0))
          })
          if (!rows.some((r) => String(r.id) === String(jump.msgId))) setJump(null)
        })
        .catch(() => setJump(null))
      return
    }
    const id = jump.msgId
    jumpBusy.current = null
    setJump(null)
    requestAnimationFrame(() => {
      document.getElementById(`m-${id}`)?.scrollIntoView({ block: 'center' })
      setHlMsg(String(id))
      setTimeout(() => setHlMsg((h) => (h === String(id) ? null : h)), 2600)
    })
  }, [jump, messages, currentId, msgsLoading]) // eslint-disable-line react-hooks/exhaustive-deps
  // ── Chat ke andar search (WhatsApp jaisa) ──────────────────────────────────────
  // Server us customer ke saare messages me dhoondta hai; ↑ purana, ↓ naya. Jo nateeja
  // chuna wo chat me khul kar ghera rehta hai jab tak search khula hai.
  const [chatFind, setChatFind] = useState({ open: false, q: '', hits: [], idx: 0, loading: false })
  const chatFindQ = chatFind.open && chatFind.q.trim().length >= 2 ? chatFind.q.trim() : ''
  const findHl = chatFind.open && chatFind.hits[chatFind.idx] ? String(chatFind.hits[chatFind.idx].id) : null
  const chatFindInput = useRef(null)
  const chatFindSeq = useRef(0)
  useEffect(() => { setChatFind({ open: false, q: '', hits: [], idx: 0, loading: false }) }, [currentId])
  useEffect(() => {
    if (!chatFind.open || !currentId) return
    const q = chatFind.q.trim()
    if (q.length < 2) { setChatFind((f) => ({ ...f, hits: [], idx: 0, loading: false })); return }
    const seq = ++chatFindSeq.current
    setChatFind((f) => ({ ...f, loading: true }))
    const t = setTimeout(() => {
      api.get(`/api/conversations/${encodeURIComponent(currentId)}/messages/search?q=${encodeURIComponent(q)}`)
        .then((r) => {
          if (seq !== chatFindSeq.current) return
          const hits = Array.isArray(r?.hits) ? r.hits : []
          setChatFind((f) => ({ ...f, hits, idx: 0, loading: false }))
          if (hits[0]) setJump({ id: currentId, msgId: hits[0].id, ts: hits[0].ts })
        })
        .catch(() => { if (seq === chatFindSeq.current) setChatFind((f) => ({ ...f, hits: [], loading: false })) })
    }, 300)
    return () => clearTimeout(t)
  }, [chatFind.q, chatFind.open, currentId]) // eslint-disable-line react-hooks/exhaustive-deps
  const chatFindGo = (step) => setChatFind((f) => {
    if (!f.hits.length) return f
    const idx = Math.min(f.hits.length - 1, Math.max(0, f.idx + step))
    if (idx !== f.idx) { const h = f.hits[idx]; setJump({ id: currentId, msgId: h.id, ts: h.ts }) }
    return { ...f, idx }
  })
  // Computer par search header me hai (5 Dec 2026); phone par wahi purani patti tabs ke neeche.
  const hdrFindInput = useRef(null)
  const [hdrWide, setHdrWide] = useState(true)
  const hdrRO = useRef(null)
  const hdrBox = useCallback((el) => {
    hdrRO.current?.disconnect(); hdrRO.current = null
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([e]) => setHdrWide(e.contentRect.width >= 860))
    ro.observe(el); hdrRO.current = ro
  }, [])
  const openChatFind = () => { setMidTab('conversation'); setChatFind((f) => ({ ...f, open: true })); setTimeout(() => ((window.matchMedia?.('(min-width: 1024px)').matches ? hdrFindInput : chatFindInput).current?.focus()), 30) }
  const closeChatFind = () => setChatFind({ open: false, q: '', hits: [], idx: 0, loading: false })
  // Header ki doosri line: product + jagah Lead Details se (wahi /api/leads/panel jo Lead panel parhta hai).
  // Sirf wahi dikhta hai jo bhara hua ho — koi andaza nahi.
  const [hdrInfo, setHdrInfo] = useState({ cid: null, product: '', city: '', state: '' })
  useEffect(() => {
    if (!currentId) return
    let off = false
    api.get(`/api/leads/panel/${encodeURIComponent(currentId)}`).then((b) => {
      if (off) return
      const sa = b?.customer?.shipping_address || {}
      setHdrInfo({
        cid: currentId,
        product: b?.ai?.primary_product || b?.product?.product_type || '',
        city: b?.shipping?.shipping_city || sa.city || '',
        state: b?.shipping?.shipping_state || sa.state || '',
      })
    }).catch(() => {})
    return () => { off = true }
  }, [currentId])

  // Likhne ke dibbe ke saath wale button (Send, Reply/Note, Attach…) dabane par focus
  // dibbe se na hate — phone par focus hat-te hi keyboard band ho jata tha aur send ke
  // baad dobara khulta, har message par screen uchhalti thi. WhatsApp jaisa: keyboard khula rahe.
  const keepComposerFocus = (e) => { if (document.activeElement === draftRef.current) e.preventDefault() }

  // ── AI suggested reply — ek hi jagah fetch, dono jagah use: (1) AI Supervisor → Responses tab,
  // (2) composer ke upar Meta-jaisa "click to fill" bar. Ek call = double LLM cost se bacha.
  const [aiReply, setAiReply] = useState({ text: '', info: null, loading: false })  // { text, info(pending/…), loading }
  const [aiSuggestOff, setAiSuggestOff] = useState(false)   // composer bar user ne dismiss kiya (is suggestion ke liye)
  // Suggestion chat ke raste me nahi aani chahiye.
  //
  // Ye call AI ki hai aur 40 second tak le sakti hai, aur browser ek site ke liye
  // sirf 6 connection deta hai. Pehle har chat kholne aur HAR naye message par ek
  // nayi call chalti thi — agent ka apna bheja message bhi ginta tha — to chand
  // chat khol lene par woh 6 jagah bhar jati thin aur baqi sab (messages ka aana,
  // list ka refresh, tasveerein) uske peeche atak jata tha. Yehi 'flow aage nahi
  // barhta' tha.
  //
  // Ab: purani call chhod di jati hai jab nayi shuru ho, aur jo jawab us chat ka
  // ho jise agent chhod chuka hai wo phenk diya jata hai.
  const aiAbort = useRef(null)
  const currentIdRef = useRef(currentId)
  useEffect(() => { currentIdRef.current = currentId }, [currentId])
  const genAiReply = (force = false) => {
    const cid = currentId
    aiAbort.current?.abort()          // ek waqt me ek hi koshish
    if (!cid) { setAiReply({ text: '', info: null, loading: false }); return }
    const ctl = new AbortController()
    aiAbort.current = ctl
    setAiReply((s) => ({ ...s, loading: true }))
    api.post(`/api/ai/recommend-reply/${encodeURIComponent(cid)}`, { force }, { signal: ctl.signal })
      .then((r) => {
        if (currentIdRef.current !== cid) return    // agent aage ja chuka — ye jawab ab kisi kaam ka nahi
        setAiReply({ text: typeof r.reply === 'string' ? r.reply : '', info: r, loading: false }); setAiSuggestOff(false)
      })
      .catch((e) => { if (e?.name !== 'AbortError' && currentIdRef.current === cid) setAiReply((s) => ({ ...s, loading: false })) })
  }

  // Sirf tab jab CUSTOMER ne kuch kaha ho. Agent ka apna bheja message pehle bhi
  // ek nayi 40-second call chala deta tha, jis ka koi faida nahi tha.
  const lastInKey = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) if (messages[i].dir === 'in') return String(messages[i].id || messages[i].ts || i)
    return ''
  }, [messages])
  useEffect(() => {
    setAiReply({ text: '', info: null, loading: false }); setAiSuggestOff(false)
    // Pehle chat, phir suggestion — is tarteeb se.
    //
    // Dono ek saath chalte the, aur AI wali call ek connection leh kar minute bhar
    // baithi rehti thi, to messages uske saath rassa-kashi me atak jate the. Agent
    // ko chat khulne se pehle hi 'Generating…' dikh jata tha — kaam ki cheez baad
    // me aati thi, jo nahi chahiye thi wo pehle.
    if (!messages.length) return              // chat abhi aayi hi nahi — ruk jao

    // Aur thora theher kar. Agent jab list me se guzarta hai to har chat par ek
    // call chala dena fazool hai; jis par wo ruke, sirf usi ka suggestion bane.
    // 24 Nov 2026 (owner): khud-ba-khud AI suggestion BAND — har chat kholne / naye message par
    // GPT call sab se zyada credits kha rahi thi. Ab sirf "✨ AI · Suggest a reply" dabane par.
    return undefined
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, lastInKey])
  // Chat chhodte waqt chalti hui koshish bhi chhod do — warna wo connection roke rehti hai.
  useEffect(() => () => aiAbort.current?.abort(), [])

  // Chat switch par un-sent text aur reply-quote bhi badalne chahiye. Pehle dono global
  // the: A ke liye likha draft B ke box me reh jata tha, aur A ke message ka reply-quote
  // B ko bheja ja sakta tha. Draft ab per-chat yaad rehta hai (khoyega nahi).
  const draftTextRef = useRef('')
  const draftsByConv = useRef({})
  const prevConvRef = useRef(null)
  useEffect(() => { draftTextRef.current = draft }, [draft])
  useEffect(() => {
    const prev = prevConvRef.current
    if (prev && prev !== currentId) draftsByConv.current[prev] = draftTextRef.current
    prevConvRef.current = currentId
    setDraft(currentId ? (draftsByConv.current[currentId] || '') : '')
    setReplyTo(null)
  }, [currentId])

  // ── Agent typing (agent-to-agent only) ──
  // Likhte waqt har ~2.5s ek 'typing' ping; 3s ruk jao, bhej do, chat badlo ya khali karo to 'stopped'.
  const stopTyping = () => {
    const t = typingRef.current
    clearTimeout(t.stopTimer)
    const cid = t.cid
    t.cid = null; t.lastPing = 0
    if (cid) api.post(`/api/conversations/${encodeURIComponent(cid)}/typing`, { state: 'stopped' }).catch(() => {})
  }
  const pingTyping = (cid) => {
    if (!cid) return
    const t = typingRef.current
    const now = Date.now()
    if (t.cid && t.cid !== cid) stopTyping()
    if (t.cid !== cid || now - t.lastPing > 2500) {
      t.cid = cid; t.lastPing = now
      api.post(`/api/conversations/${encodeURIComponent(cid)}/typing`, { state: 'typing' }).catch(() => {})
    }
    clearTimeout(t.stopTimer)
    t.stopTimer = setTimeout(stopTyping, 3000)
  }
  useEffect(() => () => stopTyping(), [currentId]) // eslint-disable-line react-hooks/exhaustive-deps
  // Doosre agents ka typing — server ki live stream (/api/stream) ka sirf 'typing' event suno.
  useEffect(() => {
    const token = getToken()
    if (!token || typeof EventSource === 'undefined') return
    const es = new EventSource(`/api/stream?token=${encodeURIComponent(token)}`)
    const me = String(currentUser()?.id ?? '')
    es.onmessage = (e) => {
      let evt
      try { evt = JSON.parse(e.data) } catch { return }
      if (evt?.type !== 'typing' || !evt.conversationId || String(evt.userId) === me) return
      setTypers((prev) => {
        const cid = String(evt.conversationId), uid = String(evt.userId)
        const row = { ...(prev[cid] || {}) }
        if (evt.state === 'typing') row[uid] = { name: evt.name || 'Someone', until: Date.now() + 6000 }
        else delete row[uid]
        const next = { ...prev }
        if (Object.keys(row).length) next[cid] = row; else delete next[cid]
        return next
      })
    }
    return () => es.close()
  }, [])
  // 'stopped' kho jaye (tab band, net gaya) to bhi 6s baad khud hat jaye.
  useEffect(() => {
    const iv = setInterval(() => {
      setTypers((prev) => {
        const now = Date.now(); let changed = false; const next = {}
        for (const [cid, row] of Object.entries(prev)) {
          const keep = Object.fromEntries(Object.entries(row).filter(([, v]) => v.until > now))
          if (Object.keys(keep).length !== Object.keys(row).length) changed = true
          if (Object.keys(keep).length) next[cid] = keep
        }
        return changed ? next : prev
      })
    }, 1500)
    return () => clearInterval(iv)
  }, [])
  const typingNames = (cid) => {
    const names = [...new Set(Object.values(typers[String(cid)] || {}).map((v) => String(v.name || 'Someone').split(/\s+/)[0]))]
    if (!names.length) return ''
    return names.length === 1 ? `${names[0]} is` : `${names.slice(0, -1).join(', ')} and ${names.at(-1)} are`
  }
  const typingLine = (cid) => {
    const who = typingNames(cid)
    return who ? <p className="truncate text-xs font-semibold italic text-emerald-600" title={`${who} typing a reply`}>✎ {who} typing…</p> : null
  }
  // Meta-jaisa: suggestion par click → text compose box me aa jata hai, wahan edit karke Send
  const fillFromAi = () => {
    if (!aiReply.text) return
    setMode('reply')
    setDraft(aiReply.text)
    requestAnimationFrame(() => { const el = draftRef.current; if (el) { el.focus(); try { el.setSelectionRange(el.value.length, el.value.length) } catch {} } })
  }

  const sendMessage = async (text, kind = mode) => {
    stopTyping()
    if (!text.trim() || !currentId) return
    const time = nowTime()

    // Note alag rasta — wahi purana (chat bubble nahi banta)
    if (kind === 'note') {
      setMessages((m) => [...m, { id: `tmp-${Date.now()}`, dir: 'note', text: text.trim(), time, agent: currentUser()?.name }])
      setDraft('')
      try { await api.post(`/api/conversations/${encodeURIComponent(currentId)}/messages`, { dir: 'note', text: text.trim(), time }); toast('Note saved', 'success') }
      catch (ex) { toast(`Save failed: ${ex.message}`, 'error') }
      api.get(`/api/conversations/${encodeURIComponent(currentId)}/messages`).then(setMessages).catch(() => {})
      return
    }

    // Reply — optimistic bubble jo TURANT dikhe. UNIQUE clientId server ko jata hai aur wahi
    // message ki id banti hai — app pending ko server copy se USI id se jodta hai (duplicate
    // kabhi nahi, chahe naam/text kuch bhi ho). clientTs = order ke liye (upload der lage to bhi).
    const clientTs = Date.now()
    const clientId = `cid-${clientTs}-${Math.random().toString(36).slice(2, 8)}`
    const pid = clientId
    // Reply snapshot (agar reply mode me kisi message ka reply hai) — CRM me quoted dikhega.
    const rt = (kind === 'reply' && replyTo) ? {
      id: replyTo.id,
      text: replyTo.text || '',
      name: replyTo.dir === 'in' ? (currentConv?.name || 'Customer') : (replyTo.agent || 'You'),
      hasImage: !!replyTo.hasImage,
    } : null
    setPending((p) => [...p, { id: pid, dir: 'out', text: text.trim(), time, agent: currentUser()?.name, _status: 'sending', ts: clientTs, created_at: new Date(clientTs).toISOString(), reply_to: rt || undefined }])
    setDraft(''); setReplyTo(null)

    const mark = (status, error) => setPending((p) => p.map((x) => x.id === pid ? { ...x, _status: status, _error: error } : x))
    const isMeta = currentId.startsWith('fb:') || currentId.startsWith('ig:') || currentId.startsWith('wa:') || currentConv?.source === 'meta'
    try {
      if (currentId.startsWith('mc:')) {
        await api.post('/api/manychat/send', { subscriberId: currentId.slice(3), text: text.trim() })
      } else if (isMeta) {
        await api.post('/api/meta/send', { conversationId: currentId, text: text.trim(), clientTs, clientId, replyTo: rt })   // backend Chatwoot/Meta route karta hai
      } else {
        await api.post(`/api/conversations/${encodeURIComponent(currentId)}/messages`, { dir: 'out', text: text.trim(), time })
      }
      mark('sent')   // koi toast/label nahi — bubble mein hi tick
    } catch (ex) {
      mark('failed', ex.message)   // sirf fail hone par bubble ke neeche "Failed" dikhega
    }
  }

  const retrySend = (pm) => { setPending((p) => p.filter((x) => x.id !== pm.id)); sendMessage(pm.text, 'reply') }

  // ---- Per-message actions: react (CRM-internal) · reply · download image ----
  // React: optimistic toggle, phir API. NOTE: Meta pe nahi jaata (Meta API allow nahi karta) —
  // sirf CRM me agents ko dikhta. Customer ki Meta reactions webhook se aati hain.
  const toggleReact = async (m, emoji) => {
    setReactPickerFor(null)
    if (!m?.id) return
    const me = currentUser()?.name || 'Agent'
    setMessages((list) => list.map((x) => {
      if (String(x.id) !== String(m.id)) return x
      const rx = Array.isArray(x.reactions) ? [...x.reactions] : []
      const i = rx.findIndex((r) => r.actor === 'agent' && r.by === me && r.emoji === emoji)
      if (i >= 0) rx.splice(i, 1); else rx.push({ emoji, actor: 'agent', by: me })
      return { ...x, reactions: rx }
    }))
    try { await api.post(`/api/messages/${encodeURIComponent(m.id)}/react`, { emoji }) }
    catch (ex) { toast(`Reaction failed: ${ex.message}`, 'error') }
  }
  // Reply: composer me quoted bar dikhao + focus.
  const startReply = (m) => {
    setMode('reply')
    setReplyTo({ id: m.id, dir: m.dir, agent: m.agent, hasImage: !!(m.attachments || []).length,
      text: m.text || ((m.attachments || []).length ? '📷 Photo' : '') })
    setTimeout(() => draftRef.current?.focus(), 30)
  }
  // Download: seedha link, SYNCHRONOUS user-gesture ke andar (wahi tarika jo neeche
  // downloadChatDoc use karta hai). Pehle yahan fetch + blob tha; us await ke baad
  // a.click() gesture ke bahar chala jata tha aur Chrome download chup-chaap rok
  // deta tha - server har baar 200 aur poori file bhejta rehta tha, magar kuch save
  // nahi hota tha. Naam bhi ab server deta hai (Content-Disposition), warna file
  // bina extension ke girti thi: "image-91931090", jise Windows khol nahi pata.
  const downloadImage = (att) => {
    if (!att) return
    if (att.name) {
      const a = document.createElement('a')
      a.href = `/api/artwork-file?name=${encodeURIComponent(att.name)}&download=1&t=${encodeURIComponent(getToken() || '')}`
      a.download = att.name       // sirf fallback - server ka filename isse jeet jata hai
      document.body.appendChild(a); a.click(); a.remove()
      return
    }
    // Sirf Meta ka CDN link bacha hai. Wo doosre origin par hai, isliye `download`
    // ignore ho jata hai - browser use kholega, agent wahan se save kar le.
    if (att.url) { window.open(att.url, '_blank', 'noopener'); toast('Opened in a new tab — right-click to save it', 'info'); return }
    toast('This image is not stored in the CRM', 'error')
  }

  // Poori conversation (text + images + timeline) ko Word .docx me download karo.
  // Direct link (?t=token) — SYNCHRONOUS user-gesture ke andar, taaki Chrome doosri/teesri
  // download block na kare (fetch+blob ke await se gesture khatam ho jaata tha -> block).
  // Emoji-picker: bahar click par band.
  useEffect(() => {
    if (!reactPickerFor) return
    const h = (e) => { if (!e.target.closest?.('.react-pop')) setReactPickerFor(null) }
    window.addEventListener('mousedown', h)
    return () => window.removeEventListener('mousedown', h)
  }, [reactPickerFor])

  // Message CRM (aur Chatwoot) se hatao. Meta par wo customer ke paas rahega —
  // Meta business ko apna bheja message unsend karne ka API deta hi nahi, isliye
  // confirm me yeh saaf likha hai (warna agent samjhega customer ke phone se ud gaya).
  const deleteMessage = async (m) => {
    const warn = [
      'Delete this message from the CRM (and Chatwoot)?',
      '',
      'It will STILL be visible to the customer - Meta gives no way to unsend it.',
      'To remove it there, unsend it in Messenger/Instagram yourself.',
    ].join(String.fromCharCode(10))
    if (!window.confirm(warn)) return
    try {
      const r = await api.del(`/api/messages/${encodeURIComponent(m.id)}`)
      setMessages((xs) => xs.filter((x) => String(x.id) !== String(m.id)))
      setPending((p) => p.filter((x) => String(x.id) !== String(m.id)))
      const cw = r?.chatwoot?.ok ? ' · removed from Chatwoot' : ''
      toast(`Deleted from CRM${cw} — still visible to the customer`, 'success')
    } catch (e) { toast(e.message || 'Delete failed', 'error') }
  }

  // Per-message hover toolbar (Meta jaisa): react · reply · (image par) download.
  const msgTools = (m) => {
    const imgs = (m.attachments || []).filter((a) => a?.type === 'image')
    const open = reactPickerFor === m.id
    const btn = 'grid h-6 w-6 place-items-center rounded-full text-slate-500 hover:bg-slate-100 max-lg:h-9 max-lg:w-9'
    return (
      <div className={`msg-tools react-pop relative flex shrink-0 items-center self-center max-lg:order-last ${open || toolsFor === m.id ? 'is-open' : ''}`}
        onClick={(e) => { if (e.target.closest('button, a') && !e.target.closest('[title="React"]')) setToolsFor(null) }}>
        <div className={`flex items-center gap-0.5 rounded-full bg-white px-1 py-0.5 shadow-sm ring-1 ring-slate-200 transition max-lg:gap-1 max-lg:px-1.5 max-lg:py-1 ${open ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
          <button title="React" onClick={() => setReactPickerFor(open ? null : m.id)} className={btn}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>
          </button>
          <button title="Reply" onClick={() => startReply(m)} className={btn}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg>
          </button>
          {imgs.length === 1 && (
            <button title="Download image" onClick={() => downloadImage(imgs[0])} className={btn}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
            </button>
          )}
          {/* Ek se zyada tasveerein: sab ek zip me. Ek-ek karke bhejne par browser
              unhe "bahut saare apne aap downloads" keh kar rok deta hai. Ye asli
              link hai (button nahi), isliye click kabhi block nahi hota. */}
          {imgs.length > 1 && (
            <a title={`Download all ${imgs.length} images (.zip)`} className={`${btn} w-auto gap-0.5 px-1.5`}
              href={`/api/messages/${encodeURIComponent(m.id)}/images.zip?t=${encodeURIComponent(getToken() || '')}`}
              download>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              <span className="text-[10px] font-bold leading-none">{imgs.length}</span>
            </a>
          )}
          <button title="Delete from CRM" onClick={() => deleteMessage(m)} className={`${btn} hover:bg-rose-50 hover:text-rose-600`}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
          </button>
        </div>
        {open && (
          <div className={`absolute -top-10 left-1/2 z-20 flex -translate-x-1/2 gap-0.5 rounded-full bg-white px-1.5 py-1 shadow-lg ring-1 ring-slate-200 max-lg:translate-x-0 ${m.dir === 'in' ? 'max-lg:left-0' : 'max-lg:left-auto max-lg:right-0'}`}>
            {QUICK_EMOJI.map((e) => (
              <button key={e} onClick={() => toggleReact(m, e)} className="grid h-7 w-7 place-items-center rounded-full text-lg leading-none hover:bg-slate-100 max-lg:h-9 max-lg:w-9">{e}</button>
            ))}
          </div>
        )}
      </div>
    )
  }

  // ---- File/image attach + send (Chatwoot ke raste) ----
  const fileInputRef = useRef(null)
  const [attachBusy, setAttachBusy] = useState(false)
  const [attachQueue, setAttachQueue] = useState([])   // paste/attach ki hui files — Send pe jaati hain
  const [artOpen, setArtOpen] = useState(false)   // NextCloud artwork picker khula hai?
  const onPickFile = () => fileInputRef.current?.click()
  // File (attach ya paste) ko QUEUE me daalo — preview dikhega, Send pe jayegi (turant nahi).
  const queueFile = async (file) => {
    if (!file || !currentId) return
    if (file.size > 24 * 1024 * 1024) { toast('File must be smaller than 24MB', 'error'); return }
    const dataUrl = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(file) })
    const id = `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
    setAttachQueue((q) => [...q, { id, dataUrl, isImg: (file.type || '').startsWith('image/'),
      name: file.name || `pasted-${Date.now()}.${(file.type || 'image/png').split('/')[1] || 'png'}`, type: file.type || 'image/png' }])
  }
  const onFileChosen = async (e) => { const file = e.target.files?.[0]; e.target.value = ''; await queueFile(file) }
  // Reply box me Ctrl+V se image (screenshot) paste -> composer me preview aata hai (send nahi hota).
  const onPaste = (e) => {
    if (mode === 'note') return
    const items = e.clipboardData?.items || []
    for (const it of items) {
      if (it.kind === 'file' && (it.type || '').startsWith('image/')) {
        const file = it.getAsFile()
        if (file) { e.preventDefault(); queueFile(file); return }
      }
    }
  }
  // Ek queued file ko chat me bhejo (Send dabane par).
  const sendOneFile = async (it, caption) => {
    const clientTs = Date.now() + Math.floor(Math.random() * 1000)
    const clientId = `cid-${clientTs}-${Math.random().toString(36).slice(2, 8)}`
    setPending((p) => [...p, { id: clientId, dir: 'out', text: caption || '', time: nowTime(), agent: currentUser()?.name,
      attachments: [{ type: it.isImg ? 'image' : 'file', url: it.dataUrl, name: it.name }], _status: 'sending', ts: clientTs, created_at: new Date(clientTs).toISOString() }])
    const mark = (s, err) => setPending((p) => p.map((x) => x.id === clientId ? { ...x, _status: s, _error: err } : x))
    try { await api.post('/api/meta/send-file', { conversationId: currentId, fileName: it.name, fileType: it.type, dataBase64: it.dataUrl, text: caption || '', clientTs, clientId }); mark('sent') }
    catch (ex) { mark('failed', ex.message) }
  }
  // Send: pehle queued attachments (caption = draft first pe), warna text.
  const doSend = () => {
    if (slashOpen) { sendQuickReply(qrMatches[qrPick]); return }
    if (mode === 'reply' && attachQueue.length) {
      const items = attachQueue, caption = draft.trim()
      setAttachQueue([]); setDraft('')
      items.forEach((it, i) => sendOneFile(it, i === 0 ? caption : ''))
    } else {
      sendMessage(draft)
    }
  }

  // Quick-send asset (Zelle QR image etc.) ko chat me bhej — send-file (base64) ke raste.
  const sendAssetImage = async (dataUrl, name, caption) => {
    if (!currentId || !dataUrl) return
    const clientTs = Date.now(); const clientId = `cid-${clientTs}-${Math.random().toString(36).slice(2, 8)}`
    const isImg = /^data:image\//.test(dataUrl)
    const fileType = (String(dataUrl).match(/^data:([^;]+);/) || [])[1] || 'image/png'
    setPending((p) => [...p, { id: clientId, dir: 'out', text: caption || '', time: nowTime(), agent: currentUser()?.name,
      attachments: [{ type: isImg ? 'image' : 'file', url: dataUrl, name }], _status: 'sending', ts: clientTs, created_at: new Date(clientTs).toISOString() }])
    const mark = (s, err) => setPending((p) => p.map((x) => x.id === clientId ? { ...x, _status: s, _error: err } : x))
    try {
      await api.post('/api/meta/send-file', { conversationId: currentId, fileName: name, fileType, dataBase64: dataUrl, text: caption || '', clientTs, clientId })
      mark('sent')
    } catch (ex) { mark('failed', ex.message) }
  }

  // ── "/" se Instant Reply ──────────────────────────────────────────────────
  // Message box me pehla harf "/" ho to Instant Replies ki list khulti hai; aage likha
  // hua ("/price") naam, topic ya text se chhaanta hai. Kisi par click (ya Enter) karte hi
  // wahi jawab customer ko chala jata hai — {name}, link aur tasveer samet, bilkul
  // AI Supervisor ke Instant Replies jaisa. Note likhte waqt nahi khulti (note customer
  // ko jata hi nahi), aur "/..." wala adhoora matn kabhi customer ko nahi jata.
  const [qrList, setQrList] = useState(null)
  const [qrPick, setQrPick] = useState(0)
  const [qrBusy, setQrBusy] = useState(false)
  const slashQuery = mode === 'reply' && /^\/[^\n]*$/.test(draft) ? draft.slice(1).trim().toLowerCase() : null
  const slashOpen = slashQuery !== null
  useEffect(() => {
    if (!slashOpen) return
    // Har baar khulne par taza list — Settings me abhi badli reply bhi foran mile.
    api.get('/api/quick-replies').then((r) => setQrList(r.replies || [])).catch(() => setQrList((l) => l || []))
  }, [slashOpen])
  const qrMatches = !slashOpen || !qrList ? [] : qrList
    .filter((q) => !slashQuery || `${q.label || ''} ${q.category || ''} ${q.body || ''}`.toLowerCase().includes(slashQuery))
    .slice(0, 8)
  useEffect(() => { setQrPick(0) }, [slashQuery])
  const sendQuickReply = async (q) => {
    if (!q || qrBusy || !currentId) return
    setQrBusy(true)
    setDraft('')
    try {
      const text = [fillReply(q.body, currentConv), q.link_url].filter(Boolean).join(String.fromCharCode(10, 10))
      if (q.has_image) {
        const img = await api.get(`/api/quick-replies/${q.id}/image-data`)
        await sendAssetImage(img.dataUrl, img.name, text)
      } else {
        await sendMessage(text, 'reply')
      }
    } catch (e) { toast(e.message || 'Send failed', 'error') } finally { setQrBusy(false) }
  }

  // Phone par Enter = nayi line (WhatsApp jaisa); galti se aadha message customer ko na chala jaye.
  // Bhejna wahan sirf Send button se. Computer par purana: Enter bhejta hai, Shift+Enter nayi line.
  const onKeyDown = (e) => {
    if (slashOpen) {
      if (e.key === 'ArrowDown' && qrMatches.length) { e.preventDefault(); setQrPick((i) => (i + 1) % qrMatches.length); return }
      if (e.key === 'ArrowUp' && qrMatches.length) { e.preventDefault(); setQrPick((i) => (i - 1 + qrMatches.length) % qrMatches.length); return }
      if (e.key === 'Escape') { e.preventDefault(); setDraft(''); return }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendQuickReply(qrMatches[qrPick]); return }
    }
    if (e.key === 'Enter' && !e.shiftKey && !(isPhone() && window.matchMedia('(pointer: coarse)').matches)) { e.preventDefault(); doSend() }
  }

  // Lead Details (jaise Shipment tab ka "Add to message") message box bhar sakta hai — bhejta
  // NAHI. Sirf usi chat me jo khuli hai; agent padh kar khud Send dabata hai.
  useEffect(() => {
    const onFill = (e) => {
      const { conversationId, text } = e.detail || {}
      if (!text || String(conversationId) !== String(currentId)) return
      setMidTab('conversation')
      setMode('reply')
      setDraft(text)
      setTimeout(() => { const el = draftRef.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length) } }, 0)
    }
    window.addEventListener('crm:fill-draft', onFill)
    return () => window.removeEventListener('crm:fill-draft', onFill)
  }, [currentId])

  // Add an internal note (with a category). Optimistic; the 4s poll reconciles with
  // the persisted row, so we don't re-pull on every call (avoids a GET storm on bulk add).
  const addNote = async (text, category = 'internal', opts = {}) => {
    if (!text.trim() || !currentId) return false
    const time = nowTime()
    setMessages((m) => [...m, { id: `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, dir: 'note', text: text.trim(), time, category, agent: currentUser()?.name }])
    try {
      await api.post(`/api/conversations/${encodeURIComponent(currentId)}/messages`, { dir: 'note', text: text.trim(), time, category })
      if (!opts.silent) toast('Note saved', 'success')
      return true
    } catch (ex) {
      if (!opts.silent) toast(`Save failed: ${ex.message}`, 'error')
      return false
    }
  }

  // Middle + AI tabs
  const [midTab, setMidTab] = useState('conversation')
  const [aiTab, setAiTab] = useState('instant')

  // ── Supervisor ki rehnumai ────────────────────────────────────────────────
  // Guftagu CRM ke andar hai: customer tak kabhi nahi jati.
  const [coach, setCoach] = useState([])
  const [coachUnread, setCoachUnread] = useState(0)
  const [coachText, setCoachText] = useState('')
  const [coachBusy, setCoachBusy] = useState(false)
  // Kis paigham par toast dikha chuke — warna har 5 second par wahi toast.
  const coachSeenRef = useRef(0)
  // Saath bhejne ke liye rakhi hui cheez: { data, fileName, kind }
  const [coachFile, setCoachFile] = useState(null)
  const [coachRec, setCoachRec] = useState(false)
  const coachFileRef = useRef(null)
  // Kis ne kahan tak parha (Seen) aur chat kis ko assign hai — isi poll ke saath aata hai.
  const [coachMeta, setCoachMeta] = useState({ cid: null, reads: [], assigned: null, canOpen: [] })
  // @ Group (sab dekhte hain) ya DM (sirf ek shakhs) — owner, 28 Nov 2026
  const [coachMode, setCoachMode] = useState('group')
  const [coachTo, setCoachTo] = useState(null)
  const coachTaRef = useRef(null)
  const [tagPick, setTagPick] = useState(0)   // @ list me kaun sa chuna hua hai
  const coachCidRef = useRef(null)
  coachCidRef.current = currentId
  const coachOpenRef = useRef(false)
  const coachEndRef = useRef(null)
  const coachRecRef = useRef(null)
  // Chat ka dibba chhota/bada hota hai bina scroll ke: phone par keyboard khulna, AI
  // suggestion ka aana-jaana, reply/attachment ki patti, tasveer ka der se load hona.
  // Pehle scrollTop wahi rehta aur aakhri messages keyboard ke peeche chale jaate —
  // chat aage-peeche hoti lagti thi. Agar agent neeche tha to neeche hi rakho.
  const chatOpen = !!currentConv && midTab === 'conversation'
  useEffect(() => {
    const el = chatRef.current
    if (!chatOpen || !el || typeof ResizeObserver === 'undefined') return
    const keep = () => { if (stickBottom.current) el.scrollTop = el.scrollHeight }
    const ro = new ResizeObserver(keep)
    ro.observe(el)
    if (el.firstElementChild) ro.observe(el.firstElementChild)
    return () => ro.disconnect()
  }, [currentId, chatOpen])

  // AI Supervisor analysis (real, from OpenAI). Reset when conversation changes.
  const [ai, setAi] = useState({ loading: false, error: null, analysis: null })
  useEffect(() => { setAi({ loading: false, error: null, analysis: null }) }, [currentId])
  const analyze = async () => {
    if (!currentId) return
    setAi({ loading: true, error: null, analysis: null })
    try {
      const r = await api.get(`/api/ai/analyze/${encodeURIComponent(currentId)}`)
      if (r.empty) setAi({ loading: false, error: 'No messages to analyze yet.', analysis: null })
      else setAi({ loading: false, error: null, analysis: r.analysis })
    } catch (e) {
      setAi({ loading: false, error: (e.data?.hint ? `${e.message} — ${e.data.hint}` : e.message), analysis: null })
    }
  }

  // Status dropdown
  const [statusOpen, setStatusOpen] = useState(false)
  const setStatus = async (s) => {
    if (!currentId) return
    setStatusOpen(false)
    // Optimistic local update
    setConversationsRaw((cs) => cs.map((c) => c.id === currentId ? { ...c, status: s.label, status_bg: s.cls, status_icon: s.icon } : c))
    try {
      await api.patch(`/api/conversations/${encodeURIComponent(currentId)}`, { status: s.label, status_bg: s.cls, status_icon: s.icon })
      toast(`Status → ${s.label}`, 'success')
    } catch (ex) {
      toast(`Status update failed: ${ex.message}`, 'error')
    }
  }

  // Pull-in subscriber by ID (from ManyChat)
  const [lookupId, setLookupId] = useState('')
  const lookupSubscriber = async () => {
    if (!lookupId.trim()) return
    try {
      const conv = await api.post('/api/manychat/lookup', { subscriberId: lookupId.trim() })
      setLookupId('')
      await fetchConvs()
      setCurrentId(conv.id)
      toast(`Loaded ${conv.name}`, 'success')
    } catch (ex) {
      toast(`Lookup failed: ${ex.message}`, 'error')
    }
  }

  // Drag to resize
  const panelsRef = useRef(null)
  useEffect(() => {
    const panels = panelsRef.current
    const wf = localStorage.getItem('w-col-filters')
    const wa = localStorage.getItem('w-col-ai')
    const wx = lsGet('w-col-xvchat')
    if (wf) panels.style.setProperty('--col-filters', wf)
    if (wa) panels.style.setProperty('--col-ai', wa)
    if (wx) panels.style.setProperty('--col-xvchat', wx)
  }, [])
  const startDrag = (e, varName, minPx, maxPx, invert, key, startPx) => {
    e.preventDefault()
    const panels = panelsRef.current
    const handle = e.currentTarget
    handle.setPointerCapture(e.pointerId)
    handle.classList.add('dragging')
    panels.classList.add('is-resizing')
    const startX = e.clientX
    const startVal = startPx || parseFloat(getComputedStyle(panels).getPropertyValue(varName)) || 0
    const onMove = (ev) => {
      let delta = ev.clientX - startX
      if (invert) delta = -delta
      const next = Math.max(minPx, Math.min(maxPx, startVal + delta))
      panels.style.setProperty(varName, next + 'px')
    }
    const onUp = () => {
      handle.classList.remove('dragging')
      panels.classList.remove('is-resizing')
      handle.removeEventListener('pointermove', onMove)
      handle.removeEventListener('pointerup', onUp)
      try { localStorage.setItem(key, panels.style.getPropertyValue(varName)) } catch { /* private */ }
    }
    handle.addEventListener('pointermove', onMove)
    handle.addEventListener('pointerup', onUp)
  }
  // Kheenchte waqt chat kam se kam 300px rahe: column apni chaudai + chat ki faltu jagah tak.
  const chatRoom = (sel) => {
    const wOf = (q) => document.querySelector(q)?.getBoundingClientRect().width || 0
    const room = wOf(sel) + wOf('#panel-chat') - 300
    return room > 0 ? Math.round(room) : 9999
  }
  const dblResetVar = (varName, key) => () => { panelsRef.current.style.removeProperty(varName); lsDel(key) }

  // Halat tabhi lagti hai jab koi chat khuli ho — fehrist chhupa kar khali
  // parda dikhana agent ko phansa deta.
  // FOCUS ABHI BAND (owner, 6 Nov 2026): index.css ka `grid-template-columns: 0 1fr`
  // chat ko 0px column me daal deta tha — maximize par safed screen. Hamesha "off",
  // taake jin browsers me inboxZoom=1 yaad hai woh bhi khud theek ho jayein.
  // Wapas lane ke liye neeche wali line kholo, button aur index.css ka block bhi.
  // EXTENDED VIEW wapas (owner, 19 Nov 2026) — index.css ka safed-screen ilaj ke saath.
  const zoomOn = zoom && Boolean(currentId) && !isPhone()

  // Extended view ki dayein khidki: Common / Pre-Order / Post-Order (ExtendedPanel.jsx).
  const [xvGroup, setXvGroup] = useState(() => { try { return XV[localStorage.getItem('xvGroup')] ? localStorage.getItem('xvGroup') : 'common' } catch { return 'common' } })
  const [xvTab, setXvTab] = useState(() => { try { return localStorage.getItem('xvTab') || 'internal' } catch { return 'internal' } })
  const [xvSub, setXvSub] = useState({})
  const xvCur = xvItem(xvGroup, xvTab)
  const xvKind = xvCur[2]
  const xvSubId = xvKind.subs ? (xvSub[xvCur[0]] || xvKind.subs[0][0]) : null
  const xvAi = xvKind.ai ? (xvKind.subs ? xvSubId : xvKind.ai) : null
  const xvLeadTab = xvKind.lead || (xvKind.cost && xvSubId === 'apparel' ? 'quote' : null)
  const xvJump = useMemo(() => ({ tab: xvLeadTab, seq: Date.now() }), [xvLeadTab, currentId])
  // LeadPanel ne andar ke button se tab badla (Order Summary → Create Invoice / Payment Link, "Go to
  // customer"…) → bahar ki patti bhi wahi tab dikhaye. Lead tab → XV ka woh item jis ka kind.lead wahi
  // (pehle maujooda guchha). 'paylink' ka xv me apna tab nahi: Pre-Order → Links, aur wahan Payment Link
  // panel khol kar focus (xvPaySeq). Chakkar nahi: is se xvJump badalta hai, LeadPanel jumpTo par
  // sirf setTab karta hai, onTabChange nahi bulata.
  const [xvPaySeq, setXvPaySeq] = useState(0)
  // Sales order abhi bana (PrintshopFlow 'crm:artwork-tasks') → Post-Order → Artwork Tasks, usi order par.
  const [artTaskOrder, setArtTaskOrder] = useState(null)   // { cid, orderId, seq }
  useEffect(() => {
    const on = (e) => {
      const d = e?.detail || {}
      if (!d.conversationId || String(d.conversationId) !== String(currentId)) return
      setArtTaskOrder({ cid: String(d.conversationId), orderId: d.orderId || null, seq: Date.now() })
      setXvGroup('post'); setXvTab('artworktasks')
    }
    window.addEventListener('crm:artwork-tasks', on)
    return () => window.removeEventListener('crm:artwork-tasks', on)
  }, [currentId])
  const onLeadTab = (leadTab) => {
    if (!leadTab || leadTab === xvLeadTab) return
    if (leadTab === 'paylink') { setXvGroup('pre'); setXvTab('links'); setXvPaySeq(Date.now()); return }
    for (const g of [xvGroup, ...['pre', 'post', 'common'].filter((x) => x !== xvGroup)]) {
      const hit = (XV[g] || []).find(([, , k]) => k.lead === leadTab)
      if (hit) { setXvGroup(g); setXvTab(hit[0]); return }
    }
  }
  useEffect(() => { try { localStorage.setItem('xvGroup', xvGroup); localStorage.setItem('xvTab', xvCur[0]) } catch { /* private */ } }, [xvGroup, xvCur[0]]) // eslint-disable-line react-hooks/exhaustive-deps
  // 21 Nov 2026: yahi khidki normal Inbox me bhi (computer, chat khuli, dayan panel khula).
  // wsOn = khidki dikh rahi hai (extended YA normal); wsNormal = normal layout wali.
  const wsOn = Boolean(currentId) && !isPhone() && (zoomOn || aiOpen || leadOpen)
  const wsNormal = wsOn && !zoomOn
  // Kharcha (21 Nov 2026): chhupa LeadPanel khulte hi paid AI Extract chalata hai. Is liye sirf
  // tab mount karo jab is chat me koi lead wala tab (Cost Calculator → Apparel bhi) dikha ho;
  // phir chat badalne tak zinda (doosre tabs par chhupa). Naye chat par phir se intezar.
  const xvLeadNow = Boolean(xvLeadTab) && !xvKind.off
  const [leadSeenFor, setLeadSeenFor] = useState(null)
  // Normal layout me chat badli aur yaad wala tab lead ka hai -> khidki Common → Internal Chat
  // par (warna har chat par paid extract). Is render me LeadPanel rok lo (holdLead), effect tab
  // badal deta hai. "Lead Details"/chips usi chat par lead tab kholte hain — wo chalta hai.
  // Extended view me agent jaan-boojh kar tab par kaam kar raha hai — wahan tab nahi badalta.
  const lastChatRef = useRef(null)
  const holdLead = lastChatRef.current !== currentId && Boolean(currentId) && !zoomOn && !isPhone() && xvLeadNow
  useEffect(() => {
    if (lastChatRef.current === currentId) return
    lastChatRef.current = currentId
    if (holdLead) { setXvGroup('common'); setXvTab('internal') }
  }, [currentId, holdLead])
  useEffect(() => { if (wsOn && xvLeadNow && !holdLead && currentId && leadSeenFor !== currentId) setLeadSeenFor(currentId) }, [wsOn, xvLeadNow, holdLead, currentId, leadSeenFor])
  const leadMount = Boolean(currentId) && (leadSeenFor === currentId || (xvLeadNow && !holdLead))
  // Chaudai: purane 284–340px me ye screens nahi samatin. Khidki ke waqt bara default
  // (sirf px, clamp nahi — index.css ka note), chat ko kam se kam 360px. Agent ne khidki ko
  // khud kheencha ho to 'w-col-xv' yaad; warna purani 'w-col-ai' agar default se bari ho.
  const [wsReset, setWsReset] = useState(0)
  useEffect(() => {
    const panels = panelsRef.current
    if (!panels) return undefined
    const restore = () => { const wa = lsGet('w-col-ai'); if (wa) panels.style.setProperty('--col-ai', wa); else panels.style.removeProperty('--col-ai') }
    if (!wsNormal) { if (!zoomOn) restore(); return undefined }
    const apply = () => {
      const vw = window.innerWidth
      const def = vw >= 1500 ? 560 : vw >= 1300 ? 500 : 460
      const px = (k) => parseFloat(lsGet(k) || '') || 0
      const mine = px('w-col-xv')
      const want = mine || Math.max(def, px('w-col-ai'))
      const filters = parseFloat(getComputedStyle(panels).getPropertyValue('--col-filters')) || 0
      const room = panels.clientWidth - filters - 16 - 360
      let w = Math.min(720, want, room)
      // Jagah kam: pehle dayan panel chhota (kam se kam 300), chat ko kam se kam 300px.
      if (w < 320) w = Math.max(300, Math.min(want, panels.clientWidth - filters - 16 - 300))
      panels.style.setProperty('--col-ai', Math.round(w) + 'px')
    }
    apply()
    window.addEventListener('resize', apply)
    return () => window.removeEventListener('resize', apply)
  }, [wsNormal, zoomOn, filtersCollapsed, wsReset]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!wsOn || !xvAi) return
    setAiTab(xvAi)
  }, [wsOn, xvAi, currentId]) // eslint-disable-line react-hooks/exhaustive-deps
  // Internal Chat waqai samne hai? Tabhi "Seen" — chhupe tab ya band khidki me aaya paigham nahi.
  const coachOpen = Boolean(currentId) && (wsOn ? xvAi === 'coach' : aiTab === 'coach' && !leadOpen && (isPhone() ? aiOnPhone : aiOpen))
  const attended = useAttended()
  const coachWatched = coachOpen && attended   // khula BHI ho aur agent samne BHI ho
  coachOpenRef.current = coachWatched
  useOpenInternal(coachWatched ? currentId : null)
  useEffect(() => {
    if (coachWatched && coachUnread > 0) coachMarkRead()
  }, [coachWatched, coachUnread, coach, coachMeta.cid]) // eslint-disable-line react-hooks/exhaustive-deps
  // ── @tag: naam par click ya "@" likh kar. Paigham sirf tag hue logon ko jata hai (server body se parhta hai).
  const { people: teamPeople, me: teamMe } = useInternal()
  const taggable = teamPeople.filter((p) => p.id !== teamMe && (coachMeta.canOpen || []).includes(p.id))
  const tagQ = (/(^|\s)@([^@\n]{0,30})$/.exec(coachText) || [])[2]
  const tagDone = tagQ != null && /\s$/.test(tagQ) && taggable.some((p) => p.name.toLowerCase() === tagQ.trim().toLowerCase())
  const tagList = tagQ == null || tagDone ? [] : taggable.filter((p) => p.name.toLowerCase().includes(tagQ.trim().toLowerCase())).slice(0, 6)
  const putTag = (p, replaceQuery) => {
    setCoachText((t) => {
      if (replaceQuery) return t.replace(/@([^@\n]{0,30})$/, `@${p.name} `)
      if (new RegExp(`@${p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`, 'i').test(t)) return t
      return `${t}${t && !/\s$/.test(t) ? ' ' : ''}@${p.name} `
    })
    setTagPick(0)
    setTimeout(() => coachTaRef.current?.focus(), 0)
  }
  const taggedNow = taggable.filter((p) => new RegExp(`(^|[^\\w@])@${p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`, 'i').test(coachText))
  // Paigham me @Naam ubhar kar dikhe.
  const withTags = (body, mine) => {
    const names = teamPeople.map((p) => p.name).filter(Boolean).sort((a, b) => b.length - a.length)
    if (!names.length || !String(body).includes('@')) return body
    const re = new RegExp(`@(${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w])`, 'gi')
    const out = []; let last = 0; let m
    while ((m = re.exec(body))) {
      out.push(body.slice(last, m.index))
      out.push(<b key={m.index} className={mine ? 'rounded bg-white/20 px-0.5' : 'rounded bg-brand-100 px-0.5 text-brand-700'}>{m[0]}</b>)
      last = m.index + m[0].length
    }
    out.push(body.slice(last))
    return out
  }
  const coachMineLast = [...coach].reverse().find((m) => String(m.userId) === String(currentUser()?.id))?.id
  const coachLastId = coach.length ? coach[coach.length - 1].id : null
  useEffect(() => { const box = coachEndRef.current?.parentElement; if (coachOpen && coachLastId && box) box.scrollTop = box.scrollHeight }, [coachOpen, coachLastId])
  // Popup / doosri chat ka paigham → wahi chat, Internal Chat khula hua.
  const openInternalChat = (d) => {
    if (!d?.id) return
    const id = String(d.id)
    const loaded = conversations.find((c) => c.id === id)
    if (d.where === 'CRM 360') setView('converted'); else if (view === 'converted') setView('all')
    if (!loaded && d.customer) setSearch(d.customer)   // purani chat list me nahi — naam se mangwao
    setCurrentId(id); setMidTab('conversation')
    try { localStorage.setItem('currentConvId', id) } catch { /* private */ }
    setXvGroup('common'); setXvTab('internal'); setAiTab('coach')
    setAiOpen(true); setLeadOpen(false); setAiOnPhone(true)
  }
  const openInternalRef = useRef(null)
  openInternalRef.current = openInternalChat
  useEffect(() => {
    const f = (e) => openInternalRef.current(e.detail)
    window.addEventListener('crm-open-internal', f)
    let d = null
    try { d = JSON.parse(sessionStorage.getItem(INTERNAL_OPEN_KEY) || 'null'); sessionStorage.removeItem(INTERNAL_OPEN_KEY) } catch { /* private */ }
    // Naye khule page par list abhi nahi aayi — naam se dhoondna sirf tab jab chat waqai na mile.
    if (d) openInternalRef.current({ ...d, customer: null })
    if (d?.customer) pendingInternalRef.current = d
    return () => window.removeEventListener('crm-open-internal', f)
  }, [])
  const pendingInternalRef = useRef(null)
  useEffect(() => {
    const d = pendingInternalRef.current
    if (!d || loadingConvs) return
    pendingInternalRef.current = null
    if (currentId === d.id && !conversations.some((c) => c.id === d.id)) setSearch(d.customer)
  }, [loadingConvs]) // eslint-disable-line react-hooks/exhaustive-deps
  const xvBody = () => {
    if (xvKind.cost && xvSubId === 'dtf') return <div className="h-full overflow-y-auto"><GangSheetCalculator embedded /></div>
    // Nayi screens (20 Nov 2026): Instant Replies, Translation, Links, Follow Up. Bhejna wahi
    // chat ka raasta (sendMessage); composer me agent ka adhoora likha mehfooz rehta hai.
    if (xvKind.comp) {
      const sendText = async (t) => { const keep = draft; await sendMessage(String(t || ''), 'reply'); setDraft(keep) }
      const put = (t) => setDraft(String(t || ''))
      const c = xvKind.comp
      return (
        <div className="h-full overflow-y-auto">
          {c === 'instant' ? <XvInstantReplies conv={conv} onSendText={sendText} onInsertDraft={put} />
            : c === 'translate' ? <XvTranslation conv={conv} onSendText={sendText} onInsertDraft={put} />
            : c === 'commhistory' ? <XvCommHistory conv={conv} />
            : c === 'ordertrail' ? <XvOrderTrail conv={conv} onSendText={sendText} />
            : c === 'links' ? <XvLinks conv={conv} onSendText={sendText} onSendImage={(d, n, cap) => sendAssetImage(d, n, cap)} focusPaySeq={xvPaySeq} />
            : <XvFollowUp conv={conv} />}
        </div>
      )
    }
    // Artwork Tasks (20 Nov 2026) — Post-Order; "Back to Sales Order" wahi guchhe ka Sales Order tab.
    if (xvKind.tasks) return <div className="h-full overflow-y-auto"><ArtworkTasksTab conv={conv} orderId={artTaskOrder?.cid === String(conv?.id) ? artTaskOrder.orderId : null} freshSeq={artTaskOrder?.cid === String(conv?.id) ? artTaskOrder.seq : 0} onOpenSalesOrder={() => { setXvGroup('post'); setXvTab('order') }} /></div>
    if (xvKind.mid) {
      // mid: true = Files/Notes/Calls ke sub-tab; ya seedha naam ('history' = Communication History).
      const m = typeof xvKind.mid === 'string' ? xvKind.mid : xvSubId
      return (
        <div className="h-full overflow-y-auto">
          {m === 'files' ? <FilesTab conv={conv} /> : m === 'notes' ? <NotesTab conv={conv} onAddNote={addNote} /> : m === 'history' ? <HistoryTab conv={conv} /> : <CallsTab conv={conv} />}
        </div>
      )
    }
    // Lead tabs ab yahan nahi: ek hi LeadPanel poore extended view me zinda rehta hai
    // (neeche `persist`), warna har tab badalne par remount -> dobara AI Extract + adhoora kaam gum.
    return null
  }

  return (
    <div id="app-shell" className="grid h-screen" data-collapsed={sbCollapsed || undefined} data-zoom={zoomOn ? 'on' : undefined}>
      {/* Page ka asal unwan. Dikhta nahi (header me pehle se "Inbox" likha hai) magar
          screen reader aur search ke liye page ka ek saaf naam hona chahiye. */}
      <h1 className="sr-only">Inbox — Decoinks CRM</h1>
      {/* Sidebar — wahi jo har page par hai (SidebarCrm); yahan se sirf live ginti aur collapse. */}
      <SidebarCrm
        active={view === 'all' && filters.channel ? ({ Facebook: 'ch-messenger', Instagram: 'ch-instagram', WhatsApp: 'ch-whatsapp' }[filters.channel] || 'inbox') : { all: 'inbox', mentions: 'mentions', bookmarks: 'bookmarks', converted: 'crm360' }[view]}
        counts={{ inbox: inboxUnread, bookmarks: bookmarkCount, crm360: crm360Count, byChannel: channelUnread }}
        collapsed={sbCollapsed}
        onToggle={() => setSbCollapsed((v) => !v)}
      />

      {/* ============ MAIN ============ */}
      <div className="flex h-screen flex-col overflow-hidden">
        <header id="inbox-topbar" className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 max-lg:h-12 sm:px-6">
          <div className="flex shrink-0 items-center gap-3 text-slate-700">
            <svg className="hidden sm:block" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/></svg>
            <span className="text-sm font-semibold">Inbox</span>
            <span className="ml-2 hidden items-center gap-1.5 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 sm:inline-flex">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500"></span> Online
            </span>
            {/* Naye message ki awaaz — chalu/band. Ek kamre me 6 agent hon to har machine se awaaz aa sakti hai, isliye band karne ka raasta zaroori hai. */}
            <button onClick={toggleSound} aria-pressed={soundOn}
              title={soundOn ? 'New message sound: on — click to mute' : 'New message sound: off — click to turn on'}
              className={`grid h-7 w-7 place-items-center rounded-lg transition ${soundOn ? 'text-brand-600 hover:bg-brand-50' : 'text-slate-400 hover:bg-slate-100'}`}>
              {soundOn
                ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>
                : <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5z"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>}
            </button>
          </div>
          <div className="flex min-w-0 flex-1 items-center justify-end gap-2 sm:gap-4">
            {/* phone par ye search chhupa dete hain — list ke andar apni search pehle se hai,
                aur do search box milkar customers ki list neeche dhakel dete the */}
            <div className="relative min-w-0 flex-1 max-lg:hidden sm:max-w-xs">
              <span className="pointer-events-none absolute inset-y-0 left-0 grid place-items-center pl-3 text-slate-400">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
              </span>
              <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search conversations..." className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm outline-none focus:border-brand-500 focus:bg-white focus:ring-2 focus:ring-brand-500/20 sm:pr-12" />
              <kbd className="pointer-events-none absolute inset-y-0 right-2 my-auto hidden h-6 place-items-center rounded border border-slate-200 bg-white px-1.5 text-[10px] font-semibold text-slate-500 sm:grid">⌘K</kbd>
            </div>
            <NotificationBell unreadChats={unreadTotal} />
            <TopBarUser />
          </div>
        </header>

        {/* data-mobile drives the one-panel-at-a-time layout on phones (see index.css) */}
        <section ref={panelsRef} id="panels" className="grid flex-1 overflow-hidden" data-zoom={zoomOn ? 'on' : undefined} data-filters={filtersCollapsed && !isPhone() ? 'collapsed' : 'expanded'} data-ai={(aiOpen || leadOpen || zoomOn) ? 'open' : 'closed'} data-mobile={(leadOpen || (aiOpen && aiOnPhone)) ? 'ai' : currentId ? 'chat' : 'list'}>
          {/* ===== Filters / List ===== */}
          <div id="panel-list" className="flex flex-col overflow-hidden border-r border-slate-200 bg-white">
            <div id="filters-header" className="flex items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
              <div className="fp-only-expanded relative">
                <button onClick={() => setInboxMenuOpen((x) => !x)} className="inline-flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-1.5 text-sm font-semibold hover:bg-slate-100">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect width="18" height="14" x="3" y="5" rx="2"/><circle cx="12" cy="12" r="2"/></svg>
                  {filters.channel || 'All Inboxes'}
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ transition: 'transform .2s ease', transform: inboxMenuOpen ? 'rotate(180deg)' : 'none' }}><path d="m6 9 6 6 6-6"/></svg>
                </button>
                {inboxMenuOpen && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setInboxMenuOpen(false)}></div>
                    <div className="absolute left-0 top-full z-20 mt-1 w-44 overflow-hidden rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
                      <button onClick={() => { setFilter('channel', ''); setInboxMenuOpen(false) }} className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-sm hover:bg-slate-50 ${!filters.channel ? 'font-semibold text-brand-600' : 'text-slate-700'}`}>All Inboxes<span className="text-[11px] text-slate-400">{conversations.length}</span></button>
                      {channelOptions.map((ch) => (
                        <button key={ch} onClick={() => { setFilter('channel', ch); setInboxMenuOpen(false) }} className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-sm hover:bg-slate-50 ${filters.channel === ch ? 'font-semibold text-brand-600' : 'text-slate-700'}`}>{ch}<span className="text-[11px] text-slate-400">{conversations.filter((c) => c.channel === ch).length}</span></button>
                      ))}
                    </div>
                  </>
                )}
              </div>
              <button className="fp-only-collapsed grid h-9 w-9 place-items-center rounded-lg bg-slate-50 hover:bg-slate-100" aria-label="All Inboxes" title="All Inboxes"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect width="18" height="14" x="3" y="5" rx="2"/><circle cx="12" cy="12" r="2"/></svg></button>
              <div className="flex items-center gap-1">
                {/* Ye do buttons kuch karte hi nahi the (koi onClick nahi) — ek funnel ka
                    nishan neeche wale asli "Filters" button jaisa, doosra grid ka jis ka
                    matlab hi koi nahi. Naye look me hata diye; purane look me jaise the. */}
                {!v2 && <button className="fp-only-expanded grid h-8 w-8 place-items-center rounded-lg hover:bg-slate-100"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg></button>}
                {!v2 && <button className="fp-only-expanded grid h-8 w-8 place-items-center rounded-lg hover:bg-slate-100"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/></svg></button>}
                <button onClick={() => setFiltersCollapsed((x) => !x)} className="grid h-8 w-8 place-items-center max-lg:hidden rounded-lg text-slate-500 hover:bg-slate-100" aria-label="Toggle filters">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ transition: 'transform .25s ease', transform: filtersCollapsed ? 'rotate(180deg)' : 'none' }}><path d="m15 18-6-6 6-6"/></svg>
                </button>
              </div>
            </div>

            {/* Always-visible bar: count + Filters toggle + sort (independent of the list) */}
            <div id="list-toolbar" className="fp-only-expanded flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-2">
              <span className="text-xs font-semibold text-slate-500">{visibleConvs.length} conversations</span>
              {/* Sab parh liya — sirf un chats par jo is waqt nazar aa rahi hain,
                  aur sirf tab dikhta hai jab koi unread ho. */}
              {unreadTotal > 0 && (
                <button
                  type="button"
                  onClick={markAllRead}
                  title="Mark every conversation you can see as read"
                  className="rounded-md px-2 py-1 text-xs font-semibold text-brand-600 hover:bg-brand-50"
                >
                  Mark all read
                </button>
              )}
              <div className="flex items-center gap-1.5">
                <button onClick={() => setShowFilterForm((x) => !x)} className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold ${showFilterForm || activeFilterCount ? 'bg-brand-50 text-brand-700' : 'text-slate-600 hover:bg-slate-100'}`}>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>
                  Filters
                  {activeFilterCount > 0 && <span className="grid h-4 min-w-4 place-items-center rounded-full bg-brand-600 px-1 text-[10px] font-bold text-white">{activeFilterCount}</span>}
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ transition: 'transform .2s ease', transform: showFilterForm ? 'rotate(180deg)' : 'none' }}><path d="m6 9 6 6 6-6"/></svg>
                </button>
                <select aria-label="Sort conversations" title="Sort by" value={sortDir} onChange={(e) => setSortDir(e.target.value)}
                  className="cursor-pointer rounded-md border-0 bg-transparent py-1 pl-2 pr-6 text-xs font-semibold text-slate-600 outline-none hover:bg-slate-100 focus:ring-2 focus:ring-brand-500/20">
                  <option value="latest">Latest</option>
                  <option value="oldest">Oldest</option>
                  <option value="waiting">Longest waiting</option>
                  <option value="priority">Priority (High first)</option>
                  <option value="name">Name A–Z</option>
                </select>
              </div>
            </div>

            {/* Search the conversation list (name / message) */}
            {/* Pehle dhoondo, phir chhaano: naye look me ye patti filters ke upar aa jati
                hai (index.css ka `order`), kyunki list me kuch dhoondna sab se aam kaam hai. */}
            <div id="list-search" className="fp-only-expanded relative border-b border-slate-200 px-3 py-2">
              <span className="pointer-events-none absolute inset-y-0 left-5 grid place-items-center text-slate-400">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
              </span>
              <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name or message…"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-8 text-sm outline-none focus:border-brand-500 focus:bg-white focus:ring-2 focus:ring-brand-500/20" />
              {search && (
                <button onClick={() => setSearch('')} className="absolute inset-y-0 right-5 grid place-items-center text-slate-400 hover:text-slate-600" aria-label="Clear search">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                </button>
              )}
            </div>

            {/* Mockup ki upar wali qatar: Date Range · Tags · Channel — hamesha saamne. */}
            <div id="list-quickfilters" className="fp-only-expanded grid grid-cols-3 gap-1.5 px-3 pt-2 pb-1.5">
              <select aria-label="Date range" value={filters.range} onChange={(e) => setRange(e.target.value)}
                className={`min-w-0 truncate rounded-lg border px-2 py-1.5 text-[11.5px] font-semibold outline-none ${filters.range ? 'border-brand-300 bg-brand-50 text-brand-700' : 'border-slate-200 bg-white text-slate-600'}`}>
                {DATE_PRESETS.map(([v, l]) => <option key={v} value={v}>{v ? l : 'Any date'}</option>)}
              </select>
              <select aria-label="Tag" value={filters.tag} onChange={(e) => setFilter('tag', e.target.value)}
                className={`min-w-0 truncate rounded-lg border px-2 py-1.5 text-[11.5px] font-semibold outline-none ${filters.tag ? 'border-brand-300 bg-brand-50 text-brand-700' : 'border-slate-200 bg-white text-slate-600'}`}>
                <option value="">All tags</option>
                {flags.map((f) => <option key={f.id} value={f.id}>{f.name}{withN(facets.tag[f.id])}</option>)}
              </select>
              <select aria-label="Channel" value={filters.channel} onChange={(e) => setFilter('channel', e.target.value)}
                className={`min-w-0 truncate rounded-lg border px-2 py-1.5 text-[11.5px] font-semibold outline-none ${filters.channel ? 'border-brand-300 bg-brand-50 text-brand-700' : 'border-slate-200 bg-white text-slate-600'}`}>
                <option value="">All channels</option>
                {channelOptions.map((ch) => <option key={ch} value={ch}>{ch}{withN(facets.channel[ch])}</option>)}
              </select>
            </div>

            {/* Chaar chip — Filters kholne ki zarurat nahi. Sifar wali chip
                dabayi nahi ja sakti (dabane se khali list milti, bas).
                Phone par bhi yahi qatar hai, bas side me scroll ho jati hai. */}
            <div className="nice-scroll flex items-center gap-1.5 overflow-x-auto px-5 pb-2 max-lg:px-4">
              {quickChips.map(([id, label]) => {
                const n = quickCounts[id]
                const on = quick === id
                return (
                  <button key={id} disabled={!n && !on}
                    onClick={() => setQuick(on ? null : id)}
                    className={`shrink-0 rounded-full border px-2.5 py-1 text-[11.5px] font-semibold ${
                      on ? (id === 'cold' ? 'border-sky-500 bg-sky-50 text-sky-700' : 'border-brand-500 bg-brand-50 text-brand-700')
                        : n ? (id === 'cold' ? 'border-sky-200 bg-white text-sky-600 hover:bg-sky-50' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50')
                        : 'border-slate-100 bg-white text-slate-300'}`}>
                    {label}{n > 0 && <span className="ml-1 font-bold opacity-70">{n}</span>}
                  </button>
                )
              })}
            </div>

            {/* Collapsible filter form — hidden by default */}
            {showFilterForm && (
              <div id="filters-body" className="border-b border-slate-200 p-4">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-sm font-bold">Filters{activeFilterCount > 0 && <span className="ml-1.5 text-xs font-semibold text-slate-400">({activeFilterCount} active)</span>}</h3>
                  <div className="flex items-center gap-3">
                    {activeFilterCount > 0 && <button onClick={clearFilters} className="text-xs font-semibold text-rose-600 hover:text-rose-700">Clear all</button>}
                    <button onClick={() => setShowFilterForm(false)} className="text-xs font-semibold text-brand-600 hover:text-brand-700">Hide</button>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="col-span-2"><label className="mb-1 block font-semibold text-slate-600">Date range</label>
                    <select aria-label="Date range (form)" value={filters.range} onChange={(e) => setRange(e.target.value)} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2">
                      {DATE_PRESETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                    </select>
                  </div>
                  <div className="col-span-2"><label className="mb-1 block font-semibold text-slate-600">Date filter by</label>
                    <select value={filters.dateBasis} onChange={(e) => setFilter('dateBasis', e.target.value)} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2">
                      <option value="activity">Last activity (any message)</option>
                      <option value="created">Chat started (customer first came)</option>
                      <option value="out">We replied last — awaiting customer</option>
                      <option value="in">Customer replied last — needs our reply</option>
                    </select>
                  </div>
                  <div><label className="mb-1 block font-semibold text-slate-600">From <span className="font-normal text-slate-400">(time optional)</span></label>
                    <div className="flex gap-1.5">
                      <input type="date" value={filters.from} onChange={(e) => setFilter('from', e.target.value)} className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-2" />
                      <input type="time" value={filters.fromTime} onChange={(e) => setFilter('fromTime', e.target.value)} className="w-[92px] rounded-lg border border-slate-200 bg-slate-50 px-1.5 py-2" />
                    </div></div>
                  <div><label className="mb-1 block font-semibold text-slate-600">To <span className="font-normal text-slate-400">(time optional)</span></label>
                    <div className="flex gap-1.5">
                      <input type="date" value={filters.to} onChange={(e) => setFilter('to', e.target.value)} className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-2" />
                      <input type="time" value={filters.toTime} onChange={(e) => setFilter('toTime', e.target.value)} className="w-[92px] rounded-lg border border-slate-200 bg-slate-50 px-1.5 py-2" />
                    </div></div>
                  <div><label className="mb-1 block font-semibold text-slate-600">Stage</label>
                    <select aria-label="Stage" value={filters.stage} onChange={(e) => setFilter('stage', e.target.value)} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2">
                      <option value="">All Stages</option>
                      {INBOX_STAGES.map((s) => <option key={s} value={s}>{s}{withN(facets.stage?.[s])}</option>)}
                    </select>
                  </div>
                  <div><label className="mb-1 block font-semibold text-slate-600">Lead</label>
                    <select aria-label="Lead" value={filters.temp} onChange={(e) => setFilter('temp', e.target.value)} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2">
                      <option value="">All Leads</option>
                      {[['hot', 'Hot'], ['warm', 'Warm'], ['cold', 'Cold'], ['none', 'Not rated yet']].map(([v, l]) => <option key={v} value={v}>{l}{withN(facets.temp?.[v])}</option>)}
                    </select>
                  </div>
                  <div><label className="mb-1 block font-semibold text-slate-600">Priority</label>
                    <select aria-label="Priority" value={filters.prio} onChange={(e) => setFilter('prio', e.target.value)} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2">
                      <option value="">All Priorities</option>
                      {['High', 'Medium', 'Low'].map((p) => <option key={p} value={p}>{p}{withN(facets.prio?.[p])}</option>)}
                    </select>
                  </div>
                  <label className="flex cursor-pointer items-center gap-2 self-end rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 font-semibold text-slate-600">
                    <input type="checkbox" checked={!!filters.waiting} onChange={(e) => setFilter('waiting', e.target.checked)} className="accent-brand-600" />
                    Waiting for reply <span className="font-normal text-slate-400">({facets.waiting || 0})</span>
                  </label>
                  <div><label className="mb-1 block font-semibold text-slate-600">Agent</label>
                    <select value={filters.agent} onChange={(e) => setFilter('agent', e.target.value)} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2">
                      <option value="">All Agents</option>
                      {agentOptions.map((a) => <option key={a} value={a}>{a}</option>)}
                    </select>
                  </div>
                  <div><label className="mb-1 block font-semibold text-slate-600">Lead Status</label>
                    <select value={filters.status} onChange={(e) => setFilter('status', e.target.value)} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2">
                      <option value="">All Status</option>
                      {statusOptions.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </div>
                  <div className="col-span-2 text-right">
                    <button onClick={() => setManageFlagsOpen(true)} className="text-[11px] font-semibold text-brand-600 hover:underline">+ Manage tags</button>
                  </div>
                </div>
              </div>
            )}

            <div id="filters-list" className="nice-scroll flex-1 overflow-y-auto" onScroll={(e) => { const el = e.currentTarget; if (el.scrollHeight - el.scrollTop - el.clientHeight < 400 && renderCount < visibleConvs.length) setRenderCount((n) => n + 80) }}>
              {loadingConvs && (
                <div className="px-4 py-8 text-center">
                  <div className="mx-auto mb-3 h-7 w-7 animate-spin rounded-full border-4 border-slate-200 border-t-brand-500" />
                  <p className="text-sm font-semibold text-slate-600">Loading Decoinks chats…</p>
                </div>
              )}
              {visibleConvs.length === 0 && !loadingConvs && (
                <div className="px-4 py-8 text-center">
                  <div className="text-3xl">💬</div>
                  <p className="mt-2 text-sm font-semibold text-slate-700">No conversations found</p>
                  <p className="mt-1 text-xs text-slate-500">New customer chats will appear here automatically.</p>
                </div>
              )}
              {visibleConvs.slice(0, renderCount).map((c) => {
                const id = c.id; const active = id === currentId
                // Jis chat par customer ka naya message hai wo poori row rangeen ho
                // jaati hai, Meta ki tarah. Motay harf sirf us waqt kaam karte hain jab
                // nazar usi row par ho; rang door se bhi pakra jata hai. Khuli hui chat
                // ka apna rang alag rehta hai, warna dono gud-mud ho jate.
                return (
                  <button key={id} onClick={() => { setCurrentId(id); if (search && c.searchHit && !byName(c)) setJump({ id, msgId: c.searchHit.msg_id, ts: c.searchHit.ts }); else if (search) setSearch('') }} className={`group relative mx-1.5 my-0.5 flex w-[calc(100%-0.75rem)] gap-2.5 rounded-xl px-2.5 py-2.5 text-left transition ${
                    active ? 'bg-brand-50 ring-1 ring-inset ring-brand-100'
                    : c.unread > 0 ? 'bg-sky-50 ring-1 ring-inset ring-sky-200 hover:bg-sky-100/70'
                    : 'hover:bg-slate-100/70'}`}>
                    {active && <span className="absolute left-0 top-1/2 h-7 w-1 -translate-y-1/2 rounded-r-full bg-brand-500" />}
                    {!active && c.unread > 0 && <span className="absolute left-0 top-1/2 h-7 w-1 -translate-y-1/2 rounded-r-full bg-sky-500" />}
                    <div className="relative shrink-0">
                      <ConvAvatar url={c.avatarUrl} bg={c.avatarBg} initials={c.initials} className="h-10 w-10 text-sm" />
                      <span className={`absolute -bottom-0.5 -right-0.5 grid h-4 w-4 place-items-center rounded-full ${c.channelBg} text-white ring-2 ring-white`}>{channelIcon(c.channel)}</span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        {/* Jis chat par customer ka naya message hai wo Meta ki tarah
                            motay harf me dikhti hai. Sirf ek chhota laal number aankh se
                            nikal jata tha — khaas kar jab list me sainkaron chat hon. */}
                        <div className={`truncate text-sm ${c.unread > 0 ? 'font-bold' : 'font-semibold'} ${active ? 'text-brand-900' : c.unread > 0 ? 'text-slate-900' : 'text-slate-800'}`}>{sq ? <Hl text={c.name} q={sq} /> : c.name}</div>
                        <span className={`shrink-0 text-[11px] ${c.unread > 0 ? 'font-semibold text-brand-600' : 'text-slate-400'}`}>{fmtClock(c.last_ts, c.listTime)}</span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2">
                        {/* Ek line me preview kat-ta hai (jagah itni hi hai); `title` se poora
                            matn hover par dikh jata hai, warna aadha jumla kahin nahi milta. */}
                        {sq && c.searchHit && !byName(c) ? (
                          <p title={c.searchHit.snippet} className="truncate text-xs text-slate-600">
                            {c.searchHit.dir === 'out' && <span className="font-semibold text-slate-400">You: </span>}
                            <Hl text={c.searchHit.snippet} q={sq} />
                          </p>
                        ) : (
                        typingLine(c.id) || <p title={`${c.lastDir === 'out' ? 'You: ' : ''}${c.listPreview || ''}`}
                          className={`truncate text-xs ${c.unread > 0 ? 'font-semibold text-slate-800' : 'text-slate-500'}`}>{c.lastDir === 'out' && <span className="font-semibold text-slate-400">You: </span>}{sq ? <Hl text={c.listPreview} q={sq} /> : c.listPreview}</p>
                        )}
                        {sq && c.searchHit && !byName(c) && c.searchHit.count > 1 && (
                          <span className="shrink-0 rounded-full bg-amber-100 px-1.5 text-[10px] font-semibold text-amber-800">{c.searchHit.count} msgs</span>
                        )}
                        {/* Laal hi rehne do: neeli row par laal number alag se pakra jata hai, neela us me ghul jata. */}
                        {c.unread > 0 && <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">{c.unread}</span>}
                      </div>
                      <ConvChips c={c} now={nowTick} />
                      {Array.isArray(c.tags) && c.tags.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {c.tags.map((tid) => { const f = flags.find((x) => x.id === tid); return f ? <FlagChip key={tid} flag={f} /> : null })}
                        </div>
                      )}
                    </div>
                  </button>
                )
              })}
            </div>

          </div>

          <div id="resize-filters" className="resize-handle" role="separator" aria-orientation="vertical" onPointerDown={(e) => startDrag(e, '--col-filters', 220, Math.min(480, chatRoom('#panel-list')), false, 'w-col-filters')} onDoubleClick={dblResetVar('--col-filters', 'w-col-filters')}></div>

          {/* ===== Middle ===== */}
          {/* Extended view: bayein chaton ki patli patti — Messenger / Instagram ke nishan ke saath. */}
          <nav id="xv-rail" aria-label="Chats" className="flex-col items-center gap-1.5 overflow-y-auto border-r border-slate-200 bg-slate-50 py-2">
            <button type="button" onClick={() => setZoom(false)} title="Back to the full inbox" aria-label="Back to the full inbox"
              className="mb-1 grid h-10 w-10 shrink-0 place-items-center rounded-xl text-slate-500 hover:bg-white hover:text-slate-800">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z"/></svg>
            </button>
            {zoomOn && visibleConvs.slice(0, 60).map((c) => {
              const ig = String(c.id).startsWith('ig:') || /insta/i.test(c.channel || '')
              const on = String(c.id) === String(currentId)
              return (
                <button key={c.id} type="button" onClick={() => setCurrentId(c.id)} title={`${c.name || 'Customer'} · ${String(c.id).startsWith('wa:') ? 'WhatsApp' : ig ? 'Instagram' : 'Messenger'}`} aria-current={on ? 'true' : undefined}
                  className={`relative grid h-11 w-11 shrink-0 place-items-center rounded-xl ${on ? 'bg-brand-100 ring-2 ring-brand-500' : 'hover:bg-white'}`}>
                  <span className="grid h-9 w-9 place-items-center rounded-full bg-white text-[11px] font-bold text-slate-700 ring-1 ring-slate-200">{String(c.name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase()}</span>
                  <span aria-hidden="true" className="absolute -bottom-0.5 -right-0.5 grid h-4 w-4 place-items-center rounded-full ring-2 ring-slate-50" style={{ background: String(c.id).startsWith('wa:') ? '#25D366' : ig ? 'linear-gradient(45deg,#FEDA75,#FA7E1E 30%,#D62976 60%,#962FBF 85%,#4F5BD5)' : 'linear-gradient(135deg,#0099FF,#A033FF,#FF5280)' }}>
                    <svg width="9" height="9" viewBox="0 0 24 24" fill="#fff">{ig ? <><rect x="5" y="5" width="14" height="14" rx="4" fill="none" stroke="#fff" strokeWidth="2.6"/><circle cx="12" cy="12" r="3" fill="none" stroke="#fff" strokeWidth="2.6"/></> : <path d="m5 15 5-5 4 3 5-5-5 6-4-3z"/>}</svg>
                  </span>
                  {(c.unread || 0) > 0 && !on && <span className="absolute right-0.5 top-0.5 h-2.5 w-2.5 rounded-full bg-rose-500 ring-2 ring-slate-50" aria-label="unread" />}
                </button>
              )
            })}
          </nav>
          <div id="panel-chat" className="flex h-full flex-col overflow-hidden bg-white">
            <ChatAlertPopup currentId={currentId} conversations={conversations} onOpen={(id, where) => { if (where === 'CRM 360') setView('converted'); else if (view === 'converted') setView('all'); setCurrentId(id); try { localStorage.setItem('currentConvId', id) } catch { /* private */ } setMidTab('conversation') }} />
            {!conv && (
              <div className="grid flex-1 place-items-center px-6 py-8">
                {loadingConvs ? (
                  <div className="text-center">
                    <div className="mx-auto mb-4 h-10 w-10 animate-spin rounded-full border-4 border-slate-200 border-t-brand-500" />
                    <p className="text-base font-semibold text-slate-700">Decoinks chats are loading, please wait!</p>
                    <p className="mt-1 text-sm text-slate-400">Fetching your conversations…</p>
                  </div>
                ) : (
                  <div className="text-center">
                    <div className="text-5xl">💬</div>
                    <h2 className="mt-3 text-lg font-bold text-slate-700">Select a conversation</h2>
                    <p className="mt-1 text-sm text-slate-500">Choose a chat from the list to view its messages.</p>
                  </div>
                )}
              </div>
            )}
            {conv && (<>
            {/* phone par action buttons apni alag row me chale jaate hain, warna naam ke liye
                jagah hi nahi bachti (naam badges ke peeche chhup jaata tha). */}
            <div id="chat-header" ref={hdrBox} className="border-b border-slate-200 px-3 py-2.5 max-lg:py-2 sm:px-5">
            <div id="chat-head-row" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <div className={`flex min-w-0 items-center gap-3 max-lg:flex-1 ${hdrWide ? '' : 'flex-1 basis-[180px]'}`}>
                {/* back to the conversation list — phones only */}
                <button type="button" onClick={goBack} aria-label="Back" title="Back"
                  className="mt-1 grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-500 hover:bg-slate-100">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6"/></svg>
                </button>
                <span className="relative shrink-0" title={conv.channel}>
                  <ConvAvatar url={conv.avatarUrl} bg={conv.avatarBg} initials={conv.initials} className="h-11 w-11 text-sm max-lg:h-9 max-lg:w-9" />
                  <span className={`absolute -bottom-0.5 -right-0.5 grid h-[18px] w-[18px] place-items-center rounded-full text-white ring-2 ring-white ${conv.channelBg || 'bg-slate-500'}`}>{channelIcon(conv.channel)}</span>
                </span>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h2 className="truncate text-lg font-bold leading-tight max-lg:text-base">{conv.name}</h2>
                    <div className="relative">
                      <button onClick={(e) => { e.stopPropagation(); setStatusOpen((x) => !x) }} className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${conv.statusBg}`} title="Change lead status">{conv.statusIcon} {conv.status}</button>
                      {statusOpen && (
                        <div className="absolute z-[120] mt-1 w-48 rounded-xl border border-slate-200 bg-white p-1 shadow-xl">
                          {STATUS_OPTIONS.map((s) => (
                            <button key={s.label} onClick={() => setStatus(s)} className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-slate-50">
                              <span className={`inline-flex h-5 w-5 items-center justify-center rounded-full ${s.cls}`}>{s.icon}</span>
                              <span>{s.label}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
              {/* Search in this conversation — computer par header me (phone par tabs wala 🔍). */}
              <div id="chat-head-search" className={`relative hidden items-center lg:flex ${hdrWide ? 'mx-auto min-w-[220px] max-w-md flex-1' : 'order-last basis-full'}`}>
                <svg className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
                <input ref={hdrFindInput} type="text" value={chatFind.q} aria-label="Search messages in this chat" placeholder="Search in this conversation…"
                  onFocus={() => { if (!chatFind.open) { setMidTab('conversation'); setChatFind((f) => ({ ...f, open: true })) } }}
                  onChange={(e) => { const v = e.target.value; setChatFind((f) => ({ ...f, open: true, q: v })) }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') { e.preventDefault(); closeChatFind(); e.currentTarget.blur() }
                    else if (e.key === 'Enter') { e.preventDefault(); chatFindGo(e.shiftKey ? -1 : 1) }
                  }}
                  className="w-full rounded-full border border-violet-200 bg-white py-2 pl-9 pr-32 text-sm outline-none placeholder:text-slate-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20" />
                <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
                  {chatFind.q.trim().length >= 2 && (
                    <span className="px-1 text-[11px] font-semibold tabular-nums text-slate-500" aria-live="polite">
                      {chatFind.loading ? '…' : chatFind.hits.length ? `${chatFind.idx + 1} of ${chatFind.hits.length}` : 'No results'}
                    </span>
                  )}
                  {chatFind.hits.length > 1 && (<>
                    <button type="button" onClick={() => chatFindGo(1)} disabled={chatFind.idx >= chatFind.hits.length - 1} aria-label="Older match" title="Older (Enter)"
                      className="grid h-6 w-6 place-items-center rounded-full text-slate-600 hover:bg-slate-100 disabled:opacity-30">
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="m18 15-6-6-6 6"/></svg>
                    </button>
                    <button type="button" onClick={() => chatFindGo(-1)} disabled={chatFind.idx <= 0} aria-label="Newer match" title="Newer (Shift+Enter)"
                      className="grid h-6 w-6 place-items-center rounded-full text-slate-600 hover:bg-slate-100 disabled:opacity-30">
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="m6 9 6 6 6-6"/></svg>
                    </button>
                  </>)}
                  {chatFind.q && (
                    <button type="button" onClick={closeChatFind} aria-label="Clear search" title="Clear (Esc)"
                      className="grid h-6 w-6 place-items-center rounded-full text-slate-500 hover:bg-slate-100">
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
                    </button>
                  )}
                </div>
              </div>
              <div id="chat-actions" className="flex shrink-0 items-center gap-2 max-lg:w-full max-lg:flex-wrap max-lg:justify-end">
                <button onClick={toggleBookmark} aria-label={conv.bookmarked ? 'Remove bookmark' : 'Bookmark'} title={conv.bookmarked ? 'Remove bookmark' : 'Bookmark'} className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg border ${conv.bookmarked ? 'border-amber-300 bg-amber-50 text-amber-600' : 'border-slate-200 hover:bg-slate-50 text-slate-500'}`}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill={conv.bookmarked ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z"/></svg>
                </button>
                {/^(fb|ig):/.test(String(conv.id || '')) && (
                  <button onClick={openInMessenger} aria-label="Open in Facebook Messenger" title="Open in Facebook Messenger (Business Suite)"
                    className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-slate-200 text-blue-600 hover:border-blue-300 hover:bg-blue-50">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.36 2 2 6.13 2 11.7c0 2.91 1.19 5.44 3.14 7.17.16.14.26.35.27.57l.05 1.78c.02.57.6.94 1.12.71l1.99-.88c.17-.07.35-.09.53-.04.91.25 1.88.38 2.8.38 5.64 0 10-4.13 10-9.7C22 6.13 17.64 2 12 2zm6 7.46l-2.94 4.66c-.47.74-1.47.93-2.18.41l-2.34-1.75a.6.6 0 0 0-.72 0l-3.16 2.4c-.42.32-.97-.18-.69-.63l2.94-4.66c.47-.74 1.47-.93 2.18-.41l2.34 1.75c.21.16.51.16.72 0l3.16-2.4c.42-.32.97.18.69.63z"/></svg>
                  </button>
                )}
                <CallButton conv={conv} />
                {!isPhone() && (() => {
                  const fuOn = wsOn && (xvTab === 'followup' || xvTab === 'followup2')
                  return (
                    <button type="button" aria-label="Follow Up" title="Follow Up — schedule a message to this customer" aria-pressed={fuOn}
                      onClick={() => { const post = xvGroup === 'post'; setXvGroup(post ? 'post' : 'pre'); setXvTab(post ? 'followup2' : 'followup'); setAiOpen(true); setLeadOpen(false) }}
                      className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg border ${fuOn ? 'border-brand-300 bg-brand-50 text-brand-600' : 'border-slate-200 text-slate-500 hover:bg-slate-50'}`}>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>
                    </button>
                  )
                })()}
                <ShipbotToggle convId={conv.id} />
                <button onClick={assignToMe} title={conv.assigned_to ? `Assigned to ${conv.assigned_to}` : 'Assign to me'} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm font-semibold hover:bg-slate-50">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/></svg>
                  {conv.assigned_to && <span className="max-w-[80px] truncate text-xs">{conv.assigned_to.split(' ')[0]}</span>}
                </button>
                {/* phone: Lead Details + AI Supervisor apni line me, aadhi-aadhi chaudai */}
                <span aria-hidden="true" className="hidden max-sm:order-last max-sm:block max-sm:basis-full" />
                {/* Extended view me ye do button nahi — dayein khidki me sab tabs hain, aur tang chat header ka naam dab jata tha. */}
                {/* Computer (21 Nov 2026): dono ek hi khidki kholte hain — khidki band ho tabhi dikhte hain. */}
                {(wsOn ? false : isPhone() ? !leadOpen : true) && !zoomOn && (
                  <button onClick={openLeadPanel} title="Open Lead Details" className={v2 ? 'inline-flex shrink-0 items-center justify-center gap-1.5 kb-keep max-sm:order-last max-sm:basis-[calc(50%-0.25rem)] max-sm:grow max-sm:py-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50' : 'inline-flex shrink-0 items-center justify-center gap-1.5 kb-keep max-sm:order-last max-sm:basis-[calc(50%-0.25rem)] max-sm:grow max-sm:py-2 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-xs font-semibold text-sky-700 hover:bg-sky-100'}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M9 13h6M9 17h4"/></svg>
                    Lead Details
                  </button>
                )}
                {(wsOn ? false : isPhone() ? !aiOpen : true) && !zoomOn && (
                  <button onClick={openAiPanel} title="Open AI Supervisor" className={v2 ? 'inline-flex shrink-0 items-center justify-center gap-1.5 kb-keep max-sm:order-last max-sm:basis-[calc(50%-0.25rem)] max-sm:grow max-sm:py-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50' : 'inline-flex shrink-0 items-center justify-center gap-1.5 kb-keep max-sm:order-last max-sm:basis-[calc(50%-0.25rem)] max-sm:grow max-sm:py-2 rounded-lg border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-xs font-semibold text-violet-700 hover:bg-violet-100'}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>
                    AI Supervisor
                  </button>
                )}
                {/* phone-only: AI panel "open" hai lekin screen par chat dikh rahi hai — usi button
                    se AI panel par jaate hain. Desktop par ye button chhupa rehta hai. */}
                {aiOpen && !aiOnPhone && (
                  <button onClick={openAiPanel} title="Open AI Supervisor" className="hidden shrink-0 items-center justify-center gap-1.5 kb-keep max-sm:order-last max-sm:basis-[calc(50%-0.25rem)] max-sm:grow max-sm:py-2 rounded-lg border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-xs font-semibold text-violet-700 hover:bg-violet-100 max-lg:inline-flex">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>
                    AI Supervisor
                  </button>
                )}
                {/* Focus — chat aur AI Supervisor ko poora parda. Phone par chhupa hai:
                    wahan panel pehle se poori chaudai lete hain. */}
                {/* Naam ke saath, be-naam icon nahi: is qatar me pehle se chaar
                    icon hain aur paanchwa un me ghul jata tha. Shakl "Lead
                    Details" wali, taake qatar ek jaisi lage. Phone par chhupa —
                    wahan panel waise bhi poori chaudai lete hain. */}
                {/* Extended view (owner, 19 Nov 2026) — 6 Nov ko band hua tha, ab ilaj ke saath wapas. */}
                <button onClick={() => setZoom((v) => !v)} aria-pressed={zoomOn}
                  title={zoomOn ? 'Back to the normal layout (Esc)' : 'Extended view — chat plus the full customer workspace'}
                  className={`hidden shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold lg:inline-flex ${zoomOn ? 'border-brand-300 bg-brand-50 text-brand-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>
                  {zoomOn ? (
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 3v6H3M21 9h-6V3M3 15h6v6M15 21v-6h6"/></svg>
                  ) : (
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>
                  )}
                  {zoomOn ? 'Exit' : 'Extended view'}
                </button>
                <div className="relative">
                  <button onClick={() => setConvMenuOpen((o) => !o)} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-slate-200 hover:bg-slate-50" aria-label="More"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg></button>
                  {convMenuOpen && (
                    <>
                      <div className="fixed inset-0 z-10" onClick={() => setConvMenuOpen(false)} />
                      <div className="absolute right-0 top-full z-20 mt-1 w-44 overflow-hidden rounded-lg border border-slate-200 bg-white py-1 shadow-lg">
                        {/* Asli <a href download>, button nahi. Pehle JavaScript se
                            click karaya jata tha; Chrome aise "apne aap shuru hue"
                            download ko kabhi-kabhi chup-chaap rok deta hai (khaaskar
                            jab us site par pehle kai download ho chuke hon) — na error,
                            na request. Insaan ka apna click kabhi nahi ruk-ta. */}
                        <a href={currentConv ? `/api/conversations/${encodeURIComponent(currentConv.id)}/export.doc?t=${encodeURIComponent(getToken() || '')}` : undefined}
                          download={`${((currentConv?.name || 'chat').replace(/[^\w\- ]/g, '').trim().replace(/\s+/g, '_') || 'chat')}_chat.docx`}
                          onClick={() => { setConvMenuOpen(false); toast('Preparing the document…', 'info') }}
                          className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium text-slate-700 hover:bg-slate-50">
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                          Download chat (Word)
                        </a>
                        {can('cap:assign_chats') && currentConv && (
                          <button onClick={toggleMetaBlock} disabled={!String(currentConv.id).startsWith('fb:')}
                            title={String(currentConv.id).startsWith('fb:') ? (currentConv.meta_blocked ? `Blocked by ${currentConv.meta_blocked.by || 'an agent'}` : 'Block this person on Facebook') : 'Instagram has no block API — block from the Instagram app'}
                            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50">
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/></svg>
                            {currentConv.meta_blocked ? 'Unblock on Facebook' : 'Block on Facebook'}
                          </button>
                        )}
                        <button onClick={deleteLead} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm font-medium text-rose-600 hover:bg-rose-50">
                          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
                          Delete lead
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>
            {(() => {
              const hi = hdrInfo.cid === conv.id ? hdrInfo : {}
              const loc = [hi.city, hi.state].filter(Boolean).join(', ')
              const tz = hdrTz(hi.state)
              const agents = assigneeNames(conv)
              const first = hdrDate(conv.firstTs)
              const ic = 'text-slate-400'
              return (
                <div id="chat-info" className="mt-2 flex flex-wrap items-center gap-x-6 gap-y-1.5 whitespace-nowrap text-[13px] text-slate-600 max-lg:gap-x-4 max-lg:text-xs">
                  {first && (
                    <span className="inline-flex items-center gap-1.5" title="First message from this customer">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={ic}><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>
                      {first}
                    </span>
                  )}
                  {loc && (
                    <span className="inline-flex items-center gap-1.5" title="From the address in Lead Details">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={ic}><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
                      {loc}
                    </span>
                  )}
                  {hi.product && (
                    <span className="inline-flex items-center gap-1.5" title="Product the customer is after (Lead Details)">
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={ic}><path d="m12 2 10 5-10 5L2 7z"/><path d="m2 17 10 5 10-5M2 12l10 5 10-5"/></svg>
                      {hi.product}
                    </span>
                  )}
                  {tz && <HdrLocalTime tz={tz} />}
                  <span className="ml-auto inline-flex items-center gap-1.5 pl-2" title={agents.length ? `Assigned: ${agents.join(', ')}` : 'No agent assigned'}>
                    <span className="text-slate-500">Agents:</span>
                    {agents.length ? (
                      <span className="flex -space-x-1.5">
                        {agents.slice(0, 4).map((n, i) => (
                          <span key={n + i} title={n} className={`grid h-7 w-7 place-items-center rounded-full text-[10px] font-bold text-white ring-2 ring-white ${HDR_AGENT_BG[[...n].reduce((a, ch) => a + ch.charCodeAt(0), 0) % HDR_AGENT_BG.length]}`}>{hdrInitials(n)}</span>
                        ))}
                        {agents.length > 4 && <span className="grid h-7 w-7 place-items-center rounded-full bg-slate-200 text-[10px] font-bold text-slate-600 ring-2 ring-white">+{agents.length - 4}</span>}
                      </span>
                    ) : <span className="text-slate-400">Unassigned</span>}
                  </span>
                </div>
              )
            })()}
                  <div id="chat-meta" className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><span className={`grid h-4 w-4 place-items-center rounded-full ${conv.channelBg} text-white`}>{channelIcon(conv.channel)}</span> {conv.channel}</span>
                    {/* Wahi Lead No jo Leads page aur Vault me dikhta hai — agent ek hi number se customer dhoondh sake. */}
                    {/\d{6}/.test(String(conv.id || '')) && (
                      <span className="whitespace-nowrap rounded-md bg-slate-100 px-1.5 py-0.5 font-semibold tabular-nums text-slate-600" title="Lead number (same as the Leads page)">
                        LD-{String(conv.id).replace(/\D/g, '').slice(-6)}
                      </span>
                    )}
                    {(conv.from_ad || conv.ad_referral) && (
                      <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-sky-50 px-1.5 py-0.5 font-semibold text-sky-700 ring-1 ring-sky-200"
                        title={conv.ad_referral?.title ? `Came from the ad: ${conv.ad_referral.ad_name || conv.ad_referral.title}` : 'Meta says this customer replied to an ad'}>
                        📣 {conv.ad_referral?.headline || conv.ad_referral?.title || 'From ad'}{conv.ad_referral?.guess ? ' (likely)' : ''}
                      </span>
                    )}
                    {/* Khali ya "—" phone/company ab jagah nahi gherte (pehle sirf ek akela location icon dikhta tha). */}
                    {conv.phone && conv.phone !== '—' && <span className="whitespace-nowrap">{conv.phone}</span>}
                    {conv.company && conv.company !== '—' && (
                      <span className="inline-flex items-center gap-1 whitespace-nowrap"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg> {conv.company}</span>
                    )}
                    <FlagBadges allFlags={flags} canCold={coldViewer} value={Array.isArray(conv.tags) ? conv.tags : []} onChange={(next) => setConvTags(conv.id, next)} />
                  </div>
            </div>

            {/* phone par tabs scroll hote hain — pehle "Notes"/"Files" screen se bahar kat jaate the */}
            <nav id="chat-tabs" className="nice-scroll flex items-center gap-8 overflow-x-auto border-b border-slate-200 px-5 max-lg:gap-5 max-lg:px-3">
              {[['conversation','Conversation'],['customer','Customer Info'],['history','History'],['calls','Calls'],['notes','Notes']].map(([id, lbl]) => (
                <button key={id} onClick={() => setMidTab(id)} className={`whitespace-nowrap border-b-2 py-2.5 text-sm ${midTab === id ? 'border-brand-500 text-brand-600 font-semibold' : 'border-transparent text-slate-500 font-medium hover:text-slate-700'}`}>{lbl}</button>
              ))}
              {/* 30 Nov 2026: client files go straight to the Artwork Vault and are marked there. */}
              {currentConv && (
                <button type="button" onClick={() => navigate(`/ds-vault?chat=${encodeURIComponent(currentConv.id)}`)} title="This customer's files, in the Artwork Vault"
                  className="whitespace-nowrap border-b-2 border-transparent py-2.5 text-sm font-medium text-slate-500 hover:text-slate-700">Vault ↗</button>
              )}
              <button type="button" onClick={() => (chatFind.open ? closeChatFind() : openChatFind())} aria-label="Search in this chat" title="Search in this chat"
                className={`ml-auto grid h-8 w-8 shrink-0 place-items-center rounded-lg lg:hidden ${chatFind.open ? 'bg-brand-50 text-brand-600' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-700'}`}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
              </button>
            </nav>
            {chatFind.open && (
              <div id="chat-find" className="flex items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2 lg:hidden">
                <div className="relative min-w-0 flex-1">
                  <svg className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
                  <input ref={chatFindInput} type="search" value={chatFind.q} aria-label="Search messages in this chat"
                    onChange={(e) => setChatFind((f) => ({ ...f, q: e.target.value }))}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') { e.preventDefault(); closeChatFind() }
                      else if (e.key === 'Enter') { e.preventDefault(); chatFindGo(e.shiftKey ? -1 : 1) }
                    }}
                    placeholder={`Search messages with ${conv?.name || 'this customer'}…`}
                    className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20" />
                </div>
                <span className="shrink-0 text-xs font-semibold tabular-nums text-slate-500" aria-live="polite">
                  {chatFind.q.trim().length < 2 ? '' : chatFind.loading ? '…' : chatFind.hits.length ? `${chatFind.idx + 1} of ${chatFind.hits.length}` : 'No results'}
                </span>
                <button type="button" onClick={() => chatFindGo(1)} disabled={chatFind.idx >= chatFind.hits.length - 1} aria-label="Older match" title="Older (Enter)"
                  className="grid h-7 w-7 place-items-center rounded-md text-slate-600 hover:bg-slate-200 disabled:opacity-30">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="m18 15-6-6-6 6"/></svg>
                </button>
                <button type="button" onClick={() => chatFindGo(-1)} disabled={chatFind.idx <= 0} aria-label="Newer match" title="Newer (Shift+Enter)"
                  className="grid h-7 w-7 place-items-center rounded-md text-slate-600 hover:bg-slate-200 disabled:opacity-30">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="m6 9 6 6 6-6"/></svg>
                </button>
                <button type="button" onClick={closeChatFind} aria-label="Close search" className="grid h-7 w-7 place-items-center rounded-md text-slate-500 hover:bg-slate-200">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
                </button>
              </div>
            )}

            {midTab === 'conversation' && (
              <div className="flex min-h-0 flex-1 flex-col">
                {/* Rehnumai ki ittila chat ke sar par — toast 2 second me chala jata
                    hai aur agent us waqt customer ko likh raha hota hai; ye patti
                    parh lene tak rehti hai. */}
                {coachUnread > 0 && (
                  <button
                    type="button"
                    onClick={() => { openAiPanel(); setAiTab('coach') }}
                    className="mx-4 mt-3 flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-left text-sm text-amber-900 hover:bg-amber-100"
                  >
                    <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-amber-500 text-xs font-bold text-white">{coachUnread}</span>
                    <span className="min-w-0 truncate font-semibold">{(() => { const m = [...coach].reverse().find((x) => String(x.userId) !== String(currentUser()?.id)); return m ? `You have a message from ${m.userName}${m.role === 'supervisor' ? ' (Supervisor)' : ''}${m.body ? ` — ${m.body}` : ''}` : 'You have an internal message' })()}</span>
                    <span className="ml-auto shrink-0 text-xs font-medium text-amber-700">Open →</span>
                  </button>
                )}
                {/* Ad-referral banner (Meta jaisa): customer kis Click-to-Messenger ad se aaya. ✕ se dismiss. */}
                {conv?.ad_referral && !conv?.ad_referral_dismissed && (
                  <div className="mx-4 mt-3 flex items-start gap-3 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2.5">
                    {conv.ad_referral.thumbnail
                      ? <img src={conv.ad_referral.thumbnail} alt="" referrerPolicy="no-referrer" className="h-10 w-10 shrink-0 rounded-md object-cover ring-1 ring-sky-200" />
                      : <span className="grid h-10 w-10 shrink-0 place-items-center rounded-md bg-sky-100 text-sky-600 ring-1 ring-sky-200"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/></svg></span>}
                    <div className="min-w-0 flex-1 text-xs">
                      <div className="font-semibold text-slate-700">
                        {conv.ad_referral.guess ? 'Most likely a reply to ' : 'This chat contains a reply to '}
                        <span className="text-sky-700">{conv.ad_referral.headline || conv.ad_referral.title}</span>
                      </div>
                      {conv.ad_referral.body && (
                        <div className="mt-0.5 line-clamp-2 text-[11px] text-slate-500">{conv.ad_referral.body}</div>
                      )}
                      {conv.ad_referral.ad_name && conv.ad_referral.ad_name !== (conv.ad_referral.headline || conv.ad_referral.title) && (
                        <div className="mt-0.5 text-[10px] text-slate-400">Ad: {conv.ad_referral.ad_name}{conv.ad_referral.guess ? ' · worked out, not reported by Meta' : ''}</div>
                      )}
                      {conv.ad_referral.ad_id && (
                        <a href={`https://www.facebook.com/ads/library/?id=${encodeURIComponent(conv.ad_referral.ad_id)}`} target="_blank" rel="noreferrer" className="font-semibold text-sky-600 hover:underline">View ad</a>
                      )}
                    </div>
                    <button onClick={() => patchConv(conv.id, { ad_referral_dismissed: true })} title="Dismiss" aria-label="Dismiss"
                      className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-slate-400 hover:bg-white hover:text-slate-700">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                    </button>
                  </div>
                )}
                <div ref={chatRef} className="nice-scroll flex-1 overflow-y-auto bg-slate-50/40 px-4 py-4"
                  onScroll={(e) => {
                    const el = e.currentTarget
                    // Dibba chhota hua (keyboard) to ye agent ka scroll nahi — chipakna na todo.
                    const resized = chatBoxH.current && chatBoxH.current !== el.clientHeight
                    chatBoxH.current = el.clientHeight
                    // Neeche chipke rehna sirf tab jab agent sach me neeche ho.
                    if (!resized) stickBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120
                    if (moreOlder && !resized && el.scrollTop < 240) loadOlder()      // upar pahunche -> purane le aao
                  }}>
                  <div className="flex min-h-full flex-col justify-end">
                  {moreOlder && (
                    <div className="mb-2 flex justify-center">
                      <button onClick={loadOlder}
                        className="rounded-full bg-white px-3 py-1 text-[11px] font-semibold text-slate-500 shadow-sm ring-1 ring-slate-200 hover:text-slate-700">
                        ↑ Load older messages
                      </button>
                    </div>
                  )}
                  {/* Pehla jawab aane tak message ki shakal ke dhaanche — khali safed pane nahi. */}
                  {msgsLoading && !conv.messages.length && !pending.length && (
                    <div className="animate-pulse space-y-4" aria-label="Loading messages">
                      {[['in', 'w-48'], ['in', 'w-64'], ['out', 'w-56'], ['in', 'w-40'], ['out', 'w-72']].map(([dir, w], n) => (
                        dir === 'in' ? (
                          <div key={n} className="flex items-end gap-2">
                            <span className="h-8 w-8 shrink-0 rounded-full bg-slate-200" />
                            <span className={`h-10 ${w} max-w-[70%] rounded-2xl rounded-bl-md bg-slate-200`} />
                          </div>
                        ) : (
                          <div key={n} className="flex justify-end">
                            <span className={`h-10 ${w} max-w-[70%] rounded-2xl rounded-br-md bg-brand-100`} />
                          </div>
                        )
                      ))}
                      <p className="pt-1 text-center text-xs font-medium text-slate-400">Loading messages…</p>
                    </div>
                  )}
                  {!msgsLoading && !conv.messages.length && !pending.length && (
                    <div className="grid flex-1 place-items-center py-10 text-center">
                      <div>
                        <div className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-brand-50 text-brand-500">
                          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
                        </div>
                        <p className="mt-2 text-sm font-semibold text-slate-600">No messages yet</p>
                        <p className="text-xs text-slate-400">Say hello — your first message starts the conversation.</p>
                      </div>
                    </div>
                  )}
                  {[...conv.messages, ...pending.filter((pm) => !conv.messages.some((m) => String(m.id) === String(pm.id)))]
                    // ASLI message-time (ts) se sort — created_at re-ingest par badal jata hai, ts sthir rehta hai
                    .map((m, idx) => ({ m, idx, k: Number(m.ts) || Date.parse(m.created_at) || 0 }))
                    .sort((a, b) => (a.k - b.k) || (a.idx - b.idx))   // stable — recent hamesha neeche
                    .map(({ m }) => m)
                    .map((m, i, arr) => {
                    // Din badalne par date-divider (asli message-time se, hardcoded nahi).
                    const _k = Number(m.ts) || Date.parse(m.created_at) || 0
                    const _pk = i > 0 ? (Number(arr[i - 1].ts) || Date.parse(arr[i - 1].created_at) || 0) : 0
                    const _day = _k ? new Date(_k).toDateString() : null
                    const _divider = (_day && _day !== (_pk ? new Date(_pk).toDateString() : null))
                      ? <div className="sticky top-1 z-[5] my-3 flex justify-center"><span className="rounded-full bg-white/95 px-3 py-1 text-[11px] font-semibold text-slate-500 shadow-sm ring-1 ring-slate-200 backdrop-blur">{dayLabel(_k)}</span></div>
                      : null
                    // Ek hi bhejne wale ke lagataar message (5 minute ke andar) ek group hain — beech ki
                    // jagah kam, avatar sirf pehle par, "Sent by" sirf aakhri par. Pehle har message
                    // apna avatar aur poori jagah leta tha, chat bikhri hui aur lambi lagti thi.
                    const _same = (a, b) => !!a && !!b && a.dir === b.dir && (a.dir === 'in' || (a.dir === 'out' && (a.agent || '') === (b.agent || '')))
                    const _gap = (a, b) => Math.abs((Number(a.ts) || Date.parse(a.created_at) || 0) - (Number(b.ts) || Date.parse(b.created_at) || 0)) < 5 * 60 * 1000
                    const _nx = arr[i + 1]
                    const _nxDay = _nx ? new Date(Number(_nx.ts) || Date.parse(_nx.created_at) || 0).toDateString() : null
                    const gPrev = !_divider && i > 0 && _same(arr[i - 1], m) && _gap(arr[i - 1], m)
                    const gNext = !!_nx && _nxDay === _day && _same(m, _nx) && _gap(m, _nx)
                    // Reply ka hawala sirf id rakhta hai, tasveer ka naam nahi — isliye wo
                    // message isi list me dhoondh kar us ki pehli tasveer quote ko de dete hain.
                    const _quoted = m.reply_to?.id ? arr.find((x) => String(x.id) === String(m.reply_to.id)) : null
                    const _quotedImg = (_quoted?.attachments || []).find((a) => a?.type === 'image') || null
                    const _bubble = (() => {
                    // Meta Business Suite jab koi conversation assign karta hai to wo
                    // thread me apna note daal deta hai ("X assigned this conversation
                    // to Y"). Wo Meta se hamare paas OUTGOING message ban kar aata hai,
                    // isliye CRM me aisa lagta tha jaise humne wo customer ko bheja ho —
                    // andar ka staff ka naam saamne. Hum ise bhej nahi rahe; bas dikha
                    // rahe the. Ab ye beech me ek chhoti si line hai, message nahi.
                    if (m.dir === 'out' && AD_NOTE.test(m.text || '')) return (
                      <div key={m.id || i} className="mt-4 flex items-center justify-center">
                        <span className="inline-flex items-center gap-1.5 rounded-full bg-sky-50 px-3 py-1 text-[11px] font-semibold text-sky-700 ring-1 ring-sky-200">
                          📣 Came from an ad
                          <span className="font-normal text-sky-600/70">{fmtClock(m.ts, m.time)}</span>
                        </span>
                      </div>
                    )
                    if (m.dir === 'out' && ASSIGN_NOTE.test(m.text || '')) return (
                      <div key={m.id || i} className="mt-4 flex items-center justify-center">
                        <span className="rounded-full bg-slate-100 px-3 py-1 text-[11px] text-slate-500 ring-1 ring-slate-200">
                          {m.text}
                        </span>
                      </div>
                    )
                    if (m.dir === 'sys') return <div key={m.id || i} className="mt-6 flex items-center justify-center gap-2 text-xs text-slate-500"><span>{m.time}</span>·<span>{m.text}</span></div>
                    if (m.dir === 'in') return (
                      <div key={m.id || i} id={`m-${m.id}`} onClick={(e) => onBubbleTap(e, m)} className={`group flex items-start gap-2 max-lg:flex-wrap ${gPrev ? 'mt-1' : 'mt-4'} ${hlMsg === String(m.id) || findHl === String(m.id) ? 'rounded-xl bg-amber-100/80 ring-2 ring-amber-300 transition' : ''}`}>
                        {gPrev
                          ? <span className="h-8 w-8 shrink-0" aria-hidden="true" />
                          : <ConvAvatar url={conv.avatarUrl} bg={conv.avatarBg} initials={conv.initials} className="mt-1 h-8 w-8 text-xs" />}
                        <div className="flex max-w-[min(90%,42rem)] flex-col items-start">
                          <div className={`rounded-2xl bg-white px-4 py-2.5 text-sm shadow-sm ring-1 ring-slate-100 ${gPrev ? 'rounded-tl-lg' : 'rounded-tl-md'}`}>
                            <ReplyQuote q={m.reply_to} img={_quotedImg} tone="in" /><MsgAttachments items={m.attachments} /><MsgText text={m.text} hl={chatFindQ} />
                            {!(m.attachments || []).length && firstLink(m.text) && <LinkPreview url={firstLink(m.text)} tone="in" conversationId={currentId} />}
                            <div className="mt-1 text-[10px] text-slate-400">{fmtClock(m.ts, m.time)}</div>
                          </div>
                          <TranslateLine text={m.text} />
                          <ReactionChips reactions={m.reactions} />
                          {(m.attachments || []).some((a) => a?.type === 'image') && <AutoMockupCard m={m} am={autoMk} openMockups={() => openLeadPanel('mockups')} toast={toast} />}
                        </div>
                        {msgTools(m)}
                      </div>
                    )
                    if (m.dir === 'note') return (
                      <div key={m.id || i} className="mt-4 flex items-start justify-end gap-2">
                        <div className="max-w-[min(90%,42rem)] rounded-2xl rounded-tr-md bg-amber-50 px-4 py-2.5 text-sm text-amber-900 shadow-sm ring-1 ring-amber-200">
                          <div className="mb-1 inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wide text-amber-700">📝 Internal note{m.agent ? ` · ${m.agent}` : ''}</div>
                          <div><MsgText text={m.text} /></div>
                          <div className="mt-1 text-right text-[10px] text-amber-700/70">{fmtClock(m.ts, m.time)}</div>
                        </div>
                      </div>
                    )
                    const failed = m._status === 'failed'
                    const sending = m._status === 'sending'
                    return (
                      <div key={m.id || i} id={`m-${m.id}`} onClick={(e) => onBubbleTap(e, m)} className={`group flex flex-col items-end ${gPrev ? 'mt-1' : 'mt-4'} ${hlMsg === String(m.id) || findHl === String(m.id) ? 'rounded-xl bg-amber-100/80 ring-2 ring-amber-300 transition' : ''}`}>
                        <div className="flex items-start justify-end gap-2 max-lg:flex-wrap">
                          {msgTools(m)}
                          <div className={`max-w-[min(90%,42rem)] rounded-2xl px-4 py-2.5 text-sm shadow-sm ${gPrev ? 'rounded-tr-lg' : 'rounded-tr-md'} ${failed ? 'bg-rose-50 text-rose-900 ring-1 ring-rose-200' : 'bg-brand-600 text-white'}`}>
                            <ReplyQuote q={m.reply_to} img={_quotedImg} tone="out" /><MsgAttachments items={m.attachments} /><MsgText text={m.text} hl={chatFindQ} />
                            {!(m.attachments || []).length && firstLink(m.text) && <LinkPreview url={firstLink(m.text)} tone="out" conversationId={currentId} />}
                            <div className={`mt-1 flex items-center justify-end gap-1 text-[10px] ${failed ? 'text-rose-500' : 'text-white/70'}`}>
                              {fmtClock(m.ts, m.time)}
                              {sending
                                ? <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="animate-spin text-white/70"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>
                                : failed
                                ? <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#e11d48" strokeWidth="2.5"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></svg>
                                : m.receipt === 'sent'
                                ? <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-label="Sent"><title>Sent</title><polyline points="20 6 9 17 4 12"/></svg>
                                : <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={m.receipt === 'read' ? '#60c8ff' : 'currentColor'} strokeWidth={m.receipt === 'read' ? 2.75 : 2} strokeLinecap="round" strokeLinejoin="round" aria-label={m.receipt === 'read' ? 'Seen' : 'Delivered'}><title>{m.receipt === 'read' ? (m.seen_at ? `Seen ${new Date(m.seen_at).toLocaleString()}` : 'Seen') : m.receipt === 'delivered' ? 'Delivered' : 'Sent'}</title><polyline points="20 6 9 17 4 12"/><polyline points="22 11 13 20"/></svg>}
                            </div>
                          </div>
                          {gPrev
                            ? <span className="h-8 w-8 shrink-0" aria-hidden="true" />
                            : <span className="mt-1 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-600 text-[10px] font-bold text-white" title={m.agent || ''}>
                                {m.agent ? m.agent.split(/\s+/).map(w => w[0]).join('').slice(0,2).toUpperCase() : 'M'}
                              </span>}
                        </div>
                        {m.agent && !gNext && <div className="mr-10 mt-0.5 text-[10px] font-semibold text-slate-500">Sent by {m.agent}</div>}
                        <ReactionChips reactions={m.reactions} />
                        {failed && (
                          <div className="mr-10 mt-0.5 flex items-center gap-2 text-[10px] font-semibold text-rose-600">
                            <span>Failed to send{m._error ? ` — ${m._error}` : ''}</span>
                            <button onClick={() => retrySend(m)} className="rounded border border-rose-300 px-1.5 py-0.5 hover:bg-rose-50">Retry</button>
                          </div>
                        )}
                      </div>
                    )
                    })()
                    return _divider ? <Fragment key={`g${m.id || i}`}>{_divider}{_bubble}</Fragment> : _bubble
                  })}
                  </div>
                </div>

                {/* Kaam kis cheez par ruka hai. Ye teen baatein Lead panel ke neeche bhi
                    hoti hain, magar agent likhta yahan hai — aur phone par panel ek alag
                    screen par hai, to wahan ye nazar hi nahi aati thin. Chip dabane se
                    panel khul jata hai. Kuch ruka na ho to patti aati hi nahi. */}
                {blockers.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 border-t border-amber-100 bg-amber-50/70 px-4 py-1.5">
                    <span className="text-[10px] font-bold uppercase tracking-wide text-amber-800">Before this can ship</span>
                    {blockers.map((b) => (
                      <button key={b.key} onClick={() => openLeadPanel(b.tab)}
                        title={b.tab ? `Open the ${b.label} field` : 'Open Lead Details'}
                        className={`rounded-full px-2.5 py-1 text-[11px] font-semibold max-lg:py-1.5 ${b.level === 'block' ? 'bg-rose-100 text-rose-800 hover:bg-rose-200' : 'bg-amber-200/70 text-amber-900 hover:bg-amber-200'}`}>
                        {b.label}
                      </button>
                    ))}
                  </div>
                )}

                <div className="border-t border-slate-200 bg-white px-4 py-2">
                  {replyTo && mode === 'reply' && (
                    <div className="mb-2 flex items-start gap-2 rounded-lg border-l-2 border-brand-400 bg-brand-50 px-3 py-1.5 text-xs">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 shrink-0 text-brand-500"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg>
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-brand-700">Replying to {replyTo.dir === 'in' ? (currentConv?.name || 'Customer') : 'yourself'}</div>
                        <div className="truncate text-slate-500">{replyTo.hasImage ? '📷 ' : ''}{replyTo.text || 'Photo'}</div>
                      </div>
                      <button onClick={() => setReplyTo(null)} onPointerDown={keepComposerFocus} onMouseDown={keepComposerFocus} title="Cancel reply" className="grid h-5 w-5 max-lg:h-8 max-lg:w-8 shrink-0 place-items-center rounded-full text-slate-400 hover:bg-white hover:text-rose-600">×</button>
                    </div>
                  )}
                  {attachQueue.length > 0 && (
                    <div className="mb-2 flex flex-wrap gap-2">
                      {attachQueue.map((it) => (
                        <div key={it.id} className="group relative">
                          {it.isImg
                            ? <img src={it.dataUrl} alt={it.name} className="h-16 w-16 rounded-lg object-cover ring-1 ring-slate-200" />
                            : <div className="grid h-16 w-16 place-items-center rounded-lg bg-slate-100 px-1 text-center text-[9px] font-semibold text-slate-500 ring-1 ring-slate-200">📎 {it.name.slice(0, 14)}</div>}
                          <button onClick={() => setAttachQueue((q) => q.filter((x) => x.id !== it.id))} title="Remove"
                            className="absolute -right-1.5 -top-1.5 grid h-5 w-5 max-lg:h-7 max-lg:w-7 place-items-center rounded-full bg-slate-700 text-[11px] font-bold text-white shadow hover:bg-rose-600">×</button>
                        </div>
                      ))}
                    </div>
                  )}
                  {/* AI suggested reply — Meta-jaisa. Box ke upar hamesha ek suggestion affordance:
                      reply ready -> "Click to fill" card | ban raha -> generating | kuch pending nahi -> "Suggest a reply" button */}
                  {/* 24 Nov 2026 (owner): composer ke upar wali AI suggestion patti abhi ke liye hata di. Wapas lane ke liye AI_SUGGEST_BAR = true. */}
                  {AI_SUGGEST_BAR && mode === 'reply' && currentId && !aiSuggestOff && (
                    aiReply.text && draft.trim() !== aiReply.text.trim() ? (
                      <div className="mb-2 overflow-hidden rounded-xl border border-violet-200 bg-violet-50/70">
                        <div className="flex items-center gap-2 border-b border-violet-100 px-3 py-1.5">
                          <span className="text-[11px] font-bold text-violet-700">✨ AI · Suggested reply · Click to fill</span>
                          <button onClick={() => genAiReply(true)} onPointerDown={keepComposerFocus} onMouseDown={keepComposerFocus} disabled={aiReply.loading} title="Regenerate" className="ml-auto max-lg:px-2 max-lg:py-1 max-lg:text-base text-xs font-semibold text-violet-600 hover:text-violet-800 disabled:opacity-50">{aiReply.loading ? '…' : '↻'}</button>
                          <button onClick={() => setAiSuggestOff(true)} onPointerDown={keepComposerFocus} onMouseDown={keepComposerFocus} title="Dismiss" className="grid h-5 w-5 max-lg:h-8 max-lg:w-8 place-items-center rounded-full text-violet-400 hover:bg-white hover:text-rose-600">×</button>
                        </div>
                        <button id="ai-suggest-text" onClick={fillFromAi} onPointerDown={keepComposerFocus} onMouseDown={keepComposerFocus} title="Click to fill the message box" className="block w-full px-3 py-2 text-left text-sm leading-snug text-slate-700 hover:bg-white">{aiReply.text}</button>
                      </div>
                    ) : aiReply.loading ? (
                      <div className="mb-2 flex items-center gap-2 rounded-xl border border-violet-200 bg-violet-50/70 px-3 py-2 text-[12px] font-semibold text-violet-700">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="animate-spin"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>
                        ✨ Generating AI suggested reply…
                      </div>
                    ) : (!aiReply.text && draft.trim() === '') ? (
                      <button onClick={() => genAiReply(true)} className="mb-2 flex w-full items-center gap-2 rounded-xl border border-dashed border-violet-300 bg-violet-50/40 px-3 py-2 text-left text-[12px] font-semibold text-violet-700 hover:bg-violet-50">
                        ✨ AI · Suggest a reply
                        <span className="ml-auto text-[11px] font-medium text-violet-500">click →</span>
                      </button>
                    ) : null
                  )}
                  {/* Likhne ki jagah aur us ke buttons ek hi dibba — pehle alag-alag tukde lagte the.
                      Note likhte waqt dibba peela: galti se customer ko note na chala jaye. */}
                  {slashOpen && (
                    <div className="relative h-0">
                      <div className="nice-scroll absolute bottom-1 left-0 right-0 z-30 max-h-80 overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-xl">
                        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-[11px] font-semibold text-slate-500">
                          <span>⚡ Instant Replies — click to send</span>
                          <span className="max-lg:hidden">↑↓ · Enter · Esc</span>
                        </div>
                        {!qrList ? (
                          <div className="px-3 py-3 text-xs text-slate-400">Loading…</div>
                        ) : !qrMatches.length ? (
                          <div className="px-3 py-3 text-xs text-slate-500">No instant reply matches “{slashQuery}”.</div>
                        ) : qrMatches.map((q, i) => (
                          <button key={q.id} type="button" disabled={qrBusy}
                            onPointerDown={keepComposerFocus} onMouseDown={keepComposerFocus}
                            onMouseEnter={() => setQrPick(i)} onClick={() => sendQuickReply(q)}
                            className={`flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left disabled:opacity-60 ${i === qrPick ? 'bg-brand-50' : 'hover:bg-slate-50'}`}>
                            {q.has_image && (
                              <img src={`/api/quick-replies/${q.id}/image?t=${encodeURIComponent(getToken() || '')}`} alt=""
                                className="h-10 w-10 shrink-0 rounded-md object-cover ring-1 ring-slate-200" />
                            )}
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center gap-1.5">
                                <span className="truncate text-sm font-semibold text-slate-800">{q.label || 'Instant reply'}</span>
                                {q.category && <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">{q.category}</span>}
                              </span>
                              <span className="line-clamp-2 text-xs text-slate-500">{fillReply(q.body, currentConv)}</span>
                            </span>
                            <span className="shrink-0 self-center whitespace-nowrap text-[11px] font-semibold text-brand-600">
                              {qrBusy && i === qrPick ? 'Sending…' : 'Send ➤'}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {typingNames(currentId) && (
                    <div role="status" aria-live="polite" className="mb-1.5 flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 ring-1 ring-amber-200">
                      <span className="inline-flex items-end gap-0.5" aria-hidden="true">
                        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-amber-500" />
                        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-amber-500" style={{ animationDelay: '150ms' }} />
                        <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-amber-500" style={{ animationDelay: '300ms' }} />
                      </span>
                      {typingNames(currentId)} typing a reply to this customer — check before you reply.
                    </div>
                  )}
                  <textarea ref={draftRef} rows="2" value={draft} onChange={(e) => { const v = e.target.value; setDraft(v); if (mode !== 'note' && v.trim()) pingTyping(currentId); else stopTyping() }} onKeyDown={onKeyDown} onPaste={onPaste}
                    placeholder={mode === 'note' ? 'Write an internal note — only your team sees this' : isPhone() ? 'Type a message…  ( / for instant replies)' : 'Type a message…  / for instant replies · Enter to send · Shift+Enter for a new line · Ctrl+V to paste an image'}
                    className={`peer nice-scroll block w-full resize-none overflow-y-auto rounded-t-xl border border-b-0 px-3.5 pb-1 pt-2.5 text-sm outline-none transition-colors ${mode === 'note' ? 'border-amber-300 bg-amber-50/60 placeholder:text-amber-600/60 focus:border-amber-400' : 'border-slate-200 bg-white focus:border-brand-400'}`}></textarea>
                  <input ref={fileInputRef} type="file" onChange={onFileChosen} className="hidden" accept="image/*,application/pdf,.doc,.docx,.txt,.ai,.psd,.eps,.zip" />
                  <div className={`flex items-center justify-between gap-2 rounded-b-xl border border-t-0 px-2 pb-2 pt-1 transition-colors ${mode === 'note' ? 'border-amber-300 bg-amber-50/60 peer-focus:border-amber-400' : 'border-slate-200 bg-white peer-focus:border-brand-400'}`}>
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 text-slate-500 max-sm:gap-x-1.5">
                      <div className="inline-flex shrink-0 rounded-lg bg-slate-100 p-0.5 text-xs font-semibold">
                        <button onClick={() => setMode('reply')} onPointerDown={keepComposerFocus} onMouseDown={keepComposerFocus} className={`rounded-md px-2.5 py-1 max-lg:py-1.5 ${mode === 'reply' ? 'bg-white text-brand-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>Reply</button>
                        <button onClick={() => setMode('note')} onPointerDown={keepComposerFocus} onMouseDown={keepComposerFocus} className={`rounded-md px-2.5 py-1 max-lg:py-1.5 ${mode === 'note' ? 'bg-white text-amber-600 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>Note</button>
                      </div>
                      {mode === 'reply' && (
                        <button onClick={onPickFile} disabled={attachBusy} title="Attach a file / image" className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 max-lg:py-2 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50">
                          {attachBusy
                            ? <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="animate-spin"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>
                            : <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>}
                          <span className="max-sm:hidden">Attach</span>
                        </button>
                      )}
                      {mode === 'reply' && (
                        <button onClick={() => setArtOpen(true)} disabled={!currentId} title="Send an artwork from NextCloud"
                          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-fuchsia-200 bg-fuchsia-50 px-2.5 py-1.5 max-lg:py-2 text-xs font-semibold text-fuchsia-700 hover:bg-fuchsia-100 disabled:opacity-50">
                          🎨<span className="max-sm:hidden"> Artwork</span>
                        </button>
                      )}
                      <button onClick={fixDraft} onPointerDown={keepComposerFocus} onMouseDown={keepComposerFocus} disabled={!draft.trim() || fixBusy}
                        title="Fix spelling and grammar (AI). Prices, sizes and names stay as you wrote them."
                        className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 max-lg:py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50">
                        {fixBusy ? <span className="h-3 w-3 animate-spin rounded-full border-2 border-emerald-600 border-t-transparent" /> : '✓'}<span className="max-sm:hidden"> {fixBusy ? 'Fixing…' : 'Fix'}</span>
                      </button>
                      {fixUndo && draft === fixUndo.after && (
                        <button onClick={() => { setDraft(fixUndo.before); setFixUndo(null) }} onPointerDown={keepComposerFocus} onMouseDown={keepComposerFocus}
                          title="Put back what you wrote" className="shrink-0 whitespace-nowrap rounded-lg px-2 py-1.5 text-xs font-semibold text-slate-500 underline hover:text-slate-800">Undo fix</button>
                      )}
                      {fixNote && <span role="status" className="min-w-0 truncate text-[11px] text-slate-500">{fixNote}</span>}
                    </div>
                    <button onClick={doSend} onPointerDown={keepComposerFocus} onMouseDown={keepComposerFocus} className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl bg-brand-600 px-4 py-1.5 max-lg:py-2 max-sm:px-3 text-sm font-semibold text-white shadow-sm hover:bg-brand-700">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>
                      {/* 320px wale chhote iPhone par label ki jagah nahi — sirf nishan, warna Send 🎨 par chadh jata */}
                      <span className="max-[359px]:hidden">Send</span>{attachQueue.length > 0 ? ` (${attachQueue.length})` : ''}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {midTab === 'customer' && (
              <div className="nice-scroll min-h-0 flex-1 overflow-y-auto px-6 py-5">
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="mb-3 flex items-center justify-between"><h4 className="text-sm font-bold">Contact Information</h4><button className="text-xs font-semibold text-brand-600 hover:text-brand-700">Edit</button></div>
                  <dl className="space-y-2.5 text-sm">
                    <div className="flex justify-between"><dt className="text-slate-500">Full Name</dt><dd className="font-medium">{conv.name}</dd></div>
                    <div className="flex justify-between"><dt className="text-slate-500">Phone</dt><dd className="font-medium">{conv.phone}</dd></div>
                    <div className="flex justify-between"><dt className="text-slate-500">Channel</dt><dd className="font-medium">{conv.channel}</dd></div>
                    <div className="flex justify-between"><dt className="text-slate-500">Company</dt><dd className="font-medium">{conv.company}</dd></div>
                    <div className="flex justify-between"><dt className="text-slate-500">Status</dt><dd className="font-semibold">{conv.status}</dd></div>
                  </dl>
                </div>
              </div>
            )}

            {midTab === 'history' && <HistoryTab conv={conv} />}
            {midTab === 'notes' && <NotesTab conv={conv} onAddNote={addNote} />}
            {midTab === 'files' && <FilesTab conv={conv} /> /* tab hidden 30 Nov 2026; kept for a saved midTab */}
            {midTab === 'calls' && <CallsTab conv={conv} />}
            </>)}
          </div>

          <div id="resize-ai" className="resize-handle" role="separator" aria-orientation="vertical" title="Drag to resize · double-click to reset"
            onPointerDown={(e) => zoomOn
              ? startDrag(e, '--col-xvchat', 300, Math.round((panelsRef.current?.clientWidth || 1200) * 0.6), false, 'w-col-xvchat', document.getElementById('panel-chat')?.getBoundingClientRect().width)
              : startDrag(e, '--col-ai', 300, Math.min(720, chatRoom(wsNormal ? '#xv-panel' : '#ai-panel')), true, wsNormal ? 'w-col-xv' : 'w-col-ai')}
            onDoubleClick={zoomOn ? dblResetVar('--col-xvchat', 'w-col-xvchat') : wsNormal ? () => { lsDel('w-col-xv'); setWsReset((n) => n + 1) } : dblResetVar('--col-ai', 'w-col-ai')}></div>

          {/* ===== Right panel: Lead Details OR AI Supervisor (ek waqt me ek) ===== */}
          {(() => { const right = (wsOn ? !xvAi : leadOpen) ? (wsOn ? xvBody() : (
            <LeadPanel conv={conv} jumpTo={leadJump} onClose={() => setLeadOpen(false)} />
          )) : (
          <aside id="ai-panel" className={`flex h-full flex-col overflow-hidden bg-white ${wsOn ? '' : 'border-l border-slate-200'}`}>
            {!wsOn && (
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <div className="flex items-center gap-2">
                <span className="grid h-7 w-7 place-items-center rounded-lg bg-gradient-to-br from-violet-500 to-fuchsia-600 text-white">✨</span>
                <h3 className="text-sm font-bold">AI Supervisor</h3>
                <span className="rounded-md bg-violet-50 px-1.5 py-0.5 text-[10px] font-semibold text-violet-700">Beta</span>
              </div>
              <div className="flex items-center gap-2">
                <button onClick={analyze} disabled={ai.loading || !currentId} title="Analyze this conversation with AI"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50">
                  {ai.loading ? 'Analyzing…' : ai.analysis ? '↻ Re-analyze' : '✨ Analyze'}
                </button>
                <button onClick={() => setAiOpen(false)} className="grid h-8 w-8 place-items-center rounded-lg hover:bg-slate-100" aria-label="Close">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                </button>
              </div>
            </div>
            )}
            {ai.error && <div className="border-b border-rose-100 bg-rose-50 px-5 py-2 text-xs text-rose-700">{ai.error}</div>}

            {!wsOn && (
            <nav className="nice-scroll flex items-center gap-3.5 overflow-x-auto border-b border-slate-200 px-4 text-[13px]">
              {[['coach','Supervisor'],['instant','Instant Replies'],['responses','Responses'],['translate','Translation'],['summary','Summary'],['actions','Actions'],['designer','Designer Jobs'],['intent','Intent & Insights']].map(([id, lbl]) => (
                <button
                  key={id}
                  onClick={() => setAiTab(id)}
                  className={`shrink-0 whitespace-nowrap border-b-2 py-2.5 ${aiTab === id ? 'border-brand-500 text-brand-600 font-semibold' : 'border-transparent text-slate-500 font-medium hover:text-slate-700'}`}
                >
                  {lbl}
                  {id === 'coach' && coachUnread > 0 && (
                    <span className="ml-1.5 rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-white">{coachUnread}</span>
                  )}
                </button>
              ))}
            </nav>
            )}

            <div className="nice-scroll flex-1 overflow-y-auto px-5 py-4">
              {aiTab === 'coach' && (
                <div className="-mx-5 -my-4 flex h-[calc(100%+2rem)] min-h-[320px] flex-col">
                  <InternalChatHeader cid={currentId} assignedIds={coachMeta.assigned} canOpen={coachMeta.canOpen} onTag={(p) => putTag(p, false)}
                    mode={coachMode} onMode={(m) => { setCoachMode(m); if (m === 'group') setCoachTo(null) }} dmTo={coachTo} onPickDm={(p) => setCoachTo((cur) => (cur === p.id ? null : p.id))} onResize={() => {
                    const box = coachEndRef.current?.parentElement   // purana parh raha ho to na kheencho
                    if (box && box.scrollHeight - box.scrollTop - box.clientHeight < 200) box.scrollTop = box.scrollHeight
                  }} />
                  <div className="nice-scroll min-h-0 flex-1 space-y-2 overflow-y-auto px-4 py-3">
                    {!coach.length && (
                      <p className="pt-8 text-center text-sm text-slate-400">
                        Guide the agent here while they keep talking to the customer. Text, voice or a file — the customer never sees any of it.
                      </p>
                    )}
                    {coach.map((m) => {
                      const mine = String(m.userId) === String(currentUser()?.id)
                      return (
                        <div key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                          <div className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm ${mine ? 'bg-brand-500 text-white' : m.role === 'supervisor' ? 'bg-amber-50 text-slate-800 ring-1 ring-amber-200' : 'bg-slate-100 text-slate-800'}`}>
                            {m.toUserId && (
                              <div className={`mb-0.5 text-[10px] font-bold uppercase tracking-wide ${mine ? 'text-white/80' : 'text-brand-700'}`}>🔒 {mine ? `DM to ${m.toName}` : 'DM to you'}</div>
                            )}
                            {!mine && (
                              <div className={`mb-0.5 text-[11px] font-semibold ${m.role === 'supervisor' ? 'text-amber-700' : 'text-slate-500'}`}>
                                {m.userName}{m.role === 'supervisor' ? ' · Supervisor' : ''}
                              </div>
                            )}
                            {m.kind === 'audio' && m.data && <audio controls src={m.data} className="mb-1 w-full max-w-[240px]" />}
                            {m.kind === 'file' && m.data && (
                              (m.fileType || '').startsWith('image/')
                                ? <a href={m.data} target="_blank" rel="noreferrer"><img src={m.data} alt={m.fileName || ''} className="mb-1 max-h-48 rounded-lg" /></a>
                                : <a href={m.data} download={m.fileName || 'file'} className={`mb-1 flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs ${mine ? 'bg-white/15' : 'bg-white'}`}>
                                    <span>📎</span><span className="truncate">{m.fileName || 'file'}</span>
                                  </a>
                            )}
                            {m.body && <div className="whitespace-pre-wrap break-words">{withTags(m.body, mine)}</div>}
                            <div className={`mt-0.5 text-right text-[10px] ${mine ? 'text-white/70' : 'text-slate-400'}`}>
                              {new Date(m.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
                              {mine && <SeenMark m={m} reads={coachMeta.reads} detail={m.id === coachMineLast} />}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                    <div ref={coachEndRef} />
                  </div>

                  {coachFile && (
                    <div className="mx-4 mb-1 flex items-center gap-2 rounded-lg bg-slate-100 px-2 py-1.5 text-xs text-slate-600">
                      <span className="truncate">{coachFile.kind === 'audio' ? '🎤 Voice note' : `📎 ${coachFile.fileName}`}</span>
                      <button type="button" className="ml-auto text-slate-400 hover:text-rose-600" onClick={() => setCoachFile(null)}>✕</button>
                    </div>
                  )}
                  {tagList.length > 0 && (
                    <div role="listbox" aria-label="Tag someone" className="mx-3 mb-1 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg">
                      {tagList.map((p, i) => (
                        <button key={p.id} type="button" role="option" aria-selected={i === tagPick} onMouseDown={(e) => { e.preventDefault(); putTag(p, true) }}
                          className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm ${i === tagPick ? 'bg-brand-50 text-brand-800' : 'text-slate-700 hover:bg-slate-50'}`}>
                          <span className={`h-2 w-2 shrink-0 rounded-full ${p.status === 'online' ? 'bg-emerald-500' : p.status === 'away' ? 'bg-amber-400' : 'bg-slate-300'}`} />
                          <span className="font-semibold">{p.name}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {coachMode === 'group' && taggedNow.length > 0 && (
                    <div className="mx-4 mb-1 text-[11px] text-brand-700">Mentioned: <b>{taggedNow.map((p) => p.name).join(', ')}</b> · everyone on this chat sees it</div>
                  )}
                  <div className="flex items-end gap-1.5 border-t border-slate-200 px-3 py-2.5">
                    <input ref={coachFileRef} type="file" className="hidden" onChange={onCoachFile} />
                    <button type="button" title="Mention someone — everyone on this chat still sees it" onClick={() => { setCoachText((t) => `${t}${t && !/\s$/.test(t) ? ' ' : ''}@`); setTagPick(0); setTimeout(() => coachTaRef.current?.focus(), 0) }}
                      disabled={!taggable.length} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-base font-bold text-brand-600 hover:bg-brand-50 disabled:opacity-40">@</button>
                    <button type="button" title="Attach an image or file" onClick={() => coachFileRef.current?.click()}
                      className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-slate-500 hover:bg-slate-100">📎</button>
                    <button type="button" title={coachRec ? 'Stop recording' : 'Record a voice note'} onClick={coachRec ? coachStopRec : coachStartRec}
                      className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${coachRec ? 'bg-rose-100 text-rose-600' : 'text-slate-500 hover:bg-slate-100'}`}>
                      {coachRec ? '■' : '🎤'}
                    </button>
                    <textarea
                      ref={coachTaRef}
                      rows={1}
                      value={coachText}
                      onChange={(e) => { setCoachText(e.target.value); setTagPick(0) }}
                      onKeyDown={(e) => {
                        if (tagList.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setTagPick((i) => (i + (e.key === 'ArrowDown' ? 1 : tagList.length - 1)) % tagList.length); return }
                        if (tagList.length && (e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) { e.preventDefault(); putTag(tagList[Math.min(tagPick, tagList.length - 1)], true); return }
                        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); coachSend() }
                      }}
                      placeholder={coachRec ? 'Recording…' : coachMode === 'dm' ? (coachTo ? `DM to ${(teamPeople.find((p) => p.id === coachTo) || {}).name || 'them'} — only they see it` : 'Pick a person above for the DM') : 'Message the group — type @ to mention someone. The customer never sees this'}
                      className="nice-scroll max-h-24 flex-1 resize-none rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-brand-400"
                    />
                    <button type="button" onClick={coachSend} disabled={coachBusy || (!coachText.trim() && !coachFile)}
                      className="shrink-0 rounded-xl bg-brand-500 px-3.5 py-2 text-sm font-semibold text-white disabled:opacity-50">Send</button>
                  </div>
                </div>
              )}

              {/* Owner 1 Dec 2026: wahi naya Instant Replies (tabs · sub-categories · tick · neeche buttons) yahan bhi — phone par yahi khulta hai */}
              {aiTab === 'instant' && (
                <div className="-mx-5 -my-4">
                  <div className="flex items-center justify-between gap-2 px-3 pt-3">
                    <h4 className="text-sm font-bold text-slate-800">⚡ Instant Replies</h4>
                    <Link to="/settings?tab=replies" title="Add, edit and reorder these in Settings"
                      className="shrink-0 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">⚙ Manage</Link>
                  </div>
                  <XvInstantReplies conv={conv}
                    onSendText={async (text) => { const keep = draft; await sendMessage(String(text || ''), 'reply'); setDraft(keep); backToChatOnPhone() }}
                    onInsertDraft={(t) => { setDraft(String(t || '')); backToChatOnPhone() }} />
                </div>
              )}
              {false && <InstantRepliesTab conv={conv}
                onSendReply={async (text) => { const r = await sendMessage(text, 'reply'); backToChatOnPhone(); return r }}
                onSendImage={async (dataUrl, name, caption) => { const r = await sendAssetImage(dataUrl, name, caption); backToChatOnPhone(); return r }} />}
              {aiTab === 'responses' && <ResponsesTab onSendReply={(text) => sendMessage(text, 'reply')} onSendImage={sendAssetImage} conv={conv} reply={aiReply.text} setReply={(t) => setAiReply((s) => ({ ...s, text: t }))} info={aiReply.info} loading={aiReply.loading} onGenerate={genAiReply} />}
              {aiTab === 'translate' && <TranslationTab onSendReply={(text) => sendMessage(text, 'reply')} incoming={incomingList} />}
              {aiTab === 'summary' && <SummaryTab conv={conv} msgCount={messages.length} />}
              {aiTab === 'actions' && <ActionsTab ai={ai} onAnalyze={analyze} />}
              {aiTab === 'designer' && <DesignerTab conv={conv} />}
              {aiTab === 'intent' && <IntentTab ai={ai} onAnalyze={analyze} conv={conv} />}
            </div>
          </aside>
          )
          if (!wsOn) return right
          return (
            <ExtendedPanel conv={conv} group={xvGroup} tab={xvCur[0]} sub={xvSubId}
              persist={leadMount ? (
                <div key={currentId} className={xvLeadTab && !xvKind.off ? 'h-full' : 'hidden'}>
                  <LeadPanel conv={conv} jumpTo={xvJump} embedded onClose={() => {}} onTabChange={onLeadTab} />
                </div>) : null}
              onGroup={(g) => { setXvGroup(g); setXvTab(XV[g][0][0]) }} onTab={setXvTab}
              onSub={(id) => setXvSub((m) => ({ ...m, [xvCur[0]]: id }))} onExit={() => setZoom(false)} internalUnread={coachUnread}
              normal={wsNormal} onExpand={() => setZoom(true)} onClose={() => { setAiOpen(false); setLeadOpen(false) }}
              aiAction={xvAi && ['summary', 'intent', 'actions', 'responses'].includes(xvAi) ? (
                <button type="button" onClick={analyze} disabled={ai.loading || !currentId}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50">
                  {ai.loading ? 'Analyzing…' : ai.analysis ? '↻ Re-analyze' : '✨ Analyze'}
                </button>) : null}>
              {xvLeadTab ? null : right}
            </ExtendedPanel>
          ) })()}
        </section>
      </div>
      {manageFlagsOpen && (
        <ManageFlagsModal flags={flags} onClose={() => setManageFlagsOpen(false)} onChanged={loadFlags} />
      )}
      {artOpen && currentId && (
        <ArtworkPicker cid={currentId} name={conv?.name} caption={draft.trim()} onClose={() => setArtOpen(false)}
          onSend={(dataUrl, fileName, cap) => sendAssetImage(dataUrl, fileName, cap)} onSent={() => setDraft('')} />
      )}
    </div>
  )
}


// ── Chat composer ka Artwork picker ─────────────────────────────────────────────
// Design Studio jaisa: is customer ki saari NextCloud images, type tabs ke saath.
// Kisi par click = wahi image (web-size) chat me customer ko chali jaati hai.
const ART_TABS = [
  ['artwork', 'Artwork'], ['mockup', 'Mockup'], ['sent', 'Sent'],
  ['reference', 'Reference'], ['gangsheet', 'Gangsheet'],
]

function ArtThumb({ src, alt }) {
  const [ok, setOk] = useState(false)
  const [tries, setTries] = useState(0)
  const [dead, setDead] = useState(false)
  const url = `${src}${tries ? `&r=${tries}` : ''}`
  return (
    <div className="relative aspect-square overflow-hidden rounded-md bg-slate-100 ring-1 ring-slate-200">
      {!ok && !dead && <div className="absolute inset-0 grid place-items-center"><span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-fuchsia-500" /></div>}
      {dead && <div className="absolute inset-0 grid place-items-center text-[9px] text-slate-400">no preview</div>}
      <img src={url} alt={alt} loading="lazy" onLoad={() => setOk(true)}
        onError={() => { if (tries >= 4) setDead(true); else setTimeout(() => setTries((t) => t + 1), 2500 + tries * 2000) }}
        className={`absolute inset-0 h-full w-full object-contain transition-opacity ${ok ? 'opacity-100' : 'opacity-0'}`} />
    </div>
  )
}

function ArtworkPicker({ cid, name, caption, onClose, onSend, onSent }) {
  const toast = useToast()
  const [state, setState] = useState({ loading: true, folder: null, assets: [], reason: '' })
  const [tab, setTab] = useState(null)
  const [sel, setSel] = useState(() => new Set())   // chuni hui images (path se)
  const [sending, setSending] = useState(false)
  const [doneCount, setDoneCount] = useState(0)

  useEffect(() => {
    let live = true
    setState({ loading: true, folder: null, assets: [], reason: '' })
    api.get(`/api/chat-artworks/${encodeURIComponent(cid)}`)
      .then((r) => { if (live) setState({ loading: false, folder: r.folder, assets: r.assets || [], reason: r.reason || '' }) })
      .catch((e) => { if (live) setState({ loading: false, folder: null, assets: [], reason: e.message || 'Could not load' }) })
    return () => { live = false }
  }, [cid])

  useEffect(() => {
    const esc = (e) => { if (e.key === 'Escape' && !sending) onClose() }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose, sending])

  const counts = {}
  state.assets.forEach((a) => { counts[a.type] = (counts[a.type] || 0) + 1 })
  const tabs = ART_TABS.filter(([k]) => counts[k])
  const active = (tab && counts[tab]) ? tab : (tabs[0]?.[0] || null)
  const rows = state.assets.filter((a) => a.type === active)
  const tok = encodeURIComponent(getToken() || '')
  const thumbOf = (a) => `/api/chat-artwork-thumb?path=${encodeURIComponent(a.path)}&t=${tok}`

  const toggle = (a) => setSel((s) => {
    const n = new Set(s)
    if (n.has(a.path)) n.delete(a.path); else n.add(a.path)
    return n
  })
  const selectAllHere = () => setSel((s) => { const n = new Set(s); rows.forEach((a) => n.add(a.path)); return n })
  const clearSel = () => setSel(new Set())

  // Chuni hui images ek-ek karke bhejo. Caption sirf PEHLI ke saath jata hai
  // (jaise attach queue karti hai), warna har image par wahi text repeat hota.
  const sendSelected = async () => {
    const picks = state.assets.filter((a) => sel.has(a.path))
    if (!picks.length || sending) return
    setSending(true); setDoneCount(0)
    let sent = 0, failed = 0, firstErr = '', clear = 0
    for (const a of picks) {
      try {
        const res = await fetch(`/api/chat-artwork-image?path=${encodeURIComponent(a.path)}&t=${tok}`)
        if (!res.ok) throw new Error(res.status === 404 ? 'still being prepared' : `could not prepare (${res.status})`)
        const blob = await res.blob()
        // Server ne kya bheja, wahi batata hai ke is design ka background kata hua
        // tha ya nahi: shafaaf artwork PNG banti hai, thos JPEG. Agent ne cutout
        // bheja ho aur yahan ginti sifar aaye, to file pehle hi flatten ho chuki
        // thi — aur ye bhejte waqt pata chal jata hai, mahine baad chhapai par nahi.
        const isClear = blob.type === 'image/png'
        const dataUrl = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(blob) })
        await onSend(dataUrl, a.name, sent === 0 ? (caption || '') : '')
        // Ginti bhejne ke BAAD barhti hai, warna nakaam file bhi gini jati aur
        // "3 of 2" jaisa bemaani jumla ban jata.
        sent++; if (isClear) clear++
        setDoneCount(sent)
      } catch (e) { failed++; if (!firstErr) firstErr = e.message || 'failed' }
    }
    setSending(false)
    if (sent) onSent?.()
    const bg = !sent ? ''
      : clear === sent ? (sent === 1 ? ' — transparent background kept' : ' — all with a transparent background')
      : clear ? ` — ${clear} of ${sent} with a transparent background`
      : ' — none had a transparent background'
    if (failed) toast(`${sent} sent · ${failed} failed — ${firstErr}`, 'error')
    else toast(`${sent} ${sent === 1 ? 'image' : 'images'} sent to chat${bg}`, 'success')
    if (sent) onClose()
  }

  return (
    <div className="fixed inset-0 z-[80] grid place-items-center bg-slate-900/50 p-4" onClick={() => { if (!sending) onClose() }}>
      <div onClick={(e) => e.stopPropagation()}
        className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-300 bg-white shadow-2xl">
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
          <div className="min-w-0">
            <h3 className="text-sm font-bold">🎨 Artwork</h3>
            <div className="truncate text-[11px] text-slate-500">{name || 'Customer'}{state.folder ? ` · ${state.folder}` : ''}</div>
          </div>
          <button onClick={onClose} disabled={sending} className="grid h-8 w-8 place-items-center rounded-lg hover:bg-slate-100 disabled:opacity-40" aria-label="Close">✕</button>
        </div>

        {tabs.length > 1 && (
          <div className="flex flex-wrap gap-1 border-b border-slate-100 px-4 py-2">
            {tabs.map(([k, label]) => (
              <button key={k} onClick={() => setTab(k)}
                className={`rounded-full px-3 py-1 text-[11px] font-bold ${active === k ? 'bg-fuchsia-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>
                {label} <span className="opacity-70">{counts[k]}</span>
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-fuchsia-50/60 px-4 py-1.5 text-[11px] text-fuchsia-700">
          <span>Tick the images you want, then press <strong>Send to Chat</strong>. Text in the box goes with the first one.</span>
          {!!rows.length && (
            <span className="flex shrink-0 items-center gap-2">
              <button onClick={selectAllHere} className="font-semibold underline hover:text-fuchsia-900">Select all ({rows.length})</button>
              {sel.size > 0 && <button onClick={clearSel} className="font-semibold text-slate-500 underline hover:text-slate-700">Clear</button>}
            </span>
          )}
        </div>

        <div className="nice-scroll min-h-0 flex-1 overflow-y-auto p-3">
          {state.loading && <div className="py-12 text-center text-[12px] text-slate-400">Loading artworks…</div>}
          {!state.loading && !state.assets.length && (
            <div className="py-12 text-center text-[12px] text-slate-400">No artworks found for this customer{state.reason ? ` — ${state.reason}` : ''}.</div>
          )}
          {!state.loading && !!rows.length && (
            <div className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(120px,1fr))]">
              {rows.map((a) => {
                const on = sel.has(a.path)
                return (
                  <button key={a.path} onClick={() => toggle(a)} disabled={sending} title={`${a.sub}/${a.name}`}
                    className="group text-left disabled:opacity-60">
                    <div className={`relative rounded-md ${on ? 'ring-2 ring-fuchsia-500' : ''}`}>
                      <ArtThumb src={thumbOf(a)} alt={a.name} />
                      <span className={`absolute left-1 top-1 grid h-4 w-4 place-items-center rounded border text-[10px] font-bold ${on ? 'border-fuchsia-600 bg-fuchsia-600 text-white' : 'border-slate-300 bg-white/90 text-transparent'}`}>✓</span>
                    </div>
                    <div className={`mt-0.5 truncate text-[9px] font-medium ${on ? 'text-fuchsia-700' : 'text-slate-600'}`}>{a.name}</div>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-slate-200 px-4 py-2.5">
          <span className="text-[11px] font-semibold text-slate-500">
            {sending ? `Sending ${doneCount}/${sel.size}…` : `${sel.size} selected`}
          </span>
          <div className="flex items-center gap-2">
            <button onClick={onClose} disabled={sending}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50">Cancel</button>
            <button onClick={sendSelected} disabled={sending || !sel.size}
              className="inline-flex items-center gap-1.5 rounded-lg bg-fuchsia-600 px-4 py-1.5 text-[12px] font-bold text-white hover:bg-fuchsia-700 disabled:opacity-50">
              {sending ? 'Sending…' : `➤ Send to Chat${sel.size ? ` (${sel.size})` : ''}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

const TRANSLATE_LANGS = [
  ['es', 'Spanish'], ['fr', 'French'], ['pt', 'Portuguese'], ['ar', 'Arabic'],
  ['hi', 'Hindi'], ['ur', 'Urdu'], ['de', 'German'], ['it', 'Italian'],
  ['zh', 'Chinese'], ['ru', 'Russian'], ['tr', 'Turkish'], ['nl', 'Dutch'],
]

function TranslationHelper({ onSendReply, lastIncoming }) {
  const toast = useToast()
  const [lang, setLang] = useState(() => localStorage.getItem('translateLang') || 'es')
  useEffect(() => localStorage.setItem('translateLang', lang), [lang])

  // Customer message → English (ALWAYS the live last customer/lead message)
  const [inResult, setInResult] = useState('')
  const [inBusy, setInBusy] = useState(false)
  useEffect(() => { setInResult('') }, [lastIncoming])  // new customer message → clear old translation

  // English reply → customer language
  const [outText, setOutText] = useState('')
  const [outResult, setOutResult] = useState('')
  const [outBusy, setOutBusy] = useState(false)

  const translate = async (text, from, to) => {
    const r = await api.post('/api/translate', { text, from, to })
    return r.translated
  }

  const doIncoming = async () => {
    if (!lastIncoming.trim()) return
    setInBusy(true)
    try { setInResult(await translate(lastIncoming.trim(), lang, 'en')) }
    catch (ex) { toast(ex.message || 'Translate failed', 'error') }
    finally { setInBusy(false) }
  }
  const doOutgoing = async () => {
    if (!outText.trim()) return
    setOutBusy(true)
    try { setOutResult(await translate(outText.trim(), 'en', lang)) }
    catch (ex) { toast(ex.message || 'Translate failed', 'error') }
    finally { setOutBusy(false) }
  }

  const langName = TRANSLATE_LANGS.find((l) => l[0] === lang)?.[1] || lang

  return (
    <div className="mb-4 rounded-xl border border-violet-200 bg-violet-50/40 p-4">
      <div className="flex items-center justify-between gap-2">
        <h4 className="flex items-center gap-1.5 text-sm font-bold text-violet-800">🌐 Translation Helper</h4>
        <select value={lang} onChange={(e) => setLang(e.target.value)} className="rounded-md border border-violet-200 bg-white px-2 py-1 text-xs font-semibold">
          {TRANSLATE_LANGS.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select>
      </div>

      {/* Customer message -> English */}
      <div className="mt-3">
        <label className="mb-1 block text-[11px] font-semibold text-slate-600">Last customer message ({langName}) → English</label>
        <textarea rows="2" value={lastIncoming} readOnly placeholder="No customer message yet" className="w-full resize-none rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700 outline-none" />
        <button onClick={doIncoming} disabled={inBusy || !lastIncoming.trim()} className="mt-1.5 inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50">
          {inBusy ? 'Translating…' : 'Translate to English'}
        </button>
        {inResult && (
          <div className="mt-2 rounded-lg border border-slate-200 bg-white p-2.5 text-sm text-slate-800">
            {inResult}
            <button onClick={() => { navigator.clipboard?.writeText(inResult); toast('Copied', 'success') }} className="mt-1 block text-[11px] font-semibold text-violet-600 hover:text-violet-700">Copy</button>
          </div>
        )}
      </div>

      <div className="my-3 border-t border-violet-200"></div>

      {/* English -> customer language */}
      <div>
        <label className="mb-1 block text-[11px] font-semibold text-slate-600">Your reply (English) → {langName}</label>
        <textarea rows="2" value={outText} onChange={(e) => setOutText(e.target.value)} placeholder="Type in English..." className="w-full resize-none rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-violet-500 focus:ring-2 focus:ring-violet-500/20" />
        <button onClick={doOutgoing} disabled={outBusy || !outText.trim()} className="mt-1.5 inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50">
          {outBusy ? 'Translating…' : `Translate to ${langName}`}
        </button>
        {outResult && (
          <div className="mt-2 rounded-lg border border-slate-200 bg-white p-2.5 text-sm text-slate-800">
            {outResult}
            <div className="mt-2 flex items-center gap-2">
              <button onClick={() => { onSendReply(outResult); toast(`Sent in ${langName}`, 'success') }} className="inline-flex items-center gap-1 rounded-lg bg-brand-600 px-3 py-1 text-xs font-semibold text-white hover:bg-brand-700">▶ Send</button>
              <button onClick={() => { navigator.clipboard?.writeText(outResult); toast('Copied', 'success') }} className="rounded-lg border border-slate-200 px-3 py-1 text-xs font-semibold hover:bg-slate-50">Copy</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function AnalyzePrompt({ onAnalyze, loading, label }) {
  return (
    <div className="rounded-xl border border-dashed border-violet-300 bg-violet-50/40 p-6 text-center">
      <div className="text-2xl">✨</div>
      <p className="mt-1 text-sm font-semibold text-slate-700">{label || 'AI analysis not run yet'}</p>
      <p className="mt-0.5 text-xs text-slate-500">Analyze this conversation with AI — Intent, Insights and Reply are all generated for real.</p>
      <button onClick={onAnalyze} disabled={loading} className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50">
        {loading ? 'Analyzing…' : '✨ Analyze with AI'}
      </button>
    </div>
  )
}

// Full class strings (Tailwind can't see dynamically-built `text-${x}-600`).
const TONE = {
  emerald: { text: 'text-emerald-600', soft: 'bg-emerald-50 text-emerald-700', bar: 'bg-emerald-500' },
  amber:   { text: 'text-amber-600',   soft: 'bg-amber-50 text-amber-700',     bar: 'bg-amber-500' },
  rose:    { text: 'text-rose-600',    soft: 'bg-rose-50 text-rose-700',       bar: 'bg-rose-500' },
}
const scoreTone = (n) => n >= 80 ? TONE.emerald : n >= 60 ? TONE.amber : TONE.rose
const sentimentTone = (label) => label === 'Positive' ? TONE.emerald : label === 'Negative' ? TONE.rose : TONE.amber

// Quick-send asset panels (Communication / Payment / Document). Edit the msg
// values to your real links/QRs — checking items + "Send to Chat" delivers them.
const COMM_ITEMS = [
  { label: 'Send Website Address',      msg: '🌐 Website: DECOINKS.COM' },
  { label: 'Send Email Address',        msg: '📧 Email: INFO@DECOINKS.COM' },
  { label: 'Send Pinterest Account',    msg: '📌 Pinterest: Pinterest – Decoinks' },
  { label: 'Send WhatsApp Catalog',     msg: '🛍️ Our catalog: https://wa.me/c/decoinks' },
  { label: 'Send Google Maps Location', msg: '📍 Find us: https://maps.google.com/?q=Decoinks' },
  { label: 'Our Brochure (PDF)',        msg: '📄 Our brochure: https://decoinks.com/brochure.pdf' },
]
const PAY_ITEMS = [
  { label: 'Zelle QR Code',          key: 'zelle',   msg: '💳 Pay via Zelle — DECOINKS, LLC' },
  { label: 'Cash App QR Code',       key: 'cashapp', msg: '💵 Cash App: $decoinks' },
  { label: 'PayPal QR Code',         key: 'paypal',  msg: '🅿️ Pay via PayPal' },
  { label: 'PayPal Invoice (Cards)', msg: '🧾 We will send a secure PayPal invoice link (cards accepted).' },
]
const DOC_ITEMS = [
  { label: 'Preview Quote',   msg: '🧾 Here is your quote.' },
  { label: 'Preview Invoice', msg: '🧾 Here is your invoice.' },
]

// Safety-net: agar backend se aaye items me `key` (zelle/paypal) na ho, to defaults se
// label match karke key recover kar do — warna QR upload (⬆ set) button gayab ho jata hai.
const withKeys = (items, defaults) => {
  if (!Array.isArray(items)) return defaults
  const keyByLabel = Object.fromEntries(defaults.filter((d) => d.key).map((d) => [d.label.toLowerCase(), d.key]))
  return items.map((it) => (it.key || !keyByLabel[String(it.label || '').toLowerCase()]) ? it : { ...it, key: keyByLabel[it.label.toLowerCase()] })
}

function SendPanel({ title, hint, items, onSendReply, onSendImage }) {
  const toast = useToast()
  const [checked, setChecked] = useState({})
  const [assets, setAssets] = useState({})   // key -> base64 dataURL (Zelle QR etc.)
  const [busy, setBusy] = useState(false)
  const fileRefs = useRef({})
  useEffect(() => { api.get('/api/quick-assets').then((a) => setAssets(a || {})).catch(() => {}) }, [])

  const allOn = items.length > 0 && items.every((_, i) => checked[i])
  const toggleAll = () => setChecked(allOn ? {} : Object.fromEntries(items.map((_, i) => [i, true])))

  // keyed item ke liye QR/image upload -> server setting me store (sab agents ko milega)
  const pickImage = (key) => (e) => {
    const f = e.target.files?.[0]; e.target.value = ''
    if (!f) return
    if (f.size > 6 * 1024 * 1024) { toast('Image must be smaller than 6MB', 'error'); return }
    const r = new FileReader()
    r.onload = async () => {
      try { await api.post('/api/quick-assets', { key, dataBase64: r.result }); setAssets((a) => ({ ...a, [key]: r.result })); toast(`${key} image set ✓`, 'success') }
      catch (ex) { toast(ex.message, 'error') }
    }
    r.readAsDataURL(f)
  }

  const send = async () => {
    const chosen = items.filter((_, i) => checked[i])
    if (!chosen.length) { toast('Select something first', 'info'); return }
    setBusy(true)
    const texts = []
    for (const it of chosen) {
      if (it.key && assets[it.key] && onSendImage) await onSendImage(assets[it.key], `${it.key}.png`, it.msg)   // image bhejo
      else texts.push(it.msg)                                                                                    // text
    }
    if (texts.length) onSendReply(texts.join('\n'))
    setBusy(false)
    toast(`${chosen.length} sent to chat`, 'success')
    setChecked({})
  }

  if (!items.length) return null
  return (
    <div className="h-fit rounded-xl border border-slate-200 bg-white p-2.5">
      <div className="flex items-center gap-1.5">
        <h4 className="text-xs font-bold text-slate-800">{title}</h4>
        {hint && <span className="text-[10px] font-medium text-slate-400">({hint})</span>}
      </div>

      {items.length > 1 && (
        <label className="mt-1.5 flex cursor-pointer select-none items-center gap-1.5 border-b border-slate-100 pb-1.5 text-[11px] font-semibold text-slate-500">
          <input type="checkbox" checked={allOn} onChange={toggleAll} className="h-3.5 w-3.5 accent-brand-600" />
          Select All
        </label>
      )}

      <div className="mt-1">
        {items.map((x, i) => (
          <label key={i} className="flex cursor-pointer select-none items-center gap-2 rounded-md px-1 py-1 hover:bg-slate-50">
            <input type="checkbox" checked={!!checked[i]} onChange={() => setChecked((c) => ({ ...c, [i]: !c[i] }))} className="h-3.5 w-3.5 shrink-0 accent-brand-600" />
            <span className="flex-1 truncate text-[13px] font-semibold text-brand-700">{x.label}</span>
            {x.key ? (<>
              {assets[x.key] && <img src={assets[x.key]} alt="" className="h-5 w-5 shrink-0 rounded object-cover ring-1 ring-slate-200" />}
              <input ref={(el) => (fileRefs.current[x.key] = el)} type="file" accept="image/*,application/pdf" onChange={pickImage(x.key)} className="hidden" />
              <button onClick={(e) => { e.preventDefault(); fileRefs.current[x.key]?.click() }} title={assets[x.key] ? 'Change image' : 'Upload QR/image'}
                className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold ${assets[x.key] ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500 hover:bg-slate-200'}`}>{assets[x.key] ? '✓ img' : '⬆ set'}</button>
            </>) : (
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-slate-300"><path d="m9 18 6-6-6-6"/></svg>
            )}
          </label>
        ))}
      </div>

      <button onClick={send} disabled={busy} className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-brand-200 bg-brand-50/70 px-3 py-1.5 text-[11px] font-semibold text-brand-700 transition hover:bg-brand-100 disabled:opacity-50">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/></svg>
        {busy ? 'Sending…' : 'Send to Chat'}
      </button>
    </div>
  )
}

// Instant Replies — team's most-used canned replies (seeded from repeated past-chat replies).
// Reply ka text bhejne se pehle placeholders bhar do — {name} / {first_name}.
// Isse ek hi saved reply har customer ke liye personal ho jaata hai.
const fillReply = (body, conv) => {
  const full = String(conv?.name || '').trim()
  const first = full.split(/\s+/)[0] || ''
  return String(body || '')
    .replace(/\{first_name\}/gi, first)
    .replace(/\{name\}/gi, full)
    .replace(/\{customer_name\}/gi, full)   // Settings me kuch replies isi naam se likhi hain
}

const ALL_TOPIC = ' all'   // "All" tab ka internal key (kabhi topic ka naam nahi ban sakta)
// Un sub-categories ka khana jo kisi category me nahi — panel me "Other".
const NO_GROUP = '_none'
const IR_GROUP_KEY = 'irGroup'   // is browser me aakhri chuni reply category

// AI Supervisor ka panel: instant replies sirf DIKHATA aur BHEJTA hai.
// Add/edit/delete/topics/drag ab Settings > Instant Replies me hain - ek hi cheez
// do jagah se badalna, aur chat ke beech me settings ka kaam, dono hat gaye.
function InstantRepliesTab({ onSendReply, onSendImage, conv }) {
  const toast = useToast()
  const [replies, setReplies] = useState([])
  const [loading, setLoading] = useState(true)
  const [groups, setGroups] = useState([])
  const [topicGroup, setTopicGroup] = useState({})   // sub-category ka naam → group id
  const [grp, setGrpState] = useState(ALL_TOPIC)
  const [sub, setSub] = useState(ALL_TOPIC)   // category ke andar ki sub-category
  const setGrp = (id) => { setGrpState(id); setSub(ALL_TOPIC); try { localStorage.setItem(IR_GROUP_KEY, id) } catch { /* private window */ } }
  const [find, setFind] = useState('')
  const [sel, setSel] = useState(() => new Set())
  const [sending, setSending] = useState(false)

  useEffect(() => {
    (async () => {
      try {
        // Groups na milein to panel purane andaz me chalta rahe — ek hi darja.
        const [r, t] = await Promise.all([
          api.get('/api/quick-replies'),
          api.get('/api/reply-groups').catch(() => ({ groups: [], topics: [] })),
        ])
        setReplies(r.replies || [])
        setGroups(t.groups || [])
        setTopicGroup(Object.fromEntries((t.topics || []).map((x) => [x.name, x.group_id || NO_GROUP])))
        // Pichli dafa jo category chuni thi wahi khule; warna Common (= sab).
        const gs = t.groups || []
        let saved = null
        try { saved = localStorage.getItem(IR_GROUP_KEY) } catch { /* private window */ }
        const start = gs.find((g) => g.id === saved) || gs.find((g) => g.shared) || gs[0]
        if (start) setGrpState(start.id)
      } catch (e) { toast('Load failed: ' + e.message, 'error') } finally { setLoading(false) }
    })()
  }, []) // eslint-disable-line

  const gidOf = (q) => topicGroup[q.category || ''] || NO_GROUP
  // Teen bari categories (boss, 7 Nov 2026): "Common doesn't mean all". Common =
  // sirf Common ki replies; DTF Transfers aur Custom Apparel = apni + Common ki,
  // kyunke Common dono par lagti hai. Bina category wali replies Common me ginti hain.
  const sharedIds = new Set(groups.filter((g) => g.shared).map((g) => g.id))
  // 23 Nov 2026 (owner): "Common me sirf Common, DTF me sirf DTF, Custom me sirf Custom" — mila-jula
  // sirf wahi jo manager me "Show in all" ho; bina group wali replies sirf Common (ghar) me.
  const isCommon = (q) => sharedIds.has(gidOf(q))
  const homeId = (groups.find((g) => g.shared) || groups.find((g) => /^common$/i.test(String(g.name).trim())) || groups[0])?.id
  const inGroup = (g, q) => gidOf(q) === g.id || isCommon(q) || (gidOf(q) === NO_GROUP && g.id === homeId)
  const picked = groups.find((g) => g.id === grp)
  // DTF/Custom me pehle apni replies, phir Common wali — warna sab se zyada chalne
  // wali Common replies har button me upar aati thin aur lagta tha button kaam nahi karta.
  const groupList = !picked ? replies
    : [...replies.filter((q) => gidOf(q) === picked.id), ...replies.filter((q) => gidOf(q) !== picked.id && inGroup(picked, q))]
  const countOf = (g) => replies.filter((q) => inGroup(g, q)).length

  // Doosri dropdown: chuni category ki sub-categories, ginti ke saath. DTF/Custom
  // me pehle apni, phir Common wali alag hisse me. Category badle to wapas "All".
  const subCounts = {}
  const commonSubs = new Set()
  for (const q of groupList) {
    const k = q.category || ''; subCounts[k] = (subCounts[k] || 0) + 1
    if (picked && !picked.shared && isCommon(q)) commonSubs.add(k)
  }
  const subNames = Object.keys(subCounts).filter(Boolean).sort((a, b) => a.localeCompare(b))
  const ownSubs = subNames.filter((n) => !commonSubs.has(n))
  const sharedSubs = subNames.filter((n) => commonSubs.has(n))
  const subPicked = sub === ALL_TOPIC || sub in subCounts ? sub : ALL_TOPIC
  const subList = subPicked === ALL_TOPIC ? groupList : groupList.filter((q) => (q.category || '') === subPicked)

  const needle = find.trim().toLowerCase()
  const shown = subList
    .filter((q) => !needle || `${q.label || ''} ${q.category || ''} ${q.body || ''}`.toLowerCase().includes(needle))

  const toggle = (id) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  // Ek reply bhejna. Link message ke aakhir me jud jata hai; picture ho to wahi
  // message uski caption ban jaata hai, taaki customer ko do alag cheezein na milein.
  const sendReply = async (q) => {
    const text = [fillReply(q.body, conv), q.link_url].filter(Boolean).join(String.fromCharCode(10, 10))
    if (!q.has_image) return onSendReply(text)
    const img = await api.get(`/api/quick-replies/${q.id}/image-data`)
    return onSendImage(img.dataUrl, img.name, text)
  }
  const sendOne = async (q) => {
    // Bhejte hi iska nishaan hata do — warna agla "Send selected" isay dobara bhej deta.
    setSel((s) => { const n = new Set(s); n.delete(q.id); return n })
    try { await sendReply(q); toast('Sent to chat', 'success') }
    catch (e) { toast(e.message || 'Send failed', 'error') }
  }
  const sendSelected = async () => {
    const picks = replies.filter((q) => sel.has(q.id))
    if (!picks.length || sending) return
    setSending(true)
    try {
      for (const q of picks) { await sendReply(q) }
      toast(`${picks.length} ${picks.length === 1 ? 'reply' : 'replies'} sent`, 'success')
      setSel(new Set())
    } catch (e) { toast(e.message || 'Send failed', 'error') } finally { setSending(false) }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h4 className="text-sm font-bold text-slate-800">⚡ Instant Replies</h4>
          <p className="text-[11px] text-slate-500">Pick a category, tick what you need, send it. {'{name}'} is filled in for you.</p>
        </div>
        <Link to="/settings?tab=replies" title="Add, edit and reorder these in Settings"
          className="shrink-0 rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">
          ⚙ Manage
        </Link>
      </div>

      {/* Ek dropdown, teen categories. Pehle yahan group chips + 35 sub-categories
          ki patti thi; owner ne sirf teen bari categories maangi. */}
      {/* Teen categories buttons ki tarah (owner, 6 Nov 2026: "drop down main nahi,
          buttons ki tarah"); un ke andar ke sub-topics neeche dropdown me. */}
      {groups.length > 0 && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Reply category">
          {groups.map((g) => {
            const on = picked && picked.id === g.id
            return (
              <button key={g.id} type="button" onClick={() => setGrp(g.id)} aria-pressed={on}
                className={`rounded-lg border px-3 py-1 text-[11.5px] font-bold transition ${on ? 'border-brand-300 bg-brand-50 text-brand-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>
                {g.name} <span className="font-semibold opacity-70">({countOf(g)})</span>
              </button>
            )
          })}
        </div>
      )}

      {subNames.length > 0 && (
        <select value={subPicked} onChange={(e) => setSub(e.target.value)}
          aria-label="Reply sub-category"
          className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] text-slate-700 outline-none focus:border-brand-500">
          <option value={ALL_TOPIC}>All ({groupList.length})</option>
          {sharedSubs.length > 0 ? (
            <>
              <optgroup label={picked ? picked.name : ''}>
                {ownSubs.map((n) => <option key={n} value={n}>{n} ({subCounts[n]})</option>)}
              </optgroup>
              <optgroup label={groups.find((g) => g.shared)?.name || 'Common'}>
                {sharedSubs.map((n) => <option key={n} value={n}>{n} ({subCounts[n]})</option>)}
              </optgroup>
            </>
          ) : subNames.map((n) => (
            <option key={n} value={n}>{n} ({subCounts[n]})</option>
          ))}
          {subCounts[''] > 0 && <option value="">No sub-category ({subCounts['']})</option>}
        </select>
      )}

      <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search replies…"
        className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-[12px] outline-none focus:border-brand-500" />

      {loading ? <div className="py-8 text-center text-sm text-slate-400">Loading…</div> : shown.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 py-6 text-center text-[12px] text-slate-400">
          {replies.length
            ? (needle ? `Nothing matches “${find.trim()}”.` : 'Nothing in this category.')
            : <>No instant replies yet — add them in <Link to="/settings?tab=replies" className="font-semibold text-brand-600 hover:underline">Settings</Link>.</>}
        </div>
      ) : shown.map((q, i) => {
        const on = sel.has(q.id)
        // Apni replies khatam, Common shuru — yahan ek patti.
        const commonStart = picked && !picked.shared && gidOf(q) !== picked.id && (i === 0 || gidOf(shown[i - 1]) === picked.id)
        return (
          <Fragment key={q.id}>
          {commonStart && (
            <div className="flex items-center gap-2 pt-1 text-[10.5px] font-bold uppercase tracking-wide text-slate-400">
              <span className="h-px flex-1 bg-slate-200" />{groups.find((g) => g.shared)?.name || 'Common'}<span className="h-px flex-1 bg-slate-200" />
            </div>
          )}
          <div className={`rounded-lg border bg-white p-2.5 ${on ? 'border-brand-400 ring-1 ring-brand-200' : 'border-slate-200'}`}>
            <label className="flex cursor-pointer items-start gap-2">
              <input type="checkbox" checked={on} onChange={() => toggle(q.id)} className="mt-1 h-3.5 w-3.5 shrink-0 accent-brand-600" />
              <p className="flex-1 whitespace-pre-wrap text-[13px] leading-snug text-slate-800">{q.body}</p>
            </label>
            {(q.has_image || q.link_url) && (
              <div className="mt-1.5 flex flex-wrap items-center gap-2 pl-6">
                {q.has_image && (
                  <img src={`/api/quick-replies/${q.id}/image?t=${encodeURIComponent(getToken() || '')}`}
                    alt={q.image_name || 'attachment'} className="h-14 w-14 rounded-md border border-slate-200 object-cover" />
                )}
                {q.link_url && (
                  <a href={q.link_url} target="_blank" rel="noopener noreferrer"
                    className="max-w-[220px] truncate rounded-full bg-slate-100 px-2 py-0.5 text-[10.5px] font-semibold text-slate-600 hover:bg-slate-200">
                    🔗 {q.link_url}
                  </a>
                )}
              </div>
            )}
            <div className="mt-2 flex items-center gap-2 pl-6">
              <button onClick={() => sendOne(q)} className="rounded-md bg-brand-600 px-3 py-1 text-xs font-semibold text-white hover:bg-brand-700">Send to Chat</button>
              {q.category && <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-500">{q.category}</span>}
            </div>
          </div>
          </Fragment>
        )
      })}

      {sel.size > 0 && (
        <div className="sticky bottom-0 flex items-center justify-between gap-2 rounded-lg border border-brand-200 bg-brand-50 px-3 py-2">
          <span className="text-[11px] font-bold text-brand-800">{sel.size} selected</span>
          <div className="flex items-center gap-2">
            <button onClick={() => setSel(new Set())} className="text-[11px] font-semibold text-slate-500 hover:text-slate-700">Clear</button>
            <button onClick={sendSelected} disabled={sending}
              className="rounded-lg bg-brand-600 px-3 py-1.5 text-[12px] font-bold text-white hover:bg-brand-700 disabled:opacity-50">
              {sending ? 'Sending…' : `➤ Send to Chat (${sel.size})`}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function TranslationTab({ onSendReply, incoming }) {
  const toast = useToast()
  const [count, setCount] = useState(1)     // last kitne customer messages translate karne hain
  const [data, setData] = useState(null)   // { detectedLanguage, explanation, replyEn, replyNative }
  const [loading, setLoading] = useState(false)
  const [replyEn, setReplyEn] = useState('')
  const [native, setNative] = useState('')
  const [transBusy, setTransBusy] = useState(false)
  const [verify, setVerify] = useState(null)   // { literal, pairs[] }
  const [verifyBusy, setVerifyBusy] = useState(false)
  useEffect(() => { setVerify(null) }, [native])   // reset when the Spanish reply changes

  const list = Array.isArray(incoming) ? incoming : []
  const lastIncoming = list.slice(-count).join('\n')   // last N customer messages

  // On-demand: messages badalne par sirf reset (AI call NAHI — credits bachane ke liye).
  // Agent "Translate now" button dabaye tab hi gpt call hoti hai.
  useEffect(() => { setData(null); setReplyEn(''); setNative('') }, [lastIncoming])

  const runTranslate = async () => {
    if (!lastIncoming.trim()) return
    setLoading(true)
    try {
      const r = await api.post('/api/ai/translate-assist', { text: lastIncoming })
      setData(r); setReplyEn(r.replyEn || ''); setNative(r.replyNative || '')
    } catch (ex) { toast(ex.message || 'Translate failed', 'error') }
    finally { setLoading(false) }
  }

  const isEnglish = !data || /english/i.test(data.detectedLanguage || '')

  const updateNative = async () => {
    if (isEnglish || !replyEn.trim()) return
    setTransBusy(true)
    try { const r = await api.post('/api/translate', { text: replyEn, from: 'English', to: data.detectedLanguage }); setNative(r.translated) }
    catch (ex) { toast(ex.message || 'Translate failed', 'error') }
    finally { setTransBusy(false) }
  }
  // Send: agar customer ki language English nahi, to jo type kiya wo pehle uski language me translate
  // karke bhejo (fresh — taaki type kiya hua exactly match kare). English hai to seedha bhej do.
  const send = async () => {
    const en = replyEn.trim()
    if (!en) return
    if (isEnglish) { onSendReply(en); setReplyEn(''); toast('Sent', 'success'); return }
    setTransBusy(true)
    try {
      const r = await api.post('/api/translate', { text: en, from: 'English', to: data.detectedLanguage })
      const t = (r.translated || '').trim() || en
      setNative(t); onSendReply(t); setReplyEn(''); setNative('')
      toast(`Sent in ${data.detectedLanguage}`, 'success')
    } catch (ex) { toast(ex.message || 'Translate failed', 'error') } finally { setTransBusy(false) }
  }
  const COUNTS = [1, 2, 3, 5]
  const verifyTranslation = async () => {
    if (!native.trim()) return
    setVerifyBusy(true)
    try { const r = await api.post('/api/ai/verify-translation', { text: native }); setVerify(r) }
    catch (ex) { toast(ex.message || 'Verify failed', 'error') }
    finally { setVerifyBusy(false) }
  }

  const countBar = (
    <div className="mb-3 flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-white p-2 text-[11px]">
      <span className="font-semibold text-slate-500">Translate last:</span>
      {COUNTS.map((n) => (
        <button key={n} onClick={() => setCount(n)} disabled={n > list.length}
          className={`rounded-full px-2.5 py-1 font-semibold transition ${count === n ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'} disabled:opacity-30`}>{n}</button>
      ))}
      <span className="text-slate-400">message{count > 1 ? 's' : ''}</span>
    </div>
  )
  if (!list.length) {
    return <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-500">No customer messages in this chat yet.</div>
  }
  if (loading) {
    return <>{countBar}<div className="rounded-xl border border-dashed border-violet-300 bg-violet-50/40 p-6 text-center text-sm text-violet-700">🌐 Translating…</div></>
  }
  if (!data) {
    return <>{countBar}<div className="rounded-xl border border-dashed border-violet-300 bg-violet-50/40 p-5 text-center">
      <p className="mb-3 text-sm text-slate-600">Customer ke last {count > 1 ? `${count} messages` : 'message'} ka translation + reply-help lene ke liye button dabayein.</p>
      <button onClick={runTranslate} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-brand-700">🌐 Translate now</button>
    </div></>
  }
  return (
    <>
      {countBar}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex items-center justify-between"><div className="text-sm font-bold">Customer's last {count > 1 ? `${count} messages` : 'message'}</div><span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">{data.detectedLanguage}</span></div>
        <p className="mt-2 whitespace-pre-wrap rounded-lg bg-slate-50 p-2.5 text-sm text-slate-700">{lastIncoming}</p>
      </div>

      <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
        <div className="text-sm font-bold">💡 What they mean (simple English)</div>
        <p className="mt-2 text-sm text-slate-700">{data.explanation}</p>
      </div>

      <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="text-sm font-bold">✍️ Your reply — type / edit {!isEnglish && <span className="font-normal text-slate-400">(→ {data.detectedLanguage})</span>}</div>
          {replyEn && <button onClick={() => { setReplyEn(''); setNative('') }} className="shrink-0 text-[11px] font-semibold text-slate-400 hover:text-rose-600">Clear</button>}
        </div>
        <textarea value={replyEn} onChange={(e) => setReplyEn(e.target.value)} onBlur={updateNative} rows={4}
          placeholder="Type your message / question here… On Send it goes in the customer's language."
          className="mt-2 w-full resize-none rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:bg-white" />
        {!isEnglish && <button onClick={updateNative} disabled={transBusy} className="mt-2 rounded-md border border-violet-200 px-2.5 py-1 text-xs font-semibold text-violet-700 hover:bg-violet-50 disabled:opacity-50">{transBusy ? 'Translating…' : `↻ Preview ${data.detectedLanguage}`}</button>}
      </div>

      {!isEnglish && (
        <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
          <div className="text-sm font-bold text-emerald-800">Reply in {data.detectedLanguage} (this will be sent)</div>
          <p className="mt-2 whitespace-pre-wrap rounded-lg bg-white p-2.5 text-sm text-slate-800">{native || '—'}</p>
        </div>
      )}

      {!isEnglish && native.trim() && (
        <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-bold">🔍 Verify — {data.detectedLanguage} back to English</div>
            <button onClick={verifyTranslation} disabled={verifyBusy} className="shrink-0 rounded-md border border-violet-200 px-2.5 py-1 text-[11px] font-semibold text-violet-700 hover:bg-violet-50 disabled:opacity-50">{verifyBusy ? 'Checking…' : (verify ? '↻ Re-check' : 'Check translation')}</button>
          </div>
          {!verify ? (
            <p className="mt-2 text-xs text-slate-500">Confirm the Spanish is correct — review it word by word back in English.</p>
          ) : (
            <>
              <div className="mt-2 rounded-lg bg-slate-50 p-2.5 text-sm text-slate-700">
                <div className="mb-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Back to English</div>
                {verify.literal || '—'}
              </div>
              {Array.isArray(verify.pairs) && verify.pairs.length > 0 && (
                <div className="mt-2">
                  <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Word by word</div>
                  <div className="flex flex-wrap gap-1.5">
                    {verify.pairs.map((p, i) => (
                      <span key={i} className="rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[11px]"><b className="text-emerald-700">{p.src}</b> <span className="text-slate-300">→</span> <span className="text-slate-600">{p.en}</span></span>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      <div className="mt-4 flex items-center gap-2">
        <button onClick={send} disabled={!replyEn.trim() || transBusy} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">{transBusy ? 'Sending…' : `▶ Send ${isEnglish ? '' : 'in ' + data.detectedLanguage}`}</button>
        <button onClick={() => { navigator.clipboard?.writeText(isEnglish ? replyEn : native); toast('Copied', 'success') }} className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold hover:bg-slate-50">Copy</button>
      </div>
    </>
  )
}

// Parse a chat time string ("8:31 AM") → minutes since midnight.
function parseClock(t) {
  const m = String(t || '').trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i)
  if (!m) return null
  let h = parseInt(m[1], 10); const min = parseInt(m[2], 10); const ap = m[3]?.toUpperCase()
  if (ap === 'PM' && h !== 12) h += 12
  if (ap === 'AM' && h === 12) h = 0
  return h * 60 + min
}
function fmtDur(min) {
  if (min == null) return '—'
  if (min < 1) return '<1 min'
  if (min < 60) return `${Math.round(min)} min`
  const h = Math.floor(min / 60); const m = Math.round(min % 60)
  return m ? `${h}h ${m}m` : `${h}h`
}

// History tab — full message timeline: response times, agent SLA rating, 3-word
// summary, media thumbnails + averages + stage/status. (Replaces old Timestamps + History.)
function HistoryTab({ conv }) {
  const toast = useToast()
  const cid = conv?.id
  const [intents, setIntents] = useState(conv?.message_intents || {})
  const [genBusy, setGenBusy] = useState(false)
  const autoRef = useRef('')
  const summarizeMessages = async (manual) => {
    if (!cid || genBusy) return
    setGenBusy(true)
    try { const r = await api.post(`/api/ai/message-intents/${encodeURIComponent(cid)}`, { force: !!manual }); setIntents(r.intents || {}); if (manual) toast('Message summaries updated', 'success') }
    catch (ex) { if (manual) toast(ex.message || 'Failed', 'error') }
    finally { setGenBusy(false) }
  }
  // Auto-generate once per conversation when opened (cached afterwards → instant + free)
  useEffect(() => {
    const cached = conv?.message_intents || {}
    setIntents(cached)
    if (cid && autoRef.current !== cid && Object.keys(cached).length === 0) {
      autoRef.current = cid
      summarizeMessages(false)
    }
  }, [cid]) // eslint-disable-line react-hooks/exhaustive-deps
  const msgs = (conv?.messages || []).filter((m) => m.dir === 'in' || m.dir === 'out')
  let prev = null
  const rows = msgs.map((m) => {
    const clock = parseClock(m.time)
    let resp = null
    if (prev && prev.dir !== m.dir && prev.clock != null && clock != null) {
      let d = clock - prev.clock; if (d < 0) d += 1440   // crossed midnight → assume next day
      resp = { minutes: d, responder: m.dir }
    }
    const row = { ...m, clock, resp }
    prev = row
    return row
  })
  const agentTimes = rows.filter((r) => r.resp && r.resp.responder === 'out').map((r) => r.resp.minutes)
  const custTimes = rows.filter((r) => r.resp && r.resp.responder === 'in').map((r) => r.resp.minutes)
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null)
  const avgAgent = avg(agentTimes)
  const avgCust = avg(custTimes)
  const agentMsgs = rows.filter((r) => r.dir === 'out').length
  const custMsgs = rows.filter((r) => r.dir === 'in').length
  const firstInIdx = rows.findIndex((r) => r.dir === 'in')
  const firstOut = firstInIdx >= 0 ? rows.find((r, i) => i > firstInIdx && r.dir === 'out') : null
  let firstResponse = null
  if (firstOut && rows[firstInIdx].clock != null && firstOut.clock != null) {
    firstResponse = firstOut.clock - rows[firstInIdx].clock
    if (firstResponse < 0) firstResponse += 1440
  }

  // 3-word summary heading for a message
  const words3 = (t) => { const s = (t || '').trim().replace(/\s+/g, ' '); return s ? s.split(' ').slice(0, 3).join(' ') : '' }
  // Agent SLA rating: ≤2m on time, ≤5m delayed, else too delayed
  const sla = (m) => m <= 2 ? { l: 'On time', c: 'bg-emerald-50 text-emerald-700' } : m <= 5 ? { l: 'Delayed', c: 'bg-amber-50 text-amber-700' } : { l: 'Too delayed', c: 'bg-rose-50 text-rose-700' }
  const slaCat = (m) => m <= 2 ? 'ontime' : m <= 5 ? 'delayed' : 'toodelayed'

  // On-time score + SLA filter
  const onTime = agentTimes.filter((m) => m <= 2).length
  const delayedN = agentTimes.filter((m) => m > 2 && m <= 5).length
  const tooN = agentTimes.filter((m) => m > 5).length
  const slaPct = agentTimes.length ? Math.round((onTime / agentTimes.length) * 100) : null
  const [slaFilter, setSlaFilter] = useState('all')
  const visibleRows = slaFilter === 'all' ? rows : rows.filter((r) => r.dir === 'out' && r.resp && slaCat(r.resp.minutes) === slaFilter)

  if (!rows.length) {
    return <div className="nice-scroll min-h-0 flex-1 overflow-y-auto px-6 py-5"><div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-500">No messages in this chat yet.</div></div>
  }

  return (
    <div className="nice-scroll min-h-0 flex-1 overflow-y-auto px-6 py-5">
      {/* Metric cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-violet-200 bg-violet-50/50 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-violet-600">Avg agent reply time</div>
          <div className="mt-1 text-2xl font-extrabold text-violet-700">{fmtDur(avgAgent)}</div>
          <div className="mt-0.5 text-[11px] text-slate-500">Customer → Agent · {agentTimes.length} replies</div>
        </div>
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-600">On-time rate</div>
          <div className="mt-1 text-2xl font-extrabold text-emerald-700">{slaPct == null ? '—' : slaPct + '%'}</div>
          <div className="mt-0.5 text-[11px] text-slate-500">{onTime}/{agentTimes.length} agent replies ≤ 2 min</div>
        </div>
        <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-600">First response time</div>
          <div className="mt-1 text-2xl font-extrabold text-amber-700">{fmtDur(firstResponse)}</div>
          <div className="mt-0.5 text-[11px] text-slate-500">Customer's 1st message → Agent's 1st reply</div>
        </div>
        <div className="rounded-xl border border-sky-200 bg-sky-50/50 p-4">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-sky-600">Total messages</div>
          <div className="mt-1 text-2xl font-extrabold text-sky-700">{rows.length}</div>
          <div className="mt-0.5 text-[11px] text-slate-500">🧑‍💼 Agent {agentMsgs} · 👤 Customer {custMsgs}</div>
        </div>
      </div>

      {/* Detailed timeline as a table */}
      <div className="mt-4 overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
          <div className="flex items-center gap-2">
            <div className="text-sm font-bold">Message timeline ({visibleRows.length}{slaFilter !== 'all' ? ` of ${rows.length}` : ''})</div>
            <button onClick={() => summarizeMessages(true)} disabled={genBusy} className="rounded-md border border-violet-200 bg-violet-50 px-2 py-0.5 text-[11px] font-semibold text-violet-700 hover:bg-violet-100 disabled:opacity-50">{genBusy ? 'Summarizing…' : '↻ AI summaries'}</button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {[['all', `All`, rows.length, 'bg-slate-100 text-slate-600'], ['ontime', 'On time', onTime, 'bg-emerald-50 text-emerald-700'], ['delayed', 'Delayed', delayedN, 'bg-amber-50 text-amber-700'], ['toodelayed', 'Too delayed', tooN, 'bg-rose-50 text-rose-700']].map(([id, lbl, n, cls]) => (
              <button key={id} onClick={() => setSlaFilter(id)} className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${slaFilter === id ? 'ring-2 ring-brand-400 ' + cls : cls + ' opacity-80 hover:opacity-100'}`}>{lbl} ({n})</button>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500">
                <th className="px-3 py-2 font-semibold">Role</th>
                <th className="px-3 py-2 font-semibold">Time</th>
                <th className="px-3 py-2 font-semibold">Reply after</th>
                <th className="px-3 py-2 font-semibold">Message</th>
                <th className="px-3 py-2 font-semibold">Media</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleRows.length === 0 && (
                <tr><td colSpan={5} className="px-4 py-6 text-center text-sm text-slate-400">No replies for this filter.</td></tr>
              )}
              {visibleRows.map((r, i) => {
                const isAgent = r.dir === 'out'
                const s = r.resp && isAgent ? sla(r.resp.minutes) : null
                const attLabel = r.attachments?.length ? (r.attachments[0].type === 'image' ? '📷 Photo' : r.attachments[0].type === 'video' ? '🎥 Video' : '📎 Attachment') : '—'
                const hasText = r.text && r.text.trim() && r.text !== '[attachment]'
                const heading = intents[r.id] || (genBusy && hasText ? '✨ summarizing…' : (words3(r.text) || attLabel))
                return (
                  <tr key={i} className="align-top hover:bg-slate-50/60">
                    <td className="px-3 py-2.5">
                      <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${isAgent ? 'bg-brand-50 text-brand-700' : 'bg-slate-100 text-slate-700'}`}>
                        {isAgent ? '🧑‍💼 Agent' : '👤 Customer'}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 font-medium text-slate-700">{r.time || '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      {r.resp ? (
                        <div className="flex flex-col gap-1">
                          <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600">⏱ {fmtDur(r.resp.minutes)}</span>
                          {s && <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${s.c}`}>{s.l}</span>}
                        </div>
                      ) : <span className="text-slate-300">—</span>}
                    </td>
                    <td className="px-3 py-2.5 text-slate-700" title={r.text || ''}>{heading}</td>
                    <td className="px-3 py-2.5">
                      {Array.isArray(r.attachments) && r.attachments.length ? (
                        <div className="flex flex-wrap gap-1">
                          {r.attachments.map((a, k) => a.type === 'image'
                            ? <ChatImage key={k} att={a} className="h-10 w-10 rounded object-cover ring-1 ring-slate-200" />
                            : <a key={k} href={a.url} target="_blank" rel="noreferrer" className="text-base">{a.type === 'video' ? '🎥' : '📎'}</a>)}
                        </div>
                      ) : <span className="text-slate-300">—</span>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>

      <p className="mt-3 text-[11px] text-slate-400">SLA: ≤2 min = On time · 2–5 min = Delayed · &gt;5 min = Too delayed. "Time" is each message's clock time; cross-day gaps are approximate.</p>

      {/* Stages & status */}
      <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
        <h4 className="text-sm font-bold mb-3">Customer Activity (Stages)</h4>
        <table className="w-full text-sm">
          <thead><tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500"><th className="py-2 font-semibold">Stage</th><th className="py-2 font-semibold">Status</th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {[
              ['Lead Initiation', rows.length > 0],
              ['First Response', agentMsgs > 0],
              ['In Conversation', rows.length >= 4],
              ['Design / Quote Discussed', /design|quote|price|precio|diseñ/i.test(rows.map((r) => r.text).join(' '))],
              ['Address Provided', /\b\d{5}\b|\d+\s+\w+\s+(st|street|ave|avenue|road|rd|blvd|drive|dr|lane|ln)\b|direcci|calle/i.test(rows.filter((r) => r.dir === 'in').map((r) => r.text).join(' '))],
              ['Quotation Given', /\$\s?\d|quote|quotation|\btotal\b|precio|cotiz/i.test(rows.filter((r) => r.dir === 'out').map((r) => r.text).join(' '))],
              ['Awaiting Reply', rows[rows.length - 1]?.dir === 'in'],
            ].map(([stage, done], i) => (
              <tr key={i}>
                <td className="py-2.5">{stage}</td>
                <td><span className={`rounded-md px-2 py-0.5 text-xs font-semibold ${done ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>{done ? 'Completed' : 'Not Yet'}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// Notes tab — internal notes/observations about this customer (dir='note' messages),
// with categories (Internal / Call / Meeting / Follow-up) + an Add Note composer.
const NOTE_CATS = [['internal', 'Internal', '📝', 'bg-amber-50 text-amber-700'], ['call', 'Call', '📞', 'bg-sky-50 text-sky-700'], ['meeting', 'Meeting', '🗓️', 'bg-violet-50 text-violet-700'], ['followup', 'Follow-up', '⭐', 'bg-emerald-50 text-emerald-700']]
function NotesTab({ conv, onAddNote }) {
  const toast = useToast()
  const [filter, setFilter] = useState('all')
  const [adding, setAdding] = useState(false)
  const [text, setText] = useState('')
  const [cat, setCat] = useState('internal')
  const [aiBusy, setAiBusy] = useState(false)

  const genAiNotes = async () => {
    if (!conv?.id) return
    setAiBusy(true)
    try {
      const r = await api.post(`/api/ai/notes/${encodeURIComponent(conv.id)}`, {})
      if (r.empty || !r.notes?.length) { toast('No notes could be generated from this chat', 'info'); return }
      let ok = 0
      for (const n of r.notes) { if (await onAddNote(n.text, n.category, { silent: true })) ok++ }
      toast(ok === r.notes.length ? `${ok} AI notes added` : `${ok}/${r.notes.length} notes saved (some failed — try again)`, ok ? 'success' : 'error')
    } catch (ex) { toast(ex.message || 'Failed', 'error') }
    finally { setAiBusy(false) }
  }
  const notes = (conv?.messages || []).filter((m) => m.dir === 'note').slice().reverse() // newest first
  const catOf = (n) => NOTE_CATS.find((c) => c[0] === (n.category || 'internal')) || NOTE_CATS[0]
  const counts = { all: notes.length }
  NOTE_CATS.forEach(([id]) => { counts[id] = notes.filter((n) => (n.category || 'internal') === id).length })
  const shown = filter === 'all' ? notes : notes.filter((n) => (n.category || 'internal') === filter)

  const save = async () => { if (!text.trim()) return; await onAddNote(text.trim(), cat); setText(''); setAdding(false) }

  return (
    <div className="nice-scroll min-h-0 flex-1 overflow-y-auto px-6 py-5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-lg font-bold">Notes</div>
          <p className="text-xs text-slate-500">All notes, observations and important info about this customer.</p>
        </div>
        <div className="flex shrink-0 gap-2">
          <button onClick={genAiNotes} disabled={aiBusy} className="rounded-lg border border-violet-200 bg-violet-50 px-3 py-1.5 text-xs font-semibold text-violet-700 hover:bg-violet-100 disabled:opacity-50">{aiBusy ? 'Analyzing…' : '✨ AI Notes'}</button>
          <button onClick={() => setAdding((x) => !x)} className="rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700">+ Add Note</button>
        </div>
      </div>

      {adding && (
        <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3">
          <div className="mb-2 flex flex-wrap gap-1.5">
            {NOTE_CATS.map(([id, lbl, icon]) => (
              <button key={id} onClick={() => setCat(id)} className={`rounded-md px-2 py-1 text-[11px] font-semibold ${cat === id ? 'bg-brand-50 text-brand-700 ring-1 ring-brand-300' : 'bg-slate-100 text-slate-600'}`}>{icon} {lbl}</button>
            ))}
          </div>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder="Write a note..." className="w-full resize-none rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:bg-white" />
          <div className="mt-2 flex items-center gap-2">
            <button onClick={save} disabled={!text.trim()} className="rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50">Save note</button>
            <button onClick={() => { setAdding(false); setText('') }} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50">Cancel</button>
          </div>
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        <button onClick={() => setFilter('all')} className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${filter === 'all' ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>All Notes ({counts.all})</button>
        {NOTE_CATS.map(([id, lbl]) => (
          <button key={id} onClick={() => setFilter(id)} className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${filter === id ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>{lbl} ({counts[id]})</button>
        ))}
      </div>

      {shown.length === 0 ? (
        <div className="mt-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center text-sm text-slate-500">No notes yet. Use "+ Add Note" to create one.</div>
      ) : (
        <div className="mt-3 space-y-3">
          {shown.map((n, i) => {
            const [, lbl, icon, cls] = catOf(n)
            return (
              <div key={i} className="rounded-xl border border-slate-200 bg-white p-3.5">
                <div className="flex items-center gap-2">
                  <span className="text-base">{icon}</span>
                  <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${cls}`}>{lbl} Note</span>
                </div>
                <p className="mt-2 whitespace-pre-wrap text-sm text-slate-700">{n.text}</p>
                <div className="mt-2 text-[11px] text-slate-400">{n.time || ''}{n.agent ? ` · ${n.agent}` : ''}</div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

// Files tab — CLIENT-sent files ka preview + manual routing. Agent har file dekh kar dropdown
// se decide karta hai wo NextCloud me kahan jaye: SRC (Artworks), REF (references), DOCS
// (Documents), ya TRASH (top-level trash/, list se hat jaati hai). Sirf tabhi file NextCloud
// pe jaati hai — junk/stickers apne-aap save nahi hote.
// Button par wahi likha hai jo cheez hai, code nahi. "SRC / REF / DOCS" andar ke
// naam hain — agent ko yaad rakhne padte the ki kaun sa kya hai. Code ab sirf
// tooltip me hai, taaki purani aadat wale bhi pehchan lein.
const FILE_BUCKETS = [
  { id: 'SRC', label: 'Artwork', hint: 'SRC — customer ka artwork → Artworks/' },
  { id: 'REF', label: 'Reference', hint: 'REF — reference image → references/' },
  { id: 'DOCS', label: 'Document', hint: 'DOCS — document → Documents/' },
  { id: 'RECEIVED', label: 'Received', hint: 'Order mil gaya / de diya → receive_customer_orders/<customer>/' },
  { id: 'TRASH', label: 'Trash', hint: 'Junk → trash/ (list se hat jaayega)' },
]
const BUCKET_STYLE = {
  SRC: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  REF: 'bg-sky-50 text-sky-700 ring-sky-200',
  DOCS: 'bg-violet-50 text-violet-700 ring-violet-200',
  RECEIVED: 'bg-amber-50 text-amber-700 ring-amber-200',
  TRASH: 'bg-rose-50 text-rose-700 ring-rose-200',
}

function FileCard({ f, onRoute, selected, onToggle, onOpen }) {
  const [busy, setBusy] = useState(false)
  const pick = async (bucket) => {
    if (busy || bucket === f.bucket) return
    setBusy(true)
    try { await onRoute(f, bucket) } finally { setBusy(false) }
  }
  return (
    <div className={`flex flex-col overflow-hidden rounded-xl border bg-white ${selected ? 'border-brand-500 ring-2 ring-brand-400' : 'border-slate-200'}`}>
      <div className="relative grid aspect-square place-items-center bg-slate-50">
        <label className="absolute right-1.5 top-1.5 z-10 grid h-6 w-6 cursor-pointer place-items-center rounded-md bg-white/90 ring-1 ring-slate-300">
          <input type="checkbox" checked={!!selected} onChange={() => onToggle(f)} className="h-4 w-4 accent-brand-600" />
        </label>
        <div onClick={(e) => { e.preventDefault(); onOpen?.(f) }} title="Open"
          className="h-full w-full cursor-zoom-in [&_a]:pointer-events-none">
          <ChatImage att={{ name: f.name, url: f.url }} className="h-full w-full object-contain" />
        </div>
        {f.bucket && (
          <span className={`absolute left-1.5 top-1.5 rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase ring-1 ${BUCKET_STYLE[f.bucket] || 'bg-slate-100 text-slate-600 ring-slate-200'}`}>{f.bucket}</span>
        )}
        {busy && <div className="absolute inset-0 grid place-items-center bg-white/60"><span className="h-5 w-5 animate-spin rounded-full border-2 border-slate-300 border-t-brand-500" /></div>}
      </div>
      <div className="border-t border-slate-100 p-2">
        <div className="mb-1.5 truncate text-[11px] text-slate-500" title={f.artwork_no}>{f.artwork_no}</div>
        <div className="grid grid-cols-2 gap-1">
          {FILE_BUCKETS.map((b) => (
            <button key={b.id} onClick={() => pick(b.id)} disabled={busy} title={b.hint}
              className={`rounded-md px-1 py-1 text-[11px] font-bold ring-1 transition disabled:opacity-50 ${f.bucket === b.id ? (BUCKET_STYLE[b.id] || '') : 'bg-white text-slate-500 ring-slate-200 hover:bg-slate-50'}`}>
              {b.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

// Ek file, ek line. Bahut saari files ek saath sort karne ke liye card-grid se
// behtar hai: kam jagah, kam shor, aur saare button ek hi tarteeb me.
function FileRow({ f, onRoute, selected, onToggle, onOpen }) {
  const [busy, setBusy] = useState(false)
  const go = async (bucket) => {
    setBusy(true)
    try { await onRoute(f, bucket) } finally { setBusy(false) }
  }
  return (
    <div className={`flex items-center gap-3 border-b border-slate-100 px-2 py-2 last:border-0 ${selected ? 'bg-brand-50/60' : 'hover:bg-slate-50'}`}>
      <input type="checkbox" checked={!!selected} onChange={() => onToggle(f)} className="h-4 w-4 shrink-0 accent-brand-600" />
      <div onClick={(e) => { e.preventDefault(); onOpen?.(f) }} title="Open"
        className="h-11 w-11 shrink-0 cursor-zoom-in overflow-hidden rounded-md bg-slate-100 ring-1 ring-slate-200 [&_a]:pointer-events-none">
        <ChatImage att={{ name: f.name, url: f.url }} className="h-full w-full object-cover" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[12px] font-semibold text-slate-700" title={f.artwork_no}>{f.artwork_no}</div>
        {f.bucket && (
          <span className={`mt-0.5 inline-block rounded px-1.5 text-[10px] font-bold uppercase ring-1 ${BUCKET_STYLE[f.bucket] || 'bg-slate-100 text-slate-600 ring-slate-200'}`}>
            {(FILE_BUCKETS.find((b) => b.id === f.bucket) || {}).label || f.bucket}
          </span>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
        {FILE_BUCKETS.map((b) => (
          <button key={b.id} onClick={() => go(b.id)} disabled={busy} title={b.hint}
            className={`rounded-md px-2 py-1 text-[11px] font-bold ring-1 transition disabled:opacity-50 ${BUCKET_STYLE[b.id]} hover:brightness-95`}>
            {b.label}
          </button>
        ))}
        {busy && <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-brand-500" />}
      </div>
    </div>
  )
}

// Chuni hui file badi karke, uske buttons ke saath. Pehle thumbnail par click
// naya browser tab khol deta tha — agent CRM se bahar nikal jaata tha aur wapas
// aakar dobara dhoondhna padta tha. Ab wahin, list ke bagal me.
function FilePreview({ f, onRoute, onClose }) {
  const [busy, setBusy] = useState(false)
  if (!f) return null
  const go = async (bucket) => {
    setBusy(true)
    try { await onRoute(f, bucket) } finally { setBusy(false) }
  }
  return (
    <aside className="sticky top-0 flex w-72 shrink-0 flex-col gap-2 self-start rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-[12px] font-bold text-slate-700" title={f.artwork_no}>{f.artwork_no}</div>
          {f.bucket && (
            <span className={`mt-0.5 inline-block rounded px-1.5 text-[10px] font-bold uppercase ring-1 ${BUCKET_STYLE[f.bucket] || 'bg-slate-100 text-slate-600 ring-slate-200'}`}>
              {(FILE_BUCKETS.find((b) => b.id === f.bucket) || {}).label || f.bucket}
            </span>
          )}
        </div>
        <button onClick={onClose} className="shrink-0 text-lg leading-none text-slate-300 hover:text-slate-600">×</button>
      </div>
      <div className="grid aspect-square place-items-center overflow-hidden rounded-lg bg-slate-50 ring-1 ring-slate-200">
        <ChatImage att={{ name: f.name, url: f.url }} className="h-full w-full object-contain" />
      </div>
      <div className="grid grid-cols-2 gap-1">
        {FILE_BUCKETS.map((b) => (
          <button key={b.id} onClick={() => go(b.id)} disabled={busy} title={b.hint}
            className={`rounded-md px-2 py-1.5 text-[11px] font-bold ring-1 transition disabled:opacity-50 ${BUCKET_STYLE[b.id]} hover:brightness-95`}>
            {b.label}
          </button>
        ))}
      </div>
      {busy && <div className="text-center text-[11px] text-slate-400">Filing…</div>}
    </aside>
  )
}

function FilesTab({ conv }) {
  const toast = useToast()
  const [files, setFiles] = useState([])
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState(null)
  const [sel, setSel] = useState(() => new Set())   // selected artwork_no for bulk routing
  const [bulkBusy, setBulkBusy] = useState(false)
  // Card ya list — agent ka chunav yaad rehta hai. List bulk sorting ke liye behtar
  // hai (kam shor), card tab jab tasveer dekh kar faisla karna ho.
  const [open, setOpen] = useState(null)        // side panel me khuli file
  const [view, setView] = useState(() => { try { return localStorage.getItem('tcFilesView') || 'card' } catch { return 'card' } })
  const setViewSaved = (v) => { setView(v); try { localStorage.setItem('tcFilesView', v) } catch { /* ignore */ } }
  const cid = conv?.id

  useEffect(() => {
    let cancelled = false
    setFiles([]); setErr(null); setSel(new Set()); setOpen(null)
    if (!cid) return
    setLoading(true)
    api.get(`/api/files?conversation_id=${encodeURIComponent(cid)}`)
      .then((r) => { if (!cancelled) setFiles(Array.isArray(r) ? r : []) })
      .catch((e) => { if (!cancelled) setErr(e.message || 'load failed') })
      .finally(() => { if (!cancelled) setLoading(false) })
  }, [cid])

  // core route (no toast) — used by single + bulk
  const applyRoute = async (f, bucket) => {
    await api.post('/api/files/route', { conversation_id: cid, artwork_no: f.artwork_no, name: f.name, bucket })
    if (bucket === 'TRASH') {
      setFiles((xs) => xs.filter((x) => x.artwork_no !== f.artwork_no))
      setOpen((o) => (o && o.artwork_no === f.artwork_no ? null : o))
    } else {
      setFiles((xs) => xs.map((x) => x.artwork_no === f.artwork_no ? { ...x, bucket } : x))
      setOpen((o) => (o && o.artwork_no === f.artwork_no ? { ...o, bucket } : o))
    }
  }
  const onRoute = async (f, bucket) => {
    try { await applyRoute(f, bucket); toast(bucket === 'TRASH' ? 'Moved to trash' : `Saved to ${bucket}`, 'success') }
    catch (e) { toast(e.message || 'Routing failed', 'error') }
  }

  const toggle = (f) => setSel((s) => { const n = new Set(s); n.has(f.artwork_no) ? n.delete(f.artwork_no) : n.add(f.artwork_no); return n })
  const allShown = files.map((f) => f.artwork_no)
  const selectAll = () => setSel(new Set(allShown))
  const clearSel = () => setSel(new Set())
  const bulkRoute = async (bucket) => {
    const picks = files.filter((f) => sel.has(f.artwork_no))
    if (!picks.length) return
    setBulkBusy(true)
    let ok = 0, fail = 0, why = ''
    for (const f of picks) {
      try { await applyRoute(f, bucket); ok++ }
      catch (e) { fail++; if (!why) why = e?.message || 'unknown error' }   // pehli asli wajah dikhao
    }
    setBulkBusy(false); clearSel()
    toast(`${ok} filed to ${bucket}${fail ? ` · ${fail} failed — ${why}` : ''}`, fail ? 'error' : 'success')
  }

  const routed = files.filter((f) => f.bucket).length
  return (
    <div className="nice-scroll min-h-0 flex-1 overflow-y-auto px-6 py-5">
      <div className="flex items-center justify-between">
        <div className="text-lg font-bold">Files</div>
        <div className="flex items-center gap-3">
          {files.length > 0 && <div className="text-xs text-slate-500">{routed}/{files.length} filed</div>}
          <div className="flex rounded-lg bg-slate-100 p-0.5">
            {[['card', 'Cards'], ['list', 'List']].map(([v, label]) => (
              <button key={v} onClick={() => setViewSaved(v)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-bold transition ${view === v ? 'bg-white text-slate-800 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <p className="mb-3 text-xs text-slate-500">New files the client sent that still need filing. Put each one where it belongs — or tick several and file them together.</p>
      {files.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
          {sel.size === 0 ? (
            <button onClick={selectAll} className="text-xs font-semibold text-brand-600 hover:text-brand-700">Select all ({files.length})</button>
          ) : (
            <>
              <span className="text-xs font-bold text-slate-700">{sel.size} selected</span>
              <button onClick={clearSel} className="text-xs font-semibold text-slate-400 hover:text-slate-600">Clear</button>
              <span className="ml-1 text-[11px] text-slate-400">→ file all to:</span>
              {FILE_BUCKETS.map((b) => (
                <button key={b.id} onClick={() => bulkRoute(b.id)} disabled={bulkBusy} title={b.hint}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-bold ring-1 transition disabled:opacity-50 ${BUCKET_STYLE[b.id] || 'bg-white text-slate-500 ring-slate-200'} hover:brightness-95`}>
                  {b.label}
                </button>
              ))}
              {bulkBusy && <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-brand-500" />}
            </>
          )}
        </div>
      )}
      {loading ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center text-sm text-slate-500">Loading files…</div>
      ) : err ? (
        <div className="rounded-xl border border-dashed border-rose-300 bg-rose-50 p-8 text-center text-sm text-rose-600">Could not load files: {err}</div>
      ) : files.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-8 text-center text-sm text-slate-500">No new files to sort. New files the client sends will appear here for filing.</div>
      ) : (
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            {view === 'list' ? (
              <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                {files.map((f) => (
                  <FileRow key={f.artwork_no} f={f} onRoute={onRoute} onOpen={setOpen}
                    selected={sel.has(f.artwork_no)} onToggle={toggle} />
                ))}
              </div>
            ) : (
              <div className={`grid gap-3 ${open ? 'grid-cols-2 lg:grid-cols-3' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4'}`}>
                {files.map((f) => (
                  <FileCard key={f.artwork_no} f={f} onRoute={onRoute} onOpen={setOpen}
                    selected={sel.has(f.artwork_no)} onToggle={toggle} />
                ))}
              </div>
            )}
          </div>
          <FilePreview f={open} onRoute={onRoute} onClose={() => setOpen(null)} />
        </div>
      )}
    </div>
  )
}

// Conversation summary for an agent taking over. Generated on a button, SAVED to the
// DB, and updated INCREMENTALLY (only new messages are sent to AI, not the whole chat).
const SUMMARY_WINDOWS = [
  { k: 'full', label: 'Full chat' }, { k: '1', label: 'Last 1 day' }, { k: '2', label: 'Last 2 days' },
  { k: '3', label: 'Last 3 days' }, { k: '7', label: 'Last 7 days' }, { k: 'custom', label: 'Custom' },
]
const winLabel = (w) => (w?.from || w?.to) ? `${w.from || '…'} → ${w.to || '…'}` : w?.days ? `Last ${w.days} day${w.days > 1 ? 's' : ''}` : 'Full chat'

// The summary body cards (overview / key points / status / next step) — shared by the
// persisted running summary and one-off ad-hoc (windowed) summaries.
function SummaryCards({ s }) {
  return (<>
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="text-sm font-bold">📝 Conversation summary</div>
      <p className="mt-2 whitespace-pre-wrap text-sm text-slate-700">{s.overview}</p>
    </div>
    {Array.isArray(s.keyPoints) && s.keyPoints.length > 0 && (
      <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
        <div className="text-sm font-bold">Key points</div>
        <ul className="mt-2 space-y-1.5">
          {s.keyPoints.map((k, i) => (
            <li key={i} className="flex gap-2 text-sm text-slate-700"><span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-brand-500"></span><span>{k}</span></li>
          ))}
        </ul>
      </div>
    )}
    <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Current status</div>
        <p className="mt-1 text-sm font-medium text-slate-800">{s.status || '—'}</p>
      </div>
      <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-emerald-600">Next step</div>
        <p className="mt-1 text-sm font-medium text-emerald-900">{s.nextStep || '—'}</p>
      </div>
    </div>
  </>)
}

function SummaryTab({ conv, msgCount }) {
  const toast = useToast()
  const [info, setInfo] = useState(null)    // persisted running (full) summary
  const [adhoc, setAdhoc] = useState(null)  // one-off windowed/custom-prompt result { summary, count, window }
  const [loading, setLoading] = useState(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState(null)
  const [win, setWin] = useState('full')    // full | 1 | 2 | 3 | 7 | custom
  const [from, setFrom] = useState(''); const [to, setTo] = useState('')
  const [prompt, setPrompt] = useState(''); const [defaultPrompt, setDefaultPrompt] = useState('')
  const [promptOpen, setPromptOpen] = useState(false)
  const cid = conv?.id

  // Cheap GET: saved running summary + new-message count + current prompt. No AI cost.
  useEffect(() => {
    let cancelled = false
    setInfo(null); setError(null); setAdhoc(null); setWin('full')
    if (!cid) return
    setLoading(true)
    api.get(`/api/ai/summary/${encodeURIComponent(cid)}`)
      .then((r) => { if (cancelled) return; if (r.empty) { setError('No messages in this chat yet.'); return } setInfo(r); setPrompt(r.prompt || ''); setDefaultPrompt(r.defaultPrompt || r.prompt || '') })
      .catch((ex) => { if (!cancelled) setError(ex.message || 'Summary failed') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [cid, msgCount])

  // Generate: window + (optionally edited) prompt. savePrompt=true persists it as the new default.
  const runGenerate = (savePrompt = false) => {
    if (!cid) return
    if (win === 'custom' && !from && !to) { toast('Custom range: choose a From/To date', 'info'); return }
    setWorking(true)
    const body = { prompt, savePrompt }
    if (win === 'custom') { body.from = from; body.to = to }
    else if (win !== 'full') body.days = Number(win)
    api.post(`/api/ai/summary/${encodeURIComponent(cid)}`, body)
      .then((r) => {
        if (r.empty === 'window') { setAdhoc(null); toast('No messages in this time window', 'info'); return }
        if (r.adhoc) { setAdhoc({ summary: r.summary, count: r.count, window: r.window }); toast('Summary ready', 'success') }
        else { setInfo((p) => ({ ...(p || {}), cached: true, stale: false, newCount: 0, summary: r.summary, summaryAt: r.summaryAt })); setAdhoc(null); toast(r.mode === 'incremental' ? 'Summary updated with new messages' : 'Summary saved', 'success') }
        if (savePrompt) toast('Prompt saved as default ✓', 'success')
      })
      .catch((ex) => toast(ex.message || 'Failed', 'error'))
      .finally(() => setWorking(false))
  }

  if (!cid) return <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-sm text-slate-500">Select a conversation.</div>
  if (loading && !info) return <div className="rounded-xl border border-dashed border-violet-300 bg-violet-50/40 p-6 text-center text-sm text-violet-700">📝 Loading summary…</div>
  if (error) return <div className="rounded-xl border border-dashed border-amber-300 bg-amber-50 p-6 text-center text-sm text-amber-700">{error}</div>

  const s = adhoc ? adhoc.summary : info?.summary
  const savedAt = !adhoc && info?.summaryAt ? new Date(info.summaryAt).toLocaleString() : null
  const promptEdited = prompt.trim() !== defaultPrompt.trim()
  const isDefaultRun = win === 'full' && !promptEdited

  return (
    <>
      {/* Controls: time-window + editable prompt */}
      <div className="mb-3 rounded-xl border border-slate-200 bg-white p-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-0.5 text-[11px] font-semibold text-slate-500">Period:</span>
          {SUMMARY_WINDOWS.map((o) => (
            <button key={o.k} onClick={() => setWin(o.k)}
              className={`rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${win === o.k ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>{o.label}</button>
          ))}
        </div>
        {win === 'custom' && (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
            <span>From</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="rounded-md border border-slate-200 px-2 py-1 text-slate-700" />
            <span>To</span><input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="rounded-md border border-slate-200 px-2 py-1 text-slate-700" />
          </div>
        )}

        <div className="mt-2 border-t border-slate-100 pt-2">
          <button onClick={() => setPromptOpen((v) => !v)} className="flex w-full items-center justify-between text-[11px] font-semibold text-slate-500 hover:text-slate-700">
            <span>⚙️ Summary prompt{promptEdited && <span className="ml-1 rounded bg-amber-100 px-1 text-[9px] text-amber-700">edited</span>}</span>
            <span className="text-slate-400">{promptOpen ? '▲ hide' : '▼ edit'}</span>
          </button>
          {promptOpen && (
            <div className="mt-2">
              <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={4}
                placeholder="What kind of summary do you want… (e.g. focus on pricing & objections, or a 2-line TL;DR)"
                className="w-full resize-y rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-[12px] leading-relaxed outline-none focus:border-brand-500 focus:bg-white" />
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                <button onClick={() => setPrompt(defaultPrompt)} className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">Reset to default</button>
                <button onClick={() => runGenerate(true)} disabled={working} className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100 disabled:opacity-50">💾 Save as default + Generate</button>
              </div>
              <p className="mt-1 text-[10px] text-slate-400">The output format (overview / key points / status / next step) stays fixed — only the style/focus changes.</p>
            </div>
          )}
        </div>

        <div className="mt-2 flex items-center justify-between gap-2 border-t border-slate-100 pt-2">
          <span className="text-[11px] text-slate-400">{isDefaultRun ? 'Running summary of the whole chat (saved).' : 'Ad-hoc — does not touch the running summary.'}</span>
          <button onClick={() => runGenerate(false)} disabled={working} className="rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50">{working ? 'Generating…' : (isDefaultRun ? '↻ Generate / Update' : '✨ Generate')}</button>
        </div>
      </div>

      {/* Ad-hoc result banner */}
      {adhoc && (
        <div className="mb-3 flex items-center justify-between gap-2 rounded-lg border border-violet-200 bg-violet-50 p-2.5">
          <span className="text-[11px] font-semibold text-violet-800">Ad-hoc summary · {winLabel(adhoc.window)} · {adhoc.count} msgs</span>
          <button onClick={() => setAdhoc(null)} className="shrink-0 text-[11px] font-semibold text-violet-700 underline hover:text-violet-900">← Full summary</button>
        </div>
      )}

      {/* Stale banner — only for the persisted running summary */}
      {!adhoc && info?.stale && info.newCount > 0 && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
          <span className="text-xs font-semibold text-amber-800">{info.newCount} new message{info.newCount > 1 ? 's' : ''} since this summary.</span>
          <button onClick={() => runGenerate(false)} disabled={working} className="shrink-0 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-600 disabled:opacity-50">{working ? 'Updating…' : '↻ Update summary'}</button>
        </div>
      )}

      {/* Body */}
      {s ? <SummaryCards s={s} /> : (
        <div className="rounded-xl border border-dashed border-violet-300 bg-violet-50/40 p-6 text-center">
          <div className="text-2xl">📝</div>
          <p className="mt-1 text-sm font-semibold text-slate-700">No summary yet</p>
          <p className="mt-0.5 text-xs text-slate-500">Choose a period above and press "Generate". The full chat summary will be saved.</p>
        </div>
      )}

      {savedAt && !adhoc && <div className="mt-3 text-right text-[11px] text-slate-400">Saved {savedAt}</div>}
    </>
  )
}

// AI Recommended Reply — answers the customer messages that arrived AFTER the agent's
// last reply (the unanswered ones). Re-generates automatically when new customer
// messages arrive; cheap/no-op when the agent has already replied to the latest.
// reply / info / loading / generate ab parent (chat component) se aate hain — wahi state composer ke
// "click to fill" bar ke saath shared hai, is liye ek hi LLM call dono jagah serve karti hai.
function ResponsesTab({ onSendReply, onSendImage, conv, reply, setReply, info, loading, onGenerate }) {
  const toast = useToast()
  const cid = conv?.id
  const [qa, setQa] = useState(null)       // quick-actions from backend (editable in Settings)
  useEffect(() => { api.get('/api/quick-actions').then(setQa).catch(() => {}) }, [])
  const generate = (force = false) => onGenerate(force)

  return (
    <>
      {AI_REPLY_ON && <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="text-sm font-bold">✨ AI Recommended Reply</div>
          <button onClick={() => generate(true)} disabled={loading || !cid} className="rounded-md border border-violet-200 px-2.5 py-1 text-[11px] font-semibold text-violet-700 hover:bg-violet-50 disabled:opacity-50">{loading ? '…' : '↻ Regenerate'}</button>
        </div>

        {!cid ? (
          <p className="mt-3 text-sm text-slate-500">Select a conversation.</p>
        ) : loading && !reply ? (
          <p className="mt-3 text-sm text-violet-700">✨ Generating reply for unanswered messages…</p>
        ) : info?.empty ? (
          <p className="mt-3 text-sm text-slate-500">No messages in this chat yet.</p>
        ) : info && info.pending === false && !reply ? (
          <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50/50 p-3 text-sm text-emerald-800">
            ✅ You've already replied to the latest customer message — nothing pending.
            <button onClick={() => generate(true)} className="ml-2 font-semibold text-violet-700 underline hover:text-violet-800">Generate anyway</button>
          </div>
        ) : (
          <>
            {info?.pendingCount > 0 && Array.isArray(info.pendingMessages) && (
              <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-2.5">
                <div className="text-[11px] font-semibold text-amber-700">Replying to {info.pendingCount} unanswered customer message{info.pendingCount > 1 ? 's' : ''}{info.detectedLanguage ? ` · ${info.detectedLanguage}` : ''}:</div>
                <ul className="mt-1 space-y-0.5">
                  {info.pendingMessages.map((t, i) => <li key={i} className="truncate text-xs text-slate-700">• {t}</li>)}
                </ul>
              </div>
            )}
            <textarea value={reply} onChange={(e) => setReply(e.target.value)} rows={5}
              className="mt-3 w-full resize-none rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:bg-white" />
            <div className="mt-3 flex items-center gap-2">
              <button onClick={() => { if (reply.trim()) { onSendReply(reply); toast('Reply sent to chat', 'success') } }} disabled={!reply.trim()} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50">▶ Send</button>
              <button onClick={() => { navigator.clipboard?.writeText(reply); toast('Copied', 'success') }} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50">Copy</button>
            </div>
          </>
        )}
      </div>}

      {/* Quick-send panels — responsive: side-by-side when wide, stacked when narrow.
          auto-fit reacts to the AI panel's actual width (not the viewport). */}
      <div className="mt-3 grid items-start gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))' }}>
        <SendPanel title="Communication Actions" items={qa?.communication || COMM_ITEMS} onSendReply={onSendReply} onSendImage={onSendImage} />
        <SendPanel title="Payment Methods" hint="tick + Send" items={withKeys(qa?.payment, PAY_ITEMS)} onSendReply={onSendReply} onSendImage={onSendImage} />
        <SendPanel title="Document" items={qa?.document || DOC_ITEMS} onSendReply={onSendReply} onSendImage={onSendImage} />
      </div>
    </>
  )
}

function ActionsTab({ ai, onAnalyze }) {
  const toast = useToast()
  const a = ai?.analysis
  const [done, setDone] = useState(new Set())
  if (!a) return <AnalyzePrompt onAnalyze={onAnalyze} loading={ai?.loading} />
  const actions = a.suggestedActions || []
  const missing = a.missingInfo || []
  const pCls = (p) => p === 'High' ? 'text-emerald-600' : p === 'Medium' ? 'text-amber-600' : 'text-slate-500'
  return (
    <>
      {a.agentScore && (
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-sm font-bold">Agent Professionalism Score</div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className={`text-3xl font-extrabold ${scoreTone(a.agentScore.score).text}`}>{a.agentScore.score}</span>
            <span className="text-sm text-slate-500">/100</span>
            {a.agentScore.label && <span className={`ml-2 rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${scoreTone(a.agentScore.score).soft}`}>{a.agentScore.label}</span>}
          </div>
        </div>
      )}
      {Array.isArray(a.insights) && a.insights.length > 0 && (
        <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-sm font-bold">AI Interpretation</div>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-700">
            {a.insights.map((x, i) => <li key={i}>{x}</li>)}
          </ul>
        </div>
      )}
      <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
        <div className="text-sm font-bold">AI Suggested Actions</div>
        {actions.length === 0 ? <p className="mt-2 text-xs text-slate-500">No actions suggested.</p> : (
          <ul className="mt-3 space-y-3 text-sm">
            {actions.map((act, i) => (
              <li key={i} className="rounded-lg border border-slate-200 p-3" style={{ opacity: done.has(i) ? 0.4 : 1 }}>
                <div className="flex items-start gap-3">
                  <div className="flex-1">
                    <div className="font-semibold">{act.title}</div>
                    <div className="text-xs text-slate-500">Reason: {act.reason}</div>
                    <div className={`text-xs font-semibold ${pCls(act.priority)}`}>Priority: {act.priority}</div>
                  </div>
                  <button onClick={() => { setDone((s) => new Set(s).add(i)); toast(`✓ ${act.title}`, 'success') }} className="shrink-0 rounded-lg bg-brand-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-brand-700">Done</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      {missing.length > 0 && (
        <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-sm font-bold">Missing Information</div>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-700">
            {missing.map((m, i) => <li key={i}>{m}</li>)}
          </ul>
        </div>
      )}
    </>
  )
}

function DesignerTab({ conv }) {
  const toast = useToast()
  const PRIORITY_CLS = {
    High:   'bg-rose-50 text-rose-700 hover:bg-rose-100',
    Medium: 'bg-amber-50 text-amber-700 hover:bg-amber-100',
    Low:    'bg-emerald-50 text-emerald-700 hover:bg-emerald-100',
  }
  const cid = conv?.id
  const [rows, setRows] = useState([])
  const [team, setTeam] = useState([])       // real team member names
  const [extracting, setExtracting] = useState(false)
  const nextRef = useRef(1)

  // Load saved jobs for this conversation + the real team list.
  useEffect(() => {
    const jobs = Array.isArray(conv?.designer_jobs) ? conv.designer_jobs : []
    setRows(jobs)
    nextRef.current = jobs.reduce((m, r) => Math.max(m, r.id || 0), 0) + 1
  }, [cid, conv?.designer_jobs])
  useEffect(() => {
    api.get('/api/users').then((us) => setTeam((us || []).map((u) => u.name).filter(Boolean))).catch(() => {})
  }, [])

  // Persist the whole jobs array on the conversation (survives reload, shared with team).
  const persist = (newRows) => {
    setRows(newRows)
    if (cid) api.patch(`/api/conversations/${encodeURIComponent(cid)}`, { designer_jobs: newRows }).catch(() => {})
  }
  const update = (id, patch) => persist(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)))
  const remove = (id) => persist(rows.filter((r) => r.id !== id))
  const addRow = () => {
    const id = nextRef.current++
    const yr = new Date().getFullYear()
    persist([...rows, { id, code: `AW-${yr}-${String(id).padStart(3, '0')}`, assignee: '', priority: 'Medium', instructions: '', checked: false }])
  }
  const extract = async () => {
    if (!cid) return
    setExtracting(true)
    try {
      const r = await api.post(`/api/ai/designer-jobs/${encodeURIComponent(cid)}`, {})
      if (r.empty) { toast('No messages in this chat yet', 'info'); return }
      const jobs = r.jobs || []
      nextRef.current = jobs.reduce((m, x) => Math.max(m, x.id || 0), 0) + 1
      setRows(jobs)   // server already saved them
      toast(jobs.length ? `${jobs.length} design task${jobs.length > 1 ? 's' : ''} extracted` : 'No design tasks found', 'success')
    } catch (ex) { toast(ex.message || 'Failed', 'error') }
    finally { setExtracting(false) }
  }

  const selectedCount = rows.filter((r) => r.checked).length
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h4 className="flex items-center gap-2 text-sm font-bold"><span className="text-violet-600">✨</span> Designer Jobs</h4>
          <p className="mt-0.5 text-xs text-slate-500">All artworks and tasks extracted from this conversation.</p>
        </div>
        <button onClick={extract} disabled={extracting || !cid} className="shrink-0 rounded-lg bg-violet-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50">{extracting ? 'Extracting…' : '✨ Extract from chat'}</button>
      </div>
      {rows.length === 0 && (
        <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-5 text-center text-xs text-slate-500">
          No designer jobs yet. Press <b>"✨ Extract from chat"</b> — AI will pull design tasks from this chat, or add them manually below.
        </div>
      )}
      <ul className="space-y-2">
        {rows.map((row, idx) => {
          return (
            <li key={row.id} className="flex items-start gap-2 rounded-lg border border-slate-200 bg-white p-2.5">
              <input type="checkbox" checked={row.checked} onChange={(e) => update(row.id, { checked: e.target.checked })} className="mt-1 h-3.5 w-3.5 shrink-0 accent-brand-600" />
              <div className="grid w-8 shrink-0 place-items-center text-xs font-semibold text-slate-500">{idx + 1}</div>
              <div className="shrink-0">
                <div className="grid h-12 w-12 place-items-center rounded-md bg-slate-900 ring-1 ring-slate-200 text-[10px] font-bold text-white">{(row.code || '').split('-').pop()}</div>
                <div className="mt-1 text-center text-[10px] text-slate-500">{row.code}</div>
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                {row.title && <div className="text-xs font-semibold text-slate-700">{row.title}</div>}
                <select value={row.assignee} onChange={(e) => update(row.id, { assignee: e.target.value })} className="flex w-full items-center justify-between rounded-md border border-slate-200 bg-white px-2 py-1 text-xs">
                  <option value="">Unassigned</option>
                  {team.map((name) => <option key={name} value={name}>{name}</option>)}
                </select>
                <select value={row.priority} onChange={(e) => update(row.id, { priority: e.target.value })} className={`flex w-full items-center justify-between rounded-md px-2 py-1 text-xs font-semibold ${PRIORITY_CLS[row.priority]}`}>
                  <option>High</option><option>Medium</option><option>Low</option>
                </select>
                <input type="text" value={row.instructions}
                  onChange={(e) => setRows((xs) => xs.map((r) => (r.id === row.id ? { ...r, instructions: e.target.value } : r)))}
                  onBlur={() => persist(rows)}
                  placeholder="Enter instructions..." className="w-full rounded-md border border-slate-200 px-2 py-1 text-xs outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20" />
              </div>
              <div className="flex shrink-0 flex-col gap-1">
                <button className="grid h-7 w-7 place-items-center rounded-md text-brand-600 hover:bg-brand-50" aria-label="Edit">✎</button>
                <button onClick={() => remove(row.id)} className="grid h-7 w-7 place-items-center rounded-md text-rose-500 hover:bg-rose-50" aria-label="Delete">🗑</button>
              </div>
            </li>
          )
        })}
      </ul>
      <button onClick={addRow} className="mt-3 flex w-full flex-col items-center justify-center gap-0.5 rounded-lg border border-dashed border-brand-500/40 bg-brand-50/40 py-3 text-sm font-semibold text-brand-600 hover:bg-brand-50">
        <span className="inline-flex items-center gap-1.5">+ Add Row</span>
        <span className="text-[10px] font-normal text-slate-500">Add more artworks / tasks</span>
      </button>
      <div className="mt-3 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-500">{selectedCount} task{selectedCount === 1 ? '' : 's'} selected</span>
        <div className="flex items-center gap-2">
          <button onClick={() => toast('Edit & Resend', 'info')} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-50">✎ Edit &amp; Resend</button>
          <button onClick={() => toast(`Generated ${selectedCount} cards`, 'success')} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-brand-700">✨ Generate Cards</button>
        </div>
      </div>
      <p className="mt-3 inline-flex items-center gap-1.5 text-[11px] text-slate-500">ℹ Only selected tasks will be included in the generated cards.</p>
    </div>
  )
}

const metricRatingCls = (r) => r === 'Needs Improve' ? 'text-rose-600' : (r === 'Pending' || !r) ? 'text-slate-400' : 'text-emerald-600'

function IntentTab({ ai, onAnalyze, conv }) {
  const a = ai?.analysis
  if (!a) return <AnalyzePrompt onAnalyze={onAnalyze} loading={ai?.loading} />
  const intent = a.intent || {}
  const ci = a.customerInsights || {}
  const sent = a.sentiment || {}
  const am = a.agentMetrics || {}
  const tone = sentimentTone(sent.label)
  const objections = Array.isArray(a.objections) ? a.objections : []
  const convProb = a.leadPrediction?.conversionProbability
  const METRICS = [
    ['First Response Time', am.firstResponseTime], ['Avg Response Time', am.avgResponseTime],
    ['Resolution Rate', am.resolutionRate], ['Conversation Control', am.conversationControl],
    ['Information Collection', am.informationCollection], ['CTA Effectiveness', am.ctaEffectiveness],
    ['Objection Handling', am.objectionHandling], ['Follow-up Discipline', am.followupDiscipline],
  ].filter(([, v]) => v && (v.value || v.rating))
  const rows = [
    ['Product Interest', ci.productInterest], ['Design Theme', ci.designTheme],
    ['Buyer Type', ci.buyerType], ['Buying Signals', ci.buyingSignals],
    ['Urgency', ci.urgency], ['Budget Sensitivity', ci.budgetSensitivity],
    ['Decision Maker', ci.decisionMaker], ['Engagement Level', ci.engagement],
    ['Repeat Customer', ci.repeatCustomer],
  ].filter((r) => r[1])
  return (
    <>
      {METRICS.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <h4 className="mb-3 flex items-center gap-1.5 text-sm font-bold"><span className="text-violet-600">📊</span> Agent Performance Matrices</h4>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {METRICS.map(([label, m], i) => (
              <div key={i} className="rounded-lg bg-slate-50 p-2.5">
                <div className="text-[10px] text-slate-500">{label}</div>
                <div className="text-base font-bold">{m.value || '—'}</div>
                <div className={`text-[11px] font-semibold ${metricRatingCls(m.rating)}`}>{m.rating || '—'}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-bold">Detected Intent</h4>
          {intent.confidence != null && <div className="text-right"><div className="text-[10px] uppercase tracking-wide text-slate-400">Confidence</div><div className="text-sm font-bold text-emerald-600">{intent.confidence}%</div></div>}
        </div>
        {intent.primary && <div className="mt-3"><div className="text-xs text-slate-500">Primary Intent</div><div className="mt-1"><span className="inline-flex rounded-md bg-brand-50 px-2 py-1 text-xs font-semibold text-brand-700">{intent.primary}</span></div></div>}
        {intent.summary && <div className="mt-3 text-sm"><div className="text-xs text-slate-500">Intent Summary</div><p className="mt-1 text-slate-700">{intent.summary}</p></div>}
      </div>

      {rows.length > 0 && (
        <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4 text-sm">
          <h4 className="mb-3 text-sm font-bold">Customer Insights</h4>
          <dl className="grid grid-cols-2 gap-y-2">
            {rows.map(([k, v], i) => (
              <Fragment key={i}><dt className="text-slate-500">{k}</dt><dd className="font-semibold">{v}</dd></Fragment>
            ))}
          </dl>
        </div>
      )}

      {sent.label && (
        <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between"><h4 className="text-sm font-bold">Sentiment Analysis</h4><span className={`text-xs font-semibold ${tone.text}`}>{sent.label}{sent.score != null ? ` · ${sent.score}%` : ''}</span></div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-100"><div className={`h-full rounded-full ${tone.bar}`} style={{ width: `${sent.score ?? 50}%` }}></div></div>
        </div>
      )}

      {(objections.length > 0 || convProb != null) && (
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {objections.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <h4 className="mb-2 text-sm font-bold">Objections / Concerns</h4>
              <ul className="space-y-1.5 text-xs">
                {objections.map((o, i) => <li key={i} className="flex items-start gap-2"><span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-rose-500" /> {o}</li>)}
              </ul>
            </div>
          )}
          {convProb != null && (
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <h4 className="mb-2 text-sm font-bold">Lead Prediction</h4>
              <div className="text-xs text-slate-500">Conversion Probability</div>
              <div className="text-2xl font-extrabold text-emerald-600">{convProb}%</div>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-100"><div className="h-full bg-emerald-500" style={{ width: `${convProb}%` }} /></div>
              <div className="mt-1 flex justify-between text-[10px] text-slate-400"><span>Low</span><span>High</span></div>
            </div>
          )}
        </div>
      )}

      {(conv?.last_ts || conv?.listTime) && (
        <div className="mt-4 flex items-center gap-1.5 text-xs text-slate-500"><span>📅</span> Last Activity · {fmtClock(conv.last_ts, conv.listTime)}</div>
      )}
    </>
  )
}
