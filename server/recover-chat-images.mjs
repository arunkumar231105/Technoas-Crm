/* Chat ki woh tasveerein bachao jinki koi copy hamare paas nahi.
 *
 * Meta ke CDN link kuch hafton me mar jate hain. Jin messages ki tasveer na PG me hai
 * na Nextcloud par, unka link zinda hote hue utaar kar customer ke folder me rakh do —
 * warna wo tasveer hamesha ke liye chali jaati hai.
 *
 * Filing wahi code karta hai jo live chalta hai: captureSourceArtworks() row banata hai
 * (naam AW-<CLIENT>-<NNNN>-SRC/-OUT, customer ka folder), phir pushToNextcloud() use
 * Nextcloud par chadha kar PG se bytes hata deta hai. Isi liye ye files Files tab me
 * dher nahi lagatin aur database bhaari nahi hota.
 *
 *   node recover-chat-images.mjs              sirf ginti — kuch nahi badalta
 *   node recover-chat-images.mjs --apply      utaarna + filing
 *   node recover-chat-images.mjs --apply --limit 10    pehle chand par
 */
import pg from 'pg'
import { captureSourceArtworks, pushToNextcloud } from './artwork-capture.js'

const APPLY = process.argv.includes('--apply')
const LIMIT = Number((process.argv.find((a) => a.startsWith('--limit=')) || '').split('=')[1])
  || Number(process.argv[process.argv.indexOf('--limit') + 1]) || 0
const pool = new pg.Pool({ connectionString: process.env.DECOINKS_DATABASE_URL, max: 3 })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Meta ka link `oe=<hex seconds>` par marta hai. Hex bade aur chhote dono harf me aata hai.
const linkAlive = (url) => {
  const m = /[?&]oe=([0-9a-f]+)/i.exec(String(url || ''))
  if (!m) return true                      // expiry likhi hi nahi — koshish kar lo
  return parseInt(m[1], 16) * 1000 > Date.now()
}

// Ek message ke saare image attachments, usi tarteeb me jaise live capture unhe ginta hai
// (ref = `${msgId}#${index}`), warna dedupe ka ref match nahi karega.
const TARGETS = `
SELECT c.legacy_id AS conv_ref,
       m.extra->>'id' AS msg_id,
       m.direction,
       COALESCE(m.sent_at, m.created_at) AS at,
       m.attachments
  FROM app.messages m
  JOIN app.conversations c ON c.conversation_id = m.conversation_id
 WHERE jsonb_typeof(m.attachments) = 'array'
   AND m.attachments::text LIKE '%"image"%'
   AND m.extra->>'id' IS NOT NULL
 ORDER BY COALESCE(m.sent_at, m.created_at) DESC`

const haveCopy = async (name) => {
  const r = await pool.query(
    `SELECT 1 FROM app.customer_artwork
      WHERE (file_name = $1 OR artwork_no = $1)
        AND (image_data IS NOT NULL OR upload_status = 'nextcloud_ok') LIMIT 1`, [name])
  return r.rowCount > 0
}

const rowFor = async (name) => (await pool.query(
  `SELECT artwork_id, artwork_no, folder, file_type, message_ref, image_data, upload_status
     FROM app.customer_artwork WHERE file_name = $1 OR artwork_no = $1
     ORDER BY created_at DESC LIMIT 1`, [name])).rows[0] || null

const { rows } = await pool.query(TARGETS)

// Kaam ki list: har woh tasveer jiska link zinda hai aur copy hamare paas nahi.
const jobs = []
for (const m of rows) {
  const images = (m.attachments || []).filter((a) => a && a.type === 'image' && a.url)
  for (const a of images) {
    if (!a.name) continue
    if (!linkAlive(a.url)) continue
    if (await haveCopy(a.name)) continue
    jobs.push({ ...m, name: a.name, images })
  }
}

const counts = jobs.reduce((acc, j) => { acc[j.direction] = (acc[j.direction] || 0) + 1; return acc }, {})
console.log(`bachai ja sakti hain: ${jobs.length}  (customer ki ${counts.in || 0}, hamari ${counts.out || 0})`)
if (!APPLY) {
  jobs.slice(0, 5).forEach((j) => console.log(`   ${j.direction}  ${j.name}  ${new Date(j.at).toISOString().slice(0, 10)}`))
  console.log('\n--apply lagaye bina kuch nahi badla.')
  await pool.end(); process.exit(0)
}

// Ek message ke saare images ek hi baar me capture hote hain, isliye message par chalte hain.
const byMsg = new Map()
for (const j of jobs) if (!byMsg.has(j.msg_id)) byMsg.set(j.msg_id, j)
const work = [...byMsg.values()].slice(0, LIMIT || undefined)
console.log(`messages: ${work.length}${LIMIT ? ` (limit ${LIMIT})` : ''}`)

let saved = 0, filed = 0, failed = 0, n = 0
for (const m of work) {
  n++
  try {
    // Wahi function jo naya message aane par chalta hai — naam, folder aur row isi se bante hain.
    await captureSourceArtworks({
      id: m.msg_id, dir: m.direction, conversation_id: m.conv_ref, attachments: m.images,
    })
    // Bytes PG me na chhodo: Nextcloud par bhej do (customer ki -> references/, hamari -> sent/).
    for (const a of m.images) {
      const row = await rowFor(a.name)
      if (!row) continue
      if (row.image_data) {
        const ok = await pushToNextcloud(row)
        if (ok) filed++
        saved++
      } else if (row.upload_status === 'nextcloud_ok') {
        saved++; filed++
      }
    }
    console.log(`${n}/${work.length} ${m.direction} ${m.msg_id.slice(0, 12)}… saved=${saved} filed=${filed}`)
  } catch (e) {
    failed++
    console.log(`${n}/${work.length} FAIL ${m.name}: ${e.message}`)
  }
  await sleep(250)                   // Meta aur Nextcloud dono ko saans lene do
}

console.log(`\nbachai gayi: ${saved}, Nextcloud par: ${filed}, nakaam: ${failed}`)
await pool.end()
process.exit(0)
