// ── Naye message ki khabar ───────────────────────────────────────────────────
//
// Abhi tak sirf ek "ding" bajti thi. Wo tab hi kaam ki hai jab agent CRM ke
// saamne baitha ho; doosre tab par ya doosri app me usay kuch pata nahi chalta
// tha — aur ghanti wala button sirf tasveer tha, us par likha "6" code me jama
// hua tha, kisi ginti se juda nahi.
//
// Teen cheezein yahan hain, teenon alag haalat ke liye:
//
//   1. Tab ka naam  — "(3) Decoinks CRM". Kahin ijazat nahi chahiye, har jagah
//      chalta hai, aur phone ke browser me bhi nazar aata hai.
//   2. Browser ki notification — computer par, jab CRM ka tab peeche ho. Ek baar
//      ijazat leni parti hai; ijazat browser se maangi jati hai, hum sirf
//      poochte hain.
//   3. Favicon par nishan — tab ki list me laal bindi, taake naam katne par bhi
//      pata chale.
//
// Phone par jab browser hi band ho to ye teenon khamosh hain — us ke liye app
// ko Home Screen par lagana aur web-push chahiye, jo alag kaam hai.

const KEY = 'tcDesktopNotify'
let baseTitle = document.title || 'Decoinks CRM'
let lastTag = new Map()        // chat -> aakhri khabar ka waqt (bar bar na bajay)
let faviconEl = null
let faviconSrc = null

/** Agent ne browser notification chalu rakhi hain? Default: nahi (ijazat maangna parti hai). */
export function isNotifyOn() {
  try { return localStorage.getItem(KEY) === 'on' } catch { return false }
}

export function notifySupported() {
  return typeof window !== 'undefined' && 'Notification' in window
}

/** Ijazat maango aur yaad rakho. Button ke click se hi bulana — browser isi par deta hai. */
export async function enableNotify() {
  if (!notifySupported()) return 'unsupported'
  let perm = Notification.permission
  if (perm === 'default') {
    try { perm = await Notification.requestPermission() } catch { perm = 'denied' }
  }
  try { localStorage.setItem(KEY, perm === 'granted' ? 'on' : 'off') } catch { /* private window */ }
  return perm
}

export function disableNotify() {
  try { localStorage.setItem(KEY, 'off') } catch { /* private window */ }
}

/**
 * Tab ke naam par ginti. Sifar par naam wapas apna.
 * Browser tab ki patti chhoti hoti hai, is liye ginti sab se aage.
 */
export function setTitleCount(n) {
  const t = n > 0 ? `(${n}) ${baseTitle}` : baseTitle
  if (document.title !== t) document.title = t
  paintFavicon(n)
}

/** Shuru me asli naam yaad kar lo (ginti lagne se pehle). */
export function rememberTitle(t) {
  baseTitle = t || document.title || 'Decoinks CRM'
}

// Favicon par laal bindi — tab ka naam kat jaye to bhi nazar aaye.
function paintFavicon(n) {
  try {
    if (!faviconEl) {
      faviconEl = document.querySelector('link[rel~="icon"]')
      if (!faviconEl) return
      faviconSrc = faviconEl.getAttribute('href')
    }
    if (!n) { if (faviconSrc) faviconEl.setAttribute('href', faviconSrc); return }
    const img = new Image()
    img.onload = () => {
      const c = document.createElement('canvas')
      c.width = 32; c.height = 32
      const g = c.getContext('2d')
      g.drawImage(img, 0, 0, 32, 32)
      g.beginPath(); g.arc(23, 9, 9, 0, Math.PI * 2)
      g.fillStyle = '#e11d48'; g.fill()
      g.fillStyle = '#fff'; g.font = 'bold 13px system-ui, sans-serif'
      g.textAlign = 'center'; g.textBaseline = 'middle'
      g.fillText(n > 9 ? '9+' : String(n), 23, 10)
      faviconEl.setAttribute('href', c.toDataURL('image/png'))
    }
    img.src = faviconSrc
  } catch { /* favicon na bane to koi harj nahi */ }
}

/**
 * Ek khabar dikhao. Sirf tab jab CRM saamne na ho — jo cheez agent ki aankh ke
 * saamne hai us ki khabar dena us ka waqt zaya karna hai.
 *
 * `tag` ek hi chat ke liye ek hi khabar rakhta hai: das message aane par das
 * khabrein nahi, ek hi badalti rehti hai.
 */
export function showNotice({ tag, title, body, onClick }) {
  if (!isNotifyOn() || !notifySupported() || Notification.permission !== 'granted') return
  if (!document.hidden) return
  const now = Date.now()
  if (now - (lastTag.get(tag) || 0) < 4000) return     // ek hi chat par bar bar nahi
  lastTag.set(tag, now)
  try {
    const n = new Notification(title, { body, tag, icon: '/decoinks-logo.png', badge: '/decoinks-logo.png' })
    n.onclick = () => { try { window.focus() } catch { /* ignore */ } onClick?.(); n.close() }
  } catch { /* browser ne mana kar diya */ }
}
