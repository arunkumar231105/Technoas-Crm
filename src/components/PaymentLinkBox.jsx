import { useEffect, useMemo, useState } from 'react'

/**
 * Ask a customer for money without leaving the inbox.
 *
 * The agent is already in the conversation; sending them to Printshop to raise
 * a payment link loses the thread. This makes the link here and hands it back
 * ready to paste into the chat.
 *
 * Printshop stays the system of record. It mints the link, takes the payment
 * and records it in its own ledger; nothing about the money is decided here.
 * The amount is sent once, when the link is made, and Printshop writes it onto
 * the link — so nothing the customer does in their browser can change it.
 *
 * The customer must exist in Printshop first. That is what Submit / Complete on
 * the Customer tab does, and until it has run there is nobody for the payment
 * to belong to — so this says so plainly rather than failing later.
 */

const CURRENCIES = ['USD', 'CAD', 'GBP', 'EUR', 'AUD']
const money = (n) => `$${(Number(n) || 0).toFixed(2)}`

export default function PaymentLinkBox({ conversationId }) {
  const [lead, setLead] = useState(null)          // the Printshop customer for this lead
  const [checking, setChecking] = useState(true)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [picked, setPicked] = useState(null)      // an explicitly chosen customer
  const [item, setItem] = useState('')
  const [ship, setShip] = useState('')
  const [currency, setCurrency] = useState('USD')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [link, setLink] = useState('')
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')

  // Is this lead in Printshop yet?
  useEffect(() => {
    let dead = false
    setChecking(true)
    fetch(`/api/payment-link/lead-customer/${encodeURIComponent(conversationId)}`, { credentials: 'include' })
      .then((r) => r.json())
      .then((b) => { if (!dead) setLead(b?.data || null) })
      .catch(() => { if (!dead) setLead(null) })
      .finally(() => { if (!dead) setChecking(false) })
    return () => { dead = true }
  }, [conversationId])

  // Every Printshop customer, loaded once. Typing narrows the same list rather
  // than firing a request per keystroke.
  useEffect(() => {
    fetch('/api/payment-link/customers?search=', { credentials: 'include' })
      .then((r) => r.json())
      .then((b) => setResults(b?.data || []))
      .catch(() => setResults([]))
  }, [])

  const options = useMemo(() => {
    const q = query.trim().toLowerCase()
    const all = results || []
    if (!q) return all
    return all.filter((c) =>
      String(c.name || '').toLowerCase().includes(q) ||
      String(c.email || '').toLowerCase().includes(q) ||
      String(c.customer_number || '').toLowerCase().includes(q))
  }, [results, query])

  // Default to this chat's customer; `picked` only exists once the agent
  // deliberately chooses someone else.
  const customer = picked || (lead?.ready ? { id: lead.id, name: lead.name, customer_number: lead.customer_number } : null)
  const total = useMemo(() => +((Number(item) || 0) + (Number(ship) || 0)).toFixed(2), [item, ship])

  // Any change to the figures invalidates the link made from the old ones.
  useEffect(() => { setLink(''); setCopied(false) }, [customer?.id, item, ship, currency])

  async function generate() {
    if (!customer) { setError('Choose a customer first — the payment has to belong to someone.'); return }
    if (!(total > 0)) { setError('Enter an amount greater than zero.'); return }
    setBusy(true); setError('')
    try {
      const res = await fetch('/api/payment-link', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customerId: customer.id,
          itemAmount: Number(item) || 0,
          shippingAmount: Number(ship) || 0,
          currency,
          description: description.trim() || null,
        }),
      })
      const body = await res.json()
      if (!res.ok) throw new Error(body?.error || 'Printshop refused this link.')
      setLink(body.data.url)
      await copy(body.data.url)
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function copy(text) {
    try { await navigator.clipboard.writeText(text); setCopied(true) } catch { /* the input is selectable */ }
  }

  const input = 'w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-[12px] outline-none focus:border-indigo-400'
  const label = 'mb-1 block text-[10px] font-semibold uppercase tracking-wide text-slate-500'

  return (
    <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[11px] font-bold uppercase tracking-wide text-indigo-700">Generate payment link</span>
        {customer && <span className="text-[10px] text-slate-500">{customer.customer_number || ''}</span>}
      </div>

      {checking && <p className="text-[11px] text-slate-500">Checking Printshop…</p>}

      {!checking && !lead?.ready && !picked && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-900">
          {lead?.reason || 'This lead is not in Printshop yet.'}
          <div className="mt-1 text-amber-800">
            Fill the <b>Customer</b> tab and press <b>Submit / Complete</b>. The customer is created in
            Printshop, and this box will find them.
          </div>
        </div>
      )}

      {!checking && (
        <div className="mt-2 space-y-2">
          {/* Who is paying */}
          <div>
            <span className={label}>Customer</span>
            <select
              className={input}
              value={customer?.id || ''}
              onChange={(e) => {
                const c = (results || []).find((x) => x.id === e.target.value)
                setPicked(c || null)
              }}
            >
              <option value="">Choose a customer…</option>
              {/*
                This chat's own customer, kept at the top and selected already —
                it is who the agent means nine times out of ten. It is listed
                separately because it may not be in the loaded page of results.
              */}
              {lead?.ready && !options.some((c) => c.id === lead.id) && (
                <option value={lead.id}>{lead.name} — this chat</option>
              )}
              {options.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}{c.customer_number ? ` — ${c.customer_number}` : ''}
                </option>
              ))}
            </select>
            {options.length > 12 && (
              <input className={`${input} mt-1`} placeholder="Filter the list…"
                     value={query} onChange={(e) => setQuery(e.target.value)} />
            )}
          </div>

          {/* What they are paying for */}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <span className={label}>Item total</span>
              <input className={input} inputMode="decimal" placeholder="0.00"
                     value={item} onChange={(e) => setItem(e.target.value.replace(/[^0-9.]/g, ''))} />
            </div>
            <div>
              <span className={label}>Shipping</span>
              <input className={input} inputMode="decimal" placeholder="0.00"
                     value={ship} onChange={(e) => setShip(e.target.value.replace(/[^0-9.]/g, ''))} />
            </div>
            <div>
              <span className={label}>Currency</span>
              <select className={input} value={currency} onChange={(e) => setCurrency(e.target.value)}>
                {CURRENCIES.map((c) => <option key={c}>{c}</option>)}
              </select>
            </div>
            <div>
              <span className={label}>Description</span>
              <input className={input} placeholder="e.g. 50 DTF transfers"
                     value={description} onChange={(e) => setDescription(e.target.value)} />
            </div>
          </div>

          <div className="flex items-center justify-between rounded-lg bg-white px-2.5 py-2">
            <span className="text-[11px] font-semibold text-slate-600">Total</span>
            <span className="text-[16px] font-bold text-slate-900">{money(total)} <span className="text-[10px] font-normal text-slate-500">{currency}</span></span>
          </div>

          {error && <p className="rounded-lg bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-800">{error}</p>}

          <button
            className="w-full rounded-lg bg-indigo-600 py-2 text-[12px] font-bold text-white hover:bg-indigo-700 disabled:opacity-50"
            disabled={busy || !customer || !(total > 0)}
            onClick={generate}
          >
            {busy ? 'Generating…' : 'Generate payment link'}
          </button>

          {link && (
            <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-2.5">
              <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-emerald-700">
                {copied ? 'Copied — paste it in the chat' : 'Link ready'}
              </div>
              <input readOnly value={link} onFocus={(e) => e.target.select()}
                     className="w-full rounded border border-emerald-200 bg-white px-2 py-1 text-[11px]" />
              <button className="mt-1.5 w-full rounded bg-emerald-600 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700"
                      onClick={() => copy(link)}>
                Copy link
              </button>
              <p className="mt-1.5 text-[10px] leading-relaxed text-emerald-800">
                The amount is fixed and the link never changes. When they pay, the payment is recorded
                in Printshop against {customer?.name}.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
