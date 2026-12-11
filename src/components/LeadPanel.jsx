import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { api, getToken } from '../lib/api.js'
import { can, currentUser } from '../lib/auth.js'
import { buildDocHtml } from '../lib/quoteDoc.js'
import { useUiV2 } from '../lib/uiPref.js'
import { useXv } from '../lib/xv.js'
import OrderSummaryDoc, { customerTextFor } from './xv/OrderSummaryDoc.jsx'
import { stripExcluded, splitForSend } from './xv/osMarkdown.js'
import XvOverview, { ovSectionOf } from './xv/XvOverview.jsx'   // xv Pre-Order → Overview (pseudo-tab 'xvoverview')
import { useToast } from './ToastContext.jsx'
import { usePrintshopLead, PrintshopCustomerTab, PrintshopQuoteTab, PrintshopInvoiceTab, PrintshopPaymentTab, PrintshopSalesOrderTab } from './printshop/PrintshopFlow.jsx'
import PrintshopPaymentLinkTab from './printshop/PrintshopPaymentLinkTab.jsx'
import { PrintshopShipmentTab } from './printshop/PrintshopShipmentTab.jsx'
import { MockupStudio } from './designstudio/MockupStudio.jsx'

// Field audit tag — kis user ne KAB validate/update kiya.
const fmtAudit = (at) => { try { return new Date(at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) } catch { return '' } }
function AuditTag({ info }) {
  if (!info?.at) return null
  return <span className="truncate text-[9px] text-slate-400" title={`Updated by ${info.by || '?'}${info.byId != null ? ` (id ${info.byId})` : ''}`}>✓ {info.by || '—'} · {fmtAudit(info.at)}</span>
}

// ============================================================
// Lead Details — 5 tabs (Lead/Customer/Product&Artwork/Shipping/Quote).
// Dense fields + status badge (Confirmed / Needs Confirmation / Not Discussed).
// Har field ke Validate par TURANT DB me save. Neeche Save Draft + Submit.
// Side panel; ⤢ se wide full-view (mockups jaisa).
// ============================================================

const INPUT = 'w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-800 outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-100'

const OPT = {
  stage: ['Qualification', 'Contacted', 'Proposal', 'Negotiation', 'Won', 'Lost'],
  lead_status: ['Active', 'Inactive', 'Won', 'Lost'],
  qualification: ['Qualified', 'Unqualified', 'Pending'],
  purchase_intent: ['Researching', 'Browsing', 'Price Comparing', 'Interested', 'Ready to Buy', 'Waiting Payment', 'Returning Customer'],
  priority: ['Low', 'Medium', 'High'],
  segment: ['Event Customer', 'Reseller', 'Wholesale', 'Individual', 'Business'],
  cust_status: ['Active', 'Inactive', 'Lead'],
  preferred_channel: ['WhatsApp', 'Facebook', 'Instagram', 'Email', 'Phone'],
  preferred_language: ['English', 'Spanish', 'French', 'Arabic', 'Urdu', 'Portuguese', 'Other'],
  loyalty_tier: ['Standard', 'Silver', 'Gold', 'Platinum', 'VIP'],
  product_type: ['T-Shirt', 'Hoodie', 'Polo', 'Sweatshirt', 'DTF Transfer', 'Gang Sheet', 'Other'],
  garment_source: ['Decoinks Supply', 'Customer Supplied'],
  print_method: ['DTF', 'Screen Print', 'Embroidery', 'Other'],
  artwork_status: ['Missing', 'Received', 'In Review', 'Changes Required', 'Approved'],
  shipping_method: ['Standard', 'Express', 'Pickup'],
  quote_status: ['Draft', 'Sent', 'Viewed', 'Accepted', 'Rejected', 'Expired'],
  currency: ['USD', 'PKR', 'EUR', 'GBP'],
  order_currency: ['USD', 'PKR', 'EUR', 'GBP'],
  order_status: ['pending', 'in_production', 'shipped', 'delivered', 'cancelled'],
  payment_status: ['pending', 'partial', 'paid'],
  invoice_status: ['Draft', 'Sent', 'Paid', 'Partially Paid', 'Overdue', 'Cancelled'],
  payment_terms: ['Due on Receipt', 'Net 15', 'Net 30', 'Net 60', 'Paid'],
  payment_method: ['Cashapp', 'Zelle', 'PayPal', 'Bank Transfer', 'Cash', 'Other'],
  invoice_currency: ['USD', 'PKR', 'EUR', 'GBP', 'CAD'],
  // Decoinks parity — added fields
  lead_source: ['Facebook Messenger', 'WhatsApp', 'Instagram', 'Email', 'Walk-in', 'Phone', 'Referral', 'Other'],
  customer_source: ['Facebook Messenger', 'WhatsApp', 'Instagram', 'Email', 'Walk-in', 'Phone', 'Referral', 'Other'],
  production_time: ['1 - 2 Business Days', '2 - 3 Business Days', '3 - 5 Business Days', '1 Week', '2 Weeks'],
  pay_method: ['Bank Transfer', 'Cash', 'Card', 'PayPal', 'Zelle', 'Cheque', 'Other'],
  pay_status: ['Completed', 'Pending', 'Failed', 'Refunded'],
  pay_received_into: ['Bank of America — Decoinks LLC', 'PayPal — info@decoinks.com', 'Zelle — DECOINKS, LLC'],
  sheet_size: ['22" x 60"', '22" x 120"', '24" x 60"', '30" x 60"'],   // combo
  carrier: ['UPS', 'FedEx', 'USPS', 'DHL'],                            // combo
  // combo (dropdown + custom typeable) — variable values, isliye strict select nahi.
  garment_color: ['Black', 'White', 'Navy', 'Royal Blue', 'Red', 'Sport Grey', 'Charcoal', 'Maroon', 'Forest Green', 'Purple', 'Pink', 'Gold', 'Orange', 'Heather Grey'],
  brand_style: ['Gildan 5000', 'Gildan 18500', 'Gildan 64000', 'Bella+Canvas 3001', 'Next Level 3600', 'Hanes 5250', 'Comfort Colors 1717', 'Champion S700', 'Independent Trading', 'Port & Company'],
  front_print_size: ['Left Chest ~4in', 'Full Front ~11in', 'Full Front ~12in', 'Pocket ~3.5in', 'A4', 'A3'],
  back_print_size: ['Full Back ~11in', 'Full Back ~12in', 'Upper Back ~4in', 'A3'],
}
const PRINT_LOCATIONS = ['Front', 'Back', 'Left Chest', 'Right Chest', 'Sleeves']

// section -> [ [key, label, type] ]  (type: text|number|select|textarea|date|toggle)
const LEAD_FIELDS = [
  ['stage', 'Stage', 'select'], ['lead_status', 'Lead Status', 'select'],
  ['lead_source', 'Lead Source', 'select'], ['source_campaign', 'Source Campaign', 'text'],
  ['purchase_intent', 'Purchase Intent', 'select'], ['qualification', 'Qualification', 'select'],
  ['priority', 'Priority', 'select'], ['next_followup_date', 'Next Follow-up', 'date'],
  ['pending_questions', 'Pending Questions', 'textarea'],
  ['lead_summary', 'Lead Summary', 'textarea'], ['internal_notes', 'Internal Notes (agent)', 'textarea'],
]
const CUST_FIELDS = [
  ['first_name', 'First Name', 'text'], ['last_name', 'Last Name', 'text'],
  ['business_name', 'Company Name', 'text'], ['email', 'Email', 'text'],
  ['company_phone', 'Company Phone', 'text'], ['mobile_number', 'Mobile Number', 'text'],
  ['whatsapp', 'WhatsApp Number', 'text'],
  ['preferred_language', 'Preferred Language', 'select'], ['preferred_channel', 'Preferred Channel', 'select'],
  ['segment', 'Customer Segment', 'select'], ['loyalty_tier', 'Loyalty Tier', 'select'],
  ['cust_status', 'Status', 'select'], ['customer_source', 'Source Channel', 'select'],
  ['website', 'Website', 'text'], ['facebook_id', 'Facebook ID', 'text'],
  ['instagram_id', 'Instagram ID', 'text'], ['wechat', 'WeChat ID', 'text'],
  ['tax_exempt', 'Tax Exempt', 'toggle'], ['tax_number', 'Tax / VAT Number', 'text'],
  ['customer_notes', 'Customer Notes', 'textarea'],
]
const PROD_FIELDS = [
  ['product_type', 'Product Type', 'select'], ['garment_source', 'Garment Source', 'select'],
  ['brand_style', 'Brand / Style', 'combo'], ['garment_color', 'Color', 'combo'],
  ['total_quantity', 'Total Quantity', 'number'], ['print_method', 'Print Method', 'select'],
  ['front_print_size', 'Front Print Size', 'combo'], ['back_print_size', 'Back Print Size', 'combo'],
  ['artwork_count', 'No. of Artworks/Designs', 'number'], ['sheet_size', 'Gangsheet / Transfer Size', 'combo'],
]
const ART_FIELDS = [
  ['artwork_required', 'Artwork Required', 'toggle'], ['artwork_status', 'Artwork Status', 'select'],
  ['artwork_instructions', 'Artwork Instructions', 'textarea'], ['designer_notes', 'Designer Notes (internal)', 'textarea'],
]
// Address (street/city/state/zip) upar AddressBlock me — yahan sirf delivery/logistics fields.
const SHIP_FIELDS = [
  ['shipping_method', 'Shipping Method', 'select'], ['is_rush_order', 'Rush Order', 'toggle'],
  ['production_time', 'Production Lead Time', 'select'],
  ['required_delivery_date', 'Required Delivery Date', 'date'], ['event_date', 'Event Date', 'date'],
  ['estimated_delivery', 'Estimated Delivery Date', 'date'],
  ['carrier', 'Carrier', 'combo'], ['tracking_number', 'Tracking Number', 'text'],
  ['estimated_shipping_cost', 'Est. Shipping Cost', 'number'], ['package_weight_lbs', 'Package Weight (lbs)', 'number'],
  ['delivery_instructions', 'Delivery Instructions', 'textarea'],
]
const QUOTE_FIELDS = [
  ['sales_agent', 'Sales Agent', 'text'],
  ['quote_status', 'Quote Status', 'select'], ['quote_date', 'Quote Date', 'date'],
  ['valid_until', 'Valid Until', 'date'], ['currency', 'Currency', 'select'],
  ['estimated_value', 'Estimated Value', 'number'], ['discount', 'Discount', 'number'],
  ['subtotal', 'Subtotal', 'number'], ['quote_rush_services', 'Rush Services', 'number'],
  ['shipping_charges', 'Shipping Charges', 'number'],
  ['quote_tax_pct', 'Tax %', 'number'], ['quote_tax', 'Tax Amount', 'number'],
  ['grand_total', 'Grand Total', 'number'],
  ['customer_requirement_summary', 'Customer Requirement Summary', 'textarea'],
]
// INVOICE (Sales Order se pehle) — Decoinks New Invoice ke most-needed fields.
const INVOICE_FIELDS = [
  ['invoice_number', 'Invoice #', 'text'], ['invoice_status', 'Invoice Status', 'select'],
  ['invoice_date', 'Invoice Date', 'date'], ['invoice_due_date', 'Due Date', 'date'],
  ['payment_terms', 'Payment Terms', 'select'], ['payment_method', 'Payment Method', 'select'],
  ['invoice_currency', 'Currency', 'select'],
  ['invoice_subtotal', 'Subtotal', 'number'], ['invoice_discount', 'Discount', 'number'],
  ['invoice_tax', 'Tax', 'number'], ['invoice_shipping', 'Shipping', 'number'],
  ['invoice_total', 'Grand Total', 'number'],
  ['amount_paid', 'Amount Paid', 'number'], ['balance_due', 'Balance Due', 'number'],
]
// PAYMENT (Invoice ke baad) — customer payment record ke agent-validatable fields.
const PAY_FIELDS = [
  ['pay_date', 'Payment Date', 'date'], ['pay_amount', 'Amount', 'number'],
  ['pay_fee', 'Processor Fee', 'number'], ['pay_method', 'Payment Method', 'select'],
  ['pay_status', 'Payment Status', 'select'], ['pay_txn_id', 'Transaction ID', 'text'],
  ['pay_reference', 'Reference No', 'text'], ['pay_received_from', 'Received From', 'text'],
  ['pay_received_into', 'Received Into (our account)', 'select'],
  ['pay_sender_bank', 'Sender Bank', 'text'], ['pay_account_name', 'Sender Account Name', 'text'],
  ['pay_account_last4', 'Account (last 4)', 'text'], ['pay_sender_ref', 'Sender Reference', 'text'],
]
const ORDER_FIELDS = [
  ['order_status', 'Order Status', 'select'], ['payment_status', 'Payment Status', 'select'],
  ['order_currency', 'Currency', 'select'], ['order_items_count', 'Items Count', 'number'],
  ['order_total', 'Total Amount', 'number'], ['order_deadline', 'Deadline', 'date'],
  ['production_partner', 'Production Partner', 'text'], ['order_products', 'Products', 'text'],
  ['order_summary', 'Order Summary', 'textarea'], ['order_instructions', 'Special Instructions', 'textarea'],
]

// Har tab ke saare field keys — "Confirm all" + unsaved-count ke liye.
const TAB_KEYS = {
  lead: [...LEAD_FIELDS.map((f) => f[0]), 'lost_reason'],
  // No 'customer' entry either — the Customer tab is Printshop's form now, so
  // these fields have no row to jump to. They stay in FIELD_MAP, so the AI still
  // extracts them and Submit/Complete still carries them.

  // No 'product' tab any more — see TABS below. The keys stay out of TAB_KEYS so
  // nothing in the Pending list can link to a tab that is not there.

  shipping: [...SHIP_FIELDS.map((f) => f[0])],
  quote: [...QUOTE_FIELDS.map((f) => f[0]), 'line_items', 'quote_notes'],
  invoice: [...INVOICE_FIELDS.map((f) => f[0]), 'invoice_lines', 'invoice_notes'],
  payment: [...PAY_FIELDS.map((f) => f[0]), 'pay_notes'],
  order: [...ORDER_FIELDS.map((f) => f[0])],   // order_lines UI hata diya — items ab Invoice se
}

const flatten = (b) => ({ ...(b?.lead || {}), ...(b?.customer || {}), ...(b?.product || {}), ...(b?.shipping || {}), ...(b?.quote || {}), ...(b?.invoice || {}), ...(b?.payment || {}), ...(b?.order || {}) })

// Saare field keys (Pending list ke liye — har tab ke).
const ALL_FIELD_KEYS = [...new Set(Object.values(TAB_KEYS).flat())]

// field key -> human label + kis tab me hai (Submit error me batane ke liye).
const FIELD_LABELS = Object.fromEntries([...LEAD_FIELDS, ...CUST_FIELDS, ...PROD_FIELDS, ...ART_FIELDS, ...SHIP_FIELDS, ...QUOTE_FIELDS, ...INVOICE_FIELDS, ...PAY_FIELDS, ...ORDER_FIELDS].map((f) => [f[0], f[1]]))
Object.assign(FIELD_LABELS, { lost_reason: 'Lost Reason', shipping_address: 'Shipping Address', billing_address: 'Billing Address', size_breakdown: 'Size Breakdown', print_locations: 'Print Locations', special_instructions: 'Special Instructions', line_items: 'Quote Items', quote_notes: 'Quote Notes', invoice_lines: 'Invoice Items', invoice_notes: 'Invoice Notes', pay_notes: 'Payment Notes', order_lines: 'Order Line Items' })
const labelOf = (k) => FIELD_LABELS[k] || k

/* ── Order Summary (2): structured order details ──────────────────────────────
   Order Summary se nikale hue quote fields, jo agent table me theek kar sake.
   Quote in HI values se banta hai — is table me jo dikh raha hai, wahi quotation
   me jayega. Isliye khaali fields bhi dikhate hain: agent wahin bhar de. */
const OS_ROW_COLS = {
  apparel: [
    ['item_name', 'Item', 'text', 'min-w-[150px]'], ['brand_style', 'Style', 'text', 'w-[80px]'],
    ['color', 'Colour', 'text', 'w-[90px]'], ['size', 'Size', 'text', 'w-[64px]'],
    ['print_location', 'Print', 'text', 'w-[90px]'],   // quote me alag column nahi — convert par item name me jud jata hai
  ],
  dtf: [
    ['artwork_no', 'Artwork #', 'text', 'min-w-[110px]'],
    ['width', 'W', 'num', 'w-[60px]'], ['height', 'H', 'num', 'w-[60px]'],
  ],
  gangsheet: [
    ['sheet_size', 'Sheet size', 'text', 'min-w-[110px]'],
    ['artwork_count', 'Artworks', 'num', 'w-[70px]'],
  ],
}
const OS_MONEY_FIELDS = [
  ['shipping_charges', 'Shipping'], ['quote_rush_services', 'Rush'],
  ['packaging_charges', 'Packaging'], ['discount', 'Discount'], ['grand_total', 'Grand total'],
]
const OS_DETAIL_FIELDS = [
  ['required_delivery_date', 'Delivery date', 'date'],
  ['payment_terms', 'Payment terms', 'text'], ['payment_method', 'Payment method', 'text'],
  ['business_name', 'Business', 'text'], ['email', 'Email', 'text'],
  ['phone', 'Phone', 'text'], ['whatsapp', 'WhatsApp', 'text'],
  ['shipping_address', 'Address', 'text'], ['shipping_city', 'City', 'text'],
  ['shipping_state', 'State', 'text'], ['shipping_postcode', 'ZIP', 'text'],
  ['shipping_country', 'Country', 'text'], ['billing_address', 'Billing address', 'text'],
]
const OS_LONG_FIELDS = [
  ['customer_requirement_summary', 'What the customer wants'],
  ['quote_notes', 'Quote notes'], ['internal_notes', 'Internal notes (not for the customer)'],
]
const osMoney = (n) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/* Order Summary tab ke chaar hisse — sub-tabs. Panel patla hai aur (2) ki table
   lambi, isliye sab ek column me stack karne par (3) tak pahunchna scroll ka kaam
   ban jata tha. Number ab tab bar me hai, pane ke andar nahi. */
const OS_TABS = [
  ['summary', 'Order Summary'],
  ['details', 'Order Details'],
  ['quote', 'Quotation'],
]

/** Ek sub-tab ka pane: header (title + hint + actions), content, aur agla step. */
function OsPane({ title, hint, children, right, onNext, nextLabel }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white">
      <header className="flex items-start justify-between gap-3 border-b border-slate-100 px-3 py-2">
        <div>
          <h4 className="text-[12px] font-bold leading-tight text-slate-800">{title}</h4>
          {hint && <p className="mt-0.5 text-[10.5px] leading-snug text-slate-400">{hint}</p>}
        </div>
        {right && <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">{right}</div>}
      </header>
      <div className="p-3">{children}</div>
      {onNext && (
        <footer className="flex justify-end border-t border-slate-100 px-3 py-2">
          <button onClick={onNext} className="text-[11px] font-bold text-brand-600 hover:text-brand-700">
            Next: {nextLabel} &#8594;
          </button>
        </footer>
      )}
    </section>
  )
}

const tabOfKey = (k) => Object.keys(TAB_KEYS).find((t) => TAB_KEYS[t].includes(k)) || null
const hasVal = (v) =>
  v != null && v !== '' && v !== false &&
  !(Array.isArray(v) && v.length === 0) &&
  !(typeof v === 'object' && !Array.isArray(v) && !Object.values(v).some((x) => x))

// Band colors for qualification bar
// Tab kis marhale ke hain. Jo tab kisi guchhe me na likha ho wo pehle guchhe me
// chala jata hai, is liye aage naya tab banne par bhi kahin gum nahi hota.
const TAB_GROUPS = [
  ['lead', 'Lead', ['pending', 'lead', 'customer', 'orderhistory', 'mockups']],
  ['sell', 'Sell', ['quote', 'invoice', 'paylink', 'payment']],
  ['fulfil', 'Fulfil', ['order', 'shipment', 'shipping']],
]

// OpenAI wagera ka billing/credit paigham — panel me dikhane ka faida nahi.
const AI_BILLING_NOISE = /no credits remaining|insufficient[_ ]quota|billing|platform\.openai\.com|exceeded your current quota/i

const SCORE_COLOR = (s) => s >= 70 ? 'bg-emerald-500' : s >= 40 ? 'bg-amber-500' : 'bg-rose-500'
const TEMP_CHIP = { Hot: 'bg-rose-50 text-rose-700 ring-rose-200', Warm: 'bg-amber-50 text-amber-700 ring-amber-200', Cold: 'bg-sky-50 text-sky-700 ring-sky-200' }

// Saaf validate control — text-wala (icon nahi), state turant samajh aaye:
//   khaali -> "—" · value hai -> amber "Validate" (dabao) · saved -> green "✓ Saved" · fail -> "Retry"
function Validate({ state, filled, val, onClick, label = 'Validate' }) {
  const confirmed = state === 'ok', saving = state === 'saving', err = state === 'err', empty = !hasVal(val)
  if (empty) return <span className="shrink-0 select-none px-1 text-[11px] text-slate-300">—</span>
  if (confirmed) return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-50 px-2 py-1.5 text-[10px] font-bold text-emerald-700 ring-1 ring-emerald-200">
      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12" /></svg>Saved
    </span>
  )
  return (
    <button onClick={onClick} disabled={saving} title="Save this field to the database"
      className={`inline-flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1.5 text-[10px] font-bold text-white ${err ? 'bg-rose-500 hover:bg-rose-600' : 'bg-amber-500 hover:bg-amber-600'} disabled:opacity-60`}>
      {saving ? 'Saving…' : err ? 'Retry' : label}
    </button>
  )
}

// Field ke aage chhota status dot: green=saved, amber=value-hai-unsaved, grey=khaali
const dotOf = (state, val) => state === 'ok' ? 'bg-emerald-500' : hasVal(val) ? 'bg-amber-400' : 'bg-slate-200'

function Field({ k, label, type, val, filled, state, onChange, onValidate, locked, auditInfo }) {
  const dis = locked ? INPUT + ' cursor-not-allowed bg-slate-50 text-slate-400' : INPUT
  return (
    <div id={`fld-${k}`} className={`min-w-0 scroll-mt-4 ${type === 'textarea' ? 'col-span-full' : ''}`}>
      <div className="mb-1 flex items-center gap-1.5">
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotOf(state, val)}`} />
        <label className="truncate text-[11px] font-semibold text-slate-700">{label}</label>
        {filled && <span className="rounded bg-violet-100 px-1 text-[8px] font-bold text-violet-700">AI</span>}
      </div>
      <div className="flex items-center gap-1.5">
        <div className="min-w-0 flex-1">
          {type === 'select' ? (
            <select value={val || ''} disabled={locked} onChange={(e) => onChange(e.target.value)} className={dis}>
              <option value="">—</option>
              {(OPT[k] || []).map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          ) : type === 'combo' ? (
            // dropdown suggestions + custom bhi type kar sakte hain (variable values ke liye)
            <>
              <input list={`dl-${k}`} value={val ?? ''} disabled={locked} onChange={(e) => onChange(e.target.value)} className={dis} placeholder="Select or type…" />
              <datalist id={`dl-${k}`}>{(OPT[k] || []).map((o) => <option key={o} value={o} />)}</datalist>
            </>
          ) : type === 'textarea' ? (
            <textarea value={val || ''} disabled={locked} onChange={(e) => onChange(e.target.value)} rows={2} className={dis} />
          ) : type === 'toggle' ? (
            <button disabled={locked} onClick={() => !locked && onChange(!val)} className={`inline-flex h-6 w-11 items-center rounded-full px-0.5 transition ${val ? 'bg-emerald-500' : 'bg-slate-300'} ${locked ? 'opacity-50' : ''}`}>
              <span className={`h-5 w-5 rounded-full bg-white transition ${val ? 'translate-x-5' : ''}`} />
            </button>
          ) : (
            <input type={type === 'number' ? 'number' : type === 'date' ? 'date' : 'text'} value={val ?? ''} disabled={locked} onChange={(e) => onChange(e.target.value)} className={dis} />
          )}
        </div>
        {locked
          ? <span title="Your role doesn't have permission to validate or fill this section" className="shrink-0 select-none px-1 text-[13px] text-slate-300">🔒</span>
          : <Validate k={k} state={state} filled={filled} val={val} onClick={onValidate} />}
      </div>
      {auditInfo?.at && <div className="mt-0.5 text-right"><AuditTag info={auditInfo} /></div>}
    </div>
  )
}

function SizeBreakdown({ rows, total, filled, state, onChange, onValidate, auditInfo }) {
  const list = Array.isArray(rows) ? rows : []
  const sum = list.reduce((n, r) => n + (Number(r.quantity) || 0), 0)
  const set = (i, kk, v) => onChange(list.map((r, j) => (j === i ? { ...r, [kk]: v } : r)))
  const add = () => onChange([...list, { size: '', quantity: 0 }])
  const del = (i) => onChange(list.filter((_, j) => j !== i))
  const mismatch = hasVal(total) && sum !== Number(total)
  return (
    <div className="rounded-lg border border-slate-200 p-2.5">
      <div className="mb-1.5 flex items-center justify-between">
        <h4 className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-700">Size Breakdown{filled && <span className="rounded bg-violet-50 px-1 text-[8px] font-bold text-violet-600">AI</span>}</h4>
        <span className="flex items-center gap-1.5">{auditInfo?.at && <AuditTag info={auditInfo} />}<Validate state={state} val={list} filled={filled} onClick={onValidate} /></span>
      </div>
      <div className="space-y-1">
        {list.map((r, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <input placeholder="Size" value={r.size || ''} onChange={(e) => set(i, 'size', e.target.value)} className={`${INPUT} flex-1`} />
            <input type="number" placeholder="Qty" value={r.quantity ?? ''} onChange={(e) => set(i, 'quantity', e.target.value)} className={`${INPUT} w-20`} />
            <button onClick={() => del(i)} className="text-rose-400 hover:text-rose-600">✕</button>
          </div>
        ))}
      </div>
      <div className="mt-1 flex items-center justify-between">
        <button onClick={add} className="text-[11px] font-semibold text-brand-600">+ Add size</button>
        <span className={`text-[10px] font-semibold ${mismatch ? 'text-rose-600' : 'text-slate-500'}`}>Sum {sum}{hasVal(total) ? ` / ${total}` : ''}{mismatch ? ' ⚠' : ''}</span>
      </div>
    </div>
  )
}

function PrintLocations({ value, filled, state, onChange, onValidate, auditInfo }) {
  const sel = Array.isArray(value) ? value : []
  const toggle = (loc) => onChange(sel.includes(loc) ? sel.filter((x) => x !== loc) : [...sel, loc])
  return (
    <div className="rounded-lg border border-slate-200 p-2.5">
      <div className="mb-1.5 flex items-center justify-between">
        <h4 className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-700">Print Locations{filled && <span className="rounded bg-violet-50 px-1 text-[8px] font-bold text-violet-600">AI</span>}</h4>
        <span className="flex items-center gap-1.5">{auditInfo?.at && <AuditTag info={auditInfo} />}<Validate state={state} val={sel} filled={filled} onClick={onValidate} /></span>
      </div>
      <div className="flex flex-wrap gap-1">
        {PRINT_LOCATIONS.map((loc) => (
          <button key={loc} onClick={() => toggle(loc)}
            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ring-1 ${sel.includes(loc) ? 'bg-brand-50 text-brand-700 ring-brand-200' : 'bg-white text-slate-500 ring-slate-200'}`}>{loc}</button>
        ))}
      </div>
    </div>
  )
}

// ── BlankTex Product Master picker (Decoinks parity) ─────────────────────────
// Wahi source jo Decoinks New Quotation/Invoice use karta hai — /api/catalog/styles ->
// integration.blanktex_decoinks_styles. Style select karte hi brand, style code, image,
// colors, sizes aur SKU row me apne aap aa jaate hain.
function CatalogStyleSearch({ onSelect }) {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState([])
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')
  const box = useRef(null)

  useEffect(() => {
    let dead = false
    setLoading(true)
    const t = setTimeout(() => {
      api.get(`/api/catalog/styles?limit=50${q ? `&search=${encodeURIComponent(q)}` : ''}`)
        .then((d) => { if (!dead) { setRows(Array.isArray(d) ? d : []); setError('') } })
        .catch((e) => { if (!dead) setError(e?.message || 'Catalog unavailable') })
        .finally(() => { if (!dead) setLoading(false) })
    }, 250)
    return () => { dead = true; clearTimeout(t) }
  }, [q])

  useEffect(() => {
    const close = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [])

  const choose = async (style) => {
    setBusyId(style.id)
    try {
      onSelect(await api.get(`/api/catalog/styles/${encodeURIComponent(style.id)}`))
      setQ(''); setOpen(false)
    } catch (e) { setError(e?.message || 'Could not load style colors and sizes') }
    finally { setBusyId('') }
  }

  return (
    <div ref={box} className="relative mb-1.5">
      <input value={q} onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true) }}
        placeholder="🔍 Search style by name, brand, style code or SKU…" className={QI} />
      {open && (
        <div className="absolute z-30 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-pop">
          <div className="sticky top-0 flex items-center justify-between border-b border-slate-100 bg-slate-50 px-2 py-1 text-[9px] font-bold uppercase tracking-wide text-slate-400">
            <span>Available product styles ({rows.length})</span>{loading && <span className="normal-case text-slate-400">loading…</span>}
          </div>
          {error && <div className="px-2 py-2 text-[11px] text-rose-600">{error}</div>}
          {!error && !loading && !rows.length && <div className="px-2 py-3 text-center text-[11px] text-slate-400">No styles found</div>}
          {rows.map((s) => (
            <button key={s.id} type="button" disabled={!!busyId} onClick={() => choose(s)}
              className="flex w-full items-center gap-2 border-b border-slate-50 px-2 py-1.5 text-left hover:bg-slate-50 disabled:opacity-60">
              <span className="grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded bg-slate-100 text-[12px]">
                {s.image_url ? <img src={s.image_url} alt="" className="h-full w-full object-cover" onError={(e) => { e.currentTarget.style.display = 'none' }} /> : '📦'}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[11px] font-bold text-slate-800">{s.name}</span>
                <span className="block truncate text-[9px] text-slate-500">{s.brand || '—'} · Style {s.sku}</span>
              </span>
              <span className="shrink-0 text-[9px] text-slate-400">
                {busyId === s.id ? 'loading…' : `${s.total_colors || 0} colors · ${s.total_sizes || 0} sizes · ${s.total_skus || 0} SKUs`}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// Row me sirf style_id/naam store hote hain (JSON halka rehta hai) — colors/sizes/SKU yahan cache hote hain.
function useStyleDetails(ids) {
  const key = [...new Set(ids.filter(Boolean))].sort().join(',')
  const [map, setMap] = useState({})
  useEffect(() => {
    const missing = (key ? key.split(',') : []).filter((id) => !map[id])
    if (!missing.length) return
    let dead = false
    Promise.all(missing.map((id) => api.get(`/api/catalog/styles/${encodeURIComponent(id)}`).then((d) => [id, d]).catch(() => null)))
      .then((pairs) => { if (!dead) setMap((m) => ({ ...m, ...Object.fromEntries(pairs.filter(Boolean)) })) })
    return () => { dead = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return map
}

const skuOf = (style, colorId, sizeId) =>
  style?.variants?.find((v) => String(v.color_id) === String(colorId) && String(v.size_id) === String(sizeId))?.sku || ''

// Catalog se aayi row ka product cell — image + naam + brand/style (Decoinks jaisa).
function QiProduct({ row, nameKey, onDetach }) {
  return (
    <div className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-1">
      <span className="grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded bg-white text-[12px]">
        {row.product_image
          ? <img src={row.product_image} alt="" className="h-full w-full object-cover" onError={(e) => { e.currentTarget.style.display = 'none' }} />
          : '📦'}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[11px] font-bold text-slate-800">{row[nameKey] || 'Catalog style'}</span>
        <span className="block truncate text-[9px] text-slate-500">{row.brand || '—'} · Style {row.style_code || '—'}</span>
      </span>
      <button onClick={onDetach} title="Detach from the catalog (type manually)" className="shrink-0 px-1 text-slate-400 hover:text-rose-600">✕</button>
    </div>
  )
}

// Catalog style -> nayi row ke common fields (quote aur invoice dono ke liye).
const catalogRowFields = (style, nameKey) => ({
  category: style.garment_category || 'T-Shirt',
  [nameKey]: style.name || '',
  brand_style: [style.brand, style.sku].filter(Boolean).join(' '),
  style_id: style.id, style_code: style.sku || '', brand: style.brand || '',
  product_image: style.image_url || '', style_description: style.description || '',
  color_id: '', size_id: '', color: '', size: '', sku: '',
})

// ── Quote Items — Decoinks "New Quotation" parity ────────────────────────────
// Pehle Quote Type chuno (Apparel / DTF Transfers / Gangsheet) — phir usi type ke apne
// fields + dropdowns khulte hain. Sab kuch line_items JSON me hi jata hai: har row par
// quote_type + type-specific keys, aur item_type/item_name/quantity/unit_price/amount
// hamesha bharte hain taake backend + AI extraction ka purana shape na toote.
const QUOTE_TYPES = [
  { key: 'apparel', icon: '👕', label: 'Custom Printed Apparel', desc: 'T-Shirts, Hoodies, Caps with DTF / screen prints', on: 'border-sky-400 bg-sky-50 ring-1 ring-sky-200', chip: 'bg-sky-100 text-sky-700' },
  { key: 'dtf', icon: '🖨️', label: 'DTF Transfers', desc: 'Gang-sheet cut heat transfers quoted by size & qty', on: 'border-orange-400 bg-orange-50 ring-1 ring-orange-200', chip: 'bg-orange-100 text-orange-700' },
  { key: 'gangsheet', icon: '📐', label: 'Gangsheet', desc: 'Full gang sheets with multiple artwork designs', on: 'border-violet-400 bg-violet-50 ring-1 ring-violet-200', chip: 'bg-violet-100 text-violet-700' },
]
const APPAREL_CATEGORIES = ['T-Shirt', 'Hoodie', 'Sweatshirt', 'Polo Shirt', 'Tank Top', 'Long Sleeve', 'Jacket', 'Cap / Hat', 'Kids Apparel', 'Other']
const APPAREL_SIZES = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL', '5XL', 'Youth S', 'Youth M', 'Youth L']
const GANGSHEET_SIZES = ['22" x 60"', '22" x 120"', '24" x 60"', '30" x 60"']
const ITEM_TYPE_OF = { apparel: 'garment', dtf: 'printing', gangsheet: 'printing' }
// row cards ke andar chhote inputs (INPUT se thoda dense).
const QI = 'w-full rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] text-slate-800 outline-none focus:border-brand-400 focus:ring-2 focus:ring-brand-100'

const blankItem = (type) =>
  type === 'dtf' ? { quote_type: 'dtf', item_type: 'printing', artwork_no: '', width: '', height: '', quantity: 1, unit_price: 0, amount: 0 }
  : type === 'gangsheet' ? { quote_type: 'gangsheet', item_type: 'printing', sheet_size: GANGSHEET_SIZES[0], artwork_count: 1, quantity: 1, unit_price: 0, amount: 0 }
  : { quote_type: 'apparel', item_type: 'garment', category: 'T-Shirt', item_name: '', brand_style: '', color: '', size: '', print_method: 'DTF', print_location: '', quantity: 1, unit_price: 0, amount: 0 }

// DTF/Gangsheet rows me naam ka field nahi hota — PDF/AI ke liye item_name khud bana dete hain.
const autoItemName = (r) =>
  r.quote_type === 'dtf'
    ? ['DTF Transfer', r.artwork_no, (r.width && r.height) ? `${r.width}" x ${r.height}"` : ''].filter(Boolean).join(' · ')
    : ['Gangsheet', r.sheet_size, Number(r.artwork_count) ? `${r.artwork_count} artwork${Number(r.artwork_count) > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ')

function QiCell({ label, className = '', children }) {
  return (
    <label className={`min-w-0 ${className}`}>
      <span className="mb-0.5 block truncate text-[9px] font-bold uppercase tracking-wide text-slate-400">{label}</span>
      {children}
    </label>
  )
}

// Brand/Color/Size ki suggestions — Quote aur Invoice dono sections ke combo inputs isi ko point karte hain.
// (ek waqt me ek hi tab render hota hai, isliye id clash nahi hota.)
function QiDataLists() {
  return (
    <>
      <datalist id="dl-qi-brand">{OPT.brand_style.map((o) => <option key={o} value={o} />)}</datalist>
      <datalist id="dl-qi-color">{OPT.garment_color.map((o) => <option key={o} value={o} />)}</datalist>
      <datalist id="dl-qi-size">{APPAREL_SIZES.map((o) => <option key={o} value={o} />)}</datalist>
    </>
  )
}

function QuoteItems({ items, filled, state, onChange, onValidate, auditInfo }) {
  const list = Array.isArray(items) ? items : []
  const detected = list.find((r) => r.quote_type)?.quote_type || null
  const [pick, setPick] = useState('apparel')
  useEffect(() => { if (detected && detected !== pick) setPick(detected) }, [detected])  // eslint-disable-line react-hooks/exhaustive-deps
  const type = detected || pick
  const typeLocked = list.length > 0   // Decoinks jaisa — ek quote = ek type. Switch karne ke liye pehle rows hatao.

  const patch = (i, p) => onChange(list.map((r, j) => {
    if (j !== i) return r
    const next = { ...r, ...p, quote_type: r.quote_type || type }
    // purani (AI-extracted) rows ka apna item_type chhedte nahi — sirf naye/typed rows par derive.
    next.item_type = r.quote_type ? ITEM_TYPE_OF[next.quote_type] : (r.item_type || ITEM_TYPE_OF[next.quote_type])
    if (next.quote_type !== 'apparel') next.item_name = autoItemName(next)
    next.amount = +(((Number(next.quantity) || 0) * (Number(next.unit_price) || 0)).toFixed(2))
    return next
  }))
  const add = () => onChange([...list, blankItem(type)])
  const addCatalogStyle = (style) => onChange([...list, { ...blankItem('apparel'), ...catalogRowFields(style, 'item_name') }])
  const del = (i) => onChange(list.filter((_, j) => j !== i))
  const styles = useStyleDetails(list.map((r) => r.style_id))
  const amt = (r) => (Number(r.quantity) || 0) * (Number(r.unit_price) || 0)
  const totalQty = list.reduce((n, r) => n + (Number(r.quantity) || 0), 0)
  const totalAmt = list.reduce((n, r) => n + amt(r), 0)
  const artworks = type === 'gangsheet' ? list.reduce((n, r) => n + (Number(r.artwork_count) || 0), 0) : list.length
  const active = QUOTE_TYPES.find((t) => t.key === type) || QUOTE_TYPES[0]

  return (
    <div className="rounded-lg border border-slate-200 p-2.5">
      <div className="mb-1.5 flex items-center justify-between">
        <h4 className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-700">Quote Items{filled && <span className="rounded bg-violet-50 px-1 text-[8px] font-bold text-violet-600">AI</span>}</h4>
        <span className="flex items-center gap-1.5">{auditInfo?.at && <AuditTag info={auditInfo} />}<Validate state={state} val={list} filled={filled} onClick={onValidate} /></span>
      </div>

      {/* Quote Type — ek hi type select hota hai, uske hisaab se neeche ke fields badalte hain */}
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Quote Type</span>
        <span className="truncate text-[9px] text-slate-400">{typeLocked ? 'Remove all rows to switch type' : 'Select ONE — each type has its own fields'}</span>
      </div>
      {/* phone par teen cards ek row me squeeze ho kar labels kaat deti thi — wahan stack */}
      <div className="mb-2 grid grid-cols-3 gap-1.5 max-lg:grid-cols-1">
        {QUOTE_TYPES.map((t) => {
          const on = t.key === type
          return (
            <button key={t.key} type="button" disabled={typeLocked && !on} onClick={() => setPick(t.key)}
              title={typeLocked && !on ? 'Remove the existing rows first to change the quote type' : t.desc}
              className={`rounded-lg border p-1.5 text-left transition ${on ? t.on : 'border-slate-200 bg-white hover:border-slate-300'} ${typeLocked && !on ? 'cursor-not-allowed opacity-50' : ''}`}>
              <div className="flex items-center gap-1">
                <span className="text-[13px] leading-none">{t.icon}</span>
                <span className="min-w-0 flex-1 truncate text-[10px] font-bold text-slate-800">{t.label}</span>
                {on && <span className="shrink-0 text-[9px] font-bold text-emerald-600">✓</span>}
              </div>
              <p className="mt-0.5 line-clamp-2 text-[9px] leading-tight text-slate-500">{t.desc}</p>
            </button>
          )
        })}
      </div>

      <div className={`mb-1.5 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-bold ${active.chip}`}>{active.icon} {active.label}</div>

      {type === 'apparel' && (<>
        <p className="mb-1 text-[9px] text-slate-400">Select a BlankTex Product Master style — colors, sizes and SKU fill automatically. Ya neeche row add karke manually likho.</p>
        <CatalogStyleSearch onSelect={addCatalogStyle} />
      </>)}

      <div className="space-y-1.5">
        {list.map((r, i) => {
          const style = r.style_id ? styles[r.style_id] : null
          return (
          <div key={i} className="rounded-md border border-slate-200 p-1.5">
            <div className="mb-1 flex items-center justify-between">
              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold text-slate-500">#{i + 1}</span>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-bold text-slate-700">${amt(r).toFixed(2)}</span>
                <button onClick={() => del(i)} title="Remove row" className="text-rose-400 hover:text-rose-600">✕</button>
              </div>
            </div>

            {type === 'apparel' && (
              <div className="grid grid-cols-2 gap-1 md:grid-cols-3">
                <QiCell label="Category">
                  <select value={r.category || ''} onChange={(e) => patch(i, { category: e.target.value })} className={QI}>
                    <option value="">—</option>{APPAREL_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </QiCell>
                <QiCell label="Product / Description" className="col-span-2">
                  {r.style_id
                    ? <QiProduct row={r} nameKey="item_name" onDetach={() => patch(i, { style_id: '', style_code: '', product_image: '', color_id: '', size_id: '' })} />
                    : <input placeholder="e.g. 260G Crewneck Sweatshirt" value={r.item_name || ''} onChange={(e) => patch(i, { item_name: e.target.value })} className={QI} />}
                </QiCell>
                <QiCell label="Brand / Style">
                  <input list="dl-qi-brand" placeholder="Select or type…" value={r.brand_style || ''} disabled={!!r.style_id} onChange={(e) => patch(i, { brand_style: e.target.value })} className={r.style_id ? `${QI} bg-slate-50 text-slate-500` : QI} />
                </QiCell>
                <QiCell label="Color">
                  {style ? (
                    <select value={r.color_id || ''} className={QI}
                      onChange={(e) => { const c = style.colors.find((x) => String(x.id) === e.target.value); patch(i, { color_id: c?.id || '', color: c?.name || '', sku: skuOf(style, c?.id, r.size_id) }) }}>
                      <option value="">Select color</option>
                      {style.colors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  ) : (
                    <input list="dl-qi-color" placeholder="Select or type…" value={r.color || ''} onChange={(e) => patch(i, { color: e.target.value })} className={QI} />
                  )}
                </QiCell>
                <QiCell label="Size">
                  {style ? (
                    <select value={r.size_id || ''} className={QI}
                      onChange={(e) => { const s = style.sizes.find((x) => String(x.id) === e.target.value); patch(i, { size_id: s?.id || '', size: s?.name || '', sku: skuOf(style, r.color_id, s?.id) }) }}>
                      <option value="">Select size</option>
                      {style.sizes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  ) : (
                    <input list="dl-qi-size" placeholder="Select or type…" value={r.size || ''} onChange={(e) => patch(i, { size: e.target.value })} className={QI} />
                  )}
                </QiCell>
                <QiCell label="SKU">
                  {r.style_id
                    ? <div className="grid h-[30px] place-items-center overflow-hidden rounded-md bg-slate-50 px-1 text-[10px] font-semibold text-slate-600">{r.sku || (r.color_id && r.size_id ? 'No SKU' : 'Select color + size')}</div>
                    : <input placeholder="SKU" value={r.sku || ''} onChange={(e) => patch(i, { sku: e.target.value })} className={QI} />}
                </QiCell>
                <QiCell label="Print Method">
                  <select value={r.print_method || ''} onChange={(e) => patch(i, { print_method: e.target.value })} className={QI}>
                    <option value="">—</option>{OPT.print_method.map((o) => <option key={o} value={o}>{o}</option>)}
                  </select>
                </QiCell>
                <QiCell label="Print Location">
                  <select value={r.print_location || ''} onChange={(e) => patch(i, { print_location: e.target.value })} className={QI}>
                    <option value="">—</option>{PRINT_LOCATIONS.map((o) => <option key={o} value={o}>{o}</option>)}
                  </select>
                </QiCell>
                <QiCell label="Qty (pcs)">
                  <input type="number" min={0} value={r.quantity ?? ''} onChange={(e) => patch(i, { quantity: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Unit Price ($)">
                  <input type="number" min={0} step="any" value={r.unit_price ?? ''} onChange={(e) => patch(i, { unit_price: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Amount ($)">
                  <div className="grid h-[30px] place-items-center rounded-md bg-slate-50 text-[11px] font-semibold text-slate-600">${amt(r).toFixed(2)}</div>
                </QiCell>
              </div>
            )}

            {type === 'dtf' && (
              <div className="grid grid-cols-2 gap-1 md:grid-cols-3">
                <QiCell label="Artwork No" className="col-span-2 md:col-span-1">
                  <input placeholder={`AW-${String(i + 1).padStart(4, '0')}`} value={r.artwork_no || ''} onChange={(e) => patch(i, { artwork_no: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Width (in)">
                  <input type="number" min={0} step="any" placeholder="Width" value={r.width ?? ''} onChange={(e) => patch(i, { width: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Height (in)">
                  <input type="number" min={0} step="any" placeholder="Height" value={r.height ?? ''} onChange={(e) => patch(i, { height: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Qty (pcs)">
                  <input type="number" min={0} value={r.quantity ?? ''} onChange={(e) => patch(i, { quantity: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Rate ($)">
                  <input type="number" min={0} step="any" value={r.unit_price ?? ''} onChange={(e) => patch(i, { unit_price: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Amount ($)">
                  <div className="grid h-[30px] place-items-center rounded-md bg-slate-50 text-[11px] font-semibold text-slate-600">${amt(r).toFixed(2)}</div>
                </QiCell>
              </div>
            )}

            {type === 'gangsheet' && (
              <div className="grid grid-cols-2 gap-1 md:grid-cols-3">
                <QiCell label="Gangsheet Size" className="col-span-2 md:col-span-1">
                  {GANGSHEET_SIZES.includes(r.sheet_size) || !r.sheet_size ? (
                    <select value={r.sheet_size || ''} onChange={(e) => patch(i, { sheet_size: e.target.value === '__custom__' ? '' : e.target.value })} className={QI}>
                      <option value="">—</option>{GANGSHEET_SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
                      <option value="__custom__">Custom…</option>
                    </select>
                  ) : (
                    <div className="flex items-center gap-1">
                      <input placeholder='e.g. 36" x 60"' value={r.sheet_size} onChange={(e) => patch(i, { sheet_size: e.target.value })} className={QI} />
                      <button onClick={() => patch(i, { sheet_size: GANGSHEET_SIZES[0] })} title="Back to list" className="shrink-0 text-slate-400 hover:text-slate-600">✕</button>
                    </div>
                  )}
                </QiCell>
                <QiCell label="No. of Artworks">
                  <input type="number" min={0} value={r.artwork_count ?? ''} onChange={(e) => patch(i, { artwork_count: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Qty Sheets">
                  <input type="number" min={0} value={r.quantity ?? ''} onChange={(e) => patch(i, { quantity: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Unit Price ($)">
                  <input type="number" min={0} step="any" value={r.unit_price ?? ''} onChange={(e) => patch(i, { unit_price: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Amount ($)">
                  <div className="grid h-[30px] place-items-center rounded-md bg-slate-50 text-[11px] font-semibold text-slate-600">${amt(r).toFixed(2)}</div>
                </QiCell>
              </div>
            )}
          </div>
          )
        })}
        {!list.length && <div className="rounded-md border border-dashed border-slate-200 py-3 text-center text-[11px] text-slate-400">No {active.label} rows yet — click "+ Add {type === 'apparel' ? 'Item' : type === 'dtf' ? 'Transfer' : 'Gangsheet'} Row" below.</div>}
      </div>

      {/* Live summary — Decoinks ke section footer jaisa */}
      {list.length > 0 && (
        <div className="mt-1.5 flex items-center justify-between rounded-md bg-slate-50 px-2 py-1.5 text-[10px]">
          <span className="font-bold uppercase tracking-wide text-slate-500">{active.label} Summary</span>
          <span className="flex items-center gap-3">
            <span className="text-slate-500">{type === 'gangsheet' ? 'Sheets' : 'Total Qty'} <b className="text-slate-700">{totalQty}</b></span>
            <span className="text-slate-500">{type === 'apparel' ? 'Rows' : 'Artworks'} <b className="text-slate-700">{artworks}</b></span>
            <span className="text-slate-500">Section Total <b className="text-emerald-700">${totalAmt.toFixed(2)}</b></span>
          </span>
        </div>
      )}

      <QiDataLists />
      <button onClick={add} className="mt-1.5 w-full rounded-md border border-dashed border-slate-300 py-1 text-[11px] font-semibold text-brand-600 hover:bg-slate-50">
        + Add {type === 'apparel' ? 'Item' : type === 'dtf' ? 'Transfer' : 'Gangsheet'} Row
      </button>
    </div>
  )
}

// ── Invoice / Sales Order items — Decoinks "New Invoice" parity ──────────────
// Order Type (Apparel / DTF Gangsheet / DTF Transfers) chuno — phir usi type ki rows.
// EK hi component dono sections chalata hai (nameKey se): Invoice -> description,
// Sales Order -> product (app.order_lines wahi column padhta hai). Har row par order_type +
// type-specific keys, aur qty/unit_price/amount hamesha bhare rehte hain (purana shape safe).
// Apparel rows par line-level Discount sirf Invoice me (Decoinks jaisa) — tax invoice-level.
const INVOICE_TYPES = [
  { key: 'apparel', icon: '👕', label: 'Custom Printed Apparel', on: 'border-sky-400 bg-sky-50 text-sky-800' },
  { key: 'gangsheet', icon: '📐', label: 'DTF Gangsheet', on: 'border-violet-400 bg-violet-50 text-violet-800' },
  { key: 'dtf', icon: '🖨️', label: 'DTF Transfers', on: 'border-orange-400 bg-orange-50 text-orange-800' },
]
const blankInvoiceLine = (type, nameKey = 'description') =>
  type === 'dtf' ? { order_type: 'dtf', artwork_name: '', artwork_no: '', width: '', height: '', [nameKey]: '', qty: 1, unit_price: 0, amount: 0 }
  : type === 'gangsheet' ? { order_type: 'gangsheet', sheet_size: GANGSHEET_SIZES[0], artwork_count: 1, [nameKey]: '', qty: 1, unit_price: 0, amount: 0 }
  : { order_type: 'apparel', category: 'T-Shirt', [nameKey]: '', brand_style: '', color: '', size: '', sku: '', qty: 1, unit_price: 0, discount: 0, amount: 0 }

const sizeLabel = (w, h) => (w && h ? `${w}" x ${h}"` : '—')
// Gangsheet/DTF rows me alag naam field nahi — invoice PDF ke liye description khud banate hain.
const autoLineDesc = (r) =>
  r.order_type === 'dtf'
    ? [r.artwork_name || 'DTF Transfer', r.artwork_no, (r.width && r.height) ? sizeLabel(r.width, r.height) : ''].filter(Boolean).join(' · ')
    : ['Gangsheet', r.sheet_size, Number(r.artwork_count) ? `${r.artwork_count} artwork${Number(r.artwork_count) > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ')

function InvoiceLines({ items, filled, state, onChange, onValidate, auditInfo, title = 'Invoice Items', nameKey = 'description', showDiscount = true }) {
  const list = Array.isArray(items) ? items : []
  const detected = list.find((r) => r.order_type)?.order_type || null
  const [pick, setPick] = useState('apparel')
  useEffect(() => { if (detected && detected !== pick) setPick(detected) }, [detected])  // eslint-disable-line react-hooks/exhaustive-deps
  const type = detected || pick
  const typeLocked = list.length > 0   // ek invoice/order = ek order type (PDF layout usi hisaab se banta hai)

  const amt = (r) => Math.max((Number(r.qty) || 0) * (Number(r.unit_price) || 0) - (showDiscount ? (Number(r.discount) || 0) : 0), 0)
  const patch = (i, p) => onChange(list.map((r, j) => {
    if (j !== i) return r
    const next = { ...r, ...p, order_type: r.order_type || type }
    if (next.order_type !== 'apparel') next[nameKey] = autoLineDesc(next)
    next.amount = +(amt(next).toFixed(2))
    return next
  }))
  const add = () => onChange([...list, blankInvoiceLine(type, nameKey)])
  const addCatalogStyle = (style) => onChange([...list, { ...blankInvoiceLine('apparel', nameKey), ...catalogRowFields(style, nameKey) }])
  const del = (i) => onChange(list.filter((_, j) => j !== i))
  const styles = useStyleDetails(list.map((r) => r.style_id))
  const totalQty = list.reduce((n, r) => n + (Number(r.qty) || 0), 0)
  const artworks = type === 'gangsheet' ? list.reduce((n, r) => n + (Number(r.artwork_count) || 0), 0) : list.length
  const total = list.reduce((n, r) => n + amt(r), 0)
  const active = INVOICE_TYPES.find((t) => t.key === type) || INVOICE_TYPES[0]

  return (
    <div className="rounded-lg border border-slate-200 p-2.5">
      <div className="mb-1.5 flex items-center justify-between">
        <h4 className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-700">{title}{filled && <span className="rounded bg-violet-50 px-1 text-[8px] font-bold text-violet-600">AI</span>}</h4>
        <span className="flex items-center gap-1.5">{auditInfo?.at && <AuditTag info={auditInfo} />}<Validate state={state} val={list} filled={filled} onClick={onValidate} /></span>
      </div>

      {/* Order Type pills — Decoinks New Invoice jaisa */}
      <div className="mb-2 flex items-center gap-1.5 max-lg:flex-wrap">
        <span className="shrink-0 text-[10px] font-bold uppercase tracking-wide text-slate-400">Order Type</span>
        <div className="flex min-w-0 flex-1 gap-1 max-lg:flex-wrap">
          {INVOICE_TYPES.map((t) => {
            const on = t.key === type
            return (
              <button key={t.key} type="button" disabled={typeLocked && !on} onClick={() => setPick(t.key)}
                title={typeLocked && !on ? 'Remove the existing rows first to change the order type' : t.label}
                className={`min-w-0 flex-1 truncate rounded-full border px-2 py-1 text-[10px] font-bold transition ${on ? t.on : 'border-slate-200 bg-white text-slate-500 hover:border-slate-300'} ${typeLocked && !on ? 'cursor-not-allowed opacity-50' : ''}`}>
                {t.icon} {t.label}
              </button>
            )
          })}
        </div>
      </div>
      {typeLocked && <p className="mb-1.5 text-[9px] text-slate-400">Remove all rows to switch the order type.</p>}

      {type === 'apparel' && (<>
        <p className="mb-1 text-[9px] text-slate-400">Select a BlankTex Product Master style — colors, sizes and SKU fill automatically. Ya neeche row add karke manually likho.</p>
        <CatalogStyleSearch onSelect={addCatalogStyle} />
      </>)}

      <div className="space-y-1.5">
        {list.map((r, i) => {
          const style = r.style_id ? styles[r.style_id] : null
          return (
          <div key={i} className="rounded-md border border-slate-200 p-1.5">
            <div className="mb-1 flex items-center justify-between">
              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold text-slate-500">#{i + 1}</span>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-bold text-slate-700">${amt(r).toFixed(2)}</span>
                <button onClick={() => del(i)} title="Remove row" className="text-rose-400 hover:text-rose-600">✕</button>
              </div>
            </div>

            {type === 'apparel' && (
              <div className="grid grid-cols-2 gap-1 md:grid-cols-3">
                <QiCell label="Category">
                  <select value={r.category || ''} onChange={(e) => patch(i, { category: e.target.value })} className={QI}>
                    <option value="">—</option>{APPAREL_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </QiCell>
                <QiCell label="Product / Description" className="col-span-2">
                  {r.style_id
                    ? <QiProduct row={r} nameKey={nameKey} onDetach={() => patch(i, { style_id: '', style_code: '', product_image: '', color_id: '', size_id: '' })} />
                    : <input placeholder="e.g. 260G Crewneck Sweatshirt" value={r[nameKey] || ''} onChange={(e) => patch(i, { [nameKey]: e.target.value })} className={QI} />}
                </QiCell>
                <QiCell label="Brand / Style">
                  <input list="dl-qi-brand" placeholder="Select or type…" value={r.brand_style || ''} disabled={!!r.style_id} onChange={(e) => patch(i, { brand_style: e.target.value })} className={r.style_id ? `${QI} bg-slate-50 text-slate-500` : QI} />
                </QiCell>
                <QiCell label="Color">
                  {style ? (
                    <select value={r.color_id || ''} className={QI}
                      onChange={(e) => { const c = style.colors.find((x) => String(x.id) === e.target.value); patch(i, { color_id: c?.id || '', color: c?.name || '', sku: skuOf(style, c?.id, r.size_id) }) }}>
                      <option value="">Select color</option>
                      {style.colors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  ) : (
                    <input list="dl-qi-color" placeholder="Select or type…" value={r.color || ''} onChange={(e) => patch(i, { color: e.target.value })} className={QI} />
                  )}
                </QiCell>
                <QiCell label="Size">
                  {style ? (
                    <select value={r.size_id || ''} className={QI}
                      onChange={(e) => { const s = style.sizes.find((x) => String(x.id) === e.target.value); patch(i, { size_id: s?.id || '', size: s?.name || '', sku: skuOf(style, r.color_id, s?.id) }) }}>
                      <option value="">Select size</option>
                      {style.sizes.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  ) : (
                    <input list="dl-qi-size" placeholder="Select or type…" value={r.size || ''} onChange={(e) => patch(i, { size: e.target.value })} className={QI} />
                  )}
                </QiCell>
                <QiCell label="SKU">
                  {r.style_id
                    ? <div className="grid h-[30px] place-items-center overflow-hidden rounded-md bg-slate-50 px-1 text-[10px] font-semibold text-slate-600">{r.sku || (r.color_id && r.size_id ? 'No SKU' : 'Select color + size')}</div>
                    : <input placeholder="SKU" value={r.sku || ''} onChange={(e) => patch(i, { sku: e.target.value })} className={QI} />}
                </QiCell>
                <QiCell label="Qty (pcs)">
                  <input type="number" min={0} value={r.qty ?? ''} onChange={(e) => patch(i, { qty: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Unit Price ($)">
                  <input type="number" min={0} step="any" value={r.unit_price ?? ''} onChange={(e) => patch(i, { unit_price: e.target.value })} className={QI} />
                </QiCell>
                {showDiscount && (
                  <QiCell label="Line Discount ($)">
                    <input type="number" min={0} step="any" value={r.discount ?? ''} onChange={(e) => patch(i, { discount: e.target.value })} className={QI} />
                  </QiCell>
                )}
                <QiCell label="Amount ($)">
                  <div className="grid h-[30px] place-items-center rounded-md bg-slate-50 text-[11px] font-semibold text-slate-600">${amt(r).toFixed(2)}</div>
                </QiCell>
              </div>
            )}

            {type === 'gangsheet' && (
              <div className="grid grid-cols-2 gap-1 md:grid-cols-3">
                <QiCell label="Gangsheet Size" className="col-span-2 md:col-span-1">
                  {GANGSHEET_SIZES.includes(r.sheet_size) || !r.sheet_size ? (
                    <select value={r.sheet_size || ''} onChange={(e) => patch(i, { sheet_size: e.target.value === '__custom__' ? '' : e.target.value })} className={QI}>
                      <option value="">—</option>{GANGSHEET_SIZES.map((s) => <option key={s} value={s}>{s}</option>)}
                      <option value="__custom__">Custom…</option>
                    </select>
                  ) : (
                    <div className="flex items-center gap-1">
                      <input placeholder='e.g. 36" x 60"' value={r.sheet_size} onChange={(e) => patch(i, { sheet_size: e.target.value })} className={QI} />
                      <button onClick={() => patch(i, { sheet_size: GANGSHEET_SIZES[0] })} title="Back to list" className="shrink-0 text-slate-400 hover:text-slate-600">✕</button>
                    </div>
                  )}
                </QiCell>
                <QiCell label="No. Artworks">
                  <input type="number" min={0} value={r.artwork_count ?? ''} onChange={(e) => patch(i, { artwork_count: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Qty Sheets">
                  <input type="number" min={0} value={r.qty ?? ''} onChange={(e) => patch(i, { qty: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Price / Sheet ($)">
                  <input type="number" min={0} step="any" value={r.unit_price ?? ''} onChange={(e) => patch(i, { unit_price: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Amount ($)">
                  <div className="grid h-[30px] place-items-center rounded-md bg-slate-50 text-[11px] font-semibold text-slate-600">${amt(r).toFixed(2)}</div>
                </QiCell>
              </div>
            )}

            {type === 'dtf' && (
              <div className="grid grid-cols-2 gap-1 md:grid-cols-3">
                <QiCell label="Artwork Name" className="col-span-2 md:col-span-1">
                  <input placeholder="Artwork name" value={r.artwork_name || ''} onChange={(e) => patch(i, { artwork_name: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Artwork No">
                  <input placeholder={`AW-TF-${String(i + 1).padStart(3, '0')}`} value={r.artwork_no || ''} onChange={(e) => patch(i, { artwork_no: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Width (in)">
                  <input type="number" min={0} step="any" placeholder="W" value={r.width ?? ''} onChange={(e) => patch(i, { width: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Height (in)">
                  <input type="number" min={0} step="any" placeholder="H" value={r.height ?? ''} onChange={(e) => patch(i, { height: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Size">
                  <div className="grid h-[30px] place-items-center rounded-md bg-slate-50 text-[11px] font-semibold text-slate-600">{sizeLabel(r.width, r.height)}</div>
                </QiCell>
                <QiCell label="Qty (pcs)">
                  <input type="number" min={0} value={r.qty ?? ''} onChange={(e) => patch(i, { qty: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Unit Price ($)">
                  <input type="number" min={0} step="any" value={r.unit_price ?? ''} onChange={(e) => patch(i, { unit_price: e.target.value })} className={QI} />
                </QiCell>
                <QiCell label="Amount ($)">
                  <div className="grid h-[30px] place-items-center rounded-md bg-slate-50 text-[11px] font-semibold text-slate-600">${amt(r).toFixed(2)}</div>
                </QiCell>
              </div>
            )}
          </div>
          )
        })}
        {!list.length && <div className="rounded-md border border-dashed border-slate-200 py-3 text-center text-[11px] text-slate-400">No {active.label} rows yet — click "+ Add Item" below.</div>}
      </div>

      {/* Live summary — Decoinks ke section footer jaisa */}
      {list.length > 0 && (
        <div className="mt-1.5 flex items-center justify-between rounded-md bg-slate-50 px-2 py-1.5 text-[10px]">
          <span className="font-bold uppercase tracking-wide text-slate-500">{active.label} Summary</span>
          <span className="flex items-center gap-3">
            <span className="text-slate-500">{type === 'gangsheet' ? 'Sheets' : 'Total Qty'} <b className="text-slate-700">{totalQty}</b></span>
            <span className="text-slate-500">{type === 'apparel' ? 'Rows' : 'Artworks'} <b className="text-slate-700">{artworks}</b></span>
            <span className="text-slate-500">Items Total <b className="text-emerald-700">${total.toFixed(2)}</b></span>
          </span>
        </div>
      )}

      <QiDataLists />
      <button onClick={add} className="mt-1.5 w-full rounded-md border border-dashed border-slate-300 py-1 text-[11px] font-semibold text-brand-600 hover:bg-slate-50">+ Add Item</button>
    </div>
  )
}

function QualCard({ q, temp }) {
  if (!q) return null
  return (
    <div className="rounded-lg border border-slate-200 p-2.5">
      <div className="mb-1 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h4 className="text-[11px] font-bold text-slate-700">Qualification Score</h4>
          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${q.score >= 70 ? 'text-emerald-600' : q.score >= 40 ? 'text-amber-600' : 'text-rose-600'}`}>{q.band}</span>
        </div>
        <div className="text-sm font-extrabold text-slate-800">{q.score}<span className="text-[10px] font-medium text-slate-400">/100</span></div>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100"><div className={`h-2 rounded-full ${SCORE_COLOR(q.score)}`} style={{ width: `${q.score}%` }} /></div>
      {temp && (
        <div className="mt-1.5 flex items-center gap-1.5 text-[10px]">
          <span className="text-slate-500">Temperature (auto):</span>
          <span className={`rounded-full px-2 py-0.5 font-bold ring-1 ${TEMP_CHIP[temp] || ''}`}>{temp}</span>
        </div>
      )}
      <ul className="mt-1.5 grid grid-cols-1 gap-0.5 sm:grid-cols-2">
        {q.breakdown.map((c) => (
          <li key={c.key} className={`flex items-center gap-1 text-[10px] ${c.got ? 'text-slate-700' : 'text-slate-400'}`}>
            <span>{c.got ? '✓' : '☐'}</span><span className="flex-1 truncate">{c.label}</span><span className="text-slate-400">+{c.points}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

// AI-enriched read-only insights — panel ke baaki fields ki tarah (label + value box).
function AIInsights({ ai, grid }) {
  if (!ai) return null
  const cap = (s) => String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1)
  const fields = [
    ['Purchase Intent', ai.intent_score != null ? `${ai.intent_score}/100` : ''],
    ['Buy Probability', ai.purchase_probability != null ? `${Math.round(Number(ai.purchase_probability))}%` : ''],
    ['Temperature', ai.temperature ? cap(ai.temperature) : ''],
    ['Business Potential', ai.business_potential || ''],
    ['Customer Type', ai.customer_type ? ai.customer_type.replace(/_/g, ' ') : ''],
    ['Primary Product', ai.primary_product || ''],
    ['Est. Value', (ai.estimated_value != null && Number(ai.estimated_value) > 0) ? `$${Number(ai.estimated_value).toLocaleString()}` : ''],
    ['Reseller Likelihood', ai.reseller_likelihood != null ? `${ai.reseller_likelihood}%` : ''],
    ['Industry', ai.industry || ''],
  ].filter(([, v]) => v)
  if (!fields.length && !ai.ai_observations && !ai.lead_summary) return null
  const box = 'rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 text-slate-800'
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wide text-violet-500">✨ AI Insights <span className="rounded bg-violet-100 px-1 text-[9px] normal-case text-violet-600">auto · read-only</span></div>
      <div className={grid}>
        {fields.map(([label, value]) => (
          <div key={label}>
            <label className="mb-0.5 block text-[11px] font-medium text-slate-500">{label}</label>
            <div className={`${box} text-[13px] font-semibold capitalize`}>{value}</div>
          </div>
        ))}
      </div>
      {ai.lead_summary && (
        <div>
          <label className="mb-0.5 block text-[11px] font-medium text-slate-500">AI Summary</label>
          <div className={`${box} text-[12px] leading-relaxed`}>{ai.lead_summary}</div>
        </div>
      )}
      {ai.ai_observations && (
        <div>
          <label className="mb-0.5 block text-[11px] font-medium text-slate-500">AI Observations</label>
          <div className={`${box} text-[12px] leading-relaxed`}>{ai.ai_observations}</div>
        </div>
      )}
    </div>
  )
}

// ── Document generate bar (Quotation / Invoice / Sales Order) ────────────────
// Number Decoinks ke SAME shared counter se aata hai (QT-YYYY-NNNN, ORD-YYYY-NNNN,
// CUSTOMERNAME-NNNN), isliye Decoinks ke numbers se kabhi takrayega nahi. Record hamare
// apne panel-store me hi save hota hai — Decoinks ki tables ko koi write nahi.
function DocBar({ label, number, busy, msg, onGenerate, onPreview }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2">
      <div className="flex items-center justify-between gap-2 max-lg:flex-wrap">
        <div className="min-w-0 max-lg:w-full">
          <div className="text-[9px] font-bold uppercase tracking-wide text-slate-400">{label} No</div>
          <div className="truncate text-[12px] font-extrabold text-slate-800">
            {number || <span className="font-semibold text-slate-400">Not generated yet</span>}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 max-lg:w-full">
          {onPreview && (
            <button onClick={onPreview} title="Preview the document and print / save as PDF"
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50 max-lg:flex-1">
              👁 Preview
            </button>
          )}
          <button onClick={onGenerate} disabled={busy}
            className="rounded-md bg-brand-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-brand-700 disabled:opacity-60 max-lg:flex-1">
            {busy ? 'Generating…' : number ? 'Refresh totals' : `⚡ Generate ${label}`}
          </button>
        </div>
      </div>
      {msg && <div className="mt-1 text-[10px] font-semibold text-emerald-700">{msg}</div>}
      {!number && <div className="mt-1 text-[9px] text-slate-400">Items add karke Generate dabao — number, dates aur totals apne aap bhar jayenge (Decoinks jaisi numbering). Preview bina generate kiye bhi dekh sakte hain.</div>}
    </div>
  )
}

// Preview modal — document ek iframe me render hota hai (popup blocker se bacha rehta hai);
// "Print / Save PDF" browser ke print dialog se A4 PDF bana deta hai.
function DocPreview({ html, title, onClose }) {
  const frame = useRef(null)
  const print = () => { const w = frame.current?.contentWindow; if (w) { w.focus(); w.print() } }
  useEffect(() => {
    const esc = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [onClose])
  return (
    <div className="fixed inset-0 z-[60] bg-slate-900/60 p-3" onClick={onClose}>
      <div className="mx-auto flex h-full w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-white shadow-pop" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-2">
          <h3 className="truncate text-[12px] font-bold text-slate-800">{title}</h3>
          <div className="flex shrink-0 items-center gap-1.5">
            <button onClick={print} className="rounded-md bg-brand-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-brand-700">🖨 Print / Save PDF</button>
            <button onClick={onClose} className="rounded-md border border-slate-200 px-3 py-1.5 text-[11px] font-bold text-slate-600 hover:bg-slate-50">Close</button>
          </div>
        </div>
        <iframe ref={frame} title={title} srcDoc={html} className="w-full flex-1 bg-slate-100" />
      </div>
    </div>
  )
}

// ── Artwork side-panel — a customer's FINAL artworks from NextCloud. Drag one
// onto the Sales Order to add a DTF line (or click it). Thumbnails come from the
// backend (NextCloud file → sharp JPEG); finals are the *-FNLA / *-FINAL files.
export const ART_DRAG_MIME = 'application/x-decoinks-artwork'
// One thumbnail tile. The THUMB file may still be generating on the server (a big
// final takes a while), so a 404 isn't final — show a spinner and retry with backoff
// until the saved THUMB appears; give up quietly after ~2 min.
function Thumb({ url, alt, className = '' }) {
  const [tries, setTries] = useState(0)
  const [ok, setOk] = useState(false)
  const [gaveUp, setGaveUp] = useState(false)
  const src = `${url}${tries ? `&r=${tries}` : ''}`
  const onError = () => {
    if (tries >= 15) { setGaveUp(true); return }
    const delay = Math.min(2500 + tries * 1500, 10000)
    setTimeout(() => setTries((t) => t + 1), delay)
  }
  return (
    <div className={`relative overflow-hidden rounded bg-slate-100 ring-1 ring-slate-200 ${className}`}>
      {!ok && !gaveUp && <div className="absolute inset-0 grid place-items-center"><span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-fuchsia-500" /></div>}
      {gaveUp && !ok && <div className="absolute inset-0 grid place-items-center text-[8px] text-slate-400">…</div>}
      <img src={src} alt={alt} loading="lazy" draggable={false} onLoad={() => setOk(true)} onError={onError}
        className={`absolute inset-0 h-full w-full object-contain transition-opacity ${ok ? 'opacity-100' : 'opacity-0'}`} />
    </div>
  )
}

const fmtBytes = (n) => !n ? '—' : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`

// One artwork row: its thumbnail, the THUMB file name, the source file it came from,
// and the original's pixel size / weight. Drag the row onto the Sales Order — or click it.
// Design Studio ki har cheez ka apna marhala hai. Rang isliye ke panel me ab
// artwork, mockup aur gang sheet saath baithte hain — bina nishaan ke sab ek
// jaise dikhte.
const STAGE_TAG = {
  SRC:  ['SRC',  'bg-sky-500'],
  REF:  ['REF',  'bg-sky-400'],
  WRK:  ['WRK',  'bg-amber-500'],
  MU:   ['MOCKUP', 'bg-teal-500'],
  GS:   ['GANGSHEET', 'bg-pink-500'],
  FNL:  ['FINAL', 'bg-violet-500'],
  FNLA: ['APPROVED', 'bg-emerald-500'],
  OUT:  ['SENT', 'bg-slate-400'],
}

function ArtRow({ a, thumbUrl, onDragStart, onPick }) {
  const label = (a.thumb_name || a.artwork_no).replace(/\.[^.]+$/, '')
  // The row IS the generated JPEG thumbnail, so it shows the thumbnail's own pixels and
  // weight. The heavy original is only named underneath (and sized in the tooltip).
  const px = a.thumb_width && a.thumb_height ? `${a.thumb_width} × ${a.thumb_height} px` : '—'
  const srcPx = a.src_width && a.src_height ? `${a.src_width} × ${a.src_height} px, ` : ''
  return (
    <div draggable onDragStart={(e) => onDragStart(e, a)} onClick={() => onPick(a)}
      title={`${a.thumb_name} — JPEG thumbnail (${px}, ${fmtBytes(a.thumb_size)})\nfrom ${a.name} (${srcPx}${fmtBytes(a.src_size)})\n\nDrag onto the Sales Order, or click to add`}
      className={`flex cursor-grab items-center gap-2.5 rounded-lg border px-2 py-1.5 transition active:cursor-grabbing ${a.final ? 'border-emerald-200 bg-emerald-50/40 hover:bg-emerald-50' : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
      <Thumb url={thumbUrl(a)} alt={label} className="h-11 w-11 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[11px] font-bold text-slate-700">{label}</span>
          {a.final
            ? <span className="shrink-0 rounded bg-emerald-500 px-1 text-[8px] font-bold leading-4 text-white">FINAL</span>
            : STAGE_TAG[a.stage] && (
                <span className={`shrink-0 rounded px-1 text-[8px] font-bold leading-4 text-white ${STAGE_TAG[a.stage][1]}`}>
                  {STAGE_TAG[a.stage][0]}
                </span>
              )}
        </div>
        <div className="truncate text-[9px] text-slate-400">from {a.name}</div>
      </div>
      <div className="shrink-0 text-right">
        <div className="text-[10px] font-semibold tabular-nums text-slate-600">{px}</div>
        <div className="text-[9px] tabular-nums text-slate-400">{a.thumb_size ? fmtBytes(a.thumb_size) : '—'}</div>
      </div>
    </div>
  )
}

// A SEPARATE floating window (portal → body), not an overlay inside Lead Details —
// so the Sales Order stays visible and you can drag an artwork straight onto it.
// Move it by its header; the spot is remembered.
const ART_POS_KEY = 'tcArtworkPanelPos'
const readArtPos = () => { try { return JSON.parse(localStorage.getItem(ART_POS_KEY) || '') || null } catch { return null } }

function ArtworkPanel({ cid, name, onClose, onPick, onDragArt }) {
  const [state, setState] = useState({ loading: true, folder: null, artworks: [], reason: '' })
  const [pos, setPos] = useState(() => readArtPos() || { x: 16, y: 96 })
  const [artFilter, setArtFilter] = useState('')
  const dragRef = useRef(null)

  useEffect(() => {
    let live = true
    setState({ loading: true, folder: null, artworks: [], reason: '' })
    api.get(`/api/lead-artworks/${encodeURIComponent(cid)}`)
      .then((r) => { if (live) setState({ loading: false, folder: r.folder, artworks: r.artworks || [], reason: r.reason || '' }) })
      .catch((e) => { if (live) setState({ loading: false, folder: null, artworks: [], reason: e?.message || 'Could not load artworks' }) })
    return () => { live = false }
  }, [cid])

  // Header drag-to-move (kept inside the viewport).
  useEffect(() => {
    const move = (e) => {
      const d = dragRef.current
      if (!d) return
      const x = Math.min(Math.max(0, e.clientX - d.dx), Math.max(0, window.innerWidth - d.w))
      const y = Math.min(Math.max(0, e.clientY - d.dy), Math.max(0, window.innerHeight - 60))
      setPos({ x, y })
    }
    const up = () => {
      if (!dragRef.current) return
      dragRef.current = null
      setPos((p) => { try { localStorage.setItem(ART_POS_KEY, JSON.stringify(p)) } catch { /* ignore */ } return p })
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
  }, [])
  const startMove = (e) => {
    if (e.target.closest('button')) return                 // close button shouldn't start a move
    dragRef.current = { dx: e.clientX - pos.x, dy: e.clientY - pos.y, w: e.currentTarget.parentElement.offsetWidth }
    e.preventDefault()
  }

  const thumbUrl = (a) => `/api/lead-artwork-thumb?folder=${encodeURIComponent(state.folder || '')}&file=${encodeURIComponent(a.name)}&t=${encodeURIComponent(getToken() || '')}`
  const payload = (a) => ({ artwork_no: a.artwork_no, name: a.name, folder: state.folder, thumbUrl: thumbUrl(a) })

  const onDragStart = (e, a) => {
    e.dataTransfer.setData(ART_DRAG_MIME, JSON.stringify(payload(a)))
    e.dataTransfer.effectAllowed = 'copy'
    setTimeout(() => onDragArt?.(), 0)   // drag shuru hone ke baad Sales Order tab par le jao (panel khula rehta hai)
  }

  // Ab panel me teen folder ki cheezein saath hain, isliye chhanne ka rasta
  // chahiye — magar chip tabhi dikhe jab us qism ki koi file waqai mojood ho.
  const counts = state.artworks.reduce((m, a) => { const k = a.stage || '?'; m[k] = (m[k] || 0) + 1; return m }, {})
  const chips = [['', 'All']].concat(
    [['WRK', 'Artwork'], ['MU', 'Mockup'], ['GS', 'Gangsheet'], ['SRC', 'Source']]
      .filter(([k]) => counts[k]))
  const shown = artFilter ? state.artworks.filter((a) => a.stage === artFilter) : state.artworks
  const finals = shown.filter((a) => a.final)
  const others = shown.filter((a) => !a.final)
  const list = (rows) => rows.map((a) => (
    <ArtRow key={a.name} a={a} thumbUrl={thumbUrl} onDragStart={onDragStart} onPick={(x) => onPick?.(payload(x))} />
  ))

  return createPortal(
    <div style={{ left: pos.x, top: pos.y, width: 460, maxHeight: '78vh' }}
      className="art-float fixed z-[70] flex flex-col overflow-hidden rounded-xl border border-slate-300 bg-white shadow-2xl">
      <div onMouseDown={startMove} className="flex cursor-move select-none items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-gradient-to-br from-fuchsia-500 to-pink-600 text-[11px] text-white">🎨</span>
          <div className="min-w-0">
            <h3 className="truncate text-[12px] font-bold leading-4">Artworks &amp; Mockups</h3>
            <div className="truncate text-[9px] text-slate-500">{name || 'Customer'}{state.folder ? ` · ${state.folder}` : ''}</div>
          </div>
        </div>
        <button onClick={onClose} className="grid h-7 w-7 shrink-0 place-items-center rounded-lg hover:bg-slate-200 max-lg:h-9 max-lg:w-9" aria-label="Close">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
        </button>
      </div>
      <div className="border-b border-slate-100 bg-fuchsia-50/60 px-3 py-1.5 text-[10px] text-fuchsia-700">
        Drag a row onto the <strong>Sales Order</strong> to add a DTF line — or click it. Move this window by its title bar.
      </div>
      {chips.length > 1 && (
        <div className="flex flex-wrap gap-1 border-b border-slate-100 px-2 py-1.5">
          {chips.map(([k, label]) => (
            <button key={k || 'all'} onClick={() => setArtFilter(k)}
              className={`rounded-full px-2 py-0.5 text-[9px] font-semibold transition ${
                artFilter === k ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>
              {label}{k ? ` ${counts[k]}` : ` ${state.artworks.length}`}
            </button>
          ))}
        </div>
      )}
      <div className="nice-scroll min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
        {state.loading && <div className="py-8 text-center text-[12px] text-slate-400">Loading artworks…</div>}
        {!state.loading && !state.artworks.length && (
          <div className="py-8 text-center text-[12px] text-slate-400">No artworks found{state.reason ? ` — ${state.reason}` : ''}.</div>
        )}
        {!state.loading && !!finals.length && list(finals)}
        {!state.loading && !!others.length && (<>
          <div className="px-1 pb-0.5 pt-2 text-[9px] font-bold uppercase tracking-wide text-slate-400">Other artworks</div>
          {list(others)}
        </>)}
      </div>
    </div>,
    document.body,
  )
}

// derived "missing / blocking" for the bottom strip
// The strip along the bottom. Product type, Quantity and Artwork used to be
// listed here and to link to the Product & Artwork tab; that tab is gone and the
// product detail lives on the quotation now, so a chip for them would point at
// nothing and could never be cleared.
function computeMissing(vals, hasQuote) {
  const items = []
  if (!hasVal(vals.shipping_address?.zip)) items.push({ label: 'Shipping ZIP', level: 'warn' })
  if (!hasVal(vals.required_delivery_date) && !hasVal(vals.event_date)) items.push({ label: 'Delivery date', level: 'warn' })
  if (!hasQuote) items.push({ label: 'Quote', level: 'block' })
  return items
}

// embedded = Extended view ki khidki ke andar: apna unwan, Close aur tab-bar nahi (bahar wala chalata hai).
const XV_DOC_TABS = new Set(['xvoverview', 'orderhistory', 'quote', 'invoice', 'order', 'payment', 'paylink', 'shipment', 'shipping'])

// onTabChange(leadTab) — sirf embedded me, aur sirf jab panel KHUD kisi andar ke button se tab badle
// (Order Summary → Create Invoice / Payment Link, "Go to customer" wagaira), taake bahar wali xv tab
// patti bhi saath chale. jumpTo se aaya badlav (bahar se manga hua) isay NAHI bulata — warna chakkar.
export default function LeadPanel({ conv, onClose, jumpTo, embedded = false, onTabChange }) {
  // Naya look on hai ya nahi — audit wali har dikhne wali tabdeeli isi ke peeche hai,
  // taake switch off karte hi panel bilkul purani shakl me wapas aa jaye.
  const v2 = useUiV2()
  const xv = useXv()   // extended view: Order Summary owner ke mockup wali document shakl me
  const [osClassic, setOsClassic] = useState(false)   // xv me purani 3-step screen kholna (Edit details)
  const [tab, setTab] = useState('pending')
  // Andar ke actions ke liye: tab badlo aur (embedded ho to) bahar batao. setTab khud jumpTo/reset ke liye.
  const onTabChangeRef = useRef(onTabChange)
  onTabChangeRef.current = onTabChange
  const goTab = (t) => {
    setTab(t)
    if (embedded && t) onTabChangeRef.current?.(t)
  }
  const [vals, setVals] = useState({})
  const [filled, setFilled] = useState({})   // AI-filled, unvalidated
  const [fs, setFs] = useState({})            // per-field: idle|saving|ok|err
  const [score, setScore] = useState(null)
  const [wide, setWide] = useState(false)
  const [showArt, setShowArt] = useState(false)   // Artwork side-panel open?
  const [artSeed, setArtSeed] = useState(null)     // { arts:[...], nonce } — click-to-add path to the Sales Order
  // Add a final artwork to the Sales Order: switch to that tab and hand the line to
  // PrintshopSalesOrderTab (which opens/appends the DTF row). The Artwork window is a
  // separate floating panel, so it stays open — add several in a row.
  const addArtworkToOrder = (art) => {
    setArtSeed((p) => ({ arts: [art], nonce: (p?.nonce || 0) + 1 }))
    goTab('order')
  }
  const [extracting, setExtracting] = useState(false)
  const [savingAll, setSavingAll] = useState(false)
  const [err, setErr] = useState('')
  const [completed, setCompleted] = useState(false)
  const [genBusy, setGenBusy] = useState('')
  // Kaunse tab chhupe hue hain — Settings se. Ek baar le kar rakh lete hain.
  const [hiddenTabs, setHiddenTabs] = useState([])
  // Composer ke upar wali patti ne kisi khaane par bheja hai to wahin kholo.
  // Chhupaya hua tab na kholo — Settings me chhupane ka matlab hi yahi hai.
  useEffect(() => {
    // Extended view ki khidki ki apni tab list hai — wahan se manga gaya tab hamesha khule. Settings ka
    // "chhupana" purani Lead Details qatar ke liye hai (25 Nov 2026: Order Summary 14 Oct se chhupa tha,
    // to khidki me Order Summary dabane par Overview hi dikhta reh jata tha).
    if (!jumpTo?.tab || (!embedded && hiddenTabs.includes(jumpTo.tab))) return
    if (jumpTo.tab === 'xvoverview' && !xv) return   // Overview sirf extended view ka pseudo-tab hai
    setTab(jumpTo.tab)
  }, [jumpTo?.seq])
  // Guchhe wali tarteeb on hai ya purani lambi qatar — Settings se.
  // Server se jawab aane tak bhi guchhe — warna panel khulte hi ek pal ke liye
  // barah tab ki qatar jhalakti hai aur phir sikurti hai.
  const [grouped, setGrouped] = useState(true)
  useEffect(() => {
    api.get('/api/lead-tabs')
      .then((d) => {
        setHiddenTabs(Array.isArray(d?.hidden) ? d.hidden : [])
        setGrouped(d?.grouped !== false)
      })
      .catch(() => setHiddenTabs([]))
  }, [])    // kaunsa document generate ho raha hai
  const [genMsg, setGenMsg] = useState('')
  const [preview, setPreview] = useState(null)  // { kind, title, html } — quote/invoice preview modal
  const [ai, setAi] = useState(null)            // AI-enriched read-only insights (Leads dashboard wale fields)
  const [audit, setAudit] = useState({})        // field -> { by, byId, at }  (kaun-kab validate)
  const [ohSummary, setOhSummary] = useState('')   // Order Summary — AI-generated latest-order summary
  const [ohPrompt, setOhPrompt] = useState('')     // optional custom instruction
  const [ohBusy, setOhBusy] = useState(false)
  const [ohEditing, setOhEditing] = useState(false)   // Order Summary — agent editing the summary
  const [ohDraft, setOhDraft] = useState('')          // editable copy while editing
  const [ohSending, setOhSending] = useState(false)   // Order Summary — sending summary to chat
  const [ohFilledQuote, setOhFilledQuote] = useState(false)   // Order Summary — auto-filled the Quote form
  const [ohCfg, setOhCfg] = useState(null)            // { prompt, default_prompt, is_custom, model, models }
  const [ohConverting, setOhConverting] = useState(false)   // Convert to Quotation chal raha hai
  const [quoteOpen, setQuoteOpen] = useState(0)   // bump = Quote tab ka form khol do
  const [ohCount, setOhCount] = useState(0)           // is chat ki summary kitni baar generate hui
  const [ohShort, setOhShort] = useState('')          // chhoti, bhejne wali summary
  const [ohShortEdit, setOhShortEdit] = useState(false)
  const [ohShortDraft, setOhShortDraft] = useState('')
  const [ohMissing, setOhMissing] = useState([])       // quote ke liye jo cheezein missing hain
  const [ohMissSel, setOhMissSel] = useState(() => new Set())   // missing me se kaunse bhejne hain
  const [ohMissEdit, setOhMissEdit] = useState({})   // agent ne sawaal ka matn badla ho to wahi
  // (2) Structured order details — summary se nikale hue fields, table me editable.
  // Quote ISI se banta hai, summary ke text se dobara nahi. Jo agent yahan theek
  // karta hai wahi quotation me jata hai.
  const [ohStruct, setOhStruct] = useState(null)
  const [ohStructBusy, setOhStructBusy] = useState(false)
  const [osTab, setOsTab] = useState('summary')   // Order Summary ke andar ka sub-tab
  // Order Summary ka approval / sent — server par conversation.os_status (24 Nov 2026).
  const [osStatus, setOsStatus] = useState(null)
  const [osStatusBusy, setOsStatusBusy] = useState(false)
  // xv Overview ke header ke liye bundle ki shanakht (bundle me ho to; warna "Not recorded").
  const [ovMeta, setOvMeta] = useState({})

  const cid = conv?.id
  const toast = useToast()
  // Printshop: what this conversation has already produced there (customer,
  // quotation) plus the values its forms open with. Loaded once here so the
  // Customer and Quote tabs agree — saving the customer on one is immediately
  // what the other auto-fills from.
  const psLead = usePrintshopLead(cid)
  // load any previously generated order-history summary for this conversation (per-browser)
  // Chat badalne par Order Summary ka POORA state badlo. Pehle sirf ohSummary reset
  // hota tha, isliye pichhle customer ki short summary aur missing list nayi chat par
  // ruki reh jaati thi — aur "Send to Chat" us galat customer ko chali jaati.
  useEffect(() => {
    let saved = '', extra = {}
    try { saved = cid ? (localStorage.getItem('oh-' + cid) || '') : '' } catch { /* ignore */ }
    try { extra = cid ? JSON.parse(localStorage.getItem('ohx-' + cid) || '{}') : {} } catch { extra = {} }
    setOhSummary(saved)
    setOhShort(extra.short || '')
    setOhMissing(Array.isArray(extra.missing) ? extra.missing : [])
    setOhMissSel(new Set()); setOhMissEdit({})
    setOhStruct(extra.struct || null); setOhStructBusy(false)
    setOsTab('summary')
    setOhShortEdit(false); setOhShortDraft('')
    setOhCount(0)
    setOhPrompt(''); setOhEditing(false); setOhFilledQuote(false)
    setArtSeed(null)          // pichhli chat ka dragged artwork nayi chat me na jaye
    setOsStatus(null)
  }, [cid])
  // Artwork Vault → "Send to Sales Order" (owner, 1 Dec 2026): the ticked artworks become the order's lines,
  // the same path as adding artworks from the Artwork panel. Taken once, only for its own chat.
  useEffect(() => {
    if (!cid) return
    let h = null
    try { h = JSON.parse(sessionStorage.getItem('crm:order-artworks') || 'null') } catch { h = null }
    if (!h || h.conversationId !== cid || !Array.isArray(h.arts) || !h.arts.length || Date.now() - (h.at || 0) > 10 * 60e3) return
    try { sessionStorage.removeItem('crm:order-artworks') } catch { /* private mode */ }
    setArtSeed((p) => ({ arts: h.arts, nonce: (p?.nonce || 0) + 1 }))
    goTab('order')
  }, [cid])  // eslint-disable-line react-hooks/exhaustive-deps
  // Order Summary ka prompt + model (settings me saved) — tab khulte hi load.
  // Printshop ke forms me agent ka un-saved kaam hota hai. Tab badalne par ye components
  // unmount ho jate the aur wo kaam ud jata tha — ab jo tab ek baar khul gaya wo mounted
  // rehta hai, bas chhup jata hai. Chat badalne par sab reset ho jate hain.
  const [seenTabs, setSeenTabs] = useState(() => new Set())
  useEffect(() => { setSeenTabs((v) => v.has(tab) ? v : new Set(v).add(tab)) }, [tab])
  useEffect(() => { setSeenTabs(new Set()) }, [cid])
  // The open tab always renders, even before the effect above has noted it: the chat-change reset below
  // runs after it and wiped the note when the panel mounted already on this tab — the Artwork Vault's
  // "Send to Sales Order" landed on a blank Sales Order (owner, 1 Dec 2026).
  const keepMounted = (id, node) => (seenTabs.has(id) || tab === id)
    ? <div key={id} style={tab === id ? undefined : { display: 'none' }}>{node}</div>
    : null

  const ohCfgCid = useRef(null)
  useEffect(() => {
    if (tab !== 'orderhistory' || !cid) return
    if (ohCfgCid.current === cid) return          // isi chat ke liye pehle hi load ho chuka
    // Nishaan sirf DONO jawab aa jane ke baad lagta hai. Pehle request se pehle lag jata tha:
    // tab jaldi chhoda to jawab "live=false" me gir jata aur status kabhi load na hota.
    let live = true
    Promise.all([
      api.get(`/api/order-summary/config?cid=${encodeURIComponent(cid)}`).catch(() => null),
      api.get(`/api/xv/order-summary-status/${encodeURIComponent(cid)}`).catch(() => undefined),
    ]).then(([r, st]) => {
      if (!live) return
      if (r) { setOhCfg(r); setOhCount(Number(r?.count) || 0) }
      if (st !== undefined) setOsStatus(st?.status || null)
      if (r && st !== undefined) ohCfgCid.current = cid
    })
    return () => { live = false }
  }, [tab, cid])   // eslint-disable-line react-hooks/exhaustive-deps

  // ohx-<cid> me jo bhi rakha hai usme SIRF diye hue keys badlo — pehle poora object
  // overwrite hota tha, isliye ek cheez likhne par baaki ud jati thi.
  const ohxSave = (patch) => {
    if (!cid) return
    try {
      const cur = JSON.parse(localStorage.getItem('ohx-' + cid) || '{}')
      localStorage.setItem('ohx-' + cid, JSON.stringify({ ...cur, ...patch }))
    } catch { /* ignore */ }
  }
  // (2) ka data — state + browser dono me. Agent ki har edit yahin se guzarti hai,
  // isliye tab badalne ya refresh par uska kaam bacha rehta hai.
  const putStruct = (next) => { setOhStruct(next); ohxSave({ struct: next }) }
  const setOsField = (k, v) => putStruct({ ...(ohStruct || {}), [k]: v })
  const OS_BLANK_ROW = { quote_type: 'apparel', item_type: 'garment', item_name: '', color: '', size: '', quantity: 1, unit_price: 0, amount: 0 }
  const osRows = () => (Array.isArray(ohStruct?.line_items) ? ohStruct.line_items : [])
  const setOsRows = (rows) => putStruct({ ...(ohStruct || {}), line_items: rows })
  // Quote hamesha qty x rate se amount nikalta hai, isliye amount kabhi apne aap
  // set nahi hota — wo dono se derive hota hai. Table wahi dikhati hai jo quote karega.
  const osAmount = (r) => (Number(r?.quantity) || 0) * (Number(r?.unit_price) || 0)
  const setOsCell = (i, k, v) => {
    const rows = osRows().map((r, n) => (n === i ? { ...r, [k]: v } : r))
    rows[i] = { ...rows[i], amount: Number(osAmount(rows[i]).toFixed(2)) }
    setOsRows(rows)
  }
  const addOsRow = () => {
    const rows = osRows()
    // Nayi row wahi shakal le jo baaki rows ki hai — quote ek hi type ka hota hai.
    const shape = rows[0] ? { ...rows[0] } : { ...OS_BLANK_ROW }
    for (const k of Object.keys(shape)) if (!['quote_type', 'item_type'].includes(k)) shape[k] = typeof shape[k] === 'number' ? 0 : ''
    setOsRows([...rows, { ...shape, quantity: 1 }])
  }
  const delOsRow = (i) => setOsRows(osRows().filter((_, n) => n !== i))

  // (1) -> (2). Summary ka text padh kar structured fields banao. Jo text abhi
  // dikh raha hai wahi jata hai, chat dobara nahi padhi jati.
  const extractStructured = async (text) => {
    const src = String(text ?? ohSummary ?? '').trim()
    if (!cid || !src) return null
    setOhStructBusy(true)
    try {
      // Owner ki Markdown summary me Missing Fields / Corrections / Order Actions order ka data nahi.
      const r = await api.post(`/api/leads/order-summary/${encodeURIComponent(cid)}/to-quote`, { summary: stripExcluded(src) })
      const q = (r?.quote && typeof r.quote === 'object') ? r.quote : null
      if (!q || !Object.keys(q).length) { toast('Nothing in the summary could be turned into order details', 'error'); return null }
      // Kabhi-kabhi AI row ka amount deta hai par unit_price nahi. Quote sirf rate
      // padhta hai, isliye wo paisa chup-chaap 0 ho jata tha — yahin se nikaal lo.
      if (Array.isArray(q.line_items)) {
        q.line_items = q.line_items.map((r) => {
          const qty = Number(r.quantity) || 0, amt = Number(r.amount) || 0
          const rate = Number(r.unit_price) || (qty && amt ? Number((amt / qty).toFixed(4)) : 0)
          return { ...r, unit_price: rate, amount: Number((qty * rate).toFixed(2)) }
        })
      }
      putStruct(q)
      return q
    } catch (e) { toast(e?.message || 'Could not read the details out of the summary', 'error'); return null }
    finally { setOhStructBusy(false) }
  }

  // (3) Convert to Quotation. Ab yeh AI ko dobara nahi bulata — jo (2) ki table me
  // dikh raha hai, agent ki edits ke saath, WAHI quote form me chala jata hai.
  const convertToQuotation = async () => {
    if (!cid || !ohStruct) return
    setOhConverting(true)
    try {
      // Do tarah ke khaane, do alag usool:
      //
      //  * Paise (shipping/rush/packaging/discount/total) — HAMESHA bheje jate hain,
      //    0 bhi. Yeh order summary ke apne numbers hain. Pehle inhe khaali hone par
      //    chhod diya jata tha, aur Printshop ka prefill CRM ke lead record ki purani
      //    value utha leta tha — summary me $20 aur quote me $25 isi wajah se hota tha.
      //  * Naam/pata/email — sirf tab jab kuch likha ho. Yeh Printshop ko customer
      //    record se pehle se pata hote hain; khaali bhejna unhe mita dega.
      const money = OS_MONEY_FIELDS.map((f) => f[0])
      const q = {}
      for (const m of money) q[m] = Number(ohStruct[m]) || 0
      for (const [k, v] of Object.entries(ohStruct)) {
        if (k === 'line_items' || money.includes(k)) continue
        if (v == null || v === '') continue
        q[k] = v
      }
      const rows = osRows().map((r) => {
        const extra = [r.print_method, r.print_location].map((x) => String(x || '').trim()).filter(Boolean)
        const name = String(r.item_name || '')
        const add = extra.filter((x) => !name.toLowerCase().includes(x.toLowerCase()))
        return add.length ? { ...r, item_name: (name ? name + ' - ' : '') + add.join(' ') } : r
      })
      if (rows.length) q.line_items = rows                      // khaali rows purane items na mitayein
      const pre = await psLead.refreshPrefill(q, 'order_summary')
      setOhFilledQuote(true); setQuoteOpen((n) => n + 1); goTab('quote')
      // Batao ki asal me kya bhara — warna pata hi nahi chalta ki kaam hua ya nahi.
      const nRows = Array.isArray(pre?.rows) ? pre.rows.length : (q.line_items?.length || 0)
      const bits = [nRows ? `${nRows} line ${nRows === 1 ? 'item' : 'items'}` : null,
        pre?.customer_notes ? 'notes' : null,
        Number(pre?.estimated_shipping) ? 'shipping' : null,
        Number(pre?.discount) ? 'discount' : null].filter(Boolean)
      toast(bits.length ? `Quote filled — ${bits.join(', ')}` : 'Quote opened, but there was nothing to fill', bits.length ? 'success' : 'error')
    } catch (e) { toast(e.message || 'Convert failed', 'error') } finally { setOhConverting(false) }
  }

  const generateOrderHistory = async () => {
    if (!cid) return
    setOhBusy(true); setOhFilledQuote(false)
    try {
      // Prompt aur model server par settings me hain — yahan sirf is run ki extra
      // instruction jati hai. Pehle panel apni copy bhejta tha, jo Settings me kiye
      // gaye badlav se chup-chaap purani ho sakti thi.
      const r = await api.post(`/api/leads/order-summary/${encodeURIComponent(cid)}`, { prompt: ohPrompt })
      const s = r?.summary || ''
      const missing = Array.isArray(r?.quote_validation?.missing_quote_fields) ? r.quote_validation.missing_quote_fields : []
      setOhSummary(s)
      setOhShort(r?.short || '')
      setOhMissing(missing)
      setOhMissSel(new Set()); setOhMissEdit({})
      setOhStruct(null)          // purani chat/purane run ki table naye summary par na tiki rahe
      if (r?.count != null) setOhCount(Number(r.count) || 0)   // har generate par +1
      if (r?.os_status) setOsStatus(r.os_status)               // revision = wapas Pending
      try { if (s) localStorage.setItem('oh-' + cid, s) } catch { /* ignore */ }
      ohxSave({ short: r?.short || '', missing, struct: null })
      // (1) ke turant baad (2): summary ko structured fields me todo, taaki table
      // bhari hui khule. Yeh fail ho to summary phir bhi rehti hai — agent
      // "Read details from summary" se dobara chala sakta hai.
      if (s) await extractStructured(s)
    } catch (e) { setErr(e.message || 'Order summary failed') } finally { setOhBusy(false) }
  }

  // The summary is the AI's draft; the agent can change it before it goes out.
  const saveOhEdit = async () => {
    const v = ohDraft.trim()
    const changed = v !== ohSummary
    setOhSummary(v); setOhEditing(false)
    try { if (cid) { v ? localStorage.setItem('oh-' + cid, v) : localStorage.removeItem('oh-' + cid) } } catch { /* ignore */ }
    // Summary badal gayi to (2) ki table ab purani baat keh rahi hai — dobara nikalo,
    // warna agent edit karta kuch aur hai aur quote me jata kuch aur.
    // Badla hua text = naya version: approval wapas Pending (server par).
    if (changed && cid) {
      api.put(`/api/xv/order-summary-status/${encodeURIComponent(cid)}`, { revised: true })
        .then((r) => setOsStatus(r?.status || null)).catch(() => {})
    }
    if (changed && v) await extractStructured(v)
  }

  // Order Summary document → customer. Text customerTextFor() banata hai (OrderSummaryDoc).
  // Ek message ki had: Messenger ~2000 harf, Instagram ~1000 — isliye 1900 / 900 par paragraphs
  // se toda jata hai. "Sent" sirf AAKHRI hisse par server (osMark) asal send ke baad lagata hai.
  // Beech me koi hissa fail ho to wahi yaad rehta hai: dobara bhejne par sirf baaki hisse jaate
  // hain (pehle wale dobara nahi), aur screen batati hai kitne pahunch gaye.
  const osIsIg = String(conv?.channel || '').toLowerCase().includes('insta') || String(cid || '').startsWith('ig:')
  const osSendLimit = osIsIg ? 900 : 1900
  const osJob = useRef(null)          // { cid, text, parts, done }
  const sendOsDoc = async (text) => {
    const body = String(text || '').trim()
    if (!cid || !body) return { ok: false, delivered: 0, total: 0 }
    let job = osJob.current
    if (!job || job.cid !== cid || job.text !== body) job = osJob.current = { cid, text: body, parts: splitForSend(body, osSendLimit), done: 0 }
    const total = job.parts.length
    setOhSending(true)
    try {
      for (let i = job.done; i < total; i++) {
        const last = i === total - 1
        const r = await api.post('/api/meta/send', { conversationId: cid, text: job.parts[i], clientTs: Date.now() + i, clientId: `ordsum-${Date.now()}-${i}`, ...(last ? { osMark: true } : {}) })
        job.done = i + 1
        if (last && r?.os_status) setOsStatus(r.os_status)
      }
      osJob.current = null
      toast(total > 1 ? `Order summary sent to the customer (${total} messages)` : 'Order summary sent to the customer', 'success')
      return { ok: true, delivered: total, total }
    } catch (e) {
      const d = job.done
      toast(d ? `Parts 1–${d} of ${total} delivered, then: ${e?.message || 'send failed'}` : (e?.message || 'Could not send the summary'), 'error')
      return { ok: false, delivered: d, total }
    } finally { setOhSending(false) }
  }
  const setOsApproval = async (on) => {
    if (!cid) return
    setOsStatusBusy(true)
    try {
      const r = await api.put(`/api/xv/order-summary-status/${encodeURIComponent(cid)}`, { approval: on ? 'approved' : 'pending' })
      setOsStatus(r?.status || null)
      toast(on ? 'Marked as approved' : 'Approval undone — back to Pending', 'success')
    } catch (e) { toast(e?.message || 'Could not update the approval', 'error') }
    finally { setOsStatusBusy(false) }
  }
  // Send the order summary into the customer's conversation as a message.
  // Har chuna hua sawaal apne ALAG message me jata hai, ek numbered list me nahi.
  // Customer ek sawaal ka jawab de kar agle par aa sake — ek lambi list par log
  // aksar sirf pehle ya aakhri point ka jawab dete hain. Upar wali "please send
  // this" line bhi hat gayi: sawaal khud hi apni baat keh dete hain.
  // Sawaal ka matn: agent ne badla ho to wahi, warna AI ka likha hua.
  const missingText = (m, i) =>
    (ohMissEdit[i] ?? String(m?.customer_question || m?.reason || m?.field || ''))
  const missingPicks = () => ohMissing
    .map((m, i) => ({ i, text: missingText(m, i).trim() }))
    .filter(({ i, text }) => ohMissSel.has(i) && text)
  const sendMissingToChat = async () => {
    const picks = missingPicks()
    if (!cid || !picks.length) return
    setOhSending(true)
    let sent = 0
    try {
      for (const { text } of picks) {
        await api.post('/api/meta/send', {
          conversationId: cid, text,
          clientTs: Date.now(), clientId: `ordmiss-${Date.now()}-${sent}`,
        })
        sent++
      }
      toast(`${sent} ${sent === 1 ? 'question' : 'questions'} sent`, 'success')
      setOhMissSel(new Set())
    } catch (e) {
      toast(sent ? `${sent} sent, then: ${e?.message || 'send failed'}` : (e?.message || 'Could not send'), 'error')
    } finally { setOhSending(false) }
  }

  // Chhoti summary hi customer ko jaati hai (agent ne edit ki ho to wahi).
  const sendShortToChat = async () => {
    const text = (ohShort || '').trim()
    if (!cid || !text) return
    setOhSending(true)
    try {
      await api.post('/api/meta/send', { conversationId: cid, text, clientTs: Date.now(), clientId: `ordsum-${Date.now()}` })
      toast('Sent to the chat', 'success')
    } catch (e) { toast(e?.message || 'Could not send', 'error') }
    finally { setOhSending(false) }
  }

  // Purani 3-step screen ka "Send to Chat" — ab wahi text aur wahi raasta jo naye document ka
  // (customerTextFor + sendOsDoc: tukde, resume, osMark → Sent). Pehle kachchi AI summary jati thi.
  // OS number = chat ke LD- number wale wahi aakhri 6 hindse.
  const osNum = /\d/.test(String(cid || '')) ? 'OS-' + String(cid).replace(/\D/g, '').slice(-6) : ''
  const osCustomerText = () => customerTextFor({ struct: ohStruct, summary: ohSummary, closing: ohCfg?.closing || '',
    osNumber: osNum, customerName: conv?.name || '' })
  const sendOhToChat = async () => {
    if (!cid || !ohSummary.trim()) return
    const text = osCustomerText()
    const resume = osJob.current && osJob.current.cid === cid && osJob.current.text === text.trim() && osJob.current.done > 0
    const q = resume ? `Send the remaining parts (${osJob.current.done + 1}–${osJob.current.parts.length}) of the order summary?`
      : `Send this order summary to ${conv?.name || 'the customer'}?\n\n${text}`
    if (!window.confirm(q)) return
    await sendOsDoc(text)
  }

  // gpt-4o extract 10-40s lamba hota hai; is dauran network blip / backend-restart se browser
  // "Failed to fetch" de sakta hai. Aise transient fail par apne aap 2 baar retry (thoda ruk ke).
  const runExtract = (attempt = 0) => {
    if (!cid) return
    setExtracting(true); if (attempt === 0) setErr('')
    api.get(`/api/leads/extract/${encodeURIComponent(cid)}`)
      .then((r) => {
        if (r?.fields) {
          const ai = flatten(r.fields)
          setVals((cur) => {
            const next = { ...cur }; const f = {}; const changed = {}
            for (const [k, v] of Object.entries(ai)) {
              if (!hasVal(cur[k]) && hasVal(v)) {
                // khaali field ko AI ne bhara -> pending (validate karo)
                next[k] = v; f[k] = true
              } else if (
                hasVal(cur[k]) && hasVal(v) &&
                typeof v !== 'object' && typeof cur[k] !== 'object' &&
                String(cur[k]).trim() !== String(v).trim()
              ) {
                // AI ek alag value suggest kar raha hai (jaise stage badal gaya) -> pending review
                next[k] = v; f[k] = true; changed[k] = 'idle'
              }
            }
            setFilled((p) => ({ ...p, ...f }))
            // pehle se "Saved" fields jinki value AI ne badli -> unhe wapas pending (idle) karo
            if (Object.keys(changed).length) setFs((s) => ({ ...s, ...changed }))
            return next
          })
          // The Customer and Quote tabs are Printshop's forms now, so there is no
          // grid of CRM boxes for these to appear in. Hand them to Printshop's
          // prefill and the forms re-open filled with what the AI just read.
          psLead.refreshPrefill({ ...vals, ...ai }).catch(() => {})   // best-effort
        }
        setExtracting(false)
      })
      .catch((e) => {
        const msg = e?.message || 'AI extract failed'
        if (/failed to fetch|network|load failed|aborted|fetch/i.test(msg) && attempt < 2) {
          setErr(`Network issue — retrying (${attempt + 1}/2)…`)
          setTimeout(() => runExtract(attempt + 1), 2000)   // transient -> retry
        } else {
          setErr(msg); setExtracting(false)
        }
      })
  }

  useEffect(() => {
    if (!cid) return
    let cancelled = false
    setVals({}); setFilled({}); setFs({}); setErr(''); setCompleted(false); setScore(null); setTab(embedded && jumpTo?.tab ? jumpTo.tab : 'pending'); setAi(null); setAudit({}); setOvMeta({})   // extended view: wahi tab jo khidki ne manga (Overview), 'pending' nahi
    api.get(`/api/leads/panel/${encodeURIComponent(cid)}`)
      .then((b) => {
        if (cancelled) return
        const flat = flatten(b)
        setVals(flat); setAi(b?.ai || null); setAudit(b?.field_audit || {})
        setOvMeta({ customerName: b?.customerName || '', leadId: b?.lead_id ?? b?.lead?.lead_id ?? '', customerId: b?.customer_id ?? b?.customer?.customer_id ?? '' })   // xv Overview header
        // DB me jo fields pehle se saved hain unhe turant "✓ Saved" (green) dikhao — taaki agent
        // ko pata rahe kya ho chuka; wo baaki/naye fields incrementally validate karta rahe.
        const savedFs = {}
        for (const [k, v] of Object.entries(flat)) if (hasVal(v)) savedFs[k] = 'ok'
        setFs(savedFs)
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) runExtract() })
    api.get(`/api/leads/score/${encodeURIComponent(cid)}`)
      .then((s) => { if (!cancelled && s?.qualification) setScore(s.qualification) })
      .catch(() => {})
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cid])

  const setVal = (k, v) => { setCompleted(false); setVals((c) => ({ ...c, [k]: v })); setFilled((a) => ({ ...a, [k]: false })); setFs((s) => ({ ...s, [k]: 'idle' })) }

  const saveErrs = useRef({})   // field key -> error message (Submit me batane ke liye)
  const saveOne = async (k, valueOverride) => {
    if (!cid) return false
    const v = valueOverride !== undefined ? valueOverride : (vals[k] ?? '')
    if (!hasVal(v)) return false   // khaali value validate/save mat karo
    setFs((s) => ({ ...s, [k]: 'saving' }))
    try {
      const r = await api.post(`/api/leads/field/${encodeURIComponent(cid)}`, { field: k, value: v })
      if (r && r.saved === false) { setFs((s) => ({ ...s, [k]: 'idle' })); return false }  // backend ne empty skip kiya (error nahi)
      if (r?.sync?.qualification) setScore(r.sync.qualification)
      setFs((s) => ({ ...s, [k]: 'ok' })); setFilled((a) => ({ ...a, [k]: false })); delete saveErrs.current[k]
      const _me = currentUser(); setAudit((a) => ({ ...a, [k]: { by: _me?.name || _me?.email || 'You', byId: _me?.id ?? null, at: new Date().toISOString() } }))
      return true
    } catch (ex) { setFs((s) => ({ ...s, [k]: 'err' })); saveErrs.current[k] = ex?.message || 'save failed'; return false }
  }
  const validate = (k) => () => saveOne(k)

  // Save Draft = jitne fields me value hai (aur confirmed nahi), sab save kar do.
  // Return: sirf UNKI list jo ASLI me fail hui (validation error) — empty-skip failure nahi.
  const saveAll = async () => {
    setSavingAll(true)
    saveErrs.current = {}
    const keys = Object.keys(vals).filter((k) => hasVal(vals[k]) && fs[k] !== 'ok' && FIELD_KEYS.has(k))
    for (const k of keys) await saveOne(k)
    setSavingAll(false)
    api.get(`/api/leads/score/${encodeURIComponent(cid)}`).then((s) => s?.qualification && setScore(s.qualification)).catch(() => {})
    return Object.keys(saveErrs.current)   // sirf real errors
  }

  // Preview — abhi panel me jo values hain (saved + unsaved) unse hi document banta hai,
  // isliye generate se pehle bhi dekha ja sakta hai.
  // Jis tab par agent khara tha wo Settings se chhupa diya gaya — khali panel
  // dikhane ke bajaye Lead par le aate hain.
  useEffect(() => {
    if (!embedded && hiddenTabs.length && hiddenTabs.includes(tab)) setTab('lead')
  }, [hiddenTabs, tab, embedded])

  const DOC_LABEL = { quotation: 'Quotation', invoice: 'Invoice', order: 'Sales Order' }
  const docNumber = (kind) => kind === 'invoice' ? vals.invoice_number : kind === 'order' ? vals.order_number : vals.quote_number
  const openPreview = (kind) => setPreview({
    kind,
    title: `${DOC_LABEL[kind]} preview${docNumber(kind) ? ` — ${docNumber(kind)}` : ' (draft)'}`,
    html: buildDocHtml({ kind, vals, customerName: conv?.name || '' }),
  })

  // Quotation / Invoice / Sales Order generate — pehle jo unsaved hai wo save, phir backend
  // number claim karke totals/dates bhar deta hai (idempotent: number ek hi baar banta hai).
  const NUM_KEY = { quotation: 'quote_number', invoice: 'invoice_number', order: 'order_number' }
  const generateDoc = async (kind) => {
    if (!cid) return
    setGenBusy(kind); setGenMsg(''); setErr('')
    try {
      await saveAll()
      const r = await api.post(`/api/leads/documents/${encodeURIComponent(cid)}/${kind}`, {})
      const patch = { ...(r.fields || {}) }
      if (r.number) patch[NUM_KEY[kind]] = r.number
      setVals((c) => ({ ...c, ...patch }))
      setFs((s) => { const n = { ...s }; for (const k of Object.keys(patch)) n[k] = 'ok'; return n })
      setFilled((a) => { const n = { ...a }; for (const k of Object.keys(patch)) n[k] = false; return n })
      setGenMsg(`${r.label} ${r.number} ready`)
      if (r.failed?.length) setErr(r.failed.join(' · '))
    } catch (e) {
      setErr(e?.message || 'Document could not be generated')
    } finally { setGenBusy('') }
  }

  const submitComplete = async () => {
    setErr(''); setCompleted(false)
    const failed = await saveAll()
    if (failed.length) {
      const t = tabOfKey(failed[0]); if (t) goTab(t)   // pehle fail field wale tab pe le jao
      setErr('These fields did not save — fix them and Submit again: ' + failed.map((k) => `${labelOf(k)}${saveErrs.current[k] ? ` (${saveErrs.current[k]})` : ''}`).join(' · '))
      return
    }
    setSavingAll(true)
    try {
      const result = await api.post(`/api/leads/complete/${encodeURIComponent(cid)}`, {})
      if (result?.qualification) setScore(result.qualification)
      setCompleted(true)
    } catch (e) {
      setErr(e?.message || 'Lead could not be submitted to Decoinks')
    } finally {
      setSavingAll(false)
    }
  }

  const autoTemp = useMemo(() => {
    if (!score) return null
    const HOT = ['Interested', 'Ready to Buy', 'Waiting Payment', 'Returning Customer']
    if (score.score >= 70 && HOT.includes(vals.purchase_intent)) return 'Hot'
    if (score.score >= 40) return 'Warm'
    return 'Cold'
  }, [score, vals.purchase_intent])

  // A quotation now counts as done when Printshop has one for this conversation,
  // not only when the panel's own captured figures are filled — otherwise the
  // strip below reads "Quote missing" beside a quote that exists and has been
  // sent to the customer.
  const hasQuote = (psLead.quotations?.length || 0) > 0
    || hasVal(vals.grand_total)
    || (Array.isArray(vals.line_items) && vals.line_items.length > 0)
  const missing = useMemo(() => computeMissing(vals, hasQuote), [vals, hasQuote])

  const canValidate = (section) => can('validate:' + section)   // role permission per Lead Panel section
  // PENDING — woh fields jinme value hai par abhi tak "Saved" nahi (validate baaki), AUR jinhe
  // ye user validate kar sakta hai (uske role ki us section pe permission ho).
  const pendings = ALL_FIELD_KEYS.filter((k) => hasVal(vals[k]) && fs[k] !== 'ok' && canValidate(tabOfKey(k)))

  // Pending section pe click -> us tab pe jao aur us section ke SAARE pending fields
  // ek saath highlight karo (pehle wale par scroll + focus).
  const goToSection = (tabId, keys) => {
    goTab(tabId)
    setTimeout(() => {
      let first = null
      keys.forEach((k) => {
        const el = document.getElementById(`fld-${k}`)
        if (!el) return
        if (!first) first = el
        el.classList.add('ring-2', 'ring-amber-400', 'ring-offset-1', 'rounded-lg')
        setTimeout(() => el.classList.remove('ring-2', 'ring-amber-400', 'ring-offset-1'), 2600)
      })
      if (first) {
        first.scrollIntoView({ behavior: 'smooth', block: 'center' })
        first.querySelector('input, select, textarea, button')?.focus()
      }
    }, 180)
  }

  // Is tab me kitne fields bhare hain par save nahi hue + ek click me sab confirm.
  const unsavedKeys = (TAB_KEYS[tab] || []).filter((k) => hasVal(vals[k]) && fs[k] !== 'ok')
  // Confirm ke baad panel dobara laao aur AAGE ke sections ke KHAALI fields cascade se bhar do
  // (user ke bhare/edit kiye fields ko haath nahi lagata) — "ek section fill karo, aage update ho jaye".
  const refreshCascade = async () => {
    try {
      const b = await api.get(`/api/leads/panel/${encodeURIComponent(cid)}`)
      const flat = flatten(b)
      setVals((cur) => {
        const next = { ...cur }
        for (const [k, v] of Object.entries(flat)) if (!hasVal(cur[k]) && hasVal(v)) next[k] = v
        return next
      })
      setAudit(b?.field_audit || {})
    } catch { /* keep current */ }
  }
  const confirmTab = async () => {
    setSavingAll(true)
    for (const k of unsavedKeys) await saveOne(k)
    setSavingAll(false)
    await refreshCascade()   // section save hote hi aage ke sections (Invoice→Payment→Sales Order) update
    api.get(`/api/leads/score/${encodeURIComponent(cid)}`).then((s) => s?.qualification && setScore(s.qualification)).catch(() => {})
  }

  // The order the work actually happens in: a lead becomes a customer, the
  // customer gets a quote, the quote becomes an invoice, the invoice becomes a
  // sales order, and the order gets paid. Order Summary and Delivery are
  // reference, not steps, so they sit after it.
  // Product & Artwork is gone: the product detail is now captured on the
  // quotation itself (category, style, colour, size, qty), which is where
  // Printshop keeps it, so a second place to type it only invited disagreement.
  const ALL_TABS = [['pending', 'Pending'], ['lead', 'Lead'], ['customer', 'Customer'], ['orderhistory', 'Order Summary'], ['mockups', 'Mockups'], ['quote', 'Quote'], ['invoice', 'Invoice'], ['paylink', 'Payment Link'], ['payment', 'Receipt'], ['order', 'Sales Order'], ['shipment', 'Shipment'], ['shipping', 'Delivery']]
  // Settings me jo tab chhupaye gaye hain wo qatar me nahi aate. Un ka maal
  // banta hi nahi — neeche har tab apne naam se mount hota hai, aur chhupa hua
  // tab kabhi active nahi hota.
  const TABS = ALL_TABS.filter(([k]) => !hiddenTabs.includes(k))

  // Guchhe — sirf wahi jin me koi tab bacha ho (chhupaye gaye nikal chuke hain).
  const groupOfTab = (k) => (TAB_GROUPS.find(([, , keys]) => keys.includes(k)) || TAB_GROUPS[0])[0]
  const GROUPS = TAB_GROUPS
    .map(([id, label, keys]) => [id, label, TABS.filter(([k]) => keys.includes(k))])
    .filter(([, , items]) => items.length)
  // Jis guchhe ka tab khula hai wahi guchha khula rehta hai — alag se yaad
  // rakhne ki zarurat nahi, aur dono kabhi alag nahi par sakte.
  const openGroup = groupOfTab(tab)
  const groupTabs = (GROUPS.find(([id]) => id === openGroup) || GROUPS[0] || [, , TABS])[2]
  // Readable columns: panel ki chaudai ke hisaab se (chhote panel me 1-2, wide me 3). Cramped nahi.
  const grid = wide
    ? 'grid gap-3 grid-cols-2 lg:grid-cols-3'
    : 'grid gap-3 grid-cols-[repeat(auto-fill,minmax(215px,1fr))]'

  const renderFields = (defs) => defs.map(([k, label, type]) => (
    <Field key={k} k={k} label={label} type={type} val={vals[k]} filled={filled[k]} state={fs[k]}
      onChange={(v) => setVal(k, v)} onValidate={validate(k)} locked={!canValidate(tabOfKey(k))} auditInfo={audit[k]} />
  ))

  // Extended view ke document tabs (Overview, Order Summary, Quotation, Invoice, Sales Order,
  // Receipt, Shipment, Delivery) ki apni toolbar/footer hai — LeadPanel ki Artwork/Extract patti
  // aur Save Draft / Submit footer wahan doosra footer ban jate the. Lead/Customer/Pending/Mockups par rehte hain.
  const docChrome = !embedded || !XV_DOC_TABS.has(tab)
  const shell = (wide && docChrome)
    ? 'fixed inset-0 z-40 flex flex-col bg-white max-lg:z-[65]'
    : 'relative flex h-full flex-col overflow-hidden border-l border-slate-200 bg-white'

  return (
    <aside id="ai-panel" className={shell}>
      {/* Header */}
      {/* Phone par pehle ye ek lambi line thi jo screen se choudi ho jati — aur sab se
          daayein wala Close, panel ka akela bahar ka rasta, kat jata. Ab naam chhota
          hota hai aur buttons ke label chhup kar sirf nishan rehte hain. */}
      {docChrome && <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 max-sm:px-3">
        {/* Unwan kam az kam ~9rem rakhta hai; jagah kam ho to buttons agli line me chale
            jaate hain. Pehle (phone ki fix ke baad) computer ki tang panel me unwan sikud
            kar bilkul gayab ho jata tha — sirf buttons dikhte the. */}
        <div className={`flex min-w-0 flex-1 basis-[9rem] items-center gap-2 ${embedded ? 'hidden' : ''}`}>
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-sky-500 to-blue-600 text-white">📋</span>
          <div className="min-w-0">
            <h3 className="truncate text-sm font-bold leading-4">Lead Details</h3>
            <div className="truncate text-[10px] text-slate-500">{conv?.name || 'Unknown'} · {conv?.channel || ''}</div>
          </div>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5 max-sm:gap-1">
          {/^(fb|ig):/.test(String(cid || '')) && (
            <button onClick={async () => { const w = window.open('', '_blank'); try { const r = await api.get(`/api/meta/messenger-link/${encodeURIComponent(cid)}`); if (w) w.location.href = r?.url || 'https://business.facebook.com/latest/inbox/all' } catch { if (w) w.location.href = 'https://business.facebook.com/latest/inbox/all' } }}
              title="Open in Facebook Messenger" className="grid h-8 w-8 place-items-center rounded-lg text-blue-600 hover:bg-blue-50">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2C6.36 2 2 6.13 2 11.7c0 2.91 1.19 5.44 3.14 7.17.16.14.26.35.27.57l.05 1.78c.02.57.6.94 1.12.71l1.99-.88c.17-.07.35-.09.53-.04.91.25 1.88.38 2.8.38 5.64 0 10-4.13 10-9.7C22 6.13 17.64 2 12 2zm6 7.46l-2.94 4.66c-.47.74-1.47.93-2.18.41l-2.34-1.75a.6.6 0 0 0-.72 0l-3.16 2.4c-.42.32-.97-.18-.69-.63l2.94-4.66c.47-.74 1.47-.93 2.18-.41l2.34 1.75c.21.16.51.16.72 0l3.16-2.4c.42-.32.97.18.69.63z"/></svg>
            </button>
          )}
          <button onClick={() => setShowArt((v) => !v)} disabled={!cid} title="Customer's final artworks — drag onto the Sales Order"
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold disabled:opacity-50 ${showArt ? 'bg-fuchsia-600 text-white hover:bg-fuchsia-700' : 'bg-fuchsia-50 text-fuchsia-700 hover:bg-fuchsia-100'}`}>
            🎨<span className="max-sm:hidden"> Artwork</span>
          </button>
          <button onClick={runExtract} disabled={extracting || !cid} title="Re-extract from chat"
            className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-sky-700 disabled:opacity-50">
            {extracting ? <>…<span className="max-sm:hidden">Extracting</span></> : <>✨<span className="max-sm:hidden"> Extract</span></>}
          </button>
          <button onClick={() => setWide((w) => !w)} title={wide ? 'Collapse' : 'Expand'} className={`grid h-8 w-8 place-items-center rounded-lg hover:bg-slate-100 ${wide ? '' : 'max-lg:hidden'}`}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{wide ? <path d="M9 9H4V4M15 9h5V4M9 15H4v5M15 15h5v5" /> : <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />}</svg>
          </button>
          {!embedded && <button onClick={onClose} className="grid h-8 w-8 place-items-center rounded-lg hover:bg-slate-100 max-lg:h-9 max-lg:w-9" aria-label="Close">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
          </button>}
        </div>
      </div>}

      {/* AI ke provider ka credit/billing rona agent ke kisi kaam ka nahi — wo us
          ka ilaj nahi kar sakta, aur laal patti panel ke sar par chipki rehti hai.
          Aise paigham nigal jate hain; baqi ghaltiyan jyun ki tyun dikhti hain. */}
      {err && !AI_BILLING_NOISE.test(err) && (
        <div className="border-b border-rose-100 bg-rose-50 px-4 py-1.5 text-[11px] text-rose-700">{err}</div>
      )}
      {completed && <div className="border-b border-emerald-100 bg-emerald-50 px-4 py-1.5 text-[11px] font-semibold text-emerald-700">✓ Submitted to Decoinks — dashboard data is updated.</div>}

      {/* Tabs */}
      {/* Pehle button ki 2px rangeen line nav ki 1px grey line ke THEEK OOPAR baith'ti thi —
          do lines ek doosre se joodi (2px brand + 1px grey), jo tab ke nishan se zyada ek
          progress bar lagta tha. `-mb-px` se button ek pixel neeche khisak jata hai, yani
          rangeen line grey line ko dhaank leti hai: ek hi saaf 2px underline, beech me gap nahi. */}
      {!embedded && grouped && GROUPS.length > 1 && (
        <div className="flex items-center gap-1.5 border-b border-slate-100 px-4 py-2">
          {GROUPS.map(([id, label, items]) => (
            <button key={id} onClick={() => setTab(items[0][0])}
              className={`rounded-lg border px-3 py-1 text-[11.5px] font-bold ${openGroup === id ? 'border-brand-300 bg-brand-50 text-brand-700' : 'border-slate-200 bg-white text-slate-500 hover:text-slate-700'}`}>
              {label} <span className="font-medium opacity-60">{items.length}</span>
            </button>
          ))}
        </div>
      )}
      {!embedded && <nav className="nice-scroll flex items-center gap-4 overflow-x-auto border-b border-slate-200 px-4 text-[13px]">
        {(grouped ? groupTabs : TABS).map(([id, lbl]) => (
          <button key={id} onClick={() => setTab(id)} className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 py-2.5 ${v2 ? '-mb-px' : ''} ${tab === id ? 'border-brand-500 font-semibold text-brand-600' : 'border-transparent font-medium text-slate-500 hover:text-slate-700'}`}>
            {lbl}
            {id === 'pending' && pendings.length > 0 && <span className="grid h-4 min-w-4 place-items-center rounded-full bg-amber-500 px-1 text-[10px] font-bold text-white">{pendings.length}</span>}
          </button>
        ))}
      </nav>}

      {/* "Confirm all" bar — is tab ke saare bhare fields ek click me save */}
      {unsavedKeys.length > 0 && !(embedded && tab === 'xvoverview') && (
        <div className="flex items-center justify-between gap-2 border-b border-amber-100 bg-amber-50/60 px-4 py-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-800">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />{unsavedKeys.length} field{unsavedKeys.length > 1 ? 's' : ''} filled — not saved
          </span>
          <button onClick={confirmTab} disabled={savingAll}
            className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-60">
            {savingAll ? 'Saving…' : `✓ Confirm & Submit (${unsavedKeys.length})`}
          </button>
        </div>
      )}

      {/* Body */}
      <div className="nice-scroll flex-1 overflow-y-auto px-4 py-3">
        {tab !== 'pending' && tab !== 'orderhistory' && tab !== 'mockups' && tab !== 'xvoverview' && !canValidate(tab) && (
          // Poora jumla hai, badge nahi — is liye ye bhi naye look me 12px.
          <div className={`mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 font-semibold text-amber-800 ${v2 ? 'text-xs' : 'text-[11px]'}`}>🔒 Your role doesn't have permission to validate or fill fields in this section — view-only.</div>
        )}
        {tab === 'pending' && (<div className="space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-800">Pending Validation</h3>
              {/* Ye samjhane wali ibarat hai, koi chip ya label nahi — 11px par phone par
                  padhna mushkil tha, is liye naye look me kam se kam 12px (text-xs).
                  Aur copy ab sach bolti hai: neeche "rows" nahi, har section ka ek card
                  hai; click karne par woh section khulta hai aur uske pending fields
                  (jo chips ki soorat me dikhte hain) highlight ho jate hain. */}
              <p className={`${v2 ? 'text-xs' : 'text-[11px]'} leading-snug text-slate-500`}>Fields updated by the AI/agent — validate them to confirm in the database. Click a section to open it and jump to its highlighted fields.</p>
            </div>
            {pendings.length > 0 && (
              // Emerald sirf isi button par tha jabke panel ke baaqi primary actions brand (indigo)
              // hain — ek hi jagah do "main" rang. Naye look me brand, nishan aur ginti waisi hi.
              <button onClick={saveAll} disabled={savingAll} title={`Validate all ${pendings.length} pending fields`}
                className={`shrink-0 rounded-md px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-60 ${v2 ? 'bg-brand-600 hover:bg-brand-700' : 'bg-emerald-600 hover:bg-emerald-700'}`}>
                {savingAll ? 'Saving…' : `✓ Validate all (${pendings.length})`}
              </button>
            )}
          </div>
          {pendings.length === 0 ? (
            <div className="rounded-lg border border-dashed border-emerald-200 bg-emerald-50/50 py-8 text-center text-[12px] font-semibold text-emerald-700">✓ All caught up — no pending fields</div>
          ) : (
            TABS.filter(([id]) => id !== 'pending').map(([id, lbl]) => {
              const rows = (TAB_KEYS[id] || []).filter((k) => pendings.includes(k))
              if (!rows.length) return null
              return (
                <button key={id} onClick={() => goToSection(id, rows)}
                  className="block w-full rounded-lg border border-slate-200 p-3 text-left transition hover:border-amber-300 hover:bg-amber-50/50">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-bold text-slate-800">
                      <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />{lbl}
                      <span className="grid h-4 min-w-4 place-items-center rounded-full bg-amber-100 px-1 text-[10px] font-bold text-amber-700">{rows.length}</span>
                    </span>
                    <span className="shrink-0 text-[11px] font-semibold text-brand-600">Open &amp; validate →</span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {rows.map((k) => (
                      <span key={k} className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${fs[k] === 'err' ? 'bg-rose-50 text-rose-700' : 'bg-slate-100 text-slate-600'}`}>
                        {labelOf(k)}{filled[k] && <span className="text-[8px] font-bold text-violet-600">AI</span>}
                      </span>
                    ))}
                  </div>
                </button>
              )
            })
          )}
        </div>)}

        {tab === 'lead' && (<div className="space-y-3">
          <QualCard q={score} temp={autoTemp} />
          <div className={grid}>{renderFields(LEAD_FIELDS)}</div>
          {vals.stage === 'Lost' && <div className={grid}><Field k="lost_reason" label="Lost Reason" type="text" val={vals.lost_reason} filled={filled.lost_reason} state={fs.lost_reason} onChange={(v) => setVal('lost_reason', v)} onValidate={validate('lost_reason')} locked={!canValidate('lead')} auditInfo={audit['lost_reason']} /></div>}
          {/* AI ka summary paragraph hai, chip nahi — naye look me 12px. */}
          {vals.ai_summary && <div className={`rounded-lg bg-violet-50 p-2.5 text-violet-800 ${v2 ? 'text-xs leading-snug' : 'text-[11px]'}`}><b>✨ AI Summary:</b> {vals.ai_summary}</div>}
        </div>)}

        {/* Printshop's New Customer form, and only that. The panel used to show
            its own grid of the same fields above it — two forms for one customer,
            which is what let them disagree. What the chat and the AI captured
            still arrives here, as the values this form opens with. */}
        {keepMounted('customer',
          <PrintshopCustomerTab conversationId={cid} lead={psLead} notify={toast}
            onGoToQuote={() => goTab('quote')} />
        )}

        {/* xv Pre-Order → Overview: Lead fields teen dabbon me (Validated / To Be Validated /
            Missing). Sirf parhne ke liye; Validate = wahi saveOne(k). Permission server ke
            FIELD_SECTION wale section se (customer/product keys ka Lead tab nahi hota). */}
        {tab === 'xvoverview' && xv && (
          <XvOverview vals={vals} fs={fs} labels={FIELD_LABELS} conv={conv}
            header={{ customerName: conv?.name || ovMeta.customerName, company: vals.business_name, customerId: ovMeta.customerId, leadId: ovMeta.leadId }}
            onValidate={(k) => saveOne(k)}
            canValidate={(k) => canValidate(ovSectionOf(k) || tabOfKey(k))}
            onValidateAll={async (keys) => { setSavingAll(true); try { for (const k of keys) await saveOne(k) } finally { setSavingAll(false) } }}
            busy={savingAll} />
        )}

        {/* 24 Nov 2026: naya Order Summary document phone (Lead Details) par bhi — purani 3-step screen
            dono jagah 'Edit order details →' se khulti hai. */}
        {tab === 'orderhistory' && !osClassic && (
          <OrderSummaryDoc struct={ohStruct} summary={ohSummary} busy={ohBusy} structBusy={ohStructBusy}
            editing={ohEditing} draft={ohDraft} onDraftChange={setOhDraft}
            onEdit={() => { setOhDraft(ohSummary); setOhEditing(true) }} onCancelEdit={() => setOhEditing(false)} onSave={saveOhEdit}
            sending={ohSending} converting={ohConverting}
            corrections={ohPrompt} onCorrectionsChange={setOhPrompt} onGenerate={generateOrderHistory} canGenerate={!!cid}
            onSend={sendOsDoc}
            onCreateQuotation={() => { if (ohStruct) convertToQuotation(); else goTab('quote') }}
            onPaymentLink={() => goTab('paylink')} onInvoice={() => goTab('invoice')}
            onOpenClassic={() => setOsClassic(true)} customerName={conv?.name || ''}
            osNumber={osNum}
            status={osStatus} statusBusy={osStatusBusy} onApprove={setOsApproval}
            closing={ohCfg?.closing || ''} aiMissing={ohMissing}
            settingsHref={can('page:settings') ? '/settings?tab=ordersummary' : ''}
            sendLimit={osSendLimit} channelLabel={osIsIg ? 'Instagram' : 'Messenger'} />
        )}

        {tab === 'orderhistory' && osClassic && (<div className="space-y-3">
          {(
            <button onClick={() => setOsClassic(false)} className="text-[11.5px] font-semibold text-brand-600 hover:underline">← Back to the order summary document</button>
          )}
          <div>
            <h3 className="text-sm font-bold text-slate-800">Order Summary</h3>
            {/* Wahi baat: samjhane wala paragraph, naye look me 12px. */}
            <p className={`${v2 ? 'text-xs' : 'text-[11px]'} leading-snug text-slate-500`}>Step 1 has the <b>summary</b>, what is still <b>missing</b>, and the <b>short summary</b> for the customer. Step 2 turns it into <b>editable order details</b>; step 3 fills the <b>quotation</b> from them.</p>
          </div>
          {/* Sub-tabs. Tick = wo step ho chuka, taaki agent ko dikhe kahan tak pahuncha. */}
          <div className="flex items-center gap-1 rounded-xl border border-slate-200 bg-slate-50 p-1">
            {OS_TABS.map((t, i) => {
              const done = { summary: !!ohSummary, details: !!ohStruct, quote: ohFilledQuote }[t[0]]
              const on = osTab === t[0]
              return (
                <button key={t[0]} onClick={() => setOsTab(t[0])}
                  className={'flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-bold transition ' +
                    (on ? 'bg-white text-slate-800 shadow-sm ring-1 ring-slate-200' : 'text-slate-500 hover:text-slate-700')}>
                  <span className={'grid h-4 w-4 shrink-0 place-items-center rounded-full text-[9px] font-bold ' +
                    (done ? 'bg-emerald-500 text-white' : on ? 'bg-slate-800 text-white' : 'bg-slate-300 text-white')}>
                    {done ? '✓' : i + 1}
                  </span>
                  <span className="truncate">{t[1]}</span>
                </button>
              )
            })}
          </div>

          {/* ─────────── 1. Generate the summary ─────────── */}
          <div style={{ display: osTab === 'summary' ? undefined : 'none' }}>
          <OsPane title="Order Summary" hint="AI reads the whole chat and writes up the customer's latest order."
            onNext={() => setOsTab('details')} nextLabel="Order Details"
            right={
              <span title="How many times this chat's order summary has been generated"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[10.5px] font-semibold text-slate-500">
                Generated
                <span className="grid h-4 min-w-4 place-items-center rounded-full bg-slate-800 px-1 text-[10px] font-bold tabular-nums text-white">{ohCount}</span>
                {ohCount === 1 ? 'time' : 'times'}
              </span>
            }>
            <div className="space-y-2">
            {/* Prompt aur model ab Settings me hain. Pehle yeh box har chat me khulta
                tha aur agent chat ke beech system prompt edit kar raha hota tha; wo
                poori CRM ki setting hai, is ek chat ki nahi. */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-1.5">
              <span className="text-[10.5px] text-slate-500">
                Model <b className="text-slate-700">{ohCfg?.model || 'loading…'}</b>
                {ohCfg?.is_custom && <span className="ml-1.5 rounded bg-amber-100 px-1 text-[9px] font-bold text-amber-700">custom prompt</span>}
              </span>
              <span className="flex items-center gap-2.5">
                <Link to="/settings?tab=ordersummary" className="text-[11px] font-semibold text-brand-600 hover:underline">Edit prompt</Link>
                <Link to="/settings?tab=models" className="text-[11px] font-semibold text-brand-600 hover:underline">Change model</Link>
              </span>
            </div>
              <textarea value={ohPrompt} onChange={(e) => setOhPrompt(e.target.value)} rows={2}
                placeholder="Optional extra instruction for this run (e.g. 'only pricing and payment')…"
                className="w-full resize-none rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12px] outline-none focus:border-brand-500" />
              <button onClick={generateOrderHistory} disabled={ohBusy || !cid}
                className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-[12px] font-semibold text-white hover:bg-brand-700 disabled:opacity-50">
                {ohBusy ? 'Generating…' : (ohSummary ? '↻ Regenerate' : '✨ Generate order summary')}
              </button>

              {ohBusy && <div className="rounded-lg border border-dashed border-brand-200 bg-brand-50/40 p-4 text-center text-[12px] text-brand-700">🧾 Reading the chat and building the latest order summary…</div>}

              {!ohBusy && ohSummary && ohEditing && (
                <div className="rounded-lg border border-brand-200 bg-white p-3">
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Edit Order Summary</span>
                    <div className="flex items-center gap-2">
                      <button onClick={() => setOhEditing(false)} className="text-[11px] font-semibold text-slate-400 hover:text-slate-600">Cancel</button>
                      <button onClick={saveOhEdit} className="rounded-md bg-emerald-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-emerald-700">Save</button>
                    </div>
                  </div>
                  <textarea value={ohDraft} onChange={(e) => setOhDraft(e.target.value)} rows={12}
                    className="w-full resize-y rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12.5px] leading-relaxed text-slate-800 outline-none focus:border-brand-500" />
                  <p className="mt-1.5 text-[10.5px] text-slate-400">Saving re-reads the details in step 2 from your edited text.</p>
                </div>
              )}

              {!ohBusy && ohSummary && !ohEditing && (
                <div className="rounded-lg border border-slate-200 bg-white p-3">
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Latest Order Summary</span>
                    <div className="flex items-center gap-2.5">
                      <button onClick={() => { setOhDraft(ohSummary); setOhEditing(true) }} className="text-[11px] font-semibold text-brand-600 hover:text-brand-700">✎ Edit</button>
                      <button onClick={() => { navigator.clipboard?.writeText(ohSummary) }} className="text-[11px] font-semibold text-slate-400 hover:text-slate-600">Copy</button>
                      <button onClick={sendOhToChat} disabled={ohSending}
                        className="rounded-md bg-brand-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-brand-700 disabled:opacity-50">
                        {ohSending ? 'Sending…' : '➤ Send to Chat'}
                      </button>
                    </div>
                  </div>
                  <div className="space-y-0.5 text-[12.5px] leading-relaxed text-slate-800">
                    {ohSummary.split('\n').map((raw, i) => {
                      const bullet = /^\s*[-•*]\s+/.test(raw)
                      const line = raw.replace(/\*\*/g, '').replace(/`/g, '').replace(/^\s*#+\s*/, '').replace(/^\s*[-•*]\s+/, '').replace(/\*/g, '').trim()
                      if (!line) return <div key={i} className="h-1.5" />
                      const ci = line.indexOf(':')
                      const isLabel = !bullet && ci > 0 && ci <= 26
                      return (
                        <div key={i} className={bullet ? 'pl-4' : ''}>
                          {bullet && <span className="text-slate-400">• </span>}
                          {isLabel
                            ? <><span className="font-semibold text-slate-900">{line.slice(0, ci)}:</span>{line.slice(ci + 1)}</>
                            : line}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* Jo cheezein quote ke liye abhi missing hain. Tick karo aur seedha customer ko bhej do. */}
              {!ohBusy && ohMissing.length > 0 && (
                <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50/60 p-3">
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wide text-amber-700">
                      Still missing — ask the customer ({ohMissing.length})
                    </span>
                    <span className="flex items-center gap-2 text-[11px]">
                      <button onClick={() => setOhMissSel(new Set(ohMissing.map((_, i) => i)))}
                        className="font-semibold text-amber-700 underline hover:text-amber-900">Select all</button>
                      {ohMissSel.size > 0 && (
                        <button onClick={() => setOhMissSel(new Set())} className="font-semibold text-slate-500 underline hover:text-slate-700">Clear</button>
                      )}
                    </span>
                  </div>
                  <div className="space-y-1">
                    {ohMissing.map((m, i) => {
                      const on = ohMissSel.has(i)
                      return (
                        <label key={i} className={'flex cursor-pointer items-start gap-2 rounded-md px-1.5 py-1 ' + (on ? 'bg-amber-100/70' : 'hover:bg-amber-100/40')}>
                          <input type="checkbox" checked={on} onChange={() => setOhMissSel((s) => {
                            const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n
                          })} className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-amber-600" />
                          <span className="flex-1 text-[12px] leading-snug text-amber-900">
                            {m.customer_question || m.reason || m.field}
                            {m.field && <span className="ml-1.5 rounded bg-amber-100 px-1 text-[9px] font-bold text-amber-700">{m.field}</span>}
                          </span>
                        </label>
                      )
                    })}
                  </div>
                  {ohMissSel.size > 0 && (
                    <div className="mt-2 border-t border-amber-200 pt-2">
                      {/* Jo bhejne ja rahe hain wahi likha hai, aur wahin badla bhi ja
                          sakta hai — AI ka sawaal aksar thoda sa theek karna hota hai
                          aur uske liye pehle koi jagah nahi thi. */}
                      <div className="mb-1.5 space-y-1.5">
                        {missingPicks().map(({ i, text }) => (
                          <textarea key={i} value={text} rows={2}
                            onChange={(e) => setOhMissEdit((v) => ({ ...v, [i]: e.target.value }))}
                            className="w-full resize-y rounded-md border border-amber-200 bg-white/80 px-2 py-1.5 text-[11.5px] leading-snug text-slate-700 outline-none focus:border-amber-500" />
                        ))}
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] text-amber-700">Each one goes as its own message — edit before sending.</span>
                          {Object.keys(ohMissEdit).length > 0 && (
                            <button onClick={() => setOhMissEdit({})}
                              className="text-[10px] font-semibold text-amber-700 underline hover:text-amber-900">Undo edits</button>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-amber-800">{ohMissSel.size} selected</span>
                        <button onClick={sendMissingToChat} disabled={ohSending}
                          className="rounded-md bg-amber-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-amber-700 disabled:opacity-50">
                          {ohSending ? 'Sending…' : '➤ Send to Chat (' + ohMissSel.size + ')'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Chhoti summary jo customer ko jaati hai. Ab yahi, summary aur baaki
                  sawaalon ke saath — teenon ek nazar me, alag tab me nahi. */}
              {!ohBusy && ohShort && (
                <div className="rounded-lg border border-brand-200 bg-white p-3">
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                      Client Summary — what goes to the customer
                    </span>
                    <div className="flex items-center gap-2.5">
                      {ohShortEdit ? (
                        <>
                          <button onClick={() => setOhShortEdit(false)} className="text-[11px] font-semibold text-slate-400 hover:text-slate-600">Cancel</button>
                          <button onClick={() => { setOhShort(ohShortDraft); setOhShortEdit(false); ohxSave({ short: ohShortDraft }) }}
                            className="rounded-md bg-emerald-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-emerald-700">Save</button>
                        </>
                      ) : (
                        <>
                          <button onClick={() => { setOhShortDraft(ohShort); setOhShortEdit(true) }} className="text-[11px] font-semibold text-brand-600 hover:text-brand-700">&#9998; Edit</button>
                          <button onClick={() => { navigator.clipboard?.writeText(ohShort) }} className="text-[11px] font-semibold text-slate-400 hover:text-slate-600">Copy</button>
                          <button onClick={sendShortToChat} disabled={ohSending}
                            className="rounded-md bg-brand-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-brand-700 disabled:opacity-50">
                            {ohSending ? 'Sending…' : '➤ Send to Chat'}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  {ohShortEdit
                    ? <textarea value={ohShortDraft} onChange={(e) => setOhShortDraft(e.target.value)} rows={10}
                        className="w-full resize-y rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12.5px] leading-relaxed text-slate-800 outline-none focus:border-brand-500" />
                    : <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-slate-800">{ohShort}</p>}
                </div>
              )}

              {!ohBusy && !ohSummary && <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 py-8 text-center text-[12px] text-slate-400">No summary yet — click "Generate" above.</div>}
            </div>
          </OsPane>
          </div>

          {/* ─────────── 2. Structured, editable order details ───────────
              Yeh (3) ka SOURCE hai. Jo yahan dikh raha hai wahi quotation me
              jayega — isliye khaali fields bhi dikhte hain, taaki agent bhar sake. */}
          <div style={{ display: osTab === 'details' ? undefined : 'none' }}>
          <OsPane title="Order Details" hint="Pulled out of the summary. Correct anything here — the quotation is built from this table, not from the text. Amount is worked out from Qty x Rate; Print is folded into the item name."
            onNext={() => setOsTab('quote')} nextLabel="Quotation"
            right={ohSummary ? (
              <button onClick={() => extractStructured()} disabled={ohStructBusy || ohBusy}
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[10.5px] font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50">
                {ohStructBusy ? 'Reading…' : (ohStruct ? '↻ Re-read from summary' : '⇣ Read from summary')}
              </button>
            ) : null}>

            {ohStructBusy && <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-4 text-center text-[12px] text-slate-500">Breaking the summary into fields…</div>}

            {!ohStructBusy && !ohStruct && (
              <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 py-6 text-center text-[12px] text-slate-400">
                {ohSummary ? 'Nothing read yet — use "Read from summary".' : 'Generate a summary first.'}
              </div>
            )}

            {!ohStructBusy && ohStruct && (() => {
              const rows = osRows()
              const kind = rows[0]?.quote_type || 'apparel'
              const cols = OS_ROW_COLS[kind] || OS_ROW_COLS.apparel
              const cell = 'w-full rounded border border-transparent bg-transparent px-1.5 py-1 text-[11.5px] text-slate-800 outline-none hover:border-slate-200 focus:border-brand-500 focus:bg-white'
              const qty = rows.reduce((n, r) => n + (Number(r.quantity) || 0), 0)
              const goods = rows.reduce((n, r) => n + osAmount(r), 0)
              return (
                <div className="space-y-3">
                  {/* Line items */}
                  <div>
                    <div className="mb-1 flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase tracking-wide text-slate-400">
                        Line items{rows.length ? ' — ' + kind : ''}
                      </span>
                      <button onClick={addOsRow} className="text-[10.5px] font-bold text-brand-600 hover:text-brand-700">+ Add row</button>
                    </div>
                    <div className="overflow-x-auto rounded-lg border border-slate-200">
                      <table className="w-full border-collapse text-[11.5px]">
                        <thead className="bg-slate-50">
                          <tr className="text-left text-[10px] font-bold uppercase tracking-wide text-slate-400">
                            {cols.map((c) => <th key={c[0]} className="px-1.5 py-1.5 font-bold">{c[1]}</th>)}
                            <th className="w-[56px] px-1.5 py-1.5 text-right font-bold">Qty</th>
                            <th className="w-[76px] px-1.5 py-1.5 text-right font-bold">Rate</th>
                            <th className="w-[84px] px-1.5 py-1.5 text-right font-bold" title="Quote works this out from Qty x Rate">Amount</th>
                            <th className="w-6" />
                          </tr>
                        </thead>
                        <tbody>
                          {rows.length === 0 && (
                            <tr><td colSpan={cols.length + 4} className="px-2 py-4 text-center text-[11.5px] text-slate-400">No line items — add one, or re-read from the summary.</td></tr>
                          )}
                          {rows.map((r, i) => (
                            <tr key={i} className="border-t border-slate-100 align-top hover:bg-slate-50/60">
                              {cols.map((c) => (
                                <td key={c[0]} className={'px-1 py-0.5 ' + (c[3] || '')}>
                                  <input value={r[c[0]] ?? ''} type={c[2] === 'num' ? 'number' : 'text'}
                                    onChange={(e) => setOsCell(i, c[0], c[2] === 'num' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value)}
                                    className={cell + (c[2] === 'num' ? ' text-right tabular-nums' : '')} />
                                </td>
                              ))}
                              <td className="px-1 py-0.5">
                                <input value={r.quantity ?? ''} type="number" min="0"
                                  onChange={(e) => setOsCell(i, 'quantity', e.target.value === '' ? '' : Number(e.target.value))}
                                  className={cell + ' text-right tabular-nums'} />
                              </td>
                              <td className="px-1 py-0.5">
                                <input value={r.unit_price ?? ''} type="number" min="0" step="0.01"
                                  onChange={(e) => setOsCell(i, 'unit_price', e.target.value === '' ? '' : Number(e.target.value))}
                                  className={cell + ' text-right tabular-nums'} />
                              </td>
                              <td className="px-1.5 py-1.5 text-right text-[11.5px] font-semibold tabular-nums text-slate-700">
                                {osMoney(osAmount(r))}
                              </td>
                              <td className="px-0.5 py-0.5 text-center">
                                <button onClick={() => delOsRow(i)} title="Remove this row"
                                  className="text-[13px] leading-none text-slate-300 hover:text-rose-600">×</button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                        {rows.length > 0 && (
                          <tfoot>
                            <tr className="border-t border-slate-200 bg-slate-50 text-[11px] font-bold text-slate-700">
                              <td colSpan={cols.length} className="px-1.5 py-1.5 text-right">Goods total</td>
                              <td className="px-1.5 py-1.5 text-right tabular-nums">{qty}</td>
                              <td />
                              <td className="px-1.5 py-1.5 text-right tabular-nums">{osMoney(goods)}</td>
                              <td />
                            </tr>
                          </tfoot>
                        )}
                      </table>
                    </div>
                  </div>

                  {/* Charges — never line items */}
                  <div>
                    <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-400">Charges &amp; total</span>
                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                      {OS_MONEY_FIELDS.map((f) => (
                        <label key={f[0]} className="block">
                          <span className="mb-0.5 block text-[10px] font-semibold text-slate-400">{f[1]}</span>
                          <input value={ohStruct[f[0]] ?? ''} type="number" min="0" step="0.01"
                            onChange={(e) => setOsField(f[0], e.target.value === '' ? '' : Number(e.target.value))}
                            className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-right text-[11.5px] tabular-nums outline-none focus:border-brand-500" />
                        </label>
                      ))}
                    </div>
                  </div>

                  {/* Delivery, contact, payment */}
                  <div>
                    <span className="mb-1 block text-[10px] font-bold uppercase tracking-wide text-slate-400">Delivery, contact &amp; payment</span>
                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                      {OS_DETAIL_FIELDS.map((f) => (
                        <label key={f[0]} className="block">
                          <span className="mb-0.5 block text-[10px] font-semibold text-slate-400">{f[1]}</span>
                          <input value={ohStruct[f[0]] ?? ''} type={f[2] === 'date' ? 'date' : 'text'}
                            onChange={(e) => setOsField(f[0], e.target.value)}
                            className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11.5px] outline-none focus:border-brand-500" />
                        </label>
                      ))}
                    </div>
                  </div>

                  {/* Notes */}
                  <div className="space-y-1.5">
                    {OS_LONG_FIELDS.map((f) => (
                      <label key={f[0]} className="block">
                        <span className="mb-0.5 block text-[10px] font-bold uppercase tracking-wide text-slate-400">{f[1]}</span>
                        <textarea value={ohStruct[f[0]] ?? ''} rows={2}
                          onChange={(e) => setOsField(f[0], e.target.value)}
                          className="w-full resize-y rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[11.5px] leading-snug outline-none focus:border-brand-500" />
                      </label>
                    ))}
                  </div>
                </div>
              )
            })()}

          </OsPane>
          </div>

          {/* ─────────── 3. Into the quotation ─────────── */}
          <div style={{ display: osTab === 'quote' ? undefined : 'none' }}>
          <OsPane title="Convert to Quotation" hint="Fills the Quote form with exactly what step 2 shows — no second AI pass."
            >
            <div className="flex flex-wrap items-center gap-2">
              <button onClick={convertToQuotation} disabled={ohConverting || !ohStruct}
                title={ohStruct ? 'Fill the Quote form from the details above' : 'Read the order details in step 2 first'}
                className="rounded-lg bg-violet-600 px-4 py-2 text-[12px] font-bold text-white hover:bg-violet-700 disabled:opacity-50">
                {ohConverting ? 'Converting…' : '⇢ Convert to Quotation'}
              </button>
              {ohStruct
                ? <span className="text-[11px] text-slate-500">{osRows().length} line {osRows().length === 1 ? 'item' : 'items'} ready</span>
                : <span className="text-[11px] text-slate-400">Waiting on step 2.</span>}
            </div>
            {ohFilledQuote && (
              <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2">
                <span className="text-[11px] font-semibold text-emerald-800">✓ These details were filled into the Quote form.</span>
                <button onClick={() => goTab('quote')}
                  className="shrink-0 rounded-md bg-emerald-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-emerald-700">
                  Open Quote →
                </button>
              </div>
            )}
          </OsPane>
          </div>

        </div>)}

        {/* Shipment: Printshop ki asli shipments — latest ka tracking number, carrier, status,
            ETA. "Add to message" chat ka message box bharta hai; bhejna agent khud karta hai. */}
        {tab === 'shipment' && <PrintshopShipmentTab conversationId={cid} notify={toast} />}

        {tab === 'shipping' && (<div className="space-y-3">
          <p className="rounded-lg bg-slate-50 p-2 text-[10px] text-slate-400">The shipping address is now in the "Customer" tab. This section is delivery/logistics only.</p>
          <div className={grid}>{renderFields(SHIP_FIELDS)}</div>
        </div>)}

        {/* The quotation IS Printshop's — its form, its numbering, its record.
            The panel's own quote capture is gone from this tab: two forms for
            one quotation is how the numbers came to disagree (the CRM was
            minting QT-2026-NNNN while Printshop's book runs Q-2026-NNNN). What
            the chat and the AI captured still arrives here, as the values this
            form opens with. */}
        {/* Mockups: exact mockups from the Design Studio API (via /api/design-studio,
            server/designstudio.bridge.js). Agent approves, then records the customer's answer. */}
        {keepMounted('mockups',
          <MockupStudio conversationId={cid} lead={psLead} notify={toast} active={tab === 'mockups'} wide={wide} />
        )}

        {keepMounted('quote',
          <PrintshopQuoteTab conversationId={cid} lead={psLead} notify={toast} openCompose={quoteOpen}
            onGoToCustomer={() => goTab('customer')} onGoToInvoice={() => goTab('invoice')} />
        )}

        {/* The invoice IS Printshop's, for the same reason the quotation is: one
            form, one numbering, one record. It opens from a quotation with
            everything already filled in, and Printshop keeps at most one invoice
            per quotation — so pressing Convert twice corrects the draft rather
            than raising a second bill. */}
        {keepMounted('invoice',
          <PrintshopInvoiceTab conversationId={cid} lead={psLead} notify={toast} active={tab === 'invoice'}
            onGoToCustomer={() => goTab('customer')} onGoToQuote={() => goTab('quote')}
            onGoToOrder={() => goTab('order')} />
        )}

        {/* Payment Link: wahi kaam jo sidebar ke Payment Link safhe par hota hai,
            magar chat ke andar aur isi chat ke customer par. Saath wale Payment
            tab se alag hai: wo har invoice ka apna link dikhata hai, jabke yahan
            link kisi invoice ka mohtaj nahi — advance ya koi bhi aisi adaigi jis
            ka abhi bill nahi bana. */}
        {keepMounted('paylink',
          <PrintshopPaymentLinkTab conversationId={cid} lead={psLead} notify={toast} active={tab === 'paylink'}
            onGoToCustomer={() => goTab('customer')} />
        )}

        {/*
          Payment is one thing here: raise a link and send it. The manual entry
          form that used to sit underneath was removed at the owner's request —
          an agent in this inbox asks for money, they do not do bookkeeping, and
          a payment taken another way is recorded in Printshop where the ledger
          actually lives. The pay_* fields still exist on the lead; nothing is
          shown for them here.
        */}
        {/* Payment: each invoice's own Printshop pay link — one link per invoice,
            the same URL the customer pays on. Made when the invoice is sent, and
            copyable / sendable to the chat from here. */}
        {keepMounted('payment',
          <PrintshopPaymentTab conversationId={cid} lead={psLead} notify={toast} active={tab === 'payment'}
            onGoToCustomer={() => goTab('customer')} onGoToInvoice={() => goTab('invoice')} />
        )}

        {/* Sales Order is Printshop's now, like the others — and this is where
            artwork is captured, which the quote and invoice deliberately skip.
            Convert an invoice to a sales order (or start one), upload the
            artwork, review the order, and send it to the chat. */}
        {keepMounted('order',
          <PrintshopSalesOrderTab conversationId={cid} lead={psLead} notify={toast} artworkSeed={artSeed}
            onGoToCustomer={() => goTab('customer')} onGoToInvoice={() => goTab('invoice')} />
        )}
      </div>

      {/* Missing info strip */}
      {missing.length > 0 && (
        <div className="border-t border-slate-200 bg-amber-50/50 px-4 py-1.5">
          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
            <span className="font-bold text-slate-600">Missing:</span>
            {missing.map((m) => (
              <span key={m.label} className={`rounded-full px-2 py-0.5 font-semibold ring-1 ${m.level === 'block' ? 'bg-rose-50 text-rose-700 ring-rose-200' : 'bg-amber-50 text-amber-700 ring-amber-200'}`}>{m.label}</span>
            ))}
          </div>
        </div>
      )}

      {/* Footer */}
      {docChrome && <div className="flex items-center justify-between gap-2 border-t border-slate-200 px-4 py-2.5">
        <button onClick={saveAll} disabled={savingAll} className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">
          {savingAll ? 'Saving…' : '💾 Save Draft'}
        </button>
        <button onClick={submitComplete} disabled={savingAll}
          className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50">
          {savingAll ? 'Saving…' : '✓ Submit / Complete'}
        </button>
      </div>}

      {preview && <DocPreview html={preview.html} title={preview.title} onClose={() => setPreview(null)} />}

      {/* Artwork window — a SEPARATE floating panel (portal), so the Sales Order stays
          visible underneath and an artwork can be dragged straight onto it. */}
      {showArt && cid && (
        <ArtworkPanel cid={cid} name={conv?.name} onClose={() => setShowArt(false)}
          onPick={addArtworkToOrder} onDragArt={() => goTab('order')} />
      )}
    </aside>
  )
}

const FIELD_KEYS = new Set([
  ...LEAD_FIELDS.map((f) => f[0]), 'lost_reason',
  ...CUST_FIELDS.map((f) => f[0]), 'shipping_address', 'billing_address',
  ...PROD_FIELDS.map((f) => f[0]), 'size_breakdown', 'print_locations', 'special_instructions',
  ...ART_FIELDS.map((f) => f[0]),
  ...SHIP_FIELDS.map((f) => f[0]),
  ...QUOTE_FIELDS.map((f) => f[0]), 'line_items', 'quote_notes', 'quote_number', 'order_number',
  ...INVOICE_FIELDS.map((f) => f[0]), 'invoice_lines', 'invoice_notes',
  ...ORDER_FIELDS.map((f) => f[0]), 'order_lines',
])
