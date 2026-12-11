import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../lib/api.js'
import { printshop } from '../../lib/printshop.js'
import { copyText } from '../../lib/clipboard.js'

/**
 * Payment link from inside the chat — the lead panel's Payment tab.
 *
 * The agent is in the conversation, so the customer is already known: the name
 * comes from this chat. The agent types the amount and presses Generate.
 *
 * If this chat has not become a Printshop customer yet, Generate creates the
 * customer first (from the details the chat already holds) and then the link,
 * in one press. The link has to belong to someone, and asking the agent to go
 * to the Customer tab first was the step that kept getting in the way.
 *
 * Printshop is the only brain here. It mints the customer, mints the link, fixes
 * the amount onto it, takes the money and writes the payment into its own
 * ledger — the same `createStandalone` its own Generate Payment Link screen uses.
 * This panel only shows what Printshop says: every link with its URL (so it can
 * be copied again), and its status, polled while the tab is open — so the agent
 * sees "Payment received" the moment the webhook records it.
 */

const CURRENCIES = ['USD', 'CAD', 'GBP', 'EUR', 'AUD']
const POLL_MS = 8000

const money = (n, ccy = 'USD') => {
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: ccy || 'USD' }).format(Number(n) || 0) }
  catch { return `$${(Number(n) || 0).toFixed(2)}` }
}
const when = (d) => (d ? new Date(d).toLocaleString('en-US', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '')

// An invoice that is still owed money and can carry its own payment link
// (Printshop's payableProblem: not Paid / Void; a Draft is finalised by the route).
// Printshop once left balance_due at 0 on every invoice, so the balance is
// derived from total − amount_paid unless balance_due is set.
const owedOf = (inv) => {
  const total = Number(inv?.total) || 0
  const stated = Number(inv?.balance_due)
  return +(Number.isFinite(stated) && stated > 0 ? stated : Math.max(total - (Number(inv?.amount_paid) || 0), 0)).toFixed(2)
}
const openInvoicesOf = (invoices) => (Array.isArray(invoices) ? invoices : [])
  .filter((i) => i?.id && !['Paid', 'Void', 'Cancelled'].includes(String(i.status || '')) && owedOf(i) > 0.005)
  .sort((a, b) => (Date.parse(b.created_at || b.issue_date || 0) || 0) - (Date.parse(a.created_at || a.issue_date || 0) || 0))

const input = 'w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-[12px] outline-none focus:border-brand-500'
const label = 'mb-1 block text-[10px] font-semibold uppercase tracking-wide text-slate-500'

// alwaysShowLink (Pre-Order → Links, owner ka mockup): "Payment Link" khana + Copy Link + Send to Chat
// hamesha dikhe jab bhi is customer ka koi link ho — sirf abhi banaye gaye ka nahi. latestLink = XvLinks
// ka laya hua taaza link (prefill); onLinkSent(url) = chat me bhejne ke baad (patti "Sent" kare).
// Baaki jagah (Lead Details → Payment Link) bilkul pehle jaisa.
export function AdvancePaymentLink({ conversationId, lead, notify, active = true, latestLink = null, alwaysShowLink = false, onLinkSent }) {
  const customer = lead.customer || null
  const prefill = lead.prefill || {}

  // ── The customer: this chat's own ────────────────────────────────────────
  const [name, setName] = useState(customer?.name || prefill.customer_name || '')
  const touched = useRef(false)
  useEffect(() => {
    if (touched.current) return
    setName(customer?.name || prefill.customer_name || '')
  }, [customer?.name, prefill.customer_name])
  const [onFile, setOnFile] = useState(null)   // same name already in Printshop

  // ── The amount — the same fields as Printshop's screen ───────────────────
  const [item, setItem] = useState('')
  const [ship, setShip] = useState('')
  const [currency, setCurrency] = useState('USD')
  const [description, setDescription] = useState('')
  const total = +((Number(item) || 0) + (Number(ship) || 0)).toFixed(2)

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [fresh, setFresh] = useState(null)      // the link just made

  // ── For an open invoice, or a standalone amount ──────────────────────────
  // A standalone link paid BEFORE the invoice is written leaves the money with no
  // invoice (SRO-0321 / PAY-2026-0316). When the customer already has an invoice
  // that is owed, default to that invoice's own link (Printshop's one link per
  // invoice), so the payment lands on it. "Standalone amount" stays as it was.
  const openInvoices = useMemo(() => openInvoicesOf(lead.invoices), [lead.invoices])
  const [mode, setMode] = useState(null)        // null = not chosen → invoice when one is open
  const [invPick, setInvPick] = useState('')
  const forInvoice = (mode ?? (openInvoices.length ? 'invoice' : 'standalone')) === 'invoice' && openInvoices.length > 0
  const pickedInvoice = openInvoices.find((i) => i.id === invPick) || openInvoices[0] || null

  // ── This customer's links, polled for payment ────────────────────────────
  const [links, setLinks] = useState([])
  const known = useRef(null)                    // id -> status, to spot a new payment
  const [received, setReceived] = useState(null)

  const loadLinks = useCallback(async (customerId) => {
    if (!customerId) { setLinks([]); return }
    try {
      const rows = await printshop.paymentLinks.listAdvance(customerId)
      if (known.current) {
        const nowPaid = rows.find((l) => l.status === 'paid' && known.current.get(l.id) && known.current.get(l.id) !== 'paid')
        if (nowPaid) {
          setReceived(nowPaid)
          notify?.(`✓ Payment received — ${money(nowPaid.amount, nowPaid.currency)}${nowPaid.payment_number ? ` (${nowPaid.payment_number})` : ''}`, 'success')
        }
      }
      known.current = new Map(rows.map((l) => [l.id, l.status]))
      setLinks(rows)
    } catch { /* keep the last list */ }
  }, [notify])

  useEffect(() => { known.current = null; loadLinks(customer?.id) }, [customer?.id, loadLinks])
  useEffect(() => {
    if (!active || !customer?.id) return undefined
    const t = setInterval(() => loadLinks(customer.id), POLL_MS)
    return () => clearInterval(t)
  }, [active, customer?.id, loadLinks])

  // ── Make sure the chat is a Printshop customer ───────────────────────────
  async function ensureCustomer({ allowDuplicate = false } = {}) {
    if (customer) return customer
    const nm = name.trim()
    if (!nm) throw new Error('Enter the customer name.')
    const full = { name: nm }
    if (prefill.billing_email) full.email = prefill.billing_email
    if (prefill.contact_number) { full.phone = prefill.contact_number; full.mobile_number = prefill.contact_number }
    if (prefill.whatsapp) full.whatsapp = prefill.whatsapp
    if ((prefill.company_name || '').trim().length >= 2) full.company_name = prefill.company_name.trim()
    if (allowDuplicate) full.allow_duplicate_name = true
    try {
      return await printshop.customers.create(conversationId, full)
    } catch (e) {
      if (e?.status === 409) throw e
      // A contact detail the chat holds did not pass Printshop's checks (a
      // half-typed email, say). The name alone is enough for the link to belong
      // to someone; the rest can be completed on the Customer tab later.
      if (e?.status === 400 && Object.keys(full).length > 1) {
        return printshop.customers.create(conversationId, { name: nm, ...(allowDuplicate ? { allow_duplicate_name: true } : {}) })
      }
      throw e
    }
  }

  async function generate({ allowDuplicate = false, useExisting = null } = {}) {
    if (!(total > 0)) { setError('Enter an amount greater than zero.'); return }
    setBusy(true); setError(''); setFresh(null)
    try {
      let who
      if (useExisting) {
        who = await printshop.customers.link(conversationId, useExisting.id)
      } else {
        const wasNew = !customer
        who = await ensureCustomer({ allowDuplicate })
        if (wasNew) notify?.(`Customer ${who.customer_number || who.name} created in Printshop`, 'success')
      }
      setOnFile(null)
      const d = await printshop.paymentLinks.createAdvance({
        customerId: who.id,
        itemAmount: Number(item) || 0,
        shippingAmount: Number(ship) || 0,
        currency,
        description: description.trim() || null,
      })
      setFresh(d)
      try { await copyText(d.url); notify?.('Payment link copied', 'success') } catch { /* shown below */ }
      setItem(''); setShip(''); setDescription('')
      if (!customer) await lead.reloadSilent?.()   // the panel now knows the customer
      await loadLinks(who.id)
    } catch (e) {
      if (e?.status === 409 && e?.data?.existing) {
        setOnFile(e.data.existing)
        setError(`A customer named "${e.data.existing.name}" is already in Printshop.`)
      } else {
        setError(e?.message || 'The payment link could not be created.')
      }
    } finally {
      setBusy(false)
    }
  }

  // The invoice's own link — the same route as the Payment tab / saved invoice
  // (POST /invoices/:id/payment-link: finalises a Draft, then gets-or-mints the
  // one link Printshop keeps for that invoice, for what is still owed).
  async function generateForInvoice() {
    const inv = pickedInvoice
    if (!inv) return
    setBusy(true); setError(''); setFresh(null)
    try {
      const d = await printshop.invoices.makePaymentLink(inv.id)
      if (!d?.url) throw new Error('Printshop did not return a link for this invoice.')
      const made = {
        id: `inv-${inv.id}`,
        url: d.url,
        amount: Number(d.amount) || owedOf(inv),
        currency: d.currency || inv.currency || 'USD',
        description: `invoice ${d.invoice_number || inv.invoice_number}`,
        created_at: new Date().toISOString(),
        status: 'active',
      }
      setFresh(made)
      try { await copyText(d.url); notify?.(`Payment link for ${d.invoice_number || inv.invoice_number} copied`, 'success') } catch { /* shown below */ }
      await lead.reloadSilent?.()   // a Draft was finalised to Sent
    } catch (e) {
      setError(e?.message || 'The invoice payment link could not be created.')
    } finally {
      setBusy(false)
    }
  }

  async function copy(url) {
    try { await copyText(url); notify?.('Link copied', 'success') }
    catch { notify?.('Could not copy — select the link and copy it', 'error') }
  }

  async function sendToChat(l) {
    try {
      await api.post('/api/meta/send', {
        conversationId,
        text: `Here is your secure payment link for ${money(l.amount, l.currency)}${l.description ? ` (${l.description})` : ''}:\n${l.url}`,
        clientTs: Date.now(),
        clientId: `paylink-${l.linkId || l.id}${String(l.id || '').startsWith('inv-') ? `-${Date.now()}` : ''}`,
      })
      notify?.('Payment link sent to the chat', 'success')
      onLinkSent?.(l.url)
    } catch (e) { notify?.(e?.message || 'Could not send the link', 'error') }
  }

  // Jo link "Payment Link" khane me dikhe: abhi bana hua, warna (alwaysShowLink me) sab se taaza.
  const byNewest = (a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0)
  // Sirf ACTIVE link bheja/copy ho sakta hai. Sab se taaza link paid/expired ho to us ka haal dikhao,
  // Copy / Send nahi (purana paid link dobara bhejna = customer do baar pay kar sakta hai).
  const newestAny = alwaysShowLink ? [latestLink, ...links].filter((l) => l?.url).sort(byNewest)[0] || null : null
  const newestActive = newestAny && (!newestAny.status || newestAny.status === 'active') ? newestAny : null
  // "For invoice" chosen: only the invoice's own link is offered to copy/send — an
  // older standalone link here is exactly what lands money with no invoice.
  const shown = fresh || (forInvoice ? null : newestActive)
  const staleNewest = !shown && !forInvoice && newestAny ? newestAny : null

  const chip = (s) => ({
    paid: 'bg-emerald-100 text-emerald-700',
    active: 'bg-amber-100 text-amber-700',
    expired: 'bg-slate-100 text-slate-500',
  }[s] || 'bg-slate-100 text-slate-500')

  return (
    <div className="rounded-lg border border-slate-200">
      <div className="border-b border-slate-200 px-3 py-2">
        <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Generate payment link</h4>
        <p className="mt-0.5 text-[10px] text-slate-400">
          Fixed amount, paid on the Decoinks pay page (card, Apple/Google Pay, PayPal). The payment is recorded in Printshop.
        </p>
      </div>

      <div className="space-y-2.5 p-3">
        {received && (
          <div className="flex items-start justify-between gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2">
            <div className="text-[12px] text-emerald-800">
              <b>✓ Payment received — {money(received.amount, received.currency)}</b>
              <div className="text-[11px]">
                {[received.payment_number, received.payment_method, received.received_from_name && `from ${received.received_from_name}`, when(received.paid_at)].filter(Boolean).join(' · ')}
                {' '}— saved in Printshop Payments.
              </div>
            </div>
            <button onClick={() => setReceived(null)} className="text-[12px] text-emerald-600 hover:text-emerald-800">✕</button>
          </div>
        )}

        {/* Customer */}
        <div>
          <span className={label}>Customer</span>
          {customer ? (
            <div className="flex items-center justify-between rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1.5">
              <span className="truncate text-[12px] font-semibold text-slate-800">{customer.name}</span>
              <span className="shrink-0 text-[10px] font-semibold text-emerald-700">✓ {customer.customer_number}</span>
            </div>
          ) : (
            <>
              <input className={input} placeholder="Customer name" value={name}
                     onChange={(e) => { touched.current = true; setName(e.target.value) }} />
              <p className="mt-1 text-[10px] text-amber-700">
                Not in Printshop yet — the customer is created automatically when you generate the link.
              </p>
            </>
          )}
        </div>

        {/* What the link is for: an open invoice (default when there is one), or a standalone amount */}
        {openInvoices.length > 0 && (
          <div data-testid="paylink-for">
            <span className={label}>Link for</span>
            <div className="space-y-1.5">
              <label className={`flex cursor-pointer items-start gap-2 rounded-md border px-2.5 py-1.5 ${forInvoice ? 'border-emerald-300 bg-emerald-50/60' : 'border-slate-200'}`}>
                <input type="radio" className="mt-0.5" name={`paylink-for-${conversationId}`} checked={forInvoice}
                       onChange={() => { setMode('invoice'); setFresh(null); setError('') }} />
                <span className="min-w-0 flex-1 text-[12px] text-slate-800">
                  {openInvoices.length === 1 || !forInvoice ? (
                    <>For invoice <b>{pickedInvoice?.invoice_number}</b> ({money(owedOf(pickedInvoice), pickedInvoice?.currency)}{pickedInvoice?.status ? ` · ${pickedInvoice.status}` : ''})</>
                  ) : (
                    <span className="flex flex-wrap items-center gap-1.5">For invoice
                      <select className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[12px]" value={pickedInvoice?.id || ''}
                              onChange={(e) => { setInvPick(e.target.value); setFresh(null) }}>
                        {openInvoices.map((i) => <option key={i.id} value={i.id}>{i.invoice_number} — {money(owedOf(i), i.currency)}{i.status ? ` · ${i.status}` : ''}</option>)}
                      </select>
                    </span>
                  )}
                  <span className="block text-[10px] text-slate-500">The payment lands on the invoice itself — it becomes Paid and the sales order can follow.</span>
                </span>
              </label>
              <label className={`flex cursor-pointer items-start gap-2 rounded-md border px-2.5 py-1.5 ${!forInvoice ? 'border-emerald-300 bg-emerald-50/60' : 'border-slate-200'}`}>
                <input type="radio" className="mt-0.5" name={`paylink-for-${conversationId}`} checked={!forInvoice}
                       onChange={() => { setMode('standalone'); setFresh(null); setError('') }} />
                <span className="min-w-0 flex-1 text-[12px] text-slate-800">
                  Standalone amount
                  <span className="block text-[10px] text-slate-500">Not tied to an invoice — link the payment to an invoice later.</span>
                </span>
              </label>
            </div>
          </div>
        )}

        {forInvoice ? (
          <>
            <div className="flex items-center justify-between rounded-md bg-slate-50 px-2.5 py-2">
              <span className="text-[11px] font-semibold text-slate-600">Owed on {pickedInvoice?.invoice_number}</span>
              <span className="text-[15px] font-bold text-slate-900">{money(owedOf(pickedInvoice), pickedInvoice?.currency)}</span>
            </div>
            {error && <div className="rounded-md bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-800">{error}</div>}
            <button onClick={generateForInvoice} disabled={busy || !pickedInvoice}
                    className="w-full rounded-md bg-emerald-600 py-2 text-[12px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50">
              {busy ? 'Working…' : `Generate link for ${pickedInvoice?.invoice_number || 'invoice'}`}
            </button>
          </>
        ) : (<>
        {/* Amount */}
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

        <div className="flex items-center justify-between rounded-md bg-slate-50 px-2.5 py-2">
          <span className="text-[11px] font-semibold text-slate-600">Total</span>
          <span className="text-[15px] font-bold text-slate-900">{money(total, currency)}</span>
        </div>

        {error && (
          <div className="rounded-md bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-800">
            {error}
            {onFile && (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <button disabled={busy} onClick={() => generate({ useExisting: onFile })}
                        className="rounded bg-brand-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-brand-700 disabled:opacity-50">
                  Use {onFile.name}{onFile.customer_number ? ` (${onFile.customer_number})` : ''}
                </button>
                <button disabled={busy} onClick={() => generate({ allowDuplicate: true })}
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                  Different person — create new
                </button>
              </div>
            )}
          </div>
        )}

        <button onClick={() => generate()} disabled={busy || !(total > 0) || (!customer && !name.trim())}
                className="w-full rounded-md bg-emerald-600 py-2 text-[12px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50">
          {busy ? 'Working…' : customer ? 'Generate payment link' : 'Create customer & generate link'}
        </button>
        </>)}

        {staleNewest && (
          <div className="rounded-md border border-slate-200 bg-slate-50 p-2.5" data-testid="paylink-stale">
            <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-slate-500">Payment Link</div>
            <p className="text-[12px] text-slate-600">
              The latest link ({money(staleNewest.amount, staleNewest.currency)}) is <b>{staleNewest.status === 'paid' ? 'paid' : String(staleNewest.status || 'not active')}</b>.
              No active link — generate a new one above.
            </p>
            <div className="mt-1.5 flex gap-1.5">
              <button disabled title="No active link" className="flex-1 cursor-not-allowed rounded border border-slate-200 bg-white py-1.5 text-[11px] font-bold text-slate-300">Copy Link</button>
              <button disabled title="No active link" className="flex-1 cursor-not-allowed rounded bg-slate-200 py-1.5 text-[11px] font-bold text-slate-400">Send to Chat</button>
            </div>
          </div>
        )}

        {shown && (
          <div className="rounded-md border border-emerald-300 bg-emerald-50 p-2.5">
            <div className="mb-1 text-[10px] font-bold uppercase tracking-wide text-emerald-700">
              {alwaysShowLink ? 'Payment Link' : `Link ready — ${money(shown.amount, shown.currency)}`}
            </div>
            <input readOnly value={shown.url} onFocus={(e) => e.target.select()} aria-label="Payment link"
                   className="w-full rounded border border-emerald-200 bg-white px-2 py-1 text-[11px]" />
            <div className="mt-1.5 flex gap-1.5">
              <button onClick={() => copy(shown.url)} className="flex-1 rounded border border-emerald-300 bg-white py-1.5 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100">{alwaysShowLink ? 'Copy Link' : 'Copy'}</button>
              <button onClick={() => sendToChat(shown)} className="flex-1 rounded bg-brand-600 py-1.5 text-[11px] font-bold text-white hover:bg-brand-700">Send to Chat</button>
            </div>
          </div>
        )}
      </div>

      {/* Every link for this customer — copy again, and see what has been paid */}
      {links.length > 0 && (
        <div className="border-t border-slate-200">
          <div className="px-3 pt-2 text-[10px] font-bold uppercase tracking-wide text-slate-500">
            Payment links ({links.length}) {active && <span className="font-normal normal-case text-slate-400">· checking for payment…</span>}
          </div>
          <div className="divide-y divide-slate-100">
            {links.map((l) => (
              <div key={l.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2">
                <span className="text-[12px] font-bold text-slate-800">{money(l.amount, l.currency)}</span>
                <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${chip(l.status)}`}>
                  {l.status === 'paid' ? 'Paid' : l.status === 'active' ? 'Unpaid' : l.status}
                </span>
                <span className="min-w-0 flex-1 truncate text-[11px] text-slate-500">
                  {l.status === 'paid'
                    ? [l.payment_number, l.payment_method, when(l.paid_at)].filter(Boolean).join(' · ')
                    : [l.description, when(l.created_at)].filter(Boolean).join(' · ')}
                </span>
                {l.status !== 'paid' && l.url && (
                  <span className="flex shrink-0 gap-1">
                    <button onClick={() => copy(l.url)} className="rounded border border-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">Copy</button>
                    <button onClick={() => sendToChat(l)} className="rounded bg-brand-600 px-2 py-0.5 text-[11px] font-bold text-white hover:bg-brand-700">Send</button>
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
