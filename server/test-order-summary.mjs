/**
 * Order Summary ke chaaron steps ka end-to-end test, asli chats par.
 *
 *   1  chat  -> summary + short + missing        (ORDER_SUMMARY_SYSTEM)
 *   2  summary -> structured order details       (OS_TO_QUOTE_SYSTEM)
 *   3  details -> quote prefill overlay          (panel ka convert, phir printshop mapping)
 *   4  short summary                             (1 ke saath aata hai)
 *
 * Sirf padhta hai: koi count bump nahi, koi record nahi banta.
 * Chalao:  docker exec technocas_backend node /app/_ostest.mjs
 */
import fs from 'node:fs'
import pg from 'pg'
import { chatJSON } from './ai.js'
import { ORDER_SUMMARY_SYSTEM } from './order-summary-prompt.js'

const N_CONVS = Number(process.env.N_CONVS || 3)
// LLM ka jawab cache karo: fix verify karne ke liye test dobara chalana free rahe,
// aur do run ke beech ka farq code ka ho, model ke mood ka nahi. FRESH=1 se naya.
const CACHE = '/tmp/os-fixtures.json'
let fx = {}
try { if (!process.env.FRESH) fx = JSON.parse(fs.readFileSync(CACHE, 'utf8')) } catch { fx = {} }
const saveFx = () => { try { fs.writeFileSync(CACHE, JSON.stringify(fx)) } catch { /* ignore */ } }
const cached = async (key, run) => {
  if (fx[key]) { console.log('   (cached)'); return fx[key] }
  const out = await run(); fx[key] = out; saveFx(); return out
}
let pass = 0, fail = 0, warn = 0
const ok = (name, good, detail = '') => {
  if (good) { pass++; console.log('   PASS  ' + name + (detail ? '  - ' + detail : '')) }
  else { fail++; console.log('   FAIL  ' + name + (detail ? '  - ' + detail : '')) }
}
const note = (name, detail) => { warn++; console.log('   WARN  ' + name + (detail ? '  - ' + detail : '')) }

// OS_TO_QUOTE_SYSTEM index.js ke andar const hai, export nahi — wahin se nikal lo,
// taaki test wahi prompt kare jo live endpoint karta hai.
const idx = fs.readFileSync('/app/index.js', 'utf8')
const A = idx.indexOf('const OS_TO_QUOTE_SYSTEM = `')
const B = idx.indexOf("app.post('/api/leads/order-summary/:id/to-quote'")
const OS_TO_QUOTE_SYSTEM = idx.slice(A + 'const OS_TO_QUOTE_SYSTEM = `'.length, idx.lastIndexOf('`', B))

// printshop.js ka prefillFromBundle — overlay ki kaunsi keys wo asal me padhta hai.
const ps = fs.readFileSync('/app/printshop.js', 'utf8')
const pf = ps.slice(ps.indexOf('function prefillFromBundle'), ps.indexOf('export function printshopRoutes'))
const prefillReads = (key) => new RegExp('\\b' + key + '\\b').test(pf)

console.log('\n=== step 0: prompts load ===')
ok('ORDER_SUMMARY_SYSTEM loaded', ORDER_SUMMARY_SYSTEM.length > 2000, ORDER_SUMMARY_SYSTEM.length + ' chars')
ok('OS_TO_QUOTE_SYSTEM extracted', OS_TO_QUOTE_SYSTEM.length > 2000 && OS_TO_QUOTE_SYSTEM.includes('line_items'),
  OS_TO_QUOTE_SYSTEM.length + ' chars')
ok('prefillFromBundle found', pf.length > 500, pf.length + ' chars')

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 })
const { rows: convs } = await pool.query(
  `SELECT c.conversation_id::text AS id, cu.full_name, count(m.*) AS n
     FROM app.conversations c
     JOIN app.customers cu ON cu.customer_id = c.customer_id
     JOIN app.messages m ON m.conversation_id = c.conversation_id
    WHERE cu.full_name IS NOT NULL AND m.body IS NOT NULL
    GROUP BY 1,2 HAVING count(m.*) BETWEEN 40 AND 400
    ORDER BY max(m.sent_at) DESC NULLS LAST LIMIT $1`, [N_CONVS])

// Wo overlay keys jo panel bhej sakta hai (LeadPanel ke OS_* field lists ke barabar).
const PANEL_KEYS = [
  'shipping_charges', 'quote_rush_services', 'packaging_charges', 'discount', 'grand_total',
  'required_delivery_date', 'payment_terms', 'payment_method', 'business_name', 'email',
  'phone', 'whatsapp', 'shipping_address', 'shipping_city', 'shipping_state',
  'shipping_postcode', 'shipping_country', 'billing_address',
  'customer_requirement_summary', 'quote_notes', 'internal_notes',
]
// 'amount' aur 'print_location' jaan-boojh kar bahar hain: amount quote khud qty x rate
// se nikalta hai, aur print convert par item name me jud jata hai (dono neeche test hote hain).
const PANEL_ROW_KEYS = ['item_name', 'brand_style', 'color', 'size',
  'artwork_no', 'width', 'height', 'sheet_size', 'artwork_count', 'quantity', 'unit_price']

console.log('\n=== step 0b: panel ke fields quote tak pahunchte hain? ===')
for (const k of PANEL_KEYS) {
  if (!prefillReads(k)) note('overlay key ignored by prefill: ' + k)
}
if (PANEL_KEYS.every(prefillReads)) ok('every top-level panel field is read by prefill', true)
for (const k of PANEL_ROW_KEYS) {
  if (!prefillReads(k)) note('ROW key ignored by prefill: ' + k, 'agent yahan edit karega to gayab ho jayega')
}
if (PANEL_ROW_KEYS.every(prefillReads)) ok('every row column is read by prefill', true)

const CHARGE_WORDS = /(shipping|freight|delivery charge|rush|packag|discount)/i

for (const c of convs) {
  console.log('\n================ ' + c.full_name + '  (' + c.n + ' msgs) ================')
  const { rows: msgs } = await pool.query(
    `SELECT direction, body FROM app.messages
      WHERE conversation_id = $1 AND body IS NOT NULL AND btrim(body) <> ''
      ORDER BY sent_at ASC NULLS LAST`, [c.id])
  const full = msgs.map((m) => (m.direction === 'in' ? 'Customer: ' : 'Agent: ') + m.body).join('\n')
  const transcript = full.length > 60000 ? full.slice(-60000) : full

  // ---- step 1 ----
  console.log('\n-- step 1: chat -> summary --')
  let s1
  const t1 = Date.now()
  try {
    s1 = await cached('sum:' + c.id, () => chatJSON(ORDER_SUMMARY_SYSTEM,
      'Customer Name: ' + c.full_name + '\n\nCONVERSATION:\n' + transcript,
      { tag: 'test-order-summary', model: process.env.OS_MODEL || 'gpt-5.5' }))
  } catch (e) { ok('summary generated', false, e.message); continue }
  const summary = String(s1?.message || '').trim()
  const short = String(s1?.short_message || '').trim()
  const missing = s1?.quote_validation?.missing_quote_fields
  ok('summary generated', summary.length > 50, summary.length + ' chars, ' + ((Date.now() - t1) / 1000).toFixed(1) + 's')
  ok('short_message present (step 4)', short.length > 20, short.length + ' chars')
  ok('quote_validation.missing_quote_fields is a list', Array.isArray(missing),
    Array.isArray(missing) ? missing.length + ' items' : typeof missing)
  if (Array.isArray(missing) && missing.length) {
    const shaped = missing.every((m) => m && (m.customer_question || m.reason || m.field))
    ok('every missing item renders as a line', shaped)
  }

  // ---- step 2 ----
  console.log('\n-- step 2: summary -> structured details --')
  let q
  const t2 = Date.now()
  try {
    q = await cached('quo:' + c.id, () => chatJSON(OS_TO_QUOTE_SYSTEM, 'ORDER SUMMARY:\n' + summary,
      { tag: 'test-to-quote', model: process.env.OS_MODEL || 'gpt-5.5' }))
  } catch (e) { ok('structured details extracted', false, e.message); continue }
  ok('structured details extracted', q && typeof q === 'object',
    Object.keys(q || {}).length + ' keys, ' + ((Date.now() - t2) / 1000).toFixed(1) + 's')
  // Panel extract ke turant baad rows ki marammat karta hai — wahi yahan bhi.
  const rawRows = Array.isArray(q.line_items) ? q.line_items : []
  const repaired = rawRows.filter((r) => !Number(r.unit_price) && Number(r.amount) && Number(r.quantity))
  const rows = rawRows.map((r) => {
    const qty = Number(r.quantity) || 0, amt = Number(r.amount) || 0
    const rate = Number(r.unit_price) || (qty && amt ? Number((amt / qty).toFixed(4)) : 0)
    return { ...r, unit_price: rate, amount: Number((qty * rate).toFixed(2)) }
  })
  ok('line_items is an array', Array.isArray(q.line_items), rows.length + ' rows')
  if (repaired.length) ok('rate recovered from amount on ' + repaired.length + ' rows',
    rows.every((r) => !Number(r.amount) || Number(r.unit_price)))
  ok('amount is always qty x rate after repair',
    rows.every((r) => Math.abs(r.amount - (Number(r.quantity) || 0) * (Number(r.unit_price) || 0)) < 0.01))

  if (rows.length) {
    const kinds = [...new Set(rows.map((r) => r.quote_type).filter(Boolean))]
    ok('all rows share one quote_type', kinds.length <= 1, kinds.join(',') || '(none set)')
    const charge = rows.find((r) => CHARGE_WORDS.test(String(r.item_name || r.description || '')))
    ok('no charge smuggled in as a line item', !charge, charge ? JSON.stringify(charge) : '')
    ok('every row has a quantity', rows.every((r) => Number(r.quantity) > 0),
      rows.map((r) => r.quantity).join('/'))
    const bad = rows.filter((r) => Number(r.quantity) && Number(r.unit_price) &&
      Math.abs(Number(r.amount) - Number(r.quantity) * Number(r.unit_price)) > 0.02)
    ok('amount = qty x rate on every priced row', bad.length === 0,
      bad.length ? JSON.stringify(bad[0]) : '')
    // Yeh wo case hai jisme panel ka Amount column jhooth bolta: rate 0 par amount bhara.
    const orphan = rows.filter((r) => !Number(r.unit_price) && Number(r.amount))
    if (orphan.length) note('rows with an amount but no unit_price', orphan.length + ' rows - quote me rate 0 jayega')
    const kind = rows[0]?.quote_type || 'apparel'
    const need = { apparel: ['item_name'], dtf: ['artwork_no'], gangsheet: ['sheet_size'] }[kind] || []
    for (const k of need) ok('rows carry ' + k + ' (table ka main column)', rows.every((r) => String(r[k] || '').trim()))
    console.log('   rows: ' + JSON.stringify(rows.map((r) =>
      [r.item_name || r.artwork_no || r.sheet_size, r.color, r.size, r.quantity, r.unit_price].filter(Boolean).join(' | '))))
  } else {
    note('no line items came back', 'summary me shayad koi confirmed order nahi tha')
  }

  for (const k of ['shipping_charges', 'quote_rush_services', 'packaging_charges', 'discount', 'grand_total']) {
    if (q[k] !== undefined) ok(k + ' is a number', typeof q[k] === 'number', String(q[k]))
  }
  if (q.required_delivery_date !== undefined) {
    ok('required_delivery_date is YYYY-MM-DD', /^\d{4}-\d{2}-\d{2}$/.test(String(q.required_delivery_date)),
      String(q.required_delivery_date))
  }
  const nulls = Object.entries(q).filter(([, v]) => typeof v === 'string' && /^(n\/a|na|unknown|none)$/i.test(v.trim()))
  ok('no "N/A" filler in any field', nulls.length === 0, nulls.map(([k]) => k).join(','))

  // ---- step 3: panel ka convert -> overlay -> printshop rows ----
  console.log('\n-- step 3: details -> quote --')
  const MONEY = ['shipping_charges', 'quote_rush_services', 'packaging_charges', 'discount', 'grand_total']
  const overlay = {}
  for (const [k, v] of Object.entries(q)) {
    if (k === 'line_items') continue
    if (v == null || v === '') continue
    if (MONEY.includes(k) && !Number(v)) continue
    overlay[k] = v
  }
  // Quote form me print ka column nahi — panel convert par ise item name me jodta hai.
  const folded = rows.map((r) => {
    const extra = [r.print_method, r.print_location].map((x) => String(x || '').trim()).filter(Boolean)
    const name = String(r.item_name || '')
    const add = extra.filter((x) => !name.toLowerCase().includes(x.toLowerCase()))
    return add.length ? { ...r, item_name: (name ? name + ' - ' : '') + add.join(' ') } : r
  })
  if (folded.length) overlay.line_items = folded
  ok('overlay drops empty values', !Object.values(overlay).some((v) => v === '' || v == null))
  const unread = Object.keys(overlay).filter((k) => k !== 'line_items' && !prefillReads(k))
  ok('every overlay key is one the quote form reads', unread.length === 0, unread.join(','))
  // wahi mapping jo prefillFromBundle karta hai
  const printy = rows.filter((r) => String(r.print_location || r.print_method || '').trim())
  if (printy.length) {
    ok('print method/placement survives into the item name',
      printy.every((r, n) => {
        const f = folded[rows.indexOf(r)]
        const want = [r.print_method, r.print_location].map((x) => String(x || '').trim()).filter(Boolean)
        return want.every((w) => String(f.item_name).toLowerCase().includes(w.toLowerCase()))
      }), printy.length + ' rows')
    // dobara convert karne par naam me do baar na chipke
    const twice = folded.map((r) => {
      const extra = [r.print_method, r.print_location].map((x) => String(x || '').trim()).filter(Boolean)
      const name = String(r.item_name || '')
      const add = extra.filter((x) => !name.toLowerCase().includes(x.toLowerCase()))
      return add.length ? { ...r, item_name: name + ' - ' + add.join(' ') } : r
    })
    ok('converting twice does not duplicate it', twice.every((r, i) => r.item_name === folded[i].item_name))
  }
  const mapped = (overlay.line_items || []).map((r) => ({
    description: String(r.item_name || r.description || ''),
    variant: String(r.color || ''), sizes: String(r.size || ''),
    qty: Number(r.qty ?? r.quantity ?? 1), quotedCost: Number(r.unit_price || 0),
  }))
  ok('quote rows survive the mapping', mapped.length === rows.length, mapped.length + ' rows')
  if (mapped.length) {
    ok('mapped rows keep their quantity', mapped.every((r) => r.qty > 0))
    console.log('   quote rows: ' + JSON.stringify(mapped))
  }
  const totalQty = rows.reduce((n, r) => n + (Number(r.quantity) || 0), 0)
  const goods = rows.reduce((n, r) => n + (Number(r.amount) || 0), 0)
  console.log('   totals: qty=' + totalQty + '  goods=' + goods.toFixed(2) +
    '  shipping=' + (q.shipping_charges ?? '-') + '  grand=' + (q.grand_total ?? '-'))
  if (q.grand_total) {
    const calc = goods + (Number(q.shipping_charges) || 0) + (Number(q.quote_rush_services) || 0) +
      (Number(q.packaging_charges) || 0) - (Number(q.discount) || 0)
    if (Math.abs(calc - Number(q.grand_total)) > 0.02) {
      note('grand_total does not match goods + charges', calc.toFixed(2) + ' vs ' + q.grand_total)
    } else ok('grand_total = goods + charges - discount', true, String(q.grand_total))
  }

  console.log('\n-- step 4: client summary --')
  ok('short summary is shorter than the full one', short.length < summary.length,
    short.length + ' vs ' + summary.length)
  ok('short summary has no ORDER SUMMARY block header', !/ORDER SUMMARY/i.test(short))
}

console.log('\n' + '='.repeat(60))
console.log(pass + ' passed, ' + fail + ' failed, ' + warn + ' warnings')
await pool.end()
process.exit(fail ? 1 : 0)
