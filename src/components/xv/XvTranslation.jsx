import React, { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../lib/api.js'
import { AI_REPLY_ON } from '../../lib/aiFlags.js'
import { getSuggestion, lastInboundId, setSuggestion, suggestKey } from './aiSuggestCache.js'

// Extended view → Translation.
// Sirf maujooda endpoints:
//   POST /api/translate { text, from, to } → { translated }        (Dashboard TranslationTab / line 587)
//   POST /api/ai/recommend-reply/:convId { force } → { reply, detectedLanguage, pending }
// recommend-reply customer ki zubaan me jawab deta hai: wahi "<Language> Translation"
// me jata hai, aur uska English /api/translate se banta hai.

// Backend ka LANG_NAME (server/index.js) — naam → code, taake free fallback (MyMemory) bhi chale.
const LANGS = { Spanish: 'es', English: 'en', French: 'fr', Portuguese: 'pt', Arabic: 'ar', Hindi: 'hi', Urdu: 'ur', German: 'de', Italian: 'it', Chinese: 'zh', Russian: 'ru', Turkish: 'tr', Dutch: 'nl' }
const langCode = (name) => LANGS[name] || Object.entries(LANGS).find(([n]) => n.toLowerCase() === String(name || '').toLowerCase())?.[1] || name
const COUNTS = [5, 10, 20]

// Har message ka English ek hi dafa (tab dobara khule to dobara call nahi).
const enCache = new Map()            // `${id}|${text}` → English

// Customer ki pasand ki zubaan = Lead Details → Customer → Preferred Language (customers.language_preference),
// GET /api/leads/panel/:id se — wahi route jo LeadPanel khulte hi padhta hai (sirf DB, koi AI nahi).
// Har chat ek dafa. Na mile / English / Other ho to purana default (Spanish).
// (app.leads.language is route me nahi aata — us ke liye naya API chahiye.)
const prefCache = new Map()          // convId → 'Spanish' | 'French' | … | ''
const prefLangOf = (name) => {
  const n = String(name || '').trim()
  if (!n || /^(english|other)$/i.test(n)) return ''
  return Object.keys(LANGS).find((k) => k.toLowerCase() === n.toLowerCase()) || ''
}

const fmtTime = (ts) => {
  const d = new Date(typeof ts === 'number' || /^\d+$/.test(String(ts)) ? Number(ts) : ts)
  return isNaN(d) ? '' : d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}
const msgKey = (m) => `${m.id}|${m.text}`

const Spinner = () => <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-brand-200 border-t-brand-600" aria-label="Translating" />

export default function XvTranslation({ conv, onSendText, onInsertDraft }) {
  const [count, setCount] = useState(5)
  const [, bump] = useState(0)                 // cache bhare to dobara render
  const [pending, setPending] = useState(() => new Set())
  const [failed, setFailed] = useState(() => new Set())
  const [retryTick, setRetryTick] = useState(0)

  const [replyEn, setReplyEn] = useState('')
  const [native, setNative] = useState('')
  const [lang, setLang] = useState('Spanish')
  const [aiState, setAiState] = useState({ loading: false, error: '', empty: false })
  const [busy, setBusy] = useState('')         // '' | 'finalize' | 'send'
  const [note, setNote] = useState(null)
  // Paigham khud translate nahi hote — har paigham ek AI call hai, aur CRM me translate
  // 'on-demand' hai (credits bachane ko). Agent "Translate" dabaye tab shuru.
  const [armed, setArmed] = useState(false)
  useEffect(() => { setArmed(false) }, [conv?.id])

  const all = useMemo(() => (conv?.messages || [])
    .filter((m) => (m.dir === 'in' || m.dir === 'out') && String(m.text || '').trim())
    .slice()
    .sort((a, b) => (Number(new Date(a.ts)) || 0) - (Number(new Date(b.ts)) || 0)), [conv?.messages])
  const rows = all.slice(-count)

  // ---- per-message English ----
  const runId = useRef(0)
  useEffect(() => {
    if (!armed) return undefined
    const todo = rows.filter((m) => !enCache.has(msgKey(m)))
    if (!todo.length) return undefined
    const my = ++runId.current
    setPending(new Set(todo.map(msgKey)))
    ;(async () => {
      // Ek ek kar ke — browser ke 6 connection AI calls se na bharein (Dashboard ka sabaq).
      for (const m of todo) {
        if (runId.current !== my) return
        const k = msgKey(m)
        try {
          const r = await api.post('/api/translate', { text: m.text, to: 'en' })
          enCache.set(k, (r?.translated || '').trim() || m.text)
          setFailed((f) => { if (!f.has(k)) return f; const n = new Set(f); n.delete(k); return n })
        } catch { setFailed((f) => new Set(f).add(k)) }
        if (runId.current !== my) return
        setPending((p) => { const n = new Set(p); n.delete(k); return n })
        bump((x) => x + 1)
      }
    })()
    return () => { runId.current++; setPending(new Set()) }
  }, [armed, conv?.id, count, retryTick, rows.map(msgKey).join('\u0001')]) // eslint-disable-line react-hooks/exhaustive-deps

  const retry = (m) => { setFailed((f) => { const n = new Set(f); n.delete(msgKey(m)); return n }); setRetryTick((x) => x + 1) }

  // ---- AI suggested reply ----
  // recommend-reply khud nahi chalti (credits) — "✨ Suggest reply" dabane par ek call.
  // Jawab aiSuggestCache me, Instant Replies ke saath mushtarka.
  const cid = conv?.id
  const aiKey = suggestKey(cid, lastInboundId(conv))
  const keyRef = useRef(aiKey)
  keyRef.current = aiKey
  const reqRef = useRef(0)
  // ---- default target language (customer ki preferred language) ----
  const [pref, setPref] = useState({ cid: null, lang: '' })
  useEffect(() => {
    if (!cid) return undefined
    if (prefCache.has(cid)) { setPref({ cid, lang: prefCache.get(cid) }); return undefined }
    let on = true
    api.get(`/api/leads/panel/${encodeURIComponent(cid)}`)
      .then((b) => { const l = prefLangOf(b?.customer?.preferred_language); prefCache.set(cid, l); if (on) setPref({ cid, lang: l }) })
      .catch(() => { if (on) setPref({ cid, lang: '' }) })
    return () => { on = false }
  }, [cid])
  const prefLang = pref.cid === cid ? pref.lang : (prefCache.get(cid) || '')
  const baseLang = prefLang || 'Spanish'
  const langTouched = useRef(false)    // agent ne khud zubaan badli — phir hum nahi chhedte (chat badle tak)
  useEffect(() => { langTouched.current = false }, [cid])
  useEffect(() => { if (!langTouched.current) { setLang(baseLang); setNative('') } }, [baseLang])

  const applySuggestion = (c) => {
    const foreign = c.lang && !/english/i.test(c.lang)
    if (foreign) langTouched.current = true
    setReplyEn(c.en || c.reply); setNative(foreign ? c.reply : ''); setLang(foreign ? c.lang : baseLang)
  }
  const loadSuggestion = async (force = false) => {
    if (!cid) return
    const key = aiKey
    const cached = getSuggestion(key)
    if (!force && cached) { applySuggestion(cached); return }
    const my = ++reqRef.current
    // Jawab aate aate chat / aakhri customer message badal gaya ho to kuch set nahi.
    const live = () => reqRef.current === my && keyRef.current === key
    setAiState({ loading: true, error: '', empty: false })
    try {
      const r = await api.post(`/api/ai/recommend-reply/${encodeURIComponent(cid)}`, { force })
      // Purani chat ka jawab bhi uski apni key par cache ho (paisa lag chuka) — bas yahan set na ho.
      const reply = typeof r?.reply === 'string' ? r.reply.trim() : ''
      const detected = (r?.detectedLanguage || '').trim()
      if (!reply) { if (live()) setAiState({ loading: false, error: '', empty: true }); return }
      let en = reply
      if (detected && !/english/i.test(detected)) {
        try { const t = await api.post('/api/translate', { text: reply, from: langCode(detected), to: 'en' }); en = (t?.translated || '').trim() || reply } catch { /* native hi rahe */ }
      }
      const val = { reply, lang: detected, en }
      setSuggestion(key, val)
      if (!live()) return
      applySuggestion(val)
      setAiState({ loading: false, error: '', empty: false })
    } catch (e) { if (live()) setAiState({ loading: false, error: e.message || 'Suggestion unavailable', empty: false }) }
  }
  useEffect(() => {
    reqRef.current++                       // purani chat ki chalti request ab kuch set nahi karegi
    setReplyEn(''); setNative(''); if (!langTouched.current) setLang(baseLang); setNote(null); setBusy('')
    setAiState({ loading: false, error: '', empty: false })
    const c = getSuggestion(aiKey)
    if (c) applySuggestion(c)
  }, [aiKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const hasSuggestion = !!getSuggestion(aiKey)

  const flash = (kind, text) => { setNote({ kind, text }); if (kind !== 'error') setTimeout(() => setNote((n) => (n && n.text === text ? null : n)), 2500) }

  const translateOut = async (en) => {
    const r = await api.post('/api/translate', { text: en, from: 'en', to: langCode(lang) })
    const t = (r?.translated || '').trim()
    if (!t) throw new Error('Translation came back empty')
    return t
  }
  const finalize = async () => {
    const en = replyEn.trim()
    if (!en || busy) return false
    const at = keyRef.current
    setBusy('finalize')
    try { const t = await translateOut(en); if (keyRef.current !== at) return false; setNative(t); return true }
    catch (e) { if (keyRef.current === at) flash('error', e.message || 'Translate failed'); return false }
    finally { if (keyRef.current === at) setBusy('') }
  }
  // Sirf wahi jata hai jo neeche wale box me dikh raha hai. Box khali ho to pehle use
  // bharo (finalize) aur ruk jao — agent padh kar doosri dafa Send dabaye.
  const send = async () => {
    if (busy) return
    const t = native.trim()
    if (!t) {
      if (await finalize()) flash('ok', `Check the ${lang} text, then press Send again`)
      return
    }
    setBusy('send')
    try {
      await onSendText?.(t)
      setNative('')   // dobara click se wahi paigham dobara na jaye
      flash('ok', `Sent in ${lang}`)
    } catch (e) { flash('error', e.message || 'Send failed') } finally { setBusy('') }
  }

  const agentInitial = (m) => (String(m.agent || '').trim()[0] || 'V').toUpperCase()
  const head = 'flex items-center gap-3 bg-brand-50 px-4 py-2.5'
  const h2 = 'text-lg font-bold text-brand-800'

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-3">
      {/* Top: originals ↔ English, row by row */}
      <section className="xv-resize flex min-h-[140px] flex-[1.1] flex-col overflow-hidden rounded-xl border border-slate-200 bg-white" style={{ overflow: 'hidden' }}>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(320px,1fr))] gap-px border-b border-slate-200 bg-slate-200">
          <div className={head}>
            <h2 className={h2}>Original messages</h2>
            <select value={count} onChange={(e) => setCount(Number(e.target.value))} aria-label="How many messages"
              className="ml-auto rounded-lg border border-brand-300 bg-white px-2.5 py-1 text-sm font-medium text-brand-800 outline-none focus:ring-2 focus:ring-brand-100">
              {COUNTS.map((n) => <option key={n} value={n}>Last {n} messages</option>)}
            </select>
          </div>
          <div className={head}><h2 className={h2}>English translation</h2>{!armed && rows.some((m) => !enCache.has(msgKey(m))) && (
            <button type="button" onClick={() => setArmed(true)} className="ml-auto rounded-lg bg-brand-600 px-3 py-1 text-[12px] font-semibold text-white hover:bg-brand-700">Translate</button>)}</div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {!rows.length && <div className="px-4 py-6 text-sm text-slate-400">No text messages in this chat yet.</div>}
          {rows.map((m, i) => {
            const k = msgKey(m)
            const en = enCache.get(k)
            const isLast = i === rows.length - 1
            const out = m.dir === 'out'
            const bg = isLast ? 'bg-brand-50' : out ? 'bg-slate-50' : 'bg-white'
            return (
              <div key={m.id ?? i} className="grid grid-cols-[repeat(auto-fit,minmax(320px,1fr))] gap-px border-b border-slate-100 bg-slate-200">
                <div className={`flex items-start gap-3 px-3 py-2.5 ${bg}`}>
                  <span title={out ? (m.agent || 'Agent') : (conv?.name || 'Customer')}
                    className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${out ? 'bg-brand-100 text-brand-700 ring-1 ring-brand-200' : 'bg-slate-200 text-slate-700'}`}>
                    {out ? agentInitial(m) : 'C'}
                  </span>
                  <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[15px] leading-snug text-slate-800">{m.text}</p>
                  <span className="mt-0.5 shrink-0 text-xs text-slate-500">{fmtTime(m.ts)}</span>
                </div>
                <div className={`flex items-start px-4 py-2.5 ${bg}`}>
                  {en != null ? <p className="whitespace-pre-wrap break-words text-[15px] leading-snug text-slate-800">{en}</p>
                    : failed.has(k) ? <button type="button" onClick={() => retry(m)} className="text-sm text-rose-600 hover:underline">Couldn't translate — retry</button>
                    : armed && pending.has(k) ? <span className="flex items-center gap-2 pt-0.5 text-sm text-slate-400"><Spinner /> Translating…</span>
                    : <span className="pt-0.5 text-sm italic text-slate-400">{armed ? '—' : 'Press Translate'}</span>}
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {/* Bottom: English reply → customer language */}
      <section className="grid min-h-0 flex-1 grid-cols-[repeat(auto-fit,minmax(320px,1fr))] gap-px overflow-auto rounded-xl border border-slate-200 bg-slate-200">
        <div className="flex min-h-0 flex-col bg-white">
          <div className={head}>
            {/* AI suggested reply band hai (aiFlags) — to ye agent ka apna jawab hai, "Suggested" nahi. */}
            <h2 className={h2}>{AI_REPLY_ON ? 'Suggested Reply' : 'Your Reply'} · English</h2>
            {AI_REPLY_ON && <button type="button" onClick={() => loadSuggestion(hasSuggestion)} disabled={aiState.loading || !cid}
              className={`ml-auto rounded-md px-2.5 py-1 text-xs font-semibold text-brand-700 disabled:opacity-50 ${hasSuggestion ? 'hover:bg-white' : 'border border-brand-200 bg-white hover:bg-brand-100'}`}>
              {aiState.loading ? 'Generating…' : hasSuggestion ? '↻ Regenerate' : '✨ Suggest reply'}
            </button>}
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-3 p-3">
            <textarea value={replyEn} onChange={(e) => { setReplyEn(e.target.value); setNative('') }}
              placeholder={aiState.loading ? 'Generating a suggestion…' : aiState.error ? `Suggestion unavailable (${aiState.error}). Type your reply in English.` : aiState.empty ? 'No unanswered customer message — type your reply in English…' : (AI_REPLY_ON ? 'Type your reply in English, or press ✨ Suggest reply…' : `Type your reply in English, then press "Finalize & Translate" for ${lang}…`)}
              className="min-h-[96px] w-full flex-1 resize-y rounded-lg border border-slate-200 px-3 py-2.5 text-[15px] leading-relaxed text-slate-800 outline-none focus:border-brand-300 focus:ring-2 focus:ring-brand-100" />
            <div className="flex items-center justify-end gap-2">
              {onInsertDraft && (
                <button type="button" disabled={!replyEn.trim()} onClick={() => onInsertDraft(replyEn.trim())}
                  className="rounded-lg px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50">Insert in composer</button>
              )}
              <button type="button" onClick={finalize} disabled={!replyEn.trim() || !!busy}
                className="rounded-lg border border-brand-600 bg-white px-5 py-2 text-sm font-medium text-brand-700 hover:bg-brand-50 disabled:opacity-50">
                {busy === 'finalize' ? 'Translating…' : 'Finalize & Translate'}
              </button>
            </div>
          </div>
        </div>
        <div className="flex min-h-0 flex-col bg-white">
          <div className={head}>
            <h2 className={h2}>{lang} Translation</h2>
            <select value={LANGS[lang] ? lang : ''} onChange={(e) => { langTouched.current = true; setLang(e.target.value); setNative('') }} aria-label="Customer language"
              title={prefLang ? `Customer's preferred language: ${prefLang}` : 'No preferred language on file for this customer'}
              className="ml-auto rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-xs text-slate-600 outline-none">
              {!LANGS[lang] && <option value="">{lang}</option>}
              {Object.keys(LANGS).filter((n) => n !== 'English').map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-3 p-3">
            <textarea value={native} onChange={(e) => setNative(e.target.value)}
              placeholder={`Press "Finalize & Translate" to get the ${lang} text`}
              className="min-h-[96px] w-full flex-1 resize-y rounded-lg border border-slate-200 px-3 py-2.5 text-[15px] leading-relaxed text-slate-800 outline-none focus:border-brand-300 focus:ring-2 focus:ring-brand-100" />
            <div className="flex items-center justify-end gap-2">
              {note && <span className={`mr-auto text-sm ${note.kind === 'error' ? 'text-rose-600' : 'text-emerald-600'}`}>{note.text}</span>}
              <button type="button" onClick={send} disabled={(!native.trim() && !replyEn.trim()) || !!busy}
                className="rounded-lg bg-brand-600 px-5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-brand-700 disabled:opacity-50">
                {busy === 'send' ? 'Sending…' : `Send ${lang} to Chat`}
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}
