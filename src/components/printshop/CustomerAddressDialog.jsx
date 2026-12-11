// ============================================================
// "Add customer address" — Printshop refuses a quotation, invoice or sales order
// while the customer has no shipping and billing address (customer_address_required,
// owner 18 Oct 2026). The agent used to be left with a toast and no way to fix it
// from the chat. The form now catches that refusal, asks for the missing address
// here, gives it to the Printshop customer (only the types still missing — what is
// on file is never touched), and saves the document again, once.
// ============================================================
import { useCallback, useEffect, useRef, useState } from 'react'
import { printshop } from '../../lib/printshop.js'

export const isCustomerAddressRequired = (e) =>
  (e?.data?.code || e?.code) === 'customer_address_required'

/**
 * const gate = useCustomerAddressGate({ notify })
 *   catch (e) { if (gate.handle(e, { what: 'sales order', customerId, prefill, retry })) return; notify(...) }
 *   ...render {gate.dialog}
 *
 * handle() returns true when it took the error over (the dialog is open). The retry
 * runs once after the address is added; if it is refused the same way again, handle()
 * hands the error back so the form shows it instead of looping.
 */
export function useCustomerAddressGate({ notify } = {}) {
  const [ask, setAsk] = useState(null)
  const retrying = useRef(false)

  const handle = useCallback((e, { what, customerId, prefill, retry } = {}) => {
    if (!isCustomerAddressRequired(e) || retrying.current) return false
    const details = Array.isArray(e?.data?.details) ? e.data.details : []
    const d = details.find((x) => x?.code === 'customer_address_required') || details[0] || {}
    const id = d.customer_id || customerId
    if (!id) return false   // a customer typed on the spot — nothing on file to add to
    const missing = (Array.isArray(d.missing) ? d.missing : []).filter((m) => m === 'shipping' || m === 'billing')
    setAsk({
      customerId: id,
      missing: missing.length ? missing : ['shipping', 'billing'],
      what: what || 'document',
      prefill: prefill || {},
      reason: e?.data?.message || e?.message || '',
      retry,
    })
    return true
  }, [])

  const onAdded = async (added) => {
    const r = ask?.retry
    setAsk(null)
    if (!r) return
    retrying.current = true
    try { await r(added) } finally { retrying.current = false }
  }

  const dialog = ask
    ? <CustomerAddressDialog key={ask.customerId} {...ask} notify={notify} onClose={() => setAsk(null)} onAdded={onAdded} />
    : null
  return { handle, dialog }
}

function CustomerAddressDialog({ customerId, missing, what, prefill, reason, notify, onClose, onAdded }) {
  const needShip = missing.includes('shipping')
  const needBill = missing.includes('billing')
  const [ship, setShip] = useState(String(prefill.shipping || '').trim())
  const [bill, setBill] = useState(String(prefill.billing || (needShip ? '' : prefill.shipping) || '').trim())
  const [same, setSame] = useState(true)
  const [from, setFrom] = useState(prefill.source || '')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const typed = useRef(false)

  // Nothing in the form to start from: the address on the customer's latest invoice/quotation.
  useEffect(() => {
    if ((needShip && ship) || (!needShip && bill)) return undefined
    let live = true
    printshop.customers.addressHint(customerId).then((h) => {
      if (!live || !h || typed.current) return
      if (needShip && h.shipping) setShip(String(h.shipping).trim())
      if (!needShip && (h.billing || h.shipping)) setBill(String(h.billing || h.shipping).trim())
      setFrom(`${h.source === 'invoice' ? 'invoice' : 'quotation'} ${h.number || ''}`.trim())
    }).catch(() => {})
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId])

  const billSame = needShip && needBill && same
  const submit = async () => {
    if (busy) return
    if (needShip && !ship.trim()) { setErr('Enter the shipping address.'); return }
    if (needBill && !billSame && !bill.trim()) { setErr('Enter the billing address, or tick "Same as shipping".'); return }
    setBusy(true); setErr('')
    try {
      const r = await printshop.customers.addAddresses(customerId, {
        ...(needShip ? { shipping: ship.trim() } : {}),
        ...(needBill ? (billSame ? { billing_same_as_shipping: true } : { billing: bill.trim() }) : {}),
      })
      if (r?.missing_after?.length) {
        setErr(`Printshop still needs the ${r.missing_after.join(' and ')} address.`)
        return
      }
      notify?.(r?.added?.length ? `Address added to the customer in Printshop — saving the ${what} again…` : `The customer already has both addresses — saving the ${what} again…`, 'success')
      await onAdded?.({ shipping: needShip ? ship.trim() : '', billing: needBill ? (billSame ? ship.trim() : bill.trim()) : '' })
    } catch (e) {
      // 422: Printshop's own words ("The shipping address is missing a ZIP code…").
      setErr(e?.data?.message || e?.message || 'The address could not be added')
    } finally { setBusy(false) }
  }

  const label = needShip && needBill ? 'shipping and billing address' : `${missing[0]} address`
  const ta = 'w-full rounded-md border border-slate-200 px-2.5 py-1.5 text-[12px] text-slate-800 focus:border-emerald-500 focus:outline-none disabled:opacity-60'
  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center overflow-auto bg-slate-900/60 p-3" onClick={() => !busy && onClose?.()}>
      <div role="dialog" aria-modal="true" aria-label="Add customer address" className="mt-10 w-full max-w-md rounded-xl bg-white shadow-pop" onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === 'Escape' && !busy) onClose?.() }}>
        <div className="border-b border-slate-200 px-4 py-2.5">
          <h3 className="text-[13px] font-bold text-slate-800">Add customer address</h3>
          <p className="text-[11px] text-slate-500">Required by PrintShop before the {what}. Only the missing {label} is added; nothing on file is changed.</p>
        </div>
        <div className="space-y-3 px-4 py-3 text-[12px]">
          {reason && <p className="rounded-md bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800">{reason}</p>}
          {needShip && (
            <label className="block">
              <span className="mb-1 block text-[11px] font-bold text-slate-600">Shipping address</span>
              <textarea className={ta} rows={3} value={ship} disabled={busy} autoFocus
                placeholder="Street and number, City, ST 12345"
                onChange={(e) => { typed.current = true; setShip(e.target.value); setErr('') }} />
              {from && <span className="mt-0.5 block text-[10.5px] text-slate-400">Filled from {from} — check it before saving.</span>}
            </label>
          )}
          {needBill && (
            <div>
              <div className="mb-1 flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-slate-600">Billing address</span>
                {needShip && (
                  <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-600">
                    <input type="checkbox" checked={same} disabled={busy} onChange={(e) => setSame(e.target.checked)} /> Same as shipping
                  </label>
                )}
              </div>
              {!billSame && (
                <textarea className={ta} rows={2} value={bill} disabled={busy} autoFocus={!needShip}
                  placeholder="Street and number, City, ST 12345"
                  onChange={(e) => { typed.current = true; setBill(e.target.value); setErr('') }} />
              )}
              {!needShip && from && <span className="mt-0.5 block text-[10.5px] text-slate-400">Filled from {from} — check it before saving.</span>}
            </div>
          )}
          {err && <p className="rounded-md bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-700">{err}</p>}
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-200 px-4 py-2.5">
          <button type="button" onClick={onClose} disabled={busy} className="rounded-md border border-slate-200 px-3 py-1.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50">Cancel</button>
          <button type="button" onClick={submit} disabled={busy}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50">
            {busy ? 'Saving…' : `Save & create ${what}`}
          </button>
        </div>
      </div>
    </div>
  )
}
