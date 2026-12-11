// Phone par screen ka woh hissa jo ASAL me dikh raha hai — keyboard ke saath.
//
// CRM ke pages `h-screen` (100vh) par bane hain. Phone par 100vh address-bar ke
// neeche tak jaata hai aur keyboard khulne par nahi ghat-ta.
//
// Android Chrome (index.html ka interactive-widget=resizes-content) keyboard par
// poora page chhota kar deta hai. iPhone Safari aisa NAHI karta: page poori
// oonchai ka rehta hai, aur Safari likhne ke dibbe tak pahunchne ke liye dikhne
// wali khidki (visualViewport) ko neeche khiska deta hai. Pehle yahan app ko
// chhota to kiya jata tha lekin upar hi rakha jata tha, aur window.scrollTo(0,0)
// se Safari ko wapas kheencha jata tha — Safari phir neeche le jata. Nateeja:
// app khidki se upar, neeche khaali kaala hissa, messages gayab, screen uchhalti.
//
// Ab koi kheenchatani nahi. Dikhne wali khidki jahan bhi ho, app wahin hai:
//   --app-h   = dikhne wali oonchai (keyboard ke upar)
//   --vv-top  = khidki page me kitni neeche khiski hai (iPhone par keyboard ke waqt)
// index.css phone par app shell, upar ka header, drawer aur full-screen dialog ko
// inhi par `position: fixed` rakhti hai. Keyboard khula ho to <html data-kb="open">,
// taake chat me upar ki pattiyan hat kar likhne-padhne ki jagah de sakein.
//
// Desktop par kuch nahi badalta: wahan CSS in variables ko use hi nahi karti.

const PHONE = '(max-width: 1023px)'

export function initViewport() {
  if (typeof window === 'undefined') return
  const root = document.documentElement
  const vv = window.visualViewport
  let fullHeight = window.innerHeight
  let fullWidth = window.innerWidth
  let frame = 0

  const apply = () => {
    frame = 0
    // User ne do ungliyon se zoom kiya hai: us waqt khidki ka naap zoom ka hai, screen
    // ka nahi. App ko us par chhota karna tasveer/matn ko bhi chhota kar deta — wahi
    // purana naap rehne do, zoom wapas aate hi sab theek.
    if (vv && vv.scale > 1.01) return
    const height = Math.round(vv ? vv.height : window.innerHeight)
    // Window abhi bichhi na ho (login ke redirect, background me khuli, ya
    // minimize se lauti) to browser oonchai 0 ya bilkul choti batata hai. Woh
    // `--app-h` me gayi to poora app 0 oonchai ka — safed screen, jo sirf
    // minimize/restore par theek hoti thi (150% scaling wale laptop bhi isi
    // phone layout par hote hain). Aisi naap mat rakho: poori screen do, agle
    // resize/focus/wapsi par sahi naap lag jayegi. 100 tak: phone tircha ho aur
    // keyboard khula ho to asal jagah ~150px bhi hoti hai.
    if (!(height >= 100)) {
      root.style.setProperty('--app-h', FULL_SCREEN)
      root.style.setProperty('--vv-top', '0px')
      delete root.dataset.kb
      return
    }
    const top = Math.max(0, Math.round(vv ? vv.offsetTop : 0))
    // Keyboard ke bina ki sab se badi oonchai yaad rakho. Sirf choudai badalne (phone
    // ghumane) par nayi — ek pal focus hatne par nahi, warna keyboard wali chhoti
    // oonchai hi "poori" samajh li jati aur keyboard kabhi pehchana na jata.
    // Keyboard khule hote choudai ka hilna (browser ka beech ka naap) poori oonchai na mitaye.
    if (window.innerWidth !== fullWidth) { fullWidth = window.innerWidth; if (!isTyping()) fullHeight = height }
    fullHeight = Math.max(fullHeight, height, isTyping() ? 0 : window.innerHeight)
    root.style.setProperty('--app-h', `${height}px`)
    root.style.setProperty('--vv-top', `${top}px`)
    const keyboard = window.matchMedia(PHONE).matches && isTyping() && height < fullHeight * 0.8
    if (keyboard) root.dataset.kb = 'open'
    else delete root.dataset.kb
  }
  const schedule = () => { if (!frame) frame = requestAnimationFrame(apply) }

  if (vv) {
    vv.addEventListener('resize', schedule)
    vv.addEventListener('scroll', schedule)
  }
  window.addEventListener('resize', schedule)
  window.addEventListener('scroll', schedule, { passive: true })
  window.addEventListener('orientationchange', () => { fullWidth = -1; schedule() })
  // iPhone keyboard ~300ms me upar aata hai aur har iOS version har qadam par resize
  // event nahi deta — keyboard ke ruk jane tak do teen baar naap lo.
  document.addEventListener('focusin', () => { schedule(); setTimeout(schedule, 120); setTimeout(schedule, 350); setTimeout(schedule, 700) })
  // Keyboard band hone ke baad Safari khidki ko aahista wapas laata hai; aakhri naap
  // us ke ruk jane par lo, warna app beech ki kisi oonchai par atki reh jati.
  document.addEventListener('focusout', () => { setTimeout(schedule, 60); setTimeout(schedule, 400) })
  // Tab/window wapas samne aaye (minimize se, doosre tab se, phone ka app
  // switcher) to dobara naapo — pehle yahi kaam sirf minimize/restore karta tha.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) schedule() })
  window.addEventListener('pageshow', schedule)    // back/forward cache se lauta page
  window.addEventListener('load', schedule)        // fonts/CSS ke baad asal layout
  apply()
  // Shuru ki naap kabhi layout se pehle ho jati hai; ek dafa thoda ruk kar bhi.
  setTimeout(schedule, 300)
}

// Naap na mile to poori screen. 100dvh purane browsers nahi samajhte — wahan
// var() "invalid" ho kar oonchai khatam kar deta, isliye un par 100vh.
const FULL_SCREEN = typeof CSS !== 'undefined' && CSS.supports?.('height', '100dvh') ? '100dvh' : '100vh'

function isTyping() {
  const el = document.activeElement
  if (!el) return false
  if (el.isContentEditable) return true
  const tag = el.tagName
  if (tag === 'TEXTAREA') return true
  if (tag !== 'INPUT') return false
  return !['checkbox', 'radio', 'button', 'submit', 'file', 'range', 'color'].includes(el.type)
}
