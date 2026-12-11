// ── Alerts & SLA Monitor ─────────────────────────────────────────────────────
// Task Management ka doosra chehra: All Tasks poori fehrist dikhata hai, ye
// screen sirf ye poochti hai ke "kis par waqt guzar raha hai, aur kis ne us ko
// dekha hai".
//
// Data wahi ek hai — Task Management ka. Yahan koi alag "alert" ki qatar nahi
// banti: har task khud apna alert hai, aur uska darja uske apne SLA se nikalta
// hai (`slaStatus`, lafz-ba-lafz app ki file se). Isi liye jo yahan Delayed
// hai, wo app me bhi Delayed hai aur PrintShop me bhi.
//
// "Acknowledged" task ke apne metadata me likha jata hai, naye khane me nahi —
// is liye ye teenon app me ek saath nazar aata hai bina kisi migration ke.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { taskApi, initials } from '../../lib/taskApi.js';
import {
  slaStatus, SLA_STYLE, elapsedMs, alertStage, STAGE_STYLE,
  slaTargetMs, exceededMs, fmtSla, ackOf, taskMeta,
} from '../../lib/taskMeta.js';

// Waqt ki khirkiyan. Alert us lamhe se nahi ginta jab task bani, balke us se
// jab kaam shuru hua — shuru hi na hui ho to banne ka waqt hi uska waqt hai.
const WINDOWS = [
  { key: 'hour', label: 'Last Hour' },
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'week', label: 'This Week' },
  { key: 'all', label: 'All time' },
];

const SLA_STATES = ['Normal', 'Critical', 'Delayed'];
const PRIORITIES = ['Urgent', 'High', 'Medium', 'Low'];
const PRIORITY_STYLE = {
  Urgent: { bg: '#FDE7E9', fg: '#B42318' },
  High: { bg: '#FFE9E6', fg: '#C4320A' },
  Medium: { bg: '#FFF4E0', fg: '#B54708' },
  Low: { bg: '#E7F6EC', fg: '#1E7B34' },
};

function windowRange(key) {
  const now = new Date();
  const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
  if (key === 'hour') return [new Date(now.getTime() - 3_600_000), null];
  if (key === 'today') return [midnight, null];
  if (key === 'yesterday') {
    const start = new Date(midnight); start.setDate(start.getDate() - 1);
    return [start, midnight];
  }
  if (key === 'week') {
    const start = new Date(midnight); start.setDate(start.getDate() - ((start.getDay() + 6) % 7)); // Monday
    return [start, null];
  }
  return [null, null];
}

/** Task is khirki me aati hai ya nahi — shuru hone ka waqt, warna banne ka. */
function inWindow(t, [from, to]) {
  if (!from && !to) return true;
  const at = new Date(t.startedAt || t.createdAt).getTime();
  if (from && at < from.getTime()) return false;
  if (to && at >= to.getTime()) return false;
  return true;
}

const csvCell = (v) => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export default function AlertsMonitor({ user, onOpenTask }) {
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  const [win, setWin] = useState('today');
  const [scope, setScope] = useState('mine');        // all | team | mine
  const [module, setModule] = useState('All');
  const [priority, setPriority] = useState('All');
  const [sla, setSla] = useState('All');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('latest');
  const [busyId, setBusyId] = useState(null);
  const [notice, setNotice] = useState('');

  const isAdmin = user?.role === 'ADMIN';

  // Har 15 second par ginti aage barhti hai. Monitor ki poori baat yahi hai ke
  // "Elapsed" jeeta jagta rahe — rukka hua counter jhoot bolta hai.
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await taskApi.tasks({ scope: isAdmin ? 'all' : 'mine', limit: 500 });
      setTasks(list.tasks || []);
      setError(null);
    } catch (e) { setError(e.message); } finally { setLoading(false); }
  }, [isAdmin]);
  useEffect(() => { load(); }, [load]);

  const say = (t) => { setNotice(t); window.setTimeout(() => setNotice(''), 5000); };

  // Tasleem karna ek palat jaane wala amal hai: ghalti se daba diya to wapas
  // bhi liya ja sakta hai. Dono surton me Task Management ki Activity me darj.
  const toggleAck = async (t) => {
    const on = !ackOf(t);
    setBusyId(t.id);
    try {
      const { task } = await taskApi.acknowledge(t.id, on);
      setTasks((x) => x.map((z) => (z.id === t.id ? task : z)));
      say(on ? `Acknowledged ${task.taskNo}` : `Acknowledgement withdrawn on ${task.taskNo}`);
    } catch (e) { say(e.message || 'Could not save that'); } finally { setBusyId(null); }
  };

  const range = useMemo(() => windowRange(win), [win]);

  // Teen daire. "Team" = wo sab jo mere zimme nahi — kisi aur ke paas hain ya
  // abhi kisi ke paas nahi. Admin ke alawa kisi ko API bhi sirf apni tasks deti
  // hai, is liye un ke liye teenon ginti ek hi hogi; ye jhooth nahi, unki duniya
  // hi itni hai.
  const windowed = useMemo(() => tasks.filter((t) => inWindow(t, range)), [tasks, range]);
  const mine = useMemo(() => windowed.filter((t) => t.assignedUser?.id === user?.id), [windowed, user]);
  const team = useMemo(() => windowed.filter((t) => t.assignedUser?.id !== user?.id), [windowed, user]);
  const scoped = scope === 'mine' ? mine : scope === 'team' ? team : windowed;

  const modules = useMemo(
    () => [...new Set(tasks.map((t) => t.department?.name).filter(Boolean))].sort(),
    [tasks],
  );

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const out = scoped.filter((t) => (
      (module === 'All' || t.department?.name === module)
      && (priority === 'All' || t.priority === priority)
      && (sla === 'All' || slaStatus(t, now) === sla)
      && (!needle || `${t.title} ${t.taskNo} ${t.entityId || ''} ${taskMeta(t).customerName || ''}`.toLowerCase().includes(needle))
    ));
    const by = {
      // "Worst first" ka matlab sirf SLA nahi — barabar ke darje me wo pehle
      // jo hadd se sab se zyada aage nikal chuki hai.
      worst: (a, b) => (SLA_STATES.indexOf(slaStatus(b, now)) - SLA_STATES.indexOf(slaStatus(a, now)))
        || ((exceededMs(b, now) || 0) - (exceededMs(a, now) || 0)),
      latest: (a, b) => new Date(b.startedAt || b.createdAt) - new Date(a.startedAt || a.createdAt),
      oldest: (a, b) => new Date(a.startedAt || a.createdAt) - new Date(b.startedAt || b.createdAt),
      elapsed: (a, b) => (elapsedMs(b, now) || 0) - (elapsedMs(a, now) || 0),
    };
    return out.sort(by[sort] || by.latest);
  }, [scoped, module, priority, sla, q, sort, now]);

  const counts = useMemo(() => {
    const c = { total: rows.length, Normal: 0, Critical: 0, Delayed: 0, unack: 0 };
    rows.forEach((t) => {
      const s = slaStatus(t, now);
      if (s) c[s] += 1;
      if (!ackOf(t)) c.unack += 1;
    });
    return c;
  }, [rows, now]);

  const filtersOn = module !== 'All' || priority !== 'All' || sla !== 'All' || Boolean(q.trim());
  const clearFilters = () => { setModule('All'); setPriority('All'); setSla('All'); setQ(''); };

  // Export wahi deta hai jo parde par hai — chhanni, tarteeb, daira, sab.
  // Doosri qatar nikaalna matlab do alag sach.
  const exportCsv = () => {
    const head = ['Task No', 'Alert', 'Entity', 'Module', 'Priority', 'Owner', 'SLA state', 'Stage', 'SLA target', 'Elapsed', 'Exceeded by', 'Acknowledged by', 'Acknowledged at'];
    const body = rows.map((t) => {
      const a = ackOf(t);
      return [t.taskNo, t.title, t.entityId || '', t.department?.name || '', t.priority,
        t.assignedUser?.name || 'Unassigned', slaStatus(t, now) || '—', alertStage(t),
        fmtSla(slaTargetMs(t)), fmtSla(elapsedMs(t, now)), fmtSla(exceededMs(t, now)),
        a?.byName || '', a?.at || ''].map(csvCell).join(',');
    });
    const blob = new Blob([[head.join(','), ...body].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `alerts-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const Pill = ({ style, children, title }) => (
    <span className="tma-pill" style={{ background: style.bg, color: style.fg }} title={title}>{children}</span>
  );

  const scopes = [
    ['all', 'All Alerts', windowed.length],
    ['team', 'Team Alerts', team.length],
    ['mine', 'My Alerts', mine.length],
  ];

  return (
    <div className="tma">
      <div className="tma-head">
        <div>
          <h2>Alerts &amp; SLA Monitor</h2>
          <p className="tm-muted">Every task is its own alert — this is the queue sorted by how much time it has used.</p>
        </div>
        <div className="tm-header-actions">
          <span className="tma-date">{new Date(now).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span>
          <button type="button" className="tm-btn" onClick={load} title="Reload from Task Management">↻ Refresh</button>
        </div>
      </div>

      {notice && <div className="tm-alert">{notice}</div>}

      {/* Waqt ki khirki */}
      <div className="tma-tabs">
        {WINDOWS.map((w) => (
          <button key={w.key} type="button" onClick={() => setWin(w.key)}
            className={'tma-tab' + (win === w.key ? ' is-on' : '')}>{w.label}</button>
        ))}
      </div>

      {/* Daira */}
      <div className="tma-scopes">
        {scopes.map(([k, label, n]) => (
          <button key={k} type="button" onClick={() => setScope(k)}
            className={'tma-scope' + (scope === k ? ' is-on' : '')}>
            {label} <b>{n}</b>
          </button>
        ))}
      </div>

      <p className="tma-showing">
        Showing: <strong>{scopes.find(([k]) => k === scope)[1]}</strong>
        {scope === 'mine' && user ? <> · {user.name}</> : null}
        {!isAdmin && <span className="tm-muted"> · you only see tasks assigned to you or raised by you</span>}
      </p>

      {/* Chhanni */}
      <div className="tma-filters">
        <select className="tm-input tma-sel" value={module} onChange={(e) => setModule(e.target.value)}>
          <option value="All">All modules</option>
          {modules.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
        <select className="tm-input tma-sel" value={priority} onChange={(e) => setPriority(e.target.value)}>
          <option value="All">All priorities</option>
          {PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        <select className="tm-input tma-sel" value={sla} onChange={(e) => setSla(e.target.value)}>
          <option value="All">All SLA states</option>
          {SLA_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        {filtersOn && <button type="button" className="tm-link-btn" onClick={clearFilters}>Clear filters</button>}
      </div>

      {/* Ginti. Har card apni chhanni lagata hai — "Delayed 3" par click karo to
          neeche sirf wahi teen rahein. */}
      <div className="tma-cards">
        <div className="tma-card">
          <span className="tma-card-top">Total alerts</span>
          <b>{counts.total}</b>
          <span className="tm-muted">Within current filters</span>
        </div>
        {SLA_STATES.map((s) => (
          <button key={s} type="button" onClick={() => setSla(sla === s ? 'All' : s)}
            className={'tma-card tma-card-btn' + (sla === s ? ' is-on' : '')}
            style={{ borderColor: sla === s ? SLA_STYLE[s].fg : undefined }}>
            <span className="tma-card-top" style={{ color: SLA_STYLE[s].fg }}>{s}</span>
            <b>{counts[s]}</b>
            <span className="tm-muted">{SLA_STYLE[s].hint}</span>
          </button>
        ))}
        <div className="tma-card">
          <span className="tma-card-top">Unacknowledged</span>
          <b>{counts.unack}</b>
          <span className="tm-muted">Nobody has said they have seen it</span>
        </div>
      </div>

      <p className="tma-legend">
        <strong>SLA state:</strong> {SLA_STATES.join(' · ')}
        <span className="tma-legend-sep">|</span>
        <strong>Stage:</strong> Started · Yet to Start · Hold · Done
      </p>

      <div className="tm-card">
        <div className="tma-queue-head">
          <h3>{scopes.find(([k]) => k === scope)[1].replace('Alerts', 'alert queue')}</h3>
          <div className="tma-queue-tools">
            <input className="tm-input tma-search" value={q} onChange={(e) => setQ(e.target.value)}
              placeholder="Search alerts, task numbers, orders…" />
            <select className="tm-input tma-sel" value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="latest">Latest first</option>
              <option value="oldest">Oldest first</option>
              <option value="worst">Worst SLA first</option>
              <option value="elapsed">Longest running</option>
            </select>
            <button type="button" className="tm-btn" onClick={exportCsv} disabled={!rows.length}>⇩ Export</button>
          </div>
        </div>

        {error ? <div className="tm-empty tm-empty-error">{error}</div>
          : loading ? <div className="tm-empty">Loading…</div>
            : !rows.length ? (
              <div className="tm-empty">
                {tasks.length ? 'Nothing in this window with these filters.' : 'No tasks yet.'}
              </div>
            ) : (
              <div className="tm-table-wrap">
                <table className="tm-table tma-table">
                  <thead>
                    <tr>
                      <th>Alert / Order</th><th>Module</th><th>Priority</th><th>Owner</th>
                      <th>SLA state</th><th>Stage</th>
                      <th className="tma-num">SLA target</th><th className="tma-num">Elapsed</th><th className="tma-num">Exceeded by</th>
                      <th>Acknowledgement</th><th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((t) => {
                      const s = slaStatus(t, now) || 'Normal';
                      const stage = alertStage(t);
                      const over = exceededMs(t, now);
                      const ack = ackOf(t);
                      return (
                        <tr key={t.id}>
                          <td>
                            <div className="tm-td-title">{t.title}</div>
                            <div className="tma-sub">{t.entityId || t.taskNo}</div>
                          </td>
                          <td>{t.department?.name || '—'}</td>
                          <td><Pill style={PRIORITY_STYLE[t.priority] || PRIORITY_STYLE.Medium}>{t.priority}</Pill></td>
                          <td>
                            {t.assignedUser ? (
                              <span className="tm-person">
                                <span className="tm-avatar tm-avatar-xs" style={{ background: t.assignedUser.color }}>{initials(t.assignedUser.name)}</span>
                                {t.assignedUser.name}
                              </span>
                            ) : <span className="tm-muted">Unassigned</span>}
                          </td>
                          <td><Pill style={SLA_STYLE[s]} title={SLA_STYLE[s].hint}>{s}</Pill></td>
                          <td><Pill style={STAGE_STYLE[stage]}>{STAGE_STYLE[stage].icon} {stage}</Pill></td>
                          <td className="tma-num">{fmtSla(slaTargetMs(t))}</td>
                          <td className="tma-num">{fmtSla(elapsedMs(t, now))}</td>
                          <td className={'tma-num' + (over ? ' tma-over' : '')}>{fmtSla(over)}</td>
                          <td>
                            <button type="button" disabled={busyId === t.id} onClick={() => toggleAck(t)}
                              className={'tma-ack' + (ack ? ' is-on' : '')}
                              title={ack ? `${ack.byName} · ${new Date(ack.at).toLocaleString()} — click to withdraw` : 'Mark that you have seen this'}>
                              {ack ? '✓ Acknowledged' : '⌄ Unacknowledged'}
                            </button>
                          </td>
                          <td>
                            <button type="button" className="tm-btn tm-btn-primary tm-btn-xs" onClick={() => onOpenTask?.(t.id)}>Open</button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <div className="tm-table-foot">
                  <span>{rows.length} {rows.length === 1 ? 'alert' : 'alerts'} · {scopes.find(([k]) => k === scope)[1]}</span>
                  <span className="tm-muted">Time format HH:MM:SS · refreshes every 15s</span>
                </div>
              </div>
            )}
      </div>
    </div>
  );
}
