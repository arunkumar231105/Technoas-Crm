import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { api, getToken } from '../lib/api.js'
import { recordCatalogSend, flushCatalogSends } from '../lib/catalogSends.js'
import SidebarCrm from '../components/SidebarCrm.jsx'
import TopBarUser from '../components/TopBarUser.jsx'
import BackButton from '../components/BackButton.jsx'
import { FilterSidebar, ActiveFilters, filterQuery, filterCount, toggleFilter } from './CatalogFilters.jsx'
import './catalog.css'

// ============================================================
// Catalog (/apparel-catalog — /catalog public/ ka folder hai) — Blanktex (DIGI) ka poora catalog,
// bilkul apparel catalog site (31.97.110.197:8110) ke product page jaisa: wahi cards (hover par
// peeche ki photo, rang par mouse le jao to us rang ki photo), wahi product page (badi photo +
// zoom, thumbnails, rang ke gol tiles, sizes, Overview / Size Specs / Print Area / Care tabs).
// Farq sirf itna: Add to cart / quote nahi hai — CRM me ye sirf dekhne ke liye hai.
// Site ka design web/src/pages/Product.jsx + components/ProductCard.jsx se liya gaya hai; CSS
// catalog.css me .acat ke andar band hai taake CRM ke baaki pages par asar na pare.
//
// Data seedha catalog site ki API se: /api/apparel-catalog/ is CRM ke domain par us site tak
// proxy hai (host nginx + nginx.conf), is liye https par bhi tasveerein khulti hain.
// BlankTex me jo style band (deactivate) hai, wo site se bhi hat jata hai — yahan bhi.
// Kholi hui style URL me hai (?style=slug&color=Naam), is liye Back button aur link dono chalte hain.
// Chat se khula ho (?chat=<conversation id>, ExtendedPanel ka Catalog button): upar "Back to chat",
// aur product page par "Send to chat" — jo photo is waqt badi dikh rahi hai (chuna hua rang + Front/Back
// view) wahi JPEG ban kar /api/meta/send-file se us customer ko jati hai (quotation wala hi raasta).
// Product Catalog (9 Dec 2026, owner): har style ki designed catalog sheet(s) — Preview, Send to chat,
// Download, aur Upload / Replace / Remove. Files catalog site par (media/sheets) JPEG ban kar rehti hain;
// site har tabdeeli se pehle CRM login (/api/auth/me) check karti hai. Replace/Remove purani file mitati nahi.
// ============================================================

const BASE = '/api/apparel-catalog'
const SITE = 'http://31.97.110.197:8110'
const img = (src) => (!src ? null : /^\/media\//.test(src) ? `${BASE}${src}` : /^https:\/\//.test(src) ? src : null)
const getJson = async (url) => {
  const r = await fetch(url, { credentials: 'same-origin' })
  if (!r.ok) throw new Error(`Catalog not reachable (${r.status})`)
  return r.json()
}

// ---------- icons (same set as the site) ----------
const Svg = ({ children, size = 20, stroke = 1.8 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
)
const IconArrowRight = (p) => <Svg {...p}><path d="M5 12h14M13 6l6 6-6 6" /></Svg>
const IconSearch = (p) => <Svg {...p}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></Svg>
const IconShare = (p) => <Svg {...p}><circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" /><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4" /></Svg>
const IconFile = (p) => <Svg {...p}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h6" /></Svg>
const IconPrinter = (p) => <Svg {...p}><path d="M6 9V3h12v6" /><rect x="3" y="9" width="18" height="8" rx="2" /><path d="M6 14h12v7H6z" /></Svg>
const IconExpand = (p) => <Svg {...p}><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></Svg>
const IconTee = (p) => <Svg {...p}><path d="M8 3 4 5 2 9l3 2 1-1v11h12V10l1 1 3-2-2-4-4-2c-.5 1.5-2 2.5-4 2.5S8.5 4.5 8 3z" /></Svg>
const IconScale = (p) => <Svg {...p}><path d="M12 3v18M5 7h14M5 7l-3 7a4 4 0 0 0 6 0zM19 7l-3 7a4 4 0 0 0 6 0z" /></Svg>
const IconSend = (p) => <Svg {...p}><path d="M22 2 11 13" /><path d="M22 2 15 22l-4-9-9-4z" /></Svg>
const IconLink = (p) => <Svg {...p}><path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1" /><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1" /></Svg>

// ---------- garment silhouette (shown when a colour has no photo) ----------
const SHAPES = {
  tee: 'M62 22 86 12q14 13 28 0l24 10 42 30-18 30-17-9v134H55V73l-17 9-18-30z',
  long: 'M62 22 86 12q14 13 28 0l24 10 26 20 26 110-20 6-24-78v130H55V80l-24 78-20-6 26-110z',
  hoodie: 'M58 52 78 42q-6-34 22-36 28 2 22 36l20 10 22 18 22 104-22 6-22-70v88q0 8-8 8H66q-8 0-8-8v-88l-22 70-22-6 22-104z',
  tank: 'M72 14h14q14 30 28 0h14q2 38 22 52v141H50V66q20-14 22-52z',
  polo: 'M62 22 84 12l16 16 16-16 22 10 42 30-18 30-17-9v134H55V73l-17 9-18-30z',
  hat: 'M36 140q0-78 64-82 64 4 64 82zM150 136q38 2 46 20l-60 0z',
  shorts: 'M48 34h104l16 118-58 6-10-62-10 62-58-6z',
  pants: 'M58 14h84l12 196h-40l-14-138-14 138H46z',
  bag: 'M40 72h120l12 138H28zM72 72q0-44 28-44t28 44',
  baby: 'M70 30 88 20q12 10 24 0l18 10 30 22-14 22-14-8v70q-10 30-32 44h-20q-22-14-32-44V66l-14 8-14-22z',
}
const KIND_BY_CATEGORY = {
  't-shirts': 'tee', sweatshirts: 'hoodie', polos: 'polo', 'tank-tops': 'tank', hats: 'hat',
  bottoms: 'pants', outerwear: 'long', layering: 'long', baby: 'baby', bags: 'bag', accessories: 'tee',
}
function garmentKind(category, sub, title = '') {
  const t = (title || '').toLowerCase()
  if (category === 't-shirts' && sub === 'long-sleeve') return 'long'
  if (category === 'sweatshirts' && sub === 'crewnecks') return 'long'
  if (category === 'bottoms' && sub === 'shorts') return 'shorts'
  if (/apron|tote/.test(t)) return 'bag'
  return KIND_BY_CATEGORY[category] || 'tee'
}
function shade(hex, amt) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '')
  if (!m) return '#d9dce1'
  const n = parseInt(m[1], 16)
  const c = (v) => Math.max(0, Math.min(255, Math.round(v + amt * 255)))
  return `rgb(${c((n >> 16) & 255)},${c((n >> 8) & 255)},${c(n & 255)})`
}
function Garment({ hex = '#d9dce1', kind = 'tee', className = '', title }) {
  const id = `acat-g${kind}${String(hex).replace('#', '')}`
  return (
    <svg className={`garment ${className}`} viewBox="0 0 200 220" role="img" aria-label={title || 'Garment preview'}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={shade(hex, 0.06)} /><stop offset="1" stopColor={shade(hex, -0.08)} />
        </linearGradient>
        <linearGradient id={`${id}s`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#000" stopOpacity=".22" /><stop offset=".22" stopColor="#000" stopOpacity="0" />
          <stop offset=".5" stopColor="#fff" stopOpacity=".12" /><stop offset=".78" stopColor="#000" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity=".22" />
        </linearGradient>
      </defs>
      <ellipse cx="100" cy="212" rx={kind === 'hat' ? 70 : 62} ry="6" fill="rgba(0,0,0,.08)" />
      <path d={SHAPES[kind] || SHAPES.tee} fill={`url(#${id})`} stroke="rgba(0,0,0,.16)" strokeWidth="1.5" strokeLinejoin="round" />
      <path d={SHAPES[kind] || SHAPES.tee} fill={`url(#${id}s)`} />
      {kind === 'hoodie' && (
        <g fill="none" stroke="rgba(128,128,128,.45)" strokeWidth="2" strokeLinecap="round">
          <path d="M84 44q16 14 32 0" /><path d="M94 52v22M106 52v22" /><path d="M74 150h52l-8 34H82z" /><path d="M60 188h80" />
        </g>
      )}
      {(kind === 'tee' || kind === 'long') && <path d="M86 12q14 18 28 0" fill="none" stroke="rgba(128,128,128,.45)" strokeWidth="3" />}
    </svg>
  )
}

// <img> that fades in when loaded and falls back to a tinted garment when missing.
function ProductImage({ src, alt = '', hex, kind, className = '', eager = false }) {
  const url = img(src)
  const [status, setStatus] = useState(url ? 'loading' : 'error')
  useEffect(() => { setStatus(url ? 'loading' : 'error') }, [url])
  if (!url || status === 'error') return <Garment hex={hex || '#e4e6ea'} kind={kind} className={`pimg pimg--fallback ${className}`} title={alt} />
  return (
    <img className={`pimg ${status === 'loaded' ? 'is-loaded' : ''} ${className}`} src={url} alt={alt}
      loading={eager ? 'eager' : 'lazy'} decoding="async" onLoad={() => setStatus('loaded')} onError={() => setStatus('error')} />
  )
}

// ---------- product card (site's ProductCard, minus wishlist/price) ----------
const MAX_SWATCHES = 7
const NEUTRAL = new Set(['white', 'black', 'grey', 'neutral'])
function showcaseColor(product) {
  const vivid = product.colors.filter((c) => c.hex && !NEUTRAL.has(c.family))
  const pool = vivid.length ? vivid : product.colors
  let h = 0
  for (const ch of product.slug) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return pool[h % pool.length]
}

const ProductCard = memo(function ProductCard({ product, index = 0, onOpen, sheetCount = 0 }) {
  const [active, setActive] = useState(null)
  const [hovering, setHovering] = useState(false)
  const kind = garmentKind(product.category, null, product.title)
  const lead = active || showcaseColor(product)
  const cover = active?.front || product.cover
  const hover = active ? active.back : product.hover
  const count = product.colorCount ?? product.colors.length
  const extra = count - Math.min(product.colors.length, MAX_SWATCHES)
  const open = () => onOpen(product.slug, active?.name)
  return (
    <article className="card" style={{ '--d': `${(index % 8) * 70}ms` }}
      onMouseEnter={() => setHovering(true)} onMouseLeave={() => { setHovering(false); setActive(null) }}>
      <div className="card__mediabox">
        <button type="button" onClick={open} className="card__media" aria-label={`${product.brand} ${product.styleCode} ${product.title}`}>
          {product.isNew && <span className="badge">New</span>}
          {sheetCount > 0 && <span className="acat-sheet-badge" title="Has a product catalog"><IconFile size={13} /> Catalog</span>}
          <div className={`card__img ${hover && hovering ? 'has-hover' : ''}`}>
            <ProductImage src={cover} alt={`${product.brand} ${product.styleCode} ${lead?.name || ''}`} hex={lead?.hex} kind={kind} eager={index < 4} />
            {hover && <ProductImage src={hover} alt="" hex={lead?.hex} kind={kind} className="card__img-hover" />}
          </div>
        </button>
        <button type="button" className="card__quick" onClick={open}>Quick view</button>
      </div>
      <div className="card__body">
        <div className="card__swatches" aria-label={`${count} colors`}>
          {product.colors.slice(0, MAX_SWATCHES).map((c) => (
            <button key={c.name} type="button" className={`swatch ${active?.name === c.name ? 'is-active' : ''}`}
              style={{ '--sw': c.hex || '#ccc' }} title={c.name} aria-label={`Preview ${c.name}`}
              onMouseEnter={() => setActive(c)} onFocus={() => setActive(c)} onClick={() => setActive(c)} />
          ))}
          {extra > 0 && <button type="button" onClick={open} className="swatch-more" aria-label={`${extra} more colors`}>+{extra}</button>}
        </div>
        <button type="button" onClick={open} className="card__text">
          <span className="card__brand">{product.brand}</span>
          <span className="card__name">{product.styleCode} · {product.title}</span>
          <span className="card__meta">
            {active ? active.name : `${count} ${count === 1 ? 'color' : 'colors'}`}
            {product.sizeRange && <> · {product.sizeRange}</>}
          </span>
        </button>
      </div>
    </article>
  )
})

function CardSkeleton() {
  return (
    <div className="card card--skeleton" aria-hidden="true">
      <div className="sk sk--media" />
      <div className="card__body"><div className="sk sk--row" /><div className="sk sk--line" /><div className="sk sk--line sk--short" /></div>
    </div>
  )
}

// ---------- product page helpers (site's lib/specs.js) ----------
function parseMeasure(value) {
  const s = String(value ?? '').trim()
  const m = s.match(/^(\d+(?:\.\d+)?)(?:\s+(\d+)\/(\d+))?$/) || s.match(/^(\d+)\/(\d+)$/)
  if (!m) return null
  if (m.length === 3) return Number(m[1]) / Number(m[2])
  return Number(m[1]) + (m[2] ? Number(m[2]) / Number(m[3]) : 0)
}
function formatMeasure(value, fromUnit, toUnit) {
  const n = parseMeasure(value)
  if (n === null) return String(value ?? '')
  let v = n
  if (fromUnit === 'cm' && toUnit === 'in') v = n / 2.54
  if (fromUnit === 'in' && toUnit === 'cm') v = n * 2.54
  if (toUnit === 'in' && fromUnit === 'in') return String(value).trim()
  return (Math.round(v * 10) / 10).toString()
}
function typicalPrintAreas(category, cut) {
  const youth = cut === 'Youth'
  if (category === 'hats') return [{ placement: 'Front panel', size: '4.5" × 2.25"' }, { placement: 'Side panel', size: '2" × 1.5"' }, { placement: 'Back arch', size: '3" × 1"' }]
  if (category === 'bags') return [{ placement: 'Front', size: '10" × 10"' }]
  if (category === 'bottoms') return [{ placement: 'Leg (vertical)', size: '3.5" × 12"' }, { placement: 'Hip / thigh', size: '4" × 4"' }]
  if (category === 'accessories') return [{ placement: 'Front', size: '8" × 8"' }]
  const rows = [
    { placement: 'Full front', size: youth ? '10" × 12"' : '12" × 14"' },
    { placement: 'Full back', size: youth ? '10" × 12"' : '12" × 16"' },
    { placement: 'Left chest', size: '4" × 4"' },
  ]
  if (category !== 'tank-tops') rows.push({ placement: 'Sleeve', size: '3" × 3.5"' })
  return rows
}
function careFor(composition) {
  const base = ['Machine wash cold with like colors', 'Tumble dry low or hang dry', 'Do not iron directly on the decoration', 'Do not dry clean']
  if (composition === 'Polyester / Performance') return ['Machine wash cold, gentle cycle', 'Tumble dry low', 'Do not use fabric softener on performance fabrics', 'Do not iron on the decoration']
  if (composition === '100% Cotton') return [...base.slice(0, 1), 'Wash inside out to protect the print', ...base.slice(1)]
  return base
}

const COLOR_PREVIEW = 24
const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'specs', label: 'Size Specs' },
  { key: 'print', label: 'Print Area' },
  { key: 'care', label: 'Care & Fabric' },
]

// Views for the selected colour: its own photos first (front, back, side, on model), then style shots.
function buildViews(p, color) {
  const views = []
  const add = (src, large, label) => { if (src && !views.some((v) => v.src === src)) views.push({ src, large: large || src, label }) }
  add(color?.front, color?.frontLarge, color?.onModel ? 'On model' : 'Front')
  add(color?.back, color?.backLarge, color?.onModel ? 'On model back' : 'Back')
  add(color?.side, color?.sideLarge, 'Side')
  add(color?.modelFront, color?.modelFrontLarge, 'On model')
  add(color?.modelBack, color?.modelBackLarge, 'On model back')
  ;(p.gallery || []).forEach((g, i) => views.push({ ...g, label: g.label === 'Detail' ? `View ${i + 1}` : g.label }))
  return views.length ? views : [{ src: null, large: null, label: 'Preview' }]
}

function SpecsTable({ specs, unit, compact = false }) {
  if (!specs?.measurements?.length) {
    return <p className="muted">{specs?.pending ? 'Size specs are loading from the supplier — refresh in a moment.' : 'Detailed measurements are not published for this style.'}</p>
  }
  let sizes = specs.sizes.filter((s) => specs.measurements.some((m) => m.values[s]))
  let rows = specs.measurements
  if (compact) {
    const pref = ['S', 'M', 'L', 'XL']
    const picked = pref.filter((s) => sizes.includes(s))
    sizes = picked.length >= 2 ? picked : sizes.slice(0, 4)
    const chest = rows.find((m) => /chest/i.test(m.name))
    const length = rows.find((m) => /length/i.test(m.name))
    rows = [chest, length].filter(Boolean).length ? [chest, length].filter(Boolean) : rows.slice(0, 2)
  }
  const short = (name) => (compact ? name.replace(/\s*\(.*\)/, '').replace(/ Width| Circumference/, '') : name)
  return (
    <div className="table-wrap">
      <table className={`spec-table ${compact ? 'spec-table--compact' : ''}`}>
        {compact ? (
          <>
            <thead><tr><th>Size</th>{rows.map((m) => <th key={m.name}>{short(m.name)} ({unit})</th>)}</tr></thead>
            <tbody>{sizes.map((s) => <tr key={s}><td>{s}</td>{rows.map((m) => <td key={m.name}>{m.values[s] ? formatMeasure(m.values[s], specs.unit, unit) : '—'}</td>)}</tr>)}</tbody>
          </>
        ) : (
          <>
            <thead><tr><th>Measurement ({unit})</th>{sizes.map((s) => <th key={s}>{s}</th>)}</tr></thead>
            <tbody>{rows.map((m) => <tr key={m.name}><td>{m.name}</td>{sizes.map((s) => <td key={s}>{m.values[s] ? formatMeasure(m.values[s], specs.unit, unit) : '—'}</td>)}</tr>)}</tbody>
          </>
        )}
      </table>
    </div>
  )
}

function PrintFigure({ kind, hex, label, dims }) {
  return (
    <figure className="print-fig">
      <div className="print-fig__art"><Garment kind={kind} hex={hex || '#f2f3f5'} /><span className="print-fig__box" /></div>
      <figcaption><strong>{label}</strong>{dims && <span>{dims}</span>}</figcaption>
    </figure>
  )
}

function printSummary(p) {
  if (p.printAreas?.length) {
    const pick = (size) => p.printAreas.filter((a) => a.size === size)
    const rows = pick('L').length ? pick('L') : pick('M').length ? pick('M') : p.printAreas
    const best = rows.reduce((a, b) => ((b.widthIn * b.heightIn) > (a.widthIn * a.heightIn) ? b : a), rows[0])
    return { dims: `${best.widthIn}" × ${best.heightIn}" (${best.method}, size ${best.size})`, typical: false }
  }
  const t = typicalPrintAreas(p.category, p.cut)
  return { dims: `${t[0].size} ${t[0].placement.toLowerCase()}`, back: t[1]?.size, typical: true }
}

// The photo on screen → a JPEG data URL. Catalog photos are WebP with a transparent or grey
// studio background; Messenger/Instagram want JPEG/PNG, so it is redrawn on white at full size.
async function photoAsJpeg(url) {
  const r = await fetch(url, { credentials: 'same-origin' })
  if (!r.ok) throw new Error(`The photo could not be loaded (${r.status})`)
  const bmp = await createImageBitmap(await r.blob())
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height))
  const c = document.createElement('canvas')
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale)
  const g = c.getContext('2d')
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height)
  g.drawImage(bmp, 0, 0, c.width, c.height)
  return c.toDataURL('image/jpeg', 0.9)
}
const fileSafe = (s) => String(s || '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase()

// ---------- product catalog sheets (designed "Style No / Features / Shades / Size Specs" images) ----------
// Stored on the catalog site (media/sheets), always as JPEG — the site converts every upload.
// Anyone who can open the Catalog can add, replace or remove; the site checks the CRM login.
const IconUpload = (p) => <Svg {...p}><path d="M12 16V4M6 10l6-6 6 6" /><path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></Svg>
const IconDownload = (p) => <Svg {...p}><path d="M12 4v12M6 10l6 6 6-6" /><path d="M4 20h16" /></Svg>
const IconEye = (p) => <Svg {...p}><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></Svg>
const IconSwap = (p) => <Svg {...p}><path d="M4 7h13l-3-3M20 17H7l3 3" /></Svg>
const IconTrash = (p) => <Svg {...p}><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></Svg>
const IconClose = (p) => <Svg {...p}><path d="M6 6l12 12M18 6 6 18" /></Svg>
const IconChevron = ({ dir = 'right', ...p }) => <Svg {...p}><path d={dir === 'left' ? 'm15 18-6-6 6-6' : 'm9 6 6 6-6 6'} /></Svg>

const SHEET_TYPES = 'image/png,image/jpeg,image/webp'
const SHEETS_CAT = 'product-catalogs'
const sheetFileName = (p, i, n) => `${fileSafe(p.styleCode)}-product-catalog${n > 1 ? `-${i + 1}` : ''}.jpg`
const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const fr = new FileReader()
  fr.onload = () => resolve(fr.result)
  fr.onerror = () => reject(new Error('The file could not be read'))
  fr.readAsDataURL(blob)
})

// Raw image upload (the api helper only speaks JSON). Same JWT as every CRM call.
async function sendSheet(method, path, file) {
  const token = getToken()
  const r = await fetch(`${BASE}/sheets/${path}`, {
    method,
    cache: 'no-store',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(file ? { 'Content-Type': file.type || 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name || '') } : {}),
    },
    body: file || undefined,
  })
  let data = null
  try { data = await r.json() } catch { /* not json */ }
  if (!r.ok) throw new Error(data?.error || (r.status === 413 ? 'File too big' : `Server said ${r.status}`))
  return data
}

function useSheets() {
  const [sheets, setSheets] = useState({})
  const [ready, setReady] = useState(false)
  const reload = useCallback(async () => {
    try {
      const d = await getJson(`${BASE}/sheets`)
      setSheets(d?.sheets || {})
    } catch { /* the catalog still works without sheets */ } finally { setReady(true) }
  }, [])
  useEffect(() => { reload() }, [reload])
  return { sheets, ready, reload }
}

// Full-screen preview: fit to screen, click to see it at full size, arrows/keys between sheets.
function SheetViewer({ product, list, index, onIndex, onClose, onSend, onDownload, chat, sendingId }) {
  const [full, setFull] = useState(false)
  const s = list[index]
  useEffect(() => { setFull(false) }, [index])
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowRight' && list.length > 1) onIndex((index + 1) % list.length)
      else if (e.key === 'ArrowLeft' && list.length > 1) onIndex((index - 1 + list.length) % list.length)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [index, list.length, onClose, onIndex])
  if (!s) return null
  // Portal to <body>: .acat is a CSS container, which would trap a position:fixed overlay inside it.
  return createPortal(
    <div className="acat acat-viewer" role="dialog" aria-modal="true" aria-label={`${product.styleCode} product catalog`} onClick={onClose}>
      <div className="acat-viewer__bar" onClick={(e) => e.stopPropagation()}>
        <div className="acat-viewer__title">
          <strong>{product.styleCode} · Product Catalog</strong>
          <span>{list.length > 1 ? `${index + 1} of ${list.length} · ` : ''}{s.width}×{s.height} JPEG · {(s.bytes / 1024 / 1024).toFixed(1)} MB</span>
        </div>
        <div className="acat-viewer__actions">
          {chat && (
            <button type="button" className="btn btn--brand btn--pill" onClick={() => onSend(s, index)} disabled={!!sendingId}>
              <IconSend size={18} /> {sendingId === s.id ? 'Sending…' : 'Send to chat'}
            </button>
          )}
          <button type="button" className="btn btn--light btn--pill" onClick={() => onDownload(s, index)}><IconDownload size={18} /> Download</button>
          <button type="button" className="acat-viewer__close" onClick={onClose} aria-label="Close preview"><IconClose size={22} /></button>
        </div>
      </div>
      <div className={`acat-viewer__stage ${full ? 'is-full' : ''}`} onClick={(e) => e.stopPropagation()}>
        <img key={s.id} src={img(s.url)} alt={`${product.styleCode} product catalog`} onClick={() => setFull((v) => !v)}
          title={full ? 'Click to fit the screen' : 'Click to see full size'} />
      </div>
      {list.length > 1 && (
        <>
          <button type="button" className="acat-viewer__nav is-prev" aria-label="Previous sheet" onClick={(e) => { e.stopPropagation(); onIndex((index - 1 + list.length) % list.length) }}><IconChevron dir="left" size={26} /></button>
          <button type="button" className="acat-viewer__nav is-next" aria-label="Next sheet" onClick={(e) => { e.stopPropagation(); onIndex((index + 1) % list.length) }}><IconChevron size={26} /></button>
        </>
      )}
    </div>,
    document.body,
  )
}

function ProductSheets({ product, list, reload, chat, customerName, toast, sectionRef, openAt }) {
  const [viewing, setViewing] = useState(null)
  const [busy, setBusy] = useState('')        // '' | 'add' | sheet id being replaced / removed
  const [sendingId, setSendingId] = useState('')
  const fileRef = useRef(null)
  const target = useRef(null)                 // null = add a new sheet, else the sheet being replaced
  useEffect(() => { if (openAt != null && list.length) setViewing(Math.min(openAt.i, list.length - 1)) }, [openAt, list.length])

  const pick = (sheet = null) => {
    target.current = sheet
    if (fileRef.current) { fileRef.current.value = ''; fileRef.current.click() }
  }
  const onFile = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    const replacing = target.current
    if (!/^image\/(png|jpe?g|webp)$/i.test(file.type || '')) { window.alert('Pick a PNG, JPG or WebP image.'); return }
    setBusy(replacing ? replacing.id : 'add')
    try {
      if (replacing) await sendSheet('PUT', `${product.slug}/${replacing.id}`, file)
      else await sendSheet('POST', product.slug, file)
      await reload()
      toast(replacing ? 'Product catalog replaced ✓ (saved as JPEG)' : 'Product catalog uploaded ✓ (saved as JPEG)')
    } catch (err) {
      window.alert(`Not saved: ${err.message}`)
    } finally { setBusy('') }
  }
  const remove = async (s) => {
    if (!window.confirm(`Remove this product catalog from ${product.styleCode}?`)) return
    setBusy(s.id)
    try { await sendSheet('DELETE', `${product.slug}/${s.id}`); await reload(); setViewing(null); toast('Product catalog removed') }
    catch (err) { window.alert(`Not removed: ${err.message}`) }
    finally { setBusy('') }
  }
  const download = (s, i) => {
    const a = document.createElement('a')
    a.href = img(s.url); a.download = sheetFileName(product, i, list.length)
    document.body.appendChild(a); a.click(); a.remove()
  }
  // Same one-send-per-click rule as the photo: locked until the server answers, message id made once.
  const send = async (s, i) => {
    if (!chat || sendingId) return
    const who = customerName || 'this customer'
    if (!window.confirm(`Send the ${product.styleCode} product catalog to ${who}?`)) return
    setSendingId(s.id)
    try {
      const r = await fetch(img(s.url), { credentials: 'same-origin' })
      if (!r.ok) throw new Error(`the catalog image could not be loaded (${r.status})`)
      const dataBase64 = await blobToDataUrl(await r.blob())
      const ts = Date.now()
      const clientId = `catsheet-${fileSafe(product.styleCode)}-${ts}-${Math.random().toString(36).slice(2, 8)}`
      await api.post('/api/meta/send-file', {
        conversationId: chat, fileName: sheetFileName(product, i, list.length), fileType: 'image/jpeg', dataBase64,
        text: `${product.styleCode} ${product.title} — Product Catalog`,
        clientTs: ts, clientId,
      })
      toast(`Product catalog sent to ${who} ✓`)
      recordCatalogSend({ messageId: clientId, conversationId: chat, ts, kind: 'catalog', slug: product.slug, styleCode: product.styleCode,
        title: product.title, sheetId: s.id, image: s.url, customerName: customerName || null })
    } catch (err) {
      window.alert(`Not sent: ${err?.message || 'the catalog could not be sent'}`)
    } finally { setSendingId('') }
  }

  return (
    <section className="acat-sheets" ref={sectionRef} aria-label="Product catalog">
      <div className="acat-sheets__head">
        <div>
          <h2>Product <span>Catalog</span></h2>
          <p className="muted small">{list.length
            ? 'Click a sheet to preview it. Send it to the chat or download it as JPEG.'
            : `No product catalog for ${product.styleCode} yet — upload one (PNG or JPG, it is saved as JPEG).`}</p>
        </div>
        <button type="button" className="btn btn--outline btn--pill" onClick={() => pick(null)} disabled={!!busy}>
          <IconUpload size={18} /> {busy === 'add' ? 'Uploading…' : list.length ? 'Upload another' : 'Upload product catalog'}
        </button>
        <input ref={fileRef} type="file" accept={SHEET_TYPES} hidden onChange={onFile} data-testid="sheet-file" />
      </div>
      {list.length > 0 && (
        <div className="acat-sheets__grid">
          {list.map((s, i) => (
            <figure key={s.id} className={`acat-sheet ${busy === s.id ? 'is-busy' : ''}`} style={{ '--d': `${i * 80}ms` }}>
              <button type="button" className="acat-sheet__img" onClick={() => setViewing(i)} aria-label={`Preview product catalog ${i + 1}`}>
                <img src={img(s.thumb || s.url)} alt={`${product.styleCode} product catalog ${i + 1}`} loading="lazy" />
                <span className="acat-sheet__zoom"><IconEye size={18} /> Preview</span>
              </button>
              <figcaption>
                <div className="acat-sheet__actions">
                  <button type="button" className="btn btn--outline btn--pill btn--sm" onClick={() => setViewing(i)}><IconEye size={16} /> Preview</button>
                  {chat && (
                    <button type="button" className="btn btn--brand btn--pill btn--sm" onClick={() => send(s, i)} disabled={!!sendingId}>
                      <IconSend size={16} /> {sendingId === s.id ? 'Sending…' : 'Send to chat'}
                    </button>
                  )}
                  <button type="button" className="btn btn--outline btn--pill btn--sm" onClick={() => download(s, i)}><IconDownload size={16} /> Download</button>
                </div>
                <div className="acat-sheet__manage">
                  <span className="muted small" title={s.name}>{s.uploadedBy ? `${s.uploadedBy} · ` : ''}{new Date(s.uploadedAt).toLocaleDateString()}</span>
                  <button type="button" className="link-btn" onClick={() => pick(s)} disabled={!!busy}><IconSwap size={15} /> {busy === s.id ? 'Saving…' : 'Replace'}</button>
                  <button type="button" className="link-btn is-danger" onClick={() => remove(s)} disabled={!!busy}><IconTrash size={15} /> Remove</button>
                </div>
              </figcaption>
            </figure>
          ))}
        </div>
      )}
      {viewing != null && list[viewing] && (
        <SheetViewer product={product} list={list} index={viewing} onIndex={setViewing} onClose={() => setViewing(null)}
          onSend={send} onDownload={download} chat={chat} sendingId={sendingId} />
      )}
    </section>
  )
}

// ---------- product page (site's Product.jsx, minus add-to-quote / wishlist) ----------
function ProductPage({ slug, colorName, onColor, onOpen, onBack, toast, scrollTop, chat, customerName, sheets, reloadSheets }) {
  const [sending, setSending] = useState(false)
  const [sheetOpen, setSheetOpen] = useState(null)   // { i } → open the preview of sheet i
  const sheetsRef = useRef(null)
  const [p, setP] = useState(null)
  const [error, setError] = useState('')
  const [view, setView] = useState(0)
  const [tab, setTab] = useState('overview')
  const [unit, setUnit] = useState('in')
  const [allColors, setAllColors] = useState(false)
  const [colorQuery, setColorQuery] = useState('')
  const [zoom, setZoom] = useState(null)
  const tabsRef = useRef(null)

  useEffect(() => {
    let dead = false
    setP(null); setError(''); setView(0); setTab('overview'); setAllColors(false); setColorQuery('')
    scrollTop()
    getJson(`${BASE}/products/${encodeURIComponent(slug)}`)
      .then((d) => { if (!dead) setP(d) })
      .catch((e) => { if (!dead) setError(e.message || 'Style not found') })
    return () => { dead = true }
  }, [slug, scrollTop])

  const color = useMemo(() => {
    if (!p) return null
    return p.colors.find((c) => c.name === colorName)
      || p.colors.find((c) => c.isDefault)
      || p.colors.find((c) => /^white$/i.test(c.name) && c.front)
      || p.colors.find((c) => c.front) || p.colors[0] || null
  }, [p, colorName])
  const views = useMemo(() => (p ? buildViews(p, color) : []), [p, color])
  useEffect(() => { if (view >= views.length) setView(0) }, [views, view])

  if (error) {
    return (
      <div className="empty">
        <h1 style={{ fontSize: 26, marginBottom: 10 }}>Style not found</h1>
        <p style={{ marginBottom: 18 }}>This style may have been deactivated or the link is incorrect.</p>
        <button type="button" className="btn btn--brand btn--pill" onClick={() => onBack()}>Back to the catalog</button>
      </div>
    )
  }
  if (!p) {
    return (
      <div className="pdp" style={{ paddingTop: 20 }}>
        <div className="sk sk--pdp-media" />
        <div>{Array.from({ length: 6 }).map((_, i) => <div key={i} className="sk sk--line" style={{ height: 22, marginTop: 18 }} />)}</div>
      </div>
    )
  }

  const kind = garmentKind(p.category, p.sub, p.title)
  const current = views[view] || views[0]
  const selectColor = (c) => { onColor(c.name); setView(0) }
  const filteredColors = colorQuery ? p.colors.filter((c) => c.name.toLowerCase().includes(colorQuery.toLowerCase())) : p.colors
  const visibleColors = allColors || colorQuery ? filteredColors : filteredColors.slice(0, COLOR_PREVIEW)
  const openSpecs = () => { setTab('specs'); tabsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }
  const siteUrl = `${SITE}/product/${p.slug}${color ? `?color=${encodeURIComponent(color.name)}` : ''}`
  const copy = async (text, msg) => {
    try { await navigator.clipboard.writeText(text); toast(msg) } catch { window.prompt('Copy this:', text) }
  }
  // Send the big photo as it is on screen (this colour, this view) to the chat's customer.
  // One send per click: the button is locked until the server answers, and the message id is
  // made once per click so a retried request can never land twice.
  const sendable = !!(chat && img(current.large || current.src))
  const sendToChat = async () => {
    if (!sendable || sending) return
    const who = customerName || 'this customer'
    const what = `${p.styleCode} ${color?.name || ''} (${current.label})`.replace(/\s+/g, ' ')
    if (!window.confirm(`Send the ${what} photo to ${who}?`)) return
    setSending(true)
    try {
      const dataBase64 = await photoAsJpeg(img(current.large || current.src))
      const fileName = `${fileSafe(p.styleCode)}-${fileSafe(color?.name)}-${fileSafe(current.label)}.jpg`
      const ts = Date.now()
      const clientId = `cat-${fileSafe(p.styleCode)}-${ts}-${Math.random().toString(36).slice(2, 8)}`
      await api.post('/api/meta/send-file', {
        conversationId: chat, fileName, fileType: 'image/jpeg', dataBase64,
        text: `${p.title}${color ? ` — ${color.name}` : ''}`,
        clientTs: ts, clientId,
      })
      toast(`Sent to ${who} ✓`)
      // Output Vault → Catalog: kis ne, kab, kya bheja (khud dobara koshish karta hai, kabhi rukta nahi).
      recordCatalogSend({ messageId: clientId, conversationId: chat, ts, kind: 'photo', slug: p.slug, styleCode: p.styleCode,
        title: p.title, color: color?.name || null, view: current.label, image: current.large || current.src || null, customerName: customerName || null })
    } catch (e) {
      window.alert(`Not sent: ${e?.message || 'the photo could not be sent'}`)
    } finally { setSending(false) }
  }
  const onMove = (e) => {
    const r = e.currentTarget.getBoundingClientRect()
    setZoom({ x: ((e.clientX - r.left) / r.width) * 100, y: ((e.clientY - r.top) / r.height) * 100 })
  }
  const print = printSummary(p)
  const features = [
    p.neck && { icon: <IconTee size={24} />, label: p.neck },
    p.sleeve && { icon: <IconTee size={24} />, label: p.sleeve },
    { icon: <IconPrinter size={24} />, label: p.methods?.length ? `${p.methods.join(' & ')} Ready` : 'Print Friendly' },
    p.weightOz && { icon: <IconScale size={24} />, label: `${p.weightOz} oz ${p.weightClass || ''}`.trim() },
    { icon: <IconExpand size={24} />, label: p.sizes.length > 1 ? `${p.sizes.length} Sizes` : 'One Size' },
  ].filter(Boolean).slice(0, 5)
  const sheetList = sheets?.[p.slug] || []
  const photoIsSample = !!color && !color.front && p.colors.some((c) => c.front) === false && (p.gallery || []).length > 0

  return (
    <>
      <nav className="crumbs" aria-label="Breadcrumb">
        <button type="button" onClick={() => onBack('')}>Catalog</button><span>/</span>
        <button type="button" onClick={() => onBack(p.category)}>{p.categoryLabel}</button><span>/</span>
        <span>{p.brand}</span><span>/</span>
        <span style={{ color: 'var(--ink)' }}>{p.styleCode}</span>
      </nav>
      <div className="pdp">
        <div className="pdp__gallery">
          <div className={`pdp__stage ${zoom ? 'is-zooming' : ''}`} onMouseMove={current.src ? onMove : undefined} onMouseLeave={() => setZoom(null)}>
            <div className="pdp__stage-img" style={zoom ? { transformOrigin: `${zoom.x}% ${zoom.y}%` } : undefined} key={`${current.large}-${color?.name}`}>
              <ProductImage src={current.large || current.src} alt={`${p.brand} ${p.styleCode} ${p.title} — ${color?.name || ''} ${current.label}`} hex={color?.hex} kind={kind} eager />
            </div>
            {p.isNew && <span className="badge">New</span>}
            {photoIsSample && view === 0 && <span className="pdp__note">Photo shows a sample color</span>}
            {color && !current.src && !photoIsSample && <span className="pdp__note">No photo of {color.name} yet</span>}
          </div>
          <div className="pdp__thumbs">
            {views.map((v, i) => (
              <button key={`${v.src}-${i}`} type="button" className={`thumb ${i === view ? 'is-active' : ''}`} onClick={() => setView(i)} aria-label={`Show ${v.label}`}>
                <span className="thumb__img"><ProductImage src={v.src} alt="" hex={color?.hex} kind={kind} /></span>
                <span className="thumb__label">{v.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="pdp__info">
          <div className="pdp__brand">{p.brand}</div>
          <h1 className="pdp__title">{p.styleCode} {p.title}</h1>
          <p className="pdp__lede">{p.description?.[0] && p.description[0].length >= 40 && p.description[0].length < 140 ? p.description[0] : 'Versatile everyday blank for printing and customization.'}</p>

          <section className="pdp__block">
            <div className="pdp__block-head">
              <h2>Available Colors <span className="muted">({p.colors.length})</span></h2>
              {color && <span className="pdp__selected">Selected: <strong>{color.name}</strong></span>}
            </div>
            {p.colors.length > 30 && (
              <label className="acat-search" style={{ marginBottom: 16 }}>
                <IconSearch size={16} />
                <input value={colorQuery} onChange={(e) => setColorQuery(e.target.value)} placeholder={`Search ${p.colors.length} colors`} aria-label="Search colors" />
              </label>
            )}
            <div className="color-tiles">
              {visibleColors.map((c) => (
                <button key={c.name} type="button" className={`color-tile ${color?.name === c.name ? 'is-active' : ''}`}
                  onClick={() => selectColor(c)} aria-pressed={color?.name === c.name} title={c.front ? c.name : `${c.name} — no photo yet`}>
                  <span className="color-tile__sw" style={{ background: c.swatch && img(c.swatch) ? `url("${img(c.swatch)}") center/cover, ${c.hex || '#ddd'}` : c.hex || '#ddd' }} />
                  <span className="color-tile__name">{c.name}</span>
                </button>
              ))}
              {colorQuery && !filteredColors.length && <p className="muted">No colors match “{colorQuery}”.</p>}
            </div>
            {!colorQuery && filteredColors.length > COLOR_PREVIEW && (
              <button type="button" className="link-btn" onClick={() => setAllColors((v) => !v)}>
                {allColors ? 'Show fewer colors' : `Show all ${filteredColors.length} colors`}
              </button>
            )}
          </section>

          <section className="pdp__block">
            <div className="pdp__block-head">
              <h2>Available Sizes</h2>
              <button type="button" className="link-accent" onClick={openSpecs}>View size chart <IconArrowRight size={16} /></button>
            </div>
            <div className="size-chips">{p.sizes.map((s) => <span key={s} className="size-chip">{s}</span>)}</div>
          </section>

          <ul className="pdp__features">
            {features.map((f) => <li key={f.label}>{f.icon}<span>{f.label}</span></li>)}
          </ul>

          <div className="pdp__actions">
            {chat && (
              <button type="button" className="btn btn--brand btn--pill btn--lg acat-send" onClick={sendToChat} disabled={!sendable || sending}
                title={sendable ? `Send this ${color?.name || ''} ${current.label.toLowerCase()} photo to ${customerName || 'the customer'}` : 'This colour has no photo to send'}>
                <IconSend size={20} /> {sending ? 'Sending…' : 'Send to chat'}
              </button>
            )}
            <button type="button" className="btn btn--brand btn--pill btn--lg"
              onClick={() => (sheetList.length ? setSheetOpen({ i: 0 }) : sheetsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }))}>
              <IconFile size={20} /> Product Catalog{sheetList.length > 1 ? ` (${sheetList.length})` : ''}
            </button>
            <a href={`${SITE}/product/${p.slug}/sheet${color ? `?color=${encodeURIComponent(color.name)}` : ''}`} target="_blank" rel="noreferrer" className="btn btn--outline btn--pill btn--lg"
              title="The catalog site's printable spec sheet for this colour">
              <IconPrinter size={20} /> Spec Sheet
            </a>
            <button type="button" className="btn btn--outline btn--pill btn--lg" onClick={() => copy(siteUrl, 'Customer link copied — paste it in the chat')}>
              <IconShare size={20} /> Share Style
            </button>
            <a href={siteUrl} target="_blank" rel="noreferrer" className="btn btn--outline btn--pill btn--lg"><IconLink size={20} /> Open on site</a>
          </div>
        </div>
      </div>

      <ProductSheets product={p} list={sheetList} reload={reloadSheets} chat={chat} customerName={customerName} toast={toast}
        sectionRef={sheetsRef} openAt={sheetOpen} />

      <section className="tabs" ref={tabsRef}>
        <div className="tabs__list" role="tablist">
          {TABS.map((t) => (
            <button key={t.key} role="tab" type="button" aria-selected={tab === t.key} className={`tabs__tab ${tab === t.key ? 'is-active' : ''}`} onClick={() => setTab(t.key)}>{t.label}</button>
          ))}
          {(tab === 'specs' || tab === 'overview') && p.specs?.measurements?.length > 0 && (
            <div className="unit-toggle" role="group" aria-label="Units">
              {['in', 'cm'].map((u) => <button key={u} type="button" className={unit === u ? 'is-active' : ''} onClick={() => setUnit(u)}>{u}</button>)}
            </div>
          )}
        </div>

        <div className="tabs__panel" key={tab}>
          {tab === 'overview' && (
            <div className="overview">
              <div>
                <h3>Product Details</h3>
                <ul className="bullets">{(p.description || []).slice(0, 9).map((d) => <li key={d}>{d}</li>)}</ul>
              </div>
              <div>
                <h3>Size Specs</h3>
                <SpecsTable specs={p.specs} unit={unit} compact />
                {p.specs?.measurements?.length > 0 && <button type="button" className="link-accent" onClick={() => setTab('specs')}>Full size chart <IconArrowRight size={16} /></button>}
              </div>
              <div>
                <h3>Maximum Print Area</h3>
                <div className="print-figs">
                  <PrintFigure kind={kind} hex={color?.hex} label="Front" dims={print.dims} />
                  {!['hats', 'bags'].includes(p.category) && <PrintFigure kind={kind} hex={color?.hex} label="Back" dims={print.back || (print.typical ? null : print.dims)} />}
                </div>
                {print.typical && <p className="muted small" style={{ marginTop: 10 }}>Typical imprint area — confirm final artwork size with production.</p>}
              </div>
            </div>
          )}

          {tab === 'specs' && (
            <div>
              <SpecsTable specs={p.specs} unit={unit} />
              <p className="muted small">Measurements are taken with the garment laid flat and may vary slightly by color and production lot.</p>
            </div>
          )}

          {tab === 'print' && (
            <div className="print-tab">
              {p.printAreas?.length ? (
                <>
                  <p>Maximum printable area per size for each decoration method.</p>
                  <div className="table-wrap">
                    <table className="spec-table">
                      <thead><tr><th>Size</th>{[...new Set(p.printAreas.map((a) => a.method))].map((m) => <th key={m}>{m} max (in)</th>)}</tr></thead>
                      <tbody>
                        {p.sizes.filter((s) => p.printAreas.some((a) => a.size === s)).map((s) => (
                          <tr key={s}>
                            <td>{s}</td>
                            {[...new Set(p.printAreas.map((a) => a.method))].map((m) => {
                              const a = p.printAreas.find((x) => x.size === s && x.method === m)
                              return <td key={m}>{a ? `${a.widthIn}" × ${a.heightIn}"` : '—'}</td>
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="muted small">Placement: {p.printAreas[0].placement}.</p>
                </>
              ) : (
                <>
                  <p>Typical imprint areas for this garment type:</p>
                  <div className="table-wrap">
                    <table className="spec-table">
                      <thead><tr><th>Placement</th><th>Typical max size</th></tr></thead>
                      <tbody>{typicalPrintAreas(p.category, p.cut).map((r) => <tr key={r.placement}><td>{r.placement}</td><td>{r.size}</td></tr>)}</tbody>
                    </table>
                  </div>
                  <p className="muted small">Final imprint size depends on the decoration method and the garment size ordered.</p>
                </>
              )}
            </div>
          )}

          {tab === 'care' && (
            <div className="care">
              <div>
                <h3>Fabric</h3>
                <dl className="facts">
                  {p.compositionText && <><dt>Composition</dt><dd>{p.compositionText}</dd></>}
                  {p.composition && <><dt>Fabric type</dt><dd>{p.composition}</dd></>}
                  {p.weightOz && <><dt>Weight</dt><dd>{p.weightOz} oz/yd² · {p.weightClass}</dd></>}
                  <dt>Fit</dt><dd>{p.cut === 'Adult' ? 'Adult / Unisex' : p.cut}</dd>
                  {p.sleeve && <><dt>Sleeve</dt><dd>{p.sleeve}</dd></>}
                  {p.neck && <><dt>Neckline</dt><dd>{p.neck}</dd></>}
                </dl>
                {p.features?.length > 0 && <div className="feature-chips">{p.features.map((f) => <span key={f}>{f}</span>)}</div>}
              </div>
              <div>
                <h3>General Care</h3>
                <ul className="bullets">{careFor(p.composition).map((c) => <li key={c}>{c}</li>)}</ul>
              </div>
            </div>
          )}
        </div>
      </section>

      {p.related?.length > 0 && (
        <section className="rail">
          <div className="rail__head">
            <h2>You may <span>also like</span></h2>
            <button type="button" className="link-accent" onClick={() => onBack(p.category)}>View all {p.categoryLabel} <IconArrowRight size={16} /></button>
          </div>
          <div className="rail__track">
            {p.related.map((r, i) => <ProductCard key={r.slug} product={r} index={i} onOpen={onOpen} />)}
          </div>
        </section>
      )}
    </>
  )
}

// ---------- page ----------
const toParams = (obj) => {
  const sp = new URLSearchParams()
  Object.entries(obj).forEach(([k, v]) => { if (v) sp.set(k, v) })
  return sp
}

export default function Catalog() {
  const [params, setParams] = useSearchParams()
  const slug = params.get('style')
  const colorName = params.get('color')
  const cat = params.get('cat') || ''
  const chat = params.get('chat') || ''
  const navigate = useNavigate()
  const [customerName, setCustomerName] = useState('')
  useEffect(() => {
    if (!chat) { setCustomerName(''); return undefined }
    let alive = true
    api.get(`/api/ds-vault/customer/${encodeURIComponent(chat)}`)
      .then((c) => { if (alive) setCustomerName(String(c?.name || '').trim()) })
      .catch(() => {})
    return () => { alive = false }
  }, [chat])
  const { sheets, reload: reloadSheets } = useSheets()
  useEffect(() => { flushCatalogSends() }, [])
  const [list, setList] = useState([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [q, setQ] = useState('')
  const [msg, setMsg] = useState('')
  const mainRef = useRef(null)
  const toastTimer = useRef(null)
  // Filters (same as the Blanktex site): kept while moving between a style and the list.
  const [filters, setFilters] = useState({})
  const [facets, setFacets] = useState(null)
  const [fitems, setFitems] = useState(null)   // styles matching the filters (server), null = no answer yet
  const [fbusy, setFbusy] = useState(false)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const nFilters = filterCount(filters)

  useEffect(() => {
    let dead = false
    getJson(`${BASE}/products?supplier=blanktex&limit=200`)
      .then(({ items = [] }) => { if (!dead) setList([...items].sort((a, b) => a.styleCode.localeCompare(b.styleCode))) })
      .catch((e) => { if (!dead) setErr(e.message || 'Catalog not reachable') })
      .finally(() => { if (!dead) setLoading(false) })
    return () => { dead = true }
  }, [])

  // The site's own /products answers which styles match and how many each option would
  // give (facets), for the chosen category and filters. Latest request wins.
  const fReq = useRef(0)
  useEffect(() => {
    const id = ++fReq.current
    const category = cat && cat !== SHEETS_CAT ? `&category=${encodeURIComponent(cat)}` : ''
    const fq = filterQuery(filters)
    setFbusy(true)
    getJson(`${BASE}/products?supplier=blanktex&limit=200${category}${fq ? `&${fq}` : ''}`)
      .then(({ items = [], facets: f = null }) => { if (id === fReq.current) { setFitems(items); setFacets(f) } })
      .catch(() => { if (id === fReq.current) { setFitems(null); setFacets(null) } })
      .finally(() => { if (id === fReq.current) setFbusy(false) })
  }, [cat, filters])
  const onToggleFilter = useCallback((key, value) => { setFilters((f) => toggleFilter(f, key, value)); setTimeout(() => mainRef.current?.scrollTo?.({ top: 0 }), 0) }, [])
  const clearFilters = useCallback(() => setFilters({}), [])

  const toast = useCallback((text) => {
    setMsg(text)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setMsg(''), 2600)
  }, [])
  useEffect(() => () => clearTimeout(toastTimer.current), [])
  const scrollTop = useCallback(() => mainRef.current?.scrollTo?.({ top: 0 }), [])

  const openStyle = useCallback((s, color) => setParams(toParams({ style: s, color, cat, chat })), [setParams, cat, chat])
  const setColor = (name) => setParams(toParams({ style: slug, color: name, cat, chat }), { replace: true })
  const backToList = (category) => {
    setParams(toParams({ cat: typeof category === 'string' ? category : cat, chat }))
    setTimeout(scrollTop, 0)
  }
  const pickCat = (c) => setParams(toParams({ cat: c, chat }), { replace: true })

  const cats = useMemo(() => {
    const m = new Map()
    list.forEach((p) => m.set(p.category, { key: p.category, label: p.categoryLabel || p.category, n: (m.get(p.category)?.n || 0) + 1 }))
    return [...m.values()].sort((a, b) => b.n - a.n)
  }, [list])
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase()
    // With filters on, only the styles the site matched (if that answer is not in yet, none
    // rather than all — never show unfiltered styles under a filter).
    const allowed = nFilters ? new Set((fitems || []).map((p) => p.slug)) : null
    return list.filter((p) => (!allowed || allowed.has(p.slug))
      && (!cat || p.category === cat || (cat === SHEETS_CAT && sheets[p.slug]?.length))
      && (!s || `${p.styleCode} ${p.title} ${p.categoryLabel || ''} ${p.colors.map((c) => c.name).join(' ')}`.toLowerCase().includes(s)))
  }, [list, q, cat, sheets, nFilters, fitems])
  const withSheets = list.filter((p) => sheets[p.slug]?.length).length

  return (
    <div className="crm-shell h-screen overflow-hidden grid">
      <SidebarCrm active="catalog" />
      <div className="flex h-screen flex-col overflow-hidden">
        <header className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3 text-slate-700">
            {chat ? (
              <button type="button" onClick={() => navigate(`/dashboard?conv=${encodeURIComponent(chat)}`)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
                Back to chat
              </button>
            ) : <BackButton />}
            <span className="hidden h-9 w-9 place-items-center rounded-lg bg-brand-50 text-brand-600 sm:grid">🏷️</span>
            <div>
              <h1 className="truncate text-lg font-bold leading-tight">Catalog</h1>
              <p className="hidden truncate text-[11px] text-slate-500 sm:block">{chat ? `“Send to chat” sends the photo or product catalog to ${customerName || 'this customer'}` : <>Blanktex styles, colour photos &amp; product catalogs</>}</p>
            </div>
          </div>
          <TopBarUser />
        </header>

        <main ref={mainRef} className="acat min-h-0 flex-1 overflow-y-auto">
          <div className="acat-wrap">
            {slug ? (
              <ProductPage slug={slug} colorName={colorName} onColor={setColor} onOpen={openStyle} onBack={backToList} toast={toast} scrollTop={scrollTop} chat={chat} customerName={customerName}
                sheets={sheets} reloadSheets={reloadSheets} />
            ) : (
              <>
                <div className="acat-head">
                  <h2 className="acat-head__title">Blanktex <span>Catalog</span></h2>
                  {!loading && !err && <span className="acat-count">{shown.length === list.length ? `${list.length} styles` : `${shown.length} of ${list.length} styles`}</span>}
                  <label className="acat-search">
                    <IconSearch size={18} />
                    <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search style, name or colour" aria-label="Search the catalog" />
                  </label>
                  {cats.length > 1 && (
                    <div className="acat-pills">
                      <button type="button" className={`acat-pill ${!cat ? 'is-active' : ''}`} onClick={() => pickCat('')}>All<span>{list.length}</span></button>
                      {cats.map((c) => (
                        <button key={c.key} type="button" className={`acat-pill ${cat === c.key ? 'is-active' : ''}`} onClick={() => pickCat(c.key)}>{c.label}<span>{c.n}</span></button>
                      ))}
                      {withSheets > 0 && (
                        <button type="button" className={`acat-pill acat-pill--sheets ${cat === SHEETS_CAT ? 'is-active' : ''}`} onClick={() => pickCat(SHEETS_CAT)}>
                          <IconFile size={15} /> Product Catalogs<span>{withSheets}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {err && <div className="acat-error">{err}</div>}
                <button type="button" className={`acat-filter-toggle ${nFilters ? 'is-active' : ''}`} onClick={() => setFiltersOpen((v) => !v)} aria-expanded={filtersOpen}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4" /></svg>
                  Filters{nFilters ? ` (${nFilters})` : ''}
                </button>
                <div className="acat-browse">
                  <aside className={`acat-browse__side ${filtersOpen ? 'is-open' : ''}`} aria-label="Filters">
                    <FilterSidebar facets={facets} onToggle={onToggleFilter} busy={fbusy} onClear={nFilters ? clearFilters : null} />
                  </aside>
                  <div className="min-w-0">
                    <ActiveFilters facets={facets} filters={filters} onToggle={onToggleFilter} onClear={clearFilters} />
                    <div className={`grid ${fbusy && nFilters ? 'acat-grid-busy' : ''}`}>
                      {loading ? Array.from({ length: 8 }).map((_, i) => <CardSkeleton key={i} />)
                        : shown.map((p, i) => <ProductCard key={p.slug} product={p} index={i} onOpen={openStyle} sheetCount={sheets[p.slug]?.length || 0} />)}
                    </div>
                    {!loading && !err && !shown.length && !(fbusy && nFilters) && (
                      <p className="empty">Nothing matched.{nFilters ? <> <button type="button" className="link-btn" onClick={clearFilters}>Clear filters</button></> : null}</p>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </main>
      </div>
      {msg && <div className="acat-toast" role="status">{msg}</div>}
    </div>
  )
}
