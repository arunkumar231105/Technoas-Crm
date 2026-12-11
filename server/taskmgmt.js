// CRM ↔ Decoinks Task Management connector.
// Logs in to the Task Management API as the admin service account, caches the
// 12h JWT, and exposes small helpers so the rest of the CRM can create/read tasks.
// Config via env: TASKMGMT_URL, TASKMGMT_EMAIL, TASKMGMT_PASSWORD.
// (No flows are wired yet — this is just the connection layer.)

const TM_URL = (process.env.TASKMGMT_URL || 'http://31.97.110.197:4100').replace(/\/+$/, '')
const TM_EMAIL = process.env.TASKMGMT_EMAIL || 'info@technocas.com'
const TM_PASSWORD = process.env.TASKMGMT_PASSWORD || ''

export const tmBaseUrl = TM_URL
export function tmConfigured() { return !!(TM_URL && TM_EMAIL && TM_PASSWORD) }

let _token = null
let _exp = 0   // ms epoch when we should refresh the cached token

async function login() {
  const r = await fetch(`${TM_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: TM_EMAIL, password: TM_PASSWORD }),
    signal: AbortSignal.timeout(10000),
  })
  if (!r.ok) {
    const t = await r.text().catch(() => '')
    const e = new Error(`Task Management login failed (${r.status})`); e.status = r.status; e.detail = t.slice(0, 160)
    throw e
  }
  const j = await r.json()
  _token = j.token
  _exp = Date.now() + 11 * 60 * 60 * 1000   // token lives 12h; refresh at 11h
  return _token
}

async function token() {
  if (_token && Date.now() < _exp) return _token
  return login()
}

// Authenticated call to the Task Management API. Re-logins once on a 401.
export async function tm(pathname, { method = 'GET', body, retry = true } = {}) {
  if (!tmConfigured()) { const e = new Error('Task Management not configured (set TASKMGMT_PASSWORD)'); e.status = 503; throw e }
  const t = await token()
  const r = await fetch(`${TM_URL}/api${pathname}`, {
    method,
    headers: { Authorization: `Bearer ${t}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  })
  if (r.status === 401 && retry) { _token = null; return tm(pathname, { method, body, retry: false }) }
  const txt = await r.text()
  let data; try { data = txt ? JSON.parse(txt) : null } catch { data = txt }
  if (!r.ok) { const e = new Error(`Task Management ${method} ${pathname} → ${r.status}`); e.status = r.status; e.data = data; throw e }
  return data
}

// ── Convenience helpers (unauthenticated health + authenticated reads/writes) ──
export async function tmHealth() {
  const r = await fetch(`${TM_URL}/api/health`, { signal: AbortSignal.timeout(8000) })
  if (!r.ok) throw new Error(`Task Management health ${r.status}`)
  return r.json()
}
export const tmStats = () => tm('/tasks/stats')
export const tmListTasks = (params = {}) => { const q = new URLSearchParams(params).toString(); return tm(`/tasks${q ? '?' + q : ''}`) }
export const tmCreateTask = (task) => tm('/tasks', { method: 'POST', body: task })
export const tmUsers = () => tm('/users')
export const tmTask = (id) => tm(`/tasks/${id}`)
// State-machine transition — event: 'start' | 'submit' | 'approve' | 'accept' | 'reject' | 'hold' ...
export const tmTransition = (id, body) => tm(`/tasks/${id}/transition`, { method: 'POST', body })
export const tmComment = (id, body) => tm(`/tasks/${id}/comments`, { method: 'POST', body })
// Fire a business event → Task Management's automation engine creates the matching template tasks.
export const tmFireEvent = (event, entityType, entityId, extra = {}) =>
  tm('/events', { method: 'POST', body: { event, entityType, entityId, ...extra } })
export const tmRemind = (id) => tm(`/tasks/${id}/remind`, { method: 'POST', body: {} })

// CRM ke apne task template chalu/band. Sirf `CRM_` se shuru hone wale —
// Design Studio ke template doosri team ke hain, un ko haath nahi lagta.
export async function tmSetCrmTemplates(active) {
  const { templates = [] } = await tm('/templates')
  const mine = templates.filter((t) => String(t.code || '').startsWith('CRM_'))
  for (const t of mine) {
    if (t.isActive === active) continue
    await tm(`/templates/${t.id}`, { method: 'PATCH', body: { isActive: active } })
  }
  return mine.map((t) => t.code)
}
export const tmNotifications = () => tm('/notifications')

// ── Har shakhs apni shanakht se ─────────────────────────────────────────────
// Oopar ka sab kuch EK admin service account ban kar chalta hai. Automation ke
// liye theek hai, magar screen ke liye ghalat: CRM se bani task par "created by
// admin" likha aata, aur "My Tasks" ka koi matlab na rehta.
//
// Design Studio ne ye yun hal kiya ke nginx task app ko aane wale shakhs ki
// Authentik shanakht de deta hai aur /auth/sso us ke badle usi shakhs ka token
// deta hai. CRM bhi wahi karta hai, lekin shanakht khud pesh karta hai — kyunki
// CRM :8190 par bhi khulta hai jahan aage Authentik nahi hota, aur wahan CRM ki
// apni login hi batati hai ke shakhs kaun hai.
//
// Task app khud account nahi banata: anjaan email par wo saaf mana kar deta hai
// ("administrator aap ko Users me shamil karein"). Wo baat waise hi rehti hai —
// CRM ki login kisi ko Task Management me daakhil nahi kar sakti.

const SSO_SECRET = process.env.SSO_SHARED_SECRET || ''

// crm user key → { token, user, exp }. Token 12 ghante jita hai; 11 par naya.
const _people = new Map()

export function tmSsoConfigured() { return !!(TM_URL && SSO_SECRET) }

/**
 * Us shakhs ka apna task-app token. `identity` me email lazmi hai; `groups`
 * sirf tab bhejte hain jab asli Authentik header maujood ho — admin portal ka
 * faisla usi group par hai, is liye CRM apni taraf se wo dawa nahi karta.
 */
export async function tmPerson(identity, { fresh = false } = {}) {
  const email = String(identity?.email || '').trim().toLowerCase()
  if (!email) { const e = new Error('Not signed in'); e.status = 401; throw e }
  if (!SSO_SECRET) { const e = new Error('Task Management SSO not configured (SSO_SHARED_SECRET missing)'); e.status = 503; throw e }

  const hit = _people.get(email)
  if (!fresh && hit && Date.now() < hit.exp) return hit

  const r = await fetch(`${TM_URL}/api/auth/sso`, {
    method: 'POST',
    headers: {
      'X-Decoinks-SSO-Secret': SSO_SECRET,
      'X-authentik-username': String(identity.username || email.split('@')[0]),
      'X-authentik-email': email,
      'X-authentik-name': String(identity.name || ''),
      ...(identity.groups ? { 'X-authentik-groups': String(identity.groups) } : {}),
    },
    signal: AbortSignal.timeout(10000),
  })
  const txt = await r.text()
  let data; try { data = txt ? JSON.parse(txt) : null } catch { data = null }
  if (!r.ok) {
    // Task app ka jumla waisa hi aage bhejo — wo batata hai ke karna kya hai.
    const e = new Error(data?.error || `Task Management sign-in failed (${r.status})`)
    e.status = r.status
    throw e
  }
  const entry = { token: data.token, user: data.user, exp: Date.now() + 11 * 60 * 60 * 1000 }
  _people.set(email, entry)
  return entry
}

/** Task API call, usi shakhs ke tor par. 401 par ek baar naya token le kar dobara. */
export async function tmAs(identity, pathname, { method = 'GET', body, retry = true } = {}) {
  const person = await tmPerson(identity, { fresh: !retry })
  const r = await fetch(`${TM_URL}/api${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${person.token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60000),
  })
  if (r.status === 401 && retry) {
    _people.delete(String(identity.email).toLowerCase())
    return tmAs(identity, pathname, { method, body, retry: false })
  }
  const txt = await r.text()
  let data; try { data = txt ? JSON.parse(txt) : null } catch { data = txt }
  if (!r.ok) {
    const e = new Error(data?.error || `Task Management ${method} ${pathname} → ${r.status}`)
    e.status = r.status
    e.data = data
    throw e
  }
  return data
}
