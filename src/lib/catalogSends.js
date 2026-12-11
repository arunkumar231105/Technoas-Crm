// Catalog → chat sends, recorded for the Output Vault "Catalog" tab (9 Dec 2026, owner:
// "send to chat kare to output vault me bhi save ho — pata chale kab kis ne bheja").
//
// Record catalog site par rehta hai (/api/apparel-catalog/catalog-sends → :8110), CRM backend
// ko chhede baghair. Site record tab hi rakhti hai jab CRM khud us chat me wo message dikhaye —
// kis ne / kab / bheji copy ka naam wahin se leti hai. Is liye yahan se sirf pehchaan jati hai.
//
// Kabhi save na ho (net gaya, site restart) to record localStorage ki qatar me rehta hai aur agli
// baar Catalog ya Output Vault khulne par dobara bheja jata hai; ek hi message do baar save nahi hota
// (site messageId par rokti hai). Output Vault ka Catalog tab chuni hui chat ke messages se bhi
// milata hai, is liye qatar bhi gum ho jaye to woh customer kholte hi record ban jata hai.
import { getToken } from './api.js'

const URL_ = '/api/apparel-catalog/catalog-sends'
const KEY = 'catalogSends.pending'
const MAX = 200
const WEEK = 7 * 86400e3

const readQ = () => { try { const v = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v : [] } catch { return [] } }
const writeQ = (q) => { try { localStorage.setItem(KEY, JSON.stringify(q.slice(-MAX))) } catch { /* private window */ } }
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

// → 'ok' | 'retry' | 'drop'
async function postOne(rec) {
  const token = getToken()
  let r
  try {
    r = await fetch(URL_, {
      method: 'POST', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(rec),
    })
  } catch { return 'retry' }
  if (r.ok) return 'ok'
  if (r.status === 400 || r.status === 403) return 'drop'   // bad record / chat not ours — retrying won't help
  return 'retry'                                           // 401 (login later), 409 (message not visible yet), 5xx
}

let flushing = null
export function flushCatalogSends() {
  if (flushing) return flushing
  flushing = (async () => {
    const now = Date.now()
    const done = new Set()   // saved, refused for good, or too old
    for (const rec of readQ()) {
      if (!rec?.messageId || now - (Number(rec.ts) || 0) > WEEK) { done.add(rec?.messageId); continue }
      if ((await postOne(rec)) !== 'retry') done.add(rec.messageId)
    }
    // Re-read: a record queued while we were flushing must stay.
    writeQ(readQ().filter((x) => x?.messageId && !done.has(x.messageId)))
  })().finally(() => { flushing = null })
  return flushing
}

/** Call right after /api/meta/send-file succeeded. Never throws; resolves true once saved. */
export async function recordCatalogSend(rec) {
  for (const delay of [0, 1500, 5000]) {
    if (delay) await wait(delay)
    const res = await postOne(rec)
    if (res === 'ok') return true
    if (res === 'drop') return false
  }
  const q = readQ().filter((x) => x.messageId !== rec.messageId)
  writeQ([...q, rec])
  return false
}

// Messages the catalog sends carry these ids (Catalog.jsx clientId) — used to find sends in a chat.
export const CATALOG_MSG = /^cat(sheet)?-/

/** A record rebuilt from the chat message itself (for sends whose record never got saved). */
export function recordFromMessage(m, conversationId, customerName) {
  const sheet = String(m.id).startsWith('catsheet-')
  const code = String(m.id).split('-')[1] || ''
  const text = String(m.text || '')
  const dash = text.lastIndexOf(' — ')
  return {
    messageId: m.id, conversationId, ts: Number(m.ts) || Date.now(),
    kind: sheet ? 'catalog' : 'photo',
    styleCode: code ? code.toUpperCase() : null,
    title: dash > 0 ? text.slice(0, dash).replace(sheet ? new RegExp(`^${code}\\s+`, 'i') : /^/, '') : text || null,
    color: !sheet && dash > 0 ? text.slice(dash + 3) : null,
    customerName: customerName || null,
  }
}
