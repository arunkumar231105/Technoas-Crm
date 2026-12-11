import { useMemo } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import SidebarCrm from '../components/SidebarCrm.jsx'
import TopBarUser from '../components/TopBarUser.jsx'

// ============================================================
// Design Studio ka koi bhi page, CRM ke andar — /ds/<page>
//
// Vault alag hai: wo CRM ka apna page hai (pages/DesignStudioVault.jsx), kyunki
// uska poora kaam EK component me band tha, is liye use saaf saaf port kiya ja
// saka. Mockup engine waisa nahi — wo Design Studio ke App.jsx ke andar inline
// juda hua hai (5 components, ~3,400 line, aur taqreeban 40 state/handler jo
// wahin bikhre hain). Use nikaal kar yahan jorne ka matlab hota: ek haath se
// likha hua glue jo waqt ke saath Design Studio se juda ho jata — aur mockup ka
// hisab (layers, canvas export, scaling) wo jagah nahi jahan do naqlein rakhi
// jayein. Is liye yahan asal page hi dikhaya jata hai.
//
// Faida: wahan koi sudhar aaye to yahan khud-ba-khud. Nuqsan: ye CRM ka apna
// page nahi lagta — sirf CRM ka sidebar aur header apna hai.
//
// Design Studio apne embed mode me apna sidebar chhupa deta hai, aur sirf un
// domains ko frame karne deta hai jo uski .htaccess me likhe hain (lms 31 Oct
// 2026 ko jora gaya) — isi liye ye safha sirf lms.decoinkssuite.com par chalta
// hai; IP+port par browser frame banane se mana kar dega.
// ============================================================

const ORIGIN = 'https://designstudio.decoinkssuite.com'

// Jo pages yahan se khul sakte hain. Wahi list jo Printshop rakhta hai
// (DesignStudioEmbedPage.tsx) — naya page kholna ho to bas yahan naam jor do.
export const DS_PAGES = {
  mockupv2: 'Mockup Engine',
  printready: 'Print Ready',
  vault: 'Vault',
  gallery: 'Gallery',
  bgremover: 'Artwork Editor',
  gangsheet: 'Gang Sheet',
  gsoptimize: 'Gang Sheet Optimizer',
  qa: 'QA Analysis',
  contrast: 'Contrast Checker',
  garments: 'Garment Manager',
  batch: 'Batch Processor',
  apijobs: 'Design Jobs',
}

const FRAMEABLE = ['lms.decoinkssuite.com', 'localhost', '127.0.0.1']

export default function DesignStudioEmbed() {
  const { page = 'mockupv2' } = useParams()
  const navigate = useNavigate()
  const title = DS_PAGES[page]
  const host = typeof window === 'undefined' ? '' : window.location.hostname
  const canFrame = useMemo(() => FRAMEABLE.includes(host), [host])

  if (!title) {
    return (
      <div className="crm-shell h-screen overflow-hidden grid">
        <SidebarCrm active="" />
        <div className="p-6 text-sm text-slate-500">Unknown Design Studio page.</div>
      </div>
    )
  }

  return (
    <div className="crm-shell h-screen overflow-hidden grid">
      <SidebarCrm active={`ds-${page}`} />
      <div className="flex h-screen flex-col overflow-hidden">
        <header className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3 text-slate-700">
            {/* Yahan ka back icon-wala nahi, likha hua hai: safha bhar kar ek
                doosri app khuli hoti hai, to bahar nikalne ka raasta nazar aana
                chahiye — dhoondna na pare. */}
            <button type="button" onClick={() => navigate(-1)} title="Back"
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-50">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>
              Back
            </button>
            <span className="hidden h-9 w-9 place-items-center rounded-lg bg-brand-50 text-brand-600 sm:grid">🎨</span>
            <div className="min-w-0">
              <h1 className="truncate text-lg font-bold leading-tight">{title}</h1>
              <p className="hidden truncate text-[11px] text-slate-500 sm:block">
                Design Studio&rsquo;s own tool — the same files and the same settings on either side.
                {' '}Blank below? Sign in to Design Studio once in a new tab, then reload.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {/* embed=1 yahan bhi lagta hai: Design Studio ?page= ko sirf embed
                mode me parhta hai, warna hamesha Vault khol deta hai. */}
            <a href={`${ORIGIN}/?embed=1&page=${encodeURIComponent(page)}`} target="_blank" rel="noopener noreferrer"
              className="hidden items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 sm:inline-flex">
              Open in Design Studio ↗
            </a>
            <TopBarUser />
          </div>
        </header>

        {/* Frame poore safhe ko bharta hai — na kinara, na gol kone, na gird
            khali jagah. Card ki shakl me baithne se wo "safhe ke andar ek aur
            site" lagta tha; CRM ke baqi safhon ki tarah dikhna chahiye.
            Unchai flex se aati hai, vh ke hisab se nahi — header ka naap badle
            to frame khud saath chalta hai. */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-white">
          {canFrame ? (
            <iframe
              key={page}
              title={`Design Studio — ${title}`}
              src={`${ORIGIN}/?embed=1&page=${encodeURIComponent(page)}`}
              className="block min-h-0 w-full flex-1 border-0"
              allow="clipboard-read; clipboard-write; microphone"
            />
          ) : (
            <div className="mx-auto mt-10 max-w-xl rounded-xl border border-amber-200 bg-amber-50 p-5 text-sm text-amber-900">
              <p className="font-semibold">{title} only opens on lms.decoinkssuite.com</p>
              <p className="mt-2 text-[13px] leading-relaxed">
                Design Studio lets this tool be shown inside the CRM only on the CRM&rsquo;s own
                address. You are on <code className="rounded bg-amber-100 px-1">{host}</code>,
                so the browser would refuse to draw it.
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <a href={`https://lms.decoinkssuite.com/ds/${page}`}
                  className="inline-flex items-center rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700">
                  Open the CRM on lms.decoinkssuite.com
                </a>
                <a href={`${ORIGIN}/?embed=1&page=${encodeURIComponent(page)}`} target="_blank" rel="noopener noreferrer"
                  className="inline-flex items-center rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100">
                  Open it in a new tab
                </a>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
