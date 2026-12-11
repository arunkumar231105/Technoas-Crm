// Follow Up (owner ka mockup 20 Nov 2026; asal kaam 2 Dec 2026) — Pre-Order aur Post-Order dono me.
// Agent waqt chunta hai, server ka worker us waqt message khud bhejta hai (wahi raasta jo chat
// ka Send: IG/WhatsApp → Chatwoot, Messenger → setting). Templates = Instant Replies.
// Meta ki 24-ghante wali pabandi: customer ka aakhri message 24h se purana ho to Meta rok deta
// hai — form isi liye pehle se peeli patti dikhata hai, aur fail hone par wajah table me.
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../lib/api.js'
import { useToast } from '../ToastContext.jsx'

const ico = (d, w = 16) => <svg aria-hidden="true" width={w} height={w} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{d}</svg>
const IcPlus = ico(<><path d="M12 5v14" /><path d="M5 12h14" /></>, 15)
const IcInfo = ico(<><circle cx="12" cy="12" r="9" /><path d="M12 8h.01M11 12h1v5h1" /></>, 18)
const IcClock = ico(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>, 26)

const inp = 'w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[13px] text-slate-700 outline-none focus:border-brand-400'
const lbl = 'mb-1.5 block text-[13px] font-bold text-slate-800'

// Customers zyadatar US me — pehle Pacific, phir baqi US zones; aakhir me team ka apna waqt.
const ZONES = [
  ['America/Los_Angeles', 'Pacific Time'],
  ['America/Denver', 'Mountain Time'],
  ['America/Chicago', 'Central Time'],
  ['America/New_York', 'Eastern Time'],
  ['Asia/Karachi', 'Pakistan Time'],
]
const zoneName = (z) => (ZONES.find((x) => x[0] === z) || [z, z])[1]

// Kisi zone ki "deewar ghadi" (date + time) → asal UTC ms. Do baar offset nikalte hain
// taake DST ki tabdeeli wale din bhi sahi aaye.
function zoneOffset(ts, tz) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(ts))
  const g = (k) => Number(p.find((x) => x.type === k)?.value)
  return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour') % 24, g('minute'), g('second')) - Math.floor(ts / 1000) * 1000
}
function zonedToUtc(date, time, tz) {
  const [y, mo, d] = String(date).split('-').map(Number)
  const [h, mi] = String(time).split(':').map(Number)
  if (![y, mo, d, h, mi].every(Number.isFinite)) return NaN
  const wall = Date.UTC(y, mo - 1, d, h, mi)
  let ts = wall - zoneOffset(wall, tz)
  ts = wall - zoneOffset(ts, tz)
  return ts
}
// Abhi us zone me kya date/time hai — form ke default ke liye.
function nowIn(tz, addMin = 0) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(Date.now() + addMin * 60000))
  const g = (k) => p.find((x) => x.type === k)?.value
  return { date: `${g('year')}-${g('month')}-${g('day')}`, time: `${String(Number(g('hour')) % 24).padStart(2, '0')}:${g('minute')}` }
}
const fmtIn = (ts, tz) => new Date(ts).toLocaleString('en-US', { timeZone: tz || undefined, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
const fmtLocal = (ts) => new Date(ts).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

const STATUS = {
  scheduled: ['Scheduled', 'bg-sky-50 text-sky-700 ring-sky-200'],
  sending: ['Sending…', 'bg-amber-50 text-amber-700 ring-amber-200'],
  sent: ['Sent', 'bg-emerald-50 text-emerald-700 ring-emerald-200'],
  skipped: ['Skipped', 'bg-slate-100 text-slate-600 ring-slate-200'],
  cancelled: ['Cancelled', 'bg-slate-100 text-slate-500 ring-slate-200'],
  failed: ['Failed', 'bg-rose-50 text-rose-700 ring-rose-200'],
}
const REPEATS = [['once', 'Once'], ['daily', 'Daily'], ['weekly', 'Weekly']]
const COLS = ['Added At', 'Agent', 'Message', 'Scheduled For', 'Recipient', 'Status', 'Actions']

export default function XvFollowUp({ conv }) {
  const toast = useToast()
  const cid = conv?.id ? String(conv.id) : ''
  const channel = cid.startsWith('wa:') || /whatsapp/i.test(conv?.channel || '') ? 'WhatsApp'
    : cid.startsWith('ig:') || /insta/i.test(conv?.channel || '') ? 'Instagram' : 'Messenger'
  const canSend = /^(fb|ig|wa):/.test(cid) || conv?.source === 'meta'

  const [tz, setTz] = useState(ZONES[0][0])
  const start = nowIn(ZONES[0][0], 60)
  const [date, setDate] = useState(start.date)
  const [time, setTime] = useState(start.time)
  const [repeat, setRepeat] = useState('once')
  const [tpl, setTpl] = useState('')
  const [text, setText] = useState('')
  const [skip, setSkip] = useState(true)
  const [saving, setSaving] = useState(false)
  const [replies, setReplies] = useState([])
  const [data, setData] = useState({ items: [], window_ends: null })
  const [loading, setLoading] = useState(true)

  const load = () => {
    if (!cid) return
    api.get(`/api/conversations/${encodeURIComponent(cid)}/followups`)
      .then((r) => setData({ items: r.items || [], window_ends: r.window_ends || null }))
      .catch(() => {})
      .finally(() => setLoading(false))
  }
  useEffect(() => { setLoading(true); setData({ items: [], window_ends: null }); load() }, [cid]) // eslint-disable-line react-hooks/exhaustive-deps
  // Jab tak koi follow-up baqi hai, status khud taaza hota rahe.
  useEffect(() => {
    if (!data.items.some((f) => f.status === 'scheduled' || f.status === 'sending')) return
    const t = setInterval(load, 20000)
    return () => clearInterval(t)
  }, [data.items, cid]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api.get('/api/quick-replies').then((r) => setReplies(Array.isArray(r?.replies) ? r.replies : [])).catch(() => {}) }, [])

  const dueAt = useMemo(() => zonedToUtc(date, time, tz), [date, time, tz])
  const past = Number.isFinite(dueAt) && dueAt < Date.now() - 30000
  const outside = Number.isFinite(dueAt) && (!data.window_ends || dueAt > data.window_ends)

  const pickTemplate = (id) => {
    setTpl(id)
    const r = replies.find((x) => String(x.id) === String(id))
    if (r) setText(String(r.body || ''))
  }

  const schedule = async () => {
    if (!text.trim()) { toast('Write the message first', 'error'); return }
    if (!Number.isFinite(dueAt)) { toast('Pick a date and time', 'error'); return }
    if (past) { toast('That time has already passed', 'error'); return }
    setSaving(true)
    try {
      const tplLabel = replies.find((x) => String(x.id) === String(tpl))?.label || null
      await api.post(`/api/conversations/${encodeURIComponent(cid)}/followups`, { text: text.trim(), due_at: dueAt, tz, repeat, skip_if_reply: skip, template: tplLabel })
      toast(`Follow-up scheduled for ${fmtIn(dueAt, tz)} (${zoneName(tz)})`, 'success')
      setText(''); setTpl('')
      load()
    } catch (e) { toast(e.message || 'Could not schedule', 'error') }
    finally { setSaving(false) }
  }
  const cancel = async (f) => {
    if (!window.confirm('Cancel this follow-up? It will not be sent.')) return
    try { await api.post(`/api/followups/${encodeURIComponent(f.id)}/cancel`, {}); toast('Follow-up cancelled', 'success'); load() }
    catch (e) { toast(e.message || 'Could not cancel', 'error') }
  }

  if (!canSend) {
    return (
      <div className="h-full overflow-y-auto bg-slate-50/60 p-3 sm:p-4">
        <div role="status" className="flex items-start gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-3 text-[13px] text-slate-600">
          <span className="mt-px shrink-0">{IcInfo}</span>
          <span>Follow-ups can be scheduled only on Messenger, Instagram and WhatsApp chats.</span>
        </div>
      </div>
    )
  }

  return (
    <div className="h-full overflow-y-auto bg-slate-50/60 p-3 sm:p-4">
      {/* Schedule Follow Up */}
      <section className="rounded-xl border border-slate-200 bg-white">
        <header className="px-4 pt-3.5">
          <h3 className="text-[17px] font-bold text-slate-900">Schedule Follow Up</h3>
          <p className="mt-0.5 text-[12px] text-slate-500">The CRM sends this message to {conv?.name || 'the customer'} by itself at the time you pick.</p>
        </header>
        <div className="space-y-4 px-4 pb-4 pt-3">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            <div className="min-w-0">
              <label htmlFor="fu-channel" className={lbl}>Channel</label>
              <select id="fu-channel" disabled className={`${inp} cursor-not-allowed bg-slate-50 text-slate-500 disabled:opacity-100`} title="A follow-up goes on the same channel as this chat"><option>{channel}</option></select>
            </div>
            <div className="min-w-0">
              <label htmlFor="fu-date" className={lbl}>Date</label>
              <input id="fu-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inp} />
            </div>
            <div className="min-w-0">
              <label htmlFor="fu-time" className={lbl}>Time</label>
              <input id="fu-time" type="time" value={time} onChange={(e) => setTime(e.target.value)} className={inp} />
            </div>
            <div className="min-w-0">
              <label htmlFor="fu-tz" className={lbl}>Time Zone</label>
              <select id="fu-tz" value={tz} onChange={(e) => setTz(e.target.value)} className={inp}>
                {ZONES.map(([z, n]) => <option key={z} value={z}>{n}</option>)}
              </select>
            </div>
            <div className="min-w-0">
              <label htmlFor="fu-repeat" className={lbl}>Repeat</label>
              <select id="fu-repeat" value={repeat} onChange={(e) => setRepeat(e.target.value)} className={inp}>
                {REPEATS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}
              </select>
            </div>
          </div>

          {Number.isFinite(dueAt) && (
            <div className={`text-[12px] ${past ? 'font-semibold text-rose-600' : 'text-slate-500'}`}>
              {past ? 'That time has already passed — pick a later time.' : <>Sends <b className="text-slate-700">{fmtIn(dueAt, tz)}</b> {zoneName(tz)} · your time {fmtLocal(dueAt)}</>}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <label htmlFor="fu-tpl" className="w-[130px] shrink-0 text-[13px] font-bold text-slate-800">Message Template</label>
            <select id="fu-tpl" value={tpl} onChange={(e) => pickTemplate(e.target.value)} className={`${inp} min-w-[180px] max-w-[300px] flex-1`}>
              <option value="">Choose a template</option>
              {replies.map((r) => <option key={r.id} value={r.id}>{r.label || String(r.body || '').slice(0, 40)}</option>)}
            </select>
            <Link to="/settings?tab=replies" title="Add or edit templates in Settings → Instant Replies"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-[13px] font-semibold text-slate-600 hover:bg-slate-50">
              {IcPlus}Add Template
            </Link>
          </div>

          <div className="flex flex-wrap items-start gap-3">
            <label htmlFor="fu-msg" className="w-[130px] shrink-0 pt-2 text-[13px] font-bold text-slate-800">Message</label>
            <textarea id="fu-msg" rows={3} value={text} onChange={(e) => setText(e.target.value)} maxLength={2000}
              placeholder="Hi! I'm following up on your order…" className={`${inp} min-w-[200px] flex-1 resize-y`} />
          </div>

          {outside && !past && (
            <div role="status" className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800">
              <span className="mt-px shrink-0">{IcInfo}</span>
              <span>
                {data.window_ends
                  ? <>Meta only lets us message a customer within 24 hours of their last message. That window closes <b>{fmtLocal(data.window_ends)}</b> (your time). A follow-up after that will probably be blocked.</>
                  : <>This customer has not written to us yet, so Meta will probably block the message.</>}
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="flex cursor-pointer items-center gap-2 text-[13px] text-slate-600">
              <input type="checkbox" checked={skip} onChange={(e) => setSkip(e.target.checked)} className="h-4 w-4 accent-brand-600" />
              Skip if customer replies before send
            </label>
            <button type="button" onClick={schedule} disabled={saving || !text.trim() || past}
              className="rounded-lg bg-brand-600 px-5 py-2 text-[14px] font-bold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50">
              {saving ? 'Scheduling…' : 'Schedule Message'}
            </button>
          </div>
        </div>
      </section>

      {/* Scheduled Follow-Ups */}
      <h3 className="mb-2 mt-5 text-[17px] font-bold text-slate-900">Scheduled Follow-Ups</h3>
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full min-w-[760px] text-left text-[13px]">
          <thead className="bg-brand-50/70">
            <tr>{COLS.map((c) => <th key={c} scope="col" className="whitespace-nowrap px-4 py-2.5 font-bold text-slate-800">{c}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {data.items.length === 0 ? (
              <tr>
                <td colSpan={COLS.length} className="px-4 py-10 text-center">
                  <div className="mx-auto mb-2 grid h-11 w-11 place-items-center rounded-full bg-slate-100 text-slate-400">{IcClock}</div>
                  <div className="text-[14px] font-semibold text-slate-600">{loading ? 'Loading…' : 'No follow-ups yet'}</div>
                  {!loading && <div className="mt-0.5 text-[12px] text-slate-400">Schedule one above and it will show here.</div>}
                </td>
              </tr>
            ) : data.items.map((f) => {
              const [sl, sc] = STATUS[f.status] || [f.status, 'bg-slate-100 text-slate-600 ring-slate-200']
              return (
                <tr key={f.id} className="align-top">
                  <td className="whitespace-nowrap px-4 py-2.5 text-slate-600">{fmtLocal(f.created_at)}</td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-slate-700">{f.agent || '—'}</td>
                  <td className="max-w-[260px] px-4 py-2.5 text-slate-700">
                    {f.template && <div className="text-[11px] font-semibold text-brand-600">{f.template}</div>}
                    <div className="line-clamp-2" title={f.text}>{f.text}</div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-slate-700">
                    {fmtIn(f.due_at, f.tz)}
                    <div className="text-[11px] text-slate-400">{zoneName(f.tz)}{f.repeat && f.repeat !== 'once' ? ` · ${f.repeat}` : ''}</div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-slate-700">{f.customer || conv?.name || '—'}<div className="text-[11px] text-slate-400">{channel}</div></td>
                  <td className="px-4 py-2.5">
                    <span className={`inline-block whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-semibold ring-1 ${sc}`}>{sl}{f.sent_count > 1 ? ` ×${f.sent_count}` : ''}</span>
                    {(f.error || f.note) && <div className="mt-1 max-w-[220px] text-[11px] text-slate-500">{f.error || f.note}</div>}
                    {f.last_sent_at && f.status !== 'sent' ? <div className="mt-0.5 text-[11px] text-slate-400">last sent {fmtLocal(f.last_sent_at)}</div> : null}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5">
                    {f.status === 'scheduled'
                      ? <button type="button" onClick={() => cancel(f)} className="rounded-md border border-slate-200 px-2.5 py-1 text-[12px] font-semibold text-rose-600 hover:bg-rose-50">Cancel</button>
                      : <span className="text-slate-300">—</span>}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
