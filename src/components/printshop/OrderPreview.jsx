// ============================================================
// The sales order, as a clean document the agent reviews before sending.
//
// Rendered from what Printshop stored (order getById — header, item lines and
// the uploaded artworks). A compact layout rather than a port of Printshop's
// 900-line OrderPrintPage: it carries the header, the lines per order type, the
// artworks (the thing a work order exists to carry) and the totals. Captured for
// Send to Chat from `.ps-order-print .page`, so image and PDF both work.
// ============================================================
import { useEffect, useState } from 'react'
import { printshop } from '../../lib/printshop.js'

const money = (n, cur = 'USD') => {
  const v = Number(n ?? 0) || 0
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur }).format(v) }
  catch { return `$${v.toFixed(2)}` }
}
const fmtDate = (d) => d ? new Date(d).toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' }) : '—'
const CO = { address: 'Suite 111, 1218 Magnolia Avenue', city: 'Corona, CA 92881, United States', email: 'info@decoinks.com', phone: '+1 (714) 790-1460' }

const th = { textAlign: 'left', padding: '7px 8px', fontSize: 10, fontWeight: 700, color: '#0f1f3d', background: '#eef2f7', borderBottom: '1.5px solid #d7deea', textTransform: 'uppercase', letterSpacing: '0.03em' }
const td = { padding: '7px 8px', fontSize: 11.5, color: '#1f2937', borderBottom: '1px solid #eef2f7', verticalAlign: 'top' }

function ItemsTable({ order }) {
  const items = Array.isArray(order.items) ? order.items : []
  const cur = order.currency || 'USD'
  if (order.order_type === 'dtf') {
    return (
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr><th style={th}>#</th><th style={th}>Artwork</th><th style={th}>Artwork No</th><th style={th}>Size</th><th style={{ ...th, textAlign: 'right' }}>Qty</th><th style={{ ...th, textAlign: 'right' }}>Rate</th><th style={{ ...th, textAlign: 'right' }}>Amount</th></tr></thead>
        <tbody>{items.map((it, i) => (
          <tr key={it.id || i}><td style={td}>{i + 1}</td><td style={td}>{it.artwork_name || 'DTF Transfer'}</td><td style={td}>{it.artwork_no || '—'}</td><td style={td}>{it.size || (it.width_inches && it.height_inches ? `${it.width_inches}" × ${it.height_inches}"` : '—')}</td><td style={{ ...td, textAlign: 'right' }}>{it.qty}</td><td style={{ ...td, textAlign: 'right' }}>{money(it.unit_price, cur)}</td><td style={{ ...td, textAlign: 'right', fontWeight: 700 }}>{money(it.amount, cur)}</td></tr>
        ))}</tbody>
      </table>
    )
  }
  if (order.order_type === 'gangsheet') {
    return (
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr><th style={th}>#</th><th style={th}>Gangsheet Size</th><th style={{ ...th, textAlign: 'right' }}>Artworks</th><th style={{ ...th, textAlign: 'right' }}>Sheets</th><th style={{ ...th, textAlign: 'right' }}>Price/Sheet</th><th style={{ ...th, textAlign: 'right' }}>Amount</th></tr></thead>
        <tbody>{items.map((it, i) => (
          <tr key={it.id || i}><td style={td}>{i + 1}</td><td style={td}>{it.size || '—'}</td><td style={{ ...td, textAlign: 'right' }}>{it.no_artworks || 1}</td><td style={{ ...td, textAlign: 'right' }}>{it.qty}</td><td style={{ ...td, textAlign: 'right' }}>{money(it.price_per_sheet, cur)}</td><td style={{ ...td, textAlign: 'right', fontWeight: 700 }}>{money(it.amount, cur)}</td></tr>
        ))}</tbody>
      </table>
    )
  }
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
      <thead><tr><th style={th}>#</th><th style={th}>Category</th><th style={th}>Item</th><th style={th}>Color</th><th style={th}>Size</th><th style={{ ...th, textAlign: 'right' }}>Qty</th><th style={{ ...th, textAlign: 'right' }}>Unit Price</th><th style={{ ...th, textAlign: 'right' }}>Amount</th></tr></thead>
      <tbody>{items.map((it, i) => (
        <tr key={it.id || i}><td style={td}>{i + 1}</td><td style={td}>{it.category || '—'}</td><td style={td}>{it.item || it.description || 'Item'}</td><td style={td}>{it.color || it.colors || '—'}</td><td style={td}>{it.size || it.sizes || '—'}</td><td style={{ ...td, textAlign: 'right' }}>{it.qty}</td><td style={{ ...td, textAlign: 'right' }}>{money(it.unit_price, cur)}</td><td style={{ ...td, textAlign: 'right', fontWeight: 700 }}>{money(it.amount, cur)}</td></tr>
      ))}</tbody>
    </table>
  )
}

export function OrderPreview({ orderId, order: given, onClose, notify }) {
  const [order, setOrder] = useState(given ?? null)
  const [loading, setLoading] = useState(!given)

  useEffect(() => {
    if (given || !orderId) return
    let live = true
    setLoading(true)
    printshop.orders.get(orderId)
      .then((o) => { if (live) setOrder(o) })
      .catch((e) => notify?.(e?.message || 'Order could not be loaded', 'error'))
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [orderId, given, notify])

  if (loading || !order) {
    return <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', minHeight: 240, fontFamily: 'Inter,sans-serif', color: '#64748b', fontSize: 15 }}>Loading order…</div>
  }

  const cur = order.currency || 'USD'
  const artworks = Array.isArray(order.artworks) ? order.artworks : []
  const totalQty = (order.items || []).reduce((s, i) => s + (Number(i.qty) || 0), 0)

  return (
    <div className="ps-order-print" style={{ background: '#f1f5f9', padding: 12 }}>
      <div className="page" style={{ maxWidth: 900, margin: '0 auto', background: '#fff', padding: '26px 28px', fontFamily: 'Inter, system-ui, sans-serif', color: '#111827', boxShadow: '0 1px 4px rgba(0,0,0,.06)' }}>
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '2px solid #e5e7eb', paddingBottom: 16, marginBottom: 16 }}>
          <div>
            <img src="/decoinks-logo.png" alt="Decoinks" style={{ height: 40 }} />
            <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: 2, color: '#94a3b8', marginTop: 4 }}>PRINTSHOP OS</div>
            <div style={{ fontSize: 10.5, color: '#6b7280', marginTop: 8, lineHeight: 1.6 }}>
              <div>📍 {CO.address}, {CO.city}</div><div>✉️ {CO.email}</div><div>📞 {CO.phone}</div>
            </div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: 30, fontWeight: 900, color: '#0f1f3d', letterSpacing: 2 }}>SALES ORDER</div>
            <table style={{ marginLeft: 'auto', marginTop: 8, fontSize: 11.5 }}><tbody>
              <tr><td style={{ color: '#6b7280', padding: '2px 8px 2px 0' }}>Order No</td><td style={{ fontWeight: 700 }}>{order.order_number}</td></tr>
              <tr><td style={{ color: '#6b7280', padding: '2px 8px 2px 0' }}>Order Date</td><td>{fmtDate(order.created_at)}</td></tr>
              <tr><td style={{ color: '#6b7280', padding: '2px 8px 2px 0' }}>Deadline</td><td>{fmtDate(order.deadline)}</td></tr>
              <tr><td style={{ color: '#6b7280', padding: '2px 8px 2px 0' }}>Status</td><td style={{ fontWeight: 700 }}>{order.status}</td></tr>
              {order.invoice_number && <tr><td style={{ color: '#6b7280', padding: '2px 8px 2px 0' }}>Invoice</td><td>{order.invoice_number}</td></tr>}
            </tbody></table>
          </div>
        </div>

        {/* Customer */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 16 }}>
          <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, padding: '10px 12px' }}>
            <div style={{ fontSize: 9, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 1 }}>Customer</div>
            <div style={{ fontSize: 13, fontWeight: 700, marginTop: 3 }}>{order.customer_name || order.supplier_name || '—'}</div>
            {order.shipping_address && <div style={{ fontSize: 11, color: '#6b7280', marginTop: 3 }}>{order.shipping_address}</div>}
          </div>
          <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, padding: '10px 12px' }}>
            <div style={{ fontSize: 9, fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: 1 }}>Production</div>
            <div style={{ fontSize: 11.5, marginTop: 3 }}>Type: <b style={{ textTransform: 'capitalize' }}>{order.order_type}</b></div>
            {order.production_partner && <div style={{ fontSize: 11.5, marginTop: 2 }}>Partner: {order.production_partner}</div>}
            <div style={{ fontSize: 11.5, marginTop: 2 }}>Total Qty: <b>{totalQty}</b></div>
          </div>
        </div>

        {/* Items */}
        <div style={{ border: '1px solid #e5e7eb', borderRadius: 8, overflow: 'hidden', marginBottom: 16 }}>
          <ItemsTable order={order} />
        </div>

        {/* Artworks */}
        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 11, fontWeight: 800, color: '#0f1f3d', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 8 }}>Artworks ({artworks.length})</div>
          {artworks.length === 0 ? (
            <div style={{ fontSize: 11, color: '#9ca3af', border: '1px dashed #e5e7eb', borderRadius: 8, padding: '14px', textAlign: 'center' }}>No artwork attached yet.</div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: `repeat(${artworks.length <= 3 ? artworks.length : 4}, 1fr)`, gap: 8 }}>
              {artworks.map((a) => (
                <div key={a.id} style={{ border: '1px solid #e5e7eb', borderRadius: 8, overflow: 'hidden' }}>
                  <div style={{ height: 96, background: '#f8fafc', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    {a.file_url && a.file_type !== 'pdf'
                      ? <img src={a.file_url} alt={a.name} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} crossOrigin="anonymous" />
                      : <span style={{ fontSize: 10, color: '#9ca3af' }}>{(a.file_type || 'file').toUpperCase()}</span>}
                  </div>
                  <div style={{ padding: '5px 7px' }}>
                    <div style={{ fontSize: 10, fontWeight: 700 }}>{a.artwork_no || '—'}</div>
                    <div style={{ fontSize: 10, color: '#6b7280', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.name}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Totals */}
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <table style={{ fontSize: 12 }}><tbody>
            {order.subtotal != null && <tr><td style={{ color: '#6b7280', padding: '2px 18px 2px 0' }}>Subtotal</td><td style={{ textAlign: 'right', fontWeight: 600 }}>{money(order.subtotal, cur)}</td></tr>}
            <tr><td style={{ color: '#0f1f3d', padding: '6px 18px 2px 0', fontWeight: 800, fontSize: 13 }}>Total</td><td style={{ textAlign: 'right', fontWeight: 800, fontSize: 13, color: '#0f1f3d' }}>{money(order.total, cur)}</td></tr>
          </tbody></table>
        </div>

        <div style={{ textAlign: 'center', color: '#94a3b8', fontSize: 11, marginTop: 18 }}>————— Thank you for your business! —————</div>
      </div>
    </div>
  )
}
