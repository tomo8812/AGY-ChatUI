export const projectGlyphs = ['folder', 'document', 'writing', 'terminal', 'sparkles', 'shield'] as const;
export const projectTones = ['neutral', 'blue', 'green', 'amber', 'violet', 'rose'] as const;

export type ProjectAppearance = {
  glyph: typeof projectGlyphs[number];
  tone: typeof projectTones[number];
};

export const defaultProjectAppearance: Readonly<ProjectAppearance> = { glyph: 'folder', tone: 'neutral' };

export function isProjectAppearance(value: unknown): value is ProjectAppearance {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { glyph, tone } = value as Partial<ProjectAppearance>;
  return !!glyph && !!tone && Object.hasOwn(value, 'glyph') && Object.hasOwn(value, 'tone') &&
    projectGlyphs.includes(glyph) && projectTones.includes(tone) && Object.keys(value).length === 2;
}
