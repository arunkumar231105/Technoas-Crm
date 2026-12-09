// ============================================================
// Shipping Planner details — the popup that follows every saved sales order
// (owner, 10 Dec 2026): "sales order save hote hi popup aaye, bharna lazmi hai:
// Delivery Requirement, Commitment aur Order Type (dropdown + Other)".
//
// Mandatory right after Save: no close button, no click-outside, no Escape — the
// agent answers, then the order screen carries on. Opened again from the planner
// grid's pencil it is an ordinary edit (Cancel works). The order itself is already
// in Printshop by then; the planner row exists with empty dates until this is saved.
// ============================================================
import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { CalendarDays, Check, Loader2, TriangleAlert } from 'lucide-react'
import { printshop } from '../../lib/printshop.js'

export const PLANNER_ORDER_TYPES = ['General', 'Birthday Event', 'Memorial', 'School', 'Brand', 'Ministry', 'Team', 'Holiday']

// "Today" the way the server counts it (US Eastern), so the date limit agrees with the planner.
const todayNy = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date())

export default function PlannerDetailsDialog({ order, initial = {}, required = true, onDone, onClose }) {
  const startType = initial.order_type || ''
  const known = PLANNER_ORDER_TYPES.includes(startType)
  const [dr, setDr] = useState(initial.delivery_requirement || '')
  const [cm, setCm] = useState(initial.commitment || '')
  const [sel, setSel] = useState(known ? startType : startType ? 'Other' : '')
  const [other, setOther] = useState(!known && startType ? startType : '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const min = required ? todayNy() : undefined

  const orderType = sel === 'Other' ? other.replace(/\s+/g, ' ').trim() : sel
  const problem = useMemo(() => {
    if (!dr) return 'Delivery Requirement date is required.'
    if (!cm) return 'Commitment date is required.'
    if (!sel) return 'Choose the Order Type.'
    if (sel === 'Other' && !orderType) return 'Write the Order Type.'
    if (orderType.length > 60) return 'Order Type is too long (60 characters at most).'
    if (min && (dr < min || cm < min)) return 'Dates cannot be in the past.'
    return ''
  }, [dr, cm, sel, orderType, min])
  const late = dr && cm && cm > dr

  const save = async () => {
    if (busy) return
    if (problem) { setErr(problem); return }
    setBusy(true); setErr('')
    try {
      const saved = await printshop.planner.save(order.id, { delivery_requirement: dr, commitment: cm, order_type: orderType })
      onDone?.(saved)
    } catch (e) {
      setErr(e?.message || 'Could not save. Try again.')
    } finally { setBusy(false) }
  }

  const field = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-[13.5px] text-slate-900 focus:border-[#6b46f2] focus:outline-none focus:ring-2 focus:ring-[#6b46f2]/20'
  const label = 'mb-1 block text-[12.5px] font-semibold text-slate-700'

  return createPortal(
    <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-slate-900/55 p-4" role="dialog" aria-modal="true" aria-label="Shipping details">
      <div className="w-full max-w-[440px] rounded-2xl bg-white p-6 shadow-2xl">
        <div className="mb-4 flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#6b46f2]/10 text-[#6b46f2]"><CalendarDays size={20} /></span>
          <div>
            <h2 className="text-[16px] font-bold text-slate-900">Delivery details</h2>
            <p className="text-[12.5px] text-slate-500">
              {required ? <>Sales order <b className="text-slate-700">{order.order_number}</b> is saved. Fill these in to continue.</>
                : <>For sales order <b className="text-slate-700">{order.order_number}</b>.</>}
            </p>
          </div>
        </div>

        <div className="space-y-3.5">
          <div>
            <label className={label} htmlFor="pl-dr">Delivery Requirement <span className="text-rose-500">*</span></label>
            <input id="pl-dr" type="date" className={field} value={dr} min={min} onChange={(e) => setDr(e.target.value)} />
            <p className="mt-1 text-[11.5px] text-slate-500">The date the customer needs the order by.</p>
          </div>
          <div>
            <label className={label} htmlFor="pl-cm">Commitment <span className="text-rose-500">*</span></label>
            <input id="pl-cm" type="date" className={field} value={cm} min={min} onChange={(e) => setCm(e.target.value)} />
            <p className="mt-1 text-[11.5px] text-slate-500">The date we promised the customer.</p>
          </div>
          <div>
            <label className={label} htmlFor="pl-ot">Order Type <span className="text-rose-500">*</span></label>
            <select id="pl-ot" className={field} value={sel} onChange={(e) => setSel(e.target.value)}>
              <option value="">Select…</option>
              {PLANNER_ORDER_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              <option value="Other">Other</option>
            </select>
            {sel === 'Other' && (
              <input type="text" className={`${field} mt-2`} placeholder="Write the order type" maxLength={60} value={other}
                onChange={(e) => setOther(e.target.value)} autoFocus />
            )}
          </div>
        </div>

        {late && (
          <p className="mt-3 flex items-start gap-1.5 rounded-lg bg-amber-50 px-3 py-2 text-[12px] text-amber-800">
            <TriangleAlert size={14} className="mt-0.5 shrink-0" /> The Commitment is after the Delivery Requirement. Check both dates.
          </p>
        )}
        {err && <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-[12.5px] text-rose-700" role="alert">{err}</p>}

        <div className="mt-5 flex justify-end gap-2">
          {!required && (
            <button type="button" onClick={onClose} disabled={busy}
              className="rounded-lg border border-slate-300 px-4 py-2 text-[13px] font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
          )}
          <button type="button" onClick={save} disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#6b46f2] px-5 py-2 text-[13px] font-semibold text-white hover:bg-[#5b36e2] disabled:opacity-60">
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} {required ? 'Save & continue' : 'Save'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
