// Task ki qism aur SLA ke chips — rang Task Management ki apni tareef se aate
// hain (lib/taskMeta.js), takhmeena laga kar nahi, warna ek hi task wahan amber
// aur yahan hara dikhta.
import { CATEGORY_STYLE, SLA_STYLE } from '../../lib/taskMeta.js';

export function CategoryChip({ category }) {
  const s = CATEGORY_STYLE[category] || CATEGORY_STYLE.General;
  return <span className="tm-pill" style={{ background: s.bg, color: s.fg }}>{category}</span>;
}

export function SlaChip({ status }) {
  if (!status) return <span className="tm-dash">—</span>;
  const s = SLA_STYLE[status] || SLA_STYLE.Normal;
  return <span className="tm-pill" style={{ background: s.bg, color: s.fg }} title={s.hint}>{status}</span>;
}
