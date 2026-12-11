// ============================================================
// Vault bridge — CRM ka Design Studio se raabta.
//
// Bilkul usi tarz par jaise Printshop ka bridge (printshop.bridge.js): CRM apni
// screen dikhata hai, magar kaam Design Studio/Printshop ke apne code se hota
// hai. Yahan hum ek bhi vault rule dobara nahi likhte — na naam ka standard,
// na lifecycle, na NextCloud ka folder — sirf aage pohonchate hain.
//
// Raasta:
//   CRM page  →  /api/ds-vault/central-artwork.php?action=…
//             →  Design Studio: api/central-artwork.php   (host:8095)
//             →  Printshop:     /api/artworks/studio/…    (HS256 token)
//             →  artwork_vault_assets + NextCloud "Leads 2.0/<folder>/"
//
// Design Studio ka PHP hi token sign karta hai (PRINTSHOP_JWT_SECRET uske paas
// hai), is liye CRM ko wo secret rakhne ki zaroorat NAHI — ek kam jagah jahan
// se secret leak ho sakta tha. Aur isi wajah se dono app ek hi file dekhte
// hain: CRM me upload karo to Design Studio me foran, aur ulta bhi.
//
// Ye ek SEEDHA proxy hai, action-dar-action nakal nahi. Design Studio kal koi
// naya action jode ya kisi ka jawab badle, CRM apne aap saath chalega.
// ============================================================
import { Router } from 'express'
import { Readable } from 'node:stream'
import jwt from 'jsonwebtoken'
import { query as dbQuery } from './db.js'

// Design Studio container (dtfmockupcreater-app-1) host par 8095 pe khula hai.
// Bridge usay container-naam se nahi dekh sakta (alag compose project), is liye
// host.docker.internal — wahi raasta jo compose me extra_hosts deta hai.
const DS_BASE = (process.env.DESIGN_STUDIO_INTERNAL_URL || 'http://host.docker.internal:8095').replace(/\/+$/, '')
const DS_API = `${DS_BASE}/api/central-artwork.php`
// Design Studio ka Nextcloud vault (20 Nov 2026): data seedha Nextcloud se, Printshop
// sirf design. Lead panel ka "Customer Vault" isi se customer ka folder parhta hai.
const DS_SCRIPTS = { 'central-artwork.php': DS_API, 'nc-vault.php': `${DS_BASE}/api/nc-vault.php` }

// Design Studio ki .htaccess scrapers ko User-Agent se rokti hai, aur us list me
// "curl", "fetch", "node-fetch", "axios", "bot" waghera hain. Node ka default UA
// us jaal me aa sakta hai, is liye apna saaf naam bhejte hain.
const UA = 'Decoinks-CRM-Vault-Bridge/1.0'

// Jo headers upar se aaye, un me se sirf ye aage bhejne layak hain.
const PASS_UP = ['content-type', 'if-none-match', 'if-modified-since', 'accept']
const PASS_DOWN = ['content-type', 'content-length', 'etag', 'last-modified', 'cache-control', 'content-disposition']

export function dsVaultRoutes({ authRequired, guard, deleteGuard } = {}) {
  const router = Router()

  // Tasveer ek <img> tag maangta hai, aur browser us par Authorization header
  // nahi bhej sakta. Is liye CRM ka token query me bhi qubool hai (?ct=…) —
  // wahi tareeqa jo CRM khud /api/stream aur /api/artwork-file par use karta
  // hai. Token phir bhi usi JWT_SECRET se verify hota hai.
  const JWT_SECRET = process.env.JWT_SECRET || 'technocas-dev-secret-change-in-prod'
  const auth = (req, res, next) => {
    const header = req.headers.authorization || ''
    const token = header.startsWith('Bearer ') ? header.slice(7) : (req.query.ct ? String(req.query.ct) : null)
    if (!token) return res.status(401).json({ error: 'Missing token' })
    try { req.user = jwt.verify(token, JWT_SECRET); return next() }
    catch { return res.status(401).json({ error: 'Invalid token' }) }
    // authRequired yahan jaan-boojh kar istemal nahi hota: wo sirf header
    // parhta hai, aur thumbnail ko query chahiye. Secret aur verify wahi hai.
  }

  // 25 Nov 2026: token ke baad page:ds-vault ki jaanch (guard standalone host deta hai — permissions.js).
  const pageGuard = guard || ((_req, _res, next) => next())

  // A file marked in the Vault is renamed in Nextcloud (…-SRC.jpg -> …-REF.jpg). The chat serves
  // client pictures from Nextcloud by the row's own name, so point the row at the new name.
  const NC_ROOT_DIR = process.env.NEXTCLOUD_ROOT || 'Leads 2.0'
  const followRenames = async (files) => {
    for (const f of Array.isArray(files) ? files : []) {
      const from = String(f?.path_from || '').split('/')
      const to = String(f?.path_to || '').split('/')
      if (from.length < 4 || from[0] !== NC_ROOT_DIR) continue
      const folder = from[1], sub = from.slice(2, -1).join('/'), oldName = from[from.length - 1], newName = to[to.length - 1]
      if (!newName || newName === oldName) continue
      await dbQuery(
        `UPDATE app.customer_artwork SET file_name = $1, routed_sub = $2
          WHERE folder = $3 AND (file_name = $4 OR artwork_no || '.' || COALESCE(file_type, 'jpg') = $4)
            AND COALESCE(routed_sub, $2) = $2`,
        [newName, sub, folder, oldName])
    }
  }
  // Vault editing mode "Delete" (30 Nov 2026): admins only. Without a guard from the host, nobody.
  const onlyDeleters = (req, res, next) => {
    if (String(req.query.action || '') !== 'delete') return next()
    if (!deleteGuard) return res.status(403).json({ success: false, message: 'Deleting is not allowed here' })
    return deleteGuard(req, res, next)
  }
  router.all(['/central-artwork.php', '/nc-vault.php'], auth, pageGuard, onlyDeleters, async (req, res) => {
    const target = DS_SCRIPTS[req.path.slice(1)]
    // `ct` CRM ka apna token hai — Design Studio ko bheja to wo use `token`
    // samajh sakta hai. Yahin rok dete hain.
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(req.query)) {
      if (key === 'ct') continue
      if (Array.isArray(value)) value.forEach((v) => query.append(key, String(v)))
      else query.append(key, String(value))
    }

    const headers = { 'User-Agent': UA }
    for (const h of PASS_UP) if (req.headers[h]) headers[h] = req.headers[h]

    const init = { method: req.method, headers, redirect: 'manual' }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      // Body ko parha nahi jata, bas bahaya jata hai — ek 300 MB ki gang sheet
      // bhi bridge ki memory me nahi aati. (Node 20: duplex zaroori hai.)
      init.body = req
      init.duplex = 'half'
    }

    let upstream
    try {
      upstream = await fetch(`${target}?${query.toString()}`, init)
    } catch (e) {
      return res.status(502).json({ success: false, message: 'Design Studio is not reachable', detail: e?.message })
    }

    // Vault editing mode (30 Nov 2026): small JSON — read it, answer, then follow the renames in the chat's copy.
    if (req.query.action === 'relabel' && req.method === 'POST') {
      const text = await upstream.text().catch(() => '')
      res.status(upstream.status).type('application/json').send(text)
      if (upstream.ok) {
        try { await followRenames(JSON.parse(text)?.data?.files) } catch (e) { console.warn('[ds-vault] chat copy rename:', e?.message) }
      }
      return
    }

    for (const h of PASS_DOWN) { const v = upstream.headers.get(h); if (v) res.setHeader(h, v) }
    res.status(upstream.status)

    // 304 ka koi body nahi hota — thumbnail cache isi par chalta hai.
    if (upstream.status === 304 || !upstream.body) return res.end()
    // Jawab seedha bahaya jata hai (30 MB ki file bridge ki memory me nahi aati). Upar se
    // jawab beech me kat jaye to sirf ye download toot-ta hai — pehle `await arrayBuffer()`
    // ka unhandled rejection poore bridge process ko gira deta tha (Printshop panels + shipbot).
    const body = Readable.fromWeb(upstream.body)
    body.on('error', () => res.destroy())
    res.on('close', () => body.destroy())
    return body.pipe(res)
  })

  // Lead panel ka "Customer Vault": is chat ka customer kaun hai aur Nextcloud me us ka
  // folder kya hai. Sirf parhta hai — folder na ho to banata NAHI (folderForCustomer
  // bana deta hai; yahan us ki zaroorat nahi). Folder na mile to naam se dhoonda jata hai.
  router.get('/customer/:cid', auth, async (req, res) => {
    try {
      const r = await dbQuery(
        `SELECT c.customer_id, c.full_name, c.folder
           FROM app.conversations co LEFT JOIN app.customers c ON c.customer_id = co.customer_id
          WHERE co.conversation_id::text = $1 OR co.legacy_id = $1
          LIMIT 1`, [String(req.params.cid)])
      const row = r.rows[0]
      if (!row) return res.status(404).json({ error: 'Conversation not found' })
      res.json({ customer_id: row.customer_id || null, name: row.full_name || null, folder: row.folder || null })
    } catch (e) {
      res.status(500).json({ error: e.message })
    }
  })

  // Bridge zinda hai aur Design Studio tak pohonchta hai ya nahi — page isi se
  // bata deta hai ke masla kahan hai, bajaye khaali grid dikhane ke.
  //
  // ?probe=facets  — upar se kitne bytes aaye aur JSON saabut hai ya nahi.
  // ?filler=N      — N bytes ka khaali jawab, sirf raaste ki jaanch ke liye
  //                  (koi data nahi). Bara jawab beech me katta hai ya nahi,
  //                  ye usi se pata chalta hai.
  router.get('/health', async (req, res) => {
    if (req.query.filler) {
      const n = Math.min(Number(req.query.filler) || 0, 5_000_000)
      const buf = Buffer.alloc(n, 'x')
      res.setHeader('Content-Type', 'text/plain')
      res.setHeader('Content-Length', buf.length)
      return res.end(buf)
    }
    const t0 = Date.now()
    const action = req.query.probe === 'facets' ? 'facets' : 'revision'
    try {
      const r = await fetch(`${DS_API}?action=${action}`, { headers: { 'User-Agent': UA } })
      const text = await r.text()
      let json = null
      try { json = JSON.parse(text) } catch { /* adhoora ya kharab */ }
      res.json({
        ok: r.ok, action, status: r.status, ms: Date.now() - t0,
        bytes: Buffer.byteLength(text), json_ok: Boolean(json),
        total: json?.data?.total ?? null,
        customers: Array.isArray(json?.data?.customers) ? json.data.customers.length : null,
        roots: Array.isArray(json?.data?.roots) ? json.data.roots.length : null,
      })
    } catch (e) {
      res.status(502).json({ ok: false, action, ms: Date.now() - t0, error: e?.message })
    }
  })

  return router
}
