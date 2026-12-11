// Designer ka apna Task portal (owner 3 Dec 2026) — Design Studio ke Task Manager
// ka "designer" nazara, CRM me. Designer ko wo bara aam grid nahi dikhta (module,
// SLA, owner ki chhanniyan, Alerts) jo baqi sab ko milta hai: sirf us ki apni
// tasks, artwork ki tasveerein, kis ne di, kab tak, aur QA ka nateeja.
//
// Data wahi Task Management ka — scope 'mine', sirf insani tasks ('H'), bilkul
// jaise Design Studio karta hai. Task kholo to wahi TaskDetail dayein taraf
// (Start / Submit for review / comment / files), us me kuch naya nahi.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { taskApi, initials } from '../../lib/taskApi.js';
import TaskDetail, { ArtworkThumb, StatusBadge, PriorityFlag, isOverdue } from './TaskDetail.jsx';
import QaToggle, { qaState } from './QaToggle.jsx';

const STATUSES = ['All', 'Assigned', 'In Progress', 'Submitted', 'Rejected', 'Completed', 'Overdue'];
const HUMAN_ONLY = 'H';
const fmtDate = (v) => (v ? new Date(v).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) : '—');
const fmtTime = (v) => (v ? new Date(v).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }) : '');
const sameDay = (v) => v && new Date(v).toDateString() === new Date().toDateString();

export default function DesignerTasks({ user }) {
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [status, setStatus] = useState('All');
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [openTaskId, setOpenTaskId] = useState(null);
  const [notice, setNotice] = useState('');
  const say = (t) => { setNotice(t); window.setTimeout(() => setNotice(''), 6000); };

  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => window.clearTimeout(id);
  }, [q]);

  // Status ki chhanni yahan, lad chuki list par — taake ginti ke card hamesha
  // poori tasvir dikhayen, chahe neeche koi chhanni lagi ho.
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await taskApi.tasks({ scope: 'mine', actionType: HUMAN_ONLY, limit: 500, ...(debouncedQ ? { q: debouncedQ } : {}) });
      setTasks(r.tasks || []);
      setError(null);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [debouncedQ]);
  useEffect(() => { load(); }, [load]);

  const counts = useMemo(() => ({
    assigned: tasks.filter((t) => ['Assigned', 'Accepted', 'Reopened'].includes(t.status)).length,
    inProgress: tasks.filter((t) => t.status === 'In Progress').length,
    submitted: tasks.filter((t) => t.status === 'Submitted').length,
    rejected: tasks.filter((t) => t.status === 'Rejected').length,
    completedToday: tasks.filter((t) => t.status === 'Completed' && sameDay(t.completedAt)).length,
    overdue: tasks.filter(isOverdue).length,
  }), [tasks]);
  const CARDS = [
    ['assigned', 'To do', 'Assigned'], ['inProgress', 'In Progress', 'In Progress'], ['submitted', 'Waiting for QA', 'Submitted'],
    ['rejected', 'Sent back', 'Rejected'], ['completedToday', 'Approved today', 'Completed'], ['overdue', 'Overdue', 'Overdue'],
  ];

  const rows = useMemo(() => tasks.filter((t) => {
    if (status === 'All') return true;
    if (status === 'Overdue') return isOverdue(t);
    if (status === 'Assigned') return ['Assigned', 'Accepted', 'Reopened'].includes(t.status);
    return t.status === status;
  }), [tasks, status]);

  return (
    <div className="tm-page">
      <header className="tm-header">
        <div>
          <h1>My Design Tasks</h1>
          <p>The tasks assigned to you. Start one, work it in the studio, submit it for QA.</p>
        </div>
        <div className="tm-header-actions">
          <span className="tm-whoami">
            <span className="tm-avatar tm-avatar-sm" style={{ background: user.color }}>{initials(user.name)}</span>
            {user.name} <em>· Designer</em>
          </span>
          <button type="button" className="tm-btn" onClick={load} title="Reload from Task Management">↻ Refresh</button>
        </div>
      </header>

      {notice && <div className="tm-alert">{notice}</div>}

      <div className="tm-layout">
        <div className="tm-main">
          <div className="tm-stats">
            {CARDS.map(([k, label, st]) => {
              const active = status === st;
              const tone = k === 'overdue' || k === 'rejected' ? 'danger' : k === 'submitted' ? 'review' : k === 'completedToday' ? 'done' : 'info';
              return (
                <button key={k} type="button" className={`tm-stat tm-stat-${tone} ${active ? 'tm-stat-active' : ''}`}
                  onClick={() => setStatus(active ? 'All' : st)} title={active ? 'Clear this filter' : `Show only ${label}`}>
                  <span className="tm-stat-value">{counts[k]}</span>
                  <span className="tm-stat-label">{label}</span>
                </button>
              );
            })}
          </div>

          <section className="tm-card">
            <div className="tm-filters tm-des-filters">
              <input className="tm-input tm-search" placeholder="Search by title, task no, artwork or order…" value={q} onChange={(e) => setQ(e.target.value)} />
              <div className="tm-chips">
                {STATUSES.map((s) => (
                  <button key={s} type="button" className={status === s ? 'active' : ''} onClick={() => setStatus(s)}>{s}</button>
                ))}
              </div>
            </div>

            {error ? (
              <div className="tm-empty tm-empty-error">{error}</div>
            ) : loading && !tasks.length ? (
              <div className="tm-empty">Loading tasks…</div>
            ) : !rows.length ? (
              <div className="tm-empty">
                <p>{status === 'All' && !debouncedQ ? 'No tasks assigned to you' : 'No tasks match this filter'}</p>
                {status === 'All' && !debouncedQ && <span className="tm-muted">New work shows up here as soon as someone assigns it.</span>}
              </div>
            ) : (
              <div className="tm-table-wrap">
                <table className="tm-table">
                  <thead>
                    <tr>
                      <th>Task No</th>
                      <th>Task</th>
                      <th>Artwork</th>
                      <th>Related</th>
                      <th>Assigned By</th>
                      <th>Priority</th>
                      <th>Due</th>
                      <th>Status</th>
                      <th>QA</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((t) => {
                      const late = isOverdue(t);
                      return (
                        <tr key={t.id} onClick={() => setOpenTaskId(t.id)} className={t.id === openTaskId ? 'tm-row-selected' : ''}>
                          <td className="tm-td-no">{t.taskNo}</td>
                          <td>
                            <div className="tm-td-title">{t.title}</div>
                            <div className="tm-muted">{t.taskType || t.crmLead?.name || ''}</div>
                          </td>
                          <td>
                            {t.artworks?.length ? (
                              <span className="tm-thumb-strip">
                                {t.artworks.slice(0, 3).map((a) => <ArtworkThumb key={a.id} artwork={a} />)}
                                {t.artworks.length > 3 && <em>+{t.artworks.length - 3}</em>}
                              </span>
                            ) : <span className="tm-muted">—</span>}
                          </td>
                          <td>
                            {t.entityType ? <span className="tm-chip">{t.entityType}</span> : null}
                            <div className="tm-muted">{t.entityId || '—'}</div>
                          </td>
                          <td>
                            <span className="tm-person">
                              <span className="tm-avatar tm-avatar-xs" style={{ background: t.createdBy?.color || '#605E5C' }}>{initials(t.createdBy?.name || '?')}</span>
                              {t.createdBy?.name || '—'}
                            </span>
                          </td>
                          <td className="tm-nowrap"><PriorityFlag priority={t.priority} /></td>
                          <td className={`tm-nowrap ${late ? 'tm-due-late' : ''}`}>
                            <div>{fmtDate(t.dueAt)}</div>
                            <div className="tm-muted">{fmtTime(t.dueAt)}</div>
                          </td>
                          <td><StatusBadge status={late ? 'Overdue' : t.status} /></td>
                          <td className="tm-nowrap">
                            <QaToggle task={t} user={user} onDone={(ev) => { say(`${t.taskNo} ${ev === 'approve' ? 'approved' : 'rejected'}.`); load(); }} onError={say} />
                            {qaState(t) === 'rejected' && <div className="tm-muted tm-qa-hint">Open it to see what to fix</div>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>

        {openTaskId && (
          <aside className="tm-aside">
            <TaskDetail
              key={openTaskId}
              taskId={openTaskId}
              currentUser={user}
              docked
              onBack={() => setOpenTaskId(null)}
              canDelete={false}
              onChanged={load}
              onDeleted={() => { setOpenTaskId(null); load(); }}
            />
          </aside>
        )}
      </div>
    </div>
  );
}
