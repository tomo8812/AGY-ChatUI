

import { Tag } from '@openuidev/react-components';
import type { ReactNode } from 'react';
import type { RichTone } from '../../../../../shared/rich-schema';

export function toneClass(tone: unknown): string {
  return ['muted', 'info', 'success', 'warning', 'danger'].includes(String(tone)) ? ' rich-tone-' + String(tone) : '';
}

export function RichBadge({ tone, dot, children }: { tone?: RichTone; dot?: boolean; children: ReactNode }) {

  return <Tag size="sm" className={'rich-status' + toneClass(tone)} variant={tone==='muted'||tone==='default'?'neutral':tone} text={children} icon={dot?<i aria-hidden="true"/>:undefined}/>;
}
