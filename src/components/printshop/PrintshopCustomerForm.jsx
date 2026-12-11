// ============================================================
// Printshop's New Customer screen, inside the lead panel.
//
// A port of decoinks-frontend/src/pages/NewCustomerPage.tsx — the same fields,
// the same validation, the same payload. Submitting it creates a real Printshop
// customer through Printshop's own customers service, which is what turns this
// lead into a customer; the CRM only remembers which customer it became.
//
// Two things are deliberately different, and only these two:
//   · it opens pre-filled from what the chat already told us, so the agent
//     confirms rather than retypes;
//   · once saved it offers "Convert to Quotation", because the agent's next move
//     is the quote and it is one tab away, not one app away.
// ============================================================
import { useEffect, useMemo, useState } from 'react'
import { MapPin, UserRound, Users } from 'lucide-react'
import { Country, State } from 'country-state-city'
import { printshop } from '../../lib/printshop.js'
import { CustomerContactsEditor, contactIsBlank } from './CustomerContactsEditor.jsx'

const SEGMENTS = ['retail', 'reseller', 'corporate', 'non-profit', 'individual']
const TIERS = ['Standard', 'Silver', 'Gold', 'Platinum']

// ── Country / State data (all 250 countries + their states) ──────────────────
const COUNTRIES = Country.getAllCountries()
const COUNTRY_NAMES = COUNTRIES.map((c) => c.name)
const COUNTRY_ALIASES = {
  USA: 'United States', US: 'United States', 'U.S.A.': 'United States', 'U.S.': 'United States',
  UK: 'United Kingdom', UAE: 'United Arab Emirates',
}
const resolveCountry = (v) => (v ? COUNTRY_ALIASES[v] ?? v : '')
const isoForCountry = (name) => COUNTRIES.find((c) => c.name === name)?.isoCode ?? ''
const stateCodeFor = (countryName, val) => {
  if (!val) return ''
  const list = State.getStatesOfCountry(isoForCountry(countryName))
  const hit = list.find((s) => s.isoCode === val || s.name.toLowerCase() === val.toLowerCase())
  return hit ? hit.isoCode : val
}

// ── Validation ──────────────────────────────────────────────────────────────
// Strict rules, but only First Name is required. Every other field is validated
// only when the user has entered something.
const RE_NAME = /^[\p{L}\s'.-]+$/u
const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const RE_ZIP = /^\d{5}$/
const RE_PHONE = /^[\d\s()+-]+$/

function validateCustomer(form, sameAsShipping) {
  const errs = {}
  const val = (k) => (form[k] ?? '').trim()

  const fn = val('first_name')
  if (!fn) errs.first_name = 'First name is required'
  else if (!RE_NAME.test(fn) || fn.length > 50) errs.first_name = 'Letters only, max 50 characters'

  const nameCheck = (k, label) => {
    const v = val(k); if (!v) return
    if (!RE_NAME.test(v) || v.length > 50) errs[k] = `${label} must be letters only (max 50)`
  }
  nameCheck('last_name', 'Last name')

  const cityStateCheck = (k, label) => {
    const v = val(k); if (v && v.length > 100) errs[k] = `${label} is too long (max 100)`
  }
  cityStateCheck('shipping_city', 'City'); cityStateCheck('shipping_state', 'State')
  if (!sameAsShipping) { cityStateCheck('billing_city', 'City'); cityStateCheck('billing_state', 'State') }

  const cn = val('company_name')
  if (cn && (cn.length < 2 || cn.length > 100)) errs.company_name = 'Company name must be 2–100 characters'

  const em = val('email')
  if (em && !RE_EMAIL.test(em)) errs.email = 'Enter a valid email address'

  const phoneCheck = (k) => {
    const v = val(k); if (!v) return
    const digits = v.replace(/\D/g, '')
    if (!RE_PHONE.test(v) || digits.length < 7 || digits.length > 15)
      errs[k] = 'Enter a valid phone number (7–15 digits)'
  }
  phoneCheck('company_phone_number'); phoneCheck('mobile_number'); phoneCheck('whatsapp_number')

  const zipCheck = (k) => {
    const v = val(k); if (!v) return
    if (!RE_ZIP.test(v)) errs[k] = 'ZIP code must be exactly 5 digits'
  }
  zipCheck('shipping_zipcode'); if (!sameAsShipping) zipCheck('billing_zipcode')

  const lenCheck = (k) => {
    const v = val(k); if (v && v.length > 100) errs[k] = 'Address is too long (max 100 characters)'
  }
  lenCheck('shipping_line1'); lenCheck('shipping_line2')
  if (!sameAsShipping) { lenCheck('billing_line1'); lenCheck('billing_line2') }

  return errs
}

const EMPTY_FORM = {
  first_name: '', middle_name: '', last_name: '', external_customer_number: '',
  company_name: '', email: '',
  company_phone_number: '', whatsapp_number: '', mobile_number: '',
  preferred_language: 'en', customer_segment: 'retail', tier: 'Standard',
  shipping_contact_person: '',
  shipping_line1: '', shipping_line2: '', shipping_city: '', shipping_state: '',
  shipping_zipcode: '', shipping_country: 'United States',
  billing_contact_person: '',
  billing_line1: '', billing_line2: '', billing_city: '', billing_state: '',
  billing_zipcode: '', billing_country: 'United States',
}

// What the chat already told us, in the form's own field names. The agent
// confirms it; nothing is saved to Printshop until they press Save.
function seedFromPrefill(p = {}) {
  const parts = String(p.customer_name || '').trim().split(/\s+/).filter(Boolean)
  const country = resolveCountry(p.shipping_country) || 'United States'
  return {
    ...EMPTY_FORM,
    first_name: parts[0] || '',
    last_name: parts.length > 1 ? parts.slice(1).join(' ') : '',
    company_name: p.company_name || '',
    email: p.billing_email || '',
    company_phone_number: p.contact_number || '',
    whatsapp_number: p.whatsapp || '',
    shipping_city: p.shipping_city || '',
    shipping_state: stateCodeFor(country, p.shipping_state) || '',
    shipping_zipcode: p.zip_code || '',
    shipping_country: country,
    billing_country: country,
  }
}

export function PrintshopCustomerForm({ conversationId, prefill, existingCustomer, onSaved, onConvertToQuote, notify }) {
  const [saving, setSaving] = useState(false)
  const [sameAsShipping, setSameAsShipping] = useState(false)
  const [form, setForm] = useState(() => seedFromPrefill(prefill))
  const [contacts, setContacts] = useState([])
  const [errors, setErrors] = useState({})
  const [saved, setSaved] = useState(existingCustomer || null)
  // The same-name customer a refused Save collided with — usually this very
  // buyer ordering again, so the agent is offered to link rather than re-create.
  const [onFile, setOnFile] = useState(null)
  const set =(key, value) => setForm((v) => ({ ...v, [key]: value }))

  // A conversation that already produced a customer shows that customer, not a
  // blank form — the agent should see what Printshop holds, and can still edit
  // and re-save it.
  useEffect(() => {
    if (!existingCustomer) return
    const c = existingCustomer
    const addrs = Array.isArray(c.addresses) ? c.addresses : []
    const ship = addrs.find((a) => a.address_type === 'shipping') || {}
    const bill = addrs.find((a) => a.address_type === 'billing') || {}
    const shipCountry = resolveCountry(ship.country) || 'United States'
    const billCountry = resolveCountry(bill.country) || 'United States'
    setSaved(c)
    setSameAsShipping(!!c.same_as_shipping)
    setForm({
      ...EMPTY_FORM,
      first_name: c.first_name || String(c.name || '').split(/\s+/)[0] || '',
      middle_name: c.middle_name || '',
      last_name: c.last_name || '',
      external_customer_number: c.external_customer_number || '',
      company_name: c.company_name || c.company || '',
      email: c.email || '',
      company_phone_number: c.company_phone_number || c.phone || '',
      mobile_number: c.mobile_number || '',
      whatsapp_number: c.whatsapp || '',
      preferred_language: c.preferred_language || 'en',
      customer_segment: c.customer_segment || 'retail',
      tier: c.tier || 'Standard',
      shipping_contact_person: ship.contact_person || '',
      shipping_line1: ship.line1 || '', shipping_line2: ship.line2 || '',
      shipping_city: ship.city || '', shipping_state: stateCodeFor(shipCountry, ship.state) || '',
      shipping_zipcode: ship.zipcode || '', shipping_country: shipCountry,
      billing_contact_person: bill.contact_person || '',
      billing_line1: bill.line1 || '', billing_line2: bill.line2 || '',
      billing_city: bill.city || '', billing_state: stateCodeFor(billCountry, bill.state) || '',
      billing_zipcode: bill.zipcode || '', billing_country: billCountry,
    })
    setContacts(Array.isArray(c.contacts) ? c.contacts.map((x) => ({
      first_name: x.first_name ?? '', middle_name: x.middle_name ?? '', last_name: x.last_name ?? '',
      job_title: x.job_title ?? '', email: x.email ?? '', phone: x.phone ?? '',
      mobile_number: x.mobile_number ?? '', whatsapp: x.whatsapp ?? '',
      is_primary: !!x.is_primary, notes: x.notes ?? '',
    })) : [])
  }, [existingCustomer])

  const save = async ({ allowDuplicate = false } = {}) => {
    const errs = validateCustomer(form, sameAsShipping)
    if (Object.keys(errs).length) {
      setErrors(errs)
      notify?.('Please fix the highlighted fields', 'error')
      return
    }
    setErrors({})
    setSaving(true)
    try {
      // When "Same as Shipping" is ticked, billing mirrors the shipping address.
      const billing = sameAsShipping
        ? { contact_person: form.shipping_contact_person, line1: form.shipping_line1, line2: form.shipping_line2,
            city: form.shipping_city, state: form.shipping_state, zipcode: form.shipping_zipcode, country: form.shipping_country }
        : { contact_person: form.billing_contact_person, line1: form.billing_line1, line2: form.billing_line2,
            city: form.billing_city, state: form.billing_state, zipcode: form.billing_zipcode, country: form.billing_country }
      const addresses = [
        { address_type: 'shipping', contact_person: form.shipping_contact_person,
          line1: form.shipping_line1, line2: form.shipping_line2,
          city: form.shipping_city, state: form.shipping_state, zipcode: form.shipping_zipcode,
          country: form.shipping_country, is_default: true },
        { address_type: 'billing', ...billing, is_default: true },
      ].filter((a) => a.line1 || a.city || a.state || a.zipcode || a.contact_person)
      const payload = {
        name: [form.first_name, form.middle_name, form.last_name].filter(Boolean).join(' '),
        first_name: form.first_name, middle_name: form.middle_name || null, last_name: form.last_name || null,
        external_customer_number: form.external_customer_number || null,
        contacts: contacts.filter((c) => !contactIsBlank(c)).map((c) => ({
          first_name: c.first_name || null, middle_name: c.middle_name || null, last_name: c.last_name || null,
          job_title: c.job_title || null, email: c.email || null, phone: c.phone || null,
          mobile_number: c.mobile_number || null, whatsapp: c.whatsapp || null,
          is_primary: c.is_primary, notes: c.notes || null,
        })),
        company_name: form.company_name || null, email: form.email || null,
        company_phone_number: form.company_phone_number || null,
        phone: form.company_phone_number || null, whatsapp: form.whatsapp_number || null,
        mobile_number: form.mobile_number || null, preferred_language: form.preferred_language,
        customer_segment: form.customer_segment, tier: form.tier,
        same_as_shipping: sameAsShipping, addresses,
        ...(allowDuplicate ? { allow_duplicate_name: true } : {}),
      }
      const customer = await printshop.customers.create(conversationId, payload)
      setOnFile(null)
      setSaved(customer)
      onSaved?.(customer)
      notify?.(`Customer ${customer.customer_number} created in Printshop`, 'success')
    } catch (e) {
      if (e?.status === 409 && e?.data?.existing) setOnFile(e.data.existing)
      notify?.(e?.message || 'Customer could not be created', 'error')
    } finally { setSaving(false) }
  }

  const linkExisting = async () => {
    setSaving(true)
    try {
      const customer = await printshop.customers.link(conversationId, onFile.id)
      setOnFile(null)
      setSaved(customer)
      onSaved?.(customer)
      notify?.(`This chat is now linked to ${customer.customer_number}`, 'success')
    } catch (e) {
      notify?.(e?.message || 'Could not link the customer', 'error')
    } finally { setSaving(false) }
  }

  const field = (label, key, type = 'text', maxLength, numeric = false) => (
    <div className="al-field"><label>{label}</label>
      <input className="al-input" type={type} maxLength={maxLength} inputMode={numeric ? 'numeric' : undefined}
        value={form[key]} onChange={(e) => set(key, numeric ? e.target.value.replace(/\D/g, '') : e.target.value)}
        aria-invalid={!!errors[key]} style={errors[key] ? { borderColor: '#dc2626' } : undefined} />
      {errors[key] && <span style={{ color: '#dc2626', fontSize: 12, marginTop: 4, display: 'block' }}>{errors[key]}</span>}
    </div>
  )

  // Billing field: when "Same as Shipping" is on, it shows the shipping value
  // (read-only) so the user sees exactly what will be saved.
  const billingField = (label, key, maxLength, numeric = false) => {
    const shipKey = key.replace('billing_', 'shipping_')
    const value = sameAsShipping ? form[shipKey] : form[key]
    return <div className="al-field"><label>{label}</label>
      <input className="al-input" value={value} disabled={sameAsShipping} maxLength={maxLength}
        inputMode={numeric ? 'numeric' : undefined}
        onChange={(e) => set(key, numeric ? e.target.value.replace(/\D/g, '') : e.target.value)}
        aria-invalid={!sameAsShipping && !!errors[key]}
        style={sameAsShipping ? { background: '#f1f5f9', color: '#64748b', cursor: 'not-allowed' }
          : errors[key] ? { borderColor: '#dc2626' } : undefined} />
      {!sameAsShipping && errors[key] && <span style={{ color: '#dc2626', fontSize: 12, marginTop: 4, display: 'block' }}>{errors[key]}</span>}
    </div>
  }

  const mutedStyle = { background: '#f1f5f9', color: '#64748b', cursor: 'not-allowed' }

  const countrySelect = (key) => {
    const mirror = key.startsWith('billing_') && sameAsShipping
    const value = mirror ? form[key.replace('billing_', 'shipping_')] : form[key]
    const stateKey = key.replace('country', 'state')
    const options = value && !COUNTRY_NAMES.includes(value) ? [value, ...COUNTRY_NAMES] : COUNTRY_NAMES
    return <div className="al-field"><label>Country</label>
      <select className="al-input" value={value} disabled={mirror}
        onChange={(e) => { set(key, e.target.value); set(stateKey, '') }}
        style={mirror ? mutedStyle : undefined}>
        {options.map((c) => <option key={c} value={c}>{c}</option>)}
      </select></div>
  }

  const stateSelect = (key) => {
    const mirror = key.startsWith('billing_') && sameAsShipping
    const shipKey = key.replace('billing_', 'shipping_')
    const countryKey = key.replace('state', 'country')
    const shipCountryKey = countryKey.replace('billing_', 'shipping_')
    const value = mirror ? form[shipKey] : form[key]
    const countryVal = mirror ? form[shipCountryKey] : form[countryKey]
    const states = State.getStatesOfCountry(isoForCountry(countryVal))
    if (!states.length) {
      return <div className="al-field"><label>State</label>
        <input className="al-input" value={value} disabled={mirror} onChange={(e) => set(key, e.target.value)}
          aria-invalid={!mirror && !!errors[key]}
          style={mirror ? mutedStyle : errors[key] ? { borderColor: '#dc2626' } : undefined} />
        {!mirror && errors[key] && <span style={{ color: '#dc2626', fontSize: 12, marginTop: 4, display: 'block' }}>{errors[key]}</span>}
      </div>
    }
    const options = value && !states.some((s) => s.isoCode === value)
      ? [{ isoCode: value, name: value }, ...states] : states
    return <div className="al-field"><label>State</label>
      <select className="al-input" value={value} disabled={mirror} onChange={(e) => set(key, e.target.value)}
        style={mirror ? mutedStyle : undefined}>
        <option value="">Select state…</option>
        {options.map((s) => <option key={s.isoCode} value={s.isoCode}>{s.isoCode} — {s.name}</option>)}
      </select></div>
  }

  const segmentOptions = useMemo(() => Array.from(new Set([...SEGMENTS, form.customer_segment].filter(Boolean))), [form.customer_segment])
  const tierOptions = useMemo(() => Array.from(new Set([...TIERS, form.tier].filter(Boolean))), [form.tier])

  return <div className="ncust-page ps-embedded">
    <div className="ncust-header">
      <div>
        <h2 className="ns-page-title">{saved ? 'Customer' : 'New Customer'}</h2>
        <p style={{ fontSize: 12, color: '#64748b', margin: '4px 0 0' }}>
          {saved
            ? <>Saved in Printshop as <strong>{saved.customer_number}</strong>. Edit and save again to update.</>
            : 'Filled in from this chat. Check it, then save — this is what turns the lead into a customer.'}
        </p>
      </div>
      <div className="ns-header-actions">
        <button className="lb-action-btn lb-action-primary" disabled={saving} onClick={() => save()}>
          {saving ? 'Saving…' : saved ? 'Save Changes' : 'Save Customer'}
        </button>
      </div>
    </div>

    {onFile && !saved && (
      <div style={{ margin: '12px 0', padding: '12px 14px', border: '1px solid #fcd34d', background: '#fffbeb', borderRadius: 8, fontSize: 13, color: '#78350f' }}>
        <strong>{onFile.customer_number}</strong> is already on file as “{onFile.name}”. If this is the same
        buyer ordering again, link this chat to them — no new customer is needed.
        <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
          <button type="button" className="lb-action-btn lb-action-primary" disabled={saving} onClick={linkExisting}>
            Link this chat to {onFile.customer_number}
          </button>
          <button type="button" className="lb-action-btn" disabled={saving} onClick={() => save({ allowDuplicate: true })}>
            Different person — save as new
          </button>
        </div>
      </div>
    )}

    <div className="ncust-grid">
      <div className="ncust-col">
        <section className="al-panel al-section"><div className="al-section-header"><UserRound size={16} /><h4>Customer Profile</h4></div><div className="ncust-section-body">
          <div className="al-field-row">{field('First Name *', 'first_name')}{field('Middle Name', 'middle_name')}{field('Last Name', 'last_name')}</div>
          <div className="al-field-row">{field('Company Name', 'company_name')}{field('External Customer Number', 'external_customer_number', 'text', 50)}</div>
          {field('Email Address', 'email', 'email')}
          <div className="al-field-row">{field('Company Phone', 'company_phone_number', 'tel')}{field('Mobile Number', 'mobile_number', 'tel')}</div>
          {field('WhatsApp Number', 'whatsapp_number', 'tel')}
          <div className="al-field-row">
            <div className="al-field"><label>Preferred Language</label><select className="al-input" value={form.preferred_language} onChange={(e) => set('preferred_language', e.target.value)}><option value="en">English</option><option value="es">Spanish</option></select></div>
            <div className="al-field"><label>Customer Segment</label><select className="al-input" value={form.customer_segment} onChange={(e) => set('customer_segment', e.target.value)}>{segmentOptions.map((x) => <option key={x}>{x}</option>)}</select></div>
          </div>
          <div className="al-field"><label>Loyalty Tier</label><select className="al-input" value={form.tier} onChange={(e) => set('tier', e.target.value)}>{tierOptions.map((x) => <option key={x}>{x}</option>)}</select></div>
        </div></section>
      </div>
      <div className="ncust-col"><section className="al-panel al-section"><div className="al-section-header"><MapPin size={16} /><h4>Addresses</h4></div><div className="ncust-section-body">
        <h5>Shipping Address</h5>
        {field('Contact Person (Ship to / Attn)', 'shipping_contact_person', 'text', 160)}
        {field('Address Line 1', 'shipping_line1')}
        {field('Address Line 2', 'shipping_line2')}
        <div className="al-field-row">{field('City', 'shipping_city')}{stateSelect('shipping_state')}</div>
        <div className="al-field-row">{field('ZIP Code', 'shipping_zipcode', 'text', 5, true)}{countrySelect('shipping_country')}</div>
        <h5 style={{ marginTop: 20 }}>Billing Address</h5>
        <label className="ncust-check-opt" style={{ margin: '4px 0 12px' }}>
          <input type="checkbox" checked={sameAsShipping} onChange={(e) => setSameAsShipping(e.target.checked)} />
          <span className="ncust-check-box" />
          Same as Shipping Address
        </label>
        {billingField('Contact Person (Bill to / Attn)', 'billing_contact_person', 160)}
        {billingField('Address Line 1', 'billing_line1')}
        {billingField('Address Line 2', 'billing_line2')}
        <div className="al-field-row">{billingField('City', 'billing_city')}{stateSelect('billing_state')}</div>
        <div className="al-field-row">{billingField('ZIP Code', 'billing_zipcode', 5, true)}{countrySelect('billing_country')}</div>
      </div></section></div>
    </div>

    <section className="al-panel al-section" style={{ marginTop: 20 }}>
      <div className="al-section-header"><Users size={16} /><h4>Contacts</h4></div>
      <CustomerContactsEditor value={contacts} onChange={setContacts} />
    </section>

    {/* The agent's next move. In Printshop this means leaving the customer
        screen and opening a new quote; here it is the tab next door, already
        filled from this customer. */}
    {saved && (
      <div className="ncust-header" style={{ marginTop: 16, justifyContent: 'flex-end' }}>
        <button type="button" className="lb-action-btn lb-action-primary" onClick={() => onConvertToQuote?.(saved)}>
          Convert to Quotation →
        </button>
      </div>
    )}
  </div>
}
