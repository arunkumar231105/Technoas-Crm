/* Sirf padh kar dekhta hai: ek message ki saari tasveerein zip me aa rahi hain ya nahi.
   Kuch badalta nahi, kisi ko kuch bhejta nahi. */
import pg from 'pg'
import JSZip from 'jszip'
import { getArtworkFileByName } from './artwork-capture.js'

const IDS = process.argv.slice(2)
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 })

for (const id of IDS) {
  const { rows } = await pool.query(
    'SELECT message_id::text AS id, sent_at, attachments FROM app.messages WHERE message_id = $1', [id])
  if (!rows[0]) { console.log(`${id}: message nahi mila`); continue }
  const imgs = (rows[0].attachments || []).filter((a) => a?.type === 'image' && a?.name)
  const zip = new JSZip()
  let added = 0, missing = 0, i = 0
  for (const a of imgs) {
    i++
    const f = await getArtworkFileByName(a.name).catch(() => null)
    if (!f?.image_data) { missing++; console.log(`   ✗ bytes nahi: ${a.name}`); continue }
    const ext = String(f.file_type || 'jpg').toLowerCase()
    const base = String(f.artwork_no || a.name).replace(/[^\w.-]+/g, '_')
    zip.file(`${String(i).padStart(2, '0')}-${base}.${ext}`, Buffer.from(f.image_data))
    added++
  }
  const buf = added ? await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' }) : Buffer.alloc(0)
  console.log(`\n${id}`)
  console.log(`   attachments=${(rows[0].attachments || []).length}  images=${imgs.length}  zip me=${added}  bytes gayab=${missing}  size=${(buf.length / 1048576).toFixed(2)} MB`)
  if (added) {
    const back = await JSZip.loadAsync(buf)          // zip ko wapas khol kar dekho
    const names = Object.keys(back.files)
    console.log(`   zip khul gayi, ${names.length} files:`)
    for (const n of names) console.log(`     ${n}  ${(await back.file(n).async('nodebuffer')).length} bytes`)
  }
}
await pool.end()
