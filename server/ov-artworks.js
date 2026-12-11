// ============================================================
// Output Vault → Artworks tab (read-only list).
//
// Data kahan se (sab pehle se maujood, kuch naya nahi likhte):
//   public.artwork_vault_assets  — Design Studio ka watcher Nextcloud "Leads 2.0/<folder>/..."
//                                   ko yahan index karta hai (wahi table jo chat composer ka
//                                   Artwork picker aur Order Trail parhte hain).
//   app.customers.folder          — CRM customer ka Nextcloud folder → conversation.
//   public.customers (PrintShop)  — av.customer_id → facebook_id/instagram_id → "fb:"/"ig:" chat.
//   app.customer_artwork 'out:%'  — jo file chat se BHEJI gayi (send-file har bheji file ki
//                                   copy yahan rakhta hai, file_name = bheja gaya naam).
//
// Qism (category) — wahi qaida jo CRM ka Customer Vault (vault/CustomerVault.jsx →
// fileTypeOf) aur Design Studio ka vaultKit lagate hain. Naam ka aakhri hissa marhala hai:
// AW-<CODE>-<NNNN>-<TYPE><VV>.
//   WRK / FNL (production_ready nahi)  → ai_wrk   "Ai-Gen Wrk"
//   FNLA, ya WRK/FNL production_ready  → ai_fnl   "Ai-Gen Fnl"
//   MOCK / MU, ya asset_type mockup    → mockup   "Mock-ups"
//   GS, ya asset_type gangsheet        → gangsheet
//   asset_type artwork, koi pehchana suffix nahi → other
//   SRC / REF / OUT, reference, sent   → shamil NAHI (ye customer ka input ya bheji copy hai)
// "Ai-Gen" sirf vault ka label hai — CRM ye nahi jaanta ke file waqai AI ne banayi.
//
// Status teen (owner, 1 Dec 2026): 'rts' (bheji nahi gayi), 'scheduled' (Edit Timer laga hai, waqt
// aane par server khud bhejega), 'sent' (isi customer folder me same naam ki 'out:' copy mili).
// Timer: CRM settings ki key ov_artwork_schedules — Payments ki raseed (ov-receipts.js) wala hi tareeqa:
//   { [asset_id]: { asset_id, file_name, path, folder, conversation_id, send_at, status, by_id, by_name,
//                   created_at, sent_at, error } }   status: pending → sending → sent | failed; cancelled.
// Bhejna wahi raasta hai jo browser ka Send Now: file /api/chat-artwork-image se, phir
// POST /api/meta/send-file us agent ke naam se jis ne timer lagaya. Bhejne se theek pehle dobara
// dekha jata hai ke file chat me pehle hi to nahi gayi (do baar nahi jati).
//   GET    /api/output-vault/artworks/schedule?ids=a,b   → { schedules }
//   PUT    /api/output-vault/artworks/schedule/:id        { send_at }  → entry
//   DELETE /api/output-vault/artworks/schedule/:id        → { ok }
//
// Wiring (index.js):
//   import { registerOvArtworks } from './ov-artworks.js'
//   registerOvArtworks(app, { authRequired, dbQuery, reqCan, canSeeConv: canAccessConv, findById, getAll,
//                             getSetting, setSetting, jwt, JWT_SECRET, port })
// Deps: authRequired (middleware), dbQuery (pg query fn, same DB as /api/output-vault),
//       reqCan(req,key), canSeeConv(req,convId) = index.js canAccessConv (cold-lead + assignment),
//       findById(coll,id), getAll(coll) (in-memory store: conversations, messages, users).
// ============================================================

const LIMIT = 500
const SCHED_KEY = 'ov_artwork_schedules'
const TICK_MS = 60e3
const KEEP_DAYS = 30
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const IMG_RE = /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i
const baseOf = (n) => String(n || '').replace(/\.[A-Za-z0-9]{2,5}$/, '')
// send-file ka safeName (artwork-capture.js) — taake bheji copy ka naam usi tarah milaya ja sake.
const safeName = (s) => String(s || '').replace(/[^\w\- .]/g, '').replace(/\s+/g, ' ').trim().slice(0, 90)
const normKey = (n) => baseOf(safeName(n)).toLowerCase()

// Naam ka marhala: "AW-BW01-0001-WRK01.png" → "WRK"
function stageOf(fileName) {
  const m = baseOf(fileName).replace(/\s*\(\d+\)$/, '').match(/-([A-Z]+?)(\d{1,2})?$/i)
  return m ? m[1].toUpperCase() : ''
}

export function categoryOf({ file_name, asset_type, lifecycle_code, production_ready }) {
  const code = String(lifecycle_code || stageOf(file_name) || '').toUpperCase()
  const t = String(asset_type || '').toLowerCase()
  if (['SRC', 'REF', 'OUT', 'DOC', 'DOCS', 'THUMB'].includes(code)) return null
  if (t === 'reference' || t === 'sent') return null
  if (code === 'GS' || t === 'gangsheet') return 'gangsheet'
  if (code === 'MOCK' || code === 'MU' || t === 'mockup') return 'mockup'
  if (code === 'FNLA') return 'ai_fnl'
  if (code === 'WRK' || code === 'FNL') return production_ready ? 'ai_fnl' : 'ai_wrk'
  if (t === 'artwork') return 'other'
  return null
}

// from/to: YYYY-MM-DD (browser ka din, tz = getTimezoneOffset minutes) ya ISO. Na hon to koi qaid nahi (All).
function parseRange(q) {
  const tz = Number(q.tz) || 0
  const day = (s) => new Date(Date.parse(`${s}T00:00:00Z`) + tz * 60e3)
  const one = (v, end) => {
    const s = String(v || '')
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return end ? new Date(day(s).getTime() + 86400e3) : day(s)
    const t = Date.parse(s)
    return Number.isFinite(t) ? new Date(t) : null
  }
  // from/to na hon (shell ka "All") = koi tareekh ki qaid nahi; LIMIT phir bhi hadd hai.
  const from = one(q.from, false) || new Date(0)
  const to = one(q.to, true) || new Date('9999-12-31T00:00:00Z')
  return { from, to }
}

// Ek vault file aur us ka customer / chat — list aur timer dono yahi joins parhte hain.
const ASSET_SELECT = `SELECT av.id, av.path, av.file_name, av.asset_type, av.status, av.mime_type, av.file_size_bytes,
                COALESCE(av.source_modified_at, av.created_at) AS added_at,
                av.customer_id AS ps_customer_id, av.production_ready,
                to_jsonb(av) ->> 'lifecycle_code' AS lifecycle_code,
                to_jsonb(av) ->> 'artwork_code' AS artwork_code,
                COALESCE(du.name, NULLIF(av.sender_name, ''), sa.name) AS owner,
                split_part(av.path, '/', 2) AS folder,
                c.full_name, c.customer_id AS app_customer_id,
                conv.legacy_id AS conv_id,
                pc.name AS ps_name, pc.facebook_id, pc.instagram_id
           FROM public.artwork_vault_assets av
           LEFT JOIN public.users du ON du.id = av.designer_id
           LEFT JOIN public.users sa ON sa.id = av.sales_agent_id
           LEFT JOIN app.customers c ON c.folder = split_part(av.path, '/', 2)
           LEFT JOIN LATERAL (
             SELECT co.legacy_id FROM app.conversations co WHERE co.customer_id = c.customer_id
              ORDER BY (to_jsonb(co) ->> 'last_message_at') DESC NULLS LAST LIMIT 1) conv ON c.customer_id IS NOT NULL
           LEFT JOIN public.customers pc ON pc.id = av.customer_id`

export function registerOvArtworks(app, { authRequired, dbQuery, reqCan, canSeeConv, findById, getAll, getSetting, setSetting, jwt, JWT_SECRET, port }) {
  if (!app || !authRequired || !dbQuery || !reqCan || !canSeeConv || !findById) {
    throw new Error('registerOvArtworks: missing deps (authRequired, dbQuery, reqCan, canSeeConv, findById)')
  }
  const timers = Boolean(getSetting && setSetting && jwt && JWT_SECRET && port && getAll)
  const schedules = () => ({ ...((timers && getSetting(SCHED_KEY)) || {}) })
  const saveSchedules = (s) => setSetting(SCHED_KEY, s)
  const nameOf = (id) => (getAll ? getAll('users') : []).find((u) => String(u.id) === String(id))?.name || null
  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => res.status(e.status || 500).json({ error: e.message }))
  const fail = (status, message) => Object.assign(new Error(message), { status })
  // Chat of a vault row: the customer's folder chat, else the Printshop customer's Facebook / Instagram chat.
  // The CRM agent the chat is assigned to — the file's owner when the vault names no designer or agent.
  // Assignments live in the chat_assignments setting (index.js getAssignments), else the chat's own assigned_to.
  const agentOfChat = (cid) => {
    if (!cid) return null
    const raw = (getSetting && (getSetting('chat_assignments') || {})[String(cid)]) || findById('conversations', cid)?.assigned_to
    const ids = Array.isArray(raw) ? raw.map(String) : raw ? [String(raw)] : []
    const users = getAll ? getAll('users') : []
    const names = ids.map((id) => users.find((u) => String(u.id) === id)?.name).filter(Boolean)
    return names.length ? names.join(', ') : null
  }
  const chatOf = (x) => {
    if (x.conv_id) return x.conv_id
    for (const id of [x.facebook_id && `fb:${x.facebook_id}`, x.instagram_id && `ig:${x.instagram_id}`]) {
      if (id && findById('conversations', id)) return id
    }
    return null
  }
  // Has this file already gone to the customer's folder from a chat? (same rule as the list's 'sent')
  async function alreadySent(folder, fileName) {
    if (!folder) return false
    const { rows } = await dbQuery(
      `SELECT file_name FROM app.customer_artwork WHERE message_ref LIKE 'out:%' AND folder = $1 AND file_name IS NOT NULL
        ORDER BY created_at DESC LIMIT 5000`, [folder]).catch(() => ({ rows: [] }))
    const k = normKey(fileName)
    return rows.some((o) => normKey(o.file_name) === k)
  }
  const channelOf = (cid) => {
    if (!cid) return null
    const c = findById('conversations', cid)
    return c?.channel || (String(cid).startsWith('ig:') ? 'Instagram' : String(cid).startsWith('fb:') ? 'Messenger' : null)
  }

  app.get('/api/output-vault/artworks', authRequired, async (req, res) => {
    const { from, to } = parseRange(req.query)
    const seeAll = reqCan(req, 'cap:view_all_chats')
    const custRef = String(req.query.customer || '').trim().slice(0, 120) || null
    try {
      // ── 1. Customer (optional) → Nextcloud folder / PrintShop customer id ──
      let folder = null, psCustomer = null, scopeConv = null
      if (custRef) {
        if (findById('conversations', custRef) || /^(fb|ig|wa):/.test(custRef)) {
          if (!canSeeConv(req, custRef)) return res.status(403).json({ error: 'This chat is not assigned to you' })
          scopeConv = custRef
        }
        const r = await dbQuery(
          `SELECT c.folder, co.legacy_id
             FROM app.conversations co LEFT JOIN app.customers c ON c.customer_id = co.customer_id
            WHERE co.conversation_id::text = $1 OR co.legacy_id = $1
           UNION ALL
           SELECT c.folder, NULL FROM app.customers c WHERE c.customer_id::text = $1
           LIMIT 1`, [custRef])
        folder = r.rows[0]?.folder || null
        if (!scopeConv && r.rows[0]?.legacy_id) {
          if (!canSeeConv(req, r.rows[0].legacy_id)) return res.status(403).json({ error: 'This chat is not assigned to you' })
          scopeConv = r.rows[0].legacy_id
        }
        // PrintShop customer id seedha bhi chal jaye (UUID ho to)
        if (/^[0-9a-f-]{36}$/i.test(custRef)) psCustomer = custRef
        if (scopeConv) {
          const m = /^(fb|ig):(.+)$/.exec(scopeConv)
          if (m) {
            const p = await dbQuery(`SELECT id FROM public.customers WHERE ${m[1] === 'fb' ? 'facebook_id' : 'instagram_id'} = $1 LIMIT 1`, [m[2]]).catch(() => ({ rows: [] }))
            psCustomer = psCustomer || p.rows[0]?.id || null
          }
        }
        if (!folder && !psCustomer) return res.json({ rows: [], counts: {}, scope: seeAll ? 'all' : 'mine', from, to, reason: 'no vault folder for this customer' })
      }

      // ── 2. Vault outputs (bounded) ──
      const r = await dbQuery(
        `${ASSET_SELECT}
          WHERE av.path LIKE 'Leads 2.0/%'
            AND split_part(av.path, '/', 3) <> 'Thumbnails'
            AND COALESCE(av.source_modified_at, av.created_at) >= $1
            AND COALESCE(av.source_modified_at, av.created_at) < $2
            AND (av.asset_type IN ('artwork', 'mockup', 'gangsheet')
                 OR av.file_name ~* '-(WRK|FNLA?|MOCK|MU|GS)[0-9]{0,2}(\\s*\\(\\d+\\))?\\.[a-z0-9]+$')
            AND ($3::text IS NULL AND $4::text IS NULL
                 OR split_part(av.path, '/', 2) = $3 OR av.customer_id::text = $4)
          ORDER BY COALESCE(av.source_modified_at, av.created_at) DESC
          LIMIT ${LIMIT}`, [from, to, folder, psCustomer])

      // ── 3. Classify + link to chat ──
      let rows = []
      for (const x of r.rows) {
        const category = categoryOf(x)
        if (!category) continue
        const conversation_id = scopeConv || chatOf(x)
        rows.push({
          id: x.id, added_at: x.added_at, owner: x.owner || agentOfChat(conversation_id), file_type: category,
          file_name: x.file_name, path: x.path, folder: x.folder,
          // Maujooda vault endpoints (index.js): 360px thumbnail aur 1600px "customer ko bhejne wali"
          // copy. Dono authImg — browser &t=<token> jodta hai.
          thumb_url: `/api/chat-artwork-thumb?path=${encodeURIComponent(x.path)}`,
          file_url: `/api/chat-artwork-image?path=${encodeURIComponent(x.path)}`,
          is_image: IMG_RE.test(x.file_name || '') || /^image\//i.test(x.mime_type || ''),
          customer: x.full_name || x.ps_name || (x.folder || '').replace(/^\d{6}_/, '').replace(/_/g, ' ') || null,
          conversation_id, channel: channelOf(conversation_id),
          linked_artwork_no: x.artwork_code || (/^(AW-[A-Z0-9]+-\d{4})/i.exec(x.file_name || '') || [])[1] || null,
          format: (/\.([A-Za-z0-9]{2,5})$/.exec(x.file_name || '') || [])[1]?.toUpperCase() || null,
          vault_status: x.status || null, size: Number(x.file_size_bytes) || 0,
          status: 'rts', sent_at: null, sender: null, scheduled_at: null, send_mode: null, auto_setting: null,
        })
      }

      // ── 4. Access: supervisors sab; baaki sirf apni chats. Chat se na judi rows supervisors ki. ──
      rows = rows.filter((x) => (x.conversation_id ? canSeeConv(req, x.conversation_id) : seeAll))

      // ── 5. Sent? — isi folder me same naam ki 'out:' copy (chat se bheji file) ──
      const folders = [...new Set(rows.map((x) => x.folder).filter(Boolean))]
      if (folders.length) {
        const s = await dbQuery(
          `SELECT folder, file_name, artwork_no, created_at FROM app.customer_artwork
            WHERE message_ref LIKE 'out:%' AND folder = ANY($1::text[]) AND file_name IS NOT NULL
            ORDER BY created_at DESC LIMIT 5000`, [folders]).catch(() => ({ rows: [] }))
        const sent = new Map()
        for (const o of s.rows) {
          const k = `${o.folder}|${normKey(o.file_name)}`
          if (!sent.has(k)) sent.set(k, o)
        }
        const byArtNo = new Map()
        for (const x of rows) {
          const o = sent.get(`${x.folder}|${normKey(x.file_name)}`)
          if (o) { x.status = 'sent'; x.sent_at = o.created_at; if (o.artwork_no) byArtNo.set(o.artwork_no, x) }
        }
        // Kis agent ne bheja: chat message ka attachment name = artwork_no (send-file yahi rakhta hai).
        // Sirf unhi chats ke messages dekho jin ki rows "sent" mili hain (Set pehle), aur sab mil jayen to ruk jao.
        const convs = new Set([...byArtNo.values()].map((x) => x.conversation_id).filter(Boolean).map(String))
        if (byArtNo.size && convs.size && getAll) {
          let left = byArtNo.size
          for (const m of getAll('messages') || []) {
            if (!convs.has(String(m?.conversation_id)) || m.dir !== 'out' || !Array.isArray(m.attachments)) continue
            for (const a of m.attachments) {
              const x = a?.name && byArtNo.get(a.name)
              if (x && !x.sender) { x.sender = m.agent || null; left-- }
            }
            if (left <= 0) break
          }
        }
      }
      // ── 6. Timer (Edit Timer): pending = Scheduled; with a timer Send Mode is Auto and Auto Setting On. ──
      const all = schedules()
      for (const x of rows) {
        const s = all[x.id]
        const live = s && s.status !== 'cancelled' ? s : null
        x.timer = live ? { status: s.status, send_at: s.send_at, by_name: s.by_name, sent_at: s.sent_at, error: s.error } : null
        if (x.status !== 'sent' && live && (s.status === 'pending' || s.status === 'sending')) { x.status = 'scheduled'; x.scheduled_at = s.send_at }
        if (x.status === 'sent' && live && s.status === 'sent' && !x.sender) x.sender = s.by_name
        // Send Mode (owner, 1 Dec 2026): Manual by default; Auto once Edit Timer is set (or it went by its timer).
        const auto = x.status === 'scheduled' || (x.status === 'sent' && live?.status === 'sent')
        x.send_mode = x.conversation_id ? (auto ? 'Auto' : 'Manual') : null
        x.auto_setting = x.conversation_id ? (auto ? 'On' : 'Off') : null
      }
      for (const x of rows) if (!x.conversation_id) x.status = 'no_chat'

      const counts = {}
      for (const k of ['ai_wrk', 'ai_fnl', 'mockup', 'gangsheet', 'other']) counts[k] = { rts: 0, scheduled: 0, sent: 0, total: 0 }
      for (const x of rows) {
        const c = counts[x.file_type]
        c.total++
        if (x.status === 'sent') c.sent++
        else if (x.status === 'scheduled') c.scheduled++
        else if (x.status === 'rts') c.rts++
      }
      res.json({ rows, counts, scope: seeAll ? 'all' : 'mine', from, to, limited: r.rows.length >= LIMIT })
    } catch (e) {
      res.status(500).json({ error: e.message })
    }
  })

  if (!timers) return

  // ── Edit Timer ──────────────────────────────────────────────────────────
  // One vault file, with its chat, for setting a timer (the same joins and chat rule as the list).
  async function assetFor(id) {
    const { rows: [x] } = await dbQuery(`${ASSET_SELECT} WHERE av.id::text = $1`, [String(id)])
    if (!x || !categoryOf(x)) return null
    return {
      id: x.id, file_name: x.file_name, path: x.path, folder: x.folder, conversation_id: chatOf(x),
      is_image: IMG_RE.test(x.file_name || '') || /^image\//i.test(x.mime_type || ''),
      customer: x.full_name || x.ps_name || null,
    }
  }

  app.get('/api/output-vault/artworks/schedule', authRequired, wrap(async (req, res) => {
    const ids = String(req.query.ids || '').split(',').map((v) => v.trim()).filter((v) => ID_RE.test(v)).slice(0, 600)
    const all = schedules()
    const out = {}
    for (const id of ids) { const s = all[id]; if (s && canSeeConv(req, s.conversation_id)) out[id] = s }
    res.json({ schedules: out })
  }))

  app.put('/api/output-vault/artworks/schedule/:id', authRequired, wrap(async (req, res) => {
    const id = String(req.params.id)
    if (!ID_RE.test(id)) throw fail(400, 'bad artwork id')
    const a = await assetFor(id)
    if (!a) throw fail(404, 'Artwork not found')
    if (!a.conversation_id) throw fail(400, 'This customer has no chat in the CRM, so the artwork has nowhere to go')
    if (!canSeeConv(req, a.conversation_id)) throw fail(403, 'This chat is not assigned to you')
    if (!a.is_image) throw fail(400, 'Only image files can be sent to the chat')
    const at = Date.parse(String(req.body?.send_at || ''))
    if (!Number.isFinite(at)) throw fail(400, 'Pick a date and time')
    if (at < Date.now() - 60e3) throw fail(400, 'That time has already passed')
    if (at > Date.now() + 60 * 86400e3) throw fail(400, 'Pick a time within the next 60 days')
    const all = schedules()
    const cur = all[id]
    if (cur && cur.status === 'sending') throw fail(409, 'This artwork is being sent right now')
    all[id] = {
      asset_id: id, file_name: a.file_name, path: a.path, folder: a.folder, conversation_id: a.conversation_id,
      send_at: new Date(at).toISOString(), status: 'pending', by_id: req.user?.id ?? null,
      by_name: nameOf(req.user?.id) || req.user?.email || null, created_at: new Date().toISOString(), sent_at: null, error: null,
    }
    saveSchedules(all)
    res.json(all[id])
  }))

  app.delete('/api/output-vault/artworks/schedule/:id', authRequired, wrap(async (req, res) => {
    const id = String(req.params.id)
    const all = schedules()
    const s = all[id]
    if (!s || s.status !== 'pending') {
      if (s?.status === 'sending') throw fail(409, 'This artwork is being sent right now')
      return res.json({ ok: true })
    }
    if (!canSeeConv(req, s.conversation_id)) throw fail(403, 'This chat is not assigned to you')
    all[id] = { ...s, status: 'cancelled', cancelled_by: nameOf(req.user?.id) || req.user?.email || null, cancelled_at: new Date().toISOString() }
    saveSchedules(all)
    res.json({ ok: true })
  }))

  // ── the sender: the file the browser's Send Now sends, by the same route, as the agent who set the timer ──
  async function sendAs(s) {
    const u = getAll('users').find((x) => String(x.id) === String(s.by_id))
    if (!u) throw new Error('The agent who set this timer no longer exists')
    const token = jwt.sign({ id: u.id, email: u.email, role: u.role }, JWT_SECRET, { expiresIn: '5m' })
    const base = `http://127.0.0.1:${port}`
    const f = await fetch(`${base}/api/chat-artwork-image?path=${encodeURIComponent(s.path)}`, { headers: { Authorization: `Bearer ${token}` } })
    if (!f.ok) throw new Error(f.status === 404 ? 'File could not be fetched from the vault' : `File fetch failed (${f.status})`)
    const buf = Buffer.from(await f.arrayBuffer())
    const type = (f.headers.get('content-type') || 'image/jpeg').split(';')[0]
    const fileType = type && type !== 'application/octet-stream' ? type : 'image/jpeg'
    const ext = fileType === 'image/png' ? 'png' : fileType === 'image/jpeg' ? 'jpg' : ((/\.([A-Za-z0-9]{2,5})$/.exec(s.file_name || '') || [])[1] || 'jpg').toLowerCase()
    const ts = Date.now()
    const r = await fetch(`${base}/api/meta/send-file`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        conversationId: s.conversation_id, fileName: `${baseOf(s.file_name)}.${ext}`, fileType,
        dataBase64: `data:${fileType};base64,${buf.toString('base64')}`, text: '',
        clientTs: ts, clientId: `ov-art-t-${ts}-${Math.random().toString(36).slice(2, 7)}`,
      }),
    })
    const body = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(body?.error || body?.message || `Send failed (${r.status})`)
  }

  async function sendDue() {
    const due = Object.values(schedules()).filter((s) => s.status === 'pending' && Date.parse(s.send_at) <= Date.now())
    for (const s of due) {
      const cur = schedules()
      if (cur[s.asset_id]?.status !== 'pending') continue
      cur[s.asset_id] = { ...cur[s.asset_id], status: 'sending' }
      saveSchedules(cur)
      let patch
      try {
        if (await alreadySent(s.folder, s.file_name)) patch = { status: 'sent', sent_at: new Date().toISOString(), error: 'Already in the chat — not sent twice' }
        else { await sendAs(s); patch = { status: 'sent', sent_at: new Date().toISOString(), error: null } }
      } catch (e) {
        patch = { status: 'failed', error: String(e.message || e).slice(0, 300) }
      }
      const after = schedules()
      after[s.asset_id] = { ...after[s.asset_id], ...patch }
      saveSchedules(after)
    }
  }

  function prune() {
    const all = schedules()
    const cutoff = Date.now() - KEEP_DAYS * 86400e3
    let changed = false
    for (const [id, s] of Object.entries(all)) {
      if (s.status !== 'pending' && s.status !== 'sending' && Date.parse(s.sent_at || s.cancelled_at || s.send_at) < cutoff) { delete all[id]; changed = true }
    }
    if (changed) saveSchedules(all)
  }

  // A "sending" left by a restart mid-send goes back to pending; the next tick checks the chat first.
  function recoverStuck() {
    const all = schedules()
    let changed = false
    for (const s of Object.values(all)) if (s.status === 'sending') { all[s.asset_id] = { ...s, status: 'pending' }; changed = true }
    if (changed) saveSchedules(all)
  }

  let busy = false
  const tick = async () => {
    if (busy || process.env.OV_ARTWORKS_WORKER === 'off') return
    busy = true
    try { await sendDue(); prune() } catch (e) { console.warn('[ov-artworks]', e.message) } finally { busy = false }
  }
  setTimeout(() => { recoverStuck(); tick() }, 25e3)
  setInterval(tick, TICK_MS)
}
