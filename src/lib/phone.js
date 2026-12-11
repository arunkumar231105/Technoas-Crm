// CRM ka phone — Telnyx WebRTC. Ek hi client poori app ke liye; CallWidget isay
// dikhata hai, aur koi bhi page openDialer() se dialer khol sakta hai.
//
// API key kabhi browser me nahi aati: server /api/calls/token se agent ka apna
// JWT deta hai (~24 ghante). SDK sirf tab load hota hai jab calling set up ho.
import { useSyncExternalStore } from 'react'
import { api } from './api.js'

const ENDED = new Set(['hangup', 'destroy', 'purge'])
const REFRESH_MS = 12 * 60 * 60 * 1000   // token 24h chalta hai; 12h par naya

let state = {
  enabled: false,      // server par Telnyx set hai?
  status: 'off',       // off | connecting | ready | error
  error: '',
  callerId: null,
  recording: false,    // server par CALL_RECORDING=on — har uthayi gayi call record hoti hai
  dialer: null,        // { number, name, conversationId } — dialer khula ho to
  call: null,          // { id, direction, number, name, conversationId, state, startedAt, answeredAt, muted }
}
const subs = new Set()
const set = (patch) => { state = { ...state, ...patch }; subs.forEach((f) => f()) }
const subscribe = (f) => { subs.add(f); return () => subs.delete(f) }
export const usePhone = () => useSyncExternalStore(subscribe, () => state)

let client = null
let live = null           // SDK ka asal call object
let logged = new Set()    // har call ek hi dafa darj ho
let refreshTimer = null
let started = false

// US numbers aksar 10 hindson me likhe jate hain; baqi + ke saath.
export function normalizeNumber(raw) {
  const s = String(raw || '').trim()
  const d = s.replace(/\D/g, '')
  if (!d) return ''
  if (s.startsWith('+')) return '+' + d
  if (d.length === 10) return '+1' + d
  if (d.length === 11 && d.startsWith('1')) return '+' + d
  return '+' + d
}

function audioEl() {
  let el = document.getElementById('crm-phone-audio')
  if (!el) {
    el = document.createElement('audio')
    el.id = 'crm-phone-audio'
    el.autoplay = true
    document.body.appendChild(el)
  }
  return el
}

async function connect() {
  set({ status: 'connecting', error: '' })
  try {
    const { token, callerId } = await api.post('/api/calls/token', {})
    const { TelnyxRTC } = await import('@telnyx/webrtc')
    if (client) { try { client.disconnect() } catch { /* already closed */ } }
    client = new TelnyxRTC({ login_token: token })
    audioEl()
    client.remoteElement = 'crm-phone-audio'
    client.on('telnyx.ready', () => set({ status: 'ready', error: '', callerId }))
    client.on('telnyx.error', (e) => set({ status: 'error', error: e?.error?.message || e?.message || 'Phone connection failed' }))
    client.on('telnyx.socket.close', () => { if (state.status === 'ready') set({ status: 'error', error: 'Phone disconnected — reconnecting…' }); setTimeout(reconnectIfIdle, 5000) })
    client.on('telnyx.notification', onNotification)
    client.connect()
  } catch (e) {
    set({ status: 'error', error: e.message || 'Phone connection failed' })
  }
}

function reconnectIfIdle() {
  if (state.call) return setTimeout(reconnectIfIdle, 30000)   // chalti call na toro
  if (state.status !== 'ready') connect()
}

// App khulte hi ek dafa — calling set na ho to kuch nahi hota.
export async function startPhone() {
  if (started) return
  started = true
  try {
    const cfg = await api.get('/api/calls/config')
    set({ enabled: Boolean(cfg?.enabled), callerId: cfg?.callerId || null, recording: Boolean(cfg?.recording) })
    if (!cfg?.enabled) return
    await connect()
    refreshTimer = setInterval(() => { if (!state.call) connect() }, REFRESH_MS)
  } catch { /* config na mila — phone band rahega */ }
}

// Integrations page par keys badlein to bina reload naye sire se judo.
export function restartPhone() { stopPhone(); startPhone() }

export function stopPhone() {
  clearInterval(refreshTimer)
  try { client?.disconnect() } catch { /* already closed */ }
  client = null; live = null; started = false
  set({ status: 'off', call: null, dialer: null })
}

function onNotification(n) {
  if (n?.type !== 'callUpdate' || !n.call) return
  const c = n.call
  // Ek waqt me ek call. Doosri incoming aaye to use mashghool bata do.
  if (live && c.id !== live.id) {
    if (c.direction === 'inbound' && c.state === 'ringing') { try { c.hangup() } catch { /* gone */ } }
    return
  }
  live = c
  const prev = state.call
  const base = prev && prev.id === c.id ? prev : {
    id: c.id,
    direction: c.direction,
    number: c.direction === 'inbound' ? (c.options?.remoteCallerNumber || 'Unknown') : (c.options?.destinationNumber || ''),
    name: c.direction === 'inbound' ? (c.options?.remoteCallerName || '') : (state.dialer?.name || ''),
    conversationId: c.direction === 'inbound' ? null : (state.dialer?.conversationId || null),
    startedAt: Date.now(), answeredAt: null, muted: false, declined: false,
  }
  const call = { ...base, state: c.state, cause: c.cause || base.cause }
  if (base !== prev) lookup(call)
  if (c.state === 'active' && !call.answeredAt) {
    call.answeredAt = Date.now()
    if (state.recording) startRecording(c)
  }
  if (ENDED.has(c.state)) {
    finish(call)
    live = null
    set({ call: null })
    return
  }
  set({ call, dialer: null })
}

// Number se naam aur chat — incoming par khaas taur par (outgoing chat se hi shuru hoti hai).
async function lookup(call) {
  if (call.conversationId && call.name) return
  try {
    const { match } = await api.get(`/api/calls/lookup?number=${encodeURIComponent(call.number)}`)
    if (!match || state.call?.id !== call.id) return
    set({ call: { ...state.call, name: state.call.name || match.name || '', conversationId: state.call.conversationId || match.conversationId || null } })
  } catch { /* naam na mila to number hi kaafi */ }
}

// ---- Recording: 3 MediaRecorder — mix (sunne ke liye), agent mic, customer awaz.
// Alag tracks se transcript me "kis ne kaha" pakka pata hota hai.
let rec = null
function startRecording(c) {
  try {
    const local = c.localStream, remote = c.remoteStream
    if (!local?.getAudioTracks().length || !remote?.getAudioTracks().length || typeof MediaRecorder === 'undefined') return
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'].find((m) => MediaRecorder.isTypeSupported(m))
    if (!mime) return
    const ctx = new AudioContext()
    const dest = ctx.createMediaStreamDestination()
    ctx.createMediaStreamSource(local).connect(dest)
    ctx.createMediaStreamSource(remote).connect(dest)
    const mk = (stream, bps) => {
      const chunks = []
      const r = new MediaRecorder(new MediaStream(stream.getAudioTracks()), { mimeType: mime, audioBitsPerSecond: bps })
      r.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data) }
      r.start(1000)
      return { r, chunks }
    }
    rec = { callId: c.id, ctx, mime, mix: mk(dest.stream, 24000), agent: mk(local, 16000), customer: mk(remote, 16000) }
  } catch (e) { console.warn('[phone] recording failed to start', e); rec = null }
}

async function stopRecording(call, durationSec) {
  const r = rec
  rec = null
  if (!r || r.callId !== call.id) return
  const stop = (x) => new Promise((res) => {
    if (x.r.state === 'inactive') return res()
    x.r.onstop = () => res()
    try { x.r.stop() } catch { res() }
  })
  await Promise.all([stop(r.mix), stop(r.agent), stop(r.customer)])
  try { r.ctx.close() } catch { /* already closed */ }
  const enc = async (x) => {
    const buf = new Uint8Array(await new Blob(x.chunks, { type: r.mime }).arrayBuffer())
    let s = ''
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000))
    return { data: btoa(s), mime: r.mime }
  }
  try {
    await api.post('/api/calls/recording', {
      callId: call.id, conversationId: call.conversationId, number: call.number, direction: call.direction, durationSec,
      mix: await enc(r.mix), agent: await enc(r.agent), customer: await enc(r.customer),
    })
  } catch (e) { console.warn('[phone] recording upload failed', e) }
  window.dispatchEvent(new CustomEvent('crm-call-logged', { detail: { conversationId: call.conversationId } }))
}

function finish(call) {
  if (logged.has(call.id)) return
  logged.add(call.id)
  const cause = String(call.cause || '').toUpperCase()
  const status = call.answeredAt ? 'answered'
    : call.declined ? 'declined'
    : call.direction === 'inbound' ? 'missed'
    : /BUSY|REJECT/.test(cause) ? 'declined'
    : /NO_ANSWER|TIMEOUT/.test(cause) ? 'no_answer'
    : call.cancelled ? 'cancelled' : 'no_answer'
  const durationSec = call.answeredAt ? Math.round((Date.now() - call.answeredAt) / 1000) : 0
  api.post('/api/calls/log', {
    conversationId: call.conversationId, number: call.number, customerName: call.name,
    direction: call.direction, status, durationSec, callId: call.id,
  }).catch(() => { /* darj na hui to call par asar nahi */ })
    .finally(() => window.dispatchEvent(new CustomEvent('crm-call-logged', { detail: { conversationId: call.conversationId } })))
  if (call.answeredAt) stopRecording(call, durationSec)
}

// ---- Buttons ke liye ----
export function openDialer({ number = '', name = '', conversationId = null } = {}) {
  if (state.call) return
  set({ dialer: { number, name, conversationId } })
}
export const closeDialer = () => set({ dialer: null })

export function dial(raw) {
  const destinationNumber = normalizeNumber(raw)
  if (!destinationNumber) throw new Error('Enter a phone number')
  if (!client || state.status !== 'ready') throw new Error(state.error || 'Phone is not connected yet')
  if (state.call) throw new Error('A call is already in progress')
  set({ dialer: { ...(state.dialer || {}), number: destinationNumber } })
  client.newCall({ destinationNumber, callerNumber: state.callerId || undefined, audio: true, video: false })
}

export function answer() { try { live?.answer() } catch { /* gone */ } }
export function hangup() {
  if (!live) return
  if (state.call) {
    const declined = state.call.direction === 'inbound' && !state.call.answeredAt
    const cancelled = state.call.direction === 'outbound' && !state.call.answeredAt
    state = { ...state, call: { ...state.call, declined, cancelled } }
  }
  try { live.hangup() } catch { /* gone */ }
}
export function toggleMute() {
  if (!live || !state.call) return
  const muted = !state.call.muted
  try { muted ? live.muteAudio() : live.unmuteAudio() } catch { /* gone */ }
  set({ call: { ...state.call, muted } })
}
export function sendDigit(d) { try { live?.dtmf(String(d)) } catch { /* gone */ } }
