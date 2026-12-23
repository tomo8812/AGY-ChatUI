import type { AcpSelectOption } from '../types';
import { EffortPicker } from '../v87/reasoning.jsx';

const EFFORT_LABELS_JA: Record<string, string> = {
  none: 'オフ',
  off: 'オフ',
  minimal: '最小',
  min: '最小',
  low: '低',
  medium: '中',
  med: '中',
  high: '高',
  max: '最大',
  maximum: '最大',
  xhigh: '最高',
  ultra: 'ウルトラ',
};

export function formatEffortLabel(opt: AcpSelectOption | undefined, fallbackValue: string): string {
  if (!opt) {
    return EFFORT_LABELS_JA[fallbackValue.toLowerCase()] ?? fallbackValue;
  }
  const byValue = EFFORT_LABELS_JA[opt.value.trim().toLowerCase()];
  if (byValue) return byValue;
  const byName = EFFORT_LABELS_JA[opt.name.trim().toLowerCase()];
  if (byName) return byName;
  return opt.name;
}

export const EffortBar = EffortPicker;
