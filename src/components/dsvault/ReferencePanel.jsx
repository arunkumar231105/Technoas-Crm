import React, { useEffect, useState } from 'react';
import { Calendar, ExternalLink, Link2, Sparkles, User, X } from './icons';
import { REF_TYPE_LABEL, downloadAsset, fmtDateTime, isGone, isImageFile, moveAsset, moveReference, saveReference, statusLabel, statusTone } from './vaultKit';
import { refreshVault, toast, useThumb } from './vaultShared';

/** Ported from Printshop's ReferencePanel.tsx: the customer's words, who and when, and the brief fields that can be filled. */
function Field({ icon, children, blue }) {
  return <div className={`avx-ref-field${blue ? ' blue' : ''}`}>{icon}<span>{children || '—'}</span></div>;
}

export function ReferencePanel({ row, onClose, onViewArtwork }) {
  const isFile = row.kind === 'file';
  const [type, setType] = useState(row.ref_type);
  const [summary, setSummary] = useState(row.summary || '');
  const [themes, setThemes] = useState((row.themes || []).join(', '));
  const [text, setText] = useState(row.customer_text || '');
  const [busy, setBusy] = useState('');
  useEffect(() => { setType(row.ref_type); setSummary(row.summary || ''); setThemes((row.themes || []).join(', ')); setText(row.customer_text || ''); },
    [row.asset_id, row.ref_id, row.ref_type, row.summary, row.customer_text, row.themes]);
  useEffect(() => {
    const esc = e => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  // The panel is a drawer over the page (owner, 1 Dec 2026): a click on the page around it closes it.
  // A click on a table row is left alone, so it switches the drawer to that row instead.
  useEffect(() => {
    const away = e => {
      const t = e.target;
      if (!(t instanceof Element) || !t.closest('.avx-main') || t.closest('tbody tr')) return;
      onClose();
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [onClose]);

  const dirty = type !== row.ref_type || summary !== (row.summary || '') || themes !== (row.themes || []).join(', ') || text !== (row.customer_text || '');
  const save = async () => {
    setBusy('save');
    try { await saveReference({ asset_id: row.asset_id, ref_id: row.ref_id, ref_type: type, summary, customer_text: text, themes }); toast.success('Reference saved'); refreshVault(); }
    catch (e) { toast.error(e.message || 'Could not save the reference'); } finally { setBusy(''); }
  };
  const move = async () => {
    setBusy('move');
    try { await (isFile ? moveAsset(row.asset_id, { target: 'ai' }) : moveReference(row.ref_id)); toast.success('Marked Sent to AI Studio'); refreshVault(); }
    catch (e) { toast.error(e.message || 'Could not move the reference'); } finally { setBusy(''); }
  };

  const { src, failed } = useThumb(row, 700, 500, isFile && isImageFile(row));
  const typeChoices = isFile ? ['image', 'mockup'] : ['text', 'design_request'];
  const showType = isFile && text.trim() ? 'text_image' : type;
  const gone = isFile && isGone(row.asset_id);

  return (
    <aside className="avx-panel avx-refpanel" aria-label="Reference details">
      <button type="button" className="avx-panel-x plain" onClick={onClose} aria-label="Close details"><X size={20} /></button>
      {isFile && <div className="avx-refpic">{src ? <img src={src} alt={row.file_name || 'reference'} /> : <span>{gone ? 'File not found in Nextcloud' : failed ? 'Preview not available' : 'Loading preview…'}</span>}</div>}
      <h2 className="avx-ref-title">{REF_TYPE_LABEL[showType]}</h2>

      <label className="avx-ref-label">Customer Text
        <textarea value={text} onChange={e => setText(e.target.value)} placeholder="What the customer wrote or asked for" maxLength={4000} />
      </label>

      <div className="avx-ref-grid">
        <div><b>Customer</b><Field icon={<User size={17} />}>{row.entity_name}</Field></div>
        <div><b>Reference ID</b><Field icon={<Link2 size={17} />} blue>{row.reference_code}</Field></div>
        <div><b>Added On</b><Field icon={<Calendar size={17} />}>{fmtDateTime(row.added_at)}</Field></div>
        <div><b>Folder</b><Field icon={<User size={17} />}>{row.folder}</Field></div>
      </div>

      <div className="avx-ref-edit">
        <label>Reference Type
          <select value={type} onChange={e => setType(e.target.value)} aria-label="Reference type" disabled={showType === 'text_image'}>
            {typeChoices.map(t => <option key={t} value={t}>{REF_TYPE_LABEL[t]}</option>)}
            {showType === 'text_image' && <option value={type}>{REF_TYPE_LABEL.text_image}</option>}
          </select>
        </label>
        <label>Reference Summary<input value={summary} onChange={e => setSummary(e.target.value)} maxLength={300} placeholder="One line about it" /></label>
        <label>Design Themes<input value={themes} onChange={e => setThemes(e.target.value)} placeholder="Christmas, church, tiger" /></label>
        <div className="avx-ref-status"><b>Status</b><span className={`avx-pill ${statusTone(row.status)} flat`}>{statusLabel(row.status)}</span></div>
        <button type="button" className="avx-ref-save" onClick={save} disabled={!dirty || busy === 'save'}>{busy === 'save' ? 'Saving…' : 'Save changes'}</button>
      </div>

      <div className="avx-ref-actions">
        <button type="button" className="primary" onClick={move} disabled={busy === 'move'}><Sparkles size={18} />Move to AI Studio</button>
        <button type="button" onClick={() => onViewArtwork(row)}><ExternalLink size={18} />View AI-Gen Artwork</button>
        {isFile && <button type="button" onClick={() => downloadAsset({ id: row.file_id || row.asset_id, file_name: row.file_name }).catch(e => toast.error(e.message || 'Download failed'))}>Download File</button>}
      </div>
    </aside>
  );
}
