// ============================================================
// Printshop, from the browser. Everything goes through the CRM's own backend
// (/api/printshop/*), which holds the service credential — the agent's browser
// never sees it and never talks to Printshop directly.
// ============================================================
import { api } from './api.js'

const enc = encodeURIComponent

// ── Payment methods — ONE list for the extended-view Quote and Invoice forms ──
// Stored as lowercase codes (Printshop's invoice service keeps these). Older docs
// hold mixed-case values ("Stripe", "Bank Transfer", "Cash App"); paymentMethodCode
// maps them onto the right option so a saved doc shows the method it was saved with.
export const PAYMENT_METHODS = [
  ['stripe', 'Card / Online (Stripe)'],
  ['zelle', 'Zelle'],
  ['paypal', 'PayPal'],
  ['cashapp', 'Cash App'],
  ['bank_transfer', 'Bank Transfer'],
  ['cash', 'Cash'],
  ['other', 'Other'],
]
const PM_EXTRA_LABELS = { shopify: 'Shopify', deposit: 'Deposit', check: 'Check' }
const PM_ALIASES = {
  stripe: 'stripe', card: 'stripe', credit_card: 'stripe', card_online: 'stripe', online: 'stripe',
  zelle: 'zelle', paypal: 'paypal',
  cashapp: 'cashapp', cash_app: 'cashapp',
  bank_transfer: 'bank_transfer', bank: 'bank_transfer', ach: 'bank_transfer', wire: 'bank_transfer',
  cash: 'cash', other: 'other',
  shopify: 'shopify', deposit: 'deposit', check: 'check', cheque: 'check',
}
/** Any stored payment-method spelling → its lowercase code (unknown values come back unchanged). */
export function paymentMethodCode(v) {
  const raw = String(v ?? '').trim()
  if (!raw) return ''
  const key = raw.toLowerCase().replace(/\(.*?\)/g, '').replace(/[\s/-]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '')
  return PM_ALIASES[key] ?? raw
}
/** A code's display label; anything that is not a code is shown exactly as stored. */
export function paymentMethodLabel(v) {
  const raw = String(v ?? '').trim()
  if (!raw) return ''
  const hit = PAYMENT_METHODS.find(([code]) => code === raw)
  return hit ? hit[1] : (PM_EXTRA_LABELS[raw] || raw)
}
/**
 * Quotations only: PrintShop's own quotation screen stores and prints the method
 * as a mixed-case label ("Bank Transfer", "Stripe", "Cash App"), so a quote is saved
 * with that label. Invoices keep the lowercase codes.
 */
const PM_QUOTE_LABELS = { stripe: 'Stripe', zelle: 'Zelle', paypal: 'PayPal', cashapp: 'Cash App', bank_transfer: 'Bank Transfer', cash: 'Cash', other: 'Other' }
export const paymentMethodForQuote = (v) => PM_QUOTE_LABELS[paymentMethodCode(v)] || v
/** Is this value one of the shared list's codes? (else the select shows it as an extra option) */
export const isPaymentMethodCode = (v) => PAYMENT_METHODS.some(([code]) => code === v)

// ── PrintShop images ──
// PrintShop image URLs are relative (/storage/...). When one cannot be loaded,
// show a neutral placeholder instead of the browser's broken-image icon.
export const PS_IMG_PLACEHOLDER = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">'
  + '<rect width="64" height="64" rx="8" fill="#f1f5f9"/>'
  + '<path d="M14 46l12-13 9 9 6-6 9 10" fill="none" stroke="#94a3b8" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>'
  + '<circle cx="23" cy="22" r="4.5" fill="#94a3b8"/></svg>')
/** onError for any <img> of a PrintShop image — swaps in the placeholder once. */
// Keyed on the URL that failed, not a one-shot flag: a reused <img> whose src
// later changes to another broken URL falls back again; the placeholder itself
// failing never loops.
export function psImgFallback(e) {
  const el = e?.currentTarget
  if (!el) return
  const failed = el.getAttribute('src') || ''
  if (!failed || failed === PS_IMG_PLACEHOLDER) return
  el.dataset.psFallback = failed
  el.removeAttribute('srcset')
  el.src = PS_IMG_PLACEHOLDER
}

export const printshop = {
  /** Is the bridge configured at all? The panel disables Submit if not. */
  health: () => api.get('/api/printshop/health'),

  /** What this conversation is linked to, plus the values to open the form with. */
  lead: (conversationId) => api.get(`/api/printshop/lead/${enc(conversationId)}`),

  /** Printshop shipments for this conversation's customer, newest first, with tracking links. */
  shipments: (conversationId) => api.get(`/api/printshop/shipments/${enc(conversationId)}`).then((r) => r.data),

  /** Ask the carrier for one shipment's latest status now (Printshop's own Shippo refresh). */
  /** Carrier check of a ship-to address (Printshop's Shippo validation). Advisory, saves nothing. */
  validateAddress: (address) => api.post('/api/printshop/address/validate', address).then((r) => r.data),

  refreshShipment: (shipmentId) => api.post(`/api/printshop/shipments/${enc(shipmentId)}/track`, {}).then((r) => r.data),

  /**
   * The prefill again, this time counting what the panel is holding unsaved —
   * what "Extract" just read out of the chat. The mapping stays on the server.
   */
  prefill: (conversationId, overlay) =>
    api.post(`/api/printshop/lead/${enc(conversationId)}/prefill`, { overlay })
      .then((r) => r.prefill),

  /**
   * Printshop ki ghanti — wahi khabrein jo Printshop apne app me dikhata hai:
   * payment aayi, parcel chala, pahunch gaya, label atka, naya claim.
   *
   * CRM ka apna koi nizam nahi; shakhs ki pehchan us ke email se hoti hai, is
   * liye agent ko Printshop me alag se login nahi karna parta.
   */
  /** Is customer ki aayi hui raqmein — Receipt tab. Nayi pehle. */
  // { payments, waiting, can_link } — waiting = bina customer wali payments, is chat ke saath tol kar.
  receipts: (conversationId) => api.get(`/api/printshop/receipts/${enc(conversationId)}`)
    .then((r) => ({ payments: r.data?.payments || [], waiting: r.data?.waiting || [], can_link: Boolean(r.data?.can_link) })),
  linkPayment: (conversationId, paymentId) => api.post(`/api/printshop/receipts/${enc(conversationId)}/link`, { payment_id: paymentId }).then((r) => r.data),
  unlinkPayment: (conversationId, paymentId) => api.post(`/api/printshop/receipts/${enc(conversationId)}/unlink`, { payment_id: paymentId }).then((r) => r.data),

  notifications: {
    list: (limit = 20) => api.get(`/api/printshop/notifications?limit=${limit}`),
    read: (id) => api.post(`/api/printshop/notifications/${enc(id)}/read`, {}),
    readAll: () => api.post('/api/printshop/notifications/read-all', {}),
    // The Notifications page (pages/Notifications.jsx) — PrintShop's own feed, filters and read/unread.
    feed: (params = {}) => {
      const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString()
      return api.get(`/api/printshop/notifications/feed${qs ? `?${qs}` : ''}`)
    },
    markRead: (ids) => api.post('/api/printshop/notifications/read', { ids }),
    markUnread: (ids) => api.post('/api/printshop/notifications/unread', { ids }),
    order: (orderId) => api.get(`/api/printshop/notifications/order/${enc(orderId)}`).then((r) => r.data),
  },

  customers: {
    search: (q) => api.get(`/api/printshop/customers?search=${enc(q || '')}`).then((r) => r.data || []),
    get: (id) => api.get(`/api/printshop/customers/${enc(id)}`).then((r) => r.data),
    create: (conversationId, payload) =>
      api.post(`/api/printshop/customers/${enc(conversationId)}`, payload).then((r) => r.data),
    /** Create a customer with no chat behind it — the sidebar Payment Link page.
     *  Rejects (409) with `{ error, existing }` when the name is already on file. */
    createStandalone: (payload) =>
      api.post('/api/printshop/customers', payload).then((r) => r.data),
    /** A repeat buyer: point this chat at the customer already on file. */
    link: (conversationId, customerId) =>
      api.post(`/api/printshop/customers/${enc(conversationId)}/link`, { customer_id: customerId }).then((r) => r.data),
    /** Give the customer the address Printshop requires before a document (customer_address_required).
     *  { shipping, billing, billing_same_as_shipping } → { added, missing_after }; 422 carries Printshop's message. */
    addAddresses: (customerId, payload) =>
      api.post(`/api/printshop/customers/${enc(customerId)}/addresses`, payload).then((r) => r.data),
    /** The address on the customer's latest invoice (else quotation), to prefill that dialog. */
    addressHint: (customerId) =>
      api.get(`/api/printshop/customers/${enc(customerId)}/address-hint`).then((r) => r.data || null),
  },

  quotations: {
    create: (conversationId, payload) =>
      api.post(`/api/printshop/quotations/${enc(conversationId)}`, payload).then((r) => r.data),
    get: (id) => api.get(`/api/printshop/quotations/${enc(id)}`).then((r) => r.data),
    setStatus: (id, status) =>
      api.patch(`/api/printshop/quotations/${enc(id)}/status`, { status }).then((r) => r.data),
  },

  invoices: {
    create: (conversationId, payload) =>
      api.post(`/api/printshop/invoices/${enc(conversationId)}`, payload).then((r) => r.data),
    get: (id) => api.get(`/api/printshop/invoices/${enc(id)}`).then((r) => r.data),
    setStatus: (id, status) =>
      api.patch(`/api/printshop/invoices/${enc(id)}/status`, { status }).then((r) => r.data),
    // The invoice's payment link — read the current one, or make/finalise it.
    paymentLink: (id) => api.get(`/api/printshop/invoices/${enc(id)}/payment-link`).then((r) => r.data),
    makePaymentLink: (id) => api.post(`/api/printshop/invoices/${enc(id)}/payment-link`, {}).then((r) => r.data),
    // Existing received payments → this invoice (Printshop's Multiple Payments; the
    // chosen ones together must equal the invoice total to the cent).
    linkablePayments: (id) => api.get(`/api/printshop/invoices/${enc(id)}/linkable-payments`).then((r) => r.data),
    linkPayments: (id, paymentIds) =>
      api.post(`/api/printshop/invoices/${enc(id)}/payments`, { payment_ids: paymentIds }).then((r) => r.data),
  },

  /** Advance / direct payment links — the same as Printshop's Generate Payment
   *  Link screen: fixed amount, recorded against the customer, paid via Stripe. */
  paymentLinks: {
    createAdvance: (payload) => api.post('/api/printshop/payment-links/advance', payload).then((r) => r.data),
    listAdvance: (customerId) => api.get(`/api/printshop/payment-links/advance?customer_id=${enc(customerId)}`).then((r) => r.data || []),
  },

  /** Shipping Planner: one row per sales order made from the CRM. `list` is every row
   *  with its dynamic priority; `save` stores the mandatory popup's answer. */
  planner: {
    list: () => api.get('/api/printshop/planner'),
    save: (orderId, body) => api.put(`/api/printshop/planner/${enc(orderId)}`, body).then((r) => r.data),
  },

  orders: {
    fromInvoice: (conversationId, invoiceId, orderType, extra = {}) =>
      api.post(`/api/printshop/orders/${enc(conversationId)}/from-invoice/${enc(invoiceId)}`, { order_type: orderType, ...extra }).then((r) => r.data),
    // Payments with money left and no sales order yet (this customer's first), and Printshop's own pick.
    openPayments: (customerId) =>
      api.get(`/api/printshop/order-payments/open?customer_id=${enc(customerId || '')}`).then((r) => r.data || []),
    recommendPayment: (params) =>
      api.get(`/api/printshop/order-payments/recommend?${new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString()}`)
        .then((r) => r.data?.recommended || null),
    create: (conversationId, payload) =>
      api.post(`/api/printshop/orders/${enc(conversationId)}`, payload).then((r) => r.data),
    get: (id) => api.get(`/api/printshop/orders/${enc(id)}`).then((r) => r.data),
    setStatus: (id, status) =>
      api.patch(`/api/printshop/orders/${enc(id)}/status`, { status }).then((r) => r.data),
    artworks: (id) => api.get(`/api/printshop/order-artworks/${enc(id)}`).then((r) => r.data || []),
    addArtwork: (id, payload) => api.post(`/api/printshop/order-artworks/${enc(id)}`, payload).then((r) => r.data),
    removeArtwork: (id, artworkId) => api.del(`/api/printshop/order-artworks/${enc(id)}/${enc(artworkId)}`).then((r) => r.data),
  },

  /** Store a per-line image (base64 data URL) and get back its URL — what the
   *  order form's artwork/mockup cells use, mirroring Printshop's own upload. */
  uploadImage: (dataBase64, fileName) =>
    api.post('/api/printshop/upload-image', { dataBase64, fileName }).then((r) => r.data),

  /** BlankTex styles, in the shape Printshop's quote form expects. */
  catalog: {
    search: (q) => api.get(`/api/catalog/styles?search=${enc(q || '')}&limit=50`)
      .then((r) => (r.styles || r.data || r || []).map(normStyle)),
    // Ek style ki tafseel ek hi baar laayi jaati hai.
    //
    // Agent aksar kai rows par WAHI style (DG001) chunta hai, aur har chunav par
    // ek naya call jaata tha. Browser ek host par 6 se zyada connection nahi
    // kholta, isliye teen-chaar rows ke baad picker "load" par atak jaata tha.
    // Style ki tafseel badalti nahi, isliye yaad rakhna mehfooz hai — aur jab do
    // rows ek saath maangein to dono ko ek hi chalti hui request mil jaati hai.
    get: (id) => {
      const key = String(id)
      if (styleCache.has(key)) return Promise.resolve(styleCache.get(key))
      if (styleInFlight.has(key)) return styleInFlight.get(key)
      const call = api.get(`/api/catalog/styles/${enc(key)}`).then(normStyle)
        .then((style) => { styleCache.set(key, style); return style })
        .finally(() => styleInFlight.delete(key))
      styleInFlight.set(key, call)
      return call
    },
    /** Catalogue badle to ye saaf kar dena. */
    forget: () => { styleCache.clear(); styleInFlight.clear() },
  },
}

// Size ka naam customer jaise likhta hai aur catalogue jaise rakhta hai — dono
// aksar alag hote hain. Catalogue "XXXL" likhta hai, customer "3XL" ya "XXXL";
// catalogue "L", customer "Large" ya "Adult L". Pehle seedha string milaya jata
// tha, isliye size match hi nahi hota aur row "Custom..." par gir jaati thi —
// agent ko har row par haath se size bharna padta tha.
//
// Yahan dono taraf ko EK shakal par laate hain, phir milate hain. Catalogue ka
// naam hi asli rehta hai; ye sirf pehchanne ka tarika hai.
// Catalogue ke paas size ka ek hi naam hota hai; customer aur AI dono kuch bhi
// likh sakte hain. Catalogue "XXXL" rakhta hai, saamne se "3XL" / "xxxl" /
// "3X-Large" aa sakta hai; catalogue "L" rakhta hai, saamne se "Large" /
// "Adult Large" / "LG". Pehle seedha string milaya jata tha, isliye size match
// hi nahi hota tha aur row "Custom..." par gir jaati thi.
//
// Yahan dono taraf ko EK shakal par laate hain, phir milate hain. Catalogue ka
// apna naam hi asli rehta hai — ye sirf pehchanne ka tarika hai.
//
// Catalogue me ye size hain: XS S M L XL XXL XXXL XXXXL XXXXXL, OS, NB,
// 0/3M 3/6M 6/9M, aur 90-130 (kids). Isliye "3XL" ko "XXXL" banana zaroori hai,
// ulta nahi.
const SIZE_WORDS = {
  XSMALL: 'XS', EXTRASMALL: 'XS', XS: 'XS',
  SMALL: 'S', SM: 'S', S: 'S',
  MEDIUM: 'M', MED: 'M', M: 'M',
  LARGE: 'L', LG: 'L', L: 'L',
  XLARGE: 'XL', EXTRALARGE: 'XL', XLG: 'XL', XL: 'XL', '1X': 'XL', '1XL': 'XL',
  ONESIZE: 'OS', ONESIZEFITSALL: 'OS', OSFA: 'OS', FREESIZE: 'OS', OS: 'OS',
  NEWBORN: 'NB', NB: 'NB',
}
// Aage lage hue lafz jo size nahi batate.
const SIZE_NOISE = /^(ADULT|ADULTS|MENS|MEN|WOMENS|WOMEN|LADIES|UNISEX|REGULAR|STANDARD)/

// Youth/kids ki apni ladder hai: 2T 3T 4T 5T, YS YM YL YXL.
// Ise adult se milane ki koshish kabhi nahi karni — "Youth Small" ko "S" maan
// lena adult Small bhej dega: galat size, galat SKU, galat daam. Isliye youth
// hamesha "Y" ke saath apni jagah rehta hai.
const YOUTH_PREFIXES = ['YOUTH', 'JUNIORS', 'JUNIOR', 'KIDS', 'GIRLS', 'BOYS', 'YTH', 'KID', 'GIRL', 'BOY', 'JR']
const YOUTH_DIRECT = { YS: 'YS', YM: 'YM', YL: 'YL', YXL: 'YXL', YXS: 'YXS' }
// Prefix hatane ke baad jo bacha, wo tabhi size hai jab in me se ho. Warna
// "Junior S" ko "JUNIORS" (plural) samajh liya jata, ya "JuniorSmall" ka "MALL"
// bhi size lagne lagta.
const ADULT_KEYS = new Set(['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL', 'XXXXL', 'XXXXXL'])

export function canonSize(v) {
  let t = String(v ?? '').toUpperCase().replace(/[^A-Z0-9/]/g, '')
  if (!t) return ''
  let prev
  do { prev = t; t = t.replace(SIZE_NOISE, '') } while (t !== prev)   // "Adult Mens L"
  // ── youth / kids ───────────────────────────────────────────────────────
  if (YOUTH_DIRECT[t]) return YOUTH_DIRECT[t]
  // "Toddler 3T", "3T"
  let k = /^(?:TODDLER|TOD|T)?([2-6])T$/.exec(t)
  if (k) return k[1] + 'T'
  // Sabse lamba prefix pehle; agar uske baad bacha hua hissa size nahi nikla to
  // chhote prefix par chalo ("KIDS" = KID + S, par "KIDSMEDIUM" = KIDS + MEDIUM).
  for (const pre of YOUTH_PREFIXES) {
    if (!t.startsWith(pre)) continue
    const rest = t.slice(pre.length)
    const tod = /^([2-6])T$/.exec(rest)
    if (tod) return tod[1] + 'T'
    const adult = rest ? canonSize(rest) : ''
    if (ADULT_KEYS.has(adult)) return 'Y' + adult
  }

  if (SIZE_WORDS[t]) return SIZE_WORDS[t]
  // "Large Size" ka SIZE bekaar hai, par "One Size" ka nahi — isliye poora lafz
  // pehle dekh lete hain, kaatne ke baad dobara.
  t = t.replace(/SIZE$/, '')
  if (!t) return ''
  if (SIZE_WORDS[t]) return SIZE_WORDS[t]

  // "2XL", "3X", "4X-Large" -> XX.. + L  (catalogue ginti nahi, X dohrata hai)
  let m = /^(\d)X(?:L|LARGE|LG)?$/.exec(t)
  if (m && +m[1] >= 1 && +m[1] <= 6) return +m[1] === 1 ? 'XL' : 'X'.repeat(+m[1]) + 'L'

  // "XXLARGE", "XXXLG" -> XXL, XXXL   |   "XXSMALL" -> XXS
  m = /^(X{1,6})(?:L|LARGE|LG)$/.exec(t)
  if (m) return m[1] + 'L'
  m = /^(X{1,6})(?:S|SMALL|SM)$/.exec(t)
  if (m) return m[1] + 'S'

  // "2XS" -> XXS
  m = /^(\d)XS$/.exec(t)
  if (m && +m[1] >= 2 && +m[1] <= 6) return 'X'.repeat(+m[1]) + 'S'

  return t
}
/** Catalogue ki list me se wo size jo is likhe hue naam se milta hai. */
export function matchSize(sizes, wanted) {
  const want = canonSize(wanted)
  if (!want) return undefined
  return (sizes || []).find((z) => canonSize(z.size_name) === want)
}
/** Wahi baat colour ke liye — bas case aur spaces ka farq. */
export function matchColour(colors, wanted) {
  const want = String(wanted ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
  if (!want) return undefined
  return (colors || []).find((c) => String(c.display_name || '').trim().toLowerCase().replace(/\s+/g, ' ') === want)
}

const styleCache = new Map()      // id -> style (poori tafseel)
const styleInFlight = new Map()   // id -> chal rahi request

// The CRM's catalog endpoint answers in its own short shape. Printshop's form
// reads style_color_id / display_name / size_name / sku_code, so translate here
// rather than editing the ported form — the form stays a copy of Printshop's.
function normStyle(s) {
  if (!s) return s
  return {
    id: s.id,
    name: s.name,
    sku: s.sku,
    brand: s.brand,
    image_url: s.image_url ?? null,
    description: s.description ?? null,
    total_colors: s.total_colors,
    total_sizes: s.total_sizes,
    total_skus: s.total_skus,
    colors: (s.colors || []).map((c) => ({
      style_color_id: c.id ?? c.style_color_id,
      display_name: c.name ?? c.display_name,
      color_name: c.name ?? c.color_name,
      hex_color: c.hex ?? c.hex_color ?? null,
    })),
    sizes: (s.sizes || []).map((z) => ({
      style_size_id: z.id ?? z.style_size_id,
      size_code: z.code ?? z.size_code ?? z.name,
      size_name: z.name ?? z.size_name,
      size_spec: { garment_weight_g: z.weight_g ?? null },
    })),
    variants: (s.variants || []).map((v) => ({
      sku_code: v.sku ?? v.sku_code,
      style_color_id: v.color_id ?? v.style_color_id,
      style_size_id: v.size_id ?? v.style_size_id,
    })),
  }
}
