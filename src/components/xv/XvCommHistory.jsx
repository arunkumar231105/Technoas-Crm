// Communication History (extended view → Pre-Order). Chat ko 12 fixed topics me
// tod kar agle agent ke liye handoff. Kholne par sirf GET (saved nateeja) — AI
// tabhi chalti hai jab agent Generate/Regenerate dabaye (POST). Edit → PUT.
import { Fragment, useEffect, useRef, useState } from 'react'
import { api } from '../../lib/api.js'

const ico = (d, w = 16) => <svg aria-hidden="true" width={w} height={w} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{d}</svg>
const IcPen = ico(<><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></>, 15)
const IcRegen = ico(<><path d="M3 12a9 9 0 1 0 3-6.7" /><path d="M3 4v5h5" /></>, 15)
const IcInfo = ico(<><circle cx="12" cy="12" r="9" /><path d="M12 8h.01M11 12h1v5h1" /></>, 18)
const IcPause = ico(<><circle cx="12" cy="12" r="9" /><path d="M10 9v6M14 9v6" /></>, 15)
const IcChev = ico(<path d="m6 9 6 6 6-6" />, 16)
const IcNote = ico(<><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4h6v3H9zM9 12h6M9 16h4" /></>, 18)
const IcSpark = ico(<><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6" /></>, 18)

function ChannelIcon({ channel, size = 18 }) {
  const c = String(channel || '').toLowerCase()
  if (c.includes('insta')) {
    return <svg aria-label="Instagram" width={size} height={size} viewBox="0 0 24 24"><defs><linearGradient id="xvch-ig" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stopColor="#f58529" /><stop offset=".5" stopColor="#dd2a7b" /><stop offset="1" stopColor="#8134af" /></linearGradient></defs><rect x="2" y="2" width="20" height="20" rx="6" fill="url(#xvch-ig)" /><circle cx="12" cy="12" r="4.2" fill="none" stroke="#fff" strokeWidth="2" /><circle cx="17.3" cy="6.7" r="1.2" fill="#fff" /></svg>
  }
  return <svg aria-label={channel || 'Facebook'} width={size} height={size} viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#1877F2" /><path d="M13.4 19.5v-6h2l.3-2.4h-2.3V9.6c0-.7.2-1.2 1.2-1.2h1.2V6.3a16 16 0 0 0-1.8-.1c-1.8 0-3 1.1-3 3.1v1.8H9v2.4h2v6z" fill="#fff" /></svg>
}

/** **bold** → <b>; baqi sab saada text. dangerouslySetInnerHTML nahi. */
export function renderBold(s) {
  const parts = String(s || '').split(/(\*\*[^*]+\*\*)/g)
  return parts.map((p, i) => (p.length > 4 && p.startsWith('**') && p.endsWith('**')
    ? <b key={i} className="font-semibold text-slate-900">{p.slice(2, -2)}</b>
    : <Fragment key={i}>{p}</Fragment>))
}

const CHIP_CLS = {
  planned: 'bg-amber-100 text-amber-800 border-amber-200',
  pending: 'bg-amber-100 text-amber-800 border-amber-200',
  'file unverified': 'bg-slate-100 text-slate-700 border-slate-300',
  confirmed: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  agreed: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  open: 'bg-sky-100 text-sky-800 border-sky-200',
  'not discussed': 'bg-slate-50 text-slate-500 border-slate-200',
}
const Chip = ({ text }) => text ? <span className={`inline-block whitespace-nowrap rounded-md border px-2 py-0.5 text-[12px] font-semibold ${CHIP_CLS[text.toLowerCase()] || 'bg-slate-100 text-slate-700 border-slate-200'}`}>{text}</span> : null
const STATUS_CLS = (s) => /paused|awaiting|quote|payment/i.test(s) ? 'bg-amber-100 text-amber-900 border-amber-300'
  : /confirmed/i.test(s) ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
  : /lost/i.test(s) ? 'bg-rose-100 text-rose-800 border-rose-300' : 'bg-sky-100 text-sky-900 border-sky-300'

const timeOnly = (label) => String(label || '').split(' ').pop()
const btn = 'inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[14px] font-semibold disabled:cursor-not-allowed disabled:opacity-60'
const btnOutline = `${btn} border border-blue-700 bg-white text-blue-800 hover:bg-blue-50`
const btnSolid = `${btn} bg-blue-800 text-white hover:bg-blue-900`

export default function XvCommHistory({ conv }) {
  const cid = conv?.id
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('') // 'generate' | 'save' | 'note'
  const [err, setErr] = useState('')
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(null)
  const [note, setNote] = useState('')
  const [noteSaved, setNoteSaved] = useState('')
  const [collapsed, setCollapsed] = useState({})
  const [tiersOpen, setTiersOpen] = useState(false)
  // Abhi khuli chat ki id. Har request apni id yaad rakhti hai; jawab aane tak
  // chat badal gayi ho to jawab phenk dete hain (chat A ka data chat B me na aaye).
  const cidRef = useRef(cid)
  cidRef.current = cid
  const isCurrent = (id) => cidRef.current === id

  useEffect(() => {
    // Chat badalte hi purani chat ki sab cheezein foran saaf.
    setData(null); setEditing(false); setDraft(null); setNote(''); setNoteSaved('')
    setCollapsed({}); setTiersOpen(false); setErr(''); setBusy('')
    if (!cid) { setLoading(false); return }
    const id = cid
    let off = false
    setLoading(true)
    api.get(`/api/xv/comm-history/${encodeURIComponent(id)}`)
      .then((r) => { if (off || !isCurrent(id)) return; setData(r?.result || null); setNote(r?.result?.internal_handoff || ''); setNoteSaved(r?.result?.internal_handoff || '') })
      .catch((e) => { if (!off && isCurrent(id)) setErr(e.message || 'Could not load') })
      .finally(() => { if (!off && isCurrent(id)) setLoading(false) })
    return () => { off = true }
  }, [cid])

  const hasTopics = !!data?.topics?.length

  async function generate() {
    if (hasTopics && data.edited_at && !window.confirm('This summary has agent edits. Regenerating will replace them with a fresh AI summary. Continue?')) return
    const id = cid
    setBusy('generate'); setErr('')
    try {
      const r = await api.post(`/api/xv/comm-history/${encodeURIComponent(id)}/generate`, {})
      if (!isCurrent(id)) return
      setData(r.result); setEditing(false); setCollapsed({})
      setNote(r.result?.internal_handoff || ''); setNoteSaved(r.result?.internal_handoff || '')
    } catch (e) { if (isCurrent(id)) setErr(e.message || 'Generation failed') } finally { if (isCurrent(id)) setBusy('') }
  }

  function startEdit() {
    setDraft({ handoff: data.handoff || '', topics: Object.fromEntries(data.topics.map((t) => [t.key, t.text_md || ''])) })
    setEditing(true)
  }

  async function saveEdit() {
    if (!draft) return
    const id = cid
    setBusy('save'); setErr('')
    try {
      const r = await api.put(`/api/xv/comm-history/${encodeURIComponent(id)}`, {
        handoff: draft.handoff,
        topics: Object.entries(draft.topics).map(([key, text_md]) => ({ key, text_md })),
      })
      if (!isCurrent(id)) return
      setData(r.result); setEditing(false)
    } catch (e) { if (isCurrent(id)) setErr(e.message || 'Save failed') } finally { if (isCurrent(id)) setBusy('') }
  }

  async function saveNote() {
    const id = cid
    setBusy('note'); setErr('')
    try {
      const r = await api.put(`/api/xv/comm-history/${encodeURIComponent(id)}`, { internal_handoff: note })
      if (!isCurrent(id)) return
      setData((d) => (d?.topics?.length ? r.result : d)); setNoteSaved(r.result?.internal_handoff || '')
    } catch (e) { if (isCurrent(id)) setErr(e.message || 'Save failed') } finally { if (isCurrent(id)) setBusy('') }
  }

  if (!cid) return <div className="p-6 text-[14px] text-slate-500">Open a chat to see its communication history.</div>

  const channel = data?.channel || conv?.channel || 'Facebook'
  const range = data?.range
  const rangeLabel = range ? (range.from_label?.split(' ').slice(0, 3).join(' ') === range.to_label?.split(' ').slice(0, 3).join(' ')
    ? `${range.from_label}–${timeOnly(range.to_label)}` : `${range.from_label} – ${range.to_label}`) : ''

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 bg-slate-50/60 p-3 text-slate-800 sm:p-4">
      <section className="flex min-h-0 flex-1 flex-col rounded-xl border border-slate-200 bg-white">
        {/* Header */}
        <header className="flex flex-wrap items-start justify-between gap-3 px-4 pb-2 pt-3.5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-[22px] font-bold text-slate-900">Communication History</h2>
              {data?.status ? <span className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[14px] font-semibold ${STATUS_CLS(data.status)}`}>{/paused/i.test(data.status) ? IcPause : null}{data.status}</span> : null}
            </div>
            {hasTopics ? (
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[14px] text-slate-600">
                <ChannelIcon channel={channel} />
                <span>{channel}</span>
                {rangeLabel ? <><span aria-hidden="true">•</span><span>{rangeLabel}</span></> : null}
                <span aria-hidden="true">•</span><span title={data.tz ? `Time zone: ${data.tz}` : undefined}>Timestamps as exported{data.tz ? ` (${data.tz})` : ''}</span>
              </div>
            ) : null}
          </div>
          <div className="ml-auto flex max-w-full flex-col items-end gap-2">
            {hasTopics ? (
              <div className="flex shrink-0 flex-nowrap justify-end gap-2">
                {editing ? (
                  <>
                    <button type="button" className={btnOutline} onClick={() => setEditing(false)} disabled={busy === 'save'}>Cancel</button>
                    <button type="button" className={btnSolid} onClick={saveEdit} disabled={busy === 'save'}>{busy === 'save' ? 'Saving…' : 'Save changes'}</button>
                  </>
                ) : (
                  <>
                    <button type="button" className={btnOutline} onClick={startEdit} disabled={!!busy}>{IcPen}Edit</button>
                    <button type="button" className={btnSolid} onClick={generate} disabled={!!busy} title="Re-read the chat with AI">{IcRegen}{busy === 'generate' ? 'Generating…' : 'Regenerate'}</button>
                  </>
                )}
              </div>
            ) : null}
            {data?.latest ? (
              <div className="max-w-full truncate rounded-md sm:max-w-[520px] border border-slate-200 bg-slate-50 px-2.5 py-1 text-[13px] text-slate-700" title={data.latest.text}>
                Latest customer message: {data.latest.ts_label} — {data.latest.text}
              </div>
            ) : null}
          </div>
        </header>

        {err ? <div role="alert" className="mx-4 mb-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[14px] text-rose-800">{err}</div> : null}

        {loading ? (
          <div className="px-4 py-10 text-center text-[14px] text-slate-500">Loading…</div>
        ) : !hasTopics ? (
          <div className="mx-4 mb-4 flex flex-col items-center gap-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-6 py-10 text-center">
            <span className="text-blue-700">{IcSpark}</span>
            <h3 className="text-[17px] font-bold text-slate-900">No communication history yet</h3>
            <p className="max-w-[520px] text-[14px] text-slate-600">Generate reads this chat's messages with AI and writes a topic-by-topic handoff — request, product, sizes, designs, pricing, shipping and the next action. It only uses what was said in the chat. It runs only when you press the button.</p>
            <button type="button" className={btnSolid} onClick={generate} disabled={!!busy}>{IcSpark}{busy === 'generate' ? 'Generating…' : 'Generate'}</button>
          </div>
        ) : (
          <>
            {/* Current handoff */}
            <div className="mx-4 mb-3 flex items-start gap-2.5 rounded-lg border border-blue-100 bg-blue-50 px-3.5 py-2.5 text-[14px] text-slate-800">
              <span className="mt-0.5 shrink-0 text-blue-800">{IcInfo}</span>
              {editing ? (
                <label className="flex-1"><span className="font-bold text-blue-900">Current Handoff:</span>
                  <textarea aria-label="Current handoff" rows={2} value={draft.handoff} onChange={(e) => setDraft((d) => ({ ...d, handoff: e.target.value }))} className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-[14px]" />
                </label>
              ) : (
                <p><b className="text-blue-900">Current Handoff:</b> {data.handoff || '—'}</p>
              )}
            </div>

            {/* Topics table */}
            <div className="xv-resize mx-4 mb-4 min-h-0 flex-1 overflow-auto rounded-lg border border-slate-200">
              <table className="w-full border-collapse text-[14px]">
                <thead className="sticky top-0 z-10">
                  <tr className="bg-blue-900 text-left text-white">
                    <th scope="col" className="w-[230px] px-4 py-2.5 font-semibold">Topic</th>
                    <th scope="col" className="px-4 py-2.5 font-semibold">Communication History</th>
                  </tr>
                </thead>
                <tbody>
                  {data.topics.map((t) => {
                    const isOpen = !collapsed[t.key]
                    return (
                      <tr key={t.key} className="border-t border-slate-200 align-top">
                        <th scope="row" className="bg-indigo-50/60 px-2 py-2.5 text-left">
                          <button type="button" aria-expanded={isOpen} onClick={() => setCollapsed((c) => ({ ...c, [t.key]: !c[t.key] }))} className="flex w-full items-start gap-2 rounded px-1 text-left text-[13px] font-bold uppercase tracking-wide text-slate-900 hover:text-blue-800">
                            <span className={`mt-0.5 shrink-0 transition-transform ${isOpen ? '' : '-rotate-90'}`}>{IcChev}</span>
                            <span>{t.title}</span>
                          </button>
                        </th>
                        <td className="px-4 py-2.5">
                          <div className="flex items-start gap-3">
                            <div className="min-w-0 flex-1 leading-relaxed text-slate-700">
                              {editing ? (
                                <textarea aria-label={`${t.title} text`} rows={2} value={draft.topics[t.key]} onChange={(e) => setDraft((d) => ({ ...d, topics: { ...d.topics, [t.key]: e.target.value } }))} className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-[14px]" />
                              ) : isOpen ? (
                                <>
                                  <p>{renderBold(t.text_md)}</p>
                                  {t.key === 'pricing_payment' && t.price_tiers_md ? (
                                    <div className="mt-1">
                                      <button type="button" aria-expanded={tiersOpen} onClick={() => setTiersOpen((v) => !v)} className="inline-flex items-center gap-1 text-[13px] font-semibold text-blue-700 hover:underline">
                                        <span className={`text-[10px] transition-transform ${tiersOpen ? 'rotate-90' : ''}`}>▶</span>View shared price tiers
                                      </button>
                                      {tiersOpen ? <div className="mt-1 whitespace-pre-line rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-[13px]">{renderBold(t.price_tiers_md)}</div> : null}
                                    </div>
                                  ) : null}
                                </>
                              ) : (
                                <p className="truncate text-slate-400">{String(t.text_md || '').replace(/\*\*/g, '')}</p>
                              )}
                            </div>
                            <div className="flex shrink-0 items-center gap-2 pt-0.5">
                              <Chip text={t.chip} />
                              <ChannelIcon channel={channel} />
                            </div>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <p className="-mt-2 mb-3 px-4 text-[12px] text-slate-500">
              AI summary{data.generated_at ? ` generated ${new Date(data.generated_at).toLocaleString()}` : ''}{data.generated_by ? ` by ${data.generated_by}` : ''}{data.message_count ? ` from ${data.message_count} messages` : ''}.
              {data.edited_at ? ` Edited by ${data.edited_by || 'an agent'} ${new Date(data.edited_at).toLocaleString()}.` : ''} Check facts against the chat before quoting.
            </p>
          </>
        )}
      </section>

      {/* Internal handoff */}
      <form className="flex shrink-0 items-center gap-3 rounded-xl border border-slate-200 bg-indigo-50/70 px-4 py-2.5" onSubmit={(e) => { e.preventDefault(); saveNote() }}>
        <span className="shrink-0 text-slate-600">{IcNote}</span>
        <label htmlFor="xvch-note" className="shrink-0 text-[14px] font-semibold text-slate-800 underline underline-offset-2">Internal handoff</label>
        <input id="xvch-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note for the next agent (never sent to the customer)" className="min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[14px]" />
        <button type="submit" className={`${btnSolid} px-6`} disabled={busy === 'note' || note === noteSaved}>{busy === 'note' ? 'Saving…' : 'Save'}</button>
      </form>
    </div>
  )
}
