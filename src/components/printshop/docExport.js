/**
 * Turning an open preview into a real document — a picture or a paginated PDF.
 *
 * The previews live inside a full-screen modal whose panel is `overflow-hidden`
 * and clipped to the viewport, so the browser's own `window.print()` only ever
 * captured the first screenful — a long invoice printed cut off. Instead we
 * photograph the whole preview node with html2canvas (which renders the element
 * at its full scroll height, not just what is visible) and lay that image across
 * as many A4 pages as it needs. Nothing is clipped; the whole document comes out.
 */

/** Photograph the full preview node named by `selector` (its entire height). */
export async function captureCanvas(selector, scale = 1.6) {
  const node = document.querySelector(selector)
  if (!node) throw new Error('The preview is not open')
  // Wait only as long as the images inside actually need — the logo and the QR
  // codes — instead of a blind fixed delay, then one paint. That keeps the
  // capture both reliable and quick.
  // Artwork thumbnails are resized on the server on first request and can take seconds; a 1.2 s wait sent
  // documents with the first rows' artwork and empty boxes below (owner, 1 Dec 2026). Wait up to 15 s each.
  const imgs = [...node.querySelectorAll('img')]
  await Promise.all(imgs.map((im) => im.complete
    ? null
    : new Promise((r) => { im.addEventListener('load', r, { once: true }); im.addEventListener('error', r, { once: true }); setTimeout(r, 15000) })))
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  const { default: html2canvas } = await import('html2canvas')
  return html2canvas(node, {
    scale,
    backgroundColor: '#ffffff',
    useCORS: true,
    logging: false,
    imageTimeout: 4000,
    removeContainer: true,
    // Capture the element at its own full size, never the clipped viewport.
    windowWidth: node.scrollWidth,
    windowHeight: node.scrollHeight,
  })
}

/**
 * A jsPDF document built from a canvas, fit to A4 width and sliced across as
 * many pages as the height needs — so the whole document is present, at a
 * readable size, instead of one page shrunk to nothing.
 */
export async function buildPdf(canvas) {
  const { jsPDF } = await import('jspdf')
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' })
  const pageW = pdf.internal.pageSize.getWidth()
  const pageH = pdf.internal.pageSize.getHeight()
  const iw = canvas.width, ih = canvas.height
  const fit = pageW / iw                 // scale that makes the document fill the page width
  const fullH = ih * fit                 // the whole document's height once fit to width, in pt

  if (fullH <= pageH + 1) {
    // Fits on a single page — place it whole.
    const jpeg = canvas.toDataURL('image/jpeg', 0.92)
    pdf.addImage(jpeg, 'JPEG', 0, 0, pageW, fullH)
    return pdf
  }

  // Taller than a page: cut the source canvas into page-height bands and put
  // each band on its own page.
  const bandPx = Math.floor(pageH / fit)   // source pixels that fill one printed page
  const slice = document.createElement('canvas')
  const sctx = slice.getContext('2d')
  slice.width = iw
  let y = 0, first = true
  while (y < ih) {
    const h = Math.min(bandPx, ih - y)
    slice.height = h
    sctx.fillStyle = '#ffffff'
    sctx.fillRect(0, 0, iw, h)
    sctx.drawImage(canvas, 0, y, iw, h, 0, 0, iw, h)
    const jpeg = slice.toDataURL('image/jpeg', 0.92)
    if (!first) pdf.addPage()
    pdf.addImage(jpeg, 'JPEG', 0, 0, pageW, h * fit)
    y += h
    first = false
  }
  return pdf
}

/** Build the PDF and hand it to the browser as a download. */
export async function downloadPdf(selector, baseName) {
  const canvas = await captureCanvas(selector)
  const pdf = await buildPdf(canvas)
  pdf.save(`${baseName || 'document'}.pdf`)
}
