// Address Validation side panel (owner's mockup, 29 Nov 2026).
//
// Opens beside the invoice while the agent types the shipping address. It reads
// the one free-text address box (street, suite, city, state, ZIP, country),
// asks the carrier through Printshop's own Shippo check (the one the Shipments
// screen uses) and offers:
//   - the carrier's corrected address (case, spelling, ZIP+4), when it has one
//   - the address as typed
//   - the customer's saved addresses
// Nothing is saved here. "Use selected address" only writes the box; the agent
// still saves the invoice. Shippo returns one corrected address, not a ranked
// list, so the panel shows that one, never made-up alternatives.
import { useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, CircleAlert, History, Loader2, MapPin, RefreshCw, ShieldCheck, Sparkles, X } from 'lucide-react'
import { printshop } from '../../lib/printshop.js'

const STATES = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO', connecticut: 'CT',
  delaware: 'DE', 'district of columbia': 'DC', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID', illinois: 'IL',
  indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD',
  massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS', missouri: 'MO', montana: 'MT',
  nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY',
  'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA',
  'puerto rico': 'PR', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN',
  texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA', 'west virginia': 'WV',
  wisconsin: 'WI', wyoming: 'WY',
}
const ABBRS = new Set(Object.values(STATES))
const SUFFIX = 'st|street|ave|av|avenue|rd|road|dr|drive|blvd|boulevard|ln|lane|way|ct|court|pl|place|pkwy|parkway|hwy|highway|cir|circle|ter|terrace|trl|trail|loop|sq|square|pike|row|path|walk|xing|crossing|cv|cove|pt|point|aly|alley|expy|fwy|tpke'
const STREET_CITY = new RegExp(`^(.*\\b(?:${SUFFIX})\\.?(?:\\s+(?:n|s|e|w|ne|nw|se|sw|north|south|east|west))?(?:\\s+(?:apt|apartment|suite|ste|unit|bldg|fl|floor|rm|#)\\.?\\s*#?[\\w-]+)?)\\s+([A-Za-z][A-Za-z .'-]*)$`, 'i')

// "1234 Oakridge Ave, Suite 200, Corona, CA, 92882, United States" -> parts.
// Also takes new lines for commas, "CA 92882" together, a full state name and
// no country. Anything it can't place is left blank, so the panel asks for it.
export function parseAddress(text) {
  let s = String(text || '').replace(/\r/g, '').replace(/\n+/g, ', ').replace(/\s+/g, ' ').trim()
  s = s.replace(/[,\s]*(united states( of america)?|u\.?s\.?a\.?|us)\.?\s*$/i, '').trim()
  const out = { street1: '', street2: '', city: '', state: '', zip: '' }
  const z = s.match(/[,\s]*(\d{5})(?:-(\d{4}))?\s*$/)
  if (z) { out.zip = z[2] ? `${z[1]}-${z[2]}` : z[1]; s = s.slice(0, z.index).trim() }
  const st = s.match(/[,\s]+([A-Za-z]{2})\s*,?\s*$/)
  if (st && ABBRS.has(st[1].toUpperCase())) { out.state = st[1].toUpperCase(); s = s.slice(0, st.index).trim() }
  else {
    const low = s.toLowerCase()
    const name = Object.keys(STATES).sort((a, b) => b.length - a.length).find((n) => low.endsWith(n) && /[,\s]$/.test(low.slice(0, low.length - n.length) || ' '))
    if (name) { out.state = STATES[name]; s = s.slice(0, s.length - name.length).trim() }
  }
  s = s.replace(/[,\s]+$/, '')
  const parts = s.split(',').map((p) => p.trim()).filter(Boolean)
  if (parts.length >= 2) {
    out.city = parts.pop()
    out.street1 = parts.shift()
    out.street2 = parts.join(', ')
  } else if (parts.length === 1) {
    // No comma between street and city ("123 Main St Apt 4 Springfield"): split
    // after the last street-type word (and its unit, if any). 30 of 308 saved
    // invoice addresses were written this way.
    const m = parts[0].match(STREET_CITY)
    if (m && /\d/.test(m[1])) { out.street1 = m[1].trim(); out.city = m[2].trim() }
    else out.street1 = parts[0]
  }
  // A first part with no digits before a street that has them = a name line; drop it.
  if (out.street2 && !/\d/.test(out.street1) && /\d/.test(out.street2)) {
    const rest = out.street2.split(',').map((p) => p.trim())
    out.street1 = rest.shift(); out.street2 = rest.join(', ')
  }
  return out
}
export const formatAddress = (a) => [a.street1, a.street2, a.city, a.state, a.zip, 'United States']
  .map((v) => String(v ?? '').trim()).filter(Boolean).join(', ')
const complete = (a) => !!(a.street1 && a.city && a.state && /^\d{5}/.test(a.zip))
const keyOf = (a) => [a.street1, a.street2, a.city, a.state, a.zip].join('|').toLowerCase()
const same = (x, y) => String(x || '').trim().toLowerCase() === String(y || '').trim().toLowerCase()

function Lines({ a, diff }) {
  const mark = (field, v) => (diff && !same(diff[field], v)
    ? <span className="rounded bg-amber-100 px-0.5 font-semibold text-amber-900">{v}</span> : v)
  return (
    <div className="text-[13px] leading-5 text-slate-700">
      <div>{mark('street1', a.street1) || <em className="text-slate-400">Street missing</em>}{a.street2 ? <>, {mark('street2', a.street2)}</> : null}</div>
      <div>
        {a.city ? mark('city', a.city) : <em className="text-slate-400">City missing</em>}, {a.state ? mark('state', a.state) : <em className="text-slate-400">State</em>}{' '}
        {a.zip ? mark('zip', a.zip) : <em className="text-slate-400">ZIP</em>}, United States
      </div>
    </div>
  )
}

function Option({ checked, onPick, badge, badgeTone = 'slate', right, title, children }) {
  const tone = { green: 'bg-emerald-600 text-white', slate: 'bg-slate-100 text-slate-700', amber: 'bg-amber-100 text-amber-800' }[badgeTone]
  return (
    <button type="button" onClick={onPick} aria-pressed={checked}
      className={`flex w-full items-start gap-3 rounded-xl border p-3 text-left transition ${checked ? 'border-emerald-500 bg-emerald-50/70 ring-1 ring-emerald-500' : 'border-slate-200 bg-white hover:border-slate-300'}`}>
      <span className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded border ${checked ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-300 bg-white'}`}>
        {checked && <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5"><path d="M20 6 9 17l-5-5" /></svg>}
      </span>
      <MapPin size={16} className="mt-0.5 shrink-0 text-slate-500" />
      <span className="min-w-0 flex-1">
        <span className="mb-1 flex items-center justify-between gap-2">
          {badge ? <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${tone}`}>{badge}</span> : <span />}
          {right}
        </span>
        {title && <span className="block text-[13px] font-semibold text-slate-900">{title}</span>}
        {children}
      </span>
    </button>
  )
}

export function AddressCheckPanel({ open, value, name, customer, onUse, onClose }) {
  const entered = useMemo(() => parseAddress(value), [value])
  const ready = complete(entered)
  const cache = useRef(new Map())
  const [state, setState] = useState({ status: 'idle', key: '', result: null, error: '' })
  const [pick, setPick] = useState('entered')

  const run = async (force = false) => {
    const k = keyOf(entered)
    if (!force && cache.current.has(k)) { setState({ status: 'done', key: k, result: cache.current.get(k), error: '' }); return }
    setState({ status: 'checking', key: k, result: null, error: '' })
    try {
      const r = await printshop.validateAddress({ name: name || '', ...entered, country: 'US' })
      cache.current.set(k, r)
      setState((cur) => (cur.key === k ? { status: 'done', key: k, result: r, error: '' } : cur))
    } catch (e) {
      setState((cur) => (cur.key === k ? { status: 'error', key: k, result: null, error: e?.message || 'Check failed' } : cur))
    }
  }

  // Ask the carrier once the address is complete and the agent pauses typing.
  // One call per distinct address: the same address again is answered from memory.
  useEffect(() => {
    if (!open || !ready) return
    const k = keyOf(entered)
    if (state.key === k && state.status !== 'idle') return
    const t = setTimeout(() => run(false), 1200)
    return () => clearTimeout(t)
  }, [open, ready, entered]) // eslint-disable-line react-hooks/exhaustive-deps

  const res = state.status === 'done' && state.key === keyOf(entered) ? state.result : null
  const sug = res?.suggested ? { street1: res.suggested.street1 || '', street2: res.suggested.street2 || '', city: res.suggested.city || '', state: res.suggested.state || '', zip: res.suggested.zip || '' } : null
  const differs = !!(sug && ['street1', 'street2', 'city', 'state', 'zip'].some((f) => !same(sug[f], entered[f])))

  // Default choice follows the answer: the carrier's version when it found the address and wrote it differently.
  useEffect(() => { setPick(res?.valid && differs ? 'carrier' : 'entered') }, [res, differs])

  const history = useMemo(() => {
    const seen = new Set([keyOf(entered)])
    return (Array.isArray(customer?.addresses) ? customer.addresses : [])
      .map((a) => ({ type: a.address_type, def: a.is_default, a: { street1: a.line1 || '', street2: a.line2 || '', city: a.city || '', state: a.state || '', zip: a.zipcode || '' } }))
      .filter((h) => h.a.street1 && !seen.has(keyOf(h.a)) && seen.add(keyOf(h.a)))
  }, [customer, entered])

  if (!open) return null
  const chosen = pick === 'carrier' && sug ? sug : pick.startsWith('h:') ? history[+pick.slice(2)]?.a : entered
  const zip4 = !!(sug && /-\d{4}$/.test(sug.zip))
  const res2 = res?.residential === true ? 'Residential' : res?.residential === false ? 'Commercial' : 'Not reported'

  let banner
  if (!ready) banner = { tone: 'amber', icon: <Sparkles size={18} />, h: 'Keep typing the address', p: 'The check starts once street, city, state and ZIP are filled in.' }
  else if (state.status === 'checking') banner = { tone: 'slate', icon: <Loader2 size={18} className="animate-spin" />, h: 'Checking with the carrier…', p: 'Printshop is asking Shippo whether this address is deliverable.' }
  else if (state.status === 'error') banner = { tone: 'red', icon: <CircleAlert size={18} />, h: 'The check did not run', p: state.error }
  else if (res && !res.valid) banner = { tone: 'red', icon: <CircleAlert size={18} />, h: 'The carrier could not find this address', p: 'Check the street number, city and ZIP with the customer before saving.' }
  else if (res && differs) banner = { tone: 'amber', icon: <Sparkles size={18} />, h: 'The carrier suggests a corrected address', p: 'Changed parts are highlighted. Pick the one to use for shipping.' }
  else if (res) banner = { tone: 'green', icon: <CheckCircle2 size={18} />, h: 'The address is deliverable', p: 'The carrier found it exactly as typed.' }
  else banner = { tone: 'slate', icon: <Loader2 size={18} className="animate-spin" />, h: 'Getting ready…', p: '' }
  const toneCls = { amber: 'border-amber-200 bg-amber-50 text-amber-900', green: 'border-emerald-200 bg-emerald-50 text-emerald-900', red: 'border-rose-200 bg-rose-50 text-rose-900', slate: 'border-slate-200 bg-slate-50 text-slate-800' }[banner.tone]

  const Check = ({ ok, children }) => (
    <li className="flex items-start gap-2">
      {ok ? <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-600" /> : <CircleAlert size={16} className="mt-0.5 shrink-0 text-amber-500" />}
      <span>{children}</span>
    </li>
  )

  return (
    <aside role="dialog" aria-label="Address validation"
      className="fixed inset-y-0 right-0 z-[60] flex w-full max-w-[420px] flex-col border-l border-slate-200 bg-white shadow-2xl">
      <header className="flex items-start gap-3 border-b border-slate-100 px-5 pb-4 pt-5">
        <MapPin size={24} className="mt-0.5 shrink-0 text-brand-600" />
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-bold text-slate-900">Address Validation</h2>
          <p className="text-[13px] text-slate-500">Check the shipping address with the carrier before saving.</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close address validation" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"><X size={18} /></button>
      </header>

      <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
        <div className={`flex gap-3 rounded-xl border p-3 ${toneCls}`}>
          <span className="mt-0.5 shrink-0">{banner.icon}</span>
          <div className="min-w-0">
            <p className="text-[13.5px] font-semibold">{banner.h}</p>
            {banner.p && <p className="text-[12.5px] opacity-90">{banner.p}</p>}
          </div>
          {ready && state.status !== 'checking' && (
            <button type="button" onClick={() => run(true)} title="Check again" aria-label="Check again" className="ml-auto self-start rounded-md p-1 hover:bg-black/5"><RefreshCw size={15} /></button>
          )}
        </div>

        <section>
          <h3 className="mb-2 text-[13px] font-bold text-slate-800">Addresses to choose from</h3>
          <div className="space-y-2">
            {sug && res?.valid && differs && (
              <Option checked={pick === 'carrier'} onPick={() => setPick('carrier')} badge="Recommended · carrier's version" badgeTone="green"
                right={zip4 ? <span className="rounded-full border border-emerald-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-emerald-700">ZIP+4</span> : null}
                title={name || null}>
                <Lines a={sug} diff={entered} />
              </Option>
            )}
            <Option checked={pick === 'entered'} onPick={() => setPick('entered')} badge="As typed" title={name || null}
              right={res && !res.valid ? <span className="text-[11px] font-semibold text-rose-600">Not found</span> : res && !differs ? <span className="text-[11px] font-semibold text-emerald-700">Verified</span> : null}>
              <Lines a={entered} />
            </Option>
          </div>
          {res?.messages?.length > 0 && (
            <ul className="mt-2 space-y-1 text-[12px] text-slate-600">
              {res.messages.map((m, i) => <li key={i}>Carrier note: {m}</li>)}
            </ul>
          )}
        </section>

        {res && (
          <section className="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
            <h3 className="mb-2 flex items-center gap-2 text-[13px] font-bold text-slate-800"><ShieldCheck size={16} className="text-brand-600" /> Validation details</h3>
            <ul className="grid grid-cols-1 gap-1.5 text-[12.5px] text-slate-700 sm:grid-cols-2">
              <Check ok={res.valid}>{res.valid ? 'Street address recognized' : 'Street address not found'}</Check>
              <Check ok={res.valid && !differs}>{differs ? 'City, state or ZIP written differently' : 'City, state & ZIP match'}</Check>
              <Check ok={zip4}>{zip4 ? `ZIP+4 found (${sug.zip})` : 'No ZIP+4 returned'}</Check>
              <Check ok={res.residential !== null}>Type: {res2}</Check>
            </ul>
            <p className="mt-2 text-[11px] text-slate-500">Checked with Shippo, the same check Printshop's Shipments screen uses.</p>
          </section>
        )}

        {history.length > 0 && (
          <section>
            <h3 className="mb-2 flex items-center gap-2 text-[13px] font-bold text-slate-800"><History size={16} /> Saved for this customer ({history.length})</h3>
            <div className="space-y-2">
              {history.map((h, i) => (
                <Option key={i} checked={pick === `h:${i}`} onPick={() => setPick(`h:${i}`)}
                  badge={`${h.type === 'billing' ? 'Billing' : 'Shipping'}${h.def ? ' · default' : ''}`}>
                  <Lines a={h.a} />
                </Option>
              ))}
            </div>
          </section>
        )}
      </div>

      <footer className="flex gap-3 border-t border-slate-100 px-5 py-4">
        <button type="button" onClick={onClose} className="flex-1 rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
        <button type="button" disabled={!chosen?.street1}
          onClick={() => { onUse(formatAddress(chosen)); onClose() }}
          className="flex-[1.6] rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50">
          ✓ Use selected address
        </button>
      </footer>
    </aside>
  )
}
