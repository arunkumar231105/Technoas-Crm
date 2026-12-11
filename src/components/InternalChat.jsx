// Internal Chat ke upar ki patti (kis ko assign, kaun online, doosri chats ke paigham) aur
// har paigham ka "Seen". Owner, 22 Nov 2026.
import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { agoText, msgLine, openInternal, useInternal } from '../lib/internalChat.js'

const DOT = { online: 'bg-emerald-500', away: 'bg-amber-400', offline: 'bg-slate-300' }
const LABEL = { online: 'Online', away: 'Away' }
const ini = (s) => String(s || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase()
const statusText = (p) => LABEL[p.status] || (p.lastSeen ? `Last seen ${agoText(p.lastSeen)}` : 'Offline')

function Person({ p, me, full, onTag, picked, tagTitle, mark = '@' }) {
  const Tag = onTag ? 'button' : 'span'
  return (
    <Tag type={onTag ? 'button' : undefined} onClick={onTag ? () => onTag(p) : undefined}
      title={onTag ? `${tagTitle || `Mention ${p.name}`} (${statusText(p)})` : `${p.name} — ${statusText(p)}`}
      className={`${picked ? 'border-brand-500 bg-brand-50 ring-2 ring-brand-200 ' : 'border-slate-200 bg-white '}${onTag ? 'cursor-pointer hover:border-brand-400 hover:bg-brand-50 ' : ''}inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border py-0.5 pl-0.5 pr-2.5 text-[12px] ${p.status === 'offline' ? 'text-slate-500' : 'text-slate-800'}`}>
      <span className="relative grid h-6 w-6 shrink-0 place-items-center rounded-full bg-brand-100 text-[10px] font-bold text-brand-700">
        {ini(p.name)}
        <span className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white ${DOT[p.status] || DOT.offline}`} />
      </span>
      <span className="truncate font-semibold">{p.name}{p.id === me ? ' (you)' : ''}</span>
      {full && <span className={`shrink-0 text-[11px] ${p.status === 'online' ? 'text-emerald-700' : p.status === 'away' ? 'text-amber-700' : 'text-slate-400'}`}>{statusText(p)}</span>}
      {onTag && <span className="shrink-0 text-[11px] font-bold text-brand-600">{picked ? '✓' : mark}</span>}
    </Tag>
  )
}

// mode: 'group' (@ — sab dekhte hain) | 'dm' (sirf ek shakhs). Owner, 28 Nov 2026.
export function InternalChatHeader({ cid, assignedIds, canOpen, onTag, onResize, mode = 'group', onMode, dmTo, onPickDm }) {
  const { rows, people, me, loaded } = useInternal()
  const nav = useNavigate()
  const loc = useLocation()
  const byId = new Map(people.map((p) => [p.id, p]))
  const assigned = (assignedIds || []).map((id) => byId.get(String(id))).filter(Boolean)
  const here = people.filter((p) => p.status === 'online')
  const away = people.filter((p) => p.status === 'away')
  const others = rows.filter((r) => r.conversation_id !== cid)
  // Sirf unhein tag kar sakte hain jo ye chat khol sakte hain; apne aap ko nahi.
  const open = new Set(canOpen || [])
  const dm = mode === 'dm'
  const tagFor = (p) => (p.id === me || !open.has(p.id) ? undefined : dm ? onPickDm : onTag)
  const chip = (p, full) => <Person key={p.id} p={p} me={me} full={full} onTag={tagFor(p)} picked={dm && dmTo === p.id}
    mark={dm ? 'DM' : '@'} tagTitle={dm ? `Send a DM to ${p.name} — only they will see it` : `Mention ${p.name} — everyone on this chat still sees it`} />
  const dmPeople = people.filter((p) => p.id !== me && open.has(p.id))
  // Patti badi/chhoti hui to neeche ki guftagu ki jagah badalti hai — aakhri paigham samne rahe.
  useEffect(() => { onResize?.() }, [others.length, assigned.length, here.length + away.length, mode]) // eslint-disable-line react-hooks/exhaustive-deps
  const seg = (on) => `rounded-full px-3 py-1 text-[12px] font-bold ${on ? 'bg-brand-500 text-white shadow-sm' : 'text-slate-600 hover:bg-white'}`
  const label = 'w-[84px] shrink-0 text-[11px] font-semibold uppercase tracking-wide text-slate-500'
  return (
    <div id="internal-chat-header" className="shrink-0 space-y-1.5 border-b border-slate-200 bg-slate-50 px-4 py-2">
      {onMode && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-full bg-slate-200/70 p-0.5" role="tablist" aria-label="Who sees this message">
            <button type="button" role="tab" aria-selected={!dm} className={seg(!dm)} onClick={() => onMode('group')} title="Group — everyone on this chat sees it, like a WhatsApp group">@ Group</button>
            <button type="button" role="tab" aria-selected={dm} className={seg(dm)} onClick={() => onMode('dm')} title="Direct message — only the person you pick sees it">DM</button>
          </div>
          <span className="text-[11px] text-slate-500">{dm ? (dmTo ? <>Only <b>{(people.find((p) => p.id === dmTo) || {}).name || 'them'}</b> will see your message</> : 'Pick a person below') : 'Everyone on this chat sees it'}</span>
        </div>
      )}
      {dm && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className={label}>DM to</span>
          {!dmPeople.length && <span className="text-[12px] text-slate-500">{loaded ? 'Nobody else can open this chat' : '…'}</span>}
          {dmPeople.map((p) => chip(p, p.status !== 'online'))}
        </div>
      )}
      {!dm && <>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={label}>Assigned to</span>
        {!assigned.length && <span className="text-[12px] text-slate-500">{loaded && assignedIds ? 'Nobody yet' : '…'}</span>}
        {assigned.map((p) => chip(p, true))}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={label}>Online now</span>
        {!here.length && !away.length && <span className="text-[12px] text-slate-500">{loaded ? 'Nobody' : '…'}</span>}
        {here.map((p) => chip(p, false))}
        {away.map((p) => chip(p, true))}
      </div>
      </>}
      {others.length > 0 && (
        <div className="nice-scroll max-h-[132px] space-y-1 overflow-y-auto pt-0.5">
          {others.map((r) => {
            const m = r.messages[r.messages.length - 1]
            return (
              <button key={r.conversation_id} type="button" onClick={() => openInternal(r, nav, loc.pathname)}
                className="block w-full rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-left hover:bg-amber-100">
                <span className="flex items-center gap-2 text-[12px] text-amber-900">
                  <span className="grid h-5 min-w-[20px] shrink-0 place-items-center rounded-full bg-amber-500 px-1 text-[10px] font-bold text-white">{r.count}</span>
                  <span className="min-w-0 flex-1 truncate">You have a message from <b>{m.from}</b> about <b>{r.customer}</b></span>
                  <span className="shrink-0 text-[11px] font-semibold text-amber-700">Open →</span>
                </span>
                <span className="mt-0.5 block truncate pl-7 text-[12px] text-slate-700">{msgLine(m)}</span>
                {r.customer_text && <span className="block truncate pl-7 text-[11px] text-slate-500">{r.customer_dir === 'out' ? 'Our last reply' : 'Customer'}: “{r.customer_text}”</span>}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

// Apne paigham ke neeche: ✓ bheja · ✓✓ Seen by … (sirf woh log jinhon ne is paigham tak parha)
export function SeenMark({ m, reads, detail }) {
  const at = Date.parse(m.at)
  const who = (reads || []).filter((r) => String(r.userId) !== String(m.userId) && Date.parse(r.at) >= at)
  if (!who.length) return <span className="ml-1" title="Sent — not seen yet">✓{detail ? ' Sent' : ''}</span>
  return <span className="ml-1 font-semibold" title={`Seen by ${who.map((r) => r.name).join(', ')}`}>✓✓{detail ? ` Seen by ${who.map((r) => r.name).join(', ')}` : ''}</span>
}
