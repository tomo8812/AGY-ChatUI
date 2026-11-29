import crypto from 'node:crypto';
import { resolveRichChartPoint } from '../../../shared/rich-chart-display.js';
import type { RichBlockRecord, RichDocumentV1, RichNode } from '../../../shared/rich-schema.js';
import { targetSelectorSchema } from '../artifacts/target-selector-schema.js';
import { canonicalJson } from '../artifacts/idempotency-coordinator.js';
import type { TargetResolutionResult, TargetSelector } from '../artifacts/types.js';
import { evaluateRichExpr } from '../rich/rich-expr-evaluator.js';
import { compileRichDynamicPlan, evaluateRichDynamicState, mergeRichState, richTargetDisplayIdentity } from '../rich/rich-validator.js';
import { mapRichNodeChildren } from '../rich/rich-node-tree.js';

function sha256(val: unknown): string {
  const s = typeof val === 'string' ? val : canonicalJson(val);
  return crypto.createHash('sha256').update(s, 'utf8').digest('hex');
}

function findRichNodeById(root: RichNode, targetId: string, ancestors: Array<{ node: RichNode; slot: string }> = []): { node: RichNode; ancestors: typeof ancestors } | null {
  const candidates: Array<{ node: RichNode; ancestors: typeof ancestors }> = [];
  const visit = (node: RichNode, parents: typeof ancestors) => {
    if (candidates.length > 1) return;
    if (node.id === targetId) candidates.push({ node, ancestors: parents });
    mapRichNodeChildren(node, (child, slot) => {
      visit(child, [...parents, { node, slot }]);
      return child;
    });
  };
  visit(root, ancestors);
  return candidates.length === 1 ? candidates[0] : null;
}

/**
 * Resolves a TargetSelector against a RichBlockRecord enforcing strict PIN-02 safety:
 * - Same nodeId replaced by different nodeType or content -> fingerprint mismatch -> needs_review
 * - repeat array reordered (missing keyField / duplicate itemKey / item content changed / order changed) -> needs_review / stale
 */
export function resolveRichBlockTarget(block: RichBlockRecord, selector: TargetSelector,
  view: { state: Record<string, unknown>; theme: 'light' | 'dark' } = { state: {}, theme: 'light' },
  authorizedArtifactIds?: Set<string>,
  baseDocument?: RichDocumentV1,
): TargetResolutionResult {
  if (!targetSelectorSchema.safeParse(selector).success || selector.blockId !== block.id ||
      selector.baseRevision === undefined || selector.baseRevision > block.revision) {
    return { status: 'needs_review', reason: 'invalid_target_selector' };
  }
  const kind = selector.kind;
  const state = mergeRichState(block.document.state, view.state);
  const plan = compileRichDynamicPlan(block.document, undefined);
  const evaluation = evaluateRichDynamicState(plan, { state, theme: view.theme, authorizedArtifactIds });
  if (!evaluation.valid) return { status: 'needs_review', reason: 'rich_target_evaluation_failed' };
  const context = { state, computed: evaluation.computed, theme: view.theme };

  if (kind === 'rich_block') {
    const docHash = sha256(block.document);
    if (selector.expectedDocHash !== docHash) {
      return { status: 'needs_review', reason: 'rich_document_changed' };
    }
    const display = richTargetDisplayIdentity(plan, { title: block.document.title, root: block.document.root }, context);
    return { status: 'resolved', resolvedSnippet: JSON.stringify({ ...display, sources: block.document.sources ?? [] }) };
  }

  const targetId = selector.nodeId ?? selector.repeatNodeId ?? selector.chartNodeId ?? selector.tableNodeId;
  const target = typeof targetId === 'string' ? findRichNodeById(block.document.root, targetId) : null;
  if (target) {
    if (target.ancestors.some(({ node }) => node.repeat) || (target.node.repeat && kind !== 'rich_repeat_item')) {
      return { status: 'needs_review', reason: 'repeat_instance_required' };
    }
    const parents = target.ancestors.map(({ node }) => node);
    const visibility = kind === 'rich_repeat_item' ? parents : [...parents, target.node];
    if (visibility.some(node => node.visibleWhen && !evaluateRichExpr(node.visibleWhen, context))) {
      return { status: 'needs_review', reason: 'rich_target_hidden' };
    }
  }

  const displayIdentity = (doc: RichDocumentV1) => {
    if (!target || typeof targetId !== 'string') return null;
    const selected = doc === block.document ? target : findRichNodeById(doc.root, targetId);
    if (!selected) return null;
    const docPlan = doc === block.document ? plan : compileRichDynamicPlan(doc, undefined);
    const docState = doc === block.document ? state : mergeRichState(doc.state, view.state);
    const validation = doc === block.document ? evaluation
      : evaluateRichDynamicState(docPlan, { state: docState, theme: view.theme, authorizedArtifactIds });
    if (!validation.valid) return null;
    const ancestors = selected.ancestors.map(({ node, slot }) => {
      const { id, type, visibleWhen, repeat, layout } = node;
      const tabIndex = type === 'tabs' ? /^items\[(\d+)\]/.exec(slot) : null;
      const tab = tabIndex && node.type === 'tabs' ? node.items[Number(tabIndex[1])] : undefined;
      return { id, type, slot, visibleWhen, repeat, layout,
        ...(node.type === 'collapsible' ? { bind: node.bind, defaultOpen: node.defaultOpen } : {}),
        ...(node.type === 'tabs' ? { bind: node.bind, initialTab: node.items[0]?.id } : {}),
        ...(node.type === 'stack' ? { direction: node.direction } : {}),
        ...(node.type === 'responsive_box' ? { pc: node.pc, mobile: node.mobile } : {}),
        ...(tab ? { tab: { id: tab.id, label: tab.label } } : {}),
      };
    });
    const displayContext = { state: docState, computed: validation.computed, theme: view.theme };
    const repeat = selected.node.repeat;
    if (kind === 'rich_table_cell' && selected.node.type === 'data_table') {
      const { rows, columns, ...table } = selected.node;
      const column = columns.find(column => column.key === selector.col);
      if (!column) return null;
      const displayedRows = Array.isArray(rows) ? rows : evaluateRichExpr(rows.expr, displayContext);
      if (!Array.isArray(displayedRows)) return null;
      const cell = displayedRows[Number(selector.row)]?.[column.key] ?? null;
      return richTargetDisplayIdentity(docPlan, { table, column, cell, ancestors }, displayContext);
    }
    if (kind === 'rich_repeat_item' && repeat) {
      const items = evaluateRichExpr(repeat.itemsExpr, displayContext);
      const index = Number(selector.itemIndex);
      if (!Array.isArray(items) || index >= items.length) return null;
      const item = items[index];
      const instance = { ...displayContext, item, index, aliases: { [repeat.as]: item } };
      if (selected.node.visibleWhen && !evaluateRichExpr(selected.node.visibleWhen, instance)) return null;
      const { repeat: _repeat, ...template } = selected.node;
      return richTargetDisplayIdentity(docPlan, { template, repeat, ancestors }, instance);
    }
    return richTargetDisplayIdentity(docPlan, { node: selected.node, ancestors }, displayContext);
  };

  const displayFingerprint = (doc: RichDocumentV1) => {
    try {
      const identity = displayIdentity(doc);
      return identity === null ? null : sha256(identity);
    } catch {
      return null;
    }
  };

  const matchesDisplay = (current: string | null) => {
    if (!current || (selector.expectedDisplayFingerprint !== undefined && selector.expectedDisplayFingerprint !== current)) return false;
    return selector.baseRevision === block.revision || (baseDocument !== undefined && displayFingerprint(baseDocument) === current);
  };

  const currentDisplayFingerprint = () => displayFingerprint(block.document);

  if (kind === 'rich_node') {
    const node = target?.node;
    if (!node) return { status: 'stale', reason: 'rich_node_not_found' };
    const expectedType = selector.expectedNodeType;
    const expectedFp = selector.expectedNodeFingerprint;
    const currentFp = sha256(node);
    const displayFingerprint = currentDisplayFingerprint();
    if (node.type !== expectedType || currentFp !== expectedFp || !matchesDisplay(displayFingerprint)) {
      return { status: 'needs_review', reason: 'rich_node_replaced_or_modified' };
    }
    return { status: 'resolved', resolvedSnippet: JSON.stringify(displayIdentity(block.document)), resolvedRange: { displayFingerprint } };
  }

  if (kind === 'rich_repeat_item') {
    const repeatNode = target?.node;
    if (!repeatNode || !repeatNode.repeat) {
      return { status: 'stale', reason: 'repeat_node_not_found' };
    }
    const items = evaluateRichExpr(repeatNode.repeat.itemsExpr, context);
    if (!Array.isArray(items)) {
      return { status: 'stale', reason: 'repeat_items_not_array' };
    }

    const keyField = repeatNode.repeat.keyField;
    const itemIndex = Number(selector.itemIndex);
    if (itemIndex < items.length && repeatNode.visibleWhen &&
        !evaluateRichExpr(repeatNode.visibleWhen, {
          ...context, item: items[itemIndex], index: itemIndex, aliases: { [repeatNode.repeat.as]: items[itemIndex] },
        })) return { status: 'needs_review', reason: 'rich_target_hidden' };
    const currentDisplay = displayFingerprint(block.document);
    const expectedItemHash = selector.expectedItemHash;
    const expectedListOrderHash = selector.expectedListOrderHash;
    const keyOf = (item: unknown) => {
      if (!keyField || !item || typeof item !== 'object' || !Object.hasOwn(item, keyField)) return null;
      const key = (item as Record<string, unknown>)[keyField];
      return typeof key === 'string' || typeof key === 'number' ? String(key) : null;
    };
    const itemKey = selector.itemKey === undefined ? keyOf(items[itemIndex]) : String(selector.itemKey);
    const currentOrderKeys = items.map((item, index) => keyOf(item) ?? `__idx_${index}:${sha256(item)}`);
    const currentListOrderHash = sha256(currentOrderKeys);
    const orderChanged = expectedListOrderHash !== currentListOrderHash;

    // An indexed item without a stable key must match both its content and the order fingerprint.
    if (!keyField || itemKey === null) {
      if (itemIndex < 0 || itemIndex >= items.length) {
        return { status: 'stale', reason: 'repeat_item_index_out_of_bounds' };
      }
      const curItem = items[itemIndex];
      const curHash = sha256(curItem);
      if (curHash !== expectedItemHash || orderChanged) {
        return {
          status: 'needs_review',
          reason: orderChanged ? 'repeat_order_changed_without_keyField' : 'repeat_item_content_changed',
          orderChanged,
        };
      }
      if (selector.baseRevision !== block.revision && items.filter(item => sha256(item) === curHash).length !== 1) {
        return { status: 'needs_review', reason: 'ambiguous_multiple_matches' };
      }
      if (!matchesDisplay(currentDisplay)) return { status: 'needs_review', reason: 'repeat_display_changed' };
      return { status: 'resolved', resolvedSnippet: JSON.stringify({ item: curItem, display: displayIdentity(block.document) }), resolvedRange: { itemIndex, displayFingerprint: currentDisplay } };
    }

    // Case B: keyField present -> check uniqueness of itemKey and item hash
    const matchedIndices: number[] = [];
    for (let i = 0; i < items.length; i++) {
      if (keyOf(items[i]) === itemKey) {
        matchedIndices.push(i);
      }
    }
    if (matchedIndices.length === 0) {
      return { status: 'stale', reason: 'repeat_item_key_not_found' };
    }
    if (matchedIndices.length > 1) {
      // Duplicate itemKey -> unsafe to auto-resolve!
      return { status: 'needs_review', reason: 'duplicate_repeat_item_key' };
    }
    const foundIdx = matchedIndices[0];
    const foundItem = items[foundIdx];
    const foundHash = sha256(foundItem);
    if (foundHash !== expectedItemHash) {
      return { status: 'needs_review', reason: 'repeat_item_content_changed', orderChanged };
    }
    if (orderChanged || foundIdx !== itemIndex) {
      // Per 5.2: even when unique itemKey + expectedItemHash match, notify/require review on position change
      return {
        status: 'needs_review',
        reason: 'repeat_item_order_changed',
        orderChanged: true,
        resolvedSnippet: JSON.stringify(foundItem),
        resolvedRange: { itemIndex: foundIdx, itemKey },
      };
    }

    if (!matchesDisplay(currentDisplay)) return { status: 'needs_review', reason: 'repeat_display_changed' };
    return {
      status: 'resolved',
      resolvedSnippet: JSON.stringify({ item: foundItem, display: displayIdentity(block.document) }),
      resolvedRange: { itemIndex: foundIdx, itemKey, displayFingerprint: currentDisplay },
    };
  }

  if (kind === 'rich_chart_series') {
    const chartNode = target?.node;
    if (!chartNode || chartNode.type !== 'chart') return { status: 'stale', reason: 'chart_node_not_found' };
    const candidates = chartNode.series.filter(series => series.key === selector.seriesKey);
    if (candidates.length > 1) return { status: 'needs_review', reason: 'duplicate_chart_series_key' };
    const [series] = candidates;
    if (!series) return { status: 'stale', reason: 'chart_series_not_found' };
    const data = Array.isArray(series.data) ? series.data
      : evaluateRichExpr(series.data.expr, context);
    if (!Array.isArray(data)) return { status: 'needs_review', reason: 'chart_data_unavailable' };
    const fingerprint = sha256({ ...series, data });
    const currentDisplay = displayFingerprint(block.document);
    if (fingerprint !== selector.expectedSeriesFingerprint || !matchesDisplay(currentDisplay)) return { status: 'needs_review', reason: 'chart_series_changed' };
    const index = selector.dataIndex as number | undefined;
    if (index !== undefined && index >= data.length) return { status: 'stale', reason: 'chart_point_not_found' };
    const categories = Array.isArray(chartNode.categories) ? chartNode.categories
      : chartNode.categories ? evaluateRichExpr(chartNode.categories.expr, context) : [];
    if (!Array.isArray(categories)) return { status: 'needs_review', reason: 'chart_categories_unavailable' };
    const points = data.map((value, index) => resolveRichChartPoint(value, categories, index));
    return { status: 'resolved', resolvedSnippet: JSON.stringify({
      seriesKey: series.key, unit: series.unit, xAxis: chartNode.xAxis,
      yAxis: series.yAxisId === 'right' ? chartNode.yAxisRight : chartNode.yAxis,
      label: typeof series.label === 'string' ? series.label : evaluateRichExpr(series.label.expr, context),
      asOf: typeof series.asOf === 'object' ? evaluateRichExpr(series.asOf.expr, context) : series.asOf,
      sources: block.document.sources?.filter(source => source.id === series.sourceId ||
        (index === undefined ? points : [points[index]]).some(point => point.sourceId === source.id)),
      data: index === undefined ? points : points[index],
    }),
      resolvedRange: { seriesKey: series.key, displayFingerprint: currentDisplay, ...(index === undefined ? {} : { dataIndex: index }) } };

  }

  if (kind === 'rich_table_cell') {
    const tableNode = target?.node;
    if (!tableNode || tableNode.type !== 'data_table') return { status: 'stale', reason: 'table_node_not_found' };
    const rows = Array.isArray(tableNode.rows) ? tableNode.rows
      : evaluateRichExpr(tableNode.rows.expr, context);
    if (!Array.isArray(rows)) return { status: 'needs_review', reason: 'table_rows_unavailable' };
    const rowIdx = Number(selector.row);
    const colKey = String(selector.col);
    if (rowIdx >= rows.length || !tableNode.columns.some(column => column.key === colKey)) {
      return { status: 'stale', reason: 'table_cell_not_found' };
    }
    const row = rows[rowIdx];
    const rowHash = sha256(row);
    const ids = rows.map(candidate => candidate?.id);
    const uniqueKeys = new Set(ids).size === ids.length && ids.every(id => typeof id === 'string' || typeof id === 'number');
    const rowOrderHash = sha256(uniqueKeys ? ids : rows.map(candidate => sha256(candidate)));
    if (selector.expectedRowKey !== undefined && (row?.id !== selector.expectedRowKey ||
        rows.filter(candidate => candidate?.id === selector.expectedRowKey).length !== 1)) {
      return { status: 'needs_review', reason: 'table_row_changed' };
    }
    if (selector.expectedRowKey === undefined && rows.filter(candidate => sha256(candidate) === rowHash).length !== 1) {
      return { status: 'needs_review', reason: 'ambiguous_multiple_matches' };
    }
    if ((selector.expectedRowHash !== undefined && selector.expectedRowHash !== rowHash) ||
        (selector.expectedRowOrderHash !== undefined && rowOrderHash !== selector.expectedRowOrderHash) ||
        (selector.baseRevision !== block.revision && (!selector.expectedRowHash || !selector.expectedRowOrderHash))) {
      return { status: 'needs_review', reason: 'table_row_changed' };
    }
    const cell = row?.[colKey] ?? null;
    const currentDisplay = displayFingerprint(block.document);
    if (sha256(cell) !== selector.expectedCellHash || !matchesDisplay(currentDisplay)) {
      return { status: 'needs_review', reason: 'table_cell_changed' };
    }
    const column = tableNode.columns.find(column => column.key === colKey);
    const sourceId = cell && typeof cell === 'object' ? cell.sourceId : undefined;
    const source = block.document.sources?.find(entry => entry.id === sourceId);
    return { status: 'resolved', resolvedSnippet: JSON.stringify({ column, value: cell, source }), resolvedRange: { row: rowIdx, col: colKey, rowHash, rowOrderHash, displayFingerprint: currentDisplay } };

  }

  return { status: 'needs_review', reason: 'unsupported_rich_selector_kind' };
}

export interface InspectRichTargetInput {
  kind: 'rich_block' | 'rich_node' | 'rich_repeat_item' | 'rich_chart_series' | 'rich_table_cell';
  nodeId?: string;
  repeatNodeId?: string;
  itemIndex?: number;
  chartNodeId?: string;
  seriesKey?: string;
  dataIndex?: number;
  tableNodeId?: string;
  row?: number;
  col?: string;
  state?: Record<string, unknown>;
  theme?: 'light' | 'dark';
}

export interface InspectRichTargetResult {
  selector: TargetSelector;
  baseRevision: number;
  label: string;
  selectedContentSnapshot: string;
}

/**
 * Inspects a live RichBlockRecord to build a canonical, hash-verified TargetSelector
 * that is guaranteed to match `resolveRichBlockTarget` at the current revision.
 */
export function inspectRichBlockTarget(
  block: RichBlockRecord,
  input: InspectRichTargetInput,
  authorizedArtifactIds?: Set<string>,
): InspectRichTargetResult | null {
  const theme: 'light' | 'dark' = input.theme === 'dark' ? 'dark' : 'light';
  const viewState = input.state ?? block.uiStateSnapshot ?? {};
  const state = mergeRichState(block.document.state, viewState);
  const plan = compileRichDynamicPlan(block.document, undefined);
  const evaluation = evaluateRichDynamicState(plan, { state, theme, authorizedArtifactIds });
  if (!evaluation.valid) return null;
  const context = { state, computed: evaluation.computed, theme };

  const finalize = (selector: TargetSelector, label: string): InspectRichTargetResult | null => {
    const res = resolveRichBlockTarget(block, selector, { state: viewState, theme }, authorizedArtifactIds);
    if (res.status !== 'resolved') return null;
    const fp = (res.resolvedRange as Record<string, unknown> | undefined)?.displayFingerprint;
    const finalSelector: TargetSelector =
      typeof fp === 'string' && selector.kind !== 'rich_block'
        ? { ...selector, expectedDisplayFingerprint: fp }
        : selector;
    return {
      selector: finalSelector,
      baseRevision: block.revision,
      label,
      selectedContentSnapshot: (res.resolvedSnippet ?? '').slice(0, 50_000),
    };
  };

  if (input.kind === 'rich_block') {
    const selector: TargetSelector = {
      kind: 'rich_block',
      baseRevision: block.revision,
      blockId: block.id,
      expectedDocHash: sha256(block.document),
    };
    const titleLabel = typeof block.document.title === 'string' && block.document.title.trim() ? block.document.title : 'ブロック全体';
    return finalize(selector, titleLabel);
  }

  if (input.kind === 'rich_node' && input.nodeId) {
    const found = findRichNodeById(block.document.root, input.nodeId);
    if (!found) return null;
    const selector: TargetSelector = {
      kind: 'rich_node',
      baseRevision: block.revision,
      blockId: block.id,
      nodeId: input.nodeId,
      expectedNodeType: found.node.type,
      expectedNodeFingerprint: sha256(found.node),
    };
    return finalize(selector, `要素 (${found.node.type}: ${input.nodeId})`);
  }

  if (input.kind === 'rich_repeat_item' && input.repeatNodeId && typeof input.itemIndex === 'number') {
    const found = findRichNodeById(block.document.root, input.repeatNodeId);
    if (!found || !found.node.repeat) return null;
    const items = evaluateRichExpr(found.node.repeat.itemsExpr, context);
    if (!Array.isArray(items) || input.itemIndex < 0 || input.itemIndex >= items.length) return null;
    const keyField = found.node.repeat.keyField;
    const keyOf = (item: unknown) => {
      if (!keyField || !item || typeof item !== 'object' || !Object.hasOwn(item, keyField)) return null;
      const key = (item as Record<string, unknown>)[keyField];
      return typeof key === 'string' || typeof key === 'number' ? String(key) : null;
    };
    const item = items[input.itemIndex];
    const itemKey = keyOf(item);
    const orderKeys = items.map((it, idx) => keyOf(it) ?? `__idx_${idx}:${sha256(it)}`);
    const selector: TargetSelector = {
      kind: 'rich_repeat_item',
      baseRevision: block.revision,
      blockId: block.id,
      repeatNodeId: input.repeatNodeId,
      itemIndex: input.itemIndex,
      ...(itemKey !== null ? { itemKey } : {}),
      expectedItemHash: sha256(item),
      expectedListOrderHash: sha256(orderKeys),
    };
    return finalize(selector, `繰り返し項目 #${input.itemIndex + 1}${itemKey ? ` (${itemKey})` : ''}`);
  }

  if (input.kind === 'rich_chart_series' && input.chartNodeId && input.seriesKey) {
    const found = findRichNodeById(block.document.root, input.chartNodeId);
    if (!found || found.node.type !== 'chart') return null;
    const series = found.node.series.find((s) => s.key === input.seriesKey);
    if (!series) return null;
    const data = Array.isArray(series.data) ? series.data : evaluateRichExpr(series.data.expr, context);
    if (!Array.isArray(data)) return null;
    const selector: TargetSelector = {
      kind: 'rich_chart_series',
      baseRevision: block.revision,
      blockId: block.id,
      chartNodeId: input.chartNodeId,
      seriesKey: input.seriesKey,
      ...(typeof input.dataIndex === 'number' ? { dataIndex: input.dataIndex } : {}),
      expectedSeriesFingerprint: sha256({ ...series, data }),
    };
    const ptLabel = typeof input.dataIndex === 'number' ? ` #${input.dataIndex + 1}` : '';
    return finalize(selector, `系列 ${input.seriesKey}${ptLabel}`);
  }

  if (input.kind === 'rich_table_cell' && input.tableNodeId && typeof input.row === 'number' && input.col) {
    const found = findRichNodeById(block.document.root, input.tableNodeId);
    if (!found || found.node.type !== 'data_table') return null;
    const rows = Array.isArray(found.node.rows) ? found.node.rows : evaluateRichExpr(found.node.rows.expr, context);
    if (!Array.isArray(rows) || input.row < 0 || input.row >= rows.length) return null;
    const rowObj = rows[input.row];
    const cell = rowObj?.[input.col] ?? null;
    const ids = rows.map((candidate) => candidate?.id);
    const uniqueKeys =
      new Set(ids).size === ids.length && ids.every((id) => typeof id === 'string' || typeof id === 'number');
    const rowOrderHash = sha256(uniqueKeys ? ids : rows.map((candidate) => sha256(candidate)));
    const rowKey = uniqueKeys && (typeof rowObj?.id === 'string' || typeof rowObj?.id === 'number') ? rowObj.id : undefined;
    const selector: TargetSelector = {
      kind: 'rich_table_cell',
      baseRevision: block.revision,
      blockId: block.id,
      tableNodeId: input.tableNodeId,
      row: input.row,
      col: input.col,
      expectedCellHash: sha256(cell),
      expectedRowHash: sha256(rowObj),
      expectedRowOrderHash: rowOrderHash,
      ...(rowKey !== undefined ? { expectedRowKey: rowKey } : {}),
    };
    return finalize(selector, `表セル 行${input.row + 1}・${input.col}`);
  }

  return null;
}
