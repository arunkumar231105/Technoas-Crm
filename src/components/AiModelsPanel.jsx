import { useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { useToast } from './ToastContext.jsx'

/**
 * Settings > AI Models — kaunsa feature kaunsa model use karta hai.
 *
 * Pehle sirf Order Summary ka model UI se chuna ja sakta tha; baaki har feature ka
 * model ya code me likha tha ya server/.env me, jise badalne ke liye restart chahiye
 * tha aur kahin dikhta bhi nahi tha ki kya kahan chal raha hai. Ab poori list ek
 * jagah hai, DB me save hoti hai aur turant lagu hoti hai.
 */
export default function AiModelsPanel() {
  const toast = useToast()
  const [cfg, setCfg] = useState(null)
  const [err, setErr] = useState('')
  const [saving, setSaving] = useState('')

  const load = () => api.get('/api/ai/model-config').then(setCfg)
    .catch((e) => setErr(e.message || 'Could not load the model settings'))
  useEffect(() => { load() }, [])

  const setModel = async (key, model) => {
    setSaving(key)
    try {
      const r = await api.put('/api/ai/model-config', { key, model })
      setCfg((c) => ({ ...c, features: c.features.map((f) => f.key === key ? { ...f, ...r } : f) }))
      toast(model ? `Now using ${model}` : 'Back to the default model', 'success')
    } catch (e) { toast(e.message || 'Could not save', 'error') }
    finally { setSaving('') }
  }

  if (err) return <p className="text-xs text-rose-600">{err}</p>
  if (!cfg) return <p className="text-xs text-slate-400">Loading…</p>

  const models = cfg.models || []
  const byProvider = {}
  for (const m of models) (byProvider[m.provider] ||= []).push(m)

  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-500">
        Each AI feature can run on its own model. Changes apply straight away — no restart.
        Only models whose provider key is configured are listed{models.length ? ` (${models.length} available)` : ''}.
      </p>

      <div className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200">
        {cfg.features.map((f) => (
          <div key={f.key} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-bold text-slate-800">{f.label}</span>
                {f.is_default && <span className="rounded bg-slate-100 px-1.5 text-[9px] font-bold uppercase tracking-wide text-slate-500">default</span>}
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-slate-500">{f.desc}</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <select value={f.chosen || ''} disabled={saving === f.key}
                onChange={(e) => setModel(f.key, e.target.value)}
                className="w-56 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-[12px] outline-none focus:border-brand-500 disabled:opacity-50">
                <option value="">Default — {f.default}</option>
                {Object.keys(byProvider).map((p) => (
                  <optgroup key={p} label={p}>
                    {byProvider[p].map((m) => <option key={m.id} value={m.id}>{m.label || m.id}</option>)}
                  </optgroup>
                ))}
              </select>
              {!f.is_default && (
                <button onClick={() => setModel(f.key, '')} disabled={saving === f.key}
                  title="Back to the default model"
                  className="text-[11px] font-semibold text-slate-400 hover:text-slate-600 disabled:opacity-50">Reset</button>
              )}
            </div>
          </div>
        ))}
      </div>

      <p className="rounded-lg bg-slate-50 px-3 py-2 text-[11px] text-slate-500">
        Embeddings run on <b>{cfg.embed_model}</b> and are not switchable here: everything
        already indexed was built with it, so changing it would leave the old vectors unsearchable.
      </p>
    </div>
  )
}
