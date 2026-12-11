// ============================================================
// Auto mockups — when a customer sends a picture in chat, the CRM makes a T-shirt
// mockup by itself and shows it under that message, ready for the agent to check
// and Send. NOTHING reaches the customer until an agent presses Send.
//
// No AI anywhere (owner, 8 Dec 2026: no OpenAI API):
//  - Design Studio's own analyzer reads the picture's edges and says what the
//    background is: transparent / checkerboard / white / solid_color / complex.
//  - transparent → used as is. checkerboard / white / solid_color → Design Studio
//    removes that background itself (edge flood fill) and trims. complex (a photo,
//    a screenshot, a full-bleed design) → no automatic mockup; the card offers a
//    one-click "Make mockup" instead, so the agent decides.
//  - Shirt colour: plain brightness maths on the artwork's visible pixels — dark
//    artwork on a white shirt, light artwork on a black shirt.
//  - The mockup itself is Design Studio's exact renderer (front centre, default 11",
//    clamped by the engine — always read final_print_* back, never assume).
//
// Why Messenger matters here: Messenger turns almost every picture into a JPG
// (30 days to 8 Dec 2026: 1,429 jpg vs 15 png), so "transparent" alone would
// almost never fire. The background type is what makes this useful.
//
// Lives in the printshop bridge container (mounted by designstudio.bridge.js),
// next to the Design Studio key. Off switch: AUTO_MOCKUPS=off.
// ============================================================
import sharp from 'sharp'
import * as DB from './db.js'
import { getArtworkFile } from './artwork-capture.js'

const q = (text, params) => DB.query(text, params)
const AUTO_BG = new Set(['transparent', 'checkerboard', 'white', 'solid_color'])
const REMOVE_BG = new Set(['checkerboard', 'white', 'solid_color'])
const MIN_SIDE_PX = 200                       // smaller than this is an icon/thumbnail, not artwork
const FRESH_MIN = 30                          // only pictures that arrived in the last 30 min (never the backlog)
const BY = 'Auto mockup'

let tableOk = null
async function ensureTable() {
  if (tableOk === true) return true
  const r = await q(`SELECT to_regclass('app.auto_mockups') AS t`)
  tableOk = Boolean(r.rows[0]?.t)
  return tableOk
}

const mimeOf = (t) => ({ png: 'image/png', webp: 'image/webp', gif: 'image/gif' }[String(t || '').toLowerCase()] || 'image/jpeg')

/** Relative luminance (WCAG) of an sRGB colour, 0..1. */
function lum(r, g, b) {
  const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}
const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)

/**
 * Which shirt makes this artwork readable? Average the visible (alpha > 50%)
 * pixels, then pick the shirt with the higher contrast ratio. White shirt wins ties.
 */
export async function pickShirtColour(buf) {
  const { data, info } = await sharp(buf).ensureAlpha().resize(200, 200, { fit: 'inside' }).raw().toBuffer({ resolveWithObject: true })
  let r = 0, g = 0, b = 0, n = 0
  for (let i = 0; i < data.length; i += info.channels) {
    if (data[i + 3] < 128) continue
    r += data[i]; g += data[i + 1]; b += data[i + 2]; n++
  }
  if (!n) return { color: 'White', avg_luminance: null }
  const L = lum(r / n, g / n, b / n)
  return { color: contrast(L, 1) >= contrast(L, 0) ? 'White' : 'Black', avg_luminance: +L.toFixed(3) }
}

/**
 * The whole pipeline for one picture. Pure apart from the Design Studio calls, so it
 * can be tried on a real picture without touching the CRM database.
 *   force=false: only transparent / removable backgrounds get a mockup.
 *   force=true : the agent asked — make one whatever the background.
 * Returns { status: 'ready'|'manual', ... }.
 */
export async function runPipeline({ ds, bytes, name, fileType, force = false, refs = {} }) {
  const meta = await sharp(bytes).metadata()
  const small = Math.min(meta.width || 0, meta.height || 0) < MIN_SIDE_PX
  if (small && !force) return { status: 'manual', reason: `Small picture (${meta.width}×${meta.height})` }

  const dataUrl = `data:${mimeOf(fileType)};base64,${Buffer.from(bytes).toString('base64')}`
  const a = await ds('/api/artworks/analyze', { method: 'POST', agent: BY, json: {
    artwork_base64: dataUrl, name: String(name || 'customer-picture').slice(0, 200), ...refs } })
  const background = a.background || 'unknown'
  const out = { background, ds_artwork_id: a.artwork_id, source_artwork_id: a.artwork_id }

  if (!AUTO_BG.has(background) && !force) {
    return { ...out, status: 'manual', reason: background === 'complex' ? 'Photo or busy background' : `Background: ${background}` }
  }

  let art = a
  if (REMOVE_BG.has(background)) {
    // Design Studio's own removal (edge-connected only — white inside the design stays).
    art = await ds('/api/artworks/prepare', { method: 'POST', agent: BY, json: {
      artwork_id: a.artwork_id, remove_background: 'auto', trim: true, ...refs } })
    out.ds_artwork_id = art.artwork_id
    out.background_removed = true
  }

  // Shirt colour from the artwork the mockup will actually use.
  let shirt = { color: 'White', avg_luminance: null }
  try {
    if (art.file_url) {
      const r = await fetch(art.file_url, { signal: AbortSignal.timeout(30_000) })
      if (r.ok) shirt = await pickShirtColour(Buffer.from(await r.arrayBuffer()))
    } else if (background === 'transparent') shirt = await pickShirtColour(bytes)
  } catch { /* keep White */ }

  const job = await ds('/api/mockups/generate', { method: 'POST', agent: BY, json: {
    artwork_id: out.ds_artwork_id, garment_type: 'T-Shirt', garment_size: 'L', garment_color: shirt.color,
    side: 'front', placement: 'front_center', background: 'white', ...refs } })
  return {
    ...out, status: 'ready', job_id: job.job_id, garment_color: shirt.color,
    info: {
      avg_luminance: shirt.avg_luminance, final_print_width_in: job.final_print_width_in,
      final_print_height_in: job.final_print_height_in, scale_status: job.scale_status,
      warnings: [...(a.warnings || []), ...(art.prep_warnings || []), ...(job.warnings || [])].map((w) => w.code || w).slice(0, 8),
      forced: force,
    },
  }
}

/** Process one claimed app.auto_mockups row end to end, and record the outcome. */
async function processRow(ds, row, force) {
  try {
    const src = (await q(`SELECT artwork_id, artwork_no, file_name, file_type, lead_id::text, customer_id::text
                            FROM app.customer_artwork WHERE artwork_id = $1`, [row.artwork_ref])).rows[0]
    if (!src) throw new Error('The picture is no longer in the CRM.')
    const file = await getArtworkFile(src.artwork_id)
    if (!file?.image_data) throw new Error('Could not read the picture yet (NextCloud did not answer). Press Make mockup to try again.')
    const refs = { order_id: `CRM-${String(row.conversation_id).slice(0, 8)}`, lead_id: src.lead_id || String(row.conversation_id) }
    const r = await runPipeline({ ds, bytes: file.image_data, name: src.artwork_no || src.file_name, fileType: src.file_type, force, refs })
    if (r.job_id) {
      await q(`INSERT INTO app.design_studio_jobs (job_id, conversation_id, artwork_id, created_by)
               VALUES ($1, $2, $3, $4) ON CONFLICT (job_id) DO NOTHING`, [r.job_id, row.conversation_id, r.ds_artwork_id, BY])
    }
    await q(`UPDATE app.auto_mockups SET status = $2, reason = $3, background = $4, ds_artwork_id = $5, job_id = $6,
                    garment_color = $7, info = $8, attempts = attempts + 1, updated_at = now()
              WHERE id = $1`,
      [row.id, r.status, r.reason || null, r.background || null, r.ds_artwork_id || null, r.job_id || null,
       r.garment_color || null, JSON.stringify({ ...(r.info || {}), background_removed: !!r.background_removed })])
  } catch (e) {
    await q(`UPDATE app.auto_mockups SET status = 'failed', reason = $2, attempts = attempts + 1, updated_at = now() WHERE id = $1`,
      [row.id, String(e.message || e).slice(0, 300)]).catch(() => {})
  }
}

/** New customer pictures → claim a row each → pipeline. One at a time: Design Studio is shared. */
let ticking = false
async function tick(ds) {
  if (ticking) return
  ticking = true
  try {
    if (!(await ensureTable())) return
    const { rows } = await q(
      `SELECT ca.artwork_id, ca.conversation_id::text AS cid, ca.message_ref
         FROM app.customer_artwork ca
        WHERE ca.created_at > now() - ($1 || ' minutes')::interval
          AND ca.conversation_id IS NOT NULL
          AND ca.message_ref NOT LIKE 'out:%' AND ca.message_ref NOT LIKE 'combo:%'
          AND coalesce(ca.file_name, '') NOT ILIKE 'sticker-%'
          AND lower(coalesce(ca.file_type, '')) IN ('jpg', 'jpeg', 'png', 'webp')
          AND NOT EXISTS (SELECT 1 FROM app.auto_mockups am WHERE am.artwork_ref = ca.artwork_id)
        ORDER BY ca.created_at LIMIT 4`, [String(FRESH_MIN)])
    for (const r of rows) {
      const claim = await q(`INSERT INTO app.auto_mockups (artwork_ref, conversation_id, message_ref, status)
                             VALUES ($1, $2, $3, 'working') ON CONFLICT (artwork_ref) DO NOTHING
                             RETURNING id, artwork_ref, conversation_id`, [r.artwork_id, r.cid, r.message_ref])
      if (claim.rows[0]) await processRow(ds, claim.rows[0], false)
    }
  } catch (e) { console.warn('[auto-mockup]', e.message) }
  finally { ticking = false }
}

export function startAutoMockupWorker(ds, intervalMs = 20_000) {
  if (String(process.env.AUTO_MOCKUPS || '').toLowerCase() === 'off') { console.log('🧩 Auto mockups: off (AUTO_MOCKUPS=off)'); return }
  // A row left 'working' by a restart would never finish: hand it back to the button.
  q(`UPDATE app.auto_mockups SET status = 'failed', reason = 'Interrupted by a restart. Press Make mockup.' WHERE status = 'working'`).catch(() => {})
  setInterval(() => tick(ds), intervalMs)
  console.log('🧩 Auto mockups started (no AI: Design Studio background check + brightness)')
}

/** Routes, added to the Design Studio router (same login and page:design-studio guard). */
export function autoMockupRoutes(router, { ds, canonCid, agentName, wrap, BridgeError }) {
  const view = (r) => ({
    id: r.id, message_ref: r.message_ref, status: r.status, reason: r.reason, background: r.background,
    job_id: r.job_id, garment_color: r.garment_color, artwork_id: r.ds_artwork_id, info: r.info || {},
    updated_at: r.updated_at, acted_by: r.acted_by,
  })

  // This chat's auto mockups (the chat matches each one to its message by message_ref).
  router.get('/auto/:cid', wrap(async (req, res) => {
    if (!(await ensureTable())) return res.json({ items: [], enabled: false })
    const cid = await canonCid(req.params.cid)
    const { rows } = await q(`SELECT * FROM app.auto_mockups WHERE conversation_id = $1 ORDER BY created_at DESC LIMIT 200`, [cid])
    res.json({ items: rows.map(view), enabled: true })
  }))

  // The agent's "Make mockup" (or "Try again"): runs in the background, the chat polls.
  router.post('/auto/:cid/:id/make', wrap(async (req, res) => {
    const cid = await canonCid(req.params.cid)
    const claim = await q(`UPDATE app.auto_mockups SET status = 'working', reason = NULL, acted_by = $3, acted_at = now(), updated_at = now()
                            WHERE id = $1 AND conversation_id = $2 AND status IN ('manual', 'failed', 'dismissed')
                            RETURNING id, artwork_ref, conversation_id`, [req.params.id, cid, agentName(req)])
    if (!claim.rows[0]) throw new BridgeError(409, 'This picture is already being processed, or already has a mockup.')
    processRow(ds, claim.rows[0], true)
    res.status(202).json({ ok: true, status: 'working' })
  }))

  // Dismiss (not wanted) / mark sent (the chat sent it through the normal send-file route).
  for (const [action, status] of [['dismiss', 'dismissed'], ['sent', 'sent']]) {
    router.post(`/auto/:cid/:id/${action}`, wrap(async (req, res) => {
      const cid = await canonCid(req.params.cid)
      const r = await q(`UPDATE app.auto_mockups SET status = $3, acted_by = $4, acted_at = now(), updated_at = now()
                          WHERE id = $1 AND conversation_id = $2 RETURNING *`, [req.params.id, cid, status, agentName(req)])
      if (!r.rows[0]) throw new BridgeError(404, 'That auto mockup is not in this conversation.')
      res.json(view(r.rows[0]))
    }))
  }
}
