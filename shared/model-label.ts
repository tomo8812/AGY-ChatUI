interface ModelOption {
  value: string;
  name: string;
}

export function hasModelName({ name }: ModelOption): boolean {
  return typeof name === 'string' && name.trim().length > 0;
}

export function modelDisplayLabels(options: readonly ModelOption[], selectedId: string) {
  const option = options.find(({ value }) => value === selectedId);
  // An opaque ID or cached preference does not prove any display name.
  if (!option || !hasModelName(option)) return { name: '', compact: '' };
  return {
    name: option.name,
    // Only shorten an advertised "Gemini <version> <name>" in the composer.
    // The picker retains the original label; the option ID is not a display name.
    compact: option.name.replace(/^Gemini[ \t]+(?=\d+(?:\.\d+)*[ \t]+\S)/u, ''),
  };
}
