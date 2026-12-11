import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api.js'
import { useToast } from './ToastContext.jsx'

/**
 * Instant Replies ka board — group aur sub-category ghaseet kar tarteeb dene ki jagah.
 *
 * Yahan teen cheezein ek hi sach ke do darje hain:
 *   group        → Common, DTF Transfers, Custom Apparel … (app.reply_groups)
 *   sub-category → wahi purana `category` ka matn (app.reply_topics)
 *   reply        → app.quick_replies
 *
 * Kisi reply ka data badla nahi gaya: sub-category pehle bhi reply par likha
 * naam thi. Naya sirf itna hai ke kaun sa naam kis group me baithta hai.
 *
 * "Shows in every group" (shared) wala group har doosre group ke andar bhi
 * dikhta hai — Common isi liye shared hai, us ki replies DTF Transfers aur
 * Custom Apparel dono me milti hain. Ye naam se nahi, is jhande se tay hota
 * hai, to maalik kisi bhi group ko shared bana ya hata sakta hai.
 *
 * Props: replies (manager ke paas jo list hai) + onMoveReply/onReload — board
 * replies ka maalik nahi, warna ek hi cheez do jagah se badalti.
 */

const UNGROUPED = '_none'          // us column ki chabi jahan bina group wali sub-categories hain
const NO_TOPIC = ''                // un replies ka "khana" jin par koi sub-category nahi

export default function InstantRepliesBoard({ replies, onMoveReply, onDuplicateReply, onReload }) {
  const toast = useToast()
  const [groups, setGroups] = useState([])
  const [topics, setTopics] = useState([])
  const [loading, setLoading] = useState(true)
  const [open, setOpen] = useState(() => new Set())   // kaun se card khule hain
  const [over, setOver] = useState(null)              // jis par abhi ghaseet kar rahe hain
  const [copying, setCopying] = useState(false)       // Ctrl dabi hui hai = naql
  const drag = useRef(null)                           // { kind: 'topic'|'reply', id }

  const load = async () => {
    try {
      const r = await api.get('/api/reply-groups')
      setGroups(r.groups || []); setTopics(r.topics || [])
    } catch (e) { toast('Could not load the categories: ' + e.message, 'error') }
    finally { setLoading(false) }
  }
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const countOf = (name) => replies.filter((q) => (q.category || '') === name).length
  const repliesOf = (name) => replies.filter((q) => (q.category || '') === name)
  const inGroup = (gid) => topics.filter((t) => (t.group_id || UNGROUPED) === gid)

  // Tarteeb poori fehrist ke saath bhejte hain, sirf hile hue hisse ke saath
  // nahi — do column ke darmiyan ghaseetne par dono ki ginti badalti hai.
  const persist = async (next) => {
    setTopics(next)
    try {
      await api.post('/api/reply-groups/assign', {
        items: next.map((t, i) => ({ name: t.name, group_id: t.group_id || null, sort: i })),
      })
    } catch (e) { toast('Not saved: ' + e.message, 'error'); load() }
  }

  // ── ghaseetna ──────────────────────────────────────────────────────────────
  const start = (kind, id) => (e) => { drag.current = { kind, id }; e.stopPropagation() }
  const allow = (key) => (e) => {
    if (!drag.current) return
    e.preventDefault(); e.stopPropagation()
    setOver(key)
    // Ghaseette hue Ctrl dabao to nishaan hare ho jate hain aur "+ copy" likha
    // aata hai — warna kisi ko pata hi nahi chalta ke naql ka raasta maujood hai.
    const copy = drag.current.kind === 'reply' && (e.ctrlKey || e.altKey || e.metaKey)
    if (copy !== copying) setCopying(copy)
    if (e.dataTransfer) e.dataTransfer.dropEffect = copy ? 'copy' : 'move'
  }
  const leave = () => { setOver(null); setCopying(false) }
  const dropOnGroup = (gid) => (e) => {
    e.preventDefault(); e.stopPropagation()
    const d = drag.current; drag.current = null; leave()
    if (!d || d.kind !== 'topic') return
    const g = gid === UNGROUPED ? null : gid
    const moved = topics.find((t) => t.name === d.id)
    if (!moved || (moved.group_id || UNGROUPED) === gid) return
    // Column ke aakhir me — khali jagah par chhoda, to wahin ja kar baith jao.
    const rest = topics.filter((t) => t.name !== d.id)
    const last = rest.map((t, i) => [t, i]).filter(([t]) => (t.group_id || UNGROUPED) === gid).pop()
    const at = last ? last[1] + 1 : rest.length
    const next = rest.slice(); next.splice(at, 0, { ...moved, group_id: g })
    persist(next)
  }
  const dropOnTopic = (target) => (e) => {
    e.preventDefault(); e.stopPropagation()
    const d = drag.current; drag.current = null; leave()
    if (!d) return
    // Reply ko sub-category par chhoda = us ki category badal gayi — magar
    // Ctrl (ya Mac par ⌥/⌘) dabi ho to naql banti hai aur asal apni jagah
    // rehti hai. Yahi wajah hai ke ek hi reply Common aur DTF, dono me ho
    // sakti hai bina dobara likhe.
    if (d.kind === 'reply') {
      if (target.name === NO_TOPIC) return
      const copy = e.ctrlKey || e.altKey || e.metaKey
      if (copy && onDuplicateReply) onDuplicateReply(d.id, target.name)
      else onMoveReply(d.id, target.name)
      return
    }
    if (d.id === target.name) return
    const moved = topics.find((t) => t.name === d.id)
    if (!moved) return
    const rest = topics.filter((t) => t.name !== d.id)
    const at = rest.findIndex((t) => t.name === target.name)
    const next = rest.slice()
    next.splice(at < 0 ? rest.length : at, 0, { ...moved, group_id: target.group_id || null })
    persist(next)
  }
  // Reply ko yahan chhodo = koi sub-category nahi (reply mitti nahi).
  const dropOnNoTopic = (e) => {
    e.preventDefault(); e.stopPropagation()
    const d = drag.current; drag.current = null; leave()
    if (d?.kind === 'reply') onMoveReply(d.id, '')
  }

  // ── group ka intezam ───────────────────────────────────────────────────────
  const addGroup = async () => {
    const name = window.prompt('New category name (e.g. DTF Transfers, Custom Apparel)')
    if (!name || !name.trim()) return
    try {
      const g = await api.post('/api/reply-groups', { name: name.trim() })
      setGroups((x) => [...x, g])
    } catch (e) { toast(e.message, 'error') }
  }
  const renameGroup = async (g) => {
    const name = window.prompt('Rename category', g.name)
    if (!name || !name.trim() || name.trim() === g.name) return
    try {
      const r = await api.patch(`/api/reply-groups/${g.id}`, { name: name.trim() })
      setGroups((x) => x.map((z) => z.id === g.id ? r : z))
    } catch (e) { toast(e.message, 'error') }
  }
  const toggleShared = async (g) => {
    try {
      const r = await api.patch(`/api/reply-groups/${g.id}`, { shared: !g.shared })
      setGroups((x) => x.map((z) => z.id === g.id ? r : z))
      toast(r.shared ? `"${r.name}" now shows inside every category` : `"${r.name}" shows on its own again`, 'success')
    } catch (e) { toast(e.message, 'error') }
  }
  const delGroup = async (g) => {
    const n = inGroup(g.id).length
    if (!window.confirm(`Remove the category "${g.name}"?\n\nNothing is deleted — its ${n} ${n === 1 ? 'sub-category' : 'sub-categories'} and all their replies move to Ungrouped, where you can drag them anywhere.`)) return
    try {
      await api.del(`/api/reply-groups/${g.id}`)
      setGroups((x) => x.filter((z) => z.id !== g.id))
      setTopics((x) => x.map((t) => t.group_id === g.id ? { ...t, group_id: null } : t))
    } catch (e) { toast(e.message, 'error') }
  }

  // ── sub-category ka intezam ────────────────────────────────────────────────
  const addTopic = async (gid) => {
    const name = window.prompt('New sub-category name (e.g. Pricing, Turnaround, Artwork)')
    if (!name || !name.trim()) return
    if (topics.some((t) => t.name === name.trim())) return toast('That sub-category already exists', 'error')
    try {
      const t = await api.post('/api/reply-groups/topic', { name: name.trim(), group_id: gid === UNGROUPED ? null : gid })
      setTopics((x) => [...x, t])
    } catch (e) { toast(e.message, 'error') }
  }
  const delTopic = async (t) => {
    const n = countOf(t.name)
    if (!window.confirm(`Remove the sub-category "${t.name}"?\n\n${n ? `Its ${n} ${n === 1 ? 'reply is kept' : 'replies are kept'} — they move to "No sub-category".` : 'It is empty.'}`)) return
    try {
      await api.del(`/api/reply-groups/topic/${encodeURIComponent(t.name)}`)
      setTopics((x) => x.filter((z) => z.name !== t.name))
      if (n) onReload()
    } catch (e) { toast(e.message, 'error') }
  }

  // ── dikhawa ────────────────────────────────────────────────────────────────
  const Card = ({ t }) => {
    const list = repliesOf(t.name)
    const isOpen = open.has(t.name)
    const hot = over === `t:${t.name}`
    return (
      <div draggable onDragStart={start('topic', t.name)}
        onDragOver={allow(`t:${t.name}`)} onDragLeave={leave} onDrop={dropOnTopic(t)}
        className={`rounded-lg border bg-white p-2 transition ${hot ? (copying ? 'border-emerald-400 ring-2 ring-emerald-200' : 'border-brand-400 ring-2 ring-brand-200') : 'border-slate-200'}`}>
        <div className="flex items-center gap-1.5">
          <span className="cursor-grab select-none text-slate-300" title="Drag into another category">⠿</span>
          <button onClick={() => setOpen((s) => { const n = new Set(s); n.has(t.name) ? n.delete(t.name) : n.add(t.name); return n })}
            className="min-w-0 flex-1 text-left text-[12px] font-semibold text-slate-700 hover:text-brand-700">
            <span className="truncate">{t.name}</span>
          </button>
          {hot && copying
            ? <span className="shrink-0 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">+ copy</span>
            : <span className="shrink-0 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-500">{list.length}</span>}
          <button onClick={() => delTopic(t)} title="Remove this sub-category"
            className="shrink-0 text-[11px] font-bold text-slate-300 hover:text-rose-600">×</button>
        </div>
        {isOpen && (
          <div className="mt-1.5 space-y-1 border-t border-slate-100 pt-1.5">
            {list.length === 0 && <p className="text-[10.5px] text-slate-400">Empty — drag a reply here.</p>}
            {list.map((q) => (
              <p key={q.id} draggable onDragStart={start('reply', q.id)}
                className="cursor-grab truncate rounded bg-slate-50 px-1.5 py-1 text-[10.5px] text-slate-600"
                title={q.body}>
                {q.label || q.body}
              </p>
            ))}
          </div>
        )}
      </div>
    )
  }

  const Column = ({ id, name, shared, actions }) => {
    const list = inGroup(id)
    const hot = over === `g:${id}`
    return (
      <div onDragOver={allow(`g:${id}`)} onDragLeave={leave} onDrop={dropOnGroup(id)}
        className={`flex w-[250px] shrink-0 flex-col rounded-xl border p-2 transition ${hot ? 'border-brand-400 bg-brand-50' : 'border-slate-200 bg-slate-50'}`}>
        <div className="mb-2 flex items-start gap-1">
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12px] font-bold text-slate-800">{name}</p>
            <p className="text-[10px] font-semibold text-slate-400">
              {list.length} {list.length === 1 ? 'sub-category' : 'sub-categories'}
              {' · '}{list.reduce((n, t) => n + countOf(t.name), 0)} replies
            </p>
          </div>
          {shared && (
            <span title="These replies also show inside every other category"
              className="shrink-0 rounded-full bg-emerald-100 px-1.5 py-0.5 text-[9.5px] font-bold text-emerald-700">in all</span>
          )}
        </div>
        {actions}
        <div className="mt-1.5 min-h-[60px] flex-1 space-y-1.5">
          {list.map((t) => <Card key={t.name} t={t} />)}
          {list.length === 0 && (
            <p className="rounded-lg border border-dashed border-slate-200 py-4 text-center text-[10.5px] text-slate-400">
              Drag a sub-category here
            </p>
          )}
        </div>
        <button onClick={() => addTopic(id)}
          className="mt-1.5 rounded-lg border border-dashed border-slate-300 py-1 text-[10.5px] font-bold text-slate-500 hover:bg-white">
          ＋ Sub-category
        </button>
      </div>
    )
  }

  const loose = repliesOf(NO_TOPIC)

  if (loading) return <div className="py-8 text-center text-sm text-slate-400">Loading…</div>

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="max-w-2xl text-xs text-slate-500">
          Drag a sub-category into whichever category it belongs to, and drag a reply onto a
          sub-category to move it. Hold <kbd className="rounded border border-slate-300 bg-white px-1 font-sans text-[10px] font-bold">Ctrl</kbd>{' '}
          (or <kbd className="rounded border border-slate-300 bg-white px-1 font-sans text-[10px] font-bold">⌥</kbd> on a Mac) while you drop and you get a{' '}
          <b className="text-emerald-700">copy</b> — the original stays put, so one reply can live in two places.
          A category marked <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[9.5px] font-bold text-emerald-700">in all</span>{' '}
          also appears inside every other one — that is how <b>Common</b> shows up under both DTF
          Transfers and Custom Apparel. Nothing here deletes a reply.
        </p>
        <button onClick={addGroup}
          className="shrink-0 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700">
          ＋ Category
        </button>
      </div>

      <div className="flex gap-2 overflow-x-auto pb-2">
        {groups.map((g) => (
          <Column key={g.id} id={g.id} name={g.name} shared={g.shared}
            actions={
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] font-semibold">
                <button onClick={() => renameGroup(g)} className="text-slate-400 underline hover:text-slate-600">Rename</button>
                <button onClick={() => toggleShared(g)} className="text-slate-400 underline hover:text-emerald-700">
                  {g.shared ? 'Only its own' : 'Show in all'}
                </button>
                <button onClick={() => delGroup(g)} className="text-slate-400 underline hover:text-rose-600">Remove</button>
              </div>
            } />
        ))}
        <Column id={UNGROUPED} name="Ungrouped" shared={false}
          actions={<p className="text-[10px] text-slate-400">Not in any category yet</p>} />
      </div>

      {/* Jin replies par koi sub-category nahi. Yahan se ghaseet kar kahin bhi
          daal do; ulta bhi — kisi reply ko yahan chhodna us ka khana khali kar
          deta hai, mitata nahi. */}
      <div onDragOver={allow('none')} onDragLeave={leave} onDrop={dropOnNoTopic}
        className={`rounded-xl border border-dashed p-2 transition ${over === 'none' ? 'border-brand-400 bg-brand-50' : 'border-slate-200 bg-white'}`}>
        <p className="text-[11px] font-bold text-slate-600">No sub-category <span className="font-semibold text-slate-400">({loose.length})</span></p>
        {loose.length === 0
          ? <p className="mt-1 text-[10.5px] text-slate-400">Everything is filed. Drop a reply here to take it out of its sub-category.</p>
          : (
            <div className="mt-1.5 flex flex-wrap gap-1">
              {loose.map((q) => (
                <span key={q.id} draggable onDragStart={start('reply', q.id)} title={q.body}
                  className="max-w-[220px] cursor-grab truncate rounded bg-slate-100 px-1.5 py-1 text-[10.5px] text-slate-600">
                  {q.label || q.body}
                </span>
              ))}
            </div>
          )}
      </div>
    </div>
  )
}
