// QA toggle (owner 3 Dec 2026): har task row me "QA" — ✓ Approve / ✕ Reject.
//
// Koi naya qaida nahi: ye Task Management ke apne do qadam hain, `approve` aur
// `reject`, jo sirf "Submitted" task par chalte hain aur sirf reviewer (task
// banane wala) ya ADMIN chala sakta hai — API har call par ye shart dobara
// lagati hai. Designer ko yahan apni task ka QA nateeja nazar aata hai; button
// us ke liye band rehte hain (apna kaam khud pass nahi kar sakta).
//
// Nateeja status se hi parha jata hai: Completed = approved (wahan pahunchne ka
// raasta sirf approve hai), Rejected = rejected. Reject par wajah likhwate hain,
// taake designer ko pata ho kya theek karna hai — wo task ki Activity me jati hai.
import { useState } from 'react';
import { taskApi } from '../../lib/taskApi.js';

export function qaState(t) {
  if (t?.status === 'Completed' && t?.submittedAt) return 'approved';
  if (t?.status === 'Completed') return 'done';
  if (t?.status === 'Rejected') return 'rejected';
  if (t?.status === 'Submitted') return 'waiting';
  return 'none';
}

export function canReview(t, user) {
  if (!t || !user) return false;
  return user.role === 'ADMIN' || (t.createdBy?.id ?? t.createdById) === user.id;
}

export default function QaToggle({ task, user, onDone, onError }) {
  const [busy, setBusy] = useState('');
  const state = qaState(task);
  const live = state === 'waiting' && canReview(task, user);

  const run = async (event, e) => {
    e.stopPropagation();
    if (!live || busy) return;
    let notes;
    if (event === 'reject') {
      notes = window.prompt(`Reject ${task.taskNo}?\n\nWrite what the designer needs to fix:`, '');
      if (notes === null) return;
      notes = notes.trim();
      if (!notes) { onError?.('Write a reason so the designer knows what to fix.'); return; }
    } else if (!window.confirm(`Approve ${task.taskNo}? It will be marked Completed.`)) return;
    setBusy(event);
    try {
      await taskApi.transition(task.id, { event, ...(notes ? { notes: `QA rejected: ${notes}` } : { notes: 'QA approved' }) });
      onDone?.(event);
    } catch (err) {
      onError?.(err.message || `Could not ${event} the task`);
    } finally {
      setBusy('');
    }
  };

  const title = state === 'none'
    ? 'QA opens when the designer submits the task'
    : state === 'waiting' && !live
      ? 'Waiting for QA by the person who assigned it'
      : state === 'done' ? 'Completed without a QA step' : undefined;

  const on = (k) => (state === 'approved' && k === 'approve') || (state === 'rejected' && k === 'reject');
  return (
    <div className={`tm-qa tm-qa-${state}${live ? ' is-live' : ''}`} role="group" aria-label={`QA for ${task.taskNo}`} title={title}
      onClick={(e) => e.stopPropagation()}>
      <button type="button" className={`tm-qa-btn tm-qa-ok${on('approve') ? ' is-on' : ''}`} disabled={!live || !!busy}
        aria-pressed={on('approve')} onClick={(e) => run('approve', e)}>
        {busy === 'approve' ? '…' : '✓'} Approve
      </button>
      <button type="button" className={`tm-qa-btn tm-qa-no${on('reject') ? ' is-on' : ''}`} disabled={!live || !!busy}
        aria-pressed={on('reject')} onClick={(e) => run('reject', e)}>
        {busy === 'reject' ? '…' : '✕'} Reject
      </button>
      {state === 'waiting' && <span className="tm-qa-note">{live ? 'Needs QA' : 'Waiting for QA'}</span>}
    </div>
  );
}
