/* Sirf padhta hai: 200 chat kholne par server ka kaam kitna bhaari hai.
 *
 * Browser ka connection-limit yahan se nahi naapa ja sakta, magar ye bata deta
 * hai ke server ki taraf koi cheez dheemi to nahi — aur inbox ki list, jo har
 * 5 second chalti hai, kitni bhaari hai.
 */
import { getAll } from './db.js'

const t = () => Number(process.hrtime.bigint() / 1000000n)

// ── 1. Inbox ki list: ye har 5 second chalti hai, har agent ke liye ────────
const convs = getAll('conversations')
// Endpoint poora object nahi bhejta — ye fields chhaant kar bhejta hai.
const LIST = ['id','name','company','phone','channel','channel_bg','avatar','avatar_bg','avatar_url','initials',
  'list_preview','list_time','last_ts','last_dir','last_out_ts','last_in_ts','first_ts','unread','tags',
  'status','status_bg','status_icon','assigned_to','bookmarked','created_at','meta_recipient_id','customer_id','lead_id','stage','ad_referral','ad_referral_dismissed']
const toLight = (c) => { const o = {}; for (const f of LIST) if (c[f] !== undefined) o[f] = c[f]; return o }
let a = t()
const listPayload = JSON.stringify(convs.slice(0, 6000).map(toLight))
const listMs = t() - a
const fullSize = JSON.stringify(convs.slice(0, 6000)).length
console.log(`               (bina chhaante hote to ${(fullSize / 1048576).toFixed(2)} MB hota)`)
console.log(`inbox list   : ${convs.length} chats, ${(listPayload.length / 1048576).toFixed(2)} MB, banane me ${listMs} ms`)
console.log(`               (ye har 5 second chalti hai — har agent ke liye alag)`)

// ── 2. 200 chat kholna: har baar sab se naye 40 messages ──────────────────
const all = getAll('messages')
a = t()
const byConv = new Map()
for (const m of all) {
  const k = m.conversation_id
  if (!byConv.has(k)) byConv.set(k, [])
  byConv.get(k).push(m)
}
console.log(`\nmessages index: ${all.length} messages, ${byConv.size} chats me baante ${t() - a} ms\n`)

const picks = convs.slice(0, 200)
const times = []
let bytes = 0
for (const c of picks) {
  const s = t()
  // Wahi kaam jo endpoint karta hai: is chat ke messages, waqt se tarteeb, aakhri 40.
  const rows = all
    .filter((m) => m.conversation_id === c.id)
    .sort((x, y) => (Number(x.ts) || 0) - (Number(y.ts) || 0))
    .slice(-40)
  bytes += JSON.stringify(rows).length
  times.push(t() - s)
}
times.sort((x, y) => x - y)
const sum = times.reduce((n, x) => n + x, 0)
console.log(`200 chat khole:`)
console.log(`   kul waqt   : ${sum} ms`)
console.log(`   har ek     : ${(sum / times.length).toFixed(1)} ms average`)
console.log(`   sab se tez : ${times[0]} ms`)
console.log(`   beech wala : ${times[Math.floor(times.length / 2)]} ms`)
console.log(`   sab se sust: ${times[times.length - 1]} ms`)
console.log(`   data       : ${(bytes / 1048576).toFixed(2)} MB kul (${Math.round(bytes / times.length / 1024)} KB per chat)`)
process.exit(0)
