import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api.js'
import { useToast } from './ToastContext.jsx'

/**
 * Settings > Order Summary — Order Summary ke saare likhe hue hisse ek jagah:
 *   1. wo prompt jisse summary aur har "Generate Revision" banti hai,
 *   2. wo prompt jo summary ko quotation ke fields me todta hai (Create Quotation),
 *   3. document ki aakhri line ("Please review … Reply Approved"), jo customer ko jati hai,
 *   4. missing-list ke upar wali ek line.
 * Server me in ka koi doosra copy nahi chalta (24 Nov 2026): setting khaali ho to
 * server/order-summary-prompt.js ka default — "Reset to default" wahi wapas lata hai.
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
  // har likhe hue hisse ki aakhri saved shakal — "unsaved changes" isi se
  const saved = useRef({})
  const remember = (r) => { saved.current = { prompt: r?.prompt || '', to_quote_prompt: r?.to_quote_prompt || '', closing: r?.closing || '' } }

  useEffect(() => {
    api.get('/api/order-summary/config')
      .then((r) => { setCfg(r); remember(r) })
      .catch((e) => setErr(e.message || 'Could not load the Order Summary settings'))
  }, [])

  const save = async (patch) => {
    setSaving(true)
    try {
      const r = await api.put('/api/order-summary/config', patch)
      // Sirf jo bheja wahi badlo — doosre box me agent ka adhoora kaam na mite.
      setCfg((c) => {
        const next = { ...(c || {}), ...r }
        for (const k of ['prompt', 'to_quote_prompt', 'closing']) if (!(k in patch) && c) next[k] = c[k]
        return next
      })
      for (const k of ['prompt', 'to_quote_prompt', 'closing']) if (k in patch) saved.current[k] = r?.[k] || ''
      toast('Order Summary settings saved', 'success')
    } catch (e) { toast(e.message || 'Could not save', 'error') }
    finally { setSaving(false) }
  }

  if (err) return <p className="text-xs text-rose-600">{err}</p>
  if (!cfg) return <p className="text-xs text-slate-400">Loading…</p>

  const Tag = ({ custom }) => custom
    ? <span className="ml-1.5 rounded bg-amber-100 px-1 text-[9px] font-bold text-amber-700">custom</span>
    : <span className="ml-1.5 rounded bg-slate-100 px-1 text-[9px] font-bold text-slate-500">default</span>

  // Ek likha hua hissa: textarea + Save + Reset to default.
  const Block = ({ k, title, hint, custom, def, rows, mono = true }) => {
    const dirty = (cfg[k] || '') !== (saved.current[k] || '')
    return (
      <div data-os-setting={k}>
        <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-bold text-slate-600">
            {title}<Tag custom={custom} />
            {hint && <span className="ml-1.5 font-normal text-slate-400">— {hint}</span>}
          </span>
          {dirty && <span className="text-[11px] font-semibold text-amber-600">unsaved changes</span>}
        </div>
        <textarea value={cfg[k] || ''} spellCheck={!mono} rows={rows}
          onChange={(e) => { const v = e.target.value; setCfg((c) => ({ ...c, [k]: v })) }}
          className={`w-full resize-y rounded-lg border border-slate-200 bg-white px-3 py-2 outline-none focus:border-brand-500 ${mono ? 'font-mono text-[11px] leading-snug' : 'text-sm'}`} />
        <div className="mt-2 flex items-center gap-3">
          <button onClick={() => save({ [k]: cfg[k] || '' })} disabled={saving || !dirty}
            className="rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50">
            {saving ? 'Saving…' : 'Save'}
          </button>
          <button onClick={() => { setCfg((c) => ({ ...c, [k]: def || '' })); save({ [k]: '' }) }}
            disabled={saving || !custom} className="text-xs font-semibold text-slate-400 hover:text-slate-600 disabled:opacity-50">
            Reset to default
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <p className="text-xs text-slate-500">
        Everything the Order Summary in a chat&apos;s Pre-Order window writes comes from here — the summary and every
        revision, the step that turns it into a quotation, and the closing line sent to the customer. The model it runs on
        lives in{' '}
        <Link to="/settings?tab=models" className="font-semibold text-brand-600 hover:underline">AI Models</Link>.
      </p>

      {Block({ k: 'closing', title: 'Closing line', hint: 'last line of “Order Summary — For Approval”, sent to the customer',
        custom: cfg.closing_is_custom, def: cfg.default_closing, rows: 3, mono: false })}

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

      {Block({ k: 'prompt', title: 'Order Summary prompt', hint: 'Generate Summary and Generate Revision',
        custom: cfg.is_custom, def: cfg.default_prompt, rows: 22 })}
      <p className="-mt-3 text-[11px] text-slate-400">
        The summary can be written in any format, Markdown included. If this prompt does not spell out the CRM&apos;s
        JSON reply itself, the CRM adds a fixed technical instruction after it so the reply can still be read — that part is not editable here.
      </p>

      {Block({ k: 'to_quote_prompt', title: 'Summary → quotation prompt', hint: 'reads the summary into items, prices and address (Create Quotation)',
        custom: cfg.to_quote_is_custom, def: cfg.default_to_quote_prompt, rows: 14 })}
    </div>
  )
}
