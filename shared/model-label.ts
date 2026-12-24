export interface ModelOption {
  value: string;
  name: string;
  description?: string | null;
  group?: { id: string; name: string };
}

export interface ParsedModelEffortVariant {
  baseName: string;
  effortKey: string | null;
  effortName: string | null;
  effortRank: number;
}

export interface ModelEffortVariantOption {
  value: string;
  name: string;
  effortKey: string;
  effortRank: number;
  description?: string | null;
}

export interface GroupedModelOption {
  key: string;
  baseName: string;
  /** Real model option value to select when switching to this logical model. */
  value: string;
  description?: string | null;
  group?: { id: string; name: string };
  variants: ModelEffortVariantOption[];
}

const EFFORT_SUFFIX_MAP: Record<string, { key: string; rank: number }> = {
  none: { key: 'none', rank: 0 },
  off: { key: 'off', rank: 0 },
  minimal: { key: 'minimal', rank: 1 },
  min: { key: 'minimal', rank: 1 },
  low: { key: 'low', rank: 2 },
  medium: { key: 'medium', rank: 3 },
  med: { key: 'medium', rank: 3 },
  high: { key: 'high', rank: 4 },
  xhigh: { key: 'xhigh', rank: 5 },
  'extra high': { key: 'xhigh', rank: 5 },
  'extra-high': { key: 'xhigh', rank: 5 },
  max: { key: 'max', rank: 6 },
  maximum: { key: 'max', rank: 6 },
  ultra: { key: 'ultra', rank: 7 },
};

const TRAILING_PAREN_RE = /^(.*?)\s*\(([^()]+)\)\s*$/u;

export function hasModelName({ name }: ModelOption): boolean {
  return typeof name === 'string' && name.trim().length > 0;
}

export function compactModelName(name: string): string {
  // Only shorten an advertised "Gemini <version> <name>" in the composer.
  return name.replace(/^Gemini[ \t]+(?=\d+(?:\.\d+)*[ \t]+\S)/u, '');
}

export function parseModelEffortVariant(name: string): ParsedModelEffortVariant {
  const trimmed = name.trim();
  const match = TRAILING_PAREN_RE.exec(trimmed);
  if (match) {
    const baseName = match[1].trim();
    const rawEffort = match[2].trim();
    const normalized = rawEffort.toLowerCase().replace(/\s+/g, ' ');
    const known = EFFORT_SUFFIX_MAP[normalized];
    if (baseName && known) {
      return {
        baseName,
        effortKey: known.key,
        effortName: rawEffort,
        effortRank: known.rank,
      };
    }
  }
  return {
    baseName: trimmed,
    effortKey: null,
    effortName: null,
    effortRank: -1,
  };
}

export function groupModelOptions(
  options: readonly ModelOption[],
  selectedModelId = '',
  preferredEffortKey: string | null = null,
): GroupedModelOption[] {
  const valid = options.filter(hasModelName);
  const byKey = new Map<string, {
    baseName: string;
    group?: { id: string; name: string };
    description?: string | null;
    entries: Array<{ option: ModelOption; parsed: ParsedModelEffortVariant; order: number }>;
  }>();
  const orderKeys: string[] = [];

  for (let i = 0; i < valid.length; i++) {
    const option = valid[i];
    const parsed = parseModelEffortVariant(option.name);
    // Non-effort models stay distinct even if their display names happen to collide.
    const key = parsed.effortKey !== null
      ? `effort:${parsed.baseName.toLowerCase()}`
      : `plain:${option.value}`;
    let bucket = byKey.get(key);
    if (!bucket) {
      bucket = {
        baseName: parsed.baseName,
        group: option.group,
        description: option.description,
        entries: [],
      };
      byKey.set(key, bucket);
      orderKeys.push(key);
    }
    bucket.entries.push({ option, parsed, order: i });
  }

  return orderKeys.map((key) => {
    const bucket = byKey.get(key)!;
    const effortEntries = bucket.entries.filter((e) => e.parsed.effortKey !== null);
    if (effortEntries.length === 0) {
      const only = bucket.entries[0].option;
      return {
        key,
        baseName: bucket.baseName,
        value: only.value,
        description: only.description,
        group: only.group,
        variants: [],
      };
    }

    effortEntries.sort((a, b) => a.parsed.effortRank - b.parsed.effortRank || a.order - b.order);
    const variants: ModelEffortVariantOption[] = effortEntries.map((e) => ({
      value: e.option.value,
      name: e.parsed.effortKey!,
      effortKey: e.parsed.effortKey!,
      effortRank: e.parsed.effortRank,
      description: e.option.description,
    }));

    const active = variants.find((v) => v.value === selectedModelId);
    const preferred = preferredEffortKey
      ? variants.find((v) => v.effortKey === preferredEffortKey)
      : undefined;
    const defaultVariant =
      active
      ?? preferred
      ?? variants.find((v) => v.effortKey === 'medium')
      ?? variants.find((v) => v.effortKey === 'high')
      ?? variants[Math.floor(variants.length / 2)]
      ?? variants[0];

    return {
      key,
      baseName: bucket.baseName,
      value: defaultVariant.value,
      description: active?.description ?? defaultVariant.description ?? bucket.description,
      group: bucket.group,
      variants,
    };
  });
}

export interface ResolvedModelEffortView {
  mode: 'acp-effort' | 'model-variant';
  modelOptions: ModelOption[];
  selectedModelId: string;
  selectedModelName: string;
  selectedModelCompact: string;
  effortOptions: ModelOption[];
  selectedEffortValue: string;
}

export function resolveModelAndEffortView(
  rawModelOptions: readonly ModelOption[],
  selectedModelId: string,
  externalEffortOptions: readonly ModelOption[],
  selectedEffortValue: string,
): ResolvedModelEffortView {
  const validModels = rawModelOptions.filter(hasModelName);
  if (externalEffortOptions.length > 0) {
    const { name, compact } = modelDisplayLabels(validModels, selectedModelId);
    return {
      mode: 'acp-effort',
      modelOptions: validModels,
      selectedModelId,
      selectedModelName: name,
      selectedModelCompact: compact,
      effortOptions: [...externalEffortOptions],
      selectedEffortValue,
    };
  }

  const activeRaw = validModels.find((o) => o.value === selectedModelId);
  const activeParsed = activeRaw ? parseModelEffortVariant(activeRaw.name) : null;
  const groups = groupModelOptions(validModels, selectedModelId, activeParsed?.effortKey ?? null);
  const activeGroup = groups.find(
    (g) => g.value === selectedModelId || g.variants.some((v) => v.value === selectedModelId),
  );

  const modelOptions: ModelOption[] = groups.map((g) => ({
    value: g.value,
    name: g.baseName,
    description: g.description,
    ...(g.group ? { group: g.group } : {}),
  }));

  if (activeGroup && activeGroup.variants.length > 0) {
    return {
      mode: 'model-variant',
      modelOptions,
      selectedModelId: activeGroup.value,
      selectedModelName: activeGroup.baseName,
      selectedModelCompact: compactModelName(activeGroup.baseName),
      effortOptions: activeGroup.variants.map((v) => ({
        value: v.value,
        name: v.effortKey,
        description: v.description,
      })),
      selectedEffortValue: selectedModelId,
    };
  }

  const { name, compact } = modelDisplayLabels(validModels, selectedModelId);
  return {
    mode: 'model-variant',
    modelOptions,
    selectedModelId: activeGroup?.value ?? selectedModelId,
    selectedModelName: activeGroup?.baseName ?? name,
    selectedModelCompact: activeGroup ? compactModelName(activeGroup.baseName) : compact,
    effortOptions: [],
    selectedEffortValue: '',
  };
}

export function modelDisplayLabels(options: readonly ModelOption[], selectedId: string) {
  const option = options.find(({ value }) => value === selectedId);
  // An opaque ID or cached preference does not prove any display name.
  if (!option || !hasModelName(option)) return { name: '', compact: '' };
  return {
    name: option.name,
    // Only shorten an advertised "Gemini <version> <name>" in the composer.
    // The picker retains the original label; the option ID is not a display name.
    compact: compactModelName(option.name),
  };
}
