// Task Management ka table: task no · task · type · module · entity/order · customer ·
// owner · priority · started · elapsed · normal time · SLA · status · Open.
//
// Columns wahi aur usi tarteeb me jo Task Management ke apne table me hain, taake
// ek hi kaam do jagah do shakal me na dikhe. Jo khana khali ho wo "—" dikhata hai,
// chhupta nahi — warna lagta hai ke CRM ne wo cheez di hi nahi.
import { CategoryChip, SlaChip } from './chips.jsx';
import { StatusBadge, PriorityFlag } from './TaskDetail.jsx';
import {
  taskMeta, taskCategory, elapsedMs, slaStatus,
  fmtDuration, fmtMinutes, fmtDay, fmtOfDay,
} from '../../lib/taskMeta.js';
import { canEditTask } from './TaskEditPanel.jsx';
import QaToggle from './QaToggle.jsx';

// "TASK-2026-00128" → do chhoti lakeerein, teen tooti hui lakeeron ke bajaye.
function TaskNo({ value }) {
  const i = String(value || '').lastIndexOf('-');
  if (i < 0) return <>{value}</>;
  return (
    <>
      <span className="tm-nowrap-block">{value.slice(0, i + 1)}</span>
      <span className="tm-nowrap-block">{value.slice(i + 1)}</span>
    </>
  );
}

const dash = <span className="tm-dash">—</span>;

export default function TaskGrid({ tasks, now, selectedId, onOpen, currentUser, onEdit, onDelete, onQa, onQaError }) {
  return (
    <div className="tm-table-wrap">
      <table className="tm-table tm-grid">
        <thead>
          <tr>
            <th>Task No.</th>
            <th>Task</th>
            <th>Task Type</th>
            <th>Module</th>
            <th>Entity / Order</th>
            <th>Customer Name</th>
            <th>Owner</th>
            <th>Priority</th>
            <th>Started at</th>
            <th>Elapsed Time</th>
            <th>Normal Time</th>
            <th>SLA Status</th>
            <th>Task Status</th>
            <th>QA</th>
            <th className="tm-center">Action</th>
          </tr>
        </thead>
        <tbody>
          {tasks.map((t) => {
            const meta = taskMeta(t);
            const selected = t.id === selectedId;
            return (
              <tr key={t.id} onClick={() => onOpen(t.id)} className={selected ? 'tm-row-selected' : ''}>
                <td className="tm-td-no"><TaskNo value={t.taskNo} /></td>
                <td className="tm-td-title">{t.title}</td>
                <td><CategoryChip category={taskCategory(t)} /></td>
                <td>{t.department?.name || dash}</td>
                <td className="tm-td-entity">{t.entityId || dash}</td>
                {/* Customer ka naam task ke metadata me hota hai; CRM wali task par
                    chat ka naam bhi aata hai, aur wahi zyada kaam ka hai. */}
                <td>{t.crmLead?.name || meta.customerName || dash}</td>
                <td>{t.assignedUser?.name || <span className="tm-dash">Unassigned</span>}</td>
                <td className="tm-nowrap"><PriorityFlag priority={t.priority} /></td>
                <td className="tm-nowrap tm-td-when">
                  {t.startedAt ? (
                    <>
                      <div>{fmtDay(t.startedAt)}</div>
                      <div>{fmtOfDay(t.startedAt)}</div>
                    </>
                  ) : <span className="tm-dash">Not started</span>}
                </td>
                <td className="tm-nowrap tm-td-elapsed">{fmtDuration(elapsedMs(t, now))}</td>
                <td className="tm-nowrap">{fmtMinutes(t.estimatedMinutes)}</td>
                <td><SlaChip status={slaStatus(t, now)} /></td>
                <td><StatusBadge status={t.status} /></td>
                <td className="tm-nowrap"><QaToggle task={t} user={currentUser} onDone={(ev) => onQa?.(t, ev)} onError={onQaError} /></td>
                <td className="tm-center tm-nowrap">
                  <button
                    type="button"
                    className={`tm-btn tm-btn-xs ${selected ? 'tm-btn-primary' : 'tm-btn-open'}`}
                    onClick={(e) => { e.stopPropagation(); onOpen(t.id); }}
                  >
                    Open
                  </button>
                  {/* Badalna: admin ya banane wala, jab tak task khula hai. Mitana: sirf admin. */}
                  {onEdit && canEditTask(t, currentUser) && (
                    <button type="button" className="tm-icon-btn tm-row-act" title="Edit task" aria-label={`Edit ${t.taskNo}`}
                      onClick={(e) => { e.stopPropagation(); onEdit(t); }}>✎</button>
                  )}
                  {onDelete && currentUser?.role === 'ADMIN' && (
                    <button type="button" className="tm-icon-btn tm-row-act tm-row-del" title="Delete task" aria-label={`Delete ${t.taskNo}`}
                      onClick={(e) => { e.stopPropagation(); onDelete(t); }}>🗑</button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
