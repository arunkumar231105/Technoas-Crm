// Phone / computer par naye message ki khabar — Web Push (server/webpush.js).
// PrintShop wala hi tareeqa: service worker (public/sw.js) khabar dikhata hai, ye
// file ijazat maangti hai aur browser ka "pata" server ko deti hai.
//
// iPhone/iPad par push SIRF Home Screen par lagi app me chalta hai (iOS 16.4+);
// Safari ke tab me jawab hamesha "pehle Home Screen par lagao".
import { api, getToken } from './api.js'

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true

function keyBytes(base64) {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4)
  const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from([...raw].map((ch) => ch.charCodeAt(0)))
}
function sameKey(a, b) {
  if (!a) return false
  const x = new Uint8Array(a)
  return x.length === b.length && x.every((v, i) => v === b[i])
}
async function registration() {
  if (!('serviceWorker' in navigator)) return null
  return (await navigator.serviceWorker.getRegistration()) ?? null
}

/** Service worker lagao (app khulte hi). Push na bhi ho to koi nuqsan nahi. */
export function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}) })
}

/** 'unsupported' | 'install-first' | 'denied' | 'off' | 'on' | 'server-off' */
export async function pushState() {
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
  if (!supported) return isIos() && !standalone() ? 'install-first' : 'unsupported'
  if (Notification.permission === 'denied') return 'denied'
  const reg = await registration()
  if (!reg) return 'unsupported'
  const sub = await reg.pushManager.getSubscription()
  return sub && Notification.permission === 'granted' ? 'on' : 'off'
}

export async function turnPushOn() {
  const state = await pushState()
  if (state === 'unsupported' || state === 'install-first' || state === 'denied') return state
  // Ijazat button ke click se hi — iPhone isi par deta hai.
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off'
  const info = await api.get('/api/push/key')
  if (!info?.enabled || !info.key) return 'server-off'
  const reg = await navigator.serviceWorker.ready
  const key = keyBytes(info.key)
  let sub = await reg.pushManager.getSubscription()
  if (sub && !sameKey(sub.options?.applicationServerKey ?? null, key)) { await sub.unsubscribe().catch(() => {}); sub = null }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
  await api.post('/api/push/subscribe', { subscription: sub.toJSON() })
  return 'on'
}

export async function turnPushOff() {
  const reg = await registration()
  const sub = reg ? await reg.pushManager.getSubscription() : null
  if (sub) {
    await api.post('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {})
    await sub.unsubscribe().catch(() => {})
  }
  return 'off'
}

export const sendTestPush = () => api.post('/api/push/test', {})

/** Browser kabhi naya pata de deta hai — app khulne par server ko phir bata do. */
export async function refreshPushSubscription() {
  try {
    if (!getToken() || !('Notification' in window) || Notification.permission !== 'granted') return
    const reg = await registration()
    const sub = reg ? await reg.pushManager.getSubscription() : null
    if (sub) await api.post('/api/push/subscribe', { subscription: sub.toJSON() })
  } catch { /* offline / logged out */ }
}

/** App ke icon par ginti (Home Screen app, iOS 16.4+ / Chrome). */
export function setAppBadge(n) {
  try {
    if (!('setAppBadge' in navigator)) return
    if (n > 0) navigator.setAppBadge(n).catch(() => {})
    else navigator.clearAppBadge?.().catch(() => {})
  } catch { /* unsupported */ }
}
