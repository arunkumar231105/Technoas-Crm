// ============================================================
// Permissions — ek hi hisaab, do jagah (owner's request, 25 Nov 2026:
// "admin decide kare kaun kya dekhe").
//
// index.js (main API) aur printshop-standalone.js ke bridges (/api/ds-vault,
// /api/design-studio) dono yahi file import karte hain, taa ke "kis ke paas kya
// hai" ka faisla dono taraf bilkul ek jaisa ho.
//
// Permission strings:  page:<key> · cap:<key> · validate:<section>   ('*' = sab, Admin)
//
// Teen tah (layers):
//   1. Role ki permissions (settings key 'roles').
//   2. NAYI chabiyan (keys) — jo role kabhi Roles screen se save hi nahi hua
//      (ya jis waqt save hua ye chabi thi hi nahi) use ye khud mil jati hai.
//      Is liye deploy par kisi ki access nahi jati aur settings ki koi migration
//      nahi chahiye. Roles screen save karte waqt `seenKeys` (us waqt ka poora
//      catalog) likhta hai; seenKeys me jo chabi hai aur permissions me nahi,
//      wo jaan-boojh kar band hai.
//   3. Har shakhs ke apne override (settings key 'user_access'):
//      { [userId]: { grant: [], deny: [] } }  →  (role ∪ grant) − deny.
//      Admin hamesha '*' — override us par nahi chalte (lock-out se safe).
// ============================================================

// 25 Nov 2026 se pehle ka catalog — ye chabiyan "purani" hain aur bilkul pehle
// jaisi chalti hain (role me hain to hain, nahi to nahi). Isay kabhi mat badlo.
const LEGACY_PAGES = ['leads','inbox','tasks','orders','receipts','reports','campaigns','follow-ups','artwork-vault','ai-assistant','after-session','team','settings','connect-meta','integrations','roles']
// Nayi page chabiyan (25 Nov 2026) — har asli safhe ki ek. Aage koi aur jodni ho
// to yahan jodo: jo role use "dekh" chuka nahi, use khud mil jayegi.
export const NEW_PAGES = ['crm360','output-vault','customer-panel','notifications','alerts','ds-vault','design-studio','ai-mapping','artwork-dedup','ai-training','payment-link','products','gs-calculator','catalog-admin','customers','admin']
export const PERM_PAGES = [...LEGACY_PAGES, ...NEW_PAGES]
export const PERM_CAPS = ['manage_users','manage_roles','delete_leads','send_messages','view_all_chats','assign_chats']
export const VALIDATE_SECTIONS = ['lead','customer','product','shipping','quote','invoice','payment','order']

const LEGACY_KEYS = [
  ...LEGACY_PAGES.map((p) => 'page:' + p),
  ...PERM_CAPS.map((c) => 'cap:' + c),
  ...VALIDATE_SECTIONS.map((s) => 'validate:' + s),
]
// Poora catalog, permission strings ki shakal me.
export const allPermKeys = () => [
  ...PERM_PAGES.map((p) => 'page:' + p),
  ...PERM_CAPS.map((c) => 'cap:' + c),
  ...VALIDATE_SECTIONS.map((s) => 'validate:' + s),
]
const KEY_SET = new Set(allPermKeys())
export const isPermKey = (k) => KEY_SET.has(String(k))

export const permsHas = (perms, key) => perms.includes('*') || perms.includes(key)
const isAdminRole = (role) => role?.id === 'admin' || (Array.isArray(role?.permissions) && role.permissions.includes('*'))

// Role ki asal permissions: jo likhi hain + wo nayi chabiyan jo is role ne
// kabhi dekhi hi nahi (seenKeys na ho to 25 Nov se pehle ka catalog maana jata hai).
export function rolePerms(role) {
  if (!role) return []
  if (isAdminRole(role)) return ['*']
  const base = Array.isArray(role.permissions) ? role.permissions : []
  const seen = new Set(Array.isArray(role.seenKeys) ? role.seenKeys : LEGACY_KEYS)
  const out = new Set(base)
  for (const k of allPermKeys()) {
    if (seen.has(k)) continue
    // Admin Panel pehle cap:manage_users se khulta tha — khud sirf usi role ko milta hai
    // jis ke paas wo hai (manager), warna agent ki screen par bhi "Admin Panel: on" dikhta.
    if (k === 'page:admin' && !base.includes('cap:manage_users')) continue
    out.add(k)
  }
  return [...out]
}

// Override ko saaf karo: sirf catalog ki chabiyan, dohra na ho, aur ek chabi
// grant aur deny dono me na ho (deny jeet-ta hai).
export function cleanAccess(raw) {
  const pick = (xs) => [...new Set((Array.isArray(xs) ? xs : []).map(String).filter(isPermKey))]
  const deny = pick(raw?.deny)
  const grant = pick(raw?.grant).filter((k) => !deny.includes(k))
  return { grant, deny }
}

// (role ∪ grant) − deny. Admin = '*', override nazar-andaaz.
export function effectivePerms(role, access) {
  const rp = rolePerms(role)
  if (rp.includes('*')) return ['*']
  const { grant, deny } = cleanAccess(access)
  const out = new Set(rp)
  for (const k of grant) out.add(k)
  for (const k of deny) out.delete(k)
  return [...out]
}

// Kisi user ki role dhoondo — na mile to 'agent' (pehle jaisa), wo bhi na ho to khali.
export function roleOf(roles, roleId) {
  const list = Array.isArray(roles) ? roles : []
  return list.find((r) => r.id === String(roleId)) || list.find((r) => r.id === 'agent') || { permissions: [] }
}

// Ek user ki asal (effective) permissions — index.js aur bridges dono yahi chalate hain.
export function permsFor({ roles, userAccess, user }) {
  const role = roleOf(roles, user?.role)
  if (role.id === 'admin') return ['*']        // Admin hamesha full access (lock-out se safe)
  const access = (userAccess && typeof userAccess === 'object') ? userAccess[String(user?.id)] : null
  return effectivePerms(role, access)
}

// ============================================================
// Bridges ke liye guard (standalone container).
//
// Wahan db.js boot par saara data memory me utha leta hai, magar wo boot ka
// tasveer (snapshot) hai — main API roles badle to bridge ko pata nahi chalta.
// Is liye roles / user_access / user ki role seedha DB se parhte hain (sirf
// SELECT), 15 s ke cache ke saath. DB na mile to pichla cache, phir boot ka
// snapshot — kisi DB jhatke par sab ko bahar nahi nikalte.
// ============================================================
const decodeKv = (v) => { if (typeof v !== 'string') return v; try { return JSON.parse(v) } catch { return v } }

export function createBridgePerms({ query, getSetting, getAll, ttlMs = 15000 } = {}) {
  const USE_APP = process.env.DB_SOURCE !== 'public'
  let settings = null, settingsAt = 0, settingsLoading = null
  const roleCache = new Map()   // userId -> { at, role }

  async function loadSettings() {
    if (settings && Date.now() - settingsAt < ttlMs) return settings
    if (settingsLoading) return settingsLoading
    settingsLoading = (async () => {
      try {
        const { rows } = await query(`SELECT key, value FROM settings WHERE key IN ('roles', 'user_access')`)
        const s = {}
        for (const r of rows) s[r.key] = decodeKv(r.value)
        settings = { roles: s.roles, userAccess: s.user_access || {} }
        settingsAt = Date.now()
      } catch (e) {
        console.warn('[perms] settings read failed, using last known:', e.message)
        if (!settings) settings = { roles: getSetting?.('roles'), userAccess: getSetting?.('user_access') || {} }
      }
      return settings
    })().finally(() => { settingsLoading = null })
    return settingsLoading
  }

  // Cache me jawab nahi, wada (promise) rakha jata hai — vault ke 40 thumbnail ek saath
  // aayen to bhi ek hi SELECT chalta hai.
  function userRole(user) {
    const id = String(user?.id ?? '')
    const hit = roleCache.get(id)
    if (hit && Date.now() - hit.at < ttlMs) return hit.promise
    const promise = (async () => {
      try {
        const sql = USE_APP
          ? `SELECT extra->>'role' AS role FROM app.agents WHERE legacy_id = $1 LIMIT 1`
          : `SELECT doc->>'role' AS role FROM "users" WHERE id = $1 LIMIT 1`
        const { rows } = await query(sql, [id])
        // Row hi nahi (user hata diya gaya) → null → 'agent'. Token ki role par bharosa NAHI:
        // hataye gaye Admin ka purana token warna '*' le leta.
        return rows[0]?.role ?? null
      } catch (e) {
        // Sirf DB na mile tab: boot ka snapshot, phir aakhri sahara token me likhi role.
        console.warn('[perms] user role read failed:', e.message)
        roleCache.delete(id)                           // agli request dobara koshish kare
        return (getAll?.('users') || []).find((u) => String(u.id) === id)?.role ?? user?.role ?? null
      }
    })()
    roleCache.set(id, { at: Date.now(), promise })
    return promise
  }

  async function permsOf(user) {
    const s = await loadSettings()
    return permsFor({ roles: s.roles, userAccess: s.userAccess, user: { id: user?.id, role: await userRole(user) } })
  }

  // Express middleware — authRequired ke BAAD lagao (req.user chahiye).
  const requirePerm = (key) => async (req, res, next) => {
    try {
      const perms = await permsOf(req.user)
      if (permsHas(perms, key)) return next()
      return res.status(403).json({ error: `Not allowed — missing permission: ${key}` })
    } catch (e) {
      console.error('[perms] guard error:', e.message)
      return res.status(500).json({ error: 'Permission check failed' })
    }
  }
  return { permsOf, requirePerm }
}
