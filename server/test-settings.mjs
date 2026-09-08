/* Settings ke naye hisson ka test: AI model registry, uske call sites, aur
   Instant Replies ka topic handling. Sirf padhta hai — koi setting nahi badalta. */
import fs from 'node:fs'
import pg from 'pg'

let pass = 0, fail = 0
const ok = (n, g, d = '') => { g ? pass++ : fail++; console.log((g ? '   PASS  ' : '   FAIL  ') + n + (d ? '  - ' + d : '')) }

const idx = fs.readFileSync('/app/index.js', 'utf8')

console.log('\n=== registry ===')
const reg = idx.slice(idx.indexOf('const AI_FEATURES = ['), idx.indexOf('const aiFeatureDefault'))
const keys = [...reg.matchAll(/key: '([a-z_]+)'/g)].map((m) => m[1])
ok('AI_FEATURES has every runtime feature', keys.length >= 10, keys.length + ': ' + keys.join(', '))
ok('every feature has a label and a desc',
  [...reg.matchAll(/key: '[a-z_]+'/g)].length === [...reg.matchAll(/label: '/g)].length &&
  [...reg.matchAll(/desc: '/g)].length === keys.length)

console.log('\n=== har feature ka model kahin se aa raha hai ===')
// order_summary osModel() se jata hai (legacy key ke saath), baaki aiModelFor() se.
const special = { order_summary: /getSetting\('ai_model:order_summary'\)/ }
for (const k of keys) {
  const used = special[k] ? special[k].test(idx) : idx.includes(`aiModelFor('${k}')`)
  ok(`${k} is wired to a call site`, used)
}

console.log('\n=== koi feature chhut to nahi gaya ===')
// Har chatJSON/chatText/chatMessages call jo index.js me hai, uska model set hona chahiye
// warna wo chup-chaap global default par chalta rahega aur Settings me dikhega hi nahi.
const calls = [...idx.matchAll(/tag: '([a-z-]+)'([^\n]*)/g)]
const noModel = calls.filter((m) => !/\bmodel\b/.test(m[2]))
ok('every AI call names its model', noModel.length === 0,
  noModel.map((m) => m[1]).join(', ') || 'all covered')

console.log('\n=== endpoints ===')
for (const r of ["app.get('/api/ai/model-config'", "app.put('/api/ai/model-config'"]) {
  ok('route exists: ' + r.split("'")[1], idx.includes(r))
}
ok('PUT refuses a model whose provider key is missing', /model not available/.test(idx))
ok('PUT keeps the legacy order_summary_model key in step', /if \(key === 'order_summary'\)/.test(idx))

console.log('\n=== instant replies: topic hataana ===')
ok('empty `to` clears the topic instead of erroring', /to \|\| null/.test(idx))
ok('but only when a `from` is given', /if \(!to && !from\)/.test(idx))

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 })
const { rows } = await pool.query(
  `SELECT coalesce(category,'(none)') AS topic, count(*) c FROM app.quick_replies WHERE active GROUP BY 1 ORDER BY 2 DESC`)
console.log('\n=== abhi ke instant replies ===')
ok('replies exist to manage', rows.length > 0, rows.map((r) => r.topic + '=' + r.c).join(', '))

const { rows: saved } = await pool.query(
  `SELECT key FROM public.settings WHERE key LIKE 'ai_model:%' OR key = 'order_summary_model' ORDER BY key`)
console.log('   saved model settings: ' + (saved.map((r) => r.key).join(', ') || '(none yet - all on defaults)'))

console.log('\n' + pass + ' passed, ' + fail + ' failed')
await pool.end()
process.exit(fail ? 1 : 0)
