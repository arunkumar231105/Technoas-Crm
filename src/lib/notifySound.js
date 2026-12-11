// ── Naye message ki awaaz ───────────────────────────────────────────────────
//
// Phone jaisi chhoti si "ding" jab kisi customer ka naya message aaye. Koi audio
// file nahi — browser khud do chhote sur bana deta hai, to na koi download, na
// koi file jo kabhi gum ho.
//
// Browser ka qanoon: page par pehla click hone se pehle koi awaaz nahi baj
// sakti. Agent CRM me click karta hi rehta hai, isliye pehle click par hi awaaz
// "khol" di jaati hai (unlockSound).

const KEY = 'tcMessageSound'
let ctx = null
let lastAt = 0

/** Awaaz chalu hai? Default: haan. */
export function isSoundOn() {
  try { return localStorage.getItem(KEY) !== 'off' } catch { return true }
}

export function setSoundOn(on) {
  try { localStorage.setItem(KEY, on ? 'on' : 'off') } catch { /* private window: is session ke liye chalega */ }
}

function audio() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext
    if (!AC) return null
    ctx = new AC()
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {})
  return ctx
}

/** Page par pehle click / key par awaaz khol do, taake baad me bina rukawat baje. */
export function unlockSound() {
  const go = () => audio()
  window.addEventListener('pointerdown', go, { once: true })
  window.addEventListener('keydown', go, { once: true })
}

/**
 * Do sur, upar ki taraf — "ding-dong". Ek saath paanch message aayein to bhi
 * sirf ek baar: 1.5 second ke andar dobara nahi bajti.
 */
export function playMessageTone({ force = false } = {}) {
  const now = Date.now()
  if (!force && now - lastAt < 1500) return
  lastAt = now
  const ac = audio()
  if (!ac) return
  const t0 = ac.currentTime
  const note = (freq, start, dur) => {
    const osc = ac.createOscillator()
    const g = ac.createGain()
    osc.type = 'sine'
    osc.frequency.value = freq
    // Narm shuruaat aur dheere khatam — jhatke wali "beep" kaan ko chubhti hai.
    g.gain.setValueAtTime(0.0001, t0 + start)
    g.gain.exponentialRampToValueAtTime(0.2, t0 + start + 0.015)
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + start + dur)
    osc.connect(g).connect(ac.destination)
    osc.start(t0 + start)
    osc.stop(t0 + start + dur + 0.02)
  }
  note(987.77, 0, 0.16)     // B5
  note(1318.51, 0.13, 0.28) // E6
}
