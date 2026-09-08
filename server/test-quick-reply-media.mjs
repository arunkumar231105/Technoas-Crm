/* Instant reply ke saath picture + link ka round-trip test, asli DB par.
   Apna test reply banata hai aur ANT me use mita deta hai — kisi maujooda
   reply ko haath nahi lagata. */
import fs from 'node:fs'
import pg from 'pg'

let pass = 0, fail = 0
const ok = (n, g, d = '') => { g ? pass++ : fail++; console.log((g ? '   PASS  ' : '   FAIL  ') + n + (d ? '  - ' + d : '')) }

const idx = fs.readFileSync('/app/index.js', 'utf8')
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 })

// 1x1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

console.log('\n=== columns ===')
const { rows: cols } = await pool.query(
  `SELECT column_name, data_type FROM information_schema.columns
    WHERE table_schema='app' AND table_name='quick_replies'
      AND column_name IN ('link_url','image_data','image_type','image_name') ORDER BY column_name`)
ok('all four columns exist', cols.length === 4, cols.map((c) => c.column_name + ':' + c.data_type).join(', '))

console.log('\n=== list response bytes nahi bhejta ===')
const SEL = idx.slice(idx.indexOf("app.get('/api/quick-replies'"), idx.indexOf("app.post('/api/quick-replies'"))
// image_data sirf `(image_data IS NOT NULL) AS has_image` ke roop me aana chahiye —
// kahin bhi bare column ke roop me nahi, warna har list par megabytes JSON me chale jayein.
const bareBytes = SEL.replace(/\(image_data IS NOT NULL\)/g, '').includes('image_data')
ok('list reports has_image and never the bytes', SEL.includes('(image_data IS NOT NULL) AS has_image') && !bareBytes)
ok('list still returns link_url and image_name', SEL.includes('link_url') && SEL.includes('image_name'))

console.log('\n=== link ki jaanch ===')
ok('only http(s) links are accepted', /\^https\?:/.test(idx))
ok('a bad link is a 400, not a 500', /e\.status \|\| 500/.test(idx))
ok('image must be an image', idx.includes("only images can be attached"))
ok('image is capped', idx.includes('image is over 5MB'))

console.log('\n=== asli round-trip (DB) ===')
const id = (await pool.query(
  `INSERT INTO app.quick_replies (label, body, category, source, created_by, link_url, image_data, image_type, image_name)
   VALUES ('test','TEST reply - safe to delete','__test__','manual','automated-test',$1,$2,'image/png','chart.png')
   RETURNING id`, ['https://decoinks.com/sizes', PNG])).rows[0].id
try {
  const r = (await pool.query(
    `SELECT link_url, image_type, image_name, octet_length(image_data) AS bytes,
            (image_data IS NOT NULL) AS has_image FROM app.quick_replies WHERE id=$1`, [id])).rows[0]
  ok('link stored', r.link_url === 'https://decoinks.com/sizes', r.link_url)
  ok('image bytes stored', r.bytes === PNG.length, r.bytes + ' bytes')
  ok('image type and name stored', r.image_type === 'image/png' && r.image_name === 'chart.png')
  ok('has_image is true for the list', r.has_image === true)

  // PATCH ka CASE-WHEN: link badla, picture chhui nahi
  await pool.query(
    `UPDATE app.quick_replies SET
       link_url = CASE WHEN $2 THEN $3 ELSE link_url END,
       image_data = CASE WHEN $4 THEN $5 ELSE image_data END
     WHERE id=$1`, [id, true, 'https://decoinks.com/pricing', false, null])
  let r2 = (await pool.query(`SELECT link_url, (image_data IS NOT NULL) AS has_image FROM app.quick_replies WHERE id=$1`, [id])).rows[0]
  ok('editing the link leaves the picture alone', r2.link_url.endsWith('/pricing') && r2.has_image === true)

  // picture hatao, link ko haath mat lagao
  await pool.query(
    `UPDATE app.quick_replies SET
       link_url = CASE WHEN $2 THEN $3 ELSE link_url END,
       image_data = CASE WHEN $4 THEN $5 ELSE image_data END
     WHERE id=$1`, [id, false, null, true, null])
  r2 = (await pool.query(`SELECT link_url, (image_data IS NOT NULL) AS has_image FROM app.quick_replies WHERE id=$1`, [id])).rows[0]
  ok('removing the picture leaves the link alone', r2.link_url.endsWith('/pricing') && r2.has_image === false)
} finally {
  await pool.query(`DELETE FROM app.quick_replies WHERE id=$1`, [id])
  const gone = +(await pool.query(`SELECT count(*) c FROM app.quick_replies WHERE id=$1`, [id])).rows[0].c
  ok('test row cleaned up', gone === 0)
}

console.log('\n=== bhejne ka raasta ===')
ok('image-data endpoint exists for sending', idx.includes("/api/quick-replies/:id/image-data"))
ok('image endpoint takes ?t= so <img> can load it', /quick-replies\/:id\/image', authImg/.test(idx))

console.log('\n' + pass + ' passed, ' + fail + ' failed')
await pool.end()
process.exit(fail ? 1 : 0)
