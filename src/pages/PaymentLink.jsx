import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import SidebarCrm from '../components/SidebarCrm.jsx'
import TopBarUser from '../components/TopBarUser.jsx'
import { printshop } from '../lib/printshop.js'

/**
 * Generate a payment link from the sidebar, for any customer — not only the one
 * in the chat the agent happens to have open.
 *
 * Printshop stays the single system of record. This page only passes a customer
 * and an amount to Printshop's own "Generate Payment Link" endpoint; Printshop
 * mints the link, fixes the amount onto it, takes the money and writes the
 * payment into its ledger. Nothing about the money is decided or stored here.
 *
 * The customer search is live and server-side: every keystroke asks Printshop,
 * so a buyer created a minute ago — including one who just became a customer out
 * of a chat — turns up at once. And when the person is brand new and not in
 * Printshop at all, "Add a new customer" creates them here so a link can still
 * belong to someone, rather than dead-ending the agent.
 */

const CURRENCIES = ['USD', 'CAD', 'GBP', 'EUR', 'AUD']
const money = (n, ccy = 'USD') =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: ccy }).format(Number(n) || 0)

const input =
  'w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100'
const label = 'mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-500'

export default function PaymentLink() {
  // ── Customer search (live, server-side) ──────────────────────────────────
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [searching, setSearching] = useState(false)
  const [customer, setCustomer] = useState(null)   // the chosen customer
  const seq = useRef(0)                             // drop out-of-order responses

  const runSearch = useCallback((q) => {
    const mine = ++seq.current
    setSearching(true)
    printshop.customers.search(q)
      .then((rows) => { if (mine === seq.current) setResults(rows || []) })
      .catch(() => { if (mine === seq.current) setResults([]) })
      .finally(() => { if (mine === seq.current) setSearching(false) })
  }, [])

  // Debounced: a request per pause in typing, not per keystroke. The empty query
  // loads the first page so the list is never blank on arrival.
  useEffect(() => {
    if (customer) return undefined          // once chosen, stop searching
    const t = setTimeout(() => runSearch(query.trim()), 250)
    return () => clearTimeout(t)
  }, [query, customer, runSearch])

  // ── Add a new customer (not in Printshop yet) ────────────────────────────
  const [adding, setAdding] = useState(false)
  const [nc, setNc] = useState({ name: '', email: '', phone: '' })
  const [creating, setCreating] = useState(false)
  const [createErr, setCreateErr] = useState('')
  const [onFile, setOnFile] = useState(null)   // existing customer when name clashes

  async function createCustomer() {
    const name = nc.name.trim()
    if (!name) { setCreateErr('Enter a name.'); return }
    setCreating(true); setCreateErr(''); setOnFile(null)
    try {
      const payload = { name }
      if (nc.email.trim()) payload.email = nc.email.trim()
      if (nc.phone.trim()) payload.phone = nc.phone.trim()
      const made = await printshop.customers.createStandalone(payload)
      choose(made)
      setAdding(false)
      setNc({ name: '', email: '', phone: '' })
    } catch (e) {
      // Printshop refuses a duplicate name and hands back who is already on file.
      if (e?.status === 409 && e?.data?.existing) {
        setOnFile(e.data.existing)
        setCreateErr(e.data.error || 'A customer with this name is already on file.')
      } else {
        setCreateErr(e?.message || 'Could not create this customer.')
      }
    } finally {
      setCreating(false)
    }
  }

  // ── The amount (the same fields as Printshop's own screen) ───────────────
  const [item, setItem] = useState('')
  const [ship, setShip] = useState('')
  const [currency, setCurrency] = useState('USD')
  const [description, setDescription] = useState('')
  const total = useMemo(() => +((Number(item) || 0) + (Number(ship) || 0)).toFixed(2), [item, ship])

  // ── Generate ─────────────────────────────────────────────────────────────
  const [busy, setBusy] = useState(false)
  const [link, setLink] = useState(null)        // { url, amount, currency, ... }
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const [recent, setRecent] = useState([])      // this customer's past advance links

  // Changing the customer or the figures retires the link made from the old ones.
  useEffect(() => { setLink(null); setCopied(false); setError('') }, [customer?.id, item, ship, currency])

  const loadRecent = useCallback((id) => {
    if (!id) { setRecent([]); return }
    printshop.paymentLinks.listAdvance(id).then((r) => setRecent(r || [])).catch(() => setRecent([]))
  }, [])
  useEffect(() => { loadRecent(customer?.id) }, [customer?.id, loadRecent])
  // Keep asking Printshop while a customer is open, so "Unpaid" turns "Paid" by
  // itself the moment the webhook records the payment.
  useEffect(() => {
    if (!customer?.id) return undefined
    const t = setInterval(() => loadRecent(customer.id), 10000)
    return () => clearInterval(t)
  }, [customer?.id, loadRecent])

  function choose(c) {
    setCustomer(c)
    setResults([])
    setQuery('')
  }

  async function copy(text) {
    try { await navigator.clipboard.writeText(text); setCopied(true) } catch { /* input is selectable */ }
  }

  async function generate() {
    if (!customer) { setError('Choose a customer first — the payment has to belong to someone.'); return }
    if (!(total > 0)) { setError('Enter an amount greater than zero.'); return }
    setBusy(true); setError('')
    try {
      const d = await printshop.paymentLinks.createAdvance({
        customerId: customer.id,
        itemAmount: Number(item) || 0,
        shippingAmount: Number(ship) || 0,
        currency,
        description: description.trim() || null,
      })
      setLink(d)
      await copy(d.url)
      loadRecent(customer.id)
    } catch (e) {
      setError(e?.message || 'Printshop refused this link.')
    } finally {
      setBusy(false)
    }
  }

  const statusChip = (s) => {
    const map = {
      paid: 'bg-emerald-100 text-emerald-700',
      active: 'bg-indigo-100 text-indigo-700',
      expired: 'bg-amber-100 text-amber-700',
    }
    return `rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${map[s] || 'bg-slate-100 text-slate-600'}`
  }

  return (
    <div className="crm-shell h-screen overflow-hidden grid">
      <SidebarCrm active="payment-link" />
      <div className="flex h-screen flex-col overflow-hidden">
        <header className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 sm:px-6">
          <div className="flex min-w-0 shrink items-center gap-3 text-slate-700">
            <span className="hidden h-9 w-9 place-items-center rounded-lg bg-indigo-50 text-indigo-600 sm:grid">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/></svg>
            </span>
            <div>
              <h1 className="truncate text-lg font-bold leading-tight">Payment Link</h1>
              <p className="hidden truncate text-[11px] text-slate-500 sm:block">Generate a Printshop payment link for any customer.</p>
            </div>
          </div>
          <TopBarUser />
        </header>

        <main className="flex-1 overflow-y-auto bg-slate-50 px-3 py-6 sm:px-6">
          <div className="mx-auto max-w-xl space-y-4">
            {/* Step 1 — the customer */}
            <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-800"><span className="text-indigo-600">1.</span> Who is paying</h2>
                {customer && (
                  <button onClick={() => { setCustomer(null); setResults([]); setAdding(false); setOnFile(null) }}
                          className="text-[12px] font-semibold text-indigo-600 hover:underline">Change</button>
                )}
              </div>

              {customer ? (
                <div className="flex items-center gap-3 rounded-xl border border-indigo-200 bg-indigo-50/50 px-3 py-2.5">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-indigo-600 text-sm font-bold text-white">
                    {String(customer.name || '?').trim().charAt(0).toUpperCase()}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-bold text-slate-800">{customer.name}</div>
                    <div className="truncate text-[11px] text-slate-500">
                      {[customer.customer_number, customer.email, customer.phone].filter(Boolean).join(' · ') || 'New customer'}
                    </div>
                  </div>
                </div>
              ) : adding ? (
                <div className="space-y-2.5">
                  <div>
                    <span className={label}>Name</span>
                    <input className={input} autoFocus placeholder="Customer or company name"
                           value={nc.name} onChange={(e) => setNc({ ...nc, name: e.target.value })} />
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <span className={label}>Email <span className="font-normal normal-case text-slate-400">(optional)</span></span>
                      <input className={input} placeholder="name@example.com"
                             value={nc.email} onChange={(e) => setNc({ ...nc, email: e.target.value })} />
                    </div>
                    <div>
                      <span className={label}>Phone <span className="font-normal normal-case text-slate-400">(optional)</span></span>
                      <input className={input} placeholder="+1…"
                             value={nc.phone} onChange={(e) => setNc({ ...nc, phone: e.target.value })} />
                    </div>
                  </div>

                  {createErr && (
                    <div className="rounded-lg bg-rose-50 px-3 py-2 text-[12px] text-rose-800">
                      {createErr}
                      {onFile && (
                        <button onClick={() => { choose(onFile); setAdding(false); setOnFile(null); setCreateErr('') }}
                                className="ml-1 font-bold underline">Use {onFile.name} instead</button>
                      )}
                    </div>
                  )}

                  <div className="flex gap-2">
                    <button onClick={createCustomer} disabled={creating}
                            className="flex-1 rounded-lg bg-indigo-600 py-2 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-50">
                      {creating ? 'Creating…' : 'Create & select'}
                    </button>
                    <button onClick={() => { setAdding(false); setCreateErr(''); setOnFile(null) }}
                            className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-slate-50">
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div>
                  <div className="relative">
                    <span className="pointer-events-none absolute inset-y-0 left-0 grid place-items-center pl-3 text-slate-400">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
                    </span>
                    <input className={`${input} pl-9`} autoFocus placeholder="Search customers by name, email, phone or number…"
                           value={query} onChange={(e) => setQuery(e.target.value)} />
                  </div>

                  <div className="mt-2 max-h-72 overflow-y-auto rounded-xl border border-slate-100">
                    {searching && !results.length ? (
                      <p className="px-3 py-4 text-center text-[12px] text-slate-400">Searching…</p>
                    ) : results.length ? (
                      <ul className="divide-y divide-slate-100">
                        {results.map((c) => (
                          <li key={c.id}>
                            <button onClick={() => choose(c)}
                                    className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-indigo-50/60">
                              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-slate-100 text-[12px] font-bold text-slate-500">
                                {String(c.name || '?').trim().charAt(0).toUpperCase()}
                              </span>
                              <span className="min-w-0">
                                <span className="block truncate text-sm font-semibold text-slate-800">{c.name}</span>
                                <span className="block truncate text-[11px] text-slate-500">
                                  {[c.customer_number, c.email, c.phone].filter(Boolean).join(' · ')}
                                </span>
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="px-3 py-4 text-center text-[12px] text-slate-400">
                        {query.trim() ? 'No customer matches that.' : 'Start typing to find a customer.'}
                      </p>
                    )}
                  </div>

                  <button onClick={() => { setAdding(true); setNc({ name: query.trim(), email: '', phone: '' }) }}
                          className="mt-2 w-full rounded-lg border border-dashed border-indigo-300 py-2 text-[12px] font-semibold text-indigo-600 hover:bg-indigo-50">
                    + Not here? Add a new customer
                  </button>
                </div>
              )}
            </section>

            {/* Step 2 — the amount (same fields as Printshop) */}
            <section className={`rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition ${customer ? '' : 'pointer-events-none opacity-50'}`}>
              <h2 className="mb-3 text-sm font-bold text-slate-800"><span className="text-indigo-600">2.</span> How much</h2>
              <div className="grid grid-cols-2 gap-3">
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
                  <span className={label}>Description <span className="font-normal normal-case text-slate-400">(optional)</span></span>
                  <input className={input} placeholder="e.g. 50 DTF transfers"
                         value={description} onChange={(e) => setDescription(e.target.value)} />
                </div>
              </div>

              <div className="mt-3 flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2.5">
                <span className="text-[12px] font-semibold text-slate-600">Total</span>
                <span className="text-xl font-extrabold text-slate-900">
                  {money(total, currency)} <span className="text-[11px] font-normal text-slate-500">{currency}</span>
                </span>
              </div>

              {error && <p className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-[12px] text-rose-800">{error}</p>}

              <button onClick={generate} disabled={busy || !customer || !(total > 0)}
                      className="mt-3 w-full rounded-lg bg-indigo-600 py-2.5 text-sm font-bold text-white hover:bg-indigo-700 disabled:opacity-50">
                {busy ? 'Generating…' : 'Generate payment link'}
              </button>

              {link && (
                <div className="mt-3 rounded-xl border border-emerald-300 bg-emerald-50 p-3">
                  <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-emerald-700">
                    {copied ? 'Copied — paste it to the customer' : 'Link ready'}
                  </div>
                  <input readOnly value={link.url} onFocus={(e) => e.target.select()}
                         className="w-full rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-[12px]" />
                  <button onClick={() => copy(link.url)}
                          className="mt-2 w-full rounded-lg bg-emerald-600 py-2 text-[12px] font-bold text-white hover:bg-emerald-700">
                    Copy link
                  </button>
                  <p className="mt-2 text-[11px] leading-relaxed text-emerald-800">
                    The amount is fixed and the link never changes. When they pay, the payment is recorded in
                    Printshop against <b>{customer?.name}</b> — the same as any Printshop payment.
                  </p>
                </div>
              )}
            </section>

            {/* This customer's links so far — so the agent can see what has been paid */}
            {customer && recent.length > 0 && (
              <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                <h2 className="mb-2 text-[11px] font-bold uppercase tracking-wide text-slate-500">
                  {customer.name}'s payment links
                </h2>
                <ul className="divide-y divide-slate-100">
                  {recent.map((l) => (
                    <li key={l.id} className="flex items-center justify-between gap-2 py-2">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-800">{money(l.amount, l.currency)}</div>
                        <div className="truncate text-[11px] text-slate-500">
                          {l.status === 'paid'
                            ? [l.payment_number, l.payment_method, l.paid_at && new Date(l.paid_at).toLocaleString()].filter(Boolean).join(' · ')
                            : `${l.description || 'No description'} · ${new Date(l.created_at).toLocaleDateString()}`}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {l.status !== 'paid' && l.url && (
                          <button onClick={() => copy(l.url)}
                                  className="rounded border border-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">Copy</button>
                        )}
                        <span className={statusChip(l.status)}>{l.status === 'paid' ? 'Paid' : l.status === 'active' ? 'Unpaid' : l.status}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </main>
      </div>
    </div>
  )
}
