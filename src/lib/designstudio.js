// ============================================================
// Design Studio, from the browser — through the CRM's own bridge
// (/api/design-studio/*), which holds the Design Studio app key. The agent's
// browser never sees it and never talks to Design Studio directly.
// ============================================================
import { api } from './api.js'

const enc = encodeURIComponent

export const designStudio = {
  health: () => api.get('/api/design-studio/health'),
  options: () => api.get('/api/design-studio/options'),
  /** One of the customer's Nextcloud artworks → a Design Studio artwork (first use downloads it once). */
  artworkFromFolder: (payload) => api.post('/api/design-studio/artwork/from-folder', payload),
  /** A file picked on the agent's computer (data URL). */
  uploadArtwork: (payload) => api.post('/api/design-studio/artwork/upload', payload),
  generate: (conversationId, payload) => api.post(`/api/design-studio/mockups/${enc(conversationId)}`, payload),
  list: (conversationId) => api.get(`/api/design-studio/mockups/${enc(conversationId)}`).then((r) => r.mockups || []),
  createGangsheet: (conversationId, payload) => api.post(`/api/design-studio/gangsheets/${enc(conversationId)}`, payload),
  job: (conversationId, jobId) => api.get(`/api/design-studio/jobs/${enc(conversationId)}/${enc(jobId)}`),
  decide: (conversationId, jobId, body) =>
    api.post(`/api/design-studio/mockups/${enc(conversationId)}/${enc(jobId)}/decide`, body),
}

/** The ids every mockup is filed under, from what the lead panel already knows. */
export function orderRefs(conversationId, lead) {
  const link = lead?.link || {}
  return {
    order_id: link.order_number || link.quote_number || (link.lead_number ? (/^LEAD-/i.test(link.lead_number) ? link.lead_number : `LEAD-${link.lead_number}`) : `CRM-${String(conversationId).slice(0, 8)}`),
    customer_id: lead?.customer?.customer_number || link.customer_id || undefined,
    lead_id: link.lead_number ? String(link.lead_number) : String(conversationId),
  }
}
