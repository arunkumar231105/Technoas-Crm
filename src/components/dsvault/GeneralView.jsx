import React, { useEffect, useMemo, useState } from 'react';
import { Archive, Calendar, Check, ChevronDown, Images, RefreshCw, SlidersHorizontal } from './icons';
import { assetCode, extOf, fileTypeOf, fmtDateTime, listView, orderTypeLabel, shopNow, shownDate, statusLabel, statusTone, statusValue, toIsoDate, viewStats } from './vaultKit';
import {
  CategoryCards, CategoryTabs, CommandBar, EntityPicker, FacetFilters, Pager, RowMenu, StudioPicked, Thumb, MarkBar, MarkCell, bulkChange, cn, saveCsv, useLoad, useVaultLive, openPicker} from './vaultShared';
import { VaultPanel } from './VaultPanel';

/** All Assets, ported from Printshop's GeneralView.tsx. */
const STATUSES = ['Added', 'Ready to Send', 'Sent to Customer', 'Pending Approval', 'Changes Requested', 'Finalized',
  'Production Ready', 'Sent to Design Studio', 'Sent to AI Studio', 'Sent to Smart Studio', 'Archived'];
const PERIODS = ['Daily', 'Weekly', 'Monthly', 'Custom'];

export function periodRange(p, today = shopNow()) {
  const iso = toIsoDate;
  if (p === 'Daily') return { from: iso(today), to: iso(today) };
  if (p === 'Weekly') { const s = new Date(today); s.setDate(today.getDate() - 6); return { from: iso(s), to: iso(today) }; }
  if (p === 'Monthly') return { from: iso(new Date(today.getFullYear(), today.getMonth(), 1)), to: iso(today) };
  return { from: '', to: '' };
}

export function GeneralView({ category, onCategory, seed, studio }) {
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [orderType, setOrderType] = useState('');
  const [status, setStatus] = useState('');
  const [entity, setEntity] = useState('');
  const [who, setWho] = useState('');
  // Customer and folder are kept by VaultScreen: they survive switching views and tell Upload where to file.
  const customer = studio.customer || ''; const setCustomer = studio.setCustomer;
  const folder = studio.folder || ''; const setFolder = studio.setFolder;
  const [period, setPeriod] = useState('Custom');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [qa, setQa] = useState('');
  const [ready, setReady] = useState('');
  const [more, setMore] = useState(Boolean(studio.customer));
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [picked, setPicked] = useState(new Set());
  const [active, setActive] = useState(null);
  const { cursor, connected } = useVaultLive();
  useEffect(() => { const t = window.setTimeout(() => { setQ(search.trim()); setPage(1); }, 300); return () => window.clearTimeout(t); }, [search]);
  useEffect(() => { if (seed?.id) setSearch(seed.search); }, [seed?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const filters = useMemo(() => ({
    search: q || undefined, order_type: orderType || undefined, status: status ? statusValue(status) : undefined, from: from || undefined, to: to || undefined,
    entity_search: entity || undefined, entity_kind: who || undefined, qa: qa || undefined, ready: ready || undefined,
    entity_key: customer || undefined, folder: folder || undefined,
  }), [q, orderType, status, from, to, entity, who, qa, ready, customer, folder]);
  const params = useMemo(() => ({ ...filters, category: category || undefined, page, limit }), [filters, category, page, limit]);
  const list = useLoad(() => listView(params), [JSON.stringify(params)]);
  const stats = useLoad(() => viewStats(filters), [JSON.stringify(filters)]);
  const rows = list.data?.rows ?? [];
  const total = Number(list.data?.total ?? 0);
  const pages = Math.max(1, Math.ceil(total / limit));
  const shownActive = active && (rows.find(r => r.id === active.id) || active);
  const allTicked = rows.length > 0 && rows.every(r => picked.has(r.id));
  const tick = id => setPicked(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const ticked = rows.filter(r => picked.has(r.id));
  const viewStudio = { ...studio, selection: ticked, onDone: () => setPicked(new Set()) };

  const applyPeriod = p => { const r = periodRange(p); setPeriod(p); setFrom(r.from); setTo(r.to); setPage(1); };
  const clear = () => {
    setSearch(''); setQ(''); onCategory(''); setOrderType(''); setStatus(''); setEntity(''); setWho(''); setCustomer(''); setFolder(''); setFrom(''); setTo(''); setQa(''); setReady('');
    setPeriod('Custom'); setPage(1);
  };
  const pick = c => { onCategory(c); setPage(1); };
  const change = async body => { if (await bulkChange(ticked.map(t => t.id), body)) setPicked(new Set()); };

  return (
    <div className={cn('avx', shownActive && 'with-panel')}>
      <div className="avx-main">
        <CommandBar search={search} onSearch={setSearch} connected={connected} watching={cursor?.watching} studio={viewStudio}
          target={ticked[0] || shownActive} exportCsv={() => saveCsv(params)} />
        <MarkBar ticked={ticked} studio={viewStudio} onClear={() => setPicked(new Set())} />

        <div className="avx-periods-row">
          <div className="avx-periods" role="tablist" aria-label="Period">
            {PERIODS.map(p => <button key={p} type="button" role="tab" aria-selected={period === p} className={period === p ? 'on' : ''} onClick={() => applyPeriod(p)}>{p}</button>)}
          </div>
          {/* From / To on show (owner, 22 Nov 2026): pick a span and every list, count and the customer dropdown follow it. */}
          <div className="avx-dates">
            <label className="avx-datein"><b>From</b><span><Calendar size={16} /><input type="date" onClick={openPicker} value={from} max={to || undefined} onChange={e => { setFrom(e.target.value); setPeriod('Custom'); setPage(1); }} aria-label="From" /><em>{from ? shownDate(from) : 'Any date'}</em></span></label>
            <label className="avx-datein"><b>To</b><span><Calendar size={16} /><input type="date" onClick={openPicker} value={to} min={from || undefined} onChange={e => { setTo(e.target.value); setPeriod('Custom'); setPage(1); }} aria-label="To" /><em>{to ? shownDate(to) : 'Any date'}</em></span></label>
          </div>
        </div>

        <CategoryCards stats={stats.data || {}} category={category} onPick={pick} layout="grid" />

        <div className="avx-filters">
          <label><span>ORDER TYPE</span><span className="avx-sel"><select value={orderType} onChange={e => { setOrderType(e.target.value); setPage(1); }} aria-label="Order type">
            <option value="">All Order Types</option><option value="dtf">DTF Transfers</option><option value="apparel">Custom Apparel</option><option value="gangsheet">Gangsheet</option></select><ChevronDown size={15} /></span></label>
          <label><span>STATUS</span><span className="avx-sel"><select value={status} onChange={e => { setStatus(e.target.value); setPage(1); }} aria-label="Status">
            <option value="">All Statuses</option>{STATUSES.map(s => <option key={s}>{s}</option>)}</select><ChevronDown size={15} /></span></label>
          <div className="avx-field"><span>LEAD / CUSTOMER</span><EntityPicker filters={{ ...filters, entity_search: undefined, entity_kind: undefined, entity_key: undefined, folder: undefined, category: category || undefined }} value={entity} onChange={v => { setEntity(v); setPage(1); }}
            kind={who} onKind={k => { setWho(k); setPage(1); }} /></div>
          <button type="button" className={cn('avx-link', more && 'on')} aria-expanded={more} onClick={() => setMore(v => !v)}><SlidersHorizontal size={17} />More Filters</button>
          <button type="button" className="avx-link" onClick={clear}><RefreshCw size={16} />Clear Filters</button>
        </div>
        {more && <div className="avx-more">
          <FacetFilters filters={{ category: category || undefined }} customer={customer} folder={folder} onCustomer={k => { setCustomer(k); setFolder(''); setPage(1); }} onFolder={f => { setFolder(f); setPage(1); }} />
          <label><span>QA approved</span><span className="avx-sel"><select value={qa} onChange={e => { setQa(e.target.value); setPage(1); }}><option value="">All</option><option value="yes">Yes</option><option value="no">No</option></select><ChevronDown size={15} /></span></label>
          <label><span>Production ready</span><span className="avx-sel"><select value={ready} onChange={e => { setReady(e.target.value); setPage(1); }}><option value="">All</option><option value="yes">Yes</option><option value="no">No</option></select><ChevronDown size={15} /></span></label>
        </div>}

        <CategoryTabs category={category} onPick={pick} />

        <StudioPicked ticked={ticked} studio={viewStudio} onClear={() => setPicked(new Set())}>
          <button type="button" onClick={() => change({ status: 'Archived' })}><Archive size={15} />Move to Archive</button>
          <button type="button" onClick={() => change({ status: 'Approved', qa_approved: true })}><Check size={15} />Mark Finalized</button>
        </StudioPicked>

        <div className="avx-tablecard">
          <div className="avx-scroll">
            <table className="avx-table">
              <thead><tr>
                <th className="c-ck"><input type="checkbox" checked={allTicked} onChange={() => setPicked(allTicked ? new Set() : new Set(rows.map(r => r.id)))} aria-label="Select this page" /></th>
                <th>ADDED ON</th><th>THUMBNAIL</th><th>LEAD / CUSTOMER NAME</th><th>ORDER TYPE</th><th>ARTWORK ID</th><th>FORMAT</th><th>FILE TYPE</th><th>STATUS</th>{studio.editing && <th>MARK AS</th>}<th className="c-act">ACTION</th>
              </tr></thead>
              <tbody>
                {list.isLoading && Array.from({ length: 6 }).map((_, i) => <tr key={i} className="avx-skel"><td colSpan={11}><span /></td></tr>)}
                {!list.isLoading && list.isError && <tr><td colSpan={11}><div className="avx-empty"><b>Artwork data could not be loaded</b><span>{list.error?.message}</span><button type="button" onClick={() => list.refetch()}>Retry</button></div></td></tr>}
                {!list.isLoading && !list.isError && !rows.length && <tr><td colSpan={11}><div className="avx-empty"><Images size={32} /><b>No artwork assets found</b>
                  <span>{connected === false ? 'The vault cannot be reached from the Design Studio right now.' : 'No files match the selected filters.'}</span><button type="button" onClick={clear}>Clear filters</button></div></td></tr>}
                {!list.isError && rows.map(a => (
                  <tr key={a.id} className={cn(shownActive?.id === a.id && 'is-active')} onClick={() => setActive(a)} tabIndex={0} onKeyDown={e => { if (e.key === 'Enter') setActive(a); }}>
                    <td className="c-ck" onClick={e => e.stopPropagation()}><input type="checkbox" checked={picked.has(a.id)} onChange={() => tick(a.id)} aria-label={`Select ${a.file_name}`} /></td>
                    <td className="c-date" data-label="Added on">{fmtDateTime(a.source_modified_at || a.created_at)}</td>
                    <td className="c-thumb"><div className="avx-thumb"><Thumb asset={a} /></div></td>
                    <td className="c-name" data-label="Customer"><strong>{a.entity_name || 'Unlinked'}</strong></td>
                    <td data-label="Order type">{orderTypeLabel(a.order_type)}</td>
                    <td className="c-id" data-label="Artwork ID"><span>{assetCode(a)}</span></td>
                    <td data-label="Format">{extOf(a.file_name)}</td>
                    <td data-label="File type">{fileTypeOf(a)}</td>
                    <td data-label="Status"><span className={cn('avx-pill', statusTone(a.status))}>{statusLabel(a.status)}</span></td>
                    {studio.editing && <MarkCell a={a} studio={viewStudio} />}
                    <td className="c-act" onClick={e => e.stopPropagation()}><RowMenu a={a} studio={viewStudio} onOpen={setActive} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={page} pages={pages} total={total} limit={limit} noun="assets" sizes={[10, 20, 50, 100]} onPage={setPage} onLimit={n => { setLimit(n); setPage(1); }} />
        </div>
      </div>
      {shownActive && <VaultPanel asset={shownActive} studio={viewStudio} onClose={() => setActive(null)} onOpenAsset={id => setActive({ id, file_name: '', status: '' })} />}
    </div>
  );
}
