/* Sirf padhta hai: vault ki artwork me shafaafiyat (alpha) hai ya nahi.
   Kuch badalta nahi. */
import sharp from 'sharp'
import { ncGet, NC_ROOT } from './nextcloud.js'
import pg from 'pg'

const pool = new pg.Pool({ connectionString: process.env.DECOINKS_DATABASE_URL, max: 2 })
const LIMIT = Number(process.argv[2] || 25)

const { rows } = await pool.query(
  `SELECT path, file_name FROM artwork_vault_assets
    WHERE source='nextcloud' AND file_name ILIKE '%.png'
      AND lifecycle_code IN ('WRK','FNL','FNLA') AND file_name !~* 'THUMB'
    ORDER BY source_modified_at DESC NULLS LAST LIMIT $1`, [LIMIT])

let alpha = 0, flat = 0, unread = 0
for (const r of rows) {
  const bytes = await ncGet(`${r.path.startsWith(NC_ROOT) ? '' : NC_ROOT + '/'}${r.path}`, 60000).catch(() => null)
  if (!bytes) { unread++; continue }
  try {
    const md = await sharp(bytes, { limitInputPixels: 0 }).metadata()
    // hasAlpha sirf channel batata hai; asal sawal ye hai ke koi pixel shafaaf hai bhi ya nahi.
    let seeThrough = false
    if (md.hasAlpha) {
      const stats = await sharp(bytes, { limitInputPixels: 0 }).stats()
      const a = stats.channels[stats.channels.length - 1]
      seeThrough = a && a.min < 250          // kahin na kahin poora opaque nahi
    }
    if (seeThrough) { alpha++; console.log(`  shafaaf   ${r.file_name}`) }
    else flat++
  } catch { unread++ }
}
console.log(`\nshafaaf: ${alpha}   thos: ${flat}   padhi na ja saki: ${unread}   (kul ${rows.length})`)
await pool.end()
process.exit(0)
