// ============================================================
// Design Studio bridge (/api/design-studio/*) — the lead panel's Mockups tab.
//
// The agent picks one of the customer's artworks (their Nextcloud folder, the same
// list the Artworks window shows) or uploads one, and gets an exact mockup back
// from the Design Studio API in about a second. Approvals are recorded from here
// with the agent's own name: the agent approves the mockup, then records the
// customer's answer. Design Studio stays the record; the CRM only remembers which
// jobs belong to which conversation.
//
// The Design Studio app key lives in server/.env and never reaches the browser.
// Mounted by printshop-standalone.js (NOT index.js — see crm-index-js-whole-file-
// rewrites: the deploy regenerates index.js and drops hand-added mounts).
// ============================================================
import { Router } from 'express'
import * as DB from './db.js'
import * as NC from './nextcloud.js'
import { autoMockupRoutes, startAutoMockupWorker } from './automockup.js'

const DS_URL = (process.env.DESIGN_STUDIO_URL || 'https://designstudio.decoinkssuite.com').replace(/\/$/, '')
const DS_KEY = process.env.DESIGN_STUDIO_API_KEY || ''
const DS_SECRET = process.env.DESIGN_STUDIO_API_SECRET || ''
const configured = () => Boolean(DS_KEY && DS_SECRET)

const q = (text, params) => DB.query(text, params)
// The CRM's JWT carries id/email/role only; the person's name is in the users table.
const agentName = (req) => {
  const u = req.user?.id != null ? DB.findById('users', req.user.id) : null
  return String(u?.name || req.user?.name || u?.email || req.user?.email || 'CRM agent').slice(0, 120)
}
const safeSeg = (s) => typeof s === 'string' && s.length > 0 && s.length < 300 && !/[\\/]|^\.\.?$/.test(s)

class BridgeError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra }
}

/** One call to the Design Studio API as the CRM app, on behalf of an agent. */
async function ds(path, { method = 'GET', json, form, agent } = {}) {
  if (!configured()) throw new BridgeError(503, 'Design Studio is not configured on the CRM server (DESIGN_STUDIO_API_KEY).')
  const headers = { 'X-API-Key': DS_KEY, 'X-API-Secret': DS_SECRET }
  if (agent) headers['X-Requested-By'] = `${agent} (CRM)`
  let body
  if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json) }
  if (form) body = form
  let res
  try { res = await fetch(`${DS_URL}${path}`, { method, headers, body, signal: AbortSignal.timeout(180_000) }) }
  catch (e) { throw new BridgeError(502, `Design Studio is not reachable (${e.cause?.code || e.message}).`) }
  const data = await res.json().catch(() => ({}))
  if (!res.ok && res.status !== 202) {
    const err = data.error || {}
    throw new BridgeError(res.status, err.message || `Design Studio answered ${res.status}`, { code: err.code, ...err })
  }
  return data
}

// The two tables are created by the database owner (the CRM role may not CREATE in
// schema app). Here we only check they are there, and say so clearly if not.
let schemaReady = null
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = q(`SELECT to_regclass('app.design_studio_artworks') AS a, to_regclass('app.design_studio_jobs') AS j`)
      .then(({ rows }) => {
        if (!rows[0].a || !rows[0].j) throw new BridgeError(503, 'Design Studio tables are missing in the CRM database (app.design_studio_artworks / app.design_studio_jobs).')
      })
      .catch((e) => { schemaReady = null; throw e })
  }
  return schemaReady
}

// The panel may hold a conversation by its uuid or by its legacy id ("fb:…");
// jobs are always filed under the uuid so both ways see the same list.
async function canonCid(ref) {
  const r = await q(`SELECT conversation_id::text AS id FROM app.conversations WHERE conversation_id::text = $1 OR legacy_id = $1 LIMIT 1`, [String(ref)])
  return r.rows[0]?.id || String(ref)
}

const artworkSummary = (a) => ({
  artwork_id: a.artwork_id, name: a.name, width_px: a.width_px, height_px: a.height_px, ratio: a.ratio,
  background: a.background, alpha_status: a.alpha_status, review_status: a.review_status,
  print_size_at_300dpi_in: a.print_size_at_300dpi_in, warnings: a.warnings || [], file_url: a.file_url,
})

// Several clicks on the same (slow, Nextcloud-held) file share one download, and
// the download outlives the HTTP request: big originals can take minutes to come
// off Nextcloud, longer than Cloudflare keeps a request open (524 at ~100 s). The
// route waits a little, then answers "preparing" and the tab polls.
const inflight = new Map()   // source_key -> { promise, done, value, error }
const FOLDER_WAIT_MS = 20_000

let autoWorkerStarted = false
export function designStudioRoutes({ authRequired, guard }) {
  const router = Router()
  router.use(authRequired)
  // 25 Nov 2026 (owner: admin decide kare kaun kya dekhe): page:design-studio ki
  // jaanch — standalone host deta hai (permissions.js), yahan sirf lagate hain.
  if (guard) router.use(guard)
  const wrap = (fn) => async (req, res) => {
    try { await ensureSchema(); await fn(req, res) }
    catch (e) {
      const status = e instanceof BridgeError ? e.status : 500
      if (!(e instanceof BridgeError)) console.error('[design-studio]', e)
      res.status(status).json({ error: e.message, ...(e.extra || {}) })
    }
  }

  router.get('/health', wrap(async (_req, res) => {
    res.json({ configured: configured(), url: DS_URL, ...(configured() ? await ds('/api/me') : {}) })
  }))

  // Sizes, colours, garments and placements (cached briefly — it rarely changes).
  let optionsCache = null
  router.get('/options', wrap(async (_req, res) => {
    if (!optionsCache || Date.now() - optionsCache.at > 5 * 60_000) optionsCache = { at: Date.now(), data: await ds('/api/mockups/options') }
    res.json(optionsCache.data)
  }))

  // One of the customer's Nextcloud artworks → a Design Studio artwork. The first
  // use downloads the original once; afterwards the artwork_id is remembered, so
  // every further mockup of it is just the render.
  router.post('/artwork/from-folder', wrap(async (req, res) => {
    const { folder, sub, name, order_id, customer_id, lead_id } = req.body || {}
    if (![folder, sub, name].every(safeSeg)) throw new BridgeError(400, 'folder, sub and name are required.')
    const key = `nc:${folder}/${sub}/${name}`
    const hit = (await q('SELECT artwork_id, info FROM app.design_studio_artworks WHERE source_key = $1', [key])).rows[0]
    if (hit && !req.body.refresh) return res.json({ ...hit.info, artwork_id: hit.artwork_id, cached: true })
    if (!inflight.has(key)) {
      const entry = { done: false, value: null, error: null }
      entry.promise = (async () => {
        if (!NC.ncConfigured()) throw new BridgeError(503, 'Nextcloud is not configured on the CRM server.')
        const bytes = await NC.ncGet(NC.ncRemotePath(folder, sub, name), 300_000)
        if (!bytes) throw new BridgeError(404, `Could not download ${name} from the customer's folder (Nextcloud did not answer in time).`)
        if (bytes.length > 50 * 1024 * 1024) throw new BridgeError(413, `${name} is ${Math.round(bytes.length / 1048576)} MB — Design Studio takes files up to 50 MB. Export a smaller PNG.`)
        const form = new FormData()
        form.append('artwork', new Blob([bytes]), name)
        form.append('name', name)
        if (order_id) form.append('order_id', String(order_id))
        if (customer_id) form.append('customer_id', String(customer_id))
        if (lead_id) form.append('lead_id', String(lead_id))
        const a = artworkSummary(await ds('/api/artworks/analyze', { method: 'POST', form, agent: agentName(req) }))
        await q(`INSERT INTO app.design_studio_artworks (source_key, artwork_id, info) VALUES ($1, $2, $3)
                 ON CONFLICT (source_key) DO UPDATE SET artwork_id = EXCLUDED.artwork_id, info = EXCLUDED.info`, [key, a.artwork_id, a])
        return a
      })()
        .then((v) => { entry.value = v }, (e) => { entry.error = e })
        .finally(() => { entry.done = true; setTimeout(() => inflight.delete(key), 60_000) })
      inflight.set(key, entry)
    }
    const entry = inflight.get(key)
    if (!entry.done) await Promise.race([entry.promise, new Promise((r) => setTimeout(r, FOLDER_WAIT_MS))])
    if (!entry.done) return res.status(202).json({ status: 'preparing', message: `Downloading ${name} from the customer's folder…` })
    if (entry.error) { inflight.delete(key); throw entry.error }
    res.json({ ...entry.value, cached: false })
  }))

  // A file the agent uploads from their own computer.
  router.post('/artwork/upload', wrap(async (req, res) => {
    const { data, name, order_id, customer_id, lead_id } = req.body || {}
    if (!data) throw new BridgeError(400, 'No file received.')
    const a = await ds('/api/artworks/analyze', { method: 'POST', agent: agentName(req),
      json: { artwork_base64: data, name: String(name || 'upload').slice(0, 200), order_id, customer_id, lead_id } })
    res.json(artworkSummary(a))
  }))

  /* ── Input queue ───────────────────────────────────────────────────────
     Agent jo artwork mockup ke liye lagata hai, settings ke saath, process
     hone se pehle. Browser me rakhte to reload par gayab ho jati. */

  router.get('/queue/:cid', wrap(async (req, res) => {
    const cid = await canonCid(req.params.cid)
    const { rows } = await q(
      `SELECT queue_id, artwork_id, name, thumb_folder, thumb_file, settings, created_at
         FROM app.design_studio_queue WHERE conversation_id = $1
        ORDER BY created_at, queue_id`, [cid])
    res.json({ queue: rows })
  }))

  router.post('/queue/:cid', wrap(async (req, res) => {
    const cid = await canonCid(req.params.cid)
    const b = req.body || {}
    if (!b.artwork_id) throw new BridgeError(400, 'artwork_id is required.')
    const { rows } = await q(
      `INSERT INTO app.design_studio_queue (conversation_id, artwork_id, name, thumb_folder, thumb_file, settings, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING queue_id, artwork_id, name, thumb_folder, thumb_file, settings, created_at`,
      [cid, String(b.artwork_id), b.name || null, b.thumb_folder || null, b.thumb_file || null,
       JSON.stringify(b.settings || {}), agentName(req)])
    res.status(201).json(rows[0])
  }))

  router.patch('/queue/:cid/:qid', wrap(async (req, res) => {
    const cid = await canonCid(req.params.cid)
    // Settings poori ki poori badli jati hain, tukron me nahi: UI ke paas
    // hamesha poori copy hoti hai, aur aadha-aadha jorne se do tab khule hon
    // to ek doosre ki tabdeeli kha jate hain.
    const { rows } = await q(
      `UPDATE app.design_studio_queue SET settings = $3, updated_at = now()
        WHERE conversation_id = $1 AND queue_id = $2
        RETURNING queue_id, artwork_id, name, thumb_folder, thumb_file, settings, created_at`,
      [cid, req.params.qid, JSON.stringify(req.body?.settings || {})])
    if (!rows[0]) throw new BridgeError(404, 'That queue row is not in this conversation.')
    res.json(rows[0])
  }))

  router.delete('/queue/:cid/:qid', wrap(async (req, res) => {
    const cid = await canonCid(req.params.cid)
    await q('DELETE FROM app.design_studio_queue WHERE conversation_id = $1 AND queue_id = $2', [cid, req.params.qid])
    res.json({ ok: true })
  }))

  // Generate a mockup and remember that it belongs to this conversation.
  router.post('/mockups/:cid', wrap(async (req, res) => {
    const cid = await canonCid(req.params.cid)
    const b = req.body || {}
    if (!b.artwork_id) throw new BridgeError(400, 'Pick an artwork first.')
    const started = Date.now()
    const job = await ds('/api/mockups/generate', { method: 'POST', agent: agentName(req), json: {
      artwork_id: b.artwork_id, garment_type: b.garment_type, garment_style: b.garment_style, garment_size: b.garment_size,
      garment_color: b.garment_color, side: b.side, placement: b.placement,
      custom_x_in: b.custom_x_in, custom_y_in: b.custom_y_in,
      requested_print_width_in: b.requested_print_width_in || undefined,
      generate_label: Boolean(b.generate_label), background: b.background || 'white',
      order_id: b.order_id, customer_id: b.customer_id, lead_id: b.lead_id,
    } })
    await q(`INSERT INTO app.design_studio_jobs (job_id, conversation_id, artwork_id, created_by, batch_id)
             VALUES ($1, $2, $3, $4, $5) ON CONFLICT (job_id) DO NOTHING`,
      [job.job_id, cid, b.artwork_id, agentName(req), b.batch_id ? String(b.batch_id).slice(0, 64) : null])
    res.json({ ...job, elapsed_ms: Date.now() - started })
  }))

  // A gang sheet from this conversation's mockups: each piece prints at exactly the
  // size its mockup shows. Design Studio packs it (a few seconds, so it is queued);
  // the print file is released only after QA approves it in Design Studio.
  router.post('/gangsheets/:cid', wrap(async (req, res) => {
    const cid = await canonCid(req.params.cid)
    const b = req.body || {}
    const items = Array.isArray(b.items) ? b.items : []
    if (!items.length) throw new BridgeError(400, 'Tick at least one mockup and give it a quantity.')
    const own = new Set((await q('SELECT job_id FROM app.design_studio_jobs WHERE conversation_id = $1', [cid])).rows.map((r) => r.job_id))
    for (const it of items) {
      if (!own.has(it.mockup_job_id)) throw new BridgeError(400, `${it.mockup_job_id} is not one of this customer's mockups.`)
      if (!(Number(it.quantity) >= 1)) throw new BridgeError(400, 'Every quantity must be at least 1.')
    }
    const job = await ds('/api/gangsheets/create', { method: 'POST', agent: agentName(req), json: {
      items: items.map((it) => ({ mockup_job_id: it.mockup_job_id, quantity: Math.round(Number(it.quantity)) })),
      film_width_in: b.film_width_in || 22,
      include_header: true, po_number: b.po_number, order_number: b.order_number,
      order_id: b.order_id, customer_id: b.customer_id, lead_id: b.lead_id,
    } })
    await q(`INSERT INTO app.design_studio_jobs (job_id, conversation_id, artwork_id, created_by) VALUES ($1, $2, NULL, $3)
             ON CONFLICT (job_id) DO NOTHING`, [job.job_id, cid, agentName(req)])
    res.status(job.status === 'ready' ? 200 : 202).json(job)
  }))

  // One job (a gang sheet being packed is polled through here).
  router.get('/jobs/:cid/:jobId', wrap(async (req, res) => {
    const cid = await canonCid(req.params.cid)
    const own = (await q('SELECT 1 FROM app.design_studio_jobs WHERE job_id = $1 AND conversation_id = $2', [req.params.jobId, cid])).rows[0]
    if (!own) throw new BridgeError(404, 'That job does not belong to this conversation.')
    res.json(await ds(`/api/jobs/${encodeURIComponent(req.params.jobId)}`))
  }))

  // This conversation's mockups, newest first — one Design Studio call for all.
  router.get('/mockups/:cid', wrap(async (req, res) => {
    const rows = (await q(
      `SELECT job_id, batch_id, artwork_id FROM app.design_studio_jobs
        WHERE conversation_id = $1 ORDER BY created_at DESC LIMIT 60`, [await canonCid(req.params.cid)])).rows
    if (!rows.length) return res.json({ mockups: [] })
    const { jobs } = await ds(`/api/jobs?ids=${rows.map((r) => r.job_id).join(',')}`)
    const byId = new Map(jobs.map((j) => [j.job_id, j]))
    res.json({ mockups: rows
      .filter((r) => byId.has(r.job_id))
      .map((r) => ({ ...byId.get(r.job_id), batch_id: r.batch_id, artwork_id: r.artwork_id })) })
  }))

  /* Mockup ki tasveer, CRM ke pate se — signed URL ki miyaad aur CORS dono se bachne ke liye. */
  router.get('/mockup-image/:cid/:jobId', wrap(async (req, res) => {
    const cid = await canonCid(req.params.cid)
    const own = (await q('SELECT 1 FROM app.design_studio_jobs WHERE job_id = $1 AND conversation_id = $2',
      [req.params.jobId, cid])).rows[0]
    if (!own) throw new BridgeError(404, 'That mockup does not belong to this conversation.')
    const job = await ds(`/api/jobs/${encodeURIComponent(req.params.jobId)}`)
    const url = job?.mockup_url
    if (!url) throw new BridgeError(409, 'This mockup has no image yet.')
    const r = await fetch(url)
    if (!r.ok) throw new BridgeError(502, `Design Studio returned ${r.status} for the image.`)
    const buf = Buffer.from(await r.arrayBuffer())
    res.set('Content-Type', r.headers.get('content-type') || 'image/png')
    res.set('Cache-Control', 'private, max-age=600')
    res.end(buf)
  }))

  /* Is chat ki Output qatar se hatao. Design Studio ka job nahi mitta —
     wahan approval aur gang sheet us se bandhe hain, aur wo record hamara
     nahi. Sirf hamari jorne wali lakeer jati hai. */
  router.delete('/mockups/:cid/:jobId', wrap(async (req, res) => {
    const cid = await canonCid(req.params.cid)
    const r = await q('DELETE FROM app.design_studio_jobs WHERE job_id = $1 AND conversation_id = $2',
      [req.params.jobId, cid])
    if (!r.rowCount) throw new BridgeError(404, 'That mockup is not in this conversation.')
    res.json({ ok: true, removed_from_conversation: true })
  }))

  // Record a decision (agent review or the customer's answer) as this agent.
  router.post('/mockups/:cid/:jobId/decide', wrap(async (req, res) => {
    const { jobId } = req.params
    const cid = await canonCid(req.params.cid)
    const { stage, decision, notes } = req.body || {}
    const own = (await q('SELECT 1 FROM app.design_studio_jobs WHERE job_id = $1 AND conversation_id = $2', [jobId, cid])).rows[0]
    if (!own) throw new BridgeError(404, 'That mockup does not belong to this conversation.')
    const job = await ds(`/api/jobs/${encodeURIComponent(jobId)}`)
    const approvalId = job.approvals?.[stage]?.approval_id
    if (!approvalId) throw new BridgeError(409, stage === 'customer' ? 'Approve the mockup first — the customer decision opens after the agent review.' : 'Nothing to decide for this mockup.')
    await ds(`/api/approvals/${encodeURIComponent(approvalId)}/decide`, { method: 'POST', agent: agentName(req),
      json: { decision, decided_by: agentName(req), notes: notes ? String(notes).slice(0, 2000) : undefined } })
    res.json(await ds(`/api/jobs/${encodeURIComponent(jobId)}`))
  }))

  // Auto mockups (8 Dec 2026): a mockup made by itself under each new customer picture.
  autoMockupRoutes(router, { ds, canonCid, agentName, wrap, BridgeError })
  if (!autoWorkerStarted) { autoWorkerStarted = true; startAutoMockupWorker(ds) }

  return router
}
