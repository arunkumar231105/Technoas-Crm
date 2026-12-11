// ============================================================
// Ghanti — ek hi jagah jahan agent ko pata chalta hai ke kuch hua hai.
//
// Do tarah ki khabrein isi me aati hain:
//   • chat ka naya message — jo CRM khud dekhta hai (list wali ginti)
//   • print shop ka kaam — payment aayi, parcel chala, pahunch gaya, label
//     atka, naya claim. Ye Printshop ka apna nizam banata hai (us ke app ki
//     ghanti me ye wahi khabrein hain); CRM unhein parh kar dikhata hai.
//
// Doosra nizam banane ka koi faida nahi tha: paise ka hisaab Printshop rakhta
// hai, to khabar bhi wahin banti hai. Yahan sirf wahi khabar aati hai jo us
// agent ke naam par likhi hai — pehchan email se.
//
// Browser ki khabar (desktop alert) sirf tab chalti hai jab CRM saamne na ho,
// aur ijazat hamesha agent ke click par maangi jati hai — browser bin maange
// deta hi nahi.
//
// 22 Nov 2026: a new shop notice while the CRM is open rings the message tone and
// shows a toast; on a phone a one-line nudge offers phone notifications.
//
// 23 Nov 2026 (owner: "this dropdown should not open; open it the way PrintShop
// does"): a click on the bell now opens the Notifications page (/notifications,
// PrintShop's own page ported — pages/Notifications.jsx). The dropdown is gone;
// what only it had — unread chats, phone / desktop alerts, sound, test — lives on
// that page now. The bell keeps its count, its toasts and its phone nudge.
// ============================================================
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Bell, BellRing, X } from 'lucide-react'
import { printshop } from '../lib/printshop.js'
import { useToast } from './ToastContext.jsx'
import { showNotice } from '../lib/notify.js'
import { isSoundOn, playMessageTone } from '../lib/notifySound.js'
import { pushState, turnPushOn } from '../lib/push.js'
import '../styles/notification-bell.css'

const POLL_MS = 45000

const LABEL = {
  payment_received: 'Payment', digi_shipped: 'Shipped', delivered: 'Delivered', stuck: 'Stuck', claim: 'Claim',
  reconcile: 'Check', workflow_rule: 'Rule', shipbot_draft: 'Tracking reply', shipbot_failed: 'Tracking – not sent',
}
const labelOf = (t) => LABEL[t] || 'Shop'

const NUDGE_KEY = 'crm-push-nudge:dismissed'
const isPhoneWidth = () => typeof window !== 'undefined' && window.matchMedia?.('(max-width: 640px)').matches

export default function NotificationBell({ unreadChats = 0 }) {
  const toast = useToast()
  const navigate = useNavigate()
  const [unread, setUnread] = useState(0)
  // Phone/app push (Web Push) — only for the phone nudge here; the switch itself is on the page.
  const [push, setPush] = useState(null)
  const [busyPush, setBusyPush] = useState(false)
  const [nudgeGone, setNudgeGone] = useState(() => { try { return localStorage.getItem(NUDGE_KEY) === '1' } catch { return false } })
  // Pehli baar ki khabrein purani hain — un par alert nahi bajana, warna
  // pehle se pari 181 khabrein ek saath phat jaayengi.
  const seenRef = useRef(null)
  const baseRef = useRef('')
  const toastRef = useRef(toast)
  toastRef.current = toast

  // A desktop alert's click: a Shipping Bot notice opens its chat right here; the rest open the page.
  function openRow(row) {
    const crm = /[?&]crm=([^&]+)/.exec(row.link || '')
    if (row.read_at == null) printshop.notifications.read(row.id).catch(() => {})
    if (crm) { window.dispatchEvent(new CustomEvent('crm-open-conv', { detail: { id: decodeURIComponent(crm[1]) } })); return }
    navigate('/notifications')
  }

  const load = async () => {
    try {
      const r = await printshop.notifications.list(30)
      const list = r.rows || []
      setUnread(r.unread || 0)
      baseRef.current = r.base || ''

      const ids = new Set(list.map((x) => String(x.id)))
      if (seenRef.current === null) { seenRef.current = ids; return }   // pehla daur
      const fresh = list.filter((row) => !seenRef.current.has(String(row.id)) && !row.read_at)
      seenRef.current = ids
      if (!fresh.length) return
      // The Notifications page (if open) reloads its table.
      window.dispatchEvent(new CustomEvent('crm-notif-new'))
      // CRM saamne ho to awaaz + toast (Printshop jaisa); peeche ho to desktop alert.
      if (!document.hidden) {
        if (isSoundOn()) { try { playMessageTone() } catch { /* ignore */ } }
        toastRef.current?.(fresh.length === 1 ? (fresh[0].title || labelOf(fresh[0].type)) : `${fresh.length} new notifications`, 'success')
      }
      for (const row of fresh) {
        showNotice({
          tag: `ps-${row.id}`,
          title: row.title || labelOf(row.type),
          body: String(row.body || '').slice(0, 140),
          onClick: () => openRow(row),
        })
      }
    } catch { /* the page shows the error; the bell just keeps its last count */ }
  }

  useEffect(() => {
    load()
    const t = setInterval(load, POLL_MS)
    // Tab wapis saamne aane par foran taaza — agent CRM chhod kar gaya ho to
    // laut kar purani list na dekhe.
    const onVis = () => { if (!document.hidden) load() }
    document.addEventListener('visibilitychange', onVis)
    // Read / unread on the Notifications page: the count again, now.
    window.addEventListener('crm-notif-changed', load)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVis); window.removeEventListener('crm-notif-changed', load) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Phone par nudge ke liye push ki haalat.
  useEffect(() => {
    if (!nudgeGone && isPhoneWidth()) pushState().then(setPush).catch(() => setPush('unsupported'))
  }, [nudgeGone])

  const dismissNudge = () => { try { localStorage.setItem(NUDGE_KEY, '1') } catch { /* private */ } setNudgeGone(true) }
  const pushOn = async () => {
    setBusyPush(true)
    try {
      const next = await turnPushOn()
      setPush(next)
      if (next === 'on') { toast('Phone notifications are on for this device', 'success'); dismissNudge() }
      else if (next === 'denied') toast('Notifications are blocked for this site in the browser settings', 'error')
      else if (next === 'install-first') toast('Add Decoinks CRM to the Home Screen first, then turn them on there', 'error')
      else if (next === 'server-off') toast('The server is not ready for phone notifications yet', 'error')
    } catch (e) {
      toast(e?.message || 'Could not turn phone notifications on', 'error')
    } finally { setBusyPush(false) }
  }

  const total = unread + unreadChats
  const showNudge = !nudgeGone && isPhoneWidth() && (push === 'off' || push === 'install-first')

  return (
    <div className="nb-wrap">
      <button type="button" onClick={() => navigate('/notifications')}
        aria-label={total ? `${total} unread notifications — open Notifications` : 'Open Notifications'} title="Notifications"
        className={`nb-bell${total ? ' nb-has' : ''}`}>
        {total ? <BellRing size={20} /> : <Bell size={20} />}
        {total > 0 && <span className="nb-count">{total > 99 ? '99+' : total}</span>}
      </button>

      {showNudge && (
        <div className="push-nudge" role="status">
          <Bell size={16} />
          {push === 'install-first'
            ? <span>Add Decoinks CRM to your Home Screen (Share → Add to Home Screen) to get message alerts on this iPhone.</span>
            : <span>Get an alert on this phone the moment a customer messages.</span>}
          {push === 'off' && <button type="button" className="push-nudge-on" disabled={busyPush} onClick={pushOn}>Turn on</button>}
          <button type="button" className="push-nudge-x" onClick={dismissNudge} aria-label="Dismiss"><X size={15} /></button>
        </div>
      )}
    </div>
  )
}
