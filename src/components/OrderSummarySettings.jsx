import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api.js'
import { useToast } from './ToastContext.jsx'

/**
 * Settings > Order Summary — wo prompt jisse Lead panel ki order summary banti hai,
 * aur missing-list ke upar wali ek line.
 *
 * Pehle yeh Lead panel ke andar ek collapsible box tha: agent chat ke beech me
 * system prompt edit kar raha hota tha, aur har chat me wahi box dobara khulta tha.
 * Model ab Settings > AI Models me hai, isliye yahan sirf text rehta hai.
 */
export default function OrderSummarySettings() {
  const toast = useToast()
  const [cfg, setCfg] = useState(null)
  const [err, setErr] = useState('')
  const [saving, setSaving] = useState(false)
  const saved = useRef('')

  useEffect(() => {
    api.get('/api/order-summary/config')
      .then((r) => { setCfg(r); saved.current = r?.prompt || '' })
      .catch((e) => setErr(e.message || 'Could not load the Order Summary settings'))
  }, [])

  const save = async (patch) => {
    setSaving(true)
    try {
      const r = await api.put('/api/order-summary/config', patch)
      setCfg((c) => ({ ...(c || {}), ...r })); saved.current = r?.prompt || ''
      toast('Order Summary settings saved', 'success')
    } catch (e) { toast(e.message || 'Could not save', 'error') }
    finally { setSaving(false) }
  }

  if (err) return <p className="text-xs text-rose-600">{err}</p>
  if (!cfg) return <p className="text-xs text-slate-400">Loading…</p>

  const dirty = (cfg.prompt || '') !== saved.current

  return (
    <div className="space-y-4">
      <p className="text-xs text-slate-500">
        How the Order Summary in a lead&apos;s panel is written. The model it runs on lives in{' '}
        <Link to="/settings?tab=models" className="font-semibold text-brand-600 hover:underline">AI Models</Link>.
      </p>

      <label className="block">
        <span className="mb-1 flex items-center gap-2 text-xs font-bold text-slate-600">
          Line above the &quot;still missing&quot; list
          <span className="font-normal text-slate-400">— sent to the customer before the questions</span>
        </span>
        <input value={cfg.missing_intro ?? ''} disabled={saving}
          onChange={(e) => setCfg((c) => ({ ...c, missing_intro: e.target.value }))}
          onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== cfg.missing_intro_saved) save({ missing_intro: v }) }}
          placeholder={cfg.default_missing_intro || 'please send this'}
          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-brand-500 focus:bg-white disabled:opacity-50" />
      </label>

      <div>
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold text-slate-600">
            Order Summary prompt
            {cfg.is_custom
              ? <span className="ml-1.5 rounded bg-amber-100 px-1 text-[9px] font-bold text-amber-700">custom</span>
              : <span className="ml-1.5 rounded bg-slate-100 px-1 text-[9px] font-bold text-slate-500">default</span>}
          </span>
          {dirty && <span className="text-[11px] font-semibold text-amber-600">unsaved changes</span>}
        </div>
        <textarea value={cfg.prompt || ''} spellCheck={false} rows={22}
          onChange={(e) => setCfg((c) => ({ ...c, prompt: e.target.value }))}
          className="w-full resize-y rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-[11px] leading-snug outline-none focus:border-brand-500" />
        <div className="mt-2 flex items-center gap-3">
          <button onClick={() => save({ prompt: cfg.prompt || '' })} disabled={saving || !dirty}
            className="rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50">
            {saving ? 'Saving…' : 'Save prompt'}
          </button>
          <button onClick={() => { setCfg((c) => ({ ...c, prompt: c.default_prompt || '' })); save({ prompt: '' }) }}
            disabled={saving} className="text-xs font-semibold text-slate-400 hover:text-slate-600 disabled:opacity-50">
            Reset to default
          </button>
        </div>
      </div>
    </div>
  )
}
