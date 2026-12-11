// ── Task ke akhaz kiye hue haqaiq — Task Management ki apni file ka aaina ──────
//
// Ye `task-management/src/features/tasks/taskMeta.js` ki naql hai, lafz-ba-lafz.
// Naql is liye ke dono alag app hain aur ek doosre se import nahi kar sakte;
// aur lafz-ba-lafz is liye ke agar CRM apna hisaab lagata to ek hi task do
// jagah do rang dikhata — wahan "Critical", yahan "Normal". SLA ka faisla, waqt
// ki ginti, task ki qism aur kaun sa amal ja'iz hai: sab ka asal sarchashma
// wahi app hai (aur state machine ka asl server/src/lib/stateMachine.js).
//
// Is file ko badalna ho to pehle wahan dekho — ye us ke peeche chalti hai.

export function taskMeta(t) {
  try {
    return JSON.parse(t?.metadata || '{}') || {}
  } catch {
    return {}
  }
}

/** "Order Related" | "General" | "Admin" — nayi task par likha hota hai, purani par module se akhaz. */
export function taskCategory(t) {
  const m = taskMeta(t)
  if (m.category) return m.category
  return /order/i.test(t?.entityType || '') ? 'Order Related' : 'General'
}

export const CATEGORIES = ['Order Related', 'General', 'Admin']
export const CATEGORY_STYLE = {
  'Order Related': { bg: '#EAF2FF', fg: '#1A66E5' },
  General: { bg: '#F1EBFD', fg: '#6B47D6' },
  Admin: { bg: '#E6F6F4', fg: '#0F7B6C' },
}

const HOUR = 3_600_000

/** Kaam shuru hone se ab tak ka waqt; submit (ya mukammal) hote hi ruk jata hai. */
export function elapsedMs(t, now = Date.now()) {
  if (!t?.startedAt) return null
  const end =
    (['Submitted', 'Completed'].includes(t.status) && (t.submittedAt || t.completedAt)) ||
    (t.status === 'Cancelled' && t.updatedAt) ||
    now
  return Math.max(0, new Date(end) - new Date(t.startedAt))
}

/**
 * Task ka SLA darja.
 * Routine task apni saaf hadd le kar chalti hai (Task Settings se li gayi):
 *   < slaCriticalMinutes → Normal · ≥ slaCriticalMinutes → Critical · ≥ slaDelayedMinutes → Delayed
 * Baqi task apne normal waqt (estimatedMinutes) par parkhi jati hain:
 *   75% par Critical, us se barhte hi Delayed.
 * Dono surton me: due date nikal jaye to Delayed, aur 2 ghante me due ho to kam az kam Critical.
 * Mukammal task us lamhe par parkhi jati hai jab submit hui. Cancelled → null.
 */
export function slaStatus(t, now = Date.now()) {
  if (!t || t.status === 'Cancelled') return null
  const MIN = 60_000
  const hasRules = t.slaCriticalMinutes != null && t.slaDelayedMinutes != null
  const critAt = hasRules ? t.slaCriticalMinutes * MIN : t.estimatedMinutes ? 0.75 * t.estimatedMinutes * MIN : null
  const delayAt = hasRules ? t.slaDelayedMinutes * MIN : t.estimatedMinutes ? t.estimatedMinutes * MIN : null
  const el = elapsedMs(t, now)
  const due = t.dueAt ? new Date(t.dueAt).getTime() : null

  if (['Submitted', 'Completed'].includes(t.status)) {
    const doneAt = new Date(t.submittedAt || t.completedAt || now).getTime()
    if ((due && doneAt > due) || (delayAt && el != null && el >= delayAt)) return 'Delayed'
    return hasRules && el != null && el >= critAt ? 'Critical' : 'Normal'
  }
  if ((due && now > due) || (delayAt && el != null && el >= delayAt)) return 'Delayed'
  if ((critAt && el != null && el >= critAt) || (due && due - now <= 2 * HOUR)) return 'Critical'
  return 'Normal'
}

export const SLA_STYLE = {
  Normal: { bg: '#E7F6EC', fg: '#1E7B34', hint: 'On track' },
  Critical: { bg: '#FFF1E0', fg: '#C25E00', hint: 'At risk — past the critical threshold, or due within 2 hours' },
  Delayed: { bg: '#FDE7E9', fg: '#D13438', hint: 'Past the delayed threshold or the due date' },
}

export function fmtDuration(ms) {
  if (ms == null) return '—'
  const totalMin = Math.floor(ms / 60_000)
  if (totalMin < 1) return '<1m'
  const h = Math.floor(totalMin / 60)
  const m = totalMin % 60
  if (!h) return `${m}m`
  if (h >= 48) return `${Math.floor(h / 24)}d ${h % 24}h`
  return m ? `${h}h ${String(m).padStart(2, '0')}m` : `${h}h`
}

export function fmtMinutes(min) {
  if (!min) return '—'
  const h = Math.floor(min / 60)
  const m = min % 60
  if (!h) return `${m}m`
  return m ? `${h}h ${m}m` : `${h}h`
}

export function fmtDay(iso) {
  if (!iso) return '—'
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}
export function fmtOfDay(iso) {
  if (!iso) return ''
  return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}

// ── Alerts & SLA Monitor ─────────────────────────────────────────────────────
// Monitor task ki halat ko do alag nazaron se parhta hai: SLA ka darja (kitna
// bura) aur stage (kaam kis maqam par hai). Dono ek hi task ke baare me alag
// baatein hain — ek task "Started" ho kar bhi "Delayed" ho sakti hai, aur "Yet
// to Start" ho kar bhi, kyunki waqt dono surton me guzarta hai.

/** Kaam ka maqam: shuru hai, abhi shuru hi nahi hui, rok di gayi, ya ho chuki. */
export function alertStage(t) {
  if (['On Hold', 'Waiting'].includes(t?.status)) return 'Hold'
  if (['Submitted', 'Completed', 'Rejected', 'Cancelled'].includes(t?.status)) return 'Done'
  return t?.startedAt ? 'Started' : 'Yet to Start'
}

export const STAGE_STYLE = {
  Started: { bg: '#E7F6EC', fg: '#1E7B34', icon: '▶' },
  'Yet to Start': { bg: '#EEF2F7', fg: '#475569', icon: '◷' },
  Hold: { bg: '#FFF1E0', fg: '#C25E00', icon: '⏸' },
  Done: { bg: '#EAF2FF', fg: '#1A66E5', icon: '✓' },
}

/**
 * SLA ki hadd (ms) — thik wahi hadd jis par `slaStatus` "Delayed" kehta hai.
 * Dobara apni hadd banane ka matlab hota: table me "Breached" likha ho aur
 * ginti kehti ho ke abhi waqt baqi hai.
 */
export function slaTargetMs(t) {
  if (t?.slaDelayedMinutes != null) return t.slaDelayedMinutes * 60_000
  return t?.estimatedMinutes ? t.estimatedMinutes * 60_000 : null
}

/** Hadd se kitna upar nikal gaya. Hadd hi na bandhi ho to null, andar ho to 0. */
export function exceededMs(t, now = Date.now()) {
  const target = slaTargetMs(t)
  const el = elapsedMs(t, now)
  if (target == null || el == null) return null
  return Math.max(0, el - target)
}

/** HH:MM:SS — monitor ka har waqt ek hi shakl me parha jata hai. (Task app ka
 *  apna `fmtClock` MM:SS deta hai aur voice notes ke liye hai — alag cheez.) */
export function fmtSla(ms) {
  if (ms == null) return '—'
  const s = Math.max(0, Math.round(ms / 1000))
  const p = (n) => String(n).padStart(2, '0')
  return `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`
}

/**
 * Kisne aur kab tasleem kiya. Task ke apne `metadata` me rehta hai — wahi jagah
 * jahan "current status" aur "delay reason" rehte hain — is liye koi naya khana
 * banane ki zarurat nahi pari aur ye teenon app me khud-ba-khud pohanch gaya.
 */
export function ackOf(t) {
  const a = taskMeta(t).ack
  return a && a.at ? a : null
}

// ── State machine ka aaina (unwan + kaun kar sakta hai) ──────────────────────
const TRANSITIONS = [
  { event: 'accept', label: 'Accept task', from: ['Assigned'], who: 'assignee', onlyIf: (t) => t.requiresAcceptance },
  { event: 'start', label: 'Start task', from: ['Assigned', 'Accepted', 'Reopened'], who: 'assignee' },
  { event: 'resume', label: 'Resume', from: ['On Hold', 'Waiting'], who: 'assignee' },
  { event: 'pause', label: 'Put on hold', from: ['In Progress'], who: 'assignee' },
  { event: 'submit', label: 'Submit for review', from: ['In Progress'], who: 'assignee' },
  { event: 'approve', label: 'Approve', from: ['Submitted'], who: 'reviewer' },
  { event: 'reject', label: 'Reject', from: ['Submitted'], who: 'reviewer', danger: true },
  { event: 'reopen', label: 'Reopen', from: ['Rejected'], who: 'reviewer' },
  {
    event: 'cancel', label: 'Cancel task', who: 'reviewer', danger: true,
    from: ['Pending', 'Assigned', 'Accepted', 'In Progress', 'On Hold', 'Waiting', 'Rejected'],
  },
]

export function allowedEvents(t, user) {
  if (!t || !user) return []
  const isAdmin = user.role === 'ADMIN'
  const isAssignee = t.assignedUser?.id === user.id
  const isCreator = t.createdBy?.id === user.id
  return TRANSITIONS.filter((x) => {
    if (!x.from.includes(t.status)) return false
    if (x.onlyIf && !x.onlyIf(t)) return false
    if (x.who === 'assignee') return isAssignee || isAdmin
    return isCreator || isAdmin
  })
}

export const DELAY_REASONS = [
  'Waiting on customer',
  'Waiting on another department',
  'Missing information / files',
  'Rework requested',
  'Technical / system issue',
  'High workload',
  'Other',
]
