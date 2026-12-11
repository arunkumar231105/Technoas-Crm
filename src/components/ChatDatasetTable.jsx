// "Whole chat" table (owner, 17 Nov 2026): AI ne jo chat map ki, wo yahan ek table me — har
// message ki ek row, har khana edit ho sake — aur "Save" par Training Bot Dataset (alag
// database) me jaye. Dobara kholo to wahi saved/edited copy aati hai; "Reload from AI" se AI ki
// taaza copy.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../lib/api.js'
import { useToast } from './ToastContext.jsx'

const INTENTS = ['payment_sent', 'payment_received', 'price_offered', 'price_requested', 'discount_request', 'request_proof', 'payment_detail', 'order_intent', 'question', 'acknowledge', 'thanks_closing', 'complaint', 'follow_up', 'other']
const PURCHASE = ['payment_intent', 'high_intent', 'medium_intent', 'low_intent', 'no_intent']
const SIGNALS = ['price_requested', 'price_quoted', 'discount_requested', 'discount_offered', 'discount_accepted', 'quote_sent', 'quote_accepted', 'order_intent', 'payment_sent', 'payment_received', 'refund_requested']
const STAGES = ['New', 'Negotiation', 'Payment Pending', 'Paid', 'In Production', 'Shipped', 'Completed', 'Lost']
const ACTIONS = ['Verify Payment (Await Confirmation)', 'Send Quote', 'Request Artwork', 'Request Payment Proof', 'Follow Up', 'Provide Pricing', 'Escalate to Human', 'No Action']
const PAY = ['Bank Transfer', 'Zelle', 'PayPal', 'Cash App', 'Card', 'Cash', 'Crypto', 'Other']
const ORDER_STATUS = ['inquiry', 'quoted', 'paid', 'in production', 'shipped', 'delivered', 'ended']
const nice = (s) => String(s || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
const fmt = (ts) => (ts ? new Date(ts).toLocaleString('en-US', { month: 'short', day: '2-digit', hour: 'numeric', minute: '2-digit' }) : '—')
const cellIn = 'w-full min-w-0 rounded border border-transparent bg-transparent px-1 py-0.5 text-[11px] hover:border-slate-200 focus:border-violet-400 focus:bg-white focus:outline-none'

function Pick({ value, onChange, opts, label }) {
  return (
    <select aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} className={cellIn}>
      <option value="">—</option>
      {opts.map((o) => <option key={o} value={o}>{nice(o)}</option>)}
      {value && !opts.includes(value) && <option value={value}>{nice(value)}</option>}
    </select>
  )
}

export default function ChatDatasetTable({ customer, onOpenMessage, onSaved }) {
  const toast = useToast()
  const [data, setData] = useState(null)
  const [rows, setRows] = useState([])
  const [orders, setOrders] = useState([])
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [onlyCustomer, setOnlyCustomer] = useState(false)

  const load = useCallback((from) => {
    setData(null)
    api.get(`/api/ai-mapping/chat-table?customer=${encodeURIComponent(customer)}${from === 'ai' ? '&from=ai' : ''}`)
      .then((d) => { setData(d); setRows(d.rows || []); setOrders((d.orders || []).map((o) => ({ ...o }))); setDirty(from === 'ai' && d.source !== 'none') })
      .catch((e) => { setData({ error: e.message }); toast(e.message, 'error') })
  }, [customer, toast])
  useEffect(() => { load() }, [load])
  // Bina save kiye page band na ho jaye.
  useEffect(() => {
    if (!dirty) return undefined
    const h = (e) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  }, [dirty])

  const edit = (id, patch) => { setRows((rs) => rs.map((r) => (r.message_id === id ? { ...r, ...patch, edited: true } : r))); setDirty(true) }
  const editOrder = (i, patch) => { setOrders((os) => os.map((o, k) => (k === i ? { ...o, ...patch } : o))); setDirty(true) }
  const addOrder = () => { setOrders((os) => [...os, { seq: (os.reduce((m, o) => Math.max(m, Number(o.seq) || 0), 0) || 0) + 1, title: '', status: 'inquiry' }]); setDirty(true) }
  const orderNos = useMemo(() => orders.map((o) => Number(o.seq)).filter(Boolean), [orders])
  const counts = useMemo(() => ({
    customer: rows.filter((r) => r.sender === 'customer').length,
    right: rows.filter((r) => r.sender === 'customer' && r.right_reply).length,
    withAi: rows.filter((r) => r.ai_reply).length,
    noReply: rows.filter((r) => r.agent_reply === '(no reply sent)').length,
    edited: rows.filter((r) => r.edited).length,
  }), [rows])

  const save = async (status) => {
    if (status === 'final' && !window.confirm('Save as FINAL? It goes into the Training Bot Dataset as reviewed data.')) return
    setBusy(true)
    try {
      const r = await api.post('/api/ai-mapping/dataset', { customer, customer_name: data?.customer_name, printshop_order: data?.printshop_order, status, orders, rows })
      setData((d) => ({ ...d, source: 'dataset', saved: { status: r.saved.status, by: r.saved.by, at: r.saved.at } }))
      setDirty(false)
      onSaved?.()
      toast(`Saved to Training Bot Dataset (${r.saved.status}) — ${r.saved.count} messages`, 'success')
    } catch (e) { toast(`Save failed: ${e.message}`, 'error') } finally { setBusy(false) }
  }

  if (!data) return <div className="grid h-full place-items-center text-sm text-slate-400"><span className="flex items-center gap-2"><span className="h-4 w-4 animate-spin rounded-full border-2 border-violet-300 border-t-violet-600" />Loading the chat…</span></div>
  if (data.error) return <div className="p-6 text-sm text-rose-600">{data.error}</div>
  if (data.source === 'none') return (
    <div className="grid h-full place-items-center p-6 text-center">
      <div><div className="text-3xl">🤖</div><div className="mt-1 text-sm font-semibold text-slate-700">This chat is not mapped yet.</div>
        <div className="mt-1 text-xs text-slate-500">Use “🤖 Map this whole chat with AI” on the left, then come back here to check, edit and save it.</div></div>
    </div>
  )
  const shown = onlyCustomer ? rows.filter((r) => r.sender === 'customer') : rows

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* top bar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-4 py-2.5">
        <div className="mr-auto min-w-0">
          <div className="truncate text-sm font-bold text-slate-800">{data.customer_name}{data.printshop_order ? <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">Printshop {data.printshop_order}</span> : null}</div>
          <div className="text-[11px]">
            {data.source === 'dataset'
              ? <span className="text-emerald-700">✓ In Training Bot Dataset · <b>{data.saved?.status}</b> · saved by {data.saved?.by || '—'} · {fmt(data.saved?.at)}</span>
              : <span className="text-amber-700">AI copy — not saved to the Training Bot Dataset yet</span>}
            {dirty && <span className="ml-2 font-semibold text-rose-600">● unsaved changes</span>}
          </div>
        </div>
        <span className="text-[11px] text-slate-500">{rows.length} msgs · {counts.customer} from customer · {counts.right}/{counts.withAi} right replies set{counts.noReply ? ` · ${counts.noReply} unanswered` : ''}{counts.edited ? ` · ${counts.edited} edited` : ''}</span>
        <label className="flex items-center gap-1 text-[11px] text-slate-600"><input type="checkbox" checked={onlyCustomer} onChange={(e) => setOnlyCustomer(e.target.checked)} /> Customer messages only</label>
        <button onClick={() => { if (!dirty || window.confirm('Discard your edits and load the AI copy again?')) load('ai') }} className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50">↺ Reload from AI</button>
        <button disabled={busy} onClick={() => save('draft')} className="rounded-lg border border-violet-300 bg-violet-50 px-3 py-1.5 text-xs font-semibold text-violet-700 hover:bg-violet-100 disabled:opacity-50">💾 Save draft</button>
        <button disabled={busy} onClick={() => save('final')} className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">✅ Save as final</button>
      </div>

      {/* orders */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-slate-50 px-4 py-2">
        <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Orders in this chat</span>
        {orders.map((o, i) => (
          <span key={i} className="flex items-center gap-1 rounded-lg border border-sky-200 bg-white px-2 py-1">
            <b className="text-xs text-sky-700">#{o.seq}</b>
            <input aria-label={`Order ${o.seq} title`} value={o.title || ''} onChange={(e) => editOrder(i, { title: e.target.value })} placeholder="What the job is" className="w-44 rounded border border-slate-200 px-1.5 py-0.5 text-xs" />
            <select aria-label={`Order ${o.seq} status`} value={o.status || ''} onChange={(e) => editOrder(i, { status: e.target.value })} className="rounded border border-slate-200 px-1 py-0.5 text-xs">
              <option value="">—</option>{ORDER_STATUS.map((s) => <option key={s} value={s}>{nice(s)}</option>)}
            </select>
          </span>
        ))}
        <button onClick={addOrder} className="rounded-lg border border-dashed border-slate-300 px-2 py-1 text-xs font-semibold text-slate-500 hover:bg-white">+ Order</button>
      </div>

      {/* the table */}
      <div className="nice-scroll min-h-0 flex-1 overflow-auto">
        <table className="w-max min-w-full border-collapse text-[11px]">
          <thead className="sticky top-0 z-10 bg-slate-100 text-left text-[10px] uppercase tracking-wide text-slate-500">
            <tr>
              {['#', 'Time', 'From', 'Message', 'Order', 'Intent', 'Purchase intent', 'Score', 'Sentiment', 'Urgency', 'Signal', 'Amount', 'Payment', 'Stage →', 'Next action', 'Summary', 'AI suggested reply', 'Agent actually replied', 'Right reply (for training)'].map((h) => (
                <th key={h} className="whitespace-nowrap border-b border-slate-200 px-2 py-2 font-semibold">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const cust = r.sender === 'customer', sys = r.sender === 'system'
              const n = rows.indexOf(r) + 1
              return (
                <tr key={r.message_id} className={`border-b border-slate-100 align-top ${cust ? 'bg-indigo-50/50' : sys ? 'bg-slate-50 text-slate-400' : 'bg-white'} ${r.edited ? 'outline outline-1 -outline-offset-1 outline-amber-300' : ''}`}>
                  <td className="px-2 py-1.5 text-slate-400"><button onClick={() => onOpenMessage?.(r.message_id)} title="Open this message in the single-message view" className="hover:text-violet-700 hover:underline">{n}</button>{r.edited && <span title="Edited" className="ml-0.5 text-amber-500">✎</span>}</td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-slate-500">{fmt(r.ts)}</td>
                  <td className="whitespace-nowrap px-2 py-1.5 font-semibold">{cust ? <span className="text-indigo-700">{data.customer_name}</span> : sys ? 'System (Meta)' : <span className="text-slate-700">Agent{r.agent ? ` · ${r.agent}` : ''}</span>}</td>
                  <td className="min-w-[260px] max-w-[360px] whitespace-pre-wrap px-2 py-1.5 text-slate-800">{r.body}</td>
                  <td className="w-16 px-1 py-1">
                    <select aria-label="Order" value={r.order_no ?? ''} onChange={(e) => edit(r.message_id, { order_no: e.target.value ? Number(e.target.value) : null })} className={cellIn}>
                      <option value="">—</option>{[...new Set([...orderNos, ...(r.order_no ? [r.order_no] : [])])].sort((a, b) => a - b).map((o) => <option key={o} value={o}>#{o}</option>)}
                    </select>
                  </td>
                  <td className="w-32 px-1 py-1"><Pick label="Intent" value={r.intent} opts={INTENTS} onChange={(v) => edit(r.message_id, { intent: v })} /></td>
                  <td className="w-28 px-1 py-1"><Pick label="Purchase intent" value={r.purchase_intent} opts={PURCHASE} onChange={(v) => edit(r.message_id, { purchase_intent: v })} /></td>
                  <td className="w-14 px-1 py-1"><input aria-label="Score" type="number" min="0" max="100" value={r.score ?? ''} onChange={(e) => edit(r.message_id, { score: e.target.value === '' ? null : Number(e.target.value) })} className={cellIn} /></td>
                  <td className="w-24 px-1 py-1"><Pick label="Sentiment" value={r.sentiment} opts={['positive', 'neutral', 'negative']} onChange={(v) => edit(r.message_id, { sentiment: v })} /></td>
                  <td className="w-20 px-1 py-1"><Pick label="Urgency" value={r.urgency} opts={['low', 'medium', 'high']} onChange={(v) => edit(r.message_id, { urgency: v })} /></td>
                  <td className="w-32 px-1 py-1"><Pick label="Signal" value={r.signal} opts={SIGNALS} onChange={(v) => edit(r.message_id, { signal: v })} /></td>
                  <td className="w-20 px-1 py-1"><input aria-label="Amount" type="number" step="any" value={r.amount ?? ''} onChange={(e) => edit(r.message_id, { amount: e.target.value === '' ? null : Number(e.target.value), currency: r.currency || 'USD' })} className={cellIn} /></td>
                  <td className="w-24 px-1 py-1"><Pick label="Payment method" value={r.payment_method} opts={PAY} onChange={(v) => edit(r.message_id, { payment_method: v })} /></td>
                  <td className="w-32 px-1 py-1"><Pick label="Stage" value={r.stage_to} opts={STAGES} onChange={(v) => edit(r.message_id, { stage_to: v })} />{r.stage_from && <div className="px-1 text-[10px] text-slate-400">from {r.stage_from}</div>}</td>
                  <td className="w-40 px-1 py-1"><Pick label="Next action" value={r.action} opts={ACTIONS} onChange={(v) => edit(r.message_id, { action: v })} /></td>
                  <td className="w-44 px-1 py-1"><input aria-label="Summary" value={r.summary || ''} onChange={(e) => edit(r.message_id, { summary: e.target.value })} className={cellIn} /></td>
                  <td className="min-w-[220px] max-w-[300px] whitespace-pre-wrap px-2 py-1.5 text-violet-800">{r.ai_reply || ''}</td>
                  <td className={`min-w-[200px] max-w-[280px] whitespace-pre-wrap px-2 py-1.5 ${r.agent_reply === '(no reply sent)' ? 'font-semibold text-rose-600' : 'text-slate-600'}`}>{r.agent_reply || ''}</td>
                  <td className="min-w-[260px] px-1 py-1">
                    {cust && (r.ai_reply || r.right_reply) ? (
                      <div>
                        <textarea aria-label="Right reply" rows={2} value={r.right_reply || ''} onChange={(e) => edit(r.message_id, { right_reply: e.target.value, best_choice: 'own' })}
                          placeholder="The reply we should have sent" className="w-full rounded border border-emerald-200 bg-emerald-50/40 px-1.5 py-1 text-[11px] focus:border-emerald-400 focus:outline-none" />
                        <div className="flex gap-2 text-[10px]">
                          {r.ai_reply && <button onClick={() => edit(r.message_id, { right_reply: r.ai_reply, best_choice: 'ai' })} className={`font-semibold ${r.best_choice === 'ai' ? 'text-emerald-700' : 'text-violet-600 hover:underline'}`}>{r.best_choice === 'ai' ? '✓ ' : ''}Use AI</button>}
                          {r.agent_reply && r.agent_reply !== '(no reply sent)' && <button onClick={() => edit(r.message_id, { right_reply: r.agent_reply, best_choice: 'agent' })} className={`font-semibold ${r.best_choice === 'agent' ? 'text-emerald-700' : 'text-slate-600 hover:underline'}`}>{r.best_choice === 'agent' ? '✓ ' : ''}Use agent</button>}
                          {r.best_choice === 'own' && <span className="text-emerald-700">✓ written by hand</span>}
                        </div>
                      </div>
                    ) : null}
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
