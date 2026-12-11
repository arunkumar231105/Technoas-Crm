// Output Vault → Catalog tab (owner, 9 Dec 2026): har colour photo aur product catalog jo kisi agent ne
// CRM Catalog se "Send to chat" kiya — kis customer ko, kya (style / rang / view), kis ne, kab.
//
// CONTRACT — <OvCatalog customer conversationId range dateBar />   (baaki tabs jaisa)
// Data: GET /api/apparel-catalog/catalog-sends (catalog site, lib/catalogSends.js dekho). Site har record
//   CRM ke us chat ke asli message se pakka karti hai; agent ko sirf apni chats ki rows milti hain.
// Customer chuna ho to us chat ke messages bhi dekhe jate hain: koi catalog message (id cat-/catsheet-)
//   jis ka record kabhi save na hua ho, wo yahan bhi dikhta hai aur us ka record ban jata hai.
// Tasveer: bheji hui asal copy (/api/artwork-file?name=<artwork_no>, CRM me send-file ki rakhi hui);
//   na mile to catalog ki wahi photo / sheet.
import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { api, getToken } from '../../lib/api.js'
import { CATALOG_MSG, flushCatalogSends, recordCatalogSend, recordFromMessage } from '../../lib/catalogSends.js'
import { ago, when, when2, initials, rangeDates, ic, StatCard, SearchBox, SidePanel, rowBg } from './OvPayments.jsx'

const SITE = 'http://31.97.110.197:8110'
const localDay = (ymdStr, end) => {
  if (!ymdStr) return null
  const [y, m, d] = ymdStr.split('-').map(Number)
  return new Date(y, m - 1, d + (end ? 1 : 0)).toISOString()
}
const sentImg = (r) => (r.artworkNo ? `/api/artwork-file?name=${encodeURIComponent(r.artworkNo)}&t=${encodeURIComponent(getToken() || '')}` : null)
const siteImg = (r) => (r.image && /^\/media\//.test(r.image) ? `/api/apparel-catalog${r.image}` : null)
const what = (r) => (r.kind === 'catalog' ? 'Product Catalog' : [r.color, r.view].filter(Boolean).join(' · ') || 'Photo')
const fileOf = (r) => `${String(r.styleCode || 'catalog').toLowerCase()}-${r.kind === 'catalog' ? 'product-catalog' : [r.color, r.view].filter(Boolean).join('-').toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'photo'}.jpg`
const ICON = {
  all: ic(<><path d="m22 2-7 20-4-9-9-4z" /></>, 20),
  photo: ic(<><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-5-5L5 21" /></>, 20),
  sheet: ic(<><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6M16 13H8M16 17H8" /></>, 20),
  people: ic(<><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></>, 20),
}

function Thumb({ r, big = false }) {
  const [src, setSrc] = useState(sentImg(r) || siteImg(r))
  useEffect(() => { setSrc(sentImg(r) || siteImg(r)) }, [r.messageId])   // eslint-disable-line react-hooks/exhaustive-deps
  const box = big ? 'w-full aspect-[3/2]' : r.kind === 'catalog' ? 'h-10 w-[60px]' : 'h-12 w-12'
  if (!src) return <span className={`grid ${box} place-items-center rounded-lg bg-slate-100 text-slate-400`}>{r.kind === 'catalog' ? ICON.sheet : ICON.photo}</span>
  return <img src={src} alt="" loading="lazy" onError={() => setSrc((s) => (s !== siteImg(r) ? siteImg(r) : null))}
    className={`${box} shrink-0 rounded-lg border border-slate-200 bg-white object-contain`} />
}

export default function OvCatalog({ customer, conversationId, range, dateBar = null }) {
  const nav = useNavigate()
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [q, setQ] = useState('')
  const [fKind, setFKind] = useState('')
  const [sel, setSel] = useState(null)
  const [bump, setBump] = useState(0)
  const { from, to } = rangeDates(range)

  useEffect(() => {
    let on = true
    setLoading(true); setError('')
    ;(async () => {
      await flushCatalogSends().catch(() => {})
      const qs = new URLSearchParams()
      if (from) qs.set('from', localDay(from))
      if (to) qs.set('to', localDay(to, true))
      if (conversationId) qs.set('customer', conversationId)
      let list = (await api.get(`/api/apparel-catalog/catalog-sends?${qs}`)).rows || []
      // Chuni hui chat: us ke apne messages se milao — koi bheja hua catalog record ke baghair na rahe.
      if (conversationId) {
        const msgs = await api.get(`/api/conversations/${encodeURIComponent(conversationId)}/messages?after=0`).catch(() => [])
        const have = new Set(list.map((r) => r.messageId))
        const missing = (Array.isArray(msgs) ? msgs : []).filter((m) => m?.dir === 'out' && CATALOG_MSG.test(String(m.id || '')) && !have.has(m.id))
        if (missing.length) {
          const fromT = from ? Date.parse(localDay(from)) : -Infinity
          const toT = to ? Date.parse(localDay(to, true)) : Infinity
          const healed = missing.map((m) => ({
            ...recordFromMessage(m, conversationId, customer?.name),
            artworkNo: m.attachments?.[0]?.name || null, caption: m.text || null, sentBy: m.agent || null,
            sentAt: new Date(Number(m.ts) || Date.now()).toISOString(), healed: true,
          }))
          // Record ban jaye (pichhe se, intezar nahi) — agli baar site khud dikhayegi.
          healed.forEach((h) => recordCatalogSend({ messageId: h.messageId, conversationId, ts: Date.parse(h.sentAt), kind: h.kind,
            styleCode: h.styleCode, title: h.title, color: h.color, customerName: h.customerName }))
          list = [...list, ...healed.filter((h) => { const t = Date.parse(h.sentAt); return t >= fromT && t < toT })]
            .sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt))
        }
      }
      if (on) setRows(list)
    })().catch((e) => { if (on) setError(e?.message || 'Could not load catalog sends') })
      .finally(() => { if (on) setLoading(false) })
    return () => { on = false }
  }, [from, to, conversationId, bump])   // eslint-disable-line react-hooks/exhaustive-deps

  const shown = useMemo(() => rows.filter((r) => {
    if (fKind && r.kind !== fKind) return false
    const hay = `${r.customerName || ''} ${r.styleCode || ''} ${r.title || ''} ${r.color || ''} ${r.view || ''} ${r.sentBy || ''}`.toLowerCase()
    return !q || hay.includes(q.toLowerCase())
  }), [rows, q, fKind])
  useEffect(() => { if (sel && !shown.some((r) => r.messageId === sel)) setSel(null) }, [shown, sel])
  const cur = shown.find((r) => r.messageId === sel) || null
  const n = { all: rows.length, photo: rows.filter((r) => r.kind === 'photo').length, sheet: rows.filter((r) => r.kind === 'catalog').length, people: new Set(rows.map((r) => r.conversationId)).size }
  const openChat = (r) => nav(`/dashboard?conv=${encodeURIComponent(r.conversationId)}`)
  const openCatalog = (r) => nav(`/apparel-catalog?${new URLSearchParams({ ...(r.slug ? { style: r.slug } : {}), ...(r.color ? { color: r.color } : {}), chat: r.conversationId })}`)
  const download = (r) => {
    const a = document.createElement('a')
    a.href = r.artworkNo ? `/api/artwork-file?name=${encodeURIComponent(r.artworkNo)}&download=1&t=${encodeURIComponent(getToken() || '')}` : siteImg(r)
    a.download = fileOf(r)
    document.body.appendChild(a); a.click(); a.remove()
  }

  const head = 'px-3 py-3 text-left text-[12.5px] font-semibold leading-tight text-slate-700'
  const cell = 'px-3 py-2.5 align-middle text-[13px] text-slate-700'
  const btn = 'whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12.5px] font-semibold text-slate-700 hover:border-brand-300 hover:text-brand-700'
  return (
    <div className="flex min-h-0 flex-1 gap-4 max-xl:flex-col">
      <section className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-end gap-2">
          {dateBar}
          <SearchBox value={q} onChange={setQ} placeholder="Search customer, style, colour or agent" label="Search catalog sends" />
          <label className="text-[12px] font-semibold text-slate-600">What was sent
            <select value={fKind} onChange={(e) => setFKind(e.target.value)} className="mt-1 block w-40 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13.5px] text-slate-800">
              <option value="">All</option><option value="photo">Colour photos</option><option value="catalog">Product catalogs</option>
            </select>
          </label>
          <button type="button" onClick={() => setBump((b) => b + 1)} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-[13px] font-semibold text-slate-700 hover:bg-slate-50">Refresh</button>
        </div>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard label="Sent" value={n.all} tone="bg-sky-50 text-sky-600" icon={ICON.all} hint="Everything sent from the Catalog for these dates" />
          <StatCard label="Colour Photos" value={n.photo} tone="bg-emerald-50 text-emerald-600" icon={ICON.photo} hint="Style photos (a colour, front / back) sent to a chat" />
          <StatCard label="Product Catalogs" value={n.sheet} tone="bg-violet-50 text-violet-600" icon={ICON.sheet} hint="Product catalog sheets sent to a chat" />
          <StatCard label="Customers" value={n.people} tone="bg-orange-50 text-orange-500" icon={ICON.people} hint="Different customers who got something from the Catalog" />
        </div>

        <div className="min-h-[240px] flex-1 overflow-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
          <table className="w-full min-w-[900px] border-collapse">
            <thead className="sticky top-0 z-10 bg-slate-50"><tr>
              {['Sent', 'Customer Name', 'Style', 'What', 'Sent By', 'Sent On', 'Time Ago', ''].map((h) => <th key={h} className={head}>{h}</th>)}
            </tr></thead>
            <tbody>
              {loading && <tr><td colSpan={8} className="p-8 text-center text-sm text-slate-400">Loading…</td></tr>}
              {!loading && error && <tr><td colSpan={8} className="p-8 text-center text-sm text-rose-600">{error}</td></tr>}
              {!loading && !error && !shown.length && <tr><td colSpan={8} className="p-8 text-center text-sm text-slate-400">{rows.length ? 'Nothing matches these filters.' : 'Nothing was sent from the Catalog for these dates.'}</td></tr>}
              {!loading && !error && shown.map((r) => (
                <tr key={r.messageId} onClick={() => setSel(r.messageId)} aria-selected={sel === r.messageId} data-testid="ov-catalog-row"
                  className={`group cursor-pointer border-t border-slate-100 ${rowBg(sel === r.messageId)}`}>
                  <td className={cell}><Thumb r={r} /></td>
                  <td className={cell}><div className="flex items-center gap-2"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-600 text-[11px] font-bold text-white">{initials(r.customerName || '?')}</span><span className="whitespace-nowrap font-semibold text-slate-900">{r.customerName || r.conversationId}</span></div></td>
                  <td className={cell}><div className="font-semibold text-slate-900">{r.styleCode || '—'}</div><div className="max-w-[220px] truncate text-[12px] text-slate-500" title={r.title || ''}>{r.title || ''}</div></td>
                  <td className={cell}><span className={`inline-flex whitespace-nowrap rounded-full px-2.5 py-1 text-[12px] font-semibold ${r.kind === 'catalog' ? 'bg-violet-50 text-violet-700' : 'bg-emerald-50 text-emerald-700'}`}>{what(r)}</span></td>
                  <td className={cell}>{r.sentBy || '—'}</td>
                  <td className={cell}>{when2(r.sentAt)}</td>
                  <td className={cell}><span className="whitespace-nowrap">{ago(r.sentAt)}</span></td>
                  <td className={`${cell} text-right`}><button type="button" className={btn} onClick={(e) => { e.stopPropagation(); openChat(r) }}>Open chat</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {cur && (
        <SidePanel label="Catalog send details" title={`${cur.styleCode || ''} · ${what(cur)}`} onClose={() => setSel(null)}
          footer={<div className="flex flex-wrap gap-2">
            <button type="button" className={btn} onClick={() => openChat(cur)}>Open chat</button>
            <button type="button" className={btn} onClick={() => download(cur)}>Download</button>
            {cur.slug && <button type="button" className={btn} onClick={() => openCatalog(cur)}>Open in Catalog</button>}
          </div>}>
          <Thumb r={cur} big />
          <dl className="grid grid-cols-[110px_1fr] gap-x-2 gap-y-1.5 rounded-xl border border-slate-200 bg-white p-3 text-[13px]">
            <dt className="text-slate-500">Customer</dt><dd className="font-semibold text-slate-900">{cur.customerName || cur.conversationId}</dd>
            <dt className="text-slate-500">Sent</dt><dd>{cur.kind === 'catalog' ? 'Product catalog' : 'Colour photo'}</dd>
            <dt className="text-slate-500">Style</dt><dd>{cur.styleCode} {cur.title ? `— ${cur.title}` : ''}</dd>
            {cur.color && <><dt className="text-slate-500">Colour</dt><dd>{cur.color}</dd></>}
            {cur.view && <><dt className="text-slate-500">View</dt><dd>{cur.view}</dd></>}
            <dt className="text-slate-500">Sent by</dt><dd>{cur.sentBy || '—'}</dd>
            <dt className="text-slate-500">Sent on</dt><dd>{when(cur.sentAt)}</dd>
            {cur.caption && <><dt className="text-slate-500">Message</dt><dd className="text-slate-600">{cur.caption}</dd></>}
          </dl>
          {cur.slug && <a href={`${SITE}/product/${cur.slug}${cur.color ? `?color=${encodeURIComponent(cur.color)}` : ''}`} target="_blank" rel="noreferrer" className="text-[12.5px] font-semibold text-brand-700 hover:underline">View this style on the catalog site ↗</a>}
        </SidePanel>
      )}
    </div>
  )
}
