import { useEffect, useState } from 'react'
import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import RequireAuth from './components/RequireAuth.jsx'
import { isAuthed, refreshMe, syncSsoIdentity, can, permissions } from './lib/auth.js'
import Login from './pages/Login.jsx'
import Roles from './pages/Roles.jsx'
import CreateAccount from './pages/CreateAccount.jsx'
import AiAssistant from './pages/AiAssistant.jsx'
import AfterSession from './pages/AfterSession.jsx'
import Dashboard from './pages/Dashboard.jsx'
import Inbox from './pages/Inbox.jsx'
import Customers from './pages/Customers.jsx'
import Customer360 from './pages/Customer360.jsx'
import Leads from './pages/Leads.jsx'
import Tasks from './pages/Tasks.jsx'
import LeadDetails from './pages/LeadDetails.jsx'
import AiTraining from './pages/AiTraining.jsx'
import AiMapping from './pages/AiMapping.jsx'
import ArtworkDedup from './pages/ArtworkDedup.jsx'
import Admin from './pages/Admin.jsx'
import Receipts from './pages/Receipts.jsx'
import ArtworkVault from './pages/ArtworkVault.jsx'
import DesignStudioVault from './pages/DesignStudioVault.jsx'
import DesignStudioEmbed from './pages/DesignStudioEmbed.jsx'
import Integrations from './pages/Integrations.jsx'
import MetaConnect from './pages/MetaConnect.jsx'
import Orders from './pages/Orders.jsx'
import Products from './pages/Products.jsx'
import Catalog from './pages/Catalog.jsx'
import GangSheetCalculator from './pages/GangSheetCalculator.jsx'
import FollowUps from './pages/FollowUps.jsx'
import Campaigns from './pages/Campaigns.jsx'
import Reports from './pages/Reports.jsx'
import Settings from './pages/Settings.jsx'
import Team from './pages/Team.jsx'
import PaymentLink from './pages/PaymentLink.jsx'
import CustomerPanel from './pages/CustomerPanel.jsx'
import ChatAlerts from './pages/ChatAlerts.jsx'
import OutputVault from './pages/OutputVault.jsx'
import ShippingPlanner from './pages/ShippingPlanner.jsx'
import Notifications from './pages/Notifications.jsx'
import CallWidget from './components/CallWidget.jsx'
import InternalMessagePopup from './components/InternalMessagePopup.jsx'

// Phone (Telnyx) sirf login ke baad; har page badalne par dobara dekha jata hai,
// is liye login/logout ke baad khud jud-tootta hai. Calls page badalne par nahi kat-tin.
function PhoneMount() { useLocation(); return isAuthed() ? <CallWidget /> : null }

// Andar ke paigham ka popup + haazri (online) — har page par, sirf login ke baad.
function InternalMount() { const { pathname } = useLocation(); return isAuthed() && pathname !== '/' ? <InternalMessagePopup /> : null }

// Page permission gate — role ke paas `perm` na ho to Inbox pe bhej do (agent ko Leads na dikhe).
// 25 Nov 2026 (owner: admin decide kare kaun kya dekhe): har safha apni chabi ke peeche;
// `perm` array bhi ho sakta hai — tab SAB chahiye (Admin Panel = cap:manage_users + page:admin).
// /dashboard (Inbox) jaan-boojh kar bina gate — yahi wapsi ki jagah hai.
// Owner 2 Dec 2026: ab Inbox (/dashboard) bhi apni chabi (page:inbox) ke peeche — Designer ko chats nahi.
// Wapsi ki jagah = pehla safha jo is shakhs ko khula hai.
const HOMES = [['page:inbox', '/dashboard'], ['page:tasks', '/tasks'], ['page:ds-vault', '/ds-vault'], ['page:design-studio', '/ds/mockupv2'],
  ['page:notifications', '/notifications'], ['page:settings', '/settings']]
const homePath = () => (HOMES.find(([k]) => can(k)) || [null, '/no-access'])[1]
function Perm({ perm, children }) {
  if ([].concat(perm).every(can)) return children
  const home = homePath()
  return home === '/dashboard' && [].concat(perm).includes('page:inbox') ? <Navigate to="/no-access" replace /> : <Navigate to={home} replace />
}
function NoAccess() {
  return (
    <div className="grid min-h-screen place-items-center bg-slate-50 p-6 text-center">
      <div><h1 className="text-lg font-bold text-slate-800">No pages are open for your account</h1>
        <p className="mt-1 text-sm text-slate-500">Ask an admin to give your role access in Roles &amp; Access.</p></div>
    </div>
  )
}

export default function App() {
  // Purane session me permissions na hon to app dikhane se pehle /me refresh karo.
  const [ready, setReady] = useState(!isAuthed())
  // Pehle SSO se token durust karo (Authentik ke peeche ho to), phir /me.
  // Tarteeb ahem hai: pehle /me chalate to wo purane token ka jawab deta.
  useEffect(() => {
    if (!isAuthed()) return
    syncSsoIdentity().finally(() => refreshMe().finally(() => setReady(true)))
  }, [])
  // 25 Nov 2026: Roles & Access me kisi ki ijazat badle to us ke khule tab ko pata chale —
  // window par wapas aane par (zyada se zyada har 60 s) /me dobara; fehrist badli ho to
  // dobara render, taa ke menu aur <Perm> nayi ijazat dekhen. (SSE sirf Inbox sunta hai.)
  const [, setPermTick] = useState(0)
  useEffect(() => {
    let last = Date.now()
    const onBack = () => {
      if (!isAuthed() || document.hidden || Date.now() - last < 60000) return
      last = Date.now()
      const before = JSON.stringify(permissions())
      refreshMe().then((me) => { if (me && JSON.stringify(me.permissions || []) !== before) setPermTick((n) => n + 1) })
    }
    window.addEventListener('focus', onBack)
    document.addEventListener('visibilitychange', onBack)
    return () => { window.removeEventListener('focus', onBack); document.removeEventListener('visibilitychange', onBack) }
  }, [])
  if (!ready) return <div className="grid h-screen place-items-center text-sm text-slate-400">Loading…</div>
  return (
    <>
    <PhoneMount />
    <InternalMount />
    <Routes>
      <Route path="/" element={<Login />} />
      <Route path="/roles" element={<RequireAuth><Roles /></RequireAuth>} />
      <Route path="/create-account" element={<CreateAccount />} />
      <Route path="/dashboard" element={<RequireAuth><Perm perm="page:inbox"><Dashboard /></Perm></RequireAuth>} />
      <Route path="/no-access" element={<RequireAuth><NoAccess /></RequireAuth>} />
      <Route path="/inbox" element={<Navigate to="/dashboard" replace />} />
      <Route path="/customers" element={<RequireAuth><Perm perm="page:customers"><Customers /></Perm></RequireAuth>} />
      <Route path="/customer-360" element={<RequireAuth><Perm perm="page:customers"><Customer360 /></Perm></RequireAuth>} />
      <Route path="/tasks" element={<RequireAuth><Perm perm="page:tasks"><Tasks /></Perm></RequireAuth>} />
      <Route path="/leads" element={<RequireAuth><Perm perm="page:leads"><Leads /></Perm></RequireAuth>} />
      <Route path="/leads/:id" element={<RequireAuth><Perm perm="page:leads"><LeadDetails /></Perm></RequireAuth>} />
      <Route path="/receipts" element={<RequireAuth><Perm perm="page:receipts"><Receipts /></Perm></RequireAuth>} />
      <Route path="/payment-link" element={<RequireAuth><Perm perm="page:payment-link"><PaymentLink /></Perm></RequireAuth>} />
      <Route path="/customer-panel" element={<RequireAuth><Perm perm="page:customer-panel"><CustomerPanel /></Perm></RequireAuth>} />
      <Route path="/output-vault" element={<RequireAuth><Perm perm="page:output-vault"><OutputVault /></Perm></RequireAuth>} />
      <Route path="/alerts" element={<RequireAuth><Perm perm="page:alerts"><ChatAlerts /></Perm></RequireAuth>} />
      <Route path="/notifications" element={<RequireAuth><Perm perm="page:notifications"><Notifications /></Perm></RequireAuth>} />
      <Route path="/orders" element={<RequireAuth><Perm perm="page:orders"><Orders /></Perm></RequireAuth>} />
      {/* 8 Dec 2026: /products ab naya Catalog (site jaisa) kholta hai; purana Products page /products-classic par. */}
      <Route path="/products" element={<Navigate to="/apparel-catalog" replace />} />
      <Route path="/products-classic" element={<RequireAuth><Perm perm="page:products"><Products /></Perm></RequireAuth>} />
      <Route path="/apparel-catalog" element={<RequireAuth><Perm perm="page:products"><Catalog /></Perm></RequireAuth>} />
      <Route path="/shipping-planner" element={<RequireAuth><Perm perm="page:output-vault"><ShippingPlanner /></Perm></RequireAuth>} />
      <Route path="/gs-calculator" element={<RequireAuth><Perm perm="page:gs-calculator"><GangSheetCalculator /></Perm></RequireAuth>} />
      <Route path="/follow-ups" element={<RequireAuth><Perm perm="page:follow-ups"><FollowUps /></Perm></RequireAuth>} />
      <Route path="/campaigns" element={<RequireAuth><Perm perm="page:campaigns"><Campaigns /></Perm></RequireAuth>} />
      <Route path="/reports" element={<RequireAuth><Perm perm="page:reports"><Reports /></Perm></RequireAuth>} />
      {/* Settings jaan-boojh kar bina gate: Inbox aur lead panel (Instant Replies, prompt) sab ko
          yahan bhejte hain — gate lagate hi kai agents ki aaj wali raah band ho jati. Menu me page:settings. */}
      <Route path="/settings" element={<RequireAuth><Settings /></RequireAuth>} />
      <Route path="/team" element={<RequireAuth><Perm perm="page:team"><Team /></Perm></RequireAuth>} />
      <Route path="/ai-assistant" element={<RequireAuth><Perm perm="page:ai-assistant"><AiAssistant /></Perm></RequireAuth>} />
      <Route path="/ai-training" element={<RequireAuth><Perm perm="page:ai-training"><AiTraining /></Perm></RequireAuth>} />
      <Route path="/ai-mapping" element={<RequireAuth><Perm perm="page:ai-mapping"><AiMapping /></Perm></RequireAuth>} />
      <Route path="/artwork-dedup" element={<RequireAuth><Perm perm="page:artwork-dedup"><ArtworkDedup /></Perm></RequireAuth>} />
      <Route path="/admin" element={<RequireAuth><Perm perm={['cap:manage_users', 'page:admin']}><Admin /></Perm></RequireAuth>} />
      <Route path="/after-session" element={<RequireAuth><Perm perm="page:after-session"><AfterSession /></Perm></RequireAuth>} />
      <Route path="/artwork-vault" element={<RequireAuth><Perm perm="page:artwork-vault"><ArtworkVault /></Perm></RequireAuth>} />
      {/* Design Studio ka vault, CRM ke andar — dekho pages/DesignStudioVault.jsx */}
      <Route path="/ds-vault" element={<RequireAuth><Perm perm="page:ds-vault"><DesignStudioVault /></Perm></RequireAuth>} />
      {/* Design Studio ke baqi auzaar (mockup engine waghera) — wahan ka asal
          page, CRM ke sidebar ke andar. Dekho pages/DesignStudioEmbed.jsx. */}
      <Route path="/ds/:page" element={<RequireAuth><Perm perm="page:design-studio"><DesignStudioEmbed /></Perm></RequireAuth>} />
      <Route path="/connect-meta" element={<RequireAuth><Perm perm="page:connect-meta"><MetaConnect /></Perm></RequireAuth>} />
      <Route path="/integrations"  element={<RequireAuth><Perm perm="page:integrations"><Integrations /></Perm></RequireAuth>} />
      <Route path="/settings/integrations" element={<RequireAuth><Perm perm="page:integrations"><Integrations /></Perm></RequireAuth>} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </>
  )
}
