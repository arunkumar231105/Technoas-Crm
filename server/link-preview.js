// ── Link preview ────────────────────────────────────────────────────────────
//
// Customer aksar tasveer ke bajaye uska LINK bhejta hai (share.google, pinterest,
// youtube). Meta ka inbox us link ko khud khol kar thumbnail dikha deta hai;
// hamare paas message me sirf text aata hai — koi attachment nahi — isliye chat me
// sirf URL padha rehta tha aur agent ko har baar click karke dekhna padta tha.
//
// Yahan wo link server se khola jaata hai aur uske OpenGraph tags padhe jaate hain.
//
// Ye URL customer ke bheje hue hote hain, isliye teen cheezein zaroori hain:
//
//   * Sirf http/https. file:, gopher:, data: jaise scheme kabhi nahi.
//   * Har hop ka IP check. Ek link "http://127.0.0.1:5436" ya kisi aise naam par
//     ja sakta hai jo hamare apne network ke andar khulta ho — us se hamare hi
//     database/admin panel padhe ja sakte the. Redirect bhi isi tarah use ho sakta
//     hai, isliye har hop dobara jaancha jata hai, sirf pehla nahi.
//   * Waqt aur size ki had. Ek slow ya bahut bada page hamara backend atka sakta
//     hai — wahi ek baar ho chuka hai.
import dns from 'node:dns/promises'
import net from 'node:net'

const TIMEOUT_MS = 6000
// OG tags hamesha <head> me upar nahi hote — YouTube ka og:image 700 KB ke baad
// aata hai. Isliye had badi rakhi hai, par jaise hi image aur title mil jaayein
// padhna wahin rok dete hain, poora page nahi utarta.
const MAX_BYTES = 1536 * 1024
const MAX_HOPS = 4
const TTL_MS = 6 * 60 * 60 * 1000
const MAX_CACHE = 800

const cache = new Map()           // url -> { at, data }

/** Andar ka pata? (loopback, LAN, link-local, CGNAT, aur IPv6 ke barabar.) */
function isPrivate(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number)
    if (a === 0 || a === 10 || a === 127) return true
    if (a === 169 && b === 254) return true                 // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 100 && b >= 64 && b <= 127) return true       // CGNAT
    if (a >= 224) return true                               // multicast / reserved
    return false
  }
  const s = String(ip).toLowerCase()
  if (s === '::1' || s === '::') return true
  if (s.startsWith('fc') || s.startsWith('fd')) return true // unique-local
  if (s.startsWith('fe80')) return true                     // link-local
  if (s.startsWith('::ffff:')) return isPrivate(s.slice(7)) // IPv4 ko IPv6 ki shakal me
  return false
}

async function assertPublic(hostname) {
  if (net.isIP(hostname)) {
    if (isPrivate(hostname)) throw new Error('that address is not reachable from here')
    return
  }
  let ips = []
  try { ips = await dns.lookup(hostname, { all: true }) }
  catch { throw new Error('could not look that address up') }
  if (!ips.length) throw new Error('could not look that address up')
  // Ek bhi andar ka nikla to chhod do — DNS ek naam ke kai pate de sakta hai.
  for (const { address } of ips) if (isPrivate(address)) throw new Error('that address is not reachable from here')
}

/** Ek URL kholne layak hai? Nahi to throw. Preview aur download dono ise lagate hain. */
export async function assertPublicUrl(raw) {
  let u
  try { u = new URL(String(raw || '')) } catch { throw new Error('not a link') }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('only web links')
  await assertPublic(u.hostname)
  return u
}

const META = /<meta\s+[^>]*>/gi
const ATTR = (tag, name) => {
  const m = new RegExp(`(?:property|name)\\s*=\\s*["']${name}["']`, 'i').test(tag)
    ? /content\s*=\s*["']([^"']*)["']/i.exec(tag) : null
  return m ? m[1] : null
}

function readTags(html, base) {
  const out = {}
  for (const tag of html.match(META) || []) {
    for (const [key, prop] of [['image', 'og:image'], ['title', 'og:title'],
      ['description', 'og:description'], ['site', 'og:site_name'],
      ['image', 'twitter:image'], ['title', 'twitter:title'], ['description', 'twitter:description']]) {
      if (out[key]) continue
      const v = ATTR(tag, prop)
      if (v) out[key] = v.trim()
    }
  }
  if (!out.title) {
    const t = /<title[^>]*>([\s\S]{0,300}?)<\/title>/i.exec(html)
    if (t) out.title = t[1].replace(/\s+/g, ' ').trim()
  }
  if (out.image) { try { out.image = new URL(out.image, base).toString() } catch { delete out.image } }
  for (const k of Object.keys(out)) {
    out[k] = String(out[k]).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').slice(0, 300)
  }
  return out
}

/** Ek link ka preview. Kabhi throw nahi karta — na mile to { ok:false, reason }. */
export async function linkPreview(rawUrl) {
  const key = String(rawUrl || '').trim()
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.data

  const save = (data) => {
    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value)
    cache.set(key, { at: Date.now(), data })
    return data
  }

  let url
  try { url = new URL(key) } catch { return save({ ok: false, reason: 'not a link' }) }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return save({ ok: false, reason: 'only web links' })

  try {
    let current = url
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      await assertPublic(current.hostname)               // har hop par, sirf pehle par nahi
      const ac = new AbortController()
      const timer = setTimeout(() => ac.abort(), TIMEOUT_MS)
      let res
      try {
        res = await fetch(current, {
          redirect: 'manual', signal: ac.signal,
          headers: {
            // Bina iske kai site OG tags dete hi nahi.
            'User-Agent': 'Mozilla/5.0 (compatible; DecoinksCRM link preview)',
            Accept: 'text/html,application/xhtml+xml',
          },
        })
      } finally { clearTimeout(timer) }

      if (res.status >= 300 && res.status < 400) {
        const next = res.headers.get('location')
        if (!next) return save({ ok: false, reason: 'link went nowhere' })
        current = new URL(next, current)
        continue
      }
      if (!res.ok) return save({ ok: false, reason: `site said ${res.status}` })
      const type = res.headers.get('content-type') || ''
      if (type.startsWith('image/')) {
        return save({ ok: true, url: current.toString(), image: current.toString(), site: current.hostname })
      }
      if (!type.includes('html')) return save({ ok: false, reason: 'not a page' })

      // Google ke image-share link "google.com/imgres?imgurl=..." par pahunchte
      // hain. Us page par OG tags hote hi nahi — asli tasveer ka pata query me
      // padha hota hai. Customer ke bheje share.google link isi raste aate hain.
      const imgurl = current.searchParams.get('imgurl')
      if (imgurl) {
        try {
          const img = new URL(imgurl, current)
          if (img.protocol === 'http:' || img.protocol === 'https:') {
            const from = current.searchParams.get('imgrefurl')
            return save({
              ok: true, url: from || current.toString(), image: img.toString(),
              site: (() => { try { return new URL(from || img).hostname } catch { return img.hostname } })(),
              title: current.searchParams.get('title') || undefined,
            })
          }
        } catch { /* query me theek URL nahi — neeche OG tags dekh lenge */ }
      }

      // Poora page nahi — bas itna ki <head> aa jaye.
      const reader = res.body?.getReader?.()
      let html = ''
      if (reader) {
        const dec = new TextDecoder('utf-8', { fatal: false })
        let got = 0
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          got += value.byteLength
          html += dec.decode(value, { stream: true })
          // Jo chahiye wo mil gaya to aage padhne ka koi faayda nahi.
          const enough = /og:image|twitter:image/i.test(html) && /og:title|twitter:title|<\/title>/i.test(html)
          if (got >= MAX_BYTES || enough || /<\/head>/i.test(html)) { try { await reader.cancel() } catch { /* ignore */ } break }
        }
      } else {
        html = (await res.text()).slice(0, MAX_BYTES)
      }
      const tags = readTags(html, current.toString())
      if (!tags.image && !tags.title) return save({ ok: false, reason: 'nothing to show' })
      return save({ ok: true, url: current.toString(), site: tags.site || current.hostname, ...tags })
    }
    return save({ ok: false, reason: 'too many redirects' })
  } catch (e) {
    const why = e?.name === 'AbortError' ? 'the site took too long' : (e?.message || 'could not open it')
    return save({ ok: false, reason: why })
  }
}
