/* Sirf padhta hai: agla artwork number ab kya milega.
   Kuch badalta nahi — counter ko haath nahi lagata. */
import pg from 'pg'

const pool = new pg.Pool({ connectionString: process.env.DECOINKS_DATABASE_URL, max: 1 })
const codes = process.argv.slice(2)

for (const code of codes) {
  const v = await pool.query(
    `SELECT COALESCE(MAX(NULLIF(split_part(artwork_code, '-', 3), '')::int), 0) AS mx
       FROM artwork_vault_assets
      WHERE artwork_code LIKE $1 AND split_part(artwork_code, '-', 3) ~ '^[0-9]{4}$'`,
    [`AW-${code}-%`])
  const c = await pool.query('SELECT value FROM app.series_counters WHERE key = $1', [`AW-${code}`])
  const floor = Number(v.rows[0].mx) || 0
  const cur = Number(c.rows[0]?.value) || 0
  const pad = (n) => String(n).padStart(4, '0')
  const clash = floor >= cur + 1 ? '  <-- purana number pehle se kisi aur design ka tha' : ''
  console.log(`${code}  vault=${pad(floor)}  counter=${pad(cur)}  |  purana deta: ${pad(cur + 1)}  ab dega: ${pad(Math.max(cur, floor) + 1)}${clash}`)
}
await pool.end()
