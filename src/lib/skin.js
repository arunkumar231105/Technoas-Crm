// ── CRM ka rang: default (indigo) ya Techno Cas ka laal ─────────────────────
//
// Dark/light ki tarah yeh bhi har browser ki apni pasand hai: ek agent laal rakhe
// aur doosra default, dono theek. Class <html> par lagti hai; rang khud src/index.css
// me variables se aate hain, is liye yahan sirf ek switch hai.

const KEY = 'tcSkin'

/** 'default' | 'brand' */
export function getSkin() {
  try { return localStorage.getItem(KEY) === 'brand' ? 'brand' : 'default' } catch { return 'default' }
}

function paint(skin) {
  document.documentElement.classList.toggle('skin-brand', skin === 'brand')
}

export function setSkin(skin) {
  try {
    if (skin === 'brand') localStorage.setItem(KEY, 'brand')
    else localStorage.removeItem(KEY)
  } catch { /* private window: is session ke liye phir bhi chalega */ }
  paint(skin)
  window.dispatchEvent(new Event('tc:skin'))
}

export function initSkin() {
  paint(getSkin())
  // Doosre tab me badla to yahan bhi lag jaye.
  window.addEventListener('storage', (e) => { if (e.key === KEY) paint(getSkin()) })
}
