import type { PropsWithChildren } from 'react';
import { Surface as AnswerSurface } from '../../../v87/answers.jsx';

export function useIntelligentUiMobile() {
  return false;
}

/** v87 unifies desktop and mobile OpenUI answers on the Apps SDK UI surface. */
export function IntelligentUiMobile({
  children, dark,
}: PropsWithChildren<{ dark: boolean; mobile?: boolean }>) {
  return <AnswerSurface dark={dark}>{children}</AnswerSurface>;
}
