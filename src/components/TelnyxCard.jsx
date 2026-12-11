// Integrations page ka "Telnyx — Phone calls" card. Keys server ke DB settings me
// jati hain (Meta/ManyChat ki tarah); save se pehle server Telnyx se check karta hai.
// Sirf admin (cap:manage_users) — baqi ko yeh card dikhta hi nahi.
import { useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { can } from '../lib/auth.js'
import { restartPhone } from '../lib/phone.js'
import { useToast } from './ToastContext.jsx'

const input = 'w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-mono outline-none focus:border-brand-500 focus:bg-white focus:ring-2 focus:ring-brand-500/20'

export default function TelnyxCard() {
  const toast = useToast()
  const allowed = can('cap:manage_users')
  const [st, setSt] = useState(null)
  const [edit, setEdit] = useState(false)
  const [apiKey, setApiKey] = useState('')
  const [conn, setConn] = useState('')
  const [caller, setCaller] = useState('')
  const [rec, setRec] = useState(false)
  const [busy, setBusy] = useState(false)
  const [warn, setWarn] = useState([])
  const [err, setErr] = useState('')

  const fill = (s) => { setConn(s.connectionId || ''); setCaller(s.callerId || ''); setRec(Boolean(s.recording)) }
  useEffect(() => {
    if (!allowed) return
    api.get('/api/integrations/telnyx').then((s) => { setSt(s); fill(s); setEdit(!s.connected) }).catch((e) => setErr(e.message))
  }, [allowed])
  if (!allowed) return null

  const save = async (e) => {
    e.preventDefault()
    setBusy(true); setErr(''); setWarn([])
    try {
      const s = await api.post('/api/integrations/telnyx', { apiKey: apiKey.trim(), connectionId: conn.trim(), callerId: caller.trim(), recording: rec })
      setSt(s); fill(s); setApiKey(''); setEdit(false); setWarn(s.warnings || [])
      restartPhone()
      toast('Telnyx connected — calling is on', 'success')
    } catch (e2) { setErr(e2.message) } finally { setBusy(false) }
  }
  const toggleRec = async () => {
    setBusy(true); setErr('')
    try {
      const s = await api.post('/api/integrations/telnyx', { connectionId: st.connectionId, callerId: st.callerId || '', recording: !st.recording })
      setSt(s); fill(s); restartPhone()
      toast(s.recording ? 'Call recording is on' : 'Call recording is off', 'success')
    } catch (e2) { setErr(e2.message) } finally { setBusy(false) }
  }
  const disconnect = async () => {
    if (!window.confirm('Disconnect Telnyx? Agents will not be able to call from the CRM until it is connected again.')) return
    setBusy(true)
    try { const s = await api.post('/api/integrations/telnyx/disconnect', {}); setSt(s); fill(s); setEdit(!s.connected); restartPhone() }
    catch (e2) { setErr(e2.message) } finally { setBusy(false) }
  }

  const on = st?.connected
  return (
    <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5">
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-emerald-600 text-white">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" /></svg>
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold">Telnyx — Phone calls</h2>
              {st == null ? null : on
                ? <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700">● Connected</span>
                : <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600">○ Not connected</span>}
            </div>
            <p className="mt-1 max-w-2xl text-sm text-slate-500">
              Agents call and answer customers inside the CRM — no Linphone needed. Every call is saved on the customer's chat, with recording, transcript and an AI summary when recording is on.
            </p>
          </div>
        </div>
        {on && !edit && (
          <div className="flex shrink-0 gap-2">
            <button onClick={() => setEdit(true)} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50">Edit</button>
            <button onClick={disconnect} disabled={busy} className="rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50">Disconnect</button>
          </div>
        )}
      </div>

      {err && <div className="mt-4 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</div>}
      {warn.map((w) => <div key={w} className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">⚠ {w}</div>)}

      {on && !edit && (
        <>
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-4">
            <div className="rounded-lg bg-slate-50 p-3"><div className="text-[11px] text-slate-500">Connection</div><div className="truncate text-sm font-semibold" title={st.connectionId}>{st.connectionName || st.connectionId}</div></div>
            <div className="rounded-lg bg-slate-50 p-3"><div className="text-[11px] text-slate-500">Caller ID</div><div className="font-mono text-sm">{st.callerId || '— (Telnyx default)'}</div></div>
            <div className="rounded-lg bg-slate-50 p-3"><div className="text-[11px] text-slate-500">API key</div><div className="font-mono text-sm">{st.keyMasked}</div></div>
            <div className="rounded-lg bg-slate-50 p-3"><div className="text-[11px] text-slate-500">Saved in</div><div className="text-sm font-semibold">{st.source === 'env' ? 'server .env' : 'CRM settings'}</div></div>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-3">
            <div>
              <div className="text-sm font-semibold text-slate-800">Record calls + transcript + AI summary</div>
              <div className="text-[12px] text-slate-500">
                {st.transcribe ? 'Transcripts use Groq Whisper (OpenAI as backup).' : '⚠ No Groq/OpenAI key on the server — recordings will save, transcripts will not.'}
                {' '}California law: agents must tell the customer the call is recorded.
              </div>
            </div>
            <button onClick={toggleRec} disabled={busy} role="switch" aria-checked={st.recording}
              className={`relative h-6 w-11 shrink-0 rounded-full transition ${st.recording ? 'bg-emerald-600' : 'bg-slate-300'} disabled:opacity-60`}>
              <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${st.recording ? 'left-[22px]' : 'left-0.5'}`} />
            </button>
          </div>
        </>
      )}

      {st && edit && (
        <form onSubmit={save} className="mt-4 space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">1 · API Key</label>
              <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off"
                placeholder={st.keyMasked ? `${st.keyMasked} (leave empty to keep)` : 'KEY0…  (Telnyx → Account → API Keys)'} className={input} />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">2 · Credential Connection ID</label>
              <input value={conn} onChange={(e) => setConn(e.target.value)} placeholder="Voice → SIP Connections → your WebRTC connection" className={input} />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">3 · Caller ID (your Telnyx number)</label>
              <input value={caller} onChange={(e) => setCaller(e.target.value)} placeholder="+19095550100" className={input} />
            </div>
            <label className="flex cursor-pointer items-center gap-2 self-end rounded-lg border border-slate-200 px-3 py-2 text-sm">
              <input type="checkbox" checked={rec} onChange={(e) => setRec(e.target.checked)} className="h-4 w-4 accent-brand-600" />
              <span>Record calls + transcript + AI summary</span>
            </label>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3 text-[12px] leading-relaxed text-slate-600">
            <div className="mb-1 font-semibold text-slate-700">Telnyx setup (one time)</div>
            1. Make a <b>new</b> Credential connection for the CRM — do not reuse the one Linphone uses, so current calls keep working.<br />
            2. Attach an <b>Outbound Voice Profile</b> to it, with the countries you call (US, Pakistan…).<br />
            3. Paste its ID here with your API key and number, then Save. The CRM checks them with Telnyx before saving.
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-60">
              {busy ? 'Checking with Telnyx…' : on ? 'Save changes' : 'Connect Telnyx'}
            </button>
            {on && <button type="button" onClick={() => { setEdit(false); fill(st); setErr('') }} className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50">Cancel</button>}
          </div>
        </form>
      )}
    </section>
  )
}
