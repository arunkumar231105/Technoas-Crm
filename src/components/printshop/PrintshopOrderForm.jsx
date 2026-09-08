// ============================================================
// Printshop's New Order screen, inside the lead panel.
//
// A port of decoinks-frontend/src/pages/NewOrderPage.tsx — the SAME form the
// agent knows from printshop.decoinkssuite.com/orders/new: the same info bar
// (order type radios, Order #, Invoice/Quote, Customer, dates, payment status,
// agent), the same per-type item tables (apparel with the catalogue style picker,
// gangsheet spec + artwork rows, DTF transfers), the same Main Contact / Shipping
// / Order Notes panels and the same Price Summary + Payment Information sidebar.
// It reuses Printshop's own `no-*` stylesheet (already in printshop-forms.css),
// so it looks and behaves exactly like the real screen.
//
// Saving posts to Printshop's own orders service (orders.create), which mints the
// ORD- number and computes the totals — the order is stored in Printshop, the
// system of record.
//
// Differences, all deliberate and matching the invoice-form port: the customer
// is the lead's customer (already chosen, shown read-only); artwork is attached
// afterwards on the Sales Order tab (no per-line image-upload cells, no Drive
// picker); and there is no "pick a payment" requirement — a sales order defaults
// to Unpaid and the customer pays through the payment link, so nothing is
// recorded against it here. Passed an `invoice` (+ its `quote`), the form opens
// pre-filled for a convert-to-sales-order, ready to review and save.
// ============================================================
import { useEffect, useMemo, useRef, useState } from 'react'
import { Copy, Edit3, Package, Plus, Save, Trash2, X, Check } from 'lucide-react'
import { printshop } from '../../lib/printshop.js'
import { ApparelStyleSelect } from './ApparelStyleSelect.jsx'

// A per-line artwork/mockup cell — the same one Printshop's order form uses. The
// picked file is uploaded to Printshop (base64 → stored URL) and the URL is set
// on the line, so the saved order carries the picture and the SALES ORDER
// document shows the thumbnail on that row.
function ImageUploadCell({ imageUrl, label, onUpload, onRemove }) {
  const inputRef = useRef(null)
  const [busy, setBusy] = useState(false)
  const [dropActive, setDropActive] = useState(false)

  const handle = async (file) => {
    if (!file) return
    setBusy(true)
    try {
      const dataBase64 = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file) })
      const { url, dimensions } = await printshop.uploadImage(dataBase64, file.name)
      onUpload(url, dimensions)
    } catch (e) { onUpload(null, null, e?.message || 'Image upload failed') }
    finally { setBusy(false) }
  }

  return (
    <div
      className={`nq-img-cell${busy ? ' nq-img-uploading' : ''}${dropActive ? ' dap-drop-active' : ''}`}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDropActive(true) } }}
      onDragLeave={() => setDropActive(false)}
      onDrop={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropActive(false); handle(e.dataTransfer.files?.[0]) } }}
    >
      <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp,image/svg+xml" style={{ display: 'none' }}
        onChange={(e) => { const f = e.target.files?.[0]; if (f) { handle(f); e.target.value = '' } }} />
      {imageUrl ? (
        <div className="nq-img-thumb-wrap">
          <img src={imageUrl} className="nq-img-thumb" alt={label} />
          <button type="button" className="nq-img-remove" onClick={(e) => { e.stopPropagation(); onRemove() }}><X size={8} /></button>
        </div>
      ) : (
        <button type="button" className="nq-img-placeholder" disabled={busy} onClick={() => inputRef.current?.click()}>
          <svg width="14" height="14" viewBox="0 0 20 20" fill="none"><rect width="20" height="20" rx="4" fill="#e2e8f0" /><path d="M4 14l4-4 3 3 2-2 3 3" stroke="#94a3b8" strokeWidth="1.5" strokeLinecap="round" /><circle cx="7" cy="7" r="1.5" fill="#94a3b8" /></svg>
          <span>{busy ? 'Uploading…' : label}</span>
        </button>
      )}
    </div>
  )
}

const uid = () => Math.random().toString(36).slice(2, 9)
const fmt = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const todayISO = () => new Date().toISOString().split('T')[0]

const APPAREL_CATEGORIES = ['T-Shirt', 'Hoodie', 'Sweatshirt', 'Polo Shirt', 'Tank Top', 'Long Sleeve', 'Jacket', 'Cap / Hat', 'Kids Apparel', 'Other']
const PAYMENT_TERMS = ['Advance', 'Due on Receipt', 'Net 15', 'Net 30', 'Net 60', 'Paid']
const PAYMENT_STATUSES = ['Unpaid', 'Partial', 'Paid', 'Refunded']
const PAYMENT_STATUS_STYLES = {
  Unpaid: { bg: '#fef2f2', color: '#dc2626' },
  Partial: { bg: '#fef9c3', color: '#ca8a04' },
  Paid: { bg: '#f0fdf4', color: '#16a34a' },
  Refunded: { bg: '#f5f3ff', color: '#7c3aed' },
}
const GRAMS_PER_LB = 453.59237
const GANGSHEET_BREAK_HEIGHT = 108
const gangsheetSheetQty = (height) => {
  const inches = Math.max(0, Number(height) || 0)
  return inches > 0 ? Math.floor(inches / GANGSHEET_BREAK_HEIGHT) + 1 : 1
}
const parseDimensions = (value) => {
  const m = String(value ?? '').match(/([\d.]+)\s*(?:"|in)?\s*[x×]\s*([\d.]+)/i)
  return { width: m?.[1] ?? '', height: m?.[2] ?? '' }
}

const PM_KNOWN = ['cashapp', 'zelle', 'paypal', 'stripe', 'shopify', 'bank_transfer', 'cash', 'other']
const normalizePaymentMethod = (v) => {
  const raw = String(v ?? '').trim()
  if (!raw) return ''
  const map = {
    'bank transfer': 'bank_transfer', bank_transfer: 'bank_transfer',
    paypal: 'paypal', zelle: 'zelle', stripe: 'stripe', shopify: 'shopify',
    'cash app': 'cashapp', cash_app: 'cashapp', cashapp: 'cashapp', cash: 'cash', other: 'other',
  }
  return map[raw.toLowerCase()] ?? raw
}

const addrLine = (a) => a ? [a.line1, a.line2, a.city, a.state, a.zipcode, a.country].map((v) => String(v ?? '').trim()).filter(Boolean).join(', ') : ''

export function PrintshopOrderForm({ conversationId, customer, agentName, invoice, quote, onSaved, onCancel, notify, seedArtworks, seedNonce }) {
  // Header
  const [orderType, setOrderType] = useState('apparel')
  const [orderDate, setOrderDate] = useState(todayISO())
  const [dueDate, setDueDate] = useState('')
  const customerId = customer?.id || null
  const customerText = customer?.name || ''
  const invoiceNumber = invoice?.invoice_number || ''
  const quoteNumber = quote?.quote_number || quote?.quotation_number || ''

  // Tables
  const [apparel, setApparel] = useState([])
  const [gangsheet, setGangsheet] = useState([{ id: uid(), width: 22, height: '', qty: 1, pricePerSheet: 0 }])
  const [gangsheetArtworks, setGangsheetArtworks] = useState([{ id: uid(), artworkNo: 'AW-GS-001', size: '', qty: 1 }])
  const [dtf, setDtf] = useState([{ id: uid(), artworkNo: '', width: '', height: '', qty: 1, unitPrice: 0 }])

  // Pricing
  const [rushServices, setRushServices] = useState(0)
  const [shippingCharges, setShippingCharges] = useState(0)
  const [discountPct, setDiscountPct] = useState(0)
  const [taxPct, setTaxPct] = useState(0)

  // Payment
  const [paymentTerms, setPaymentTerms] = useState('Advance')
  const [paymentMethod, setPaymentMethod] = useState('zelle')
  const [paymentStatus, setPaymentStatus] = useState('Unpaid')
  const [amountPaid, setAmountPaid] = useState(0)
  const [paymentReference, setPaymentReference] = useState('')
  const [paymentDate, setPaymentDate] = useState('')
  const [currency, setCurrency] = useState('USD')

  // Contact / shipping / notes panels
  const [contactName, setContactName] = useState(customer?.name || '')
  const [contactEmail, setContactEmail] = useState(customer?.email || '')
  const [contactPhone, setContactPhone] = useState(customer?.company_phone_number || customer?.phone || customer?.mobile_number || '')
  const [editingContact, setEditingContact] = useState(false)
  const [shippingName, setShippingName] = useState(customer?.company_name || customer?.name || '')
  const [shippingAddress, setShippingAddress] = useState('')
  const [editingShipping, setEditingShipping] = useState(false)
  const [orderNotes, setOrderNotes] = useState('')

  const [saving, setSaving] = useState(false)

  // Prefill shipping address off the customer's saved addresses.
  useEffect(() => {
    if (!customer) return
    const addrs = Array.isArray(customer.addresses) ? customer.addresses : []
    const ship = addrs.find((a) => a.address_type === 'shipping' && a.is_default) || addrs.find((a) => a.address_type === 'shipping')
    const bill = addrs.find((a) => a.address_type === 'billing')
    const l = addrLine(ship) || addrLine(bill)
    if (l) setShippingAddress((prev) => prev || l)
  }, [customer])

  // Convert mode: hydrate from the invoice + its quotation, exactly like
  // Printshop's order screen does when it opens from an invoice.
  const hydrated = useRef(false)
  useEffect(() => {
    if (hydrated.current || !invoice) return
    hydrated.current = true
    const custName = invoice.customer_name || invoice.supplier_name || quote?.customer_name || ''
    if (custName) { setContactName(custName); setShippingName(custName) }
    if (invoice.billing_email || quote?.billing_email) setContactEmail(invoice.billing_email || quote.billing_email)
    if (invoice.contact_number || quote?.contact_number) setContactPhone(invoice.contact_number || quote.contact_number)
    if (invoice.shipping_address || quote?.shipping_address) setShippingAddress(invoice.shipping_address || quote.shipping_address)
    if (invoice.payment_method) setPaymentMethod(normalizePaymentMethod(invoice.payment_method))
    if (invoice.payment_terms) setPaymentTerms(invoice.payment_terms)
    if (invoice.notes) setOrderNotes(invoice.notes)
    if (invoice.shipping_charges) setShippingCharges(Number(invoice.shipping_charges))
    if (invoice.rush_services) setRushServices(Number(invoice.rush_services))
    if (invoice.discount_pct) setDiscountPct(Number(invoice.discount_pct))
    if (invoice.currency) setCurrency(invoice.currency)
    // The converted order's payment MIRRORS the invoice — Printshop derives it
    // from the invoice's real amount_paid, so show the invoice's actual status
    // here rather than an editable field that the save would ignore.
    const invStatus = invoice.status === 'Paid' ? 'Paid'
      : invoice.status === 'Partially Paid' ? 'Partial'
      : 'Unpaid'
    setPaymentStatus(invStatus)
    setAmountPaid(Number(invoice.amount_paid || 0))

    const type = invoice.order_type || quote?.order_type || 'apparel'
    setOrderType(type)
    const items = invoice.items?.length ? invoice.items : (quote?.items ?? [])
    if (type === 'apparel') {
      setApparel(items.map((it) => ({
        id: uid(), category: it.category || 'T-Shirt', item: it.description || it.item || '',
        color: it.colors || it.color || '', size: it.sizes || it.size || '',
        qty: Number(it.qty) || 1, unitPrice: Number(it.unit_price) || 0,
        styleId: it.catalog_style_id ?? undefined, colorId: it.catalog_color_id ?? undefined,
        sizeId: it.catalog_size_id ?? undefined, sku: it.catalog_sku ?? undefined,
        styleCode: it.model ?? undefined, brand: it.brand ?? undefined,
        productImage: it.product_image ?? null, styleDescription: it.style_description ?? null,
        frontImage: it.front_image ?? null, backImage: it.back_image ?? null,
        frontMockup: it.front_mockup ?? null, backMockup: it.back_mockup ?? null,
      })))
    } else if (type === 'gangsheet') {
      setGangsheet(items.map((it) => {
        const height = String(it.sizes ?? it.size ?? it.description ?? '').match(/[x×]\s*([\d.]+)/i)?.[1] ?? ''
        return { id: uid(), width: 22, height, qty: gangsheetSheetQty(height), pricePerSheet: Number(it.unit_price) || 0 }
      }))
    } else {
      setDtf(items.map((it, i) => {
        const d = parseDimensions(it.sizes || it.size || it.description)
        return { id: uid(), artworkNo: it.artwork_no || `AW-TF-${String(i + 1).padStart(3, '0')}`, width: d.width, height: d.height, qty: Number(it.qty) || 1, unitPrice: Number(it.unit_price) || 0, frontImage: it.front_image ?? it.artwork_image ?? null }
      }))
    }
  }, [invoice, quote])

  // Catalog rows carry ids but not the option lists; bring the live colour/size/
  // SKU lists back so the dropdowns render (mirrors the invoice form).
  useEffect(() => {
    const missing = apparel.filter((i) => i.styleId && !i.availableColors)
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
          item: item.item || style.name, styleCode: item.styleCode || style.sku, brand: item.brand || style.brand,
          productImage: item.productImage || style.image_url, styleDescription: item.styleDescription || style.description,
          availableColors: style.colors ?? [], availableSizes: style.sizes ?? [], availableVariants: style.variants ?? [],
          color: item.color || color?.display_name || '', size: item.size || size?.size_name || '', sku: item.sku || variant?.sku_code || '',
        } }
      } catch { return null }
    })).then((results) => {
      if (cancelled) return
      setApparel((prev) => prev.map((item) => {
        const hit = results.find((r) => r?.id === item.id)
        return hit ? { ...item, ...hit.patch } : item
      }))
    })
    return () => { cancelled = true }
  }, [apparel])

  /* ── Row helpers ── */
  const updateApparel = (id, p) => setApparel((prev) => prev.map((r) => r.id === id ? { ...r, ...p } : r))
  const removeApparel = (id) => setApparel((prev) => prev.filter((r) => r.id !== id))
  const duplicateApparel = (id) => setApparel((prev) => {
    const i = prev.findIndex((r) => r.id === id)
    if (i === -1) return prev
    return [...prev.slice(0, i + 1), { ...prev[i], id: uid() }, ...prev.slice(i + 1)]
  })
  const addApparel = () => setApparel((prev) => [...prev, { id: uid(), category: 'T-Shirt', item: '', color: '', size: '', qty: 1, unitPrice: 0 }])
  const linkStyleToRow = (rowId, style) => setApparel((prev) => prev.map((row) => {
    if (row.id !== rowId) return row
    const colour = style.colors?.find((c) => c.display_name.toLowerCase() === (row.color || '').trim().toLowerCase())
    const size = style.sizes?.find((z) => z.size_name.toLowerCase() === (row.size || '').trim().toLowerCase())
    const variant = style.variants?.find((v) => v.style_color_id === colour?.style_color_id && v.style_size_id === size?.style_size_id)
    return {
      ...row, styleId: style.id, styleCode: style.sku, brand: style.brand,
      productImage: style.image_url ?? row.productImage, styleDescription: style.description ?? row.styleDescription,
      item: row.item || style.name,
      availableColors: style.colors ?? [], availableSizes: style.sizes ?? [], availableVariants: style.variants ?? [],
      colorId: colour?.style_color_id, sizeId: size?.style_size_id,
      color: colour?.display_name ?? row.color, size: size?.size_name ?? row.size, sku: variant?.sku_code ?? row.sku,
    }
  }))
  const selectColor = (item, colorId) => {
    const color = item.availableColors?.find((v) => v.style_color_id === colorId)
    const variant = item.availableVariants?.find((v) => v.style_color_id === colorId && v.style_size_id === item.sizeId)
    updateApparel(item.id, { colorId, color: color?.display_name ?? '', sku: variant?.sku_code ?? '' })
  }
  const selectSize = (item, sizeId) => {
    const size = item.availableSizes?.find((v) => v.style_size_id === sizeId)
    const variant = item.availableVariants?.find((v) => v.style_size_id === sizeId && v.style_color_id === item.colorId)
    updateApparel(item.id, { sizeId, size: size?.size_name ?? '', sku: variant?.sku_code ?? '' })
  }
  const orderUnitWeightG = (row) => Number(row.availableSizes?.find((s) => s.style_size_id === row.sizeId)?.size_spec?.garment_weight_g) || 0

  const updateGangsheet = (id, p) => setGangsheet((prev) => prev.map((r) => r.id === id ? { ...r, ...p } : r))
  const updateGangsheetHeight = (id, height) => updateGangsheet(id, { height, qty: gangsheetSheetQty(height) })
  const removeGangsheet = (id) => setGangsheet((prev) => prev.filter((r) => r.id !== id))
  const addGangsheet = () => setGangsheet((prev) => [...prev, { id: uid(), width: 22, height: '', qty: 1, pricePerSheet: 0 }])
  const addGangsheetArtwork = () => setGangsheetArtworks((prev) => [...prev, { id: uid(), artworkNo: `AW-GS-${String(prev.length + 1).padStart(3, '0')}`, size: '', qty: 1 }])
  const updateGangsheetArtwork = (id, p) => setGangsheetArtworks((prev) => prev.map((r) => r.id === id ? { ...r, ...p } : r))
  const removeGangsheetArtwork = (id) => setGangsheetArtworks((prev) => prev.filter((r) => r.id !== id))

  const updateDtf = (id, p) => setDtf((prev) => prev.map((r) => r.id === id ? { ...r, ...p } : r))
  const removeDtf = (id) => setDtf((prev) => prev.filter((r) => r.id !== id))
  const addDtf = () => setDtf((prev) => [...prev, { id: uid(), artworkNo: `AW-TF-${String(prev.length + 1).padStart(3, '0')}`, width: '', height: '', qty: 1, unitPrice: 0 }])

  // Artwork(s) dragged/clicked in from the Lead Details "Artwork" panel become DTF
  // lines. First drop switches the order type to DTF and clears the empty starter
  // row; the CRM thumbnail shows instantly, then a stable copy is uploaded to
  // Printshop (the CRM URL is token-auth'd + temporary) and swapped in.
  useEffect(() => {
    if (!seedArtworks?.length) return
    setOrderType('dtf')
    const newRows = seedArtworks.map((a) => ({ id: uid(), artworkNo: a?.artwork_no || '', width: '', height: '', qty: 1, unitPrice: 0, frontImage: a?.thumbUrl || null }))
    setDtf((prev) => {
      const starter = prev.length === 1 && !String(prev[0].artworkNo).trim() && !prev[0].frontImage && !(Number(prev[0].width) > 0)
      const base = starter ? [] : prev
      const rows = newRows.map((r, i) => ({ ...r, artworkNo: r.artworkNo || `AW-TF-${String(base.length + i + 1).padStart(3, '0')}` }))
      return [...base, ...rows]
    })
    newRows.forEach(async (r, i) => {
      const a = seedArtworks[i]
      if (!a?.thumbUrl) return
      try {
        const blob = await (await fetch(a.thumbUrl)).blob()
        const dataUrl = await new Promise((res, rej) => { const rd = new FileReader(); rd.onload = () => res(rd.result); rd.onerror = rej; rd.readAsDataURL(blob) })
        const { url } = await printshop.uploadImage(dataUrl, `${a.artwork_no || 'artwork'}.jpg`)
        if (url) updateDtf(r.id, { frontImage: url })
      } catch { /* keep the CRM thumbnail for this session */ }
    })
  }, [seedNonce])  // eslint-disable-line react-hooks/exhaustive-deps

  /* ── Totals ── */
  const itemsTotal = useMemo(() => {
    if (orderType === 'apparel') return apparel.reduce((s, r) => s + r.unitPrice * r.qty, 0)
    if (orderType === 'gangsheet') return gangsheet.reduce((s, r) => s + r.pricePerSheet * r.qty, 0)
    return dtf.reduce((s, r) => s + r.unitPrice * r.qty, 0)
  }, [orderType, apparel, gangsheet, dtf])
  const apparelQty = useMemo(() => apparel.reduce((s, r) => s + r.qty, 0), [apparel])
  const apparelWeightLbs = useMemo(() => +(apparel.reduce((s, r) => s + orderUnitWeightG(r) * r.qty, 0) / GRAMS_PER_LB).toFixed(2), [apparel])
  const gangsheetQty = useMemo(() => gangsheet.reduce((s, r) => s + r.qty, 0), [gangsheet])
  const gangsheetArtworkCount = useMemo(() => gangsheetArtworks.reduce((s, r) => s + Math.max(1, Number(r.qty) || 1), 0), [gangsheetArtworks])
  const dtfQty = useMemo(() => dtf.reduce((s, r) => s + r.qty, 0), [dtf])

  const subtotal = itemsTotal
  const discountAmt = +(subtotal * (discountPct / 100)).toFixed(2)
  const charged = +(subtotal - discountAmt + Number(rushServices) + Number(shippingCharges)).toFixed(2)
  const taxAmt = +(charged * (taxPct / 100)).toFixed(2)
  const total = +(charged + taxAmt).toFixed(2)
  const balanceDue = +Math.max(0, total - (Number(amountPaid) || 0)).toFixed(2)
  const psStyle = PAYMENT_STATUS_STYLES[paymentStatus]
  // A converted order's payment is the invoice's payment — Printshop forces it
  // from the invoice on save, so those fields are shown read-only here.
  const convertLocked = Boolean(invoice)

  /* ── Save — the same payload Printshop's own screen builds ── */
  const buildItems = () => {
    if (orderType === 'apparel') return apparel.map((r) => ({
      category: r.category, item: r.item, color: r.color || null, size: r.size || null, qty: r.qty,
      unit_price: r.unitPrice, catalog_style_id: r.styleId || null, catalog_color_id: r.colorId || null,
      catalog_size_id: r.sizeId || null, catalog_sku: r.sku || null, brand: r.brand || null, model: r.styleCode || null,
      product_image: r.productImage || null, style_description: r.styleDescription || null,
      front_image: r.frontImage || null, back_image: r.backImage || null,
      front_mockup: r.frontMockup || null, back_mockup: r.backMockup || null,
    }))
    if (orderType === 'gangsheet') return gangsheet.map((r, i) => ({
      size: `22" x ${Number(r.height) || 0}"`, no_artworks: Math.max(1, gangsheetArtworkCount), qty: r.qty, price_per_sheet: r.pricePerSheet,
      front_image: i === 0 ? (gangsheetArtworks[0]?.image || null) : null,
      artworks: i === 0 ? gangsheetArtworks.map((a) => ({ artwork_no: a.artworkNo, size: a.size, image: a.image || null, qty: Math.max(1, Number(a.qty) || 1) })) : [],
    }))
    return dtf.map((r) => ({
      artwork_name: 'DTF Transfer', artwork_no: r.artworkNo || null,
      width_inches: Number(r.width) || null, height_inches: Number(r.height) || null,
      size: r.width && r.height ? `${r.width} x ${r.height} in` : null, qty: r.qty, unit_price: r.unitPrice,
      artwork_image: r.frontImage || null, front_image: r.frontImage || null, back_image: null,
    }))
  }

  const validate = () => {
    if (!customerId) return 'The lead has no linked customer yet'
    if (orderType === 'apparel') {
      if (!apparel.length) return 'Add at least one item'
      for (let i = 0; i < apparel.length; i++) {
        const r = apparel[i]
        if (!String(r.item).trim()) return `Row ${i + 1}: Item name is required`
        if (r.styleId) {
          if (!r.colorId) return `Row ${i + 1}: Select a colour`
          if (!r.sizeId) return `Row ${i + 1}: Select a size`
        }
        if (!(Number(r.unitPrice) > 0)) return `Row ${i + 1}: Enter a unit price`
      }
    }
    if (orderType === 'dtf') {
      if (!dtf.length) return 'Add at least one transfer'
      for (let i = 0; i < dtf.length; i++) {
        if (!String(dtf[i].artworkNo).trim()) return `Row ${i + 1}: Artwork No. is required`
        if (!(Number(dtf[i].width) > 0)) return `Row ${i + 1}: Width is required`
        if (!(Number(dtf[i].height) > 0)) return `Row ${i + 1}: Height is required`
        if (!(Number(dtf[i].unitPrice) > 0)) return `Row ${i + 1}: Enter a unit price`
      }
    }
    if (orderType === 'gangsheet') {
      for (let i = 0; i < gangsheet.length; i++) {
        if (!(Number(gangsheet[i].height) > 0)) return `Gangsheet ${i + 1}: Height is required`
        if (!(Number(gangsheet[i].pricePerSheet) > 0)) return `Gangsheet ${i + 1}: Enter a price per sheet`
      }
    }
    return null
  }

  const save = async () => {
    if (saving) return
    const err = validate()
    if (err) { notify?.(err, 'error'); return }
    setSaving(true)
    try {
      // A hand-typed amount is a real part payment and is sent; otherwise the
      // order stays Unpaid with nothing recorded — the customer pays through the
      // payment link, so no payment is created against the order here.
      const typedAmount = Number(amountPaid) > 0
      const order = await printshop.orders.create(conversationId, {
        customer_id: customerId,
        invoice_id: invoice?.id || null,
        quotation_id: quote?.id || invoice?.quote_id || null,
        order_type: orderType,
        order_date: orderDate,
        due_date: dueDate || null,
        payment_terms: paymentTerms,
        payment_method: paymentMethod || null,
        payment_status: paymentStatus,
        ...(typedAmount ? { amount_paid: Number(amountPaid) } : {}),
        payment_reference: paymentReference || null,
        payment_date: paymentDate || null,
        currency,
        rush_services: Number(rushServices) || 0,
        shipping_charges: Number(shippingCharges) || 0,
        discount_pct: Number(discountPct) || 0,
        tax_pct: Number(taxPct) || 0,
        notes: orderNotes || null,
        contact_name: contactName || null,
        contact_email: contactEmail || null,
        contact_phone: contactPhone || null,
        shipping_name: shippingName || null,
        shipping_address: shippingAddress || null,
        items: buildItems(),
      })
      notify?.(`Sales order ${order.order_number} created in Printshop`, 'success')
      onSaved?.(order)
    } catch (e) {
      notify?.(e?.message || 'Sales order could not be created', 'error')
    } finally { setSaving(false) }
  }

  const SaveBtn = ({ label }) => (
    <button className="no-topbar-btn no-topbar-save" onClick={save} disabled={saving}>
      <Save size={14} /> {saving ? 'Saving…' : label}
    </button>
  )

  return (
    <div className="no-page ps-embedded">
      {/* ── Top action bar ── */}
      <div className="no-topbar">
        <span style={{ alignSelf: 'center', fontSize: 12.5, fontWeight: 700, color: '#0f1f3d', marginRight: 'auto' }}>
          {invoice ? `Convert to Sales Order — ${invoiceNumber}` : `New Sales Order — ${customerText}`}
        </span>
        <button className="no-topbar-btn no-topbar-cancel" onClick={onCancel}>Cancel</button>
        <SaveBtn label={invoice ? 'Create Sales Order' : 'Save Order'} />
      </div>

      {/* ── Info bar ── */}
      <div className="no-info-bar">
        <div className="no-info-field no-order-type-field">
          <span className="no-info-label">Order Type <span style={{ color: '#ef4444' }}>*</span></span>
          {[{ key: 'apparel', label: 'Custom Printed Apparel' }, { key: 'gangsheet', label: 'DTF Gangsheet' }, { key: 'dtf', label: 'DTF Transfers' }].map(({ key, label }) => (
            <label key={key} className="no-type-inline">
              <input type="radio" name="orderType" checked={orderType === key} disabled={Boolean(invoice)} onChange={() => setOrderType(key)} />
              {label}
            </label>
          ))}
        </div>
        <div className="no-info-field">
          <span className="no-info-label">Order #</span>
          <strong className="no-info-value no-order-badge">Auto</strong>
          <small>Auto generated</small>
        </div>
        <div className="no-info-field no-info-select-field">
          <span className="no-info-label">{orderType === 'apparel' ? 'Invoice' : 'Quote'}</span>
          <input className="no-info-select" value={orderType === 'apparel' ? invoiceNumber : quoteNumber} placeholder={orderType === 'apparel' ? 'No invoice' : 'No quote'} readOnly />
        </div>
        <div className="no-info-field no-info-select-field">
          <span className="no-info-label">Customer <span style={{ color: '#ef4444' }}>*</span></span>
          <input className="no-info-select no-customer-input" value={customerText} readOnly />
        </div>
        <div className="no-info-field no-info-select-field">
          <span className="no-info-label">Order Date</span>
          <input type="date" className="no-info-select" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} />
        </div>
        <div className="no-info-field no-info-select-field">
          <span className="no-info-label">Due Date</span>
          <input type="date" className="no-info-select" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </div>
        <div className="no-info-field no-info-select-field">
          <span className="no-info-label">Payment Status{convertLocked && ' (from invoice)'}</span>
          <select className="no-info-select no-payment-status-select" value={paymentStatus} disabled={convertLocked} onChange={(e) => setPaymentStatus(e.target.value)} style={{ color: psStyle.color, fontWeight: 700 }}>
            {PAYMENT_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div className="no-info-field no-info-select-field">
          <span className="no-info-label">Sales Agent</span>
          <input className="no-info-select" value={agentName || ''} placeholder="—" readOnly />
        </div>
      </div>

      {/* ── Two-column body ── */}
      <div className="no-body no-body-cols">
        <div className="no-main">

          {/* Table card */}
          <div className="no-card">
            <div className="dap-section-head">
              <h3 className="no-section-title">
                {orderType === 'apparel' && 'Custom Printed Apparel'}
                {orderType === 'gangsheet' && 'DTF Gangsheet'}
                {orderType === 'dtf' && 'DTF Transfers'}
              </h3>
            </div>

            {/* Apparel */}
            {orderType === 'apparel' && (
              <>
                <p className="nq-items-hint">Pick a style on each line — item, colours, sizes and SKU fill in automatically. Upload the front / back artwork (and optional mockups) right here.</p>
                <div className="no-table-wrap">
                  <table className="no-table no-catalog-apparel-table">
                    <thead>
                      <tr>
                        <th style={{ width: 42 }}>S.No</th><th style={{ minWidth: 140 }}>Style</th><th>Category</th><th>Item</th>
                        <th>Color</th><th>Size</th><th>SKU</th><th>Qty</th><th>Artwork</th><th>Mockup <small>Optional</small></th><th>Unit Price</th><th>Amount</th><th>Weight</th><th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {apparel.map((row, idx) => (
                        <tr key={row.id} className="no-row">
                          <td className="no-td-num">{idx + 1}</td>
                          <td><ApparelStyleSelect value={row.styleCode} onSelect={(style) => linkStyleToRow(row.id, style)} onError={(m) => notify?.(m, 'error')} /></td>
                          <td><select className="no-table-select" value={row.category} onChange={(e) => updateApparel(row.id, { category: e.target.value })}>{APPAREL_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></td>
                          <td>
                            <div className="nq-quote-product"><div className="nq-quote-product-image">{row.productImage ? <img src={row.productImage} alt={row.item} /> : <Package size={20} />}</div><div><strong>{row.item || 'Legacy apparel item'}</strong><span>Brand: {row.brand || '—'}</span><span>Style: {row.styleCode || '—'}</span></div></div>
                          </td>
                          <td>{row.styleId ? <select className="no-table-select" value={row.colorId ?? ''} onChange={(e) => selectColor(row, e.target.value)}><option value="">Select color</option>{(row.availableColors ?? []).map((c) => <option key={c.style_color_id} value={c.style_color_id}>{c.display_name}</option>)}</select> : <input className="no-table-input" value={row.color} onChange={(e) => updateApparel(row.id, { color: e.target.value })} />}</td>
                          <td>{row.styleId ? <select className="no-table-select no-size-select" value={row.sizeId ?? ''} onChange={(e) => selectSize(row, e.target.value)}><option value="">Select size</option>{(row.availableSizes ?? []).map((z) => <option key={z.style_size_id} value={z.style_size_id}>{z.size_name}</option>)}</select> : <input className="no-table-input" value={row.size} onChange={(e) => updateApparel(row.id, { size: e.target.value })} />}</td>
                          <td><code className="nq-item-sku">{row.sku || (row.colorId && row.sizeId ? 'No SKU' : 'Select color + size')}</code></td>
                          <td><input type="number" className="no-table-input" min={1} value={row.qty} onFocus={(e) => e.target.select()} onChange={(e) => updateApparel(row.id, { qty: Math.max(1, +e.target.value) })} /></td>
                          <td><div className="nq-artwork-pair">
                            <ImageUploadCell imageUrl={row.frontImage} label="Front" onUpload={(url, dim, err) => err ? notify?.(err, 'error') : updateApparel(row.id, { frontImage: url })} onRemove={() => updateApparel(row.id, { frontImage: null })} />
                            <ImageUploadCell imageUrl={row.backImage} label="Back" onUpload={(url, dim, err) => err ? notify?.(err, 'error') : updateApparel(row.id, { backImage: url })} onRemove={() => updateApparel(row.id, { backImage: null })} />
                          </div></td>
                          <td><div className="nq-artwork-pair">
                            <ImageUploadCell imageUrl={row.frontMockup} label="Front" onUpload={(url, dim, err) => err ? notify?.(err, 'error') : updateApparel(row.id, { frontMockup: url })} onRemove={() => updateApparel(row.id, { frontMockup: null })} />
                            <ImageUploadCell imageUrl={row.backMockup} label="Back" onUpload={(url, dim, err) => err ? notify?.(err, 'error') : updateApparel(row.id, { backMockup: url })} onRemove={() => updateApparel(row.id, { backMockup: null })} />
                          </div></td>
                          <td><div className="no-price-input"><span>$</span><input type="number" min={0} step="any" value={row.unitPrice} onFocus={(e) => e.target.select()} onChange={(e) => updateApparel(row.id, { unitPrice: +e.target.value })} /></div></td>
                          <td className="no-td-amount">${fmt(row.unitPrice * row.qty)}</td>
                          <td>{orderUnitWeightG(row) ? `${(orderUnitWeightG(row) * row.qty / GRAMS_PER_LB).toFixed(2)} lbs` : '—'}</td>
                          <td>
                            <button className="no-action-icon-btn" onClick={() => duplicateApparel(row.id)} title="Add another of this item"><Copy size={13} /></button>
                            <button className="no-action-icon-btn no-delete-icon" onClick={() => removeApparel(row.id)} title="Remove row"><Trash2 size={13} /></button>
                          </td>
                        </tr>
                      ))}
                      {apparel.length === 0 && <tr><td colSpan={14} style={{ textAlign: 'center', color: '#94a3b8', padding: '26px 0' }}>No items — click "Add Item", then pick a style on the row.</td></tr>}
                    </tbody>
                    <tfoot><tr className="live-summary-row">
                      <td colSpan={7}><span className="live-summary-title">Apparel Summary</span></td>
                      <td><div className="live-summary-stat"><span>Total Qty</span><strong>{apparelQty}</strong></div></td>
                      <td><div className="live-summary-stat"><span>Total Artworks</span><strong>{apparel.length}</strong></div></td>
                      <td><div className="live-summary-stat"><span>Total Weight</span><strong>{apparelWeightLbs ? `${apparelWeightLbs} lbs` : '—'}</strong></div></td>
                      <td></td>
                      <td><div className="live-summary-stat live-summary-total"><span>Section Total</span><strong>${fmt(itemsTotal)}</strong></div></td>
                      <td colSpan={2}></td>
                    </tr></tfoot>
                  </table>
                </div>
                <button className="no-add-item-btn" onClick={addApparel}><Plus size={13} /> Add Item</button>
              </>
            )}

            {/* Gangsheet */}
            {orderType === 'gangsheet' && (
              <>
                <div className="no-table-wrap">
                  <table className="no-table no-gangsheet-spec-table">
                    <thead><tr>
                      <th style={{ width: 42 }}>S.No</th><th>Width (in)</th><th>Height (in)</th><th>Artworks</th>
                      <th>Sheets <small>Auto / 108 in</small></th><th>Price/Sheet (USD)</th><th>Amount (USD)</th><th></th>
                    </tr></thead>
                    <tbody>
                      {gangsheet.map((row, idx) => (
                        <tr key={row.id} className="no-row">
                          <td className="no-td-num">{idx + 1}</td>
                          <td><div className="no-fixed-dimension"><strong>22</strong><span>in</span></div></td>
                          <td><div className="no-dimension-field"><input type="number" className="no-table-input" min={1} step="any" placeholder="Height" value={row.height} onChange={(e) => updateGangsheetHeight(row.id, e.target.value)} /><span>in</span></div></td>
                          <td><strong>{gangsheetArtworkCount}</strong></td>
                          <td><output className="no-auto-sheets" title={`One sheet per ${GANGSHEET_BREAK_HEIGHT} inches`}>{row.qty}</output></td>
                          <td><div className="no-price-input"><span>$</span><input type="number" min={0} step="any" value={row.pricePerSheet} onFocus={(e) => e.target.select()} onChange={(e) => updateGangsheet(row.id, { pricePerSheet: +e.target.value })} /></div></td>
                          <td className="no-td-amount">${fmt(row.pricePerSheet * row.qty)}</td>
                          <td><button className="no-action-icon-btn no-delete-icon" onClick={() => removeGangsheet(row.id)} title="Remove row"><Trash2 size={13} /></button></td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot><tr className="live-summary-row">
                      <td colSpan={3}><span className="live-summary-title">Gangsheet Summary</span></td>
                      <td><div className="live-summary-stat"><span>Total Artworks</span><strong>{gangsheetArtworkCount}</strong></div></td>
                      <td><div className="live-summary-stat"><span>Total Sheets</span><strong>{gangsheetQty}</strong></div></td>
                      <td></td>
                      <td><div className="live-summary-stat live-summary-total"><span>Section Total</span><strong>${fmt(itemsTotal)}</strong></div></td>
                      <td></td>
                    </tr></tfoot>
                  </table>
                </div>
                <button className="no-add-item-btn" onClick={addGangsheet}><Plus size={13} /> Add Item</button>
                <h3 className="no-subsection-title">Artworks in Gangsheet</h3>
                <div className="no-table-wrap">
                  <table className="no-table no-gangsheet-art-table">
                    <thead><tr><th>S.No</th><th>Artwork No.</th><th>Artwork</th><th>Artwork Size</th><th>Qty</th><th>Action</th></tr></thead>
                    <tbody>{gangsheetArtworks.map((row, idx) => (
                      <tr key={`art-${row.id}`}>
                        <td className="no-td-num">{idx + 1}</td>
                        <td><input className="no-table-input no-artwork-number-input" value={row.artworkNo} onChange={(e) => updateGangsheetArtwork(row.id, { artworkNo: e.target.value })} /></td>
                        <td><ImageUploadCell imageUrl={row.image} label="Upload" onUpload={(url, dim, err) => err ? notify?.(err, 'error') : updateGangsheetArtwork(row.id, { image: url, ...(dim?.artwork_size && !row.size ? { size: dim.artwork_size } : {}) })} onRemove={() => updateGangsheetArtwork(row.id, { image: null })} /></td>
                        <td><input className="no-table-input" placeholder="e.g. 5 x 7 in" value={row.size} onChange={(e) => updateGangsheetArtwork(row.id, { size: e.target.value })} /></td>
                        <td><input type="number" className="no-table-input" min={1} value={row.qty} onFocus={(e) => e.currentTarget.select()} onChange={(e) => updateGangsheetArtwork(row.id, { qty: Math.max(1, Number(e.target.value) || 1) })} /></td>
                        <td><button type="button" className="no-action-icon-btn no-delete-icon" onClick={() => removeGangsheetArtwork(row.id)} title="Delete artwork"><Trash2 size={13} /></button></td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
                <button className="no-add-item-btn" onClick={addGangsheetArtwork}><Plus size={13} /> Add Artwork</button>
              </>
            )}

            {/* DTF Transfers */}
            {orderType === 'dtf' && (
              <>
                <div className="no-table-wrap">
                  <table className="no-table">
                    <thead><tr>
                      <th style={{ width: 42 }}>S.No</th><th>Artwork No.</th><th>Width (in)</th><th>Height (in)</th>
                      <th>Qty</th><th>Artwork</th><th>Rate (USD)</th><th>Amount (USD)</th><th></th>
                    </tr></thead>
                    <tbody>
                      {dtf.map((row, idx) => (
                        <tr key={row.id} className="no-row">
                          <td className="no-td-num">{idx + 1}</td>
                          <td><input type="text" className="no-table-input no-table-input-wide" placeholder="AW-TF-001" value={row.artworkNo} onChange={(e) => updateDtf(row.id, { artworkNo: e.target.value })} /></td>
                          <td><input type="number" className="no-table-input" min={0.01} step={0.01} placeholder="Width" value={row.width} onChange={(e) => updateDtf(row.id, { width: e.target.value })} /></td>
                          <td><input type="number" className="no-table-input" min={0.01} step={0.01} placeholder="Height" value={row.height} onChange={(e) => updateDtf(row.id, { height: e.target.value })} /></td>
                          <td><input type="number" className="no-table-input" min={1} value={row.qty} onFocus={(e) => e.target.select()} onChange={(e) => updateDtf(row.id, { qty: Math.max(1, +e.target.value) })} /></td>
                          <td><ImageUploadCell imageUrl={row.frontImage} label="Artwork" onUpload={(url, dim, err) => err ? notify?.(err, 'error') : updateDtf(row.id, { frontImage: url, ...(dim?.artwork_size && !row.width ? parseDimensions(dim.artwork_size) : {}) })} onRemove={() => updateDtf(row.id, { frontImage: null })} /></td>
                          <td><div className="no-price-input"><span>$</span><input type="number" min={0} step="any" value={row.unitPrice} onFocus={(e) => e.target.select()} onChange={(e) => updateDtf(row.id, { unitPrice: +e.target.value })} /></div></td>
                          <td className="no-td-amount">${fmt(row.unitPrice * row.qty)}</td>
                          <td><button className="no-action-icon-btn no-delete-icon" onClick={() => removeDtf(row.id)} title="Remove row"><Trash2 size={13} /></button></td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot><tr className="live-summary-row">
                      <td colSpan={3}><span className="live-summary-title">DTF Summary</span></td>
                      <td><div className="live-summary-stat"><span>Total Artworks</span><strong>{dtf.length}</strong></div></td>
                      <td><div className="live-summary-stat"><span>Total Qty</span><strong>{dtfQty}</strong></div></td>
                      <td></td>
                      <td><div className="live-summary-stat live-summary-total"><span>Section Total</span><strong>${fmt(itemsTotal)}</strong></div></td>
                      <td colSpan={2}></td>
                    </tr></tfoot>
                  </table>
                </div>
                <button className="no-add-item-btn" onClick={addDtf}><Plus size={13} /> Add Item</button>
              </>
            )}
          </div>

          {/* Bottom 3-panel row */}
          <div className="no-bottom-panels">
            <div className="no-card no-contact-card">
              <div className="no-panel-header">
                <h4 className="no-panel-title">Main Contact</h4>
                <button className="no-panel-edit-btn" onClick={() => setEditingContact((v) => !v)}>{editingContact ? <><X size={13} /> Cancel</> : <><Edit3 size={13} /> Edit</>}</button>
              </div>
              {editingContact ? (
                <div className="no-contact-edit">
                  <input className="no-contact-input" placeholder="Name" value={contactName} onChange={(e) => setContactName(e.target.value)} />
                  <input className="no-contact-input" placeholder="Email" type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} />
                  <input className="no-contact-input" placeholder="Phone" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} />
                  <button className="no-contact-save-btn" onClick={() => setEditingContact(false)}><Check size={12} /> Save</button>
                </div>
              ) : (
                <div className="no-contact-details">
                  {contactName ? <p className="no-contact-name">{contactName}</p> : <p className="no-contact-empty">No contact info</p>}
                  {contactEmail && <p className="no-contact-line">{contactEmail}</p>}
                  {contactPhone && <p className="no-contact-line">{contactPhone}</p>}
                </div>
              )}
            </div>

            <div className="no-card no-shipping-card">
              <div className="no-panel-header">
                <h4 className="no-panel-title">Shipping Address</h4>
                <button className="no-panel-edit-btn" onClick={() => setEditingShipping((v) => !v)}>{editingShipping ? <><X size={13} /> Cancel</> : <><Edit3 size={13} /> Edit</>}</button>
              </div>
              {editingShipping ? (
                <div className="no-contact-edit">
                  <input className="no-contact-input" placeholder="Ship to name" value={shippingName} onChange={(e) => setShippingName(e.target.value)} />
                  <textarea className="no-contact-textarea" placeholder="Full address" rows={3} value={shippingAddress} onChange={(e) => setShippingAddress(e.target.value)} />
                  <button className="no-contact-save-btn" onClick={() => setEditingShipping(false)}><Check size={12} /> Save</button>
                </div>
              ) : (
                <div className="no-contact-details">
                  {shippingName ? <p className="no-contact-name">{shippingName}</p> : <p className="no-contact-empty">No shipping address</p>}
                  {shippingAddress && shippingAddress.split(',').map((l, i) => <p key={i} className="no-contact-line">{l.trim()}</p>)}
                </div>
              )}
            </div>

            <div className="no-card no-notes-card">
              <div className="no-panel-header"><h4 className="no-panel-title">Order Notes</h4></div>
              <textarea className="no-notes-textarea" placeholder="Internal notes about this order..." value={orderNotes} onChange={(e) => setOrderNotes(e.target.value)} />
            </div>
          </div>
        </div>

        {/* Right sidebar */}
        <div className="no-sidebar">
          <div className="no-card no-pricing-card">
            <h4 className="no-section-title">Price Summary</h4>
            <div className="no-pricing-row"><span>Items Total</span><strong>${fmt(itemsTotal)}</strong></div>
            <div className="no-pricing-row"><span>Rush Services</span><div className="no-pricing-input-group"><span className="no-pricing-sym">$</span><input type="number" className="no-pricing-input" min={0} step={0.01} value={rushServices} onFocus={(e) => e.target.select()} onChange={(e) => setRushServices(+e.target.value)} /></div></div>
            <div className="no-pricing-row"><span>Shipping Charges</span><div className="no-pricing-input-group"><span className="no-pricing-sym">$</span><input type="number" className="no-pricing-input" min={0} step={0.01} value={shippingCharges} onFocus={(e) => e.target.select()} onChange={(e) => setShippingCharges(+e.target.value)} /></div></div>
            <div className="no-pricing-row no-pricing-subtotal"><span>Subtotal</span><strong>${fmt(subtotal)}</strong></div>
            <div className="no-pricing-row"><span>Discount</span><div className="no-pricing-input-group"><input type="number" className="no-pricing-input no-pricing-pct" min={0} max={100} value={discountPct} onFocus={(e) => e.target.select()} onChange={(e) => setDiscountPct(+e.target.value)} /><span className="no-pricing-sym">%</span><span className="no-pricing-neg">-${fmt(discountAmt)}</span></div></div>
            <div className="no-pricing-row"><span>Tax</span><div className="no-pricing-input-group"><input type="number" className="no-pricing-input no-pricing-pct" min={0} max={100} value={taxPct} onFocus={(e) => e.target.select()} onChange={(e) => setTaxPct(+e.target.value)} /><span className="no-pricing-sym">%</span><strong>${fmt(taxAmt)}</strong></div></div>
            <div className="no-pricing-total-row"><span>Total</span><strong className="no-net-amount">${fmt(total)}</strong></div>
          </div>

          <div className="no-card no-payment-card">
            <h4 className="no-section-title">Payment Information</h4>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div className="no-payment-field">
                <label className="no-payment-label">Payment Terms</label>
                <select className="no-info-select" value={paymentTerms} disabled={convertLocked} onChange={(e) => {
                  const val = e.target.value
                  setPaymentTerms(val)
                  if (val === 'Paid') { setPaymentStatus('Paid'); setAmountPaid(total) }
                  else if (paymentTerms === 'Paid' && Number(amountPaid) === Number(total)) { setPaymentStatus('Unpaid'); setAmountPaid(0) }
                }}>
                  {PAYMENT_TERMS.map((t) => <option key={t}>{t}</option>)}
                </select>
              </div>
              <div className="no-payment-field">
                <label className="no-payment-label">Payment Method</label>
                <select className="no-info-select" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
                  {paymentMethod && !PM_KNOWN.includes(paymentMethod) && <option value={paymentMethod}>{paymentMethod}</option>}
                  <option value="cashapp">CashApp</option><option value="zelle">Zelle</option><option value="paypal">PayPal</option>
                  <option value="shopify">Shopify</option><option value="bank_transfer">Bank Transfer</option>
                  <option value="deposit">Deposit</option><option value="cash">Cash</option><option value="other">Other</option>
                </select>
              </div>
              <div className="no-payment-field">
                <label className="no-payment-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>Amount Received</span>
                  {!convertLocked && <button type="button" onClick={() => { setAmountPaid(total); setPaymentStatus('Paid') }} style={{ fontSize: 10.5, color: '#2563eb', background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontWeight: 700 }}>Full</button>}
                </label>
                <div style={{ position: 'relative', width: '100%' }}>
                  <span style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: '#6b7280', fontWeight: 600, pointerEvents: 'none' }}>$</span>
                  <input type="number" className="no-info-select" style={{ width: '100%', paddingLeft: 22 }} min={0} step={0.01} value={amountPaid} disabled={convertLocked} onFocus={(e) => e.target.select()} onChange={(e) => { const v = Math.max(0, +e.target.value); setAmountPaid(v); setPaymentStatus(v <= 0 ? 'Unpaid' : v >= total ? 'Paid' : 'Partial') }} />
                </div>
              </div>
              <div className="no-payment-field">
                <label className="no-payment-label">Currency</label>
                <select className="no-info-select" value={currency} onChange={(e) => setCurrency(e.target.value)}>
                  <option value="USD">USD - US Dollar</option><option value="EUR">EUR - Euro</option><option value="CAD">CAD - Canadian Dollar</option><option value="GBP">GBP - British Pound</option><option value="AUD">AUD - Australian Dollar</option>
                </select>
              </div>
              <div className="no-payment-field">
                <label className="no-payment-label">Payment Reference</label>
                <input type="text" className="no-info-select" placeholder="Txn / confirmation #" value={paymentReference} onChange={(e) => setPaymentReference(e.target.value)} />
              </div>
              <div className="no-payment-field">
                <label className="no-payment-label">Payment Date</label>
                <input type="date" className="no-info-select" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} />
              </div>
            </div>
            <div className="no-pricing-row" style={{ marginTop: 10 }}><span>Balance Due</span><strong style={{ color: balanceDue > 0 ? '#dc2626' : '#16a34a' }}>${fmt(balanceDue)}</strong></div>
            <div className="no-payment-field" style={{ marginTop: 8 }}>
              <label className="no-payment-label">Payment Status</label>
              <select className="no-info-select no-payment-status-select" value={paymentStatus} disabled={convertLocked} onChange={(e) => setPaymentStatus(e.target.value)} style={{ color: psStyle.color, fontWeight: 700, background: psStyle.bg }}>
                {PAYMENT_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            <p style={{ marginTop: 8, fontSize: 11, color: '#6b7280', lineHeight: 1.5 }}>
              {convertLocked
                ? <>This order's payment <strong>follows invoice {invoiceNumber}</strong> ({invoice?.status}). It turns <strong>Paid</strong> here automatically once that invoice is paid — the customer pays it through the payment link on the Payment tab. To mark it paid now, settle the invoice, not the order.</>
                : <>A sales order stays <strong>Unpaid</strong> — the customer pays through the payment link, and only that records the payment. Set an amount here only to log a payment already received.</>}
            </p>
          </div>
        </div>
      </div>

      {/* Sticky bottom bar */}
      <div className="no-bottom-bar">
        <div className="no-bottom-left">
          <button className="no-topbar-btn no-topbar-cancel" onClick={onCancel}>Cancel</button>
        </div>
        <SaveBtn label={invoice ? 'Create Sales Order' : 'Save Order'} />
      </div>
    </div>
  )
}
