import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import SidebarCrm from '../components/SidebarCrm.jsx'
import TopBarUser from '../components/TopBarUser.jsx'
import BackButton from '../components/BackButton.jsx'
import VaultScreen from '../components/dsvault/VaultScreen.jsx'
import { getJson } from '../components/dsvault/vaultKit.js'
import { getToken } from '../lib/api.js'

// ============================================================
// Artwork Vault — wahi Vault jo Design Studio aur Printshop me hai, CRM ke andar.
//
// 21 Nov 2026: purana CrmVault (Design Studio ka 2 Nov wala Vault) hata kar
// Design Studio ka naya Vault laga diya — components/dsvault/ us ki naqal hai
// (Design Studio commit 6fa6c1b), sirf API base aur token CRM ke. Data seedha
// Nextcloud se, Design Studio ke apne index (nc-vault.php) ke zariye, CRM ke
// bridge (/api/ds-vault) se ho kar.
//
// Chat se aana: lead details ka "Artwork" button /ds-vault?chat=<conversation id>
// kholta hai. Page us chat ke customer ka Nextcloud folder dhoondta hai aur
// Vault usi folder par filter ho kar khulta hai; upar "Back to chat" usi chat
// par wapas le jata hai.
// ============================================================

const DESIGN_STUDIO_URL = 'https://designstudio.decoinkssuite.com'

// The chat's customer → the vault's customer-folder key (the Leads 2.0 folder name).
// The CRM's own folder comes first; without one, the vault's folder list is matched by name;
// failing both, the vault opens searched by the customer's name.
async function customerFor(chat) {
  const res = await fetch(`/api/ds-vault/customer/${encodeURIComponent(chat)}`, {
    cache: 'no-store', headers: { Authorization: `Bearer ${getToken() || ''}` },
  })
  const c = res.ok ? await res.json().catch(() => ({})) : {}
  const name = (c.name || '').trim()
  if (c.folder) return { customer: c.folder, search: '', name }
  if (!name) return { customer: '', search: '', name }
  const facets = await getJson('facets', {}).catch(() => null)
  const hit = (facets?.customers || []).find(f => (f.name || '').trim().toLowerCase() === name.toLowerCase())
  return hit ? { customer: hit.key, search: '', name } : { customer: '', search: name, name }
}

export default function DesignStudioVault() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const chat = params.get('chat') || ''
  const [preset, setPreset] = useState(chat ? null : { customer: '', search: '', name: '' })

  useEffect(() => {
    if (!chat) { setPreset({ customer: '', search: '', name: '' }); return undefined }
    let alive = true
    setPreset(null)
    customerFor(chat).then(p => alive && setPreset(p), () => alive && setPreset({ customer: '', search: '', name: '' }))
    return () => { alive = false }
  }, [chat])

  // "Send to Task Management" — jitni files chuni hon, sab Tasks ke safhe par.
  // Task Management ek task par 24 se zyada artwork nahi leta (uski apni hadd).
  const MAX_PER_TASK = 24
  const sendToTasks = (assets) => {
    if (!assets?.length) return
    if (assets.length > MAX_PER_TASK) {
      window.alert(
        `${assets.length} files selected. A task can carry ${MAX_PER_TASK}.\n\n`
        + `Pick ${MAX_PER_TASK} or fewer, or send them as more than one task.`,
      )
      return
    }
    navigate('/tasks', { state: { vaultArtworks: assets } })
  }

  return (
    <div className="crm-shell h-screen overflow-hidden grid">
      <SidebarCrm active="ds-vault" />
      <div className="flex h-screen flex-col overflow-hidden">
        <header className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-3 text-slate-700">
            {chat
              ? (
                <button type="button" onClick={() => navigate(`/dashboard?conv=${encodeURIComponent(chat)}`)}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
                  Back to chat
                </button>
              )
              : <BackButton />}
            <div className="min-w-0">
              <h1 className="truncate text-lg font-bold leading-tight">Artwork Vault</h1>
              <p className="hidden truncate text-[11px] text-slate-500 sm:block">
                {chat && preset?.name ? `${preset.name} — their Nextcloud files` : 'Every customer file in Nextcloud — the same vault as Design Studio and Printshop'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <a href={`${DESIGN_STUDIO_URL}/?page=vault`} target="_blank" rel="noopener noreferrer"
              className="hidden items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 sm:inline-flex">
              Open in Design Studio ↗
            </a>
            <TopBarUser />
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-auto bg-slate-50">
          {preset
            ? <VaultScreen key={chat} initialCustomer={preset.customer} initialSearch={preset.search} onSendToTasks={sendToTasks} />
            : <p className="p-6 text-sm text-slate-500">Finding this customer’s folder…</p>}
        </div>
      </div>
    </div>
  )
}
