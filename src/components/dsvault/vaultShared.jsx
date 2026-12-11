import React, { useEffect, useRef, useState } from 'react';
import {
  Archive, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, ClipboardList, Download, ExternalLink, FileImage, FolderOpen,
  Grid3X3, ImageIcon, Images, Layers, ListChecks, Mail, Megaphone, Monitor, MoreHorizontal, Search, ShieldCheck, ShoppingCart, Sparkles, Tag, Upload, X,
} from './icons';
import { getToken } from '../../lib/api.js';
import {
  bulkUpdate, downloadAsset, extOf, fetchAssetWithHeader, getJson, isGone, isImageFile, markGone, readHeader, revision, thumbUrl, toIsoDate, shopNow, vaultUrl,
} from './vaultKit';
import ImageLightbox from '../ImageLightbox.jsx';

/**
 * The parts every Vault screen shares, ported from Printshop's vaultShared.tsx:
 * the eight views as cards and tabs, the command bar, the pager, the row menu and
 * the live refresh. What is studio-only (open a file in a studio tool, send to
 * Task Management, move to Trash) rides on the same menus.
 */
export const cn = (...c) => c.filter(Boolean).join(' ');
// The vault's date boxes are a real <input type="date"> laid invisibly over the label; Chrome only opens
// its calendar from the (invisible) icon, so a click anywhere on the box opens it here (22 Nov 2026).
export const openPicker = e => { try { e.currentTarget.showPicker?.(); } catch { /* not allowed here: typing still works */ } };

export const CATS = [
  { key: '', label: 'All Assets', icon: FolderOpen, tone: 'blue' },
  { key: 'reference', label: 'Reference', icon: Layers, tone: 'violet' },
  { key: 'source', label: 'Source', icon: Tag, tone: 'blue' },
  { key: 'wrk', label: 'Ai-Gen Wrk', icon: Sparkles, tone: 'red' },
  { key: 'fnl', label: 'Ai-Gen Fnl', icon: ShieldCheck, tone: 'green' },
  { key: 'mockup', label: 'Mock-ups', icon: ImageIcon, tone: 'violet' },
  { key: 'pr', label: 'PR Artworks', icon: Megaphone, tone: 'blue' },
  { key: 'gangsheet', label: 'Gangsheets', icon: Grid3X3, tone: 'red' },
  { key: 'sent', label: 'Sent to Customer', icon: Mail, tone: 'green' },
];
// Server keys behind the CRM's views (see serverParams in vaultKit.js); older servers fall back.
const countKey = { '': ['cat_notsent', 'total_assets'], source: ['cat_srconly', 'cat_source'] };
export const PAGE_SIZES = [5, 10, 20, 50, 100];

// Studio pages a file can be opened in (App.jsx currentPage keys).
export const STUDIO_TARGETS = [
  { page: 'bgremover', label: 'Artwork Editor', icon: Monitor },
  { page: 'mockupv2', label: 'Mockup', icon: ImageIcon },
  { page: 'gangsheet', label: 'Gang Sheet', icon: Grid3X3 },
  { page: 'qa', label: 'QA Analysis', icon: ListChecks },
  { page: 'contrast', label: 'Contrast', icon: Sparkles },
];

// ── Refresh bus and a small loader (the studio has no react-query) ──────────
const bus = new EventTarget();
export const refreshVault = () => bus.dispatchEvent(new Event('refresh'));

/** Runs `fn` when `deps` change or the vault changes; keeps the last answer while the next one loads. */
/** `live: false` for what does not change with the vault's cursor (a file's bytes): it loads once per deps. */
export function useLoad(fn, deps, enabled = true, live = true) {
  const [state, setState] = useState({ data: undefined, isLoading: enabled, isError: false, error: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!live) return undefined;
    const on = () => setTick(t => t + 1);
    bus.addEventListener('refresh', on);
    return () => bus.removeEventListener('refresh', on);
  }, []);
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    setState(s => ({ ...s, isLoading: s.data === undefined }));
    fn().then(
      data => { if (alive) setState({ data, isLoading: false, isError: false, error: null }); },
      error => { if (alive) setState(s => ({ ...s, isLoading: false, isError: true, error })); },
    );
    return () => { alive = false; };
  }, [...deps, tick, enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, refetch: () => setTick(t => t + 1) };
}

// ── Toasts ───────────────────────────────────────────────────────────────────
const toastBus = new EventTarget();
const say = (kind, text) => toastBus.dispatchEvent(Object.assign(new Event('toast'), { detail: { kind, text, id: Math.random() } }));
export const toast = { success: t => say('ok', t), error: t => say('err', t) };
export function Toasts() {
  const [items, setItems] = useState([]);
  useEffect(() => {
    const on = e => {
      const t = e.detail;
      setItems(list => [...list, t]);
      window.setTimeout(() => setItems(list => list.filter(x => x.id !== t.id)), 4000);
    };
    toastBus.addEventListener('toast', on);
    return () => toastBus.removeEventListener('toast', on);
  }, []);
  return <div className="avx-toasts" role="status">{items.map(t => <div key={t.id} className={cn('avx-toast', t.kind)}>{t.text}</div>)}</div>;
}

// ── Thumbnails ──────────────────────────────────────────────────────────────
// Fetched as blobs so a 404 can be seen and remembered (see vaultKit isGone).
const thumbCache = new Map();
async function loadThumb(asset, w, h) {
  const url = await thumbUrl(asset, w, h);
  if (thumbCache.has(url)) return thumbCache.get(url);
  const p = fetch(url).then(async res => {
    if (res.status === 404) { markGone(asset.asset_id || asset.id); throw new Error('gone'); }
    if (res.status === 204 || !res.ok) throw new Error('no preview');
    return URL.createObjectURL(await res.blob());
  });
  thumbCache.set(url, p);
  p.catch(() => thumbCache.delete(url));
  return p;
}
export function useThumb(asset, w = 320, h = 240, enabled = true) {
  const id = asset?.asset_id || asset?.id;
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setSrc(''); setFailed(false);
    if (!enabled || !asset || !id || !isImageFile(asset) || isGone(id)) { setFailed(Boolean(id && isGone(id))); return undefined; }
    let alive = true;
    loadThumb(asset, w, h).then(u => alive && setSrc(u), () => alive && setFailed(true));
    return () => { alive = false; };
  }, [id, asset?.preview_key, w, h, enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  return { src, failed };
}
// A click on a thumbnail opens the artwork full screen (owner, 1 Dec 2026); `zoom={false}` where a click picks instead.
export function Thumb({ asset, zoom = true }) {
  const { src, failed } = useThumb(asset);
  const [broken, setBroken] = useState(false);
  const [big, setBig] = useState(false);
  const gone = isGone(asset.asset_id || asset.id);
  return src && !failed && !broken
    ? <>
        <img src={src} alt="" loading="lazy" onError={() => setBroken(true)}
          onClick={zoom ? e => { e.stopPropagation(); setBig(true); } : undefined}
          style={zoom ? { cursor: 'zoom-in' } : undefined} title={zoom ? 'Click to see it full screen' : undefined} />
        {big && <AssetLightbox asset={asset} preview={src} onClose={() => setBig(false)} />}
      </>
    : <span className="avx-thumb-fallback" title={gone ? 'File not found in Nextcloud' : undefined}><FileImage size={18} /><small>{gone ? '404' : extOf(asset.file_name)}</small></span>;
}

/** The file itself, full screen; the thumbnail shows until it arrives. */
export function AssetLightbox({ asset, preview = '', onClose }) {
  const [url, setUrl] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    let alive = true; let made = '';
    fetchAssetWithHeader(asset, () => {})
      .then(b => { made = URL.createObjectURL(b); if (alive) setUrl(made); else URL.revokeObjectURL(made); })
      .catch(e => { if (alive) setErr(e.message || 'Could not load the file'); });
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
  }, [asset.asset_id || asset.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return <ImageLightbox src={url} preview={preview} title={asset.file_name} error={err} onClose={onClose} />;
}

// ── Pager ───────────────────────────────────────────────────────────────────
export function pageList(page, pages) {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const set = new Set([1, 2, 3, pages, page - 1, page, page + 1].filter(n => n >= 1 && n <= pages));
  const out = [];
  [...set].sort((a, b) => a - b).forEach((n, i, arr) => { if (i && n - arr[i - 1] > 1) out.push('…'); out.push(n); });
  return out;
}
export function Pager({ page, pages, total, limit, noun, sizes = PAGE_SIZES, onPage, onLimit }) {
  const first = total ? (page - 1) * limit + 1 : 0, last = Math.min(total, page * limit);
  return (
    <footer className="avx-foot">
      <span>Showing {first.toLocaleString()}–{last.toLocaleString()} of {total.toLocaleString()} {noun}</span>
      <div className="avx-pager">
        <button type="button" disabled={page <= 1} onClick={() => onPage(1)} aria-label="First page"><ChevronsLeft size={16} /></button>
        <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page"><ChevronLeft size={16} /></button>
        {pageList(page, pages).map((n, i) => n === '…' ? <em key={`e${i}`}>…</em>
          : <button key={n} type="button" className={n === page ? 'on' : ''} aria-current={n === page ? 'page' : undefined} onClick={() => onPage(n)}>{n.toLocaleString()}</button>)}
        <button type="button" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page"><ChevronRight size={16} /></button>
        <button type="button" disabled={page >= pages} onClick={() => onPage(pages)} aria-label="Last page"><ChevronsRight size={16} /></button>
        <label className="avx-sel per"><select value={limit} onChange={e => onLimit(Number(e.target.value))} aria-label="Rows per page">
          {sizes.map(n => <option key={n} value={n}>{n} per page</option>)}</select><ChevronDown size={14} /></label>
      </div>
    </footer>
  );
}

// ── Cards and tabs ──────────────────────────────────────────────────────────
export function CategoryCards({ stats, category, onPick, layout }) {
  const count = c => { const [k, old] = countKey[c] || [`cat_${c}`]; return stats[k] ?? (old ? stats[old] : undefined); };
  return (
    <div className={cn('avx-cards', layout === 'row' && 'row')}>
      {CATS.map(c => { const Icon = c.icon; const n = count(c.key); return (
        <button key={c.label} type="button" className={cn('avx-card', c.tone, category === c.key && 'on')} onClick={() => onPick(c.key)} aria-pressed={category === c.key}>
          <span className="avx-card-ico"><Icon size={22} /></span><span className="avx-card-t">{c.label}</span><b>{n == null ? '…' : Number(n).toLocaleString()}</b>
        </button>); })}
    </div>
  );
}
export function CategoryTabs({ category, onPick }) {
  return (
    <div className="avx-tabs" role="tablist" aria-label="Asset view">
      {CATS.map(c => <button key={c.label} type="button" role="tab" aria-selected={category === c.key} className={category === c.key ? 'on' : ''} onClick={() => onPick(c.key)}>{c.label}</button>)}
    </div>
  );
}

// ── Live cursor ─────────────────────────────────────────────────────────────
/** The cheap cursor says when Nextcloud changed; every open list then reloads. */
export function useVaultLive() {
  const [cursor, setCursor] = useState(null);
  const [connected, setConnected] = useState(null);
  const seen = useRef('');
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const c = await revision();
        if (!alive) return;
        setCursor(c); setConnected(true);
        const stamp = `${c?.revision}/${c?.total}`;
        if (seen.current && seen.current !== stamp) refreshVault();
        seen.current = stamp;
      } catch { if (alive) setConnected(false); }
    };
    tick();
    const t = window.setInterval(tick, 3000);
    return () => { alive = false; window.clearInterval(t); };
  }, []);
  return { cursor, connected };
}

// ── Actions shared by the screens ───────────────────────────────────────────
/** Status / QA changes on many files at once, written onto the Nextcloud files. */
export async function bulkChange(ids, body) {
  try {
    await bulkUpdate({ ids, ...body });
    toast.success(`${ids.length} file${ids.length === 1 ? '' : 's'} updated`);
    refreshVault();
    return true;
  } catch (e) { toast.error(e.message || 'Update failed'); return false; }
}

/** CSV of what the screen lists (every page, not just this one). */
export async function saveCsv(params) {
  try {
    const res = await fetch(await vaultUrl('export', { ...params, page: undefined, limit: undefined }), { cache: 'no-store' });
    if (!res.ok) throw new Error('export');
    const u = URL.createObjectURL(await res.blob());
    const a = document.createElement('a'); a.href = u; a.download = `artwork-vault-${toIsoDate(shopNow())}.csv`; a.click();
    window.setTimeout(() => URL.revokeObjectURL(u), 30000);
  } catch { toast.error('Artwork export failed'); }
}

function usePopover() {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const off = e => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', off);
    return () => document.removeEventListener('mousedown', off);
  }, [open]);
  return { open, setOpen, box };
}

/**
 * Lead / Customer as a dropdown (owner, 22 Nov 2026): every name once, the customer with the newest
 * file first, and only customers that have files under the other filters (dates, view) — so picking
 * a date range first narrows this list to the folders worked on in those days. Type to search.
 * `value` is the chosen name; it filters through entity_search.
 */
const KIND_ALL = { '': 'All leads & customers', lead: 'All leads', customer: 'All customers' };
export function EntityPicker({ filters, value, onChange, boxed, kind, onKind }) {
  const who = kind || '';
  const { open, setOpen, box } = usePopover();
  const [term, setTerm] = useState('');
  const { data, isLoading } = useLoad(() => getJson('facets', { ...filters, entity_kind: who || undefined }), [JSON.stringify(filters), who]);
  const people = React.useMemo(() => {
    const byName = new Map();
    for (const c of data?.customers || []) {
      const name = String(c.name || '').trim();
      if (!name) continue;
      const k = name.toLowerCase();
      const last = c.last_at || '';
      const cur = byName.get(k);
      if (!cur) byName.set(k, { name, files: Number(c.files) || 0, last });
      else { cur.files += Number(c.files) || 0; if (last > cur.last) cur.last = last; }
    }
    return [...byName.values()].sort((a, b) => (b.last || '').localeCompare(a.last || '') || a.name.localeCompare(b.name));
  }, [data]);
  const t = term.trim().toLowerCase();
  const shown = t ? people.filter(p => p.name.toLowerCase().includes(t)) : people;
  const pick = v => { onChange(v); setOpen(false); setTerm(''); };
  const day = iso => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '');
  const picker = (
    <div className={cn('avx-picker', boxed && 'boxed')} ref={box}>
      <button type="button" className={cn('avx-picker-btn', value && 'set')} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(v => !v)}>
        <span>{value || `${KIND_ALL[who]}${people.length ? ` (${people.length})` : ''}`}</span><ChevronDown size={15} />
      </button>
      {open && <div className="avx-pop avx-picker-pop" role="listbox">
        <label className="avx-picker-search"><Search size={16} /><input autoFocus value={term} onChange={e => setTerm(e.target.value)} placeholder="Search a name…" aria-label="Search leads and customers" /></label>
        <div className="avx-picker-list">
          <button type="button" role="option" aria-selected={!value} className={cn(!value && 'on')} onClick={() => pick('')}><b>{KIND_ALL[who]}</b></button>
          {isLoading && !people.length && <p className="avx-picker-note">Loading…</p>}
          {!isLoading && !shown.length && <p className="avx-picker-note">{t ? 'No name matches' : `No ${who === 'lead' ? 'leads' : 'customers'} in these dates`}</p>}
          {shown.slice(0, 300).map(p => (
            <button key={p.name} type="button" role="option" aria-selected={value === p.name} className={cn(value === p.name && 'on')} onClick={() => pick(p.name)}>
              <b>{p.name}</b><small>{`${p.files} file${p.files === 1 ? '' : 's'}${p.last ? ` · ${day(p.last)}` : ''}`}</small>
            </button>))}
        </div>
      </div>}
    </div>
  );
  if (!onKind) return picker;
  // A lead's or customer's name belongs to that list only, so switching lets the chosen name go (Printshop, 29 Nov 2026).
  return (
    <div className="avx-who-wrap">
      <div className="avx-who" role="group" aria-label="Lead or customer">
        {[['', 'All'], ['lead', 'Lead'], ['customer', 'Customer']].map(([k, label]) => (
          <button key={k || 'all'} type="button" className={cn(who === k && 'on')} aria-pressed={who === k}
            title={k === 'lead' ? 'Files linked to a lead and to no customer' : k === 'customer' ? 'Files linked to a customer' : 'Leads and customers'}
            onClick={() => { if (who !== k) { onKind(k); onChange(''); } }}>{label}</button>))}
      </div>
      {picker}
    </div>
  );
}

/** Search, live state, Export to and Import Files. "Export to" here is the studio's own tools. */
export function CommandBar({ search, onSearch, connected, watching, studio, target, exportCsv }) {
  const { open, setOpen, box } = usePopover();
  const go = fn => () => { setOpen(false); fn(); };
  return (
    <div className="avx-bar">
      <label className="avx-search"><Search size={19} />
        <input value={search} onChange={e => onSearch(e.target.value)} placeholder="Search artwork by name, ID, lead, customer, type or status…" aria-label="Search artwork" />
        {search && <button type="button" onClick={() => onSearch('')} aria-label="Clear search"><X size={15} /></button>}
      </label>
      <span className={cn('avx-live', connected && watching ? 'on' : connected ? 'mid' : 'off')} title="Live change cursor from Printshop">
        <i />{connected === null ? 'Checking cloud' : !connected ? 'Vault unreachable' : watching ? 'Nextcloud live' : 'Nextcloud connected'}
      </span>
      <div className="avx-export" ref={box}>
        <button type="button" className="avx-btn" aria-expanded={open} onClick={() => setOpen(v => !v)}><Download size={18} />Export to<ChevronDown size={16} /></button>
        {open && <div className="avx-pop" role="menu">
          {STUDIO_TARGETS.map(t => { const Icon = t.icon; return (
            <button key={t.page} type="button" role="menuitem" disabled={!target} title={target ? undefined : 'Tick or open one file first'} onClick={go(() => studio.openIn(target, t))}><Icon size={18} />{t.label}</button>); })}
          <button type="button" role="menuitem" disabled={!studio.selection.length} onClick={go(() => studio.sendToTasks())}><ClipboardList size={18} />Task Management</button>
          <hr />
          <button type="button" role="menuitem" onClick={go(exportCsv)}><Download size={18} />Download CSV</button>
        </div>}
      </div>
      {studio.setEditing && <button type="button" className={cn('avx-btn', studio.editing && 'avx-btn-on')} aria-pressed={!!studio.editing}
        onClick={() => studio.setEditing(!studio.editing)} title="Mark files as SRC, REF, WRK, FNL or FNLA — one at a time or ticked together">
        <Tag size={18} />{studio.editing ? 'Editing mode: on' : 'Editing mode'}</button>}
      <button type="button" className="avx-btn" onClick={() => studio.setUploading(true)}
        title={studio.uploadTo ? `Upload into ${studio.uploadTo.where}, named to the AW standard` : 'Upload into a customer\'s folder'}>
        <Upload size={18} />{studio.uploadTo ? `Upload ${studio.uploadTo.label}` : 'Import Files'}</button>
    </div>
  );
}

/** The ⋯ menu at the end of a row. */
// The menu floats over the page (position: fixed), so the table's scroll box never cuts it off
// (owner, 1 Dec 2026: with one row the menu was clipped); it opens upwards when there is no room below.
const MENU_H = 330;
export function RowMenu({ a, studio, onOpen }) {
  const { open, setOpen, box } = usePopover();
  const [at, setAt] = useState(null);
  const go = fn => () => { setOpen(false); fn(); };
  const toggle = e => {
    const r = e.currentTarget.getBoundingClientRect();
    const up = window.innerHeight - r.bottom < MENU_H && r.top > window.innerHeight - r.bottom;
    setAt({ right: Math.max(8, window.innerWidth - r.right), ...(up ? { top: 'auto', bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6, bottom: 'auto' }) });
    setOpen(v => !v);
  };
  useEffect(() => {
    if (!open) return undefined;
    const close = () => setOpen(false);
    window.addEventListener('scroll', close, true); window.addEventListener('resize', close);
    return () => { window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close); };
  }, [open, setOpen]);
  return (
    <span className="avx-rowmenu" ref={box}>
      <button type="button" aria-label="More actions" aria-expanded={open} onClick={toggle}><MoreHorizontal size={18} /></button>
      {open && <div className="avx-pop right avx-pop-fixed" role="menu" style={at || undefined}>
        <button type="button" role="menuitem" onClick={go(() => onOpen(a))}><ExternalLink size={16} />Open details</button>
        <button type="button" role="menuitem" onClick={go(() => downloadAsset(a, true).catch(e => toast.error(e.message || 'Preview failed')))}><Images size={16} />View file</button>
        <button type="button" role="menuitem" onClick={go(() => downloadAsset(a).catch(e => toast.error(e.message || 'Download failed')))}><Download size={16} />Download</button>
        <button type="button" role="menuitem" onClick={go(() => studio.openIn(a, STUDIO_TARGETS[0]))}><Monitor size={16} />Open in Artwork Editor</button>
        <button type="button" role="menuitem" onClick={go(() => studio.sendToTasks([a]))}><ClipboardList size={16} />Send to Task Management</button>
        <button type="button" role="menuitem" onClick={go(() => bulkChange([a.id], { status: 'Approved', qa_approved: true }))}><Check size={16} />Mark finalized</button>
        <button type="button" role="menuitem" onClick={go(() => bulkChange([a.id], { status: 'Archived' }))}><Archive size={16} />Move to archive</button>
      </div>}
    </span>
  );
}

/** Customer and folder facets (the studio's own vault tabs), as two more filters. */
export function FacetFilters({ filters, customer, folder, onCustomer, onFolder }) {
  const { data } = useLoad(() => getJson('facets', { ...filters, entity_key: customer || undefined }), [JSON.stringify(filters), customer]);
  const customers = data?.customers || [];
  const folders = customer ? (data?.folders || []) : [];
  const listId = 'avx-customers';
  const [term, setTerm] = useState('');
  useEffect(() => { setTerm(customers.find(c => c.key === customer)?.name || customer || ''); }, [customer, customers.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const pickByName = v => {
    setTerm(v);
    if (!v) { onCustomer(''); return; }
    const hit = customers.find(c => c.name === v || c.key === v);
    if (hit) onCustomer(hit.key);
  };
  return (
    <>
      <label className="avx-facet"><span>Customer folder</span><input className="avx-in boxed" list={listId} value={term} onChange={e => pickByName(e.target.value)} placeholder={`All customers${customers.length ? ` (${customers.length})` : ''}`} />
        <datalist id={listId}>{customers.map(c => <option key={c.key} value={c.name}>{`${c.files} files`}</option>)}</datalist></label>
      <label className="avx-facet"><span>Folder</span><span className="avx-sel"><select value={folder} disabled={!customer} onChange={e => onFolder(e.target.value)} aria-label="Folder">
        <option value="">{customer ? 'All folders' : 'Pick customer'}</option>{folders.map(f => <option key={f.key} value={f.key}>{`${f.key} (${f.files})${f.last_at ? ` · ${new Date(f.last_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}` : ''}`}</option>)}</select><ChevronDown size={15} /></span></label>
    </>
  );
}

/** A ticked selection's studio-only actions: send to tasks, move to Trash. */
export function StudioPicked({ ticked, studio, onClear, children, promote }) {
  if (!ticked.length) return null;
  return (
    <div className={cn('avx-picked', promote && 'promote')}><b>{ticked.length} selected</b>
      {children}
      <button type="button" onClick={() => studio.sendToTasks(ticked)}><ClipboardList size={15} />Send to Task Management</button>
      <button type="button" onClick={() => studio.trash(ticked)} disabled={studio.trashing}><Archive size={15} />{studio.trashing ? 'Moving…' : 'Move to Trash'}</button>
      <SendToOrder ticked={ticked} />
      <button type="button" onClick={onClear}>Clear</button>
    </div>
  );
}

/**
 * "Send to Sales Order" (owner, 1 Dec 2026): the ticked artworks of ONE customer open that customer's chat
 * with the Sales Order form ready — one line per artwork, in the order they were ticked, each with its
 * picture. Nothing is saved until the agent checks the form and saves it. Hand-off: sessionStorage
 * `crm:order-artworks` {conversationId, arts, at}, read by the Dashboard (opens Lead Details → Sales Order)
 * and LeadPanel (seeds the lines, the same path as adding an artwork from the Artwork panel).
 */
export const ORDER_ART_KEY = 'crm:order-artworks';
/**
 * Print size in inches for a Sales Order line (owner, 2 Dec 2026): the file's pixels ÷ its DPI, as the vault
 * panel's "Print Size". The index does not keep pixel size, so the file's own header is read — only its first
 * 256 KB, then the download is cancelled. A file whose header carries no DPI gives blanks, never a guess.
 */
async function printInches(a) {
  let w = a.width_px, h = a.height_px, dpi = a.dpi;
  if (!(w && h && dpi)) {
    try {
      const res = await fetch(await vaultUrl('content', { id: a.id }));
      if (res.ok) {
        let head = null;
        if (res.body?.getReader) {
          const reader = res.body.getReader();
          const parts = [];
          let size = 0;
          while (size < 262144) {
            const { done, value } = await reader.read();
            if (done) break;
            parts.push(value); size += value.length;
            head = readHeader(await new Blob(parts).arrayBuffer());
            if (head.width && head.height && head.dpi) break;
          }
          reader.cancel().catch(() => {});
        } else head = readHeader(await (await res.blob()).slice(0, 262144).arrayBuffer());
        w = w || head?.width; h = h || head?.height; dpi = dpi || head?.dpi;
      }
    } catch { /* no size — the agent types it */ }
  }
  if (!(w && h && dpi)) return { width_in: '', height_in: '' };
  const inch = n => Math.round((n / dpi) * 100) / 100;
  return { width_in: inch(w), height_in: inch(h) };
}
function SendToOrder({ ticked }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    const folders = [...new Set(ticked.map(a => a.entity_key).filter(Boolean))];
    if (!folders.length) { toast.error('These files are not in a customer folder'); return; }
    if (folders.length > 1) { toast.error('Pick artworks of one customer only — a sales order is for one customer'); return; }
    const imgs = ticked.filter(a => isImageFile(a));
    if (!imgs.length) { toast.error('Pick image artworks — these files have no picture to put on an order line'); return; }
    setBusy(true);
    try {
      const res = await fetch(`/api/vault-folder-chat?folder=${encodeURIComponent(folders[0])}`, { headers: { Authorization: `Bearer ${getToken() || ''}` } });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || 'Could not find this customer\'s chat');
      if (!d.conversation_id) throw new Error('This customer has no chat in the CRM, so no sales order can be opened for them here');
      const arts = await Promise.all(imgs.map(async a => {
        const code = a.artwork_code ? `${a.artwork_code}${a.lifecycle_code ? `-${a.lifecycle_code}` : ''}` : String(a.file_name || '').replace(/\.[^.]+$/, '');
        const [thumb, size] = await Promise.all([vaultUrl('thumb', { id: a.id, w: 1600, h: 1600 }), printInches(a)]);
        return { artwork_no: code, name: a.file_name, thumbUrl: thumb, ...size };
      }));
      try { sessionStorage.setItem(ORDER_ART_KEY, JSON.stringify({ conversationId: d.conversation_id, arts, at: Date.now() })); } catch { /* private mode */ }
      if (imgs.length < ticked.length) toast.success(`${imgs.length} of ${ticked.length} files are pictures — those go on the order`);
      window.location.assign(`/dashboard?conv=${encodeURIComponent(d.conversation_id)}`);
    } catch (e) { toast.error(e.message || 'Could not open the sales order'); setBusy(false); }
  };
  return <button type="button" onClick={go} disabled={busy} title="Open this customer's Sales Order form with these artworks, one line each"><ShoppingCart size={15} />{busy ? 'Opening…' : 'Send to Sales Order'}</button>;
}

// ── Editing mode (CRM, owner 30 Nov 2026) ───────────────────────────────────
// A file's stage is the type code in its name (AW-X-0001-SRC.jpg), so marking it renames
// the file in Nextcloud, in its own folder. Names outside the AW standard are left alone.
export const MARKS = [['SRC', 'Source'], ['REF', 'Reference'], ['WRK', 'Working file'], ['FNL', 'Final'], ['FNLA', 'Final approved'], ['MOCK', 'Mockup']];
const AW_NAME = /AW-[A-Z0-9]+-[0-9]{4,6}-(FNLA|SRC|REF|WRK|MOCK|OUT|FNL|GS|MU)(?=[^A-Za-z]|$)/i;
export const canMark = a => Boolean(a) && a.kind !== 'text' && AW_NAME.test(String(a.file_name || ''));

/** The strip under the command bar while editing: mark every ticked file at once. */
export function MarkBar({ ticked, studio, onClear }) {
  if (!studio.editing) return null;
  const n = ticked.length;
  return (
    <div className="avx-markbar" role="toolbar" aria-label="Mark files">
      <b>Editing mode</b>
      <span>{n ? `Mark ${n} selected as` : 'Tick files to mark them together, or use the buttons on a row'}</span>
      {MARKS.map(([code, label]) => (
        <button key={code} type="button" disabled={!n || studio.relabeling} title={label}
          onClick={async () => { if (await studio.relabel(ticked, code)) onClear(); }}>{code}</button>))}
      <i className="avx-markbar-sep" aria-hidden="true" />
      <button type="button" className="avx-mb-trash" disabled={!n || studio.trashing} title="Move to Trash/<customer>/<month> in Nextcloud (can be moved back)"
        onClick={() => studio.trash(ticked)}><Archive size={14} />Trash</button>
      {studio.canDelete && <button type="button" className="avx-mb-del" disabled={!n || studio.deleting} title="Delete for good (Nextcloud keeps it in Deleted files for a while)"
        onClick={async () => { if (await studio.remove(ticked)) onClear(); }}><X size={14} />Delete</button>}
      <button type="button" className="avx-markbar-done" onClick={() => studio.setEditing(false)}>Done</button>
    </div>
  );
}

/** One row's mark buttons; the file's current stage is the highlighted one. */
export function MarkCell({ a, studio }) {
  const ok = canMark(a);
  const cur = String(a.lifecycle_code || '').toUpperCase();
  return (
    <td className="c-mark" data-label="Mark as" onClick={e => e.stopPropagation()}>
      <span className="avx-marks" title={ok ? undefined : 'Only files named AW-<CLIENT>-<NNNN>-<TYPE> can be marked'}>
        {MARKS.map(([code, label]) => (
          <button key={code} type="button" className={cur === code ? 'on' : undefined} aria-pressed={cur === code}
            disabled={!ok || studio.relabeling || cur === code} title={label} onClick={() => studio.relabel([a], code)}>{code}</button>))}
        <button type="button" className="avx-mk-trash" disabled={studio.trashing} title="Move to Trash" aria-label={`Move ${a.file_name} to Trash`} onClick={() => studio.trash([a])}><Archive size={13} /></button>
        {studio.canDelete && <button type="button" className="avx-mk-del" disabled={studio.deleting} title="Delete for good" aria-label={`Delete ${a.file_name}`} onClick={() => studio.remove([a])}><X size={13} /></button>}
      </span>
    </td>
  );
}
