// Andar ki guftagu (Internal Chat) — mere na-parhe paigham + kaun online hai. Owner, 22 Nov 2026.
// Popup (har page par) aur Internal Chat tab dono yahi ek poll baant-te hain, taake server par
// do-do call na jaye. Server: GET /api/coach-inbox?active=0|1
import { useEffect, useSyncExternalStore } from 'react'
import { api } from './api.js'

const EVERY_MS = 8000
const IDLE_MS = 5 * 60e3           // itni der kuch na chhua ho to "Away"
const INPUTS = ['pointerdown', 'pointermove', 'keydown', 'wheel']
const EMPTY = { rows: [], people: [], me: null, loaded: false, attended: true }
let state = { ...EMPTY, openCid: null }
const subs = new Set()
const set = (patch) => { state = { ...state, ...patch }; subs.forEach((f) => f()) }
let timer = null
let lastInput = Date.now()
let seq = 0
let applied = 0                    // sab se naya jawab jo lag chuka — der se aaya purana jawab nahi lagta
const isActive = () => !document.hidden && Date.now() - lastInput < IDLE_MS
// attended = agent waqai samne hai. Chhupa tab ya 5 minute se khali kursi → "Seen" nahi lagta aur
// popup/awaaz nahi rukti; haath lagte hi wapas.
const checkAttended = () => { const a = isActive(); if (a !== state.attended) set({ attended: a }) }
const touched = () => { lastInput = Date.now(); checkAttended() }

// Abhi abhi "dekh liya" kiye — server ki agli baari tak wapas na jhalken. cid → aakhri paigham id
const seenLocal = new Map()

export async function refreshInternal() {
  checkAttended()
  const my = ++seq
  try {
    const d = await api.get(`/api/coach-inbox?active=${isActive() ? 1 : 0}`)
    if (my <= applied) return
    applied = my
    const rows = (Array.isArray(d?.rows) ? d.rows : []).filter((r) => !(Number(seenLocal.get(r.conversation_id)) >= Number(r.last_id)))
    set({ rows, people: Array.isArray(d?.people) ? d.people : [], me: d?.me ?? null, loaded: true })
  } catch { /* agli baari */ }
}
const onVis = () => { if (!document.hidden) { touched(); refreshInternal() } else checkAttended() }
function start() {
  if (timer) return
  touched()
  refreshInternal()
  timer = setInterval(refreshInternal, EVERY_MS)
  document.addEventListener('visibilitychange', onVis)
  for (const e of INPUTS) window.addEventListener(e, touched, { passive: true })
}
function stop() {
  clearInterval(timer)
  timer = null
  applied = seq                    // raaste ka jawab ab kuch set na kare (logout ke baad)
  seenLocal.clear()
  state = { ...EMPTY, openCid: null }
  document.removeEventListener('visibilitychange', onVis)
  for (const e of INPUTS) window.removeEventListener(e, touched)
}
const subscribe = (f) => {
  subs.add(f)
  start()
  return () => { subs.delete(f); if (!subs.size) stop() }
}
export const useInternal = () => useSyncExternalStore(subscribe, () => state)
export const useAttended = () => useSyncExternalStore(subscribe, () => state.attended)

/** Jis chat ka Internal Chat samne khula hai us ka popup nahi chahiye. */
export function useOpenInternal(cid) {
  useEffect(() => {
    set({ openCid: cid || null })
    return () => set({ openCid: null })
  }, [cid])
}

/** "Dekh liya" — sirf us paigham tak jo waqai samne aaya (upTo), us se aage ka nahi. */
export function markInternalSeen(cid, upTo) {
  if (!cid || !upTo) return Promise.resolve()
  seenLocal.set(cid, Math.max(Number(seenLocal.get(cid)) || 0, Number(upTo)))
  set({ rows: state.rows.filter((r) => !(r.conversation_id === cid && Number(r.last_id) <= Number(upTo))) })
  return api.post(`/api/coach/${encodeURIComponent(cid)}/read`, { upTo: Number(upTo) })
    .catch((e) => { seenLocal.delete(cid); throw e })
}

/** Us chat ka Internal Chat kholo — kisi bhi page se. */
export const OPEN_KEY = 'crmOpenInternal'
export function openInternal(row, nav, pathname) {
  const d = { id: row.conversation_id, where: row.where, customer: row.customer }
  if (pathname === '/dashboard') { window.dispatchEvent(new CustomEvent('crm-open-internal', { detail: d })); return }
  try { sessionStorage.setItem(OPEN_KEY, JSON.stringify(d)) } catch { /* private */ }
  nav(`/dashboard?conv=${encodeURIComponent(d.id)}`)
}

export function agoText(ts, now = Date.now()) {
  const t = typeof ts === 'number' ? ts : Date.parse(ts)
  if (!t) return ''
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} d ago`
}
export const msgLine = (m) => m?.body || (m?.kind === 'audio' ? '🎤 Voice note' : m?.kind === 'file' ? `📎 ${m.fileName || 'File'}` : '')
