// ============================================================
// Printshop's row-level style picker, ported.
//
// Same behaviour as decoinks-frontend/src/components/ApparelStyleSelect.tsx —
// including rendering the panel into document.body, because the row lives in a
// table that scrolls sideways and a scroll container clips whatever overflows
// it. Only the data source differs: the CRM's own read-only BlankTex endpoint,
// which reads the very same catalogue.
// ============================================================
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Package, Search } from 'lucide-react'
import { printshop } from '../../lib/printshop.js'

const BTN = {
  display: 'flex', alignItems: 'center', gap: 6, width: '100%', minWidth: 132,
  padding: '5px 8px', border: '1px solid #d7dde5', borderRadius: 6,
  background: '#fff', font: 'inherit', fontSize: 12.5, cursor: 'pointer',
  color: '#111827', textAlign: 'left',
}
const PANEL = {
  position: 'fixed', zIndex: 4000, width: 210, maxHeight: 300,
  overflow: 'hidden', display: 'flex',
  flexDirection: 'column', background: '#fff', border: '1px solid #d7dde5',
  borderRadius: 8, boxShadow: '0 12px 30px rgba(15,23,42,.16)',
}
const ROW = {
  display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '7px 10px',
  border: 0, borderBottom: '1px solid #f1f4f8', background: 'none', font: 'inherit',
  fontSize: 12.5, cursor: 'pointer', textAlign: 'left',
}

export function ApparelStyleSelect({ value, disabled = false, onSelect, onError }) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState('')
  const [styles, setStyles] = useState([])
  const [loading, setLoading] = useState(false)
  const [at, setAt] = useState({ top: 0, left: 0 })
  const box = useRef(null)
  const panel = useRef(null)

  // Search on Printshop's side (name / code / brand / model), debounced, so the
  // FULL catalogue is reachable — not just a first page filtered in the browser,
  // which left most styles unfindable and the picker feeling stuck. The query is
  // the one the agent typed; empty shows the first page as a starting point.
  useEffect(() => {
    if (!open) return
    let live = true
    const q = search.trim()
    const t = setTimeout(() => {
      setLoading(true)
      printshop.catalog.search(q)
        .then((rows) => { if (live) setStyles(Array.isArray(rows) ? rows : []) })
        .catch(() => { if (live) setStyles([]) })
        .finally(() => { if (live) setLoading(false) })
    }, q ? 160 : 0)   // instant on open, a short beat while typing
    return () => { live = false; clearTimeout(t) }
  }, [open, search])

  // The panel is not a descendant of the button, so a click inside it would
  // otherwise read as a click away.
  useEffect(() => {
    const away = (e) => {
      if (box.current?.contains(e.target) || panel.current?.contains(e.target)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [])

  // Anchored to the viewport, the panel has to be told where the button went.
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const r = box.current?.getBoundingClientRect()
      if (!r) return
      const H = 300, W = 210
      const below = window.innerHeight - r.bottom
      setAt({
        top: below < H + 8 && r.top > below ? Math.max(8, r.top - H - 4) : r.bottom + 4,
        left: Math.max(8, Math.min(r.left, window.innerWidth - W - 8)),
      })
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
    }
  }, [open])

  // The server already returned the matches for what was typed (by name, code,
  // brand or model number), so show them as-is — re-filtering here would drop a
  // model-number match the browser can't see.
  const shown = styles

  const choose = async (style) => {
    setBusy(style.id)
    try {
      // The list row carries the name, brand, code and image but no colours or
      // sizes; the detail call brings those.
      onSelect(await printshop.catalog.get(style.id))
    } catch (err) {
      // Take the style anyway. The line keeps the name, brand and code it can
      // already see, and only the colour and size lists are missing — far better
      // than a click that appears to do nothing.
      onSelect({ ...style, colors: [], sizes: [], variants: [] })
      onError?.(`${style.sku} added, but its colours and sizes did not load: ${err?.message || 'catalogue unreachable'}`)
    } finally {
      setBusy('')
      setOpen(false)
      setSearch('')
    }
  }

  return (
    <div ref={box} style={{ position: 'relative' }}>
      <button type="button" disabled={disabled} style={{ ...BTN, opacity: disabled ? 0.55 : 1 }}
        onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open}>
        <Package size={13} style={{ flex: '0 0 auto', color: '#6b7280' }} />
        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                       color: value ? '#111827' : '#9ca3af', fontWeight: value ? 600 : 400 }}>
          {value || 'Select style'}
        </span>
        <ChevronDown size={13} style={{ flex: '0 0 auto', color: '#6b7280' }} />
      </button>

      {open && !disabled && createPortal(
        <div ref={panel} style={{ ...PANEL, top: at.top, left: at.left }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '7px 10px',
                        borderBottom: '1px solid #e8edf3' }}>
            <Search size={13} style={{ color: '#6b7280' }} />
            <input autoFocus value={search} onChange={(e) => setSearch(e.target.value)}
              placeholder="Style code, name or brand…"
              style={{ flex: 1, border: 0, outline: 'none', font: 'inherit', fontSize: 12.5 }} />
          </div>
          <div style={{ overflowY: 'auto' }}>
            {loading && <div style={{ padding: '10px', fontSize: 12, color: '#6b7280' }}>Loading…</div>}
            {!loading && shown.length === 0 &&
              <div style={{ padding: '10px', fontSize: 12, color: '#6b7280' }}>No matching style.</div>}
            {shown.map((s) => (
              // The code alone. Everything else about the style lands on the
              // line the moment it is picked, so repeating it here is noise.
              <button type="button" key={s.id} style={ROW} disabled={busy === s.id}
                onMouseDown={() => choose(s)}>
                <strong style={{ fontSize: 12.5 }}>{s.sku}</strong>
              </button>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
