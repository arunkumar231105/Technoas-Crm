import { useEffect, useMemo, useState } from 'react'
import SidebarCrm from '../components/SidebarCrm.jsx'
import TopBarUser from '../components/TopBarUser.jsx'
import BackButton from '../components/BackButton.jsx'
import { useToast } from '../components/ToastContext.jsx'
import { api } from '../lib/api.js'
import { can } from '../lib/auth.js'

const PAGE_LABEL = {
  leads: 'Leads', inbox: 'Inbox', orders: 'Orders', receipts: 'Receipts', reports: 'Reports / Dashboard',
  campaigns: 'Campaigns', 'follow-ups': 'Follow-Ups', 'artwork-vault': 'Artwork Vault (old page)',
  'ai-assistant': 'AI Prompting', 'after-session': 'After Session', team: 'Users',
  settings: 'Settings', 'connect-meta': 'Connect Meta', integrations: 'Integrations', roles: 'Roles & Access',
  // 25 Nov 2026 (owner: admin decide kare kaun kya dekhe) — har asli safhe ki apni chabi.
  crm360: 'CRM 360', 'output-vault': 'Output Vault', 'customer-panel': 'Customer Panel',
  notifications: 'Notifications', alerts: 'Alerts', 'ds-vault': 'Artwork Vault',
  'design-studio': 'Design Studio (Mockups)', 'ai-mapping': 'AI Mapping', 'artwork-dedup': 'Artwork Dedup',
  'ai-training': 'AI Training (old page)', 'payment-link': 'Payment Link', products: 'Products',
  'gs-calculator': 'GS Price Calculator', 'catalog-admin': 'Catalog Admin (link)',
  customers: 'Customers (old page)', admin: 'Admin Panel',
}
// Jo chabiyan kisi doosri app ki taraf le jati hain — "Apps" ke neeche alag dikhti hain.
const APP_KEYS = ['design-studio', 'ds-vault', 'tasks', 'notifications', 'catalog-admin']
// Choti wazahat — jahan ek chabi ka asar safhe se bahar bhi hai.
const KEY_HINT = {
  'page:design-studio': 'Design Studio pages + the Mockups tab in the lead panel',
  'page:ds-vault': 'Vault page + vault artwork picker in Tasks',
  'page:tasks': 'Task Management window inside the CRM',
  'page:notifications': 'PrintShop notifications page',
  'page:catalog-admin': 'Menu link only — the catalog has its own login',
  'page:crm360': 'Menu item only — converted chats stay reachable in the Inbox',
  'page:inbox': 'Not enforced — the Inbox is everyone’s home page',
  'page:admin': 'Also needs Manage Users',
  'page:settings': 'Menu item only — Inbox links still open Settings',
}
// In safhon ka data API doosre safhe bhi istemal karte hain — chabi safha chhupati hai, data nahi.
for (const k of ['orders', 'receipts', 'customers', 'reports', 'follow-ups', 'campaigns'])
  KEY_HINT['page:' + k] = 'Hides the page; its data API is shared, so this is not a hard block'
const CAP_LABEL = {
  manage_users: 'Manage Users', manage_roles: 'Manage Roles & Permissions',
  delete_leads: 'Delete Leads', send_messages: 'Send Messages',
  view_all_chats: 'View All Chats', assign_chats: 'Assign Chats',
}
const SECTION_LABEL = {
  lead: 'Lead', customer: 'Customer', product: 'Product & Artwork', shipping: 'Delivery',
  quote: 'Quote', invoice: 'Invoice', order: 'Sales Order',
}

// ── User access (owner's request, 25 Nov 2026) ─────────────────────────────
// Ek shakhs chuno → har chabi ke liye: Role default · Allow · Block. Server par
// settings key 'user_access' me jata hai; asal hisaab server/permissions.js me.
function UserAccess({ catalog, toast }) {
  const [users, setUsers] = useState([])
  const [selId, setSelId] = useState(null)
  const [choice, setChoice] = useState({})    // perm -> 'allow' | 'block' (na ho = role default)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [q, setQ] = useState('')

  const load = () => api.get('/api/access/users').then((xs) => { setUsers(xs); return xs }).catch((e) => { toast(e.message || 'Could not load users', 'error'); return [] })
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const sel = useMemo(() => users.find((u) => String(u.id) === String(selId)) || null, [users, selId])
  const pick = (u) => {
    if (dirty && !window.confirm('Discard unsaved changes?')) return
    const c = {}
    for (const k of u.grant || []) c[k] = 'allow'
    for (const k of u.deny || []) c[k] = 'block'
    setSelId(u.id); setChoice(c); setDirty(false)
  }
  const roleHas = (perm) => !!sel && ((sel.rolePermissions || []).includes('*') || (sel.rolePermissions || []).includes(perm))
  const effective = (perm) => sel?.isAdmin ? true : choice[perm] === 'allow' ? true : choice[perm] === 'block' ? false : roleHas(perm)
  const setOne = (perm, v) => { setChoice((p) => { const n = { ...p }; if (v === 'default') delete n[perm]; else n[perm] = v; return n }); setDirty(true) }

  const save = async () => {
    if (!sel) return
    setSaving(true)
    try {
      const grant = Object.keys(choice).filter((k) => choice[k] === 'allow')
      const deny = Object.keys(choice).filter((k) => choice[k] === 'block')
      const row = await api.put(`/api/access/users/${sel.id}`, { grant, deny })
      setUsers((xs) => xs.map((x) => (String(x.id) === String(row.id) ? row : x)))
      setDirty(false); toast(`Access saved for ${row.name || row.email}`, 'success')
    } catch (e) { toast(e.message || 'Save failed', 'error') } finally { setSaving(false) }
  }
  const resetAll = () => { setChoice({}); setDirty(true) }

  const pages = (catalog.pages || []).filter((k) => !APP_KEYS.includes(k))
  const apps = (catalog.pages || []).filter((k) => APP_KEYS.includes(k))
  const shown = users.filter((u) => !q.trim() || `${u.name || ''} ${u.email || ''} ${u.roleName || ''}`.toLowerCase().includes(q.trim().toLowerCase()))
  const overrides = (u) => (u.grant?.length || 0) + (u.deny?.length || 0)

  const Seg = ({ perm }) => {
    const cur = choice[perm] || 'default'
    const btn = (v, label, on) => (
      <button type="button" disabled={sel?.isAdmin} onClick={() => setOne(perm, v)}
        className={`px-2 py-1 text-[11px] font-semibold first:rounded-l-md last:rounded-r-md disabled:opacity-50 ${cur === v ? on : 'bg-white text-slate-500 hover:bg-slate-50'}`}>{label}</button>
    )
    return (
      <div className="inline-flex shrink-0 divide-x divide-slate-200 overflow-hidden rounded-md border border-slate-200">
        {btn('default', `Role default (${roleHas(perm) ? 'on' : 'off'})`, 'bg-slate-700 text-white')}
        {btn('allow', 'Allow', 'bg-emerald-600 text-white')}
        {btn('block', 'Block', 'bg-rose-600 text-white')}
      </div>
    )
  }
  const Rows = ({ title, items, prefix, labels }) => (
    <div>
      <h4 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-slate-400">{title}</h4>
      <div className="space-y-1.5">
        {items.map((key) => {
          const perm = `${prefix}${key}`, on = effective(perm)
          return (
            <div key={key} className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm ${on ? 'border-brand-200 bg-brand-50' : 'border-slate-200 bg-white'}`}>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${on ? 'bg-emerald-500' : 'bg-slate-300'}`} title={on ? 'Has access' : 'No access'} />
                  <span className="font-medium text-slate-700">{labels[key] || key}</span>
                  {choice[perm] && <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${choice[perm] === 'allow' ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}`}>{choice[perm] === 'allow' ? 'Allowed' : 'Blocked'}</span>}
                </div>
                {KEY_HINT[perm] && <div className="ml-4 text-[11px] text-slate-400">{KEY_HINT[perm]}</div>}
              </div>
              <Seg perm={perm} />
            </div>
          )
        })}
      </div>
    </div>
  )

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[280px_1fr]">
      <aside className="rounded-2xl border border-slate-200 bg-white p-3">
        <h3 className="mb-2 px-1 text-sm font-bold">People</h3>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, email, role" className="mb-2 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm outline-none focus:border-brand-400" />
        <ul className="nice-scroll max-h-[60vh] space-y-1 overflow-y-auto">
          {shown.map((u) => (
            <li key={u.id}>
              <button onClick={() => pick(u)} className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm ${String(selId) === String(u.id) ? 'bg-brand-600 text-white' : 'hover:bg-slate-50'}`}>
                <span className="min-w-0">
                  <span className="block truncate font-semibold">{u.name || u.email}</span>
                  <span className={`block truncate text-[11px] ${String(selId) === String(u.id) ? 'text-white/70' : 'text-slate-400'}`}>{u.roleName}</span>
                </span>
                {overrides(u) > 0 && <span className={`shrink-0 rounded-full px-1.5 text-[10px] font-bold ${String(selId) === String(u.id) ? 'bg-white/20 text-white' : 'bg-amber-100 text-amber-700'}`} title="Personal overrides">{overrides(u)}</span>}
              </button>
            </li>
          ))}
          {!shown.length && <li className="px-3 py-2 text-sm text-slate-400">No people</li>}
        </ul>
      </aside>

      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="mb-4 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-[12px] text-sky-800">
          Design Studio, PrintShop and Task Management have their own logins. Here you control which CRM pages and links a person sees;
          access inside those apps is managed in each app’s own Users screen.
        </div>
        {!sel ? (
          <div className="grid h-40 place-items-center text-sm text-slate-400">Select a person</div>
        ) : (
          <>
            <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="text-base font-bold">{sel.name || sel.email}</div>
                <div className="text-[12px] text-slate-500">{sel.email} · Role: <span className="font-semibold">{sel.roleName}</span>{overrides(sel) > 0 && ` · ${overrides(sel)} personal override${overrides(sel) > 1 ? 's' : ''}`}</div>
              </div>
              <div className="flex items-center gap-2">
                <button onClick={resetAll} disabled={sel.isAdmin || !Object.keys(choice).length} className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold hover:bg-slate-50 disabled:opacity-50">Reset to role</button>
                <button onClick={save} disabled={sel.isAdmin || !dirty || saving} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">{saving ? 'Saving…' : 'Save access'}</button>
              </div>
            </div>
            {sel.isAdmin && <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800">Admin always has full access — personal overrides don’t apply. Change the role on the Users page to limit this person.</div>}
            <div className="space-y-5">
              <Rows title="Pages" items={pages} prefix="page:" labels={PAGE_LABEL} />
              <Rows title="Apps" items={apps} prefix="page:" labels={PAGE_LABEL} />
              <Rows title="Capabilities" items={catalog.caps || []} prefix="cap:" labels={CAP_LABEL} />
              <Rows title="Validate / Fill (Lead Panel sections)" items={catalog.validate || []} prefix="validate:" labels={SECTION_LABEL} />
            </div>
          </>
        )}
      </section>
    </div>
  )
}

export default function Roles() {
  const toast = useToast()
  const allowed = can('cap:manage_roles')
  const [view, setView] = useState('roles')   // 'roles' | 'users' (User access, 25 Nov 2026)

  const [roles, setRoles] = useState([])
  const [catalog, setCatalog] = useState({ pages: [], caps: [], validate: [] })
  const [selId, setSelId] = useState(null)
  const [name, setName] = useState('')
  const [perms, setPerms] = useState(new Set())
  const [dirty, setDirty] = useState(false)
  const [newName, setNewName] = useState('')
  const [saving, setSaving] = useState(false)

  const load = () => {
    Promise.all([api.get('/api/roles'), api.get('/api/permissions/catalog')])
      .then(([r, c]) => { setRoles(r); setCatalog(c); if (!selId && r.length) selectRole(r[0]) })
      .catch(() => {})
  }
  useEffect(() => { if (allowed) load() }, [allowed]) // eslint-disable-line react-hooks/exhaustive-deps

  const selected = useMemo(() => roles.find((r) => r.id === selId) || null, [roles, selId])
  const isAdmin = selected?.id === 'admin'

  function selectRole(r) {
    setSelId(r.id); setName(r.name || '')
    setPerms(new Set(r.permissions || [])); setDirty(false)
  }

  const has = (key) => isAdmin || perms.has('*') || perms.has(key)
  const toggle = (key) => {
    if (isAdmin) return
    setPerms((prev) => { const n = new Set(prev); n.has(key) ? n.delete(key) : n.add(key); return n })
    setDirty(true)
  }

  const save = async () => {
    if (!selected) return
    setSaving(true)
    try {
      const body = { name: name.trim() || selected.name, permissions: [...perms] }
      const updated = await api.patch(`/api/roles/${selected.id}`, body)
      setRoles((xs) => xs.map((x) => (x.id === updated.id ? updated : x)))
      setDirty(false); toast('Role saved', 'success')
    } catch (e) { toast(e.message || 'Save failed', 'error') } finally { setSaving(false) }
  }

  const createRole = async () => {
    const nm = newName.trim(); if (!nm) return
    try {
      // 25 Nov 2026: nayi role built-in Agent ki asal ijazat se shuru hoti hai (Alerts, Notifications,
      // Output Vault waghera samet) — khali se shuru karti to ye safhe chup-chaap gum ho jate.
      const base = roles.find((x) => x.id === 'agent')?.permissions || []
      const r = await api.post('/api/roles', { name: nm, permissions: base.filter((k) => k !== '*') })
      setNewName(''); setRoles((xs) => [...xs, r]); selectRole(r); toast(`Role "${nm}" created`, 'success')
    } catch (e) { toast(e.message || 'Create failed', 'error') }
  }

  const deleteRole = async (r) => {
    if (!window.confirm(`Delete role "${r.name}"?`)) return
    try {
      await api.del(`/api/roles/${r.id}`)
      setRoles((xs) => xs.filter((x) => x.id !== r.id))
      if (selId === r.id) setSelId(null)
      toast(`Role "${r.name}" deleted`, 'info')
    } catch (e) { toast(e.message || 'Delete failed', 'error') }
  }

  const Group = ({ title, items, prefix, labels }) => (
    <div>
      <h4 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-slate-400">{title}</h4>
      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
        {items.map((key) => {
          const perm = `${prefix}${key}`
          return (
            <label key={key} className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-sm ${has(perm) ? 'border-brand-200 bg-brand-50' : 'border-slate-200 bg-white'} ${isAdmin ? 'opacity-70' : 'cursor-pointer hover:bg-slate-50'}`}>
              <input type="checkbox" checked={has(perm)} disabled={isAdmin} onChange={() => toggle(perm)} className="accent-brand-600" />
              <span className="font-medium text-slate-700">{labels[key] || key}</span>
            </label>
          )
        })}
      </div>
    </div>
  )

  return (
    <div className="crm-shell h-screen overflow-hidden grid">
      <SidebarCrm active="roles" />
      <div className="flex h-screen flex-col overflow-hidden">
        <header className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 sm:px-6">
          <nav className="flex items-center gap-2 text-sm">
            <BackButton />
            <span className="text-slate-500">Settings</span>
            <span className="text-slate-300">/</span>
            <span className="font-semibold">Roles &amp; Permissions</span>
          </nav>
          {allowed && (
            <div className="inline-flex overflow-hidden rounded-lg border border-slate-200 text-sm">
              <button onClick={() => setView('roles')} className={`px-3 py-1.5 font-semibold ${view === 'roles' ? 'bg-brand-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}>Roles</button>
              <button onClick={() => setView('users')} className={`px-3 py-1.5 font-semibold ${view === 'users' ? 'bg-brand-600 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}>User access</button>
            </div>
          )}
          <TopBarUser />
        </header>

        <main className="nice-scroll flex-1 overflow-y-auto px-6 py-5">
          {!allowed ? (
            <div className="mx-auto max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center">
              <div className="text-3xl">🔒</div>
              <h2 className="mt-2 text-lg font-bold">No access</h2>
              <p className="mt-1 text-sm text-slate-500">Your role does not have permission to manage roles &amp; permissions. Please contact an admin.</p>
            </div>
          ) : view === 'users' ? (
            <UserAccess catalog={catalog} toast={toast} />
          ) : (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-[280px_1fr]">
              {/* Roles list */}
              <aside className="rounded-2xl border border-slate-200 bg-white p-3">
                <h3 className="mb-2 px-1 text-sm font-bold">Roles</h3>
                <ul className="space-y-1">
                  {roles.map((r) => (
                    <li key={r.id}>
                      <button onClick={() => selectRole(r)} className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm ${selId === r.id ? 'bg-brand-600 text-white' : 'hover:bg-slate-50'}`}>
                        <span className="font-semibold">{r.name}</span>
                        <span className={`text-[10px] ${selId === r.id ? 'text-white/70' : 'text-slate-400'}`}>{r.permissions?.includes('*') ? 'Full' : `${r.permissions?.length || 0}`}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="mt-3 flex gap-1.5 border-t border-slate-100 pt-3">
                  <input value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && createRole()} placeholder="New role name" className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm outline-none focus:border-brand-400" />
                  <button onClick={createRole} className="shrink-0 rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-brand-700">Add</button>
                </div>
              </aside>

              {/* Permissions editor */}
              <section className="rounded-2xl border border-slate-200 bg-white p-5">
                {!selected ? (
                  <div className="grid h-40 place-items-center text-sm text-slate-400">Select a role</div>
                ) : (
                  <>
                    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
                      <div>
                        <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-400">Role Name</label>
                        <input value={name} onChange={(e) => { setName(e.target.value); setDirty(true) }} disabled={isAdmin} className="rounded-lg border border-slate-200 px-3 py-2 text-sm font-semibold outline-none focus:border-brand-400 disabled:bg-slate-50" />
                      </div>
                      <div className="flex items-center gap-2">
                        {!selected.builtin && <button onClick={() => deleteRole(selected)} className="rounded-lg border border-rose-200 px-3 py-2 text-sm font-semibold text-rose-600 hover:bg-rose-50">Delete</button>}
                        <button onClick={save} disabled={isAdmin || !dirty || saving} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">{saving ? 'Saving…' : 'Save changes'}</button>
                      </div>
                    </div>

                    <div className="space-y-5">
                      <Group title="Page Access" items={catalog.pages.filter((k) => !APP_KEYS.includes(k))} prefix="page:" labels={PAGE_LABEL} />
                      <Group title="Apps" items={catalog.pages.filter((k) => APP_KEYS.includes(k))} prefix="page:" labels={PAGE_LABEL} />
                      <Group title="Capabilities" items={catalog.caps} prefix="cap:" labels={CAP_LABEL} />
                      <Group title="Validate / Fill (Lead Panel sections)" items={catalog.validate} prefix="validate:" labels={SECTION_LABEL} />
                    </div>
                  </>
                )}
              </section>
            </div>
          )}
        </main>
      </div>
    </div>
  )
}
