// Chat ka "Calls" tab — is customer ki har call: kis ne ki, kitni der, recording,
// transcript (Agent / Customer) aur AI summary. Data /api/calls se; call khatam
// hote hi phone.js 'crm-call-logged' bhejta hai aur list khud taaza hoti hai.
import { useCallback, useEffect, useState } from 'react'
import { api, getToken } from '../lib/api.js'
import { usePhone, openDialer } from '../lib/phone.js'

const STATUS = {
  answered: ['Answered', 'bg-emerald-50 text-emerald-700'],
  no_answer: ['No answer', 'bg-amber-50 text-amber-700'],
  missed: ['Missed', 'bg-rose-50 text-rose-700'],
  declined: ['Declined', 'bg-rose-50 text-rose-700'],
  cancelled: ['Cancelled', 'bg-slate-100 text-slate-600'],
  failed: ['Failed', 'bg-rose-50 text-rose-700'],
}
const dur = (s) => (s >= 60 ? `${Math.floor(s / 60)} min ${s % 60} sec` : `${s} sec`)
const when = (iso) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const ts = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

function Transcript({ segments, agent }) {
  return (
    <div className="mt-2 max-h-80 space-y-1.5 overflow-y-auto rounded-lg border border-slate-100 bg-slate-50 p-2.5">
      {segments.map((s, i) => {
        const me = s.speaker === 'agent'
        return (
          <div key={i} className={`flex ${me ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[85%] rounded-xl px-2.5 py-1.5 text-[12.5px] leading-snug ${me ? 'bg-brand-50 text-slate-800' : 'bg-white text-slate-800 ring-1 ring-slate-200'}`}>
              <div className="mb-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-400">
                {me ? (agent || 'Agent') : s.speaker === 'customer' ? 'Customer' : 'Call'} · {ts(s.start)}
              </div>
              {s.text}
            </div>
          </div>
        )
      })}
    </div>
  )
}

function CallCard({ c, onRetry }) {
  const [open, setOpen] = useState(false)
  const [label, cls] = STATUS[c.status] || STATUS.failed
  const r = c.recording
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-[15px]" aria-hidden="true">{c.direction === 'inbound' ? '📥' : '📞'}</span>
        <span className="text-sm font-semibold text-slate-800">{c.direction === 'inbound' ? 'Incoming call' : 'Outgoing call'}</span>
        <span className={`rounded-full px-2 py-0.5 text-[10.5px] font-bold ${cls}`}>{label}</span>
        {c.duration_sec > 0 && <span className="text-xs font-semibold text-slate-600">{dur(c.duration_sec)}</span>}
        <span className="ml-auto text-[11px] text-slate-400">{when(c.at)}</span>
      </div>
      <div className="mt-0.5 text-[11.5px] text-slate-500">{c.agent || 'Agent'} · {c.number}</div>

      {r?.status === 'processing' && (
        <div className="mt-2 flex items-center gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[12px] text-slate-500">
          <span className="h-3 w-3 animate-spin rounded-full border-2 border-slate-300 border-t-brand-500" /> Writing the transcript and summary…
        </div>
      )}
      {r?.status === 'failed' && (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11.5px] text-rose-700">
          <span className="min-w-0 truncate" title={r.error || ''}>Transcript failed{r.error ? `: ${r.error}` : ''}</span>
          {r.hasAudio && <button onClick={() => onRetry(c.call_id)} className="shrink-0 font-semibold underline">Try again</button>}
        </div>
      )}
      {r?.summary && (
        <div className="mt-2 rounded-lg border border-violet-100 bg-violet-50/60 px-2.5 py-2">
          <div className="mb-0.5 text-[10.5px] font-bold uppercase tracking-wide text-violet-600">✨ Summary</div>
          <p className="whitespace-pre-wrap text-[12.5px] leading-snug text-slate-800">{r.summary}</p>
        </div>
      )}
      {r?.hasAudio && (
        <audio controls preload="none" className="mt-2 h-9 w-full"
          src={`/api/calls/${encodeURIComponent(c.call_id)}/audio?t=${encodeURIComponent(getToken() || '')}`} />
      )}
      {r?.transcript?.length > 0 && (
        <>
          <button onClick={() => setOpen((v) => !v)} className="mt-2 text-[12px] font-semibold text-brand-600 hover:underline">
            {open ? 'Hide transcript' : `📝 Show transcript (${r.transcript.length} lines)`}
          </button>
          {open && <Transcript segments={r.transcript} agent={c.agent} />}
        </>
      )}
    </div>
  )
}

export default function CallsTab({ conv }) {
  const p = usePhone()
  const [calls, setCalls] = useState(null)
  const [err, setErr] = useState('')

  const load = useCallback(async () => {
    if (!conv?.id) return
    try { setCalls((await api.get(`/api/calls?conversation=${encodeURIComponent(conv.id)}`)).calls || []); setErr('') }
    catch (e) { setErr(e.message) }
  }, [conv?.id])

  useEffect(() => { setCalls(null); load() }, [load])
  useEffect(() => {
    const f = () => setTimeout(load, 800)
    window.addEventListener('crm-call-logged', f)
    return () => window.removeEventListener('crm-call-logged', f)
  }, [load])
  // Transcript ban raha ho to har 5 second dekho.
  const busy = calls?.some((c) => c.recording?.status === 'processing')
  useEffect(() => {
    if (!busy) return
    const t = setInterval(load, 5000)
    return () => clearInterval(t)
  }, [busy, load])

  const retry = async (callId) => {
    try { await api.post(`/api/calls/${encodeURIComponent(callId)}/retry`, {}); load() } catch (e) { setErr(e.message) }
  }

  const phone = conv?.phone && conv.phone !== '—' ? conv.phone : ''
  const talked = (calls || []).filter((c) => c.status === 'answered').reduce((a, c) => a + (c.duration_sec || 0), 0)

  return (
    <div className="nice-scroll min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-bold text-slate-800">Calls</h4>
          <p className="text-[11.5px] text-slate-500">
            {calls?.length ? `${calls.length} call${calls.length === 1 ? '' : 's'} · ${dur(talked)} talked` : 'Every call with this customer, with recording, transcript and summary.'}
          </p>
        </div>
        {p.enabled && (
          <button onClick={() => openDialer({ number: phone, name: conv?.name || '', conversationId: conv?.id })} disabled={Boolean(p.call)}
            className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">📞 Call</button>
        )}
      </div>
      {!p.enabled && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800">Calling is not set up yet — Telnyx keys are missing on the server.</div>
      )}
      {err && <div className="rounded-lg bg-rose-50 px-3 py-2 text-[12px] text-rose-700">{err}</div>}
      {calls === null ? <div className="py-8 text-center text-sm text-slate-400">Loading…</div>
        : calls.length === 0 ? <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 py-8 text-center text-[12.5px] text-slate-400">No calls with this customer yet.</div>
        : calls.map((c) => <CallCard key={c.id} c={c} onRetry={retry} />)}
    </div>
  )
}
