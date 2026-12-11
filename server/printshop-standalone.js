// ============================================================
// Standalone host for the Printshop bridge (/api/printshop/*).
//
// WHY THIS EXISTS: the main API's entry file, server/index.js, is regenerated
// and re-committed on every deploy by the `deploy <info@technocas.com>` tooling.
// That regeneration keeps the app.get/app.post handlers it knows about but drops
// any hand-added router mount — so `app.use('/api/printshop', printshopRoutes())`
// vanished repeatedly and every lead-panel tab (Quote / Invoice / Payment / Sales
// Order) died with "Printshop is not reachable / Not found". See the memory
// note `crm-index-js-whole-file-rewrites`.
//
// So the bridge runs as its OWN tiny process that the deploy never touches, and
// nginx routes `/api/printshop/` to it (a longer prefix than `/api/`, so it wins
// over the backend). The router, its auth, and the DB access are all the same
// code the backend would have used — only the mount moved to a file that
// survives.
// ============================================================
import express from 'express'
import cors from 'cors'
import jwt from 'jsonwebtoken'
import { printshopRoutes } from './printshop.bridge.js'
import { designStudioRoutes } from './designstudio.bridge.js'
import { dsVaultRoutes } from './dsvault.bridge.js'
import { shipbotRoutes, startShipbotWorker } from './shipbot.js'
// Kaun kya dekhe — wahi hisaab jo main API chalati hai (owner's request, 25 Nov 2026).
// db.js ka cache yahan boot ka snapshot hai, is liye permissions.js roles/user_access
// seedha DB se (SELECT, 15 s cache) parhta hai; snapshot sirf DB na mile to.
import { query as dbQuery, getSetting, getAll } from './db.js'
import { createBridgePerms } from './permissions.js'

const JWT_SECRET = process.env.JWT_SECRET || 'technocas-dev-secret-change-in-prod'
const PORT = Number(process.env.PRINTSHOP_BRIDGE_PORT || 3005)

// Identical to the backend's authRequired — verifies the same Bearer JWT with
// the same secret, so a token minted by the main app's /api/auth/login is
// accepted here without any extra sign-in.
function authRequired(req, res, next) {
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : null
  if (!token) return res.status(401).json({ error: 'Missing token' })
  try { req.user = jwt.verify(token, JWT_SECRET); next() }
  catch { return res.status(401).json({ error: 'Invalid token' }) }
}

const perms = createBridgePerms({ query: dbQuery, getSetting, getAll })

const app = express()
app.use(cors())
// Design Studio bridge (lead panel Mockups tab). Mounted before the global JSON
// parser because an artwork upload can be bigger than 25 MB as base64.
app.use('/api/design-studio', express.json({ limit: '70mb' }), designStudioRoutes({ authRequired, guard: perms.requirePerm('page:design-studio') }))
// Vault bridge (CRM ka Vault page). Ye bhi JSON parser se PEHLE: vault ka upload
// multipart hai aur ek gang sheet 300 MB tak ja sakti hai — body ko parha nahi
// jata, seedha Design Studio ko baha diya jata hai.
app.use('/api/ds-vault', dsVaultRoutes({ authRequired, guard: perms.requirePerm('page:ds-vault'), deleteGuard: perms.requirePerm('cap:manage_users') }))
app.use(express.json({ limit: '25mb' }))   // base64 line-image uploads

// Order-line images for Artwork Tasks (1 Dec 2026). Printshop keeps them as /storage/decoinks/… paths, which
// only resolve on lms (behind Authentik); through here they load anywhere the CRM is signed in, and the browser
// can turn them into task thumbnails (same origin). <img> cannot send a header, so the token may ride as ?ct=.
app.get('/api/printshop/order-img', (req, res, next) => {
  const ct = String(req.query.ct || '')
  if (!req.headers.authorization && ct) req.headers.authorization = `Bearer ${ct}`
  next()
}, authRequired, async (req, res) => {
  const p = String(req.query.p || '')
  if (!/^\/storage\/decoinks\/[A-Za-z0-9._\/-]+$/.test(p) || p.includes('..')) return res.status(400).json({ error: 'Not an order image' })
  try {
    const origin = new URL(process.env.DECOINKS_API_URL || '').origin
    const r = await fetch(origin + p)
    if (!r.ok) return res.status(r.status === 404 ? 404 : 502).end()
    const type = r.headers.get('content-type') || ''
    if (!/^image\//i.test(type)) return res.status(415).end()
    res.set('Content-Type', type)
    res.set('Cache-Control', 'private, max-age=86400')
    res.send(Buffer.from(await r.arrayBuffer()))
  } catch { res.status(502).end() }
})

// Shipping Bot: per-chat auto-tracking switch + drafts. Before the bridge mount so it wins the prefix.
app.use('/api/printshop/shipbot', shipbotRoutes({ authRequired }))

// The whole bridge, mounted exactly where the backend mounted it.
app.use('/api/printshop', printshopRoutes({ authRequired }))

// A bare liveness check that needs no auth, for the container healthcheck.
app.get('/healthz', (_req, res) => res.json({ ok: true }))

app.use((req, res) => res.status(404).json({ error: 'Not found', path: req.path }))
app.use((err, _req, res, _next) => { console.error(err); res.status(500).json({ error: err.message }) })

app.listen(PORT, () => {
  startShipbotWorker().catch((e) => console.error('[shipbot] not started:', e.message))
  console.log(`🔗 Printshop bridge running on http://localhost:${PORT}/api/printshop`)
})
