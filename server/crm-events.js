// ============================================================
// CRM → Task Management event bridge.
//
// Design Studio ke task CRM hi banata hai: `decoinks-events.js` naye artwork
// dekh kar ARTWORK_CREATED fire karta hai, aur Task Management ka automation
// engine template se task bana deta hai. CRM ke apne kaam ke liye ye raasta
// khali para tha — 8 me se ek bhi template Lead ka nahi tha, aur CRM koi event
// fire hi nahi karta tha. Isi liye Tasks safa sirf doosron ka kaam dikhata hai.
//
// Ye file wahi kami poori karti hai, usi tareeqe se.
//
// NAAP KAR TAY KI GAYI BAATEIN (andaza nahi):
//
//  • Engine khud dedupe karta hai: wahi event dobara aane par "open task
//    already exists" keh kar chhor deta hai. Is liye yahan apna hisaab rakhne
//    ki zarurat nahi — har tick par be-dhrak fire kiya ja sakta hai.
//
//  • Event sirf teen cheezein le ja sakta hai: event, entityType, entityId.
//    title/description/priority sab TEMPLATE se aate hain; maine bheje hue
//    title aur metadata gir gaye. Is liye customer ka naam task par nahi likha
//    ja sakta — wo CRM apni taraf se jorta hai (dekho /api/tm/tasks).
//
//  • entityId me conversation ki poori id jati hai, "LD-123456" nahi. Purana
//    tareeqa aakhri 6 ainde leta tha aur 4,000 chat me 11 jagah DO alag
//    customer ka ek hi number ban raha tha — task ghalat chat par le jata.
//
//  • Purana dher: is waqt 400 chat aisi hain jahan customer jawab ka muntazir
//    hai (346 ek mahine se zyada purani). Sab par task banate to list usi din
//    be-kaar ho jati — upar se 184 pehle hi overdue hain. Is liye artwork wale
//    pul jaisi hi ehtiyat: sirf wo chat jin par customer ka paigham SWITCH ON
//    HONE KE BAAD aaya ho.
// ============================================================
import { getAll, getSetting, setSetting } from './db.js'
import { tmFireEvent, tmConfigured } from './taskmgmt.js'

const KEY = 'crm_task_events'
const DEFAULTS = {
  on: false,              // malik khud chalu kare — ye asli logon ki list me kaam daalta hai
  unansweredHours: 4,     // customer ne likha, hum ne kabhi jawab nahi diya
  waitingHours: 24,       // customer aakhri bola aur itni der ho gayi
}

export const crmEventSettings = () => ({ ...DEFAULTS, ...(getSetting(KEY) || {}) })
export const setCrmEventSettings = (next) => {
  const cur = crmEventSettings()
  const on = next.on === true
  const clean = {
    on,
    unansweredHours: Math.min(168, Math.max(1, Number(next.unansweredHours) || cur.unansweredHours)),
    waitingHours: Math.min(720, Math.max(1, Number(next.waitingHours) || cur.waitingHours)),
  }
  // Band se chalu hote waqt lakeer aaj par — purana dher andar na aa jaye.
  if (on && !cur.on) clean.since = new Date().toISOString()
  else if (cur.since) clean.since = cur.since
  setSetting(KEY, clean)
  return clean
}

const n = (v) => Number(v) || 0
const isSkipped = (c) => Array.isArray(c.tags) && (c.tags.includes('converted') || c.tags.includes('cold-lead'))

/**
 * Abhi kaun si chat qaide par poori utarti hai.
 *
 * `dry` par kuch fire nahi hota — sirf fehrist milti hai, taake chalu karne se
 * pehle dekha ja sake ke kitna kaam banega.
 */
export function crmDueLeads({ since, unansweredHours, waitingHours }) {
  const now = Date.now()
  const floor = since ? Date.parse(since) : 0
  const out = { unanswered: [], waiting: [] }
  for (const c of getAll('conversations')) {
    if (isSkipped(c)) continue
    const inTs = n(c.last_in_ts)
    const outTs = n(c.last_out_ts)
    if (!inTs || inTs < floor) continue          // switch on hone se pehle ka — chhoro
    if (inTs <= outTs) continue                   // hum ne baad me jawab de diya
    const hours = (now - inTs) / 36e5
    const row = { id: String(c.id), name: c.name || 'Unknown', channel: c.channel || '', hours: Math.round(hours) }
    if (!outTs) { if (hours >= unansweredHours) out.unanswered.push(row) }
    else if (hours >= waitingHours) out.waiting.push(row)
  }
  return out
}

async function tick() {
  const s = crmEventSettings()
  if (!s.on || !tmConfigured()) return
  const due = crmDueLeads(s)
  let fired = 0
  for (const [event, rows] of [['CRM_LEAD_UNANSWERED', due.unanswered], ['CRM_CUSTOMER_WAITING', due.waiting]]) {
    for (const r of rows) {
      // Engine dobara banne se khud rokta hai, is liye seedha fire.
      try { await tmFireEvent(event, 'Lead', r.id); fired++ }
      catch (e) { console.warn('[crm tasks] fireEvent failed, will retry next tick:', e.message); return }
    }
  }
  if (fired) console.log(`[crm tasks] fired ${fired} lead event(s)`)
}

export function startCrmEventBridge() {
  setTimeout(() => tick().catch((e) => console.warn('[crm tasks]', e.message)), 30000)
  setInterval(() => tick().catch((e) => console.warn('[crm tasks]', e.message)), 5 * 60 * 1000)
  const s = crmEventSettings()
  console.log(`🗂️  CRM → Task Management bridge ready (${s.on ? 'ON' : 'off — turn on in Settings'})`)
}
