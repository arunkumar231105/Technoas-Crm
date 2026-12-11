// Extended view ki dayein khidki (owner ke mockups, 19–20 Nov 2026): ek hi khidki, teen
// guchhe — Common / Pre-Order / Post-Order. Andar wahi purane hisse chalte hain jo AI
// Supervisor aur Lead Details me the (Inbox unhein `children` me deta hai); jo abhi bane
// hi nahi, wo yahan halke rang me "Not available yet" ke saath. Sirf extended view me.
// 20 Nov: owner ne "Common + naye rows" chuna — Pre-Order = Order Summary · Quotation ·
// Invoice · Cost Calculator · Links · Follow Up, Post-Order = Sales Order · Artwork Tasks ·
// Receipt · Order Trail · Follow Up; baaki purane tabs "More ▾" me (kuch gum nahi hota).
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { can } from '../lib/auth.js'
import { XvContext } from '../lib/xv.js'

// kind: ai = AI Supervisor ka tab · lead = Lead Details ka tab · mid = chat ke Files/Notes/History ·
// cost = Apparel (Quote) / DTF (Gang sheet) · tasks = Artwork Tasks · off = abhi nahi bana · more = "More ▾" me
export const XV = {
  common: [
    ['internal', 'Internal Chat', { ai: 'coach' }],
    ['overview', 'AI Summary', { ai: 'summary' }],
    ['insights', 'AI Insights & Review', { ai: 'intent', subs: [['intent', 'Insights'], ['actions', 'Actions'], ['responses', 'Responses']] }],
    ['instant', 'Instant Replies', { comp: 'instant' }],
    ['translate', 'Translation', { comp: 'translate' }],
    ['history', 'Chat History', { mid: 'history' }],
    ['files', 'Notes & Calls', { mid: true, subs: [['notes', 'Notes'], ['calls', 'Calls']] }],   // Files → Artwork Vault, 30 Nov 2026
    ['tasks', 'Tasks & Alerts', { off: ['Tasks for this customer', 'Alerts for this chat'] }],
  ],
  pre: [
    ['pvoverview', 'Overview', { lead: 'xvoverview' }],
    ['commhistory', 'Communication History', { comp: 'commhistory' }],
    ['orderhistory', 'Order Summary', { lead: 'orderhistory' }],
    ['quote', 'Quotation', { lead: 'quote' }],
    ['invoice', 'Invoice', { lead: 'invoice' }],
    ['cost', 'Cost Calculator', { cost: true, subs: [['apparel', 'Custom Printed Apparel'], ['dtf', 'DTF Transfers']] }],
    ['links', 'Links', { comp: 'links' }],
    ['followup', 'Follow Up', { comp: 'followup' }],
    ['lead', 'Lead', { lead: 'lead', more: true }],
    ['customer', 'Customer', { lead: 'customer', more: true }],
    ['mockups', 'Mockups', { lead: 'mockups', more: true }],
    ['designer', 'Designer Jobs', { ai: 'designer', more: true }],
    ['pending', 'Pending', { lead: 'pending', more: true }],
  ],
  post: [
    ['order', 'Sales Order', { lead: 'order' }],
    ['artworktasks', 'Artwork Tasks', { tasks: true }],
    ['receipt', 'Receipt', { lead: 'payment' }],
    ['trail', 'Order Trail', { comp: 'ordertrail' }],
    ['followup2', 'Follow Up', { comp: 'followup' }],
    ['shipment', 'Shipment', { lead: 'shipment', more: true }],
    ['shipping', 'Delivery', { lead: 'shipping', more: true }],
  ],
}
export const XV_GROUPS = [['common', 'Common'], ['pre', 'Pre-Order'], ['post', 'Post-Order']]
export const xvItem = (group, tab) => (XV[group] || XV.common).find(([id]) => id === tab) || (XV[group] || XV.common)[0]

const initials = (s) => String(s || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase()
const OFF = 'Not available yet'
const ico = (d, w = 16) => <svg aria-hidden="true" width={w} height={w} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{d}</svg>

export function XvOff({ title, items }) {
  return (
    <div className="h-full overflow-y-auto p-5">
      <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-5">
        <div className="text-sm font-bold text-slate-700">{title}</div>
        <p className="mt-0.5 text-[12px] text-slate-500">{OFF} — this part is not built yet.</p>
        <ul className="mt-3 space-y-1.5">
          {items.map((t) => (
            <li key={t} className="flex items-center gap-2 text-[12.5px] text-slate-400">
              <span className="rounded-full border border-slate-300 px-1.5 text-[9.5px] font-bold uppercase">Soon</span>{t}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

function More({ items, tab, onTab }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return undefined
    const off = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    const esc = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc) }
  }, [open])
  if (!items.length) return null
  const cur = items.find(([id]) => id === tab)
  return (
    <div ref={ref} className="relative shrink-0">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="menu"
        className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-[13px] font-semibold ${cur ? 'bg-brand-100 text-brand-700' : 'text-slate-600 hover:bg-white'}`}>
        {cur ? cur[1] : 'More'} {ico(<path d="m6 9 6 6 6-6" />, 13)}
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-30 mt-1 min-w-[170px] overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-xl">
          {items.map(([id, l]) => (
            <button key={id} type="button" role="menuitem" onClick={() => { onTab(id); setOpen(false) }}
              className={`block w-full px-3 py-1.5 text-left text-[13px] ${tab === id ? 'bg-brand-50 font-semibold text-brand-700' : 'text-slate-700 hover:bg-slate-50'}`}>{l}</button>
          ))}
        </div>
      )}
    </div>
  )
}

// normal = 21 Nov 2026: wahi khidki normal Inbox me bhi (desktop). Wahan "Exit" ki jagah
// "⤢ Expand" (extended view) aur "✕" (dayan panel band); tang khidki me naam/buttons chhote.
export default function ExtendedPanel({ conv, group, tab, sub, onGroup, onTab, onSub, onExit, onExpand, onClose, normal = false, aiAction, persist, internalUnread = 0, children }) {
  const item = xvItem(group, tab)
  const [, label, kind] = item
  const subs = kind.subs || null
  const list = XV[group] || XV.common
  const main = list.filter(([, , k]) => !k.more)
  const more = list.filter(([, , k]) => k.more)
  const navBtn = (to, t, tip, icon) => (
    <Link key={t} to={to} title={tip} aria-label={t}
      className={`inline-flex items-center gap-1.5 rounded-xl border border-brand-300 bg-white py-1.5 text-[12.5px] font-semibold text-brand-700 hover:bg-brand-50 ${normal ? 'px-2' : 'px-3'}`}>{icon}{t}</Link>
  )
  return (
    <section id="xv-panel" data-xv-mode={normal ? 'normal' : 'extended'} aria-label="Customer workspace" className="flex h-full min-w-0 flex-col overflow-hidden border-l border-slate-200 bg-slate-50/60">
      {/* Header: naam + Pre-Order/Post-Order (aur Common) + Output Vault / Catalog */}
      <div className={`flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white py-2.5 ${normal ? 'px-3' : 'px-4'}`}>
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand-100 text-[12px] font-bold text-brand-700">{initials(conv?.name)}</span>
        <div className={`min-w-0 ${normal ? 'max-w-[9rem]' : 'max-w-[14rem]'}`}>
          <div className="truncate text-[15px] font-bold leading-5 text-slate-900">{conv?.name || 'Customer'}</div>
          <div className="truncate text-[11px] text-slate-500">{conv?.channel || ''}</div>
        </div>
        <div role="tablist" aria-label="Section" className={`inline-flex rounded-xl border border-slate-200 bg-slate-100 p-0.5 ${normal ? 'ml-0' : 'ml-2'}`}>
          {XV_GROUPS.map(([g, l]) => (
            <button key={g} type="button" role="tab" aria-selected={group === g} onClick={() => onGroup(g)}
              className={`rounded-lg py-1.5 text-[13px] font-semibold ${normal ? 'px-2.5' : 'px-3.5'} ${group === g ? 'bg-brand-600 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}>{l}</button>
          ))}
        </div>
        {/* Owner 28 Nov 2026: Output Vault · Artwork Vault · Catalog — Common/Pre/Post ke thore faasle par; Exit = ← */}
        <div className={`flex flex-wrap items-center gap-1.5 ${normal ? 'ml-1' : 'ml-5'}`}>
          {navBtn(conv?.id ? `/output-vault?conv=${encodeURIComponent(conv.id)}` : '/output-vault', 'Output Vault', 'Open Output Vault for this customer',
            ico(<><path d="M21 8v13H3V8" /><path d="M1 3h22v5H1z" /><path d="M10 12h4" /></>, 14))}
          {conv?.id && navBtn(`/ds-vault?chat=${encodeURIComponent(conv.id)}`, 'Artwork Vault', "Open this customer's artwork in the Artwork Vault",
            ico(<><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" /></>, 14))}
          {can('page:products') && navBtn(conv?.id ? `/apparel-catalog?chat=${encodeURIComponent(conv.id)}` : '/apparel-catalog', 'Catalog', 'Open the Blanktex catalog — styles, colour photos, sizes, print area',
            ico(<><path d="m12 2 10 5-10 5L2 7z" /><path d="m2 12 10 5 10-5" /><path d="m2 17 10 5 10-5" /></>, 14))}
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          {normal ? (<>
            <button type="button" onClick={onExpand} title="Extended view — chat plus the full customer workspace" className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[12.5px] font-semibold text-slate-600 hover:bg-slate-100">
              {ico(<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />, 13)}Expand
            </button>
            <button type="button" onClick={onClose} title="Close the workspace" aria-label="Close the workspace" className="grid h-8 w-8 place-items-center rounded-lg text-slate-500 hover:bg-slate-100">
              {ico(<><path d="M18 6 6 18" /><path d="m6 6 12 12" /></>, 14)}
            </button>
          </>) : (
            <button type="button" onClick={onExit} title="Back to the normal layout (Esc)" aria-label="Back to the normal layout"
              className="grid h-9 w-9 place-items-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 hover:text-slate-900">
              {ico(<><path d="M19 12H5" /><path d="m12 19-7-7 7-7" /></>, 16)}
            </button>
          )}
        </div>
      </div>
      {/* Tabs: halki gol patti, chuna hua tab bhara hua (mockup) */}
      <div className={`border-b border-slate-200 bg-white py-2 ${normal ? 'px-3' : 'px-4'}`}>
        <nav aria-label={`${XV_GROUPS.find(([g]) => g === group)?.[1] || ''} tabs`} className="nice-scroll flex items-center gap-1 overflow-x-auto rounded-xl border border-slate-200 bg-slate-50 p-1">
          {main.map(([id, l, k]) => (
            <button key={id} type="button" onClick={() => onTab(id)} aria-current={tab === id ? 'page' : undefined}
              className={`shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 text-[13px] ${tab === id ? 'bg-brand-100 font-semibold text-brand-700 shadow-sm' : `font-medium hover:bg-white ${k.off ? 'text-slate-400' : 'text-slate-600'}`}`}>
              {l}{id === 'internal' && internalUnread > 0 && <span className="ml-1.5 rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-white">{internalUnread}</span>}{k.off && <span className="ml-1 rounded-full bg-slate-200 px-1 text-[9px] font-bold uppercase text-slate-500">Soon</span>}
            </button>
          ))}
          <More items={more} tab={tab} onTab={onTab} />
        </nav>
      </div>
      {(subs || aiAction) && (
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-white px-4 py-2">
          {subs && (
            <div className="inline-flex rounded-xl bg-slate-100 p-0.5">
              {subs.map(([id, l]) => (
                <button key={id} type="button" onClick={() => onSub(id)}
                  className={`rounded-lg px-3 py-1 text-[12.5px] font-semibold ${sub === id ? 'bg-brand-600 text-white shadow-sm' : 'text-slate-600 hover:text-slate-800'}`}>{l}</button>
              ))}
            </div>
          )}
          {aiAction && <div className="ml-auto">{aiAction}</div>}
        </div>
      )}
      {kind.soon && (
        <details className="border-b border-slate-100 bg-white px-4 py-1.5 text-[12px] text-slate-500">
          <summary className="cursor-pointer font-semibold">More links — {OFF.toLowerCase()}</summary>
          <ul className="mt-1 space-y-0.5 pb-1">{kind.soon.map((t) => <li key={t} className="text-slate-400">• {t}</li>)}</ul>
        </details>
      )}
      <div className="xv-body min-h-0 flex-1 overflow-hidden bg-white"><XvContext.Provider value={true}>{persist}{kind.off ? <XvOff title={label} items={kind.off} /> : children}</XvContext.Provider></div>
    </section>
  )
}
