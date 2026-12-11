// ── Task Management, CRM ke andar ────────────────────────────────────────────
// Wahi screen jo Task Management app me hai: ginti ke card · filters · All Tasks
// ka table · dayein taraf lagi Task Detail panel.
//
// Na doosra database, na qawaid ka doosra set. Har task, har user aur har state
// transition Task Management ka hi rehta hai (pm2 `task-app`, port 4100); ye
// screen us shakhs ko usi ki shanakht se wahan daakhil karti hai aur jo wo app
// lauta de, wahi dikhati hai. Isi liye dono taraf ek hi cheez nazar aati hai —
// yahan status badlo to wahan badal jata hai, wahan task bane to yahan aa jati
// hai.
//
// Kis ko kya nazar aata hai, ye faisla us ke *task app* ke role ka hai, CRM ke
// role ka nahi: ADMIN ko har task, baqi sab ko sirf apni — bilkul jaise app par
// hota hai. API har call par ye shart dobara lagati hai.
//
// Chhanni ka bantwara wahi hai jo app me hai: status, search aur tareekh server
// par chhante hain; qism, module, owner aur SLA (jo gine jate hain, likhe nahi)
// yahan lad chuki rows par.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { taskApi, initials } from '../../lib/taskApi.js';
import { toTaskArtworks } from '../../lib/vaultArtwork.js';
import TaskCreatePanel from './TaskCreatePanel.jsx';
import TaskDetail from './TaskDetail.jsx';
import TaskEditPanel, { confirmDeleteTask } from './TaskEditPanel.jsx';
import TaskGrid from './TaskGrid.jsx';
import AlertsMonitor from './AlertsMonitor.jsx';
import DesignerTasks from './DesignerTasks.jsx';
import { taskCategory, slaStatus, CATEGORIES as TASK_CATEGORIES } from '../../lib/taskMeta.js';
import '../../styles/task-manager.css';

const STATUSES = ['All', 'Pending', 'Assigned', 'In Progress', 'Waiting / On Hold', 'Submitted', 'Completed', 'Rejected', 'Cancelled', 'Overdue'];
const CATEGORIES = ['All', ...TASK_CATEGORIES];
const SLAS = ['All', 'Normal', 'Critical', 'Delayed'];
const RANGES = [
  { key: 'all', label: 'All time' },
  { key: 'today', label: 'Today' },
  { key: 'week', label: 'This week' },
  { key: 'month', label: 'This month' },
  { key: '30d', label: 'Last 30 days' },
];
const PAGE_SIZE = 10;
const DEFAULTS = { category: 'All', module: 'All', status: 'All', sla: 'All', owner: 'All', range: 'all' };

// Ginti ke card — wahi chhe, usi tarteeb me. Har card apni chhanni lagata hai,
// jaise app me: Overdue par click karo to neeche sirf wahi tasks rahein.
const STAT_CARDS = [
  { key: 'assigned', label: 'Assigned', status: 'Assigned', tone: 'info' },
  { key: 'inProgress', label: 'In Progress', status: 'In Progress', tone: 'info' },
  { key: 'waiting', label: 'Waiting / On Hold', status: 'Waiting / On Hold', tone: 'warn' },
  { key: 'submitted', label: 'Submitted', status: 'Submitted', tone: 'review' },
  { key: 'completedToday', label: 'Completed Today', status: 'Completed', tone: 'done' },
  { key: 'overdue', label: 'Overdue', status: 'Overdue', tone: 'danger' },
];

function rangeStart(key) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  if (key === 'today') return d;
  if (key === 'week') { d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d; }   // Monday
  if (key === 'month') { d.setDate(1); return d; }
  if (key === '30d') { d.setDate(d.getDate() - 29); return d; }
  return null;
}

// Elapsed Time har row me chalta hai; 30 second par ek dafa safha naya kar dena
// kaafi hai (har second par karna sirf CPU jalata hai).
function useNow(everyMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}

// Safhe ke button: pehla aur aakhri hamesha, maujooda aur us ke paros wale, beech me "…".
function pageList(current, pages) {
  const want = new Set([1, pages, current - 1, current, current + 1].filter((p) => p >= 1 && p <= pages));
  const out = [];
  [...want].sort((a, b) => a - b).forEach((p, i, arr) => {
    if (i && p - arr[i - 1] > 1) out.push('gap-' + p);
    out.push(p);
  });
  return out;
}

function Pager({ current, pages, onPage }) {
  return (
    <nav className="tm-pager" aria-label="Pagination">
      <button type="button" onClick={() => onPage(current - 1)} disabled={current === 1} title="Previous page">‹</button>
      {pageList(current, pages).map((p) =>
        typeof p === 'string'
          ? <span key={p} className="tm-pager-gap">…</span>
          : (
            <button
              key={p}
              type="button"
              onClick={() => onPage(p)}
              aria-current={p === current ? 'page' : undefined}
              className={p === current ? 'active' : ''}
            >
              {p}
            </button>
          )
      )}
      <button type="button" onClick={() => onPage(current + 1)} disabled={current === pages} title="Next page">›</button>
    </nav>
  );
}

function Field({ label, children }) {
  return (
    <label className="tm-field">
      <span className="tm-field-label">{label}</span>
      {children}
    </label>
  );
}

// `pendingArtworks` — Vault se "Send to Task Management" par bheji gayi files.
// Aate hi New Task ka khana khulta hai, files pehle se lagi hui.
function TaskManager({ pendingArtworks, onPendingArtworksHandled }) {
  const [user, setUser] = useState(null);
  const [tmWeb, setTmWeb] = useState('');
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState(null);

  const [tasks, setTasks] = useState([]);
  const [stats, setStats] = useState(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState(null);

  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [f, setF] = useState(DEFAULTS);
  const [page, setPage] = useState(1);
  const set = (k) => (v) => { setF((x) => ({ ...x, [k]: v })); setPage(1); };

  // Do nazarein. "Tasks" = poori fehrist (jo karna hai). "Alerts" = wahi tasks
  // waqt ke aaine me (kis par waqt guzar raha hai, aur kis ne dekha hai). Ek hi
  // data, do sawal — is liye ek hi screen ke andar, alag page par nahi.
  const [view, setView] = useState('tasks');
  const [openTaskId, setOpenTaskId] = useState(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [draftArtworks, setDraftArtworks] = useState([]);
  const [notice, setNotice] = useState('');
  const now = useNow();

  // Vault ki chuni hui files: har ek ki chhoti tasveer laao, phir New Task ka
  // khana un ke saath khol do. Tasveer na bane to bhi file lag jaati hai —
  // naam aur asset id usay utha lete hain.
  useEffect(() => {
    if (!pendingArtworks?.length || !user) return undefined;
    let alive = true;
    setNotice(`Preparing ${pendingArtworks.length} file${pendingArtworks.length > 1 ? 's' : ''} from the Vault…`);
    toTaskArtworks(pendingArtworks)
      .then((payloads) => {
        if (!alive) return;
        setDraftArtworks(payloads);
        setCreateOpen(true);
        setOpenTaskId(null);
        setNotice('');
      })
      .catch((e) => { if (alive) setNotice(e.message || 'Artwork could not be prepared'); })
      .finally(() => { if (alive) onPendingArtworksHandled?.(); });
    return () => { alive = false; };
  }, [pendingArtworks, user, onPendingArtworksHandled]);

  useEffect(() => {
    let alive = true;
    taskApi.whoami()
      .then(({ user: u, web }) => { if (!alive) return; setUser(u); setTmWeb(web || ''); })
      .catch((e) => alive && setBootError(e.message))
      .finally(() => alive && setBooting(false));
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => { setDebouncedQ(q.trim()); setPage(1); }, 300);
    return () => window.clearTimeout(id);
  }, [q]);

  const isAdmin = user?.role === 'ADMIN';
  // ✎ / 🗑 har row par (owner, 16 Nov 2026).
  const [editingTask, setEditingTask] = useState(null);
  const [detailKey, setDetailKey] = useState(0);
  const deleteRow = async (t) => {
    try {
      const r = await confirmDeleteTask(t);
      if (!r) return;
      if (openTaskId === t.id) setOpenTaskId(null);
      say(`${r.taskNo || t.taskNo} deleted.`);
      loadList();
    } catch (e) { say(e.message || 'Could not delete the task'); }
  };
  const canCreate = user?.role === 'SALES' || isAdmin;
  const from = rangeStart(f.range);

  const loadList = useCallback(async () => {
    if (!user) return;
    setListLoading(true);
    try {
      const params = {
        limit: 500,
        ...(f.status !== 'All' ? { status: f.status } : {}),
        ...(debouncedQ ? { q: debouncedQ } : {}),
        ...(from ? { from: from.toISOString() } : {}),
      };
      // 1 Dec 2026: agent ne jo task designer ko diya (Artwork Tasks), wo bhi uski list me —
      // 'mine' sirf apne upar wale deta hai, 'delegated' apne banaye hue doosron ke liye.
      const [list, statPayload, delegated] = await Promise.all([
        taskApi.tasks({ scope: isAdmin ? 'all' : 'mine', ...params }),
        taskApi.stats().catch(() => null),
        isAdmin ? Promise.resolve(null) : taskApi.tasks({ scope: 'delegated', ...params }).catch(() => null),
      ]);
      const seen = new Set();
      setTasks([...(list.tasks || []), ...(delegated?.tasks || [])].filter((t) => (seen.has(t.id) ? false : seen.add(t.id))));
      if (statPayload) setStats(statPayload.stats);
      setListError(null);
    } catch (e) {
      setListError(e.message);
    } finally {
      setListLoading(false);
    }
    // `from` har render par naya object banta hai, is liye deps me f.range hai.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, isAdmin, f.status, f.range, debouncedQ]);

  useEffect(() => { loadList(); }, [loadList]);

  // Dropdown ki fehristein lad chuki rows se banti hain — sirf wahi qeematein
  // dikhti hain jo waqai maujood hain, khali chhanni nahi milti.
  const modules = useMemo(
    () => [...new Set(tasks.map((t) => t.department?.name).filter(Boolean))].sort(),
    [tasks],
  );
  const owners = useMemo(() => {
    const m = new Map();
    tasks.forEach((t) => t.assignedUser && m.set(t.assignedUser.id, t.assignedUser.name));
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [tasks]);

  const baseRows = useMemo(() => tasks.filter((t) => (
    (f.category === 'All' || taskCategory(t) === f.category)
    && (f.module === 'All' || t.department?.name === f.module)
    && (f.owner === 'All' || (f.owner === 'none' ? !t.assignedUser : t.assignedUser?.id === f.owner))
  )), [tasks, f.category, f.module, f.owner]);

  const rows = useMemo(
    () => (f.sla === 'All' ? baseRows : baseRows.filter((t) => slaStatus(t, now) === f.sla)),
    [baseRows, f.sla, now],
  );

  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const pageRows = rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  const filtersActive = Boolean(q) || Object.keys(DEFAULTS).some((k) => f[k] !== DEFAULTS[k]);
  const clearFilters = () => { setF(DEFAULTS); setQ(''); setPage(1); };

  const say = (t) => { setNotice(t); window.setTimeout(() => setNotice(''), 6000); };

  if (booting) return <div className="tm-page"><div className="tm-empty">Signing in to Task Management…</div></div>;

  if (bootError) {
    return (
      <div className="tm-page">
        <header className="tm-header">
          <div>
            <h1>Task Management</h1>
            <p>Manage, monitor and complete all tasks in one place</p>
          </div>
        </header>
        <div className="tm-card tm-blocked">
          <h2>Task Management could not sign you in</h2>
          <p>{bootError}</p>
          <p className="tm-muted">
            Accounts are not created automatically — an administrator adds you under <strong>Users</strong> in
            Task Management (or through Task Management Access in the suite portal), then this page works
            with no further setup.
          </p>
        </div>
      </div>
    );
  }

  // Owner 3 Dec 2026: designer ko aam grid nahi, Design Studio wala apna portal.
  if (user?.role === 'DESIGNER') return <DesignerTasks user={user} />;

  return (
    <div className="tm-page">
      <header className="tm-header">
        <div>
          <h1>Task Management</h1>
          <p>Manage, monitor and complete all tasks in one place</p>
        </div>
        <div className="tm-header-actions">
          <span className="tm-whoami">
            <span className="tm-avatar tm-avatar-sm" style={{ background: user.color }}>{initials(user.name)}</span>
            {user.name} <em>· {user.title || user.role}</em>
          </span>
          <button type="button" className="tm-btn" onClick={loadList} title="Reload from Task Management">↻ Refresh</button>
          {isAdmin && tmWeb && (
            // Settings Task Management ki apni cheez hai (task types, SLA ki hadd,
            // users). Yahan us ki naql rakhne ka matlab do jagah do sach — is liye
            // button wahin kholta hai.
            <a className="tm-btn" href={tmWeb} target="_blank" rel="noreferrer" title="Opens Task Management">⚙ Settings</a>
          )}
          {canCreate && (
            <button type="button" className="tm-btn tm-btn-primary" onClick={() => setCreateOpen(true)}>+ New Task</button>
          )}
        </div>
      </header>

      {notice && <div className="tm-alert">{notice}</div>}

      <div className="tma-tabs tma-tabs-top">
        {[['tasks', 'Tasks'], ['alerts', 'Alerts & SLA Monitor']].map(([k, label]) => (
          <button key={k} type="button" onClick={() => setView(k)}
            className={'tma-tab' + (view === k ? ' is-on' : '')}>{label}</button>
        ))}
      </div>

      <div className="tm-layout">
        <div className="tm-main">
          {view === 'alerts' ? (
            // Task detail wahi dayein wali panel me khulti hai jo fehrist ke
            // liye khulti hai — monitor se khuli task bhi usi jagah, taake
            // dekhne aur karne ke beech screen na badle.
            <AlertsMonitor user={user} onOpenTask={setOpenTaskId} />
          ) : (<>
          <div className="tm-stats">
            {STAT_CARDS.map((c) => {
              const value = stats?.[c.key] ?? 0;
              const active = f.status === c.status;
              return (
                <button
                  key={c.key}
                  type="button"
                  className={`tm-stat tm-stat-${c.tone} ${active ? 'tm-stat-active' : ''}`}
                  onClick={() => set('status')(active ? 'All' : c.status)}
                  title={active ? 'Clear this filter' : `Show only ${c.label}`}
                >
                  <span className="tm-stat-value">{value}</span>
                  <span className="tm-stat-label">{c.label}</span>
                </button>
              );
            })}
          </div>

          <section className="tm-card tm-filters">
            <div className="tm-filter-grid">
              <Field label="Search tasks">
                <input
                  className="tm-input"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search by task no, title, customer…"
                />
              </Field>
              <Field label="Task Type">
                <select className="tm-input" value={f.category} onChange={(e) => set('category')(e.target.value)}>
                  {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
                </select>
              </Field>
              <Field label="Module">
                <select className="tm-input" value={f.module} onChange={(e) => set('module')(e.target.value)}>
                  <option value="All">All modules</option>
                  {modules.map((m) => <option key={m}>{m}</option>)}
                </select>
              </Field>
              <Field label="Task Status">
                <select className="tm-input" value={f.status} onChange={(e) => set('status')(e.target.value)}>
                  {STATUSES.map((s) => <option key={s}>{s}</option>)}
                </select>
              </Field>
              <Field label="SLA Status">
                <select className="tm-input" value={f.sla} onChange={(e) => set('sla')(e.target.value)}>
                  {SLAS.map((s) => <option key={s}>{s}</option>)}
                </select>
              </Field>
              {isAdmin ? (
                <Field label="Owner">
                  <select className="tm-input" value={f.owner} onChange={(e) => set('owner')(e.target.value)}>
                    <option value="All">All owners</option>
                    {owners.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                    <option value="none">Unassigned</option>
                  </select>
                </Field>
              ) : <span className="tm-field-spacer" />}
              <Field label="Date range">
                <select className="tm-input" value={f.range} onChange={(e) => set('range')(e.target.value)}>
                  {RANGES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
                </select>
              </Field>
              <div className="tm-field tm-field-end">
                <button type="button" className="tm-btn tm-btn-open tm-btn-wide" onClick={clearFilters} disabled={!filtersActive}>
                  ↺ Clear filters
                </button>
              </div>
            </div>
          </section>

          <section className="tm-card">
            <div className="tm-card-head">
              <h2>{isAdmin ? 'All Tasks' : 'My Tasks'}</h2>
              {listLoading && tasks.length > 0 && <span className="tm-muted">Refreshing…</span>}
            </div>

            {listError ? (
              <div className="tm-empty tm-empty-error">{listError}</div>
            ) : listLoading && tasks.length === 0 ? (
              <div className="tm-empty">Loading…</div>
            ) : rows.length === 0 ? (
              <div className="tm-empty">
                {filtersActive ? 'No tasks match these filters.' : isAdmin ? 'No tasks yet.' : 'No tasks assigned to you.'}
              </div>
            ) : (
              <>
                <TaskGrid tasks={pageRows} now={now} selectedId={openTaskId} onOpen={setOpenTaskId} currentUser={user} onEdit={setEditingTask} onDelete={deleteRow}
                  onQa={(t, ev) => { say(`${t.taskNo} ${ev === 'approve' ? 'approved' : 'rejected'}.`); loadList(); setDetailKey((k) => k + 1); }} onQaError={say} />
                <div className="tm-table-foot">
                  <span>
                    Showing {(current - 1) * PAGE_SIZE + 1} to {Math.min(current * PAGE_SIZE, rows.length)} of {rows.length} tasks
                    {tasks.length >= 500 && <span className="tm-dash"> (first 500 — narrow the filters to see more)</span>}
                  </span>
                  {pages > 1 && <Pager current={current} pages={pages} onPage={setPage} />}
                </div>
              </>
            )}
          </section>
          </>)}
        </div>

        {openTaskId && (
          <aside className="tm-aside">
            <TaskDetail
              key={`${openTaskId}-${detailKey}`}
              taskId={openTaskId}
              currentUser={user}
              docked
              onBack={() => setOpenTaskId(null)}
              canDelete={isAdmin}
              onChanged={loadList}
              onDeleted={(taskNo) => { setOpenTaskId(null); say(`${taskNo} deleted.`); loadList(); }}
              onEdit={setEditingTask}
            />
          </aside>
        )}
      </div>

      {editingTask && (
        <TaskEditPanel
          task={editingTask}
          onClose={() => setEditingTask(null)}
          onSaved={(t) => { say(`${t?.taskNo || editingTask.taskNo} saved.`); loadList(); setDetailKey((k) => k + 1); }}
        />
      )}

      <TaskCreatePanel
        open={createOpen}
        onClose={() => { setCreateOpen(false); setDraftArtworks([]); }}
        artworks={draftArtworks}
        onRemoveArtwork={(assetId) => setDraftArtworks((list) => list.filter((a) => a.assetId !== assetId))}
        onCreated={(task) => {
          const n = draftArtworks.length;
          say(`${task.taskNo} created and assigned to ${task.assignedUser?.name || 'the assignee'}.`
            + (n ? ` ${n} artwork${n > 1 ? 's' : ''} attached from the Vault.` : ''));
          setDraftArtworks([]);
          loadList();
        }}
      />
    </div>
  );
}

export default TaskManager;
