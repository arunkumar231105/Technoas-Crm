/* Chat me aayi jo tasveerein kabhi file nahi hui, unhe computer vision se chhaant kar file karo.
 *
 * Kin tasveeron par: LMS ki woh chats (converted nahi) jin ki Vault me koi file nahi, aur
 * customer ne chat me tasveer bheji. Wahi 258 jo abhi bhi milti hain (DB / Nextcloud /
 * zinda Facebook link).
 *
 * Har tasveer ek bucket me jaati hai — wahi jo agent Files tab me chunta hai:
 *   SRC   asal artwork, kaafi had tak bana hua (logo, design, text art)
 *   REF   jis se artwork nikalna/banana hai (photo, pehni hui shirt, net ka screenshot, sketch)
 *   DOCS  payment / receipt / invoice / size list / address — kaaghazi kaam
 *   TRASH baaki sab — mila hua order, selfie, meme, sticker, chat ka screenshot, dhundhli
 *
 * Do qadam:
 *   node file-chat-images.mjs            sirf pehchaan — kuch move nahi, report /app/file-chat-images.json
 *   node file-chat-images.mjs --apply    report padh kar yaqeen wali tasveerein routeFile() se file
 *
 * Filing wahi routeFile() karta hai jo Files tab karta hai: naam (AW-…-SRC/REF/DOC), folder
 * (references / Documents / trash) aur DB record sab usi tarah. Kam yaqeen wali tasveerein
 * chhodi jaati hain — agent unhe Files tab se dekh leta hai.
 */
import fs from 'node:fs'
import pg from 'pg'
import sharp from 'sharp'
import { chatJSON } from './ai.js'
import { getArtworkFileByName, routeFile, storeArtwork } from './artwork-capture.js'

const APPLY = process.argv.includes('--apply')
const REPORT = '/app/file-chat-images.json'
const MIN_CONFIDENCE = 0.7
// OpenAI ke credits khatam hon to Groq ka vision model: VISION_MODEL=groq/meta-llama/llama-4-scout-17b-16e-instruct
const VISION_MODEL = process.env.VISION_MODEL || 'gpt-4o-mini'
const pool = new pg.Pool({ connectionString: process.env.DECOINKS_DATABASE_URL || process.env.DATABASE_URL, max: 3 })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// Koi ek jawab na aaye to poori script wahin na ruk jaye (pehli baar Nextcloud/OpenAI par atak gayi thi).
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} timeout ${ms / 1000}s`)), ms))])

const SYSTEM = `You sort images that customers sent over Facebook/Instagram chat to a DTF (direct-to-film) custom T-shirt print shop.
Pick exactly ONE bucket:
- "SRC": the actual artwork/design to be printed, already largely finished — a logo, graphic, text design, clip art, a design on a plain or transparent background, a mockup that shows the finished design they want as-is.
- "REF": a reference/inspiration from which the shop's designers must extract or recreate the artwork — a photo of a shirt someone is wearing, a screenshot of a design found online or on a product, a photo of a person/pet/place to turn into a design, a hand sketch, a low-quality or cropped picture of a design that needs redrawing.
- "DOCS": payments and paperwork — payment screenshots or receipts (PayPal, Cash App, Zelle, Venmo, bank), invoices, quotes, order forms, size lists or size charts, shipping labels, addresses, typed documents.
- "TRASH": anything else — photos of an order the customer RECEIVED (delivered package, finished shirts/prints they got), selfies or unrelated photos, memes, stickers, emojis, reaction images, screenshots of a chat, blank, blurry or unreadable images.
Use the chat context to tell a received order (TRASH) from a design they want printed (SRC/REF).
Reply with JSON only: {"bucket":"SRC|REF|DOCS|TRASH","confidence":0.0-1.0,"reason":"max 12 words"}`

// Wahi chats aur tasveerein jo pichhli ginti me thin (lms_imgs.sql).
const TARGETS = `
WITH conv AS (
  SELECT c.conversation_id, c.legacy_id, c.extra->>'name' AS customer
    FROM app.conversations c
   WHERE c.extra <> '{}'::jsonb AND c.legacy_id ~ '^(fb|ig):'
     AND NOT COALESCE(c.extra->'tags','[]'::jsonb) @> '["converted"]'::jsonb
     AND NOT EXISTS (SELECT 1 FROM public.leads pl
              JOIN public.artwork_vault_assets a ON a.lead_id = pl.id
                OR a.customer_id IN (SELECT id FROM public.customers WHERE lead_id = pl.id)
             WHERE pl.lead_number = 'CRM-' || replace(c.legacy_id, ':', '-'))
)
SELECT conv.conversation_id, conv.legacy_id, conv.customer,
       m.extra->>'id' AS msg_id, m.body, COALESCE(m.sent_at, m.created_at) AS at,
       CASE WHEN jsonb_typeof(m.attachments) = 'array' THEN m.attachments ELSE '[]'::jsonb END AS atts
  FROM conv
  JOIN app.messages m ON m.conversation_id = conv.conversation_id AND m.direction = 'in'
 WHERE m.attachments::text LIKE '%"image"%'
 ORDER BY conv.legacy_id, at`

async function contextFor(conversationId, at) {
  const { rows } = await pool.query(
    `SELECT direction, body FROM app.messages
      WHERE conversation_id = $1 AND COALESCE(sent_at, created_at) <= $2 AND COALESCE(body, '') <> ''
      ORDER BY COALESCE(sent_at, created_at) DESC LIMIT 5`, [conversationId, at])
  return rows.reverse().map((r) => `${r.direction === 'in' ? 'Customer' : 'Shop'}: ${String(r.body).slice(0, 200)}`).join('\n')
}

async function bytesFor(item) {
  const f = await withTimeout(getArtworkFileByName(item.name), 30000, 'crm/nextcloud').catch(() => null)
  if (f?.image_data) return { buf: Buffer.from(f.image_data), source: item.artwork_no ? 'crm' : 'crm' }
  if (!item.url) return null
  const oe = /[?&]oe=([0-9a-f]+)/i.exec(item.url)
  if (oe && parseInt(oe[1], 16) * 1000 < Date.now()) return null
  try {
    const res = await fetch(item.url, { signal: AbortSignal.timeout(20000) })
    if (!res.ok) return null
    return { buf: Buffer.from(await res.arrayBuffer()), source: 'facebook' }
  } catch { return null }
}

async function classify(buf, context) {
  const small = await sharp(buf, { animated: false }).rotate().resize(512, 512, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' }).jpeg({ quality: 80 }).toBuffer()
  const user = [
    { type: 'text', text: `Recent chat before this image:\n${context || '(no text)'}` },
    { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${small.toString('base64')}`, detail: 'low' } },
  ]
  for (let attempt = 0; ; attempt++) {
    try {
      const out = await withTimeout(chatJSON(SYSTEM, user, { model: VISION_MODEL, temperature: 0, tag: 'bulk-file-vision' }), 60000, 'vision')
      const bucket = String(out.bucket || '').toUpperCase()
      if (!['SRC', 'REF', 'DOCS', 'TRASH'].includes(bucket)) throw new Error(`bad bucket ${out.bucket}`)
      return { bucket, confidence: Math.max(0, Math.min(1, Number(out.confidence) || 0)), reason: String(out.reason || '').slice(0, 120) }
    } catch (e) {
      // Asal credit khatam (OpenAI: credit_balance_exhausted / insufficient_quota) = ruk jao.
      if (/credit_balance_exhausted|insufficient_quota/i.test(`${e.code} ${e.message}`)) throw Object.assign(e, { fatal: true })
      // Minute ki limit (Groq muft: 7000 tokens/min) — jitna kahe utna ruko, phir dobara.
      const wait = /try again in ([\d.]+)s/i.exec(e.message)
      if (e.status === 429 && attempt < 30) { await sleep((wait ? Number(wait[1]) : 20) * 1000 + 1500); continue }
      if (attempt < 5 && (e.status >= 500 || /timeout/.test(e.message))) { await sleep(15000 * (attempt + 1)); continue }
      throw e
    }
  }
}

async function collect() {
  const { rows } = await pool.query(TARGETS)
  const items = []
  for (const m of rows) {
    const images = (m.atts || []).filter((a) => a && a.type === 'image' && a.url)
    images.forEach((a, i) => items.push({
      conversation_id: m.conversation_id, legacy_id: m.legacy_id, customer: m.customer,
      msg_id: m.msg_id, index: i, at: m.at, name: a.name || null, url: a.url,
    }))
  }
  // Pehle se file ho chuki tasveer dobara nahi chhedni.
  for (const it of items) {
    if (!it.name) continue
    const r = await pool.query(
      `SELECT artwork_no, routed_bucket FROM app.customer_artwork
        WHERE file_name = $1 OR artwork_no = $1
        ORDER BY (image_data IS NOT NULL) DESC, created_at DESC LIMIT 1`, [it.name])
    it.artwork_no = r.rows[0]?.artwork_no || null
    it.already = r.rows[0]?.routed_bucket || null
  }
  return items
}

async function runClassify() {
  const items = await collect()
  console.log(`tasveerein: ${items.length} (pehle se file: ${items.filter((i) => i.already).length})`)
  const results = []
  const prev = new Map()
  try { for (const r of JSON.parse(fs.readFileSync(REPORT, 'utf8'))) if (r.status === 'classified') prev.set(`${r.msg_id}#${r.index}`, r) } catch { /* pehli baar */ }
  if (prev.size) console.log(`pichhli report se: ${prev.size} pehle se pehchani hui`)
  let n = 0
  for (const it of items) {
    n++
    const old = prev.get(`${it.msg_id}#${it.index}`)
    if (old && !it.already) { results.push(old); continue }
    if (it.already) { results.push({ ...it, status: 'already_filed' }); continue }
    console.log(`${n}/${items.length} lena: ${it.customer} ${it.name || ''}`)
    const got = await bytesFor(it)
    if (!got) { results.push({ ...it, status: 'unavailable' }); continue }
    try {
      const context = await contextFor(it.conversation_id, it.at)
      const c = await classify(got.buf, context)
      results.push({ ...it, status: 'classified', source: got.source, ...c })
      if (/^groq\//.test(VISION_MODEL)) await sleep(Number(process.env.VISION_PACE_MS || 6000))
      console.log(`${n}/${items.length} ${c.bucket} ${c.confidence.toFixed(2)} ${it.customer} — ${c.reason}`)
    } catch (e) {
      results.push({ ...it, status: 'error', error: e.message })
      console.log(`${n}/${items.length} ERROR ${it.customer}: ${e.message}`)
      if (e.fatal) { console.log('AI credits khatam — script ruk gayi'); break }
    }
    fs.writeFileSync(REPORT, JSON.stringify(results, null, 2))
  }
  fs.writeFileSync(REPORT, JSON.stringify(results, null, 2))
  summarize(results)
}

function summarize(results) {
  const tally = {}
  for (const r of results) {
    const k = r.status === 'classified' ? `${r.bucket}${r.confidence >= MIN_CONFIDENCE ? '' : ' (kam yaqeen)'}` : r.status
    tally[k] = (tally[k] || 0) + 1
  }
  console.log('\n=== khulasa ===')
  for (const [k, v] of Object.entries(tally).sort()) console.log(`${k.padEnd(22)} ${v}`)
}

async function runApply() {
  const results = JSON.parse(fs.readFileSync(REPORT, 'utf8'))
  const done = {}, skipped = {}, failed = []
  for (const r of results) {
    if (r.status !== 'classified' || r.confidence < MIN_CONFIDENCE) { skipped[r.status === 'classified' ? 'kam yaqeen' : r.status] = (skipped[r.status === 'classified' ? 'kam yaqeen' : r.status] || 0) + 1; continue }
    try {
      // Sirf Facebook link wali tasveer ka CRM record abhi bana nahi — pehle wahi banta hai (chat capture ki tarah).
      let key = r.artwork_no || r.name
      if (!r.artwork_no) {
        const made = await storeArtwork({ ref: `${r.msg_id}#${r.index}`, convRef: r.legacy_id, url: r.url, name: r.name })
        key = made || r.name
      }
      const now = await pool.query(`SELECT routed_bucket FROM app.customer_artwork WHERE artwork_no = $1 OR file_name = $1 ORDER BY created_at DESC LIMIT 1`, [key])
      if (now.rows[0]?.routed_bucket) { skipped.already_filed = (skipped.already_filed || 0) + 1; continue }
      const out = await routeFile({ artworkNo: key, name: r.name, bucket: r.bucket, by: 'vision-bulk' })
      done[r.bucket] = (done[r.bucket] || 0) + 1
      console.log(`${r.bucket} ${r.customer} -> ${out.remote}`)
    } catch (e) {
      failed.push({ customer: r.customer, name: r.name, bucket: r.bucket, error: e.message })
      console.log(`FAIL ${r.bucket} ${r.customer} ${r.name}: ${e.message}`)
    }
  }
  console.log('\n=== file hui ===', done)
  console.log('=== chhodi ===', skipped)
  console.log('=== fail ===', failed.length)
  failed.slice(0, 20).forEach((f) => console.log('  ', f))
}

try {
  if (APPLY) await runApply()
  else await runClassify()
} finally {
  await pool.end()
}
process.exit(0)
