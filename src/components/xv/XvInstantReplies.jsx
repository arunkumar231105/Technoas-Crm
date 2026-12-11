import React, { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../lib/api.js'
import { AI_REPLY_ON } from '../../lib/aiFlags.js'
import { getSuggestion, lastInboundId, setSuggestion, suggestKey } from './aiSuggestCache.js'

// Extended view → Instant Replies.
// Wahi data jo AI Supervisor ke 'instant' tab me hai (Dashboard.jsx InstantRepliesTab):
//   GET /api/quick-replies  → { replies: [{ id, label, body, category, link_url, has_image }] }
//   GET /api/reply-groups   → { groups: [{ id, name, shared }], topics: [{ name, group_id }] }
// AI suggestion: POST /api/ai/recommend-reply/:convId { force } → { reply, detectedLanguage, pending }
// Tarjuma:       POST /api/translate { text, from, to } → { translated }
// Favorites / Recent sirf is browser me (localStorage).

const ALL = ' all'
const NO_GROUP = '_none'
const IR_GROUP_KEY = 'irGroup'          // Dashboard wala hi key — dono jagah ek hi category khule
const FAV_KEY = 'xvIrFavorites'
const RECENT_KEY = 'xvIrRecent'
const AI_ID = '__ai__'

const readList = (k) => { try { const v = JSON.parse(localStorage.getItem(k) || '[]'); return Array.isArray(v) ? v : [] } catch { return [] } }
const writeList = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* private window */ } }

const fillReply = (body, conv) => {
  const full = String(conv?.name || '').trim()
  const first = full.split(/\s+/)[0] || ''
  return String(body || '')
    .replace(/\{first_name\}/gi, first)
    .replace(/\{name\}/gi, full)
    .replace(/\{customer_name\}/gi, full)
}
const replyText = (q, conv) => [fillReply(q.body, conv), q.link_url].filter(Boolean).join('\n\n')

// Backend ka LANG_NAME (XvTranslation jaisa) — naam → code.
const LANGS = { Spanish: 'es', English: 'en', French: 'fr', Portuguese: 'pt', Arabic: 'ar', Hindi: 'hi', Urdu: 'ur', German: 'de', Italian: 'it', Chinese: 'zh', Russian: 'ru', Turkish: 'tr', Dutch: 'nl' }
const langCode = (name) => LANGS[name] || Object.entries(LANGS).find(([n]) => n.toLowerCase() === String(name || '').toLowerCase())?.[1] || name

const Icon = {
  search: <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>,
  clock: <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>,
  pencil: <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="currentColor"><path d="M3 17.25V21h3.75L17.8 9.94l-3.75-3.75L3 17.25zm17.7-10.2a1 1 0 0 0 0-1.42l-2.33-2.33a1 1 0 0 0-1.42 0l-1.83 1.83 3.75 3.75 1.83-1.83z" /></svg>,
  sparkle: <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"><path d="M12 3l1.9 5.6L19.5 10.5l-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9z" /><path d="M19 15l.7 2 2 .7-2 .7L19 20.5l-.7-2.1-2-.7 2-.7z" /></svg>,
}
const Star = ({ on }) => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" fill={on ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
    <path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" />
  </svg>
)

const Check = ({ on }) => (
  <span aria-hidden="true" className={`grid h-[18px] w-[18px] shrink-0 place-items-center rounded border-2 transition ${on ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300 bg-white'}`}>
    {on && <svg viewBox="0 0 24 24" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12 5 5 9-10" /></svg>}
  </span>
)

// Owner 1 Dec 2026: upar group tabs (Common / DTF / Custom), phir ek chhota column sub-categories ka,
// phir ek column replies ka — har reply par tick box. Jitni tick karo, neeche ek patti me
// Copy reply / Send in Spanish / Send to Chat aate hain. Phone, laptop, PC — sab par.
export default function XvInstantReplies({ conv, onSendText, onInsertDraft }) {
  const [replies, setReplies] = useState([])
  const [groups, setGroups] = useState([])
  const [topicGroup, setTopicGroup] = useState({})
  const [loading, setLoading] = useState(true)
  const [loadErr, setLoadErr] = useState('')
  const [grp, setGrpState] = useState(null)
  const [sub, setSub] = useState(ALL)
  const [mode, setMode] = useState('')            // '' | 'fav' | 'recent'
  const [find, setFind] = useState('')
  const [favs, setFavs] = useState(() => readList(FAV_KEY))
  const [recent, setRecent] = useState(() => readList(RECENT_KEY))
  const [picks, setPicks] = useState([])          // tick ki hui replies, tick ki tarteeb me
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState('')            // '' | 'send' | 'spanish'
  const [note, setNote] = useState(null)          // { kind, text }
  const [ai, setAi] = useState({ loading: false, text: '', lang: '', error: '', empty: false })
  const [draftLang, setDraftLang] = useState('')  // '' (English) | 'es' — draft ab Spanish me dikh raha hai
  const [enBackup, setEnBackup] = useState('')    // Spanish se pehle wala English draft
  const taRef = useRef(null)
  const listRef = useRef(null)
  // ---- data ----
  useEffect(() => {
    let dead = false
    ;(async () => {
      try {
        const [r, t] = await Promise.all([
          api.get('/api/quick-replies'),
          api.get('/api/reply-groups').catch(() => ({ groups: [], topics: [] })),
        ])
        if (dead) return
        const gs = t.groups || []
        setReplies(r.replies || [])
        setGroups(gs)
        setTopicGroup(Object.fromEntries((t.topics || []).map((x) => [x.name, x.group_id || NO_GROUP])))
        let saved = null
        try { saved = localStorage.getItem(IR_GROUP_KEY) } catch { /* ignore */ }
        const own = new Set((t.topics || []).map((x) => x.group_id).filter(Boolean))
        const vis = gs.filter((g) => g.shared || own.has(g.id))
        const start = vis.find((g) => g.id === saved) || vis.find((g) => g.shared) || vis[0]
        if (start) setGrpState(start.id)
      } catch (e) { if (!dead) setLoadErr(e.message || 'Could not load replies') } finally { if (!dead) setLoading(false) }
    })()
    return () => { dead = true }
  }, [])

  // recommend-reply mehngi call hai: khud nahi chalti — agent "✨ Suggest reply" dabaye tab.
  // Jawab aiSuggestCache me (Translation tab ke saath mushtarka).
  const cid = conv?.id
  const inId = lastInboundId(conv)
  const aiKey = suggestKey(cid, inId)
  const keyRef = useRef(aiKey)
  keyRef.current = aiKey
  const reqRef = useRef(0)
  const BLANK_AI = { loading: false, text: '', lang: '', error: '', empty: false }
  const fromCache = (c) => ({ ...BLANK_AI, text: c.en || c.reply, lang: c.lang || '' })
  const loadAi = async (force = false) => {
    if (!cid) return
    const key = aiKey
    const cached = getSuggestion(key)
    if (!force && cached) { setAi(fromCache(cached)); return }
    const my = ++reqRef.current
    // Jawab aate aate chat (ya aakhri customer message) badal gaya ho to set* nahi.
    const stillLive = () => reqRef.current === my && keyRef.current === key
    setAi((s) => ({ ...s, loading: true, error: '', empty: false }))
    try {
      const r = await api.post(`/api/ai/recommend-reply/${encodeURIComponent(cid)}`, { force })
      // Purani chat ka jawab bhi uski apni key par cache ho (paisa lag chuka) — bas yahan set na ho.
      const reply = typeof r?.reply === 'string' ? r.reply.trim() : ''
      const lang = r?.detectedLanguage || ''
      if (!reply) { if (stillLive()) setAi({ ...BLANK_AI, empty: true }); return }
      // recommend-reply customer ki zubaan me likhta hai; yahan draft English me chahiye
      // (neeche "Send in Spanish" wapas tarjuma karta hai).
      let en = reply
      if (lang && !/english/i.test(lang)) {
        try { const t = await api.post('/api/translate', { text: reply, from: langCode(lang), to: 'en' }); en = (t?.translated || '').trim() || reply } catch { /* original rehne do */ }
      }
      setSuggestion(key, { reply, lang, en })
      if (!stillLive()) return
      setAi({ ...BLANK_AI, text: en, lang })
      setPicks((p) => (p.includes(AI_ID) ? p : [AI_ID, ...p]))   // suggestion aate hi tick
    } catch (e) { if (stillLive()) setAi({ ...BLANK_AI, error: e.message || 'AI unavailable' }) }
  }
  useEffect(() => {
    reqRef.current++                 // purani chat ki chalti request ab kuch set nahi karegi
    setPicks((p) => p.filter((id) => id !== AI_ID)); setNote(null)
    const c = getSuggestion(aiKey)
    setAi(c ? fromCache(c) : BLANK_AI)
  }, [aiKey]) // eslint-disable-line react-hooks/exhaustive-deps
  // Doosri chat khuli to pichli chat ki ticks khatam.
  useEffect(() => { setPicks([]); setEditing(false) }, [cid])

  // ---- grouping (Dashboard InstantRepliesTab jaisi) ----
  const gidOf = (q) => topicGroup[q.category || ''] || NO_GROUP
  const sharedIds = new Set(groups.filter((g) => g.shared).map((g) => g.id))
  // Bina group wali replies sirf ghar wale tab (Common) me; doosre group me sirf wo jo manager me
  // "Show in all" ho (owner 23 Nov: Common me sirf Common, DTF me sirf DTF, Custom me sirf Custom).
  const isCommon = (q) => sharedIds.has(gidOf(q))
  // Jis group me apni koi category hi nahi wo tab yahan nahi dikhta. Data wahi rehta hai.
  const ownGroups = new Set(Object.values(topicGroup))
  const visGroups = groups.filter((g) => g.shared || ownGroups.has(g.id))
  const homeId = (visGroups.find((g) => g.shared) || visGroups.find((g) => /^common$/i.test(String(g.name).trim())) || visGroups[0])?.id
  const inTab = (g, q) => gidOf(q) === g.id || isCommon(q) || (gidOf(q) === NO_GROUP && g.id === homeId)
  const picked = visGroups.find((g) => g.id === grp)
  const groupList = !picked ? replies
    : [...replies.filter((q) => gidOf(q) === picked.id), ...replies.filter((q) => gidOf(q) !== picked.id && inTab(picked, q))]
  const subNames = [...new Set(groupList.map((q) => q.category || '').filter(Boolean))]   // data ki tarteeb, A–Z nahi
  const subPicked = sub === ALL || subNames.includes(sub) ? sub : ALL

  const byId = useMemo(() => new Map(replies.map((q) => [String(q.id), q])), [replies])
  const needle = find.trim().toLowerCase()
  const match = (q) => !needle || `${q.label || ''} ${q.category || ''} ${q.body || ''}`.toLowerCase().includes(needle)
  let shown
  if (mode === 'fav') shown = favs.map((id) => byId.get(String(id))).filter(Boolean)
  else if (mode === 'recent') shown = recent.map((id) => byId.get(String(id))).filter(Boolean)
  else shown = subPicked === ALL ? groupList : groupList.filter((q) => (q.category || '') === subPicked)
  shown = shown.filter(match)

  const setGrp = (id) => { setGrpState(id); setSub(ALL); setMode(''); try { localStorage.setItem(IR_GROUP_KEY, id) } catch { /* ignore */ } }
  const toggleFav = (id) => setFavs((f) => { const k = String(id); const n = f.includes(k) ? f.filter((x) => x !== k) : [k, ...f]; writeList(FAV_KEY, n); return n })
  const pushRecent = (ids) => setRecent((r) => {
    const ks = ids.filter((id) => id && id !== AI_ID).map(String)
    if (!ks.length) return r
    const n = [...ks, ...r.filter((x) => !ks.includes(x))].slice(0, 20); writeList(RECENT_KEY, n); return n
  })

  // ---- tick ki hui replies → ek draft (tick ki tarteeb me, beech me khali line) ----
  // Doosri category / search par jao to bhi ticks rehti hain — kai jagah se mila kar ek jawab.
  const live = picks.filter((id) => (id === AI_ID ? !!ai.text : byId.has(String(id))))
  const srcText = live.map((id) => (id === AI_ID ? ai.text : replyText(byId.get(String(id)), conv))).filter(Boolean).join('\n\n')
  useEffect(() => { setDraft(srcText); setDraftLang(''); setEnBackup('') }, [srcText])
  useEffect(() => { if (editing) taRef.current?.focus() }, [editing])
  useEffect(() => { if (!live.length) setEditing(false) }, [live.length])
  const ctxRef = useRef('')
  ctxRef.current = `${aiKey}|${live.join(',')}`

  const flash = (kind, text) => { setNote({ kind, text }); if (kind !== 'error') setTimeout(() => setNote((n) => (n && n.text === text ? null : n)), 2500) }
  const text = draft.trim()
  const togglePick = (id) => {
    if (busy) return
    setNote(null)
    const k = String(id)
    setPicks((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]))
  }
  const clearPicks = () => { if (!busy) { setPicks([]); setEditing(false) } }

  const copy = async () => {
    if (!text) return
    try { await navigator.clipboard.writeText(text); flash('ok', 'Copied') } catch { flash('error', 'Copy failed') }
    pushRecent(live)
  }
  const sentOk = (msg) => { pushRecent(live); setPicks([]); setEditing(false); flash('ok', msg) }
  const send = async () => {
    if (!text || busy) return
    setBusy('send')
    try { await onSendText?.(text); sentOk('Sent to chat') }
    catch (e) { flash('error', e?.message || 'Send failed') } finally { setBusy('') }
  }
  // Do qadam: pehla click tarjuma draft me dikhata hai, doosra click wahi (dikhta hua) text bhejta hai.
  // Jo agent ne dekha nahi, woh kabhi nahi jata.
  const sendSpanish = async () => {
    if (!text || busy) return
    if (draftLang === 'es') {
      setBusy('send')
      try { await onSendText?.(text); sentOk('Sent in Spanish') }
      catch (e) { flash('error', e?.message || 'Send failed') } finally { setBusy('') }
      return
    }
    const at = ctxRef.current
    setBusy('spanish')
    try {
      const r = await api.post('/api/translate', { text, from: 'en', to: 'es' })
      if (ctxRef.current !== at) return
      const es = (r?.translated || '').trim()
      if (!es) throw new Error('Translation came back empty')
      setEnBackup(draft); setDraft(es); setDraftLang('es')
      flash('ok', 'Spanish ready — check it, then press Send Spanish to Chat')
    } catch (e) { if (ctxRef.current === at) flash('error', e?.message || 'Translate failed') } finally { setBusy('') }
  }
  const backToEnglish = () => { setDraft(enBackup); setDraftLang(''); setEnBackup('') }

  // ---- panel ki apni chaurai (screen ki nahi): tang ho to categories upar ek patti me ----
  const rootRef = useRef(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = rootRef.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const cols = width >= 520           // do column: sub-categories | replies
  const roomy = width >= 460       // buttons ek line me; is se tang (phone) par do-do

  // ---- sub-categories ----
  const openList = (m, n) => { setMode(m); if (!m) setSub(n); if (listRef.current) listRef.current.scrollTop = 0 }
  const countOf = (n) => groupList.filter((q) => (q.category || '') === n).length
  const ownNames = picked && !picked.shared ? subNames.filter((n) => topicGroup[n] === picked.id || (picked.id === homeId && !topicGroup[n])) : subNames
  const commonNames = subNames.filter((n) => !ownNames.includes(n))
  const known = (ids) => ids.filter((id) => byId.has(String(id))).length
  const catItems = [
    { key: '_all', on: !mode && subPicked === ALL, label: 'All', count: groupList.length, onClick: () => openList('', ALL) },
    ...ownNames.map((n) => ({ key: n, on: !mode && subPicked === n, label: n, count: countOf(n), onClick: () => openList('', n) })),
    ...(commonNames.length && picked && !picked.shared ? [{ key: '_c', head: 'Common' }] : []),
    ...commonNames.map((n) => ({ key: n, on: !mode && subPicked === n, label: n, count: countOf(n), onClick: () => openList('', n) })),
    { key: '_f', head: 'Saved' },
    { key: '_fav', on: mode === 'fav', label: 'Favorites', count: known(favs), icon: <Star on={mode === 'fav'} />, onClick: () => openList(mode === 'fav' ? '' : 'fav', subPicked) },
    { key: '_rec', on: mode === 'recent', label: 'Recent', count: known(recent), icon: Icon.clock, onClick: () => openList(mode === 'recent' ? '' : 'recent', subPicked) },
  ]
  const countPill = (on, n) => <span className={`shrink-0 rounded-full px-1.5 text-[11px] font-semibold tabular-nums ${on ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-500'}`}>{n}</span>
  // Chauda panel: baayen ek patla column (apni jagah scroll). Tang (phone): upar ek patti jo daayen-baayen khisakti hai.
  const categoriesCol = (
    <nav aria-label="Sub-categories" className="nice-scroll min-h-0 w-[30%] min-w-[150px] max-w-[220px] shrink-0 space-y-0.5 overflow-y-auto border-r border-slate-200 bg-slate-50/70 p-1.5">
      {catItems.map((c) => (c.head
        ? <div key={c.key} className="px-2.5 pb-0.5 pt-2 text-[10px] font-bold uppercase tracking-wide text-slate-400">{c.head}</div>
        : (
          <button key={c.key} type="button" onClick={c.onClick} aria-pressed={c.on}
            className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium transition ${c.on ? 'bg-brand-600 text-white' : 'text-slate-700 hover:bg-slate-100'}`}>
            {c.icon && <span className={c.on ? 'text-white' : 'text-brand-600'}>{c.icon}</span>}
            <span className="min-w-0 flex-1 truncate" title={c.label}>{c.label}</span>
            {countPill(c.on, c.count)}
          </button>
        )))}
    </nav>
  )
  const categoriesStrip = (
    <nav aria-label="Sub-categories" className="nice-scroll flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-slate-200 bg-slate-50/70 p-2 [scrollbar-width:thin]">
      {catItems.filter((c) => !c.head).map((c) => (
        <button key={c.key} type="button" onClick={c.onClick} aria-pressed={c.on}
          className={`flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] font-medium ${c.on ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-200 bg-white text-slate-700'}`}>
          {c.icon && <span className={c.on ? 'text-white' : 'text-brand-600'}>{c.icon}</span>}
          <span className="whitespace-nowrap">{c.label}</span>
          {countPill(c.on, c.count)}
        </button>
      ))}
    </nav>
  )

  // ---- replies column: har row par tick box ----
  const aiSubtitle = ai.loading ? 'Generating…' : ai.error ? 'Not available right now'
    : ai.empty || !inId ? 'No unanswered message' : 'Press ✨ Suggest reply'
  const aiRow = AI_REPLY_ON && (
    <div className={`mb-1 flex items-start gap-3 rounded-lg px-3 py-2.5 ${picks.includes(AI_ID) && ai.text ? 'bg-brand-50 ring-1 ring-brand-200' : 'bg-slate-50'}`}>
      <button type="button" onClick={() => ai.text && togglePick(AI_ID)} disabled={!ai.text}
        aria-pressed={picks.includes(AI_ID)} aria-label="Tick AI suggested reply"
        className="mt-0.5 disabled:opacity-40"><Check on={picks.includes(AI_ID) && !!ai.text} /></button>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-brand-600">{Icon.sparkle}</span>
          <span className="text-[14px] font-semibold text-slate-900">AI Suggested Reply</span>
          <button type="button" onClick={() => loadAi(!!ai.text)} disabled={ai.loading || !cid}
            className="ml-auto rounded-lg border border-brand-200 bg-white px-2.5 py-1 text-xs font-semibold text-brand-700 hover:bg-brand-50 disabled:opacity-50">
            {ai.loading ? 'Generating…' : ai.text ? '↻ Regenerate' : '✨ Suggest reply'}
          </button>
        </div>
        <p className={`mt-1 whitespace-pre-wrap text-[13px] leading-snug ${ai.text ? 'text-slate-700' : 'text-slate-400'}`}>{ai.text || aiSubtitle}</p>
      </div>
    </div>
  )
  const repliesCol = (
    <div ref={listRef} className="nice-scroll min-h-0 flex-1 overflow-y-auto p-2">
      {aiRow}
      {loading && <div className="px-3 py-4 text-sm text-slate-400">Loading replies…</div>}
      {loadErr && <div className="px-3 py-4 text-sm text-rose-600">{loadErr}</div>}
      {!loading && !loadErr && !shown.length && (
        <div className="px-3 py-4 text-sm text-slate-400">
          {mode === 'fav' ? 'No favorites yet — tap a star to add one.' : mode === 'recent' ? 'Nothing sent from here yet.' : 'No replies match.'}
        </div>
      )}
      {shown.map((q) => {
        const k = String(q.id)
        const on = picks.includes(k)
        const fav = favs.includes(k)
        const body = fillReply(q.body, conv)
        return (
          <div key={q.id} role="checkbox" aria-checked={on} tabIndex={0}
            onClick={() => togglePick(k)}
            onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); togglePick(k) } }}
            className={`mb-1 flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 outline-none transition focus-visible:ring-2 focus-visible:ring-brand-200 ${on ? 'border-brand-300 bg-brand-50' : 'border-transparent hover:bg-slate-50'}`}>
            <span className="mt-0.5"><Check on={on} /></span>
            <div className="min-w-0 flex-1">
              {q.label && <div className={`text-[14px] font-semibold ${on ? 'text-brand-800' : 'text-slate-900'}`}>{q.label}{q.has_image ? ' 📎' : ''}</div>}
              <p className={`whitespace-pre-wrap text-[13px] leading-snug text-slate-600 ${on ? '' : 'line-clamp-2'}`}
                title={q.has_image ? 'This reply has a picture — only the text is sent from here' : undefined}>
                {body}{!q.label && q.has_image ? ' 📎' : ''}
              </p>
            </div>
            <button type="button" onClick={(e) => { e.stopPropagation(); toggleFav(q.id) }} aria-pressed={fav}
              title={fav ? 'Remove from favorites' : 'Add to favorites'}
              className={`shrink-0 rounded p-1 ${fav ? 'text-amber-500' : 'text-slate-300 hover:text-amber-500'}`}>
              <Star on={fav} />
            </button>
          </div>
        )
      })}
    </div>
  )

  // ---- neeche ki patti: tick hote hi (screenshot 2 wale buttons) ----
  const outline = 'rounded-lg border-2 border-brand-600 bg-white px-4 py-2 text-sm font-semibold text-brand-700 hover:bg-brand-50 disabled:opacity-50'
  const solid = 'rounded-lg border-2 border-brand-600 bg-brand-600 px-5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-brand-700 disabled:opacity-50'
  const btnWidth = roomy ? '' : 'flex-1 basis-[calc(50%-0.25rem)]'
  const actionBar = live.length > 0 && (
    <div className="sticky bottom-0 z-10 shrink-0 rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-slate-800">{live.length === 1 ? '1 reply selected' : `${live.length} replies selected`}</span>
        {draftLang === 'es' && <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800" title="The text below is the Spanish that will be sent">Spanish</span>}
        <button type="button" onClick={clearPicks} disabled={!!busy} className="text-xs font-medium text-slate-500 hover:text-slate-800 disabled:opacity-50">Clear</button>
        <button type="button" onClick={() => setEditing((e) => !e)} aria-pressed={editing}
          className={`ml-auto flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold ${editing ? 'bg-amber-200 text-amber-900' : 'bg-amber-100 text-slate-900 hover:bg-amber-200'}`}>
          {Icon.pencil} {editing ? 'Done' : 'Edit Draft'}
        </button>
      </div>
      {/* Jo jayega woh dikhta hai: edit karte waqt, ya Spanish tarjuma dekhne ke liye */}
      {(editing || draftLang === 'es') && (
        <textarea ref={taRef} value={draft} readOnly={!editing} onChange={(e) => setDraft(e.target.value)} rows={roomy ? 5 : 6}
          lang={draftLang || 'en'} aria-label={draftLang === 'es' ? 'Reply draft (Spanish)' : 'Reply draft'}
          className={`mb-2 max-h-[40vh] w-full resize-y rounded-lg border bg-white px-3 py-2 text-[14px] leading-relaxed text-slate-800 outline-none ${editing ? 'border-brand-300 ring-2 ring-brand-100' : 'border-slate-200'}`} />
      )}
      {note && <div className={`mb-2 text-sm ${note.kind === 'error' ? 'text-rose-600' : 'text-emerald-600'}`}>{note.text}</div>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {onInsertDraft && (
          <button type="button" disabled={!text} onClick={() => onInsertDraft(text)}
            className={`rounded-lg px-2 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50 ${roomy ? '' : 'w-full sm:w-auto'}`}>Insert in composer</button>
        )}
        <button type="button" onClick={copy} disabled={!text} className={`${outline} ${btnWidth}`}>Copy reply</button>
        {draftLang === 'es' ? (<>
          <button type="button" onClick={backToEnglish} disabled={!!busy} className={`${outline} ${btnWidth}`}>↺ Back to English</button>
          <button type="button" onClick={sendSpanish} disabled={!text || !!busy} className={`${solid} ${roomy ? '' : 'w-full'}`}>
            {busy === 'send' ? 'Sending…' : 'Send Spanish to Chat'}
          </button>
        </>) : (<>
          <button type="button" onClick={sendSpanish} disabled={!text || !!busy} className={`${outline} ${btnWidth}`}>
            {busy === 'spanish' ? 'Translating…' : 'Send in Spanish'}
          </button>
          <button type="button" onClick={send} disabled={!text || !!busy} className={`${solid} ${roomy ? '' : 'w-full'}`}>
            {busy === 'send' ? 'Sending…' : 'Send to Chat'}
          </button>
        </>)}
      </div>
    </div>
  )

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col gap-3 p-3">
      {/* Upar: group tabs (Common / DTF Transfers / Custom Apparel) + search */}
      <div className="flex flex-wrap items-center gap-3">
        {visGroups.length > 0 && (
          <div className="nice-scroll flex max-w-full overflow-x-auto rounded-lg border border-slate-200 bg-white [scrollbar-width:none]" role="group" aria-label="Reply category">
            {visGroups.map((g, i) => {
              const on = picked?.id === g.id && !mode
              return (
                <button key={g.id} type="button" onClick={() => setGrp(g.id)} aria-pressed={on}
                  className={`shrink-0 whitespace-nowrap px-4 py-2 text-sm font-medium transition ${i ? 'border-l border-slate-200' : ''} ${on ? 'bg-brand-600 text-white' : 'text-slate-700 hover:bg-slate-50'}`}>
                  {g.name}
                </button>
              )
            })}
          </div>
        )}
        <label className="flex min-w-[180px] flex-1 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-slate-500 focus-within:border-brand-300 focus-within:ring-2 focus-within:ring-brand-100">
          {Icon.search}
          <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search replies..."
            className="w-full bg-transparent text-sm text-slate-800 outline-none placeholder:text-slate-400" />
        </label>
      </div>

      {/* Beech: sub-categories column | replies column (tick boxes) */}
      <div className={`flex min-h-[300px] flex-1 overflow-hidden rounded-xl border border-slate-200 bg-white ${cols ? 'flex-row' : 'flex-col'}`}>
        {cols ? categoriesCol : categoriesStrip}
        {repliesCol}
      </div>

      {/* Neeche: tick ki hui replies ke buttons */}
      {actionBar}
      {!live.length && note && <div className={`text-sm ${note.kind === 'error' ? 'text-rose-600' : 'text-emerald-600'}`}>{note.text}</div>}
    </div>
  )
}
