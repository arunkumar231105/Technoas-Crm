// Pre-Order → Links (owner ka mockup, 20 Nov 2026). Do hisse:
//
// 1. Baayein: Payment QR, Business Links, DTF Guidance, Customer Documents. Ye koi
//    naya data nahi — wahi "quick actions" jo AI Supervisor ke Responses tab ke
//    Communication / Payment Methods / Document panels bhejte hain:
//      GET /api/quick-actions  (Settings me editable — label + msg [+ key])
//      GET /api/quick-assets   (Zelle / Cash App / PayPal QR ki tasveer, key → dataURL)
//    Har mockup row label se config ke item par baithti hai. Jo item config me nahi
//    (DTF Guidance poora — iska koi config hai hi nahi) wo halke rang me, disabled,
//    "Not available yet". Tick + "Send to Chat": text items ek message me
//    (onSendText), QR jis ki tasveer upload hai wo tasveer ke taur par
//    (/api/meta/send-file — wahi rasta jo SendPanel ka onSendImage leta hai).
//
// 2. Dayein: "Payment Link" — asal PrintshopPaymentLinkTab (AdvancePaymentLink) hi,
//    bas mockup jaisa frame aur wrapper classes se rang-roop. 26 Nov 2026: patti par "Sent" / "Not sent"
//    (chat ke paighamon me taaza link ka URL mila ya nahi; paid ho to "Paid"), aur andar "Payment Link"
//    khana + Copy Link + Send to Chat hamesha jab koi link ho (AdvancePaymentLink alwaysShowLink).
//    focusPaySeq: LeadPanel ka "Payment Link" button (Dashboard onLeadTab) yahan laata hai — panel khol kar focus.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../lib/api.js'
import { printshop } from '../../lib/printshop.js'
import { copyText } from '../../lib/clipboard.js'
import { useToast } from '../ToastContext.jsx'
import PrintshopPaymentLinkTab from '../printshop/PrintshopPaymentLinkTab.jsx'
import { usePrintshopLead } from '../printshop/PrintshopFlow.jsx'

const OFF = 'Not available yet'
const ico = (d, w = 16) => <svg aria-hidden="true" width={w} height={w} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{d}</svg>
const IcGrid = ico(<><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><path d="M14 14h3v3h-3zM20 14v.01M14 20h.01M17 20h4v-3" /></>, 20)
const IcLink = (w = 20) => ico(<><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" /><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" /></>, w)
const IcCap = ico(<><path d="M22 10L12 5 2 10l10 5 10-5z" /><path d="M6 12v5c3 2 9 2 12 0v-5" /></>, 20)
const IcDoc = (w = 18) => ico(<><path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z" /><path d="M14 3v5h5" /><path d="M9 13h6M9 17h6" /></>, w)
const IcEye = ico(<><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>, 15)
const IcCopy = ico(<><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" /></>, 15)
const IcOpen = ico(<><path d="M14 4h6v6" /><path d="M20 4l-9 9" /><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></>, 15)
const IcSend = ico(<><path d="M22 2L11 13" /><path d="M22 2l-7 20-4-9-9-4 20-7z" /></>, 16)
const IcPlus = ico(<><path d="M12 5v14" /><path d="M5 12h14" /></>, 14)
const IcPlay = ico(<><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M10 9l5 3-5 3z" /></>, 18)
const IcX = ico(<><path d="M18 6L6 18" /><path d="M6 6l12 12" /></>, 18)
const IcGlobe = ico(<><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>, 18)
const IcMail = ico(<><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 7l9 6 9-6" /></>, 18)
const IcPin = ico(<><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z" /><circle cx="12" cy="10" r="2.5" /></>, 18)

// Chhote rangeen nishan (brand logo nahi — sirf pehchan ke liye).
const Badge = ({ bg, children }) => <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-md text-[13px] font-black text-white ${bg}`}>{children}</span>
const Tinted = ({ cls, children }) => <span className={`grid h-6 w-6 shrink-0 place-items-center ${cls}`}>{children}</span>

// Mockup ki har row → config me kaun sa item (label/key se). `group` = quick-actions ka hissa.
const PAY_ROWS = [
  { id: 'zelle', label: 'Zelle QR Code', key: 'zelle', match: /zelle/i, icon: <Badge bg="bg-violet-600">Z</Badge> },
  { id: 'cashapp', label: 'Cash App QR Code', key: 'cashapp', match: /cash\s*app/i, icon: <Badge bg="bg-emerald-500">$</Badge> },
  { id: 'paypal', label: 'PayPal QR Code', key: 'paypal', match: /paypal(?!.*invoice)/i, icon: <Badge bg="bg-blue-900">P</Badge> },
  { id: 'ppinv', label: 'PayPal Invoice (Card Payment)', match: /paypal.*invoice|invoice.*card/i, open: true, icon: <Badge bg="bg-blue-900">P</Badge> },
]
const BIZ_ROWS = [
  { id: 'web', label: 'Website', match: /website/i, icon: <Tinted cls="text-sky-600">{IcGlobe}</Tinted> },
  { id: 'email', label: 'Email', match: /e-?mail/i, icon: <Tinted cls="text-sky-600">{IcMail}</Tinted> },
  { id: 'pin', label: 'Pinterest', match: /pinterest/i, icon: <Badge bg="bg-red-600 rounded-full">P</Badge> },
  { id: 'wa', label: 'WhatsApp Catalog', match: /whatsapp|catalog/i, icon: <Badge bg="bg-green-500 rounded-full">W</Badge> },
  { id: 'maps', label: 'Google Maps', match: /map|location/i, icon: <Tinted cls="text-rose-500">{IcPin}</Tinted> },
  { id: 'broch', label: 'Brochure PDF', match: /brochure/i, icon: <Badge bg="bg-red-600 text-[8px]">PDF</Badge> },
]
// DTF Guidance ka koi config CRM me nahi (quick-actions sirf communication/payment/document rakhta hai).
const DTF_ROWS = [
  { id: 'hpv', label: 'Heat Press Video', icon: <Tinted cls="text-slate-700">{IcPlay}</Tinted> },
  { id: 'hiv', label: 'Home Iron Video', icon: <Tinted cls="text-slate-700">{IcPlay}</Tinted> },
  { id: 'hpi', label: 'Heat Pressing Instructions', icon: <Tinted cls="text-slate-700">{IcDoc()}</Tinted> },
]
const DOC_ROWS = [
  { id: 'quote', label: 'Quote', match: /quote/i, icon: <Tinted cls="text-slate-700">{IcDoc()}</Tinted> },
  { id: 'invoice', label: 'Invoice', match: /invoice/i, icon: <Tinted cls="text-slate-700">{IcDoc()}</Tinted> },
]

const urlIn = (s) => (String(s || '').match(/https?:\/\/\S+/) || [])[0] || ''
// focusPaySeq ek hi dafa chale — tab dobara khulne (remount) par phir se focus na ho.
let handledPaySeq = 0

// Mockup rows ko config items se jodo; jo config item kisi row par na baithe wo
// apne label ke saath aakhir me (Settings me agent ne kuch naya joda ho to gum na ho).
function bind(rows, items, prefix) {
  const pool = Array.isArray(items) ? items.map((it, i) => ({ ...it, _i: i })) : null
  const used = new Set()
  const out = rows.map((r) => {
    if (!pool) return { ...r, uid: `${prefix}:${r.id}`, item: null }
    const it = pool.find((x) => !used.has(x._i) && ((r.key && x.key === r.key) || (r.match && r.match.test(x.label || ''))))
    if (it) used.add(it._i)
    return { ...r, uid: `${prefix}:${r.id}`, item: it || null }
  })
  if (pool) {
    pool.filter((x) => !used.has(x._i) && x.msg).forEach((x) => out.push({
      id: `extra${x._i}`, uid: `${prefix}:extra${x._i}`, label: x.label, item: x, extra: true,
      icon: <Tinted cls="text-slate-500">{IcLink(18)}</Tinted>,
    }))
  }
  return out
}

const btn = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-brand-200 bg-white px-2.5 py-1 text-[12px] font-semibold text-brand-700 hover:bg-brand-50 disabled:cursor-not-allowed disabled:border-slate-200 disabled:text-slate-300 disabled:hover:bg-white'
const box = 'h-4 w-4 shrink-0 rounded accent-brand-600 disabled:cursor-not-allowed disabled:opacity-40'

function Card({ icon, title, action, note, children, className = '' }) {
  return (
    <section className={`overflow-hidden rounded-xl border border-slate-200 bg-white ${className}`}>
      <header className="flex items-center gap-2 border-b border-slate-200 bg-brand-50/70 px-3 py-2">
        <span className="text-slate-700">{icon}</span>
        <h3 className="min-w-0 flex-1 break-words text-[14px] font-bold leading-tight text-slate-800">{title}</h3>
        {action}
      </header>
      {note && <p className="px-3 pt-2 text-[11px] font-medium text-amber-700">{note}</p>}
      <div className="px-3 py-1.5">{children}</div>
    </section>
  )
}

export default function XvLinks({ conv, lead, onSendText, onSendImage, focusPaySeq = 0 }) {
  const toast = useToast() || (() => {})
  const cid = conv?.id
  // `lead` = LeadPanel ka usePrintshopLead(cid). Na mile to apna (null id par hook kuch nahi karta).
  const ownLead = usePrintshopLead(lead ? null : cid)
  const psLead = lead || ownLead

  // ── quick-actions + QR images (wahi jo Responses tab ke panels padhte hain) ──
  const [qa, setQa] = useState(undefined)        // undefined = loading, null = failed
  const [assets, setAssets] = useState({})
  useEffect(() => {
    let alive = true
    api.get('/api/quick-actions').then((r) => alive && setQa(r || null)).catch(() => alive && setQa(null))
    api.get('/api/quick-assets').then((r) => alive && setAssets(r || {})).catch(() => {})
    return () => { alive = false }
  }, [])

  const groups = useMemo(() => ({
    pay: bind(PAY_ROWS, qa?.payment, 'pay'),
    biz: bind(BIZ_ROWS, qa?.communication, 'biz'),
    dtf: DTF_ROWS.map((r) => ({ ...r, uid: `dtf:${r.id}`, item: null })),
    doc: bind(DOC_ROWS, qa?.document, 'doc'),
  }), [qa])
  const all = useMemo(() => [...groups.pay, ...groups.biz, ...groups.dtf, ...groups.doc], [groups])
  const imgOf = (r) => (r.item?.key && assets[r.item.key]) || ''
  const usable = (r) => Boolean(r.item && (r.item.msg || imgOf(r)))

  const [sel, setSel] = useState(() => new Set())
  const toggle = (uid) => setSel((s) => { const n = new Set(s); n.has(uid) ? n.delete(uid) : n.add(uid); return n })
  const chosen = all.filter((r) => sel.has(r.uid) && usable(r))

  const [preview, setPreview] = useState(null)   // rows[]
  const [busy, setBusy] = useState(false)

  async function copy(r) {
    const text = urlIn(r.item?.msg) || r.item?.msg || ''
    try { await copyText(text); toast('Copied', 'success') } catch { toast('Could not copy', 'error') }
  }

  async function sendImage(dataUrl, name, caption) {
    if (onSendImage) return onSendImage(dataUrl, name, caption)
    const fileType = (String(dataUrl).match(/^data:([^;]+);/) || [])[1] || 'image/png'
    const clientTs = Date.now()
    return api.post('/api/meta/send-file', { conversationId: cid, fileName: name, fileType, dataBase64: dataUrl, text: caption || '', clientTs, clientId: `links-${clientTs}-${Math.random().toString(36).slice(2, 7)}` })
  }

  // Sirf Preview ke andar se chalta hai — agent ne jo dekha wahi jata hai (preview ki rows).
  // Har row kamyabi se jaate hi selection (aur preview) se nikal jati hai, taake
  // aadha fail ho kar dobara "Send" dabane par pehle wali dobara na jaye.
  async function send() {
    const rows = (preview || []).filter(usable)
    if (!rows.length || busy) return
    setBusy(true)
    const done = (list) => {
      const ids = new Set(list.map((r) => r.uid))
      setSel((s) => { const n = new Set(s); ids.forEach((id) => n.delete(id)); return n })
      setPreview((p) => (p ? p.filter((r) => !ids.has(r.uid)) : p))
    }
    let n = 0
    try {
      const texts = []
      for (const r of rows) {
        const img = imgOf(r)
        if (img) { await sendImage(img, `${r.item.key}.png`, r.item.msg); done([r]); n++ }
        else if (r.item.msg) texts.push(r)
      }
      if (texts.length) { await onSendText?.(texts.map((r) => r.item.msg).join('\n')); done(texts); n += texts.length }
      toast(`${n} sent to chat`, 'success')
      setPreview(null)
    } catch (e) {
      toast(`${n ? `${n} sent; ` : ''}${e?.message || 'Could not send'} — the rest are still selected`, 'error')
    } finally { setBusy(false) }
  }

  // Header ka "Generate Payment Link" — dayein panel par le jao aur raqam ka khana chuno.
  const payRef = useRef(null)
  const [payOpen, setPayOpen] = useState(true)
  const goToPayLink = () => {
    setPayOpen(true)
    requestAnimationFrame(() => focusPay())
  }
  const focusPay = () => {
    const el = payRef.current
    if (!el) return
    el.scrollIntoView({ behavior: 'smooth', block: 'start' })
    const first = el.querySelector('input[inputmode="decimal"], input:not([readonly])')
    first?.focus()
  }

  // Panel ki status patti: is customer ka sab se taaza advance link (Printshop se).
  // Andar wala component apni list khud poll karta hai; hum sirf panel me click ke
  // baad ek dafa taza karte hain — alag polling nahi.
  const custId = psLead?.customer?.id
  const [latest, setLatest] = useState(null)
  const custRef = useRef(custId)
  custRef.current = custId
  const refreshLatest = useCallback(async () => {
    if (!custId) { setLatest(null); return }
    const asked = custId
    try {
      const rows = await printshop.paymentLinks.listAdvance(custId)
      if (custRef.current !== asked) return   // beech me chat badal gayi
      const top = [...(rows || [])].sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))[0]
      setLatest(top || null)
    } catch { /* patti waisi hi rahe */ }
  }, [custId])
  useEffect(() => { refreshLatest() }, [refreshLatest])
  const later = useRef(null)
  const onPanelClick = () => { clearTimeout(later.current); later.current = setTimeout(refreshLatest, 2500) }
  useEffect(() => () => clearTimeout(later.current), [])

  // "Sent" = is chat ke bheje gaye paighamon me taaza link ka URL hai (sirf jo paigham load hain), ya
  // abhi yahin se bheja. Printshop me "sent" ka koi khana nahi, is liye yahi pehchan.
  const [sentHere, setSentHere] = useState('')
  useEffect(() => { setSentHere('') }, [cid])
  const latestUrl = latest?.url || ''
  const sentInChat = Boolean(latestUrl) && (sentHere === latestUrl
    || (conv?.messages || []).some((m) => m.dir === 'out' && String(m.text || '').includes(latestUrl)))
  const badge = !latest ? null
    : latest.status === 'paid' ? ['Paid', 'bg-emerald-100 text-emerald-700', 'Paid in Printshop']
    : latest.status && latest.status !== 'active' ? [String(latest.status).replace(/^./, (c) => c.toUpperCase()), 'bg-slate-200/70 text-slate-500', `Printshop: ${latest.status}`]
    : sentInChat ? ['Sent', 'bg-sky-100 text-sky-700', 'The link is in this chat']
    : ['Not sent', 'bg-slate-200/70 text-slate-500', 'This link is not in the chat yet (only loaded messages are checked)']
  const onLinkSent = (url) => { setSentHere(url || ''); onPanelClick() }

  // LeadPanel (Order Summary → Payment Link) se aaye to panel kholo aur raqam par focus.
  useEffect(() => {
    if (!focusPaySeq || focusPaySeq === handledPaySeq) return
    handledPaySeq = focusPaySeq
    goToPayLink()
  }, [focusPaySeq])   // eslint-disable-line react-hooks/exhaustive-deps

  // Do kalam sirf jab baayan hissa waqai chaura ho — khidki ki chaurai viewport se
  // alag hoti hai, is liye media query nahi, asal naap (ResizeObserver).
  const leftRef = useRef(null)
  const [leftW, setLeftW] = useState(1000)
  const twoCol = leftW >= 680        // dono cards ke rows (Preview + Copy) poore aa saken
  const longCta = twoCol ? leftW >= 900 : leftW >= 520   // warna header button ka chhota label
  const tight = leftW < 560          // chhote labels, footer ek line me
  useEffect(() => {
    const el = leftRef.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(([e]) => setLeftW(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const loadNote = qa === undefined ? 'Loading links…' : qa === null ? 'Links could not be loaded' : ''

  function renderRow(r, kind) {
    const ok = usable(r)
    const img = imgOf(r)
    const url = urlIn(r.item?.msg)
    const tip = ok ? (r.item.msg || r.label) : OFF
    const showOpen = r.open
    return (
      <div key={r.uid} className={`flex items-center gap-2.5 py-1.5 ${ok ? '' : 'opacity-60'}`} title={tip}>
        <input type="checkbox" className={box} disabled={!ok} checked={ok && sel.has(r.uid)} onChange={() => toggle(r.uid)}
               aria-label={r.label} title={ok ? `Select ${r.label}` : OFF} />
        {r.icon}
        <span className="min-w-[96px] flex-1">
          <span className="block break-words text-[13px] font-medium leading-tight text-slate-800">{r.label}</span>
          {kind === 'pay' && r.key && ok && !img && <span className="block text-[10px] text-amber-600">No QR image yet · sends text</span>}
        </span>
        {kind !== 'list' && (
          <span className="flex shrink-0 gap-1.5">
            {showOpen
              ? <button className={btn} disabled={!url} title={url ? url : OFF} onClick={() => window.open(url, '_blank', 'noopener')}>{IcOpen}Open</button>
              : <button className={btn} disabled={!ok} title={ok ? 'Preview' : OFF} onClick={() => setPreview([r])}>{IcEye}Preview</button>}
            <button className={btn} disabled={!ok} title={ok ? 'Copy' : OFF} onClick={() => copy(r)}>{IcCopy}Copy</button>
          </span>
        )}
      </div>
    )
  }

  // AdvancePaymentLink ko mockup jaisa dikhane ke liye sirf wrapper ke descendant
  // selectors — us component ki file waisi ki waisi.
  const skin = [
    '[&_div:has(>h4)]:hidden',
    '[&_.ps-embed-shell>div]:max-w-none',
    '[&_.ps-embed-shell>div>div]:border-0',
    '[&_.ps-embed-shell>div>div>div:nth-child(2)]:p-0 [&_.ps-embed-shell>div>div>div:nth-child(2)>*+*]:mt-3.5',
    '[&_span.block.uppercase]:normal-case [&_span.block.uppercase]:tracking-normal [&_span.block.uppercase]:text-[13px] [&_span.block.uppercase]:font-bold [&_span.block.uppercase]:text-slate-800 [&_span.block.uppercase]:mb-1.5',
    '[&_input]:rounded-lg [&_input]:px-3 [&_input]:py-2 [&_input]:text-[14px] [&_select]:rounded-lg [&_select]:px-3 [&_select]:py-2 [&_select]:text-[14px]',
    '[&_.grid-cols-2]:gap-x-3 [&_.grid-cols-2]:gap-y-3',
    '[&_.bg-slate-50.rounded-md]:bg-brand-50 [&_.bg-slate-50.rounded-md]:px-3.5 [&_.bg-slate-50.rounded-md]:py-3 [&_.bg-slate-50.rounded-md]:rounded-lg',
    '[&_.bg-slate-50.rounded-md>span:first-child]:text-[14px] [&_.bg-slate-50.rounded-md>span:first-child]:font-bold [&_.bg-slate-50.rounded-md>span:first-child]:text-slate-800',
    '[&_.bg-slate-50.rounded-md>span:last-child]:text-[18px]',
    '[&_button.bg-emerald-600]:bg-brand-600 [&_button.bg-emerald-600:hover]:bg-brand-700 [&_button.bg-emerald-600]:rounded-lg [&_button.bg-emerald-600]:py-3 [&_button.bg-emerald-600]:text-[15px]',
    '[&_.rounded-md.border-emerald-300]:bg-white [&_.rounded-md.border-emerald-300]:p-0 [&_.rounded-md.border-emerald-300]:border-0',
    '[&_.rounded-md.border-emerald-300_button]:rounded-lg [&_.rounded-md.border-emerald-300_button]:py-2.5 [&_.rounded-md.border-emerald-300_button]:text-[13px]',
    '[&_.rounded-md.border-emerald-300_button:first-child]:border-brand-500 [&_.rounded-md.border-emerald-300_button:first-child]:text-brand-700 [&_.rounded-md.border-emerald-300_button:first-child:hover]:bg-brand-50',
    '[&_.rounded-md.border-emerald-300_.text-emerald-700]:text-slate-800 [&_.rounded-md.border-emerald-300_.text-emerald-700]:normal-case [&_.rounded-md.border-emerald-300_.text-emerald-700]:text-[13px] [&_.rounded-md.border-emerald-300_.text-emerald-700]:tracking-normal',
    '[&_.rounded-md.border-emerald-300_input]:border-slate-200 [&_.rounded-md.border-emerald-300_input]:rounded-lg [&_.rounded-md.border-emerald-300_input]:px-3 [&_.rounded-md.border-emerald-300_input]:py-2 [&_.rounded-md.border-emerald-300_input]:text-[14px]',
    '[&_.border-t.border-slate-200]:mt-3',
    // Dark theme: upar ke arbitrary rang (slate-800 matn, brand-50/white patti) `html.dark`
    // ke remap tak nahi pohanchte — labels aur Total ka $ dark par ghaib ho jate the.
    'dark:[&_span.block.uppercase]:text-[color:var(--d-text-2)]',
    'dark:[&_input]:border-[color:var(--d-line)] dark:[&_select]:border-[color:var(--d-line)]',
    'dark:[&_.bg-slate-50.rounded-md]:bg-[color:var(--d-surface-3)] dark:[&_.bg-slate-50.rounded-md>span:first-child]:text-[color:var(--d-text)] dark:[&_.bg-slate-50.rounded-md>span:last-child]:text-[color:var(--d-text)]',
    'dark:[&_.rounded-md.border-emerald-300]:bg-transparent dark:[&_.rounded-md.border-emerald-300_.text-emerald-700]:text-[color:var(--d-text)]',
    'dark:[&_.rounded-md.border-emerald-300_input]:border-[color:var(--d-line)] dark:[&_.rounded-md.border-emerald-300_button:first-child]:text-[color:var(--d-text)] dark:[&_.rounded-md.border-emerald-300_button:first-child:hover]:bg-[color:var(--d-surface-3)]',
  ].join(' ')

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto bg-slate-50/60 p-3 lg:flex-row lg:overflow-hidden">
      {/* ── Baayan hissa ── */}
      <div ref={leftRef} className="flex min-w-0 flex-1 flex-col lg:min-h-0">
        <div className="min-h-0 flex-1 space-y-3 lg:overflow-y-auto lg:pr-1">
          <div className={`grid gap-3 ${twoCol ? 'grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]' : 'grid-cols-1'}`}>
            <Card icon={IcGrid} title="Payment Links & QR Codes" note={loadNote}
                  action={<button onClick={goToPayLink} className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-brand-600 px-2.5 py-1.5 text-[12px] font-semibold text-white hover:bg-brand-700">{IcPlus}{longCta ? 'Generate Payment Link' : 'Generate Link'}</button>}>
              {groups.pay.map((r) => renderRow(r, 'pay'))}
            </Card>
            <Card icon={IcLink(20)} title="Business Links" note={loadNote}>
              {groups.biz.map((r) => renderRow(r, 'list'))}
            </Card>
          </div>
          <div className={`grid gap-3 ${twoCol ? 'grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]' : 'grid-cols-1'}`}>
            <Card icon={IcCap} title="DTF Guidance" note="Links not configured yet">
              {groups.dtf.map((r) => renderRow(r, 'dtf'))}
            </Card>
            <Card icon={IcDoc(20)} title="Customer Documents" note={loadNote} className="h-fit">
              {groups.doc.map((r) => renderRow(r, 'list'))}
            </Card>
          </div>
        </div>

        {/* Neeche ki patti */}
        <div className={`mt-3 flex shrink-0 flex-nowrap items-center rounded-xl border border-slate-200 bg-white py-2.5 ${tight ? 'gap-1.5 px-3' : 'gap-2 px-4'}`}>
          <span className={`min-w-0 flex-1 truncate font-bold text-slate-800 ${tight ? 'text-[14px]' : 'text-[16px]'}`}>{chosen.length} selected</span>
          <button className={`${btn} shrink-0 whitespace-nowrap py-2 ${tight ? 'px-2.5 text-[12px]' : 'px-3.5 text-[13px]'}`} disabled={!chosen.length} onClick={() => setPreview(chosen)}>
            {IcEye}{tight ? 'Preview' : 'Preview selection'}
          </button>
          {/* Seedha nahi bhejta — pehle Preview khulta hai, bhejna sirf wahin se. */}
          <button disabled={!chosen.length || busy} onClick={() => setPreview(chosen)} title="Review, then send"
                  className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-brand-600 py-2 font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50 ${tight ? 'px-3 text-[12px]' : 'px-4 text-[13px]'}`}>
            {IcSend}{busy ? 'Sending…' : 'Send to Chat'}
          </button>
        </div>
      </div>

      {/* ── Dayan hissa: asal Payment Link ── */}
      {/* × se sirf chhupta hai (unmount nahi) — andar ka banaya hua link aur form
          waisa hi rehta hai; "Generate Link" dobara khol deta hai. */}
      <aside ref={payRef} onClickCapture={onPanelClick} aria-hidden={!payOpen || undefined}
             className={`${payOpen ? 'flex' : 'hidden'} w-full shrink-0 flex-col rounded-xl border border-slate-200 bg-white lg:min-h-0 lg:w-[340px] xl:w-[370px]`}>
        <div className="flex items-center gap-2.5 px-4 pb-2 pt-4">
          <span className="text-slate-800">{IcLink(24)}</span>
          <h3 className="flex-1 text-[19px] font-bold text-slate-900">Payment Link</h3>
          <button type="button" onClick={() => setPayOpen(false)} aria-label="Close payment link panel" title="Close"
                  className="grid h-8 w-8 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700">{IcX}</button>
        </div>
        <div className="mx-4 mb-3 rounded-lg bg-emerald-50 px-3 py-2.5" data-testid="paylink-status">
          {latest ? (
            <>
              <div className="flex items-center gap-2">
                <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-emerald-500 text-white">{ico(<path d="M5 12l4 4 10-10" />, 14)}</span>
                <span className="min-w-0 flex-1 truncate text-[13px] font-bold text-slate-800">
                  {latest.status === 'paid' ? 'Payment received' : 'Payment link generated'}
                </span>
                <span title={badge[2]} data-testid="paylink-badge"
                      className={`shrink-0 rounded-md px-2 py-0.5 text-[11px] font-semibold ${badge[1]}`}>
                  {badge[0]}
                </span>
              </div>
            </>
          ) : (
            <span className="text-[12px] font-medium text-slate-500">No payment link yet for this customer</span>
          )}
        </div>
        <div className={`min-h-0 flex-1 px-4 pb-4 lg:overflow-y-auto ${skin}`}>
          <PrintshopPaymentLinkTab conversationId={cid} lead={psLead} notify={toast} active={payOpen}
            latestLink={latest} alwaysShowLink onLinkSent={onLinkSent} />
        </div>
      </aside>

      {/* Preview */}
      {preview && (
        <div className="fixed inset-0 z-[120] grid place-items-center bg-slate-900/40 p-4" onClick={() => setPreview(null)}>
          <div className="max-h-[80vh] w-full max-w-md overflow-y-auto rounded-xl bg-white shadow-pop" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center border-b border-slate-200 px-4 py-3">
              <h4 className="flex-1 text-[15px] font-bold text-slate-800">Preview{preview.length > 1 ? ` (${preview.length})` : ''}</h4>
              <button onClick={() => setPreview(null)} className="text-slate-400 hover:text-slate-700" aria-label="Close">{IcX}</button>
            </div>
            <div className="space-y-3 p-4">
              {preview.map((r) => (
                <div key={r.uid} className="rounded-lg border border-slate-200 p-3">
                  <div className="mb-1 text-[11px] font-bold uppercase tracking-wide text-slate-500">{r.label}</div>
                  {imgOf(r) && <img src={imgOf(r)} alt={r.label} className="mb-2 max-h-56 rounded-md border border-slate-200 object-contain" />}
                  <div className="whitespace-pre-wrap break-words text-[13px] text-slate-800">{r.item?.msg}</div>
                </div>
              ))}
            </div>
            {preview.length > 0 && (
              <div className="flex justify-end border-t border-slate-200 px-4 py-3">
                <button disabled={busy} onClick={send} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-[13px] font-semibold text-white hover:bg-brand-700 disabled:opacity-50">{IcSend}{busy ? 'Sending…' : 'Send to Chat'}</button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
