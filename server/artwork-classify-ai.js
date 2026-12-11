// ============================================================
// Customer ki bheji hui file kis khaane ki hai — dekh kar batane wala.
//
// Purana classifier (`artwork-classify.js`) sirf pixel ginta hai: kitne rang,
// pas-manzar kitna flat, tasveer kitni lambi. Ye sawaal us tarah hal nahi hota,
// kyunki sawaal MATLAB ka hai, shakal ka nahi — "ye design chhapne ke liye hai"
// aur "ye us design ki pehni hui tasveer hai" dono me rang utne hi ho sakte
// hain. Naap kar dekha: agent ne jo 232 tasveerein phenki theen, un me se 121
// ko purana classifier "SRC" keh raha tha, aur 116 poore yaqeen ke saath.
//
// Is liye ab tasveer ko dekha jata hai. Shartein hawa me nahi banayin — agent
// ki pehle se chhanti hui tasveerein khol kar dekhi gayin, aur jo tarteeb us
// me nazar aayi wahi yahan likhi hai.
//
// Kharcha: gpt-4o-mini, "low" detail (tasveer 512px par aati hai) — ek tasveer
// ka hisaab ek paise se bhi kam. Poora rukha hua dher chand cent me nipat jata
// hai. Tasveerein pehle bhi OpenAI jati hain (AI Prompting ka vision), to ye
// koi naya raasta nahi khol raha.
// ============================================================
import sharp from 'sharp'
import { aiConfigured, chatMessages } from './ai.js'

export const BUCKETS = ['SRC', 'REF', 'DOCS', 'TRASH']

// Shartein agent ki apni chhanti se nikali hain — isi dukaan ka urf, kitab ka
// nahi. Khaas kar TRASH: wo "kharab tasveer" nahi, wo "is se kaam nahi banta"
// hai, aur us me sab se bari qism khud Decoinks ka apna mockup hai jo customer
// laut kar bhej deta hai.
const SYSTEM = `You sort files that customers send to a custom-apparel print shop (DTF transfers, printed tees).
Put each image in exactly one bucket.

SRC — the artwork itself, ready or nearly ready to print.
  A flat graphic, logo, lettering, crest or illustration on a plain white, plain black or transparent background.
  No garment, no person, no room around it. This is the thing the shop will print.

REF — a photo the customer is pointing at, not a file to print from.
  Someone wearing a shirt; a photo of a garment on a table or hanger; a photo of an already-printed item;
  a product photo of a blank garment; a screen photographed with a phone.
  Anything with real-world lighting, depth, a background, or a human in it.

DOCS — words and numbers, not a design.
  Handwritten notes, a size or name list, an invoice or receipt, a payment confirmation screenshot,
  a shipping label, a spreadsheet, a screenshot of a chat or an app.

TRASH — nothing the shop can use.
  MOST IMPORTANT CASE: the shop's OWN mockup sent back by the customer — a garment render with a caption
  strip under it reading like "Shirt Size: L | Artwork Size: W 10.8" x H 16.1"". That caption means we made it.
  Also: chat stickers and emoji (thumbs-up, hearts), the shop's own adverts, images too dark or blurred to use,
  and photos with nothing to do with the order (scenery, food, random screenshots of other things).

Answer with JSON only: {"bucket":"SRC|REF|DOCS|TRASH","confidence":0.0-1.0,"reason":"<8 words or fewer>"}
Use confidence under 0.7 whenever two buckets are genuinely arguable — a human will look at those.`

// Tasveer ko chhota kar ke bhejte hain: "low" detail wese bhi 512px par le
// jata hai, to us se bara bhejna sirf paisa aur waqt hai. JPEG is liye ke
// transparency wali PNG kai megabyte ki hoti hai; safed pas-manzar laga dete
// hain taake transparent design kaala block na ban jaye.
async function toDataUrl(buffer) {
  const jpg = await sharp(buffer)
    .flatten({ background: '#ffffff' })
    .resize(512, 512, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 72 })
    .toBuffer()
  return `data:image/jpeg;base64,${jpg.toString('base64')}`
}

/**
 * Ek tasveer ka khaana. Na-kaamyabi par hamesha UNSURE — kabhi andaza nahi,
 * kyunki ghalat khaane me file ho jana agent ke liye us se bura hai ke file
 * hui hi na ho.
 */
export async function classifyImageAI(buffer, { model } = {}) {
  if (!aiConfigured()) return { type: 'UNSURE', confidence: 0, reason: 'AI not configured' }
  let url
  try { url = await toDataUrl(buffer) }
  catch { return { type: 'UNSURE', confidence: 0, reason: 'unreadable image' } }

  let raw = ''
  try {
    raw = await chatMessages([
      { role: 'system', content: SYSTEM },
      { role: 'user', content: [
        { type: 'text', text: 'Which bucket?' },
        { type: 'image_url', image_url: { url, detail: 'low' } },
      ] },
    ], { model: model || 'gpt-4o-mini', temperature: 0, tag: 'artwork-classify' })
  } catch (e) {
    return { type: 'UNSURE', confidence: 0, reason: `AI error: ${String(e.message || e).slice(0, 60)}` }
  }

  // Model kabhi kabhi ```json ke andar lapet deta hai.
  const m = String(raw).match(/\{[\s\S]*\}/)
  if (!m) return { type: 'UNSURE', confidence: 0, reason: 'no answer' }
  let j
  try { j = JSON.parse(m[0]) } catch { return { type: 'UNSURE', confidence: 0, reason: 'bad answer' } }

  const bucket = String(j.bucket || '').toUpperCase()
  if (!BUCKETS.includes(bucket)) return { type: 'UNSURE', confidence: 0, reason: `unknown bucket ${bucket}` }
  const conf = Math.max(0, Math.min(1, Number(j.confidence) || 0))
  return { type: bucket, confidence: conf, reason: String(j.reason || '').slice(0, 80), by: 'ai' }
}
