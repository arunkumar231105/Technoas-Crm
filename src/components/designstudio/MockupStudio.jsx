// ============================================================
// Mockup Studio — chat ke andar hi, qatar ke saath.
//
// Pehle Mockups tab ek waqt me EK mockup banata tha: artwork chuno, size
// chuno, Generate. Jis customer ko paanch size chahiyein us ke liye yahi kaam
// paanch baar, har baar sab kuch dobara chun kar.
//
// Ab do qatarein hain. Input me artwork lagta hai apni settings ke saath; ek
// row "Group" ho to us ke har size ka alag mockup banta hai. Process hone par
// row Output me chali jati hai, jahan se preview dekh kar customer ko bheja
// jata hai.
//
// Qatar server par rehti hai (app.design_studio_queue), browser me nahi —
// agent page reload kare ya doosri machine par baithe, kaam wahin milta hai.
//
// JO ASLI HAI AUR JO ANDAZA: har mockup Design Studio khud banata hai, aur
// garment, size, rang, placement sab usi ke apne khaane hain. Lekin Input wali
// qatar ka preview sirf ek KHAAKA hai — asli render Process ke baad aata hai,
// aur wahi dikhaya jata hai. Khaake par yahi likha bhi hai, taake agent usay
// asli na samjhe.
// ============================================================
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, getToken } from '../../lib/api.js'
import { designStudio, orderRefs } from '../../lib/designstudio.js'

const round = (n) => Math.round(Number(n) * 100) / 100
const esc = encodeURIComponent

// Proportionate ka default seerhi. Ye DUKAAN ka usool hai, engine ka nahi —
// Design Studio jo chaudai bheji jaye wahi chhapta hai (apni hadd se bahar ho
// to ghata deta hai aur bata deta hai). Is liye ye sirf shuruaati andaza hai
// aur har size par agent khud badal sakta hai.
const SCALE = {
  '2T': 0.55, '3T': 0.6, '4T': 0.66, '5T': 0.72, YS: 0.74, YM: 0.8, YL: 0.86, YXL: 0.92,
  XS: 0.92, S: 0.95, M: 0.98, L: 1, XL: 1.03, '2XL': 1.06, '3XL': 1.09, '4XL': 1.12, '5XL': 1.15,
}

// Artwork kitna lamba hai apni chaudai ke muqable. Design Studio ise "645:667"
// ki soorat me bhejta hai (lafz, number nahi), is liye pehle wo parho; na mile
// to pixel se nikalo.
function artRatio(art) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)\s*$/.exec(String(art?.ratio || ''))
  if (m && Number(m[1]) > 0) return Number(m[2]) / Number(m[1])
  const w = Number(art?.width_px), h = Number(art?.height_px)
  return w > 0 && h > 0 ? h / w : 1
}

/* Garment ki tasveer ka asli paimana — Design Studio ke apne render naap kar
   nikala gaya (2800x3400 px par 44.8 px/inch). Ye andaze nahi hain; inhi par
   khaaka banta hai, is liye jo khaake me dikhta hai wo render ke qareeb hota
   hai. Agar kabhi garment ki tasveerein badlein to dobara naapna parega. */
const PHOTO = { w: 62.5, h: 75.8 }                      // inches
const SHIRT = { x0: 0.192, x1: 0.809, y0: 0.301, y1: 0.700 }   // tasveer ka kitna hissa
// `top_in` qameez ke kandhe se napa jata hai, tasveer ke sire se nahi.
const TOP_OFFSET_IN = 22.85

const DEFAULTS = {
  item: 'T-Shirt', style: '', color: 'Black', mode: 'Single',
  size: 'L', sizes: ['L'], sizing: 'Same size', ref: 'L',
  place: 'front_center', width: null, top: 'default',
  factors: {}, overrides: {},
}

const clock = (iso) => {
  const d = iso ? new Date(iso) : new Date()
  return Number.isNaN(+d) ? '' : d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

/* ── ek row ki naap ─────────────────────────────────────────────────────────
   Chaudai agent deta hai; oonchai artwork ke apne nisbat se nikalti hai, is
   liye wo kabhi khinchti nahi. Group + Proportionate me har size ka apna
   factor — jo agent ne badla ho wo, warna seerhi wala. */
function dimsFor(row, size, art) {
  const s = row.settings
  const ratio = artRatio(art)
  const base = Number(s.width) || 11
  if (s.mode !== 'Group' || s.sizing !== 'Proportionate') return { w: round(base), h: round(base * ratio), factor: 1 }
  const factor = s.factors?.[size] ?? ((SCALE[size] ?? 1) / (SCALE[s.ref] ?? 1))
  const w = s.overrides?.[size] ?? round(base * factor)
  return { w: round(w), h: round(w * ratio), factor }
}

/* ── Input ka khaaka ────────────────────────────────────────────────────────
   Asli render Design Studio banata hai (2800×3400 PNG). Ye sirf ye batata hai
   ke artwork lagbhag kahan baithega — rang asli hai, placement ka ooper se
   faasla asli hai, baqi tanasub ka andaza. */
function Sketch({ row, size, art, opts, colorHex }) {
  const pl = opts?.placements?.[row.settings.place]
  const d = dimsFor(row, size, art)
  const back = String(pl?.side || 'front') === 'back'
  // Agent ne Top badla ho to wahi, warna us jagah ka apna.
  const topIn = row.settings.top === 'default' ? (Number(pl?.top_in) || 7) : Number(row.settings.top)
  const cxIn = Number(pl?.center_x_in) || 0

  // Pehle tasveer ki jagah (inch me), phir usay qameez ki jagah me badlo —
  // khaake me qameez poora dibba bharti hai, tasveer me nahi.
  const shirtLeft = SHIRT.x0 * PHOTO.w
  const shirtW = (SHIRT.x1 - SHIRT.x0) * PHOTO.w
  const shirtTop = SHIRT.y0 * PHOTO.h
  const shirtH = (SHIRT.y1 - SHIRT.y0) * PHOTO.h

  const artCx = PHOTO.w / 2 + cxIn                  // mosbat = nazar ki daayin
  const artTop = topIn + TOP_OFFSET_IN

  const xPct = ((artCx - shirtLeft) / shirtW) * 100
  const yPct = ((artTop - shirtTop) / shirtH) * 100
  const wPct = (d.w / shirtW) * 100
  const hPct = (d.h / shirtH) * 100
  // Qameez se bahar nikal jaye to kheench kar andar nahi karte — galat jagah
  // dikhane se behtar hai keh dena ke ye bahar ja raha hai.
  const outside = yPct < -2 || yPct + hPct > 102 || xPct - wPct / 2 < -2 || xPct + wPct / 2 > 102

  return (
    <div className="relative mx-auto" style={{ width: 196, height: 238 }}>
      {/* Halki qameez par kinara, warna safed pas-manzar me ghul jati hai.
          `outline` yahan kaam nahi karta — wo murabba banata hai, jabke qameez
          clip-path se kati hui hai; drop-shadow shakal ke saath chalti hai. */}
      <div className="absolute inset-0" style={{
        background: colorHex || '#202127',
        filter: 'drop-shadow(0 0 1px rgba(71,85,105,.75))',
        clipPath: 'polygon(25% 0,40% 0,43% 5%,57% 5%,60% 0,75% 0,100% 19%,86% 37%,75% 30%,75% 100%,25% 100%,25% 30%,14% 37%,0 19%)',
      }} />
      <div className="absolute left-[40%] top-0 w-[20%] rounded-b-[50%] bg-black/25" style={{ height: back ? 7 : 14 }} />
      {art?.file_url && (
        <img src={art.file_url} alt=""
          className={`absolute -translate-x-1/2 object-contain ${outside ? 'opacity-60 ring-1 ring-rose-400' : ''}`}
          style={{ left: `${xPct}%`, top: `${yPct}%`, width: `${wPct}%`, height: `${hPct}%` }} />
      )}
      {outside && (
        <span className="absolute inset-x-0 bottom-0 bg-rose-600/90 py-0.5 text-center text-[9px] font-bold text-white">
          falls outside the garment
        </span>
      )}
    </div>
  )
}

export function MockupStudio({ conversationId, lead, notify, active = true, wide = false }) {
  const cid = conversationId
  const refs = useMemo(() => orderRefs(cid, lead), [cid, lead?.link, lead?.customer])   // eslint-disable-line react-hooks/exhaustive-deps

  const [opts, setOpts] = useState(null)
  const [arts, setArts] = useState({ loading: true, list: [], folder: null, reason: '' })
  const [queue, setQueue] = useState([])
  const [mockups, setMockups] = useState([])
  const [artInfo, setArtInfo] = useState({})        // artwork_id -> summary (ratio, file_url)
  const [sel, setSel] = useState(null)              // { kind:'queue'|'out', id }
  const [previewSize, setPreviewSize] = useState('L')
  const [busy, setBusy] = useState('')
  const [adding, setAdding] = useState('')
  const [err, setErr] = useState('')
  const [note, setNote] = useState('')
  const [showAdd, setShowAdd] = useState(false)
  const [marks, setMarks] = useState(() => new Set())   // Files me tick kiye hue
  const [addJob, setAddJob] = useState(null)            // { done, total } — chal raha hai
  const [styles, setStyles] = useState([])              // dukaan ka blank catalog
  const [expanded, setExpanded] = useState(() => new Set())
  const [picked, setPicked] = useState(() => new Set())   // output ke andar chune hue "<job>|<size>"
  const fileRef = useRef(null)

  const say = (t) => { setNote(t); setErr('') }
  const oops = (e) => setErr(e?.message || String(e))

  // Jo chat is waqt khuli hai. Purani chat ka jawab der se aaye to girana
  // hai: warna dheemi chat nayi chat par jeet jati hai aur doosre customer
  // ke mockup is chat me baithe reh jate hain. `live` wala pehra kaafi nahi
  // tha — loadMockups ko generate/decide/delete bhi bulate hain.
  const cidRef = useRef(cid)
  cidRef.current = cid

  const loadQueue = useCallback(async () => {
    const r = await api.get(`/api/design-studio/queue/${esc(cid)}`)
    if (cidRef.current !== cid) return
    setQueue(r.queue || [])
  }, [cid])
  const loadMockups = useCallback(async () => {
    const list = await designStudio.list(cid)
    if (cidRef.current !== cid) return
    setMockups(list)
  }, [cid])

  // Chat badli — purani chat ka kuch bhi screen par na rahe. Nayi fehrist
  // aane tak khali dikhana sahi hai; purani dikhana ghalat, kyunki agent
  // usi par Send daba deta hai.
  useEffect(() => {
    setQueue([]); setMockups([]); setSel(null)
    setPicked(new Set()); setExpanded(new Set()); setArtInfo({})
  }, [cid])

  useEffect(() => {
    if (!cid || !active) return undefined
    let live = true
    setErr('')
    designStudio.options().then((o) => live && setOpts(o)).catch((e) => live && oops(e))
    setArts({ loading: true, list: [], folder: null, reason: '' })
    api.get(`/api/lead-artworks/${esc(cid)}`)
      .then((d) => live && setArts({ loading: false, list: d.artworks || [], folder: d.folder, reason: d.reason || '' }))
      .catch(() => live && setArts({ loading: false, list: [], folder: null, reason: 'could not load' }))
    // Dukaan ka apna blank catalog — asli style number yahan se aate hain.
    // Design Studio ke garments me ye khaana khali hai.
    api.get('/api/catalog/styles?limit=300')
      .then((d) => { if (live) setStyles(Array.isArray(d) ? d : (d?.data || d?.styles || [])) })
      .catch(() => {})
    loadQueue().catch(oops)
    loadMockups().catch(oops)
    return () => { live = false }
  }, [cid, active, loadQueue, loadMockups])

  /* ── qatar me lagana ───────────────────────────────────────────────────── */
  const enqueue = async (summary, extra = {}) => {
    const row = await api.post(`/api/design-studio/queue/${esc(cid)}`, {
      artwork_id: summary.artwork_id,
      name: summary.name || extra.name || 'artwork',
      ...extra,
      settings: { ...DEFAULTS, width: null, art: { ratio: summary.ratio, file_url: summary.file_url, width_px: summary.width_px, height_px: summary.height_px } },
    })
    setArtInfo((m) => ({ ...m, [summary.artwork_id]: summary }))
    setQueue((xs) => [...xs, row])
    setSel({ kind: 'queue', id: row.queue_id })
    return row
  }

  const addFromFolder = async (a, { quiet = false } = {}) => {
    setAdding(a.name); setErr('')
    try {
      // Bari file Nextcloud se utarne me der lagti hai; bridge "preparing"
      // kehta hai aur hum dobara poochte rehte hain.
      let summary = null
      for (let i = 0; i < 200 && !summary; i++) {
        const r = await designStudio.artworkFromFolder({ folder: arts.folder, sub: a.sub, name: a.name, ...refs })
        if (r.status !== 'preparing') summary = r
        else await new Promise((ok) => setTimeout(ok, 2500))
      }
      if (summary) {
        await enqueue(summary, { name: a.artwork_no || a.name, thumb_folder: arts.folder, thumb_file: a.name })
        if (!quiet) say(`${a.artwork_no || a.name} queued.`)
      }
    } catch (e) {
      setAdding('')
      // Kai lagate waqt nakaami bahar jati hai, taake bulane wala ginti rakh
      // sake; akele par yahin dikha dete hain.
      if (quiet) throw e
      oops(e); return
    }
    setAdding('')
  }

  // Tick kiye hue sab qatar me. Ek ek kar ke, kyunki Design Studio ek waqt me
  // ek hi file utarta hai — magar agent ko har ek par baith kar intezar nahi
  // karna parta. Ek file na utar sake to baqi phir bhi lagti hain.
  const addMarked = async () => {
    const list = arts.list.filter((a) => marks.has(a.name))
    if (!list.length) return
    setErr(''); setNote('')
    setAddJob({ done: 0, total: list.length })
    let ok = 0
    const failed = []
    // Teen ek saath. Har ek alag file utarta hai, is liye saath chal sakte
    // hain; magar teen se zyada NextCloud ko bhar dete hain — wahan bhari
    // file par pehle bhi sustie dekhi ja chuki hai.
    const queueOfWork = [...list]
    const worker = async () => {
      for (;;) {
        const a = queueOfWork.shift()
        if (!a) return
        try { await addFromFolder(a, { quiet: true }); ok++ }
        catch (e) { failed.push(`${a.artwork_no || a.name}: ${e?.message || 'failed'}`) }
        // Har ek ke baad ginti — artwork qatar me pehle hi aa chuka hai.
        setAddJob((j) => (j ? { ...j, done: j.done + 1 } : j))
      }
    }
    await Promise.all([worker(), worker(), worker()])
    setAddJob(null)
    setMarks(new Set())
    if (failed.length) setErr(`${ok} queued · ${failed.length} failed — ${failed[0]}`)
    else say(`${ok} artwork${ok === 1 ? '' : 's'} queued.`)
  }

  const addUpload = async (file) => {
    if (!file) return
    setAdding(file.name); setErr('')
    try {
      const data = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(file) })
      const summary = await designStudio.uploadArtwork({ data, name: file.name, ...refs })
      await enqueue(summary, { name: file.name })
      say(`${file.name} queued.`)
    } catch (e) { oops(e) }
    setAdding('')
    if (fileRef.current) fileRef.current.value = ''
  }

  /* ── settings badalna ──────────────────────────────────────────────────── */
  // Screen foran badalti hai, server peeche chalta hai: har keystroke par
  // intezar karwana qatar ko sust bana deta.
  const saveTimers = useRef({})
  const patch = (row, next) => {
    const settings = { ...row.settings, ...next }
    setQueue((xs) => xs.map((x) => (x.queue_id === row.queue_id ? { ...x, settings } : x)))
    clearTimeout(saveTimers.current[row.queue_id])
    saveTimers.current[row.queue_id] = setTimeout(() => {
      api.patch(`/api/design-studio/queue/${esc(cid)}/${row.queue_id}`, { settings }).catch(oops)
    }, 400)
  }

  const removeRow = async (row) => {
    setQueue((xs) => xs.filter((x) => x.queue_id !== row.queue_id))
    await api.del(`/api/design-studio/queue/${esc(cid)}/${row.queue_id}`).catch(oops)
    say('Removed from the queue.')
  }

  const duplicate = async (row) => {
    const s = row.settings
    const copy = await api.post(`/api/design-studio/queue/${esc(cid)}`, {
      artwork_id: row.artwork_id, name: row.name, thumb_folder: row.thumb_folder, thumb_file: row.thumb_file,
      // Variation ka matlab hi "wahi cheez, ek farq ke saath" — rang palat
      // dete hain, kyunki aksar yahi poocha jata hai.
      settings: { ...s, color: s.color === 'Black' ? 'White' : 'Black' },
    })
    setQueue((xs) => [...xs, copy]); setSel({ kind: 'queue', id: copy.queue_id })
    say('Variation added — change its colour, sizes or placement.')
  }

  /* ── process ───────────────────────────────────────────────────────────── */
  // Design Studio ek call me ek mockup banata hai, is liye group ke har size
  // ki apni call jati hai. Ek size nakaam ho to baqi phir bhi bante hain —
  // agent ko adhoora natija poore nakaam se behtar hai.
  const processRow = async (row) => {
    const s = row.settings
    const art = artInfo[row.artwork_id] || s.art || {}
    const sizes = s.mode === 'Group' ? (s.sizes || []) : [s.size]
    if (!sizes.length) { oops(new Error('Pick at least one garment size.')); return }
    const pl = opts?.placements?.[s.place]
    // Ek "Process group" ke sab mockup ek hi cheez hain. Design Studio unhein
    // jorta nahi, is liye jorne wali id yahin banti hai aur har call ke saath
    // jati hai — Output us se guchha banata hai.
    const batchId = sizes.length > 1 ? `b_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}` : null
    setBusy(`q${row.queue_id}`)
    let ok = 0
    const failed = []
    for (const size of sizes) {
      const d = dimsFor(row, size, art)
      try {
        await designStudio.generate(cid, {
          ...refs,
          artwork_id: row.artwork_id,
          garment_type: s.item,
          garment_style: s.style || undefined,
          garment_size: size,
          garment_color: s.color,
          side: pl?.side,
          // Top badla gaya ho to `custom` bhejna parta hai: naam wali jagah par
          // engine apna `top_in` istemal karta hai aur custom_y_in ko nazar-andaz
          // kar deta hai (naap kar dekha — 3 bheja, artwork hila hi nahi).
          // Daayin/baayin wahi rakhte hain jo us jagah ka hai.
          ...(s.top === 'default'
            ? { placement: s.place }
            : { placement: 'custom', custom_x_in: Number(pl?.center_x_in) || 0, custom_y_in: Number(s.top) }),
          requested_print_width_in: d.w,
          generate_label: true,
          batch_id: batchId || undefined,
        })
        ok++
      } catch (e) { failed.push(`${size}: ${e?.message || 'failed'}`) }
    }
    setBusy('')
    await loadMockups().catch(() => {})
    if (ok) { await removeRow(row) }
    if (failed.length) setErr(`${ok} made · ${failed.length} failed — ${failed[0]}`)
    else say(`${ok} mockup${ok === 1 ? '' : 's'} generated.`)
  }

  const processAll = async () => { for (const row of [...queue]) await processRow(row) }

  /* ── output ────────────────────────────────────────────────────────────── */
  // Asli kaam — nakaami yahan se bahar jati hai, taake bulane wala ginti rakh sake.
  const sendOne = async (job) => {
    // Tasveer CRM ke apne pate se — signed URL ki miyaad aur CORS dono se bachne ke liye.
    const res = await fetch(`/api/design-studio/mockup-image/${esc(cid)}/${esc(job.job_id)}`, {
      headers: { Authorization: `Bearer ${getToken() || ''}` },
    })
    if (!res.ok) throw new Error(`Could not fetch the mockup image (${res.status})`)
    const blob = await res.blob()
    const dataBase64 = await new Promise((okk, no) => { const r = new FileReader(); r.onload = () => okk(r.result); r.onerror = no; r.readAsDataURL(blob) })
    const g = job.garment || {}
    await api.post('/api/meta/send-file', {
      conversationId: cid, fileName: `mockup-${g.size || ''}.png`, fileType: 'image/png', dataBase64,
      text: `Here is the mockup — ${[g.type, g.color, g.size].filter(Boolean).join(' · ')}.`,
    })
  }

  const sendMockup = async (job) => {
    setBusy(`s${job.job_id}`)
    try { await sendOne(job); say('Mockup sent to the customer.') }
    catch (e) { oops(e) }
    setBusy('')
  }

  // Bane hue mockup ki settings wapis qatar me. Artwork wahi rehta hai, baqi
  // sab us mockup se nikal kar — garment, size, rang, placement, chaudai.
  const backToQueue = async (job) => {
    const g = job.garment || {}
    // Design Studio ke jawab me artwork `job.artwork` ke andar hai (top par
    // `artwork_id` hota hi nahi — wo CRM apni table se chipkata hai), aur
    // placement ek object hai, lafz nahi.
    const jArt = job.artwork || {}
    const artworkId = job.artwork_id || jArt.artwork_id
    if (!artworkId) { oops(new Error('This mockup has no artwork on record — add the artwork again.')); return }
    const place = (typeof job.placement === 'string' ? job.placement : job.placement?.name) || 'front_center'
    const known = artInfo[artworkId] || {}
    try {
      const row = await api.post(`/api/design-studio/queue/${esc(cid)}`, {
        artwork_id: artworkId,
        name: known.name || jArt.name || `${g.type || 'artwork'} ${g.size || ''}`.trim(),
        settings: {
          ...DEFAULTS,
          item: g.type || 'T-Shirt', color: g.color || 'Black',
          style: g.style || g.photo?.style_no || '',
          mode: 'Single', size: g.size || 'L', sizes: [g.size || 'L'],
          place, width: Number(job.requested_print_width_in) || Number(job.final_print_width_in) || null,
          art: {
            ratio: known.ratio || jArt.ratio,
            file_url: known.file_url || jArt.file_url,
            width_px: known.width_px || jArt.width_px,
            height_px: known.height_px || jArt.height_px,
          },
        },
      })
      setQueue((xs) => [...xs, row])
      setSel({ kind: 'queue', id: row.queue_id })
      say('Copied into the input queue — change what you need and press Process. The old mockup stays.')
    } catch (e) { oops(e) }
  }

  const decide = async (job, stage, decision) => {
    setBusy(`d${job.job_id}`)
    try { await designStudio.decide(cid, job.job_id, { stage, decision }); await loadMockups(); say('Saved.') }
    catch (e) { oops(e) }
    setBusy('')
  }

  /* ── output ke guchhe ──────────────────────────────────────────────────
     Jin mockup par ek hi batch_id hai wo ek lakeer; baqi apni apni. Andar
     size ki tarteeb wahi jo Design Studio ki fehrist me hai (S, M, L…), waqt
     ki nahi — agent size se dhoondta hai. */
  const groups = useMemo(() => {
    const order = new Map((opts?.sizes || []).map((x, i) => [x, i]))
    const out = []
    const seen = new Map()
    for (const m of mockups) {
      if (!m.batch_id) { out.push({ key: `j:${m.job_id}`, batch: null, jobs: [m] }); continue }
      let g = seen.get(m.batch_id)
      if (!g) { g = { key: `b:${m.batch_id}`, batch: m.batch_id, jobs: [] }; seen.set(m.batch_id, g); out.push(g) }
      g.jobs.push(m)
    }
    for (const g of out) g.jobs.sort((a, b) => (order.get(a.garment?.size) ?? 99) - (order.get(b.garment?.size) ?? 99))
    return out
  }, [mockups, opts])

  // Ek se zyada mockup bhejna. Ek nakaam ho to baqi phir bhi jate hain, aur
  // aakhir me ginti batai jati hai — khamoshi se aadha bhej dena bura hai.
  const sendMany = async (jobs) => {
    const list = jobs.filter((j) => j.status === 'ready')
    if (!list.length) { oops(new Error('Nothing ready to send.')); return }
    setBusy('send')
    let done = 0
    const bad = []
    for (const j of list) { try { await sendOne(j); done++ } catch (e) { bad.push(`${j.garment?.size || j.job_id}: ${e?.message || 'failed'}`) } }
    setBusy('')
    if (bad.length) setErr(`${done} sent · ${bad.length} failed — ${bad[0]}`)
    else say(`${done} mockup${done === 1 ? '' : 's'} sent to the customer.`)
  }

  const removeJob = async (job) => {
    try {
      await api.del(`/api/design-studio/mockups/${esc(cid)}/${esc(job.job_id)}`)
      setMockups((xs) => xs.filter((x) => x.job_id !== job.job_id))
      setPicked((x) => { const n = new Set(x); n.delete(job.job_id); return n })
      say('Removed from this conversation — the mockup itself stays in Design Studio.')
    } catch (e) { oops(e) }
  }

  /* ── preview ───────────────────────────────────────────────────────────── */
  const selRow = sel?.kind === 'queue' ? queue.find((x) => x.queue_id === sel.id) : null
  const selJob = sel?.kind === 'out' ? mockups.find((m) => m.job_id === sel.id) : null
  const colorHex = (name) => (opts?.colors || []).find((c) => c.name === name)?.hex
  const sizesOf = (row) => (row.settings.mode === 'Group' ? row.settings.sizes : [row.settings.size])

  useEffect(() => {
    if (!selRow) return
    const list = sizesOf(selRow)
    if (!list.includes(previewSize)) setPreviewSize(list[0] || 'L')
  }, [sel, queue])   // eslint-disable-line react-hooks/exhaustive-deps

  // Is garment type ke blank. Catalog ke naam Design Studio se poori tarah
  // nahi milte (wahan "Polo TShirt", yahan "Polo"), is liye jab koi na mile to
  // saare dikha dete hain — khali dropdown dene se behtar hai.
  const stylesForType = (type) => {
    const mine = styles.filter((x) => String(x.garment_type || '').toLowerCase() === String(type || '').toLowerCase())
    return mine.length ? mine : styles
  }

  // Jis garment type ke liye jo size Design Studio ke paas waqai maujood hain.
  const sizesForType = (type) => {
    const have = new Set((opts?.garments || []).filter((g) => g.type === type).map((g) => g.size))
    const all = opts?.sizes || []
    const list = all.filter((s) => have.has(s))
    return list.length ? list : all
  }

  if (!cid) return <p className="p-4 text-[12px] text-slate-500">Open a conversation first.</p>

  const SEL = 'rounded-md border border-slate-200 bg-white px-1.5 py-1 text-[11px] text-slate-800 outline-none focus:border-brand-400'
  const NUM = 'w-[64px] rounded-md border border-slate-200 bg-white px-1.5 py-1 text-[11px] text-slate-800 outline-none focus:border-brand-400'
  const TH = 'whitespace-nowrap px-2 py-2 text-left text-[10px] font-bold uppercase tracking-wide text-slate-400'
  const LINK = 'rounded px-1 py-0.5 text-[11px] font-semibold text-brand-600 hover:bg-brand-50'

  return (
    <div className="flex min-h-0 flex-col gap-3 text-[12px]">
      {err && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700">{err}</div>}
      {!err && note && <div className="text-[11px] text-brand-600">{note}</div>}

      {!wide && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
          The queue is a wide table — press <b>⤢</b> in the panel header to work in it comfortably.
        </p>
      )}

      {/* ── artwork lagao ── */}
      <section className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1">
            <div className="text-[12px] font-bold text-slate-700">Add artwork to the input queue</div>
            <div className="text-[11px] text-slate-500">Pick one of this customer&apos;s artworks, or upload a new file.</div>
          </div>
          <button onClick={() => setShowAdd((v) => !v)} className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">
            {showAdd ? 'Hide files' : 'Choose from Files'}
          </button>
          {showAdd && (
            <button disabled={!marks.size || !!addJob} onClick={addMarked}
              className="rounded-md bg-slate-800 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-slate-900 disabled:opacity-40">
              {addJob ? `Adding ${addJob.done}/${addJob.total}…` : `Add ${marks.size || ''} to queue`}
            </button>
          )}
          <button onClick={() => fileRef.current?.click()} className="rounded-md bg-brand-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-brand-700">↑ Upload artwork</button>
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => addUpload(e.target.files?.[0])} />
        </div>
        {addJob
          ? (
            <div className="mt-1.5 rounded-md bg-brand-50 px-2 py-1.5 text-[11px] text-brand-700">
              Adding {addJob.done} of {addJob.total}…{adding ? ` · ${adding}` : ''}
              {' '}<span className="text-brand-500">a file takes 20–60 seconds to come off Nextcloud; three are fetched at once and each appears in the queue as it lands</span>
            </div>
          )
          : adding && <div className="mt-1.5 text-[11px] text-brand-600">Preparing {adding}…</div>}
        {showAdd && (
          arts.loading ? <div className="py-3 text-center text-[11px] text-slate-400">Loading this customer&apos;s artworks…</div>
            : arts.list.length === 0 ? <div className="py-3 text-[11px] text-slate-500">No artwork in this customer&apos;s folder{arts.reason ? ` (${arts.reason})` : ''}. Upload one instead.</div>
            : (
              <div className="nice-scroll mt-2 grid max-h-44 grid-cols-[repeat(auto-fill,minmax(92px,1fr))] gap-1.5 overflow-y-auto">
                {arts.list.map((a) => {
                  const ticked = marks.has(a.name)
                  return (
                    <label key={a.name} title={a.name}
                      className={`relative block cursor-pointer overflow-hidden rounded-lg border bg-white ${ticked ? 'border-brand-500 ring-2 ring-brand-200' : 'border-slate-200 hover:border-slate-400'}`}>
                      <input type="checkbox" checked={ticked} disabled={!!addJob}
                        onChange={(e) => setMarks((x) => { const n = new Set(x); e.target.checked ? n.add(a.name) : n.delete(a.name); return n })}
                        className="absolute left-1 top-1 h-3.5 w-3.5 accent-brand-600" />
                      <img src={`/api/lead-artwork-${a.has_thumb ? 'thumb' : 'web'}?folder=${esc(arts.folder || '')}&file=${esc(a.name)}&t=${esc(getToken() || '')}`}
                        alt="" loading="lazy" className="h-16 w-full object-contain" />
                      <div className="truncate px-1 pb-0.5 text-[9px] text-slate-500">{a.artwork_no || a.name}</div>
                    </label>
                  )
                })}
              </div>
            )
        )}
        {/* Tick karna aur lagana do alag kaam hain — button tiles ke saath hi
            rehna chahiye, warna agent tick kar ke intezar karta reh jata hai. */}
        {showAdd && arts.list.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-2">
            <span className="text-[11px] text-slate-500">
              {marks.size ? `${marks.size} ticked` : 'Tick the artwork you want, then add it'}
            </span>
            {marks.size > 0 && !addJob && (
              <button onClick={() => setMarks(new Set())} className="text-[11px] font-semibold text-slate-500 hover:underline">Clear</button>
            )}
            <span className="flex-1" />
            <button disabled={!marks.size || !!addJob} onClick={addMarked}
              className="rounded-md bg-brand-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-brand-700 disabled:opacity-40">
              {addJob ? `Adding ${addJob.done}/${addJob.total}…` : `Add ${marks.size || ''} to queue`}
            </button>
          </div>
        )}
      </section>

      <div className={wide ? 'grid min-h-0 gap-3 xl:grid-cols-[minmax(0,1fr)_272px]' : 'flex min-h-0 flex-col gap-3'}>
        <div className="min-w-0 space-y-3">
          {/* ── INPUT QUEUE ── */}
          <section className="overflow-hidden rounded-lg border border-slate-200 bg-white">
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-3 py-2">
              <h4 className="text-[12px] font-bold text-slate-700">Input queue</h4>
              <span className="rounded bg-brand-50 px-1.5 text-[11px] font-semibold text-brand-700">
                {queue.length} job{queue.length === 1 ? '' : 's'} · {queue.reduce((n, r) => n + sizesOf(r).length, 0)} mockups
              </span>
              <span className="flex-1" />
              <button onClick={processAll} disabled={!queue.length || !!busy}
                className="rounded-md bg-brand-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-brand-700 disabled:opacity-50">
                {busy.startsWith('q') ? 'Generating…' : 'Process all'}
              </button>
            </div>

            {queue.length === 0 ? (
              <p className="px-3 py-5 text-center text-[11px] text-slate-400">
                {marks.size
                  ? <>Nothing queued yet — <b className="text-slate-600">{marks.size} ticked above</b>, press <b className="text-slate-600">Add {marks.size} to queue</b>.</>
                  : 'Nothing queued — add artwork above.'}
              </p>
            ) : (
              <div className="nice-scroll overflow-x-auto">
                <table className="w-full min-w-[1320px] border-collapse">
                  <thead>
                    <tr className="bg-slate-50">
                      <th className={TH}>Artwork</th>
                      <th className={TH}>Queued</th>
                      <th className={TH}>Item</th>
                      <th className={TH}>Style no.</th>
                      <th className={TH}>Artwork size<br /><span className="font-normal normal-case text-slate-400">inches · ratio locked</span></th>
                      <th className={TH}>Colour</th>
                      <th className={TH}>Single / Group</th>
                      <th className={TH}>Size(s)</th>
                      <th className={TH}>Artwork sizing</th>
                      <th className={TH}>Placement</th>
                      <th className={TH}>Top<br /><span className="font-normal normal-case text-slate-400">from shoulder</span></th>
                      <th className={TH}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {queue.map((row) => {
                      const s = row.settings || {}
                      const art = artInfo[row.artwork_id] || s.art || {}
                      const pl = opts?.placements?.[s.place]
                      const group = s.mode === 'Group'
                      const def = Number(pl?.default_width_in) || 11
                      const w = Number(s.width) || def
                      const d = dimsFor(row, group ? s.ref : s.size, art)
                      const on = sel?.kind === 'queue' && sel.id === row.queue_id
                      const open = expanded.has(row.queue_id)
                      const sizeList = sizesForType(s.item)
                      return (
                        <Fragment key={row.queue_id}>
                          <tr onClick={() => setSel({ kind: 'queue', id: row.queue_id })}
                            className={`cursor-pointer border-t border-slate-100 align-middle ${on ? 'bg-brand-50/60' : 'hover:bg-slate-50'}`}>
                            <td className="px-2 py-2">
                              <div className="flex items-center gap-2">
                                <span className="grid h-11 w-11 shrink-0 place-items-center overflow-hidden rounded bg-slate-100">
                                  {(s.art?.file_url || art.file_url)
                                    ? <img src={s.art?.file_url || art.file_url} alt="" className="max-h-10 max-w-full object-contain" />
                                    : <span className="text-[9px] font-bold text-slate-400">ART</span>}
                                </span>
                                <span className="min-w-0">
                                  <span className="block max-w-[150px] truncate font-semibold text-slate-800">{row.name}</span>
                                  {group && (
                                    <button onClick={(e) => { e.stopPropagation(); setExpanded((x) => { const n = new Set(x); n.has(row.queue_id) ? n.delete(row.queue_id) : n.add(row.queue_id); return n }) }}
                                      className="text-[10px] font-semibold text-brand-600">
                                      {open ? '▾ Hide' : '▸ View'} {(s.sizes || []).length} sizes
                                    </button>
                                  )}
                                </span>
                              </div>
                            </td>
                            <td className="whitespace-nowrap px-2 py-2 text-[11px] text-slate-500">{clock(row.created_at)}</td>
                            <td className="px-2 py-2">
                              <select className={SEL} value={s.item} onClick={(e) => e.stopPropagation()}
                                onChange={(e) => { const item = e.target.value; const avail = sizesForType(item)
                                  patch(row, { item, size: avail.includes(s.size) ? s.size : (avail[0] || 'L'), sizes: (s.sizes || []).filter((x) => avail.includes(x)) }) }}>
                                {(opts?.garment_types || ['T-Shirt']).map((t) => <option key={t}>{t}</option>)}
                              </select>
                            </td>
                            <td className="px-2 py-2" onClick={(e) => e.stopPropagation()}>
                              <select className={`${SEL} max-w-[150px]`} value={s.style || ''}
                                onChange={(e) => patch(row, { style: e.target.value })}>
                                <option value="">(any blank)</option>
                                {stylesForType(s.item).map((x) => (
                                  <option key={x.id || x.sku} value={x.sku}>{x.sku} — {x.name}</option>
                                ))}
                              </select>
                            </td>
                            <td className="px-2 py-2">
                              <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                                <input type="number" min="0.5" max={pl?.max_width_in || 20} step="0.01" className={NUM} value={w}
                                  onChange={(e) => patch(row, { width: Number(e.target.value), overrides: {} })} />
                                <span className="text-slate-400">×</span>
                                <span className="w-[52px] rounded-md bg-slate-50 px-1.5 py-1 text-[11px] text-slate-500">{d.h}&quot;</span>
                              </div>
                              <label className="mt-0.5 flex items-center gap-1 text-[10px] text-slate-400" onClick={(e) => e.stopPropagation()}>
                                <input type="checkbox" className="h-3 w-3 accent-brand-600" checked={round(w) === round(def)}
                                  onChange={() => patch(row, { width: def, overrides: {} })} />
                                Default {def}&quot;{pl?.max_width_in ? ` · max ${pl.max_width_in}"` : ''}
                              </label>
                            </td>
                            <td className="px-2 py-2" onClick={(e) => e.stopPropagation()}>
                              <div className="flex items-center gap-1.5">
                                {/* Asli rang saamne — naam parh kar andaza lagane se behtar.
                                    Safed par lakeer, warna safed pas-manzar me gayab. */}
                                <span className="h-4 w-4 shrink-0 rounded border border-slate-300"
                                  style={{ background: colorHex(s.color) || '#ccc' }} />
                                <select className={SEL} value={s.color} onChange={(e) => patch(row, { color: e.target.value })}>
                                  {(opts?.colors || []).map((c) => <option key={c.name}>{c.name}</option>)}
                                </select>
                              </div>
                            </td>
                            <td className="px-2 py-2">
                              <select className={SEL} value={s.mode} onClick={(e) => e.stopPropagation()}
                                onChange={(e) => { const mode = e.target.value
                                  patch(row, { mode, sizes: mode === 'Group' ? ((s.sizes || []).length > 1 ? s.sizes : sizeList.slice(0, 4)) : [s.size] }) }}>
                                <option>Single</option><option>Group</option>
                              </select>
                            </td>
                            <td className="px-2 py-2" onClick={(e) => e.stopPropagation()}>
                              {!group ? (
                                <select className={SEL} value={s.size} onChange={(e) => patch(row, { size: e.target.value, sizes: [e.target.value] })}>
                                  {sizeList.map((x) => <option key={x}>{x}</option>)}
                                </select>
                              ) : (
                                <details className="rounded-md border border-slate-200 bg-white">
                                  <summary className="cursor-pointer list-none px-1.5 py-1 text-[11px]">{(s.sizes || []).length} sizes · {(s.sizes || []).join(', ') || 'none'}</summary>
                                  <div className="grid grid-cols-3 gap-1 border-t border-slate-100 p-1.5">
                                    {sizeList.map((x) => (
                                      <label key={x} className="flex items-center gap-1 text-[10px]">
                                        <input type="checkbox" className="h-3 w-3 accent-brand-600" checked={(s.sizes || []).includes(x)}
                                          onChange={(e) => {
                                            const next = e.target.checked ? [...(s.sizes || []), x] : (s.sizes || []).filter((y) => y !== x)
                                            if (!next.length) { oops(new Error('Keep at least one size.')); return }
                                            patch(row, { sizes: sizeList.filter((y) => next.includes(y)) })
                                          }} />{x}
                                      </label>
                                    ))}
                                  </div>
                                </details>
                              )}
                            </td>
                            <td className="px-2 py-2" onClick={(e) => e.stopPropagation()}>
                              {!group ? <span className="text-[11px] text-slate-400">Single artwork</span> : (
                                <>
                                  <select className={SEL} value={s.sizing} onChange={(e) => patch(row, { sizing: e.target.value, factors: {}, overrides: {} })}>
                                    <option>Same size</option><option>Proportionate</option>
                                  </select>
                                  {s.sizing === 'Proportionate' && (
                                    <label className="mt-1 flex items-center gap-1 text-[10px] text-slate-400">
                                      Base
                                      <select className={SEL} value={s.ref} onChange={(e) => patch(row, { ref: e.target.value, factors: {}, overrides: {} })}>
                                        {(s.sizes || []).map((x) => <option key={x}>{x}</option>)}
                                      </select>
                                    </label>
                                  )}
                                </>
                              )}
                            </td>
                            <td className="px-2 py-2" onClick={(e) => e.stopPropagation()}>
                              <select className={SEL} value={s.place}
                                onChange={(e) => { const place = e.target.value
                                  patch(row, { place, width: Number(opts?.placements?.[place]?.default_width_in) || 11, overrides: {} }) }}>
                                {Object.values(opts?.placements || {}).map((p) => <option key={p.name} value={p.name}>{p.label}</option>)}
                              </select>
                            </td>
                            <td className="px-2 py-2" onClick={(e) => e.stopPropagation()}>
                              <select className={SEL} value={String(s.top)} onChange={(e) => patch(row, { top: e.target.value })}>
                                <option value="default">Default · {pl?.top_in ?? 7}&quot;</option>
                                {[2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8, 9, 10].map((n) => <option key={n} value={n}>{n}&quot;</option>)}
                              </select>
                            </td>
                            <td className="px-2 py-2" onClick={(e) => e.stopPropagation()}>
                              <div className="flex flex-wrap gap-0.5">
                                <button className={LINK} disabled={!!busy} onClick={() => processRow(row)}>{busy === `q${row.queue_id}` ? 'Working…' : (group ? 'Process group' : 'Process')}</button>
                                <button className={LINK} onClick={() => duplicate(row)}>+ Variation</button>
                                <button className="rounded px-1 py-0.5 text-[11px] font-semibold text-rose-600 hover:bg-rose-50" onClick={() => removeRow(row)}>Delete</button>
                              </div>
                            </td>
                          </tr>

                          {group && open && (
                            <tr className="border-l-2 border-brand-400 bg-slate-50/70">
                              <td colSpan={12} className="px-3 py-2">
                                <div className="mb-1.5 text-[11px] text-slate-500">
                                  <b className="text-slate-700">{row.name}</b> · {s.sizing}
                                  {s.sizing === 'Proportionate'
                                    ? ` · base ${s.ref} at ${w}" — the ladder below is a starting guess, edit any size.`
                                    : ' · every size prints at the same width.'}
                                </div>
                                <table className="w-full border-collapse bg-white text-[11px]">
                                  <thead>
                                    <tr className="bg-slate-50">
                                      <th className={TH}>Size</th><th className={TH}>Scale</th>
                                      <th className={TH}>Width (in)</th><th className={TH}>Height (in)</th><th className={TH}>Preview</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {(s.sizes || []).map((x) => {
                                      const dd = dimsFor(row, x, art)
                                      return (
                                        <tr key={x} className="border-t border-slate-100">
                                          <td className="px-2 py-1.5 font-semibold text-slate-700">{x}{x === s.ref && s.sizing === 'Proportionate' ? ' · base' : ''}</td>
                                          <td className="px-2 py-1.5">
                                            {s.sizing === 'Proportionate'
                                              ? <input type="number" min="20" max="150" step="1" className={NUM} value={round(dd.factor * 100)}
                                                  onChange={(e) => { const f = Number(e.target.value) / 100
                                                    const ov = { ...(s.overrides || {}) }; delete ov[x]
                                                    patch(row, { factors: { ...(s.factors || {}), [x]: f }, overrides: ov }) }} />
                                              : <span className="text-slate-400">100%</span>}
                                          </td>
                                          <td className="px-2 py-1.5">
                                            <input type="number" min="0.5" max={pl?.max_width_in || 20} step="0.01" className={NUM} value={dd.w}
                                              disabled={s.sizing !== 'Proportionate'}
                                              onChange={(e) => patch(row, { overrides: { ...(s.overrides || {}), [x]: Number(e.target.value) } })} />
                                          </td>
                                          <td className="px-2 py-1.5 text-slate-500">{dd.h}&quot;</td>
                                          <td className="px-2 py-1.5">
                                            <button className={LINK} onClick={() => { setSel({ kind: 'queue', id: row.queue_id }); setPreviewSize(x) }}>Show</button>
                                          </td>
                                        </tr>
                                      )
                                    })}
                                  </tbody>
                                </table>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <div className="border-t border-slate-100 px-3 py-1.5 text-[10px] text-slate-400">
              Single or Group · pick sizes · Same size or Proportionate · expand a group to set each size
            </div>
          </section>

          {/* ── OUTPUT QUEUE ── */}
          <section className="overflow-hidden rounded-lg border border-slate-200 bg-white">
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-3 py-2">
              <h4 className="text-[12px] font-bold text-slate-700">Output queue</h4>
              <span className="rounded bg-emerald-50 px-1.5 text-[11px] font-semibold text-emerald-700">{mockups.length} mockups</span>
              <span className="flex-1" />
              <button onClick={() => loadMockups().catch(oops)} className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">↻ Refresh</button>
            </div>
            {mockups.length === 0 ? (
              <p className="px-3 py-5 text-center text-[11px] text-slate-400">Nothing generated yet.</p>
            ) : (
              <div className="nice-scroll overflow-x-auto">
                <table className="w-full min-w-[700px] border-collapse">
                  <thead>
                    <tr className="bg-slate-50">
                      <th className={TH}>Mockup</th><th className={TH}>Made</th><th className={TH}>Garment</th>
                      <th className={TH}>Printed size</th><th className={TH}>Status</th><th className={TH}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {groups.map((grp) => {
                      const head = grp.jobs[0]
                      const many = grp.jobs.length > 1
                      const g = head.garment || {}
                      const open = expanded.has(grp.key)
                      const on = sel?.kind === 'out' && grp.jobs.some((j) => j.job_id === sel.id)
                      const chosen = grp.jobs.filter((j) => picked.has(j.job_id))
                      // Naap tabhi ek likho jab waqai sab ki ek ho.
                      const sameSize = many && grp.jobs.every((j) =>
                        j.final_print_width_in === head.final_print_width_in && j.final_print_height_in === head.final_print_height_in)
                      const approved = grp.jobs.filter((j) => j.agent_status === 'approved').length
                      return (
                        <Fragment key={grp.key}>
                          <tr onClick={() => setSel({ kind: 'out', id: head.job_id })}
                            className={`cursor-pointer border-t border-slate-100 ${on ? 'bg-brand-50/60' : 'hover:bg-slate-50'}`}>
                            <td className="px-2 py-2">
                              <span className="grid h-12 w-12 place-items-center overflow-hidden rounded bg-slate-100">
                                {head.status === 'ready'
                                  ? <img src={`/api/design-studio/mockup-image/${esc(cid)}/${esc(head.job_id)}`} alt="" loading="lazy" className="max-h-11 object-contain" />
                                  : <span className="text-[9px] text-slate-400">{head.status}</span>}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-2 py-2 text-[11px] text-slate-500">{clock(head.created_at)}</td>
                            <td className="px-2 py-2">
                              <div className="font-semibold text-slate-800">
                                {g.type}{many ? '' : ` · ${g.size || ''}`}
                              </div>
                              <div className="text-[11px] text-slate-500">{[g.color, g.side].filter(Boolean).join(' · ')}</div>
                              {many && (
                                <>
                                  <div className="text-[11px] text-slate-600">{grp.jobs.map((j) => j.garment?.size).filter(Boolean).join(', ')}</div>
                                  <button onClick={(e) => { e.stopPropagation(); setExpanded((x) => { const n = new Set(x); n.has(grp.key) ? n.delete(grp.key) : n.add(grp.key); return n }) }}
                                    className="text-[10px] font-semibold text-brand-600">
                                    {open ? '▾ Hide' : '▸ View'} {grp.jobs.length} mockups
                                  </button>
                                </>
                              )}
                            </td>
                            <td className="px-2 py-2">
                              {many && !sameSize
                                ? <div className="text-[11px] text-slate-500">by size — open the group</div>
                                : <div className="text-slate-700">{head.final_print_width_in}&quot; × {head.final_print_height_in}&quot;{many ? ' each' : ''}</div>}
                              {/* Engine apni hadd se bahar ki chaudai ghata deta hai — chhupana nahi chahiye. */}
                              {!many && head.scale_status && head.scale_status !== 'requested_width_used' && (
                                <div className="text-[10px] text-amber-700">asked {head.requested_print_width_in}&quot; · {String(head.scale_status).replace(/_/g, ' ')}</div>
                              )}
                              {(head.warnings || []).length > 0 && (
                                <div className="text-[10px] text-amber-700" title={(head.warnings || []).map((x) => x.message).join('\n')}>
                                  {(head.warnings || []).length} warning{(head.warnings || []).length === 1 ? '' : 's'}
                                </div>
                              )}
                            </td>
                            <td className="px-2 py-2 text-[11px]">
                              {many
                                ? <div className="text-slate-600">{approved}/{grp.jobs.length} approved</div>
                                : <>
                                    <div className="text-slate-600">agent: {String(head.agent_status || '').replace(/_/g, ' ')}</div>
                                    <div className="text-slate-400">customer: {String(head.customer_status || '').replace(/_/g, ' ')}</div>
                                  </>}
                            </td>
                            <td className="px-2 py-2" onClick={(e) => e.stopPropagation()}>
                              <div className="flex flex-wrap gap-0.5">
                                <button className={LINK} onClick={() => setSel({ kind: 'out', id: head.job_id })}>Preview</button>
                                {!many && head.agent_status === 'pending' && <button className={LINK} disabled={!!busy} onClick={() => decide(head, 'agent_review', 'approved')}>Approve</button>}
                                <button className={LINK} disabled={!!busy} onClick={() => sendMany(grp.jobs)}>
                                  {busy === 'send' ? 'Sending…' : (many ? 'Send group' : 'Send')}
                                </button>
                                {many && (
                                  <button className={LINK} disabled={!!busy || !chosen.length}
                                    onClick={() => { if (!chosen.length) { setExpanded((x) => new Set(x).add(grp.key)); say('Tick the sizes you want, then press Send selected.'); return } sendMany(chosen) }}>
                                    Send selected{chosen.length ? ` (${chosen.length})` : ''}
                                  </button>
                                )}
                                <button className={LINK} onClick={() => backToQueue(head)}>Edit / Variation</button>
                                <button className="rounded px-1 py-0.5 text-[11px] font-semibold text-rose-600 hover:bg-rose-50"
                                  title="Takes it off this conversation's list. The mockup stays in Design Studio."
                                  onClick={() => { if (many) grp.jobs.forEach(removeJob); else removeJob(head) }}>
                                  Remove
                                </button>
                              </div>
                            </td>
                          </tr>

                          {many && open && grp.jobs.map((j) => {
                            const clamped = j.scale_status && j.scale_status !== 'requested_width_used'
                            return (
                              <tr key={j.job_id} className="border-l-2 border-brand-400 bg-slate-50/70 text-[11px]">
                                <td className="py-1.5 pl-3 pr-2">
                                  <label className="flex items-center gap-1.5">
                                    <input type="checkbox" className="h-3 w-3 accent-brand-600" checked={picked.has(j.job_id)}
                                      onChange={(e) => setPicked((x) => { const n = new Set(x); e.target.checked ? n.add(j.job_id) : n.delete(j.job_id); return n })} />
                                    <span className="grid h-9 w-9 place-items-center overflow-hidden rounded bg-white">
                                      {j.status === 'ready'
                                        ? <img src={`/api/design-studio/mockup-image/${esc(cid)}/${esc(j.job_id)}`} alt="" loading="lazy" className="max-h-8 object-contain" />
                                        : <span className="text-[9px] text-slate-400">{j.status}</span>}
                                    </span>
                                  </label>
                                </td>
                                <td className="px-2 py-1.5 font-semibold text-slate-700">{j.garment?.size}</td>
                                <td className="px-2 py-1.5 text-slate-500">{j.garment?.color}</td>
                                <td className="px-2 py-1.5">
                                  <span className="text-slate-700">{j.final_print_width_in}&quot; × {j.final_print_height_in}&quot;</span>
                                  {clamped && <div className="text-[10px] text-amber-700">asked {j.requested_print_width_in}&quot; · {String(j.scale_status).replace(/_/g, ' ')}</div>}
                                </td>
                                <td className="px-2 py-1.5 text-slate-500">{String(j.agent_status || '').replace(/_/g, ' ')}</td>
                                <td className="px-2 py-1.5">
                                  <div className="flex flex-wrap gap-0.5">
                                    <button className={LINK} onClick={() => setSel({ kind: 'out', id: j.job_id })}>Preview</button>
                                    {j.agent_status === 'pending' && <button className={LINK} disabled={!!busy} onClick={() => decide(j, 'agent_review', 'approved')}>Approve</button>}
                                    <button className={LINK} disabled={!!busy || j.status !== 'ready'} onClick={() => sendMockup(j)}>{busy === `s${j.job_id}` ? 'Sending…' : 'Send'}</button>
                                    <button className="rounded px-1 py-0.5 text-[11px] font-semibold text-rose-600 hover:bg-rose-50" onClick={() => removeJob(j)}>Remove</button>
                                  </div>
                                </td>
                              </tr>
                            )
                          })}
                        </Fragment>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <div className="border-t border-slate-100 px-3 py-1.5 text-[10px] text-slate-400">
              Sending shows the customer the mockup — it does not record their approval.
            </div>
          </section>
        </div>

        {/* ── PREVIEW ── */}
        <aside className="overflow-hidden rounded-lg border border-slate-200 bg-white xl:sticky xl:top-2 xl:self-start">
          <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2">
            <h4 className="text-[12px] font-bold text-slate-700">Preview</h4>
            <span className="flex-1" />
            <span className="text-[11px] font-semibold text-brand-600">{selJob ? 'Generated' : selRow ? 'Queued' : ''}</span>
          </div>
          <div className="p-3">
            {!selRow && !selJob && <p className="py-6 text-center text-[11px] text-slate-400">Pick a row to preview it.</p>}

            {selJob && (
              <>
                <div className="truncate text-[12px] font-semibold text-slate-800">{[selJob.garment?.type, selJob.garment?.color, selJob.garment?.size].filter(Boolean).join(' · ')}</div>
                <img src={`/api/design-studio/mockup-image/${esc(cid)}/${esc(selJob.job_id)}`} alt=""
                  className="mx-auto mt-2 max-h-[300px] w-full rounded bg-slate-50 object-contain" />
                <dl className="mt-2 space-y-1 text-[11px]">
                  <div className="flex justify-between border-t border-slate-100 pt-1"><dt className="text-slate-400">Printed size</dt><dd className="font-semibold text-slate-700">{selJob.final_print_width_in}&quot; × {selJob.final_print_height_in}&quot;</dd></div>
                  <div className="flex justify-between border-t border-slate-100 pt-1"><dt className="text-slate-400">Engine</dt><dd className="text-slate-600">{selJob.engine_version}</dd></div>
                </dl>
                {(selJob.warnings || []).map((wn, i) => (
                  <p key={i} className="mt-1.5 rounded bg-amber-50 px-2 py-1 text-[10px] text-amber-800">{wn.message}</p>
                ))}
              </>
            )}

            {selRow && !selJob && (() => {
              const s = selRow.settings
              const art = artInfo[selRow.artwork_id] || s.art || {}
              const list = sizesOf(selRow)
              const d = dimsFor(selRow, previewSize, art)
              return (
                <>
                  <div className="truncate text-[12px] font-semibold text-slate-800">{selRow.name}</div>
                  <div className="text-[11px] text-slate-500">{opts?.placements?.[s.place]?.label} · {previewSize}</div>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {list.map((x) => (
                      <button key={x} onClick={() => setPreviewSize(x)}
                        className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${x === previewSize ? 'bg-brand-600 text-white' : 'border border-slate-200 text-slate-600 hover:bg-slate-50'}`}>{x}</button>
                    ))}
                  </div>
                  <div className="mt-2 rounded bg-slate-50 py-3">
                    <Sketch row={selRow} size={previewSize} art={art} opts={opts} colorHex={colorHex(s.color)} />
                  </div>
                  <dl className="mt-2 space-y-1 text-[11px]">
                    <div className="flex justify-between border-t border-slate-100 pt-1"><dt className="text-slate-400">Garment</dt><dd className="font-semibold text-slate-700">{s.item} · {s.color}</dd></div>
                    <div className="flex justify-between border-t border-slate-100 pt-1"><dt className="text-slate-400">Artwork size</dt><dd className="font-semibold text-slate-700">{d.w}&quot; × {d.h}&quot;</dd></div>
                    <div className="flex justify-between border-t border-slate-100 pt-1"><dt className="text-slate-400">Generation</dt><dd className="text-slate-600">{s.mode}{s.mode === 'Group' ? ` · ${s.sizing}` : ''}</dd></div>
                  </dl>
                  <p className="mt-2 text-[10px] leading-snug text-slate-400">
                    A sketch, not the render — it shows roughly where the artwork lands. Press <b>Process</b> and the
                    real mockup appears in the output queue.
                  </p>
                </>
              )
            })()}
          </div>
        </aside>
      </div>
    </div>
  )
}

export default MockupStudio
