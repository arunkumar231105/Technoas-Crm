import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import AiModelsPanel from '../components/AiModelsPanel.jsx'
import InstantRepliesManager from '../components/InstantRepliesManager.jsx'
import OrderSummarySettings from '../components/OrderSummarySettings.jsx'
import SidebarCrm from '../components/SidebarCrm.jsx'
import TopBarUser from '../components/TopBarUser.jsx'
import { useToast } from '../components/ToastContext.jsx'
import BackButton from '../components/BackButton.jsx'
import { api } from '../lib/api.js'
import { currentUser, signOut } from '../lib/auth.js'

const Dot = ({ on }) => <span className={`inline-block h-2 w-2 rounded-full ${on ? 'bg-emerald-500' : 'bg-slate-300'}`} />

// Settings ab ek page nahi, sub-tabs hain. Pehle sab kuch ek lambi list me tha aur
// AI ki settings CRM ke alag-alag kono me bikhri hui thi (model sirf Order Summary
// panel me, instant replies AI Supervisor ke andar). Ab sab yahin hai, hisson me.
const TABS = [
  ['profile', 'Profile', 'Name, role, password and this device'],
  ['business', 'Business', 'Company details and notifications'],
  ['models', 'AI Models', 'Which model each AI feature runs on'],
  ['replies', 'Instant Replies', 'The canned replies and their topics'],
  ['ordersummary', 'Order Summary', 'The prompt the order summary is written from'],
  ['actions', 'Quick Actions', 'Buttons in the Responses tab'],
  ['leadtabs', 'Lead Panel Tabs', 'Which tabs show when a lead is open'],
  ['sidebar', 'Sidebar', 'Which pages show in the left menu'],
  ['cold', 'Cold Leads', 'Who can see chats marked Cold Lead'],
  ['connections', 'Connections', 'Meta, OpenAI, Qdrant, database'],
]

export default function Settings() {
  const toast = useToast()
  const navigate = useNavigate()
  const me = currentUser() || {}
  // ?tab= se seedha kisi hisse par aa sakte hain (dusre pages yahan link karte hain).
  const [params, setParams] = useSearchParams()
  const tab = TABS.some((t) => t[0] === params.get('tab')) ? params.get('tab') : 'profile'
  const goTab = (t) => setParams(t === 'profile' ? {} : { tab: t }, { replace: true })

  const [name, setName] = useState(me.name || '')
  const [role, setRole] = useState(me.role || 'admin')
  const [savingName, setSavingName] = useState(false)
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' })
  const [savingPw, setSavingPw] = useState(false)
  const [conn, setConn] = useState({ meta: null, ai: null, qdrant: null })
  const [settings, setSettings] = useState(null)
  const [savingBiz, setSavingBiz] = useState(false)
  const [qa, setQa] = useState(null)          // quick actions (Responses tab panels)
  const [savingQa, setSavingQa] = useState(false)
  // Lead panel ke tab: yahan sirf wo rakhe jate hain jo CHHUPANE hain, taake
  // aage koi naya tab bane to wo khud nazar aaye.
  const [hiddenTabs, setHiddenTabs] = useState(null)
  const [groupedTabs, setGroupedTabs] = useState(true)
  // Cold Lead dekhne walon ki fehrist. `coldMe` = main khud is me hoon?
  const [coldIds, setColdIds] = useState(null)
  const [coldMe, setColdMe] = useState(false)
  const [coldUsers, setColdUsers] = useState([])
  const [savingCold, setSavingCold] = useState(false)
  const [savingTabs, setSavingTabs] = useState(false)
  const [hiddenNav, setHiddenNav] = useState(null)
  const [savingNav, setSavingNav] = useState(false)

  useEffect(() => {
    api.get('/api/meta/status').then((d) => setConn((c) => ({ ...c, meta: d }))).catch(() => {})
    api.get('/api/ai/status').then((d) => setConn((c) => ({ ...c, ai: d }))).catch(() => {})
    api.get('/api/qdrant/status').then((d) => setConn((c) => ({ ...c, qdrant: d }))).catch(() => {})
    api.get('/api/settings').then(setSettings).catch(() => {})
    api.get('/api/quick-actions').then(setQa).catch(() => {})
    api.get('/api/lead-tabs').then((d) => {
      setHiddenTabs(Array.isArray(d?.hidden) ? d.hidden : [])
      setGroupedTabs(d?.grouped !== false)
    }).catch(() => setHiddenTabs([]))
    api.get('/api/sidebar-items').then((d) => setHiddenNav(Array.isArray(d?.hidden) ? d.hidden : [])).catch(() => setHiddenNav([]))
    api.get('/api/cold-lead-viewers').then((d) => {
      setColdIds((d?.ids || []).map(String))
      setColdMe(d?.me === true)
    }).catch(() => setColdIds([]))
    // Naam dikhane ke liye — na mile to section khali reh jayega, toot-ta nahi.
    api.get('/api/users').then((us) => setColdUsers(Array.isArray(us) ? us : (us?.data || []))).catch(() => {})
  }, [])

  const LEAD_TABS = [
    ['pending', 'Pending'], ['lead', 'Lead'], ['customer', 'Customer'],
    ['orderhistory', 'Order Summary'], ['mockups', 'Mockups'], ['quote', 'Quote'],
    ['invoice', 'Invoice'], ['paylink', 'Payment Link'], ['payment', 'Payment'],
    ['order', 'Sales Order'], ['shipment', 'Shipment'], ['shipping', 'Delivery'],
  ]
  const toggleTab = (k) => setHiddenTabs((h) => (h || []).includes(k)
    ? (h || []).filter((x) => x !== k)
    : [...(h || []), k])
  const saveTabs = async () => {
    setSavingTabs(true)
    try {
      const d = await api.put('/api/lead-tabs', { hidden: hiddenTabs || [], grouped: groupedTabs })
      setHiddenTabs(d.hidden || [])
      setGroupedTabs(d.grouped !== false)
      toast('Lead panel tabs saved', 'success')
    } catch (e) { toast(e.message || 'Could not save', 'error') } finally { setSavingTabs(false) }
  }

  // Sidebar ke safhe, usi tarteeb me jaise menu me chhapte hain.
  const NAV_ITEMS = [
    ['leads', 'Leads'], ['inbox', 'Inbox'], ['tasks', 'Tasks'], ['payment-link', 'Payment Link'],
    ['mentions', 'Mentions'], ['bookmarks', 'Bookmarks'], ['ai-assistant', 'AI Prompting'],
    ['after-session', 'After Session'], ['ai-mapping', 'AI Mapping'], ['artwork-dedup', 'Artwork Dedup'],
    ['products', 'Products'], ['catalog-admin', 'Catalog Admin'], ['gs-calculator', 'GS Price Calculator'],
    ['crm360', 'CRM 360'], ['admin', 'Admin Panel'], ['team', 'Users'], ['roles', 'Roles & Access'],
    ['connect-meta', 'Connect Meta'], ['integrations', 'Integrations'], ['settings', 'Settings'],
  ]
  const NAV_LOCKED = ['inbox', 'settings']
  const toggleNav = (k) => setHiddenNav((h) => (h || []).includes(k)
    ? (h || []).filter((x) => x !== k)
    : [...(h || []), k])
  const saveNav = async () => {
    setSavingNav(true)
    try {
      const d = await api.put('/api/sidebar-items', { hidden: hiddenNav || [] })
      setHiddenNav(d.hidden || [])
      toast('Sidebar saved — reload to see the menu change', 'success')
    } catch (e) { toast(e.message || 'Could not save', 'error') } finally { setSavingNav(false) }
  }

  const qaUpdate = (group, i, key, val) => setQa((q) => ({ ...q, [group]: q[group].map((it, j) => j === i ? { ...it, [key]: val } : it) }))
  const qaAdd = (group) => setQa((q) => ({ ...q, [group]: [...(q[group] || []), { label: '', msg: '' }] }))
  const qaRemove = (group, i) => setQa((q) => ({ ...q, [group]: q[group].filter((_, j) => j !== i) }))
  const saveQa = async () => {
    setSavingQa(true)
    try { const saved = await api.put('/api/quick-actions', qa); setQa(saved); toast('Quick actions saved', 'success') }
    catch (ex) { toast(ex.message || 'Save failed', 'error') }
    finally { setSavingQa(false) }
  }

  const setBiz = (k, v) => setSettings((s) => ({ ...s, business: { ...s.business, [k]: v } }))
  const toggleNotif = (k) => setSettings((s) => ({ ...s, notifications: { ...s.notifications, [k]: !s.notifications[k] } }))
  const saveSettings = async () => {
    setSavingBiz(true)
    try { const saved = await api.put('/api/settings', settings); setSettings(saved); toast('Settings saved', 'success') }
    catch (ex) { toast(ex.message || 'Save failed', 'error') }
    finally { setSavingBiz(false) }
  }

  const saveName = async (e) => {
    e.preventDefault()
    if (!name.trim()) return
    setSavingName(true)
    try {
      const u = await api.patch('/api/auth/me', { name: name.trim(), role })
      const store = localStorage.getItem('tcToken') ? localStorage : sessionStorage
      store.setItem('tcUser', JSON.stringify(u))
      window.dispatchEvent(new Event('tc:user'))  // update top-bar live
      toast('Profile updated', 'success')
    } catch (ex) { toast(ex.message || 'Update failed', 'error') }
    finally { setSavingName(false) }
  }

  const savePw = async (e) => {
    e.preventDefault()
    if (pw.next !== pw.confirm) { toast('New passwords do not match', 'error'); return }
    setSavingPw(true)
    try {
      await api.post('/api/auth/password', { currentPassword: pw.current, newPassword: pw.next })
      toast('Password changed', 'success')
      setPw({ current: '', next: '', confirm: '' })
    } catch (ex) { toast(ex.message || 'Change failed', 'error') }
    finally { setSavingPw(false) }
  }

  const field = 'w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:bg-white focus:ring-2 focus:ring-brand-500/20'
  const card = 'rounded-2xl border border-slate-200 bg-white p-5'

  const connections = [
    { key: 'pg', name: 'PostgreSQL Database', on: true, desc: 'decoinks_db — structured data', to: null },
    { key: 'meta', name: 'Meta (Messenger & Instagram)', on: conn.meta?.connected, desc: conn.meta?.connected ? `Page: ${conn.meta.pageName || '—'}` : 'Not connected', to: '/connect-meta' },
    { key: 'ai', name: 'OpenAI (AI Supervisor)', on: conn.ai?.configured, desc: conn.ai?.configured ? `Model: ${conn.ai.models?.chat}` : 'API key not set', to: null },
    { key: 'qdrant', name: 'Qdrant (Vector DB / RAG)', on: conn.qdrant?.connected, desc: conn.qdrant?.connected ? `${(conn.qdrant.collections || []).length} collections` : 'Not connected', to: null },
  ]

  return (
    <div className="crm-shell h-screen overflow-hidden grid">
      <SidebarCrm active="settings" />
      <div className="flex h-screen flex-col overflow-hidden">
        <header className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 sm:px-6">
          <div className="flex min-w-0 shrink items-center gap-3 text-slate-700">
            <BackButton />
            <span className="grid h-9 w-9 place-items-center rounded-lg bg-slate-100 text-slate-600">⚙️</span>
            <div><h1 className="truncate text-lg font-bold leading-tight">Settings</h1><p className="hidden truncate text-[11px] text-slate-500 sm:block">Profile, security &amp; connections.</p></div>
          </div>
          <TopBarUser />
        </header>

        <main className="nice-scroll flex-1 overflow-y-auto px-6 py-6">
          <div className="mx-auto flex max-w-5xl flex-col gap-5 lg:flex-row">
            {/* Sub-tabs. Chaudi screen par bagal me, chhoti par upar chips. */}
            <nav className="flex shrink-0 gap-1.5 overflow-x-auto lg:w-56 lg:flex-col lg:overflow-visible">
              {TABS.filter((t) => t[0] !== 'cold' || coldMe).map((t) => (
                <button key={t[0]} onClick={() => goTab(t[0])}
                  className={`shrink-0 rounded-xl px-3 py-2 text-left transition ${tab === t[0] ? 'bg-white shadow-sm ring-1 ring-slate-200' : 'hover:bg-white/60'}`}>
                  <span className={`block text-[13px] font-bold ${tab === t[0] ? 'text-slate-800' : 'text-slate-600'}`}>{t[1]}</span>
                  <span className="hidden text-[11px] leading-snug text-slate-400 lg:block">{t[2]}</span>
                </button>
              ))}
            </nav>

            <div className="min-w-0 flex-1 space-y-5">
              {tab === 'profile' && (<>
  {/* Profile */}
              <section className={card}>
                <h2 className="text-sm font-bold">Profile</h2>
                <form onSubmit={saveName} className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div><label className="mb-1 block text-xs font-semibold text-slate-600">Full Name</label><input value={name} onChange={(e) => setName(e.target.value)} className={field} /></div>
                  <div><label className="mb-1 block text-xs font-semibold text-slate-600">Email</label><input value={me.email || ''} disabled className={`${field} opacity-60`} /></div>
                  <div><label className="mb-1 block text-xs font-semibold text-slate-600">Role</label>
                    <select value={role} onChange={(e) => setRole(e.target.value)} className={field}>
                      <option value="admin">Admin</option>
                      <option value="manager">Account Manager</option>
                      <option value="agent">Agent</option>
                    </select>
                  </div>
                  <div className="flex items-end"><button type="submit" disabled={savingName} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-60">{savingName ? 'Saving…' : 'Save Profile'}</button></div>
                </form>
              </section>
  {/* Password */}
              <section className={card}>
                <h2 className="text-sm font-bold">Change Password</h2>
                <form onSubmit={savePw} className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div><label className="mb-1 block text-xs font-semibold text-slate-600">Current</label><input type="password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} className={field} /></div>
                  <div><label className="mb-1 block text-xs font-semibold text-slate-600">New</label><input type="password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} className={field} /></div>
                  <div><label className="mb-1 block text-xs font-semibold text-slate-600">Confirm New</label><input type="password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} className={field} /></div>
                  <div className="sm:col-span-3"><button type="submit" disabled={savingPw} className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-60">{savingPw ? 'Changing…' : 'Change Password'}</button></div>
                </form>
              </section>
  {/* Danger / session */}
              <section className={card}>
                <h2 className="text-sm font-bold">Session</h2>
                <p className="mt-1 text-xs text-slate-500">Sign out of this device.</p>
                <button onClick={() => { signOut(); navigate('/', { replace: true }) }} className="mt-3 rounded-lg border border-rose-200 px-4 py-2 text-sm font-semibold text-rose-700 hover:bg-rose-50">Log out</button>
              </section>
              </>)}

              {tab === 'business' && (<>
  {/* Business Information */}
              <section className={card}>
                <h2 className="text-sm font-bold">Business Information</h2>
                {!settings ? <p className="mt-2 text-xs text-slate-400">Loading…</p> : (
                  <>
                    <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div><label className="mb-1 block text-xs font-semibold text-slate-600">Business Name</label><input value={settings.business.name} onChange={(e) => setBiz('name', e.target.value)} className={field} /></div>
                      <div><label className="mb-1 block text-xs font-semibold text-slate-600">Business Email</label><input value={settings.business.email} onChange={(e) => setBiz('email', e.target.value)} className={field} /></div>
                      <div><label className="mb-1 block text-xs font-semibold text-slate-600">Phone</label><input value={settings.business.phone} onChange={(e) => setBiz('phone', e.target.value)} className={field} /></div>
                      <div><label className="mb-1 block text-xs font-semibold text-slate-600">Currency</label>
                        <select value={settings.business.currency} onChange={(e) => setBiz('currency', e.target.value)} className={field}>
                          {['USD', 'EUR', 'GBP', 'PKR', 'INR', 'CAD', 'AUD'].map((x) => <option key={x}>{x}</option>)}
                        </select>
                      </div>
                      <div className="sm:col-span-2"><label className="mb-1 block text-xs font-semibold text-slate-600">Address</label><input value={settings.business.address} onChange={(e) => setBiz('address', e.target.value)} className={field} /></div>
                      <div><label className="mb-1 block text-xs font-semibold text-slate-600">Timezone</label><input value={settings.business.timezone} onChange={(e) => setBiz('timezone', e.target.value)} className={field} /></div>
                    </div>
                    <button onClick={saveSettings} disabled={savingBiz} className="mt-3 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-60">{savingBiz ? 'Saving…' : 'Save Settings'}</button>
                  </>
                )}
              </section>
  {/* Notifications */}
              {settings && (
                <section className={card}>
                  <h2 className="text-sm font-bold">Notifications</h2>
                  <div className="mt-3 divide-y divide-slate-100">
                    {[['newMessage', 'New message received'], ['newLead', 'New lead created'], ['paymentReceived', 'Payment received'], ['dailySummary', 'Daily summary email']].map(([k, label]) => (
                      <label key={k} className="flex cursor-pointer items-center justify-between py-2.5">
                        <span className="text-sm text-slate-700">{label}</span>
                        <button type="button" onClick={() => toggleNotif(k)} className={`relative h-6 w-11 rounded-full transition ${settings.notifications[k] ? 'bg-brand-600' : 'bg-slate-300'}`}>
                          <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition ${settings.notifications[k] ? 'left-[22px]' : 'left-0.5'}`} />
                        </button>
                      </label>
                    ))}
                  </div>
                  <button onClick={saveSettings} disabled={savingBiz} className="mt-3 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-60">Save Notifications</button>
                </section>
              )}
              </>)}

              {tab === 'models' && (<>
              <section className={card}>
                <h2 className="text-sm font-bold">AI Models</h2>
                <div className="mt-3"><AiModelsPanel /></div>
              </section>
              </>)}

              {tab === 'replies' && (<>
              <section className={card}>
                <h2 className="text-sm font-bold">Instant Replies</h2>
                <div className="mt-3"><InstantRepliesManager /></div>
              </section>
              </>)}

              {tab === 'ordersummary' && (<>
              <section className={card}>
                <h2 className="text-sm font-bold">Order Summary</h2>
                <div className="mt-3"><OrderSummarySettings /></div>
              </section>
              </>)}

              {tab === 'leadtabs' && hiddenTabs && (
                <section className={card}>
                  <h2 className="text-sm font-bold">Lead Panel Tabs</h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    A tab switched off here does not appear when a lead is open. Lead cannot be switched off —
                    the panel opens on it.
                  </p>
                  <label className="mt-3 flex items-start justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
                    <span>
                      <span className="block text-sm font-semibold text-slate-700">Group the tabs</span>
                      <span className="mt-0.5 block text-xs text-slate-500">
                        Twelve tabs in one row do not fit a 340px panel, and fit a phone even less. Grouped, they
                        become Lead · Sell · Fulfil — four or five at a time, none scrolled out of sight. Nothing is
                        removed; the groups only say which part of the job you are on.
                      </span>
                    </span>
                    <input type="checkbox" checked={groupedTabs} onChange={() => setGroupedTabs((x) => !x)}
                      className="mt-0.5 h-4 w-4 shrink-0 accent-brand-600" />
                  </label>

                  <div className="mt-3 grid gap-1.5 sm:grid-cols-2">
                    {LEAD_TABS.map(([k, label]) => {
                      const on = !hiddenTabs.includes(k)
                      const locked = k === 'lead'
                      return (
                        <label key={k}
                          className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 ${locked ? 'border-slate-100 bg-slate-50' : 'border-slate-200 hover:border-slate-300'}`}>
                          <span className="text-sm font-medium text-slate-700">
                            {label}
                            {locked && <span className="ml-2 text-[10px] font-semibold uppercase text-slate-400">always</span>}
                          </span>
                          <input type="checkbox" checked={on} disabled={locked} onChange={() => toggleTab(k)}
                            className="h-4 w-4 accent-brand-600 disabled:opacity-40" />
                        </label>
                      )
                    })}
                  </div>
                  <div className="mt-3 flex items-center gap-3">
                    <button onClick={saveTabs} disabled={savingTabs}
                      className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">
                      {savingTabs ? 'Saving…' : 'Save'}
                    </button>
                    <span className="text-xs text-slate-500">
                      {hiddenTabs.length
                        ? `${hiddenTabs.length} tab${hiddenTabs.length === 1 ? '' : 's'} hidden`
                        : 'All tabs showing'}
                    </span>
                  </div>
                </section>
              )}

              {tab === 'cold' && coldIds && (
                <section className={card}>
                  <h2 className="text-sm font-bold">Cold Leads</h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    A chat tagged <b>Cold Lead</b> disappears from the whole CRM — the inbox, search and
                    counts — for everyone except the people ticked below. They are also the only ones who
                    can put the tag on or take it off, and taking it off brings the chat back for everyone.
                  </p>
                  {!coldMe ? (
                    <p className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
                      Only someone already on this list can change it.
                    </p>
                  ) : (
                    <>
                      <div className="mt-3 grid gap-1.5 sm:grid-cols-2">
                        {coldUsers.map((u) => {
                          const id = String(u.id)
                          const on = coldIds.includes(id)
                          const self = id === String(me.id)
                          return (
                            <label key={id}
                              className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 ${self ? 'border-slate-100 bg-slate-50' : 'border-slate-200 hover:border-slate-300'}`}>
                              <span className="min-w-0">
                                <span className="block truncate text-sm font-medium text-slate-700">
                                  {u.name || u.email}
                                  {self && <span className="ml-2 text-[10px] font-semibold uppercase text-slate-400">you</span>}
                                </span>
                                <span className="block truncate text-[11px] text-slate-400">{u.email}</span>
                              </span>
                              <input type="checkbox" checked={on} disabled={self}
                                onChange={() => setColdIds((xs) => on ? xs.filter((x) => x !== id) : [...xs, id])}
                                className="h-4 w-4 shrink-0 accent-brand-600 disabled:opacity-40" />
                            </label>
                          )
                        })}
                      </div>
                      <div className="mt-3 flex items-center gap-3">
                        <button disabled={savingCold}
                          onClick={async () => {
                            setSavingCold(true)
                            try {
                              const d = await api.put('/api/cold-lead-viewers', { ids: coldIds })
                              setColdIds((d?.ids || []).map(String))
                              toast('Saved', 'success')
                            } catch (e) { toast(e.message || 'Could not save', 'error') }
                            setSavingCold(false)
                          }}
                          className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">
                          {savingCold ? 'Saving…' : 'Save'}
                        </button>
                        <span className="text-xs text-slate-500">
                          You cannot remove yourself — the last person out would lock everyone out for good.
                        </span>
                      </div>
                    </>
                  )}
                </section>
              )}

              {tab === 'sidebar' && hiddenNav && (
                <section className={card}>
                  <h2 className="text-sm font-bold">Sidebar</h2>
                  <p className="mt-0.5 text-xs text-slate-500">
                    A page switched off here is not listed in the left menu. Inbox and Settings cannot be
                    switched off — one is the CRM&apos;s home, and without the other there is no way back here.
                    This sits on top of permissions: a page someone has no access to was never listed for them anyway.
                  </p>
                  <div className="mt-3 grid gap-1.5 sm:grid-cols-2">
                    {NAV_ITEMS.map(([k, label]) => {
                      const on = !hiddenNav.includes(k)
                      const locked = NAV_LOCKED.includes(k)
                      return (
                        <label key={k}
                          className={`flex items-center justify-between gap-3 rounded-lg border px-3 py-2 ${locked ? 'border-slate-100 bg-slate-50' : 'border-slate-200 hover:border-slate-300'}`}>
                          <span className="text-sm font-medium text-slate-700">
                            {label}
                            {locked && <span className="ml-2 text-[10px] font-semibold uppercase text-slate-400">always</span>}
                          </span>
                          <input type="checkbox" checked={on} disabled={locked} onChange={() => toggleNav(k)}
                            className="h-4 w-4 accent-brand-600 disabled:opacity-40" />
                        </label>
                      )
                    })}
                  </div>
                  <div className="mt-3 flex items-center gap-3">
                    <button onClick={saveNav} disabled={savingNav}
                      className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">
                      {savingNav ? 'Saving…' : 'Save'}
                    </button>
                    <span className="text-xs text-slate-500">
                      {hiddenNav.length
                        ? `${hiddenNav.length} page${hiddenNav.length === 1 ? '' : 's'} hidden`
                        : 'All pages showing'}
                    </span>
                  </div>
                </section>
              )}

              {tab === 'actions' && (<>
  {/* Quick Reply Actions (Responses tab panels) */}
              {qa && (
                <section className={card}>
                  <h2 className="text-sm font-bold">Quick Reply Actions</h2>
                  <p className="mt-0.5 text-xs text-slate-500">Edit the Communication, Payment &amp; Document buttons that appear in the AI Supervisor → Responses tab.</p>
                  {[['communication', 'Communication Actions'], ['payment', 'Payment Methods'], ['document', 'Document']].map(([group, label]) => (
                    <div key={group} className="mt-4">
                      <div className="mb-1.5 flex items-center justify-between">
                        <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">{label}</h3>
                        <button onClick={() => qaAdd(group)} className="rounded-md border border-slate-200 px-2 py-0.5 text-[11px] font-semibold text-brand-600 hover:bg-brand-50">+ Add</button>
                      </div>
                      <div className="space-y-1.5">
                        {(qa[group] || []).map((it, i) => (
                          <div key={i} className="flex items-center gap-2">
                            <input value={it.label} onChange={(e) => qaUpdate(group, i, 'label', e.target.value)} placeholder="Button label" className={`${field} sm:w-1/3`} />
                            <input value={it.msg} onChange={(e) => qaUpdate(group, i, 'msg', e.target.value)} placeholder="Message sent to chat" className={field} />
                            <button onClick={() => qaRemove(group, i)} className="shrink-0 rounded-md p-1.5 text-rose-500 hover:bg-rose-50" title="Remove">🗑</button>
                          </div>
                        ))}
                        {(qa[group] || []).length === 0 && <p className="text-[11px] text-slate-400">No items — click “+ Add”.</p>}
                      </div>
                    </div>
                  ))}
                  <button onClick={saveQa} disabled={savingQa} className="mt-4 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-60">{savingQa ? 'Saving…' : 'Save Quick Actions'}</button>
                </section>
              )}
              </>)}

              {tab === 'connections' && (<>
  {/* Connections */}
              <section className={card}>
                <h2 className="text-sm font-bold">Connections</h2>
                <div className="mt-3 divide-y divide-slate-100">
                  {connections.map((c) => (
                    <div key={c.key} className="flex items-center justify-between gap-3 py-3">
                      <div className="flex items-center gap-3">
                        <Dot on={c.on} />
                        <div><div className="text-sm font-semibold">{c.name}</div><div className="text-xs text-slate-500">{c.desc}</div></div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${c.on ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>{c.on ? 'Connected' : 'Not connected'}</span>
                        {c.to && <Link to={c.to} className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold hover:bg-slate-50">Manage</Link>}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="mt-3 flex gap-2">
                  <Link to="/connect-meta" className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50">Connect Meta</Link>
                  <Link to="/integrations" className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50">Integrations</Link>
                </div>
              </section>
              </>)}

            </div>
          </div>
        </main>
      </div>
    </div>
  )
}
