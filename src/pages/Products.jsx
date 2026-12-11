import { useEffect, useMemo, useState } from 'react'
import SidebarCrm from '../components/SidebarCrm.jsx'
import TopBarUser from '../components/TopBarUser.jsx'
import BackButton from '../components/BackButton.jsx'
import { api } from '../lib/api.js'

// Blank garment ka spec sheet — wahi jawab jo agent se chat me sab se zyada poocha jata
// hai: kaun se rang hain, kaun se size hain, aur us par sab se bara print kitna aa sakta
// hai. Sab kuch BlankTex catalog se seedha aata hai; jo khana khali hai wo khali dikhta
// hai, bhara nahi jata.

// Rang badal kar dikhane ke liye us kapre ki SAFED tasveer chahiye — safed par rang
// chadhta hai aur silwatein bachi rehti hain. Kaali tasveer par yeh nahi ho sakta, aur
// catalog ki 37 me se 35 tasveeren kaali hain.
//
// Naya garment type chalu karna ho to sirf do files rakhni hain:
//   public/garment/<slug>-front.png   aur   <slug>-back.png
// (safed kapra, background shafaf). Code badalne ki zarurat nahi.
const TEMPLATE = {
  'T-Shirt': 'tshirt',
  'Crop T-Shirt': 'tshirt',
  'Sweatshirt': 'sweatshirt',
  'Hoodie': 'hoodie',
  'Tank Top': 'tank',
  'Sweatpants': 'sweatpants',
  // Abhi nahin: Long Sleeve T-Shirt, Shorts, Baseball Cap, Underwear,
  // Long Sleeve Bodysuit — in ki safed tasveer kahin nahi mili.
}

const inch = (cm) => (cm == null ? null : Math.round((Number(cm) / 2.54) * 10) / 10)
const num = (v, suffix = '') => (v == null || v === '' ? '—' : `${v}${suffix}`)

// Halke rang ke swatch par border chahiye, warna safed kaghaz par safed khoya jata hai.
const isPale = (hex) => {
  const h = String(hex || '').replace('#', '')
  if (h.length !== 6) return true
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16))
  return (0.299 * r + 0.587 * g + 0.114 * b) > 200
}

// Tailwind class ka naam poora likha hota hai, jodha hua nahi — warna build me wo class
// banti hi nahi aur chip berang reh jata hai.
const TONES = {
  slate: 'bg-slate-50 text-slate-700 ring-slate-200',
  emerald: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  sky: 'bg-sky-50 text-sky-700 ring-sky-200',
}
const Chip = ({ children, tone = 'slate' }) => (
  <span className={`rounded-full px-3 py-1 text-xs font-semibold ring-1 ${TONES[tone] || TONES.slate}`}>
    {children}
  </span>
)

// Front aur back alag alag dikhte hain — chat me sab se pehle yahi poocha jata hai
// ("back par bhi print ho sakta hai?"). Jo tasveer catalog me nahi hai uski jagah khali
// khana rehta hai, aur saaf likha hota hai ke wo nahi hai — koi dusri tasveer uski jagah
// nahi lagti.
function GarmentView({ label, url, alt, tint }) {
  const [broken, setBroken] = useState(false)
  const show = url && !broken
  // Rang ek parat ki tarah upar baithta hai aur multiply hota hai, taake kapre ki
  // silwatein aur saaya neeche se aate rahen. Parat ko usi tasveer ke aakaar par mask
  // kiya jata hai, warna rang background par bhi phail jata.
  const mask = tint ? { WebkitMaskImage: `url(${url})`, maskImage: `url(${url})`,
                        WebkitMaskSize: 'contain', maskSize: 'contain',
                        WebkitMaskRepeat: 'no-repeat', maskRepeat: 'no-repeat',
                        WebkitMaskPosition: 'center', maskPosition: 'center' } : null
  return (
    <figure className="m-0">
      <div className="relative grid aspect-[3/4] place-items-center overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
        {show
          ? <>
              <img src={url} alt={`${alt} — ${label}`} className="h-full w-full object-contain" onError={() => setBroken(true)} />
              {tint && <div aria-hidden className="pointer-events-none absolute inset-0"
                            style={{ background: tint, mixBlendMode: 'multiply', ...mask }} />}
            </>
          : <span className="px-3 text-center text-[11px] leading-snug text-slate-400">No {label.toLowerCase()} image<br />in the catalog</span>}
      </div>
      <figcaption className="mt-1.5 text-center text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</figcaption>
    </figure>
  )
}

function SizeTable({ sizes, process }) {
  if (!sizes.length) return <p className="text-sm text-slate-500">This style has no sizes in the catalog.</p>
  const anyPrint = sizes.some((s) => s.print?.[process])
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200">
      <table className="w-full text-sm">
        <thead>
          <tr className="bg-brand-600 text-left text-white">
            <th className="px-3 py-2 font-semibold">Size</th>
            <th className="px-3 py-2 font-semibold">Length</th>
            <th className="px-3 py-2 font-semibold">Weight</th>
            {anyPrint && <th className="px-3 py-2 font-semibold">Print W</th>}
            {anyPrint && <th className="px-3 py-2 font-semibold">Print H</th>}
          </tr>
        </thead>
        <tbody>
          {sizes.map((s, i) => {
            const p = s.print?.[process]
            return (
              <tr key={s.code} className={i % 2 ? 'bg-slate-50' : 'bg-white'}>
                <td className="px-3 py-2 font-bold text-slate-800">{s.name || s.code}</td>
                <td className="px-3 py-2 tabular-nums text-slate-700">
                  {s.length_in ? `${s.length_in}"` : '—'}
                  {s.length_cm ? <span className="ml-1 text-[11px] text-slate-400">{s.length_cm} cm</span> : null}
                </td>
                <td className="px-3 py-2 tabular-nums text-slate-700">{num(s.weight_g, 'g')}</td>
                {anyPrint && <td className="px-3 py-2 tabular-nums text-slate-700">{p ? `${p.w}"` : '—'}</td>}
                {anyPrint && <td className="px-3 py-2 tabular-nums text-slate-700">{p ? `${p.h}"` : '—'}</td>}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export default function Products() {
  const [list, setList] = useState([])
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(null)
  const [sheet, setSheet] = useState(null)
  const [process, setProcess] = useState('DTF')
  const [colour, setColour] = useState(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    api.get('/api/catalog/styles?limit=100')
      .then((r) => { const rows = r?.styles || r || []; setList(rows); if (rows.length) setSel(rows[0].id) })
      .catch((e) => setErr(e.message))
  }, [])

  useEffect(() => {
    if (!sel) return
    setLoading(true); setErr('')
    api.get(`/api/catalog/styles/${sel}/sheet`)
      .then((s) => {
        setSheet(s)
        setProcess((p) => (s.processes?.includes(p) ? p : (s.processes?.[0] || 'DTF')))
      })
      .catch((e) => { setSheet(null); setErr(e.message) })
      .finally(() => setLoading(false))
    setColour(null)                      // doosre style par purana rang nahi chalta
  }, [sel])

  // Front = catalog ki pehli tasveer. Back ke do raaste: catalog me doosri tasveer ho to
  // wahi, warna usi folder me "<SKU>-back.jpg" — file rakh do, tasveer aa jayegi.
  const tplSlug = TEMPLATE[sheet?.garment_type] || null
  const preview = Boolean(colour && tplSlug)          // rang chuna hai aur template hai
  const frontUrl = preview ? `/garment/${tplSlug}-front.png`
    : (sheet?.images?.[0]?.url || sheet?.image_url || null)
  const backUrl = preview ? `/garment/${tplSlug}-back.png`
    : (sheet?.images?.[1]?.url || (sheet?.sku ? `/catalog/${sheet.sku}-back.jpg` : null))

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (!s) return list
    return list.filter((x) => `${x.sku} ${x.name} ${x.brand} ${x.garment_type}`.toLowerCase().includes(s))
  }, [list, q])

  return (
    <div className="crm-shell h-screen overflow-hidden grid">
      <SidebarCrm active="products" />
      <div className="flex h-screen flex-col overflow-hidden">
        <header className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3 text-slate-700">
            <BackButton />
            <span className="hidden h-9 w-9 place-items-center rounded-lg bg-brand-50 text-brand-600 sm:grid">👕</span>
            <div>
              <h1 className="truncate text-lg font-bold leading-tight">Products</h1>
              <p className="hidden truncate text-[11px] text-slate-500 sm:block">Blank garments — colours, sizes and maximum print area</p>
            </div>
          </div>
          <TopBarUser />
        </header>

        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* list */}
          <aside className="flex w-64 shrink-0 flex-col border-r border-slate-200 bg-white">
            <div className="border-b border-slate-200 p-3">
              <input
                value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search style or SKU…"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand-200"
              />
              <p className="mt-2 text-[11px] text-slate-500">{shown.length} of {list.length} styles</p>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {shown.map((s) => (
                <button
                  key={s.id} onClick={() => setSel(s.id)}
                  className={`block w-full border-b border-slate-100 px-3 py-2.5 text-left transition hover:bg-slate-50 ${sel === s.id ? 'bg-brand-50' : ''}`}
                >
                  <div className="flex items-center gap-2">
                    <span className={`text-xs font-bold ${sel === s.id ? 'text-brand-700' : 'text-slate-500'}`}>{s.sku}</span>
                    <span className="text-[10px] text-slate-400">{s.garment_type}</span>
                  </div>
                  <div className="truncate text-sm font-medium text-slate-800">{s.name}</div>
                  <div className="mt-0.5 text-[11px] text-slate-500">{s.total_colors} colours · {s.total_sizes} sizes</div>
                </button>
              ))}
              {!shown.length && <p className="p-3 text-sm text-slate-500">Nothing matched.</p>}
            </div>
          </aside>

          {/* sheet */}
          <main className="min-w-0 flex-1 overflow-y-auto bg-slate-50 p-4 sm:p-6">
            {err && <div className="mb-4 rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-700 ring-1 ring-rose-200">{err}</div>}
            {loading && <p className="text-sm text-slate-500">Loading…</p>}
            {sheet && (
              <div className="mx-auto max-w-5xl rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200 sm:p-7">
                <div className="grid gap-6 lg:grid-cols-2">
                  {/* pictures */}
                  <div>
                    <div className="grid grid-cols-2 gap-3">
                      <GarmentView label="Front" url={frontUrl} alt={sheet.name} tint={preview ? colour.hex : null} />
                      <GarmentView label="Back" url={backUrl} alt={sheet.name} tint={preview ? colour.hex : null} />
                    </div>
                    {colour && (
                      <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2">
                        <span className="flex min-w-0 items-center gap-2">
                          <span className={`h-4 w-4 shrink-0 rounded ${isPale(colour.hex) ? 'ring-1 ring-slate-300' : ''}`}
                                style={{ background: colour.hex || '#e5e7eb' }} />
                          <span className="truncate text-xs font-semibold text-slate-700">{colour.name}</span>
                          <span className="truncate text-[11px] text-slate-500">{colour.code || ''}</span>
                        </span>
                        <button onClick={() => setColour(null)} className="shrink-0 text-[11px] font-semibold text-brand-700 hover:underline">
                          Clear
                        </button>
                      </div>
                    )}
                    {colour && !tplSlug && (
                      <p className="mt-1.5 text-[11px] leading-snug text-amber-700">
                        Colour preview needs a white photo of this garment type ({sheet.garment_type}); the catalog photo is shown instead.
                      </p>
                    )}
                    {preview && (
                      <p className="mt-1.5 text-[11px] leading-snug text-slate-500">
                        Colour preview — the shape is a standard {sheet.garment_type.toLowerCase()}, not this style&apos;s own photo.
                      </p>
                    )}

                    <h2 className="mt-6 text-xl font-extrabold text-slate-800">Shade cards</h2>
                    <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {sheet.colors.map((c) => {
                        const on = colour?.name === c.name && colour?.code === c.code
                        return (
                          <button
                            key={c.code || c.name} type="button" aria-pressed={on}
                            onClick={() => setColour(on ? null : c)}
                            className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition
                              ${on ? 'border-brand-600 bg-brand-50 ring-2 ring-brand-200' : 'border-slate-200 hover:bg-slate-50'}`}
                          >
                            <span
                              className={`relative grid h-7 w-7 shrink-0 place-items-center rounded-md ${isPale(c.hex) ? 'ring-1 ring-slate-300' : ''}`}
                              style={{ background: c.hex || '#e5e7eb' }}
                            >
                              {on && (
                                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none"
                                     stroke={isPale(c.hex) ? '#1f2937' : '#ffffff'} strokeWidth="3"
                                     strokeLinecap="round" strokeLinejoin="round"><path d="M5 13l4 4L19 7" /></svg>
                              )}
                            </span>
                            <div className="min-w-0">
                              <div className="truncate text-xs font-bold text-slate-800">{c.name}</div>
                              <div className="truncate text-[10px] text-slate-500">{c.code || '—'}</div>
                            </div>
                          </button>
                        )
                      })}
                      {!sheet.colors.length && <p className="text-sm text-slate-500">No colours in the catalog for this style.</p>}
                    </div>
                  </div>

                  {/* facts */}
                  <div>
                    <div className="text-3xl font-extrabold tracking-tight text-slate-900">{sheet.sku}</div>
                    <h2 className="mt-1 text-lg font-bold leading-snug text-slate-700">{sheet.name}</h2>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {sheet.fabric_composition && <Chip tone="emerald">{sheet.fabric_composition}</Chip>}
                      {sheet.fabric_weight_gsm && <Chip tone="sky">{Math.round(sheet.fabric_weight_gsm)} GSM</Chip>}
                      {sheet.garment_type && <Chip>{sheet.garment_type}</Chip>}
                    </div>

                    <h3 className="mt-6 text-xl font-extrabold text-slate-800">Details</h3>
                    <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
                      {[
                        ['Brand', sheet.brand],
                        ['Model', sheet.model_number],
                        ['Category', sheet.garment_category],
                        ['Fit', sheet.fit_type],
                        ['Neck', sheet.neck_type],
                        ['Sleeve', sheet.sleeve_type],
                        ['Colours', sheet.total_colors],
                        ['Sizes', sheet.total_sizes],
                        ['SKUs', sheet.total_skus],
                      ].filter(([, v]) => v != null && v !== '').map(([k, v]) => (
                        <div key={k} className="flex justify-between gap-2 border-b border-slate-100 py-1">
                          <dt className="text-slate-500">{k}</dt>
                          <dd className="font-semibold text-slate-800">{v}</dd>
                        </div>
                      ))}
                    </dl>

                    <div className="mt-6 flex items-center justify-between gap-3">
                      <h3 className="text-xl font-extrabold text-slate-800">Size specs + max print area</h3>
                      {sheet.processes?.length > 1 && (
                        <div className="flex rounded-lg border border-slate-200 p-0.5">
                          {sheet.processes.map((p) => (
                            <button
                              key={p} onClick={() => setProcess(p)}
                              className={`rounded-md px-2.5 py-1 text-xs font-bold transition ${process === p ? 'bg-brand-600 text-white' : 'text-slate-600 hover:bg-slate-50'}`}
                            >{p}</button>
                          ))}
                        </div>
                      )}
                    </div>
                    <div className="mt-3">
                      <SizeTable sizes={sheet.sizes} process={process} />
                    </div>
                    <p className="mt-2 text-[11px] text-slate-500">
                      Print area is for {process}, as supplied. Chest width is not recorded in the catalog.
                    </p>
                  </div>
                </div>
              </div>
            )}
          </main>
        </div>
      </div>
    </div>
  )
}
