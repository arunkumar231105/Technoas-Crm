import { Link } from 'react-router-dom'

// ============================================================
// "Artwork" — lead details ke header me, Output Vault ke saath.
//
// 21 Nov 2026 (owner): alag drawer nahi; button CRM ka Artwork Vault
// (/ds-vault) kholta hai, usi chat ke customer ke Nextcloud folder par filter
// ho kar, aur wahan "Back to chat" isi chat par wapas laata hai.
// Folder dhoondna page khud karta hai (pages/DesignStudioVault.jsx).
// ============================================================
export default function CustomerVaultButton({ conv }) {
  if (!conv?.id) return null
  return (
    <Link to={`/ds-vault?chat=${encodeURIComponent(conv.id)}`} title="Open this customer's artwork in the Artwork Vault"
      className="inline-flex items-center gap-1.5 rounded-xl border border-brand-300 bg-brand-600 px-3 py-1.5 text-[12.5px] font-semibold text-white hover:bg-brand-700">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" />
      </svg>
      Artwork
    </Link>
  )
}
