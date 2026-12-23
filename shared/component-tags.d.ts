import type { DeclarativeUiSegment } from './rich-declarative-parser.js';
export function readComponent(source: string, start: number, streaming?: boolean):
  {end: number; inline?: boolean; text?: string} | undefined;
export function hasComponent(source: string): boolean;
export function groupInline(parts: DeclarativeUiSegment[]): DeclarativeUiSegment[];
export function inlinePlugin(): (node: unknown) => void;
