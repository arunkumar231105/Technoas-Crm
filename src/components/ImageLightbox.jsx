// Full-screen picture (owner, 1 Dec 2026): click a thumbnail in any vault and the artwork opens large over
// the page. Close with ✕, Esc, or a click on the dark area. A click on the picture switches between
// "fit to screen" and its real size (scroll to look around). Rendered into <body>, so no table, sticky
// column or side panel can clip it.
//   <ImageLightbox src={url} preview={smallUrl} title="AW-…" onClose={() => …} />
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

const icon = (d) => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>

export default function ImageLightbox({ src, preview = '', title = '', onClose, error = '' }) {
  const [real, setReal] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => { setLoaded(false); setFailed(false); setReal(false) }, [src])
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', k, true)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { window.removeEventListener('keydown', k, true); document.body.style.overflow = prev }
  }, [onClose])
  const shown = loaded ? src : failed ? preview : preview || src
  const problem = error || (failed && !preview ? 'Preview not available' : '')
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={title || 'Artwork'} data-testid="image-lightbox"
      style={{ position: 'fixed', inset: 0, zIndex: 2147483000, background: 'rgba(8,12,22,.92)', display: 'flex', flexDirection: 'column' }}
      onClick={onClose}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', color: '#fff' }} onClick={(e) => e.stopPropagation()}>
        <b style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 15 }}>{title}</b>
        {src && <button type="button" onClick={() => setReal((v) => !v)} title={real ? 'Fit to screen' : 'Real size'}
          style={{ height: 36, padding: '0 12px', borderRadius: 8, border: '1px solid #ffffff40', background: 'transparent', color: '#fff', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
          {real ? 'Fit to screen' : 'Real size'}</button>}
        <button type="button" onClick={onClose} aria-label="Close" title="Close (Esc)"
          style={{ width: 40, height: 40, borderRadius: '50%', border: 0, background: '#ffffff26', color: '#fff', display: 'grid', placeItems: 'center', cursor: 'pointer' }}>
          {icon(<><path d="M18 6 6 18" /><path d="m6 6 12 12" /></>)}</button>
      </div>
      <div style={{ flex: 1, minHeight: 0, overflow: real ? 'auto' : 'hidden', display: 'grid', placeItems: real ? 'start center' : 'center', padding: real ? 0 : '0 16px 16px' }}>
        {problem && !shown
          ? <span style={{ color: '#cbd5e1', fontSize: 14 }}>{problem}</span>
          : !shown
            ? <span style={{ color: '#cbd5e1', fontSize: 14 }}>Loading…</span>
            : <img src={shown} alt={title} draggable={false}
                onClick={(e) => { e.stopPropagation(); setReal((v) => !v) }}
                style={real
                  ? { maxWidth: 'none', maxHeight: 'none', cursor: 'zoom-out', background: 'repeating-conic-gradient(#e5e7eb 0 25%, #fff 0 50%) 0 0/20px 20px' }
                  : { maxWidth: '100%', maxHeight: '100%', objectFit: 'contain', cursor: 'zoom-in', background: 'repeating-conic-gradient(#e5e7eb 0 25%, #fff 0 50%) 0 0/20px 20px', borderRadius: 6 }} />}
        {src && !loaded && !failed && <img src={src} alt="" style={{ display: 'none' }} onLoad={() => setLoaded(true)} onError={() => setFailed(true)} />}
      </div>
    </div>,
    document.body,
  )
}
