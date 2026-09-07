// ============================================================
// Design Studio artwork vault — READ-ONLY view for the chat composer's Artwork picker.
// Decoinks ka watcher NextCloud ko `artwork_vault_assets` me index karta hai (wahi
// `Leads 2.0/<folder>/...` paths jo CRM khud use karta hai), isliye customer ke saare
// artworks ek DB query me mil jaate hain — 5 PROPFIND ki zaroorat nahi.
// Sirf padhte hain; kuch likhte nahi.
// ============================================================
import pg from 'pg'

let vPool = null
let vBroken = false
function vaultPool() {
  if (vBroken || !process.env.DECOINKS_DATABASE_URL) return null
  if (!vPool) {
    vPool = new pg.Pool({
      connectionString: process.env.DECOINKS_DATABASE_URL,
      max: 3, connectionTimeoutMillis: 10000, query_timeout: 20000, idleTimeoutMillis: 30000,
    })
    vPool.on('error', (e) => console.warn('[artwork-vault] pool:', e.message))
  }
  return vPool
}

// CRM khud `<folder>/Thumbnails/` me thumbnails rakhta hai — wo picker me nahi chahiye.
const HIDE_SUBFOLDERS = ['Thumbnails']

// Ek customer folder ke saare image assets, naye pehle. asset_type = artwork | mockup |
// reference | sent | gangsheet (yahi tabs picker me bante hain).
export async function vaultAssetsForFolder(folder, { limit = 500 } = {}) {
  const pool = vaultPool()
  if (!pool || !folder) return []
  const prefix = `Leads 2.0/${folder}/`
  try {
    const { rows } = await pool.query(
      `SELECT id, path, file_name, asset_type, status, mime_type,
              file_size_bytes, source_modified_at
         FROM artwork_vault_assets
        WHERE path LIKE $1 || '%'
          AND mime_type LIKE 'image/%'
        ORDER BY source_modified_at DESC NULLS LAST
        LIMIT $2`, [prefix, limit])
    return rows
      .map((r) => ({ ...r, sub: String(r.path).slice(prefix.length).split('/')[0] || '' }))
      .filter((r) => r.sub && !HIDE_SUBFOLDERS.includes(r.sub))
      .map((r) => ({
        id: r.id,
        path: r.path,
        name: r.file_name,
        type: r.asset_type || 'artwork',
        status: r.status || null,
        sub: r.sub,
        size: Number(r.file_size_bytes) || 0,
        modified: r.source_modified_at,
      }))
  } catch (e) {
    if (/does not exist/i.test(e.message)) vBroken = true   // vault table hi nahi -> dobara mat poocho
    console.warn('[artwork-vault]', e.message)
    return []
  }
}
