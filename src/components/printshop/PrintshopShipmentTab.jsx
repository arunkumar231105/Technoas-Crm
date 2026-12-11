// ============================================================
// Shipment tab — the customer's Printshop shipments, inside the chat.
//
// Printshop books the label and keeps the tracking in sync; the agent only needs
// to find the latest one and hand the customer the number. So: the newest
// shipment large at the top (status, carrier, tracking number, ETA, last scan),
// older ones below, and for each a tracking link, Copy, and "Add to message",
// which fills the chat's message box. The agent reads it and presses Send —
// nothing goes to the customer from here.
// ============================================================
import { useCallback, useEffect, useState } from 'react'
import { printshop } from '../../lib/printshop.js'
import { copyText } from '../../lib/clipboard.js'

const fmtDate = (d) => d
  ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
  : ''
const fmtWhen = (d) => d
  ? new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  : ''

// Printshop writes a readable status ("Label Created", "In Transit", "Delivered")
// and Shippo's code beside it (PRE_TRANSIT, TRANSIT, DELIVERED, RETURNED, FAILURE).
const phaseOf = (s) => {
  const t = `${s.status || ''} ${s.tracking_status || ''}`.toLowerCase()
  if (/deliver/.test(t)) return 'delivered'
  if (/fail|exception|return/.test(t)) return 'problem'
  if (/transit|out for/.test(t)) return 'transit'
  return 'label'
}
const PHASE = {
  delivered: { label: 'Delivered', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200', dot: 'bg-emerald-500' },
  transit: { label: 'In transit', cls: 'bg-sky-50 text-sky-700 ring-sky-200', dot: 'bg-sky-500' },
  problem: { label: 'Needs attention', cls: 'bg-rose-50 text-rose-700 ring-rose-200', dot: 'bg-rose-500' },
  label: { label: 'Label created', cls: 'bg-slate-100 text-slate-600 ring-slate-200', dot: 'bg-slate-400' },
}
const StatusPill = ({ s }) => {
  const p = PHASE[phaseOf(s)]
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${p.cls}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${p.dot}`} />{s.status || p.label}
    </span>
  )
}

const lastScan = (s) => [s.last_scan_city, s.last_scan_state].filter(Boolean).join(', ')

// Lambi tareekh: "Tuesday, October 13" — jaise carrier ki site par likhi hoti hai.
const fmtLongDay = (d) => d
  ? new Date(d).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
  : ''
const fmtClock = (d) => d
  ? new Date(d).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  : ''

// Carrier ke scan se PAKKE marhale banao.
//
// Har scan ko qadam banana nahi chalta: UPS 6-9 chhote naam bhejta hai, magar
// USPS 17 tak poore jumle ("Your shipment has departed a USPS regional
// facility"). Is liye paanch marhale tay hain aur scan unhein bharte hain.
const STAGES = [
  ['label', 'Label created'],
  ['picked', 'Picked up'],
  ['transit', 'In transit'],
  ['out', 'Out for delivery'],
  ['done', 'Delivered'],
]
// Carrier ke lafz alag hain, matlab ek — is liye naam se pehchante hain.
const OUT_RE = /out for delivery|loaded on delivery vehicle|preparing for delivery|with (?:the )?courier|on vehicle/i
const PICKED_RE = /picked up|drop(?:ped)?[- ]off|accepted|we have your package|received the (?:item|package)|origin facility/i

function stagesOf(s) {
  const evs = (Array.isArray(s.tracking_history) ? s.tracking_history : [])
    .filter((e) => e && (e.status_details || e.substatus || e.status))
    .sort((a, b) => Date.parse(a?.status_date || 0) - Date.parse(b?.status_date || 0))

  const hit = {}                                  // marhala -> us ko poora karne wala scan
  const mark = (k, e) => { if (!hit[k]) hit[k] = e }
  let transitSeen = 0
  for (const e of evs) {
    const code = String(e.status || '').toUpperCase()
    const text = `${e.status_details || ''} ${e.substatus || ''}`
    if (code === 'PRE_TRANSIT') mark('label', e)
    if (code === 'DELIVERED') mark('done', e)
    if (OUT_RE.test(text)) mark('out', e)
    if (code === 'TRANSIT') {
      transitSeen++
      if (PICKED_RE.test(text) || transitSeen === 1) mark('picked', e)
      // "In transit" tabhi jab pickup ke baad bhi koi harkat ho — warna
      // uthate hi teen marhale bhar jate, jo jhoot hota.
      else mark('transit', e)
    }
  }
  // Label ka scan kabhi nahi aata (carrier ne label se pehle kuch nahi kaha),
  // to shipment ka apna waqt hi us ka waqt hai.
  if (!hit.label && (s.ship_date || s.created_at)) hit.label = { status_date: s.ship_date || s.created_at, status_details: 'Label created' }
  // Pahunch gaya to beech ke marhale bhi guzre hi honge, chahe scan na mila ho.
  if (hit.done) { mark('out', hit.done); mark('transit', hit.picked || hit.done); mark('picked', hit.picked || hit.done) }

  const stages = STAGES.map(([key, label]) => ({
    key, label, ev: hit[key] || null, at: hit[key]?.status_date || null, done: !!hit[key],
    detail: hit[key] ? String(hit[key].status_details || hit[key].substatus || '').trim() : '',
  }))

  // Atka ya wapis — aakhri marhala sach bolna chahiye.
  const bad = evs.filter((e) => /FAILURE|RETURNED/i.test(String(e.status || ''))).pop()
  if (bad && !hit.done) {
    stages[stages.length - 1] = {
      key: 'bad', label: /RETURN/i.test(bad.status) ? 'Returned' : 'Exception',
      ev: bad, at: bad.status_date, done: true, bad: true,
      detail: String(bad.status_details || bad.substatus || '').trim(),
    }
  }
  // Aage pahunch gaya to pichhle marhale guzre hi honge — bindi bhar do, magar
  // waqt nahi, kyunki wo scan aaya hi nahi aur andaze ka waqt jhoot hoga.
  for (let i = stages.length - 1, seen = false; i >= 0; i--) {
    if (stages[i].done) seen = true
    else if (seen) stages[i].done = true
  }

  return stages
}

/**
 * Parcel kahan tak pahuncha — carrier ki site jaisa naqsha.
 *
 * Yahan koi andaza nahi lagaya jata: jo qadam carrier ne bheje wahi dikhte
 * hain. Agar abhi koi scan aaya hi nahi (label bana, parcel uthaya nahi gaya)
 * to naqsha aata hi nahi — khali lakeer dikhane ka faida nahi.
 */
function TrackingProgress({ s, onCopy }) {
  const stages = stagesOf(s)
  const reached = stages.filter((x) => x.done)
  if (reached.length < 2) return null          // sirf label bana hai — naqsha dikhane ka faida nahi
  const phase = phaseOf(s)
  const last = reached[reached.length - 1]
  const when = phase === 'delivered' ? (s.delivered_date || last.at) : last.at
  const where = [s.ship_to_city, s.ship_to_state].filter(Boolean).join(', ')

  const BAR = {
    delivered: 'bg-emerald-100 text-emerald-800',
    transit: 'bg-sky-100 text-sky-800',
    problem: 'bg-rose-100 text-rose-800',
    label: 'bg-slate-100 text-slate-700',
  }[phase]
  const FILL = {
    delivered: 'bg-emerald-500', transit: 'bg-sky-500', problem: 'bg-rose-500', label: 'bg-slate-400',
  }[phase]
  const RING = {
    delivered: 'border-emerald-500', transit: 'border-sky-500', problem: 'border-rose-500', label: 'border-slate-400',
  }[phase]

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      {/* Haalat aur tracking number — ek hi nazar me. */}
      <div className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 ${BAR}`}>
        <span className="inline-flex items-center gap-1.5 text-[15px] font-extrabold">
          {PHASE[phase].label}
          {phase === 'delivered' && (
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" strokeWidth="2"/><path d="m8 12 3 3 5-6" strokeWidth="3"/></svg>
          )}
        </span>
        {s.tracking_number && (
          <button onClick={() => onCopy?.(s.tracking_number, 'Tracking number')}
            title="Copy tracking number"
            className="select-all font-mono text-[11.5px] font-semibold opacity-90 hover:underline">
            {s.tracking_number}
          </button>
        )}
      </div>

      {/* Aakhri scan, bari lakeer me — kab, kya hua, kis waqt. */}
      <div className="px-3 pt-3 text-center">
        <p className="text-[13px] leading-snug text-slate-900">
          {when && <span className="text-[15px] font-bold">{fmtLongDay(when)}</span>}
          {last.detail && <> <span className="text-slate-600">{last.detail}</span></>}
          {when && <> at <span className="text-[15px] font-bold">{fmtClock(when)}</span></>}
        </p>
        {where && (
          <p className="mt-1 text-[11px] text-slate-500">
            {phase === 'delivered' ? 'Delivered to' : 'Going to'}: <span className="font-semibold text-slate-700">{where}</span>
          </p>
        )}
      </div>

      {/* Paanch marhale — shakal hamesha ek jaisi, is liye ek nazar me samajh
          aata hai ke parcel kahan tak pahuncha. Panel tang ho to side me
          scroll ho jate hain. */}
      <div className="nice-scroll overflow-x-auto px-3 pb-3 pt-4">
        <ol className="flex min-w-max items-start">
          {stages.map((st, i) => {
            const isLastDone = st.done && !stages.slice(i + 1).some((x) => x.done)
            const lineOn = stages[i + 1]?.done
            return (
              <li key={st.key} className="relative flex w-[92px] shrink-0 flex-col items-center">
                {i < stages.length - 1 && (
                  <span className={`absolute left-1/2 top-[5px] h-[2px] w-full ${lineOn ? FILL : 'bg-slate-200'}`} />
                )}
                <span className={`relative z-10 block h-[11px] w-[11px] rounded-full ${
                  !st.done ? 'border-2 border-slate-200 bg-white'
                    : isLastDone ? `border-[2.5px] bg-white ${st.bad ? 'border-rose-500' : RING}`
                    : (st.bad ? 'bg-rose-500' : FILL)}`} />
                <span className={`mt-1.5 px-1 text-center text-[10px] leading-tight ${
                  !st.done ? 'text-slate-300' : isLastDone ? 'font-bold text-slate-900' : 'text-slate-500'}`}>
                  {st.label}
                </span>
                {st.done && <span className="mt-0.5 text-[9px] text-slate-400">{fmtWhen(st.at)}</span>}
                {/* Carrier ke apne lafz — marhale ka naam hamara, saboot un ka. */}
                {st.done && st.detail && st.detail !== st.label && (
                  <span className="mt-0.5 line-clamp-2 px-0.5 text-center text-[9px] leading-tight text-slate-400">{st.detail}</span>
                )}
              </li>
            )
          })}
        </ol>
      </div>
    </div>
  )
}

// What the customer reads. Plain, short, and true to where the parcel is.
export function shipmentMessage(s) {
  const order = s.order_number ? `order ${s.order_number}` : 'order'
  const via = [s.carrier, s.service_type].filter(Boolean).join(' ')
  const lines = []
  const phase = phaseOf(s)
  if (phase === 'delivered') {
    lines.push(`Your ${order} was delivered${s.delivered_date ? ` on ${fmtDate(s.delivered_date)}` : ''}.`)
  } else if (phase === 'transit') {
    lines.push(`Good news — your ${order} is on its way${via ? ` with ${via}` : ''}.`)
  } else if (phase === 'problem') {
    lines.push(`Here are the tracking details for your ${order}${via ? ` (${via})` : ''}. We are checking the latest carrier update for you.`)
  } else {
    lines.push(`Your ${order} is packed and the shipping label has been created${via ? ` with ${via}` : ''}. It will start moving once the carrier picks it up.`)
  }
  if (s.tracking_number) lines.push(`Tracking number: ${s.tracking_number}`)
  if (s.tracking_url) lines.push(`Track it here: ${s.tracking_url}`)
  if (phase !== 'delivered' && s.estimated_delivery) lines.push(`Estimated delivery: ${fmtDate(s.estimated_delivery)}`)
  return lines.join('\n')
}

export function PrintshopShipmentTab({ conversationId, notify }) {
  const [state, setState] = useState({ loading: true, error: '', rows: [], matchedBy: null, customerId: null })

  const load = useCallback(async () => {
    if (!conversationId) return
    setState((s) => ({ ...s, loading: true, error: '' }))
    try {
      const d = await printshop.shipments(conversationId)
      setState({ loading: false, error: '', rows: d?.shipments || [], matchedBy: d?.matched_by || null, customerId: d?.customer_id || null })
    } catch (e) {
      setState({ loading: false, error: e?.message || 'Shipments could not be loaded', rows: [], matchedBy: null, customerId: null })
    }
  }, [conversationId])

  useEffect(() => { load() }, [load])

  const copy = async (text, what) => {
    try { await copyText(text); notify?.(`${what} copied`, 'success') }
    catch { notify?.('Could not copy — select the text and copy it manually', 'error') }
  }

  const toMessage = (s) => {
    window.dispatchEvent(new CustomEvent('crm:fill-draft', { detail: { conversationId, text: shipmentMessage(s) } }))
    notify?.('Tracking details are in the message box — check them, then press Send', 'success')
  }

  // Carrier se abhi ka taaza status (Printshop ka apna Shippo refresh), phir list dobara.
  const [refreshing, setRefreshing] = useState(null)
  const updateTracking = async (s) => {
    setRefreshing(s.id)
    try {
      await printshop.refreshShipment(s.id)
      notify?.(`${s.shipment_number}: tracking updated from ${s.carrier || 'the carrier'}`, 'success')
      await load()
    } catch (e) {
      notify?.(e?.message || 'The carrier did not answer — try again in a minute', 'error')
    } finally { setRefreshing(null) }
  }

  if (state.loading) {
    return (
      <div className="animate-pulse space-y-3" aria-label="Loading shipments">
        <div className="h-36 rounded-xl bg-slate-100" />
        <div className="h-12 rounded-lg bg-slate-100" />
        <div className="h-12 rounded-lg bg-slate-100" />
      </div>
    )
  }

  if (state.error) {
    return (
      <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-[12px] text-rose-700">
        {state.error}
        <button onClick={load} className="ml-2 font-semibold underline">Try again</button>
      </div>
    )
  }

  if (!state.rows.length) {
    return (
      <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center">
        <div className="text-2xl">📦</div>
        <p className="mt-1 text-[13px] font-semibold text-slate-700">No shipment yet</p>
        <p className="mx-auto mt-0.5 max-w-xs text-[11px] text-slate-500">
          {state.customerId
            ? 'Printshop has no shipment for this customer. It appears here as soon as a label is created.'
            : 'This chat is not linked to a Printshop customer yet, and no shipment carries this name. Link the customer in the Customer tab.'}
        </p>
        <button onClick={load} className="mt-3 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">↻ Check again</button>
      </div>
    )
  }

  const [latest, ...older] = state.rows

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
          Shipments ({state.rows.length})
        </h4>
        <button onClick={load} className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">↻ Refresh</button>
      </div>

      {state.matchedBy === 'name' && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-[11px] text-amber-800 ring-1 ring-amber-200">
          Found by the customer's name — this chat is not linked to a Printshop customer yet. Check the recipient before sending.
        </p>
      )}

      {/* Parcel kahan tak pahuncha — tafseel neeche wale card me. */}
      <TrackingProgress s={latest} onCopy={copy} />

      {/* Latest shipment */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-3 py-2">
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wide text-brand-600">Latest</span>
            <span className="text-[12px] font-bold text-slate-800">{latest.shipment_number}</span>
            {latest.order_number && <span className="text-[11px] text-slate-500">· {latest.order_number}</span>}
            {latest.is_return && <span className="rounded bg-amber-100 px-1.5 text-[10px] font-bold text-amber-700">RETURN</span>}
          </div>
          <StatusPill s={latest} />
        </div>

        <div className="space-y-2.5 px-3 py-3">
          <div>
            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              {[latest.carrier, latest.service_type].filter(Boolean).join(' · ') || 'Carrier'} tracking number
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2">
              <span className="select-all font-mono text-[15px] font-bold tracking-wide text-slate-900">{latest.tracking_number || '—'}</span>
              {latest.tracking_number && (
                <button onClick={() => copy(latest.tracking_number, 'Tracking number')} className="rounded-md border border-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">Copy</button>
              )}
              {latest.tracking_url && (
                <a href={latest.tracking_url} target="_blank" rel="noreferrer" className="text-[11px] font-semibold text-brand-600 hover:underline">
                  Track on {latest.carrier || 'carrier site'} ↗
                </a>
              )}
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-[11px]">
            {phaseOf(latest) === 'delivered' ? (
              <div><dt className="text-slate-400">Delivered</dt><dd className="font-semibold text-emerald-700">{fmtDate(latest.delivered_date) || 'Yes'}</dd></div>
            ) : (
              <div><dt className="text-slate-400">Estimated delivery</dt><dd className="font-semibold text-slate-800">{fmtDate(latest.estimated_delivery) || 'Not given yet'}</dd></div>
            )}
            <div><dt className="text-slate-400">Shipped</dt><dd className="font-semibold text-slate-800">{fmtDate(latest.ship_date) || fmtDate(latest.created_at)}</dd></div>
            <div><dt className="text-slate-400">Last scan</dt><dd className="font-semibold text-slate-800">{lastScan(latest) || '—'}</dd></div>
            <div><dt className="text-slate-400">Ship to</dt><dd className="font-semibold text-slate-800">{[latest.recipient_name, [latest.ship_to_city, latest.ship_to_state].filter(Boolean).join(', ')].filter(Boolean).join(' — ') || '—'}</dd></div>
          </dl>

          {latest.status_details && <p className="rounded-md bg-slate-50 px-2 py-1.5 text-[11px] text-slate-600">{latest.status_details}</p>}

          {/* Carrier ki har scan — Printshop ne Shippo se jo history save ki hai. Carrier ki
              website (USPS khaas taur par) aksar khaali page ya bot-check dikhati hai, isliye
              agent ko pura safar yahin dikhta hai. Sabse nayi upar.
              Safar ka khulasa ab upar naqshe me hai, is liye ye band rehti hai —
              warna ek hi baat do jagah khuli rehti. */}
          {Array.isArray(latest.tracking_history) && latest.tracking_history.length > 0 && (
            <details className="group rounded-lg border border-slate-200 bg-white">
              <summary className="flex cursor-pointer list-none items-center justify-between px-2.5 py-1.5 text-[11px] font-semibold text-slate-600">
                <span>Every scan ({latest.tracking_history.length})</span>
                <span className="text-slate-400 transition group-open:rotate-180">▾</span>
              </summary>
              <ol className="relative space-y-2 border-t border-slate-100 px-3 py-2.5">
                {[...latest.tracking_history]
                  .sort((a, b) => Date.parse(b?.status_date || 0) - Date.parse(a?.status_date || 0))
                  .map((ev, n) => {
                    const where = [ev?.location?.city, ev?.location?.state].filter(Boolean).join(', ')
                    return (
                      <li key={n} className="flex gap-2.5">
                        <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${n === 0 ? 'bg-brand-500 ring-2 ring-brand-100' : 'bg-slate-300'}`} />
                        <div className="min-w-0">
                          <div className="text-[11px] font-semibold leading-snug text-slate-800">{ev?.status_details || ev?.substatus || ev?.status}</div>
                          <div className="text-[10px] text-slate-400">
                            {[fmtWhen(ev?.status_date), where].filter(Boolean).join(' · ')}
                          </div>
                        </div>
                      </li>
                    )
                  })}
              </ol>
            </details>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10px] text-slate-400">
              {latest.tracking_synced_at ? `Carrier update checked ${fmtWhen(latest.tracking_synced_at)}` : 'Carrier status not checked yet'}
            </span>
            {latest.tracking_number && (
              <button onClick={() => updateTracking(latest)} disabled={refreshing === latest.id}
                className="rounded-md border border-slate-200 px-2 py-0.5 text-[10px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50">
                {refreshing === latest.id ? 'Asking the carrier…' : '↻ Update tracking'}
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button onClick={() => toMessage(latest)} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 text-[12px] font-semibold text-white shadow-sm hover:bg-brand-700">
              ✉️ Add to message
            </button>
            <button onClick={() => copy(shipmentMessage(latest), 'Message')} className="rounded-lg border border-slate-200 px-3 py-1.5 text-[12px] font-semibold text-slate-600 hover:bg-slate-50">Copy message</button>
            {latest.label_url && (
              <a href={latest.label_url} target="_blank" rel="noreferrer" className="ml-auto text-[11px] font-semibold text-slate-500 hover:text-slate-700 hover:underline">Label PDF ↗</a>
            )}
          </div>
        </div>
      </div>

      {/* Older shipments */}
      {older.length > 0 && (
        <div className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
          {older.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-[12px] font-semibold text-slate-800">{s.shipment_number}</span>
                  <StatusPill s={s} />
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500">
                  {[s.carrier, s.order_number, fmtDate(s.ship_date || s.created_at)].filter(Boolean).join(' · ')}
                  {s.tracking_number && <> · <span className="font-mono text-slate-700">{s.tracking_number}</span></>}
                </div>
              </div>
              <div className="ml-auto flex items-center gap-1.5">
                {s.tracking_url && <a href={s.tracking_url} target="_blank" rel="noreferrer" className="text-[11px] font-semibold text-brand-600 hover:underline">Track ↗</a>}
                {s.tracking_number && <button onClick={() => copy(s.tracking_number, 'Tracking number')} className="rounded-md border border-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">Copy</button>}
                <button onClick={() => toMessage(s)} className="rounded-md border border-brand-200 bg-brand-50 px-2 py-0.5 text-[11px] font-semibold text-brand-700 hover:bg-brand-100">Add to message</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
