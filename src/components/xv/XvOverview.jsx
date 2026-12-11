// Pre-Order → Overview (owner ka mockup 57, 20 Nov 2026).
//
// Lead Details ke wahi fields — koi naya field nahi — teen dabbon me:
//   Validated Data      (green) : value hai aur fs[k] === 'ok'
//   To Be Validated     (amber) : value hai magar abhi 'ok' nahi — har row par "Validate"
//   Missing Information (red)   : value khaali
// Har dabbe ke andar section cards (mockup ke naam). Sirf parhne ke liye: editing Lead
// tabs me hi hoti hai; "Validate" LeadPanel ka asal validate(k) chalata hai.
// Owner note: "Overview will have regular font size with scrolling bar" — is liye
// 12px label / 13px value, aur har dabba apni max-height ke saath khud scroll karta hai.

// Server ka FIELD_SECTION (server/lead-panel.js) — permission `validate:<section>` isi se
// check hoti hai. Customer/product keys ka koi Lead tab nahi (tabOfKey null deta hai), is
// liye overview apni yeh copy rakhta hai taake role ka sahi section pucha jaye.
const SEC = {
  lead: ['stage', 'lead_status', 'lead_source', 'source_campaign', 'purchase_intent', 'qualification', 'priority', 'next_followup_date', 'pending_questions', 'lead_summary', 'internal_notes', 'lost_reason'],
  customer: ['first_name', 'last_name', 'business_name', 'email', 'company_phone', 'mobile_number', 'phone', 'whatsapp', 'preferred_language', 'preferred_channel', 'segment', 'loyalty_tier', 'cust_status', 'customer_source', 'website', 'facebook_id', 'instagram_id', 'wechat', 'tax_exempt', 'tax_number', 'customer_notes', 'shipping_address', 'billing_address'],
  product: ['product_type', 'garment_source', 'brand_style', 'garment_color', 'total_quantity', 'print_method', 'front_print_size', 'back_print_size', 'artwork_count', 'sheet_size', 'size_breakdown', 'print_locations', 'special_instructions', 'designer_notes', 'artwork_required', 'artwork_status', 'artwork_instructions'],
  shipping: ['shipping_method', 'is_rush_order', 'production_time', 'required_delivery_date', 'event_date', 'estimated_delivery', 'carrier', 'tracking_number', 'estimated_shipping_cost', 'package_weight_lbs', 'delivery_instructions'],
  quote: ['quote_number', 'sales_agent', 'line_items', 'quote_notes', 'quote_status', 'quote_date', 'valid_until', 'currency', 'estimated_value', 'discount', 'subtotal', 'quote_rush_services', 'shipping_charges', 'quote_tax_pct', 'quote_tax', 'grand_total', 'customer_requirement_summary'],
  invoice: ['invoice_number', 'invoice_status', 'invoice_date', 'invoice_due_date', 'payment_terms', 'payment_method', 'invoice_currency', 'invoice_subtotal', 'invoice_discount', 'invoice_tax', 'invoice_shipping', 'invoice_total', 'amount_paid', 'balance_due', 'invoice_notes', 'invoice_lines'],
  payment: ['pay_date', 'pay_amount', 'pay_fee', 'pay_method', 'pay_status', 'pay_txn_id', 'pay_reference', 'pay_sender_bank', 'pay_account_name', 'pay_account_last4', 'pay_sender_ref', 'pay_received_from', 'pay_received_into', 'pay_notes'],
  order: ['order_number', 'order_type', 'order_products', 'order_items_count', 'order_total', 'order_currency', 'order_status', 'payment_status', 'order_deadline', 'production_partner', 'order_summary', 'order_instructions', 'order_lines'],
}
const SECTION_OF = Object.fromEntries(Object.entries(SEC).flatMap(([s, ks]) => ks.map((k) => [k, s])))
export const ovSectionOf = (k) => SECTION_OF[k] || null

// Mockup ke section → Lead Details ke asal keys. [key, label?] ya [key, label, subKey]
// (shipping_address ek hi object field hai; uske hisse alag rows, validate poora field).
// Label na diya ho to LeadPanel ka FIELD_LABELS (prop `labels`) chalta hai.
// Mockup ke jin sections ka koi field hi nahi (Conversation stats, Mockups, Customer
// Go-Ahead, One-Time or Recurring) wo yahan nahi — data ke baghair khaali dabba dikhana
// jhooti tasalli hoti.
export const OVERVIEW_GROUPS = [
  ['profile', 'Customer Profile', [
    ['first_name'], ['last_name'], ['business_name'], ['email'], ['mobile_number', 'Phone (Mobile)'], ['whatsapp', 'WhatsApp Number'],
    ['company_phone'], ['segment', 'Customer Type'], ['preferred_channel'], ['preferred_language'], ['customer_source'],
  ]],
  ['context', 'Conversation Context', [
    ['lead_source'], ['source_campaign'], ['sales_agent', 'Agent'], ['lead_summary'], ['pending_questions'],
  ]],
  ['intent', 'Purchase Intent', [
    ['purchase_intent'], ['stage'], ['lead_status'], ['qualification'], ['priority'], ['next_followup_date'], ['lost_reason'],
  ]],
  ['product', 'Product Interest', [
    ['product_type', 'Products Requested'], ['total_quantity', 'Quantity'], ['print_method'], ['artwork_count', 'No. of Designs'],
  ]],
  ['apparel', 'Custom Printed Apparel', [
    ['garment_source'], ['brand_style', 'Brand / Style No'], ['garment_color', 'Color'], ['size_breakdown', 'Quantity per Size'],
    ['print_locations'], ['front_print_size'], ['back_print_size'],
  ]],
  ['dtf', 'DTF Transfers', [['sheet_size']]],
  ['designs', 'Designs / References', [
    ['artwork_required'], ['artwork_status'], ['artwork_instructions'], ['designer_notes'],
  ]],
  ['order', 'Order Information', [
    ['order_products', 'Products'], ['order_items_count', 'Item Count'], ['order_status'], ['payment_status'],
    ['order_total'], ['order_deadline'], ['production_partner'], ['special_instructions'], ['order_instructions'], ['order_summary'],
  ]],
  ['shipping', 'Shipping Information', [
    ['shipping_address', 'Street Address', 'line1'], ['shipping_address', 'Unit / Suite', 'line2'],
    ['shipping_address', 'City', 'city'], ['shipping_address', 'State', 'state'],
    ['shipping_address', 'ZIP Code', 'zip'], ['shipping_address', 'Country', 'country'],
    ['shipping_method'], ['carrier'], ['tracking_number'], ['delivery_instructions'],
  ]],
  ['urgency', 'Urgency / Deadline', [
    ['is_rush_order', 'Rush Order'], ['required_delivery_date'], ['event_date'], ['production_time'], ['estimated_delivery'],
  ]],
  ['pricing', 'Pricing / Quote', [
    ['quote_status'], ['line_items', 'Quote Items'], ['subtotal'], ['discount'], ['shipping_charges', 'Shipping Quoted'],
    ['quote_tax'], ['grand_total', 'Quoted Total'], ['valid_until'], ['customer_requirement_summary'],
  ]],
  ['billing', 'Invoice & Payment', [
    ['invoice_number'], ['invoice_status'], ['invoice_total'], ['amount_paid'], ['balance_due'], ['payment_terms'], ['payment_method'],
  ]],
]

// LeadPanel ka hasVal (wahi qaida) — object/array/false khaali gine jaate hain.
const hasVal = (v) =>
  v != null && v !== '' && v !== false &&
  !(Array.isArray(v) && v.length === 0) &&
  !(typeof v === 'object' && !Array.isArray(v) && !Object.values(v).some((x) => x))

const fmt = (k, v) => {
  if (v === true) return 'Yes'
  if (Array.isArray(v)) {
    if (k === 'line_items' || k === 'invoice_lines' || k === 'order_lines') return `${v.length} item${v.length === 1 ? '' : 's'}`
    return v.map((x) => (x && typeof x === 'object')
      ? (x.size != null ? `${x.size}${x.quantity != null ? ` × ${x.quantity}` : ''}` : Object.values(x).filter(Boolean).join(' '))
      : String(x)).join(', ')
  }
  if (v && typeof v === 'object') return Object.values(v).filter(Boolean).join(', ')
  return String(v)
}

const IcCheck = <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><polyline points="16.5 9 10.5 15 7.5 12" /></svg>
const IcClock = <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" /></svg>
const IcAlert = <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><path d="M12 7v6" /><path d="M12 16.5v.01" /></svg>

const BOXES = [
  ['validated', 'Validated Data', IcCheck, 'border-emerald-300 bg-emerald-50/40', 'bg-emerald-100/70 text-emerald-800', 'text-emerald-600', 'No validated fields yet.'],
  ['pending', 'To Be Validated', IcClock, 'border-amber-300 bg-amber-50/40', 'bg-amber-100/70 text-amber-800', 'text-amber-600', 'Nothing waiting — every filled field is validated.'],
  ['missing', 'Missing Information', IcAlert, 'border-rose-300 bg-rose-50/40', 'bg-rose-100/70 text-rose-800', 'text-rose-600', 'Nothing missing.'],
]

function channelLabel(conv) {
  const id = String(conv?.id || ''), ch = String(conv?.channel || '').toLowerCase()
  if (id.startsWith('ig:') || ch.includes('insta')) return ['Meta', 'Instagram']
  if (id.startsWith('fb:') || ch.includes('face') || ch.includes('messenger')) return ['Meta', 'Facebook']
  if (ch.includes('whats') || id.startsWith('wa:')) return ['WhatsApp', '']
  return [conv?.channel || 'Chat', '']
}

/**
 * props:
 *   vals, fs            — LeadPanel ki state (sirf parhi jati hai)
 *   labels              — key → label (LeadPanel FIELD_LABELS)
 *   groups              — default OVERVIEW_GROUPS
 *   onValidate(k)       — LeadPanel ka saveOne(k)
 *   canValidate(k)      — is role ko is field ka section validate karne ki ijazat hai?
 *   onValidateAll(keys) — optional; diya ho to "Save Overview" = shown pending fields validate
 *   conv, header        — { customerName, company, customerId, leadId }
 *   busy                — bulk validate chal raha hai
 */
export default function XvOverview({ vals = {}, fs = {}, labels = {}, groups = OVERVIEW_GROUPS, onValidate, canValidate = () => true, onValidateAll, conv, header = {}, busy = false }) {
  // Har row ko us ke dabbe me daalo, section ki tarteeb barqarar.
  const buckets = { validated: [], pending: [], missing: [] }
  for (const [gid, gname, rows] of groups) {
    const per = { validated: [], pending: [], missing: [] }
    for (const [k, lbl, sub] of rows) {
      const v = sub ? vals[k]?.[sub] : vals[k]
      const status = !hasVal(v) ? 'missing' : fs[k] === 'ok' ? 'validated' : 'pending'
      per[status].push({ id: sub ? `${k}.${sub}` : k, k, label: lbl || labels[k] || k, value: hasVal(v) ? fmt(k, v) : '', state: fs[k] })
    }
    for (const b of Object.keys(per)) if (per[b].length) buckets[b].push([gid, gname, per[b]])
  }
  // Ek field (shipping_address) kai rows me ho sakta hai — bulk ke liye unique keys.
  const pendingKeys = [...new Set(buckets.pending.flatMap(([, , rs]) => rs.map((r) => r.k)))]
  const allowedPending = pendingKeys.filter((k) => canValidate(k))

  const [brand, sub] = channelLabel(conv)
  const H = [
    ['Customer Name', header.customerName || conv?.name || 'Not recorded'],
    ['Company or Organization', header.company || 'Not provided'],
    ['CRM Customer ID', header.customerId || 'Not recorded'],
    ['Lead ID', header.leadId || 'Not recorded'],
  ]

  return (
    <div className="space-y-3" data-xv-overview>
      {/* Header strip */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-indigo-100 bg-indigo-50/60 px-4 py-3">
        <div className="flex items-center gap-2 border-r border-indigo-200 pr-5">
          <span className="text-[17px] font-extrabold tracking-tight text-blue-600">{brand === 'Meta' ? '∞ Meta' : brand}</span>
          {sub && <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-500 ring-1 ring-slate-200">{sub}</span>}
        </div>
        {H.map(([l, v]) => (
          <div key={l} className="min-w-[8.5rem]">
            <div className="text-[12px] font-bold text-slate-700">{l}</div>
            <div className={`text-[13px] ${/^Not (recorded|provided)$/.test(v) ? 'text-slate-400' : 'font-medium text-slate-800'}`}>{v}</div>
          </div>
        ))}
      </div>

      {BOXES.map(([id, title, icon, frame, head, iconCls, empty]) => {
        const secs = buckets[id]
        const n = secs.reduce((a, [, , rs]) => a + rs.length, 0)
        return (
          <section key={id} data-box={id} className={`rounded-xl border-2 ${frame}`}>
            <header className="flex items-center gap-2 px-4 py-2.5">
              <span className={iconCls}>{icon}</span>
              <h3 className="text-[15px] font-bold text-slate-800">{title}</h3>
              <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-bold text-slate-500 ring-1 ring-slate-200">{n}</span>
            </header>
            {/* Apna scroll: max-height + hamesha dikhne wala scrollbar (owner note). */}
            <div data-box-scroll title="Drag the bottom-right corner to resize" className="xv-resize max-h-[340px] overflow-y-scroll px-3 pb-3"
              style={{ scrollbarWidth: 'thin', scrollbarColor: '#94a3b8 transparent', scrollbarGutter: 'stable' }}>
              {!secs.length ? (
                <div className="py-6 text-center text-[13px] text-slate-500">{empty}</div>
              ) : (
                <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(280px,1fr))]">
                  {secs.map(([gid, gname, rows]) => (
                    <div key={gid} className="rounded-lg border border-slate-200 bg-white">
                      <div className={`rounded-t-lg px-3 py-1.5 text-[12.5px] font-bold ${head}`}>{gname}</div>
                      <dl className="divide-y divide-slate-100 px-3">
                        {rows.map((r) => (
                          <div key={r.id} className="grid grid-cols-[minmax(0,42%)_minmax(0,1fr)_auto] items-start gap-2 py-1.5">
                            <dt className="text-[12px] font-semibold text-slate-600">{r.label}</dt>
                            <dd className={`break-words text-[13px] ${r.value ? 'text-slate-800' : 'text-slate-400'}`}>{r.value || '—'}</dd>
                            {id === 'pending' ? (
                              canValidate(r.k) ? (
                                <button data-ov-validate={r.id} onClick={() => onValidate?.(r.k)} disabled={r.state === 'saving' || busy}
                                  title={r.k !== r.id ? 'Validates the whole shipping address' : 'Save this field to the database'}
                                  className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-bold disabled:opacity-60 ${r.state === 'err' ? 'border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100' : 'border-blue-300 bg-white text-blue-700 hover:bg-blue-50'}`}>
                                  {r.state === 'saving' ? 'Saving…' : r.state === 'err' ? 'Retry' : 'Validate'}
                                </button>
                              ) : (
                                <button data-ov-validate={r.id} disabled title="Your role can't validate this"
                                  className="shrink-0 cursor-not-allowed rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-bold text-slate-400">
                                  Validate
                                </button>
                              )
                            ) : <span />}
                          </div>
                        ))}
                      </dl>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        )
      })}

      <div className="flex justify-end">
        {onValidateAll ? (
          <button data-ov-save onClick={() => onValidateAll(allowedPending)} disabled={busy || !allowedPending.length}
            title={allowedPending.length ? `Validate the ${allowedPending.length} field${allowedPending.length === 1 ? '' : 's'} shown under To Be Validated` : 'Nothing to validate — values are edited in the Lead tabs'}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-[13px] font-bold text-white hover:bg-blue-700 disabled:opacity-50">
            {busy ? 'Validating…' : `Save Overview · Validate all shown (${allowedPending.length})`}
          </button>
        ) : (
          <button data-ov-save disabled title="Nothing to save — values are edited in the Lead tabs"
            className="cursor-not-allowed rounded-lg bg-blue-600 px-5 py-2.5 text-[13px] font-bold text-white opacity-50">Save Overview</button>
        )}
      </div>
    </div>
  )
}
