import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, ChevronDown, ChevronUp, Images, Plus, RefreshCw, SlidersHorizontal, X } from './icons';
import { REF_TYPE_LABEL, createReference, dayShift, downloadAsset, fmtDateTime, getJson, listReferences, refKey, shopNow, shownDate, toIsoDate, viewStats } from './vaultKit';
import { CategoryCards, CategoryTabs, CommandBar, EntityPicker, Pager, Thumb, cn, refreshVault, saveCsv, toast, useLoad, useVaultLive, openPicker } from './vaultShared';
import { ReferencePanel } from './ReferencePanel';

/** Reference, ported from Printshop's ReferenceView.tsx: reference files, and briefs that are only words. */
const STATUSES = ['Added', 'Sent to AI Studio', 'Archived'];
const TYPES = ['image', 'mockup', 'text', 'text_image', 'design_request'];
const SPANS = [['all', 'All Time'], ['today', 'Today'], ['last7', 'Last 7 Days'], ['last30', 'Last 30 Days'], ['last90', 'Last 90 Days'], ['month', 'This Month'], ['custom', 'Custom']];

export function spanRange(span, from, to, today, now = shopNow()) {
  if (span === 'today') return { from: today, to: today };
  if (span === 'last7') return { from: toIsoDate(dayShift(now, 6)), to: today };
  if (span === 'last30') return { from: toIsoDate(dayShift(now, 29)), to: today };
  if (span === 'last90') return { from: toIsoDate(dayShift(now, 89)), to: today };
  if (span === 'month') return { from: `${today.slice(0, 7)}-01`, to: today };
  if (span === 'custom') return { from: from || undefined, to: to || undefined };
  return { from: undefined, to: undefined };
}

/** New Reference. The customer comes from the vault's own customer list (facets), sent as its entity_key. */
function NewReference({ onClose, onDone }) {
  const [term, setTerm] = useState('');
  const [customer, setCustomer] = useState(null);
  const [type, setType] = useState('text');
  const [summary, setSummary] = useState('');
  const [text, setText] = useState('');
  const [themes, setThemes] = useState('');
  const [busy, setBusy] = useState(false);
  const { data } = useLoad(() => getJson('facets', {}), []);
  const found = useMemo(() => {
    const t = term.trim().toLowerCase();
    if (t.length < 2 || customer) return [];
    return (data?.customers || []).filter(c => `${c.name} ${c.reference || ''}`.toLowerCase().includes(t)).slice(0, 8);
  }, [term, customer, data]);
  const submit = async () => {
    setBusy(true);
    try { await createReference({ entity_key: customer?.key, ref_type: type, summary, customer_text: text, themes }); toast.success('Reference added'); onDone(); }
    catch (e) { toast.error(e.message || 'Could not add the reference'); } finally { setBusy(false); }
  };
  return (
    <div className="avx-modal" role="dialog" aria-label="New reference" onClick={onClose}>
      <div className="avx-modal-box wide" onClick={e => e.stopPropagation()}>
        <header><b>New Reference</b><button type="button" onClick={onClose} aria-label="Close"><X size={18} /></button></header>
        <div className="avx-form">
          <label>Customer
            {customer
              ? <span className="avx-picked-cust">{customer.name}<button type="button" onClick={() => { setCustomer(null); setTerm(''); }} aria-label="Change customer"><X size={14} /></button></span>
              : <input value={term} onChange={e => setTerm(e.target.value)} placeholder="Type at least 2 letters of the name" autoFocus />}
          </label>
          {!customer && found.length > 0 && <ul className="avx-found">{found.map(c => <li key={c.key}><button type="button" onClick={() => setCustomer(c)}>{c.name}{c.reference ? <small>{c.reference}</small> : null}</button></li>)}</ul>}
          <label>Type
            <select value={type} onChange={e => setType(e.target.value)}><option value="text">Text</option><option value="design_request">Design Request</option></select>
          </label>
          <label>Summary<input value={summary} onChange={e => setSummary(e.target.value)} maxLength={300} placeholder="One line about it" /></label>
          <label>Customer text<textarea value={text} onChange={e => setText(e.target.value)} maxLength={4000} placeholder="What the customer wrote or asked for" /></label>
          <label>Design themes<input value={themes} onChange={e => setThemes(e.target.value)} placeholder="Christmas, church, tiger" /></label>
          <button type="button" className="avx-ref-save" onClick={submit} disabled={busy || !customer || (!text.trim() && !summary.trim())}>{busy ? 'Adding…' : 'Add reference'}</button>
        </div>
      </div>
    </div>
  );
}

export function ReferenceView({ category, onCategory, onViewArtwork, studio }) {
  const today = toIsoDate(shopNow());
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [orderType, setOrderType] = useState('');
  const [status, setStatus] = useState('');
  const [entity, setEntity] = useState('');
  const [who, setWho] = useState('');
  const [refType, setRefType] = useState('');
  const [span, setSpan] = useState('all');
  const [from, setFrom] = useState(`${today.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);
  const [asc, setAsc] = useState(false);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(5);
  const [picked, setPicked] = useState(new Set());
  const [activeKey, setActiveKey] = useState('');
  const [adding, setAdding] = useState(false);
  const [more, setMore] = useState(false);
  const { cursor, connected } = useVaultLive();
  useEffect(() => { const t = window.setTimeout(() => { setQ(search.trim()); setPage(1); }, 300); return () => window.clearTimeout(t); }, [search]);

  const range = useMemo(() => spanRange(span, from, to, today), [span, from, to, today]);
  const base = useMemo(() => ({ search: q || undefined, entity_search: entity || undefined, entity_kind: who || undefined, from: range.from, to: range.to }), [q, entity, who, range]);
  const params = useMemo(() => ({ ...base, order_type: orderType || undefined, status: status || undefined, ref_type: refType || undefined, sort: asc ? 'added_asc' : 'added_desc', page, limit }),
    [base, orderType, status, refType, asc, page, limit]);
  const list = useLoad(() => listReferences(params), [JSON.stringify(params)]);
  const stats = useLoad(() => viewStats(base), [JSON.stringify(base)]);
  const rows = list.data?.rows ?? [];
  const total = Number(list.data?.total ?? 0);
  const pages = Math.max(1, Math.ceil(total / limit));
  const active = rows.find(r => refKey(r) === activeKey);
  const allTicked = rows.length > 0 && rows.every(r => picked.has(refKey(r)));
  const tick = k => setPicked(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const pick = c => { onCategory(c); setPage(1); };
  const clear = () => { setSearch(''); setQ(''); setOrderType(''); setStatus(''); setEntity(''); setWho(''); setRefType(''); setSpan('all'); setFrom(`${today.slice(0, 4)}-01-01`); setTo(today); setPage(1); };
  const asAsset = r => (r && r.asset_id ? { ...r, id: r.asset_id } : undefined);
  const tickedFiles = rows.filter(r => picked.has(refKey(r)) && r.kind === 'file').map(asAsset);
  const viewStudio = { ...studio, selection: tickedFiles, onDone: () => setPicked(new Set()) };

  return (
    <div className={cn('avx', active && 'with-panel')}>
      <div className="avx-main">
        <CommandBar search={search} onSearch={setSearch} connected={connected} watching={cursor?.watching} studio={viewStudio}
          target={tickedFiles[0] || asAsset(active)} exportCsv={() => saveCsv({ ...base, category: 'reference' })} />

        <div className="avx-daterow">
          <b>Date Range</b>
          <label className="avx-chip avx-chip-sel on-soft"><Calendar size={16} />
            <select value={span} onChange={e => { setSpan(e.target.value); setPage(1); }} aria-label="Date range">{SPANS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select><ChevronDown size={15} />
          </label>
          <label className="avx-datein"><b>From</b><span><Calendar size={16} /><input type="date" onClick={openPicker} value={span === 'custom' ? from : range.from || ''} disabled={span !== 'custom'} max={to || undefined}
            onChange={e => { setFrom(e.target.value); setPage(1); }} aria-label="From" /><em>{span === 'all' ? 'Beginning' : shownDate(span === 'custom' ? from : range.from)}</em></span></label>
          <label className="avx-datein"><b>To</b><span><Calendar size={16} /><input type="date" onClick={openPicker} value={span === 'custom' ? to : range.to || ''} disabled={span !== 'custom'} min={from || undefined}
            onChange={e => { setTo(e.target.value); setPage(1); }} aria-label="To" /><em>{shownDate(span === 'all' ? today : span === 'custom' ? to : range.to)}</em></span></label>
        </div>

        <CategoryCards stats={stats.data || {}} category={category} onPick={pick} layout="row" />
        <CategoryTabs category={category} onPick={pick} />

        <div className="avx-filters">
          <label><span>Order Type</span><span className="avx-sel"><select value={orderType} onChange={e => { setOrderType(e.target.value); setPage(1); }} aria-label="Order type">
            <option value="">All Order Types</option><option value="dtf">DTF Transfers</option><option value="apparel">Custom Apparel</option><option value="gangsheet">Gangsheet</option></select><ChevronDown size={15} /></span></label>
          <label><span>Status</span><span className="avx-sel"><select value={status} onChange={e => { setStatus(e.target.value); setPage(1); }} aria-label="Status">
            <option value="">All Statuses</option>{STATUSES.map(s => <option key={s}>{s}</option>)}</select><ChevronDown size={15} /></span></label>
          <div className="avx-field"><span>Lead / Customer</span><EntityPicker boxed filters={{ category: 'reference', search: q || undefined, from: range.from, to: range.to }} value={entity} onChange={v => { setEntity(v); setPage(1); }}
            kind={who} onKind={k => { setWho(k); setPage(1); }} /></div>
          <label><span>Reference Type</span><span className="avx-sel"><select value={refType} onChange={e => { setRefType(e.target.value); setPage(1); }} aria-label="Reference type">
            <option value="">All types</option>{TYPES.map(t => <option key={t} value={t}>{REF_TYPE_LABEL[t]}</option>)}</select><ChevronDown size={15} /></span></label>
          <button type="button" className={cn('avx-link', more && 'on')} onClick={() => setMore(v => !v)} aria-expanded={more}><SlidersHorizontal size={17} />More Filters</button>
          <button type="button" className="avx-link" onClick={clear}><RefreshCw size={16} />Clear Filters</button>
          <button type="button" className="avx-link strong" onClick={() => setAdding(true)}><Plus size={17} />New Reference</button>
        </div>
        {more && <div className="avx-more">
          <label><span>Date from</span><input className="avx-in" type="date" value={span === 'custom' ? from : ''} onChange={e => { setSpan('custom'); setFrom(e.target.value); setPage(1); }} /></label>
          <label><span>Date to</span><input className="avx-in" type="date" value={span === 'custom' ? to : ''} onChange={e => { setSpan('custom'); setTo(e.target.value); setPage(1); }} /></label>
        </div>}

        <div className="avx-tablecard">
          <div className="avx-scroll">
            <table className="avx-table fnl ref">
              <thead><tr>
                <th className="c-ck"><input type="checkbox" checked={allTicked} onChange={() => setPicked(allTicked ? new Set() : new Set(rows.map(refKey)))} aria-label="Select this page" /></th>
                <th><button type="button" className="avx-sort" onClick={() => { setAsc(v => !v); setPage(1); }} aria-label="Sort by added on">Added On {asc ? <ChevronUp size={13} /> : <ChevronDown size={13} />}</button></th>
                <th>Thumbnail</th><th>Lead / Customer</th><th>Reference ID</th><th>Reference Type</th><th>Reference Summary</th><th>Design Themes</th><th className="c-act">Actions</th>
              </tr></thead>
              <tbody>
                {list.isLoading && Array.from({ length: 4 }).map((_, i) => <tr key={i} className="avx-skel"><td colSpan={9}><span /></td></tr>)}
                {!list.isLoading && list.isError && <tr><td colSpan={9}><div className="avx-empty"><b>References could not be loaded</b><span>{list.error?.message}</span><button type="button" onClick={() => list.refetch()}>Retry</button></div></td></tr>}
                {!list.isLoading && !list.isError && !rows.length && <tr><td colSpan={9}><div className="avx-empty"><Images size={32} /><b>No references found</b><span>No references match the selected filters.</span><button type="button" onClick={clear}>Clear filters</button></div></td></tr>}
                {!list.isError && rows.map(r => { const k = refKey(r); return (
                  <tr key={k} className={cn(activeKey === k && 'is-active', picked.has(k) && 'is-ticked')} onClick={() => setActiveKey(k)} tabIndex={0} onKeyDown={e => { if (e.key === 'Enter') setActiveKey(k); }}>
                    <td className="c-ck" onClick={e => e.stopPropagation()}><input type="checkbox" checked={picked.has(k)} onChange={() => tick(k)} aria-label={`Select ${r.reference_code}`} /></td>
                    <td className="c-date two" data-label="Added on">{fmtDateTime(r.added_at)}</td>
                    <td className="c-thumb"><div className={cn('avx-thumb', r.kind === 'text' && 'blank')}>{r.kind === 'file' ? <Thumb asset={asAsset(r)} /> : <span>—</span>}</div></td>
                    <td className="c-name" data-label="Customer"><strong>{r.entity_name || 'Unlinked'}</strong></td>
                    <td className="c-id" data-label="Reference ID"><span>{r.reference_code}</span></td>
                    <td className="wrap" data-label="Reference type">{REF_TYPE_LABEL[r.ref_type] || '—'}</td>
                    <td className="wrap" data-label="Summary">{r.summary || '—'}</td>
                    <td className="wrap" data-label="Design themes">{r.themes?.length ? r.themes.join(', ') : '—'}</td>
                    <td className="c-act" onClick={e => e.stopPropagation()}>
                      <button type="button" className="avx-dots" aria-label="Open details" onClick={() => setActiveKey(k)}>⋯</button>
                      {r.kind === 'file' && <button type="button" className="avx-dots" aria-label="Download file" title="Download" onClick={() => downloadAsset(asAsset(r)).catch(e => toast.error(e.message || 'Download failed'))}>↓</button>}
                    </td>
                  </tr>); })}
              </tbody>
            </table>
          </div>
          <Pager page={page} pages={pages} total={total} limit={limit} noun="references" onPage={setPage} onLimit={n => { setLimit(n); setPage(1); }} />
        </div>
      </div>
      {active && <ReferencePanel row={active} onClose={() => setActiveKey('')} onViewArtwork={onViewArtwork} />}
      {adding && <NewReference onClose={() => setAdding(false)} onDone={() => { setAdding(false); refreshVault(); }} />}
    </div>
  );
}
