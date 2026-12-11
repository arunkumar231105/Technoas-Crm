/* Sirf padhta hai: jo tasveer CUSTOMER ko jaati hai, us ka format kya banta hai.
   Ek shafaaf artwork aur ek thos par chala kar dono ka farq dikhata hai. */
import sharp from 'sharp'
import { vaultWeb } from './artwork-capture.js'
import { ncGet, NC_ROOT } from './nextcloud.js'
import pg from 'pg'

const pool = new pg.Pool({ connectionString: process.env.DECOINKS_DATABASE_URL, max: 2 })

const { rows } = await pool.query(
  `SELECT path, file_name FROM artwork_vault_assets
    WHERE source='nextcloud' AND file_name ILIKE '%.png'
      AND lifecycle_code IN ('WRK','FNL','FNLA') AND file_name !~* 'THUMB'
    ORDER BY source_modified_at DESC NULLS LAST LIMIT 8`)

for (const r of rows) {
  const full = r.path.startsWith(NC_ROOT) ? r.path : `${NC_ROOT}/${r.path}`
  const bytes = await ncGet(full, 90000).catch(() => null)
  if (!bytes) { console.log(`  padhi na gayi   ${r.file_name}`); continue }

  let asal = '?'
  try {
    const st = await sharp(bytes, { limitInputPixels: 0 }).stats()
    asal = st.isOpaque === false ? 'SHAFAAF' : 'thos   '
  } catch { asal = 'padhi nahi' }

  const out = await vaultWeb(full)
  const kb = out?.buf ? Math.round(out.buf.length / 1024) : 0
  console.log(`  ${asal}  ->  ${String(out?.mime || 'null').padEnd(10)} ${String(kb).padStart(5)} KB   ${r.file_name}`)
}
await pool.end()
process.exit(0)
