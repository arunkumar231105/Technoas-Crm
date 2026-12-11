// Task badlo (owner, 16 Nov 2026: "task modify karne ka option nahi hai").
// Wahi raasta jo Task Management app khud istemal karta hai — PATCH /tasks/:id —
// is liye jo yahan badla wo app aur PrintShop me foran wahi dikhta hai, aur
// Activity me likha jata hai ke kya badla. Kaun kaam karega aur task kis haalat me
// hai, wo yahan se nahi badalta: uske liye Assign aur status ke buttons hain.
// Qaida server ka: admin ya task banane wala, jab tak task khula hai.
import { useState } from 'react';
import { taskApi } from '../../lib/taskApi.js';
import { taskMeta } from '../../lib/taskMeta.js';

const toLocalInput = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function canEditTask(t, user) {
  return !!t && !!user && (user.role === 'ADMIN' || t.createdBy?.id === user.id) && !['Completed', 'Cancelled'].includes(t.status);
}

/** Admin: delete with an optional reason. Server par soft delete — har jagah se gayab, record mehfooz. */
export async function confirmDeleteTask(task) {
  const reason = window.prompt(
    `Delete ${task.taskNo} — ${task.title}?\n\nIt disappears from Task Management, the CRM and Printshop for everyone. The record is kept for the audit trail.\n\nReason (optional):`,
    ''
  );
  if (reason === null) return null;
  return taskApi.deleteTask(task.id, reason.trim() || 'Deleted from the CRM');
}

export default function TaskEditPanel({ task, onClose, onSaved }) {
  const meta = taskMeta(task);
  const [f, setF] = useState({
    title: task.title || '',
    description: task.description || '',
    entityId: task.entityId || '',
    customerName: meta.customerName || '',
    priority: task.priority || 'Medium',
    dueAt: toLocalInput(task.dueAt),
    estimatedMinutes: task.estimatedMinutes ? String(task.estimatedMinutes) : '',
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  const save = async (e) => {
    e.preventDefault();
    setErr(null);
    if (!f.title.trim()) return setErr('Title cannot be empty');
    if (!f.entityId.trim()) return setErr('Order / Ref cannot be empty');
    const mins = f.estimatedMinutes.trim() ? Number(f.estimatedMinutes) : null;
    if (mins !== null && (!Number.isInteger(mins) || mins <= 0)) return setErr('Target time must be whole minutes');
    // Sirf jo badla wahi bhejo — Activity me phir theek wahi likha jata hai.
    const body = {};
    if (f.title.trim() !== task.title) body.title = f.title.trim();
    if ((f.description.trim() || null) !== (task.description || null)) body.description = f.description.trim() || null;
    if (f.entityId.trim() !== task.entityId) body.entityId = f.entityId.trim();
    if ((f.customerName.trim() || null) !== (meta.customerName || null)) body.customerName = f.customerName.trim() || null;
    if (f.priority !== task.priority) body.priority = f.priority;
    const due = f.dueAt ? new Date(f.dueAt).toISOString() : null;
    if (due !== (task.dueAt ? new Date(task.dueAt).toISOString() : null)) body.dueAt = due;
    if (mins !== (task.estimatedMinutes ?? null)) body.estimatedMinutes = mins;
    if (!Object.keys(body).length) return onClose();
    setBusy(true);
    try {
      const r = await taskApi.updateTask(task.id, body);
      onSaved?.(r.task || task);
      onClose();
    } catch (ex) {
      setErr(ex.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tm-overlay" onClick={onClose}>
      <form className="tm-panel" style={{ width: 'min(560px, 100%)' }} onClick={(e) => e.stopPropagation()} onSubmit={save} role="dialog" aria-label="Edit task">
        <div className="tm-panel-head">
          <div style={{ minWidth: 0, flex: '1 1 auto' }}>
            <h2>Edit task</h2>
            <p>{task.taskNo} · changes go into the task's activity. Use Reassign to change who does it.</p>
          </div>
          <div className="tm-panel-actions">
            <button type="button" className="tm-btn" onClick={onClose}>Cancel</button>
            <button type="submit" className="tm-btn tm-btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
          </div>
        </div>
        {err && <div className="tm-alert tm-alert-error">{err}</div>}
        <div className="tm-panel-body" style={{ gridTemplateColumns: '1fr 1fr', alignContent: 'start', boxSizing: 'border-box' }}>
          <label className="tm-field" style={{ gridColumn: '1 / -1' }}>
            <span className="tm-field-label">Task</span>
            <input className="tm-input" autoFocus value={f.title} onChange={set('title')} maxLength={255} aria-label="Task title" />
          </label>
          <label className="tm-field" style={{ gridColumn: '1 / -1', marginTop: 0 }}>
            <span className="tm-field-label">What to do</span>
            <textarea className="tm-input tm-textarea" rows={5} value={f.description} onChange={set('description')} maxLength={4000} aria-label="Instructions" />
          </label>
          <label className="tm-field" style={{ marginTop: 0 }}>
            <span className="tm-field-label">Entity / Order</span>
            <input className="tm-input" value={f.entityId} onChange={set('entityId')} maxLength={120} aria-label="Order / Ref" />
          </label>
          <label className="tm-field" style={{ marginTop: 0 }}>
            <span className="tm-field-label">Customer Name</span>
            <input className="tm-input" value={f.customerName} onChange={set('customerName')} maxLength={160} aria-label="Customer name" />
          </label>
          <label className="tm-field" style={{ marginTop: 0 }}>
            <span className="tm-field-label">Priority</span>
            <select className="tm-input" value={f.priority} onChange={set('priority')} aria-label="Priority">
              {['Urgent', 'High', 'Medium', 'Low'].map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </label>
          <label className="tm-field" style={{ marginTop: 0 }}>
            <span className="tm-field-label">Normal Time (minutes)</span>
            <input className="tm-input" type="number" min="1" step="1" value={f.estimatedMinutes} onChange={set('estimatedMinutes')} aria-label="Target minutes" />
          </label>
          <label className="tm-field" style={{ gridColumn: '1 / -1', marginTop: 0 }}>
            <span className="tm-field-label">Due date</span>
            <input className="tm-input" type="datetime-local" value={f.dueAt} onChange={set('dueAt')} aria-label="Due date" />
          </label>
        </div>
      </form>
    </div>
  );
}
