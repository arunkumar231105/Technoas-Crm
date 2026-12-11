// Tiny fetch wrapper that includes the JWT and parses JSON.
const TOKEN_KEY = 'tcToken'

export const getToken = () => localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY)
export const setToken = (t, persistent = true) => {
  const target = persistent ? localStorage : sessionStorage
  const other = persistent ? sessionStorage : localStorage
  target.setItem(TOKEN_KEY, t)
  other.removeItem(TOKEN_KEY)
}
export const clearToken = () => {
  localStorage.removeItem(TOKEN_KEY)
  sessionStorage.removeItem(TOKEN_KEY)
}

async function request(path, { method = 'GET', body, headers = {}, signal } = {}) {
  const token = getToken()
  const res = await fetch(path, {
    method,
    // API data hamesha taaza chahiye. Iske bina browser conditional request bhejta
    // hai aur 304 (empty body) wapas aata hai, jise neeche ka !res.ok throw kar deta
    // hai — aur call karne wala samajhta hai ki request fail ho gayi.
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  })
  const text = await res.text()
  const data = text ? JSON.parse(text) : null
  if (!res.ok) {
    // Build a message that includes ManyChat's nested detail object if present
    let msg = data?.error || res.statusText
    if (data?.body?.details) {
      const det = Object.entries(data.body.details).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`).join(' | ')
      if (det) msg = det
    } else if (data?.body?.message && data.body.message !== data?.error) {
      msg = `${msg} — ${data.body.message}`
    }
    if (data?.hint) msg = `${msg} (${data.hint})`
    throw Object.assign(new Error(msg), { status: res.status, data })
  }
  return data
}

export const api = {
  get:   (p, opts) => request(p, opts),        // opts me signal aata hai — request rokne ke liye
  post:  (p, body, opts) => request(p, { method: 'POST',  body, ...opts }),
  put:   (p, body) => request(p, { method: 'PUT',   body }),
  patch: (p, body) => request(p, { method: 'PATCH', body }),
  // body optional hai — kuch DELETE wajah maangte hain (jaise task delete ka reason).
  del:   (p, body) => request(p, { method: 'DELETE', body }),
}
