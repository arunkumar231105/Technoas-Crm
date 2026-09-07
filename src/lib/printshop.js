// ============================================================
// Printshop, from the browser. Everything goes through the CRM's own backend
// (/api/printshop/*), which holds the service credential — the agent's browser
// never sees it and never talks to Printshop directly.
// ============================================================
import { api } from './api.js'

const enc = encodeURIComponent

export const printshop = {
  /** Is the bridge configured at all? The panel disables Submit if not. */
  health: () => api.get('/api/printshop/health'),

  /** What this conversation is linked to, plus the values to open the form with. */
  lead: (conversationId) => api.get(`/api/printshop/lead/${enc(conversationId)}`),

  /**
   * The prefill again, this time counting what the panel is holding unsaved —
   * what "Extract" just read out of the chat. The mapping stays on the server.
   */
  prefill: (conversationId, overlay) =>
    api.post(`/api/printshop/lead/${enc(conversationId)}/prefill`, { overlay })
      .then((r) => r.prefill),

  customers: {
    search: (q) => api.get(`/api/printshop/customers?search=${enc(q || '')}`).then((r) => r.data || []),
    get: (id) => api.get(`/api/printshop/customers/${enc(id)}`).then((r) => r.data),
    create: (conversationId, payload) =>
      api.post(`/api/printshop/customers/${enc(conversationId)}`, payload).then((r) => r.data),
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
  },

  /** Advance / direct payment links — the same as Printshop's Generate Payment
   *  Link screen: fixed amount, recorded against the customer, paid via Stripe. */
  paymentLinks: {
    createAdvance: (payload) => api.post('/api/printshop/payment-links/advance', payload).then((r) => r.data),
    listAdvance: (customerId) => api.get(`/api/printshop/payment-links/advance?customer_id=${enc(customerId)}`).then((r) => r.data || []),
  },

  orders: {
    fromInvoice: (conversationId, invoiceId, orderType) =>
      api.post(`/api/printshop/orders/${enc(conversationId)}/from-invoice/${enc(invoiceId)}`, { order_type: orderType }).then((r) => r.data),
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
    get: (id) => api.get(`/api/catalog/styles/${enc(id)}`).then(normStyle),
  },
}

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
