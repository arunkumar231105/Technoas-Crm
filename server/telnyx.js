// Telnyx calling — CRM ke andar se phone call (browser WebRTC).
//
// API key sirf server par rehti hai. Har agent ke liye Telnyx ek "telephony
// credential" banata hai (Credential Connection ke neeche); browser ko sirf
// us credential ka JWT milta hai, jo ~24 ghante chalta hai. Credential ki id
// settings me yaad rakhi jati hai taake har login par naya na bane.
//
// Settings (Integrations page se, DB me) — na hon to .env:
//   telnyx_api_key        / TELNYX_API_KEY         Telnyx portal > API Keys
//   telnyx_connection_id  / TELNYX_CONNECTION_ID   Credential Connection (WebRTC), jis par Outbound Voice Profile laga ho
//   telnyx_caller_id      / TELNYX_CALLER_ID       Aap ka Telnyx number, +1XXXXXXXXXX — customer ko yahi dikhega
//   call_recording        / CALL_RECORDING         'on' = har uthayi gayi call record + transcript

import { getSetting, setSetting } from './db.js'

const API = 'https://api.telnyx.com/v2'
const pick = (setting, env) => String(getSetting(setting) || process.env[env] || '').trim()
const key = () => pick('telnyx_api_key', 'TELNYX_API_KEY')
const connectionId = () => pick('telnyx_connection_id', 'TELNYX_CONNECTION_ID')
export const telnyxCallerId = () => pick('telnyx_caller_id', 'TELNYX_CALLER_ID')
export const telnyxConfigured = () => Boolean(key() && connectionId())
export const callRecordingOn = () => pick('call_recording', 'CALL_RECORDING').toLowerCase() === 'on'

async function tx(path, { method = 'GET', body, apiKey } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${apiKey || key()}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  if (!res.ok) {
    let msg = text
    try { msg = JSON.parse(text).errors?.map((e) => e.detail || e.title).join('; ') || text } catch { /* plain text */ }
    throw Object.assign(new Error(`Telnyx ${res.status}: ${msg}`), { status: res.status })
  }
  return text
}

// Agent ka credential — pehle se ho to wahi, warna naya. Connection badle to naya
// (purana credential purani connection ka hai), is liye key me connection id bhi.
async function credentialFor(user) {
  const sk = `telnyx_cred:${connectionId()}:${user.id}`
  const saved = String(getSetting(sk) || '').trim()
  if (saved) return saved
  const out = JSON.parse(await tx('/telephony_credentials', {
    method: 'POST',
    body: { connection_id: connectionId(), name: `crm-user-${user.id}` },
  }))
  const id = out?.data?.id
  if (!id) throw new Error('Telnyx did not return a credential id')
  setSetting(sk, id)
  return id
}

// Browser ke liye login token (JWT). Credential mita diya gaya ho to ek dafa naya bana lo.
export async function telnyxToken(user) {
  let id = await credentialFor(user)
  try {
    return (await tx(`/telephony_credentials/${id}/token`, { method: 'POST' })).trim()
  } catch (e) {
    if (e.status !== 404) throw e
    setSetting(`telnyx_cred:${connectionId()}:${user.id}`, '')
    id = await credentialFor(user)
    return (await tx(`/telephony_credentials/${id}/token`, { method: 'POST' })).trim()
  }
}

// ---- Integrations page ----
const mask = (k) => (k ? `••••••••${k.slice(-4)}` : '')
export function telnyxStatus() {
  const fromDb = Boolean(String(getSetting('telnyx_api_key') || '').trim())
  return {
    connected: telnyxConfigured(),
    source: fromDb ? 'settings' : (process.env.TELNYX_API_KEY ? 'env' : null),
    keyMasked: mask(key()),
    connectionId: connectionId() || null,
    connectionName: String(getSetting('telnyx_connection_name') || '') || null,
    callerId: telnyxCallerId() || null,
    recording: callRecordingOn(),
    connectedAt: getSetting('telnyx_connected_at') || null,
  }
}

// Save se pehle Telnyx se pucho: key sahi hai, connection maujood hai, us par
// Outbound Voice Profile laga hai (warna bahar call nahi jati).
export async function telnyxConnect({ apiKey, connectionId: conn, callerId, recording }) {
  const k = String(apiKey || '').trim() || key()
  const c = String(conn || '').trim()
  if (!k) throw Object.assign(new Error('API key is required'), { status: 400 })
  if (!c) throw Object.assign(new Error('Connection ID is required'), { status: 400 })
  const cid = String(callerId || '').trim().replace(/[^\d+]/g, '')
  if (cid && !/^\+\d{8,15}$/.test(cid)) throw Object.assign(new Error('Caller ID must look like +1XXXXXXXXXX'), { status: 400 })
  let data
  try { data = JSON.parse(await tx(`/credential_connections/${encodeURIComponent(c)}`, { apiKey: k })).data || {} }
  catch (e) {
    const msg = e.status === 401 ? 'Telnyx rejected the API key'
      : e.status === 404 ? 'No Credential Connection with this ID on this Telnyx account'
      : e.message
    throw Object.assign(new Error(msg), { status: 400 })
  }
  const warnings = []
  if (!data.outbound?.outbound_voice_profile_id) warnings.push('This connection has no Outbound Voice Profile — outgoing calls will fail until you attach one in Telnyx.')
  if (data.active === false) warnings.push('This connection is disabled in Telnyx.')
  setSetting('telnyx_api_key', k)
  setSetting('telnyx_connection_id', c)
  setSetting('telnyx_connection_name', data.connection_name || '')
  setSetting('telnyx_caller_id', cid)
  setSetting('call_recording', recording ? 'on' : 'off')
  setSetting('telnyx_connected_at', new Date().toISOString())
  return { ...telnyxStatus(), warnings }
}

export function telnyxDisconnect() {
  for (const k of ['telnyx_api_key', 'telnyx_connection_id', 'telnyx_connection_name', 'telnyx_caller_id', 'telnyx_connected_at']) setSetting(k, '')
  return telnyxStatus()
}
