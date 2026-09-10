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
//   · the artwork upload cells are not here yet — artwork comes in a later step,
//     so the columns they occupied are simply absent rather than half-working;
//   · Save / Preview / Send to Chat replace Save / Preview PDF / Send to
//     Customer, because sending here means sending into the conversation.
// ============================================================
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown, Edit3, MessageCircle, Package, Plus, Save, Send, Trash2, User2,
} from 'lucide-react'
import { printshop, matchColour, matchSize } from '../../lib/printshop.js'
import { ApparelStyleSelect } from './ApparelStyleSelect.jsx'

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

/* ── The form ─────────────────────────────────────────────────────────────── */

export function PrintshopQuoteForm({
  conversationId, leadNumber, agentName, prefill, customer, savedQuote,
  onSaved, onPreview, onSendToChat, onCreateCustomer, notify,
}) {
  const p = prefill || {}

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

  const [activeTab, setActiveTab] = useState(p.order_type || 'apparel')
  const [apparelItems, setApparelItems] = useState([])
  const [transferRows, setTransferRows] = useState([])
  const [gangsheetRows, setGangsheetRows] = useState([])
  const [otherCharges, setOtherCharges] = useState(INITIAL_CHARGES)
  const [customerNotes, setCustomerNotes] = useState(p.customer_notes || '')
  const [internalNotes, setInternalNotes] = useState(p.internal_notes || '')
  const [paymentTerms, setPaymentTerms] = useState(p.payment_terms || 'Due on Receipt')
  const [paymentMethod, setPaymentMethod] = useState(p.payment_method || 'Bank Transfer')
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
  }])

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
  const apparelWeightLbs = +(apparelItems.reduce((s, i) => s + apparelUnitWeightG(i) * i.qty, 0) / GRAMS_PER_LB).toFixed(2)
  const totals = useMemo(() => calculateQuotationTotals({
    productTotals: { apparel: apparelTotal, gangsheet: gangsheetTotal, transfers: transfersTotal },
    otherCharges,
  }), [apparelTotal, gangsheetTotal, transfersTotal, otherCharges])

  const rowCount = apparelItems.length + transferRows.length + gangsheetRows.length

  /* ── Save — the identical payload Printshop's own screen builds ── */
  const handleSave = async () => {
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
          artwork_count: 0,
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
        billing_address: billingAddress || undefined,
        shipping_address: (sameAsBilling ? billingAddress : shippingAddress) || undefined,
        internal_notes: internalNotes || undefined,
        discount_pct: discountPct,
        items: allItems,
        estimated_shipping: estimatedShipping,
        rush_services: rushServices,
        payment_terms: paymentTerms,
        payment_method: paymentMethod || undefined,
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
      notify?.(e?.message || 'Quotation could not be created', 'error')
    } finally { setSaving(false) }
  }

  return (
    <div className="nq-page ps-embedded">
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
                <thead><tr><th>#</th><th style={{ minWidth: 140 }}>Style</th><th>Category</th><th>Product</th><th>Color</th><th>Size</th><th>SKU</th><th>Qty</th><th>Unit Price</th><th>Amount</th><th>Weight</th><th></th></tr></thead>
                <tbody>
                  {apparelItems.map((item, idx) => (
                    <tr key={item.id}>
                      <td className="nq-td-num">{idx + 1}</td>
                      <td><ApparelStyleSelect value={item.styleCode} onSelect={(style) => linkStyleToItem(item.id, style)} onError={(m) => notify?.(m, 'error')} /></td>
                      <td><select className="nq-table-select" value={item.category} onChange={(e) => updateApparelItem(item.id, { category: e.target.value })}>{APPAREL_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></td>
                      <td><div className="nq-quote-product"><div className="nq-quote-product-image">{item.productImage ? <img src={item.productImage} alt={item.description} /> : <Package size={20} />}</div><div><strong>{item.description || 'Legacy apparel item'}</strong><span>Brand: {item.brand || '—'}</span><span>Style: {item.styleCode || '—'}</span>{item.styleDescription && <small title={item.styleDescription}>{item.styleDescription}</small>}</div></div></td>
                      <td>{item.styleId ? <select className="nq-table-select" value={item.colorId ?? ''} onChange={(e) => selectApparelColor(item, e.target.value)}><option value="">Select color</option>{(item.availableColors ?? []).map((c) => <option key={c.style_color_id} value={c.style_color_id}>{c.display_name}</option>)}</select> : <input className="nq-table-input" value={item.variant} onChange={(e) => updateApparelItem(item.id, { variant: e.target.value })} />}</td>
                      <td>{item.styleId ? <select className="nq-table-select" value={item.sizeId ?? ''} onChange={(e) => selectApparelSize(item, e.target.value)}><option value="">Select size</option>{(item.availableSizes ?? []).map((z) => <option key={z.style_size_id} value={z.style_size_id}>{z.size_name}</option>)}</select> : <ApparelSizePicker value={item.sizes} onChange={(sizes) => updateApparelItem(item.id, { sizes })} />}</td>
                      <td><code className="nq-item-sku">{item.sku || (item.colorId && item.sizeId ? 'No SKU' : 'Select color + size')}</code></td>
                      <td><div className="nq-qty-input"><input className="nq-table-input" type="number" min={1} value={item.qty} onChange={(e) => updateApparelItem(item.id, { qty: +e.target.value })} /><span>pcs</span></div></td>
                      <td><div className="nq-money-input nq-money-quoted"><span>$</span><input type="number" step="any" value={item.quotedCost} onChange={(e) => updateApparelItem(item.id, { quotedCost: +e.target.value })} /></div></td>
                      <td className="nq-td-total">${fmt(item.qty * item.quotedCost)}</td>
                      <td>{apparelUnitWeightG(item) ? `${(apparelUnitWeightG(item) * item.qty / GRAMS_PER_LB).toFixed(2)} lbs` : '—'}</td>
                      <td><button className="nq-icon-btn nq-delete-btn" onClick={() => setApparelItems((prev) => prev.filter((r) => r.id !== item.id))}><Trash2 size={14} /></button></td>
                    </tr>
                  ))}
                  {apparelItems.length === 0 && <tr><td colSpan={12} style={{ textAlign: 'center', color: '#94a3b8', padding: '26px 0' }}>No items yet — click &ldquo;Add Item&rdquo; below, then pick a style on the row.</td></tr>}
                </tbody>
                <tfoot><tr className="live-summary-row">
                  <td colSpan={6}><span className="live-summary-title">Apparel Summary</span></td>
                  <td><div className="live-summary-stat"><span>Total Qty</span><strong>{apparelQty}</strong></div></td>
                  <td><div className="live-summary-stat"><span>Total Weight</span><strong>{apparelWeightLbs ? `${apparelWeightLbs} lbs` : '—'}</strong></div></td>
                  <td><div className="live-summary-stat live-summary-total"><span>Section Total</span><strong>${fmt(apparelTotal)}</strong></div></td>
                  <td colSpan={3}></td>
                </tr></tfoot>
              </table></div>
              <button className="nq-add-row-btn" onClick={addApparelItem}><Plus size={12} /> Add Item</button>
            </section>
          )}

          {activeTab === 'dtf' && (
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
          )}

          {activeTab === 'gangsheet' && (
            <section className="nq-card">
              <div className="nq-section-header">
                <span className="nq-tab-section-badge" style={{ background: '#f5f3ff', color: '#6d28d9' }}>📐 Gangsheet</span>
              </div>
              <div className="nq-table-wrap"><table className="nq-table">
                <thead><tr><th>#</th><th>Gangsheet Size</th><th>No. of Artworks</th><th>Qty Sheets</th><th>Unit Price (USD)</th><th>Total Amount (USD)</th><th></th></tr></thead>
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
                      <td><div className="nq-money-input nq-money-quoted"><span>$</span><input type="number" step="any" value={row.quotedCost} onChange={(e) => updateGangsheetRow(row.id, { quotedCost: +e.target.value })} /></div></td>
                      <td className="nq-td-total">${fmt(row.qtySheets * row.quotedCost)}</td>
                      <td><button className="nq-icon-btn nq-delete-btn" onClick={() => setGangsheetRows((prev) => prev.filter((r) => r.id !== row.id))}><Trash2 size={14} /></button></td>
                    </tr>
                  ))}
                  {gangsheetRows.length === 0 && <tr><td colSpan={7} style={{ textAlign: 'center', color: '#94a3b8', padding: '18px 0' }}>No sheets yet — click "Add Gangsheet Row" below.</td></tr>}
                </tbody>
                <tfoot><tr className="live-summary-row">
                  <td colSpan={2}><span className="live-summary-title">Gangsheet Summary</span></td>
                  <td><div className="live-summary-stat"><span>Total Artworks</span><strong>{gangsheetArtwork}</strong></div></td>
                  <td><div className="live-summary-stat"><span>Total Sheets</span><strong>{gangsheetQty}</strong></div></td>
                  <td></td>
                  <td><div className="live-summary-stat live-summary-total"><span>Section Total</span><strong>${fmt(gangsheetTotal)}</strong></div></td>
                  <td></td>
                </tr></tfoot>
              </table></div>
              <button className="nq-add-row-btn" onClick={() => setGangsheetRows((prev) => [...prev, { id: uid(), size: '22" x 60"', noArtworks: 1, qtySheets: 1, quotedCost: 0 }])}><Plus size={12} /> Add Gangsheet Row</button>
            </section>
          )}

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
