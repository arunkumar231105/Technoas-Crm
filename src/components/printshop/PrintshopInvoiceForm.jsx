// ============================================================
// Printshop's New Invoice screen, inside the lead panel.
//
// A port of decoinks-frontend/src/pages/NewInvoicePage.tsx. It opens from a
// saved quotation with everything already filled in — customer, addresses, order
// type, every line, shipping, rush, discount, terms — so the agent's job is to
// check it, change what needs changing (payment method, most often) and save.
//
// Saving posts to Printshop's own invoice service, which keeps at most ONE
// invoice per quotation: it creates one if there is none, refreshes an untouched
// draft if there is, and refuses once money has been taken against it. That rule
// is Printshop's and is not second-guessed here.
//
// Differences, all deliberate: no artwork upload cells (artwork comes later), no
// Drive picker, no attachments or activity panels, and Save / Preview / Short
// Invoice instead of the full action bar.
// ============================================================
import { useEffect, useMemo, useRef, useState } from 'react'
import { Package, Plus, Save, Trash2 } from 'lucide-react'
import { printshop } from '../../lib/printshop.js'
import { ApparelStyleSelect } from './ApparelStyleSelect.jsx'

const uid = () => Math.random().toString(36).slice(2, 9)
const cn = (...xs) => xs.filter(Boolean).join(' ')
const fmt = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const todayISO = () => new Date().toISOString().split('T')[0]

// A per-unit RATE is quoted finer than a cent; amounts and totals stay on two.
const rate = (v, empty = '0.00') => {
  if (v === null || v === undefined || v === '') return empty
  const n = Number(v)
  if (!Number.isFinite(n)) return empty
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
}

const CURRENCY_OPTIONS = ['USD - US Dollar', 'CAD - Canadian Dollar', 'GBP - Pound Sterling']
const APPAREL_CATEGORIES = ['T-Shirt', 'Hoodie', 'Sweatshirt', 'Polo Shirt', 'Tank Top', 'Long Sleeve', 'Jacket', 'Cap / Hat', 'Kids Apparel', 'Other']
const GS_SIZES = ['22"x60"', '22"x120"', '24"x60"', '30"x60"']
const GRAMS_PER_LB = 453.59237

const parseTransferSize = (size) => {
  const m = String(size ?? '').match(/([\d.]+)\s*(?:"|in(?:ches)?)?\s*[x×]\s*([\d.]+)/i)
  return m ? { width: m[1], height: m[2] } : { width: '', height: '' }
}
const formatTransferSize = (width, height) =>
  String(width).trim() && String(height).trim() ? `${String(width).trim()}" x ${String(height).trim()}"` : 'DTF Transfer'

// Payment-method values differ across forms (quotes store "Bank Transfer",
// invoices use "bank_transfer"). Normalise known variants on convert; an unknown
// value is returned unchanged so nothing is lost.
const PM_KNOWN = ['cashapp', 'zelle', 'paypal', 'stripe', 'shopify', 'bank_transfer', 'deposit', 'cash', 'other']
const normalizePaymentMethod = (v) => {
  const raw = String(v ?? '').trim()
  if (!raw) return ''
  const map = {
    'bank transfer': 'bank_transfer', bank_transfer: 'bank_transfer',
    paypal: 'paypal', zelle: 'zelle', stripe: 'stripe', shopify: 'shopify',
    'cash app': 'cashapp', cash_app: 'cashapp', cashapp: 'cashapp',
    cash: 'cash', other: 'other',
  }
  return map[raw.toLowerCase()] ?? raw
}

function calculateItemsTotal(orderType, apparelItems, gangsheetItems, transferItems) {
  if (orderType === 'apparel') {
    return apparelItems.reduce((s, r) => s + Math.max(r.qty * r.unitPrice - Number(r.lineDiscount || 0), 0), 0)
  }
  if (orderType === 'gangsheet') return gangsheetItems.reduce((s, r) => s + r.qtySheets * r.pricePerSheet, 0)
  return transferItems.reduce((s, r) => s + r.qty * r.unitPrice, 0)
}

function calculateInvoiceTotals({ itemsTotal, rushCharges, shippingCharges, rushServices, discountType, discountValue, taxPct }) {
  // Subtotal is the item lines only; rush and shipping are added on top of it.
  const subtotal = itemsTotal
  const rawDiscount = discountType === 'percentage' ? subtotal * (discountValue / 100) : discountValue
  const discountAmt = +Math.min(Math.max(rawDiscount, 0), subtotal).toFixed(2)
  const charged = +Math.max(subtotal - discountAmt + rushCharges + shippingCharges + rushServices, 0).toFixed(2)
  const taxAmt = +(charged * (Math.max(taxPct, 0) / 100)).toFixed(2)
  const total = +(charged + taxAmt).toFixed(2)
  return { subtotal, discountAmt, taxAmt, total }
}

export function PrintshopInvoiceForm({
  conversationId, quote, customer, agentName, savedInvoice, onSaved, onPreview, notify,
}) {
  const [invoiceStatus, setInvoiceStatus] = useState(savedInvoice?.status || 'Draft')
  const [invoiceDate, setInvoiceDate] = useState(todayISO())
  const [dueDate, setDueDate] = useState('')
  const [quoteText, setQuoteText] = useState('')
  const [customerId, setCustomerId] = useState('')
  const [customerText, setCustomerText] = useState('')
  const [agentText, setAgentText] = useState(agentName || '')

  const [orderType, setOrderType] = useState('apparel')
  const [apparelItems, setApparelItems] = useState([])
  const [gangsheetItems, setGangsheetItems] = useState([])
  const [transferItems, setTransferItems] = useState([])

  const [internalNotes, setInternalNotes] = useState('')
  const [customerNotes, setCustomerNotes] = useState('')

  const [rushCharges, setRushCharges] = useState(0)
  const [shippingCharges, setShippingCharges] = useState(0)
  const [rushServices, setRushServices] = useState(0)
  const [discountType, setDiscountType] = useState('percentage')
  const [discountValue, setDiscountValue] = useState(0)
  const [taxPct, setTaxPct] = useState(0)

  const [billingEmail, setBillingEmail] = useState('')
  const [contactNumber, setContactNumber] = useState('')
  const [billingAddress, setBillingAddress] = useState('')
  const [shippingAddress, setShippingAddress] = useState('')

  const [paymentTerms, setPaymentTerms] = useState('Advance')
  const [paymentMethod, setPaymentMethod] = useState('cash')
  const [currency, setCurrency] = useState('USD - US Dollar')
  const [isPaid, setIsPaid] = useState(false)
  // Printshop locks the rates when the source quotation is Approved: the price
  // the customer accepted is not editable on the invoice.
  const [ratesLocked, setRatesLocked] = useState(false)
  const [saving, setSaving] = useState(false)

  /* ── Pre-populate from the quotation, exactly as Printshop's screen does ── */
  const hydratedFrom = useRef(null)
  useEffect(() => {
    if (!quote || hydratedFrom.current === quote.id) return
    hydratedFrom.current = quote.id

    if (quote.status === 'Approved') setRatesLocked(true)
    setCustomerId(quote.customer_id || '')
    const name = quote.customer_name ?? quote.supplier_name ?? quote.company_name ?? ''
    if (name) setCustomerText(name)
    if (quote.billing_email) setBillingEmail(quote.billing_email)
    if (quote.contact_number) setContactNumber(quote.contact_number)
    if (quote.billing_address) setBillingAddress(quote.billing_address)
    if (quote.shipping_address) setShippingAddress(quote.shipping_address)
    if (quote.quote_number) setQuoteText(quote.quote_number)
    if (quote.order_type) setOrderType(quote.order_type)
    if (quote.notes) setInternalNotes(quote.notes)
    if (quote.customer_notes) setCustomerNotes(quote.customer_notes)
    if (quote.estimated_shipping) setShippingCharges(Number(quote.estimated_shipping))
    if (quote.rush_services) setRushServices(Number(quote.rush_services))
    if (quote.payment_method) setPaymentMethod(normalizePaymentMethod(quote.payment_method))
    // The invoice defaults to Advance (this is an advance-first shop). The quote
    // form's own default is "Due on Receipt", so only carry the quote's terms over
    // when the user deliberately picked something else there — otherwise keep Advance.
    if (quote.payment_terms && quote.payment_terms !== 'Due on Receipt') setPaymentTerms(quote.payment_terms)
    if (quote.currency) {
      const match = CURRENCY_OPTIONS.find((c) => c.startsWith(`${quote.currency} `))
      if (match) setCurrency(match)
    }
    if (quote.discount_pct) { setDiscountType('percentage'); setDiscountValue(Number(quote.discount_pct)) }
    else if (quote.discount_amt && Number(quote.discount_amt) > 0) {
      setDiscountType('fixed'); setDiscountValue(Number(quote.discount_amt))
    }
    if (quote.tax_pct) setTaxPct(Number(quote.tax_pct))

    const items = quote.items ?? []
    if (quote.order_type === 'apparel') {
      setApparelItems(items.map((it) => ({
        id: uid(), category: it.category || 'T-Shirt', description: it.description || it.item || '',
        color: it.colors || it.color || '', sizes: it.sizes || it.size || '',
        qty: Number(it.qty) || 1, unitPrice: Number(it.unit_price) || 0,
        styleId: it.catalog_style_id ?? undefined, colorId: it.catalog_color_id ?? undefined,
        sizeId: it.catalog_size_id ?? undefined, sku: it.catalog_sku ?? undefined,
        styleCode: it.model ?? undefined, brand: it.brand ?? undefined,
        productImage: it.product_image ?? null, styleDescription: it.style_description ?? null,
        lineDiscount: Number(it.line_discount) || 0, taxCode: it.tax_code ?? '',
      })))
    } else if (quote.order_type === 'dtf') {
      setTransferItems(items.map((it) => ({
        id: uid(), ...parseTransferSize(it.sizes || it.size || it.description),
        qty: Number(it.qty) || 1, unitPrice: Number(it.unit_price) || 0,
        artworkName: it.description && !/^(DTF Transfer|\d.*x)/i.test(it.description) ? it.description : 'DTF Transfer',
        artworkNo: it.artwork_no ?? '',
      })))
    } else if (quote.order_type === 'gangsheet') {
      setGangsheetItems(items.map((it) => ({
        id: uid(), size: it.size || it.description || '22"x60"',
        numArtworks: Number(it.artwork_count) || 0,
        qtySheets: Number(it.qty) || 1,
        pricePerSheet: Number(it.unit_price) || 18,
      })))
    }
  }, [quote])

  // A direct invoice — no quotation behind it. Fill the customer the same way
  // picking one on Printshop's invoice screen would: name, contacts, and the
  // billing/shipping addresses off the saved customer record.
  const custHydrated = useRef(null)
  useEffect(() => {
    if (quote || !customer || custHydrated.current === customer.id) return
    custHydrated.current = customer.id
    setCustomerId(customer.id || '')
    setCustomerText(customer.name || '')
    setBillingEmail(customer.email || '')
    setContactNumber(customer.company_phone_number || customer.phone || customer.mobile_number || '')
    const addrs = Array.isArray(customer.addresses) ? customer.addresses : []
    const line = (a) => a ? [a.line1, a.line2, a.city, a.state, a.zipcode, a.country].map((v) => String(v ?? '').trim()).filter(Boolean).join(', ') : ''
    const bill = addrs.find((a) => a.address_type === 'billing') || {}
    const ship = addrs.find((a) => a.address_type === 'shipping') || {}
    if (line(bill)) setBillingAddress(line(bill))
    if (line(ship)) setShippingAddress(line(ship))
    else if (line(bill)) setShippingAddress(line(bill))
  }, [quote, customer])


  // Catalog rows carry stable BlankTex ids. Bring the live colour/size/SKU lists
  // back so the agent can still change them, without touching the snapshot.
  useEffect(() => {
    const missing = apparelItems.filter((i) => i.styleId && !i.availableColors)
    if (!missing.length) return
    let cancelled = false
    // Ek hi style ki kai rows pehle utni hi ALAG requests bhejti thi (10 rows = 10 same
    // calls ek saath), jo browser ke 6-connection budget ko kha kar poora panel atka
    // deti thi. Ab ek style = ek request; sab rows wahi promise share karti hain.
    const inFlight = {}
    const styleOnce = (id) => (inFlight[id] ||= printshop.catalog.get(id))
    Promise.all(missing.map(async (item) => {
      try {
        const style = await styleOnce(item.styleId)
        const color = style.colors?.find((v) => v.style_color_id === item.colorId)
        const size = style.sizes?.find((v) => v.style_size_id === item.sizeId)
        const variant = style.variants?.find((v) => v.style_color_id === item.colorId && v.style_size_id === item.sizeId)
        return { id: item.id, patch: {
          description: item.description || style.name,
          styleCode: item.styleCode || style.sku,
          brand: item.brand || style.brand,
          productImage: item.productImage || style.image_url,
          styleDescription: item.styleDescription || style.description,
          availableColors: style.colors ?? [], availableSizes: style.sizes ?? [], availableVariants: style.variants ?? [],
          color: item.color || color?.display_name || '',
          sizes: item.sizes || size?.size_name || '',
          sku: item.sku || variant?.sku_code || '',
        } }
      } catch { return null }
    })).then((results) => {
      if (cancelled) return
      setApparelItems((prev) => prev.map((item) => {
        const hit = results.find((r) => r?.id === item.id)
        return hit ? { ...item, ...hit.patch } : item
      }))
    })
    return () => { cancelled = true }
  }, [apparelItems])

  /* ── Rows ── */
  const updateApparelItem = (id, patch) => setApparelItems((p) => p.map((r) => r.id === id ? { ...r, ...patch } : r))
  const updateGangsheetItem = (id, patch) => setGangsheetItems((p) => p.map((r) => r.id === id ? { ...r, ...patch } : r))
  const updateTransferItem = (id, patch) => setTransferItems((p) => p.map((r) => r.id === id ? { ...r, ...patch } : r))

  const addApparelItem = () => setApparelItems((p) => [...p, { id: uid(), category: 'T-Shirt', description: '', color: '', sizes: '', qty: 1, unitPrice: 0, lineDiscount: 0 }])
  const addGangsheetItem = () => setGangsheetItems((p) => [...p, { id: uid(), size: '22"x60"', numArtworks: 1, qtySheets: 1, pricePerSheet: 18 }])
  const addTransferItem = () => setTransferItems((p) => [...p, { id: uid(), artworkName: 'DTF Transfer', artworkNo: '', width: '', height: '', qty: 1, unitPrice: 0 }])

  const linkStyleToRow = (rowId, style) => {
    setApparelItems((prev) => prev.map((item) => {
      if (item.id !== rowId) return item
      const colour = style.colors?.find((c) => c.display_name.toLowerCase() === (item.color || '').trim().toLowerCase())
      const size = style.sizes?.find((z) => z.size_name.toLowerCase() === (item.sizes || '').trim().toLowerCase())
      const variant = style.variants?.find((v) => v.style_color_id === colour?.style_color_id && v.style_size_id === size?.style_size_id)
      return {
        ...item,
        styleId: style.id, styleCode: style.sku, brand: style.brand,
        productImage: style.image_url ?? item.productImage,
        styleDescription: style.description ?? item.styleDescription,
        // The picked style's BlankTex name is the item — it replaces the guess.
        description: style.name || item.description,
        availableColors: style.colors ?? [], availableSizes: style.sizes ?? [], availableVariants: style.variants ?? [],
        colorId: colour?.style_color_id, sizeId: size?.style_size_id,
        color: colour?.display_name ?? item.color, sizes: size?.size_name ?? item.sizes,
        sku: variant?.sku_code ?? item.sku,
      }
    }))
  }
  const selectApparelColor = (row, colorId) => {
    const color = row.availableColors?.find((v) => v.style_color_id === colorId)
    const sku = row.availableVariants?.find((v) => v.style_color_id === colorId && v.style_size_id === row.sizeId)
    updateApparelItem(row.id, { colorId, color: color?.display_name ?? '', sku: sku?.sku_code ?? '' })
  }
  const selectApparelSize = (row, sizeId) => {
    const size = row.availableSizes?.find((v) => v.style_size_id === sizeId)
    const sku = row.availableVariants?.find((v) => v.style_size_id === sizeId && v.style_color_id === row.colorId)
    updateApparelItem(row.id, { sizeId, sizes: size?.size_name ?? '', sku: sku?.sku_code ?? '' })
  }

  /* ── Totals ── */
  const invoiceUnitWeightG = (row) =>
    Number(row.availableSizes?.find((z) => z.style_size_id === row.sizeId)?.size_spec?.garment_weight_g) || 0
  const apparelWeightLbs = +(apparelItems.reduce((s, r) => s + invoiceUnitWeightG(r) * r.qty, 0) / GRAMS_PER_LB).toFixed(2)
  const itemsTotal = useMemo(
    () => calculateItemsTotal(orderType, apparelItems, gangsheetItems, transferItems),
    [orderType, apparelItems, gangsheetItems, transferItems])
  const { subtotal, discountAmt, taxAmt, total } = useMemo(
    () => calculateInvoiceTotals({ itemsTotal, rushCharges, shippingCharges, rushServices, discountType, discountValue, taxPct }),
    [itemsTotal, rushCharges, shippingCharges, rushServices, discountType, discountValue, taxPct])
  const totalQty = orderType === 'apparel' ? apparelItems.reduce((s, r) => s + r.qty, 0)
    : orderType === 'gangsheet' ? gangsheetItems.reduce((s, r) => s + r.qtySheets, 0)
    : transferItems.reduce((s, r) => s + r.qty, 0)
  const totalArtworks = orderType === 'gangsheet' ? gangsheetItems.reduce((s, r) => s + r.numArtworks, 0)
    : orderType === 'dtf' ? transferItems.length : 0

  /* ── Save — the identical payload Printshop's own screen builds ── */
  const buildItemsPayload = () => {
    if (orderType === 'gangsheet') {
      return gangsheetItems.map((row, i) => ({
        description: row.size, qty: row.qtySheets, unit_price: row.pricePerSheet,
        amount: row.qtySheets * row.pricePerSheet, artwork_count: row.numArtworks, sort_order: i,
      }))
    }
    if (orderType === 'apparel') {
      return apparelItems.map((row, i) => ({
        description: row.description, category: row.category, qty: row.qty, unit_price: row.unitPrice,
        amount: Math.max(row.qty * row.unitPrice - Number(row.lineDiscount || 0), 0),
        artwork_count: 0, sizes: row.sizes || null, colors: row.color || null, sort_order: i,
        catalog_style_id: row.styleId || null, catalog_color_id: row.colorId || null,
        catalog_size_id: row.sizeId || null, catalog_sku: row.sku || null,
        brand: row.brand || null, model: row.styleCode || null,
        product_image: row.productImage || null, style_description: row.styleDescription || null,
        line_discount: Number(row.lineDiscount) || 0, tax_code: row.taxCode || null,
      }))
    }
    return transferItems.map((row, i) => ({
      description: row.artworkName || 'DTF Transfer', qty: row.qty, unit_price: row.unitPrice,
      amount: row.qty * row.unitPrice, artwork_count: 0, sort_order: i,
      sizes: formatTransferSize(row.width, row.height),
      width_in: String(row.width).trim() ? Number(row.width) : null,
      height_in: String(row.height).trim() ? Number(row.height) : null,
      artwork_no: row.artworkNo || null,
    }))
  }

  const save = async (thenPreview = null) => {
    if (saving) return
    if (!customerId && !customerText) { notify?.('Select a customer before saving', 'error'); return }
    setSaving(true)
    try {
      const invoice = await printshop.invoices.create(conversationId, {
        customer_id: customerId || null,
        quote_id: quote?.id || null,
        notes: internalNotes || null,
        customer_notes: customerNotes || null,
        sales_agent_name: agentText || null,
        issue_date: invoiceDate || null,
        due_date: dueDate || null,
        subtotal, discount_amt: discountAmt, tax_amt: taxAmt, tax_pct: taxPct,
        customer_name: customerText || null,
        billing_email: billingEmail || null,
        contact_number: contactNumber || null,
        billing_address: billingAddress || null,
        shipping_address: shippingAddress || null,
        order_type: orderType,
        items: buildItemsPayload(),
        payment_terms: paymentTerms || null,
        payment_method: paymentMethod || null,
        mark_paid: isPaid,
        currency: currency.split(' - ')[0] || 'USD',
        // Printshop's invoice service totals ONE rush figure:
        //   resolvedRush = rush_charges ?? rush_services ?? quote.rush_services
        // and it stores that in rush_charges while storing rush_services
        // separately — which the printed summary then lists as its own line.
        // So sending both (as its own screen does) either drops one from the
        // total — a quote's $25 rush arrived as $0 on the invoice — or prints it
        // twice. Sending the combined figure in the field that is actually
        // totalled makes the stored total match what this form shows and leaves
        // exactly one rush line on the document.
        rush_charges: +(rushCharges + rushServices).toFixed(2),
        rush_services: 0,
        shipping_charges: shippingCharges,
        discount_type: discountType,
        discount_value: discountValue,
      })
      setInvoiceStatus(invoice.status || 'Draft')
      onSaved?.(invoice)
      notify?.(`Invoice ${invoice.invoice_number} saved in Printshop`, 'success')
      if (thenPreview) onPreview?.(invoice, thenPreview)
    } catch (e) {
      notify?.(e?.message || 'Invoice could not be saved', 'error')
    } finally { setSaving(false) }
  }

  return (
    <div className="ni-page ps-embedded">
      <div className="ni-header">
        <div>
          <h2 className="ni-page-title">{savedInvoice ? 'Invoice' : 'New Invoice'}</h2>
          {quote?.quote_number && (
            <p style={{ fontSize: 12, color: '#64748b', margin: '4px 0 0' }}>
              From quotation <strong>{quote.quote_number}</strong> — check it, change what needs changing, then save.
            </p>
          )}
        </div>
        <div className="ni-header-actions">
          <button className="lb-action-btn" onClick={() => save('long')} disabled={saving}>👁 Save &amp; Preview</button>
          <button className="lb-action-btn" onClick={() => save('short')} disabled={saving}>🧾 Save &amp; Short Invoice</button>
          <button className="lb-action-btn lb-action-primary" onClick={() => save(null)} disabled={saving} style={{ gap: 6 }}>
            <Save size={14} /> {saving ? 'Saving…' : 'Save Invoice'}
          </button>
        </div>
      </div>

      {/* ── INFO BAR ── */}
      <div className="ni-info-bar">
        <div className="ni-info-cell">
          <span className="ni-info-label">Invoice #</span>
          <div className="ni-invoice-number-row">
            <strong className="ni-info-val ni-teal">{savedInvoice?.invoice_number || 'AUTO-GENERATED'}</strong>
            <span className="ni-badge ni-badge-yellow">{invoiceStatus}</span>
          </div>
        </div>
        <div className="ni-info-cell ni-info-cell-field">
          <span className="ni-info-label">Quote</span>
          <input className="ni-info-select" value={quoteText} placeholder="Quote #" readOnly />
        </div>
        <div className="ni-info-cell ni-info-cell-field">
          <span className="ni-info-label">Invoice Date</span>
          <input type="date" className="ni-date-input" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
        </div>
        <div className="ni-info-cell ni-info-cell-field">
          <span className="ni-info-label">Due Date</span>
          <input type="date" className="ni-date-input" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </div>
        <div className="ni-info-cell ni-info-cell-field">
          <span className="ni-info-label">Customer</span>
          <input className="ni-info-select" value={customerText} onChange={(e) => setCustomerText(e.target.value)} disabled={ratesLocked} />
        </div>
        <div className="ni-info-cell ni-info-cell-field">
          <span className="ni-info-label">Sales Agent</span>
          <input className="ni-info-select ni-agent-dropdown" value={agentText} placeholder="Agent name" onChange={(e) => setAgentText(e.target.value)} />
        </div>
        <div className="ni-info-cell">
          <span className="ni-info-label">Payment Status</span>
          <span className={cn('ni-badge', isPaid ? 'ni-badge-green' : 'ni-badge-red')}>{isPaid ? 'Paid' : 'Unpaid'}</span>
        </div>
        <div className="ni-info-cell">
          <span className="ni-info-label">Outstanding Balance</span>
          <strong className="ni-info-val ni-balance-val">${fmt(isPaid ? 0 : total)}</strong>
        </div>
      </div>

      {/* ── ORDER TYPE ── */}
      <div className={cn('ni-type-selector', quote && 'ni-type-selector-locked')}>
        <span className="ni-type-label">Order Type</span>
        <div className="ni-type-pills">
          {['apparel', 'gangsheet', 'dtf'].map((o) => (
            <button key={o} className={cn('ni-type-pill', orderType === o && 'ni-type-pill-active')}
              disabled={Boolean(quote)} onClick={() => setOrderType(o)}>
              {o === 'apparel' && 'Custom Printed Apparel'}
              {o === 'gangsheet' && 'DTF Gangsheet'}
              {o === 'dtf' && 'DTF Transfers'}
            </button>
          ))}
        </div>
      </div>

      <div className="ni-layout">
        <main className="ni-main">
          {/* 1. Customer / Address */}
          <div className="ni-card ni-section">
            <div className="ni-section-heading"><span className="ni-section-num">1</span><h3>Customer / Address</h3></div>
            <div className="ni-address-grid">
              <div className="ni-address-block">
                <p className="ni-addr-block-title">Customer Info</p>
                <input className="al-input" style={{ fontSize: 13, marginBottom: 4 }} value={customerText}
                  onChange={(e) => setCustomerText(e.target.value)} disabled={ratesLocked} placeholder="Customer name..." />
                <input className="al-input" type="email" style={{ fontSize: 13, marginBottom: 4 }} value={billingEmail}
                  onChange={(e) => setBillingEmail(e.target.value)} disabled={ratesLocked} placeholder="Email address (optional)" />
                <input className="al-input" style={{ fontSize: 13 }} value={contactNumber}
                  onChange={(e) => setContactNumber(e.target.value)} disabled={ratesLocked} placeholder="Phone / WhatsApp (optional)" />
              </div>
              <div className="ni-address-block">
                <p className="ni-addr-block-title">Billing Address</p>
                <textarea className="al-textarea" rows={3} placeholder="Enter billing address..." style={{ fontSize: 13 }}
                  value={billingAddress} onChange={(e) => setBillingAddress(e.target.value)} disabled={ratesLocked} />
              </div>
              <div className="ni-address-block">
                <p className="ni-addr-block-title">Shipping Address</p>
                <textarea className="al-textarea" rows={3} placeholder="Enter shipping address..." style={{ fontSize: 13 }}
                  value={shippingAddress} onChange={(e) => setShippingAddress(e.target.value)} disabled={ratesLocked} />
              </div>
            </div>
          </div>

          {/* 2. Items */}
          <div className="ni-card ni-section">
            <div className="ni-section-heading"><span className="ni-section-num">2</span><h3>Invoice Items</h3></div>

            {ratesLocked && (
              <div className="ni-rates-locked-notice" style={{ background: '#fef9c3', border: '1px solid #fde047', borderRadius: 6, padding: '8px 14px', marginBottom: 12, fontSize: 13, color: '#713f12' }}>
                Rates are locked from the approved quotation. To change rates, revise and re-approve the quotation first.
              </div>
            )}

            {orderType === 'apparel' && (
              <>
                <p className="ni-items-hint">Pick a style on each line — product, colours, sizes and SKU fill in automatically.</p>
                <div className="ni-table-wrap">
                  <table className="ni-table ni-mobile-stack-table ni-catalog-items-table">
                    <thead><tr>
                      <th style={{ width: 36 }}>#</th><th style={{ minWidth: 140 }}>Style</th><th>Category</th>
                      <th>Product <small>Brand | Style</small></th><th>Color</th><th>Size</th><th>SKU</th><th>Qty</th>
                      <th>Unit Price (USD)</th><th>Discount</th><th>Amount (USD)</th><th>Weight</th><th style={{ width: 36 }} />
                    </tr></thead>
                    <tbody>
                      {apparelItems.map((row, i) => (
                        <tr key={row.id}>
                          <td className="ni-od-num" data-label="S.No">{i + 1}</td>
                          <td data-label="Style"><ApparelStyleSelect value={row.styleCode} disabled={ratesLocked} onSelect={(style) => linkStyleToRow(row.id, style)} onError={(m) => notify?.(m, 'error')} /></td>
                          <td data-label="Category"><select className="ni-table-select" disabled={ratesLocked} value={row.category} onChange={(e) => updateApparelItem(row.id, { category: e.target.value })}>{APPAREL_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></td>
                          <td data-label="Product">
                            <div className="nq-quote-product">
                              <div className="nq-quote-product-image">{row.productImage ? <img src={row.productImage} alt={row.description} /> : <Package size={20} />}</div>
                              <div><strong>{row.description || 'Legacy apparel item'}</strong><span>Brand: {row.brand || '—'}</span><span>Style: {row.styleCode || '—'}</span>{row.styleDescription && <small title={row.styleDescription}>{row.styleDescription}</small>}</div>
                            </div>
                          </td>
                          <td data-label="Color">
                            {row.styleId
                              ? <select className="ni-table-select" disabled={ratesLocked} value={row.colorId ?? ''} onChange={(e) => selectApparelColor(row, e.target.value)}><option value="">Select color</option>{(row.availableColors ?? []).map((c) => <option key={c.style_color_id} value={c.style_color_id}>{c.display_name}</option>)}</select>
                              : <input className="ni-table-input" disabled={ratesLocked} value={row.color} onChange={(e) => updateApparelItem(row.id, { color: e.target.value })} />}
                          </td>
                          <td data-label="Size">
                            {row.styleId
                              ? <select className="ni-table-select" disabled={ratesLocked} value={row.sizeId ?? ''} onChange={(e) => selectApparelSize(row, e.target.value)}><option value="">Select size</option>{(row.availableSizes ?? []).map((z) => <option key={z.style_size_id} value={z.style_size_id}>{z.size_name}</option>)}</select>
                              : <input className="ni-table-input" disabled={ratesLocked} value={row.sizes} onChange={(e) => updateApparelItem(row.id, { sizes: e.target.value })} />}
                          </td>
                          <td data-label="SKU"><code className="nq-item-sku">{row.sku || (row.colorId && row.sizeId ? 'No SKU' : 'Select color + size')}</code></td>
                          <td data-label="Qty"><div className="nq-qty-input"><input type="number" className="ni-table-input ni-num-input" min={1} disabled={ratesLocked} value={row.qty} onFocus={(e) => e.target.select()} onChange={(e) => updateApparelItem(row.id, { qty: +e.target.value })} /><span>pcs</span></div></td>
                          <td data-label="Unit Price">
                            {ratesLocked ? <span className="ni-price-locked">${rate(row.unitPrice)}</span>
                              : <div className="ni-price-cell"><span>$</span><input type="number" min={0} step="any" className="ni-price-input" value={row.unitPrice} onFocus={(e) => e.target.select()} onChange={(e) => updateApparelItem(row.id, { unitPrice: +e.target.value })} /></div>}
                          </td>
                          <td data-label="Discount"><div className="ni-price-cell"><span>$</span><input type="number" min={0} step={0.01} className="ni-price-input" disabled={ratesLocked} value={row.lineDiscount ?? 0} onChange={(e) => updateApparelItem(row.id, { lineDiscount: +e.target.value })} /></div></td>
                          <td className="ni-amount" data-label="Amount">${fmt(Math.max(row.qty * row.unitPrice - Number(row.lineDiscount || 0), 0))}</td>
                          <td data-label="Weight">{invoiceUnitWeightG(row) ? `${(invoiceUnitWeightG(row) * row.qty / GRAMS_PER_LB).toFixed(2)} lbs` : '—'}</td>
                          <td data-label="Action"><button className="ni-del-btn" onClick={() => setApparelItems((p) => p.filter((r) => r.id !== row.id))}><Trash2 size={13} /></button></td>
                        </tr>
                      ))}
                      {apparelItems.length === 0 && <tr><td colSpan={13} style={{ textAlign: 'center', color: '#94a3b8', padding: '26px 0' }}>No items — click "Add Item", then pick a style on the row.</td></tr>}
                    </tbody>
                    <tfoot><tr className="live-summary-row">
                      <td colSpan={6}><span className="live-summary-title">Apparel Summary</span></td>
                      <td><div className="live-summary-stat"><span>Total Qty</span><strong>{totalQty}</strong></div></td>
                      <td><div className="live-summary-stat"><span>Total Weight</span><strong>{apparelWeightLbs ? `${apparelWeightLbs} lbs` : '—'}</strong></div></td>
                      <td></td>
                      <td><div className="live-summary-stat live-summary-total"><span>Section Total</span><strong>${fmt(itemsTotal)}</strong></div></td>
                      <td colSpan={3}></td>
                    </tr></tfoot>
                  </table>
                </div>
                <button className="ni-add-row-btn" onClick={addApparelItem} disabled={ratesLocked}><Plus size={13} /> Add Item</button>
              </>
            )}

            {orderType === 'gangsheet' && (
              <>
                <div className="ni-table-wrap">
                  <table className="ni-table ni-mobile-stack-table">
                    <thead><tr>
                      <th style={{ width: 36 }}>#</th><th>Gangsheet Size</th><th>No. Artworks</th><th>Qty Sheets</th>
                      <th>Unit Price (USD)</th><th>Total Amount (USD)</th><th style={{ width: 36 }} />
                    </tr></thead>
                    <tbody>
                      {gangsheetItems.map((row, i) => (
                        <tr key={row.id}>
                          <td className="ni-od-num" data-label="S.No">{i + 1}</td>
                          <td data-label="Gangsheet Size">
                            {GS_SIZES.includes(row.size) ? (
                              <select className="ni-table-select" value={row.size} onChange={(e) => updateGangsheetItem(row.id, { size: e.target.value === '__custom__' ? '' : e.target.value })}>
                                {GS_SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
                                <option value="__custom__">Custom...</option>
                              </select>
                            ) : (
                              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                <input className="ni-table-input" style={{ width: 88 }} placeholder='e.g. 36"x60"' value={row.size} onChange={(e) => updateGangsheetItem(row.id, { size: e.target.value })} autoFocus />
                                <button type="button" title="Back to list" onClick={() => updateGangsheetItem(row.id, { size: '22"x60"' })} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94A3B8', fontSize: 13, lineHeight: 1 }}>✕</button>
                              </div>
                            )}
                          </td>
                          <td data-label="No. Artworks"><input type="number" className="ni-table-input ni-num-input" min={0} value={row.numArtworks} onChange={(e) => updateGangsheetItem(row.id, { numArtworks: +e.target.value })} /></td>
                          <td data-label="Qty Sheets"><input type="number" className="ni-table-input ni-num-input" min={1} value={row.qtySheets} onChange={(e) => updateGangsheetItem(row.id, { qtySheets: +e.target.value })} /></td>
                          <td data-label="Price / Sheet">
                            {ratesLocked ? <span className="ni-price-locked">${rate(row.pricePerSheet)}</span>
                              : <div className="ni-price-cell"><span>$</span><input type="number" min={0} step="any" className="ni-price-input" value={row.pricePerSheet} onChange={(e) => updateGangsheetItem(row.id, { pricePerSheet: +e.target.value })} /></div>}
                          </td>
                          <td className="ni-amount" data-label="Amount">${fmt(row.qtySheets * row.pricePerSheet)}</td>
                          <td data-label="Action"><button className="ni-del-btn" onClick={() => setGangsheetItems((p) => p.filter((r) => r.id !== row.id))}><Trash2 size={13} /></button></td>
                        </tr>
                      ))}
                      {gangsheetItems.length === 0 && <tr><td colSpan={7} style={{ textAlign: 'center', color: '#94a3b8', padding: '18px 0' }}>No sheets — click "Add Item" below.</td></tr>}
                    </tbody>
                    <tfoot><tr className="live-summary-row">
                      <td colSpan={2}><span className="live-summary-title">Gangsheet Summary</span></td>
                      <td><div className="live-summary-stat"><span>Total Artworks</span><strong>{totalArtworks}</strong></div></td>
                      <td><div className="live-summary-stat"><span>Total Sheets</span><strong>{totalQty}</strong></div></td>
                      <td></td>
                      <td><div className="live-summary-stat live-summary-total"><span>Section Total</span><strong>${fmt(itemsTotal)}</strong></div></td>
                      <td></td>
                    </tr></tfoot>
                  </table>
                </div>
                <button className="ni-add-item-btn" onClick={addGangsheetItem}><Plus size={13} /> Add Item</button>
              </>
            )}

            {orderType === 'dtf' && (
              <>
                <div className="ni-table-wrap">
                  <table className="ni-table ni-mobile-stack-table">
                    <thead><tr>
                      <th style={{ width: 36 }}>#</th><th>Artwork Name <small>Artwork No.</small></th>
                      <th>Size (in) <small>W × H</small></th><th>Size</th><th>Qty</th>
                      <th>Unit Price (USD)</th><th>Amount (USD)</th><th>Tax</th><th>Total (USD)</th><th style={{ width: 36 }} />
                    </tr></thead>
                    <tbody>
                      {transferItems.map((row, i) => (
                        <tr key={row.id}>
                          <td className="ni-od-num" data-label="S.No">{i + 1}</td>
                          <td data-label="Artwork Name"><div className="ni-transfer-name"><input className="ni-table-input" disabled={ratesLocked} value={row.artworkName ?? ''} onChange={(e) => updateTransferItem(row.id, { artworkName: e.target.value })} placeholder="Artwork name" /><input className="ni-table-input ni-artwork-no-input" disabled={ratesLocked} value={row.artworkNo ?? ''} onChange={(e) => updateTransferItem(row.id, { artworkNo: e.target.value })} placeholder={`AW-TF-${String(i + 1).padStart(3, '0')}`} /></div></td>
                          <td data-label="Size (in)"><div className="ni-transfer-size"><input type="number" min={0} step="any" className="ni-table-input ni-num-input" disabled={ratesLocked} value={row.width} onChange={(e) => updateTransferItem(row.id, { width: e.target.value })} placeholder="W" /><span>×</span><input type="number" min={0} step="any" className="ni-table-input ni-num-input" disabled={ratesLocked} value={row.height} onChange={(e) => updateTransferItem(row.id, { height: e.target.value })} placeholder="H" /></div></td>
                          <td data-label="Size"><strong>{formatTransferSize(row.width, row.height)}</strong></td>
                          <td data-label="Qty"><div className="nq-qty-input"><input type="number" className="ni-table-input ni-num-input" min={1} disabled={ratesLocked} value={row.qty} onChange={(e) => updateTransferItem(row.id, { qty: +e.target.value })} /><span>pcs</span></div></td>
                          <td data-label="Unit Price">
                            {ratesLocked ? <span className="ni-price-locked">${rate(row.unitPrice)}</span>
                              : <div className="ni-price-cell"><span>$</span><input type="number" min={0} step="any" className="ni-price-input" value={row.unitPrice} onChange={(e) => updateTransferItem(row.id, { unitPrice: +e.target.value })} /></div>}
                          </td>
                          <td className="ni-amount" data-label="Amount">${fmt(row.qty * row.unitPrice)}</td>
                          <td data-label="Tax">{fmt(taxPct)}%</td>
                          <td className="ni-amount" data-label="Total">${fmt(row.qty * row.unitPrice * (1 + taxPct / 100))}</td>
                          <td data-label="Action"><button className="ni-del-btn" onClick={() => setTransferItems((p) => p.filter((r) => r.id !== row.id))}><Trash2 size={13} /></button></td>
                        </tr>
                      ))}
                      {transferItems.length === 0 && <tr><td colSpan={10} style={{ textAlign: 'center', color: '#94a3b8', padding: '18px 0' }}>No transfers — click "Add Item" below.</td></tr>}
                    </tbody>
                    <tfoot><tr className="live-summary-row">
                      <td colSpan={3}><span className="live-summary-title">DTF Transfer Summary</span></td>
                      <td><div className="live-summary-stat"><span>Total Artworks</span><strong>{totalArtworks}</strong></div></td>
                      <td><div className="live-summary-stat"><span>Total Qty</span><strong>{totalQty}</strong></div></td>
                      <td><div className="live-summary-stat live-summary-total"><span>Section Total</span><strong>${fmt(itemsTotal)}</strong></div></td>
                      <td colSpan={4}></td>
                    </tr></tfoot>
                  </table>
                </div>
                <button className="ni-add-item-btn" onClick={addTransferItem}><Plus size={13} /> Add Item</button>
              </>
            )}
          </div>

          {/* 3. Notes */}
          <div className="ni-card ni-section">
            <div className="ni-section-heading"><span className="ni-section-num">3</span><h3>Notes</h3></div>
            <div className="ni-notes-grid">
              <div className="ni-notes-field">
                <label className="ni-notes-label">Internal Notes</label>
                <textarea className="ni-textarea" rows={3} placeholder="Internal use only..." value={internalNotes} onChange={(e) => setInternalNotes(e.target.value)} />
              </div>
              <div className="ni-notes-field">
                <label className="ni-notes-label">Customer Notes <small>(visible to customer)</small></label>
                <textarea className="ni-textarea" rows={3} placeholder="Thank you for your business!" value={customerNotes} onChange={(e) => setCustomerNotes(e.target.value)} />
              </div>
            </div>
            {/* Bank transfer details — printed on the invoice so the payer knows
                exactly where to send money. Same values as the print views. */}
            <div style={{ marginTop: 14, border: '1px solid #dbe3f1', borderRadius: 10, padding: '12px 14px', background: '#f8faff' }}>
              <strong style={{ display: 'block', fontSize: 12.5, color: '#1a2b5c', marginBottom: 8 }}>Bank Transfer Details (shown on invoice)</strong>
              <div style={{ display: 'grid', gap: 4, fontSize: 12.5 }}>
                {[['Bank Name', 'Bank of America'],
                  ['Account Title', 'Decoinks LLC'],
                  ['Account Number', '325207480603'],
                  ['Routing / ACH · Direct Deposit', '121000358']].map(([label, value]) => (
                  <div key={label} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, borderBottom: '1px dotted #d7deea', padding: '2px 0' }}>
                    <span style={{ color: '#6b7280' }}>{label}</span>
                    <strong style={{ color: '#1a2b5c', textAlign: 'right', wordBreak: 'break-all' }}>{value}</strong>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </main>

        <aside className="ni-sidebar">
          {/* Invoice Summary */}
          <div className="ni-card ni-summary-card">
            <h3 className="ni-sidebar-title">Invoice Summary</h3>
            <div className="ni-summary-rows">
              <div className="ni-summary-row"><span>Items Total</span><strong>${fmt(itemsTotal)}</strong></div>
              <div className="ni-summary-row"><span>Rush Charges</span><div className="ni-inline-input"><span>$</span><input type="number" min={0} step={0.01} value={rushCharges} onChange={(e) => setRushCharges(+e.target.value)} /></div></div>
              <div className="ni-summary-row"><span>Shipping Charges</span><div className="ni-inline-input"><span>$</span><input type="number" min={0} step={0.01} value={shippingCharges} onChange={(e) => setShippingCharges(+e.target.value)} /></div></div>
              <div className="ni-summary-row"><span>Rush Services</span><div className="ni-inline-input"><span>$</span><input type="number" min={0} step={0.01} value={rushServices} onChange={(e) => setRushServices(+e.target.value)} /></div></div>
              <div className="ni-summary-row ni-summary-subtotal"><span>Subtotal</span><strong>${fmt(subtotal)}</strong></div>
              <div className="ni-summary-row">
                <span>Discount</span>
                <div className="ni-discount-row">
                  <select className="ni-discount-type" value={discountType} onChange={(e) => setDiscountType(e.target.value)}>
                    <option value="percentage">%</option><option value="fixed">$</option>
                  </select>
                  <div className="ni-pct-input">
                    <input type="number" min={0} max={discountType === 'percentage' ? 100 : undefined} value={discountValue} onChange={(e) => setDiscountValue(+e.target.value)} />
                    <span>{discountType === 'percentage' ? '%' : '$'}</span>
                  </div>
                  <strong className="ni-discount-amt">-${fmt(discountAmt)}</strong>
                </div>
              </div>
              <div className="ni-summary-row">
                <span>Tax</span>
                <div className="ni-discount-row">
                  <div className="ni-pct-input"><input type="number" min={0} max={100} step={0.01} value={taxPct} onChange={(e) => setTaxPct(+e.target.value)} /><span>%</span></div>
                  <strong>${fmt(taxAmt)}</strong>
                </div>
              </div>
            </div>
            <div className="ni-total-row"><span>Total</span><strong className="ni-total-val">${fmt(total)}</strong></div>
          </div>

          {/* Payment Information */}
          <div className="ni-card ni-payment-card">
            <h3 className="ni-sidebar-title">Payment Information</h3>
            <div className="ni-payment-fields">
              <div className="ni-payment-field">
                <label className="ni-payment-label">Payment Terms</label>
                <select className="ni-select" value={paymentTerms} onChange={(e) => {
                  const val = e.target.value
                  setPaymentTerms(val)
                  if (val === 'Paid') { setIsPaid(true); setInvoiceStatus('Paid') }
                  else if (isPaid) { setIsPaid(false); setInvoiceStatus('Sent') }
                }}>
                  <option>Advance</option><option>Net 15</option><option>Net 30</option><option>Due on Receipt</option><option>Paid</option>
                </select>
              </div>
              <div className="ni-payment-field">
                <label className="ni-payment-label">Payment Method</label>
                <select className="ni-select" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
                  {paymentMethod && !PM_KNOWN.includes(paymentMethod) && <option value={paymentMethod}>{paymentMethod}</option>}
                  <option value="cashapp">Cashapp</option>
                  <option value="zelle">Zelle</option>
                  <option value="paypal">PayPal</option>
                  <option value="shopify">Shopify</option>
                  <option value="bank_transfer">Bank Transfer</option>
                  <option value="deposit">Deposit</option>
                  <option value="cash">Cash</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div className="ni-payment-field">
                <label className="ni-payment-label">Currency</label>
                <select className="ni-select" value={currency} onChange={(e) => setCurrency(e.target.value)}>
                  {CURRENCY_OPTIONS.map((c) => <option key={c}>{c}</option>)}
                </select>
              </div>
            </div>
          </div>
        </aside>
      </div>

      <div className="ni-bottom-bar">
        <div className="ni-bottom-left">
          <button className="lb-action-btn lb-action-primary" onClick={() => save(null)} disabled={saving} style={{ gap: 6 }}>
            <Save size={14} /> {saving ? 'Saving…' : 'Save Invoice'}
          </button>
        </div>
        <div className="ni-bottom-right">
          <span className="ni-badge ni-badge-yellow">{invoiceStatus}</span>
        </div>
      </div>
    </div>
  )
}
