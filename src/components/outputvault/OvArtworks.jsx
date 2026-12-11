// Output Vault → Artworks tab (owner ke mockups 80/81).
// Data: GET /api/output-vault/artworks (server/ov-artworks.js) — Design Studio vault ki output
// files (Ai-Gen Wrk / Ai-Gen Fnl / Mock-ups / Gangsheets) is customer ya sab customers ki.
// Chalta hai: list, preview, "Open in chat", Send Now (confirm ke baad, chat ke apne
// /api/meta/send-file raste se), Edit Timer (1 Dec 2026: waqt aane par server khud bhejta hai —
// /api/output-vault/artworks/schedule), Send Mode filter. Status teen: RTS / Scheduled / Sent.
// Send Mode: Manual by default, Auto jab Edit Timer laga ho (Auto Setting On / Off saath chalta hai).
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, getToken } from '../../lib/api.js'
import ImageLightbox from '../ImageLightbox.jsx'
import { ChevronDown, Download, Maximize2, X, ZoomIn, ZoomOut } from '../dsvault/icons'
import '../dsvault/vault-x.css'
import {
  stickyAct, stickyStatus, stickyStatusStyle, actStyle, rowBg, ymd, when, ICONS, Countdown, Modal,
  OvPill, SearchBox, useRowSelection, SelectAllBox, RowBox, BulkBar, BulkConfirm, runBulk,
} from './OvPayments.jsx'

const CATS = [
  { id: 'ai_wrk', label: 'Ai-Gen Wrk', short: 'Ai-Gen Wrk', tone: 'text-violet-600', icon: <><path d="m12 2 10 5-10 5L2 7z" /><path d="m2 12 10 5 10-5" /><path d="m2 17 10 5 10-5" /></> },
  { id: 'ai_fnl', label: 'Ai-Gen Fnl', short: 'Ai-Gen Fnl', tone: 'text-fuchsia-600', icon: <><path d="m3 21 12-12" /><path d="m14 4 1-2 1 2 2 1-2 1-1 2-1-2-2-1z" /><path d="m19 10 .7-1.3L21 8l-1.3-.7L19 6l-.7 1.3L17 8l1.3.7z" /></> },
  { id: 'mockup', label: 'Mock-ups', short: 'Mock-up', tone: 'text-brand-600', icon: <><rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8M12 17v4" /></> },
  { id: 'gangsheet', label: 'Gangsheets', short: 'Gangsheet', tone: 'text-sky-600', icon: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></> },
]
const CAT_LABEL = { ai_wrk: 'Ai-Gen Wrk', ai_fnl: 'Ai-Gen Fnl', mockup: 'Mock-up', gangsheet: 'Gangsheet', other: 'Other' }
const STATUS_TIP = { rts: 'Ready to send — not yet sent in this chat', scheduled: 'On a timer — the CRM sends it at the set time', sent: 'Already sent in this chat', no_chat: 'This customer has no CRM chat' }

const Svg = ({ d, s = 18, className = '' }) => <svg width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>{d}</svg>
const withT = (u) => (u ? `${u}${u.includes('?') ? '&' : '?'}t=${encodeURIComponent(getToken() || '')}` : '')
const dateStr = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
const timeStr = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
function ago(iso, now) {
  if (!iso) return '—'
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60000))
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ${m % 60 ? `${m % 60}m ` : ''}ago`
  return `${Math.floor(h / 24)}d ago`
}
const titleOf = (n = '') => n.replace(/\.[A-Za-z0-9]{2,5}$/, '')
function chanIcon(ch) {
  const c = String(ch || '').toLowerCase()
  if (c.includes('insta')) return <span className="grid h-5 w-5 place-items-center rounded-full bg-gradient-to-tr from-amber-400 via-pink-500 to-violet-600 text-white"><Svg s={11} d={<><rect x="3" y="3" width="18" height="18" rx="5" /><circle cx="12" cy="12" r="4" /></>} /></span>
  if (c.includes('whats')) return <span className="grid h-5 w-5 place-items-center rounded-full bg-emerald-500 text-white"><Svg s={11} d={<path d="M21 12a9 9 0 0 1-13 8l-5 1 1-5a9 9 0 1 1 17-4z" />} /></span>
  return <span className="grid h-5 w-5 place-items-center rounded-full bg-gradient-to-tr from-blue-600 to-fuchsia-500 text-white"><Svg s={11} d={<path d="m6 15 4-5 3 3 5-5-4 5-3-3z" />} /></span>
}
const chanName = (ch) => (/facebook|messenger/i.test(ch || '') ? 'Messenger' : ch || '—')
const Chip = ({ children, cls }) => <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[12px] font-medium ring-1 ring-inset ${cls}`}>{children}</span>
const Dash = () => <span className="text-slate-400">—</span>

// Thumbnail: skeleton jab tak aa rahi ho; na aaye to format wala tile + chhota "retry" (khali dabba nahi).
// Retry ek naya ?r= laga kar dobara mangta hai (browser ka purana fail cache na mile).
function Thumb({ src, format, fit = 'h-full w-full', alt = '', big = false }) {
  // src badle to render ke dauran hi reset (effect me nahi — cache se foran aayi tasveer ka onLoad
  // effect se pehle chal kar 'ok' ko wapas 'loading' na kar de).
  const [s, setS] = useState({ src, st: 'loading', n: 0 })   // st: loading | ok | err
  if (s.src !== src) setS({ src, st: 'loading', n: 0 })
  const st = s.src === src ? s.st : 'loading'
  const n = s.src === src ? s.n : 0
  const setSt = (v) => setS((x) => (x.src === src ? { ...x, st: v } : x))
  const setN = (f) => setS((x) => (x.src === src ? { ...x, n: f(x.n) } : x))
  const tag = String(format || 'FILE').toUpperCase().slice(0, 5)
  if (!src) return <span className={`font-bold text-slate-400 ${big ? 'text-[15px]' : 'text-[11px]'}`}>{tag}</span>
  return (
    <span className="relative grid h-full w-full place-items-center">
      {st === 'loading' && <span aria-hidden="true" className="absolute inset-0 animate-pulse bg-slate-200/80" />}
      {st === 'err' ? (
        <span className="flex flex-col items-center gap-0.5 text-center">
          <span className={`font-bold text-slate-500 ${big ? 'text-[15px]' : 'text-[11px]'}`}>{tag}</span>
          <button type="button" title="Try loading the image again" onClick={(e) => { e.stopPropagation(); setSt('loading'); setN((x) => x + 1) }}
            className={`rounded px-1 font-semibold text-brand-700 hover:bg-brand-50 hover:underline ${big ? 'text-[13px]' : 'text-[10px]'}`}>{big ? 'Preview failed — retry' : 'retry'}</button>
        </span>
      ) : (
        <img key={n} src={n ? `${src}${src.includes('?') ? '&' : '?'}r=${n}` : src} alt={alt} loading="lazy" decoding="async"
          onLoad={() => setSt('ok')} onError={() => setSt('err')}
          className={`${fit} object-contain transition-opacity ${st === 'ok' ? 'opacity-100' : 'opacity-0'}`} />
      )}
    </span>
  )
}

async function blobToDataUrl(blob) {
  return new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(blob) })
}

const pad2 = (n) => String(n).padStart(2, '0')
const localInput = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
// Send Mode (owner, 1 Dec 2026): Manual by default; Auto once Edit Timer is set. Auto Setting On / Off follows it.
const MODE_CHIP = { Auto: 'bg-orange-50 text-orange-700 ring-orange-200', Manual: 'bg-amber-50 text-amber-800 ring-amber-200' }
const SETTING_CHIP = { On: 'bg-orange-50 text-orange-700 ring-orange-200', Off: 'bg-slate-100 text-slate-600 ring-slate-200' }

// Timer (HH:MM:SS): ulti ginti jab tak timer laga ho; fail ho to "Failed" (wajah tooltip me).
function TimerCell({ a }) {
  const t = a.timer
  if (a.status === 'scheduled' && t?.status === 'pending') return <span title={`Sends ${when(t.send_at)}${t.by_name ? ` as ${t.by_name}` : ''}`} className="inline-flex rounded-lg bg-orange-50 px-2 py-1 text-[12px] text-orange-700 ring-1 ring-inset ring-orange-200"><Countdown to={t.send_at} /></span>
  if (t?.status === 'sending') return <span className="whitespace-nowrap text-[12px] font-semibold text-orange-700">Sending…</span>
  if (t?.status === 'failed') return <span title={t.error || ''} className="whitespace-nowrap rounded-lg bg-rose-50 px-2 py-1 text-[12px] font-semibold text-rose-700 ring-1 ring-inset ring-rose-200">Failed</span>
  return <Dash />
}


// ── Side panel, drawn like Printshop's Artwork Vault panel (ArtworkVaultPanel.tsx; same vault-x.css) ──
const ZOOMS = ['25', '50', '100', '200', '400']
async function downloadFile(a) {
  const r = await fetch(a.file_url, { headers: { Authorization: `Bearer ${getToken() || ''}` }, cache: 'no-store' })
  if (!r.ok) throw new Error('Download failed')
  const url = URL.createObjectURL(await r.blob())
  const link = document.createElement('a'); link.href = url; link.download = a.file_name || 'artwork'; link.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
function ArtPanel({ a, now, sending, canSend, sendTip, onClose, onBig, onSend, onTimer }) {
  const [zoom, setZoom] = useState('fit')
  const [dims, setDims] = useState(null)
  const [failed, setFailed] = useState(false)
  const [dl, setDl] = useState('')
  useEffect(() => { setZoom('fit'); setDims(null); setFailed(false); setDl('') }, [a.id])
  const pct = zoom === 'fit' ? null : Number(zoom)
  const stepZoom = (dir) => {
    const list = ZOOMS.map(Number); const cur = pct ?? 100
    const next = dir > 0 ? list.find((z) => z > cur) : [...list].reverse().find((z) => z < cur)
    setZoom(String(next ?? cur))
  }
  const src = a.is_image ? withT(a.file_url) : ''
  const stKey = STATUS_TIP[a.status] ? a.status : 'rts'
  const t = a.timer
  return (
    <aside className="avx-panel ov-panel" aria-label="Artwork details" data-testid="ov-side-panel">
      <button type="button" className="avx-panel-x" onClick={onClose} aria-label="Close details" title="Close (Esc)"><X size={20} /></button>
      <div className="avx-stage ov-stage">
        {src && !failed
          ? <div className={`avx-canvas${pct ? ' zoomed' : ''}`}>
              <img src={src} alt={a.file_name} draggable={false} onClick={onBig} title="Click to see it full screen" style={{ cursor: 'zoom-in', ...(pct && dims ? { width: dims.w * pct / 100, height: dims.h * pct / 100, maxWidth: 'none', maxHeight: 'none' } : {}) }}
                onLoad={(e) => setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} onError={() => setFailed(true)} />
            </div>
          : <div className="avx-stage-empty">{!a.is_image ? `No preview (${a.format || 'file'})` : 'Preview not available'}</div>}
      </div>
      {src && <div className="avx-zoombar">
        <label className="avx-fit"><select value={zoom} onChange={(e) => setZoom(e.target.value)} aria-label="Zoom">
          <option value="fit">Fit</option>{ZOOMS.map((z) => <option key={z} value={z}>{z}%</option>)}</select><ChevronDown size={14} /></label>
        <span className="avx-zoomctl">
          <button type="button" onClick={() => stepZoom(-1)} aria-label="Zoom out"><ZoomOut size={18} /></button>
          <b>{pct ?? 100}%</b>
          <button type="button" onClick={() => stepZoom(1)} aria-label="Zoom in"><ZoomIn size={18} /></button>
        </span>
        <button type="button" className="avx-full" onClick={onBig} aria-label="Full screen" title="Full screen"><Maximize2 size={18} /></button>
      </div>}

      {a.status === 'scheduled' && t && (
        <div className="ov-timer">
          <div><b>Sends {when(t.send_at)}</b><span>{t.by_name ? `as ${t.by_name}` : 'automatically'}</span></div>
          <Countdown to={t.send_at} className="ov-timer-count" />
        </div>
      )}
      {t?.status === 'failed' && <div className="ov-timer failed"><div><b>Timer send failed</b><span>{t.error || 'unknown error'} — send it now or set the timer again.</span></div></div>}

      <dl className="avx-facts">
        <dt>Artwork Name</dt><dd>{titleOf(a.file_name)}</dd>
        <dt>File Type</dt><dd>{CAT_LABEL[a.file_type] || a.file_type}</dd>
        <dt>Format</dt><dd>{a.format || '—'}</dd>
        <dt>Status</dt><dd><OvPill k={stKey} title={STATUS_TIP[stKey]} /></dd>
        <dt>Lead / Customer</dt><dd>{a.customer || '—'}</dd>
        <dt>Channel</dt><dd>{a.channel ? <span className="inline-flex items-center gap-1.5">{chanIcon(a.channel)}{chanName(a.channel)}</span> : 'No chat linked'}</dd>
        <dt>Send Mode</dt><dd>{a.send_mode ? <Chip cls={MODE_CHIP[a.send_mode]}>{a.send_mode}</Chip> : '—'}</dd>
        <dt>Auto Setting</dt><dd>{a.auto_setting ? <Chip cls={SETTING_CHIP[a.auto_setting]}>{a.auto_setting}</Chip> : '—'}</dd>
        <dt>Timer</dt><dd>{a.status === 'scheduled' && t ? <Countdown to={t.send_at} className="text-orange-700" /> : 'No timer'}</dd>
        <dt>Owner</dt><dd>{a.owner || '—'}</dd>
        {a.status === 'sent' && <><dt>Sent By</dt><dd>{a.sender || '—'}</dd><dt>Sent On</dt><dd>{a.sent_at ? `${dateStr(a.sent_at)}, ${timeStr(a.sent_at)}` : '—'}</dd></>}
        <dt>Linked Artwork</dt><dd>{a.linked_artwork_no
          ? <Link to={a.conversation_id ? `/ds-vault?chat=${encodeURIComponent(a.conversation_id)}` : '/ds-vault'} title="Open the Artwork Vault" className="font-semibold text-brand-700 underline hover:text-brand-800">{a.linked_artwork_no}</Link>
          : '—'}</dd>
        <dt>Added On</dt><dd>{dateStr(a.added_at)}, {timeStr(a.added_at)} <span className="text-slate-500">· {ago(a.added_at, now)}</span></dd>
        <dt>File Name</dt><dd>{a.file_name}</dd>
      </dl>
      {dl && <p className="ov-panel-note">{dl}</p>}

      <div className="avx-actions">
        <button type="button" disabled={!a.conversation_id} title={a.conversation_id ? 'Open the customer’s chat' : 'No chat linked to this customer'}
          onClick={() => { if (a.conversation_id) window.location.assign(`/dashboard?conv=${encodeURIComponent(a.conversation_id)}`) }}>
          <Svg s={18} d={<path d="M21 12a8 8 0 0 1-12 7l-6 2 2-6a8 8 0 1 1 16-3z" />} />Open in Chat</button>
        <button type="button" disabled={!canSend || a.status === 'sent' || sending} onClick={onTimer}
          title={a.status === 'sent' ? 'Already sent to this customer' : sendTip || 'Send this artwork later, at a time you pick'}>
          {ICONS.clock}{a.status === 'scheduled' ? 'Change Timer' : 'Edit Timer'}</button>
        <button type="button" onClick={() => { setDl(''); downloadFile(a).catch((e) => setDl(e.message || 'Download failed')) }}><Download size={18} />Download File</button>
        <button type="button" className="primary" disabled={!canSend || sending} onClick={onSend}
          title={sendTip || (a.status === 'sent' ? 'Already sent once — this sends it again' : 'Send it to the customer’s chat now')}>{ICONS.send}Send Now</button>
      </div>
      {!a.conversation_id && <p className="ov-panel-note">This customer has no chat in the CRM, so nothing can be sent from here.</p>}
      {a.conversation_id && !a.is_image && <p className="ov-panel-note">Only image files can be sent from here.</p>}
    </aside>
  )
}

export default function OvArtworks({ customer, conversationId, range, dateBar = null }) {
  const custRef = conversationId || customer?.conversation_id || customer?.id || ''
  const [data, setData] = useState({ rows: [], counts: {} })
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [sel, setSel] = useState(null)
  const [cat, setCat] = useState('')
  const [status, setStatus] = useState('')
  const [mode, setMode] = useState('')
  const [q, setQ] = useState('')
  const [menu, setMenu] = useState(null)
  const [confirm, setConfirm] = useState(null)
  const [timer, setTimer] = useState(null)   // { a, at: 'YYYY-MM-DDTHH:mm' }
  const [big, setBig] = useState(null)       // the artwork shown full screen
  const [sending, setSending] = useState(false)
  const [note, setNote] = useState(null)
  const [now, setNow] = useState(Date.now())
  const reqRef = useRef(0)
  const inFlight = useRef(false)   // double-click par file do baar na jaye

  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t) }, [])
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [menu])
  // Esc band kare panel.
  useEffect(() => {
    if (!sel || timer || confirm || big) return
    const k = (e) => { if (e.key === 'Escape') setSel(null) }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [sel, timer, confirm, big])

  const load = async ({ quiet = false } = {}) => {
    const my = ++reqRef.current
    if (!quiet) { setLoading(true); setErr('') }
    const p = new URLSearchParams({ tz: String(new Date().getTimezoneOffset()) })
    if (custRef) p.set('customer', custRef)
    if (range?.from) p.set('from', range.from)
    if (range?.to) p.set('to', range.to)
    try {
      const d = await api.get(`/api/output-vault/artworks?${p}`)
      if (my !== reqRef.current) return            // customer badal gaya — purana jawab mat dikhao
      setData(d || { rows: [], counts: {} })
      setSel((s) => (s ? (d?.rows || []).find((x) => x.id === s.id) || null : null))
    } catch (e) {
      if (my !== reqRef.current) return
      if (!quiet) { setErr(e.message); setData({ rows: [], counts: {} }); setSel(null) }
    } finally { if (my === reqRef.current && !quiet) setLoading(false) }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setSel(null); load() }, [custRef, range?.from, range?.to])
  // Timer wali file waqt aane par server bhejta hai — tab khula ho to har minute chupke se taaza karo,
  // taake Scheduled khud Sent ban jaye.
  const hasTimers = (data.rows || []).some((x) => x.status === 'scheduled' || x.timer?.status === 'sending')
  useEffect(() => {
    if (!hasTimers) return undefined
    const t = setInterval(() => load({ quiet: true }), 60e3)
    return () => clearInterval(t)
  }, [hasTimers, custRef, range?.from, range?.to])   // eslint-disable-line react-hooks/exhaustive-deps

  const rows = useMemo(() => {
    const s = q.trim().toLowerCase()
    return (data.rows || []).filter((x) => (!cat || x.file_type === cat) && (!status || x.status === status)
      && (!mode || (mode === 'none' ? !x.send_mode : x.send_mode === mode))
      && (!s || `${x.file_name} ${x.customer || ''} ${x.owner || ''} ${x.linked_artwork_no || ''}`.toLowerCase().includes(s)))
  }, [data.rows, cat, status, mode, q])
  const other = data.counts?.other?.total || 0

  // "No new outputs since <date>": range me kuch na mile to is customer ki sab se taaza file ki tareekh
  // (wahi route, bina tareekh ke) — sirf jab khali ho, aur har customer ke liye ek hi baar.
  const [latest, setLatest] = useState({ ref: null, at: null })
  const rangeOn = Boolean(range?.from || range?.to)
  const newest = (list) => (list || []).reduce((m, x) => (x.added_at && (!m || x.added_at > m) ? x.added_at : m), null)
  useEffect(() => {
    if (loading || err) return undefined
    if (!rangeOn) { setLatest({ ref: custRef, at: newest(data.rows) }); return undefined }
    if ((data.rows || []).length || latest.ref === custRef) return undefined
    let on = true
    const p = new URLSearchParams({ tz: String(new Date().getTimezoneOffset()) })
    if (custRef) p.set('customer', custRef)
    api.get(`/api/output-vault/artworks?${p}`)
      .then((d) => { if (on) setLatest({ ref: custRef, at: newest(d?.rows) }) })
      .catch(() => { if (on) setLatest({ ref: custRef, at: null }) })
    return () => { on = false }
  }, [rangeOn, loading, err, data.rows, custRef])   // eslint-disable-line react-hooks/exhaustive-deps
  const latestAt = latest.ref === custRef ? latest.at : null
  const emptyText = (() => {
    if ((data.rows || []).length) return 'No artworks match these filters.'
    if (!rangeOn) return customer ? `No artwork outputs for ${customer.name} yet.` : 'No artwork outputs yet.'
    if (latestAt && range?.from && ymd(new Date(latestAt)) < range.from) return `No new outputs since ${dateStr(latestAt)}.`
    return 'No artwork outputs in this range.'
  })()

  // Wahi /api/meta/send-file raasta jo chat ka hai. Throw karta hai — single aur bulk dono isi se.
  const sendOne = async (a) => {
    const r = await fetch(a.file_url, { headers: { Authorization: `Bearer ${getToken() || ''}` }, cache: 'no-store' })
    if (!r.ok) throw new Error(r.status === 404 ? 'File could not be fetched from the vault' : `File fetch failed (${r.status})`)
    const blob = await r.blob()
    const fileType = blob.type && blob.type !== 'application/octet-stream' ? blob.type : 'image/jpeg'
    const ext = fileType === 'image/png' ? 'png' : fileType === 'image/jpeg' ? 'jpg' : (a.format || 'jpg').toLowerCase()
    const dataBase64 = await blobToDataUrl(blob)
    const clientTs = Date.now()
    await api.post('/api/meta/send-file', {
      conversationId: a.conversation_id, fileName: `${titleOf(a.file_name)}.${ext}`, fileType, dataBase64, text: '',
      clientTs, clientId: `ov-art-${clientTs}-${Math.random().toString(36).slice(2, 7)}`,
    })
    // Haath se bhej di to laga hua timer hata do — warna server ise dobara na bheje (wo bhi pehle dekhta hai).
    if (a.status === 'scheduled') await api.del(`/api/output-vault/artworks/schedule/${encodeURIComponent(a.id)}`).catch(() => {})
  }

  // ── Checkbox column + bulk Send (sirf image, chat linked, abhi tak na bheji) ──
  const pick = useRowSelection(rows.map((a) => String(a.id)))
  const picked = rows.filter((a) => pick.has(String(a.id)))
  const bulkable = (a) => a.conversation_id && a.is_image && a.status !== 'sent'
  const [bulk, setBulk] = useState(null)   // { items, skipped, step }
  const openBulk = () => { const items = picked.filter(bulkable); setNote(null); setBulk({ items, skipped: picked.length - items.length, step: 0 }) }
  const runBulkSend = async () => {
    if (!bulk || inFlight.current) return
    inFlight.current = true; setSending(true)
    try {
      const res = await runBulk(bulk.items, sendOne, (step) => setBulk((b) => (b ? { ...b, step } : b)))
      setNote({ ok: !res.failed.length, text: res.failed.length ? `${res.ok} sent, ${res.failed.length} failed (${res.failed[0]})` : `${res.ok} artworks sent` })
      setBulk(null); pick.clear(); load()
    } finally { inFlight.current = false; setSending(false) }
  }

  const doSend = async () => {
    const a = confirm
    if (!a?.conversation_id || !a.is_image || inFlight.current) return
    inFlight.current = true
    setSending(true); setNote(null)
    try {
      await sendOne(a)
      setNote({ ok: true, text: `Sent ${titleOf(a.file_name)} to ${a.customer || 'customer'}` })
      setConfirm(null)
      load()
    } catch (e) {
      setNote({ ok: false, text: e.message || 'Send failed' })
      setConfirm(null)
    } finally { inFlight.current = false; setSending(false) }
  }

  // ── Edit Timer: is waqt par server khud bhejega (as you), usi raaste se jo Send Now ka hai ──
  const canSend = (a) => Boolean(a?.conversation_id && a.is_image)
  const sendTip = (a) => (!a.conversation_id ? 'No chat linked to this customer' : !a.is_image ? `Only image files can be sent from here (this is ${a.format || 'not an image'})` : '')
  const openTimer = (a) => {
    setNote(null)
    const at = a.status === 'scheduled' && a.timer?.send_at ? new Date(a.timer.send_at) : new Date(Date.now() + 60 * 60e3)
    setTimer({ a, at: localInput(at), pending: a.status === 'scheduled' })
  }
  const quick = (mins) => setTimer((t) => ({ ...t, at: localInput(new Date(Date.now() + mins * 60e3)) }))
  const tomorrow10 = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(10, 0, 0, 0); setTimer((t) => ({ ...t, at: localInput(d) })) }
  const saveTimer = async () => {
    if (!timer || inFlight.current) return
    const at = new Date(timer.at)
    if (!Number.isFinite(at.getTime())) { setNote({ ok: false, text: 'Pick a date and time' }); return }
    inFlight.current = true; setSending(true)
    try {
      await api.put(`/api/output-vault/artworks/schedule/${encodeURIComponent(timer.a.id)}`, { send_at: at.toISOString() })
      setNote({ ok: true, text: `${titleOf(timer.a.file_name)} will be sent to ${timer.a.customer || 'the customer'} ${when(at.toISOString())}` })
      setTimer(null); load({ quiet: true })
    } catch (e) { setNote({ ok: false, text: e?.message || 'The timer could not be saved' }); setTimer(null) } finally { inFlight.current = false; setSending(false) }
  }
  const removeTimer = async () => {
    if (!timer || inFlight.current) return
    inFlight.current = true; setSending(true)
    try {
      await api.del(`/api/output-vault/artworks/schedule/${encodeURIComponent(timer.a.id)}`)
      setNote({ ok: true, text: `Timer removed — ${titleOf(timer.a.file_name)} will not be sent automatically` })
      setTimer(null); load({ quiet: true })
    } catch (e) { setNote({ ok: false, text: e?.message || 'The timer could not be removed' }) } finally { inFlight.current = false; setSending(false) }
  }

  const fmt = (n) => (n == null ? '—' : n)
  const selKey = sel ? (STATUS_TIP[sel.status] ? sel.status : 'rts') : null
  return (
    <div className={`avx ov-art ${sel ? 'with-panel' : ''}`}>
      <div className="min-w-0">
      {/* Filters */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {dateBar}
        <SearchBox value={q} onChange={setQ} placeholder="Search files or customers..." label="Search artworks" />
        <label className="relative flex items-center">
          <span className="pointer-events-none absolute left-3 text-slate-500"><Svg s={16} d={<path d="m22 2-7 20-4-9-9-4z" />} /></span>
          <select value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Send mode" title="How the artwork went (or will go) to the customer"
            className={`rounded-xl border bg-white py-2 pl-9 pr-3 text-[14px] shadow-sm ${mode ? 'border-brand-300 text-brand-700' : 'border-slate-200 text-slate-700'}`}>
            <option value="">Send Mode: All</option>
            <option value="Manual">Manual</option>
            <option value="Auto">Auto (Edit Timer set)</option>
          </select>
        </label>
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status" className={`rounded-xl border bg-white px-3 py-2 text-[14px] shadow-sm ${status ? 'border-brand-300 text-brand-700' : 'border-slate-200 text-slate-700'}`}>
          <option value="">Status: All</option>
          <option value="rts">RTS (ready to send)</option>
          <option value="scheduled">Scheduled</option>
          <option value="sent">Sent</option>
          <option value="no_chat">No chat linked</option>
        </select>
      </div>

      {/* Category cards — RTS / Scheduled / Sent; a number filters the list to that status */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {CATS.map((c) => {
          const k = data.counts?.[c.id] || {}
          const on = cat === c.id
          const cell = (st, label, value, tone, tip) => (
            <button type="button" title={tip} onClick={(e) => { e.stopPropagation(); setCat(c.id); setStatus(status === st && on ? '' : st) }}
              className={`rounded-lg px-1 py-0.5 transition hover:bg-slate-50 ${on && status === st ? 'bg-slate-100' : ''}`}>
              <div className="truncate text-[11px] text-slate-600 sm:text-[12px]">{label}</div>
              <div className={`text-xl font-bold tabular-nums ${tone}`}>{loading ? '…' : fmt(value ?? 0)}</div>
            </button>
          )
          return (
            <div key={c.id} role="button" tabIndex={0} onClick={() => { setCat(on ? '' : c.id); if (on) setStatus('') }}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setCat(on ? '' : c.id) } }} aria-pressed={on}
              className={`cursor-pointer rounded-2xl border bg-white px-4 py-3 text-left shadow-sm transition ${on ? 'border-brand-400 ring-2 ring-brand-200' : 'border-slate-200 hover:border-brand-200'}`}>
              <div className="flex items-center gap-2.5">
                <Svg s={26} className={c.tone} d={c.icon} />
                <span className="text-[17px] font-bold text-slate-900">{c.label}</span>
              </div>
              <div className="mt-2 grid grid-cols-3 divide-x divide-slate-200 text-center">
                {cell('rts', 'RTS', k.rts, 'text-slate-900', 'Ready to send — not yet sent in chat')}
                {cell('scheduled', 'Scheduled', k.scheduled, 'text-orange-600', 'On a timer — the CRM sends it at the time set with Edit Timer')}
                {cell('sent', 'Sent', k.sent, 'text-emerald-600', 'Already sent in the customer’s chat')}
              </div>
            </div>
          )
        })}
      </div>
      {other > 0 && (
        <button type="button" onClick={() => setCat(cat === 'other' ? '' : 'other')} className={`mt-2 rounded-full px-3 py-1 text-[12px] font-medium ring-1 ring-inset ${cat === 'other' ? 'bg-brand-50 text-brand-700 ring-brand-200' : 'bg-white text-slate-600 ring-slate-200'}`}>
          Other artwork files (no stage in name): {other}
        </button>
      )}

      {note && (
        <div role="status" className={`mt-3 flex items-start justify-between gap-3 rounded-xl px-3 py-2 text-[14px] ${note.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-700'}`}>
          <span>{note.text}</span>
          <button type="button" onClick={() => setNote(null)} aria-label="Dismiss" className="shrink-0 text-[13px] opacity-60 hover:opacity-100">✕</button>
        </div>
      )}

      {pick.count > 0 && <div className="mt-3"><BulkBar s={pick} sendable={picked.filter(bulkable).length} onSend={openBulk} busy={sending}
        sendTip="Send each selected image to its customer's chat (skips non-images, ones already sent, and ones with no chat)" /></div>}

      {/* Table */}
      <div className="mt-3 overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        <table className={`w-full ${sel ? 'min-w-[620px]' : 'min-w-[1040px]'} text-[13px] text-slate-700`}>
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/70 text-left text-[12.5px] font-semibold text-slate-700">
              <th className="w-8 px-3 py-3"><SelectAllBox s={pick} /></th>
              <th className="px-2 py-3">Added On</th><th className="px-2 py-3">Thumbnail</th>
              <th className="px-2 py-3">File Type</th><th className="px-2 py-3">Lead / Customer</th>
              {/* With the side panel open these show in the panel, so the table keeps room for the rest. */}
              {!sel && <><th className="px-2 py-3">Owner</th><th className="px-2 py-3">Sender</th><th className="px-2 py-3">Channel</th></>}
              <th className="px-2 py-3 text-center">Send Mode</th>
              {!sel && <><th className="px-1 py-3 text-center leading-tight">Auto<br />Setting</th>
              <th className="px-1 py-3 text-center leading-tight">Timer<br /><span className="font-normal text-slate-500">HH:MM:SS</span></th></>}
              <th className={`px-2 py-3 text-center ${sel ? '' : stickyStatus('bg-slate-50')}`} style={sel ? undefined : stickyStatusStyle}>Status</th>
              <th className={`px-1 py-3 text-center ${stickyAct('bg-slate-50')}`} style={actStyle}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading && <tr><td colSpan={sel ? 8 : 13} className="px-4 py-10 text-center text-slate-500">Loading artworks…</td></tr>}
            {!loading && err && <tr><td colSpan={sel ? 8 : 13} className="px-4 py-10 text-center text-rose-600">{err}</td></tr>}
            {!loading && !err && !rows.length && <tr><td colSpan={sel ? 8 : 13} className="px-4 py-10 text-center text-slate-500">{emptyText}</td></tr>}
            {!loading && !err && rows.map((a) => {
              const on = sel?.id === a.id
              const stKey = STATUS_TIP[a.status] ? a.status : 'rts'
              return (
                <tr key={a.id} onClick={() => setSel(a)} aria-selected={on} className={`group cursor-pointer border-b border-slate-100 last:border-0 ${rowBg(on)}`}>
                  <td className="px-3 py-2"><RowBox s={pick} id={String(a.id)} label={`Select ${a.file_name}`} /></td>
                  <td className="whitespace-nowrap px-2 py-2 leading-tight">{dateStr(a.added_at)}<br /><span className="text-[12px] text-slate-500">{timeStr(a.added_at)} · {ago(a.added_at, now)}</span></td>
                  <td className="px-2 py-2">
                    <div className={`grid h-12 w-14 place-items-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50 ${a.is_image ? 'cursor-zoom-in hover:ring-2 hover:ring-brand-300' : ''}`}
                      title={a.is_image ? 'Click to see it full screen' : undefined}
                      onClick={a.is_image ? (e) => { e.stopPropagation(); setBig(a) } : undefined}>
                      <Thumb src={a.is_image ? withT(a.thumb_url) : ''} format={a.format} />
                    </div>
                  </td>
                  <td className="whitespace-nowrap px-2 py-2 font-medium text-slate-800">{CAT_LABEL[a.file_type] || a.file_type}</td>
                  <td className="max-w-[160px] truncate px-2 py-2 font-medium text-slate-800" title={a.customer || ''}>{a.customer || <Dash />}</td>
                  {!sel && <>
                  <td className="max-w-[120px] truncate px-2 py-2" title={a.owner || ''}>{a.owner || <Dash />}</td>
                  <td className="max-w-[120px] truncate px-2 py-2" title={a.sender || ''}>{a.sender || <Dash />}</td>
                  <td className="px-2 py-2">{a.channel ? <Chip cls="bg-white text-slate-700 ring-slate-200">{chanIcon(a.channel)}{chanName(a.channel)}</Chip> : <Dash />}</td>
                  </>}
                  <td className="px-2 py-2 text-center">{a.send_mode ? <Chip cls={MODE_CHIP[a.send_mode]}>{a.send_mode}</Chip> : <Dash />}</td>
                  {!sel && <>
                  <td className="px-1 py-2 text-center">{a.auto_setting ? <Chip cls={SETTING_CHIP[a.auto_setting]}>{a.auto_setting}</Chip> : <Dash />}</td>
                  <td className="px-1 py-2 text-center"><TimerCell a={a} /></td>
                  </>}
                  <td className={`px-2 py-2 text-center ${sel ? '' : stickyStatus(rowBg(on))}`} style={sel ? undefined : stickyStatusStyle} data-col="status"><OvPill k={stKey} title={a.status === 'scheduled' && a.timer ? `Sends ${when(a.timer.send_at)}` : STATUS_TIP[stKey]} /></td>
                  <td className={`relative px-1 py-2 text-center ${stickyAct(rowBg(on))}`} style={actStyle} data-col="actions">
                    <button type="button" aria-label="Row actions" aria-haspopup="menu" aria-expanded={menu === a.id}
                      onClick={(e) => { e.stopPropagation(); setMenu(menu === a.id ? null : a.id) }}
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-slate-600 shadow-sm hover:bg-slate-50">
                      <Svg s={16} d={<><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>} />
                    </button>
                    {menu === a.id && (
                      <div role="menu" onClick={(e) => e.stopPropagation()} className="absolute right-2 top-11 z-30 w-48 rounded-xl border border-slate-200 bg-white py-1 text-left shadow-pop">
                        {a.conversation_id
                          ? <a role="menuitem" href={`/dashboard?conv=${encodeURIComponent(a.conversation_id)}`} className="flex items-center gap-2 px-3 py-2 text-[14px] text-slate-700 hover:bg-slate-50"><Svg s={16} d={<path d="M21 12a8 8 0 0 1-12 7l-6 2 2-6a8 8 0 1 1 16-3z" />} />Open in chat</a>
                          : <span role="menuitem" aria-disabled="true" className="flex items-center gap-2 px-3 py-2 text-[14px] text-slate-400">No chat linked</span>}
                        <button type="button" role="menuitem" disabled={!canSend(a)} title={sendTip(a)} onClick={() => { setMenu(null); setNote(null); setConfirm(a) }}
                          className="flex w-full items-center gap-2 px-3 py-2 text-left text-[14px] text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-300">{ICONS.send}Send now…</button>
                        <button type="button" role="menuitem" disabled={!canSend(a) || a.status === 'sent'} title={a.status === 'sent' ? 'Already sent' : sendTip(a)} onClick={() => { setMenu(null); openTimer(a) }}
                          className="flex w-full items-center gap-2 px-3 py-2 text-left text-[14px] text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-300">{ICONS.clock}{a.status === 'scheduled' ? 'Change timer…' : 'Edit timer…'}</button>
                      </div>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-3 text-[14px] text-slate-600">
        {loading ? '' : rows.length ? `Showing 1–${rows.length} of ${rows.length} artworks` : 'Showing 0 artworks'}
        {data.limited && <span className="ml-2 text-amber-700">(latest 500 only — narrow the date range)</span>}
      </div>

      </div>

      {/* Side panel — Printshop's Artwork Vault panel (owner, 1 Dec 2026): sits beside the table, big picture on top */}
      {sel && <ArtPanel a={sel} now={now} sending={sending} onClose={() => setSel(null)} onBig={() => setBig(sel)}
        onSend={() => { setNote(null); setConfirm(sel) }} onTimer={() => openTimer(sel)} canSend={canSend(sel)} sendTip={sendTip(sel)} />}

      {big && <ImageLightbox src={big.is_image ? withT(big.file_url) : ''} preview={big.is_image ? withT(big.thumb_url) : ''} title={big.file_name} onClose={() => setBig(null)} />}
      {timer && (
        <Modal title={timer.pending ? 'Change timer' : 'Send artwork later'} busy={sending} onClose={() => setTimer(null)}
          footer={<>
            {timer.pending && <button type="button" disabled={sending} onClick={removeTimer} className="mr-auto rounded-xl border border-rose-200 bg-white px-4 py-2 text-[13.5px] font-semibold text-rose-700 hover:bg-rose-50">Remove timer</button>}
            <button type="button" disabled={sending} onClick={() => setTimer(null)} className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-[13.5px] font-semibold text-slate-700 hover:bg-slate-50">Close</button>
            <button type="button" disabled={sending} onClick={saveTimer} className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2 text-[13.5px] font-semibold text-white hover:bg-brand-700 disabled:opacity-60">{ICONS.clock}{sending ? 'Saving…' : 'Save timer'}</button>
          </>}>
          <div className="mb-3 flex items-center gap-3">
            <div className="grid h-16 w-16 shrink-0 place-items-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50"><Thumb src={withT(timer.a.thumb_url)} format={timer.a.format} /></div>
            <p className="text-[13px] text-slate-600">At this time <b className="break-all text-slate-800">{titleOf(timer.a.file_name)}</b> goes to <b className="text-slate-800">{timer.a.customer || 'the customer'}</b> on {chanName(timer.a.channel)}, sent as you. If it is already in the chat by then, it is not sent twice.</p>
          </div>
          <label className="block text-[13px] font-semibold text-slate-700">Send at
            <input type="datetime-local" value={timer.at} min={localInput(new Date())} onChange={(e) => setTimer((t) => ({ ...t, at: e.target.value }))} data-testid="timer-at"
              className="mt-1 block w-full rounded-xl border border-slate-200 px-3 py-2 text-[14px] font-normal" />
          </label>
          <div className="mt-2 flex flex-wrap gap-2">
            {[['In 15 min', 15], ['In 1 hour', 60], ['In 3 hours', 180]].map(([l, m]) => <button key={l} type="button" onClick={() => quick(m)} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[12.5px] font-semibold text-slate-700 hover:bg-slate-50">{l}</button>)}
            <button type="button" onClick={tomorrow10} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[12.5px] font-semibold text-slate-700 hover:bg-slate-50">Tomorrow 10 AM</button>
          </div>
          {timer.at && Number.isFinite(new Date(timer.at).getTime()) && <p className="mt-3 text-[13px] text-slate-600">Sends in <b className="text-orange-700"><Countdown to={new Date(timer.at).toISOString()} /></b></p>}
        </Modal>
      )}

      {bulk && (
        <BulkConfirm title="Send artworks to chat" items={bulk.items} skipped={bulk.skipped} busy={sending} step={bulk.step}
          describe={(a) => <><b className="break-all">{titleOf(a.file_name)}</b> to {a.customer || 'customer'} <span className="text-slate-500">on {chanName(a.channel)}</span></>}
          onCancel={() => setBulk(null)} onConfirm={runBulkSend} />
      )}

      {confirm && (
        <div className="fixed inset-0 z-[70] grid place-items-center bg-slate-900/40 p-4" role="dialog" aria-modal="true" aria-labelledby="ov-send-title">
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-pop">
            <h3 id="ov-send-title" className="text-[17px] font-bold text-slate-900">Send artwork?</h3>
            <p className="mt-2 text-[14px] text-slate-700">
              Send <b className="break-all">{confirm.file_name}</b> to <b>{confirm.customer || 'this customer'}</b> on <b>{chanName(confirm.channel)}</b>?
            </p>
            {confirm.status === 'sent' && <p className="mt-2 text-[13px] text-amber-700">This file was already sent to this customer.</p>}
            {confirm.status === 'scheduled' && <p className="mt-2 text-[13px] text-orange-700">Its timer is removed, so it is not sent again later.</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setConfirm(null)} disabled={sending} className="rounded-xl border border-slate-200 px-4 py-2 text-[14px] font-medium text-slate-700 hover:bg-slate-50">Cancel</button>
              <button type="button" onClick={doSend} disabled={sending} className="rounded-xl bg-brand-600 px-4 py-2 text-[14px] font-semibold text-white hover:bg-brand-700 disabled:opacity-60">{sending ? 'Sending…' : 'Send'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
