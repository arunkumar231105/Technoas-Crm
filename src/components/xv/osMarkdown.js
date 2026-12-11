// Owner ke naye Order Summary prompt (24 Nov 2026) ka jawab Markdown hota hai:
// "# Order Summary", "**Customer**", "### Item N" + tables (cells me <br>), totals table,
// "### Shipping Address", "## Missing Fields · N pending" table, "## Corrections",
// "## Order Actions". Yeh file use padhti hai — dikhane, Missing Fields nikalne aur
// customer ke liye saada text banane ke liye. Koi library nahi: sirf yahi chhota sa subset.

const txt = (v) => String(v ?? '').trim()
// Wo hisse jo screen ke apne hain — AI ke wale na dikhte hain, na customer ko jaate hain.
export const OS_EXCLUDED = /^(missing fields|corrections|order actions)\b/i

/** Kya yeh owner wale Markdown format ki summary hai? (purani plain-text summary par false) */
export function isOsMarkdown(text) {
  const s = String(text || '')
  return /^#{1,3}\s+\S/m.test(s) && (/^\s*\|.*\|\s*$/m.test(s) || /^#{2,3}\s+item\b/im.test(s))
}

const splitRow = (line) => {
  let l = line.trim()
  if (l.startsWith('|')) l = l.slice(1)
  if (l.endsWith('|')) l = l.slice(0, -1)
  return l.split('|').map((c) => c.trim())
}
const isSep = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line)

/** Markdown -> blocks: { t:'h', level, text } | { t:'table', head, rows } | { t:'p', text } | { t:'li', text } */
export function parseBlocks(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n')
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) continue
    const h = line.match(/^(#{1,6})\s+(.*)$/)
    if (h) { out.push({ t: 'h', level: h[1].length, text: txt(h[2]) }); continue }
    if (/^\s*\|/.test(line)) {
      const tl = []
      while (i < lines.length && /^\s*\|/.test(lines[i])) tl.push(lines[i++])
      i--
      const rows = tl.filter((l) => !isSep(l)).map(splitRow)
      const hasHead = tl.length > 1 && isSep(tl[1])
      out.push({ t: 'table', head: hasHead ? rows[0] : [], rows: hasHead ? rows.slice(1) : rows })
      continue
    }
    const li = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/)
    if (li && !/^\s*\*\*/.test(line)) { out.push({ t: 'li', text: txt(li[1]) }); continue }
    out.push({ t: 'p', text: txt(line) })
  }
  return out
}

/** Blocks ko teen hisson me: title (H1), rakhe jaane wale, aur AI ki Missing Fields table rows. */
export function splitOsMarkdown(text) {
  const blocks = parseBlocks(text)
  const kept = []
  const missing = []
  let title = ''
  let skipLevel = 0          // >0 = is level ke excluded heading ke andar hain
  let inMissing = false
  for (const b of blocks) {
    if (b.t === 'h') {
      if (skipLevel && b.level <= skipLevel) { skipLevel = 0; inMissing = false }
      if (!skipLevel && OS_EXCLUDED.test(b.text)) { skipLevel = b.level; inMissing = /^missing/i.test(b.text); continue }
      if (!skipLevel && b.level === 1 && !title) { title = b.text; continue }
    }
    if (skipLevel) {
      if (inMissing && b.t === 'table') {
        for (const r of b.rows) {
          const [group, label, hint] = r.map((c) => plainInline(c))
          if (!r.join('').trim() || /no missing information/i.test(r.join(' '))) continue
          missing.push({ group: group || 'Order', label: label || 'Detail', hint: hint || '' })
        }
      }
      continue
    }
    kept.push(b)
  }
  return { title, kept, missing }
}

/** "**Label** value<br>…" -> saada text (bold/italic nishaan hata kar). <br> -> naya-line. */
export function plainInline(s) {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, '$1$2')
    .replace(/__(.+?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .trim()
}
/** "**Label** value" pair me "Label: value" — Messenger me ** dikhte hain, colon samajh aata hai. */
const labelled = (s) => plainInline(String(s || '').replace(/\*\*(.+?)\*\*\s*(?=\S)/g, (m, k) => (/[:—-]\s*$/.test(k) ? `**${k}** ` : `**${k}:** `)))

export const tableKind = (b) => {
  const h = (b.head || []).join(' | ').toLowerCase()
  if (/variant/.test(h) || /print\s*&\s*pricing/.test(h)) return 'cells'
  if (/total qty/.test(h) && /including/.test(h)) return 'totals'
  return 'grid'
}

/**
 * Customer ke liye saada text (Messenger / Instagram). Tables lines ban jaati hain, koi pipe
 * ya ** nahi. Missing Fields / Corrections / Order Actions pehle hi bahar.
 */
export function mdToPlain(kept) {
  const out = []
  const push = (s) => out.push(s)
  for (const b of kept) {
    if (b.t === 'h') {
      push('')
      push(/shipping address|pickup details/i.test(b.text) ? plainInline(b.text) + ':' : plainInline(b.text))
    } else if (b.t === 'p') push(labelled(b.text))
    else if (b.t === 'li') push('- ' + labelled(b.text))
    else if (b.t === 'table') {
      const kind = tableKind(b)
      if (kind === 'cells') {
        b.rows.forEach((r, i) => { if (i) push(''); r.forEach((c) => { const v = labelled(c); if (v) push(v) }) })
      } else if (kind === 'totals') {
        push('')
        for (const r of b.rows) b.head.forEach((h, i) => { const v = plainInline(r[i]); if (v) push(`${plainInline(h)}: ${v}`) })
      } else {
        for (const r of b.rows) {
          const parts = []
          let lead = ''
          b.head.forEach((h, i) => {
            const v = plainInline(r[i]); const k = plainInline(h)
            if (!v) return
            if (k === '#' || !k) lead = v + '. '
            else parts.push(`${k.replace(/\s*\(.*?\)\s*/g, ' ').trim()}: ${v}`)
          })
          if (!b.head.length) parts.push(...r.map(plainInline).filter(Boolean))
          push(lead + parts.join(' · '))
        }
      }
    }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** to-quote ko bhejne ke liye: wahi summary, magar Missing/Corrections/Order Actions ke bina. */
export function stripExcluded(text) {
  if (!isOsMarkdown(text)) return String(text || '')
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n')
  const keep = []
  let skip = 0
  for (const l of lines) {
    const h = l.match(/^(#{1,6})\s+(.*)$/)
    if (h) {
      if (skip && h[1].length <= skip) skip = 0
      if (!skip && OS_EXCLUDED.test(h[2].trim())) { skip = h[1].length; continue }
    }
    if (!skip) keep.push(l)
  }
  return keep.join('\n').trim()
}

/** Lamba text paragraphs par `max` harf ke tukdon me (Messenger ~1900, Instagram ~900). */
export function splitForSend(text, max) {
  const parts = []
  let cur = ''
  for (const para of String(text || '').split('\n\n')) {
    const add = cur ? cur + '\n\n' + para : para
    if (add.length <= max) { cur = add; continue }
    if (cur) parts.push(cur)
    cur = para
    while (cur.length > max) {
      const cut = cur.lastIndexOf('\n', max)
      const at = cut > max / 5 ? cut : max
      parts.push(cur.slice(0, at)); cur = cur.slice(at).replace(/^\n/, '')
    }
  }
  if (cur) parts.push(cur)
  return parts
}
