// ============================================================
// Ek line ka artwork khana — Front / Back.
//
// Printshop ki apni Quote aur Invoice screen par har line ke saath artwork
// lagta hai (NewInvoicePage ka InvoiceArtworkUpload, NewQuotationPage ka
// ImageUploadCell). CRM ke andar wale forms me ye khana tha hi nahi, is liye
// agent ko tasveer lagane ke liye Printshop kholna parta tha.
//
// Tasveer Printshop ke apne storage me jati hai (bridge: /api/printshop/
// upload-image) aur wapis aaya hua URL line par baith jata hai — wahi URL jo
// Printshop ka apna form bhejta hai. Is liye saved quote/invoice dono taraf
// ek jaisa dikhta hai, aur document par bhi thumbnail aa jata hai.
//
// Markup aur class ke naam Printshop ke jaise hi rakhe gaye hain (nq-img-cell,
// nq-img-thumb, nq-artwork-pair), takay stylesheet me kuch naya na jodna pare.
// ============================================================
import { useRef, useState } from 'react'
import { X } from 'lucide-react'
import { printshop, psImgFallback } from '../../lib/printshop.js'

export function ArtworkUploadCell({ imageUrl, label, disabled = false, onUpload, onRemove }) {
  const inputRef = useRef(null)
  const [busy, setBusy] = useState(false)
  const [dropActive, setDropActive] = useState(false)

  const handle = async (file) => {
    if (!file || disabled) return
    setBusy(true)
    try {
      const dataBase64 = await new Promise((res, rej) => {
        const r = new FileReader()
        r.onload = () => res(r.result)
        r.onerror = rej
        r.readAsDataURL(file)
      })
      const { url, dimensions } = await printshop.uploadImage(dataBase64, file.name)
      onUpload(url, dimensions)
    } catch (e) {
      onUpload(null, null, e?.message || 'Artwork upload failed')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className={`nq-img-cell${busy ? ' nq-img-uploading' : ''}${dropActive ? ' dap-drop-active' : ''}`}
      onDragOver={(e) => { if (!disabled && e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDropActive(true) } }}
      onDragLeave={() => setDropActive(false)}
      onDrop={(e) => { if (!disabled && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropActive(false); handle(e.dataTransfer.files?.[0]) } }}
    >
      <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp,image/svg+xml" style={{ display: 'none' }}
        onChange={(e) => { const f = e.target.files?.[0]; if (f) { handle(f); e.target.value = '' } }} />
      {imageUrl ? (
        <div className="nq-img-thumb-wrap">
          <img src={imageUrl} className="nq-img-thumb" alt={label} onError={psImgFallback} />
          <button type="button" className="nq-img-remove" title={`Remove ${label.toLowerCase()} artwork`}
            onClick={(e) => { e.stopPropagation(); onRemove() }}><X size={8} /></button>
        </div>
      ) : (
        <button type="button" className="nq-img-placeholder" disabled={busy || disabled} onClick={() => inputRef.current?.click()}>
          <svg width="14" height="14" viewBox="0 0 20 20" fill="none"><rect width="20" height="20" rx="4" fill="#e2e8f0" /><path d="M4 14l4-4 3 3 2-2 3 3" stroke="#94a3b8" strokeWidth="1.5" strokeLinecap="round" /><circle cx="7" cy="7" r="1.5" fill="#94a3b8" /></svg>
          <span>{busy ? 'Uploading…' : label}</span>
        </button>
      )}
    </div>
  )
}

/** Front + Back ki jori — apparel aur DTF lines par yahi istemal hoti hai. */
export function ArtworkPair({ front, back, disabled = false, onChange, notify }) {
  const set = (patch) => onChange(patch)
  const take = (field) => (url, _dim, err) => {
    if (err) { notify?.(err, 'error'); return }
    set({ [field]: url })
  }
  return (
    <div className="nq-artwork-pair">
      <ArtworkUploadCell imageUrl={front} label="Front" disabled={disabled} onUpload={take('front_image')} onRemove={() => set({ front_image: null })} />
      <ArtworkUploadCell imageUrl={back} label="Back" disabled={disabled} onUpload={take('back_image')} onRemove={() => set({ back_image: null })} />
    </div>
  )
}
