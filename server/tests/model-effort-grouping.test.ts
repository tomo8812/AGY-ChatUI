import { describe, expect, it } from 'vitest';
import {
  groupModelOptions,
  parseModelEffortVariant,
  resolveModelAndEffortView,
  type ModelOption,
} from '../../shared/model-label.js';
import { normalizeConfigOptions } from '../src/acp/client-manager.js';
import { formatQuotaWindowLabel, quotaModelBuckets } from '../../web/src/components/quotaPresentation.js';
import { parseDelimitedUsageLines } from '../src/acp/quota-service.js';
import type { QuotaSnapshotRecord } from '../../web/src/types.js';

const REAL_CATALOG: ModelOption[] = [
  { value: 'gemini-4-neon-high', name: 'Gemini Neon (High)' },
  { value: 'gemini-4-neon-xhigh', name: 'Gemini Neon (XHigh)' },
  { value: 'gemini-4-neon-medium', name: 'Gemini Neon (Medium)' },
  { value: 'gemini-4-neon-low', name: 'Gemini Neon (Low)' },
  { value: 'gemini-4-carbon-medium', name: 'Gemini Carbon (Medium)' },
  { value: 'gemini-4-carbon-high', name: 'Gemini Carbon (High)' },
  { value: 'gemini-4-carbon-low', name: 'Gemini Carbon (Low)' },
  { value: 'gemini-helium-high', name: 'Gemini Helium (High)' },
  { value: 'gemini-helium-xhigh', name: 'Gemini Helium (XHigh)' },
  { value: 'gemini-helium-medium', name: 'Gemini Helium (Medium)' },
  { value: 'gemini-helium-low', name: 'Gemini Helium (Low)' },
  { value: 'gemini-4-hydrogen-high', name: 'Gemini Hydrogen (High)' },
  { value: 'gemini-4-hydrogen-xhigh', name: 'Gemini Hydrogen (XHigh)' },
  { value: 'gemini-4-hydrogen-medium', name: 'Gemini Hydrogen (Medium)' },
  { value: 'gemini-4-hydrogen-low', name: 'Gemini Hydrogen (Low)' },
  { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
  { value: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
  { value: 'claude-opus-5-5-low', name: 'Claude Opus 5.5 (Low)' },
  { value: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
  { value: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
  { value: 'claude-sonnet-5-5-low', name: 'Claude Sonnet 5.5 (Low)' },
  { value: 'claude-sonnet-5-5-medium', name: 'Claude Sonnet 5.5 (Medium)' },
  { value: 'claude-sonnet-5-5-high', name: 'Claude Sonnet 5.5 (High)' },
];

describe('generic model and parenthesized effort variant grouping', () => {
  it('recognizes effort suffixes generically while preserving non-effort parentheticals', () => {
    expect(parseModelEffortVariant('Gemini Hydrogen (XHigh)')).toEqual({
      baseName: 'Gemini Hydrogen',
      effortKey: 'xhigh',
      effortName: 'XHigh',
      effortRank: 5,
    });
    expect(parseModelEffortVariant('Orchestrator (Neon)')).toEqual({
      baseName: 'Orchestrator (Neon)',
      effortKey: null,
      effortName: null,
      effortRank: -1,
    });
    expect(parseModelEffortVariant('Future Model 9 (Ultra)')).toEqual({
      baseName: 'Future Model 9',
      effortKey: 'ultra',
      effortName: 'Ultra',
      effortRank: 7,
    });
  });

  it('groups flat model variants into logical models with ascending effort sliders', () => {
    const groups = groupModelOptions(REAL_CATALOG, 'gemini-4-hydrogen-high');
    expect(groups.map((g) => g.baseName)).toEqual([
      'Gemini Neon',
      'Gemini Carbon',
      'Gemini Helium',
      'Gemini Hydrogen',
      'Orchestrator (Neon)',
      'Orchestrator (Carbon)',
      'Claude Opus 5.5',
      'Claude Sonnet 5.5',
    ]);

    const view = resolveModelAndEffortView(REAL_CATALOG, 'gemini-4-hydrogen-high', [], '');
    expect(view.mode).toBe('model-variant');
    expect(view.selectedModelName).toBe('Gemini Hydrogen');
    expect(view.selectedModelId).toBe('gemini-4-hydrogen-high');
    expect(view.selectedEffortValue).toBe('gemini-4-hydrogen-high');
    expect(view.effortOptions.map((o) => [o.value, o.name])).toEqual([
      ['gemini-4-hydrogen-low', 'low'],
      ['gemini-4-hydrogen-medium', 'medium'],
      ['gemini-4-hydrogen-high', 'high'],
      ['gemini-4-hydrogen-xhigh', 'xhigh'],
    ]);

    const orchestrator = resolveModelAndEffortView(REAL_CATALOG, 'gemini-pro-orchestrator-neon', [], '');
    expect(orchestrator.selectedModelName).toBe('Orchestrator (Neon)');
    expect(orchestrator.effortOptions).toEqual([]);
  });

  it('keeps ACP thought_level mode untouched when external effort options exist', () => {
    const view = resolveModelAndEffortView(
      [{ value: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' }],
      'gemini-2.5-pro',
      [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
      'high',
    );
    expect(view.mode).toBe('acp-effort');
    expect(view.selectedModelCompact).toBe('2.5 Pro');
    expect(view.effortOptions.map((o) => o.value)).toEqual(['low', 'high']);
  });

  it('falls back to ACP models.availableModels when configOptions omits model', () => {
    const parsed = normalizeConfigOptions([], [], {
      currentModelId: 'gemini-4-neon-high',
      availableModels: [
        { modelId: 'gemini-4-neon-high', name: 'Gemini Neon (High)' },
        { modelId: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
      ],
    });
    expect(parsed.modelOptionId).toBe('model');
    expect(parsed.currentModelId).toBe('gemini-4-neon-high');
    expect(parsed.configOptions[0]?.options.map((o) => o.value)).toEqual([
      'gemini-4-neon-high',
      'claude-opus-5-5-high',
    ]);
  });

  it('matches new Gemini/Claude model IDs to quota pools and formats Japanese window labels', () => {
    const snapshot: QuotaSnapshotRecord = {
      userId: 'u1',
      status: 'ok',
      fetchedAt: Date.now(),
      rawSummary: null,
      errorMessage: null,
      buckets: parseDelimitedUsageLines([
        'Gemini Models\tFive Hour Limit Remaining\t86%',
        'Gemini Models\tWeekly Limit Remaining\t74%',
        'Claude and GPT models\tFive Hour Limit Remaining\t100%',
      ].join('\n')),
    };
    expect(quotaModelBuckets(snapshot, 'gemini-helium-high')).toHaveLength(2);
    expect(quotaModelBuckets(snapshot, 'gemini-4-neon-xhigh')).toHaveLength(2);
    expect(quotaModelBuckets(snapshot, 'gemini-pro-orchestrator-neon')).toHaveLength(2);
    expect(quotaModelBuckets(snapshot, 'claude-opus-5-5-high')).toHaveLength(1);
    expect(formatQuotaWindowLabel('Five Hour Limit Remaining', 'Gemini Models')).toBe('5時間の利用制限');
    expect(formatQuotaWindowLabel('5-hour', 'Gemini Models')).toBe('5時間の利用制限');
    expect(formatQuotaWindowLabel('Five-hour limit', 'Gemini Models')).toBe('5時間の利用制限');
    expect(formatQuotaWindowLabel('Weekly Limit Remaining', 'Gemini Models')).toBe('週間利用上限');
  });
});
