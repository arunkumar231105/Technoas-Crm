// "Naya look" — ek switch jis se saari nayi UI tabdeeliyan ek saath chalu/band hoti hain.
//
// Usability audit ke 31 masle theek kiye gaye hain: rangon aur button ki shakl ek jaisi,
// sidebar me groups, search upar, chhote buttons bade, waghera. Har aisi tabdeeli
// `html[data-ui="v2"]` ke peeche hai (CSS) ya `useUiV2()` ke peeche (markup), taake
// pasand na aane par ek click me sab purana wapas aa jaye — kuch dobara deploy kiye baghair.
//
// Yaad har browser me alag rehti hai (localStorage), yani har banda apne liye chun sakta hai.

import { useEffect, useState } from 'react'

const KEY = 'tcUiV2'

/** Naya look chalu hai? (default: haan) */
export const uiV2 = () => {
  try { return localStorage.getItem(KEY) !== '0' } catch { return true }
}

function apply() {
  document.documentElement.dataset.ui = uiV2() ? 'v2' : 'classic'
}

export function setUiV2(on) {
  try { localStorage.setItem(KEY, on ? '1' : '0') } catch { /* private window */ }
  apply()
  window.dispatchEvent(new Event('tc:ui'))
}

/** main.jsx se, React render hone se pehle — warna ek pal purana look jhalakta hai. */
export function initUi() { apply() }

/** Markup ke liye: switch badalte hi component dobara render ho jaye. */
export function useUiV2() {
  const [on, setOn] = useState(uiV2)
  useEffect(() => {
    const sync = () => setOn(uiV2())
    window.addEventListener('tc:ui', sync)
    return () => window.removeEventListener('tc:ui', sync)
  }, [])
  return on
}
