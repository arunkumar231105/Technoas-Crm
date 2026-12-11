// ── Vault ki chuni hui files ko task ke saath lagana ────────────────────────
//
// Design Studio ke src/utils/vaultArtwork.js ka CRM wala rukh. Soch wahi hai:
// file ki NAQAL kahin nahi banti. Task sirf vault ke asset ka id, uska naam aur
// ek chhoti si tasveer rakhta hai. Asal file wahin NextCloud me rehti hai, aur
// designer task se usi ko kholta hai.
//
// Chhoti tasveer isliye mehfooz ki jaati hai ke Task Management apne domain par
// chalta hai aur uske paas vault tak pohonch nahi — wahan yahi thumbnail dikhti
// hai. CRM aur Design Studio ke andar preview vault se live banti hai, to file
// dobara save ho to wahan tasveer bhi nayi ho jaati hai.
import { getToken } from './api.js'

const API_BASE = '/api/ds-vault'
const THUMB_W = 320
const THUMB_H = 240

/** Ek asset ki thumbnail ka pata. CRM ka token query me — <img> header nahi bhejta. */
export function vaultThumbUrl(asset, w = THUMB_W, h = THUMB_H) {
  const ct = encodeURIComponent(getToken() || '')
  return `${API_BASE}/central-artwork.php?ct=${ct}&action=thumb&id=${encodeURIComponent(asset.id)}`
    + `&w=${w}&h=${h}&v=${encodeURIComponent(asset.preview_key || '')}`
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('Preview could not be read'))
    reader.readAsDataURL(blob)
  })
}

/**
 * Ek vault asset ka wo payload jo task API rakhti hai.
 *
 * Tasveer na ban sake (PDF, .ai, ya thumbnailer ki hichki) to attachment rokna
 * nahi chahiye — naam aur asset id usay waise bhi utha lete hain.
 */
export async function toTaskArtwork(asset) {
  let thumbData
  try {
    const res = await fetch(vaultThumbUrl(asset))
    if (res.ok) {
      const blob = await res.blob()
      // API base64 ka 300 KB tak qubool karti hai; 320px ki preview us se bohat
      // kam hai, magar koi poori-size response aa jaye to preview chhor do,
      // attachment nahi.
      if (blob.size && blob.size < 220 * 1024 && /^image\//i.test(blob.type)) {
        thumbData = await blobToDataUrl(blob)
      }
    }
  } catch {
    /* bina preview ke bhi attachment theek hai */
  }

  return {
    assetId: String(asset.id),
    fileName: asset.file_name,
    artworkCode: asset.artwork_code || undefined,
    customerName: asset.entity_name || undefined,
    folder: asset.folder || undefined,
    mimeType: asset.mime_type || undefined,
    sizeBytes: Number.isFinite(asset.file_size_bytes) ? asset.file_size_bytes : undefined,
    thumbData,
    sourceApp: 'crm',
  }
}

/** Wahi shakl, chuni hui saari files ke liye — previews ek saath aati hain. */
export function toTaskArtworks(assets) {
  return Promise.all(assets.map((asset) => toTaskArtwork(asset)))
}
