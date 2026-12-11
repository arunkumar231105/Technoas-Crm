import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { signOut, currentUser } from '../lib/auth.js'
import { getTheme, setTheme, resolvedTheme } from '../lib/theme.js'
import { useUiV2, setUiV2 } from '../lib/uiPref.js'
import { getSkin, setSkin } from '../lib/skin.js'

// Light / Dark / System — teen haalatein. "System" isliye ki laptop shaam ko
// khud dark hota hai; tab CRM bhi bina kuch kiye badal jaye.
function ThemeSwitch() {
  const [pref, setPref] = useState(getTheme())
  useEffect(() => {
    const sync = () => setPref(getTheme())
    window.addEventListener('tc:theme', sync)
    return () => window.removeEventListener('tc:theme', sync)
  }, [])
  const pick = (v) => { setTheme(v); setPref(v) }
  const now = resolvedTheme(pref)
  const OPTS = [
    ['light', 'Light', 'M12 3v1m0 16v1m9-9h-1M4 12H3m15.36-6.36l-.7.7M6.34 17.66l-.7.7m12.72 0l-.7-.7M6.34 6.34l-.7-.7M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0z'],
    ['dark', 'Dark', 'M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z'],
    ['system', 'System', 'M4 5h16v10H4zM8 19h8M12 15v4'],
  ]
  // Phone par teen button ~100px lete the — har page ke header me title aur search ki jagah
  // kha jaate, title kat jata. Wahan ek hi button: tap par Light → Dark → System.
  const cur = OPTS.find(([v]) => v === pref) || OPTS[2]
  const next = OPTS[(OPTS.indexOf(cur) + 1) % OPTS.length]
  return (<>
    <button onClick={() => pick(next[0])} title={`Theme: ${cur[1]} — tap for ${next[1]}`} aria-label={`Theme: ${cur[1]}`}
      className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-600 sm:hidden">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={cur[2]} /></svg>
    </button>
    <div className="flex items-center rounded-lg bg-slate-100 p-0.5 max-sm:hidden" role="group" aria-label="Theme">
      {OPTS.map(([v, label, d]) => (
        <button key={v} onClick={() => pick(v)} title={v === 'system' ? `System (now ${now})` : label}
          aria-pressed={pref === v}
          className={`grid h-7 w-7 place-items-center rounded-md transition ${
            pref === v ? 'bg-white text-slate-800 shadow-sm' : 'text-slate-400 hover:text-slate-600'}`}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
        </button>
      ))}
    </div>
  </>)
}

// CRM ka rang: default indigo ya Techno Cas ka laal. Dark/light se alag cheez hai —
// dono saath chalte hain (laal + dark bhi).
function SkinSwitch() {
  const [skin, setLocal] = useState(getSkin())
  useEffect(() => {
    const sync = () => setLocal(getSkin())
    window.addEventListener('tc:skin', sync)
    return () => window.removeEventListener('tc:skin', sync)
  }, [])
  const brand = skin === 'brand'
  const flip = () => { const next = brand ? 'default' : 'brand'; setSkin(next); setLocal(next) }
  return (
    <button onClick={flip} aria-pressed={brand}
      title={brand ? 'Techno Cas red chalu hai — default rang par wapas' : 'Techno Cas red chalu karein'}
      aria-label={brand ? 'Switch to the default colour' : 'Switch to Techno Cas red'}
      className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-slate-200 transition hover:bg-slate-50">
      <span className="grid h-4 w-4 place-items-center rounded-full ring-1 ring-black/10"
        style={{ background: brand ? 'linear-gradient(135deg,#e4122b 50%,#ffffff 50%)' : 'linear-gradient(135deg,#4338ca 50%,#ffffff 50%)' }} />
    </button>
  )
}

// "Naya look" ka switch. Usability ki tabdeeliyan (rang, buttons, groups, jagah) sab
// isi ke peeche hain — band karte hi bilkul purana CRM wapas, bina kisi deploy ke.
// Har browser apni pasand yaad rakhta hai, isliye ek banda badle to doosre par asar nahi.
function LookSwitch() {
  const v2 = useUiV2()
  return (
    <button
      onClick={() => setUiV2(!v2)}
      aria-pressed={v2}
      title={v2 ? 'Naya look chalu hai — band karne par purana CRM wapas' : 'Purana look chalu hai — naya look chalu karein'}
      aria-label={v2 ? 'Naya look band karein' : 'Naya look chalu karein'}
      className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg border transition ${
        v2 ? 'border-brand-200 bg-brand-50 text-brand-600' : 'border-slate-200 text-slate-400 hover:text-slate-600'}`}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3l1.9 4.6L18.5 9l-4.6 1.9L12 15.5 10.1 10.9 5.5 9l4.6-1.4z" /><path d="M18 15l.9 2.1L21 18l-2.1.9L18 21l-.9-2.1L15 18l2.1-.9z" />
      </svg>
    </button>
  )
}

export const ROLE_LABEL = { admin: 'Admin', manager: 'Account Manager', agent: 'Agent' }
export const initialsOf = (name) => (name || 'U').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()

export default function TopBarUser() {
  const navigate = useNavigate()
  const [user, setUser] = useState(currentUser() || {})
  useEffect(() => {
    const refresh = () => setUser(currentUser() || {})
    window.addEventListener('tc:user', refresh)   // fired after a profile save
    window.addEventListener('focus', refresh)
    return () => { window.removeEventListener('tc:user', refresh); window.removeEventListener('focus', refresh) }
  }, [])

  const name = user.name || 'User'
  const role = ROLE_LABEL[user.role] || user.role || ''

  return (
    <div className="flex shrink-0 items-center gap-2 border-slate-200 pl-0 sm:gap-3 sm:border-l sm:pl-4">
      <LookSwitch />
      <SkinSwitch />
      <ThemeSwitch />
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand-600 text-xs font-bold text-white">{initialsOf(name)}</span>
      {/* name + role take too much room on a phone — avatar is enough there */}
      <div className="hidden text-xs leading-tight sm:block">
        <div className="font-semibold">{name}</div>
        <div className="text-slate-500">{role}</div>
      </div>
      <button
        onClick={() => { signOut(); navigate('/', { replace: true }) }}
        className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-slate-500 hover:bg-rose-50 hover:text-rose-600 sm:ml-2"
        aria-label="Log out" title="Log out"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>
        </svg>
      </button>
    </div>
  )
}
