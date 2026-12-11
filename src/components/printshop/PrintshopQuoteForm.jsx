// ============================================================
// Printshop's New Quotation screen, inside the lead panel.
//
// A port of decoinks-frontend/src/pages/NewQuotationPage.tsx: the same sections
// in the same order, the same fields, the same maths, and — the part that
// matters — the same items payload, because Save posts it to Printshop's own
// quotations service. The quote number, revision, totals and pipeline events are
// therefore whatever Printshop does, not a second opinion about it.
//
// Differences, all deliberate:
//   · it opens filled in from the chat, and from the linked Printshop customer;
//   · there is no Drive picker — front / back artwork is picked or dropped from
//     the desktop on the row itself, and is stored by Printshop exactly as its
//     own quotation screen stores it, so the line carries the same URL;
//   · Save / Preview / Send to Chat replace Save / Preview PDF / Send to
//     Customer, because sending here means sending into the conversation.
// ============================================================
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown, ClipboardList, Edit3, ExternalLink, Eye, MessageCircle, Package, Plus, Save, Send, Trash2, User2,
} from 'lucide-react'
import { printshop, matchColour, matchSize, psImgFallback, PAYMENT_METHODS, paymentMethodCode, isPaymentMethodCode, paymentMethodForQuote } from '../../lib/printshop.js'
import { ApparelStyleSelect } from './ApparelStyleSelect.jsx'
import { ArtworkPair, ArtworkUploadCell } from './ArtworkUploadCell.jsx'
import { useXv } from '../../lib/xv.js'
import { useCustomerAddressGate } from './CustomerAddressDialog.jsx'
import '../../styles/xv-quote-invoice.css'

const uid = () => Math.random().toString(36).slice(2, 8)
const fmt = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const cn = (...xs) => xs.filter(Boolean).join(' ')
const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const addDays = (date, days) => {
  const d = new Date(`${date}T00:00:00`)
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const formatCustomerAddress = (address) =>
  address
    ? [address.line1, address.line2, address.city, address.state, address.zipcode, address.country]
        .map((v) => String(v ?? '').trim()).filter(Boolean).join(', ')
    : ''

const normalizeAddress = (value) => String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '')
const addressesMatch = (billing, shipping) => {
  const b = normalizeAddress(billing), s = normalizeAddress(shipping)
  return Boolean(b && s && b === s)
}

const customerSavedAddresses = (customer) => {
  const addresses = Array.isArray(customer.addresses) ? customer.addresses : []
  const billingRecord = addresses.find((a) => a.address_type === 'billing')
  const shippingRecord = addresses.find((a) => a.address_type === 'shipping')
  const builtAddress = [customer.address_line1, customer.city, customer.state, customer.zip, customer.country]
    .map((v) => String(v ?? '').trim()).filter(Boolean).join(', ')
  const billing = String(customer.billing_address ?? '').trim() || formatCustomerAddress(billingRecord) || builtAddress
  const shipping = formatCustomerAddress(shippingRecord) || builtAddress || billing
  return { billing, shipping }
}

const APPAREL_CATEGORIES = ['T-Shirt', 'Hoodie', 'Sweatshirt', 'Polo Shirt', 'Tank Top', 'Long Sleeve', 'Jacket', 'Cap / Hat', 'Kids Apparel', 'Other']
const GANGSHEET_SIZES = ['22" x 60"', '22" x 120"', '24" x 60"', '30" x 60"']
const APPAREL_SIZE_OPTIONS = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', 'One Size', 'S:10, M:20, L:15']
const GRAMS_PER_LB = 453.59237

const formatTransferSize = (width, height) => {
  const w = String(width).trim(), h = String(height).trim()
  if (w && h) return `${w}" x ${h}"`
  if (w) return `${w}" wide`
  if (h) return `${h}" high`
  return 'DTF Transfer'
}

// Ek catalogue style ko ek apparel row par lagana. Dono raste isi se guzarte
// hain — agent ka picker, aur prefill ka code se jodna — taaki row dono soorat
// me bilkul ek jaisi bane.
function applyStyle(item, style) {
  // Naam jaisa likha hai waisa nahi, matlab ke hisaab se milao: "Large" = "L",
  // "4XL" = "XXXXL", "Adult M" = "M". Warna size match hota hi nahi tha aur row
  // "Custom..." par gir jaati thi.
  const colour = matchColour(style.colors, item.variant)
  const size = matchSize(style.sizes, item.sizes)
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
    variant: colour?.display_name ?? item.variant, sizes: size?.size_name ?? item.sizes,
    sku: variant?.sku_code ?? item.sku,
  }
}

const INITIAL_CHARGES = [
  { key: 'artwork', label: 'Artwork Services', description: 'Artwork setup & editing', enabled: false, stdCost: 0, quotedCost: 0 },
  { key: 'packaging', label: 'Packaging', description: 'Poly mailer + label', enabled: false, stdCost: 0, quotedCost: 0 },
  { key: 'shipping', label: 'Estimated Shipping', description: 'Shipping & handling', enabled: false, stdCost: 0, quotedCost: 0 },
  { key: 'discount', label: 'Discount', description: 'Special discount', enabled: false, stdCost: 0, quotedCost: 0 },
]

function calculateQuotationTotals({ productTotals, otherCharges }) {
  const itemsTotal = productTotals.apparel + productTotals.gangsheet + productTotals.transfers
  const enabled = otherCharges.filter((c) => c.enabled)
  const shipping = enabled.find((c) => c.key === 'shipping')?.quotedCost ?? 0
  const nonTaxCharges = enabled
    .filter((c) => !['shipping', 'discount'].includes(c.key))
    .reduce((sum, c) => sum + c.quotedCost, 0)
  const discount = enabled.find((c) => c.key === 'discount')?.quotedCost ?? 0
  const subtotal = itemsTotal + shipping + nonTaxCharges
  // Discount always REDUCES the total, so subtract the magnitude either way.
  const finalTotal = +(Math.max(subtotal - Math.abs(discount), 0)).toFixed(2)
  return { itemsTotal, shipping, subtotal, discount, finalTotal }
}

const QUOTE_TABS = [
  { key: 'apparel', icon: '👕', label: 'Custom Printed Apparel', desc: 'T-Shirts, Hoodies, Caps with DTF / screen prints', color: '#0ea5e9' },
  { key: 'dtf', icon: '🖨️', label: 'DTF Transfers', desc: 'Gang-sheet cut heat transfers quoted by size & qty', color: '#f97316' },
  { key: 'gangsheet', icon: '📐', label: 'Gangsheet', desc: 'Full gang sheets with multiple artwork designs', color: '#8b5cf6' },
]

/* ── Small pieces, ported ─────────────────────────────────────────────────── */

function CustomerCombobox({ value, onChange }) {
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState([])
  const ref = useRef(null)
  useEffect(() => {
    if (!value) { setRows([]); return }
    let live = true
    const t = setTimeout(() => {
      printshop.customers.search(value).then((r) => { if (live) setRows(r) }).catch(() => {})
    }, 200)
    return () => { live = false; clearTimeout(t) }
  }, [value])
  useEffect(() => {
    const handler = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <input className="nq-select" placeholder="Search customer name..." value={value}
        onChange={(e) => { onChange(e.target.value); setOpen(true) }} onFocus={() => setOpen(true)} />
      {open && rows.length > 0 && (
        <div className="nq-dropdown" style={{ position: 'absolute', zIndex: 50, width: '100%', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 6, boxShadow: '0 4px 12px rgba(0,0,0,0.1)' }}>
          {rows.map((c) => (
            <button key={c.id} type="button" className="nq-dropdown-item" style={{ display: 'block', width: '100%', textAlign: 'left', padding: '6px 12px' }}
              onMouseDown={() => { onChange(c.name, c.id); setOpen(false) }}>
              <div style={{ fontWeight: 500 }}>{c.name}</div>
              {c.company_name && <div style={{ fontSize: 11, color: '#64748b' }}>{c.company_name}</div>}
              {c.email && <div style={{ fontSize: 11, color: '#94a3b8' }}>{c.email}</div>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function QuoteHeader({ status, quoteNumber, revisionNumber, quoteDate, setQuoteDate, entryDate, setEntryDate,
  validUntil, setValidUntil, agent, setAgent, leadNumber, customerName, source }) {
  return (
    <section className="nq-info-bar">
      <div className="nq-info-field">
        <label>Quote #</label>
        <div className="nq-quote-num"><input className="nq-input nq-input-readonly" value={quoteNumber || 'AUTO-GENERATED'} readOnly /></div>
      </div>
      <div className="nq-info-field"><label>Revision</label><input className="nq-input nq-input-readonly" value={`Rev ${Math.max(revisionNumber - 1, 0)}`} readOnly /></div>
      <div className="nq-info-field"><label>Status</label><div><span className="nq-badge nq-badge-draft">{status}</span></div></div>
      <div className="nq-info-field"><label>Lead #</label>{leadNumber ? <span className="nq-link-btn">{leadNumber}</span> : <span className="nq-muted">—</span>}</div>
      <div className="nq-info-field"><label>Customer</label><input className="nq-input nq-input-readonly" value={customerName || 'Not selected'} readOnly /></div>
      <div className="nq-info-field"><label>Quote Date</label><input className="nq-input" type="date" value={quoteDate} onChange={(e) => { setQuoteDate(e.target.value); setValidUntil(addDays(e.target.value, 7)) }} /></div>
      <div className="nq-info-field"><label>Entry Date</label><input className="nq-input" type="date" value={entryDate} onChange={(e) => setEntryDate(e.target.value)} /></div>
      <div className="nq-info-field"><label>Valid Until</label><input className="nq-input" type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} /><span className="nq-validity-hint">7 days validity</span></div>
      <div className="nq-info-field"><label>Source</label><div className="nq-source-select"><MessageCircle size={14} className="nq-source-icon" /><input className="nq-input nq-input-readonly" placeholder="Source" value={source} readOnly /></div></div>
      <div className="nq-info-field">
        <label>Sales Agent</label>
        <input className="nq-input" placeholder="Agent name" value={agent} onChange={(e) => setAgent(e.target.value)} />
      </div>
    </section>
  )
}

function SummaryItem({ label, value }) {
  if (!value) return null
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
      <span style={{ fontSize: 10.5, fontWeight: 600, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</span>
      <span style={{ fontSize: 13, color: '#1e293b', overflow: 'hidden', textOverflow: 'ellipsis' }}>{value}</span>
    </div>
  )
}

function CustomerInfoSection({ leadNumber, customerSource, customerId, customerText, onSelectCustomer, onClearCustomer,
  customerName, companyName, billingEmail, contactNumber, whatsapp, wechat, customerCategory,
  shippingCountry, shippingState, shippingCity, zipCode, onCreateCustomer }) {
  const location = [shippingCity, shippingState, shippingCountry].filter(Boolean).join(', ')
  return (
    <section className="nq-card">
      <div className="nq-card-heading">
        <div className="nq-section-num-icon"><User2 size={14} /></div>
        <h3>Customer Information</h3>
        {!customerId && <span className="nq-badge nq-badge-ai" style={{ marginLeft: 8 }}>Auto-Filled from Lead</span>}
        {customerId && <span className="nq-badge nq-badge-active" style={{ marginLeft: 8 }}>Linked Customer</span>}
      </div>

      <div className="nq-locked-fields-row">
        <div className="nq-locked-field">
          <label>Reference Lead ID</label>
          <input className="nq-input nq-input-readonly" value={leadNumber || '—'} readOnly />
          <span className="nq-from-lead-hint">locked · from lead</span>
        </div>
        {customerSource && (
          <div className="nq-locked-field">
            <label>Customer Source</label>
            <input className="nq-input nq-input-readonly" value={customerSource} readOnly />
            <span className="nq-from-lead-hint">locked · from lead</span>
          </div>
        )}
      </div>

      <div className="nq-cinfo-field nq-cinfo-field-wide">
        <label className="nq-field-label">Select Customer</label>
        <CustomerCombobox value={customerText} onChange={onSelectCustomer} />
        <span style={{ fontSize: 11, color: '#94a3b8', marginTop: 4, display: 'block' }}>
          Search a saved customer — their details fill in automatically.{' '}
          New customer?{' '}
          <button type="button" className="nq-link-btn" style={{ padding: 0, fontSize: 11 }} onClick={onCreateCustomer}>
            Create one on the Customer tab
          </button>
        </span>
      </div>

      {customerId && (
        <div style={{ border: '1px solid #e2e8f0', borderRadius: 10, padding: '14px 16px', background: '#f8fafc', marginTop: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
            <div style={{ display: 'grid', gap: '12px 24px', flex: 1, gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
              <SummaryItem label="Customer" value={customerName} />
              <SummaryItem label="Company" value={companyName} />
              <SummaryItem label="Billing Email" value={billingEmail} />
              <SummaryItem label="Contact" value={contactNumber} />
              <SummaryItem label="WhatsApp" value={whatsapp} />
              <SummaryItem label="WeChat" value={wechat} />
              <SummaryItem label="Category" value={customerCategory} />
              <SummaryItem label="Location" value={location} />
              <SummaryItem label="ZIP" value={zipCode} />
            </div>
            <button type="button" className="lb-action-btn" style={{ flexShrink: 0 }} onClick={onClearCustomer}>Change</button>
          </div>
        </div>
      )}
    </section>
  )
}

function AddressesSection({ billingAddress, setBillingAddress, shippingAddress, setShippingAddress, sameAsBilling, setSameAsBilling }) {
  return (
    <section className="nq-card">
      <div className="nq-card-heading"><div className="nq-section-num-icon">1</div><h3>Customer Addresses</h3></div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
        <div className="nq-address-block">
          <div className="nq-address-header"><span className="nq-field-label">Billing Address</span></div>
          <select className="nq-select" value={billingAddress} disabled={!billingAddress} onChange={(e) => setBillingAddress(e.target.value)}>
            <option value={billingAddress}>{billingAddress || 'Select a customer first'}</option>
          </select>
        </div>
        <div className="nq-address-block">
          <div className="nq-address-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="nq-field-label">Shipping Address</span>
            <label className="nq-same-billing" style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer', fontWeight: 500 }}>
              <input type="checkbox" checked={sameAsBilling}
                onChange={(e) => { setSameAsBilling(e.target.checked); if (e.target.checked) setShippingAddress(billingAddress) }} />
              Same as billing
            </label>
          </div>
          <select className="nq-select" value={sameAsBilling ? billingAddress : shippingAddress}
            disabled={sameAsBilling || !shippingAddress} onChange={(e) => setShippingAddress(e.target.value)}>
            <option value={sameAsBilling ? billingAddress : shippingAddress}>
              {(sameAsBilling ? billingAddress : shippingAddress) || 'No shipping address in Customer Master'}
            </option>
          </select>
        </div>
      </div>
    </section>
  )
}

function QuoteTypeSelector({ activeTab, onChange, tabTotals, disabled = false }) {
  return (
    <section className="nq-card nq-type-selector-card">
      <div className="nq-type-selector-hd">
        <h3>Quote Type</h3>
        <span className="nq-type-hint">Select ONE — each type generates its own PDF layout</span>
      </div>
      <div className="nq-tab-cards">
        {QUOTE_TABS.map((tab) => (
          <button key={tab.key} type="button" disabled={disabled && activeTab !== tab.key}
            className={cn('nq-tab-card', activeTab === tab.key && 'nq-tab-card-active')}
            style={activeTab === tab.key ? { borderColor: tab.color, '--tab-color': tab.color } : undefined}
            onClick={() => onChange(tab.key)}
            title={disabled && activeTab !== tab.key ? 'Remove all items before changing quote type' : undefined}>
            <span className="nq-tab-icon">{tab.icon}</span>
            <div className="nq-tab-text"><strong>{tab.label}</strong><span>{tab.desc}</span></div>
            <div className="nq-tab-right">
              {activeTab === tab.key
                ? <span className="nq-tab-selected" style={{ background: tab.color }}>✓ Selected</span>
                : <span className="nq-tab-select-hint">Click to select</span>}
              {tabTotals[tab.key] > 0 && <span className="nq-tab-total">${fmt(tabTotals[tab.key])}</span>}
            </div>
          </button>
        ))}
      </div>
    </section>
  )
}

function ApparelSizePicker({ value, onChange }) {
  const isPreset = APPAREL_SIZE_OPTIONS.includes(value)
  const [isCustom, setIsCustom] = useState(Boolean(value) && !isPreset)
  useEffect(() => { if (value && !APPAREL_SIZE_OPTIONS.includes(value)) setIsCustom(true) }, [value])
  return (
    <div className="nq-size-picker">
      <select className="nq-table-input nq-size-select" aria-label="Select apparel size or size ratio"
        value={isCustom ? '__custom__' : value}
        onChange={(e) => {
          if (e.target.value === '__custom__') { setIsCustom(true); if (isPreset) onChange(''); return }
          setIsCustom(false); onChange(e.target.value)
        }}>
        <option value="">Select</option>
        {APPAREL_SIZE_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
        <option value="__custom__">Custom…</option>
      </select>
      {isCustom && (
        <input autoFocus className="nq-table-input" placeholder="e.g. XS:5, S:10" value={value}
          onChange={(e) => onChange(e.target.value)} />
      )}
    </div>
  )
}

function OtherChargesSection({ charges, toggleCharge, updateCharge }) {
  return (
    <section className="nq-card">
      <div className="nq-other-header"><input type="checkbox" checked readOnly /><span className="nq-other-title">Other Charges</span><span className="nq-other-hint">(independent from product rows)</span></div>
      <div className="nq-other-grid">
        {charges.map((item) => (
          <div key={item.key} className={cn('nq-other-item', item.enabled && 'nq-other-item-active')}>
            <label className="nq-other-item-check">
              <input type="checkbox" checked={item.enabled} onChange={() => toggleCharge(item.key)} />
              <div><strong className={cn(item.key === 'discount' && 'nq-discount-label')}>{item.label}{item.key === 'discount' && <Edit3 size={11} style={{ marginLeft: 4 }} />}</strong><span>{item.description}</span></div>
            </label>
            <div className="nq-other-costs">
              <div className="nq-other-cost-col"><span>STD Cost</span><div className="nq-money-input nq-money-sm"><span>$</span><input type="number" step={0.01} value={Math.abs(item.stdCost)} onChange={(e) => updateCharge(item.key, { stdCost: item.stdCost < 0 ? -Math.abs(+e.target.value) : +e.target.value })} /></div></div>
              <div className="nq-other-cost-col"><span>Quoted</span><div className={cn('nq-money-input nq-money-sm', item.key === 'discount' && 'nq-money-discount')}><span>{item.quotedCost < 0 ? '-$' : '$'}</span><input type="number" step={0.01} value={Math.abs(item.quotedCost)} onChange={(e) => updateCharge(item.key, { quotedCost: item.quotedCost < 0 ? -Math.abs(+e.target.value) : +e.target.value })} /></div></div>
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

function NotesSection({ customerNotes, internalNotes, setCustomerNotes, setInternalNotes }) {
  return (
    <section className="nq-card">
      <div className="nq-card-heading"><Package size={14} /><h3>Notes</h3></div>
      <div className="nq-notes-grid">
        <div className="nq-notes-col"><label>Customer Notes <small>(visible to customer)</small></label><textarea className="nq-textarea" rows={4} value={customerNotes} onChange={(e) => setCustomerNotes(e.target.value)} /></div>
        <div className="nq-notes-col"><label>Internal Notes <small>(visible to team only)</small></label><textarea className="nq-textarea" rows={4} value={internalNotes} onChange={(e) => setInternalNotes(e.target.value)} /></div>
      </div>
    </section>
  )
}

function PricingSummary({ totals }) {
  return (
    <div className="nq-sidebar-card">
      <div className="nq-sidebar-card-header"><span>Pricing Summary</span></div>
      <table className="nq-pricing-table">
        <tbody>
          <tr><td><label className="nq-pricing-check"><input type="checkbox" checked readOnly /> Items Total</label></td><td>${fmt(totals.itemsTotal)}</td></tr>
          <tr><td><label className="nq-pricing-check"><input type="checkbox" checked readOnly /> Shipping</label></td><td>${fmt(totals.shipping)}</td></tr>
          <tr className="nq-pricing-subtotal"><td><label className="nq-pricing-check"><input type="checkbox" checked readOnly /> Subtotal</label></td><td>${fmt(totals.subtotal)}</td></tr>
          <tr><td><label className="nq-pricing-check"><input type="checkbox" checked readOnly /> Discount</label></td><td className="nq-pricing-discount">${fmt(totals.discount)}</td></tr>
        </tbody>
        <tfoot><tr className="nq-pricing-total-row"><td>Total</td><td><strong className="nq-total-quoted">${fmt(totals.finalTotal)}</strong></td></tr></tfoot>
      </table>
    </div>
  )
}

function TermsSection({ paymentTerms, paymentMethod, setPaymentTerms, setPaymentMethod }) {
  return (
    <div className="nq-sidebar-card">
      <div className="nq-sidebar-card-header"><span>Payment Information</span></div>
      <div className="nq-terms-grid">
        <div className="nq-terms-field"><label>Payment Terms</label><select className="nq-select" value={paymentTerms} onChange={(e) => setPaymentTerms(e.target.value)}><option>Net 15</option><option>Net 30</option><option>Due on Receipt</option></select></div>
        <div className="nq-terms-field"><label>Payment Method</label><select className="nq-select" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}><option>Bank Transfer</option><option>Zelle</option><option>PayPal</option><option>Shopify</option><option>Cash App</option><option>Credit Card</option><option>Cash</option><option>Check</option></select></div>
      </div>
    </div>
  )
}

/* ── Extended view pieces (owner's mockup) — used only when useXv() is true ── */

const OFF = 'Not available yet'
const OFF_HERE = 'Not available here yet'
// Payment Terms in the extended view — stored value, shown label.
const XV_QUOTE_TERMS = [['Advance', '100% Advance'], ['Net 15', 'Net 15'], ['Net 30', 'Net 30'], ['Due on Receipt', 'Due on Receipt'], ['Paid', 'Paid']]

// Ek patti wala card: neela header, chevron se band/khula. Band karne par andar
// ka hissa sirf chhupta hai (unmount nahi), taaki kisi khane ki halat na mite.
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

function XvField({ label, off, note, wide, className, children }) {
  return (
    <div className={cn('xvq-field', off && 'is-off', wide && 'is-wide', className)} title={off ? OFF : undefined}>
      <span className="xvq-label">{label}{note && <small className="xvq-note">{note}</small>}</span>
      <div className="xvq-control">{children}</div>
    </div>
  )
}

const DownloadIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="M7 10l5 5 5-5" /><path d="M12 15V3" />
  </svg>
)

/* ── The form ─────────────────────────────────────────────────────────────── */

export function PrintshopQuoteForm({
  conversationId, leadNumber, agentName, prefill, customer, savedQuote,
  onSaved, onPreview, onSendToChat, onCreateCustomer, notify, fromOrderSummary = false,
  xvSwitch = null,   // extended view only: the saved-quotation picker shown while composing
}) {
  const p = prefill || {}
  const xv = useXv()

  const [status, setStatus] = useState(savedQuote?.status || 'Draft')
  const [quoteDate, setQuoteDate] = useState(p.entry_date || today())
  const [entryDate, setEntryDate] = useState(p.entry_date || today())
  const [validUntil, setValidUntil] = useState(p.valid_until || addDays(p.entry_date || today(), 7))
  const [agent, setAgent] = useState(agentName || '')

  const [customerId, setCustomerId] = useState(customer?.id || null)
  const [customerText, setCustomerText] = useState(customer?.name || p.customer_name || '')
  const [customerName, setCustomerName] = useState(p.customer_name || '')
  const [companyName, setCompanyName] = useState(p.company_name || '')
  const [billingEmail, setBillingEmail] = useState(p.billing_email || '')
  const [contactNumber, setContactNumber] = useState(p.contact_number || '')
  const [whatsapp, setWhatsapp] = useState(p.whatsapp || '')
  const [wechat, setWechat] = useState(p.wechat || '')
  const [customerCategory, setCustomerCategory] = useState(p.customer_category || '')
  const [customerSource] = useState(p.customer_source || '')
  const [shippingCountry, setShippingCountry] = useState(p.shipping_country || '')
  const [shippingState, setShippingState] = useState(p.shipping_state || '')
  const [shippingCity, setShippingCity] = useState(p.shipping_city || '')
  const [zipCode, setZipCode] = useState(p.zip_code || '')
  const [billingAddress, setBillingAddress] = useState(p.billing_address || '')
  const [shippingAddress, setShippingAddress] = useState(p.shipping_address || '')
  const [sameAsBilling, setSameAsBilling] = useState(false)
  const addrGate = useCustomerAddressGate({ notify })

  const [activeTab, setActiveTab] = useState(p.order_type || 'apparel')
  const [apparelItems, setApparelItems] = useState([])
  const [transferRows, setTransferRows] = useState([])
  const [gangsheetRows, setGangsheetRows] = useState([])
  const [otherCharges, setOtherCharges] = useState(INITIAL_CHARGES)
  const [customerNotes, setCustomerNotes] = useState(p.customer_notes || '')
  const [internalNotes, setInternalNotes] = useState(p.internal_notes || '')
  // Extended view: terms default to Advance ("100% Advance") and the method is one of
  // the shared lowercase codes. The normal layout keeps its own values exactly.
  const [paymentTerms, setPaymentTerms] = useState(p.payment_terms || (xv ? 'Advance' : 'Due on Receipt'))
  const [paymentMethod, setPaymentMethod] = useState(xv ? paymentMethodCode(p.payment_method || 'bank_transfer') : (p.payment_method || 'Bank Transfer'))
  const [saving, setSaving] = useState(false)

  // The rows the chat already produced, in the shape each tab's table wants.
  const seeded = useRef(false)
  useEffect(() => {
    if (seeded.current) return
    seeded.current = true
    const rows = Array.isArray(p.rows) ? p.rows : []
    const type = p.order_type || 'apparel'
    if (type === 'apparel') {
      setApparelItems(rows.map((r) => ({
        id: uid(), category: r.category || 'T-Shirt', description: r.description || '',
        variant: r.variant || '', sizes: r.sizes || '', qty: r.qty || 1, quotedCost: r.quotedCost || 0,
        brand: r.brand || undefined, styleCode: r.styleCode || undefined, sku: r.sku || undefined,
      })))
    } else if (type === 'dtf') {
      setTransferRows(rows.map((r) => ({
        id: uid(), artworkNo: r.artworkNo || '', width: r.width || '', height: r.height || '',
        qty: r.qty || 1, quotedCost: r.quotedCost || 0,
      })))
    } else if (type === 'gangsheet') {
      setGangsheetRows(rows.map((r) => ({
        id: uid(), size: r.size || GANGSHEET_SIZES[0], noArtworks: r.noArtworks || 1,
        qtySheets: r.qty || 1, quotedCost: r.quotedCost || 0,
      })))
    }
    // Charges the panel already knew about, switched on so they are visible
    // rather than silently dropped.
    const ship = Number(p.estimated_shipping || 0)
    const rush = Number(p.rush_services || 0)
    const disc = Number(p.discount || 0)
    const pack = Number(p.packaging || 0)
    if (ship || rush || disc || pack) {
      setOtherCharges((prev) => prev.map((c) =>
        c.key === 'shipping' && ship ? { ...c, enabled: true, quotedCost: ship }
        : c.key === 'artwork' && rush ? { ...c, enabled: true, quotedCost: rush }
        : c.key === 'packaging' && pack ? { ...c, enabled: true, quotedCost: pack }
        : c.key === 'discount' && disc ? { ...c, enabled: true, quotedCost: Math.abs(disc) }
        : c))
    }
  }, [p])

  // Fill everything a saved Printshop customer knows — the same fields, from the
  // same places, as picking a customer on the Printshop screen.
  const fillFromCustomer = (c) => {
    if (!c) return
    const addrList = Array.isArray(c.addresses) ? c.addresses : []
    const addr = addrList.find((a) => a.address_type === 'shipping' && a.is_default)
      ?? addrList.find((a) => a.address_type === 'shipping')
      ?? addrList[0]
    setCustomerName(c.name ?? '')
    setCompanyName(c.company_name || c.company || '')
    setBillingEmail(c.email ?? '')
    setContactNumber(c.company_phone_number || c.phone || '')
    setWhatsapp(c.whatsapp ?? '')
    setWechat(c.wechat ?? '')
    setCustomerCategory(c.customer_segment ?? '')
    setShippingCountry(addr?.country || c.country || '')
    setShippingState(addr?.state || c.state || '')
    setShippingCity(addr?.city || c.city || '')
    setZipCode(addr?.zipcode || c.zip || '')
    const { billing, shipping } = customerSavedAddresses(c)
    if (billing) setBillingAddress(billing)
    if ((c.same_as_shipping || addressesMatch(billing, shipping)) && billing) {
      setShippingAddress(billing); setSameAsBilling(true)
    } else if (shipping) {
      setShippingAddress(shipping); setSameAsBilling(false)
    }
  }

  // The conversation's own linked customer, when it has one.
  const filledFor = useRef(null)
  useEffect(() => {
    if (!customer || filledFor.current === customer.id) return
    filledFor.current = customer.id
    setCustomerId(customer.id)
    setCustomerText(customer.name || '')
    fillFromCustomer(customer)
  }, [customer])

  const handleSelectCustomer = async (text, id) => {
    setCustomerText(text)
    if (!id) return
    setCustomerId(id)
    try { fillFromCustomer(await printshop.customers.get(id)) }
    catch { /* keep whatever the agent typed */ }
  }
  const handleClearCustomer = () => { setCustomerId(null); setCustomerText('') }

  /* ── Rows ── */
  const updateApparelItem = (id, patch) => setApparelItems((prev) => prev.map((r) => r.id === id ? { ...r, ...patch } : r))
  const updateTransferRow = (id, patch) => setTransferRows((prev) => prev.map((r) => r.id === id ? { ...r, ...patch } : r))
  const updateGangsheetRow = (id, patch) => setGangsheetRows((prev) => prev.map((r) => r.id === id ? { ...r, ...patch } : r))
  const toggleCharge = (key) => setOtherCharges((prev) => prev.map((c) => c.key === key ? { ...c, enabled: !c.enabled } : c))
  const updateCharge = (key, patch) => setOtherCharges((prev) => prev.map((c) => c.key === key ? { ...c, ...patch } : c))

  const addApparelItem = () => setApparelItems((prev) => [...prev, {
    id: uid(), category: 'T-Shirt', description: '', variant: '', sizes: '', qty: 1, quotedCost: 0,
    front_image: null, back_image: null,
  }])

  // Ek line par jitni tasveerein lagi hain — wahi ginti Printshop bhi karta hai.
  const artCount = (row) => Number(Boolean(row.front_image)) + Number(Boolean(row.back_image))

  const linkStyleToItem = (itemId, style) => {
    setApparelItems((prev) => prev.map((item) => (item.id === itemId ? applyStyle(item, style) : item)))
  }

  // Prefill (Order Summary se) sirf style ka CODE deta hai — "DG001" — poori
  // tafseel nahi. Isliye row par DG001 dikhta to tha par catalogue se juda nahi
  // hota tha: colour aur size ki list khaali, SKU "Select color + size" par atka
  // hua, aur agent ko har row par dobara wahi style chunni padti thi.
  //
  // Ab code se style ek baar dhoondh kar un SAARI rows me jod dete hain jo usi
  // code par hain. catalog.get cache karta hai, isliye das rows hon tab bhi call
  // ek hi jata hai — wahi cheez jo picker par "teen ke baad atak jaana" karti thi.
  const triedCodes = useRef(new Set())
  useEffect(() => { triedCodes.current = new Set() }, [p])   // naya prefill, nayi koshish
  useEffect(() => {
    const codes = [...new Set(apparelItems
      .filter((i) => i.styleCode && !i.styleId)
      .map((i) => String(i.styleCode).toUpperCase())
      .filter((c) => !triedCodes.current.has(c)))]
    if (!codes.length) return
    let live = true
    ;(async () => {
      for (const code of codes) {
        triedCodes.current.add(code)          // ek code, ek koshish
        try {
          const hit = (await printshop.catalog.search(code))
            .find((x) => String(x.sku).toUpperCase() === code)
          if (!hit || !live) continue
          const style = await printshop.catalog.get(hit.id)
          if (!live) return
          setApparelItems((rows) => rows.map((r) =>
            (!r.styleId && String(r.styleCode).toUpperCase() === code) ? applyStyle(r, style) : r))
        } catch { /* row apne code ke saath rehti hai — agent haath se chun sakta hai */ }
      }
    })()
    return () => { live = false }
  }, [apparelItems, p])
  const selectApparelColor = (item, colorId) => {
    const color = item.availableColors?.find((v) => v.style_color_id === colorId)
    const matchingSku = item.availableVariants?.find((v) => v.style_color_id === colorId && v.style_size_id === item.sizeId)
    updateApparelItem(item.id, { colorId, variant: color?.display_name ?? '', sku: matchingSku?.sku_code ?? '' })
  }
  const selectApparelSize = (item, sizeId) => {
    const size = item.availableSizes?.find((v) => v.style_size_id === sizeId)
    const matchingSku = item.availableVariants?.find((v) => v.style_size_id === sizeId && v.style_color_id === item.colorId)
    updateApparelItem(item.id, { sizeId, sizes: size?.size_name ?? '', sku: matchingSku?.sku_code ?? '' })
  }

  /* ── Totals ── */
  const apparelUnitWeightG = (item) =>
    Number(item.availableSizes?.find((z) => z.style_size_id === item.sizeId)?.size_spec?.garment_weight_g) || 0
  const apparelTotal = useMemo(() => apparelItems.reduce((s, i) => s + i.qty * i.quotedCost, 0), [apparelItems])
  const transfersTotal = useMemo(() => transferRows.reduce((s, r) => s + r.qty * r.quotedCost, 0), [transferRows])
  const gangsheetTotal = useMemo(() => gangsheetRows.reduce((s, r) => s + r.qtySheets * r.quotedCost, 0), [gangsheetRows])
  const apparelQty = apparelItems.reduce((s, i) => s + i.qty, 0)
  const transfersQty = transferRows.reduce((s, r) => s + r.qty, 0)
  const gangsheetQty = gangsheetRows.reduce((s, r) => s + r.qtySheets, 0)
  const gangsheetArtwork = gangsheetRows.reduce((s, r) => s + r.noArtworks, 0)
  const apparelArtwork = apparelItems.reduce((s, i) => s + artCount(i), 0)
  const apparelWeightLbs = +(apparelItems.reduce((s, i) => s + apparelUnitWeightG(i) * i.qty, 0) / GRAMS_PER_LB).toFixed(2)
  const totals = useMemo(() => calculateQuotationTotals({
    productTotals: { apparel: apparelTotal, gangsheet: gangsheetTotal, transfers: transfersTotal },
    otherCharges,
  }), [apparelTotal, gangsheetTotal, transfersTotal, otherCharges])

  const rowCount = apparelItems.length + transferRows.length + gangsheetRows.length

  /* ── Save — the identical payload Printshop's own screen builds ── */
  // `added`: the address just given to the customer in the Add-address dialog (the one automatic retry).
  const saveQuote = async (added = null) => {
    let sortIdx = 0
    const allItems = []
    if (activeTab === 'apparel') {
      apparelItems.forEach((item) => {
        const color = (item.variant || '').trim() || undefined
        allItems.push({
          description: item.description || 'Apparel Item',
          category: item.category,
          qty: item.qty,
          unit_price: item.quotedCost,
          colors: color,
          sizes: item.sizes || undefined,
          artwork_count: artCount(item),
          front_image: item.front_image || null,
          back_image: item.back_image || null,
          sort_order: sortIdx++,
          catalog_style_id: item.styleId || null,
          catalog_color_id: item.colorId || null,
          catalog_size_id: item.sizeId || null,
          catalog_sku: item.sku || null,
          brand: item.brand || null,
          model: item.styleCode || null,
        })
      })
    } else if (activeTab === 'dtf') {
      transferRows.forEach((row) => {
        allItems.push({
          description: formatTransferSize(row.width, row.height),
          artwork_no: row.artworkNo.trim() || null,
          qty: row.qty,
          unit_price: row.quotedCost,
          artwork_count: 1,
          sort_order: sortIdx++,
        })
      })
    } else if (activeTab === 'gangsheet') {
      gangsheetRows.forEach((row) => {
        allItems.push({
          description: row.size || 'Gangsheet',
          qty: row.qtySheets,
          unit_price: row.quotedCost,
          artwork_count: row.noArtworks,
          front_image: row.front_image || null,
          back_image: row.back_image || null,
          sort_order: sortIdx++,
        })
      })
    }

    if (!allItems.length) { notify?.('Add at least one item before saving the quotation', 'error'); return }

    const discountCharge = otherCharges.find((c) => c.key === 'discount')
    const shippingCharge = otherCharges.find((c) => c.key === 'shipping')
    const artworkCharge = otherCharges.find((c) => c.key === 'artwork')
    const packagingCharge = otherCharges.find((c) => c.key === 'packaging')
    const itemsSubtotal = allItems.reduce((s, i) => s + Number(i.qty) * Number(i.unit_price), 0)
    const estimatedShipping = shippingCharge?.enabled ? (shippingCharge.quotedCost || 0) : 0
    // The discount is entered as a quoted $ amount. Convert it to a % of the SAME
    // base the backend applies it to (items + shipping), so the entered $ is the $
    // actually taken off.
    const discountBase = itemsSubtotal + estimatedShipping
    const discountPct = discountCharge?.enabled && discountBase > 0
      ? +((Math.abs(discountCharge.quotedCost) / discountBase) * 100).toFixed(4)
      : 0
    const rushServices = (artworkCharge?.enabled ? (artworkCharge.quotedCost || 0) : 0)
      + (packagingCharge?.enabled ? (packagingCharge.quotedCost || 0) : 0)

    setSaving(true)
    try {
      const quote = await printshop.quotations.create(conversationId, {
        order_type: activeTab,
        customer_id: customerId || undefined,
        billing_address: billingAddress || added?.billing || undefined,
        shipping_address: (sameAsBilling ? billingAddress : shippingAddress) || added?.shipping || undefined,
        internal_notes: internalNotes || undefined,
        discount_pct: discountPct,
        items: allItems,
        estimated_shipping: estimatedShipping,
        rush_services: rushServices,
        payment_terms: paymentTerms,
        // Extended view picks a code; PrintShop's quotation stores the label ("Bank Transfer").
        payment_method: (xv ? paymentMethodForQuote(paymentMethod) : paymentMethod) || undefined,
        customer_notes: customerNotes || undefined,
        company_name: companyName || undefined,
        customer_name: customerName || undefined,
        billing_email: billingEmail || undefined,
        contact_number: contactNumber || undefined,
        whatsapp: whatsapp || undefined,
        wechat: wechat || undefined,
        customer_category: customerCategory || undefined,
        customer_source: customerSource || undefined,
        shipping_country: shippingCountry || undefined,
        shipping_state: shippingState || undefined,
        shipping_city: shippingCity || undefined,
        zip_code: zipCode || undefined,
        due_date: p.due_date || undefined,
        customer_requirement_summary: p.customer_requirement_summary || undefined,
        quote_estimate: p.quote_estimate ? +p.quote_estimate : undefined,
        valid_until: validUntil || undefined,
        entry_date: entryDate || undefined,
      })
      setStatus(quote.status || 'Draft')
      onSaved?.(quote)
      notify?.(`Quotation ${quote.quote_number} created in Printshop`, 'success')
    } catch (e) {
      const typedShip = (sameAsBilling ? billingAddress : shippingAddress) || ''
      if (addrGate.handle(e, {
        what: 'quotation',
        customerId,
        prefill: {
          shipping: typedShip || p.shipping_address || '',
          billing: billingAddress || p.billing_address || '',
          source: !typedShip && p.shipping_address ? 'the CRM lead' : '',
        },
        retry: (a) => saveQuote(a),
      })) return
      notify?.(e?.message || 'Quotation could not be created', 'error')
    } finally { setSaving(false) }
  }
  const handleSave = () => saveQuote(null)

  // DTF / Gangsheet ke table dono shaklon me wahi hain — normal aur extended view.
  const dtfSection = activeTab === 'dtf' && (
      <section className="nq-card">
        <div className="nq-section-header">
          <span className="nq-tab-section-badge" style={{ background: '#fff7ed', color: '#c2410c' }}>🖨️ DTF Transfers</span>
        </div>
        <div className="nq-table-wrap"><table className="nq-table">
          <thead><tr><th>#</th><th>Artwork No</th><th>Width (in)</th><th>Height (in)</th><th>Qty</th><th>Rate (USD)</th><th>Amount (USD)</th><th></th></tr></thead>
          <tbody>
            {transferRows.map((row, idx) => (
              <tr key={row.id}>
                <td className="nq-td-num">{idx + 1}</td>
                <td><input className="nq-table-input" placeholder={`AW-${String(idx + 1).padStart(4, '0')}`} value={row.artworkNo} onChange={(e) => updateTransferRow(row.id, { artworkNo: e.target.value })} /></td>
                <td><input className="nq-table-input nq-dimension-input" type="number" min="0" step="any" inputMode="decimal" placeholder="Width" value={row.width} onChange={(e) => updateTransferRow(row.id, { width: e.target.value })} /></td>
                <td><input className="nq-table-input nq-dimension-input" type="number" min="0" step="any" inputMode="decimal" placeholder="Height" value={row.height} onChange={(e) => updateTransferRow(row.id, { height: e.target.value })} /></td>
                <td><div className="nq-qty-input"><input className="nq-table-input" type="number" min={1} value={row.qty} onChange={(e) => updateTransferRow(row.id, { qty: +e.target.value })} /><span>pcs</span></div></td>
                <td><div className="nq-money-input nq-money-quoted"><span>$</span><input type="number" step="any" value={row.quotedCost} onChange={(e) => updateTransferRow(row.id, { quotedCost: +e.target.value })} /></div></td>
                <td className="nq-td-total">${fmt(row.qty * row.quotedCost)}</td>
                <td><button className="nq-icon-btn nq-delete-btn" onClick={() => setTransferRows((prev) => prev.filter((r) => r.id !== row.id))}><Trash2 size={14} /></button></td>
              </tr>
            ))}
            {transferRows.length === 0 && <tr><td colSpan={8} style={{ textAlign: 'center', color: '#94a3b8', padding: '18px 0' }}>No transfers yet — click "Add Transfer Row" below.</td></tr>}
          </tbody>
          <tfoot><tr className="live-summary-row">
            <td colSpan={4}><span className="live-summary-title">DTF Summary</span></td>
            <td><div className="live-summary-stat"><span>Total Qty</span><strong>{transfersQty}</strong></div></td>
            <td><div className="live-summary-stat"><span>Total Artworks</span><strong>{transferRows.length}</strong></div></td>
            <td><div className="live-summary-stat live-summary-total"><span>Section Total</span><strong>${fmt(transfersTotal)}</strong></div></td>
            <td></td>
          </tr></tfoot>
        </table></div>
        <button className="nq-add-row-btn" onClick={() => setTransferRows((prev) => [...prev, { id: uid(), artworkNo: '', width: '', height: '', qty: 1, quotedCost: 0 }])}><Plus size={12} /> Add Transfer Row</button>
      </section>
  )

  const gangsheetSection = activeTab === 'gangsheet' && (
      <section className="nq-card">
        <div className="nq-section-header">
          <span className="nq-tab-section-badge" style={{ background: '#f5f3ff', color: '#6d28d9' }}>📐 Gangsheet</span>
        </div>
        <div className="nq-table-wrap"><table className="nq-table">
          <thead><tr><th>#</th><th>Gangsheet Size</th><th>No. of Artworks</th><th>Qty Sheets</th><th>Front Artwork</th><th>Back Artwork</th><th>Unit Price (USD)</th><th>Total Amount (USD)</th><th></th></tr></thead>
          <tbody>
            {gangsheetRows.map((row, idx) => (
              <tr key={row.id}>
                <td className="nq-td-num">{idx + 1}</td>
                <td>
                  {GANGSHEET_SIZES.includes(row.size) ? (
                    <select className="nq-table-select" value={row.size} onChange={(e) => updateGangsheetRow(row.id, { size: e.target.value === '__custom__' ? '' : e.target.value })}>
                      {GANGSHEET_SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
                      <option value="__custom__">Custom...</option>
                    </select>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                      <input className="nq-table-input" style={{ width: 90 }} placeholder='e.g. 36" x 60"' value={row.size} onChange={(e) => updateGangsheetRow(row.id, { size: e.target.value })} autoFocus />
                      <button type="button" title="Back to list" onClick={() => updateGangsheetRow(row.id, { size: '22" x 60"' })} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94A3B8', fontSize: 13, lineHeight: 1 }}>✕</button>
                    </div>
                  )}
                </td>
                <td><input className="nq-table-input" type="number" value={row.noArtworks} onChange={(e) => updateGangsheetRow(row.id, { noArtworks: +e.target.value })} /></td>
                <td><input className="nq-table-input" type="number" value={row.qtySheets} onChange={(e) => updateGangsheetRow(row.id, { qtySheets: +e.target.value })} /></td>
                <td><ArtworkUploadCell imageUrl={row.front_image} label="Front" onUpload={(url, _d, err) => err ? notify?.(err, 'error') : updateGangsheetRow(row.id, { front_image: url })} onRemove={() => updateGangsheetRow(row.id, { front_image: null })} /></td>
                <td><ArtworkUploadCell imageUrl={row.back_image} label="Back" onUpload={(url, _d, err) => err ? notify?.(err, 'error') : updateGangsheetRow(row.id, { back_image: url })} onRemove={() => updateGangsheetRow(row.id, { back_image: null })} /></td>
                <td><div className="nq-money-input nq-money-quoted"><span>$</span><input type="number" step="any" value={row.quotedCost} onChange={(e) => updateGangsheetRow(row.id, { quotedCost: +e.target.value })} /></div></td>
                <td className="nq-td-total">${fmt(row.qtySheets * row.quotedCost)}</td>
                <td><button className="nq-icon-btn nq-delete-btn" onClick={() => setGangsheetRows((prev) => prev.filter((r) => r.id !== row.id))}><Trash2 size={14} /></button></td>
              </tr>
            ))}
            {gangsheetRows.length === 0 && <tr><td colSpan={9} style={{ textAlign: 'center', color: '#94a3b8', padding: '18px 0' }}>No sheets yet — click "Add Gangsheet Row" below.</td></tr>}
          </tbody>
          <tfoot><tr className="live-summary-row">
            <td colSpan={2}><span className="live-summary-title">Gangsheet Summary</span></td>
            <td><div className="live-summary-stat"><span>Total Artworks</span><strong>{gangsheetArtwork}</strong></div></td>
            <td><div className="live-summary-stat"><span>Total Sheets</span><strong>{gangsheetQty}</strong></div></td>
            <td colSpan={3}></td>
            <td><div className="live-summary-stat live-summary-total"><span>Section Total</span><strong>${fmt(gangsheetTotal)}</strong></div></td>
            <td></td>
          </tr></tfoot>
        </table></div>
        <button className="nq-add-row-btn" onClick={() => setGangsheetRows((prev) => [...prev, { id: uid(), size: '22" x 60"', noArtworks: 1, qtySheets: 1, quotedCost: 0, front_image: null, back_image: null }])}><Plus size={12} /> Add Gangsheet Row</button>
      </section>
  )

  /* ── Extended view: owner's mockup layout over the very same state and Save ── */
  if (xv) {
    const shipCharge = otherCharges.find((c) => c.key === 'shipping')
    const shipCost = shipCharge?.enabled ? shipCharge.quotedCost : 0
    const rushTotal = +(totals.subtotal - totals.itemsTotal - totals.shipping).toFixed(2)
    const shownShipping = sameAsBilling ? billingAddress : shippingAddress
    const addRow = activeTab === 'apparel' ? addApparelItem
      : activeTab === 'dtf' ? () => setTransferRows((prev) => [...prev, { id: uid(), artworkNo: '', width: '', height: '', qty: 1, quotedCost: 0 }])
      : () => setGangsheetRows((prev) => [...prev, { id: uid(), size: '22" x 60"', noArtworks: 1, qtySheets: 1, quotedCost: 0, front_image: null, back_image: null }])
    const totalQty = activeTab === 'apparel' ? apparelQty : activeTab === 'dtf' ? transfersQty : gangsheetQty
    const preview = () => savedQuote ? onPreview?.(savedQuote.id) : notify?.('Save the quote first, then click Preview', 'error')
    const sendToChat = () => savedQuote ? onSendToChat?.(savedQuote) : notify?.('Save the quote first, then send it', 'error')

    return (
      <div className="xvq xvq-quote ps-embedded">
        {addrGate.dialog}
        <header className="xvq-head">
          <h1 className="xvq-title">Quotation</h1>
          <span className="xvq-sep" />
          <span className={cn('xvq-docno', !savedQuote?.quote_number && 'is-new')}>{savedQuote?.quote_number || 'New'}</span>
          <span className="xvq-badge">{status}</span>
          <div className="xvq-head-actions">
            {xvSwitch}
            <button type="button" className="xvq-btn" disabled title={OFF}><Edit3 size={14} /> Edit</button>
            <button type="button" className="xvq-btn xvq-btn-primary" onClick={handleSave} disabled={saving}>
              <Save size={14} /> {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </header>

        <XvSection title="Quotation Details"
          right={fromOrderSummary ? <span className="xvq-tag">Created from Order Summary</span> : null}>
          <div className="xvq-grid xvq-grid-3">
            <XvField label="Source">
              <div className="xvq-in xvq-in-static">
                <span>{customerSource || 'Order Summary'}</span>
                {leadNumber && <span className="xvq-link">{leadNumber} <ExternalLink size={12} /></span>}
              </div>
            </XvField>
            <XvField label="Quote Date" note="not saved">
              <input className="xvq-in" type="date" value={quoteDate} title="Not saved with the quotation"
                onChange={(e) => { setQuoteDate(e.target.value); setValidUntil(addDays(e.target.value, 7)) }} />
            </XvField>
            <XvField label="Valid Until">
              <input className="xvq-in" type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} />
            </XvField>
            <XvField label="Sales Agent" note="not saved">
              <div className="xvq-in-icon"><User2 size={14} /><input className="xvq-in" placeholder="Agent name" title="Not saved with the quotation" value={agent} onChange={(e) => setAgent(e.target.value)} /></div>
            </XvField>
            <XvField label="Currency" off>
              <select className="xvq-in" disabled title={OFF}><option>USD</option></select>
            </XvField>
            <XvField label="Payment Terms">
              <select className="xvq-in" value={paymentTerms} onChange={(e) => setPaymentTerms(e.target.value)}>
                {!XV_QUOTE_TERMS.some(([v]) => v === paymentTerms) && <option value={paymentTerms}>{paymentTerms}</option>}
                {XV_QUOTE_TERMS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </XvField>
            <XvField label="Customer">
              <CustomerCombobox value={customerText} onChange={handleSelectCustomer} />
            </XvField>
            <XvField label="Payment Method">
              <select className="xvq-in" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
                {paymentMethod && !isPaymentMethodCode(paymentMethod) && <option value={paymentMethod}>{paymentMethod}</option>}
                {PAYMENT_METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </XvField>
            <XvField label="Entry Date">
              <input className="xvq-in" type="date" value={entryDate} onChange={(e) => setEntryDate(e.target.value)} />
            </XvField>
          </div>
          <div className="xvq-subrow">
            {customerId
              ? <span className="xvq-linked"><span className="xvq-pill xvq-pill-ok">Linked customer</span>{[customerName, companyName, billingEmail, contactNumber].filter(Boolean).join(' · ')}
                  <button type="button" className="xvq-linkbtn" onClick={handleClearCustomer}>Change</button></span>
              : <span className="xvq-muted">Search a saved customer — their details fill in automatically. New customer?{' '}
                  <button type="button" className="xvq-linkbtn" onClick={onCreateCustomer}>Create one on the Customer tab</button></span>}
            <div className="xvq-seg" role="group" aria-label="Quote type">
              {QUOTE_TABS.map((t) => (
                <button key={t.key} type="button" className={cn(activeTab === t.key && 'is-on')}
                  disabled={rowCount > 0 && activeTab !== t.key}
                  title={rowCount > 0 && activeTab !== t.key ? 'Remove all items before changing quote type' : undefined}
                  onClick={() => setActiveTab(t.key)}>{t.label}</button>
              ))}
            </div>
          </div>
        </XvSection>

        <XvSection title="Quotation Items"
          right={<button type="button" className="xvq-btn xvq-btn-sm" onClick={addRow}><Plus size={14} /> Add Item</button>}>
          {activeTab === 'apparel' && (
            <div className="xvq-table-wrap">
              <table className="xvq-table">
                <thead><tr>
                  <th className="c-num">#</th><th className="c-item">Item / Style</th><th className="c-color">Color</th><th className="c-sizes">Size &amp; Qty Breakdown</th>
                  <th className="c-r">Qty</th><th className="c-r">Unit Price</th><th className="c-r">Amount</th>
                  <th className="c-extra">Style</th><th className="c-extra">Category</th><th className="c-extra">SKU</th><th className="c-extra">Artwork</th><th className="c-extra">Weight</th><th className="c-extra" />
                </tr></thead>
                <tbody>
                  {apparelItems.map((item, idx) => (
                    <tr key={item.id}>
                      <td className="c-num">{idx + 1}</td>
                      <td className="c-item"><span className="xvq-item-name">{item.description || 'Apparel item'}{(item.brand || item.styleCode) && <span className="xvq-item-style"> · {[item.brand, item.styleCode].filter(Boolean).join(' ')}</span>}</span></td>
                      <td>{item.styleId
                        ? <select className="xvq-cell" value={item.colorId ?? ''} onChange={(e) => selectApparelColor(item, e.target.value)}><option value="">Select color</option>{(item.availableColors ?? []).map((c) => <option key={c.style_color_id} value={c.style_color_id}>{c.display_name}</option>)}</select>
                        : <input className="xvq-cell" placeholder="Color" value={item.variant} onChange={(e) => updateApparelItem(item.id, { variant: e.target.value })} />}</td>
                      <td className="c-sizes">{item.styleId
                        ? <select className="xvq-cell" value={item.sizeId ?? ''} onChange={(e) => selectApparelSize(item, e.target.value)}><option value="">Select size</option>{(item.availableSizes ?? []).map((z) => <option key={z.style_size_id} value={z.style_size_id}>{z.size_name}</option>)}</select>
                        : <XvFmtInput className="xvq-cell" placeholder="S:10, M:20, L:15" value={item.sizes} format={xvSizes} onValue={(v) => updateApparelItem(item.id, { sizes: v })} />}</td>
                      <td className="c-r"><input className="xvq-cell xvq-cell-num" type="number" min={1} value={item.qty} onChange={(e) => updateApparelItem(item.id, { qty: +e.target.value })} /></td>
                      <td className="c-r"><XvFmtInput className="xvq-cell xvq-cell-num xvq-cell-price" inputMode="decimal" value={item.quotedCost} format={xvMoney} parse={xvNum} onValue={(v) => updateApparelItem(item.id, { quotedCost: v })} /></td>
                      <td className="c-r c-amt">${fmt(item.qty * item.quotedCost)}</td>
                      <td className="c-extra"><ApparelStyleSelect value={item.styleCode} onSelect={(style) => linkStyleToItem(item.id, style)} onError={(m) => notify?.(m, 'error')} /></td>
                      <td className="c-extra"><select className="xvq-cell" value={item.category} onChange={(e) => updateApparelItem(item.id, { category: e.target.value })}>{APPAREL_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></td>
                      <td className="c-extra"><code className="xvq-sku">{item.sku || (item.colorId && item.sizeId ? 'No SKU' : '—')}</code></td>
                      <td className="c-extra"><ArtworkPair front={item.front_image} back={item.back_image} notify={notify} onChange={(patch) => updateApparelItem(item.id, patch)} /></td>
                      <td className="c-extra">{apparelUnitWeightG(item) ? `${(apparelUnitWeightG(item) * item.qty / GRAMS_PER_LB).toFixed(2)} lbs` : '—'}</td>
                      <td className="c-extra"><button type="button" className="xvq-del" title="Remove line" onClick={() => setApparelItems((prev) => prev.filter((r) => r.id !== item.id))}><Trash2 size={14} /></button></td>
                    </tr>
                  ))}
                  {apparelItems.length === 0 && <tr><td colSpan={13} className="xvq-empty">No items yet — click &ldquo;Add Item&rdquo;, then pick a style on the row.</td></tr>}
                </tbody>
              </table>
            </div>
          )}
          {activeTab === 'dtf' && <div className="xvq-legacy">{dtfSection}</div>}
          {activeTab === 'gangsheet' && <div className="xvq-legacy">{gangsheetSection}</div>}
          <div className="xvq-items-foot">
            <span>Total Qty: <strong>{totalQty} {activeTab === 'gangsheet' ? 'Sheets' : 'Items'}</strong></span>
            <span>Total: <strong>${fmt(totals.itemsTotal)}</strong></span>
          </div>
        </XvSection>

        <div className="xvq-split">
          <XvSection title="Shipping & Delivery" className="xvq-split-main">
            <div className="xvq-grid xvq-grid-2">
              <XvField label="Shipping Address" wide>
                <div className="xvq-addr">
                  <select className="xvq-in" value={shownShipping} disabled={sameAsBilling || !shippingAddress} onChange={(e) => setShippingAddress(e.target.value)}>
                    <option value={shownShipping}>{shownShipping || 'No shipping address in Customer Master'}</option>
                  </select>
                  <label className="xvq-check"><input type="checkbox" checked={sameAsBilling}
                    onChange={(e) => { setSameAsBilling(e.target.checked); if (e.target.checked) setShippingAddress(billingAddress) }} /> Same as billing</label>
                </div>
              </XvField>
              {(billingAddress || !customerId) && (
                <XvField label="Billing Address" wide>
                  <select className="xvq-in" value={billingAddress} disabled={!billingAddress} onChange={(e) => setBillingAddress(e.target.value)}>
                    <option value={billingAddress}>{billingAddress || 'Select a customer first'}</option>
                  </select>
                </XvField>
              )}
              <XvField label="Service" off>
                <select className="xvq-in" disabled title={OFF}><option>UPS Ground</option></select>
              </XvField>
              <XvField label="Shipping Cost">
                <span className="xvq-money xvq-money-in"><span>$</span><input className="xvq-in" type="number" min={0} step="any" value={shipCost}
                  onChange={(e) => { const v = +e.target.value; updateCharge('shipping', { quotedCost: v, enabled: v > 0 }) }} /></span>
              </XvField>
              <XvField label="Requested Delivery" off>
                <select className="xvq-in" disabled title={OFF}><option>Not specified</option></select>
              </XvField>
              <XvField label="Delivery Estimate" off>
                <select className="xvq-in" disabled title={OFF}><option>To be confirmed</option></select>
              </XvField>
            </div>
          </XvSection>

          <XvSection title="Pricing Summary" className="xvq-split-side">
            <dl className="xvq-sum">
              <div><dt>Items</dt><dd>${fmt(totals.itemsTotal)}</dd></div>
              <div><dt>Shipping</dt><dd>${fmt(totals.shipping)}</dd></div>
              <div><dt>Rush</dt><dd>${fmt(rushTotal)}</dd></div>
              <div><dt>Discount</dt><dd>{totals.discount ? '-' : ''}${fmt(Math.abs(totals.discount))}</dd></div>
              <div><dt>Tax</dt><dd>$0.00</dd></div>
            </dl>
            <div className="xvq-total"><span>Total</span><strong>${fmt(totals.finalTotal)} USD</strong></div>
          </XvSection>
        </div>

        <XvSection title="Other Charges" defaultOpen={false}
          right={<span className="xvq-muted">Artwork, packaging, shipping &amp; discount</span>}>
          <div className="xvq-legacy"><OtherChargesSection charges={otherCharges} toggleCharge={toggleCharge} updateCharge={updateCharge} /></div>
        </XvSection>

        <XvSection title="Notes & Terms">
          <div className="xvq-notes">
            <label className="xvq-note-col"><span className="xvq-label">Customer Notes</span>
              <textarea className="xvq-in xvq-ta" rows={3} placeholder="Visible to the customer" value={customerNotes} onChange={(e) => setCustomerNotes(e.target.value)} /></label>
            <label className="xvq-note-col"><span className="xvq-label">Internal Notes</span>
              <textarea className="xvq-in xvq-ta" rows={3} placeholder="For team use only…" value={internalNotes} onChange={(e) => setInternalNotes(e.target.value)} /></label>
          </div>
          <XvField label="Terms" off wide className="is-terms">
            <input className="xvq-in" disabled title={OFF} placeholder="Production begins after payment and required approvals." />
          </XvField>
        </XvSection>

        <footer className="xvq-bar">
          <span className="xvq-bar-stat">Quotation Status: <span className="xvq-badge">{status}</span></span>
          <span className="xvq-bar-div" />
          <span className="xvq-bar-stat">Sent: <span className="xvq-muted">Not yet sent</span></span>
          <div className="xvq-bar-actions">
            <button type="button" className="xvq-btn xvq-btn-outline" onClick={preview}><Eye size={14} /> Preview Quotation</button>
            <button type="button" className="xvq-btn xvq-btn-primary" onClick={sendToChat}><Send size={14} /> Send to Customer</button>
            <button type="button" className="xvq-btn xvq-btn-outline" disabled title={OFF_HERE}><ClipboardList size={14} /> Create Invoice</button>
            <span className="xvq-bar-div" />
            <button type="button" className="xvq-btn xvq-btn-ghost" disabled title={OFF_HERE}><DownloadIcon /> Download PDF</button>
          </div>
        </footer>
      </div>
    )
  }

  return (
    <div className="nq-page ps-embedded">
      {addrGate.dialog}
      <header className="nq-header">
        <div className="nq-header-left"><h1 className="nq-title">{savedQuote ? 'Quotation' : 'New Quotation'}</h1></div>
        <div className="nq-header-actions">
          <button type="button" className="lb-action-btn"
            onClick={() => savedQuote ? onPreview?.(savedQuote.id) : notify?.('Save the quote first, then click Preview', 'error')}>
            Preview
          </button>
          <button type="button" className="lb-action-btn"
            onClick={() => savedQuote ? onSendToChat?.(savedQuote) : notify?.('Save the quote first, then send it', 'error')}>
            <Send size={13} /> Send to Chat
          </button>
        </div>
      </header>

      <QuoteHeader
        status={status}
        quoteNumber={savedQuote?.quote_number ?? ''}
        revisionNumber={Number(savedQuote?.revision_number ?? 1)}
        quoteDate={quoteDate} setQuoteDate={setQuoteDate}
        entryDate={entryDate} setEntryDate={setEntryDate}
        validUntil={validUntil} setValidUntil={setValidUntil}
        agent={agent} setAgent={setAgent}
        leadNumber={leadNumber} customerName={customerName} source={customerSource} />

      <div className="nq-body">
        <main className="nq-main">
          <CustomerInfoSection
            leadNumber={leadNumber} customerSource={customerSource}
            customerId={customerId} customerText={customerText}
            onSelectCustomer={handleSelectCustomer} onClearCustomer={handleClearCustomer}
            onCreateCustomer={onCreateCustomer}
            customerName={customerName} companyName={companyName} billingEmail={billingEmail}
            contactNumber={contactNumber} whatsapp={whatsapp} wechat={wechat}
            customerCategory={customerCategory} shippingCountry={shippingCountry}
            shippingState={shippingState} shippingCity={shippingCity} zipCode={zipCode} />

          <AddressesSection
            billingAddress={billingAddress} setBillingAddress={setBillingAddress}
            shippingAddress={shippingAddress} setShippingAddress={setShippingAddress}
            sameAsBilling={sameAsBilling} setSameAsBilling={setSameAsBilling} />

          <QuoteTypeSelector activeTab={activeTab} onChange={setActiveTab}
            tabTotals={{ apparel: apparelTotal, dtf: transfersTotal, gangsheet: gangsheetTotal }}
            disabled={rowCount > 0} />

          {activeTab === 'apparel' && (
            <section className="nq-card">
              <div className="nq-section-header">
                <div><span className="nq-tab-section-badge" style={{ background: '#e0f2fe', color: '#0369a1' }}>👕 Items / Products</span><p className="nq-items-hint">Pick a style on each line — product, colours, sizes and SKU fill in automatically.</p></div>
              </div>
              <div className="nq-table-wrap"><table className="nq-table nq-apparel-table nq-catalog-items-table">
                <thead><tr><th>#</th><th style={{ minWidth: 140 }}>Style</th><th>Category</th><th>Product</th><th>Color</th><th>Size</th><th>SKU</th><th>Qty</th><th>Artwork <small>Front | Back</small></th><th>Unit Price</th><th>Amount</th><th>Weight</th><th></th></tr></thead>
                <tbody>
                  {apparelItems.map((item, idx) => (
                    <tr key={item.id}>
                      <td className="nq-td-num">{idx + 1}</td>
                      <td><ApparelStyleSelect value={item.styleCode} onSelect={(style) => linkStyleToItem(item.id, style)} onError={(m) => notify?.(m, 'error')} /></td>
                      <td><select className="nq-table-select" value={item.category} onChange={(e) => updateApparelItem(item.id, { category: e.target.value })}>{APPAREL_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></td>
                      <td><div className="nq-quote-product"><div className="nq-quote-product-image">{item.productImage ? <img src={item.productImage} alt={item.description} onError={psImgFallback} /> : <Package size={20} />}</div><div><strong>{item.description || 'Legacy apparel item'}</strong><span>Brand: {item.brand || '—'}</span><span>Style: {item.styleCode || '—'}</span>{item.styleDescription && <small title={item.styleDescription}>{item.styleDescription}</small>}</div></div></td>
                      <td>{item.styleId ? <select className="nq-table-select" value={item.colorId ?? ''} onChange={(e) => selectApparelColor(item, e.target.value)}><option value="">Select color</option>{(item.availableColors ?? []).map((c) => <option key={c.style_color_id} value={c.style_color_id}>{c.display_name}</option>)}</select> : <input className="nq-table-input" value={item.variant} onChange={(e) => updateApparelItem(item.id, { variant: e.target.value })} />}</td>
                      <td>{item.styleId ? <select className="nq-table-select" value={item.sizeId ?? ''} onChange={(e) => selectApparelSize(item, e.target.value)}><option value="">Select size</option>{(item.availableSizes ?? []).map((z) => <option key={z.style_size_id} value={z.style_size_id}>{z.size_name}</option>)}</select> : <ApparelSizePicker value={item.sizes} onChange={(sizes) => updateApparelItem(item.id, { sizes })} />}</td>
                      <td><code className="nq-item-sku">{item.sku || (item.colorId && item.sizeId ? 'No SKU' : 'Select color + size')}</code></td>
                      <td><div className="nq-qty-input"><input className="nq-table-input" type="number" min={1} value={item.qty} onChange={(e) => updateApparelItem(item.id, { qty: +e.target.value })} /><span>pcs</span></div></td>
                      <td><ArtworkPair front={item.front_image} back={item.back_image} notify={notify} onChange={(patch) => updateApparelItem(item.id, patch)} /></td>
                      <td><div className="nq-money-input nq-money-quoted"><span>$</span><input type="number" step="any" value={item.quotedCost} onChange={(e) => updateApparelItem(item.id, { quotedCost: +e.target.value })} /></div></td>
                      <td className="nq-td-total">${fmt(item.qty * item.quotedCost)}</td>
                      <td>{apparelUnitWeightG(item) ? `${(apparelUnitWeightG(item) * item.qty / GRAMS_PER_LB).toFixed(2)} lbs` : '—'}</td>
                      <td><button className="nq-icon-btn nq-delete-btn" onClick={() => setApparelItems((prev) => prev.filter((r) => r.id !== item.id))}><Trash2 size={14} /></button></td>
                    </tr>
                  ))}
                  {apparelItems.length === 0 && <tr><td colSpan={13} style={{ textAlign: 'center', color: '#94a3b8', padding: '26px 0' }}>No items yet — click &ldquo;Add Item&rdquo; below, then pick a style on the row.</td></tr>}
                </tbody>
                <tfoot><tr className="live-summary-row">
                  <td colSpan={5}><span className="live-summary-title">Apparel Summary</span></td>
                  <td><div className="live-summary-stat"><span>Total Qty</span><strong>{apparelQty}</strong></div></td>
                  <td><div className="live-summary-stat"><span>Total Artworks</span><strong>{apparelArtwork}</strong></div></td>
                  <td><div className="live-summary-stat"><span>Total Weight</span><strong>{apparelWeightLbs ? `${apparelWeightLbs} lbs` : '—'}</strong></div></td>
                  <td><div className="live-summary-stat live-summary-total"><span>Section Total</span><strong>${fmt(apparelTotal)}</strong></div></td>
                  <td colSpan={4}></td>
                </tr></tfoot>
              </table></div>
              <button className="nq-add-row-btn" onClick={addApparelItem}><Plus size={12} /> Add Item</button>
            </section>
          )}

          {dtfSection}

          {gangsheetSection}

          <OtherChargesSection charges={otherCharges} toggleCharge={toggleCharge} updateCharge={updateCharge} />
          <NotesSection customerNotes={customerNotes} internalNotes={internalNotes}
            setCustomerNotes={setCustomerNotes} setInternalNotes={setInternalNotes} />
        </main>

        <aside className="nq-sidebar">
          <PricingSummary totals={totals} />
          <TermsSection paymentTerms={paymentTerms} paymentMethod={paymentMethod}
            setPaymentTerms={setPaymentTerms} setPaymentMethod={setPaymentMethod} />
        </aside>
      </div>

      <div className="nq-bottom-bar">
        <div className="nq-bottom-left">
          <button className="lb-action-btn lb-action-primary" onClick={handleSave} disabled={saving} style={{ gap: 6 }}>
            <Save size={14} /> {saving ? 'Saving...' : savedQuote ? 'Save as New Quote' : 'Save Quote'}
          </button>
        </div>
        <div className="nq-bottom-right">
          <span className="nq-badge nq-badge-draft">{status}</span>
        </div>
      </div>
    </div>
  )
}
