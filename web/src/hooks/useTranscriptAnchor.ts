import { createContext, useLayoutEffect, useRef } from 'react';

export type TranscriptAnchor = (control: HTMLElement) => (() => void) | undefined;

export const TranscriptAnchorContext = createContext<TranscriptAnchor | undefined>(undefined);

export function useTranscriptAnchor(anchor?: TranscriptAnchor) {
  const restore = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    restore.current?.();
    restore.current = undefined;
  });
  return (control: HTMLElement) => { restore.current = anchor?.(control); };
}
