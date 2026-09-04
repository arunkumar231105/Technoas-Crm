// ============================================================
// A sales order written directly — no invoice behind it.
//
// The customer is filled in; the agent picks the order type and enters the
// lines, and Save posts them to Printshop's own orders service (orders.create),
// which mints the ORD- number and computes the totals. Artwork is attached
// afterwards on the Sales Order tab, the same as for a converted order.
//
// A lean sibling of the invoice form: order lines carry the order service's own
// field names (item, price_per_sheet, artwork_name…), and there is no payment
// block — a sales order is the production document, not the bill.
// ============================================================
import { useEffect, useMemo, useRef, useState } from 'react'
import { Package, Plus, Save, Trash2 } from 'lucide-react'
import { printshop } from '../../lib/printshop.js'
import { ApparelStyleSelect } from './ApparelStyleSelect.jsx'

const uid = () => Math.random().toString(36).slice(2, 9)
const cn = (...xs) => xs.filter(Boolean).join(' ')
const fmt = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

const APPAREL_CATEGORIES = ['T-Shirt', 'Hoodie', 'Sweatshirt', 'Polo Shirt', 'Tank Top', 'Long Sleeve', 'Jacket', 'Cap / Hat', 'Kids Apparel', 'Other']
const GS_SIZES = ['22"x60"', '22"x120"', '24"x60"', '30"x60"']
const TYPES = [
  { key: 'apparel', label: '👕 Custom Printed Apparel' },
  { key: 'dtf', label: '🖨️ DTF Transfers' },
  { key: 'gangsheet', label: '📐 Gangsheet' },
]

const line = (a) => a ? [a.line1, a.line2, a.city, a.state, a.zipcode, a.country].map((v) => String(v ?? '').trim()).filter(Boolean).join(', ') : ''

export function PrintshopOrderForm({ conversationId, customer, agentName, onSaved, onCancel, notify }) {
  const [orderType, setOrderType] = useState('apparel')
  const [apparel, setApparel] = useState([])
  const [transfers, setTransfers] = useState([])
  const [gangsheets, setGangsheets] = useState([])
  const [rush, setRush] = useState(0)
  const [shipping, setShipping] = useState(0)
  const [discountPct, setDiscountPct] = useState(0)
  const [notes, setNotes] = useState('')
  const [deadline, setDeadline] = useState('')
  const [saving, setSaving] = useState(false)

  // Addresses off the customer, for the order snapshot.
  const addrs = Array.isArray(customer?.addresses) ? customer.addresses : []
  const shipAddr = line(addrs.find((a) => a.address_type === 'shipping')) || line(addrs.find((a) => a.address_type === 'billing'))

  const rows = orderType === 'apparel' ? apparel : orderType === 'dtf' ? transfers : gangsheets
  const typeLocked = rows.length > 0

  /* rows */
  const updA = (id, p) => setApparel((x) => x.map((r) => r.id === id ? { ...r, ...p } : r))
  const updT = (id, p) => setTransfers((x) => x.map((r) => r.id === id ? { ...r, ...p } : r))
  const updG = (id, p) => setGangsheets((x) => x.map((r) => r.id === id ? { ...r, ...p } : r))
  const addA = () => setApparel((x) => [...x, { id: uid(), category: 'T-Shirt', item: '', color: '', size: '', qty: 1, unitPrice: 0 }])
  const addT = () => setTransfers((x) => [...x, { id: uid(), artworkName: 'DTF Transfer', artworkNo: '', width: '', height: '', qty: 1, unitPrice: 0 }])
  const addG = () => setGangsheets((x) => [...x, { id: uid(), size: '22"x60"', noArtworks: 1, qtySheets: 1, pricePerSheet: 18 }])

  const linkStyle = (id, style) => setApparel((x) => x.map((it) => it.id === id ? {
    ...it, styleId: style.id, styleCode: style.sku, brand: style.brand,
    item: it.item || style.name,
    availableColors: style.colors ?? [], availableSizes: style.sizes ?? [], availableVariants: style.variants ?? [],
  } : it))
  const pickColor = (row, colorId) => {
    const c = row.availableColors?.find((v) => v.style_color_id === colorId)
    const sku = row.availableVariants?.find((v) => v.style_color_id === colorId && v.style_size_id === row.sizeId)
    updA(row.id, { colorId, color: c?.display_name ?? '', sku: sku?.sku_code ?? '' })
  }
  const pickSize = (row, sizeId) => {
    const z = row.availableSizes?.find((v) => v.style_size_id === sizeId)
    const sku = row.availableVariants?.find((v) => v.style_size_id === sizeId && v.style_color_id === row.colorId)
    updA(row.id, { sizeId, size: z?.size_name ?? '', sku: sku?.sku_code ?? '' })
  }

  /* totals */
  const itemsTotal = useMemo(() => {
    if (orderType === 'apparel') return apparel.reduce((s, r) => s + r.qty * r.unitPrice, 0)
    if (orderType === 'dtf') return transfers.reduce((s, r) => s + r.qty * r.unitPrice, 0)
    return gangsheets.reduce((s, r) => s + r.qtySheets * r.pricePerSheet, 0)
  }, [orderType, apparel, transfers, gangsheets])
  const discountAmt = +(itemsTotal * (discountPct / 100)).toFixed(2)
  const total = +Math.max(itemsTotal - discountAmt + Number(rush) + Number(shipping), 0).toFixed(2)

  const buildItems = () => {
    if (orderType === 'apparel') return apparel.map((r) => ({
      item: r.item || 'Apparel Item', category: r.category, color: r.color || null, size: r.size || null,
      qty: r.qty, unit_price: r.unitPrice,
      catalog_style_id: r.styleId || null, catalog_color_id: r.colorId || null, catalog_size_id: r.sizeId || null,
      catalog_sku: r.sku || null, brand: r.brand || null, model: r.styleCode || null,
    }))
    if (orderType === 'dtf') return transfers.map((r) => ({
      artwork_name: r.artworkName || 'DTF Transfer', artwork_no: r.artworkNo || null,
      size: (String(r.width).trim() && String(r.height).trim()) ? `${r.width}" x ${r.height}"` : null,
      width_inches: String(r.width).trim() ? Number(r.width) : null,
      height_inches: String(r.height).trim() ? Number(r.height) : null,
      qty: r.qty, unit_price: r.unitPrice,
    }))
    return gangsheets.map((r) => ({ size: r.size, no_artworks: r.noArtworks, qty: r.qtySheets, price_per_sheet: r.pricePerSheet }))
  }

  const save = async () => {
    const items = buildItems()
    if (!items.length) { notify?.('Add at least one line before saving the order', 'error'); return }
    setSaving(true)
    try {
      const order = await printshop.orders.create(conversationId, {
        customer_id: customer.id, order_type: orderType, items,
        rush_services: Number(rush) || 0, shipping_charges: Number(shipping) || 0,
        discount_pct: Number(discountPct) || 0,
        notes: notes || null, due_date: deadline || null,
        shipping_address: shipAddr || null, contact_name: customer.name || null,
        contact_email: customer.email || null,
      })
      notify?.(`Sales order ${order.order_number} created`, 'success')
      onSaved?.(order)
    } catch (e) { notify?.(e?.message || 'Sales order could not be created', 'error') }
    finally { setSaving(false) }
  }

  return (
    <div className="space-y-3 rounded-lg border border-slate-200 p-3">
      <div className="flex items-center justify-between">
        <h4 className="text-[12px] font-bold text-slate-800">New Sales Order — {customer.name}</h4>
        <button onClick={onCancel} className="text-[11px] font-semibold text-slate-400 hover:text-slate-600">Cancel</button>
      </div>

      {/* Order type */}
      <div className="flex flex-wrap gap-1.5">
        {TYPES.map((t) => (
          <button key={t.key} disabled={typeLocked && orderType !== t.key} onClick={() => setOrderType(t.key)}
            title={typeLocked && orderType !== t.key ? 'Remove the lines first to change type' : ''}
            className={cn('rounded-md px-2.5 py-1.5 text-[11px] font-bold', orderType === t.key ? 'bg-brand-600 text-white' : 'border border-slate-200 text-slate-600 hover:bg-slate-50', typeLocked && orderType !== t.key && 'opacity-40')}>
            {t.label}
          </button>
        ))}
      </div>

      {/* Lines */}
      {orderType === 'apparel' && (
        <div>
          <div className="overflow-x-auto"><table className="w-full text-[11px]">
            <thead><tr className="text-left text-slate-500">
              <th className="py-1">Style</th><th>Category</th><th>Product</th><th>Color</th><th>Size</th><th>SKU</th><th>Qty</th><th>Unit $</th><th>Amount</th><th></th>
            </tr></thead>
            <tbody>{apparel.map((r) => (
              <tr key={r.id} className="border-t border-slate-100">
                <td className="py-1 pr-1"><ApparelStyleSelect value={r.styleCode} onSelect={(s) => linkStyle(r.id, s)} onError={(m) => notify?.(m, 'error')} /></td>
                <td className="pr-1"><select className="w-full rounded border border-slate-200 px-1 py-1" value={r.category} onChange={(e) => updA(r.id, { category: e.target.value })}>{APPAREL_CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></td>
                <td className="pr-1"><input className="w-24 rounded border border-slate-200 px-1 py-1" value={r.item} onChange={(e) => updA(r.id, { item: e.target.value })} placeholder="Item name" /></td>
                <td className="pr-1">{r.styleId ? <select className="w-full rounded border border-slate-200 px-1 py-1" value={r.colorId ?? ''} onChange={(e) => pickColor(r, e.target.value)}><option value="">—</option>{(r.availableColors ?? []).map((c) => <option key={c.style_color_id} value={c.style_color_id}>{c.display_name}</option>)}</select> : <input className="w-16 rounded border border-slate-200 px-1 py-1" value={r.color} onChange={(e) => updA(r.id, { color: e.target.value })} />}</td>
                <td className="pr-1">{r.styleId ? <select className="w-full rounded border border-slate-200 px-1 py-1" value={r.sizeId ?? ''} onChange={(e) => pickSize(r, e.target.value)}><option value="">—</option>{(r.availableSizes ?? []).map((z) => <option key={z.style_size_id} value={z.style_size_id}>{z.size_name}</option>)}</select> : <input className="w-14 rounded border border-slate-200 px-1 py-1" value={r.size} onChange={(e) => updA(r.id, { size: e.target.value })} />}</td>
                <td className="pr-1"><code className="text-[10px] text-slate-500">{r.sku || '—'}</code></td>
                <td className="pr-1"><input type="number" min={1} className="w-14 rounded border border-slate-200 px-1 py-1" value={r.qty} onChange={(e) => updA(r.id, { qty: +e.target.value })} /></td>
                <td className="pr-1"><input type="number" step="any" className="w-16 rounded border border-slate-200 px-1 py-1" value={r.unitPrice} onChange={(e) => updA(r.id, { unitPrice: +e.target.value })} /></td>
                <td className="pr-1 font-semibold">${fmt(r.qty * r.unitPrice)}</td>
                <td><button onClick={() => setApparel((x) => x.filter((z) => z.id !== r.id))} className="text-rose-500"><Trash2 size={13} /></button></td>
              </tr>
            ))}{!apparel.length && <tr><td colSpan={10} className="py-3 text-center text-slate-400">No lines — click Add Item.</td></tr>}</tbody>
          </table></div>
          <button onClick={addA} className="mt-1 inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"><Plus size={12} /> Add Item</button>
        </div>
      )}

      {orderType === 'dtf' && (
        <div>
          <div className="overflow-x-auto"><table className="w-full text-[11px]">
            <thead><tr className="text-left text-slate-500"><th className="py-1">Artwork</th><th>Artwork No</th><th>W (in)</th><th>H (in)</th><th>Qty</th><th>Rate $</th><th>Amount</th><th></th></tr></thead>
            <tbody>{transfers.map((r) => (
              <tr key={r.id} className="border-t border-slate-100">
                <td className="py-1 pr-1"><input className="w-28 rounded border border-slate-200 px-1 py-1" value={r.artworkName} onChange={(e) => updT(r.id, { artworkName: e.target.value })} /></td>
                <td className="pr-1"><input className="w-20 rounded border border-slate-200 px-1 py-1" value={r.artworkNo} onChange={(e) => updT(r.id, { artworkNo: e.target.value })} placeholder="AW-…" /></td>
                <td className="pr-1"><input type="number" step="any" className="w-14 rounded border border-slate-200 px-1 py-1" value={r.width} onChange={(e) => updT(r.id, { width: e.target.value })} /></td>
                <td className="pr-1"><input type="number" step="any" className="w-14 rounded border border-slate-200 px-1 py-1" value={r.height} onChange={(e) => updT(r.id, { height: e.target.value })} /></td>
                <td className="pr-1"><input type="number" min={1} className="w-14 rounded border border-slate-200 px-1 py-1" value={r.qty} onChange={(e) => updT(r.id, { qty: +e.target.value })} /></td>
                <td className="pr-1"><input type="number" step="any" className="w-16 rounded border border-slate-200 px-1 py-1" value={r.unitPrice} onChange={(e) => updT(r.id, { unitPrice: +e.target.value })} /></td>
                <td className="pr-1 font-semibold">${fmt(r.qty * r.unitPrice)}</td>
                <td><button onClick={() => setTransfers((x) => x.filter((z) => z.id !== r.id))} className="text-rose-500"><Trash2 size={13} /></button></td>
              </tr>
            ))}{!transfers.length && <tr><td colSpan={8} className="py-3 text-center text-slate-400">No transfers — click Add Transfer.</td></tr>}</tbody>
          </table></div>
          <button onClick={addT} className="mt-1 inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"><Plus size={12} /> Add Transfer</button>
        </div>
      )}

      {orderType === 'gangsheet' && (
        <div>
          <div className="overflow-x-auto"><table className="w-full text-[11px]">
            <thead><tr className="text-left text-slate-500"><th className="py-1">Size</th><th>Artworks</th><th>Sheets</th><th>Price/Sheet $</th><th>Amount</th><th></th></tr></thead>
            <tbody>{gangsheets.map((r) => (
              <tr key={r.id} className="border-t border-slate-100">
                <td className="py-1 pr-1"><input className="w-24 rounded border border-slate-200 px-1 py-1" value={r.size} onChange={(e) => updG(r.id, { size: e.target.value })} list="gs-sizes" /></td>
                <td className="pr-1"><input type="number" min={1} className="w-16 rounded border border-slate-200 px-1 py-1" value={r.noArtworks} onChange={(e) => updG(r.id, { noArtworks: +e.target.value })} /></td>
                <td className="pr-1"><input type="number" min={1} className="w-16 rounded border border-slate-200 px-1 py-1" value={r.qtySheets} onChange={(e) => updG(r.id, { qtySheets: +e.target.value })} /></td>
                <td className="pr-1"><input type="number" step="any" className="w-16 rounded border border-slate-200 px-1 py-1" value={r.pricePerSheet} onChange={(e) => updG(r.id, { pricePerSheet: +e.target.value })} /></td>
                <td className="pr-1 font-semibold">${fmt(r.qtySheets * r.pricePerSheet)}</td>
                <td><button onClick={() => setGangsheets((x) => x.filter((z) => z.id !== r.id))} className="text-rose-500"><Trash2 size={13} /></button></td>
              </tr>
            ))}{!gangsheets.length && <tr><td colSpan={6} className="py-3 text-center text-slate-400">No sheets — click Add Gangsheet.</td></tr>}</tbody>
          </table></div>
          <datalist id="gs-sizes">{GS_SIZES.map((s) => <option key={s} value={s} />)}</datalist>
          <button onClick={addG} className="mt-1 inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"><Plus size={12} /> Add Gangsheet</button>
        </div>
      )}

      {/* Charges + deadline + notes */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <label className="text-[10px] font-semibold text-slate-500">Rush $<input type="number" step="any" className="mt-0.5 w-full rounded border border-slate-200 px-2 py-1 text-[12px]" value={rush} onChange={(e) => setRush(+e.target.value)} /></label>
        <label className="text-[10px] font-semibold text-slate-500">Shipping $<input type="number" step="any" className="mt-0.5 w-full rounded border border-slate-200 px-2 py-1 text-[12px]" value={shipping} onChange={(e) => setShipping(+e.target.value)} /></label>
        <label className="text-[10px] font-semibold text-slate-500">Discount %<input type="number" step="any" className="mt-0.5 w-full rounded border border-slate-200 px-2 py-1 text-[12px]" value={discountPct} onChange={(e) => setDiscountPct(+e.target.value)} /></label>
        <label className="text-[10px] font-semibold text-slate-500">Deadline<input type="date" className="mt-0.5 w-full rounded border border-slate-200 px-2 py-1 text-[12px]" value={deadline} onChange={(e) => setDeadline(e.target.value)} /></label>
      </div>
      <textarea rows={2} placeholder="Order notes (optional)…" className="w-full resize-none rounded border border-slate-200 px-2 py-1 text-[12px]" value={notes} onChange={(e) => setNotes(e.target.value)} />

      <div className="flex items-center justify-between border-t border-slate-100 pt-2">
        <div className="text-[12px] text-slate-600">Total <strong className="text-slate-900">${fmt(total)}</strong></div>
        <button onClick={save} disabled={saving} className="inline-flex items-center gap-1.5 rounded-md bg-brand-600 px-4 py-1.5 text-[12px] font-bold text-white hover:bg-brand-700 disabled:opacity-50">
          <Save size={14} /> {saving ? 'Saving…' : 'Create Sales Order'}
        </button>
      </div>
    </div>
  )
}
