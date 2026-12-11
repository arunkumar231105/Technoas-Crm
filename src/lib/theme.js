// ── Light / dark theme ──────────────────────────────────────────────────────
//
// Teen haalatein, do nahi: 'light', 'dark', aur 'system'. System matlab wahi jo
// laptop/phone ki apni setting hai — agent shaam ko OS dark karta hai to CRM bhi
// khud badal jata hai, use yahan aakar kuch nahi karna padta.
//
// Class <html> par lagti hai (body par nahi) taaki page ka ground bhi badle —
// warna neeche ki khaali jagah safed reh jati hai.

const KEY = 'tcTheme'
const media = () => window.matchMedia?.('(prefers-color-scheme: dark)')

/** Jo agent ne chuna: 'light' | 'dark' | 'system'. */
export function getTheme() {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'light' || v === 'dark' ? v : 'system'
  } catch { return 'system' }
}

/** Abhi asal me kaunsa chal raha hai: 'light' | 'dark'. */
export function resolvedTheme(pref = getTheme()) {
  if (pref === 'light' || pref === 'dark') return pref
  return media()?.matches ? 'dark' : 'light'
}

function paint(pref) {
  const dark = resolvedTheme(pref) === 'dark'
  document.documentElement.classList.toggle('dark', dark)
  // Browser ko bhi batao: scrollbar, form controls aur address bar isi se rangte hain.
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
}

export function setTheme(pref) {
  try {
    if (pref === 'system') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, pref)
  } catch { /* private window: is session ke liye phir bhi chalega */ }
  paint(pref)
  window.dispatchEvent(new Event('tc:theme'))
}

/** App shuru hote hi ek baar. OS badle to 'system' wale apne aap badal jayein. */
export function initTheme() {
  paint(getTheme())
  const m = media()
  m?.addEventListener?.('change', () => { if (getTheme() === 'system') paint('system') })
  // Doosre tab me theme badli to yahan bhi lag jaye.
  window.addEventListener('storage', (e) => { if (e.key === KEY) paint(getTheme()) })
}
