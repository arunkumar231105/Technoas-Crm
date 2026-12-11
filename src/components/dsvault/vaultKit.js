import { getToken } from '../../lib/api.js';

/**
 * Artwork Vault, Design Studio side. A port of Printshop's
 * components/artwork/vaultKit.ts for the look; the data comes straight from
 * Nextcloud (owner, 20 Nov 2026) through the studio's own api/nc-vault.php,
 * which keeps an index of the Nextcloud files and writes staff edits onto the
 * file itself. Printshop is reached only by the two flows that still need it:
 * the Artwork Editor's save-back and Task Management's artwork links
 * (central-artwork.php: handoff, content by token, upload, pieces).
 *
 * CRM copy (21 Nov 2026) of the Design Studio's src/components/vault/vaultKit.js at
 * commit 6fa6c1b. Only the API base and the token differ; keep the rest in step.
 */

// CRM: every call goes through the CRM's own bridge (server/dsvault.bridge.js), which signs it
// for the Design Studio. The CRM token rides in the query (?ct=) so <img> and fetch need no header.
export const apiBase = async () => '/api/ds-vault';

const qs = (params = {}) => {
  const p = new URLSearchParams({ ct: getToken() || '' });
  Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') p.set(k, String(v)); });
  return p.toString();
};
// CRM (owner, 25 Nov 2026): files sent to the customer (OUT) were burying everything agents save
// from the chat, so "All Assets" and "Source" leave them out and they get their own "Sent to Customer"
// tab. nc-vault.php answers these keys (notsent / srconly / sent); only list requests are mapped, and a
// facets call made without a category (the global customer list) is left alone.
const SERVER_CAT = { '': 'notsent', source: 'srconly', sent: 'sent' };
const LIST_ACTIONS = new Set(['view', 'export', 'facets']);
export function serverParams(action, params = {}) {
  if (!LIST_ACTIONS.has(action) || (action === 'facets' && !('category' in params))) return params;
  const c = params.category || '';
  return Object.prototype.hasOwnProperty.call(SERVER_CAT, c) ? { ...params, category: SERVER_CAT[c] } : params;
}
/** The studio's Nextcloud vault endpoint. */
export async function vaultUrl(action, params) {
  const q = qs(serverParams(action, params));
  return `${await apiBase()}/nc-vault.php?action=${action}${q ? `&${q}` : ''}`;
}
/** The Printshop bridge, for the editor hand-off and uploads only. */
export async function bridgeUrl(action, params) {
  const q = qs(params);
  return `${await apiBase()}/central-artwork.php?action=${action}${q ? `&${q}` : ''}`;
}

export class VaultError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}
async function call(url, init) {
  const res = await fetch(url, { cache: 'no-store', ...init });
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) throw new VaultError(body?.message || body?.detail || `Request failed (${res.status})`, res.status);
  return body && 'data' in body ? body.data : body;
}
export const getJson = async (action, params) => call(await vaultUrl(action, params));
export const sendJson = async (action, params, method, payload) =>
  call(await vaultUrl(action, params), { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload ?? {}) });
export const getBridge = async (action, params) => call(await bridgeUrl(action, params));

const withRows = d => ({ ...d, rows: d?.rows || [], total: Number(d?.total || 0) });
export const listView = params => getJson('view', params).then(withRows);
export const viewStats = filters => getJson('stats', filters).then(d => d || {});
export const listReferences = params => getJson('references', params).then(withRows);
export const facets = filters => getJson('facets', filters);
export const revision = () => getJson('revision');
export const assetDetail = id => getJson('detail', { id });
export const assetLinks = id => getJson('links', { id });
export const saveDetails = (id, body) => sendJson('details', { id }, 'PUT', body);
export const markFinal = ids => sendJson('final', {}, 'POST', { ids });
export const moveAsset = (id, body) => sendJson('move', { id }, 'POST', body);
export const bulkUpdate = body => sendJson('bulk', {}, 'PATCH', body);
export const createReference = body => sendJson('ref_create', {}, 'POST', body);
export const saveReference = body => sendJson('ref_save', {}, 'PUT', body);
export const moveReference = id => sendJson('ref_move', { id }, 'POST', {});
export const trashAssets = ids => sendJson('trash', {}, 'POST', { ids });
// Editing mode (CRM, 30 Nov 2026): mark files SRC / REF / WRK / FNL / FNLA — renames the type code in Nextcloud.
export const relabelAssets = (ids, code) => sendJson('relabel', {}, 'POST', { ids, code });
export const deleteAssets = ids => sendJson('delete', {}, 'POST', { ids });   // admins only (bridge)
/** Printshop's asset id for each Nextcloud file id it has indexed: { [fileId]: printshopId }. */
export const printshopIds = ids => getJson('ps_ids', { ids: ids.join(',') });

// ── Files: thumbnails, bytes, and the 404 memory ────────────────────────────
// A file Nextcloud no longer has is marked once and never asked for again this session.
const goneFiles = new Set();
export const isGone = id => goneFiles.has(id);
export const markGone = id => { if (id) goneFiles.add(id); };

export async function thumbUrl(asset, w = 320, h = 240) {
  const id = asset.asset_id || asset.id;
  return vaultUrl('thumb', { id, w, h, v: asset.preview_key || asset.etag || asset.version_no || '' });
}
export async function fetchAssetBlob(asset) {
  const id = asset.asset_id || asset.id;
  if (isGone(id)) throw new VaultError('File not found in Nextcloud', 404);
  const res = await fetch(await vaultUrl('content', { id }));
  if (res.status === 404) { markGone(id); throw new VaultError('File not found in Nextcloud', 404); }
  if (!res.ok) throw new VaultError('Download failed', res.status);
  return res.blob();
}
/**
 * The whole file, with what its header says reported as soon as the first bytes
 * arrive (a 7 MB PNG takes seconds; its size and DPI are in the first few KB).
 */
export async function fetchAssetWithHeader(asset, onHead) {
  const id = asset.asset_id || asset.id;
  if (isGone(id)) throw new VaultError('File not found in Nextcloud', 404);
  const res = await fetch(await vaultUrl('content', { id }));
  if (res.status === 404) { markGone(id); throw new VaultError('File not found in Nextcloud', 404); }
  if (!res.ok) throw new VaultError('Download failed', res.status);
  if (!res.body?.getReader) { const blob = await res.blob(); onHead(readHeader(await blob.slice(0, 262144).arrayBuffer())); return blob; }
  const reader = res.body.getReader();
  const parts = [];
  let size = 0, told = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); size += value.length;
    if (!told && size >= 65536) { told = true; onHead(readHeader(await new Blob(parts).arrayBuffer())); }
  }
  const blob = new Blob(parts, { type: res.headers.get('content-type') || '' });
  if (!told) onHead(readHeader(await blob.arrayBuffer()));
  return blob;
}
export async function downloadAsset(asset, open = false) {
  const blobUrl = URL.createObjectURL(await fetchAssetBlob(asset));
  if (open) window.open(blobUrl, '_blank', 'noopener,noreferrer');
  else { const a = document.createElement('a'); a.href = blobUrl; a.download = asset.file_name || 'artwork'; a.click(); }
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
}
export const blobToDataUrl = blob => new Promise((resolve, reject) => {
  const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(blob);
});

/**
 * What the file's own header says: pixel size, resolution and whether it can be
 * transparent. PNG (IHDR, pHYs), JPEG (SOF, JFIF), WebP (VP8X/VP8L/VP8) and GIF.
 * Fields the header does not carry stay null.
 */
export function readHeader(buf) {
  const out = { width: null, height: null, dpi: null, alpha: null };
  try {
    const v = new DataView(buf);
    if (v.byteLength > 33 && v.getUint32(0) === 0x89504e47) {
      out.width = v.getUint32(16); out.height = v.getUint32(20);
      const colorType = v.getUint8(25);
      out.alpha = colorType === 4 || colorType === 6;
      let o = 8;
      while (o + 12 <= v.byteLength) {
        const len = v.getUint32(o), type = v.getUint32(o + 4);
        if (type === 0x74524e53) out.alpha = true; // tRNS
        if (type === 0x70485973 && o + 17 <= v.byteLength) { const ppm = v.getUint32(o + 8); out.dpi = v.getUint8(o + 16) === 1 && ppm ? Math.round(ppm * 0.0254) : null; }
        if (type === 0x49444154) break; // IDAT: no more header chunks
        o += 12 + len;
      }
    } else if (v.byteLength > 20 && v.getUint16(0) === 0xffd8) {
      out.alpha = false;
      let o = 2;
      while (o + 4 < v.byteLength && v.getUint8(o) === 0xff) {
        const marker = v.getUint8(o + 1), len = v.getUint16(o + 2);
        if (marker === 0xe0 && o + 14 <= v.byteLength && v.getUint32(o + 4) === 0x4a464946) {
          const units = v.getUint8(o + 11), x = v.getUint16(o + 12);
          out.dpi = units === 1 ? x || null : units === 2 ? Math.round(x * 2.54) || null : null;
        }
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && o + 9 <= v.byteLength) {
          out.height = v.getUint16(o + 5); out.width = v.getUint16(o + 7); break;
        }
        if (marker === 0xda) break;
        o += 2 + len;
      }
    } else if (v.byteLength > 30 && v.getUint32(0) === 0x52494646 && v.getUint32(8) === 0x57454250) {
      const chunk = v.getUint32(12);
      if (chunk === 0x56503858) { // VP8X
        out.alpha = Boolean(v.getUint8(20) & 0x10);
        out.width = 1 + (v.getUint8(24) | (v.getUint8(25) << 8) | (v.getUint8(26) << 16));
        out.height = 1 + (v.getUint8(27) | (v.getUint8(28) << 8) | (v.getUint8(29) << 16));
      } else if (chunk === 0x5650384c) { // VP8L
        const b = v.getUint32(21, true);
        out.width = (b & 0x3fff) + 1; out.height = ((b >> 14) & 0x3fff) + 1; out.alpha = Boolean((b >> 28) & 1);
      } else if (chunk === 0x56503820) { // VP8
        out.width = v.getUint16(26, true) & 0x3fff; out.height = v.getUint16(28, true) & 0x3fff; out.alpha = false;
      }
    } else if (v.byteLength > 10 && v.getUint32(0) === 0x47494638) {
      out.width = v.getUint16(6, true); out.height = v.getUint16(8, true);
    }
  } catch { /* unreadable header */ }
  return out;
}

// ── Helpers ported from Printshop vaultKit.ts ───────────────────────────────
export const CATEGORY_KEYS = ['reference', 'source', 'wrk', 'fnl', 'mockup', 'pr', 'gangsheet'];

export function fileTypeOf(a) {
  switch (a.lifecycle_code) {
    case 'REF': return 'Reference';
    case 'SRC': return 'Source';
    case 'WRK': return a.production_ready ? 'Ai-Gen Fnl' : 'Ai-Gen Wrk';
    case 'FNLA': return 'Ai-Gen Fnl';
    case 'FNL': return a.production_ready ? 'Ai-Gen Fnl' : 'Ai-Gen Wrk';
    case 'MOCK': case 'MU': return 'Mock-up';
    case 'OUT': return 'Source';
    case 'GS': return 'Gangsheet';
    default: return '—';
  }
}
export const orderTypeLabel = value => (value === 'apparel' ? 'Custom Apparel' : value === 'dtf' ? 'DTF Transfers' : value === 'gangsheet' ? 'Gangsheet' : '—');
export function assetCode(a) {
  if (a.artwork_code) return `${a.artwork_code}${a.lifecycle_code ? `-${a.lifecycle_code}` : ''}`;
  return a.asset_number ? `ART-${String(a.asset_number).padStart(6, '0')}` : `ART-${String(a.id || '').slice(0, 6).toUpperCase()}`;
}
export const extOf = (name = '') => (name.includes('.') ? name.split('.').pop().toUpperCase() : '—');
export const baseName = (name = '') => name.replace(/\.[A-Za-z0-9]{2,5}$/, '');
export function artworkName(name = '') {
  const rest = baseName(name).replace(/AW-[A-Z0-9]+-\d{4,6}(-[A-Z]{2,4}\d{0,3})?/i, '').replace(/-THUMB$/i, '').replace(/[_]+/g, ' ').trim();
  return /[A-Za-z]{3,}/.test(rest) && !/^[\d .-]+$/.test(rest) ? rest : '';
}
export const titleOf = a => a.artwork_name || artworkName(a.file_name);
export function printSize(a) {
  if (!a.width_px || !a.height_px || !a.dpi) return '';
  const f = n => String(Math.round((n / a.dpi) * 10) / 10).replace(/\.0$/, '');
  return `${f(a.width_px)} × ${f(a.height_px)} in`;
}
export function fileSize(bytes = 0) {
  if (!bytes) return '—';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
export const isImageFile = a => /image\//i.test(a.mime_type || '') || /\.(png|jpe?g|webp|gif|svg)$/i.test(a.file_name || '');
export const statusLabel = (status = '') => (status === 'Approved' ? 'Finalized' : /^(Source|Reference) Received$|^Mockup Ready$|^In Design$/.test(status) ? 'Added' : status);
export const statusValue = label => (label === 'Finalized' ? 'Approved' : label);
const gcd = (a, b) => (b ? gcd(b, a % b) : a);
export function ratioOf(w, h) {
  if (!w || !h) return '';
  const g = gcd(w, h);
  return `${w / g}:${h / g}`;
}
export function statusTone(status = '') {
  if (/^sent to customer$|approved|finalized|production ready|smart studio|ready to send|passed/i.test(status)) return 'green';
  if (/sent to (ds|design studio|ai studio)/i.test(status)) return 'blue';
  if (/pending|changes|in design/i.test(status)) return 'amber';
  if (/archived/i.test(status)) return 'grey';
  return 'violet';
}
export const REF_TYPE_LABEL = { image: 'Image', mockup: 'Mockups', text: 'Text', text_image: 'Text + Image', design_request: 'Design Request' };
export const refKey = r => r.asset_id || r.ref_id || '';

// ── Dates: Printshop's shop day is Asia/Karachi ─────────────────────────────
export function shopNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return new Date(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
}
export const toIsoDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const dayShift = (d, back) => { const n = new Date(d); n.setDate(d.getDate() - back); return n; };
export const shownDate = iso => (iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "18 Sep 2026, 3:30 PM" in the viewer's own time, as Printshop's utils/dates.ts fmtDateTime prints it. */
export function fmtDateTime(value) {
  if (value === null || value === undefined || value === '') return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  const h = d.getHours(), h12 = h % 12 === 0 ? 12 : h % 12;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${h12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
