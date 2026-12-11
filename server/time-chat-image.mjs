/* Sirf padhta hai: chat ki ek tasveer hamare server se aane me kitna waqt leti hai —
   jiske bytes database me hain, aur jise Nextcloud se laana padta hai. Kuch badalta nahi. */
import pg from 'pg'
import { getArtworkFileByName } from './artwork-capture.js'

const pool = new pg.Pool({ connectionString: process.env.DECOINKS_DATABASE_URL, max: 2 })

const pick = async (hasBytes) => (await pool.query(
  `SELECT COALESCE(file_name, artwork_no) AS name FROM app.customer_artwork
    WHERE (file_name LIKE 'image-%' OR artwork_no LIKE 'image-%')
      AND image_data IS ${hasBytes ? 'NOT ' : ''}NULL
      AND upload_status IS DISTINCT FROM 'trashed'
    ORDER BY created_at DESC LIMIT 3`)).rows.map((r) => r.name)

for (const [label, names] of [['DB me bytes', await pick(true)], ['Nextcloud se', await pick(false)]]) {
  for (const n of names) {
    const t = Date.now()
    const f = await getArtworkFileByName(n).catch((e) => ({ err: e.message }))
    const ms = Date.now() - t
    const kb = f?.image_data ? Math.round(f.image_data.length / 1024) : 0
    console.log(`${label.padEnd(13)} ${String(ms).padStart(6)} ms  ${String(kb).padStart(5)} KB  ${f?.image_data ? 'mili' : (f?.err || 'nahi mili')}  ${n}`)
  }
}
await pool.end()
process.exit(0)
