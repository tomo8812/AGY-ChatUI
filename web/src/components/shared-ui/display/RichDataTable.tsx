import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {useVirtualizer} from '@tanstack/react-virtual';
import type { RichCellObject, RichPrimitive, RichDisplayNode, RichSourceEntry } from '../../../../../shared/rich-schema';
import { richComparisonRowId } from '../../../../../shared/rich-schema';
import { formatRichSource, text } from '../runtime';
import { ChevronIcon, CloseIcon, SearchIcon } from '../../Icons';
import { RichBadge, toneClass } from './RichBadge';
import { formatDisplayDate, parseDisplayDate } from './formatDate';
import './rich-data-table.css';
type Node = Extract<RichDisplayNode,{type:'data_table'}>;
type Row=Record<string,RichPrimitive|RichCellObject>;
function cellValue(c:RichPrimitive|RichCellObject|undefined):RichPrimitive|undefined{
  return c!==null&&typeof c==='object' ? c.value : c;
}
function cellText(c:RichPrimitive|RichCellObject|undefined,column:Node['columns'][number]){
  const v=cellValue(c);
  if(v==null)return column.missingLabel??'—';
  if(column.format==='date'&&(typeof v==='string'||typeof v==='number')){
    const date=parseDisplayDate(v);
    if(Number.isFinite(date))return formatDisplayDate(date)+(column.unit??'');
  }
  if(typeof v==='number'&&Number.isFinite(v)){
    if(column.format==='percent')return new Intl.NumberFormat(undefined,{style:'percent',maximumFractionDigits:2}).format(v);
    if(column.format==='currency'){
      try{return new Intl.NumberFormat(undefined,{style:'currency',currency:column.unit??'JPY'}).format(v)}catch{}
    }
    if(column.format==='number')return new Intl.NumberFormat().format(v)+(column.unit??'');
  }
  return text(v)+(column.unit&&column.format!=='currency'?column.unit:'');
}
type Column = Node['columns'][number];
type Sort = { key: string; desc: boolean };
const COMPARE_LIMIT = 3;

function formatCell(column: Column, cell: Row[string] | undefined, sources?: ReadonlyArray<RichSourceEntry>) {
  const meta = cell !== null && typeof cell === 'object' ? cell : undefined;
  const metaText = meta
    ? [meta.missingReason, formatRichSource(sources, meta.sourceId, meta.asOf, meta.fetchedAt)].filter(Boolean).join(' · ')
    : '';
  const label = cellText(cell, column);
  return {
    content: column.format === 'badge' && cellValue(cell) != null
      ? <RichBadge tone={meta?.tone}>{label}</RichBadge>
      : <span className={toneClass(meta?.tone)}>{label}</span>,
    metadata: metaText ? <small className="rich-cell-meta">{metaText}</small> : null,
  };
}

function compareValueIsEqual(cells: readonly (Row[string] | undefined)[]) {
  const initial = cellValue(cells[0]);
  return initial != null && cells.every(cell => cellValue(cell) === initial);
}
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const normalizeSearch = (value: string) => value.normalize('NFKC').toLocaleLowerCase();
const formatCount = new Intl.NumberFormat('ja-JP').format;

function sortValue(cell: Row[string] | undefined, column: Column): { rank: number; value: number | string } {
  const value = cellValue(cell);
  if (value == null) return { rank: 2, value: '' };
  if (column.format === 'date') {
    const timestamp = typeof value === 'string' || typeof value === 'number' ? parseDisplayDate(value) : NaN;
    if (Number.isFinite(timestamp)) return { rank: 0, value: timestamp };
    return { rank: 1, value: String(value) };
  }
  if (column.format === 'text' || column.format === 'badge') return { rank: 0, value: String(value) };
  if (typeof value === 'string' && (column.format === 'number' || column.format === 'currency' || column.format === 'percent')) {
    const decimal = value.trim();
    if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(decimal) && Number.isFinite(Number(decimal))) {
      return { rank: 0, value: Number(decimal) };
    }
  }
  if (typeof value === 'number') return { rank: 0, value };
  if (typeof value === 'boolean') return { rank: 0, value: Number(value) };
  return { rank: 1, value };
}

export function RichDataTable({ node, rows, sources, selectedRowIndex, onSelect }: {
  node: Node;
  rows: Row[];
  sources?: ReadonlyArray<RichSourceEntry>;
  selectedRowIndex?: number;
  onSelect?: (row: Row, index: number) => void;
}) {
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<Sort | null>(null);
  const [page, setPage] = useState(0);
  const searchInput = useRef<HTMLInputElement>(null);
  const pageSize = Math.max(1, Math.min(200, Math.floor(node.pageSize ?? 50)));
  const sortableColumn = useMemo(() => node.columns.find(column =>
    column.key === sort?.key && (node.sortable || column.sortable)
  ), [node.columns, node.sortable, sort]);
  const terms = useMemo(() => node.searchable ? normalizeSearch(search).trim().split(/\s+/).filter(Boolean) : [],
    [node.searchable, search]);
  const entries = useMemo(() => rows.map((row, index) => ({ row, index })), [rows]);
  const [comparison, setComparison] = useState<{ key?: string; ids: string[] }>({ ids: [] });
  const [differencesOnly, setDifferencesOnly] = useState(false);
  const compareSummary = useRef<HTMLSpanElement>(null);
  const compareKey = node.compareBy;
  const compareRows = useMemo(() => {
    if (!compareKey) return undefined;
    const ids = new Map<string, typeof entries[number]>();
    for (const entry of entries) {
      const id = richComparisonRowId(entry.row, compareKey);
      if (id === undefined || ids.has(id)) return undefined;
      ids.set(id, entry);
    }
    return ids;
  }, [compareKey, entries]);
  const pickedIds = useMemo(() => comparison.key === compareKey
    ? comparison.ids.filter(id => compareRows?.has(id)) : [], [comparison, compareKey, compareRows]);
  useLayoutEffect(() => {
    if (comparison.key !== compareKey || pickedIds.length !== comparison.ids.length) {
      setComparison({ key: compareKey, ids: pickedIds });
    }
  }, [comparison, compareKey, pickedIds]);
  const firstColumn = node.columns[0];
  const comparisonTitle = (entry: typeof entries[number]) => firstColumn &&
    cellValue(entry.row[firstColumn.key]) != null ? cellText(entry.row[firstColumn.key], firstColumn) : '行 ' + formatCount(entry.index + 1);
  const pickedRows = pickedIds.map(id => compareRows!.get(id)!);
  const compareColumns = differencesOnly && pickedRows.length > 1
    ? node.columns.filter(column => !compareValueIsEqual(pickedRows.map(entry => entry.row[column.key])))
    : node.columns;
  const searching = terms.length > 0;
  const searchIndex = useMemo(() => searching ? entries.map(({ row }) => node.columns.map(column => {
    const cell = row[column.key];
    return normalizeSearch(cellText(cell, column) + ' ' + (cellValue(cell) ?? ''));
  })) : null, [searching, entries, node.columns]);
  const ordered = useMemo(() => {
    const filtered = searchIndex ? entries.filter(({ index }) =>
      terms.every(term => searchIndex[index].some(cell => cell.includes(term)))
    ) : entries;
    if (!sort || !sortableColumn) return filtered;
    return filtered.map(entry => ({ entry, sortKey: sortValue(entry.row[sortableColumn.key], sortableColumn) }))
      .sort((a, b) => {
        // Missing and malformed values remain last regardless of direction.
        if (a.sortKey.rank !== b.sortKey.rank) return a.sortKey.rank - b.sortKey.rank;
        const av = a.sortKey.value, bv = b.sortKey.value;
        const result = typeof av === 'number' && typeof bv === 'number'
          ? av - bv
          : collator.compare(String(av), String(bv));
        return (sort.desc ? -result : result) || a.entry.index - b.entry.index;
      }).map(({ entry }) => entry);
  }, [entries, terms, searchIndex, sort, sortableColumn]);
  const pageCount = Math.max(1, Math.ceil(ordered.length / pageSize));
  const current = Math.min(page, pageCount - 1);
  // Commit a clamp so a vanished page does not come back by surprise on future updates.
  useLayoutEffect(() => { if (page !== current) setPage(current); }, [page, current]);
  const first = current * pageSize;
  const visibleRows = useMemo(() => ordered.slice(first, first + pageSize), [ordered, first, pageSize]);
  const canSelect = Boolean(onSelect);
  const rowNames = useMemo(() => {
    const firstColumn = node.columns[0];
    if (!canSelect || !firstColumn) return null;
    const names = rows.map(row => cellText(row[firstColumn.key], firstColumn));
    const counts = new Map<string, number>();
    for (const name of names) {
      const key = normalizeSearch(name).trim();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return names.map((name, index) => (counts.get(normalizeSearch(name).trim()) ?? 0) > 1
      ? `${name || '行'}（元の${formatCount(index + 1)}行目）の行を選択`
      : `${name || formatCount(index + 1)} の行を選択`);
  }, [rows, node.columns, canSelect]);
  const selectedPosition = selectedRowIndex === undefined ? undefined : ordered.findIndex(entry => entry.index === selectedRowIndex);
  const hiddenSelection = selectedPosition === -1 ? '選択した行は絞り込み条件の外にあります。'
    : selectedPosition !== undefined && (selectedPosition < first || selectedPosition >= first + visibleRows.length)
      ? '選択した行は別のページにあります。' : '';
  const scroll = useRef<HTMLDivElement>(null), header = useRef<HTMLTableSectionElement>(null);
  const [headerHeight, setHeaderHeight] = useState(36);
  const [hasHorizontalOverflow, setHorizontalOverflow] = useState(false);
  const [hasVerticalOverflow, setVerticalOverflow] = useState(false);
  const scrollHintId = useId();
  const virtual = visibleRows.length > 30;
  const rowVirtualizer = useVirtualizer({
    count: visibleRows.length, enabled: virtual, getScrollElement: () => scroll.current,
    estimateSize: () => 48, overscan: 6, scrollMargin: headerHeight,
    getItemKey: index => visibleRows[index]?.index ?? index,
  });
  useLayoutEffect(() => {
    const el = header.current;
    const viewport = scroll.current;
    if (!el || !viewport) return;
    const measure = () => {
      setHeaderHeight(el.offsetHeight);
      setHorizontalOverflow(viewport.scrollWidth > viewport.clientWidth + 1);
      setVerticalOverflow(viewport.scrollHeight > viewport.clientHeight + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(viewport);
    const table = el.closest('table');
    if (table) observer.observe(table);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => { if (scroll.current) scroll.current.scrollTop = 0; }, [search, sort, current]);
  const items = virtual ? rowVirtualizer.getVirtualItems() : [];
  const top = items.length ? Math.max(0, items[0].start - headerHeight) : 0;
  const bottom = items.length ? Math.max(0, rowVirtualizer.getTotalSize() - (items.at(-1)!.end - headerHeight)) : 0;
  const renderRows = virtual
    ? items.map(item => ({ entry: visibleRows[item.index], position: item.index }))
    : visibleRows.map((entry, position) => ({ entry, position }));
  const setQuery = (value: string) => { setSearch(value); setPage(0); };
  const changeSort = (key: string) => {
    setSort(previous => previous?.key !== key ? { key, desc: false } : previous.desc ? null : { key, desc: true });
    setPage(0);
  };
  const total = formatCount(ordered.length);
  const start = formatCount(first + 1);
  const end = formatCount(first + visibleRows.length);
  const result = pageCount === 1 || !ordered.length
    ? `${total} 件`
    : start === end ? `${total} 件中 ${start} 件目` : `${total} 件中 ${start}–${end} 件`;
  const hasResultSummary = node.searchable || rows.length > pageSize;
  const scrollable = hasHorizontalOverflow || hasVerticalOverflow;
  const bodyColumns = node.columns.length + Number(Boolean(compareRows));
  return <div className="rich-data-table">
    {node.searchable && <div className="rich-table-toolbar"><div className="rich-table-search">
        <label className="field rich-table-search-box">
          <span className="rich-table-search-icon" aria-hidden="true"><SearchIcon size={15} /></span>
          <span className="rich-visually-hidden">表を検索</span>
          <input type="search" ref={searchInput} value={search} placeholder="表を検索" onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key !== 'Enter') return;
              event.stopPropagation();
              // Let an IME commit its candidate, but do not let an ordinary
              // search keystroke submit an enclosing Rich form.
              if (!event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) event.preventDefault();
            }} />
        </label>
        {search && <button type="button" className="btn btn-ghost btn-xs rich-table-clear" aria-label="検索をクリア"
          onClick={() => { setQuery(''); searchInput.current?.focus(); }}><CloseIcon size={15} /></button>}
      </div></div>}
    {hasHorizontalOverflow && <div id={scrollHintId} className="rich-table-scroll-hint">
      <span className="rich-table-hint-icon" aria-hidden="true"><ChevronIcon size={12} dir="left" /><ChevronIcon size={12} dir="right" /></span>
      横にスクロールすると全列を表示できます
    </div>}
    <div className="rich-table-scroll" data-message-scroll-axes="both" ref={scroll} tabIndex={scrollable ? 0 : undefined}
      role={scrollable ? 'region' : undefined} aria-label={scrollable ? '表のスクロール領域' : undefined}
      aria-describedby={hasHorizontalOverflow ? scrollHintId : undefined}>
      <table className={virtual ? 'rich-virtual-table' : undefined} aria-rowcount={visibleRows.length + 1}
        style={virtual ? { tableLayout: 'fixed', minWidth: bodyColumns * 125 } : undefined}>
        <thead ref={header}><tr>{compareRows && <th scope="col" className="rich-table-compare-mark">比較</th>}{node.columns.map(column => {
          const activeSort = sortableColumn?.key === column.key ? sort : null;
          return <th key={column.key} scope="col" data-align={column.align} style={{ textAlign: column.align }}
            aria-sort={activeSort ? activeSort.desc ? 'descending' : 'ascending' : undefined}>
            {node.sortable || column.sortable
              ? <button type="button" className="btn btn-ghost btn-xs rich-table-sort" onClick={() => changeSort(column.key)}>
                {column.label}<span className="rich-table-sort-icon" aria-hidden="true">
                  {activeSort ? <ChevronIcon size={12} dir={activeSort.desc ? 'down' : 'up'} />
                    : <span className="rich-table-sort-pair"><ChevronIcon size={10} dir="up" /><ChevronIcon size={10} dir="down" /></span>}
                </span>
              </button>
              : column.label}
          </th>;
        })}</tr></thead>
        <tbody>
          {virtual && top > 0 && <tr aria-hidden="true"><td colSpan={bodyColumns} className="rich-table-spacer" style={{ height: top }} /></tr>}
          {renderRows.map(({ entry: { row, index }, position }) => <tr key={index} data-index={position}
            aria-rowindex={position + 2} ref={virtual ? rowVirtualizer.measureElement : undefined}
            data-selectable={Boolean(onSelect) || undefined}
            data-selected={selectedRowIndex === index || undefined}
            onClick={onSelect ? () => onSelect(row, index) : undefined}>
            {compareRows && (() => {
              const id = richComparisonRowId(row, compareKey!)!;
              const checked = pickedIds.includes(id);
              return <td className="rich-table-compare-mark" onClick={event => event.stopPropagation()}>
                <label className="rich-table-compare-pick">
                  <input type="checkbox" aria-label={`${comparisonTitle({ row, index })}（元の${formatCount(index + 1)}行目）を比較`}
                    checked={checked} disabled={!checked && pickedIds.length >= COMPARE_LIMIT}
                    onChange={event => setComparison({ key: compareKey, ids: event.currentTarget.checked
                      ? [...pickedIds, id].slice(0, COMPARE_LIMIT) : pickedIds.filter(picked => picked !== id) })} />
                </label>
              </td>;
            })()}
            {node.columns.map((column, columnIndex) => {
              const { content: cellContent, metadata } = formatCell(column, row[column.key], sources);
              return <td key={column.key} style={{ textAlign: column.align }}>
                {columnIndex === 0 && onSelect
                  ? <button type="button" className="rich-table-row-select"
                    aria-label={rowNames?.[index]}
                    aria-pressed={node.selectedRowBind ? selectedRowIndex === index : undefined}
                    onClick={event => { event.stopPropagation(); onSelect(row, index); }}>{cellContent}</button>
                  : cellContent}
                {metadata}
              </td>;
            })}
          </tr>)}
          {virtual && bottom > 0 && <tr aria-hidden="true"><td colSpan={bodyColumns} className="rich-table-spacer" style={{ height: bottom }} /></tr>}
        </tbody>
      </table>
      {!ordered.length && <p className="rich-table-empty" role={node.searchable ? undefined : 'status'}>
        {terms.length ? '検索条件に一致する行がありません。' : '表示できるデータがありません。'}
      </p>}
    </div>
    {(hasResultSummary || hiddenSelection) && <footer className="rich-table-footer">
      <span role="status" className="rich-table-result">
        <span className="rich-table-count">{result}{terms.length ? `（全 ${formatCount(rows.length)} 件）` : ''}</span>
        {hiddenSelection && <span className="rich-table-selection-note">{hiddenSelection}</span>}
      </span>
      {pageCount > 1 && <nav className="rich-table-page" aria-label="表のページ">
        <button type="button" className="btn btn-ghost btn-xs" aria-label="前へ" aria-disabled={current === 0}
          onClick={() => { if (current > 0) setPage(current - 1); }}><ChevronIcon size={16} dir="left" /></button>
        <span>{formatCount(current + 1)} / {formatCount(pageCount)} ページ</span>
        <button type="button" className="btn btn-ghost btn-xs" aria-label="次へ" aria-disabled={current + 1 === pageCount}
          onClick={() => { if (current + 1 < pageCount) setPage(current + 1); }}><ChevronIcon size={16} dir="right" /></button>
      </nav>}
    </footer>}
    {compareRows && <section className="rich-table-comparison" aria-label="行の比較">
      <div className="rich-table-comparison-controls">
        <span role="status" ref={compareSummary} tabIndex={-1}>{pickedRows.length} / {COMPARE_LIMIT} 件を選択{pickedRows.length < 2 ? '（比較には2件以上必要です）' : ''}</span>
        {pickedRows.length > 0 && <button type="button" className="btn btn-ghost btn-xs"
          onClick={() => {
            compareSummary.current?.focus({ preventScroll: true });
            setComparison({ key: compareKey, ids: [] });
          }}>比較を解除</button>}
      </div>
      {pickedRows.length > 1 && <>
        <label className="rich-table-differences">
          <input type="checkbox" checked={differencesOnly} onChange={event => setDifferencesOnly(event.currentTarget.checked)} />
          違いだけ表示
        </label>
        {compareColumns.length > 0 ? <div className="rich-table-comparison-scroll" tabIndex={0}
          role="region" aria-label="選択した行の比較表" data-message-scroll-axes="x">
          <table>
            <thead><tr><th scope="col">項目</th>{pickedRows.map((entry, index) =>
              <th key={pickedIds[index]} scope="col">
                {comparisonTitle(entry)}
                <button type="button" className="btn btn-ghost btn-xs"
                  aria-label={comparisonTitle(entry) + '（元の' + formatCount(entry.index + 1) + '行目）を比較から外す'}
                  onClick={() => {
                    compareSummary.current?.focus({ preventScroll: true });
                    setComparison({ key: compareKey, ids: pickedIds.filter(id => id !== pickedIds[index]) });
                  }}><CloseIcon size={14} /></button>
              </th>)}</tr></thead>
            <tbody>{compareColumns.map(column => <tr key={column.key}><th scope="row">{column.label}</th>
              {pickedRows.map((entry, index) => {
                const cell = formatCell(column, entry.row[column.key], sources);
                return <td key={pickedIds[index]}>{cell.content}{cell.metadata}</td>;
              })}</tr>)}</tbody>
          </table>
        </div> : <p role="status" className="rich-table-empty">異なる項目はありません。</p>}
      </>}
    </section>}
  </div>;
}
