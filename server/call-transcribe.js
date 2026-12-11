// Call ki awaz → likha hua transcript (Agent / Customer alag).
//
// Browser do alag tracks bhejta hai — agent ka mic aur customer ki awaz — is
// liye "kis ne kya kaha" andaze se nahi, track se pata hai. Har track Whisper
// se segments (start/end) ke saath likhwaya jata hai, phir waqt ke hisaab se
// jod diye jate hain.
//
// Pehle Groq (whisper-large-v3-turbo, bahut sasta); na ho ya fail ho to OpenAI whisper-1.

const PROVIDERS = [
  { name: 'groq', key: () => process.env.GROQ_API_KEY, url: 'https://api.groq.com/openai/v1/audio/transcriptions', model: 'whisper-large-v3-turbo' },
  { name: 'openai', key: () => process.env.OPENAI_API_KEY, url: 'https://api.openai.com/v1/audio/transcriptions', model: 'whisper-1' },
]
export const transcribeConfigured = () => PROVIDERS.some((p) => p.key())

async function whisper(buf, mime) {
  let lastErr = null
  for (const p of PROVIDERS) {
    if (!p.key()) continue
    try {
      const form = new FormData()
      form.append('file', new Blob([buf], { type: mime || 'audio/webm' }), 'track.webm')
      form.append('model', p.model)
      form.append('response_format', 'verbose_json')
      const res = await fetch(p.url, { method: 'POST', headers: { Authorization: `Bearer ${p.key()}` }, body: form })
      const text = await res.text()
      if (!res.ok) throw new Error(`${p.name} ${res.status}: ${text.slice(0, 200)}`)
      const j = JSON.parse(text)
      const segs = Array.isArray(j.segments) && j.segments.length
        ? j.segments.map((s) => ({ start: Number(s.start) || 0, text: String(s.text || '').trim() }))
        : [{ start: 0, text: String(j.text || '').trim() }]
      return { provider: p.name, language: j.language || null, segments: segs.filter((s) => s.text) }
    } catch (e) { lastErr = e; console.warn('[call-transcribe]', e.message) }
  }
  throw lastErr || new Error('No transcription provider configured')
}

// tracks: { agent, customer } (Buffer|null) — ya sirf { mixed } jab alag tracks na hon (retry). mime
export async function transcribeCall({ agent, customer, mixed, mime }) {
  const out = []
  let provider = null, language = null
  for (const [speaker, buf] of [['agent', agent], ['customer', customer], ['mixed', mixed]]) {
    if (!buf || buf.length < 2000) continue   // khaali/khamosh track
    const r = await whisper(buf, mime)
    provider = provider || r.provider
    language = language || r.language
    for (const s of r.segments) out.push({ speaker, start: Math.round(s.start * 10) / 10, text: s.text })
  }
  out.sort((a, b) => a.start - b.start || (a.speaker === 'agent' ? -1 : 1))
  return { segments: out, provider, language }
}

export const transcriptText = (segments, agentName = 'Agent') =>
  segments.map((s) => `${s.speaker === 'agent' ? agentName : s.speaker === 'customer' ? 'Customer' : 'Call'}: ${s.text}`).join('\n')
