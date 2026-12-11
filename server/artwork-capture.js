// Auto-capture chat artworks → PostgreSQL → NextCloud.
// Har image ka number DB trigger deta hai; asli bytes app.customer_artwork.image_data mein
// jate hain (Meta CDN links expire hote hain — PG hi source of truth hai).
// NextCloud mein customer ke bheje files `references/` mein, hamare bheje mockups `sent/` mein.
// Local disk par koi copy nahi.
import pg from 'pg'
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { ncConfigured, ncUploadAndShare, ncShareLink, ncRemotePath, ncEnsureCustomerFolders, ncEnsureFolder, ncGet, ncList, ncPut, ncMove, ncExists, NC_ROOT } from './nextcloud.js'
import { classifyImage } from './artwork-classify.js'
import { classifyImageAI } from './artwork-classify-ai.js'
import { aiConfigured } from './ai.js'

// Client ke bheje (SRC) images ka NextCloud auto-upload DEFAULT band hai — pehle sab
// apne-aap references/ me chale jate the (stickers/junk bhi), jise agent ab Files tab se
// khud SRC/REF/DOCS/TRASH me route karta hai. Hamare bheje mockups (OUT/combo) waise hi
// jate rahenge. Purana behaviour wapas chahiye to env AUTO_NC_PUSH=1 kar do.
const AUTO_NC_PUSH = process.env.AUTO_NC_PUSH === '1'
// 30 Nov 2026 (owner): client files no longer wait in the chat's Files tab — they go straight to
// the Artwork Vault (references/, …-SRC) and are marked there (Vault "Editing mode"). Only chat
// stickers stay held, for the auto-classifier's sticker rule to trash. CHAT_FILES_HOLD=1 = old hold.
const CHAT_FILES_HOLD = process.env.CHAT_FILES_HOLD === '1'

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3, connectionTimeoutMillis: 20000, query_timeout: 60000 })
const SRC_SUBFOLDER = 'references'   // customer ke bheje files (source/reference material)
const OUT_SUBFOLDER = 'sent'         // HUM ne bheje files (mockups, proofs, gang sheets)
const COMBO_SUBFOLDER = 'Combos'     // combined/final combo artwork

// Dono taraf ki files ek hi table mein hain; kis taraf ki hai ye message_ref ke prefix se
// pata chalta hai ('out:' = hamari bheji, 'combo:' = combo). Isse alag column ki zaroorat nahi.
const OUT_REF = 'out:'
const COMBO_REF = 'combo:'
const isOut = (ref) => String(ref || '').startsWith(OUT_REF)
const isCombo = (ref) => String(ref || '').startsWith(COMBO_REF)
export const subfolderForRef = (ref) => isCombo(ref) ? COMBO_SUBFOLDER : isOut(ref) ? OUT_SUBFOLDER : SRC_SUBFOLDER
const kindForRef = (ref) => isCombo(ref) ? 'CMB' : isOut(ref) ? 'OUT' : 'SRC'

async function fetchBytes(url, timeoutMs = 8000) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return null
    return Buffer.from(await res.arrayBuffer())
  } catch { return null }
}

const safeName = (s) => String(s || '').replace(/[^\w\- .]/g, '').replace(/\s+/g, ' ').trim().slice(0, 90)
const extOf = (url, name) => {
  const m = /\.(png|jpe?g|webp|gif)(\?|$)/i.exec(name || '') || /\.(png|jpe?g|webp|gif)(\?|$)/i.exec(url || '')
  return m ? m[1].toLowerCase().replace('jpeg', 'jpg') : 'jpg'
}

// full_name → { first, last } (folder-safe, underscores)
const partSafe = (s) => String(s || '').normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30)
function splitName(full) {
  const parts = String(full || 'Unknown').trim().split(/\s+/).filter(Boolean)
  const first = partSafe(parts[0]) || 'Unknown'
  const last = partSafe(parts.slice(1).join(' '))
  return { first, last }
}

// customer ka STABLE folder: YYMMDD_Firstname_Lastname (YYMMDD = uske pehle message ki date).
// Ek baar bana ke customers.folder par cache; collision -> _2, _3. Kabhi change nahi.
async function folderForCustomer(customerId, fullName) {
  if (!customerId) {
    const { first, last } = splitName(fullName)
    const ymd = new Date().toISOString().slice(2, 10).replace(/-/g, '')
    return `${ymd}_${first}${last ? '_' + last : ''}`
  }
  const ex = await pool.query(`SELECT folder, full_name FROM app.customers WHERE customer_id = $1`, [customerId])
  if (ex.rows[0]?.folder) return ex.rows[0].folder
  const nm = fullName || ex.rows[0]?.full_name
  const d = await pool.query(
    `SELECT to_char(min(m.created_at), 'YYMMDD') ymd
       FROM app.messages m JOIN app.conversations co ON co.conversation_id = m.conversation_id
      WHERE co.customer_id = $1 AND m.direction = 'in'`, [customerId])
  const ymd = d.rows[0]?.ymd || new Date().toISOString().slice(2, 10).replace(/-/g, '')
  const { first, last } = splitName(nm)
  const base = `${ymd}_${first}${last ? '_' + last : ''}`
  let folder = base, n = 1
  while (true) {                                            // collision -> _2, _3
    const clash = await pool.query(`SELECT 1 FROM app.customers WHERE folder = $1 AND customer_id <> $2`, [folder, customerId])
    if (!clash.rowCount) break
    n++; folder = `${base}_${n}`
  }
  await pool.query(`UPDATE app.customers SET folder = $1 WHERE customer_id = $2 AND folder IS NULL`, [folder, customerId])
  const after = await pool.query(`SELECT folder FROM app.customers WHERE customer_id = $1`, [customerId])
  return after.rows[0]?.folder || folder
}

// har folder ka dhaancha ek hi baar banana hai — process ke andar yaad rakho
const foldersReady = new Set()

// ek artwork NextCloud par chadhao + shareable link save karo (best-effort; fail -> pending rehta hai)
export async function pushToNextcloud(row) {
  if (!ncConfigured()) return false
  try {
    const b = row.image_data || (await pool.query(`SELECT image_data FROM app.customer_artwork WHERE artwork_id = $1`, [row.artwork_id])).rows[0]?.image_data
    if (!b) return false
    // pehli baar is customer ka folder chhuo to poora dhaancha bana do
    if (row.folder && !foldersReady.has(row.folder)) {
      await ncEnsureCustomerFolders(row.folder)
      foldersReady.add(row.folder)
    }
    // sirf upload (tez) — share-link alag worker banata hai (rate-limit se bachne ke liye)
    const res = await ncUploadAndShare({ folder: row.folder, subfolder: subfolderForRef(row.message_ref), fileName: `${row.artwork_no}.${row.file_type || 'jpg'}`, bytes: b, share: false })
    if (!res) return false
    // NextCloud pe chala gaya -> PG se bytes HATA do (storage bachane ko). Chat isse ab NextCloud
    // se serve karega (getArtworkFileByName -> ncFetchBytes). nextcloud_url share-worker set karega.
    await pool.query(`UPDATE app.customer_artwork SET upload_status = 'nextcloud_ok', image_data = NULL WHERE artwork_id = $1`, [row.artwork_id])
    if (b && row.artwork_no) ncCacheSet(row.artwork_no, b)   // abhi ke liye cache mein (turant serve ho jaye)
    return true
  } catch (e) { console.warn('[nextcloud] push failed:', e.message); return false }
}

// conversation (uuid ya legacy id) → customer + latest lead
async function resolveContext(convRef) {
  const r = await pool.query(
    `SELECT co.conversation_id, co.customer_id, co.legacy_id, c.full_name, c.client_code, l.lead_id, l.lead_no
       FROM app.conversations co
       LEFT JOIN app.customers c ON c.customer_id = co.customer_id
       LEFT JOIN LATERAL (
         SELECT lead_id, lead_no FROM app.leads
          WHERE conversation_id = co.conversation_id OR conversation_primary_id = co.conversation_id
          ORDER BY created_at DESC LIMIT 1
       ) l ON true
      WHERE co.conversation_id::text = $1 OR co.legacy_id = $1
      LIMIT 1`, [String(convRef)])
  const ctx = r.rows[0] || null

  // Naya customer aur uski pehli image ek saath aate hain, aur customer link write-queue se
  // thodi der baad likha jata hai. Us race mein customer_id abhi NULL hota hai aur file
  // "YYMMDD_Unknown" folder mein chali jati hai. customers.legacy_id hamesha
  // 'cust:' + conversation ki legacy_id hoti hai — usi se seedha customer nikal lo.
  if (ctx && !ctx.customer_id && ctx.legacy_id) {
    const c = await pool.query(
      `SELECT customer_id, full_name, client_code FROM app.customers WHERE legacy_id = $1 LIMIT 1`,
      [`cust:${ctx.legacy_id}`])
    if (c.rows[0]) Object.assign(ctx, c.rows[0])
  }
  return ctx
}

// Artwork number yahin bana lo — DB trigger sab ko '-SRC' de deta hai aur customer ki
// series ka number kharch kar deta hai, jis se references/ mein gaps ban jate hain.
// Trigger sirf tab lagta hai jab artwork_no NULL ho, isliye bhar kar bhejna hi kaafi hai.
//   customer ki file -> AW-<CLIENT>-NNNN-SRC   (series: AW-<CLIENT>)
//   hamari bheji     -> AW-<CLIENT>-NNNN-OUT   (series: AWOUT-<CLIENT>, alag counter)
//   combo/final      -> AW-<CLIENT>-NNNN-CMB   (series: AWCMB-<CLIENT>, alag counter)
async function nextArtworkNo(clientCode, kind = 'SRC') {
  const code = clientCode || 'UNK00'

  // Number kis ka hai: design ka, file ka nahi. AW-<CODE>-<NNNN> ek design ki
  // pehchaan hai aur -SRC/-OUT/-WRK sirf uske marhale. Isliye ek client ke liye
  // ek hi ginti chalti hai. Pehle SRC, OUT aur CMB ki teen alag gintiyan thin,
  // jo teenon isi ek naam ki jagah me likhti thin — do alag design ek hi number
  // par aa sakte the.
  //
  // Aur ginti ka faisla akele CRM ka nahi: Design Studio bhi isi client ke liye
  // number deta hai, aur wo vault me dekh kar sab se bara + 1 leta hai. CRM sirf
  // apni ginti dekhta tha, isliye peechhe reh gaya — 697 me se 203 clients ke
  // liye, kul 1,038 number ka faasla. Us halat me agli CRM file ko aisa number
  // milta jo pehle se kisi aur design ka hai.
  //
  // Ab ginti vault se neeche kabhi nahi reh sakti. Purana kuch badla nahi jata:
  // sirf agla number upar se shuru hota hai.
  const { rows: [used] } = await pool.query(
    `SELECT COALESCE(MAX(NULLIF(split_part(artwork_code, '-', 3), '')::int), 0) AS mx
       FROM artwork_vault_assets
      WHERE artwork_code LIKE $1
        AND split_part(artwork_code, '-', 3) ~ '^[0-9]{4}$'`,
    [`AW-${code}-%`]).catch(() => ({ rows: [{ mx: 0 }] }))   // vault na mile to ginti akeli chalti rahe

  const floor = Number(used?.mx) || 0
  const { rows: [next] } = await pool.query(
    `INSERT INTO app.series_counters (key, value) VALUES ($1, $2 + 1)
       ON CONFLICT (key) DO UPDATE SET value = GREATEST(app.series_counters.value, $2) + 1
     RETURNING value`,
    [`AW-${code}`, floor])

  return `AW-${code}-${String(next.value).padStart(4, '0')}-${kind}`
}

// Ek artwork store karo (dedupe by message_ref). Returns artwork_no ya null.
export async function storeArtwork({ ref, convRef, url, name }) {
  if (!url || !ref) return null
  const dupe = await pool.query(`SELECT 1 FROM app.customer_artwork WHERE message_ref = $1`, [ref])
  if (dupe.rowCount) return null
  const ctx = await resolveContext(convRef)
  const folder = await folderForCustomer(ctx?.customer_id, ctx?.full_name)   // YYMMDD_First_Last
  const buf = await fetchBytes(url)                       // null bhi chalega — record phir bhi banta hai
  const ext = extOf(url, name)
  const artworkNo = await nextArtworkNo(ctx?.client_code, kindForRef(ref))
  // Client-sent (SRC) file: auto-push default OFF -> 'held' (bytes PG me rehte hain preview ke
  // liye; retry-worker 'held' ko chhuta nahi). Hamare bheje (OUT/combo) -> 'pending' -> upload.
  const holdSrc = !isOut(ref) && !isCombo(ref) && !AUTO_NC_PUSH && (CHAT_FILES_HOLD || /^sticker-/i.test(String(name || '')))
  const status = holdSrc ? 'held' : 'pending'
  const ins = await pool.query(
    `INSERT INTO app.customer_artwork
       (lead_id, customer_id, conversation_id, message_ref, folder, file_name, file_type, file_size_bytes, source_url, image_data, artwork_no, upload_status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (message_ref) DO NOTHING
     RETURNING artwork_id, artwork_no`,
    [ctx?.lead_id || null, ctx?.customer_id || null, ctx?.conversation_id || null, ref, folder,
     safeName(name) || null, ext, buf ? buf.length : null, url, buf, artworkNo, status])
  const rec = ins.rows[0]
  if (!rec) return null
  // OUT/combo (hamare bheje mockups/proofs) hamesha NextCloud pe (sent/ subfolder). Client SRC
  // sirf tab jab AUTO_NC_PUSH on ho; warna Files tab se agent manually route karega.
  if (buf && !holdSrc) {
    pushToNextcloud({ artwork_id: rec.artwork_id, artwork_no: rec.artwork_no, folder, file_type: ext, message_ref: ref, image_data: buf }).catch(() => {})
  }
  return rec.artwork_no
}

// Bheji hui file — bytes seedhe (URL se download nahi). PG mein pg_only. Returns artwork_no.
// Chat composer se bheji image/file isi se save hoti hai taaki hum use PG se serve kar sakein.
export async function storeArtworkBytes({ ref, convRef, buffer, fileName, fileType }) {
  if (!buffer || !ref) return null
  const dupe = await pool.query(`SELECT artwork_no FROM app.customer_artwork WHERE message_ref = $1`, [ref])
  if (dupe.rows[0]) return dupe.rows[0].artwork_no
  const ctx = await resolveContext(convRef)
  const folder = await folderForCustomer(ctx?.customer_id, ctx?.full_name)
  const ext = (fileType || '').split('/')[1]?.replace('jpeg', 'jpg') || extOf('', fileName)
  const artworkNo = await nextArtworkNo(ctx?.client_code, kindForRef(ref))
  const ins = await pool.query(
    `INSERT INTO app.customer_artwork
       (lead_id, customer_id, conversation_id, message_ref, folder, file_name, file_type, file_size_bytes, image_data, artwork_no, upload_status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'pending')
     ON CONFLICT (message_ref) DO NOTHING
     RETURNING artwork_id, artwork_no`,
    [ctx?.lead_id || null, ctx?.customer_id || null, ctx?.conversation_id || null, ref, folder,
     safeName(fileName) || null, ext, buffer.length, buffer, artworkNo])
  const rec = ins.rows[0]
  // Bheji file ab NextCloud pe bhi jaati hai (upload hote hi PG se bytes hat jate hain).
  if (rec) pushToNextcloud({ artwork_id: rec.artwork_id, artwork_no: rec.artwork_no, folder, file_type: ext, message_ref: ref, image_data: buffer }).catch(() => {})
  return rec?.artwork_no || artworkNo
}

// RETRY WORKER — pending/nextcloud-less artworks ko NextCloud par chadhata hai (har N min).
// Boot par index.js se ek baar start hota hai; NextCloud configured na ho to kuch nahi karta.
let workerOn = false, workerBusy = false
export function startUploadWorker(intervalMs = 60 * 1000) {
  if (workerOn || !ncConfigured()) return
  workerOn = true
  const drain = async () => {
    if (workerBusy) return
    workerBusy = true
    try {
      let total = 0
      while (true) {
        // select by upload_status (NOT nextcloud_url) — file uploaded but share-link-null bhi 'nextcloud_ok'
        const rows = (await pool.query(
          `SELECT artwork_id, artwork_no, folder, file_type, message_ref FROM app.customer_artwork
            WHERE image_data IS NOT NULL AND upload_status = 'pending'
            ORDER BY created_at DESC LIMIT 20`)).rows
        if (!rows.length) break
        let i = 0
        const oks = await Promise.all(Array.from({ length: 5 }, async () => {   // 5 concurrent
          let ok = 0
          while (i < rows.length) { const r = rows[i++]; if (await pushToNextcloud(r)) ok++ }
          return ok
        }))
        const batchOk = oks.reduce((a, b) => a + b, 0)
        total += batchOk
        console.log(`[nextcloud] uploaded ${batchOk}/${rows.length} (session total ${total})`)
        if (batchOk === 0) break   // pura batch fail -> NextCloud down/creds -> ruk jao (loop se bacho)
        await new Promise((r) => setTimeout(r, 400))   // CRM/poller ko saans lene do (backend responsive rahe)
      }
    } catch (e) { console.warn('[nextcloud] worker error:', e.message) }
    finally { workerBusy = false }
  }
  setInterval(drain, intervalMs)
  setTimeout(drain, 8000)
  console.log('🗂️  NextCloud upload worker started')
}

// SHARE-LINK WORKER — uploaded files ke liye NextCloud shareable link banata hai, DHEERE.
// shareBusy guard: ek waqt me sirf EK tick (warna ticks overlap ho kar NextCloud ko hammer
// karte the aur backend ko dabate the). Throttle (429) aate hi tick ROK do — agli baar retry.
let shareOn = false, shareBusy = false
export function startShareWorker() {
  if (shareOn || !ncConfigured()) return
  shareOn = true
  const tick = async () => {
    if (shareBusy) return               // pichhla tick abhi chal raha -> skip (overlap band)
    shareBusy = true
    try {
      const rows = (await pool.query(
        `SELECT artwork_id, artwork_no, folder, file_type, message_ref FROM app.customer_artwork
          WHERE upload_status = 'nextcloud_ok' AND nextcloud_url IS NULL
          ORDER BY created_at DESC LIMIT 15`)).rows
      let made = 0
      for (const r of rows) {
        const remote = ncRemotePath(r.folder, subfolderForRef(r.message_ref), `${r.artwork_no}.${r.file_type || 'jpg'}`)
        let url = null
        try { url = await ncShareLink(remote) } catch { /* skip */ }
        if (url) {
          await pool.query(`UPDATE app.customer_artwork SET nextcloud_url = $1 WHERE artwork_id = $2`, [url, r.artwork_id])
          made++
          await new Promise((res) => setTimeout(res, 1500))   // gentle rate
        } else {
          break   // throttle/fail -> is tick ko yahin rok do, agla tick 2 min baad retry karega
        }
      }
      if (made) console.log(`[nextcloud] share-links made ${made}`)
    } catch (e) { console.warn('[nextcloud] share worker error:', e.message) }
    finally { shareBusy = false }
  }
  setInterval(tick, 120 * 1000)   // har 2 min ek pass (share-link zaroori nahi, dheere theek)
  setTimeout(tick, 30000)
  console.log('🔗 NextCloud share-link worker started')
}

// SELF-HEAL — capture ke waqt fetchBytes fail ho to row bina bytes ke ban jaati hai
// (image_data NULL). Aisi rows chat mein "broken image" dikhati hain (/api/artwork-file 404).
// Ye worker un rows ko source_url se dobara download karke image_data bhar deta hai — bina
// send/dedup logic ko chhue. Meta CDN link 2-3 hafte mein expire hota hai, isliye backfill
// jitni jaldi ho utni behtar; expire ho chuki links skip ho jati hain (koi harm nahi).
let backfillOn = false, backfillBusy = false
// Ek row ka source_url download karo. { buf } = mil gaya; { gone:true } = link permanently
// expire (Meta CDN 403/404/410) -> dobara mat try karo; kuch nahi = transient, agli baar retry.
async function fetchForBackfill(url, timeoutMs = 8000) {
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, signal: AbortSignal.timeout(timeoutMs) })
    if (res.ok) return { buf: Buffer.from(await res.arrayBuffer()) }
    if ([400, 401, 403, 404, 410].includes(res.status)) return { gone: true }   // link mar chuka
    return {}                                                                     // 5xx/timeout -> transient
  } catch { return {} }
}
export async function backfillMissingBytes(limit = 40) {
  // 'bytes_lost' = source_url expire ho chuka, bytes recover nahi ho sakte -> skip (worker spin na kare)
  const rows = (await pool.query(
    `SELECT artwork_id, source_url FROM app.customer_artwork
      WHERE image_data IS NULL AND source_url IS NOT NULL AND upload_status NOT IN ('bytes_lost', 'nextcloud_ok')
      ORDER BY created_at DESC LIMIT $1`, [limit])).rows
  if (!rows.length) return { seen: 0, fixed: 0, lost: 0 }
  let fixed = 0, lost = 0, i = 0
  await Promise.all(Array.from({ length: 6 }, async () => {   // 6 concurrent downloads
    while (i < rows.length) {
      const r = rows[i++]
      const { buf, gone } = await fetchForBackfill(r.source_url)
      try {
        if (buf && buf.length) {
          await pool.query(
            `UPDATE app.customer_artwork SET image_data = $1, file_size_bytes = $2 WHERE artwork_id = $3`,
            [buf, buf.length, r.artwork_id])
          fixed++
        } else if (gone) {
          await pool.query(`UPDATE app.customer_artwork SET upload_status = 'bytes_lost' WHERE artwork_id = $1`, [r.artwork_id])
          lost++
        }   // transient: kuch mat karo, agli tick retry karegi
      } catch { /* next tick retry karega */ }
    }
  }))
  return { seen: rows.length, fixed, lost }
}
export function startBackfillWorker(intervalMs = 3 * 60 * 1000) {
  if (backfillOn) return
  backfillOn = true
  const tick = async () => {
    if (backfillBusy) return
    backfillBusy = true
    try {
      const { seen, fixed, lost } = await backfillMissingBytes(40)
      if (fixed || lost) console.log(`🖼️  backfill: recovered ${fixed}, gave up on ${lost} (batch ${seen})`)
    } catch (e) { console.warn('[backfill] error:', e.message) }
    finally { backfillBusy = false }
  }
  setTimeout(tick, 15000)
  setInterval(tick, intervalMs)
  console.log('🩹 artwork byte-backfill worker started')
}

// LIVE HOOK — saveMessage se har naye message par (fire-and-forget).
// Dono taraf ki images save hoti hain: customer ki -> references/, hamari -> sent/.
// Meta ke CDN links kuch hafton mein expire ho jate hain, isliye hamare bheje mockups
// ki apni copy bhi rakhni zaroori hai — warna proof-of-design kho jata hai.
export async function captureSourceArtworks(m) {
  const dir = m.dir || m.direction
  if (dir !== 'in' && dir !== 'out') return                 // notes waghera skip
  const atts = (m.attachments || m.extra?.attachments || []).filter((a) => a && a.type === 'image' && a.url)
  const prefix = dir === 'out' ? OUT_REF : ''
  for (let i = 0; i < atts.length; i++) {
    try { await storeArtwork({ ref: `${prefix}${m.id}#${i}`, convRef: m.conversation_id, url: atts[i].url, name: atts[i].name }) }
    catch (e) { console.warn('[artwork] capture failed:', e.message) }
  }
}

// ---- API helpers ----
export async function listArtworks({ lead_id, customer_id, conversation_id, folder, limit = 100 }) {
  const conds = [], vals = []
  if (lead_id) { vals.push(lead_id); conds.push(`lead_id = $${vals.length}`) }
  if (customer_id) { vals.push(customer_id); conds.push(`customer_id = $${vals.length}`) }
  if (conversation_id) { vals.push(conversation_id); conds.push(`conversation_id = $${vals.length}`) }
  if (folder) { vals.push('%' + folder + '%'); conds.push(`folder ILIKE $${vals.length}`) }
  vals.push(Math.min(Number(limit) || 100, 500))
  const r = await pool.query(
    `SELECT artwork_id, artwork_no, folder, file_type, file_size_bytes,
            (image_data IS NOT NULL) AS has_image, nextcloud_url, gdrive_url, upload_status,
            lead_id, customer_id, created_at
       FROM app.customer_artwork
      ${conds.length ? 'WHERE ' + conds.join(' AND ') : ''}
      ORDER BY created_at DESC LIMIT $${vals.length}`, vals)
  return r.rows
}

// NextCloud pe upload hone ke baad bytes PG se hata dete hain (storage bachane ko). Serve karte
// waqt agar image_data NULL ho par row NextCloud pe ho, to WebDAV se bytes laa kar dete hain.
// Chhota in-memory cache taaki baar-baar wahi image NextCloud se na kheenchni pade.
const ncCache = new Map()   // artwork_no -> { buf, at }
const NC_CACHE_MAX = 150, NC_CACHE_TTL = 10 * 60 * 1000
function ncCacheGet(key) {
  const e = ncCache.get(key)
  if (e && Date.now() - e.at < NC_CACHE_TTL) { ncCache.delete(key); ncCache.set(key, e); return e.buf }  // LRU touch
  if (e) ncCache.delete(key)
  return null
}
function ncCacheSet(key, buf) {
  ncCache.set(key, { buf, at: Date.now() })
  while (ncCache.size > NC_CACHE_MAX) ncCache.delete(ncCache.keys().next().value)
}
// Row (folder, message_ref, artwork_no, file_type) se NextCloud path banao aur bytes laao.
async function ncFetchBytes(row) {
  if (!ncConfigured() || !row?.folder || !row?.artwork_no) return null
  const cached = ncCacheGet(row.artwork_no)
  if (cached) return cached
  // routed_sub = manual routing ke baad ka asli subfolder (Artworks/references/Documents);
  // na ho to message_ref se default (references/ ya sent/).
  //
  // Naam bhi row ka apna (`file_name`) jab us me extension ho: route karte waqt file ka
  // suffix bucket ke hisaab se badal jata hai (…-SRC.jpg -> …-REF.jpg) lekin `artwork_no`
  // purana hi rehta hai. Sirf artwork_no se path banane par aisi file kabhi nahi milti thi.
  //
  // Magar hamari BHEJI hui file (Artwork button, sent/) Nextcloud par `artwork_no` ke
  // naam se save hoti hai, jab ke uski row ka `file_name` asli upload ka naam rehta hai
  // ("mockup-L - ….jpg"). Isliye dono naam aazmao: routed file ka apna naam pehle,
  // baaki sab ka artwork_no pehle.
  const byCode = `${row.artwork_no}.${row.file_type || 'jpg'}`
  const byName = (row.file_name && /\.[A-Za-z0-9]+$/.test(row.file_name)) ? row.file_name : null
  const names = [...new Set((row.routed_sub ? [byName, byCode] : [byCode, byName]).filter(Boolean))]
  const sub = row.routed_sub || subfolderForRef(row.message_ref)
  // Intezar file ke apne naap ke hisab se. 4 MB ka PDF NextCloud se 21-35 second me
  // aata hai; purana 30 second ka waqt beech me hi kat jata tha aur chat me file
  // "nahi khulti" thi. Ab har MB par 45 second, kam se kam 30, zyada se zyada 180 —
  // wahi hadd jo neeche bari final files ke liye pehle se hai.
  const mb = Number(row.file_size_bytes || 0) / 1048576
  const waitMs = Math.min(180000, Math.max(30000, Math.round(mb * 45000)))
  for (const named of names) {
    const buf = await ncGet(ncRemotePath(row.folder, sub, named), waitMs)
    if (buf) { ncCacheSet(row.artwork_no, buf); return buf }
  }
  return null
}
// image_data ho to seedhe do; na ho par NextCloud pe ho to wahan se laa ke do.
async function withBytes(row) {
  if (!row) return null
  if (row.image_data) return { artwork_no: row.artwork_no, file_type: row.file_type, image_data: row.image_data }
  const buf = await ncFetchBytes(row)
  return buf ? { artwork_no: row.artwork_no, file_type: row.file_type, image_data: buf } : null
}

export async function getArtworkFile(idOrNo) {
  const r = await pool.query(
    `SELECT artwork_no, file_name, file_type, image_data, folder, message_ref, routed_sub, file_size_bytes FROM app.customer_artwork
      WHERE artwork_id::text = $1 OR artwork_no = $1 LIMIT 1`, [String(idOrNo)])
  return withBytes(r.rows[0])
}

// Chat attachment ka `name` (jaise "image-1793950308252607") se stored bytes dhoondo.
// Facebook ke CDN link 2-3 hafte mein expire ho jate hain — tab chat apni copy maangta hai.
export async function getArtworkFileByName(fileName) {
  // file_name (customer ki bheji, jaise "image-123") YA artwork_no (hamari bheji, "AW-...-OUT") dono match.
  // image_data hone wali row ko pehle (DESC), warna NextCloud-wali row (bytes wahan se aayenge).
  const name = String(fileName)
  const r = await pool.query(
    `SELECT artwork_no, file_name, file_type, image_data, folder, message_ref, routed_sub, file_size_bytes FROM app.customer_artwork
      WHERE (file_name = $1 OR artwork_no = $1)
        AND (image_data IS NOT NULL OR upload_status = 'nextcloud_ok')
      ORDER BY (image_data IS NOT NULL) DESC, created_at DESC LIMIT 1`, [name])
  if (r.rows[0]) return withBytes(r.rows[0])

  // File ho chuki tasveer naam se nahi milti: Files tab me route karte waqt row ka
  // file_name "image-123" se badal kar "AW-JJU01-0244-SRC.jpg" ho jata hai, jab ke
  // chat message me purana hi naam likha rehta hai. Aisi 352 tasveerein Nextcloud
  // par maujood theen aur phir bhi chat me khali dikh rahi theen.
  //
  // Isliye doosri koshish message ke raaste: jis message me ye attachment hai uska
  // `<id>#<index>` hi row ka message_ref hai. Ye sirf chat wale naamon par chalti
  // hai (image-/sticker-), aur tabhi jab pehli koshish khali rahe (~90-160 ms).
  if (!/^(image|sticker)-/i.test(name)) return null
  const byRef = await pool.query(
    `SELECT ca.artwork_no, ca.file_name, ca.file_type, ca.image_data, ca.folder, ca.message_ref, ca.routed_sub, ca.file_size_bytes
       FROM app.messages m
       CROSS JOIN LATERAL jsonb_array_elements(
         CASE WHEN jsonb_typeof(m.attachments) = 'array' THEN m.attachments ELSE '[]'::jsonb END
       ) WITH ORDINALITY att(value, ord)
       JOIN app.customer_artwork ca ON ca.message_ref = (m.extra->>'id') || '#' || (att.ord - 1)
      WHERE m.attachments::text LIKE '%' || $1 || '%'
        AND att.value->>'name' = $1
        AND (ca.image_data IS NOT NULL OR ca.upload_status = 'nextcloud_ok')
      ORDER BY (ca.image_data IS NOT NULL) DESC
      LIMIT 1`, [name])
  return withBytes(byRef.rows[0])
}

// ── Files tab: client-sent files review + manual routing ───────────────────
// Agent har client-bheji file ka preview dekh kar dropdown se decide karta hai ki wo
// NextCloud me kahan jaye. Dropdown -> asli NextCloud subfolder ka mapping:
// SRC aur REF dono aayi hui cheezein hain — jo customer ne bheja. Kaam hum
// Artworks me karte hain (WRK). Design Studio hamesha se yahi maanta tha aur
// SRC ko references me rakhta tha, magar CRM usay Artworks me rakhta raha, to
// ek hi qism ki file do jagah girti thi: 3,642 references me aur 178 Artworks
// me. Ab dono ek baat kehte hain.
const BUCKET_SUB = { SRC: 'references', REF: 'references', DOCS: 'Documents' }
// RECEIVED = jo order customer se mil chuka / de diya gaya. Ye Leads 2.0 ke andar
// nahi jaata: iska apna top-level folder hai, aur uske andar har customer ka apna.
//   receive_customer_orders/<customer folder>/<file>
const RECEIVED_ROOT = 'receive_customer_orders'
const BUCKETS = ['SRC', 'REF', 'DOCS', 'RECEIVED', 'TRASH']

// conv.id (uuid ya legacy) -> asli conversation uuid
async function resolveConvId(convRef) {
  if (!convRef) return null
  const c = await pool.query(
    `SELECT conversation_id FROM app.conversations WHERE conversation_id::text = $1 OR legacy_id = $1 LIMIT 1`,
    [String(convRef)])
  return c.rows[0]?.conversation_id || null
}

// Ek conversation ki CLIENT-bheji files jo abhi FILE karni hain — sirf 'held' (auto-push OFF
// ke baad aayi nayi images jinhe agent ne abhi tak route nahi kiya). Purani already-filed
// files (nextcloud_ok, disconnect se pehle wali) yahan NAHI dikhtin; route karte hi file
// 'nextcloud_ok'/'trashed' ho kar list se hat jaati hai. (Hamare bheje OUT/combo bhi nahi.)
export async function listClientFiles(convRef) {
  const cid = await resolveConvId(convRef)
  if (!cid) return []
  // Customer ki saari tasveerein, chahe kisi bhi chat me aayi hon. Ek hi
  // customer ki do chat aam baat hai (purani band + nayi khuli, ya Messenger
  // aur Instagram alag), aur agent ke liye wo ek hi shakhs hai.
  const cust = (await pool.query(
    `SELECT customer_id FROM app.conversations WHERE conversation_id = $1 LIMIT 1`, [cid]
  )).rows[0]?.customer_id || null

  // `message_ref` wali shart: hamare apne bheje hue mockup/combo yahan nahi
  // aate — ye tab customer ke bheje hue maal ki hai.
  // TRASH nahi aati: wo agent ka faisla hai ke ye kaam ki nahi.
  const r = await pool.query(
    `SELECT artwork_no, file_name, file_type, created_at, routed_bucket, source_url
       FROM app.customer_artwork
      WHERE ${cust ? 'customer_id = $1' : 'conversation_id = $1'}
        AND message_ref NOT LIKE 'out:%' AND message_ref NOT LIKE 'combo:%'
        AND (routed_bucket IS NULL OR routed_bucket <> 'TRASH')
      ORDER BY created_at DESC LIMIT 300`, [cust || cid])
  return r.rows.map((x) => ({
    artwork_no: x.artwork_no,
    name: x.file_name || x.artwork_no,   // preview key
    type: 'image',
    ext: x.file_type || 'jpg',
    time: x.created_at,
    bucket: x.routed_bucket || null,
    // Agar PG wali copy kisi wajah se na dikhe to preview asli pate par gir sake.
    // Iske bina card seedha "Image not available" par chala jata tha, jabki file
    // hamare paas maujood hoti thi.
    url: x.source_url || null,
  }))
}

// Ek file ko chune gaye bucket me NextCloud pe bhejo. Bytes PG me ho to seedhe upload; warna
// (purani references/-wali file) NextCloud ke andar hi MOVE. Phir routing DB me record.
export async function routeFile({ artworkNo, name, bucket, by }) {
  bucket = String(bucket || '').toUpperCase()
  if (!BUCKETS.includes(bucket)) throw new Error('invalid bucket')
  if (!ncConfigured()) throw new Error('NextCloud not configured')
  const key = String(artworkNo || name || '').trim()
  if (!key) throw new Error('file id required')
  const r = await pool.query(
    `SELECT artwork_id, artwork_no, file_name, folder, file_type, message_ref, routed_sub, routed_bucket,
            image_data, (image_data IS NOT NULL) AS has_bytes
       FROM app.customer_artwork
      WHERE artwork_no = $1 OR file_name = $1
      ORDER BY (image_data IS NOT NULL) DESC, created_at DESC LIMIT 1`, [key])
  const row = r.rows[0]
  if (!row) throw new Error('file not found')
  if (!row.folder) throw new Error('file has no client folder')

  const ext = row.file_type || 'jpg'
  // Jo file PEHLE route ho chuki hai uska NextCloud naam `file_name` me hai (route par
  // suffix badal jaata hai, e.g. -SRC -> -DOC). Bina route wali file capture-time naam
  // `<artwork_no>.<ext>` se padi hoti hai. Purana code hamesha artwork_no lagata tha, isliye
  // dobara route karne par source path galat banta tha aur MOVE fail ho jaata tha.
  const curFileName = (row.routed_bucket && row.file_name && /\.[^.]+$/.test(row.file_name))
    ? row.file_name
    : `${row.artwork_no}.${ext}`
  const curSub = row.routed_sub || subfolderForRef(row.message_ref)
  const curPath = ncRemotePath(row.folder, curSub, curFileName)   // NC_ROOT/<folder>/<sub>/<file>
  const rootParts = NC_ROOT.split('/').filter(Boolean)

  // RECEIVED -> receive_customer_orders/<customer>/<file>
  // TRASH ki tarah Leads 2.0 ke bahar, par file ka naam badalne ke bajaye customer
  // ka apna folder banta hai — taaki ek nazar me dikhe kis customer ka kya mila.
  if (bucket === 'RECEIVED') {
    await ncEnsureFolder([RECEIVED_ROOT, row.folder])
    const target = `${RECEIVED_ROOT}/${row.folder}/${curFileName}`
    const ok = row.has_bytes
      ? await ncPut(target, row.image_data)
      : (await ncMove(curPath, target) || await ncExists(target))
    if (!ok) throw new Error(`received move failed (${curFileName})`)
    await pool.query(
      `UPDATE app.customer_artwork SET routed_bucket='RECEIVED', routed_sub=$3, routed_at=now(),
              routed_by=$2, upload_status='nextcloud_ok' WHERE artwork_id=$1`,
      [row.artwork_id, by || null, `${RECEIVED_ROOT}/${row.folder}`])
    ncCache.delete(row.artwork_no)
    return { ok: true, bucket, remote: target }
  }

  // TRASH -> top-level `trash/` folder (Leads 2.0 ke bahar), file naam client-prefixed.
  if (bucket === 'TRASH') {
    await ncEnsureFolder(['trash'])
    const target = `trash/${row.folder}__${curFileName}`
    const ok = row.has_bytes ? await ncPut(target, row.image_data) : (await ncMove(curPath, target) || await ncExists(target))
    if (!ok) throw new Error(`trash move failed (${curFileName})`)
    await pool.query(
      `UPDATE app.customer_artwork SET routed_bucket='TRASH', routed_sub=NULL, routed_at=now(),
              routed_by=$2, upload_status='trashed', image_data=NULL WHERE artwork_id=$1`,
      [row.artwork_id, by || null])
    ncCache.delete(row.artwork_no)
    return { ok: true, bucket, remote: target }
  }

  // SRC/REF/DOCS -> Leads 2.0/<folder>/<Artworks|references|Documents>/<file>
  // Rename the file's suffix to MATCH the chosen bucket so the Vault shows the right type.
  // (Bug: every file was named '-SRC' at capture, so files routed to references stayed '-SRC'.)
  const SUFFIX = { SRC: 'SRC', REF: 'REF', DOCS: 'DOC' }
  const baseNo = String(row.artwork_no).replace(/-(SRC|OUT|CMB|REF|DOC)$/i, '')
  const newFileName = `${baseNo}-${SUFFIX[bucket]}.${ext}`
  const sub = BUCKET_SUB[bucket]
  await ncEnsureFolder([...rootParts, row.folder, sub])
  const target = ncRemotePath(row.folder, sub, newFileName)
  if (row.has_bytes) {
    if (!(await ncPut(target, row.image_data))) throw new Error('upload failed')
  } else if (curPath !== target) {
    // MOVE fail hua lekin file pehle se target par maujood hai -> kaam ho chuka, error mat do.
    if (!(await ncMove(curPath, target)) && !(await ncExists(target))) throw new Error(`move failed (${curFileName} -> ${sub}/${newFileName})`)
  }
  // remember this decision by content hash → identical files auto-file next time (learning)
  if (row.image_data) {
    try {
      const sha = createHash('sha256').update(row.image_data).digest('hex')
      await pool.query(`INSERT INTO app.artwork_route_memory (sha256,bucket,decided_by) VALUES ($1,$2,$3)
        ON CONFLICT (sha256) DO UPDATE SET bucket=EXCLUDED.bucket, decided_by=EXCLUDED.decided_by, decided_at=now()`,
        [sha, bucket, by || null])
    } catch { /* non-fatal */ }
  }
  await pool.query(
    `UPDATE app.customer_artwork SET routed_bucket=$2, routed_sub=$3, file_name=$5, routed_at=now(),
            routed_by=$4, upload_status='nextcloud_ok', image_data=NULL WHERE artwork_id=$1`,
    [row.artwork_id, bucket, sub, by || null, newFileName])
  ncCache.delete(row.artwork_no)
  return { ok: true, bucket, remote: target, file_name: newFileName }
}

// ── Auto-classifier worker ───────────────────────────────────────────────────
// New un-routed customer images (bytes held in PG) → classify locally (free):
//   1) exact content seen before (route memory) → auto-file to the remembered bucket
//   2) high-confidence complete artwork → auto-file to SRC (Artworks)
//   3) anything else → save a SUGGESTION only; the agent confirms in the Files tab
//      (never auto-misfiles). `notify` (from index.js) pings the chat for review.
// Kitne yaqeen par bina pooche file karein. 0.80 is liye ke model ko saaf
// kaha gaya hai: do khaane bahas-talab hon to 0.7 se neeche raho.
const AI_AUTO_AT = 0.80
let aiFails = 0, aiPausedTill = 0
const aiUsable = () => aiConfigured() && Date.now() >= aiPausedTill

export async function classifyNewArtworks(notify, limit = 8) {
  if (!ncConfigured()) return { done: 0 }
  const { rows } = await pool.query(
    `SELECT artwork_id, artwork_no, conversation_id, file_name, image_data
       FROM app.customer_artwork
      WHERE routed_bucket IS NULL AND classified_at IS NULL AND image_data IS NOT NULL
      ORDER BY created_at DESC LIMIT $1`, [limit])
  let auto = 0, review = 0
  for (const r of rows) {
    let suggestion = null, reason = '', decided = null
    try {
      const sha = createHash('sha256').update(r.image_data).digest('hex')
      const mem = (await pool.query(`SELECT bucket FROM app.artwork_route_memory WHERE sha256=$1`, [sha])).rows[0]
      if (mem) { decided = mem.bucket; reason = 'seen before (memory)' }
      // Meta khud batata hai ke ye sticker hai. Agent ki chhanti me 87 sticker
      // TRASH me gaye aur SRC/REF/DOCS me ek bhi nahi — is liye ye pakka hai.
      else if (/^sticker-/i.test(String(r.file_name || ''))) { decided = 'TRASH'; reason = 'chat sticker' }
      else if (aiUsable()) {
        const c = await classifyImageAI(r.image_data)
        if (/AI error/.test(c.reason || '')) {
          if (++aiFails >= 5) { aiPausedTill = Date.now() + 10 * 60 * 1000; aiFails = 0 }
        } else aiFails = 0
        suggestion = c.type === 'UNSURE' ? null : c.type
        reason = c.reason
        if (c.type !== 'UNSURE' && c.confidence >= AI_AUTO_AT) decided = c.type
      } else {
        // Dekhne wala model na ho to sirf mashwara. Pixel ginti par bina pooche
        // file karna naap kar dekha ja chuka hai: agent ki phenki hui 40 me se
        // 26 ko ye "SRC" kehta hai. Mashwara dena theek hai, file karna nahi.
        const c = await classifyImage(r.image_data)
        suggestion = c.type === 'UNSURE' ? null : c.type
        reason = `${c.reason} (pixels only — AI off)`
      }
    } catch (e) { reason = 'classify error: ' + e.message }

    if (decided) {
      try { await routeFile({ artworkNo: r.artwork_no, bucket: decided, by: 'auto-classifier' }); auto++; continue }
      catch { /* fall back to suggestion */ }
    }
    // save suggestion, mark classified so we don't reprocess; ping chat for the agent
    await pool.query(`UPDATE app.customer_artwork SET suggested_bucket=$2, class_reason=$3, classified_at=now() WHERE artwork_id=$1`,
      [r.artwork_id, suggestion, reason])
    review++
    try { notify && notify({ conversationId: r.conversation_id, artwork_no: r.artwork_no, suggestion, reason }) } catch { /* ignore */ }
  }
  return { done: rows.length, auto, review }
}

export function startAutoClassifier(notify, intervalMs = 45 * 1000) {
  setInterval(() => classifyNewArtworks(notify).catch((e) => console.warn('[auto-classify]', e.message)), intervalMs)
  console.log('🎨 Artwork auto-classifier started (free/local — SRC/DOCS/REF suggest + learn)')
}

// ── Lead Artwork panel — a customer's FINAL artworks from NextCloud + thumbnails ──
const LA_IMG = /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i
const isFinalName = (n) => /fnla|final|fnl|cmb/i.test(n)

// Design Studio jo banata hai wo customer ke folder me alag-alag jagah jaata hai:
// Artwork Editor -> Artworks, Mockup Preview -> Mockups, Gang Sheet -> Gangsheets.
// CRM pehle sirf Artworks padhta tha, isliye mockup aur gang sheet yahan kabhi
// nazar nahi aate the.
const LA_SUBS = ['Artworks', 'Mockups', 'Gangsheets', 'references']

// Thumbnail sirf in folders ke liye banate hain. references me hazaron source
// files hain; un sab ke thumbnail ek saath maangna NextCloud par wahi bojh dal
// deta jo pehle backend ko bitha chuka hai. Jo pehle se bane hue hain wo phir
// bhi dikhte hain — ye sirf naye banane par pabandi hai.
const LA_THUMB_SUBS = new Set(['Artworks', 'Mockups', 'Gangsheets'])

// Naam ka aakhri hissa hi marhala batata hai: AW-<CODE>-<NNNN>-<TYPE><VV>.
// Version ka number hata kar sirf qism bachti hai (WRK01 -> WRK).
function stageOf(fileName) {
  const m = String(fileName || '').replace(/\.[^.]+$/, '').match(/-([A-Z]+?)(\d{1,2})?$/i)
  return m ? m[1].toUpperCase() : ''
}
// Thumbnails chhoti (~30KB) hain par NextCloud ka round-trip slow (~1.3s), isliye
// unhe der tak aur zyada tadaad me memory me rakho — dobara kholne par turant.
const laThumbCache = new Map()   // folder|file -> { buf, at }
const LA_TTL = 12 * 60 * 60 * 1000, LA_MAX = 1500
const safeSeg = (s) => !!s && !/[\\/]|\.\./.test(s)
// Thumbnail ka naam artwork ke type-suffix ki JAGAH lagta hai (routing wali convention):
//   AW-BW01-0001-FNLA.png     -> AW-BW01-0001-THUMB.jpg
//   AW-BWY01-0001-SRC.jpg     -> AW-BWY01-0001-THUMB.jpg
// NextCloud ka duplicate marker " (1)" bacha rehta hai warna do artwork ek hi THUMB par
// aa kar ek doosre ko overwrite kar dete.
const THUMB_SUFFIX_RE = /^(.*?)-(?:SRC|OUT|CMB|REF|DOCS?|FNLA?|FINAL)(\s*\(\d+\))?$/i
const thumbNameOf = (file) => {
  const base = file.replace(/\.[^.]+$/, '')
  const m = THUMB_SUFFIX_RE.exec(base)
  return `${m ? m[1] + (m[2] || '') : base}-THUMB.jpg`
}
const laBuilding = new Map()      // folder|file -> Promise (dedupe concurrent builds)
const laFetching = new Map()      // folder|file -> Promise (dedupe concurrent THUMB fetches)
const laGenFolders = new Set()    // folders whose thumbs are being generated in the background
const laListCache = new Map()     // folder -> { at, artworks } (dobara kholne par turant)
const LA_LIST_TTL = 3 * 60 * 1000

// Har folder ke Thumbnails/ me ek chhoti sidecar: original artwork ke pixel dimensions +
// byte size (thumbnail banate waqt free me mil jaate hain — panel me dikhane ke liye).
const LA_META = '_meta.json'
async function readThumbMeta(folder) {
  const buf = await ncGet(ncRemotePath(folder, 'Thumbnails', LA_META), 15000)
  if (!buf) return {}
  try { return JSON.parse(buf.toString('utf8')) || {} } catch { return {} }
}
async function noteThumbMeta(folder, file, info) {
  try {
    const meta = await readThumbMeta(folder)
    meta[file] = info
    await ncPut(ncRemotePath(folder, 'Thumbnails', LA_META), Buffer.from(JSON.stringify(meta), 'utf8'))
  } catch { /* sidecar best-effort — thumbnail phir bhi kaam karta hai */ }
}

// List a customer's final artworks (NextCloud Leads 2.0/<folder>/Artworks). Finals (FNLA) first.
// Each artwork carries `has_thumb` (its <base>-THUMB.jpg already exists in <folder>/Thumbnails).
// Any missing thumbnails are generated + saved in the BACKGROUND so the panel fills in on its own.
export async function leadArtworks(convRef) {
  if (!ncConfigured()) return { folder: null, artworks: [], reason: 'nextcloud not configured' }
  const ctx = await resolveContext(convRef)
  const folder = (ctx && (ctx.customer_id || ctx.full_name)) ? await folderForCustomer(ctx.customer_id, ctx.full_name) : null
  if (!folder) return { folder: null, artworks: [], reason: 'no client folder' }
  const hit = laListCache.get(folder)
  if (hit && Date.now() - hit.at < LA_LIST_TTL) return { folder, artworks: hit.artworks }

  // Saare NextCloud calls SAATH me — ek-ke-baad-ek karne par ~3.5s lag jaate the.
  const [subLists, thumbEntries, meta] = await Promise.all([
    Promise.all(LA_SUBS.map((sub) => ncList(`${NC_ROOT}/${folder}/${sub}`))),
    ncList(`${NC_ROOT}/${folder}/Thumbnails`),
    readThumbMeta(folder),
  ])

  // Ek hi naam do folder me mile to pehla jeetta hai — warna panel me wahi file
  // do baar dikhti.
  const seen = new Set()
  const imgs = []
  LA_SUBS.forEach((sub, i) => {
    for (const e of subLists[i]) {
      if (e.isDir || !LA_IMG.test(e.name) || seen.has(e.name)) continue
      seen.add(e.name)
      imgs.push({ ...e, sub })
    }
  })
  imgs.sort((a, b) => (isFinalName(b.name) - isFinalName(a.name)) || a.name.localeCompare(b.name))
  const thumbs = new Set(thumbEntries.map((e) => e.name))
  const artworks = imgs.map((e) => {
    const m = meta[e.name] || {}
    return {
      name: e.name, final: isFinalName(e.name),
      stage: stageOf(e.name), sub: e.sub,
      artwork_no: e.name.replace(/\.[^.]+$/, ''),
      thumb_name: thumbNameOf(e.name),                  // <base>-THUMB.jpg — yahi file panel me dikhti hai
      has_thumb: thumbs.has(thumbNameOf(e.name)),
      // Row THUMB ki hai — isliye JPEG thumbnail ka apna size/pixels dikhate hain...
      thumb_width: m.tw || null, thumb_height: m.th || null, thumb_size: m.tsize || null,
      // ...aur original final file ka size/pixels sirf reference ke liye (tooltip).
      src_width: m.w || null, src_height: m.h || null, src_size: e.size || m.size || 0,
    }
  })
  laListCache.set(folder, { at: Date.now(), artworks })
  const missing = artworks.filter((a) => !a.has_thumb && LA_THUMB_SUBS.has(a.sub)).map((a) => a.name)
  if (missing.length) ensureThumbsInBackground(folder, missing)   // fire-and-forget
  for (const a of artworks) {                                     // ready thumbs ko memory me garam karo
    if (a.has_thumb) leadArtworkThumb(folder, a.name, { build: false }).catch(() => {})
  }
  return { folder, artworks }
}

// Generate the missing thumbnails for a folder one-by-one (never in parallel — the slow
// NextCloud would choke on several 15MB+ downloads at once). Guarded per folder.
// Ek baar me itne hi banao. Kuch customers ke 120+ artworks hain; sab ek saath
// banane ka matlab hai ghanton NextCloud se 20MB files kheenchte rehna aur baaki
// sab ko atkana. Baaki agli baar panel khulne par ya sweep me ban jaate hain.
const LA_GEN_BATCH = 20

function ensureThumbsInBackground(folder, files) {
  if (laGenFolders.has(folder)) return
  laGenFolders.add(folder)
  const batch = files.slice(0, LA_GEN_BATCH)
  ;(async () => {
    for (const f of batch) { try { await leadArtworkThumb(folder, f, { build: true }) } catch { /* skip */ } }
    if (files.length > batch.length) console.log(`[thumbs] ${folder}: ${batch.length} done, ${files.length - batch.length} left for next time`)
  })().finally(() => laGenFolders.delete(folder))
}

// A ~360px JPEG thumbnail for one artwork file. The thumbnail is SAVED as a real
// file at <folder>/Thumbnails/<base>-THUMB.jpg (base = the artwork name without its
// extension) so it is served straight from there next time (small file — the heavy
// original download is skipped). In-memory cache sits in front of both.
//   build=false (endpoint path): only serve an already-made thumbnail; never do the
//     slow (15-40s) build inside a request — that leaves the browser <img> hanging.
//   build=true  (background job): build from the original + save the THUMB file.
// Bara kar ke dekhne wala render (1600px). Thumbnail chhoti hai aur asli file
// bohat bari; ye beech ka hai. Memory me thori der — ek hi tasveer baar baar
// kholne par NextCloud se dobara nahi utarti.
const laWebCache = new Map()      // folder|file -> { buf, mime, at }
const LA_WEB_TTL = 30 * 60 * 1000, LA_WEB_MAX = 40
export async function leadArtworkWeb(folder, file) {
  if (!ncConfigured() || !safeSeg(folder) || !safeSeg(file)) return null
  const key = `${folder}|${file}`
  const c = laWebCache.get(key)
  if (c && Date.now() - c.at < LA_WEB_TTL) { laWebCache.delete(key); laWebCache.set(key, c); return c }

  let bytes = null
  for (const sub of LA_SUBS) {
    bytes = await ncGet(ncRemotePath(folder, sub, file), 180000)
    if (bytes) break
  }
  if (!bytes) return null

  let out
  try {
    const img = sharp(bytes, { failOn: 'none', limitInputPixels: 0 })
    const meta = await img.metadata()
    // Shafaaf rehne do — safed bhar dene se agent ko background ka pata hi na chale.
    const keepAlpha = meta.hasAlpha && meta.format === 'png'
    const buf = await img.resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
      [keepAlpha ? 'png' : 'jpeg'](keepAlpha ? { compressionLevel: 8 } : { quality: 84 })
      .toBuffer()
    out = { buf, mime: keepAlpha ? 'image/png' : 'image/jpeg', at: Date.now() }
  } catch {
    out = { buf: bytes, mime: 'application/octet-stream', at: Date.now() }   // jo mila wahi bhej do
  }
  laWebCache.set(key, out)
  while (laWebCache.size > LA_WEB_MAX) laWebCache.delete(laWebCache.keys().next().value)
  return out
}

export async function leadArtworkThumb(folder, file, { build = true } = {}) {
  if (!ncConfigured() || !safeSeg(folder) || !safeSeg(file)) return null
  const key = `${folder}|${file}`
  const c = laThumbCache.get(key)
  if (c && Date.now() - c.at < LA_TTL) { laThumbCache.delete(key); laThumbCache.set(key, c); return c.buf }

  const thumbPath = ncRemotePath(folder, 'Thumbnails', thumbNameOf(file))
  let pending = laFetching.get(key)                    // already generated? serve it (fast)
  if (!pending) { pending = ncGet(thumbPath).finally(() => laFetching.delete(key)); laFetching.set(key, pending) }
  const existing = await pending
  if (existing) {
    laThumbCache.set(key, { buf: existing, at: Date.now() })
    while (laThumbCache.size > LA_MAX) laThumbCache.delete(laThumbCache.keys().next().value)
    return existing
  }
  if (!build) return null                              // endpoint: don't build synchronously

  if (laBuilding.has(key)) return laBuilding.get(key)  // a build is already running — reuse it
  const p = (async () => {
    // File Artworks, Mockups ya Gangsheets — kisi me bhi ho sakti hai. Endpoint
    // ko sirf naam pata hota hai, isliye teenon dekh lo; pehli jo mile wahi hai.
    let bytes = null
    for (const sub of LA_SUBS) {
      bytes = await ncGet(ncRemotePath(folder, sub, file), 180000)   // big finals: long timeout
      if (bytes) break
    }
    if (!bytes) return null
    let buf, thumbInfo = null, dims = null
    try {
      const out = await sharp(bytes, { failOn: 'none', limitInputPixels: 0 }).flatten({ background: '#ffffff' })
        .resize(360, 360, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 72 })
        .toBuffer({ resolveWithObject: true })
      buf = out.data
      thumbInfo = { tw: out.info.width, th: out.info.height, tsize: out.info.size }   // JPEG thumbnail ka apna size
    } catch { return null }
    try { const md = await sharp(bytes, { limitInputPixels: 0 }).metadata(); dims = { w: md.width || null, h: md.height || null } } catch { /* no dims */ }
    try {                                              // save the THUMB file (best-effort)
      await ncEnsureFolder([...NC_ROOT.split('/').filter(Boolean), folder, 'Thumbnails'])
      await ncPut(thumbPath, buf)
      await noteThumbMeta(folder, file, { ...(dims || {}), size: bytes.length, ...thumbInfo })
      laListCache.delete(folder)                       // has_thumb ab badal gaya — listing refresh ho
    } catch { /* couldn't persist — memory cache still serves this session */ }
    laThumbCache.set(key, { buf, at: Date.now() })
    while (laThumbCache.size > LA_MAX) laThumbCache.delete(laThumbCache.keys().next().value)
    return buf
  })()
  laBuilding.set(key, p)
  try { return await p } finally { laBuilding.delete(key) }
}

// For one folder: find artworks in Artworks/ that don't yet have a THUMB in Thumbnails/,
// and generate them (sequential, guarded). Called by the sweep and on panel open.
async function generateMissingThumbs(folder) {
  const arts = (await ncList(`${NC_ROOT}/${folder}/Artworks`)).filter((e) => !e.isDir && LA_IMG.test(e.name))
  if (!arts.length) return
  arts.sort((a, b) => (isFinalName(b.name) - isFinalName(a.name)) || a.name.localeCompare(b.name))  // finals first
  const thumbs = new Set((await ncList(`${NC_ROOT}/${folder}/Thumbnails`)).map((e) => e.name))
  const missing = arts.filter((a) => !thumbs.has(thumbNameOf(a.name))).map((a) => a.name)
  if (missing.length) ensureThumbsInBackground(folder, missing)
}

// ── Auto-thumbnail sweep ─────────────────────────────────────────────────────
// Finals ko team seedhe NextCloud (vault) me upload karti hai — CRM ko upload event
// nahi milta. Isliye har ~10 min me `Leads 2.0` list karte hain; NextCloud parent
// folder ka mtime bacche badalne par update karta hai, to sirf NAYE/CHANGED folders
// ke Artworks scan karke missing THUMB auto-generate + save karte hain.
const laFolderMtime = new Map()   // folder -> last-seen mtime
let laSweepBaselined = false

async function thumbnailSweep() {
  if (!ncConfigured()) return
  const folders = (await ncList(NC_ROOT)).filter((e) => e.isDir)
  const changed = []
  for (const f of folders) {
    if (laFolderMtime.get(f.name) !== f.mtime) { changed.push(f.name); laFolderMtime.set(f.name, f.mtime) }
  }
  if (!laSweepBaselined) { laSweepBaselined = true; return }   // first run: baseline only (no mass scan)
  for (const folder of changed) {
    try { await generateMissingThumbs(folder) } catch { /* skip this folder */ }
  }
}

export function startThumbnailSweep(intervalMs = 10 * 60 * 1000) {
  if (!ncConfigured()) return
  const run = () => thumbnailSweep().catch((e) => console.warn('[thumb-sweep]', e.message))
  setTimeout(run, 60 * 1000)          // first pass ~1 min after boot (baseline)
  setInterval(run, intervalMs)
  console.log('🖼️ Thumbnail sweep started — new finals get a THUMB automatically')
}

// ── Chat Artwork picker — kisi bhi vault path ka thumbnail / web-size image ──────
// Ye jaan-boojh kar NextCloud me kuch SAVE nahi karte: `<folder>/Thumbnails/` me likhna
// Design Studio ke vault me extra rows bana deta hai. Sirf memory cache. Jo THUMB pehle
// se bana hua hai (Artworks/ ke liye) use fast-path me reuse kar lete hain.
const vaCache = new Map()      // path|max -> { buf, at }
const vaInflight = new Map()
const VA_TTL = 6 * 60 * 60 * 1000, VA_MAX = 400
const NC_PREFIX = `${NC_ROOT}/`

// Path sirf hamare vault root ke andar ka ho — aur koi traversal na ho.
export const safeVaultPath = (p) => {
  const s = String(p || '')
  const BACKSLASH = String.fromCharCode(92)
  return s.startsWith(NC_PREFIX) && !s.includes('..') && s.indexOf(BACKSLASH) === -1 ? s : null
}

// keepAlpha: jo tasveer CUSTOMER ko jaati hai us ke liye.
//
// Cutout artwork ka background shafaaf hota hai. JPEG me shafaaf pixel hota hi
// nahi, isliye usay safed bhar kar bheja jaata tha — customer ko design ke
// peeche safed daba dikhta, aur DTF me wahi daba chhap jaata. Grid ka thumbnail
// phir bhi JPEG rehta hai: wo safed panel par baithta hai aur halka rehna
// chahiye.
//
// Har PNG ko PNG bhejna bhi theek nahi — jo pehle se thos hai wo JPEG me chand
// sau KB ka hai aur PNG me kai MB. Isliye faisla channel se nahi, asal pixel se
// hota hai: sharp ka isOpaque batata hai ke koi pixel waqai shafaaf hai bhi ya
// nahi.
async function vaultRender(path, max, quality, keepAlpha = false) {
  const p = safeVaultPath(path)
  if (!p || !ncConfigured()) return null
  const key = `${p}|${max}`
  const c = vaCache.get(key)
  if (c && Date.now() - c.at < VA_TTL) { vaCache.delete(key); vaCache.set(key, c); return c }
  if (vaInflight.has(key)) return vaInflight.get(key)

  const job = (async () => {
    // Fast path: Artworks/ ki file ka THUMB pehle se saved hai to wahi de do.
    if (max <= 360) {
      const m = /^(.*)\/Artworks\/([^/]+)$/.exec(p)
      if (m) {
        const saved = await ncGet(`${m[1]}/Thumbnails/${thumbNameOf(m[2])}`, 20000)
        if (saved) return { buf: saved, mime: 'image/jpeg' }
      }
    }
    const bytes = await ncGet(p, 180000)
    if (!bytes) return null
    try {
      if (keepAlpha) {
        let seeThrough = false
        try {
          const st = await sharp(bytes, { failOn: 'none', limitInputPixels: 0 }).stats()
          seeThrough = st.isOpaque === false
        } catch { /* padha na ja saka -> JPEG hi sahi, purana bartav */ }
        if (seeThrough) {
          return {
            buf: await sharp(bytes, { failOn: 'none', limitInputPixels: 0 })
              .resize(max, max, { fit: 'inside', withoutEnlargement: true })
              .png({ compressionLevel: 9, palette: true }).toBuffer(),
            mime: 'image/png',
          }
        }
      }
      return {
        buf: await sharp(bytes, { failOn: 'none', limitInputPixels: 0 }).flatten({ background: '#ffffff' })
          .resize(max, max, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality }).toBuffer(),
        mime: 'image/jpeg',
      }
    } catch { return null }
  })()
  vaInflight.set(key, job)
  try {
    const out = await job
    if (out?.buf) {
      vaCache.set(key, { ...out, at: Date.now() })
      while (vaCache.size > VA_MAX) vaCache.delete(vaCache.keys().next().value)
    }
    return out
  } finally { vaInflight.delete(key) }
}

export const vaultThumb = (path) => vaultRender(path, 360, 72)            // picker grid
export const vaultWeb = (path) => vaultRender(path, 1600, 85, true)      // customer ko bhejne ke liye

// Conversation -> uska NextCloud client folder (vault query ke liye).
export async function folderForConversation(convRef) {
  const ctx = await resolveContext(convRef)
  if (!ctx || !(ctx.customer_id || ctx.full_name)) return null
  return await folderForCustomer(ctx.customer_id, ctx.full_name)
}
