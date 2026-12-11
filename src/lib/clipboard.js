// Text ko clipboard par daalo — HTTP par bhi, aur kisi bhi panel ke andar se.
//
// navigator.clipboard sirf "secure" page (HTTPS ya localhost) par milta hai. CRM aksar
// http://31.97.110.197:8190 se khulta hai, jahan wo hota hi nahi — isliye har Copy button
// "Could not copy" deta tha.
//
// Purana tareeqa (chhupa textarea select karke execCommand('copy')) bhi Lead Details
// panel ke andar se fail hua: panel focus apne paas rakhta hai, textarea ka text select
// hi nahi hota, aur browser copy mana kar deta hai.
//
// Isliye teen koshishen, is tarteeb se:
//   1. copy event: execCommand('copy') chalao aur usi event me text khud clipboard par
//      likh do — kuch select ya focus karne ki zaroorat nahi. Sab se pakka.
//   2. textarea ko focus karke select + copy.
//   3. navigator.clipboard (sirf secure page par).
function viaCopyEvent(value) {
  let wrote = false
  const onCopy = (e) => {
    e.clipboardData.setData('text/plain', value)
    e.preventDefault()
    wrote = true
  }
  document.addEventListener('copy', onCopy, true)
  try { document.execCommand('copy') } catch { /* neeche agla tareeqa */ }
  document.removeEventListener('copy', onCopy, true)
  return wrote
}

function viaTextarea(value) {
  const ta = document.createElement('textarea')
  ta.value = value
  ta.style.position = 'fixed'
  ta.style.top = '0'
  ta.style.left = '0'
  ta.style.width = '1px'
  ta.style.height = '1px'
  ta.style.opacity = '0'
  document.body.appendChild(ta)
  const active = document.activeElement
  let ok = false
  try {
    ta.focus({ preventScroll: true })
    ta.select()
    ta.setSelectionRange(0, value.length)
    ok = document.execCommand('copy')
  } catch { ok = false }
  ta.remove()
  if (active && typeof active.focus === 'function') { try { active.focus({ preventScroll: true }) } catch { /* ignore */ } }
  return ok
}

export async function copyText(text) {
  const value = String(text ?? '')
  // Pehle dono purane-par-pakke tareeqe — ye button ke click ke saath hi (bina await) chalte hain.
  if (viaCopyEvent(value)) return true
  if (viaTextarea(value)) return true
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(value)
    return true
  }
  throw new Error('copy failed')
}
