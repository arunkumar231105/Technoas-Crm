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

const app = express()
app.use(cors())
app.use(express.json({ limit: '25mb' }))   // base64 line-image uploads

// The whole bridge, mounted exactly where the backend mounted it.
app.use('/api/printshop', printshopRoutes({ authRequired }))

// A bare liveness check that needs no auth, for the container healthcheck.
app.get('/healthz', (_req, res) => res.json({ ok: true }))

app.use((req, res) => res.status(404).json({ error: 'Not found', path: req.path }))
app.use((err, _req, res, _next) => { console.error(err); res.status(500).json({ error: err.message }) })

app.listen(PORT, () => {
  console.log(`🔗 Printshop bridge running on http://localhost:${PORT}/api/printshop`)
})
