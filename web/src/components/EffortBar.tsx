import { useCallback, useEffect, useState } from 'react';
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

export function useComposerPicker(scope:string, available:boolean) {
  const [openScope,setOpenScope]=useState<string|null>(null);
  useEffect(()=>setOpenScope(previous=>previous===scope&&available?previous:null),[scope,available]);
  const setOpen=useCallback((next:boolean)=>setOpenScope(next?scope:null),[scope]);
  return {open:available&&openScope===scope,setOpen};
}

export interface ComposerModelConfig {
  chatId:string;
  options:AcpSelectOption[];
  value:string;
  modelOptions:AcpSelectOption[];
  selectedModelId:string;
  optionsModelId?:string|null;
  modelIsSavedOnly:boolean;
  effortIsSavedOnly:boolean;
  loading:boolean;
  disabled:boolean;
  pending:boolean;
  changeError?:string;
  onChange:(value:string)=>void|Promise<void>;
  onChangeModel:(value:string)=>void|Promise<void>;
}
