// Catalog filters — the same filters as the Blanktex catalog site (web/src/components/
// Filters.jsx): Cut (Men / Women / Adult / Youth), Colors, Brand, Fabric Weight,
// Composition, Size, Sleeve Length, Neckline, Features, Tag. Options and their counts
// come from the site's own /products facets, so both always agree (owner, 10 Dec 2026).
// Category stays the pill row above the grid.
import { useState } from 'react'

export const FACET_ORDER = ['cut', 'color', 'brand', 'weight', 'composition', 'size', 'sleeve', 'neck', 'feature', 'tag']
export const FACET_LABELS = {
  cut: 'Cut (Men / Women)', color: 'Colors', brand: 'Brand', weight: 'Fabric Weight', composition: 'Composition',
  size: 'Size', sleeve: 'Sleeve Length', neck: 'Neckline', feature: 'Features', tag: 'Tag',
}
const OPEN_BY_DEFAULT = new Set(['cut', 'color', 'size'])
const PREVIEW = 6

const Chevron = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="fgroup__caret" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
const Tick = ({ size = 12 }) => <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
const Cross = () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>

/** Query string for the selected filters: { cut: ['Women'] } → "cut=Women". */
export function filterQuery(filters) {
  return FACET_ORDER.filter((k) => filters[k]?.length).map((k) => `${k}=${encodeURIComponent(filters[k].join(','))}`).join('&')
}
export const filterCount = (filters) => FACET_ORDER.reduce((n, k) => n + (filters[k]?.length || 0), 0)
export function toggleFilter(filters, key, value) {
  const cur = filters[key] || []
  const next = cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value]
  const out = { ...filters, [key]: next }
  if (!next.length) delete out[key]
  return out
}

function Group({ name, options, onToggle }) {
  const selectedCount = options.filter((o) => o.selected).length
  const [open, setOpen] = useState(OPEN_BY_DEFAULT.has(name) || selectedCount > 0)
  const [all, setAll] = useState(false)
  const [find, setFind] = useState('')
  if (!options.length) return null
  const filtered = find ? options.filter((o) => o.label.toLowerCase().includes(find.toLowerCase())) : options
  const shown = all || find || name === 'color' ? filtered : filtered.slice(0, PREVIEW)
  return (
    <section className={`fgroup ${open ? 'is-open' : ''}`} data-facet={name}>
      <button type="button" className="fgroup__head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span>{FACET_LABELS[name]}{selectedCount > 0 && <em className="fgroup__badge">{selectedCount}</em>}</span>
        <Chevron />
      </button>
      <div className="fgroup__body">
        <div className="fgroup__inner">
          {name === 'color' ? (
            <div className="color-grid">
              {options.map((o) => (
                <button key={o.value} type="button" className={`color-chip ${o.selected ? 'is-selected' : ''} ${o.count === 0 ? 'is-empty' : ''}`}
                  style={{ background: o.swatch || '#ccc' }} onClick={() => onToggle(name, o.value)}
                  title={`${o.label} (${o.count})`} aria-label={`${o.label} (${o.count})`} aria-pressed={o.selected}>
                  {o.selected && <Tick size={16} />}
                </button>
              ))}
            </div>
          ) : (
            <>
              {options.length > 8 && (
                <input className="fgroup__find" value={find} onChange={(e) => setFind(e.target.value)} placeholder={`Search ${FACET_LABELS[name].toLowerCase()}…`} aria-label={`Search ${FACET_LABELS[name]}`} />
              )}
              <ul className="fopts">
                {shown.map((o) => (
                  <li key={o.value}>
                    <label className={`fopt ${o.count === 0 ? 'is-empty' : ''}`}>
                      <input type="checkbox" checked={o.selected} onChange={() => onToggle(name, o.value)} />
                      <span className="fopt__box"><Tick /></span>
                      <span className="fopt__label">{o.label}</span>
                      <span className="fopt__count">({o.count})</span>
                    </label>
                  </li>
                ))}
              </ul>
            </>
          )}
          {name !== 'color' && !find && options.length > PREVIEW && (
            <button type="button" className="link-btn" onClick={() => setAll((v) => !v)}>{all ? 'Show less' : `Show all (${options.length})`}</button>
          )}
        </div>
      </div>
    </section>
  )
}

export function FilterSidebar({ facets, onToggle, busy, onClear }) {
  if (!facets) return <div className="filters filters--loading" aria-hidden="true">{Array.from({ length: 6 }).map((_, i) => <div key={i} className="sk sk--filter" />)}</div>
  return (
    <div className={`filters ${busy ? 'is-busy' : ''}`}>
      <div className="filters__head"><span>Filter by</span>{onClear && <button type="button" className="link-btn" onClick={onClear}>Clear all</button>}</div>
      {FACET_ORDER.filter((k) => facets[k]?.length).map((k) => <Group key={k} name={k} options={facets[k]} onToggle={onToggle} />)}
    </div>
  )
}

export function ActiveFilters({ facets, filters, onToggle, onClear }) {
  const chips = FACET_ORDER.flatMap((k) => (filters[k] || []).map((v) => ({
    key: k, value: v, label: facets?.[k]?.find((o) => o.value === v)?.label || v,
  })))
  if (!chips.length) return null
  return (
    <div className="active-filters">
      {chips.map((c) => (
        <button key={`${c.key}-${c.value}`} type="button" className="afchip" onClick={() => onToggle(c.key, c.value)} aria-label={`Remove ${FACET_LABELS[c.key]}: ${c.label}`}>
          <span className="afchip__k">{FACET_LABELS[c.key].replace(/ \(.*\)$/, '')}:</span> {c.label} <Cross />
        </button>
      ))}
      <button type="button" className="link-btn" onClick={onClear}>Clear all</button>
    </div>
  )
}
