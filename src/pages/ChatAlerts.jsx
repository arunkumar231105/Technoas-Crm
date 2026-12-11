// CRM Alerts page (owner, 16 Nov 2026): har wo customer jo hamare jawab ka 1 minute se zyada
// intezar kar raha hai. 1 minute par Critical, 5 par Breached. Supervisor (admin/manager) ko
// sab, agent ko sirf apni chats — wahi qaida jo PrintShop ke Alerts page par hai.
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import SidebarCrm from '../components/SidebarCrm.jsx'
import TopBarUser from '../components/TopBarUser.jsx'
import { useChatAlerts, useTick, waitedSec, alertState, fmtWait, BREACHED_SEC, CLOSE_REASONS, closeAlert, confirmClose } from '../lib/chatAlerts.js'

const STATE_CLS = {
  Critical: 'bg-amber-100 text-amber-800 ring-amber-200',
  Breached: 'bg-rose-100 text-rose-700 ring-rose-200',
}

function Card({ label, value, tone, on, onClick }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on}
      className={`rounded-xl border bg-white px-4 py-3 text-left transition ${on ? 'border-brand-500 ring-2 ring-brand-500/20' : 'border-slate-200 hover:border-slate-300'}`}>
      <div className={`text-2xl font-bold ${tone}`}>{value}</div>
      <div className="text-xs font-medium text-slate-500">{label}</div>
    </button>
  )
}

export default function ChatAlerts() {
  const navigate = useNavigate()
  const { rows, scope, loaded, error, reload } = useChatAlerts(15000)
  const now = useTick(1000)
  const [state, setState] = useState('all')
  const [agent, setAgent] = useState('')
  const [q, setQ] = useState('')

  const live = useMemo(() => rows.map((r) => { const s = waitedSec(r, now); return { ...r, sec: s, state: alertState(s) } }), [rows, now])
  const agents = useMemo(() => [...new Set(live.map((r) => r.agent_name || 'Not answered yet'))].sort(), [live])
  const counts = { all: live.length, Critical: live.filter((r) => r.state === 'Critical').length, Breached: live.filter((r) => r.state === 'Breached').length }
  const s = q.trim().toLowerCase()
  const list = live
    .filter((r) => state === 'all' || r.state === state)
    .filter((r) => !agent || (r.agent_name || 'Not answered yet') === agent)
    .filter((r) => !s || `${r.customer} ${r.last_text} ${r.agent_name || ''}`.toLowerCase().includes(s))
    .sort((a, b) => b.sec - a.sec)

  return (
    <div className="crm-shell flex h-screen overflow-hidden bg-slate-50">
      <SidebarCrm active="alerts" />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3">
          <div className="min-w-0">
            <div className="text-[15px] font-bold text-slate-800">Alerts</div>
            <div className="truncate text-[11px] text-slate-500">
              Customers waiting for a reply — Critical after 1 minute, Breached after 5 · {scope === 'all' ? 'all chats' : 'your chats'}
            </div>
          </div>
          <TopBarUser />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-5 max-lg:p-3">
          <div className="grid grid-cols-3 gap-3 max-sm:gap-2">
            <Card label="Waiting for a reply" value={counts.all} tone="text-slate-800" on={state === 'all'} onClick={() => setState('all')} />
            <Card label="Critical (1–5 min)" value={counts.Critical} tone="text-amber-600" on={state === 'Critical'} onClick={() => setState(state === 'Critical' ? 'all' : 'Critical')} />
            <Card label="Breached (5 min +)" value={counts.Breached} tone="text-rose-600" on={state === 'Breached'} onClick={() => setState(state === 'Breached' ? 'all' : 'Breached')} />
          </div>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search customer, message or agent…" aria-label="Search alerts"
              className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/20" />
            {scope === 'all' && (
              <select value={agent} onChange={(e) => setAgent(e.target.value)} aria-label="Agent"
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
                <option value="">All agents</option>
                {agents.map((a) => <option key={a} value={a}>{a}</option>)}
              </select>
            )}
            <button type="button" onClick={reload} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50">Refresh</button>
          </div>

          {error && <div className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</div>}

          <div className="mt-3 overflow-hidden rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-sm max-md:block">
              <thead className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500 max-md:hidden">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Customer</th>
                  <th className="px-4 py-2.5 font-semibold">Their message</th>
                  <th className="px-4 py-2.5 font-semibold">Waiting</th>
                  <th className="px-4 py-2.5 font-semibold">State</th>
                  <th className="px-4 py-2.5 font-semibold">Agent</th>
                  <th className="px-4 py-2.5 text-right font-semibold">Action</th>
                </tr>
              </thead>
              <tbody className="max-md:block">
                {!loaded && <tr><td colSpan={6} className="px-4 py-10 text-center text-slate-400">Loading…</td></tr>}
                {loaded && !list.length && (
                  <tr className="max-md:block"><td colSpan={6} className="px-4 py-12 text-center max-md:block">
                    <div className="text-3xl">✅</div>
                    <div className="mt-1 font-semibold text-slate-700">{live.length ? 'Nothing matches these filters.' : 'No customer is waiting — every chat has a reply.'}</div>
                  </td></tr>
                )}
                {list.map((r) => (
                  <tr key={r.conversation_id} className="border-t border-slate-100 align-top max-md:block max-md:px-3 max-md:py-3">
                    <td className="px-4 py-3 max-md:block max-md:p-0">
                      <div className="font-semibold text-slate-800">{r.customer}</div>
                      <div className="text-[11px] text-slate-400">{r.channel || 'Chat'}{r.unread ? ` · ${r.unread} unread` : ''}</div>
                    </td>
                    <td className="max-w-[340px] px-4 py-3 text-slate-600 max-md:block max-md:max-w-none max-md:p-0 max-md:pt-1">
                      <span className="line-clamp-2">{r.last_text || '—'}</span>
                    </td>
                    <td className={`whitespace-nowrap px-4 py-3 font-bold tabular-nums max-md:inline-block max-md:p-0 max-md:pt-2 ${r.sec >= BREACHED_SEC ? 'text-rose-600' : 'text-amber-600'}`}>⏱ {fmtWait(r.sec)}</td>
                    <td className="px-4 py-3 max-md:inline-block max-md:p-0 max-md:pl-2">
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${STATE_CLS[r.state]}`}>{r.state}</span>
                    </td>
                    <td className="px-4 py-3 text-slate-700 max-md:inline-block max-md:p-0 max-md:pl-2">
                      {r.agent_name || <span className="text-slate-400">Not answered yet</span>}
                    </td>
                    <td className="px-4 py-3 text-right max-md:block max-md:p-0 max-md:pt-2 max-md:text-left">
                      <button type="button" onClick={() => navigate(r.link)} className="rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700">Reply now →</button>
                      <div className="mt-1.5 flex flex-wrap justify-end gap-1 max-md:justify-start">
                        {CLOSE_REASONS.map((x) => (
                          <button key={x.id} type="button" title={x.tip}
                            onClick={() => { if (confirmClose(x.id, r.customer)) closeAlert(r.conversation_id, x.id).then(reload, reload) }}
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${x.id === 'unsubscribe' ? 'border-rose-200 text-rose-700 hover:bg-rose-50' : 'border-slate-200 text-slate-600 hover:bg-slate-50'}`}>
                            <span aria-hidden="true">{x.icon}</span> {x.label}
                          </button>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-[11px] text-slate-400">Chats from the last 24 hours. A chat leaves this list as soon as someone replies. Refreshes every 15 seconds.</p>
        </div>
      </div>
    </div>
  )
}
