import { useEffect, useRef, useState } from 'react'
import { api, getToken } from '../lib/api.js'
import { useToast } from './ToastContext.jsx'
import InstantRepliesBoard from './InstantRepliesBoard.jsx'

/**
 * Instant Replies ka poora management — topics banana/rename/hataana, replies
 * add/edit/delete, drag se reorder, aur purani chats se suggestions.
 *
 * Do nazarein hain. "Replies" wo purani fehrist hai jahan matn likha aur badla
 * jata hai. "Categories" naya board hai: group (Common / DTF Transfers / Custom
 * Apparel …) aur un ke andar sub-categories, sab ghaseet kar. Lambi fehrist
 * aur tarteeb ek hi screen par ek doosre ko dhakka dete the, is liye alag.
 *
 * Yeh Settings me rehta hai. AI Supervisor ka panel in replies ko sirf topic ke
 * hisaab se dikhata hai aur bhejta hai — wahan se editing hata di gayi hai, taaki
 * ek hi cheez do jagah se na badle aur agent ko chat ke beech settings na milen.
 */

const ALL = ' all'   // "All" chip ka internal key — topic ka naam kabhi space se shuru nahi hota

const MAX_IMAGE = 5 * 1024 * 1024
/** <input type=file> se chuni image ko data: URL me padho (server usi shakal me leta hai). */
const readImage = (file) => new Promise((resolve, reject) => {
  if (!file) return resolve(null)
  if (!file.type.startsWith('image/')) return reject(new Error('That is not an image'))
  if (file.size > MAX_IMAGE) return reject(new Error('Image is over 5MB'))
  const fr = new FileReader()
  fr.onload = () => resolve({ dataUrl: String(fr.result), name: file.name })
  fr.onerror = () => reject(new Error('Could not read the file'))
  fr.readAsDataURL(file)
})
// Saved image ka src. `v` badalne par browser dobara laata hai — warna image
// badalne ke baad purani hi dikhti rehti thi (URL wahi rehta hai).
const imgSrc = (id, v = 0) => `/api/quick-replies/${id}/image?v=${v}&t=${encodeURIComponent(getToken() || '')}`

/** Reply ke saath judi picture + link — dono jagah ek jaise dikhein. */
function Media({ q, bump, onRemove }) {
  if (!q.has_image && !q.link_url) return null
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2 pl-6">
      {q.has_image && (
        <span className="relative">
          <img src={imgSrc(q.id, bump)} alt={q.image_name || 'attachment'}
            className="h-14 w-14 rounded-md border border-slate-200 object-cover" />
          {onRemove && (
            <button onClick={onRemove} title="Remove the picture"
              className="absolute -right-1.5 -top-1.5 grid h-4 w-4 place-items-center rounded-full bg-white text-[11px] leading-none text-slate-400 shadow ring-1 ring-slate-200 hover:text-rose-600">×</button>
          )}
        </span>
      )}
      {q.link_url && (
        <a href={q.link_url} target="_blank" rel="noopener noreferrer"
          className="max-w-[260px] truncate rounded-full bg-slate-100 px-2 py-0.5 text-[10.5px] font-semibold text-slate-600 hover:bg-slate-200">
          🔗 {q.link_url}
        </a>
      )}
    </div>
  )
}

export default function InstantRepliesManager() {
  const toast = useToast()
  const [replies, setReplies] = useState([])
  const [loading, setLoading] = useState(true)
  const [view, setView] = useState('replies')   // 'replies' | 'board'
  const [topic, setTopic] = useState(ALL)
  const [adding, setAdding] = useState(false)
  const [newText, setNewText] = useState('')
  const [newTopic, setNewTopic] = useState('')
  const [newLink, setNewLink] = useState('')
  const [newImg, setNewImg] = useState(null)      // { dataUrl, name } — abhi upload nahi hui
  const [editId, setEditId] = useState(null)
  const [editText, setEditText] = useState('')
  const [editLink, setEditLink] = useState('')
  const [editImg, setEditImg] = useState(undefined)   // undefined = chhui nahi, null = hata do
  const [bump, setBump] = useState(0)             // image badalne par <img> ko dobara laane ke liye
  const [sugs, setSugs] = useState(null)
  const [sugBusy, setSugBusy] = useState(false)
  const dragId = useRef(null)

  const reload = async () => {
    try {
      let r = await api.get('/api/quick-replies')
      if (!r.replies || !r.replies.length) {
        const s = await api.post('/api/quick-replies/seed', {})
        r = { replies: s.replies || [] }
      }
      setReplies(r.replies || [])
    } catch (e) { toast('Could not load instant replies: ' + e.message, 'error') }
    finally { setLoading(false) }
  }
  useEffect(() => { reload() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const topics = []
  replies.forEach((q) => { const t = q.category || ''; if (!topics.includes(t)) topics.push(t) })
  topics.sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)))
  const shown = topic === ALL ? replies : replies.filter((q) => (q.category || '') === topic)

  const persistOrder = async (list) => {
    try {
      await api.post('/api/quick-replies/reorder', {
        items: list.map((q, i) => ({ id: q.id, sort: i, category: q.category || null })),
      })
    } catch (e) { toast('Order not saved: ' + e.message, 'error') }
  }

  const onDrop = (target) => {
    const from = dragId.current
    dragId.current = null
    if (!from || from === target.id) return
    const next = replies.slice()
    const i = next.findIndex((q) => q.id === from)
    if (i < 0) return
    const [moved] = next.splice(i, 1)
    moved.category = target.category || null       // dusre topic me chhoda to wahan chala jaye
    const j = next.findIndex((q) => q.id === target.id)
    next.splice(j < 0 ? next.length : j, 0, moved)
    setReplies(next); persistOrder(next)
  }

  const onDropTopic = (t) => {
    const from = dragId.current
    dragId.current = null
    if (!from || t === ALL) return
    const next = replies.map((q) => q.id === from ? { ...q, category: t || null } : q)
    setReplies(next); persistOrder(next)
  }

  const addTopic = () => {
    const t = window.prompt('New topic name (e.g. Initiation, Order Questions, Payments)')
    if (!t || !t.trim()) return
    setTopic(t.trim()); setNewTopic(t.trim()); setAdding(true)
    toast(`Topic "${t.trim()}" — add a reply to it, or drag replies onto the chip`, 'info')
  }
  const renameTopic = async () => {
    if (topic === ALL) return
    const to = window.prompt('Rename topic', topic || '')
    if (!to || !to.trim() || to.trim() === topic) return
    try {
      await api.post('/api/quick-replies/topic', { from: topic, to: to.trim() })
      setReplies((x) => x.map((q) => (q.category || '') === topic ? { ...q, category: to.trim() } : q))
      setTopic(to.trim()); toast('Topic renamed', 'success')
    } catch (e) { toast(e.message, 'error') }
  }
  // Topic hatana replies ko nahi mitata — wo Uncategorised me chali jati hain.
  const removeTopic = async () => {
    if (topic === ALL || !topic) return
    const n = replies.filter((q) => (q.category || '') === topic).length
    if (!window.confirm(`Remove the topic "${topic}"?\n\nIts ${n} ${n === 1 ? 'reply stays' : 'replies stay'} — they move to Uncategorised.`)) return
    try {
      await api.post('/api/quick-replies/topic', { from: topic, to: '' })
      setReplies((x) => x.map((q) => (q.category || '') === topic ? { ...q, category: null } : q))
      setTopic(ALL); toast('Topic removed', 'success')
    } catch (e) { toast(e.message, 'error') }
  }

  const save = async () => {
    if (!newText.trim()) return
    const cat = (newTopic || (topic === ALL ? '' : topic) || '').trim()
    try {
      const r = await api.post('/api/quick-replies', {
        body: newText.trim(), category: cat || null,
        link_url: newLink.trim() || undefined,
        ...(newImg ? { image: newImg.dataUrl, image_name: newImg.name } : {}),
      })
      setReplies((x) => [...x, r])
      setNewText(''); setNewTopic(''); setNewLink(''); setNewImg(null); setAdding(false)
      toast('Instant reply added', 'success')
    } catch (e) { toast(e.message, 'error') }
  }
  const saveEdit = async (id) => {
    try {
      const r = await api.patch(`/api/quick-replies/${id}`, {
        body: editText, label: editText.slice(0, 40), link_url: editLink.trim(),
        // undefined = picture ko haath mat lagao; null/'' = hata do; data URL = badal do.
        ...(editImg === undefined ? {} : { image: editImg ? editImg.dataUrl : '', image_name: editImg?.name }),
      })
      setReplies((x) => x.map((q) => q.id === id ? r : q))
      setEditId(null); setEditImg(undefined); setBump((n) => n + 1)
    } catch (e) { toast(e.message, 'error') }
  }
  const startEdit = (q) => { setEditId(q.id); setEditText(q.body); setEditLink(q.link_url || ''); setEditImg(undefined) }
  const pickImage = async (file, set) => {
    try { set(await readImage(file)) } catch (e) { toast(e.message, 'error') }
  }
  const del = async (id) => {
    if (!window.confirm('Delete this instant reply?')) return
    try { await api.del(`/api/quick-replies/${id}`); setReplies((x) => x.filter((q) => q.id !== id)) }
    catch (e) { toast(e.message, 'error') }
  }
  const moveTo = async (q, cat) => {
    const next = replies.map((r) => r.id === q.id ? { ...r, category: cat || null } : r)
    setReplies(next); persistOrder(next)
  }
  // Naql asal ke foran baad aa kar baithti hai aur seedha editor me khul jati
  // hai — naql banane ki wajah aksar yahi hoti hai ke us me kuch badalna hai.
  // Picture bhi saath aati hai; wo server ke andar copy hoti hai, dobara upload
  // nahi hoti.
  const duplicate = async (q) => {
    try {
      const r = await api.post(`/api/quick-replies/${q.id}/duplicate`, {})
      setReplies((x) => { const n = x.slice(); n.splice(x.findIndex((z) => z.id === q.id) + 1, 0, r); return n })
      startEdit(r)
      toast('Copy made — change it here, or drag it into another sub-category on the Categories board', 'success')
    } catch (e) { toast(e.message, 'error') }
  }
  // Board se: naql doosri sub-category me, asal jahan hai wahin.
  const duplicateTo = async (id, cat) => {
    try {
      const r = await api.post(`/api/quick-replies/${id}/duplicate`, { category: cat })
      setReplies((x) => [...x, r])
      toast(`Copied into "${cat}" — the original stayed where it was`, 'success')
    } catch (e) { toast(e.message, 'error') }
  }
  const suggest = async () => {
    setSugBusy(true)
    try { const r = await api.post('/api/quick-replies/suggest', { limit: 15 }); setSugs(r.suggestions || []) }
    catch (e) { toast(e.message, 'error') } finally { setSugBusy(false) }
  }
  const addSug = async (body) => {
    const cat = topic === ALL ? null : (topic || null)
    try {
      const r = await api.post('/api/quick-replies', { body, source: 'suggested', category: cat })
      setReplies((x) => [...x, r]); setSugs((s) => s.filter((z) => z.body !== body))
    } catch (e) { toast(e.message, 'error') }
  }

  const Chip = ({ value, label, count }) => (
    <button onClick={() => setTopic(value)}
      onDragOver={(e) => { if (value !== ALL) e.preventDefault() }}
      onDrop={() => onDropTopic(value)}
      className={`shrink-0 rounded-full px-3 py-1 text-[11px] font-bold transition ${topic === value ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>
      {label}{count != null && <span className="ml-1 opacity-70">{count}</span>}
    </button>
  )

  // Do nazaron ke beech ka switch — dono jagah ek jaisa, taake pata rahe ke
  // doosri nazar maujood hai.
  const ViewSwitch = (
    <div className="flex w-fit rounded-lg bg-slate-100 p-0.5">
      {[['replies', 'Replies'], ['board', 'Categories']].map(([k, label]) => (
        <button key={k} onClick={() => setView(k)}
          className={`rounded-md px-3 py-1 text-[11px] font-bold transition ${view === k ? 'bg-white text-brand-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>
          {label}
        </button>
      ))}
    </div>
  )

  if (view === 'board') {
    return (
      <div className="space-y-3">
        {ViewSwitch}
        <InstantRepliesBoard
          replies={replies}
          onMoveReply={(id, cat) => { const q = replies.find((r) => r.id === id); if (q) moveTo(q, cat) }}
          onDuplicateReply={duplicateTo}
          onReload={reload} />
      </div>
    )
  }

  return (
    <div className="space-y-3">
      {ViewSwitch}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="text-xs text-slate-500">
          The canned replies your agents send from the AI Supervisor panel. Group them by topic,
          drag to reorder, and use <code className="rounded bg-slate-100 px-1">{'{name}'}</code> or{' '}
          <code className="rounded bg-slate-100 px-1">{'{first_name}'}</code> to personalise.
          A reply can carry a picture and a link — the picture is sent as an image, the link is added to the message.
        </p>
        <button onClick={() => setAdding((a) => !a)}
          className="shrink-0 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700">
          ＋ Add reply
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Chip value={ALL} label="All" count={replies.length} />
        {topics.map((t) => (
          <Chip key={t || '_none'} value={t} label={t || 'Uncategorised'}
            count={replies.filter((q) => (q.category || '') === t).length} />
        ))}
        <button onClick={addTopic}
          className="shrink-0 rounded-full border border-dashed border-slate-300 px-2.5 py-1 text-[11px] font-bold text-slate-500 hover:bg-slate-50">
          ＋ Topic
        </button>
        {topic !== ALL && topic !== '' && (
          <>
            <button onClick={renameTopic} className="shrink-0 text-[11px] font-semibold text-slate-400 underline hover:text-slate-600">Rename</button>
            <button onClick={removeTopic} className="shrink-0 text-[11px] font-semibold text-slate-400 underline hover:text-rose-600">Remove topic</button>
          </>
        )}
      </div>

      {adding && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-2">
          <input value={newTopic} onChange={(e) => setNewTopic(e.target.value)} list="qr-topics"
            placeholder={topic === ALL ? 'Topic (optional)' : `Topic — ${topic}`}
            className="mb-1.5 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-[12px] outline-none focus:border-brand-500" />
          <datalist id="qr-topics">{topics.filter(Boolean).map((t) => <option key={t} value={t} />)}</datalist>
          <textarea value={newText} onChange={(e) => setNewText(e.target.value)} rows={3}
            placeholder="Type a reply you send often… use {name} or {first_name} to personalise it"
            className="w-full resize-none rounded-lg border border-slate-200 px-2.5 py-2 text-[13px] outline-none focus:border-brand-500" />
          <input value={newLink} onChange={(e) => setNewLink(e.target.value)}
            placeholder="Link (optional) — https://…"
            className="mt-1.5 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-[12px] outline-none focus:border-brand-500" />
          <div className="mt-1.5 flex items-center gap-2">
            <label className="cursor-pointer rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">
              🖼 {newImg ? 'Change picture' : 'Add picture'}
              <input type="file" accept="image/*" className="hidden"
                onChange={(e) => { pickImage(e.target.files?.[0], setNewImg); e.target.value = '' }} />
            </label>
            {newImg && (
              <span className="flex items-center gap-1.5">
                <img src={newImg.dataUrl} alt="" className="h-9 w-9 rounded border border-slate-200 object-cover" />
                <span className="max-w-[140px] truncate text-[11px] text-slate-500">{newImg.name}</span>
                <button onClick={() => setNewImg(null)} className="text-[11px] font-semibold text-slate-400 hover:text-rose-600">Remove</button>
              </span>
            )}
          </div>
          <div className="mt-1.5 flex justify-end gap-2">
            <button onClick={() => { setAdding(false); setNewText(''); setNewTopic(''); setNewLink(''); setNewImg(null) }} className="text-xs font-semibold text-slate-500">Cancel</button>
            <button onClick={save} className="rounded-md bg-emerald-600 px-3 py-1 text-xs font-bold text-white">Save</button>
          </div>
        </div>
      )}

      {loading ? <div className="py-8 text-center text-sm text-slate-400">Loading…</div> : shown.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 py-6 text-center text-[12px] text-slate-400">
          {replies.length ? 'No replies in this topic yet — drag one onto the chip, or add a reply.' : 'No instant replies yet — add one, or use "Suggest from past chats".'}
        </div>
      ) : (
        <div className="space-y-2">
          {shown.map((q) => (
            <div key={q.id} draggable={editId !== q.id}
              onDragStart={() => { dragId.current = q.id }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => onDrop(q)}
              className="rounded-lg border border-slate-200 bg-white p-2.5">
              {editId === q.id ? (
                <>
                  <textarea value={editText} onChange={(e) => setEditText(e.target.value)} rows={3}
                    className="w-full resize-none rounded-lg border border-slate-200 px-2.5 py-2 text-[13px] outline-none focus:border-brand-500" />
                  <input value={editLink} onChange={(e) => setEditLink(e.target.value)}
                    placeholder="Link (optional) — https://…"
                    className="mt-1.5 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-[12px] outline-none focus:border-brand-500" />
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <label className="cursor-pointer rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50">
                      🖼 {(editImg === undefined ? q.has_image : !!editImg) ? 'Change picture' : 'Add picture'}
                      <input type="file" accept="image/*" className="hidden"
                        onChange={(e) => { pickImage(e.target.files?.[0], setEditImg); e.target.value = '' }} />
                    </label>
                    {/* Naya chuna hua, warna jo pehle se saved hai */}
                    {editImg
                      ? <img src={editImg.dataUrl} alt="" className="h-9 w-9 rounded border border-slate-200 object-cover" />
                      : (editImg === undefined && q.has_image && <img src={imgSrc(q.id, bump)} alt="" className="h-9 w-9 rounded border border-slate-200 object-cover" />)}
                    {(editImg || (editImg === undefined && q.has_image)) && (
                      <button onClick={() => setEditImg(null)} className="text-[11px] font-semibold text-slate-400 hover:text-rose-600">Remove picture</button>
                    )}
                    {editImg === null && <span className="text-[11px] font-semibold text-rose-500">picture will be removed on save</span>}
                  </div>
                  <div className="mt-1.5 flex justify-end gap-2">
                    <button onClick={() => { setEditId(null); setEditImg(undefined) }} className="text-xs font-semibold text-slate-500">Cancel</button>
                    <button onClick={() => saveEdit(q.id)} className="rounded-md bg-emerald-600 px-3 py-1 text-xs font-bold text-white">Save</button>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex items-start gap-2">
                    <span className="mt-0.5 cursor-grab select-none text-slate-300" title="Drag to reorder, or drop onto a topic">⠿</span>
                    <p className="flex-1 whitespace-pre-wrap text-[13px] leading-snug text-slate-800">{q.body}</p>
                  </div>
                  <Media q={q} bump={bump} />
                  <div className="mt-2 flex flex-wrap items-center gap-2 pl-6">
                    <button onClick={() => startEdit(q)}
                      className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-50">Edit</button>
                    <button onClick={() => duplicate(q)} title="Make a copy of this reply — picture and link come along"
                      className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-50">⧉ Duplicate</button>
                    <select value={q.category || ''} onChange={(e) => moveTo(q, e.target.value)}
                      title="Move to a topic"
                      className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 outline-none focus:border-brand-500">
                      <option value="">Uncategorised</option>
                      {topics.filter(Boolean).map((t) => <option key={t} value={t}>{t}</option>)}
                    </select>
                    {q.usage_count > 0 && <span className="text-[10px] font-semibold text-slate-400">used {q.usage_count}×</span>}
                    <button onClick={() => del(q.id)} className="ml-auto text-xs font-semibold text-slate-400 hover:text-rose-600">Delete</button>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="border-t border-slate-100 pt-3">
        <button onClick={suggest} disabled={sugBusy}
          className="rounded-lg border border-violet-200 px-3 py-1.5 text-xs font-semibold text-violet-700 hover:bg-violet-50 disabled:opacity-50">
          {sugBusy ? 'Scanning chats…' : '🔎 Suggest from past chats'}
        </button>
        {sugs && sugs.length === 0 && <p className="mt-2 text-[11px] text-slate-400">No more repeated replies found.</p>}
        {sugs && sugs.length > 0 && (
          <div className="mt-2 space-y-2">
            <p className="text-[11px] text-slate-500">
              Most-repeated replies in your chats — click ＋ to add{topic === ALL ? '' : ` to "${topic || 'Uncategorised'}"`}:
            </p>
            {sugs.map((s, i) => (
              <div key={i} className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2">
                <span className="mt-0.5 shrink-0 rounded-full bg-violet-100 px-1.5 py-0.5 text-[10px] font-bold text-violet-700">{s.count}×</span>
                <p className="flex-1 text-[12px] text-slate-700">{s.body}</p>
                <button onClick={() => addSug(s.body)} title="Add" className="shrink-0 rounded-md bg-emerald-600 px-2 py-0.5 text-xs font-bold text-white">＋</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
