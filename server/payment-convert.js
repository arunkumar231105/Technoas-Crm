// ============================================================
// Payment aa gayi → chat 'converted', aur CRM 360 me chali jaye.
//
// Ye qaida pehle se amal me hai, bas haath se chalta hai. Naap kar dekha:
// PrintShop ki payment 116 chat par hai, aur un me se 115 pehle se
// 'converted' theen. Sirf EK reh gayi thi (Bar Nel — $115 August, $37
// October, dono Completed). To ye koi naya qaida nahi thop raha; jo agent
// khud kar rahe hain usi ko bharosemand bana raha hai.
//
// NAAP KAR TAY KI GAYI BAATEIN (andaza nahi):
//
//  • Chat tak do raaste jate hain, aur dono zaruri hain: lead par likha hua
//    printshop_customer_id (186 payments), aur chat ka fb:/ig: PSID jo
//    PrintShop ke customer par mehfooz hai (9 payments). 225 payments me se
//    195 chat tak pahunchti hain. Baaki 30 aise customers ki hain jinki CRM
//    me chat hi nahi (walk-in / web) — un ke liye yahan kuch nahi hai.
//
//  • 5 payments do-do chat par baithti hain, aur ye ghalti nahi: Thomas
//    Garcia ki FB aur IG dono chat hain, Rick Cantu ki do FB chat. Dono
//    raaste shanakht wale hain (PSID ek hi shakhs ka hota hai), aur agents
//    ne bhi in sab chat ko converted kiya hua hai. Is liye jo bhi chat
//    nikle, sab par tag lagta hai — kisi ek ko chun kar baaki chhorne se
//    chup-chaap ek chat reh jati.
//
//  • status teen shaklon me likha hai: Completed (191), completed (35),
//    Received (4). Is liye lower() se parha jata hai. Koi ANJAAN status
//    aaye to us par kuch nahi hota, magar log me ginti aati hai — warna
//    kal 'Refunded' aaya aur chup-chaap converted ho gaya, ya naya
//    'Paid' aaya aur chup-chaap reh gaya, dono pata hi nahi chalte.
//
//  • Raqam 0 ya us se kam wali koi payment nahi hai (sab se kam $9), magar
//    shart phir bhi likhi hai — refund ulti raqam se darj hone lage to
//    chat converted na ho jaye.
//
//  • Watermark JAAN KAR nahi rakha. Poori fehrist 228 rows ki hai aur kaam
//    idempotent hai (pehle se laga tag dobara nahi lagta), to har baar
//    poora dekhna sasta hai. Watermark rakhte to wo payment reh jati jo
//    BAAD me kisi customer se jori gayi — aur bank se khud darj hui atki
//    hui raqmein theek isi tarah judti hain.
//
//  • Agent ne khud tag utaar diya to ye dobara nahi lagata. Jis chat par
//    is ne tag lagaya, us par `auto_converted_at` ka nishan chhor deta hai.
//    Nishan maujood magar tag ghayab = insaan ne hataya hai, aur faisla us
//    ka hai — machine us se nahi larti.
//
//  • Cold Lead chat par bhi tag lagta hai: paisa aaya to converted sach
//    hai. Cold ka parda is se nahi uthta, wo filter alag aur upar hai.
// ============================================================
import { getAll, update, getSetting, setSetting, query as dbQuery } from './db.js'

const KEY = 'payment_convert'
const TAG = 'converted'
const MAX_LOG = 40
const OK_STATUS = new Set(['completed', 'received', 'paid'])

export const paymentConvertSettings = () => ({ on: true, log: [], ...(getSetting(KEY) || {}) })
export const setPaymentConvertSettings = (next) => {
  const cur = paymentConvertSettings()
  const clean = { ...cur, on: next.on === true }
  setSetting(KEY, clean)
  return clean
}

// Ek hi sawaal: kis chat par PrintShop ki payment aayi hai.
// Dono raaste ek saath, taake JS me do query jor kar milane ki zarurat na ho.
const SQL = `
  SELECT p.payment_number, p.amount, p.paid_at, p.status,
         COALESCE(cp.legacy_id, cs.legacy_id)           AS chat_legacy,
         COALESCE(cp.conversation_id, cs.conversation_id) AS chat_uuid
    FROM public.payments p
    LEFT JOIN app.leads l
           ON l.extra->>'printshop_customer_id' = p.customer_id::text
    LEFT JOIN app.conversations cp
           ON cp.conversation_id = l.conversation_id OR cp.legacy_id = l.legacy_id
    LEFT JOIN public.customers pc ON pc.id = p.customer_id
    LEFT JOIN app.conversations cs
           ON cs.legacy_id = 'fb:' || NULLIF(pc.facebook_id, '')
           OR cs.legacy_id = 'ig:' || NULLIF(pc.instagram_id, '')
   WHERE p.customer_id IS NOT NULL
     AND p.is_internal IS NOT TRUE
     AND p.merged_into_id IS NULL
     AND p.amount > 0`

/**
 * Abhi kaun si chat converted honi chahiye.
 *
 * `dry` par kuch likha nahi jata — sirf fehrist milti hai, taake chalu
 * karne se pehle dekha ja sake ke kitni chat hilengi.
 */
export async function duePayments() {
  const rows = (await dbQuery(SQL)).rows
  // Chat ki har shanakht se store ki row — store me id legacy_id hi hoti hai,
  // magar uuid se bhi mil jaye to behtar.
  const byId = new Map()
  for (const c of getAll('conversations')) {
    byId.set(String(c.id), c)
    const u = c.conversation_uuid || c.conversation_id
    if (u) byId.set(String(u), c)
  }
  const due = new Map()          // chat id -> { conv, payment }
  let noChat = 0, badStatus = new Map(), already = 0, humanRemoved = 0
  for (const r of rows) {
    const key = r.chat_legacy || r.chat_uuid
    if (!key) { noChat++; continue }
    const st = String(r.status || '').trim().toLowerCase()
    if (!OK_STATUS.has(st)) { badStatus.set(st || '(khali)', (badStatus.get(st || '(khali)') || 0) + 1); continue }
    const conv = byId.get(String(key))
    if (!conv) { noChat++; continue }
    const tags = Array.isArray(conv.tags) ? conv.tags : []
    if (tags.includes(TAG)) { already++; continue }
    if (conv.auto_converted_at) { humanRemoved++; continue }   // insaan ne utara — chhoro
    // Ek chat par kai payments ho sakti hain; pehli hi kaafi hai, magar
    // sab se nayi likhna behtar — log me wahi dikhti hai jis par tag laga.
    const had = due.get(String(conv.id))
    if (!had || Date.parse(r.paid_at || 0) > Date.parse(had.payment.paid_at || 0)) {
      due.set(String(conv.id), { conv, payment: r })
    }
  }
  return {
    due: [...due.values()],
    skipped: { noChat, already, humanRemoved, unknownStatus: Object.fromEntries(badStatus) },
  }
}

async function tick() {
  const s = paymentConvertSettings()
  if (!s.on) return
  let found
  try { found = await duePayments() }
  catch (e) { console.warn('[payment→converted] dekha nahi ja saka:', e.message); return }

  const unknown = Object.entries(found.skipped.unknownStatus)
  if (unknown.length) {
    console.warn('[payment→converted] anjaan status, kuch nahi kiya: ' +
      unknown.map(([k, v]) => `${k} × ${v}`).join(', '))
  }
  if (!found.due.length) return

  const done = []
  for (const { conv, payment } of found.due) {
    const tags = Array.isArray(conv.tags) ? conv.tags : []
    const row = update('conversations', conv.id, {
      tags: [...tags, TAG],
      auto_converted_at: new Date().toISOString(),   // nishan: ye tag is ne lagaya tha
    })
    if (!row) continue
    done.push({
      at: new Date().toISOString(),
      chat: String(conv.id),
      name: conv.name || '',
      payment: payment.payment_number,
      amount: Number(payment.amount),
    })
    console.log(`[payment→converted] ${conv.name || conv.id} — ${payment.payment_number} $${payment.amount} → CRM 360`)
  }
  if (done.length) {
    setSetting(KEY, { ...s, log: [...done, ...(s.log || [])].slice(0, MAX_LOG) })
  }
}

export function startPaymentConvert() {
  setTimeout(() => tick().catch((e) => console.warn('[payment→converted]', e.message)), 30000)
  setInterval(() => tick().catch((e) => console.warn('[payment→converted]', e.message)), 5 * 60 * 1000)
  const s = paymentConvertSettings()
  console.log(`💰 Payment → Converted (CRM 360) ${s.on ? 'ON' : 'off — Settings se chalu hota hai'}`)
}
