import { describe, expect, it } from 'vitest';
import { parseDelimitedUsageLines } from '../src/acp/quota-service.js';
import { quotaModelBuckets } from '../../web/src/components/quotaPresentation.js';
import type { QuotaSnapshotRecord } from '../../web/src/types.js';

const snapshot: QuotaSnapshotRecord = {
  userId: 'account',
  status: 'ok',
  fetchedAt: 1,
  rawSummary: null,
  errorMessage: null,
  buckets: parseDelimitedUsageLines([
    'Gemini Models\tWeekly Limit Remaining\t74%',
    'Gemini Models\tFive Hour Limit Remaining\t86%',
    'Claude and GPT models\tFive Hour Limit Remaining\t81%',
    'Gemini 4 Argon\tFive Hour Limit Remaining\t32%',
    'Provider Gemini Models bonus\tFive Hour Limit Remaining\t99%',
  ].join('\n')),
};

describe('attributing CLI quota pools without guessing', () => {
  it('uses the explicit shared groups only, retains each native window, and excludes unknown pools', () => {
    const match = (modelId: string) => quotaModelBuckets(snapshot, modelId)
      .map(({ bucket, scope }) => [bucket.group, bucket.remainingPercent, scope]);
    expect(match('gemini-2.5-pro')).toEqual([
      ['Gemini Models', 74, 'shared'], ['Gemini Models', 86, 'shared'],
    ]);
    expect(match('gemini-4-argon')).toEqual([['Gemini 4 Argon', 32, 'model']]);
    expect(match('gemini-4-argon-preview')).toEqual([]);
    expect(match('claude-sonnet-4-5')).toEqual([['Claude and GPT models', 81, 'shared']]);
    expect(match('gpt-oss-120b')).toEqual([['Claude and GPT models', 81, 'shared']]);
    expect(match('another-provider-model')).toEqual([]);
  });
});
