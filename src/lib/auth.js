import { api, setToken, clearToken, getToken } from './api.js'

export const isAuthed = () => !!getToken()

export async function signIn(email, password, remember = true) {
  const { token, user } = await api.post('/api/auth/login', { email, password })
  setToken(token, remember)
  const target = remember ? localStorage : sessionStorage
  const other = remember ? sessionStorage : localStorage
  target.setItem('tcUser', JSON.stringify(user))
  other.removeItem('tcUser')
  return user
}

export async function signInWithSso() {
  const { token, user } = await api.post('/api/auth/sso')
  setToken(token, true)
  localStorage.setItem('tcUser', JSON.stringify(user))
  sessionStorage.removeItem('tcUser')
  return user
}

/**
 * Browser me para token asli shakhs ka hai ya kisi aur ka — har baar app
 * khulte waqt mila kar dekho.
 *
 * Token localStorage me mahinon reh sakta hai. Pehle SSO sirf tab chalta tha
 * jab koi token na ho, is liye ek dafa kisi aur ka token aa jata to wo wahin
 * jam jata. Ab har boot par naya token le lete hain.
 *
 * Yeh sirf tab kuch karta hai jab Authentik ke peeche se khula ho; port par
 * server 403 deta hai aur hum chup chaap purana token rehne dete hain —
 * kisi ko logout nahi karte.
 */
export async function syncSsoIdentity() {
  try {
    const { token, user } = await api.post('/api/auth/sso')
    if (!token || !user) return null
    setToken(token, true)
    localStorage.setItem('tcUser', JSON.stringify(user))
    sessionStorage.removeItem('tcUser')
    return user
  } catch {
    return null
  }
}

export function signOut() {
  // best-effort: record the logout on the server before clearing the token (fire-and-forget)
  try { api.post('/api/auth/logout').catch(() => {}) } catch { /* ignore */ }
  clearToken()
  localStorage.removeItem('tcUser')
  sessionStorage.removeItem('tcUser')
}

export function currentUser() {
  try {
    return JSON.parse(localStorage.getItem('tcUser') || sessionStorage.getItem('tcUser') || 'null')
  } catch {
    return null
  }
}

// ---- Permissions (app-level roles) ----
export const permissions = () => (currentUser()?.permissions || [])
// '*' = Admin (sab). Warna exact permission string chahiye (page:x · cap:x · validate:section)
// 25 Nov 2026: ye page chabiyan nayi hain. Purana backend (permsModel ke baghair) inhe bhejta hi
// nahi — tab inhe "mili hui" maano, warna frontend pehle deploy ho to sab ke safhe gum ho jate.
const NEW_PAGE_KEYS = ['crm360', 'output-vault', 'customer-panel', 'notifications', 'alerts', 'ds-vault', 'design-studio', 'ai-mapping', 'artwork-dedup', 'ai-training', 'payment-link', 'products', 'gs-calculator', 'catalog-admin', 'customers', 'admin'].map((k) => 'page:' + k)
export const can = (perm) => {
  const p = permissions()
  if (p.includes('*') || p.includes(perm)) return true
  return !currentUser()?.permsModel && NEW_PAGE_KEYS.includes(perm)
}
export const isAdmin = () => permissions().includes('*')

// Purane session (jisme permissions save nahi) ko refresh karo — app load par.
export async function refreshMe() {
  try {
    const me = await api.get('/api/auth/me')
    const store = sessionStorage.getItem('tcUser') != null ? sessionStorage : localStorage
    store.setItem('tcUser', JSON.stringify(me))
    return me
  } catch (e) {
    // User delete ho chuka ya token invalid -> "zombie" session clear karo (login pe redirect ho jayega)
    if (e?.status === 401 || e?.status === 404) signOut()
    return null
  }
}
