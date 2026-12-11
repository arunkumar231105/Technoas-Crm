// Jawab ke intezar wale alerts (owner, 16 Nov 2026) — CRM ka Alerts page, chat ke upar ka
// popup aur sidebar ki ginti, teeno yahi se. Server (/api/chat-alerts) batata hai kaun sa
// customer kab se intezar me hai; supervisor ko sab, agent ko sirf apni chats.
import { useCallback, useEffect, useState } from 'react'
import { api } from './api.js'

export const CRITICAL_SEC = 60
export const BREACHED_SEC = 300

export const waitedSec = (row, now = Date.now()) => Math.max(0, Math.round((now - Date.parse(row.since)) / 1000))
export const alertState = (sec) => (sec >= BREACHED_SEC ? 'Breached' : 'Critical')
export function fmtWait(s) {
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`
}

/** Har `everyMs` par taaza; tab chhupa ho to ruk jata hai, wapas aate hi foran. */
export function useChatAlerts(everyMs = 15000) {
  const [data, setData] = useState({ rows: [], replied: [], scope: 'mine', loaded: false, error: null })
  const load = useCallback(() => {
    api.get('/api/chat-alerts')
      .then((d) => setData({ rows: Array.isArray(d?.rows) ? d.rows : [], replied: Array.isArray(d?.replied) ? d.replied : [], scope: d?.scope || 'mine', loaded: true, error: null }))
      .catch((e) => setData((x) => ({ ...x, loaded: true, error: e?.message || 'Could not load alerts' })))
  }, [])
  useEffect(() => {
    load()
    const t = setInterval(() => { if (!document.hidden) load() }, everyMs)
    const onVis = () => { if (!document.hidden) load() }
    document.addEventListener('visibilitychange', onVis)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVis) }
  }, [load, everyMs])
  return { ...data, reload: load }
}

// Alert band karna, wajah ke saath (owner, 18 Nov 2026). Server sab ke liye hatata hai.
// Affirmation / Irrelevant: customer phir likhe to alert wapas. Unsubscribe: chat par
// 'Unsubscribe' tag — us chat ke alert band.
export const CLOSE_REASONS = [
  { id: 'affirmation', label: 'Affirmation', icon: '👍', tip: 'Customer only said thanks / OK / 👍 — no reply needed. The alert comes back if they write again.' },
  { id: 'irrelevant', label: 'Irrelevant', icon: '🚫', tip: 'Not something to answer (e.g. a "Get Offers" button tap or automatic text). The alert comes back if they write again.' },
  { id: 'unsubscribe', label: 'Unsubscribe', icon: '🔕', tip: 'Customer asked to stop. Tags the chat "Unsubscribe" — no more alerts or push for it until the tag is removed.' },
]
export const closeAlert = (conversationId, reason) =>
  api.post(`/api/chat-alerts/${encodeURIComponent(conversationId)}/close`, { reason })
export const confirmClose = (reason, customer) =>
  reason !== 'unsubscribe' || window.confirm(`Tag ${customer || 'this chat'} as Unsubscribe? Alerts for this chat stop until someone removes the tag.`)

/** Har second aage badhne wali ghari (intezar ka timer). */
export function useTick(ms = 1000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t) }, [ms])
  return now
}
