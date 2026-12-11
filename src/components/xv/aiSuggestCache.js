// AI suggested reply (POST /api/ai/recommend-reply) ka mushtarka cache — Instant Replies
// aur Translation dono yahi padhte hain, taake ek hi click ka jawab dono jagah dikhe.
// Key: `${convId}|${lastInboundMessageId}`. Sirf kamyab jawab rakhe jaate hain.
// Value: { reply, lang, en }  (reply = customer ki zubaan, en = English)

const cache = new Map()

export const lastInboundId = (conv) => {
  const ms = conv?.messages || []
  for (let i = ms.length - 1; i >= 0; i--) if (ms[i]?.dir === 'in') return String(ms[i].id ?? ms[i].ts ?? i)
  return ''
}
export const suggestKey = (convId, lastInId) => `${convId}|${lastInId}`
export const getSuggestion = (key) => cache.get(key)
export const setSuggestion = (key, val) => { if (key && val && val.reply) cache.set(key, val) }
