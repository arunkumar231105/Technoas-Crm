// ============================================================
// Printshop's print stylesheets are written for a page of their own: they style
// `body` and `*`. Dropped into the lead panel as-is they would restyle the CRM
// around them, so every selector is prefixed at render time instead of being
// edited in the copied CSS — which is what keeps a Printshop restyle a re-copy
// rather than a merge.
// ============================================================

export function scopeCss(css, scope) {
  // Quote-aware scan. The font @import carries `wght@300;400;…` inside its URL,
  // so a naive search for the next ";" cuts the rule in half and every weight
  // after the first becomes its own broken statement.
  const findTop = (from, chars) => {
    let quote = null, depth = 0
    for (let k = from; k < css.length; k++) {
      const c = css[k]
      if (quote) { if (c === quote && css[k - 1] !== '\\') quote = null; continue }
      if (c === '"' || c === "'") { quote = c; continue }
      if (c === '(') { depth++; continue }
      if (c === ')') { depth--; continue }
      if (!depth && chars.includes(c)) return k
    }
    return -1
  }

  const rules = []
  let i = 0
  while (i < css.length) {
    while (i < css.length && /\s/.test(css[i])) i++
    if (css.startsWith('/*', i)) { const j = css.indexOf('*/', i); i = j < 0 ? css.length : j + 2; continue }
    if (i >= css.length) break

    const stop = findTop(i, '{;')
    if (stop < 0) break
    if (css[stop] === ';') {            // @import and friends — leave alone
      rules.push(css.slice(i, stop + 1).trim())
      i = stop + 1
      continue
    }

    const head = css.slice(i, stop).trim()
    let depth = 1, j = stop + 1
    while (j < css.length && depth) {
      if (css[j] === '{') depth++
      else if (css[j] === '}') depth--
      j++
    }
    const body = css.slice(stop + 1, j - 1)
    if (head.startsWith('@media') || head.startsWith('@supports')) {
      rules.push(`${head} { ${scopeCss(body, scope)} }`)
    } else if (head.startsWith('@')) {
      rules.push(`${head} { ${body} }`)   // @page, @keyframes, @font-face
    } else {
      const sel = head.split(',').map((one) => {
        const t = one.trim()
        if (!t) return t
        if (t === 'body' || t === 'html') return scope   // the document IS our container
        if (t === '*') return `${scope}, ${scope} *`
        return `${scope} ${t}`
      }).join(', ')
      rules.push(`${sel} { ${body} }`)
    }
    i = j
  }
  return rules.join('\n')
}

