import type { RichStateAction, RichValue, RichColorToken, RichSourceEntry } from '../../../../shared/rich-schema';
import {
  createRichEvalBudget,
  evaluateRichExpr,
  RICH_LIMITS,
  RichExprError,
  type RichEvalBudget,
  type RichEvalContext,
} from './RichExprEvaluator';

export interface RenderCycle {
  budget: RichEvalBudget;
  nodes: number;
  svgElements: number;
  dataPoints?: number;
  readonly accounting?: BlockRenderAccounting;
  readonly scopePath?: string;
}

interface ScopeContribution {
  nodes: number;
  svgElements: number;
  dataPoints: number;
  steps: number;
  deps: ReadonlySet<string>;
  paused: boolean;
  stale: boolean;
  onEvict?: () => void;
  visibilityProbe?: () => boolean;
}

/**
 * Block-wide render safety accountant shared across every RichNodeView,
 * repeat instance, partial re-render, and lazy-loaded renderer (SvgScene,
 * RichChart, NodeEdgeDiagram) inside a single RichRenderer block.
 *
 * Each mounted scope (identified by its deterministic node path) owns its own
 * contribution slot. Before React renders a new state version, invalidated
 * live scopes are cleared atomically so old and new generation contributions
 * are never mixed during sibling updates. Offscreen paused scopes whose
 * subscribed keys changed are marked stale and evicted together with their
 * stale DOM whenever a live update would otherwise exceed a block ceiling.
 */
export class BlockRenderAccounting {
  private readonly scopes = new Map<string, ScopeContribution>();
  private baseSteps = 0;
  private totalNodes = 0;
  private totalSvgElements = 0;
  private totalDataPoints = 0;
  private totalScopeSteps = 0;

  setBaseSteps(steps: number): void {
    this.baseSteps = Math.max(0, Number.isFinite(steps) ? Math.floor(steps) : 0);
    if (this.baseSteps + this.totalScopeSteps > RICH_LIMITS.maxAstSteps) {
      this.reclaimStalePaused('steps', 0);
    }
    if (this.baseSteps + this.totalScopeSteps > RICH_LIMITS.maxAstSteps) {
      throw new RichExprError(
        'RICH_EXPR_BUDGET_EXCEEDED',
        `Expression evaluation exceeded the maximum budget of ${RICH_LIMITS.maxAstSteps} AST steps.`,
        422,
      );
    }
  }

  getTotals(): { nodes: number; svgElements: number; dataPoints: number; steps: number; scopeCount: number } {
    return {
      nodes: this.totalNodes,
      svgElements: this.totalSvgElements,
      dataPoints: this.totalDataPoints,
      steps: this.baseSteps + this.totalScopeSteps,
      scopeCount: this.scopes.size,
    };
  }

  private invalidationVersion = 0;
  private readonly invalidationListeners = new Set<() => void>();

  hasScope(scopePath: string): boolean {
    return this.scopes.has(scopePath);
  }

  getInvalidationVersion(): number {
    return this.invalidationVersion;
  }

  subscribeInvalidation(listener: () => void): () => void {
    this.invalidationListeners.add(listener);
    return () => {
      this.invalidationListeners.delete(listener);
    };
  }

  private notifyInvalidation(): void {
    this.invalidationVersion += 1;
    for (const listener of [...this.invalidationListeners]) {
      listener();
    }
  }

  removeScope(scopePath: string): void {
    const prev = this.scopes.get(scopePath);
    if (!prev) return;
    this.totalNodes -= prev.nodes;
    this.totalSvgElements -= prev.svgElements;
    this.totalDataPoints -= prev.dataPoints;
    this.totalScopeSteps -= prev.steps;
    this.scopes.delete(scopePath);
  }

  removeSubtree(prefix: string, except?: string): void {
    for (const key of [...this.scopes.keys()]) {
      if (key !== except && (key === prefix || key.startsWith(prefix + '-') || key.startsWith(prefix + ':'))) {
        this.removeScope(key);
      }
    }
  }

  pruneRepeatChildren(parentPrefix: string, activeEncodedKeys: ReadonlySet<string>): void {
    const repeatPrefix = parentPrefix + ':r/';
    for (const key of [...this.scopes.keys()]) {
      if (!key.startsWith(repeatPrefix)) continue;
      const slashIdx = key.indexOf('/', repeatPrefix.length);
      const encodedKey = slashIdx === -1 ? key.slice(repeatPrefix.length) : key.slice(repeatPrefix.length, slashIdx);
      if (!activeEncodedKeys.has(encodedKey)) {
        this.removeScope(key);
      }
    }
  }

  setScopePaused(scopePath: string, paused: boolean, onEvict?: () => void): void {
    const own = this.scopes.get(scopePath);
    if (own) {
      own.paused = paused;
      if (!paused) own.stale = false;
      if (onEvict) own.onEvict = onEvict;
    }
    const lazy = this.scopes.get(scopePath + ':lazy');
    if (lazy) {
      lazy.paused = paused;
      if (!paused) lazy.stale = false;
      if (onEvict) lazy.onEvict = onEvict;
    }
  }

  reclaimStalePaused(metric: 'nodes' | 'svgElements' | 'dataPoints' | 'steps', incoming: number): void {
    const limit =
      metric === 'nodes'
        ? RICH_LIMITS.maxExpandedNodes
        : metric === 'svgElements'
          ? RICH_LIMITS.maxExpandedSvgElements
          : metric === 'dataPoints'
            ? RICH_LIMITS.maxArrayPoints
            : RICH_LIMITS.maxAstSteps;
    const currentTotal = () =>
      metric === 'nodes'
        ? this.totalNodes
        : metric === 'svgElements'
          ? this.totalSvgElements
          : metric === 'dataPoints'
            ? this.totalDataPoints
            : this.baseSteps + this.totalScopeSteps;

    if (currentTotal() + incoming <= limit) return;

    for (const [scopePath, slot] of [...this.scopes.entries()]) {
      if (!this.scopes.has(scopePath)) continue;
      if (!slot.paused || !slot.stale) continue;
      const basePath = scopePath.endsWith(':lazy') ? scopePath.slice(0, -':lazy'.length) : scopePath;
      const onEvict = this.scopes.get(basePath)?.onEvict ?? slot.onEvict;
      this.removeScope(basePath);
      this.removeScope(basePath + ':lazy');
      if (onEvict) {
        queueMicrotask(onEvict);
      }
      if (currentTotal() + incoming <= limit) return;
    }
  }

  invalidateKeys(changedKeys: ReadonlySet<string>): void {
    if (changedKeys.size === 0) return;
    const hasChangedDep = (deps: ReadonlySet<string>): boolean => {
      for (const dep of deps) {
        if (changedKeys.has(dep)) return true;
      }
      return false;
    };

    let removedAny = false;
    for (const [scopePath, slot] of [...this.scopes.entries()]) {
      if (!this.scopes.has(scopePath)) continue;
      if (!hasChangedDep(slot.deps)) continue;

      if (slot.paused) {
        slot.stale = true;
        const lazySlot = this.scopes.get(scopePath + ':lazy');
        if (lazySlot && lazySlot.paused) lazySlot.stale = true;
        continue;
      }

      if (scopePath.endsWith(':visible')) {
        const parentPrefix = scopePath.slice(0, -':visible'.length);
        let staysVisible = true;
        if (slot.visibilityProbe) {
          try {
            staysVisible = slot.visibilityProbe();
          } catch {
            staysVisible = false;
          }
        }
        this.removeScope(scopePath);
        removedAny = true;
        if (!staysVisible) {
          this.removeSubtree(parentPrefix);
        }
      } else if (scopePath.endsWith(':repeat')) {
        const repeatPrefix = scopePath.slice(0, -':repeat'.length) + ':r/';
        this.removeScope(scopePath);
        removedAny = true;
        for (const [childKey, childSlot] of [...this.scopes.entries()]) {
          if (!childKey.startsWith(repeatPrefix)) continue;
          if (childSlot.paused) {
            childSlot.stale = true;
          } else {
            this.removeScope(childKey);
          }
        }
      } else {
        this.removeScope(scopePath);
        removedAny = true;
        const lazyKey = scopePath + ':lazy';
        const lazySlot = this.scopes.get(lazyKey);
        if (lazySlot) {
          if (lazySlot.paused) {
            lazySlot.stale = true;
          } else {
            this.removeScope(lazyKey);
          }
        }
      }
    }
    if (removedAny) {
      this.notifyInvalidation();
    }
  }

  beginScope(scopePath: string, deps?: readonly string[], visibilityProbe?: () => boolean): RenderCycle {
    const prev = this.scopes.get(scopePath);
    const parent = scopePath.endsWith(':lazy')
      ? this.scopes.get(scopePath.slice(0, -':lazy'.length))
      : undefined;
    this.removeScope(scopePath);
    const slot: ScopeContribution = {
      nodes: 0,
      svgElements: 0,
      dataPoints: 0,
      steps: 0,
      deps: new Set(deps ?? []),
      paused: parent ? parent.paused : false,
      stale: parent ? parent.stale : false,
      onEvict: parent?.onEvict ?? prev?.onEvict,
      visibilityProbe,
    };
    this.scopes.set(scopePath, slot);
    const accounting = this;
    const budget: RichEvalBudget = {
      get steps() {
        return accounting.baseSteps + accounting.totalScopeSteps;
      },
      set steps(nextTotal: number) {
        const delta = nextTotal - (accounting.baseSteps + accounting.totalScopeSteps);
        if (delta !== 0) {
          slot.steps += delta;
          accounting.totalScopeSteps += delta;
          if (accounting.baseSteps + accounting.totalScopeSteps > RICH_LIMITS.maxAstSteps) {
            accounting.reclaimStalePaused('steps', 0);
          }
        }
      },
      maxSteps: RICH_LIMITS.maxAstSteps,
    };

    return {
      budget,
      get nodes() {
        return accounting.totalNodes;
      },
      set nodes(nextTotal: number) {
        const delta = nextTotal - accounting.totalNodes;
        if (delta !== 0) {
          slot.nodes += delta;
          accounting.totalNodes += delta;
        }
      },
      get svgElements() {
        return accounting.totalSvgElements;
      },
      set svgElements(nextTotal: number) {
        const delta = nextTotal - accounting.totalSvgElements;
        if (delta !== 0) {
          slot.svgElements += delta;
          accounting.totalSvgElements += delta;
        }
      },
      get dataPoints() {
        return accounting.totalDataPoints;
      },
      set dataPoints(nextTotal: number) {
        const delta = nextTotal - accounting.totalDataPoints;
        if (delta !== 0) {
          slot.dataPoints += delta;
          accounting.totalDataPoints += delta;
        }
      },
      accounting,
      scopePath,
    };
  }
}

export function createStandaloneRenderCycle(): RenderCycle {
  return { budget: createRichEvalBudget(), nodes: 0, svgElements: 0, dataPoints: 0 };
}

export function evaluate<T>(value: RichValue<T> | undefined, context: RichEvalContext, cycle: RenderCycle): T | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value) && 'expr' in value) {
    return evaluateRichExpr(String(value.expr), context, cycle.budget) as T;
  }
  return value as T | undefined;
}
export function expression(expr: string, context: RichEvalContext, cycle: RenderCycle): unknown {
  return evaluateRichExpr(expr, context, cycle.budget);
}
export function addNode(cycle: RenderCycle, svg = false): void {
  if (svg) {
    if (cycle.svgElements + 1 > RICH_LIMITS.maxExpandedSvgElements) {
      cycle.accounting?.reclaimStalePaused('svgElements', 1);
    }
    if (++cycle.svgElements > RICH_LIMITS.maxExpandedSvgElements) {
      throw new RichExprError('RICH_EXPANDED_SVG_LIMIT_EXCEEDED', '図の表示上限を超えました。', 422);
    }
  } else {
    if (cycle.nodes + 1 > RICH_LIMITS.maxExpandedNodes) {
      cycle.accounting?.reclaimStalePaused('nodes', 1);
    }
    if (++cycle.nodes > RICH_LIMITS.maxExpandedNodes) {
      throw new RichExprError('RICH_EXPANDED_NODE_LIMIT_EXCEEDED', '表示項目数の上限を超えました。', 422);
    }
  }
}
export function addSvgElements(cycle: RenderCycle, count: number): void {
  if (count <= 0) return;
  if (cycle.svgElements + count > RICH_LIMITS.maxExpandedSvgElements) {
    cycle.accounting?.reclaimStalePaused('svgElements', count);
  }
  const next = cycle.svgElements + count;
  cycle.svgElements = next;
  if (next > RICH_LIMITS.maxExpandedSvgElements) {
    throw new RichExprError('RICH_EXPANDED_SVG_LIMIT_EXCEEDED', '図の表示上限を超えました。', 422);
  }
}
export function formatRichSource(
  sources: ReadonlyArray<RichSourceEntry> | undefined,
  id: string | undefined,
  asOf?: string,
  fetchedAt?: string,
): string {
  const s = id ? sources?.find((x) => x.id === id) : undefined;
  return [s?.name ?? id, asOf ?? s?.asOf, fetchedAt ?? s?.fetchedAt].filter(Boolean).join(' · ');
}
export function addDataPoints(cycle: RenderCycle, count: number): void {
  if (count <= 0) return;
  if ((cycle.dataPoints ?? 0) + count > RICH_LIMITS.maxArrayPoints) {
    cycle.accounting?.reclaimStalePaused('dataPoints', count);
  }
  const next = (cycle.dataPoints ?? 0) + count;
  cycle.dataPoints = next;
  if (next > RICH_LIMITS.maxArrayPoints) {
    throw new RichExprError('RICH_EXPANDED_ARRAY_LIMIT_EXCEEDED', 'データ点数の上限を超えました。', 422);
  }
}
export function text(value: unknown, fallback = ''): string {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
  return fallback;
}
export function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
export function safeArray<T>(value: unknown, cycle?: RenderCycle, multiplier = 1): T[] {
  if (!Array.isArray(value)) return [];
  const weight = value.length * Math.max(1, multiplier);
  if (weight > RICH_LIMITS.maxArrayPoints) {
    throw new RichExprError('RICH_EXPANDED_ARRAY_LIMIT_EXCEEDED', 'データ点数の上限を超えました。', 422);
  }
  if (cycle) addDataPoints(cycle, weight);
  return value as T[];
}
export function repeatContexts(spec: { itemsExpr: string; as: string; keyField?: string }, context: RichEvalContext, cycle: RenderCycle) {
  const rows = safeArray<unknown>(expression(spec.itemsExpr, context, cycle));
  const keys = rows.map(item => {
    if (!spec.keyField || !item || typeof item !== 'object' || !Object.prototype.hasOwnProperty.call(item, spec.keyField)) return null;
    const value = (item as Record<string, unknown>)[spec.keyField];
    return typeof value === 'string' || typeof value === 'number' ? String(value) : null;
  });
  const counts = new Map<string, number>();
  for (const key of keys) if (key !== null) counts.set(key, (counts.get(key) ?? 0) + 1);
  return rows.map((item, index) => ({
    key: keys[index] !== null && counts.get(keys[index]!) === 1 ? 'item:' + keys[index] : 'index:' + index,
    context: { ...context, item, index, aliases: { ...context.aliases, [spec.as]: item } },
  }));
}
const palette: Record<RichColorToken, string> = {
  primary: 'var(--text-primary)', secondary: 'var(--text-secondary)', accent: 'var(--link-color)',
  muted: 'var(--text-muted)', info: 'var(--link-color)', success: 'var(--ok)', warning: 'var(--warn)', danger: 'var(--danger)',
  series1: 'var(--rich-series1)', series2: 'var(--rich-series2)', series3: 'var(--rich-series3)',
  series4: 'var(--rich-series4)', series5: 'var(--rich-series5)', series6: 'var(--rich-series6)',
};
export function color(token: unknown, index = 0): string {
  return typeof token === 'string' && Object.prototype.hasOwnProperty.call(palette, token)
    ? palette[token as RichColorToken] : palette[('series' + (index % 6 + 1)) as RichColorToken];
}
export type SelectValue = (bind: string | undefined, value: unknown, actions: RichStateAction[] | undefined, context: RichEvalContext) => void;
