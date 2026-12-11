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
// Per-line artwork works exactly as it does on Printshop's own invoice screen:
// Front / Back on every apparel, gangsheet and DTF line. The picture is stored
// by Printshop and the line carries its URL, so the saved invoice — and the
// printed document — show the same artwork either screen was filled from.
//
// Differences, all deliberate: no Drive picker (a file is picked or dropped
// from the desktop), no attachments or activity panels, and Save / Preview /
// Short Invoice instead of the full action bar.
// ============================================================
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ClipboardList, Copy, CreditCard, Edit3, Eye, Link2, MapPin, Package, Plus, Save, Send, Trash2 } from 'lucide-react'
import { printshop, psImgFallback, PAYMENT_METHODS, paymentMethodCode, isPaymentMethodCode } from '../../lib/printshop.js'
import { ApparelStyleSelect } from './ApparelStyleSelect.jsx'
import { ArtworkPair, ArtworkUploadCell } from './ArtworkUploadCell.jsx'
import { useXv } from '../../lib/xv.js'
import { useCustomerAddressGate } from './CustomerAddressDialog.jsx'
import { AddressCheckPanel } from './AddressCheckPanel.jsx'
import '../../styles/xv-quote-invoice.css'

const uid = () => Math.random().toString(36).slice(2, 9)
const cn = (...xs) => xs.filter(Boolean).join(' ')
const fmt = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }   // local day, not UTC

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

/* ── Extended view pieces (owner's mockup) — used only when useXv() is true ── */

const OFF = 'Not available yet'
const OFF_HERE = 'Not available here yet'

// Neela header wala card, chevron se band/khula. Band karna sirf chhupata hai.
function XvSection({ title, right, children, defaultOpen = true, className }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className={cn('xvq-card', !open && 'is-closed', className)}>
      <header className="xvq-card-hd">
        <button type="button" className="xvq-card-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <ChevronDown size={16} className="xvq-chev" /><h3>{title}</h3>
        </button>
        {right && <div className="xvq-card-right">{right}</div>}
      </header>
      <div className="xvq-card-body" hidden={!open}>{children}</div>
    </section>
  )
}

// "Paid" terms no longer mark the invoice paid by themselves (see save()).
const PAID_NOTE = 'Becomes Paid only when the customer\'s payment is attached — done automatically after saving when exactly one matching payment exists, otherwise you pick it.'

function XvField({ label, off, note, wide, stack, req, children }) {
  return (
    <div className={cn('xvq-field', off && 'is-off', wide && 'is-wide', stack && 'is-stack')} title={off ? OFF : undefined}>
      <span className="xvq-label">{label}{req && <span className="xvq-req" aria-hidden="true"> *</span>}{note && <small className="xvq-note">{note}</small>}</span>
      <div className="xvq-control">{children}</div>
    </div>
  )
}

// Display-only formatting for an editable cell: formatted while idle, the raw
// value while focused. The value handed to onValue is what the plain input gave.
function XvFmtInput({ value, format, parse, onValue, ...rest }) {
  const [draft, setDraft] = useState(null)
  const el = useRef(null)
  const selectNext = useRef(false)
  // Select the raw text right after it replaces the formatted one, before any keystroke.
  useLayoutEffect(() => { if (selectNext.current && el.current) { selectNext.current = false; el.current.select() } }, [draft])
  return (
    <input {...rest} ref={el} type="text" value={draft ?? format(value)}
      onFocus={() => { selectNext.current = true; setDraft(String(value ?? '')) }}
      onBlur={() => setDraft(null)}
      onChange={(e) => { setDraft(e.target.value); onValue(parse ? parse(e.target.value) : e.target.value) }} />
  )
}
const xvMoney = (v) => '$' + Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })
const xvNum = (s) => { const n = +String(s).replace(/[$,\s]/g, ''); return Number.isFinite(n) ? n : 0 }
const xvSizes = (s) => String(s ?? '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => x.replace(/\s*:\s*/, ': ')).join(' · ')
const xvAddrKey = (s) => String(s ?? '').toLowerCase().replace(/[\s,]+/g, ' ').trim()

const DownloadIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="M7 10l5 5 5-5" /><path d="M12 15V3" />
  </svg>
)

const BANK_DETAILS = [['Bank Name', 'Bank of America'],
  ['Account Title', 'Decoinks LLC'],
  ['Account Number', '325207480603'],
  ['Routing / ACH · Direct Deposit', '121000358']]

// A box holding only a country ("United States", as a quote saves an empty address) has no address in it.
const noAddress = (v) => /^\s*(united states( of america)?|usa|u\.?s\.?a?\.?)?\s*$/i.test(String(v ?? ''))
export function PrintshopInvoiceForm({
  conversationId, quote, customer, agentName, savedInvoice, onSaved, onPreview, notify,
  xvSwitch = null,   // extended view only: the saved-invoice picker shown while composing
}) {
  const xv = useXv()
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
  const [addrPanel, setAddrPanel] = useState(false)   // Address Validation side panel (owner, 29 Nov 2026)
  const addrGate = useCustomerAddressGate({ notify })

  const [paymentTerms, setPaymentTerms] = useState('Advance')
  const [paymentMethod, setPaymentMethod] = useState('cash')
  const [currency, setCurrency] = useState('USD - US Dollar')
  const [isPaid, setIsPaid] = useState(false)
  // Printshop locks the rates when the source quotation is Approved: the price
  // the customer accepted is not editable on the invoice.
  const [ratesLocked, setRatesLocked] = useState(false)
  const [saving, setSaving] = useState(false)
  // Extended view's "Same as shipping" — screen-only; it just copies the text.
  // null = not touched yet: then it reads as checked when the two addresses match.
  const [xvSameShip, setXvSameShip] = useState(null)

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
    if (!noAddress(quote.billing_address)) setBillingAddress(quote.billing_address)
    if (!noAddress(quote.shipping_address)) setShippingAddress(quote.shipping_address)
    if (quote.quote_number) setQuoteText(quote.quote_number)
    if (quote.order_type) setOrderType(quote.order_type)
    if (quote.notes) setInternalNotes(quote.notes)
    if (quote.customer_notes) setCustomerNotes(quote.customer_notes)
    if (quote.estimated_shipping) setShippingCharges(Number(quote.estimated_shipping))
    if (quote.rush_services) setRushServices(Number(quote.rush_services))
    if (quote.payment_method) setPaymentMethod(xv ? paymentMethodCode(quote.payment_method) : normalizePaymentMethod(quote.payment_method))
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
        // Artwork the quotation already carries comes across with the line —
        // the agent should never have to upload the same picture twice.
        front_image: it.front_image ?? null, back_image: it.back_image ?? null,
      })))
    } else if (quote.order_type === 'dtf') {
      setTransferItems(items.map((it) => ({
        id: uid(), ...parseTransferSize(it.sizes || it.size || it.description),
        qty: Number(it.qty) || 1, unitPrice: Number(it.unit_price) || 0,
        artworkName: it.description && !/^(DTF Transfer|\d.*x)/i.test(it.description) ? it.description : 'DTF Transfer',
        artworkNo: it.artwork_no ?? '',
        front_image: it.front_image ?? it.artwork_image ?? null, back_image: it.back_image ?? null,
      })))
    } else if (quote.order_type === 'gangsheet') {
      setGangsheetItems(items.map((it) => ({
        id: uid(), size: it.size || it.description || '22"x60"',
        numArtworks: Number(it.artwork_count) || 0,
        qtySheets: Number(it.qty) || 1,
        pricePerSheet: Number(it.unit_price) || 18,
        front_image: it.front_image ?? null, back_image: it.back_image ?? null,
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

  // From a quotation saved with no address (only "United States"): the boxes still empty take
  // the customer's saved addresses, as Printshop's invoice screen does (owner, 27 Nov 2026).
  useEffect(() => {
    if (!quote || !customer) return
    const addrs = Array.isArray(customer.addresses) ? customer.addresses : []
    const line = (a) => a ? [a.line1, a.line2, a.city, a.state, a.zipcode, a.country].map((v) => String(v ?? '').trim()).filter(Boolean).join(', ') : ''
    const pick = (t) => line(addrs.find((a) => a.address_type === t && a.is_default) || addrs.find((a) => a.address_type === t))
    const ship = pick('shipping') || pick('billing')
    const bill = pick('billing') || ship
    if (ship) setShippingAddress((cur) => (noAddress(cur) ? ship : cur))
    if (bill) setBillingAddress((cur) => (noAddress(cur) ? bill : cur))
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

  const addApparelItem = () => setApparelItems((p) => [...p, { id: uid(), category: 'T-Shirt', description: '', color: '', sizes: '', qty: 1, unitPrice: 0, lineDiscount: 0, front_image: null, back_image: null }])
  const addGangsheetItem = () => setGangsheetItems((p) => [...p, { id: uid(), size: '22"x60"', numArtworks: 1, qtySheets: 1, pricePerSheet: 18, front_image: null, back_image: null }])
  const addTransferItem = () => setTransferItems((p) => [...p, { id: uid(), artworkName: 'DTF Transfer', artworkNo: '', width: '', height: '', qty: 1, unitPrice: 0, front_image: null, back_image: null }])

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
  // Ek line par jitni tasveerein lagi hain — wahi ginti Printshop bhi karta hai.
  const artCount = (row) => Number(Boolean(row.front_image)) + Number(Boolean(row.back_image))
  const totalArtworks = orderType === 'gangsheet' ? gangsheetItems.reduce((s, r) => s + r.numArtworks, 0)
    : orderType === 'dtf' ? transferItems.length
    : apparelItems.reduce((s, r) => s + artCount(r), 0)

  /* ── Save — the identical payload Printshop's own screen builds ── */
  const buildItemsPayload = () => {
    if (orderType === 'gangsheet') {
      return gangsheetItems.map((row, i) => ({
        description: row.size, qty: row.qtySheets, unit_price: row.pricePerSheet,
        amount: row.qtySheets * row.pricePerSheet, artwork_count: row.numArtworks, sort_order: i,
        front_image: row.front_image || null, back_image: row.back_image || null,
      }))
    }
    if (orderType === 'apparel') {
      return apparelItems.map((row, i) => ({
        description: row.description, category: row.category, qty: row.qty, unit_price: row.unitPrice,
        amount: Math.max(row.qty * row.unitPrice - Number(row.lineDiscount || 0), 0),
        artwork_count: artCount(row), sizes: row.sizes || null, colors: row.color || null, sort_order: i,
        front_image: row.front_image || null, back_image: row.back_image || null,
        catalog_style_id: row.styleId || null, catalog_color_id: row.colorId || null,
        catalog_size_id: row.sizeId || null, catalog_sku: row.sku || null,
        brand: row.brand || null, model: row.styleCode || null,
        product_image: row.productImage || null, style_description: row.styleDescription || null,
        line_discount: Number(row.lineDiscount) || 0, tax_code: row.taxCode || null,
      }))
    }
    return transferItems.map((row, i) => ({
      description: row.artworkName || 'DTF Transfer', qty: row.qty, unit_price: row.unitPrice,
      amount: row.qty * row.unitPrice, artwork_count: artCount(row), sort_order: i,
      sizes: formatTransferSize(row.width, row.height),
      width_in: String(row.width).trim() ? Number(row.width) : null,
      height_in: String(row.height).trim() ? Number(row.height) : null,
      artwork_no: row.artworkNo || null,
      // Printshop ki DTF line artwork_image ko pehli (front) tasveer manti hai.
      artwork_image: row.front_image || null,
      front_image: row.front_image || null, back_image: row.back_image || null,
    }))
  }

  // `added`: the address just given to the customer in the Add-address dialog (the one automatic retry).
  const save = async (thenPreview = null, added = null) => {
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
        billing_address: billingAddress || added?.billing || null,
        shipping_address: shippingAddress || added?.shipping || null,
        order_type: orderType,
        items: buildItemsPayload(),
        payment_terms: paymentTerms || null,
        payment_method: paymentMethod || null,
        // Never "Paid" by declaration from the CRM: mark_paid made SRO-0321 read Paid
        // with $0 on it and no payment behind it, so no sales order could follow.
        // The terms are kept; Paid comes only from a real payment, attached right
        // after the save (autoAttachPayment / Link payment in PrintshopFlow).
        mark_paid: false,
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
      onSaved?.(invoice, { wantedPaid: isPaid })
      notify?.(`Invoice ${invoice.invoice_number} saved in Printshop`, 'success')
      if (thenPreview) onPreview?.(invoice, thenPreview)
    } catch (e) {
      if (addrGate.handle(e, {
        what: 'invoice',
        customerId,
        prefill: {
          shipping: shippingAddress || quote?.shipping_address || '',
          billing: billingAddress || quote?.billing_address || '',
          source: !shippingAddress && quote?.shipping_address ? `quotation ${quote.quote_number || ''}`.trim() : '',
        },
        retry: (a) => save(thenPreview, a),
      })) return
      notify?.(e?.message || 'Invoice could not be saved', 'error')
    } finally { setSaving(false) }
  }

  // Gangsheet / DTF ke table dono shaklon me wahi hain — normal aur extended view.
  const gangsheetBlock = orderType === 'gangsheet' && (
    <>
      <div className="ni-table-wrap">
        <table className="ni-table ni-mobile-stack-table">
          <thead><tr>
            <th style={{ width: 36 }}>#</th><th>Gangsheet Size</th><th>No. Artworks</th><th>Qty Sheets</th>
            <th>Front Artwork</th><th>Back Artwork</th>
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
                <td data-label="Front Artwork"><ArtworkUploadCell imageUrl={row.front_image} label="Front" onUpload={(url, _d, err) => err ? notify?.(err, 'error') : updateGangsheetItem(row.id, { front_image: url })} onRemove={() => updateGangsheetItem(row.id, { front_image: null })} /></td>
                <td data-label="Back Artwork"><ArtworkUploadCell imageUrl={row.back_image} label="Back" onUpload={(url, _d, err) => err ? notify?.(err, 'error') : updateGangsheetItem(row.id, { back_image: url })} onRemove={() => updateGangsheetItem(row.id, { back_image: null })} /></td>
                <td data-label="Price / Sheet">
                  {ratesLocked ? <span className="ni-price-locked">${rate(row.pricePerSheet)}</span>
                    : <div className="ni-price-cell"><span>$</span><input type="number" min={0} step="any" className="ni-price-input" value={row.pricePerSheet} onChange={(e) => updateGangsheetItem(row.id, { pricePerSheet: +e.target.value })} /></div>}
                </td>
                <td className="ni-amount" data-label="Amount">${fmt(row.qtySheets * row.pricePerSheet)}</td>
                <td data-label="Action"><button className="ni-del-btn" onClick={() => setGangsheetItems((p) => p.filter((r) => r.id !== row.id))}><Trash2 size={13} /></button></td>
              </tr>
            ))}
            {gangsheetItems.length === 0 && <tr><td colSpan={9} style={{ textAlign: 'center', color: '#94a3b8', padding: '18px 0' }}>No sheets — click "Add Item" below.</td></tr>}
          </tbody>
          <tfoot><tr className="live-summary-row">
            <td colSpan={2}><span className="live-summary-title">Gangsheet Summary</span></td>
            <td><div className="live-summary-stat"><span>Total Artworks</span><strong>{totalArtworks}</strong></div></td>
            <td><div className="live-summary-stat"><span>Total Sheets</span><strong>{totalQty}</strong></div></td>
            <td colSpan={3}></td>
            <td><div className="live-summary-stat live-summary-total"><span>Section Total</span><strong>${fmt(itemsTotal)}</strong></div></td>
            <td></td>
          </tr></tfoot>
        </table>
      </div>
      <button className="ni-add-item-btn" onClick={addGangsheetItem}><Plus size={13} /> Add Item</button>
    </>
  )

  const dtfBlock = orderType === 'dtf' && (
    <>
      <div className="ni-table-wrap">
        <table className="ni-table ni-mobile-stack-table">
          <thead><tr>
            <th style={{ width: 36 }}>#</th><th>Artwork Name <small>Artwork No.</small></th>
            <th>Size (in) <small>W × H</small></th><th>Front Art</th><th>Back Art</th><th>Size</th><th>Qty</th>
            <th>Unit Price (USD)</th><th>Amount (USD)</th><th>Tax</th><th>Total (USD)</th><th style={{ width: 36 }} />
          </tr></thead>
          <tbody>
            {transferItems.map((row, i) => (
              <tr key={row.id}>
                <td className="ni-od-num" data-label="S.No">{i + 1}</td>
                <td data-label="Artwork Name"><div className="ni-transfer-name"><input className="ni-table-input" disabled={ratesLocked} value={row.artworkName ?? ''} onChange={(e) => updateTransferItem(row.id, { artworkName: e.target.value })} placeholder="Artwork name" /><input className="ni-table-input ni-artwork-no-input" disabled={ratesLocked} value={row.artworkNo ?? ''} onChange={(e) => updateTransferItem(row.id, { artworkNo: e.target.value })} placeholder={`AW-TF-${String(i + 1).padStart(3, '0')}`} /></div></td>
                <td data-label="Size (in)"><div className="ni-transfer-size"><input type="number" min={0} step="any" className="ni-table-input ni-num-input" disabled={ratesLocked} value={row.width} onChange={(e) => updateTransferItem(row.id, { width: e.target.value })} placeholder="W" /><span>×</span><input type="number" min={0} step="any" className="ni-table-input ni-num-input" disabled={ratesLocked} value={row.height} onChange={(e) => updateTransferItem(row.id, { height: e.target.value })} placeholder="H" /></div></td>
                <td data-label="Front Art"><ArtworkUploadCell imageUrl={row.front_image} label="Front" disabled={ratesLocked} onUpload={(url, dim, err) => err ? notify?.(err, 'error') : updateTransferItem(row.id, { front_image: url, ...(dim?.artwork_size && !String(row.width).trim() ? parseTransferSize(dim.artwork_size) : {}) })} onRemove={() => updateTransferItem(row.id, { front_image: null })} /></td>
                <td data-label="Back Art"><ArtworkUploadCell imageUrl={row.back_image} label="Back" disabled={ratesLocked} onUpload={(url, _d, err) => err ? notify?.(err, 'error') : updateTransferItem(row.id, { back_image: url })} onRemove={() => updateTransferItem(row.id, { back_image: null })} /></td>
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
            {transferItems.length === 0 && <tr><td colSpan={12} style={{ textAlign: 'center', color: '#94a3b8', padding: '18px 0' }}>No transfers — click "Add Item" below.</td></tr>}
          </tbody>
          <tfoot><tr className="live-summary-row">
            <td colSpan={3}><span className="live-summary-title">DTF Transfer Summary</span></td>
            <td><div className="live-summary-stat"><span>Total Artworks</span><strong>{totalArtworks}</strong></div></td>
            <td><div className="live-summary-stat"><span>Total Qty</span><strong>{totalQty}</strong></div></td>
            <td><div className="live-summary-stat live-summary-total"><span>Section Total</span><strong>${fmt(itemsTotal)}</strong></div></td>
            <td colSpan={6}></td>
          </tr></tfoot>
        </table>
      </div>
      <button className="ni-add-item-btn" onClick={addTransferItem}><Plus size={13} /> Add Item</button>
    </>
  )

  /* ── Extended view: owner's mockup layout over the very same state and save() ── */
  if (xv) {
    const addRow = orderType === 'apparel' ? addApparelItem : orderType === 'gangsheet' ? addGangsheetItem : addTransferItem
    const amountPaid = isPaid ? total : 0
    const cur = currency.split(' - ')[0] || 'USD'
    const changeTerms = (val) => {
      setPaymentTerms(val)
      if (val === 'Paid') { setIsPaid(true); setInvoiceStatus('Paid') }
      else if (isPaid) { setIsPaid(false); setInvoiceStatus('Sent') }
    }
    const sameShip = xvSameShip ?? (!!xvAddrKey(shippingAddress) && xvAddrKey(shippingAddress) === xvAddrKey(billingAddress))
    const setShip = (v) => { setShippingAddress(v); if (sameShip) setBillingAddress(v) }

    return (
      <div className="xvq xvq-invoice ps-embedded">
        {addrGate.dialog}
        <AddressCheckPanel open={addrPanel} value={shippingAddress} name={customerText} customer={customer}
          onUse={setShip} onClose={() => setAddrPanel(false)} />
        <header className="xvq-head">
          <h1 className="xvq-title">Invoice</h1>
          <span className="xvq-sep" />
          <span className={cn('xvq-docno', !savedInvoice?.invoice_number && 'is-new')}>{savedInvoice?.invoice_number || 'New'}</span>
          <span className="xvq-badge">{invoiceStatus}</span>
          <span className={cn('xvq-badge', isPaid ? 'xvq-badge-ok' : 'xvq-badge-bad')}>{isPaid ? 'Paid' : 'Unpaid'}</span>
          <div className="xvq-head-actions">
            {xvSwitch}
            <button type="button" className="xvq-btn" disabled title={OFF}><Edit3 size={14} /> Edit</button>
            <button type="button" className="xvq-btn xvq-btn-primary" onClick={() => save(null)} disabled={saving}>
              <Save size={14} /> {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </header>

        <XvSection title="Invoice Details"
          right={quote?.quote_number ? <span className="xvq-tag"><Link2 size={12} /> Created from quotation {quote.quote_number}</span> : null}>
          <div className="xvq-grid xvq-grid-4 xvq-grid-stack">
            <XvField label="Source Order Summary" req stack>
              {/* The CRM does not keep Order Summary numbers yet — say so, don't invent one. */}
              <div className="xvq-in xvq-in-static xvq-in-ro" title={OFF}>
                <span>Order Summary</span><span className="xvq-muted">not tracked</span>
              </div>
            </XvField>
            <XvField label="Quotation" stack>
              <input className="xvq-in" value={quoteText} placeholder="— (optional)" readOnly />
            </XvField>
            <XvField label="Invoice Date" req stack>
              <input type="date" className="xvq-in" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
            </XvField>
            <XvField label="Due Date" req stack>
              <input type="date" className="xvq-in" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
            </XvField>
            <XvField label="Sales Agent" req stack>
              <input className="xvq-in" value={agentText} placeholder="Agent name" onChange={(e) => setAgentText(e.target.value)} />
            </XvField>
            <XvField label="Currency" req stack>
              <select className="xvq-in" value={currency} onChange={(e) => setCurrency(e.target.value)}>
                {CURRENCY_OPTIONS.map((c) => <option key={c}>{c}</option>)}
              </select>
            </XvField>
            <XvField label="Customer" stack>
              <input className="xvq-in" value={customerText} onChange={(e) => setCustomerText(e.target.value)} disabled={ratesLocked} placeholder="Customer name…" />
            </XvField>
            <XvField label="Email" stack>
              <input className="xvq-in" type="email" value={billingEmail} onChange={(e) => setBillingEmail(e.target.value)} disabled={ratesLocked} placeholder="Email address (optional)" />
            </XvField>
            <XvField label="Phone / WhatsApp" stack>
              <input className="xvq-in" value={contactNumber} onChange={(e) => setContactNumber(e.target.value)} disabled={ratesLocked} placeholder="Phone (optional)" />
            </XvField>
          </div>
          <div className="xvq-subrow">
            <span className="xvq-muted">Order type</span>
            <div className="xvq-seg" role="group" aria-label="Order type">
              {['apparel', 'gangsheet', 'dtf'].map((o) => (
                <button key={o} type="button" className={cn(orderType === o && 'is-on')} disabled={Boolean(quote)} onClick={() => setOrderType(o)}>
                  {o === 'apparel' ? 'Custom Printed Apparel' : o === 'gangsheet' ? 'DTF Gangsheet' : 'DTF Transfers'}
                </button>
              ))}
            </div>
          </div>
        </XvSection>

        <XvSection title="Invoice Items"
          right={<button type="button" className="xvq-btn xvq-btn-sm" onClick={addRow} disabled={orderType === 'apparel' && ratesLocked}><Plus size={14} /> Add Item</button>}>
          {ratesLocked && (
            <div className="xvq-notice">Rates are locked from the approved quotation. To change rates, revise and re-approve the quotation first.</div>
          )}
          {orderType === 'apparel' && (
            <div className="xvq-table-wrap">
              <table className="xvq-table">
                <thead><tr>
                  <th className="c-num">#</th><th className="c-item">Item / Style</th><th className="c-color">Color</th><th className="c-sizes">Size &amp; Qty Breakdown</th>
                  <th className="c-r">Qty</th><th className="c-r">Unit Price</th><th className="c-r">Amount</th>
                  <th className="c-extra">Discount</th><th className="c-extra">Style</th><th className="c-extra">Category</th><th className="c-extra">SKU</th><th className="c-extra">Artwork</th><th className="c-extra">Weight</th><th className="c-extra" />
                </tr></thead>
                <tbody>
                  {apparelItems.map((row, i) => (
                    <tr key={row.id}>
                      <td className="c-num">{i + 1}</td>
                      <td className="c-item"><span className="xvq-item-name">{row.description || 'Apparel item'}{(row.brand || row.styleCode) && <span className="xvq-item-style"> · {[row.brand, row.styleCode].filter(Boolean).join(' ')}</span>}</span></td>
                      <td>{row.styleId
                        ? <select className="xvq-cell" disabled={ratesLocked} value={row.colorId ?? ''} onChange={(e) => selectApparelColor(row, e.target.value)}><option value="">Select color</option>{(row.availableColors ?? []).map((c) => <option key={c.style_color_id} value={c.style_color_id}>{c.display_name}</option>)}</select>
                        : <input className="xvq-cell" placeholder="Color" disabled={ratesLocked} value={row.color} onChange={(e) => updateApparelItem(row.id, { color: e.target.value })} />}</td>
                      <td className="c-sizes">{row.styleId
                        ? <select className="xvq-cell" disabled={ratesLocked} value={row.sizeId ?? ''} onChange={(e) => selectApparelSize(row, e.target.value)}><option value="">Select size</option>{(row.availableSizes ?? []).map((z) => <option key={z.style_size_id} value={z.style_size_id}>{z.size_name}</option>)}</select>
                        : <XvFmtInput className="xvq-cell" placeholder="S:10, M:20, L:15" disabled={ratesLocked} value={row.sizes} format={xvSizes} onValue={(v) => updateApparelItem(row.id, { sizes: v })} />}</td>
                      <td className="c-r"><input type="number" className="xvq-cell xvq-cell-num" min={1} disabled={ratesLocked} value={row.qty} onFocus={(e) => e.target.select()} onChange={(e) => updateApparelItem(row.id, { qty: +e.target.value })} /></td>
                      <td className="c-r">{ratesLocked ? <span className="xvq-locked">${rate(row.unitPrice)}</span>
                        : <XvFmtInput className="xvq-cell xvq-cell-num xvq-cell-price" inputMode="decimal" value={row.unitPrice} format={xvMoney} parse={xvNum} onValue={(v) => updateApparelItem(row.id, { unitPrice: v })} />}</td>
                      <td className="c-r c-amt">${fmt(Math.max(row.qty * row.unitPrice - Number(row.lineDiscount || 0), 0))}</td>
                      <td className="c-extra"><span className="xvq-money"><span>$</span><input type="number" min={0} step={0.01} className="xvq-cell xvq-cell-num" disabled={ratesLocked} value={row.lineDiscount ?? 0} onChange={(e) => updateApparelItem(row.id, { lineDiscount: +e.target.value })} /></span></td>
                      <td className="c-extra"><ApparelStyleSelect value={row.styleCode} disabled={ratesLocked} onSelect={(style) => linkStyleToRow(row.id, style)} onError={(m) => notify?.(m, 'error')} /></td>
                      <td className="c-extra"><select className="xvq-cell" disabled={ratesLocked} value={row.category} onChange={(e) => updateApparelItem(row.id, { category: e.target.value })}>{APPAREL_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></td>
                      <td className="c-extra"><code className="xvq-sku">{row.sku || (row.colorId && row.sizeId ? 'No SKU' : '—')}</code></td>
                      <td className="c-extra"><ArtworkPair front={row.front_image} back={row.back_image} notify={notify} onChange={(patch) => updateApparelItem(row.id, patch)} /></td>
                      <td className="c-extra">{invoiceUnitWeightG(row) ? `${(invoiceUnitWeightG(row) * row.qty / GRAMS_PER_LB).toFixed(2)} lbs` : '—'}</td>
                      <td className="c-extra"><button type="button" className="xvq-del" title="Remove line" onClick={() => setApparelItems((p) => p.filter((r) => r.id !== row.id))}><Trash2 size={14} /></button></td>
                    </tr>
                  ))}
                  {apparelItems.length === 0 && <tr><td colSpan={14} className="xvq-empty">No items — click &ldquo;Add Item&rdquo;, then pick a style on the row.</td></tr>}
                </tbody>
              </table>
            </div>
          )}
          {orderType === 'gangsheet' && <div className="xvq-legacy">{gangsheetBlock}</div>}
          {orderType === 'dtf' && <div className="xvq-legacy">{dtfBlock}</div>}
          <div className="xvq-items-foot">
            <span>Total Qty: <strong>{totalQty}</strong></span>
            <span>Items Total: <strong>${fmt(itemsTotal)}</strong></span>
          </div>
        </XvSection>

        <div className="xvq-split">
          <XvSection title="Shipping & Billing" className="xvq-split-main">
            <div className="xvq-grid xvq-grid-2 xvq-grid-stack">
              <XvField label="Shipping Address" req stack>
                <textarea className="xvq-in xvq-ta" rows={3} placeholder="Enter shipping address…" value={shippingAddress} onChange={(e) => setShip(e.target.value)} onFocus={() => { if (!ratesLocked) setAddrPanel(true) }} disabled={ratesLocked} />
                <button type="button" className="xvq-btn" style={{ marginTop: 6, alignSelf: 'flex-start' }} onClick={() => setAddrPanel(true)} disabled={ratesLocked}><MapPin size={14} /> Validate address</button>
              </XvField>
              <XvField label="Billing Address" stack>
                <label className="xvq-check"><input type="checkbox" checked={sameShip} disabled={ratesLocked}
                  onChange={(e) => { setXvSameShip(e.target.checked); if (e.target.checked) setBillingAddress(shippingAddress) }} /> Same as shipping</label>
                {!sameShip && <textarea className="xvq-in xvq-ta" rows={2} placeholder="Enter billing address…" value={billingAddress} onChange={(e) => setBillingAddress(e.target.value)} disabled={ratesLocked} />}
              </XvField>
              <XvField label="Service" req off stack>
                <select className="xvq-in" disabled title={OFF}><option>UPS Ground</option></select>
              </XvField>
              <XvField label="Shipping Cost" req stack>
                <span className="xvq-money xvq-money-in"><span>$</span><input className="xvq-in" type="number" min={0} step={0.01} value={shippingCharges} onChange={(e) => setShippingCharges(+e.target.value)} /></span>
              </XvField>
            </div>
          </XvSection>

          <XvSection title="Invoice Summary" className="xvq-split-side">
            <dl className="xvq-sum">
              <div><dt>Items ({totalQty})</dt><dd>${fmt(itemsTotal)}</dd></div>
              <div><dt>Shipping</dt><dd>${fmt(shippingCharges)}</dd></div>
              <div><dt>Rush</dt><dd><XvFmtInput className="xvq-sum-in" inputMode="decimal" aria-label="Rush charges" value={rushCharges} format={xvMoney} parse={xvNum} onValue={setRushCharges} /></dd></div>
              <div className="xvq-sum-sub"><dt>Rush services</dt><dd><XvFmtInput className="xvq-sum-in" inputMode="decimal" aria-label="Rush services" value={rushServices} format={xvMoney} parse={xvNum} onValue={setRushServices} /></dd></div>
              <div><dt>Discount
                  <select className="xvq-mini" value={discountType} onChange={(e) => setDiscountType(e.target.value)}><option value="percentage">%</option><option value="fixed">$</option></select>
                  <input className="xvq-mini xvq-mini-num" type="number" min={0} max={discountType === 'percentage' ? 100 : undefined} value={discountValue} onChange={(e) => setDiscountValue(+e.target.value)} />
                </dt><dd>{discountAmt ? '-' : ''}${fmt(discountAmt)}</dd></div>
              <div><dt>Tax
                  <input className="xvq-mini xvq-mini-num" type="number" min={0} max={100} step={0.01} value={taxPct} onChange={(e) => setTaxPct(+e.target.value)} /> <span className="xvq-muted">%</span>
                </dt><dd>${fmt(taxAmt)}</dd></div>
            </dl>
            <div className="xvq-total"><span>Total</span><strong>${fmt(total)} {cur}</strong></div>
          </XvSection>
        </div>

        <XvSection title="Payment Information">
          <div className="xvq-pay">
            <XvField label="Payment Terms" req stack>
              <select className="xvq-in" value={paymentTerms} onChange={(e) => changeTerms(e.target.value)}>
                <option value="Advance">100% Advance</option><option>Net 15</option><option>Net 30</option><option>Due on Receipt</option><option>Paid</option>
              </select>
              {isPaid && <small className="xvq-caption">{PAID_NOTE}</small>}
            </XvField>
            <XvField label="Payment Method" req stack>
              <select className="xvq-in" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
                {paymentMethod && !isPaymentMethodCode(paymentMethod) && <option value={paymentMethod}>{paymentMethod}</option>}
                {PAYMENT_METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </XvField>
            <XvField label="Status" stack>
              <span className={cn('xvq-badge', isPaid ? 'xvq-badge-ok' : 'xvq-badge-bad')}>{isPaid ? 'Paid' : 'Unpaid'}</span>
            </XvField>
            <XvField label="Amount Paid" stack><strong className="xvq-amt">${fmt(amountPaid)}</strong></XvField>
            <XvField label="Balance Due" stack><strong className={cn('xvq-amt', !isPaid && total > 0 && 'is-due')}>${fmt(isPaid ? 0 : total)}</strong></XvField>
          </div>
          <div className="xvq-paylink">
            <XvField label="Payment Link" stack>
              <input className="xvq-in" disabled value="" placeholder="Save invoice to generate payment link" title={OFF_HERE} />
            </XvField>
            <div className="xvq-paylink-btns">
              <button type="button" className="xvq-btn xvq-btn-outline" disabled title={OFF_HERE}><Link2 size={14} /> Generate Payment Link</button>
              <div className="xvq-paylink-after">
                <div className="xvq-paylink-pair">
                  <button type="button" className="xvq-btn" disabled title={OFF_HERE}><Copy size={14} /> Copy Link</button>
                  <button type="button" className="xvq-btn" disabled title={OFF_HERE}><Send size={14} /> Send to Chat</button>
                </div>
                <small className="xvq-caption">Available after link generation</small>
              </div>
            </div>
          </div>
          <details className="xvq-bank">
            <summary>Bank transfer details (shown on invoice)</summary>
            <div className="xvq-bank-rows">
              {BANK_DETAILS.map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}
            </div>
          </details>
        </XvSection>

        <XvSection title="Notes">
          <div className="xvq-notes">
            <label className="xvq-note-col"><span className="xvq-label">Customer Notes</span>
              <textarea className="xvq-in xvq-ta" rows={3} placeholder="Thank you for your business!" value={customerNotes} onChange={(e) => setCustomerNotes(e.target.value)} /></label>
            <label className="xvq-note-col"><span className="xvq-label">Internal Notes</span>
              <textarea className="xvq-in xvq-ta" rows={3} placeholder="For team use only…" value={internalNotes} onChange={(e) => setInternalNotes(e.target.value)} /></label>
          </div>
        </XvSection>

        <footer className="xvq-bar">
          <button type="button" className="xvq-btn xvq-btn-outline" onClick={() => save('long')} disabled={saving} title="Saves the invoice, then opens the preview"><Eye size={14} /> Preview Invoice</button>
          <button type="button" className="xvq-btn xvq-btn-outline" disabled title={OFF_HERE}><DownloadIcon /> Download PDF</button>
          <button type="button" className="xvq-btn xvq-btn-ghost xvq-btn-short" onClick={() => save('short')} disabled={saving} title="Saves the invoice, then opens the short invoice">Short Invoice</button>
          <span className="xvq-bar-div" />
          <span className="xvq-bar-stat">Invoice Status: <span className="xvq-badge">{invoiceStatus}</span> <span className="xvq-muted">/ Not yet sent</span></span>
          <div className="xvq-bar-actions">
            <button type="button" className="xvq-btn xvq-btn-primary" disabled title={OFF_HERE}><Send size={14} /> Send Invoice</button>
            <button type="button" className="xvq-btn xvq-btn-outline" disabled title={OFF_HERE}><CreditCard size={14} /> Record Payment</button>
            <button type="button" className="xvq-btn xvq-btn-outline" disabled title={OFF_HERE}><ClipboardList size={14} /> Create Sales Order</button>
          </div>
        </footer>
      </div>
    )
  }

  return (
    <div className="ni-page ps-embedded">
      {addrGate.dialog}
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
                  value={shippingAddress} onChange={(e) => setShippingAddress(e.target.value)} onFocus={() => { if (!ratesLocked) setAddrPanel(true) }} disabled={ratesLocked} />
                <button type="button" className="lb-action-btn" style={{ marginTop: 6 }} onClick={() => setAddrPanel(true)} disabled={ratesLocked}><MapPin size={14} /> Validate address</button>
                <AddressCheckPanel open={addrPanel && !xv} value={shippingAddress} name={customerText} customer={customer}
                  onUse={setShippingAddress} onClose={() => setAddrPanel(false)} />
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
                <p className="ni-items-hint">Pick a style on each line — product, colours, sizes and SKU fill in automatically. Front / back artwork is uploaded (or dropped) right on the row.</p>
                <div className="ni-table-wrap">
                  <table className="ni-table ni-mobile-stack-table ni-catalog-items-table">
                    <thead><tr>
                      <th style={{ width: 36 }}>#</th><th style={{ minWidth: 140 }}>Style</th><th>Category</th>
                      <th>Product <small>Brand | Style</small></th><th>Color</th><th>Size</th><th>SKU</th><th>Qty</th>
                      <th>Artwork <small>Front | Back</small></th>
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
                              <div className="nq-quote-product-image">{row.productImage ? <img src={row.productImage} alt={row.description} onError={psImgFallback} /> : <Package size={20} />}</div>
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
                          <td data-label="Artwork"><ArtworkPair front={row.front_image} back={row.back_image} notify={notify} onChange={(patch) => updateApparelItem(row.id, patch)} /></td>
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
                      {apparelItems.length === 0 && <tr><td colSpan={14} style={{ textAlign: 'center', color: '#94a3b8', padding: '26px 0' }}>No items — click "Add Item", then pick a style on the row.</td></tr>}
                    </tbody>
                    <tfoot><tr className="live-summary-row">
                      <td colSpan={5}><span className="live-summary-title">Apparel Summary</span></td>
                      <td><div className="live-summary-stat"><span>Total Qty</span><strong>{totalQty}</strong></div></td>
                      <td><div className="live-summary-stat"><span>Total Artworks</span><strong>{totalArtworks}</strong></div></td>
                      <td><div className="live-summary-stat"><span>Total Weight</span><strong>{apparelWeightLbs ? `${apparelWeightLbs} lbs` : '—'}</strong></div></td>
                      <td></td>
                      <td><div className="live-summary-stat live-summary-total"><span>Section Total</span><strong>${fmt(itemsTotal)}</strong></div></td>
                      <td colSpan={4}></td>
                    </tr></tfoot>
                  </table>
                </div>
                <button className="ni-add-row-btn" onClick={addApparelItem} disabled={ratesLocked}><Plus size={13} /> Add Item</button>
              </>
            )}

            {gangsheetBlock}

            {dtfBlock}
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
                {isPaid && <small style={{ display: 'block', marginTop: 4, fontSize: 11, color: '#92400e' }}>{PAID_NOTE}</small>}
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
