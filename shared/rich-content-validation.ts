/**
 * Shared strict-mode validation for Rich UI Markdown and Mermaid nodes (`SEC-07`, `MCP-18`).
 * Used identically by server (`rich-validator.ts`) and browser (`RichRenderer.tsx`, `MarkdownContent.tsx`)
 * so `rich_validate`, `rich_create`, post-eval validation, and browser rendering never diverge.
 */

function normalizeUriScheme(raw: string): string {
  return raw
    .replace(/^<|>$/g, '')
    .replace(/[\x00-\x20]+/g, '')
    .toLowerCase();
}

function isForbiddenRichImageTarget(rawTarget: string): boolean {
  const target = normalizeUriScheme(rawTarget);
  return (
    target.startsWith('http://') ||
    target.startsWith('https://') ||
    target.startsWith('data:') ||
    target.startsWith('javascript:') ||
    target.startsWith('vbscript:') ||
    target.startsWith('//')
  );
}

function isForbiddenRichLinkTarget(rawTarget: string): boolean {
  const target = normalizeUriScheme(rawTarget);
  return (
    target.startsWith('javascript:') ||
    target.startsWith('vbscript:') ||
    target.startsWith('data:')
  );
}

function normalizeRefLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function validateRichMermaidCode(code: string): string | null {
  const lower = code.toLowerCase();
  if (
    lower.includes('<script') ||
    lower.includes('<foreignobject') ||
    lower.includes('<image') ||
    lower.includes('<img') ||
    lower.includes('javascript:') ||
    lower.includes('vbscript:') ||
    lower.includes('@import') ||
    /url\s*\(\s*['"]?\s*(?:https?:|data:|javascript:|vbscript:|\/\/)/i.test(code)
  ) {
    return 'Forbidden script, HTML image, @import, or external url() inside rich UI mermaid node.';
  }
  if (/^\s*%%\{.*(?:['"]?securitylevel['"]?\s*:\s*['"]?loose|['"]?htmllabels['"]?\s*:\s*['"]?true)/im.test(code)) {
    return 'Mermaid directive attempting to weaken strict security settings is forbidden in rich UI.';
  }
  if (
    /^---|%%\s*\{|@\s*\{|\b(?:click|link|links|image|icon|url|href)\s*[:(\s]|<|@import|https?:|data:|\/\//im.test(
      code
    )
  ) {
    return 'Mermaid diagram contains forbidden external reference, directive, or HTML syntax in rich UI.';
  }
  return null;
}

export function validateRichMarkdownContent(content: string): string | null {
  // Validate any fenced ```mermaid code blocks embedded in rich UI markdown
  const mermaidFenceRe = /```mermaid[^\n]*\n([\s\S]*?)```/gi;
  for (const m of content.matchAll(mermaidFenceRe)) {
    const mermaidErr = validateRichMermaidCode(m[1] ?? '');
    if (mermaidErr) return mermaidErr;
  }

  // Strip fenced code blocks before scanning for raw HTML / markdown image & link syntax
  const withoutFences = content.replace(/```[\s\S]*?```/g, '');

  // Rich UI strict markdown mode: forbid raw HTML tags and inline event handlers
  if (
    /<\/?(?:script|iframe|object|embed|svg|foreignobject|img|style|link|meta|form|input|a|base|video|audio|source|button|textarea|select)\b/i.test(
      withoutFences
    )
  ) {
    return 'Raw HTML elements are forbidden inside rich UI markdown nodes.';
  }
  if (/\son[a-z]+\s*=/i.test(withoutFences)) {
    return 'Inline event handlers are forbidden inside rich UI markdown nodes.';
  }

  // Collect reference definitions: [label]: url "optional title"
  const definitions = new Map<string, string>();
  const refDefMatches = withoutFences.matchAll(/^[ \t]{0,3}\[([^\]]+)\]:[ \t]*(<[^>]+>|\S+)/gm);
  for (const m of refDefMatches) {
    const label = normalizeRefLabel(m[1]);
    const rawTarget = m[2];
    if (!definitions.has(label)) {
      definitions.set(label, rawTarget);
    }
    if (isForbiddenRichLinkTarget(rawTarget)) {
      return `Forbidden URI scheme in markdown reference '${rawTarget}'.`;
    }
  }

  // Inline markdown image syntax: ![alt](url) or ![alt](<url>)
  const inlineImgMatches = withoutFences.matchAll(
    /!\[[^\]]*\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g
  );
  for (const m of inlineImgMatches) {
    if (isForbiddenRichImageTarget(m[1])) {
      return `External or data-URI image reference '${m[1]}' is forbidden inside rich UI markdown nodes.`;
    }
  }

  // Reference-style markdown images: ![alt][ref], ![ref][], or shortcut ![ref]
  const refImgFullMatches = withoutFences.matchAll(/!\[([^\]]*)\]\[([^\]]*)\]/g);
  for (const m of refImgFullMatches) {
    const refId = normalizeRefLabel(m[2] || m[1]);
    const target = definitions.get(refId);
    if (target && isForbiddenRichImageTarget(target)) {
      return `External or data-URI reference image '${target}' is forbidden inside rich UI markdown nodes.`;
    }
  }
  const refImgShortcutMatches = withoutFences.matchAll(/!\[([^\]]+)\](?![([:])/g);
  for (const m of refImgShortcutMatches) {
    const refId = normalizeRefLabel(m[1]);
    const target = definitions.get(refId);
    if (target && isForbiddenRichImageTarget(target)) {
      return `External or data-URI reference image '${target}' is forbidden inside rich UI markdown nodes.`;
    }
  }

  // Inline markdown links [text](url) (external https:// links remain allowed; javascript:/data:/vbscript: forbidden)
  const linkMatches = withoutFences.matchAll(
    /(?<!!)\[[^\]]*\]\(\s*(<[^>]+>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/g
  );
  for (const m of linkMatches) {
    if (isForbiddenRichLinkTarget(m[1])) {
      return `Forbidden URI scheme in markdown link '${m[1]}'.`;
    }
  }

  // Markdown autolinks <javascript:...> / <data:...> / <vbscript:...>
  const autoLinkMatches = withoutFences.matchAll(/<\s*([a-zA-Z][a-zA-Z0-9+.-]*:[^>]+)>/g);
  for (const m of autoLinkMatches) {
    if (isForbiddenRichLinkTarget(m[1])) {
      return `Forbidden URI scheme in markdown autolink '${m[1]}'.`;
    }
  }

  return null;
}
